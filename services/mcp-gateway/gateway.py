"""Private, one-project GDevelop MCP transport. No duplicated editor tools."""
import asyncio
import hmac
import json
import os
import re
import secrets
from dataclasses import dataclass, field
from aiohttp import web, WSMsgType

MAX_MESSAGE = 16 * 1024 * 1024
MAX_ASSET_BYTES = 64 * 1024 * 1024
PROTOCOLS = {'2025-06-18', '2025-03-26'}
ASSET_TYPES = {'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'audio/wav',
               'audio/mpeg', 'audio/ogg', 'model/gltf-binary', 'application/octet-stream'}


def error(request_id, message, code=-32000):
    return {'jsonrpc': '2.0', 'id': request_id, 'error': {'code': code, 'message': message}}


def equal(a, b):
    return isinstance(a, str) and hmac.compare_digest(a.encode(), b.encode())


def bearer(request, token):
    return equal(request.headers.get('Authorization', ''), 'Bearer ' + token)


def valid_message(m):
    return (isinstance(m, dict) and m.get('jsonrpc') == '2.0'
            and isinstance(m.get('method'), str)
            and ('id' not in m or type(m['id']) in (str, int))
            and ('params' not in m or isinstance(m['params'], dict)))


@dataclass
class Bridge:
    ws: web.WebSocketResponse
    project: str
    session: str | None = None
    initialized: bool = False
    protocol: str | None = None
    pending: dict = field(default_factory=dict)
    assets: dict = field(default_factory=dict)
    asset_bytes: int = 0
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    closed: bool = False

    async def invalidate(self):
        self.closed = True
        for future in self.pending.values():
            if not future.done():
                future.set_result(None)
        self.pending.clear()
        self.assets.clear()
        self.asset_bytes = 0
        await self.ws.close(code=1008, message=b'Connection invalidated; reconnect explicitly')


def create_app(*, origin, agent_token, bridge_token, timeout=180, project_id):
    if len(agent_token) < 32 or len(bridge_token) < 32 or equal(agent_token, bridge_token):
        raise ValueError('Use two distinct secrets of at least 32 characters.')
    if not origin.startswith(('https://', 'http://localhost:', 'http://127.0.0.1:')) or origin.endswith('/'):
        raise ValueError('Set an exact HTTPS editor origin (loopback HTTP allowed for development).')
    if not project_id:
        raise ValueError('Set the permitted saved project identifier.')
    app = web.Application(client_max_size=MAX_MESSAGE)
    active = None

    @web.middleware
    async def security(request, handler):
        if request.headers.get('Origin') not in (None, origin):
            return web.json_response({'error': 'Forbidden origin'}, status=403)
        response = await handler(request)
        if not response.prepared:
            response.headers['Cache-Control'] = 'no-store'
            response.headers['X-Content-Type-Options'] = 'nosniff'
        return response
    app.middlewares.append(security)

    async def bridge(request):
        nonlocal active
        if request.headers.get('Origin') != origin:
            raise web.HTTPForbidden()
        ws = web.WebSocketResponse(heartbeat=20, max_msg_size=MAX_MESSAGE, compress=False)
        await ws.prepare(request)
        peer = None
        try:
            hello = await asyncio.wait_for(ws.receive_json(), 10)
            if (not isinstance(hello, dict) or hello.get('type') != 'hello'
                    or not equal(hello.get('token'), bridge_token)
                    or not equal(hello.get('projectId'), project_id)):
                await ws.close(code=1008, message=b'Unauthorized editor or project')
                return ws
            if active is not None:
                await ws.close(code=1008, message=b'An editor is already connected')
                return ws
            peer = Bridge(ws, project_id)
            active = peer
            await ws.send_json({'type': 'ready'})
            async for frame in ws:
                if frame.type != WSMsgType.TEXT:
                    break
                try:
                    envelope = json.loads(frame.data)
                    if not isinstance(envelope, dict) or envelope.get('type') != 'response':
                        raise ValueError('Invalid envelope')
                    nonce = envelope.get('nonce')
                    response = envelope.get('message')
                    if not isinstance(nonce, str) or not isinstance(response, dict) or response.get('jsonrpc') != '2.0':
                        raise ValueError('Invalid response')
                    future = peer.pending.get(nonce)
                    if future is None or future.done():
                        raise ValueError('Unexpected response')
                    future.set_result(response)
                except (ValueError, TypeError):
                    break
        except (ValueError, TypeError, asyncio.TimeoutError, ConnectionError, RuntimeError):
            pass
        finally:
            if peer is not None:
                await peer.invalidate()
                if active is peer:
                    active = None
            else:
                await ws.close()
        return ws

    async def mcp(request):
        if not bearer(request, agent_token):
            return web.json_response(error(None, 'Unauthorized'), status=401, headers={'WWW-Authenticate': 'Bearer'})
        if request.method == 'GET':
            return web.Response(status=405, headers={'Allow': 'POST, DELETE'})
        peer = active
        if peer is None or peer.closed:
            return web.json_response(error(None, 'No authorized editor connected'), status=503)
        sid = request.headers.get('Mcp-Session-Id')
        if request.method == 'DELETE':
            if not sid or sid != peer.session:
                return web.json_response(error(None, 'Unknown session'), status=404)
            await peer.invalidate()
            return web.Response(status=204)
        if request.content_type != 'application/json':
            return web.json_response(error(None, 'Expected application/json'), status=415)
        try:
            message = await request.json()
        except (ValueError, UnicodeError):
            return web.json_response(error(None, 'Invalid JSON', -32700), status=400)
        if not valid_message(message):
            return web.json_response(error(None, 'Invalid JSON-RPC request', -32600), status=400)
        method = message['method']
        request_id = message.get('id')
        # Fail closed rather than queue unbounded tool requests or replay mutations.
        if peer.lock.locked():
            return web.json_response(error(request_id, 'Another request is executing; inspect before retrying'), status=409)
        async with peer.lock:
            if peer.closed or active is not peer:
                return web.json_response(error(request_id, 'Editor disconnected'), status=503)
            if method == 'initialize':
                if sid or peer.session or request_id is None:
                    return web.json_response(error(request_id, 'Editor already leased or invalid initialization'), status=409)
                peer.session = secrets.token_urlsafe(32)
            elif not sid or sid != peer.session:
                return web.json_response(error(request_id, 'Unknown session'), status=404)
            elif not peer.initialized:
                if method != 'notifications/initialized' or request_id is not None:
                    return web.json_response(error(request_id, 'Session not initialized'), status=400)
            if method != 'initialize' and request.headers.get('MCP-Protocol-Version', peer.protocol) != peer.protocol:
                return web.json_response(error(request_id, 'Unsupported protocol version'), status=400)
            nonce = secrets.token_urlsafe(24)
            future = asyncio.get_running_loop().create_future()
            if request_id is not None:
                peer.pending[nonce] = future
            try:
                await peer.ws.send_json({'type': 'request', 'sessionId': peer.session,
                                         'nonce': nonce, 'message': message})
                if request_id is None:
                    if method == 'notifications/initialized':
                        peer.initialized = True
                    return web.Response(status=202)
                response = await asyncio.wait_for(future, timeout)
                if (response is None or type(response.get('id')) != type(request_id)
                        or response.get('id') != request_id or ('result' in response) == ('error' in response)):
                    raise ValueError('Missing or invalid response')
                headers = {}
                if method == 'initialize':
                    version = response.get('result', {}).get('protocolVersion')
                    if version not in PROTOCOLS:
                        raise ValueError('Unsupported upstream protocol')
                    peer.protocol = version
                    headers['Mcp-Session-Id'] = peer.session
                return web.json_response(response, headers=headers)
            except (asyncio.TimeoutError, ConnectionError, RuntimeError, ValueError, TypeError, AttributeError):
                await peer.invalidate()
                return web.json_response(error(request_id, 'Outcome uncertain; reconnect and inspect project. Do not blindly retry.'), status=502)
            except asyncio.CancelledError:
                await peer.invalidate()
                raise
            finally:
                peer.pending.pop(nonce, None)

    async def upload(request):
        if not bearer(request, agent_token):
            raise web.HTTPUnauthorized()
        peer = active
        if peer is None or peer.closed or not peer.initialized:
            raise web.HTTPConflict(text='No initialized project session')
        name = request.headers.get('X-Asset-Name', '')
        mime = request.content_type
        if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,127}', name) or mime not in ASSET_TYPES:
            raise web.HTTPBadRequest(text='Invalid asset name or MIME type')
        data = await request.read()
        if not data or peer.closed or active is not peer or peer.asset_bytes + len(data) > MAX_ASSET_BYTES or len(peer.assets) >= 256:
            raise web.HTTPBadRequest(text='Asset limit or disconnected editor')
        asset_id = secrets.token_urlsafe(24)
        peer.assets[asset_id] = (name, mime, data)
        peer.asset_bytes += len(data)
        return web.json_response({'attachmentId': 'remote:' + asset_id}, status=201)

    async def download(request):
        if not bearer(request, bridge_token):
            raise web.HTTPUnauthorized()
        peer = active
        if peer is None or peer.closed or request.headers.get('Mcp-Session-Id') != peer.session:
            raise web.HTTPNotFound()
        asset = peer.assets.get(request.match_info['asset_id'])
        if asset is None:
            raise web.HTTPNotFound()
        name, mime, data = asset
        return web.Response(body=data, content_type=mime, headers={'X-Asset-Name': name})

    async def shutdown(_app):
        if active is not None:
            await active.invalidate()

    app.router.add_get('/mcp/bridge', bridge)
    app.router.add_post('/mcp/assets', upload)
    app.router.add_get('/mcp/assets/{asset_id}', download)
    for method in ('GET', 'POST', 'DELETE'):
        app.router.add_route(method, '/mcp', mcp)
    app.on_shutdown.append(shutdown)
    return app


if __name__ == '__main__':
    web.run_app(create_app(origin=os.environ['DAO_EDITOR_ORIGIN'],
                           agent_token=os.environ['DAO_AGENT_TOKEN'],
                           bridge_token=os.environ['DAO_BRIDGE_TOKEN'],
                           project_id=os.environ['DAO_PROJECT_ID']),
                host=os.getenv('DAO_BIND', '127.0.0.1'),
                port=int(os.getenv('DAO_PORT', '8080')), access_log=None)
