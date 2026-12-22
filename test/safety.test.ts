import consola from "consola"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"

import { DEFAULT_CONFIG, resetConfig, setConfig } from "../src/config.ts"
import {
  extractBearerToken,
  bearerMatches,
  isPublicPath,
} from "../src/lib/auth.ts"
import { formatRequestLog, redactPath } from "../src/lib/request-log.ts"
import { server } from "../src/server.ts"
import { setup } from "./fixtures/route-harness.ts"

function configure(
  t: TestContext,
  overrides: Partial<typeof DEFAULT_CONFIG> & {
    apiKey?: string
    corsOrigins?: Array<string>
  },
): void {
  setConfig({ ...DEFAULT_CONFIG, ...overrides })
  t.after(() => {
    setConfig({ ...DEFAULT_CONFIG })
    resetConfig()
  })
}

void test("extracts bearer tokens and compares them", () => {
  assert.equal(extractBearerToken("Bearer secret"), "secret")
  assert.equal(extractBearerToken("bearer   secret"), "secret")
  assert.equal(extractBearerToken("Basic secret"), undefined)
  assert.equal(extractBearerToken(undefined), undefined)
  assert.equal(bearerMatches("Bearer secret", "secret"), true)
  assert.equal(bearerMatches("Bearer other", "secret"), false)
  assert.equal(isPublicPath("/health"), true)
  assert.equal(isPublicPath("/v1/models"), false)
})

void test("keeps routes open when no apiKey is configured", async (t) => {
  configure(t, {})

  const response = await server.request("http://localhost/v1/models")

  assert.equal(response.status, 200)
})

void test("requires bearer auth on API routes when apiKey is configured", async (t) => {
  configure(t, { apiKey: "secret-token" })

  const health = await server.request("http://localhost/health")
  assert.equal(health.status, 200)

  const missing = await server.request("http://localhost/v1/models")
  assert.equal(missing.status, 401)
  assert.match(missing.headers.get("www-authenticate") ?? "", /Bearer/)
  const missingBody = (await missing.json()) as {
    error: { type: string; code?: string }
  }
  assert.equal(missingBody.error.type, "authentication_error")
  assert.equal(missingBody.error.code, "invalid_api_key")

  const wrong = await server.request("http://localhost/v1/models", {
    headers: { authorization: "Bearer wrong-token" },
  })
  assert.equal(wrong.status, 401)

  const allowed = await server.request("http://localhost/v1/models", {
    headers: { authorization: "Bearer secret-token" },
  })
  assert.equal(allowed.status, 200)
})

void test("refuses a cross-origin request unless its origin is allowlisted", async (t) => {
  configure(t, { corsOrigins: ["http://localhost:5173"] })

  const allowed = await server.request("http://localhost/health", {
    headers: { origin: "http://localhost:5173" },
  })
  assert.equal(
    allowed.headers.get("access-control-allow-origin"),
    "http://localhost:5173",
  )

  const blocked = await server.request("http://localhost/health", {
    headers: { origin: "http://evil.example" },
  })
  assert.equal(blocked.headers.get("access-control-allow-origin"), null)

  const preflight = await server.request(
    "http://localhost/v1/chat/completions",
    {
      method: "OPTIONS",
      headers: {
        origin: "http://localhost:5173",
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization,content-type",
      },
    },
  )
  assert.equal(preflight.status, 204)
  assert.equal(
    preflight.headers.get("access-control-allow-origin"),
    "http://localhost:5173",
  )
  assert.match(
    preflight.headers.get("access-control-allow-methods") ?? "",
    /POST/,
  )
  assert.match(
    (preflight.headers.get("access-control-allow-headers") ?? "").toLowerCase(),
    /authorization/,
  )
})

void test("ignores all cross-origin requests when no origins are configured", async (t) => {
  configure(t, {})

  const response = await server.request("http://localhost/health", {
    headers: { origin: "http://localhost:5173" },
  })

  assert.equal(response.headers.get("access-control-allow-origin"), null)
})

void test("redacts query values and formats one request log line", () => {
  assert.equal(
    redactPath(
      "http://localhost:4141/v1/chat/completions?api_key=secret&model=gpt-4o-mini",
    ),
    "/v1/chat/completions?api_key=[redacted]&model=[redacted]",
  )
  assert.equal(
    redactPath("https://example.test/v1/models?token=abc"),
    "/v1/models?token=[redacted]",
  )
  assert.equal(redactPath("/health"), "/health")

  const line = formatRequestLog({
    requestId: "req-1",
    method: "POST",
    path: "/v1/chat/completions?api_key=secret",
    status: 200,
    durationMs: 12,
    model: "gpt-4o-mini",
  })
  assert.equal(
    line,
    "request_id=req-1 method=POST path=/v1/chat/completions?api_key=[redacted] status=200 duration_ms=12 model=gpt-4o-mini",
  )
  assert.equal(line.includes("secret"), false)
})

void test("logs a redacted request without bodies or tokens", async (t) => {
  configure(t, {})
  await setup(t)

  const mutable = consola as unknown as {
    info: (...args: Array<unknown>) => void
  }
  const original = mutable.info
  const lines: Array<string> = []
  mutable.info = (...args: Array<unknown>) => {
    lines.push(args.map(String).join(" "))
  }
  t.after(() => {
    mutable.info = original
  })

  const response = await server.request(
    "http://localhost/v1/chat/completions?api_key=query-secret",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        messages: [{ role: "user", content: "top secret prompt" }],
      }),
    },
  )
  assert.equal(response.status, 200)
  await response.text()

  const logged = lines.find((line) => line.startsWith("request_id="))
  assert.ok(logged, `no request log line in ${JSON.stringify(lines)}`)
  assert.match(logged, /method=POST/)
  assert.match(logged, /path=\/v1\/chat\/completions\?api_key=\[redacted\]/)
  assert.match(logged, /status=200/)
  assert.match(logged, /model=gpt-4o-mini/)
  assert.equal(logged.includes("query-secret"), false)
  assert.equal(logged.includes("top secret prompt"), false)
  assert.equal(response.headers.get("x-request-id")?.length !== 0, true)
})
