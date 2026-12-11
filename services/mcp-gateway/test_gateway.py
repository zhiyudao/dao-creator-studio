import asyncio
import unittest
from aiohttp.test_utils import TestClient, TestServer
from gateway import create_app

ORIGIN = 'https://studio.example.test'
AGENT = 'a' * 40
BRIDGE = 'b' * 40
PROJECT = 'saved-project'


class GatewayTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = TestClient(TestServer(create_app(origin=ORIGIN, agent_token=AGENT,
            bridge_token=BRIDGE, project_id=PROJECT, timeout=0.2)))
        await self.client.start_server()
        self.headers = {'Authorization': 'Bearer ' + AGENT}
        self.ws = None

    async def asyncTearDown(self):
        if self.ws is not None:
            await self.ws.close()
        await self.client.close()

    async def connect(self, token=BRIDGE, project=PROJECT):
        ws = await self.client.ws_connect('/mcp/bridge', headers={'Origin': ORIGIN})
        await ws.send_json({'type': 'hello', 'token': token, 'projectId': project})
        return ws

    async def initialize(self):
        self.ws = await self.connect()
        self.assertEqual(await self.ws.receive_json(), {'type': 'ready'})
        pending = asyncio.create_task(self.client.post('/mcp', headers=self.headers,
            json={'jsonrpc': '2.0', 'method': 'initialize', 'id': 1}))
        req = await self.ws.receive_json()
        await self.ws.send_json({'type': 'response', 'nonce': req['nonce'],
            'message': {'jsonrpc': '2.0', 'id': 1, 'result': {'protocolVersion': '2025-06-18'}}})
        resp = await pending
        self.assertEqual(resp.status, 200)
        self.headers['Mcp-Session-Id'] = resp.headers['Mcp-Session-Id']
        await resp.read()
        resp = await self.client.post('/mcp', headers=self.headers,
            json={'jsonrpc': '2.0', 'method': 'notifications/initialized'})
        self.assertEqual(resp.status, 202)
        await self.ws.receive_json()

    async def test_auth_and_origin(self):
        self.assertEqual((await self.client.get('/mcp')).status, 401)
        self.assertEqual((await self.client.get('/mcp', headers={**self.headers, 'Origin':'https://evil.test'})).status, 403)
        self.assertEqual((await self.client.post('/mcp', headers=self.headers, json={})).status, 503)

    async def test_wrong_project_or_token(self):
        for token, project in [(AGENT, PROJECT), (BRIDGE, 'other')]:
            ws = await self.connect(token, project)
            await ws.receive()
            self.assertEqual(ws.close_code, 1008)
            await ws.close()

    async def test_protocol_tool_call_and_delete(self):
        await self.initialize()
        task = asyncio.create_task(self.client.post('/mcp', headers=self.headers,
            json={'jsonrpc':'2.0','method':'tools/call','id':'tool','params':{'name':'create_scene'}}))
        req = await self.ws.receive_json()
        self.assertEqual(req['message']['params']['name'], 'create_scene')
        await self.ws.send_json({'type':'response','nonce':req['nonce'],
            'message':{'jsonrpc':'2.0','id':'tool','result':{'content':[]}}})
        resp = await task
        self.assertEqual(resp.status, 200)
        self.assertEqual((await resp.json())['id'], 'tool')
        self.assertEqual((await self.client.delete('/mcp', headers=self.headers)).status, 204)

    async def test_session_isolation(self):
        await self.initialize()
        ws = await self.connect()
        await ws.receive()
        self.assertEqual(ws.close_code, 1008)
        await ws.close()
        resp = await self.client.post('/mcp', headers={**self.headers,'Mcp-Session-Id':'other'},
            json={'jsonrpc':'2.0','method':'tools/list','id':2})
        self.assertEqual(resp.status,404)

    async def test_timeout_never_replays(self):
        await self.initialize()
        task = asyncio.create_task(self.client.post('/mcp', headers=self.headers,
            json={'jsonrpc':'2.0','method':'tools/call','id':2,'params':{'name':'create_scene'}}))
        await self.ws.receive_json()
        resp = await task
        self.assertEqual(resp.status, 502)
        self.assertIn('Outcome uncertain', (await resp.json())['error']['message'])
        resp = await self.client.post('/mcp', headers=self.headers,
            json={'jsonrpc':'2.0','method':'tools/list','id':3})
        self.assertEqual(resp.status, 503)

    async def test_concurrent_calls_rejected(self):
        await self.initialize()
        msg={'jsonrpc':'2.0','method':'tools/list','id':2}
        task=asyncio.create_task(self.client.post('/mcp',headers=self.headers,json=msg))
        req=await self.ws.receive_json()
        resp=await self.client.post('/mcp',headers=self.headers,json={**msg,'id':3})
        self.assertEqual(resp.status,409)
        await self.ws.send_json({'type':'response','nonce':req['nonce'],'message':{'jsonrpc':'2.0','id':2,'result':{'tools':[]}}})
        self.assertEqual((await task).status,200)

    async def test_asset_transfer_and_isolation(self):
        await self.initialize()
        resp=await self.client.post('/mcp/assets',headers={**self.headers,'X-Asset-Name':'hero.png','Content-Type':'image/png'},data=b'asset')
        self.assertEqual(resp.status,201)
        aid=(await resp.json())['attachmentId'].removeprefix('remote:')
        url='/mcp/assets/'+aid
        self.assertEqual((await self.client.get(url,headers=self.headers)).status,401)
        hdr={'Authorization':'Bearer '+BRIDGE,'Mcp-Session-Id':self.headers['Mcp-Session-Id']}
        resp=await self.client.get(url,headers=hdr)
        self.assertEqual(resp.status,200)
        self.assertEqual(await resp.read(),b'asset')
        self.assertEqual((await self.client.get(url,headers={**hdr,'Mcp-Session-Id':'other'})).status,404)

if __name__ == '__main__':
    unittest.main()
