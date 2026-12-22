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

## Chat 418 diagnosis

Measured on 2026-12-22 from Windows with Node v24.24.0 by a live fetch probe
using the same random browser-like header generator as `src/lib/headers.ts`.
No token or cookie value is printed or recorded here.

Preamble: `GET /status` returned HTTP `200` with `x-vqd-hash-1` present,
`x-vqd-4` absent and no `set-cookie`. Status request header names sent:
`accept-encoding, accept-language, cache-control, connection, dnt, priority,
sec-ch-ua, sec-fetch-dest, sec-fetch-mode, sec-fetch-site, user-agent,
x-vqd-accept`.

Chat request: `POST /chat` with the JSON body
`{"model":"gpt-4o-mini","messages":[{"role":"user","content":"Reply with the single word OK."}]}`.
Chat request header names sent (sorted, lower case):
`accept, accept-encoding, accept-language, connection, content-type, cookie,
dnt, priority, sec-ch-ua, sec-fetch-dest, sec-fetch-mode, sec-fetch-site,
user-agent, x-vqd-hash-1`.

Result: HTTP `418`, `content-type` `application/json; charset=utf-8`, `590`-byte
body. Body shape (keys and types only):
`{action: string, cd: {cc: string, e: number, er: null, gk: string, i: string, iadb: number, o: string, p: string, q: string, r: string, s: string, sc: number}, overrideCode: string, status: number, type: string}`.
Response header names: `connection, content-length, content-type, date, etag,
expect-ct, nel, permissions-policy, referrer-policy, report-to, server,
strict-transport-security, x-content-type-options, x-frame-options,
x-xss-protection`.

Tested alternative: a second `GET /status` produced a fresh `x-vqd-hash-1`
token, and the same `POST /chat` was retried with it. Result: still HTTP `418`,
`content-type` `application/json; charset=utf-8`, same `590`-byte body shape.
The fresh token did not change the result. Unverified: body field meaning, any
derived or solved token requirement, header ordering and other headers.

## Image

Request body: one image generation request for the image-capable model
`gpt-4o-mini`, asking for a base64 image.

```json
{"model":"gpt-4o-mini","prompt":"A simple red circle centered on a white background","n":1,"size":1024x1024,"response_format":"b64_json"}
```

Command:

```powershell
curl.exe -s --max-time 90 -o "$env:TEMP\duck-live-image.json" -w "HTTP_STATUS:%{http_code} TIME_TOTAL:%{time_total} SIZE_DOWNLOAD:%{size_download}`n" -H "content-type: application/json" --data-binary "@$env:TEMP\duck-live-image.json.body" http://127.0.0.1:4141/v1/images/generations
```

Result: local HTTP 502 in `1.044976` s, response size 107 bytes, requested
model `gpt-4o-mini`. Response shape: `{error: {message, type}}` with no
`data` array. Exact response body:

```json
{"error":{"message":"Upstream chat request rejected the session token (HTTP 418)","type":"upstream_error"}}
```

The image route does not use a fallback chain; it sent the image prompt to the
upstream chat request for `gpt-4o-mini`, the upstream answered HTTP 418, and the
route returned 502. No image was written to disk and no base64 image data was
returned. The image fallback wording in `docs/fleet-usage.md` still applies.
