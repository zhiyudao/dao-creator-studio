# GDevelop Remote MCP Gateway

Private, opt-in remote transport for one saved GDevelop cloud project.
The official browser MCP handler remains authoritative for tool schemas and execution.
This is a single-operator integration, not a public multi-tenant service.

## Run

Python 3.11+:

    cd services/mcp-gateway
    python -m venv .venv
    . .venv/bin/activate
    pip install -r requirements.txt
    python -m unittest -v test_gateway

Build the browser with REACT_APP_REMOTE_MCP_ENABLED=true using the existing GDevelop web build. Open a saved cloud project; the Remote MCP dialog displays the exact project identifier.

Set secrets in the deployment secret store, not in Git or the browser URL:

    export DAO_EDITOR_ORIGIN=https://studio.example.com
    export DAO_PROJECT_ID='<saved cloud project identifier>'
    export DAO_AGENT_TOKEN="$(openssl rand -hex 32)"
    export DAO_BRIDGE_TOKEN="$(openssl rand -hex 32)"
    python gateway.py

Keep the gateway bound to loopback unless deployed in a private container network. The default bind is 127.0.0.1:8080. Serve the gateway on the SAME HTTPS origin as the editor. Reverse proxy /mcp and /mcp/ (including /mcp/bridge and /mcp/assets) to the gateway. WebSocket upgrade, no caching and read timeout longer than 180s are required. Example Nginx directives (inside the existing TLS server, use the existing editor routes for everything else):

    location = /mcp {
      proxy_pass http://127.0.0.1:8080;
      proxy_read_timeout 200s;
      proxy_buffering off;
      client_max_body_size 16m;
    }
    location /mcp/ {
      proxy_pass http://127.0.0.1:8080;
      proxy_http_version 1.1;
      proxy_set_header Upgrade $http_upgrade;
      proxy_set_header Connection "upgrade";
      proxy_read_timeout 200s;
      proxy_buffering off;
      client_max_body_size 16m;
    }

Do not expose the gateway without TLS. Add proxy request/connection limits. Use distinct, randomly generated secrets, rotate them by restarting the gateway, and never put them in URLs, source code, terminal history, or analytics. Restrict origin to the exact editor origin; no wildcard. Use one instance per permitted project.

Connect the browser using DAO_BRIDGE_TOKEN through the Remote MCP dialog; then configure Codex with:

    [mcp_servers.dao-creator-studio]
    url = "https://studio.example.com/mcp"
    bearer_token_env_var = "DAO_AGENT_TOKEN"

The gateway supports the upstream 2025-06-18/2025-03-26 MCP protocol negotiation, JSON responses (GET returns 405), and one initialized session. Codex must negotiate a supported version. A second concurrent call returns 409; inspect before retrying. DELETE or a transport failure closes the browser lease; reconnect explicitly. Tool operations are not transactional and can partially apply before an error.

## Asset transfer

While the MCP session is initialized, use the agent token to upload an asset:

    curl --fail-with-body -X POST 'https://studio.example.com/mcp/assets' \
      -H "Authorization: Bearer $DAO_AGENT_TOKEN" \
      -H 'Content-Type: image/png' -H 'X-Asset-Name: hero.png' \
      --data-binary @hero.png

Use the returned attachmentId (remote:...) in the official change_project_properties_resources tool's added_resources[].attachment_id. Use tools/list or the script API for the exact schema. The browser fetches it using its separate token and session ID; the official storage provider imports it. The in-memory upload store is capped at 16 MiB per asset, 64 MiB and 256 assets per session; it is discarded on disconnect. Save the project, reopen it and verify assets persist. The gateway does not store project files.

## Operational boundaries

Only existing saved Cloud projects are accepted. Creation and nested Ask AI tools are excluded. Some upstream functions still require a GDevelop account and online services. This gateway does not remove those dependencies. Use an exclusive single operator/project: close other tabs and stop built-in AI before connecting. Browser input is blocked during a tool call, but a distributed lock/rollback or background autosave coordination is not yet implemented. Do not treat this as multi-writer safe. No silent retry after timeout; an interrupted operation may have applied.

## Validation status

Seven aiohttp integration tests exercised authentication/origin, wrong token/project, initialization/tool forwarding/DELETE, session isolation, concurrent requests, timeout with no replay, and asset transfer/isolation using a simulated browser. A full GDevelop build and actual Codex/browser test are release gates, not established by these tests.
