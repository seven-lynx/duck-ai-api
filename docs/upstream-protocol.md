# Duck.ai upstream protocol

Measured on 2026-12-22 from Windows with Node 24.24.0 against
`https://duck.ai/duckchat/v1/status` with `node scripts/probe-status.mjs --json`.
The chat endpoint must be `https://duck.ai/duckchat/v1`; requesting chat on
`https://duckduckgo.com/duckchat/v1` now answers HTTP 418 with an unsupported
entrypoint message.

## Measured status response

- HTTP status: `200`
- `content-type`: `application/json; charset=utf-8`
- `x-vqd-hash-1`: present
- `x-vqd-4`: absent
- JSON response shape:
  `{grant: null, secondaryStatus: string, status: string, statusV2: number}`

`x-vqd-hash-1` is standard base64 of an obfuscated async JavaScript challenge
(not JSON and not a JWT). The script inspects a browser-shaped DOM and returns
an object with `server_hashes`, `client_hashes`, `signals` and `meta`. Never
print, log or commit the token or the challenge body.

## Handshake

1. The client sends `GET /status` on `duck.ai` with `x-vqd-accept: 1`, a
   consistent Chromium fingerprint (User-Agent, `Sec-Ch-UA` client hints,
   `Origin: https://duck.ai`, `Referer: https://duck.ai/`) and `cache-control:
   no-store`. Older upstreams answer `200` with `x-vqd-4`; the client stores
   that value unchanged and sends `x-vqd-4: <value>` on `POST /chat`.
2. Current upstreams answer `200` with `x-vqd-hash-1`. The client decodes the
   base64 challenge, evaluates it in an isolated `node:vm` context with a
   minimal DOM shim (`src/lib/vqd-challenge.ts`), SHA-256 hashes each
   `client_hashes` entry and base64-encodes the resulting JSON with
   `meta.origin`, `meta.stack` and `meta.duration` added. That value is sent as
   `x-vqd-hash-1` on `POST /chat`.
3. The solver's shim covers the challenge checks seen live: consistent user
   agent, native `parseInt`, `Array` subclass and `Error` behavior,
   `Object.prototype.toString.call(window) === "[object Window]"`,
   `Object.isSealed(Math)`, body child mutation, `NodeList` return type,
   `HTMLDivElement`/`HTMLElement`/`Element` inheritance, layout properties,
   `getComputedStyle` display, the `#jsa` iframe with its CSP meta and sandbox
   attribute, the `__DDG_BE_VERSION__` / `__DDG_FE_CHAT_HASH__` window
   properties, `navigator.webdriver === true` (false for a normal browser),
   `iframe.contentWindow.self.get` (absent), and window top pollution checks.
   For the four malformed `innerHTML` fragments used by the challenge, the shim
   uses the serialized length and descendant count measured in Chromium:
   `<p><div></p><p></div` -> 32/4, `<li><div></li><li></div` -> 29/3,
   `<div><div></div><div></div` -> 33/3, `<br><div></br><br></div` -> 23/4.
4. `POST /chat` on `duck.ai` sends the current request shape: `messages` with
   `content` as text parts (`{type:"text",text:"..."}`), `metadata`, the
   `canUseTools`/`canDelegateImageGeneration` flags, `x-fe-version: dev-hash`,
   base64 `x-fe-signals` (`{start,events:[],end:0}`), the `dcs`/`dcm` cookie and
   the solved `x-vqd-hash-1` header.
5. Current chat SSE events include assistant text chunks
   (`{role:"assistant",message,created,action}` with millisecond `created`),
   `[PING]` and `[CHAT_TITLE:...]` control lines, `tool-invocation` records and
   `ui-component` `generate-image` records. Image generation is exposed as a
   `ui-component` event with `data.status === "success"`, `data.b64Image` and
   `data.format`; partial image events have `data.status === "partial"` and are
   ignored.
6. On `418` or `429` the client refreshes once with another `/status` request,
   solves the new challenge if present, and retries the chat request with the
   refreshed token.
7. When neither header is present the client raises a typed
   `UpstreamResponseError` (HTTP 502, code `missing_vqd_header`) naming the
   missing header and the response identity; it does not retry in a loop.
8. `/duckchat/v1/models` lists the current upstream model ids. The wrapper maps
   its stable public model names to current free-tier ids: `claude-3-haiku` ->
   `claude-haiku-5-5`, `gpt-4o-mini` -> `gpt-5.4-mini`, `llama-3.3` ->
   `tinfoil/gemma4-31b`, `mistral-small` -> `mistral-small-2603`, `o3-mini` ->
   `gpt-6-luna`.

## Session chain (QVD)

A QVD value is a per-conversation chain identifier, not a bearer token. The
chain works like this:

1. `GET /status` issues a new QVD (`x-vqd-4` on older upstreams, the
   `x-vqd-hash-1` challenge on current ones).
2. The first chat message sends that value; the upstream answers with the next
   QVD in the chain.
3. The returned value continues only that conversation. A message carrying a
   value from a different history is rejected, so the token has to travel with
   its conversation and be replaced by the next one after every reply.

The local process keeps that chain in a bounded, in-memory session store keyed
by conversation, drops it after 30 minutes idle and evicts the least recently
used session past 64. A restart begins a new chain; a `418`/`429` refreshes the
chain once through another `/status` request before the request fails.

## Earlier 418 measurement

Before the challenge solver was implemented, the same status response was
treated as an opaque token and `POST /chat` answered HTTP `418` with a 590-byte
JSON body. A fresh status token still returned `418`. That record is kept in
`docs/live-upstream-verification.md` history; the current client solves the
challenge and the live chat and image routes return HTTP `200`.
