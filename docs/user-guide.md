# Duck AI API user guide

Duck AI API is a local server that puts an OpenAI-compatible surface in front of
the free duck.ai chat endpoint, so an editor, an agent or a script can list
models, stream a chat reply and generate one image over `http://127.0.0.1:4141`
without a paid key. It binds to loopback only and keeps every session in the
local process.

This guide covers install, the five endpoints, the limits and what to do when a
request fails. `README.md` is the tour, `docs/plan.md` the roadmap with a status
on every phase and row, and `CHANGELOG.md` the release notes.

## Install

### Start from a checkout

This guide describes the tree in this repository. From a fresh clone:

```sh
pnpm install
pnpm start:local
```

Or build once and run the bundle:

```sh
pnpm build
pnpm start:built
```

Both start scripts accept the same flags, for example
`pnpm start:local --port 8080` or `pnpm start:built --print-config`.

### The npm package is not this repo

The package published on npm under this name, `duck-ai-api@0.0.7`, is the
upstream fork published by
[ericc-ch/duck-ai-api](https://github.com/ericc-ch/duck-ai-api). It predates
every endpoint below, so a server started that way answers none of them:

```sh
npx duck-ai-api@latest
```

```sh
npx duck-ai-api --port 8080
```

### Checking a change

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

### Checking a running server

`pnpm run check` proves the code; it never touches duck.ai. When you want to know
whether the upstream still answers the way this tree expects, start the server
and run the acceptance set against it:

```sh
node ./dist/main.js
pnpm run acceptance:live
```

The command walks `/health`, `/v1/models`, one non-streamed chat reply, one
streamed chat reply and one image, and prints one JSON line per probe with the
status, the duration and a shape summary. It exits `0` when every probe passed
and `1` when any failed. The summary describes a response by type and key, the
same way `scripts/probe-status.mjs` does, so no cookie, token or image body
reaches the terminal. It only measures a server it did not start: it is the same
command a release records in `docs/live-upstream-verification.md`.

### Options

| Option | Description | Default |
| --- | --- | --- |
| `--port`, `-p` | Port to listen on | `4141` |
| `--host`, `-h` | Loopback host to bind (`localhost`, `127.0.0.0/8`, `::1`) | `127.0.0.1` |
| `--config`, `-c` | Path to a JSON config file | none |
| `--verbose`, `-v` | Enable verbose logging | `false` |
| `--print-config` | Print the resolved configuration as JSON and exit | `false` |

The host must be a loopback address: a non-loopback value is rejected at
startup, so the server is never exposed to the network by accident.

### Configuration

Resolution order is defaults, config file, environment variables, then CLI
flags. The config file is `--config <path>`, `DUCK_API_CONFIG`, or
`duck-ai-api.config.json` in the working directory:

```json
{
  "host": "127.0.0.1",
  "port": 4141,
  "verbose": false,
  "baseUrl": "https://duck.ai/duckchat/v1",
  "apiKey": "replace-me",
  "corsOrigins": ["http://localhost:5173"]
}
```

| Variable | Purpose |
| --- | --- |
| `DUCK_API_HOST` | Loopback host to bind |
| `DUCK_API_PORT` | Port to listen on |
| `DUCK_API_VERBOSE` | Verbose logging |
| `DUCK_API_BASE_URL` | Upstream base URL |
| `DUCK_API_CONFIG` | Config file path |
| `DUCK_API_KEY` | Bearer token required on API routes |
| `DUCK_API_CORS_ORIGINS` | Comma-separated origin allowlist |

`--print-config` prints the resolved configuration with the key redacted.

## Endpoints

All routes answer on the loopback host and port above. The `/v1/` routes have an
unprefixed alias (`/chat/completions`, `/images/generations`, `/models`) for
tools that call without the prefix.

### `GET /`

Liveness text: answers `Server running`. Useful for a proxy or container check.

### `GET /health`

Always open, even with a bearer token configured:

```sh
curl http://127.0.0.1:4141/health
```

```json
{
  "status": "ok",
  "version": "0.0.7",
  "modelCount": 5,
  "queueDepth": 0,
  "queueMax": 4,
  "pool": { "ready": 1, "cooling": 0, "exhausted": 0, "unconfigured": 1 }
}
```

`pool.ready`, `pool.cooling`, `pool.exhausted` and `pool.unconfigured` count the
configured image providers. A failed subsystem answers `503`.

### `GET /metrics`

Prometheus text exposition for the local process: `duck_ai_api_up`,
`duck_ai_api_queue_active`, `duck_ai_api_queue_depth`,
`duck_ai_api_queue_limit`, `duck_ai_api_queue_waiting_limit`,
`duck_ai_api_sessions`, `duck_ai_api_sessions_limit` and
`duck_ai_api_session_ttl_seconds`.

```sh
curl http://127.0.0.1:4141/metrics
```

### `GET /v1/models` (`/models`)

Returns the OpenAI list shape: the five duck chat models plus `pool/image` and
one `<provider>/<model>` entry for every enabled image provider whose
credentials are present.

```sh
curl http://127.0.0.1:4141/v1/models
```

Each duck entry carries `id`, `object`, `owned_by`, aliases and capability
flags. Each pinned pool entry names its provider in `owned_by` and carries a
`pool` block with `tier`, `commercial`, `watermark`, `keyless` and `verified`.
Answers `503` when the catalogue cannot load.

### `POST /v1/chat/completions` (`/chat/completions`)

OpenAI-shaped chat completions. `stream: true` answers SSE; otherwise one JSON
body. The server keeps the upstream session and refreshes it once on `418` or
`429` before failing.

```sh
curl http://127.0.0.1:4141/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model": "gpt-4o-mini", "messages": [{"role": "user", "content": "Reply with OK"}]}'
```

Streaming, as most editors send it:

```sh
curl -N http://127.0.0.1:4141/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model": "gpt-4o-mini", "stream": true, "messages": [{"role": "user", "content": "Count to three"}]}'
```

Errors: `400` invalid request, `429` queue or upstream limit (with
`Retry-After`), `502` upstream shape error, `503` upstream unavailable, `504`
timeout. A closed connection aborts the upstream request.

### `POST /v1/images/generations` (`/images/generations`)

One image per request, as `b64_json` or `url` (`response_format`). The `model`
field accepts three forms:

| Model value | Behaviour |
| --- | --- |
| `gpt-4o-mini` (image-capable duck model) | Image through the duck.ai chat route |
| `pool/image` | Highest-priority ready provider, failing over on 429/402/502/503/504 and network errors |
| `<provider>/<model>` | One pinned provider and model; never falls back |

```sh
curl http://127.0.0.1:4141/v1/images/generations \
  -H "Content-Type: application/json" \
  -d '{"model": "pool/image", "prompt": "a duck in a raincoat, flat illustration", "size": "512x512"}'
```

Pool responses add `provider`, the resolved `model`, `failover_from` (skipped or
failed provider ids), `commercial` and `watermark` beside `created` and `data`.
`n` must be `1`; other values answer `400`.

Errors: `400` invalid prompt, size or model, `429` provider rate limited (with
`Retry-After`), `502` image missing from upstream, `503` no pool provider ready,
`504` timeout.

### Image providers

| Provider | Credentials (environment only) | Notes |
| --- | --- | --- |
| `pollinations` | none (keyless) | free route, 1 image / 45 s per IP, capped at 768px |
| `cloudflare` | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | Workers AI free image models |

Non-secret policy lives in the config file; credential-shaped fields are
rejected there and keys are never printed:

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

## Limits

| Limit | Value | Behaviour when reached |
| --- | --- | --- |
| Concurrent upstream requests | 4 | Extra requests wait in the local queue |
| Queued upstream requests | 16 | New requests get HTTP 429 with `Retry-After` |
| Queue retry hint | 1 s | Sent as `Retry-After` on queue overflow or upstream 429 |
| Upstream timeout | 30 s | The request gets HTTP 504 |
| Upstream retries | 2 | Retry with 250 ms exponential backoff on 408/5xx |
| Session idle TTL | 30 min | Idle sessions are pruned |
| Retained sessions | 64 | The least recently used session is evicted |
| Image batch size | 1 (`n`) | Other values are rejected with HTTP 400 |

The queue, session store and provider state are process memory: a restart drops
every session, every cooldown and the quota-exhausted marks.

## Safety controls

Both controls are optional and default to off.

- **Bearer auth**: set `apiKey` or `DUCK_API_KEY` to require
  `Authorization: Bearer <key>` on the API routes. `GET /` and `GET /health`
  stay open for liveness checks, and `--print-config` redacts the key.
- **CORS allowlist**: set `corsOrigins` or `DUCK_API_CORS_ORIGINS`. Origins
  outside the list receive no CORS headers; when unset, browsers get no
  cross-origin access.
- **Redacted logs**: each request logs one line with a request id, method, path,
  status, duration and model. Query values become `[redacted]`, and bodies,
  prompts, image data and authorization headers are never logged. The same id
  is returned as `x-request-id`.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| Startup fails with a host error | `--host` or `DUCK_API_HOST` is not loopback | Use `127.0.0.1`, `localhost` or `::1` |
| `429` with `Retry-After` | More than 16 requests were waiting, or the upstream rate limit was hit | Wait for the hint, then retry; lower the client concurrency |
| `502 missing_vqd_header` | duck.ai answered without a token header | Retry once; if it persists, run `node scripts/probe-status.mjs --json` and record the date |
| `503 no pool provider ready` | Every configured provider is cooling, exhausted or unkeyed | Check `pool` counts in `/health`, wait for the cooldown, or add credentials |
| `504` | The upstream did not answer within 30 s | Retry; shorten the prompt or ask for a smaller image |
| `401` | A key is configured and the header is missing or wrong | Send `Authorization: Bearer <key>` |
| Editor shows no models | It calls a prefixed route the proxy strips | Point the editor at `http://127.0.0.1:4141/v1` |

## Privacy

Prompts and messages leave the machine for duck.ai and, on the image pool
routes, for the chosen provider. Nothing is stored on disk; sessions and pool
state expire with the process. See `docs/fleet-usage.md` for the rules on when
the free lane may be used and what may be sent through it.
