---
"relic-bridge": patch
---

Dependency updates. The npm package depends on `@modelcontextprotocol/server` 2.5.0 (was 2.4.0; MCP OpenTelemetry
support stays off) and `hono` 4.13.26 (was 4.13.23), and bundles `jose` 6.3.1 (was 6.2.19) and
`@cloudflare/workers-oauth-provider` 1.4.2 (was 1.4.0; it no longer follows redirects when fetching client metadata
documents and parses cookies more strictly). The Docker image is built on the current distroless Node 26 base, which
fixes CVE-2026-136270 in glibc.
