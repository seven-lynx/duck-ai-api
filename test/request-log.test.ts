import consola from "consola"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"

import { DEFAULT_CONFIG, resetConfig, setConfig } from "../src/config.ts"
import { formatRequestLog, redactPath } from "../src/lib/request-log.ts"
import { server } from "../src/server.ts"

function configureDefault(t: TestContext): void {
  setConfig({ ...DEFAULT_CONFIG })
  t.after(() => {
    setConfig({ ...DEFAULT_CONFIG })
    resetConfig()
  })
}

function captureInfo(t: TestContext): Array<string> {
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
  return lines
}

void test("cleans control characters from log fields", () => {
  const line = formatRequestLog({
    requestId: "req\n1\t2",
    method: "PO\nST",
    path: "/v1/models\nX?api_key=secret\nvalue",
    status: 200,
    durationMs: 5,
    model: "gpt-4o-mini\r\nnext",
  })

  for (const char of line) {
    const code = char.codePointAt(0) ?? 0
    assert.equal(code < 32 || code === 127, false)
  }
  assert.match(line, /request_id=req 1 2/)
  assert.match(line, /method=PO ST/)
  assert.match(line, /path=\/v1\/models X\?api_key=\[redacted\]/)
  assert.match(line, /model=gpt-4o-mini {2}next/)
  assert.equal(line.includes("secret"), false)
})

void test("truncates long log fields with an ellipsis", () => {
  const line = formatRequestLog({
    requestId: "r".repeat(100),
    method: "M".repeat(30),
    path: "/v1/models",
    status: 200,
    durationMs: 1,
    model: "m".repeat(100),
  })

  assert.match(line, new RegExp(`request_id=${"r".repeat(80)}\\.\\.\\.`))
  assert.match(line, new RegExp(`method=${"M".repeat(16)}\\.\\.\\.`))
  assert.match(line, new RegExp(`model=${"m".repeat(80)}\\.\\.\\.`))

  const boundary = formatRequestLog({
    requestId: "r".repeat(80),
    method: "M".repeat(16),
    path: "/v1/models",
    status: 200,
    durationMs: 1,
    model: "m".repeat(80),
  })
  assert.equal(boundary.includes("..."), false)

  const longPath = `/${"p".repeat(300)}`
  const cleanedPath = redactPath(longPath)
  assert.equal(cleanedPath.length, 243)
  assert.equal(cleanedPath.endsWith("..."), true)

  const longQuery = `/x?${Array.from(
    { length: 20 },
    (_, index) => `${"k".repeat(30)}${index}=${"v".repeat(20)}`,
  ).join("&")}`
  const cleanedQuery = redactPath(longQuery)
  assert.equal(cleanedQuery.length, 303)
  assert.equal(cleanedQuery.endsWith("..."), true)
})

void test("redacts query values while keeping keys", () => {
  assert.equal(
    redactPath("https://example.test/v1/models?token=abc"),
    "/v1/models?token=[redacted]",
  )
  assert.equal(redactPath("/v1/models?"), "/v1/models")
  assert.equal(redactPath("/v1/models?&&"), "/v1/models")
  assert.equal(
    redactPath("/v1/models? api_key =secret&model=x"),
    "/v1/models?api_key=[redacted]&model=[redacted]",
  )
  assert.equal(redactPath(""), "")
})

void test("cleans and returns an inbound x-request-id header", async (t: TestContext) => {
  configureDefault(t)
  const lines = captureInfo(t)

  const response = await server.request("http://localhost/health", {
    headers: { "x-request-id": "  client-req-42  " },
  })

  assert.equal(response.status, 200)
  assert.equal(response.headers.get("x-request-id"), "client-req-42")
  const logged = lines.find((line) => line.startsWith("request_id="))
  assert.ok(logged)
  assert.match(logged, /^request_id=client-req-42 /)

  const longId = "i".repeat(100)
  const truncated = await server.request("http://localhost/health", {
    headers: { "x-request-id": longId },
  })
  assert.equal(truncated.headers.get("x-request-id"), `${"i".repeat(80)}...`)
})

void test("generates a request id when none is supplied", async (t: TestContext) => {
  configureDefault(t)
  const lines = captureInfo(t)

  const cases: Array<Record<string, string>> = [{}, { "x-request-id": "   " }]
  for (const headers of cases) {
    const response = await server.request("http://localhost/health", {
      headers,
    })
    const id = response.headers.get("x-request-id") ?? ""
    assert.match(
      id,
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    )
  }
  assert.equal(lines.filter((line) => line.startsWith("request_id=")).length, 2)
})
