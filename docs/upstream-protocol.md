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
