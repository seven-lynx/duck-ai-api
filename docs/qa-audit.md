# QA audit

Audited on 2026-12-22 at master commit bdf8ff1 (after PR #10), Node v24.24.0, Windows.
No live upstream request was made; findings come from reading `src/`, `test/`, `scripts/` and
`fleet/`, running the local suite, and running temporary local probes that were removed before
commit.

## Baseline

| Command | Result |
| --- | --- |
| `pnpm test` | tests 105, pass 105, fail 0, cancelled 0, skipped 0, todo 0 |
| `pnpm typecheck` | exit 0 |
| `pnpm lint` | exit 0 |

All pass counts above are from the 2026-12-22 run of this commit; no live upstream pass is claimed.

## Test matrix

Cells name the test file and test that covers the behavior. "Gap" points to a finding below.

| Area | Happy | Boundary | Negative | Recovery |
| --- | --- | --- | --- | --- |
| `GET /health` | `test/health.test.ts` "built server answers /health on an ephemeral port" (status, version, modelCount, queueDepth, queueMax) | `test/metrics.test.ts` "queue and session gauges follow an in-flight request" checks live queueDepth/queueMax | `test/route-contract.test.ts` "returns 503 when the health subsystem fails" | server smoke test starts built server on ephemeral port |
| `GET /v1/models` | `test/models.test.ts` catalogue/flags/aliases; `test/health.test.ts` "built server still answers /v1/models"; `test/route-contract.test.ts` "/models alias" | `test/models.test.ts` aliases, case and whitespace (`"LLAMA"`, `"  mistral  "`), upstream ids | `test/models.test.ts` "rejects unknown model names and aliases" (unit); `test/route-contract.test.ts` "returns 503 when the model catalogue cannot load" | not applicable |
| `POST /v1/chat/completions` non-streaming | `test/chat.test.ts` "returns a non-streaming JSON chat completion"; `test/route-contract.test.ts` `/chat/completions` alias | `test/chat.test.ts` "rejects invalid chat requests with a 400 error" covers empty messages, bad JSON, unknown model; `test/route-contract.test.ts` "rejects invalid chat payload shapes with 400" covers non-object body, missing/blank/non-string model, missing/non-array messages, non-object items, invalid role, non-string content and non-boolean stream | malformed chunk -> 502 in `test/chat.test.ts`; `test/route-contract.test.ts` "maps upstream chat statuses to local error contracts" covers 400/404/422 -> 400, 408/500 -> 503, 403 -> 502 and status endpoint 400/500 mappings | retry 503, 418 refresh, 429 Retry-After, model fallback in `test/chat.test.ts` and `test/chat-418.test.ts`; truncated stream without `[DONE]` -> 502 in `test/chat-truncated.test.ts`; abort-before-response and non-streaming client abort -> 499 in `test/route-contract.test.ts` |
| `POST /v1/chat/completions` streaming | `test/chat.test.ts` "streams SSE chunks with OpenAI shape and a stop finish reason" | `test/chat.test.ts` non-streaming `stream` omitted/false; `stream` type validation in `test/route-contract.test.ts` | malformed chunk -> SSE error event in `test/chat.test.ts`; truncated stream -> flushed chunk and SSE error in `test/chat-truncated.test.ts` | client abort closes upstream in `test/chat-transport.test.ts`; 418/429 shared refresh and fallback in `test/chat-418.test.ts` |
| `POST /v1/images/generations` | `test/images-route.test.ts` markdown data URI -> `b64_json`; URL image; `/images/generations` alias; `response_format: "url"` | `test/images-route.test.ts` "rejects invalid prompts, sizes, models and formats with 400" (empty prompt, size, n, model, format, bad JSON) | `test/images-route.test.ts` "reports 502 when the chat reply has no image"; `"b64_json"` with a URL-only reply -> 502 in "reports 502 when b64_json is requested but upstream returns a URL"; timeout -> 504; upstream 503 -> 503 | `test/images-route.test.ts` "refreshes the session once on an image-route 418/429 and retries"; abort-before-response -> 499; URL plus `b64_json` now errors explicitly (G4 fixed) |
| Image parsing (`src/lib/images.ts`) | `test/images.test.ts` "parses markdown, html, bare data URI and bare image URLs in order" | dedupe and ordering asserted in same test; `test/images.test.ts` "returns the first inline image" | `test/images.test.ts` "ignores non-image links and malformed data URIs" | `test/images.test.ts` "converts a parsed image to the requested OpenAI shape"; URL result with `b64_json` throws in "rejects a URL image when b64_json is requested" |
| Sessions (`src/lib/sessions.ts`) | `test/sessions.test.ts` create/get/refresh/token header | TTL exact boundary (`now = ttl` expires), 30 min default, LRU eviction | missing session rejects in `test/sessions.test.ts`; 429 once without looping | 418 refresh once and shared refresh budget in `test/sessions.test.ts` and `test/chat-418.test.ts`; first 418/429 body cancel in `test/sessions.test.ts` "cancels the first 418/429 response body before refreshing and retrying" |
| Upstream client retry/queue/timeout | `test/upstream-client.test.ts` retries 503/500 with backoff `[10, 20]` | four in-flight limit with queue drain; queue overflow with Retry-After | exhausted statuses and network failures; timeout with `retries: 0` -> 504 | timeout retry behavior is G1; 408 retry in `test/upstream-client.test.ts` and abort-while-queued in `test/upstream-client-abort.test.ts` |
| Status/VQD handshake | `test/status.test.ts` 200 with `x-vqd-hash-1`; `test/chat.test.ts` sends hash header | prefers `x-vqd-4` when both headers present; keeps older `x-vqd-4` | `test/status.test.ts` missing both headers -> typed 502, one request, secrets not logged; route walks bounded fallback in `test/chat.test.ts` | 418 token rotation in `test/chat.test.ts` and `test/chat-418.test.ts` |
| Safety: auth/CORS/logs | `test/safety.test.ts` bearer extract/match; open routes without key; CORS allow/block/preflight | lowercase `bearer`, extra spaces, trailing query values; `test/metrics.test.ts` `/metrics` requires bearer | wrong bearer 401 with `WWW-Authenticate`; cross-origin without allowlist gets no header | `test/safety.test.ts` logs redacted path/model and no prompt/query secret; `test/request-log.test.ts` covers control-character cleaning, truncation and inbound `x-request-id`; `test/headers.test.ts` covers header helpers |
| Config / CLI entry | `test/config.test.ts` defaults, env, file, merge order, loopback guard, `--print-config` | port range, invalid booleans/URLs/origins, config file JSON errors, redaction of apiKey | non-loopback `--host 0.0.0.0` rejected; missing config file rejected | `test/health.test.ts` built server smoke; `test/config.test.ts` "--print-config honors direct --port and --verbose flags"; `test/package-scripts.test.ts` start scripts; `test/version.test.ts` fallback `0.0.0` |
| Fleet/client scripts | `test/fleet.test.ts` provider config matches catalogue; helper chat; bearer/429; CLI prompt; `test/calotype-backend.test.ts` graph extraction, probes, forward, idempotent prompt id, URL image, loopback guard | `test/calotype-backend.test.ts` mapSize fallback to `auto`, bad graph, missing history/view; `test/fleet.test.ts` invalid args | `test/calotype-backend.test.ts` Duck 500 -> 502, invalid prompt -> 400; `test/fleet.test.ts` missing prompt/unknown option -> exit 2 | `test/calotype-backend-errors.test.ts` covers body 400/413, CLI errors, timeout/unreachable/non-PNG/URL failures; `test/duck-client-errors.test.ts` covers timeout/network/non-JSON/text HTTP, stdin, `--json`, help and empty option values (G5 fixed) |
| `scripts/probe-status.mjs` | `test/probe-status.test.ts` `--help` and `--json` status/header/shape output; `shapeOf` describes structure without leaf values | invalid arguments exit 2 without a fetch; non-JSON and malformed JSON body shapes | request failure exits 1 in human and JSON modes; no cookie, VQD or response leaf values printed | `hasVqdHash1` exposed beside `hasVqd4` (decision in G5) |
| `scripts/badges.mjs` | `test/badges.test.ts` states/colors, measure, deterministic SVG, `badgesOf`; `test/badges-render.test.ts` render write/keep/update and `--check` exit 0 | progress boundaries, state overrides, `--check` missing/stale/orphan, `main` help/unknown flag | refusals for bad ids, duplicate ids, `progress` id, invalid state/color, unmeasurable text, missing or invalid entry exit 2 | idempotent bytes; `--check` exits 0/1/2 and does not write |
| Fake upstream fixture | `test/fake-upstream.test.ts` status, SSE chat, request capture, 404 | `vqdHeader: "x-vqd-hash-1"` and `null` options used by route tests | unknown route 404 | `vqdSequence` and `chatResponses` drive route recovery tests |

## Coverage gaps and findings

### G1 - High (fixed in step 02): timeouts are retried, contradicting the documented 30s 504 budget

`src/services/upstream/client.ts:221-231` catches every fetch failure except `QueueOverflowError`
and an externally aborted signal, then retries until `retries` is exhausted. `UpstreamTimeoutError`
is therefore retried. With the production defaults (`timeoutMs: 30000`, `retries: 2`,
`retryDelayMs: 250`) one stalled request can take three timeout windows plus backoff, about
90.75s before returning 504. `README.md` says "Upstream timeout 30s ... The request gets HTTP 504"
and lists retries on "408/5xx"; `docs/fleet-usage.md` says "Timeout | HTTP 504 after the 30s
upstream timeout". The only timeout test, `test/upstream-client.test.ts` "times out a stalled
upstream request", sets `retries: 0`, so the gap is hidden.

Reproduction (temporary local probe, removed): `UpstreamClient` with `timeoutMs: 20, retries: 2,
retryDelayMs: 0` against an abort-only fake fetch made 3 fetch calls and took 116ms before
throwing `UpstreamTimeoutError`.

Fix: `src/services/upstream/client.ts` now rethrows `UpstreamTimeoutError` from
`requestWithRetries` without retrying, so a timeout returns 504 after one timeout window.
Regression test: `test/upstream-client.test.ts` "does not retry a timed-out upstream request"
asserts one fetch call, no retry sleep and a 504 error while `retries: 2` is configured.

### G2 - High (fixed in segment 12): upstream stream ending without `[DONE]` is accepted as success

- Non-streaming: `src/routes/chat-completions/route.ts:151-181` loops until the async generator
  ends and returns HTTP 200 with `finish_reason: "stop"` even when `[DONE]` was never seen.
- Streaming: `src/routes/chat-completions/stream.ts:100-112` buffers the previous chunk and only
  writes it on the next chunk or in `writeDone`; if the upstream closes without `[DONE]`, the
  last buffered chunk is never sent and the SSE response ends empty.

Reproduction (temporary local probe, removed) against `test/fixtures/fake-upstream.ts` with one
chunk and no `[DONE]`: non-streaming returned HTTP 200 with content `"partial"`; streaming
returned HTTP 200 with an empty body. All current chat tests either include `[DONE]` or fail
before the end of the stream.

Fix: `src/routes/chat-completions/route.ts` now tracks `[DONE]` and throws
`UpstreamResponseError` (HTTP 502) when the upstream stream ends without it.
`src/routes/chat-completions/stream.ts` flushes the last buffered chunk and writes an SSE
`error` event when the stream ends without `[DONE]`. Regression tests:
`test/chat-truncated.test.ts` "returns 502 when a non-streaming upstream stream ends without
[DONE]" and "flushes the last chunk and sends an SSE error when the stream ends without [DONE]".

### G3 - Medium (fixed in `13-fix-f3-cancel-the-first-418-429-response-body-be/01-fix-f3-cancel-the-first-418-429-response-body-be`): first 418/429 response body is not discarded before session refresh

`src/lib/sessions.ts:192-207` reads the first response status, then refreshes and retries without
cancelling the first response body. Repeated 418/429 responses can retain sockets/response bodies
until GC. No test asserts cancellation of the first response.

Fix: `requestWithSessionRefresh` in `src/lib/sessions.ts` now cancels the first 418/429 response
body before refreshing the token and retrying, ignoring cancellation errors; a failure response
returned to the caller (second 418/429 or spent refresh budget) is left for the caller to
cancel. Regression tests: `test/sessions.test.ts` "cancels the first 418/429 response body
before refreshing and retrying" observes `body.cancel()` before refresh and retry,
"still refreshes when cancelling the first body fails" covers a rejecting cancel, and
"returns a failure body without cancelling it when the refresh budget is spent" covers the
returned failure.

### G4 - Medium (fixed in `14-fix-f4-return-an-error-or-handle-b64-json-when-u/01-fix-f4-return-an-error-or-handle-b64-json-when-u`): `response_format: "b64_json"` with a URL image returned `url`

`src/lib/images.ts:99-107` returns `{ b64_json }` only when the parsed image is base64; when the
upstream reply contains an image URL and the request asked for `b64_json`, it falls through to
`{ url }`. `test/images.test.ts` only checks URL conversion with no format or `"url"`, and
`test/images-route.test.ts` only asks for `"url"` or `b64_json` with a base64 image. This is a
real response-shape gap for OpenAI-compatible clients asking for base64.

Fix: `imageToOpenAI` in `src/lib/images.ts` now throws `UpstreamResponseError` (HTTP 502,
`upstream_error`) with a message naming `b64_json` and the URL-only image when `response_format`
is `"b64_json"` and the parsed image is a URL. Base64 images and default/`"url"` requests keep
their existing shapes. Regression tests: `test/images.test.ts` "rejects a URL image when b64_json
is requested" asserts the typed 502 error, and `test/images-route.test.ts` "reports 502 when
b64_json is requested but upstream returns a URL" asserts the route response.

### G5 - Medium/Low (fixed in `15-fix-f5-add-focused-cli-and-error-path-tests/01-fix-f5-add-focused-cli-and-error-path-tests`): CLI scripts and some fleet error paths have no tests

- `scripts/probe-status.mjs`: no test references it (`git grep` finds only docs); argument
  parsing (`--base-url`, `--timeout-ms`, unknown flag), `shapeOf`, human/JSON output, failure exit
  1 and secret redaction are unverified. It also reports only `hasVqd4` even though current
  upstream uses `x-vqd-hash-1` (docs mention the header names, so the probe is still diagnostic,
  but the JSON key is misleading).
- `scripts/badges.mjs`: no test references it; the pure renderer/CLI has no suite coverage.
- `fleet/calotype-backend.mjs`: `readJsonBody` 1MB 413, invalid JSON 400, CLI `main`/`parseArgs`,
  timeout/unreachable/non-PNG response paths are untested.
- `fleet/duck-client.mjs`: timeout and network `DuckClientError` mapping, stdin prompt, `--json`
  output and empty option values are untested.

Decision on `hasVqdHash1`: the probe JSON (and human report) should expose `hasVqdHash1`
alongside `hasVqd4`. Current upstream answers with `x-vqd-hash-1`, the client already reads
either header, and the probe's job is to report handshake reachability. The field is a presence
boolean derived from `response.headers.has("x-vqd-hash-1")`; header values, tokens and cookies
are still never printed.

Fix: `scripts/probe-status.mjs` now returns `hasVqdHash1` in its JSON result and prints an
`x-vqd-hash-1 present/missing` line in human output, with the usage/header comments and
`docs/fleet-calotype-measurement.md` describing both headers. Focused tests:
`test/probe-status.test.ts` covers `shapeOf`, `--help`, invalid arguments (exit 2), JSON and
human output, both header booleans and header names, no-secret output (cookie, VQD and response
leaf values absent), request failure (exit 1) and non-JSON/malformed body shapes.
`test/badges.test.ts` and `test/badges-render.test.ts` cover the pure renderer helpers, all
refusals, deterministic/escaped SVG, `badgesOf` ordering and state overrides, render
write/keep/update, `--check` missing/stale/orphan exits 0/1/2 and `main` flags.
`test/calotype-backend-errors.test.ts` covers invalid JSON 400, oversized body 413, Duck
timeout/unreachable to 504/502, non-PNG/empty/malformed replies to 502, image URL non-ok,
timeout, network error and data URLs, plus CLI `main` help, argument and startup errors.
`test/duck-client-errors.test.ts` covers empty option values and extra positionals,
`resolveOptions` validation, timeout/abort/network/non-JSON/text HTTP `DuckClientError` mapping,
`extractContent` refusal, stdin prompt, `--json` output, help and runtime failure exit 1.

### G6 - Low/Medium (fixed in `16-fix-f6-expand-route-and-error-contract-tests/01-fix-f6-expand-route-and-error-contract-tests`): route and error-contract edge cases

- `errorFromUpstreamResponse` mappings for upstream 400/404/422 -> local 400, 408 and 5xx -> 503,
  other statuses -> 502 are not route-tested; `parseRetryAfter` HTTP-date/invalid values and
  unknown-error `toApiError` -> 500 are untested.
- Images route uses the shared session-refresh path but has no 418/429 or upstream 503 test.
- Chat request validation lacks route tests for non-object body, missing/blank `model`,
  non-array/empty `messages` items, invalid `role`, non-string `content` and non-boolean `stream`.
- `/chat/completions` and `/models` aliases are not route-tested (only `/v1/...` and
  `/images/generations`).
- Abort-before-response (499), non-streaming client abort, `/health` 503 and `/models` route 503
  are untested.
- `src/lib/request-log.ts` control-character/truncation behavior and inbound `x-request-id`
  handling are untested; `src/lib/headers.ts` and `src/lib/version.ts` fallback value `0.0.0`
  have no direct unit tests.

Fix: `src/server.ts` wraps `/health` in a catch that returns the documented 503 `server_error`
when a subsystem cannot be read. `test/errors.test.ts` covers every
`errorFromUpstreamResponse` mapping (400/404/422 -> 400, 408/5xx -> 503, 418/other -> 502,
429 -> 429 with Retry-After), `parseRetryAfter` seconds/HTTP-date/invalid values,
`toApiError` unknown errors -> 500 and `errorResponse` shapes. `test/route-contract.test.ts`
covers all chat payload validation cases, the `/chat/completions` and `/models` aliases,
upstream chat status mappings, status endpoint 400/500 mappings, abort-before-response (499),
non-streaming client abort, `/health` 503 and `/models` 503. `test/images-route.test.ts` covers
image-route 418/429 refresh, exhausted upstream 503 and abort-before-response. `test/upstream-client.test.ts`
covers 408 retry and `test/upstream-client-abort.test.ts` covers abort-while-queued.
`test/request-log.test.ts` covers control-character cleaning, field truncation and inbound
`x-request-id`; `test/headers.test.ts` covers cookie/random header helpers; `test/version.test.ts`
covers package version reading, invalid-version walking and the `0.0.0` fallback;
`test/config.test.ts` covers direct `--port`/`--verbose` flags.

## Top fixes ranked by user impact

1. **F1 (G1, fixed in `11-qa-audit/02-qa-fix-gap`)**: stop retrying `UpstreamTimeoutError` in
   `requestWithRetries` so the documented 30s -> 504 budget holds and one slow upstream does not
   consume three slots and 90s. Regression test added in `test/upstream-client.test.ts`.
2. **F2 (G2, fixed in `12-fix-the-next-qa-gap-in-docs-qa-audit-md-starting/01-fix-the-next-qa-gap-in-docs-qa-audit-md-starting`)**:
   detect an upstream stream that ends without `[DONE]` and surface an error (non-streaming
   502, streaming SSE error), and flush the last buffered chunk rather than returning silent
   partial success or an empty stream. Regression tests added in `test/chat-truncated.test.ts`.
3. **F3 (G3, fixed in `13-fix-f3-cancel-the-first-418-429-response-body-be/01-fix-f3-cancel-the-first-418-429-response-body-be`)**:
   cancel the first 418/429 response body before refreshing and retrying, with regression tests
   in `test/sessions.test.ts` observing `body.cancel()`.
4. **F4 (G4, fixed in `14-fix-f4-return-an-error-or-handle-b64-json-when-u/01-fix-f4-return-an-error-or-handle-b64-json-when-u`)**:
   return an explicit 502 `upstream_error` when `response_format: "b64_json"` meets a URL-only
   upstream image instead of silently returning `url`, with route and unit coverage.
5. **F5 (G5, fixed in `15-fix-f5-add-focused-cli-and-error-path-tests/01-fix-f5-add-focused-cli-and-error-path-tests`)**:
   focused CLI tests for `scripts/probe-status.mjs` (including no-secret output and exit codes),
   `scripts/badges.mjs`, and the untested `calotype-backend`/`duck-client` error paths, with the
   probe JSON now exposing `hasVqdHash1` alongside `hasVqd4`.
6. **F6 (G6, fixed in `16-fix-f6-expand-route-and-error-contract-tests/01-fix-f6-expand-route-and-error-contract-tests`)**:
   expand route/error-contract tests: upstream status mappings, payload validation, aliases,
   image-route session/upstream failures, abort paths, `/health` and `/models` 503 responses,
   and log redaction boundaries, with direct headers/version helper tests.

## Status

- F1 fixed in `src/services/upstream/client.ts` with regression test in
  `test/upstream-client.test.ts`; the step Verify (`pnpm test`) proves the suite stays green.
- F2 fixed in `src/routes/chat-completions/route.ts` and `src/routes/chat-completions/stream.ts`
  with regression tests in `test/chat-truncated.test.ts`; the step Verify (`pnpm test`) proves
  the suite stays green.
- F3 fixed in `src/lib/sessions.ts` with regression tests in `test/sessions.test.ts`; the step
  Verify (`pnpm test` and the docs check) proves the suite stays green.
- F4 fixed in `src/lib/images.ts` with regression tests in `test/images.test.ts` and
  `test/images-route.test.ts`; the step Verify (`pnpm test` and the docs check) proves the suite
  stays green.
- F5 fixed in `scripts/probe-status.mjs` (adds `hasVqdHash1`, decision above) with tests in
  `test/probe-status.test.ts`, `test/badges.test.ts`, `test/badges-render.test.ts`,
  `test/calotype-backend-errors.test.ts` and `test/duck-client-errors.test.ts`; `pnpm test`
  reports tests 149, pass 149, fail 0, and `pnpm typecheck` and `pnpm lint` exit 0.
- F6 fixed in `src/server.ts` (health 503 failure path) with tests in `test/errors.test.ts`,
  `test/route-contract.test.ts`, `test/images-route.test.ts`, `test/upstream-client.test.ts`,
  `test/upstream-client-abort.test.ts`, `test/request-log.test.ts`, `test/headers.test.ts`,
  `test/version.test.ts` and `test/config.test.ts`; `pnpm test` reports tests 190, pass 190,
  fail 0, and `pnpm typecheck` and `pnpm lint` exit 0.
