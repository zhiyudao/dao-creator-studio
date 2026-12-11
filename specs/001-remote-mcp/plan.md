# Implementation plan

1. Extract shared execution hook from LocalCliCommandRunner without changing the original desktop transport.
2. Extend the upstream MCP handler with remote attachment descriptions and script API documents; keep desktop defaults.
3. Add opt-in browser transport and UI, pinned saved project, remote resource retrieval, input guard.
4. Add independent gateway using aiohttp (HTTP/WebSocket), separated secrets and project ID, bounded asset storage, fail-closed disconnect.
5. Test the gateway against a simulated editor using real HTTP and WebSocket connections.
6. Run frontend Jest/Flow/build and actual Codex+browser create/read/save/reopen/resource tests in a full checkout.
7. Review upstream-compatible refactoring separately; only merge after release gates pass.
