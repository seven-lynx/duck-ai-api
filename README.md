# Duck AI API

## Project Overview

A local server that wraps the duck.ai chat API in an OpenAI-compatible surface,
so an editor, an agent or a script can list models, stream a chat reply and
generate an image over `http://127.0.0.1:4141` without a paid key.

Start with [docs/user-guide.md](docs/user-guide.md) for install, every
endpoint and the limits; [CHANGELOG.md](CHANGELOG.md) carries the release notes,
and [docs/plan.md](docs/plan.md) the roadmap, whose phases and rows each
carry a status.

### Start from a checkout

This is the tree the endpoints below describe. From a fresh clone:

```sh
pnpm install
pnpm start:local
```

Or build the bundle once and run the built server (`pnpm build`, then
`pnpm start:built`). [Local start](#local-start) has both commands and the flags
they accept.

### The npm package is not this repo

The package published on npm under this name, `duck-ai-api@0.0.7`, is the
upstream fork published by
[ericc-ch/duck-ai-api](https://github.com/ericc-ch/duck-ai-api). It is not this
tree and carries none of the local work listed under
[Upstream and local changes](#upstream-and-local-changes): no `/v1` routes, no
queue, no image pool. Running it tries the upstream tool; it does not serve this
server:

```sh
npx duck-ai-api@latest
```

With options:

```sh
npx duck-ai-api --port 8080
```

## Command Line Options

The server accepts several command line options:

| Option         | Description                                      | Default          |
| -------------- | ------------------------------------------------ | ---------------- |
| --port, -p     | Port to listen on                                | 4141             |
| --host, -h     | Loopback host to bind (localhost, 127.0.0.0/8, ::1) | 127.0.0.1     |
| --config, -c   | Path to a JSON config file                       | none             |
| --verbose, -v  | Enable verbose logging                           | false            |
| --print-config | Print the resolved configuration as JSON and exit | false           |

### Configuration

The server only binds to loopback addresses; a non-loopback host is rejected at startup.
Resolution order is defaults, config file, environment variables, then CLI flags.

Config file: pass `--config <path>` or set `DUCK_API_CONFIG`, or place
`duck-ai-api.config.json` in the working directory. Keys are `host`, `port`,
`verbose` and `baseUrl`:

```json
{
  "host": "127.0.0.1",
  "port": 4141,
  "verbose": false,
  "baseUrl": "https://duck.ai/duckchat/v1"
}
```

Environment variables: `DUCK_API_HOST`, `DUCK_API_PORT`, `DUCK_API_VERBOSE`,
`DUCK_API_BASE_URL`, `DUCK_API_CONFIG`, `DUCK_API_KEY` and
`DUCK_API_CORS_ORIGINS`.

### Safety controls

Both controls are optional and default to off:

- **Bearer auth**: set `apiKey` in the config file or `DUCK_API_KEY` to require
  `Authorization: Bearer <key>` on API routes. `/health` and `/` stay open for
  liveness checks, and `--print-config` redacts the key. Without a key every
  route stays open.
- **CORS allowlist**: set `corsOrigins` (a JSON array) or
  `DUCK_API_CORS_ORIGINS` (comma-separated origins such as
  `http://localhost:5173,https://app.example.com`). Origins outside the list
  receive no CORS headers. When unset, browsers get no cross-origin access.
- **Redacted request logs**: each request logs one line with a request id,
  method, path, status, duration and requested model. Query values are replaced
  with `[redacted]`; bodies, prompts, image data and authorization headers are
  never logged. The same request id is returned as `x-request-id`.

```json
{
  "apiKey": "replace-me",
  "corsOrigins": ["http://localhost:5173"]
}
```

### Health

`GET /health` returns status, version, model count, queue fields and pool readiness
counts (`pool.ready`, `pool.cooling`, `pool.exhausted`, `pool.unconfigured`):

```sh
curl http://127.0.0.1:4141/health
```

### Free-AI provider pool

The image route also accepts two pool model forms:

- `pool/image` picks the highest-priority ready provider and fails over on HTTP 429
  (honouring `Retry-After`), 402/quota, 502/503/504 and network errors. A failed provider
  cools down for the advertised retry time (or 30 seconds) and is skipped until the
  cooldown ends; a 402 marks it quota-exhausted for the process lifetime.
- `<provider>/<model>` pins one provider and model (for example
  `cloudflare/flux-1-schnell` or `pollinations/sana`). A pinned provider never falls back
  to another provider.

Pool responses include `provider`, resolved `model`, `failover_from` (array of skipped or
failed provider/model ids), `commercial` and `watermark` alongside `created` and `data`.

`GET /v1/models` lists `pool/image` and one `<provider>/<model>` entry for every provider that
is enabled and has its credentials, so a client can discover the pool instead of hardcoding a
name. Each pinned entry names its provider in `owned_by` and carries `pool.tier`,
`pool.commercial`, `pool.watermark`, `pool.keyless` and `pool.verified`; an unkeyed or disabled
provider contributes nothing.

Providers in this slice:

| Provider | Credentials (environment only) | Notes |
| --- | --- | --- |
| `pollinations` | none (keyless) | free image route, 1 image / 45 s per IP, capped at 768px |
| `cloudflare` | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | Workers AI free image models |

Non-secret policy lives in the config file (`enabled`, `priority`, lower runs first).
Credential-shaped fields are rejected and keys are never printed by `--print-config`:

```json
{
  "pool": {
    "providers": {
      "cloudflare": { "enabled": true, "priority": 1 },
      "pollinations": { "enabled": true, "priority": 5 }
    }
  }
}
```

`GET /health` reports how many configured providers are ready, cooling, exhausted or
unconfigured.

### Pool benchmark

`scripts/bench-pool.mjs` runs a fixed free-provider grid (prompts, sizes, seeds and at
least two repeats) and records 429s, timeouts, other failures, latency, response bytes,
resolved model, source and date. A provider with zero successes is unranked (`-`); paid
providers never enter the table. Pacing waits between calls honour each free-tier
interval (45 s for `pollinations`), and the report ends with the recommended commercial
failover order.

```sh
# deterministic offline fixture, table or JSON
node scripts/bench-pool.mjs --mock-fixture test/fixtures/pool-mock.json
node scripts/bench-pool.mjs --mock-fixture test/fixtures/pool-mock.json --json

# live run against the local gateway with pinned models
node scripts/bench-pool.mjs --models pollinations/sana,cloudflare/flux-1-schnell --url http://127.0.0.1:4141
```

### Metrics

`GET /metrics` returns Prometheus text exposition format gauges for the local
process (it requires the bearer token when `apiKey` is configured):

- `duck_ai_api_up`: 1 while the process is serving requests
- `duck_ai_api_queue_active`: upstream requests currently in flight
- `duck_ai_api_queue_depth`: requests waiting for a concurrency slot
- `duck_ai_api_queue_limit`: maximum concurrent upstream requests
- `duck_ai_api_queue_waiting_limit`: maximum queued requests before local overflow
- `duck_ai_api_sessions`: sessions currently retained in memory
- `duck_ai_api_sessions_limit`: maximum retained sessions
- `duck_ai_api_session_ttl_seconds`: idle time before a session expires

```sh
curl http://127.0.0.1:4141/metrics
```

### Limits

| Limit | Value | Behaviour when reached |
| --- | --- | --- |
| Concurrent upstream requests | 4 (`MAX_CONCURRENT_REQUESTS`) | Extra requests wait in the local queue |
| Queued upstream requests | 16 (`MAX_QUEUED_REQUESTS`) | New requests get HTTP 429 with `Retry-After` |
| Queue retry hint | 1s (`QUEUE_RETRY_AFTER_SECONDS`) | Sent as `Retry-After` on queue overflow or upstream 429 |
| Upstream timeout | 30s (`UPSTREAM_TIMEOUT_MS`) | The request gets HTTP 504 |
| Upstream retries | 2 (`UPSTREAM_MAX_RETRIES`) | Retry with 250ms exponential backoff on 408/5xx |
| Session idle TTL | 30 min (`DEFAULT_SESSION_TTL_MS`) | Idle sessions are pruned |
| Retained sessions | 64 (`DEFAULT_MAX_SESSIONS`) | The least recently used session is evicted |
| Image batch size | 1 (`n`) | Other values are rejected with HTTP 400 |

## Local start

From a fresh checkout, install dependencies and run the TypeScript entry point
directly (works in PowerShell, cmd and POSIX shells):

```sh
pnpm install
pnpm start:local
```

Or build the bundle once and run the built server:

```sh
pnpm build
pnpm start:built
```

Both scripts accept the command line options above, for example
`pnpm start:local --port 8080` or `pnpm start:built --print-config`.

## Checks

This repository is private, so it runs no GitHub Actions workflow: the gate is a
command you run locally, and it is the only thing between a change and `master`.

```sh
pnpm run check
```

That runs `pnpm run lint`, `pnpm run typecheck` and `pnpm test` in order and
stops at the first failure. Before a release, run the wider gate, which adds the
production advisory sweep:

```sh
pnpm run check:release
```

`pnpm run check` proves the code and never touches duck.ai. To check whether the
upstream still answers the way this tree expects, start the server and run the
acceptance set against it:

```sh
node ./dist/main.js
pnpm run acceptance:live
```

It probes `/health`, `/v1/models`, one chat reply, one streamed chat reply and one
image, prints one JSON line per probe, and exits non-zero when any probe fails. The
newest run is recorded in
[docs/live-upstream-verification.md](docs/live-upstream-verification.md).

## Fleet integration

Local-only helpers for running the fleet's free lane:

- `fleet/openclaw-provider.json`: an OpenClaw `models.providers` fragment
  (provider id `duck`) describing the local endpoint and its model catalogue.
- `fleet/duck-client.mjs`: a dependency-free one-shot chat client:

```sh
node fleet/duck-client.mjs "Reply with OK"
```

- `fleet/calotype-backend.mjs`: a ComfyUI-compatible HTTP backend so Calotype
  can render through the local `/v1/images/generations` route:

```sh
node fleet/calotype-backend.mjs --port 4142
```

Run `node fleet/duck-client.mjs --help` for options. See
[docs/fleet-usage.md](docs/fleet-usage.md) for when the free lane is allowed,
privacy rules and fallback rules, and
[docs/fleet-calotype-measurement.md](docs/fleet-calotype-measurement.md) for
the measured Calotype run.

## Upstream and local changes

This repository is a local fork of
[ericc-ch/duck-ai-api](https://github.com/ericc-ch/duck-ai-api) hosted at
`seven-lynx/duck-ai-api`. Changes are split into two tracks:

- **Upstream candidates** are generic protocol and compatibility fixes that stand
  alone: the OpenAI-shaped `/v1/models`, `/v1/chat/completions` and
  `/v1/images/generations` routes, SSE streaming and abort handling, typed error
  mapping, retry/session-refresh and the concurrency queue, the model catalogue
  with fallback chains, and tests that do not depend on this fork's operations.
  Keep these in `src/` with `test/` coverage, free of local names, URLs and
  credentials, so they can be offered upstream as focused pull requests.
- **Local-only** changes belong to this fork's operations and are not offered
  upstream unless upstream asks for them: loopback/config defaults, optional
  bearer auth, the CORS allowlist, redacted request logs, `/metrics`, the local
  start scripts and the Phase 5 fleet integration (OpenClaw provider, Calotype
  image backend and fleet usage guides).

When a change touches both, split the generic protocol fix from the local wiring
so the upstream pull request contains only the part that stands alone. This
fork's plan and roadmap live in `docs/plan.md`.

## Tested Tools Compatibility

This table was last verified on 2026-12-31 by starting the built server on
`127.0.0.1:4141` and pointing each tool at it by hand, then listing models and
sending one chat turn. A tool has to call `POST /v1/chat/completions` and
`GET /v1/models`; a status below describes those two calls only. No automated
suite covers a third-party tool, so a status is a measurement from that date,
not a guarantee about a later release of the tool.

| Tool                                                             | Status | Runs on     | Notes                                                                 |
| ---------------------------------------------------------------- | ------ | ----------- | --------------------------------------------------------------------- |
| [Aider](https://github.com/Aider-AI/aider)                       | Full   | same machine | Fully compatible                                                      |
| [bolt.diy](https://github.com/stackblitz-labs/bolt.diy)          | Full   | same machine | Fully compatible; use any random API key in UI if models fail to load |
| [Page Assist](https://github.com/n4ze3m/page-assist)             | Full   | same machine | Fully compatible                                                      |
| [Kobold AI Lite](https://github.com/LostRuins/lite.koboldai.net) | Full   | same host    | Fully compatible                                                      |

Every row says `same machine` or `same host` because of where this server
listens. It binds loopback only (`127.0.0.1`, `localhost` or `::1`) and rejects
a non-loopback `--host` at startup, as the [Configuration](#configuration)
section describes. A tool therefore has to run on the machine that runs the
server: a browser extension like Page Assist reaches `127.0.0.1:4141` of its own
machine only, and a bolt.diy container or a remote instance cannot reach the
host's loopback without its own networking work. A browser tool on the same
machine also needs its origin in `corsOrigins` when the tool calls from a
different port.

**Note:** In general, any application that uses the standard OpenAI-compatible
`/chat/completions` and `/models` endpoints should work with this API.
