---
id: P8-128
title: Worker boot survives a waiter whose shared boot belongs to an ended request
phase: 8
status: review
priority: high
depends_on: []
adr: []
owner: "claude"
---

# P8-128 — Worker boot survives a waiter whose shared boot belongs to an ended request

## Goal
A deployed Worker answered `500` (outcome `exception`) to requests that arrived on a cold isolate while another
request's boot was in flight and that request was cancelled. workerd (`handle_cross_request_promise_resolution`, the
default since 2024-10-14) rejects the waiter's `await` at once with *"This promise was created by a request that has
since ended, so it can never settle"*, so the P3-12 `bootWaitMs` fallback never ran. The dead boot also stayed in
`inflight`, so later requests on the isolate could fail the same way. A waiter must take over instead.

## Scope
- `apps/worker/src/worker.ts` (`runtimeFor`): a waiter whose wait on another request's boot is rejected forgets that
  boot (clears `inflight` when it is still that boot) and starts a boot of its own, or joins a newer boot another waiter
  already started, so waiters that give up together share one replacement. The timer path (`bootWaitMs`) joins a newer
  boot the same guarded way.
- `WorkerOptions.joinBoot`: a test seam for how a request sees a boot another request started (default: identity).

## Acceptance criteria
- [x] A waiter whose shared boot is rejected gets a runtime without waiting for `bootWaitMs`; concurrent waiters share
  one replacement boot; later requests reuse the kept runtime (test in `apps/worker/test/worker.test.ts`, fails without
  the fix).
- [x] The existing single-flight, never-settling-owner and backoff tests still pass.
- [x] `pnpm lint && pnpm typecheck && pnpm test` pass.

## Security notes
T7 / T21: the boot promise still holds no request data; a failed boot still backs off and fails closed with the generic
`503`. No new route or tool.

## Docs to update
- `docs/THREAT_MODEL.md` (Worker host row: the waiter also takes over on a rejected wait).
- `docs/RESEARCH.md` (Cross-request I/O: current behaviour of `handle_cross_request_promise_resolution`).

## Out of scope
- Booting without single-flight. Other cross-request promises (none known; the access cache and rate-limit buckets hold
  values, not promises).
