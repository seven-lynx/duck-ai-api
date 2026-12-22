# Fleet usage guide

The free lane is the local `duck-ai-api` wrapper around duck.ai's free chat
models. This guide says when fleet agents and local tools may use it, what
data may cross it, and what to do when it fails.

## What the free lane is

- A loopback HTTP endpoint on `http://127.0.0.1:4141` exposing
  `/health`, `/v1/models`, `/v1/chat/completions` and
  `/v1/images/generations`.
- The OpenClaw/fleet provider fragment in `fleet/openclaw-provider.json`
  (provider id `duck`).
- The dependency-free chat client `fleet/duck-client.mjs`.
- The Calotype image adapter `fleet/calotype-backend.mjs`.
- The measured Calotype run is in
  [fleet-calotype-measurement.md](fleet-calotype-measurement.md).

### Data path and privacy boundary

The endpoint is local; the model is not. A prompt accepted on
`127.0.0.1:4141` is forwarded over the network to duck.ai's free chat
upstream. Local-only binding protects the port from other machines; it does
not make the prompt private. Treat every request as leaving this machine.

## When the free lane is allowed

Use it only for material that could be posted publicly and reviewed before it
matters.

Allowed:

- Public or synthetic prompts: generic drafts, summaries, rewrites,
  classification, tagging, and simple questions over text you would publish.
- Local experiments and evaluation runs with non-sensitive fixtures.
- Image drafts whose prompt contains no personal, private or customer data.
- Simple, single-turn or short chat tasks that need no tool calls and no
  strict structured output.

Not allowed:

- Secrets or credentials: API keys, tokens, passwords, pairing codes, private
  URLs, cookies.
- Private data: personal information, customer data, private code or repos,
  internal documents, regulated or confidential material, unpublished plans.
- Code, gates or private-data workflows: those stay on the paid or local
  lanes.
- Tasks that need function/tool calling or strict structured output: the
  provider fragment declares `supportsTools: false` and
  `supportsUsageInStreaming: false`.
- High-stakes output that will be acted on without a person reading it.
- Any shared, public or multi-user deployment: this service is loopback-only
  and is not a shared service.

When in doubt, treat the task as not allowed and take the fallback path below.

## OpenClaw and fleet usage

Merge `models.providers.duck` from `fleet/openclaw-provider.json` into the
OpenClaw configuration. It points at `http://127.0.0.1:4141/v1` with
`api: "openai-completions"`, `auth: "none"` (the server's default when no key
is configured), zero cost metadata, and model ids matching the local
catalogue. Model references are `duck/gpt-4o-mini`, `duck/claude-3-haiku`,
`duck/llama-3.3`, `duck/mistral-small` and `duck/o3-mini`.

If the local server is started with `apiKey`/`DUCK_API_KEY`, replace
`auth: "none"` in the provider entry with the matching key configuration and
supply `DUCK_API_KEY` to the helper client and Calotype backend. Never commit
the key.

One-shot client:

```sh
node fleet/duck-client.mjs "Summarize this paragraph in one line: ..."
node fleet/duck-client.mjs --model llama-3.3 --system "Be brief." "Reply with OK"
```

`DUCK_CLIENT_BASE_URL`, `DUCK_CLIENT_MODEL` and `DUCK_API_KEY` override the
defaults. The client sends a non-streaming `/v1/chat/completions` request, so
it is for simple tasks, not tool calls.

Calotype image backend:

```sh
node fleet/calotype-backend.mjs --port 4142
```

Set `engine.url` in `calotype.json` to `http://127.0.0.1:4142` and leave
`engine.home` empty. The adapter reads the prompt and canvas size from the
Calotype graph, calls `/v1/images/generations`, and serves the PNG bytes to
Calotype's `/history` and `/view` calls. Each generated image logs one JSON
measurement line (`ms`, `bytes`, `size`, `model`, `source`). Only
`gpt-4o-mini` supports image generation; the route rejects other models.

Before using a lane, check the local process:

```sh
curl http://127.0.0.1:4141/health
```

The response should contain `"status":"ok"`, `modelCount: 5` and
`queueMax: 4`.

## Privacy rules

1. **Loopback only.** Leave `host` at `127.0.0.1` (or `localhost`/`::1`). The
   server rejects non-loopback hosts at startup and the Calotype backend
   rejects them at listen time. Do not tunnel, port-forward or publish the
   port.
2. **Send the least data.** Strip names, identifiers, credentials and private
   context before sending. Use a synthetic or public example when the real
   one cannot be shared. Never send secrets in a prompt or image prompt.
3. **Know what is logged.** Local request logs carry request id, method,
   path, status, duration and requested model; query values are replaced with
   `[redacted]`, and bodies, prompts, image data and authorization headers
   are never logged. Upstream duck.ai still receives the prompt.
4. **Close the local port when needed.** For another local process that should
   not call the endpoint, set `DUCK_API_KEY` (and pass it to trusted clients).
   CORS is closed by default; allowlist only explicit origins with
   `corsOrigins`/`DUCK_API_CORS_ORIGINS`.
5. **Handle images locally.** `/v1/images/generations` returns one image
   (`n: 1`). The Calotype backend keeps bytes in memory and Calotype writes
   its PNG and sidecar under its project `runs/` directory, which is ignored
   by git; delete run directories when the review is done.
6. **No committed secrets.** The provider fragment has no key; keep keys in
   environment variables or OpenClaw's secret configuration.

## Fallback rules

| Situation | Upstream or local answer | Rule |
| --- | --- | --- |
| Local queue full or upstream 429 | HTTP 429 with `Retry-After` (1s default) | Wait the advertised delay, retry at most once, then fall back to the paid/local model. Do not retry in a tight loop. |
| Session expired (418/429 on a session) | Server refreshes the session once automatically | Do not send a duplicate request from the client for this refresh; if the refreshed request still fails, fall back. |
| Image missing or bad response | HTTP 502 (`image missing from upstream` or `duck_response`) | Stop the image attempt; fall back to the ComfyUI/Calotype local engine or a paid image model. Never loop image retries. |
| Upstream protocol break | HTTP 502, for example `x-vqd-4 header not found` or `Upstream chat request rejected the session token (HTTP 418)` | Stop using the free lane for this task and report the failure. Measured live on 2026-12-22 with the current `x-vqd-hash-1` handshake: chat and image requests returned 502 in 2.139s and 1.045s with `Upstream chat request rejected the session token (HTTP 418)`; see `docs/live-upstream-verification.md`. The earlier pre-handshake image attempt returned 502 in 0.476s with `x-vqd-4 header not found` (see the measurement page). |
| Upstream unavailable/shape error | HTTP 502/503 | The server already retried its configured upstream attempts; do not add more client retries. Fall back to the paid/local model. |
| Timeout | HTTP 504 after the 30s upstream timeout | Shorten or split the prompt, or fall back. Do not resend the same long request repeatedly. |
| Bad request/model | HTTP 400 | Fix the request after checking model id/capability; this is not a reason to fall back silently. |
| Tool use, strict schema, private data, code or gates | None | Do not start on the free lane; route directly to the paid or local model. |

Routing order for an allowed simple task is free lane first, then the
configured paid/local OpenClaw model on any of the failures above. Chat
requests already try the server's model fallback chain on upstream
unavailable/response errors; the one-shot helper does not switch models on
its own, so the calling agent or OpenClaw fallback owns that decision. For an
image task, the fallback is Calotype's normal ComfyUI engine or a paid image
model.

After two consecutive free-lane failures in one run, stop using the free lane
for the rest of that run and finish on the fallback lane.
