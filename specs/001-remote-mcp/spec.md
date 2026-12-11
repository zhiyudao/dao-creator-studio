# Remote MCP

## Goal

External Codex controls an opted-in browser editor through MCP Streamable HTTP and a WebSocket bridge. Keep GDevelop's public tool schemas, MCP handler, editor services and existing desktop CLI authoritative.

## Scope

- One private gateway deployment per existing saved GDevelop cloud project; one connected browser and one MCP session per deployment.
- Explicit opt-in, exact origin and project binding, separate browser and agent secrets, no credentials in URLs or logs, TLS at the reverse proxy.
- Existing editor functions and lookup tools; no remote project creation/switching or nested Ask AI.
- Assets uploaded to a bounded, session-scoped gateway store and imported with existing attachment/resource APIs.
- Project saves use the selected existing storage provider.
- Unknown results are not retried automatically. Inspect the project and establish a fresh connection.
- Human input is suppressed during remote tool calls; other tabs/background writers must be excluded by the operator.

## Acceptance

1. Unauthorized HTTP, wrong origin, wrong project, wrong token and secondary browser are rejected.
2. Initialize, initialized notification, tools/list, tools/call, resources/read, DELETE use upstream MCP semantics.
3. A remote create_scene appears in the browser, save_project persists it, and reopening preserves it.
4. Upload a real PNG, import it using change_project_properties_resources, attach to an object, save and reopen.
5. Concurrent requests fail safely, timeout/disconnect invalidate the session, and no write is automatically replayed.
6. Existing desktop IPC/CLI tests pass and disabled web builds remain unaffected.
7. Actual browser build, Codex integration and storage/rollback/concurrent-writer tests are mandatory before merging.

## Non-goals / release gates

This change does not implement headless workers, multi-tenant identity, cross-tab transactional locking, durable rollback, or independent GDevelop cloud services. These are not claimed as completed. A single-operator deployment is the supported scope; production multi-writer use requires a server-authoritative project lease and versioned storage. No upstream PR or deployment is performed by this change.
