# Live upstream verification

Measured on 2026-12-22 from Windows (PowerShell 5.1) with Node v24.24.0 against
the real upstream `https://duck.ai/duckchat/v1`. The built server was started on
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
`hasVqd4: false`, `hasVqdHash1: true`, and `x-vqd-hash-1` present in the
response header names with shape
`{grant: null, secondaryStatus: string, status: string, statusV2: number}`.
The header is a base64-encoded JavaScript challenge; the client solves it in
`src/lib/vqd-challenge.ts`. The handshake is documented in
`docs/upstream-protocol.md`.

## Chat

Request body: one minimal non-streaming request to `gpt-4o-mini` (mapped to the
current upstream free model `gpt-5.4-mini`).

```json
{"model":"gpt-4o-mini","messages":[{"role":"user","content":"Reply with the single word OK."}]}
```

Command:

```powershell
curl.exe -s --max-time 90 -w "`nHTTP_STATUS:%{http_code} TIME_TOTAL:%{time_total}`n" -H "content-type: application/json" --data-binary "@.openclaw\tmp\live-chat.json" http://127.0.0.1:4141/v1/chat/completions
```

Result: HTTP 200 in `1.166070` s, requested model `gpt-4o-mini`, upstream id
`gpt-5.4-mini`. Exact response body:

```json
{"id":"0ecfbf86-a68b-4c16-aa18-ebc447e7285f","object":"chat.completion","created":1797979793197,"model":"gpt-5.4-mini","choices":[{"finish_reason":"stop","index":0,"logprobs":null,"message":{"role":"assistant","content":"OK"}}]}
```

A streaming request with `"stream":true` also returned HTTP 200 in `0.675840` s:

```text
event: chat.completion.chunk
data: {"id":"6eb8edab-c92e-4b79-ba3a-fd7905631031","created":1797979794,"model":"gpt-5.4-mini","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"OK","role":"assistant"},"finish_reason":"stop","logprobs":null}]}

data: [DONE]
```

The server used the current `x-vqd-hash-1` challenge handshake, the current
`messages` text-part payload, and the `x-fe-version`/`x-fe-signals` headers.

## Image

Request body: one image generation request for `gpt-4o-mini`, asking for a
base64 image.

```json
{"model":"gpt-4o-mini","prompt":"A simple red circle centered on a white background","n":1,"size":"1024x1024","response_format":"b64_json"}
```

Command:

```powershell
curl.exe -s --max-time 120 -o .openclaw\tmp\live-image-resp.json -w "HTTP_STATUS:%{http_code} TIME_TOTAL:%{time_total} SIZE_DOWNLOAD:%{size_download}`n" -H "content-type: application/json" --data-binary "@.openclaw\tmp\live-image.json.body" http://127.0.0.1:4141/v1/images/generations
```

Result: HTTP 200 in `8.045754` s, response size `59779` bytes, requested model
`gpt-4o-mini`. Response shape: `{created: number, data: [{b64_json: string}]}`
with one image; `b64_json` length `59732` and JPEG prefix `/9j/4AAQSkZJ`.
The image was read from the upstream `generate-image` `ui-component` SSE event
(`data.status === "success"`, `data.format === "jpeg"`).

### The acceptance run of 2026-12-31

Measured on 2026-12-31 from Windows with Node v24.24.0, by the one command that
walks the acceptance set. The server was started on loopback and measured from
outside, so the run covers the same surface a client uses:

```sh
node ./dist/main.js
node scripts/acceptance-live.mjs --json
```

Handshake probe first, which reports the upstream shape and prints no header
value:

```
node scripts/probe-status.mjs --json
```

Result: HTTP 200, `content-type` `application/json; charset=utf-8`,
`hasVqd4: false`, `hasVqdHash1: true`. The upstream answered the same way it did
on 2026-12-22.

Then the five acceptance probes, printed as they came out with exit code `0`:

```json
{"probe":"health","url":"http://127.0.0.1:4141/health","status":200,"ok":true,"ms":38,"shape":"{modelCount: number, pool: {cooling: number, exhausted: number, ready: number, unconfigured: number}, queueDepth: number, queueMax: number, status: string, version: string}"}
{"probe":"models","url":"http://127.0.0.1:4141/v1/models","status":200,"ok":true,"ms":4,"shape":"{data: array(7)<{aliases: array, capabilities: object, created: number, fallback: array, id: string, object: string, owned_by: string}>, object: string}"}
{"probe":"chat","url":"http://127.0.0.1:4141/v1/chat/completions","status":200,"ok":true,"ms":1124,"shape":"{choices: array(1)<{finish_reason: string, index: number, logprobs: null, message: object}>, created: number, id: string, model: string, object: string}"}
{"probe":"chat-stream","url":"http://127.0.0.1:4141/v1/chat/completions","status":200,"ok":true,"ms":653,"shape":"sse(frames 2, done)"}
{"probe":"image","url":"http://127.0.0.1:4141/v1/images/generations","status":200,"ok":true,"ms":6908,"shape":"{created: number, data: array(1)<{b64_json: string}>}"}
```

Every probe answered 200, the streamed reply ended with its done marker, and the
image route returned one base64 image. The durations are this run's; they are not
a performance claim, and the image duration moves with the upstream queue. Run the
same command to check today's upstream rather than trusting this date.

## Earlier failed measurements (kept for history)

Before the challenge solver and payload update, a live chat request returned
local HTTP 502 in `2.138575` s with
`{"error":{"message":"Upstream chat request rejected the session token (HTTP 418)","type":"upstream_error"}}`,
and the image route returned local HTTP 502 in `1.044976` s with the same body.
Those responses came from sending the unsolved `x-vqd-hash-1` challenge and the
old payload to the upstream; the current measures above replace them.
