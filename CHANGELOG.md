# Changelog

## 1.1.1 — Security

Fixes [GHSA-r3vr-69wr-qp8c](https://github.com/isaacgounton/sqlite-mcp-server/security/advisories/GHSA-r3vr-69wr-qp8c). Upgrade is recommended for everyone running the HTTP transport.

- The HTTP transport now refuses to start on a non-loopback `HOST` without `MCP_AUTH_TOKEN`. Set `MCP_ALLOW_UNAUTHENTICATED=1` to opt out (only behind an authenticating proxy).
- `read_query` runs read-only, and a `WITH` query must end in a `SELECT`.
- Docker image moves to Node 22; dependencies updated (`npm audit` clean).

Thanks to Mustafa Mohamed (@sssmus6-tech) for responsibly reporting this.
