import consola from "consola"
import { Hono } from "hono"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"

import { QUEUE_RETRY_AFTER_SECONDS } from "../src/lib/constants.ts"
import {
  ApiError,
  InvalidRequestError,
  QueueOverflowError,
  SessionTokenRejectedError,
  UpstreamRateLimitError,
  UpstreamResponseError,
  UpstreamUnavailableError,
  errorFromUpstreamResponse,
  errorResponse,
  parseRetryAfter,
  toApiError,
} from "../src/lib/errors.ts"

function muteConsolaError(t: TestContext): void {
  const mutable = consola as unknown as {
    error: (...args: Array<unknown>) => void
  }
  const original = mutable.error
  mutable.error = () => {}
  t.after(() => {
    mutable.error = original
  })
}

async function respondWith(error: unknown): Promise<Response> {
  const app = new Hono()
  app.get("/", (c) => errorResponse(c, error))
  return await app.request("http://localhost/")
}

void test("maps upstream statuses to typed local errors", () => {
  for (const status of [400, 404, 422]) {
    const error = errorFromUpstreamResponse(
      new Response("{}", { status }),
      "Upstream chat request",
    )
    assert.ok(error instanceof InvalidRequestError)
    assert.equal(error.status, 400)
    assert.equal(error.type, "invalid_request_error")
    assert.match(error.message, /Upstream chat request/)
    assert.match(error.message, new RegExp(`HTTP ${status}`))
  }

  for (const status of [408, 500, 502, 503, 504]) {
    const error = errorFromUpstreamResponse(
      new Response("{}", { status }),
      "Upstream chat request",
    )
    assert.ok(error instanceof UpstreamUnavailableError)
    assert.equal(error.status, 503)
    assert.equal(error.type, "upstream_unavailable")
    assert.match(error.message, new RegExp(`HTTP ${status}`))
  }

  const rejected = errorFromUpstreamResponse(
    new Response("{}", { status: 418 }),
  )
  assert.ok(rejected instanceof SessionTokenRejectedError)
  assert.ok(rejected instanceof UpstreamResponseError)
  assert.equal(rejected.status, 502)
  assert.equal(rejected.type, "upstream_error")
  assert.match(rejected.message, /HTTP 418/)

  const other = errorFromUpstreamResponse(new Response("{}", { status: 403 }))
  assert.ok(other instanceof UpstreamResponseError)
  assert.equal(other.status, 502)
  assert.equal(other.type, "upstream_error")
  assert.match(other.message, /HTTP 403/)
})

void test("maps an upstream 429 with Retry-After", () => {
  const withHeader = errorFromUpstreamResponse(
    new Response("{}", { status: 429, headers: { "retry-after": "9" } }),
  )
  assert.ok(withHeader instanceof UpstreamRateLimitError)
  assert.equal(withHeader.status, 429)
  assert.equal(withHeader.type, "rate_limit_error")
  assert.equal(withHeader.code, "upstream_rate_limit")
  assert.equal(withHeader.retryAfter, 9)
  assert.equal(withHeader.retryAfterSeconds, 9)

  const withoutHeader = errorFromUpstreamResponse(
    new Response("{}", { status: 429 }),
  )
  assert.ok(withoutHeader instanceof UpstreamRateLimitError)
  assert.equal(withoutHeader.retryAfter, QUEUE_RETRY_AFTER_SECONDS)
})

void test("parses Retry-After seconds, HTTP dates and invalid values", () => {
  assert.equal(parseRetryAfter("7"), 7)
  assert.equal(parseRetryAfter(" 12 "), 12)
  assert.equal(parseRetryAfter("0"), 0)
  assert.equal(parseRetryAfter(null), undefined)
  assert.equal(parseRetryAfter(undefined), undefined)
  assert.equal(parseRetryAfter(""), undefined)
  assert.equal(parseRetryAfter("   "), undefined)
  assert.equal(parseRetryAfter("not-a-date"), undefined)

  const past = new Date(Date.now() - 5_000).toUTCString()
  assert.equal(parseRetryAfter(past), 0)

  const future = new Date(Date.now() + 60_000).toUTCString()
  const seconds = parseRetryAfter(future)
  assert.ok(seconds !== undefined)
  assert.ok(seconds >= 50 && seconds <= 60, `expected about 60, got ${seconds}`)
})

void test("maps unknown errors to a 500 unknown_error without leaking details", async (t: TestContext) => {
  muteConsolaError(t)
  const cause = new Error("secret upstream detail")
  const apiError = toApiError(cause)

  assert.ok(apiError instanceof ApiError)
  assert.equal(apiError.status, 500)
  assert.equal(apiError.type, "unknown_error")
  assert.equal(apiError.message, "An unknown error occurred")
  assert.equal(apiError.cause, cause)
  assert.equal(apiError.message.includes("secret"), false)

  const existing = new InvalidRequestError("bad request")
  assert.equal(toApiError(existing), existing)

  const response = await respondWith(apiError)
  assert.equal(response.status, 500)
  const body = (await response.json()) as {
    error: { code?: string; message: string; type: string }
  }
  assert.deepEqual(body, {
    error: { message: "An unknown error occurred", type: "unknown_error" },
  })
})

void test("renders Retry-After and optional error codes", async (t: TestContext) => {
  muteConsolaError(t)

  const rate = await respondWith(new UpstreamRateLimitError(2.2, "slow down"))
  assert.equal(rate.status, 429)
  assert.equal(rate.headers.get("retry-after"), "3")
  assert.deepEqual(await rate.json(), {
    error: {
      message: "slow down",
      type: "rate_limit_error",
      code: "upstream_rate_limit",
    },
  })

  const queue = await respondWith(new QueueOverflowError(0))
  assert.equal(queue.status, 429)
  assert.equal(queue.headers.get("retry-after"), "0")
  const queueBody = (await queue.json()) as { error: { code?: string } }
  assert.equal(queueBody.error.code, "queue_overflow")

  const invalid = await respondWith(new InvalidRequestError("bad"))
  assert.equal(invalid.status, 400)
  assert.equal(invalid.headers.get("retry-after"), null)
  assert.deepEqual(await invalid.json(), {
    error: { message: "bad", type: "invalid_request_error" },
  })

  const shape = await respondWith(new UpstreamResponseError("bad shape"))
  assert.equal(shape.status, 502)
  const shapeBody = (await shape.json()) as { error: { type: string } }
  assert.equal(shapeBody.error.type, "upstream_error")
})
