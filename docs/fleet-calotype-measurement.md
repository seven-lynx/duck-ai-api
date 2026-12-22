# Fleet Calotype backend measurement

Measured on 2026-12-22 on Windows with Node 24.24.0, loopback only.

## Local path through the Duck endpoint

A built `duck-ai-api` server (0.0.7) ran on `127.0.0.1:4150` with a local fake
duck.ai upstream, because the live upstream was not answering image requests
(see below). A fresh Calotype 0.1.0 project had `engine.url` pointed at
`fleet/calotype-backend.mjs` and `engine.home` left empty.

What the run printed:

- `calotype doctor --live`: `summary  8 ok, 0 warn, 0 FAIL, 2 skip`. The skips
  were `weights` (`engine.home` is empty) and `vram` (the backend reports no
  device memory); `engine` was `duck-ai-api-calotype-backend/1`.
- `calotype run --limit 1`: exit 0, `311 ms` wall time for the whole command,
  one image written (`0001__a-matte-black-coffee-tumbler__s111268747263604.png`
  with its sidecar), `step  0001  done  0.1 s`.
- `calotype status`: `status  partial`, `counts  2 planned, 1 done, 0 failed,
  0 skipped, 1 remaining`.
- Backend measurement line:
  `{"event":"image","model":"gpt-4o-mini","size":"1024x1024","ms":37,"bytes":68,"source":"b64_json"}`.
  The 68 bytes are the 1x1 PNG fixture returned by the fake upstream; the
  37 ms covers the local Duck image route and the Calotype adapter, not a real
  generation.

## Live upstream attempt

- `GET http://127.0.0.1:4141/health` ->
  `{"status":"ok","version":"0.0.7","modelCount":5,"queueDepth":0,"queueMax":4}`
- `POST http://127.0.0.1:4141/v1/images/generations` ->
  HTTP 502 in `0.476 s`,
  `{"error":{"message":"x-vqd-4 header not found","type":"upstream_error"}}`

No live image was produced. The free lane is therefore measured for the local
route, backend and Calotype lifecycle; real upstream image latency remains
unmeasured until the upstream accepts the current handshake.

On 2026-12-22 the live `/status` probe measured HTTP 200 with `x-vqd-hash-1`
present and `x-vqd-4` absent. The value is an opaque standard-base64 token
(no dots, variable length, 5612 and 6444 characters observed) and is never
printed; see [upstream-protocol.md](upstream-protocol.md) for the measured
header shape and the handshake. The local 502 above happened because the
client still requires `x-vqd-4`.

A status response with no `x-vqd-4` header now raises a typed
`UpstreamResponseError` with HTTP 502 and code `missing_vqd_header`, naming the
missing header and the upstream response identity (status and content-type).
The service logs only the response header names, never header values or
tokens, and it does not retry a missing protocol token. `test/status.test.ts`
covers a fake 200 response with no token and a fake 200 response carrying
`x-vqd-hash-1`.

After the client learned `x-vqd-hash-1`, a live image request on 2026-12-22
returned HTTP 502 in `1.044976` s with
`{"error":{"message":"Upstream chat request rejected the session token (HTTP 418)","type":"upstream_error"}}`
and wrote no image. Later on 2026-12-22 the challenge solver and current chat
payload landed; a live image request through the local server then returned
HTTP 200 in `8.045754` s with one base64 JPEG image (`59732` base64 characters).
See [live-upstream-verification.md](live-upstream-verification.md).

## Status probe

`node scripts/probe-status.mjs` (also wired as `pnpm probe:status`) requests
`/status` with the same headers the client uses and prints the HTTP status,
whether `x-vqd-4` and `x-vqd-hash-1` are present, the response header names and
the JSON response shape. It never prints cookie values, header values other than
content-type, or the token itself. Add `--json` for machine-readable output and run
`node scripts/probe-status.mjs --help` for options (offline). The 2026-12-22
run reported `status 200`, `x-vqd-4` missing, `x-vqd-hash-1` in the header
names, and shape
`{grant: null, secondaryStatus: string, status: string, statusV2: number}`.

## What this proves

- Calotype can run an edition through `fleet/calotype-backend.mjs`, which
  forwards the graph prompt to the local `/v1/images/generations` route and
  serves the bytes back through the `/history` and `/view` routes Calotype
  reads.
- Each generated image emits one JSON measurement line (`ms`, `bytes`, `size`,
  `model`, `source`) on the backend's stderr, so live measurements need no
  separate harness.
- The measurement also exposed a network POST hang in the request logger; the
  fix and its built-server test landed with this step.
