QVD IS SOME SORT OF CHAT IDENTIFIER
EACH CHAT HISTORY HAS ITS OWN CHAIN OF QVD

STATUS -> GENERATE NEW QVD
FIRST MESSAGE (SEND QVD) -> GET BACK NEW QVD

THE NEW QVD CAN ONLY BE USED TO CONTINUE THAT MESSAGE

MESSAGES WITH DIFFERENT HISTORY WON'T WORK

# Duck AI API

## Project Overview

A wrapper around GitHub DuckDuckGo AI API to make it OpenAI compatible, making it usable for other tools.

## Using with npx

You can run the project directly using npx:

```sh
npx duck-ai-api@latest
```

With options:

```sh
npx duck-ai-api --port 8080
```

### Command Line Options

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
  "baseUrl": "https://duckduckgo.com/duckchat/v1"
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

`GET /health` returns status, version, model count and queue fields:

```sh
curl http://127.0.0.1:4141/health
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

## Tested Tools Compatibility

| Tool                                                             | Status | Notes                                                                 |
| ---------------------------------------------------------------- | ------ | --------------------------------------------------------------------- |
| [Aider](https://github.com/Aider-AI/aider)                       | Full   | Fully compatible                                                      |
| [bolt.diy](https://github.com/stackblitz-labs/bolt.diy)          | Full   | Fully compatible; use any random API key in UI if models fail to load |
| [Page Assist](https://github.com/n4ze3m/page-assist)             | Full   | Fully compatible                                                      |
| [Kobold AI Lite](https://github.com/LostRuins/lite.koboldai.net) | Full   | Fully compatible                                                      |

**Note:** In general, any application that uses the standard OpenAI-compatible `/chat/completions` and `/models` endpoints should work with this API.
