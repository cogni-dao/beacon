# mcp · AGENTS.md

> Scope: this directory only. Keep ≤150 lines. Do not restate root policies.

## Metadata

- **Owners:** @derek @core-dev
- **Status:** draft

## Purpose

Binds the published `@cogni-dao/node-mcp` server to Beacon: `resolveAgentAuthority().authorizeRoute`, `routeAttribution` (direct caller), the request logger, and `APP_BASE_URL` as the accepted Origin. The protocol, tool allowlist, and write door live in the package; the read and write ports live with the route (`app/src/app/api/v1/mcp/_ports.ts`).

## Pointers

- [node-mcp-design](https://node-template.cognidao.org/knowledge/node-mcp-design)
- [Root AGENTS.md](../../../AGENTS.md)

## Boundaries

```json
{
  "layer": "mcp",
  "may_import": ["mcp", "features", "ports", "contracts", "bootstrap", "shared"],
  "must_not_import": ["app", "core"]
}
```

## Public Surface

- **Exports:** `createNodeMcpServer(ports, log)` and `NodeMcpPorts` from `server.ts`
- **Env/Config keys:** `APP_BASE_URL` (accepted Origin), `APP_BUILD_SHA` (server version)
- **Files considered API:** server.ts

## Responsibilities

- This directory **does**: bind the package to Beacon's authority, attribution, logger, and origin.
- This directory **does not**: define tools, cap pages, implement handlers or persistence.

## Standards

- Never register a banned tool (`core__sandbox_shell`, `core__repo_*`, `core__web_search`, `core__knowledge_write`, `core__vcs_*`, `core__schedule_manage`, `core__account_credits_read`).
- A write never derives its actor from a tool argument.
