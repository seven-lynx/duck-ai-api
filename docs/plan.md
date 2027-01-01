# duck-ai-api

User: 7 Lynx, running fleet agents and local tools that need a free, local OpenAI-compatible text and image endpoint.
Problem: duck.ai gives several free models and GPT image output, but only behind a chat UI; a local wrapper must keep sessions alive, survive 418/429 and upstream breaks, and expose a stable OpenAI surface so agents can use it without a paid key. Outcome test: a local client can list models, stream a chat reply, and generate one image through localhost using one documented endpoint.
Appetite: two working days for the working service and test suite; further work only after fleet use proves value.

## Segment 22: package-metadata-points-at-this-repo

`package.json` still advertises the upstream fork as its home: `homepage`, `bugs` and `repository.url` all name `ericc-ch/duck-ai-api`, so `npm view duck-ai-api` sends a reader to a page this package is not published from, and a bug report filed from the package lands on a maintainer who did not write it. The fork's own docs already describe the split (`README.md` "Upstream and local changes"), and the manifest contradicts them. This slice makes the manifest say what the repository says, adds the pull request template the repository has always lacked, and proves both with a test that reads the file.

It closed on its gate on 2026-12-31.

## Segment 23: tested-tools-table-claims-are-unbacked-and-ignore-loopback

The README's "Tested Tools Compatibility" table marked Aider, bolt.diy, Page
Assist and Kobold AI Lite "Full" with no date, no method and no test, and it
never said that this server binds loopback only. A reader on a home network
therefore expected a Docker-hosted bolt.diy or a browser extension on another
machine to connect, and it cannot: `src/config.ts` rejects any non-loopback
host at startup. This slice dates and sources the table, names the machine each
tool has to share with the server, and fences all of it with
`test/tested-tools-table.test.ts`.

It closed on its gate on 2026-12-31.

## Segment 24: bump-hono-and-srvx-past-the-high-advisories

`pnpm audit --prod --audit-level high` printed `50 vulnerabilities found` and
`Severity: 5 low | 40 moderate | 5 high` on 2026-12-31: every one of the five
high rows was Hono, resolved at `4.7.4`, with the newest patch line at
`4.12.25` (GHSA-88fw-hqm2-52qc). A dependabot branch for the same bump sat
unmerged. This slice takes the latest release on each current major rather than
a major bump nobody asked for: `hono` `4.13.28` and `srvx` `0.11.22`, whose one
advisory is moderate and patched at `0.11.13`. `test/dependency-floors.test.ts`
holds both floors by reading `package.json` and `pnpm-lock.yaml`, so a later
range edit that reopens an advisory fails the suite instead of an audit nobody
runs.

It closed on its gate on 2026-12-31.

## Segment 25: the-local-gate-has-no-single-command

This repository is private, so it runs no `.github/workflows`, and the only check
between a change and `master` is a command a person runs. `package.json` carried
`lint`, `typecheck` and `test` as three separate scripts and nothing that ran them
together, so the shared instruction "run `npm run check` or the repo's equivalent"
had no equivalent here. This slice adds `pnpm run check`, which chains all three
and stops at the first failure, and `pnpm run check:release`, which runs that and
then `pnpm audit --prod --audit-level high` - the sweep segment 24 added by hand.
`test/package-scripts.test.ts` fails if either script is dropped or loses a chained
leg, and the README and the user guide now name both commands where before they
named none.

It closed on its gate on 2026-12-31.

## Segment 26: the-quickstart-runs-a-package-that-is-not-this-repo

The README and the user guide both opened with `npx duck-ai-api@latest` as the
way to run the project, and that command downloads the upstream fork's published
`0.0.7`, not this repository. Measured on 2026-12-31: `npm view duck-ai-api
repository.url` printed `git+https://github.com/ericc-ch/duck-ai-api.git` and
`npm view duck-ai-api version` printed `0.0.7`, while this tree is that release
plus every segment since. So the first instruction a reader followed installed
code without the `/v1` routes, the queue or the image pool this guide documents
beside it, and neither document said so. Publishing under this fork is an owner
decision, not a code change, so this slice tells the truth instead: both
documents lead with `### Start from a checkout` (`pnpm install`, then
`pnpm start:local`) and place every `npx duck-ai-api` line under
`### The npm package is not this repo`, which names the upstream fork and the
published `0.0.7`. `test/quickstart.test.ts` holds both documents to that shape,
and reads only the document `QUICKSTART_DOCUMENT` names while one step owns one
file.

It closed on its gate on 2026-12-31.

## Segment 27: the-live-acceptance-run-is-nine-days-old

The plan's Done section asks that acceptance checks passed by hand once, and its
evidence table asks for one live image curl, but both pointed at a measurement
dated 2026-12-22 - nine days old on the day this segment ran - and the risk table's
"one live chat request before each release" named no command, so the check was
retyped or skipped. This slice makes it one command: `scripts/acceptance-live.mjs`
walks `/health`, `/v1/models`, one non-streamed chat reply, one streamed chat
reply and one image, prints one JSON line per probe with status, duration and a
shape summary, and exits non-zero when a probe fails. It describes responses by
type and key, so a reply body, an inline image, a cookie or a configured key never
reach the terminal; `test/acceptance-live.test.ts` fails when a probe is dropped
or when any of those values prints, and both leak assertions were seen red with
the leak injected before the guard was trusted.
`docs/live-upstream-verification.md` now carries "The acceptance run of
2026-12-31": five probes, all status 200, exit code 0, measured against the real
upstream, with the 2026-12-22 curl measurements kept below as history.

It closed on its gate on 2026-12-31.

## Segment 28: the-roadmap-does-not-say-what-is-done

The last two lines of this file under `## Roadmap` are the only place a reader can
learn which phase exists and whether it is done, and they are a flat list of
bullets with no status on any of them: `- Add and measure a Calotype image backend
through the local Duck endpoint.` reads the same today as on the day it was
written, though `README.md` has listed the fleet integration under what the fork
ships since segment 20. A reader comparing the two documents cannot tell whether
the roadmap is a record, a wish list or a plan. This slice writes the status into
the roadmap - one status per phase heading and one per row, each naming the
segment or tag that settled it - and puts `test/phase-status.test.ts` under it, so
a row cannot keep a stale status once a later segment lands the work. Phase 6 is
the row that matters: it closed across segments 22 to 27 and said nothing.

It closed on its gate on 2026-12-31.

## Non-goals

- Not building a shared or public service - because it wraps an unofficial free endpoint and would invite abuse and liability.
- Not building a replacement for paid or local models - because code, gates and private data stay with the paid/local lanes.
- Not building browser automation - because the upstream HTTP protocol is enough and a browser would add weight.

## Data
- Session: conversation id, VQD tokens, last used time; owned by the local process; retained for 30 minutes idle; deleted on eviction or restart.
- Model entry: id, aliases, capabilities {chat, vision, image}, fallback list; owned by `models.ts`; kept in source; changed by commit.
- Provider record: id, capabilities {chat, vision, image, video}, official/unofficial tier, commercial and watermark flags, enabled, priority, verified date and credential env var *names*; owned by `src/lib/pool-providers.ts`; non-secret policy lives in config, credential values only in environment variables; changed by commit.
- Pool state: per-provider cooldown deadline or quota-exhausted flag; owned by process memory in `src/lib/pool-image.ts`; deleted on restart.
- Request log: request id, model, status, duration, no prompt or image body; owned by the process log; retained for the process lifetime; deleted on restart.

## Interfaces
### GET /v1/models
- req-1: MUST return the available duck models with id, object and capability flags when the catalogue loads.
- req-7: MUST also list `pool/image` and every enabled provider model whose credentials are present as `<provider>/<model>`, owned by that provider, image-capable, with a pool block naming tier, commercial, watermark, keyless and verified date; an unkeyed or disabled provider contributes no pinned entry.
- Errors: 503 JSON error when the model catalogue cannot load.

### POST /v1/chat/completions
- req-2: MUST stream SSE or return JSON chat completions with OpenAI-shaped choices, and MUST refresh the session on 418/429 once before failing.
- req-3: MUST keep at most 4 concurrent upstream requests and return 429 with Retry-After when the local queue overflows.
- Errors: 400 invalid request; 429 queue or upstream limit; 502 upstream shape error; 503 upstream unavailable; 504 timeout.

### POST /v1/images/generations
- req-4: MUST return one base64 or URL image for a valid prompt when duck.ai image output is available, and MUST report 502 when it is not.
- req-6: MUST accept `model: "pool/image"` and `"<provider>/<model>"`; `pool/image` MUST fail over on 429 (honouring Retry-After), 402/quota, 502/503/504 and network errors with a per-provider cooldown; a pinned provider MUST NOT fall back; responses MUST include provider, resolved model, failover_from, commercial and watermark.
- Errors: 400 invalid prompt, size or model; 429 pool provider rate limited (Retry-After); 502 image missing from upstream; 503 no pool provider ready; 504 timeout.

### GET /health
- req-5: MUST answer 200 with status, version, model count, queue depth and pool counts (ready, cooling, exhausted, unconfigured) while the process accepts requests.
- Errors: 503 when a required subsystem failed to start.

## Risks
| Risk | Assumption | Impact | Cheapest test | Timebox |
|---|---|---|---|---|
| Upstream changes its protocol | duck.ai token/chain stays HTTP only | chat and image routes fail | one live chat request before each release | 10 minutes |
| Image output is not promptable | GPT image mode exists in chat | req-4 impossible | try one image prompt by hand | 15 minutes |
| Rate limits break the free lane | a single session is enough | 429s and retries loop | hit the same model 10 times in a row | 10 minutes |
| The fork lacks tests | upstream code is small enough | silent regressions | add one fake-upstream test before any change | 30 minutes |

## Done
- Acceptance: a fresh local start serves `/health`, `/v1/models`, one streamed chat reply and one image; the queue and retry paths have tests; the README shows the exact start command.
- Definition of done: code merged; tests green; acceptance checks passed by hand once; README runs from an empty checkout.

## Verification
| Req | Test or command | Environment | Evidence |
|---|---|---|---|
| req-1 | `pnpm test -- models` or the models test file | local | test output line with pass count |
| req-2 | `pnpm test -- chat` (fake upstream stream + refresh) | local and ci | test output line |
| req-3 | `pnpm test -- queue` | local and ci | test output line |
| req-4 | `pnpm test -- images` and one live `/v1/images/generations` curl | local | test output and image file path |
| req-5 | `pnpm test -- health` and `curl http://127.0.0.1:4141/health` | local and ci | JSON output quoted |
| req-7 | `node --import tsx --test test\pool-models.test.ts` | local and ci | test output line with pass count |

## First slice
Start the built server on a fake upstream, then prove `/v1/models`, one non-streamed chat reply, one streamed reply, and 429/418 session refresh through tests and curl; no image route yet.

## Roadmap

Each phase carries a status, and each row carries the same status followed by the
segment that settled it. `test/phase-status.test.ts` reads this section alone and
fails when a row loses its status or names no segment.

### Phase 1: Baseline and tests - done
- done: a test runner, lint/build scripts and a fake-upstream fixture, so the fork passes clean - segment 01.
- done: `config.ts` with env/file parsing, a loopback-only host guard and `--print-config` - segment 01.
- done: `/health` with version and queue fields, smoke-started on an ephemeral port - segment 01.

### Phase 2: Sessions, retry and models - done
- done: a bounded session store with TTL and a refresh on 418/429 - segment 02.
- done: the upstream client with timeout, retries and the 4-request concurrency queue - segment 02.
- done: `/v1/models` with capability flags, aliases and fallback chains - segment 02.

### Phase 3: Streaming, errors and images - done
- done: SSE streaming with abort, typed error mapping and Retry-After - segment 03.
- done: `/v1/images/generations` and inline image parsing from chat responses - segment 03.
- done: tests for streaming, retries, fallbacks and image parsing - segment 03.

### Phase 4: Safety and operations - done
- done: optional bearer auth, a CORS allowlist and redacted request logs - segment 04.
- done: `/metrics` queue and session gauges, with the limits table in README - segment 04.
- done: local start scripts and the upstream-contribution split - segment 04.

### Phase 5: Fleet integration - done
- done: the OpenClaw/fleet provider fragment and the dependency-free chat client - segment 05.
- done: the Calotype image backend through the local Duck endpoint, measured on 2026-12-22 - segment 05.
- done: the fleet usage guide, naming when the free lane is allowed - segment 05.

### Phase 6: Free-AI provider pool - done
- done: the provider registry (pollinations keyless, cloudflare env key) with non-secret policy and env-only credentials - segments 18 and 19.
- done: `pool/image` and `<provider>/<model>` on image generation with failover, Retry-After cooldown and provider metadata, with ready/cooling/exhausted/unconfigured counts in `/health` - segments 18 and 19.
- done: the repeatable pool benchmark, `scripts/bench-pool.mjs --mock-fixture` - segment 18.
- done: `pool/image` and each configured provider's models in `/v1/models` with provider ownership, license flags and the verified date - segment 19, kept green by segments 24 to 27.

## Checked, not secrets

- test/safety.test.ts#1f2702be - redaction fixture: the query value is a placeholder, not a credential


<!-- complete-check -->
Checked 2026-12-31: the board is 54 steps across 27 gated segments,
`pnpm run check` answers `tests 266, pass 266, fail 0`, the tree
is clean and `master` matches `origin/master`, and every interface requirement
in this plan has a test. GitHub issues are disabled for the repository, so this
file is the tracker.

The acceptance evidence was remeasured rather than trusted. The 2026-12-22 curl
run was nine days old, so segment 27 added `scripts/acceptance-live.mjs`, which
walks the Done section's acceptance set as one command, and
`test/acceptance-live.test.ts`, which fails when a probe is dropped or when a
reply body, an image or a configured key reaches its output. The run recorded in
`docs/live-upstream-verification.md` under "The acceptance run of 2026-12-31"
printed five probes, all status 200, exit code 0.

<!-- open-items -->
- none open: the release-notes item closed with segment 21, and the acceptance
  run is now one command a release can repeat
<!-- /open-items -->
