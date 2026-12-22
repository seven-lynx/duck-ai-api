# Upstream candidate audit

Audited on 2026-12-22 against `upstream/master` at
`6da54b7b9fbf7d561509bccb0b349f78b1377f54` (tag `v0.0.7`, fetched read-only from
`https://github.com/ericc-ch/duck-ai-api`) and our `master` at
`e568e64` (`09-upstream-418: upstream-418 (#9)`).

No upstream remote was modified: only a read-only `git fetch upstream master`
updated the local remote-tracking ref. Nothing was pushed to upstream and no
upstream PR was opened.

## Difference summary

`git log --oneline upstream/master..master` lists ten commits:

- `adad84b` chore: adopt rundown plan, skills and wrapper
- `ef68515` 01-baseline-and-tests (#1)
- `46fcd99` 02-sessions-retry-and-models (#2)
- `e61af3e` 03-streaming-errors-and-images (#3)
- `0155deb` 04-safety-and-operations (#4)
- `ac3b86d` 05-fleet-integration (#5)
- `e7e6323` 06-upstream-vqd (#6)
- `97e3ada` 07-vqd-hash (#7)
- `2af670e` 08-live-verify (#8)
- `e568e64` 09-upstream-418 (#9)

Upstream has 19 tracked files; our `master` has 69. The fork adds protocol and
compatibility work alongside fork-only operations, tooling, measurement docs
and fleet integration. The segments below separate the generic upstream
candidates from the local-only changes.

## Generic upstream candidates

These are protocol or OpenAI-compatibility changes that a normal
`duck-ai-api` deployment can use without any fork config, auth, metrics or
fleet glue. They are the candidate scope for the `upstream-candidate` branch.

### 1. VQD handshake: x-vqd-4 and x-vqd-hash-1

- Master commits: `97e3ada` (07-vqd-hash, underlying `3eaea53`, `dfc788b`),
  `e7e6323` (06-upstream-vqd, underlying `0ec9b32`, `2775757`), `e568e64`
  (09-upstream-418, underlying `46f5ec3`, `3583a67`).
- Files: `src/lib/sessions.ts`, `src/services/status/service.ts`,
  `src/services/chat/service.ts`, `src/services/upstream/client.ts`,
  `src/lib/errors.ts`, `test/status.test.ts`, `test/sessions.test.ts`,
  `test/chat.test.ts`, `test/fixtures/fake-upstream.ts`.
- Behaviour: `getStatus()` returns headers, status and content type without
  logging token values; `getVqdToken()` prefers `x-vqd-4` when present and
  reads `x-vqd-hash-1` when it is absent; chat sends whichever header the
  session stored; sessions store both token value and header name; refresh
  rotates both. A status response with neither header raises a typed
  `UpstreamResponseError` (HTTP 502, code `missing_vqd_header`) naming HTTP
  status and content type; response header names are logged without values.
- Tests: `test/status.test.ts` covers hash-1, vqd-4, both-header preference,
  missing-header error and secret-free logging; `test/sessions.test.ts` and
  `test/chat.test.ts` cover storage, send and refresh rotation.
- Risks: `x-vqd-hash-1` meaning and solving requirements are unverified
  (documented in `docs/upstream-protocol.md`); upstream could change the
  header name or expected derivation. Treat the value as an opaque token and
  never print it.

### 2. Bounded session store and one refresh on 418/429

- Master commits: `46fcd99` (02-sessions-retry-and-models, underlying
  `920282b`, `0eb8f60`), `e568e64` (09-upstream-418, underlying `3583a67`).
- Files: `src/lib/sessions.ts`, `test/sessions.test.ts`,
  `test/chat-418.test.ts`.
- Behaviour: TTL/LRU-bounded session map; `requestWithSessionRefresh` retries
  once after a 418 or 429 with a refreshed token; a shared
  `SessionRefreshBudget` allows at most one token refresh per request across
  fallback candidates; a second 418 maps to `SessionTokenRejectedError`
  (HTTP 502 `upstream_error`) and stops fallback instead of looping.
- Tests: `test/sessions.test.ts` covers TTL, LRU eviction, refresh, budget
  reuse and missing sessions; `test/chat-418.test.ts` covers persistent 418,
  shared budget across candidates and fallback refresh.
- Risks: the live 418 rejection is not proven to be caused by a stale token;
  a fresh token still returned 418 in the recorded probe. The bounded retry is
  intentional so a broken token cannot loop forever. Maintainers may disagree
  with the 418 retry policy.

### 3. Upstream client with timeout, retries and concurrency queue

- Master commits: `46fcd99` (underlying `0eb8f60`), `e61af3e` (underlying
  `cfa24d0`), `e568e64` (underlying `3583a67`).
- Files: `src/services/upstream/client.ts`,
  `src/services/upstream/instance.ts`, `src/lib/constants.ts`,
  `src/lib/errors.ts`, `test/upstream-client.test.ts`.
- Behaviour: configurable base URL with defaults from constants
  (`MAX_CONCURRENT_REQUESTS = 4`, `MAX_QUEUED_REQUESTS = 16`,
  `UPSTREAM_TIMEOUT_MS = 30000`, `UPSTREAM_MAX_RETRIES = 2`,
  `UPSTREAM_RETRY_DELAY_MS = 250`), per-attempt timeout with abort signal
  linking, exponential backoff over transient statuses 408/500/502/503/504,
  bounded queue with typed `QueueOverflowError` (HTTP 429 and
  `Retry-After`), and typed timeout/unavailable errors.
- Tests: `test/upstream-client.test.ts` covers retries, exhausted responses,
  timeout, network failure mapping, concurrency cap, queue overflow and
  418/429 session refresh.
- Risks: queue and backoff defaults are policy choices a maintainer may want
  to tune; changing default `BASE_URL` to config is fork-only and must not be
  included. No new runtime dependency is added.

### 4. Streaming chat, abort handling, typed errors and fallback

- Master commits: `e61af3e` (03-streaming-errors-and-images, underlying
  `cfa24d0`, `4e81ee4`, `b3e81c6`), `e568e64` (underlying `3583a67`).
- Files: `src/lib/errors.ts`, `src/lib/abort.ts`,
  `src/routes/chat-completions/route.ts`,
  `src/routes/chat-completions/stream.ts`,
  `src/services/chat/service.ts`, `src/services/status/service.ts`,
  `src/lib/models.ts`, `src/routes/models/route.ts`,
  `src/routes/models/types.ts`, `src/lib/headers.ts`.
- Behaviour: request validation and OpenAI-shaped typed errors
  (`InvalidRequestError` 400, `UpstreamRateLimitError` 429 with Retry-After,
  `QueueOverflowError` 429, `UpstreamUnavailableError` 503,
  `UpstreamResponseError` 502, timeout 504), SSE streaming with `[DONE]` and a
  stop finish reason, client abort propagation, malformed-chunk error events,
  and bounded model fallback chains. The header generator stops emitting a
  random `Content-Length`, because fetch frames the real body and a bogus
  length can stall upstream POSTs.
- Tests: `test/chat.test.ts`, `test/chat-transport.test.ts`,
  `test/chat-418.test.ts`, `test/fixtures/route-harness.ts`,
  `test/fixtures/fake-upstream.ts`, `test/fake-upstream.test.ts`,
  `test/prompt.test.ts`.
- Risks: fallback changes which model answers on an upstream failure; typed
  status codes may differ from the old generic 500; error mapping choices
  (418 -> 502, 429 -> 429, 408/5xx -> 503, 400/404/422 -> 400) need maintainer
  review. Keep the fork's `src/server.ts` auth/CORS/metrics out of this change.

### 5. Image generation and inline image parsing

- Master commit: `e61af3e` (underlying `4e81ee4`, `b3e81c6`).
- Files: `src/lib/images.ts`, `src/routes/images/route.ts`,
  `src/routes/images/types.ts`, `src/routes/chat-completions/route.ts` (shared
  streaming/error path), `test/images.test.ts`, `test/images-route.test.ts`.
- Behaviour: `POST /images/generations` and `/v1/images/generations` validate
  prompt/model/size/n/response_format, use an image-capable model, collect chat
  text and parse the first inline image from markdown, HTML, bare data URIs or
  image URLs; returns `url` or `b64_json` per request.
- Tests: `test/images.test.ts` covers parsing and conversion;
  `test/images-route.test.ts` covers routes, validation, missing image and
  timeout mapping.
- Risks: inline parsing is heuristic and tied to model response formatting;
  only `n = 1` and an allowlist of sizes are accepted; maintainers may prefer a
  smaller endpoint surface.

### 6. Model catalogue metadata and fallback chains

- Master commit: `46fcd99` (underlying `e4caabb`).
- Files: `src/lib/models.ts`, `src/routes/models/route.ts`,
  `src/routes/models/types.ts`, `test/models.test.ts`.
- Behaviour: model definitions add upstream ids, aliases, capability flags
  (`chat`, `vision`, `image`) and ordered fallback chains; model lookup accepts
  aliases and upstream ids and rejects unknown models.
- Tests: `test/models.test.ts` covers catalogue shape, capability flags,
  upstream id mapping, alias resolution, fallback chains and rejection.
- Risks: additive `/v1/models` fields can break strict clients; fallback
  choices are an opinionated policy. Keep the fork's model-count health/metrics
  use out of this change.

### 7. Focused test runner and fake upstream fixture (supporting candidate)

- Master commits: the generic part of `ef68515` (01-baseline-and-tests,
  underlying `abb3795`), `e61af3e` (underlying `b3e81c6`).
- Files: `package.json` (`test`, `typecheck` scripts only),
  `tsconfig.json` (exclude `dist` and `node_modules`),
  `test/fixtures/fake-upstream.ts`, `test/fixtures/route-harness.ts`,
  `test/fake-upstream.test.ts`.
- Behaviour: `pnpm test` builds with `tsup` and runs `node --import tsx --test`
  over `test/*.test.ts`; the local fake upstream records requests and controls
  VQD header, token sequence, status/chunks and chat responses without network
  access.
- Risks: adding only scripts/config for tests does not add runtime
  dependencies (`tsx` and `tsup` are already upstream devDependencies). Exclude
  the fork's local start scripts (`start:local`, `start:built`, `probe:status`)
  and config tests from this candidate.

### 8. Protocol documentation (optional candidate)

- Master commits: `97e3ada` (underlying `3eaea53`), `e568e64` (underlying
  `46f5ec3`).
- File: `docs/upstream-protocol.md`.
- Behaviour: records the measured `/status` handshake, `x-vqd-hash-1` header
  shape, 418 response shape and the tested fresh-token hypothesis, with
  unverified fields marked.
- Risks: measurements are dated 2026-12-22 and may age; only include if the
  upstream maintainer wants protocol notes. `docs/live-upstream-verification.md`
  is local verification and is excluded.

## Excluded local-only changes

- Config defaults, env/file loading, loopback host guard and `--print-config`:
  `ef68515`, `0155deb`; `src/config.ts`, `src/lib/version.ts`,
  `src/main.ts`, `README.md` configuration sections, `test/config.test.ts`.
  Fork-only operating policy.
- Bearer auth, CORS allowlist and redacted request logs: `0155deb`;
  `src/lib/auth.ts`, `src/lib/request-log.ts`, `src/server.ts`,
  `src/main.ts`, `test/safety.test.ts`. Fork-only safety policy.
- Metrics endpoint and queue/session gauges: `0155deb`; `src/lib/metrics.ts`,
  `src/server.ts`, `test/metrics.test.ts`. Fork-only operations.
- Health endpoint/version reporting: `ef68515`, `0155deb`; `src/lib/version.ts`,
  `src/server.ts`, `test/health.test.ts`. Tied to fork config/build scripts
  and local diagnostics.
- Fleet integration, provider config, helper client, Calotype backend and
  fleet usage/measurement docs: `ac3b86d`, `2af670e`; `fleet/*`,
  `docs/fleet-calotype-measurement.md`, `docs/fleet-usage.md`,
  `test/fleet.test.ts`, `test/calotype-backend.test.ts`,
  `test/fixtures/calotype-stub.ts`. Fork-only fleet operations.
- Local scripts and measurement tooling: `e7e6323` and `0155deb`;
  `scripts/probe-status.mjs`, `package.json` `probe:status`,
  `start:local`, `start:built`, `README.md` local start/upstream split
  sections, `test/package-scripts.test.ts`. Useful locally, not part of the
  generic protocol candidate.
- Rundown show, badges and plan wrappers: `adad84b`; `rundown.cmd`,
  `rundown.ps1`, `rundown.mjs`, `docs/plan.md`, `docs/platforms.json`,
  `docs/badges/progress.svg`, `.github/workflows/badges.yml`,
  `scripts/badges.mjs`, `eslint.config.js` ignores for fork scripts. Never
  commit or propose upstream.
- Live verification docs tied to the local loopback server: `2af670e`,
  `e568e64`; `docs/live-upstream-verification.md`. Local measurement record.
- Fork-only README sections and package/eslint changes for excluded files:
  `0155deb`, `ac3b86d`, `e7e6323`; `README.md`, `package.json` local scripts,
  `eslint.config.js`. Keep upstream metadata unchanged in the candidate.

## Minimal upstream PR

1. Branch from `upstream/master` at `6da54b7` (or the current upstream head
   when the PR is actually opened). Do not cherry-pick whole fork commits:
   `ef68515`, `0155deb`, `ac3b86d`, `e7e6323` mix generic work with fork-only
   config/auth/CORS/metrics/fleet/docs. Apply only the generic files above, or
   clean commits carrying only those files.
2. Adapt the generic code to the upstream baseline: use the existing
   `BASE_URL` constant instead of fork `config.ts`/`getConfig()`, make
   `UpstreamClient` default its base URL to `BASE_URL`, keep upstream
   `main.ts` and `server.ts` (Hono, default `logger()`/`cors()`), and add only
   the new image routes to `server.ts`. Do not import config, auth,
   request-log, metrics, version or fleet modules.
3. Include the focused tests (`chat`, `chat-transport`, `chat-418`,
   `upstream-client`, `sessions`, `status`, `models`, `prompt`, `images`,
   `images-route`, `fake-upstream`) and the fake-upstream/route-harness
   fixtures. Add only the `test`/`typecheck` package scripts and the tsconfig
   exclude needed to run them; no new runtime dependency.
4. Run `pnpm install` (lockfile unchanged), then `pnpm test`, `pnpm typecheck`
   and `pnpm lint` on the candidate branch. Confirm the tree has no fork-only
   files and `git log upstream/master..upstream-candidate` carries only the
   candidate commit(s).
5. Open the upstream PR only after owner approval. The PR body should name the
   generic behaviour (VQD hash/legacy handshake, bounded refresh, upstream
   client queue/timeout/retries, streaming typed errors/fallback, images,
   model metadata, header fix), the focused tests and the known risks above.
   Never push to `ericc-ch/duck-ai-api` and never open the upstream PR from
   this run.

## Candidate branch record

Created on 2026-12-22 from `upstream/master`
(`6da54b7b9fbf7d561509bccb0b349f78b1377f54`, tag `v0.0.7`), with `master`
left untouched at `e568e64`:

- Branch: `upstream-candidate` (local only; not merged, not pushed to
  upstream, and no upstream PR opened)
- Commit list (`git log --oneline upstream/master..upstream-candidate`):
  - `b36b248` feat: add VQD handshake, streaming, images and model compatibility
- Full commit: `b36b248cec849e7b28646f3476cce31f1f87f582`
- Files changed: 34 files, 3832 insertions, 184 deletions. Generic source,
  focused tests, the fake upstream fixture, protocol notes and the minimal
  test/typecheck scripts only. No `src/config.ts`, `src/lib/auth.ts`,
  `src/lib/request-log.ts`, `src/lib/metrics.ts`, `src/lib/version.ts`,
  `fleet/`, `rundown.*`, `docs/plan.md`, or fork-only docs/tests.
- Adaptations from the fork: `src/lib/constants.ts` exports `BASE_URL` plus
  the queue/timeout/retry constants; `src/services/upstream/client.ts` and
  `instance.ts` default to `BASE_URL` instead of fork config;
  `src/server.ts` keeps the upstream Hono/default CORS/logger baseline and
  adds only the image routes; `package.json` adds only `test` and
  `typecheck`; `tsconfig.json` excludes `dist` and `node_modules`.

Test output on the candidate branch (run from the worktree at
`b36b248`):

```text
$ pnpm test
ℹ tests 65
ℹ suites 0
ℹ pass 65
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 1076.2301
$ pnpm typecheck
exit 0
$ pnpm lint
exit 0
```

How to open the upstream PR later (only after owner approval; not done in
this run):

1. Push the candidate branch to a contributor fork, for example
   `git push origin upstream-candidate` (origin is
   `seven-lynx/duck-ai-api`). Never push it to `upstream`
   (`ericc-ch/duck-ai-api`).
2. Open one PR from the fork branch to `ericc-ch/duck-ai-api:master` with a
   title such as `feat: add VQD handshake, streaming, images and model
   compatibility`, and a body naming the generic behavior, focused tests,
   known risks and the absence of runtime dependency changes. Use the
   upstream repository only when opening, after approval.
3. Re-run `pnpm test`, `pnpm typecheck` and `pnpm lint` on the branch before
   requesting review.

## Open risks for a maintainer review

- Live upstream 418 rejection semantics remain unverified; fresh tokens still
  returned 418 in the recorded probe.
- `x-vqd-hash-1` is opaque and may require derivation in future upstream
  changes; tests only prove the client contract.
- Fallback, queue, retry and timeout defaults are policy choices.
- `/v1/models` response fields are additive but could affect strict schemas.
- Typed error mapping changes local HTTP status/body details from the old
  generic 500 error path.
- Protocol docs reflect a 2026-12-22 measurement and can age.
