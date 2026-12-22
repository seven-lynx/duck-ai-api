# Duck.ai upstream protocol

Measured on 2026-12-22 from Windows with Node 24.24.0 using
`node scripts/probe-status.mjs --json` against
`https://duckduckgo.com/duckchat/v1/status`.

## Measured status response

- HTTP status: `200`
- `content-type`: `application/json; charset=utf-8`
- `x-vqd-hash-1`: present
- `x-vqd-4`: absent
- JSON response shape:
  `{grant: null, secondaryStatus: string, status: string, statusV2: number}`

The `x-vqd-hash-1` value is an opaque standard-base64 string: one segment (no
dots), standard base64 alphabet (`A-Z`, `a-z`, `0-9`, `+`, `/`), padding varies,
and its length varies between responses (5612 and 6444 characters observed).
It does not decode to JSON and is not a JWT. Treat it as an opaque token and
never print or log the value; the probe prints header names and the JSON shape
only.

## Handshake

1. The client sends `GET /status` with `x-vqd-accept: 1` and the browser-like
   headers in `scripts/probe-status.mjs`.
2. Older upstreams answer `200` with `x-vqd-4`. The client stores that value
   and sends `x-vqd-4: <value>` on `POST /chat`.
3. The current upstream answers `200` with `x-vqd-hash-1` and no `x-vqd-4`.
   The client stores that value and sends `x-vqd-hash-1: <value>` on
   `POST /chat`.
4. On `418` or `429` the client refreshes once with another `/status` request
   and retries the chat request with the refreshed token.
5. When neither header is present the client raises a typed
   `UpstreamResponseError` (HTTP 502, code `missing_vqd_header`) naming the
   missing header and the response identity; it does not retry in a loop.

The response body only carries metadata such as `status`; the protocol token
travels in the response header, never in the body.

## Measured chat 418 response

Measured on 2026-12-22 against the live upstream
`https://duckduckgo.com/duckchat/v1` from Windows with Node v24.24.0. The probe
used the same random browser-like header generator as `src/lib/headers.ts`.
No token, cookie or header value is recorded here.

Preamble: `GET /status` returned HTTP `200`, content-type
`application/json; charset=utf-8`, `x-vqd-hash-1` present, `x-vqd-4` absent,
no `set-cookie`, and response header names
`cache-control, connection, content-encoding, content-security-policy,
content-type, date, etag, expect-ct, expires, nel, permissions-policy,
referrer-policy, report-to, server, strict-transport-security,
transfer-encoding, vary, x-content-type-options, x-frame-options,
x-vqd-hash-1, x-xss-protection`.

Status request header names sent (sorted, lower case):
`accept-encoding, accept-language, cache-control, connection, dnt, priority,
sec-ch-ua, sec-fetch-dest, sec-fetch-mode, sec-fetch-site, user-agent,
x-vqd-accept`.

Chat request: `POST /chat` with the JSON body for `gpt-4o-mini` and one user
message. Chat request header names sent (sorted, lower case):
`accept, accept-encoding, accept-language, connection, content-type, cookie,
dnt, priority, sec-ch-ua, sec-fetch-dest, sec-fetch-mode, sec-fetch-site,
user-agent, x-vqd-hash-1`.

- Response status: `418`
- Response `content-type`: `application/json; charset=utf-8`
- Response body size: `590` bytes
- Response body shape (keys and types only):
  `{action: string, cd: {cc: string, e: number, er: null, gk: string, i: string, iadb: number, o: string, p: string, q: string, r: string, s: string, sc: number}, overrideCode: string, status: number, type: string}`
- Response header names: `connection, content-length, content-type, date, etag,
expect-ct, nel, permissions-policy, referrer-policy, report-to, server,
strict-transport-security, x-content-type-options, x-frame-options,
x-xss-protection`

### Tested hypothesis: fresh session token

Hypothesis: the `418` comes from a stale `x-vqd-hash-1` value from the first
`/status` call.

Test: after the `418`, issue a second `GET /status` with the same headers and
retry the identical `POST /chat` using the new `x-vqd-hash-1` value. The request
header names stayed the same; only the token value changed.

Result: still HTTP `418`, same `content-type`
`application/json; charset=utf-8`, same `590`-byte body shape. A fresh session
token alone does not change the result.

Unverified: the meaning of the body fields, whether the upstream expects a
derived or solved `x-vqd-hash-1` value, header ordering, and all other headers.
Do not treat any of these as proven.
