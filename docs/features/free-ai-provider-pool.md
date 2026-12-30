# Feature plan: free-AI provider pool

**Date:** 2026-12-23 - **Stage:** 5 (Shape)
**Inputs:** the feature package (research, design, red team, account list) kept in the
coordinator workspace under `reports/`. This file is the tracked plan; the carved segment is
`.rundown/segments/18-free-ai-provider-pool/`.

## User, problem, outcome

One operator (7 Lynx) wants to make image editions in Calotype and short videos in ClipSpindle
without paying per model or owning every GPU. Today Calotype can call ComfyUI or a single duck.ai
lane; ClipSpindle can call mock or one local program. Outcome: a local, loopback-only provider pool
in `duck-ai-api` that exposes free official API providers behind its OpenAI-compatible routes;
Calotype uses it for images and records which provider/model made each image; ClipSpindle uses a
thin driver for scene generation and records the winning provider/model per scene; one repeatable
benchmark ranks providers by success, latency and critic quality.

## Non-goals (with reasons)

- **No new shared repo now** - `duck-ai-api` already owns the loopback OpenAI-compatible surface,
  sessions, queue, model catalogue and probes; splitting it would duplicate tested code.
- **No consumer chat-window automation by default** - ToS and liability risk already named in
  `duck-ai-api/docs/plan.md:7-8`. `duck` stays opt-in only; no scraping new web UIs.
- **No rewind.ai integration until verified** - its API, token pool and ToS were Cloudflare-blocked
  on 2026-12-23; it is an owner-confirmed discovery item, not a planned provider.
- **No mid-video provider rotation by default** - different video models break motion/style
  consistency; default is failover on failure, with opt-in rotation for independent scenes.
- **No paid APIs or paid plans in the free pool** - paid tiers, purchases and commercial licenses
  are owner decisions.
- **No new GUI, settings panel, key form or provider picker** - ClipSpindle's local page is
  read/trigger only and Calotype has no GUI; provider choice belongs in CLI/config.
- **No automated account creation, multi-account rotation, or free-limit evasion.**
- **No async video claims in the first slice** - only an image gateway slice is shaped here; video
  needs a separate timeboxed spike once a real free video API is verified.

## Contract

### Gateway (`duck-ai-api`, loopback `127.0.0.1:4141`, default)

- **MUST** keep existing `/health`, `/v1/models`, `/v1/chat/completions` and
  `/v1/images/generations` working; existing `duck` config still works with no provider configured.
- **MUST** add provider entries behind one registry interface; first-slice providers: `pollinations`
  (keyless free image route: 1 image / 45 s per IP, 768x768) and `cloudflare` (free neurons/day,
  free image models only). Each provider record carries id, capabilities, official/unofficial tier,
  commercial/watermark flags, enabled/priority, and a verified date.
- **MUST** accept `model: "pool/image"` or `"<provider>/<model>"` on image generation. A pinned
  provider **MUST NOT** silently fall back to another. `pool/image` fails over on `429` (honouring
  `Retry-After`), `402`/quota-exhausted, `502/503/504`, network errors, or two consecutive failures.
- **MUST** return resolved `provider`, `model`, `failover_from` (array), `commercial` and
  `watermark` in image responses, and expose ready/cooling/exhausted/unconfigured counts in
  `/health` without creating a socket bound beyond loopback.
- **MUST** list `pool/image` and every configured provider model in `/v1/models` with the provider
  as owner and its license facts, so a consumer discovers the pool instead of hardcoding a name.
- **MUST** keep credentials in environment variables only. `duck-ai-api.config.json` holds
  non-secret provider policy only; config errors and `--print-config`/logs **MUST NOT** echo keys.
- **MUST** support an async video contract before any video provider is added: submit -> job id,
  status/poll, cancel, fetch asset, with timeout and error shape. This is not part of slice one.

### Calotype (image consumer)

- **MUST** consume the gateway through the existing `duck` engine/URL (`src/engine/choose.js`).
  Keep `duck.model` = `pool/image` as the first-slice selection; an optional `pool` alias is only
  added if config copy proves confusing.
- **MUST** record `provider`, `resolvedModel` and `failoverFrom` in each image sidecar and show the
  provider on the step line; existing ComfyUI and duck-only runs remain unchanged.
- `calotype doctor --live` **MUST** report pool readiness and refuse a provider marked
  non-commercial/visible-watermark unless the operator accepts the license; offline doctor remains
  socket-free.

### ClipSpindle (video/image consumer)

- **MUST** keep `BACKEND_NAMES = ['local','mock']` unchanged. A provider is a driver program, not a
  new backend type. Document the `local.model.file` descriptor path (`pool.json`, versioned,
  gateway URL, modality, allowed providers, policy, no secrets) and validate it in `validate`.
- **MUST** accept one optional driver stdout JSON record `{"model","software"}` (alongside
  `fraction`/`cost`) and record the winning provider/model per scene; old drivers remain valid.
- **MUST NOT** require a new GUI control; the local page's existing scene/step/job views show the
  provider/model and error reason. WCAG fixes in `gui/index.html` are a separate small UI slice.
- **MUST** keep failover the default; opt-in per-scene rotation is allowed only for scenes that
  are visually independent.

### Benchmark

- `duck-ai-api` gets a read-only `scripts/bench-pool.mjs`: fixed prompt/size/seed grid, at least two
  repeats, records failures/timeouts/429s, latency, bytes, model, source and date; optional local
  vision-critic rubric. A provider with zero successes is unranked. Pacing respects free-tier limits;
  no paid API is compared as a free provider.

## UX reference

Stages 3 specifies exact CLI and ClipSpindle page copy and state behavior: empty/unconfigured,
gateway offline, queued, generating, rate-limited, quota-exhausted, failed-over, all-providers-down,
license/watermark refusal, cancel/recovery and success. The UX is plain ASCII, no color-only state,
WCAG 2.2 AA for the existing page; no new controls are added.

## Risks

| Risk | Cheapest test / timebox |
|---|---|
| Free tiers change or vanish | Run the fixed benchmark once per slice against the pinned provider set; record date; 30 min before each slice |
| ToS/non-commercial/watermark violation | Owner reads each provider's terms at signup; `commercial`/`watermark` fields gate output; do not enable chat-window providers by default |
| Benchmark misleading | Fixed grid + repeats + failure-inclusive report; one fixture test; 30 min |
| Cross-provider video style drift | Keep video rotation out of slice one; treat as spike; per-project only if ever used |
| Secret leak through config/log | `--print-config` and error-path tests with a fake key; one unit test |
| ClipSpindle descriptor breaks local models | Validate old projects + new descriptor with `node --test`; one test; 30 min |

## Verification (shape-level checks to become segment steps)

| Req | Test / command | Environment |
|---|---|---|
| Gateway pool/image + metadata from two fake providers | new test in `duck-ai-api` (node --test); fails if fallback metadata missing | local/CI |
| 429/402/5xx failover and pinned no-fallback | fake-upstream test; check `Retry-After`, cooldown, `failover_from` | local/CI |
| Secrets not echoed | test `--print-config` and error messages with fake env key | local/CI |
| Benchmark deterministic fixture | `node scripts/bench-pool.mjs --mock-fixture ...`; fixed output table/JSON | local/CI |
| Calotype sidecar provenance | `node --test test/sidecar.test.js` (new/updated) + example run | local |
| ClipSpindle validates descriptor and records provider | `node --test test/local.test.js` + old-driver compatibility test | local |
| Existing suites unchanged | `npm test` in `duck-ai-api`; consumer test suites | local/CI |

## First slice

**Gateway image pool only, in `duck-ai-api`:** provider registry for `pollinations` (keyless) and
`cloudflare` (fake key in tests + optional live key), `pool/image` and pinned selection, failover
on 429/402/5xx/network with cooldown, response metadata, `/health` summary, fake-upstream tests,
and `scripts/bench-pool.mjs --mock-fixture`. After that passes, the Calotype provenance slice, then
the ClipSpindle driver descriptor slice. Video is a timeboxed spike after at least one official free
video API is verified.

## Release / docs / decisions

- `duck-ai-api`: new provider modules, endpoints and benchmark; bump package version, update README,
  docs/plan and model catalogue. Calotype/ClipSpindle: changelog + user-doc updates for new config
  fields and recorded provenance; no migration or new runtime dependency.
- Owner decisions requested before build and answered on 2026-12-23: commercial output required;
  red-team changes accepted; target the top 8 accounts from the account list; rewind.ai on hold
  pending an API/terms check from the account dashboard.
- Carved: `18-free-ai-provider-pool` (gateway image pool first slice).

<!-- open-items -->
- Calotype provenance slice (sidecar provider/resolvedModel/failoverFrom, doctor pool readiness) - opens when the gateway slice passes
- ClipSpindle driver descriptor slice (`pool.json`, validate, provider per scene) - opens when the gateway slice passes
- Video: async submit/poll/cancel/fetch contract plus a verified free video provider - opens when a free video API passes a live check
- Owner: create the top 8 accounts and store each key through the Bosun credential system - opens when keys exist there
- Owner: rewind.ai API, token pool and terms check from the account dashboard - opens when the dashboard shows them
<!-- /open-items -->
