# Live upstream verification

Measured on 2026-12-22 from Windows (PowerShell 5.1) with Node v24.24.0 against the
real upstream `https://duckduckgo.com/duckchat/v1`. The built server was started on
loopback with:

```powershell
node ./dist/main.js --port 4141
```

No cookies, VQD header values or other secret values are printed or recorded here.

## Handshake

The read-only status probe reports the current upstream shape:

```powershell
node scripts/probe-status.mjs --json
```

Result: HTTP 200, `content-type` `application/json; charset=utf-8`,
`hasVqd4: false`, and `x-vqd-hash-1` present in the response header names.
The handshake is documented in `docs/upstream-protocol.md`.

## Models

Command:

```powershell
curl.exe -s -w "`nHTTP_STATUS:%{http_code} TIME_TOTAL:%{time_total}`n" http://127.0.0.1:4141/v1/models
```

Result: HTTP 200 in `0.002546` s, `modelCount` 5. The catalogue returned
`claude-3-haiku`, `gpt-4o-mini`, `llama-3.3`, `mistral-small` and `o3-mini` with
capability flags and fallback chains. `/v1/models` is served from the local
catalogue and makes no upstream request.

## Chat

Request body: one minimal non-streaming request to `gpt-4o-mini`.

```json
{"model":"gpt-4o-mini","messages":[{"role":"user","content":"Reply with the single word OK."}]}
```

Command:

```powershell
curl.exe -s --max-time 60 -w "`nHTTP_STATUS:%{http_code} TIME_TOTAL:%{time_total}`n" -H "content-type: application/json" --data-binary "@$env:TEMP\duck-live-chat.json" http://127.0.0.1:4141/v1/chat/completions
```

Result: local HTTP 502 in `2.138575` s, requested model `gpt-4o-mini`. Exact
response body:

```json
{"error":{"message":"Upstream chat request rejected the session token (HTTP 418)","type":"upstream_error"}}
```

The server log shows the route walked its bounded fallback chain
(`gpt-4o-mini` -> `claude-3-haiku` -> `mistral-small`); the upstream chat request
answered HTTP 418 for each candidate and the local route returned the final 502.
No assistant text was produced. The upstream refusal is recorded as measured and
the fallback wording in `docs/fleet-usage.md` remains the documented behaviour.
