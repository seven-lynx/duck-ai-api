import consola from "consola"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"

import { UpstreamResponseError } from "../src/lib/errors.ts"
import { getStatus, getVqdToken } from "../src/services/status/service.ts"
import { UpstreamClient } from "../src/services/upstream/client.ts"
import { setUpstreamClient } from "../src/services/upstream/instance.ts"

const SECRET_COOKIE = "session=super-secret-cookie"
const SECRET_VALUE = "super-secret-value"
const SECRET_HASH = "super-secret-vqd-hash"

function captureConsolaError(t: TestContext): Array<string> {
  const mutable = consola as unknown as {
    error: (...args: Array<unknown>) => void
  }
  const original = mutable.error
  const logged: Array<string> = []
  mutable.error = (...args: Array<unknown>) => {
    logged.push(args.map(String).join(" "))
  }
  t.after(() => {
    mutable.error = original
  })
  return logged
}

function useStatusClient(
  t: TestContext,
  headers: Record<string, string>,
  onFetch: () => void = () => {},
): void {
  const client = new UpstreamClient({
    baseUrl: "http://upstream.test/duckchat/v1",
    retries: 2,
    retryDelayMs: 0,
    sleep: () => Promise.resolve(),
    fetchImpl: () => {
      onFetch()
      return Promise.resolve(
        new Response(JSON.stringify({ status: "ok" }), {
          status: 200,
          headers: { "content-type": "application/json", ...headers },
        }),
      )
    },
  })
  setUpstreamClient(client)
  t.after(() => {
    setUpstreamClient(undefined)
  })
}

void test("passes through a 200 status response carrying x-vqd-hash-1 without logging its value", async (t: TestContext) => {
  const logged = captureConsolaError(t)
  let calls = 0
  useStatusClient(
    t,
    { "x-vqd-hash-1": SECRET_HASH, "set-cookie": SECRET_COOKIE },
    () => {
      calls++
    },
  )

  const status = await getStatus()

  assert.equal(calls, 1)
  assert.equal(status.status, 200)
  assert.equal(status.headers.get("x-vqd-hash-1"), SECRET_HASH)
  assert.equal(status.headers.get("x-vqd-4"), null)
  assert.deepEqual(status.response, { status: "ok" })
  assert.equal(logged.length, 0)
  assert.equal(logged.join(" ").includes("super-secret-vqd-hash"), false)
})

void test("reads x-vqd-hash-1 when x-vqd-4 is absent", async (t: TestContext) => {
  useStatusClient(t, { "x-vqd-hash-1": "hash-token" })

  const token = await getVqdToken()

  assert.deepEqual(token, { header: "x-vqd-hash-1", value: "hash-token" })
})

void test("keeps x-vqd-4 support for older status responses", async (t: TestContext) => {
  useStatusClient(t, { "x-vqd-4": "vqd-4-token" })

  const token = await getVqdToken()

  assert.deepEqual(token, { header: "x-vqd-4", value: "vqd-4-token" })
})

void test("prefers x-vqd-4 when both status headers are present", async (t: TestContext) => {
  useStatusClient(t, {
    "x-vqd-4": "vqd-4-token",
    "x-vqd-hash-1": "hash-token",
  })

  const token = await getVqdToken()

  assert.deepEqual(token, { header: "x-vqd-4", value: "vqd-4-token" })
})

void test("throws a typed missing-header error without logging secret values", async (t: TestContext) => {
  const logged = captureConsolaError(t)
  let calls = 0
  useStatusClient(
    t,
    { "set-cookie": SECRET_COOKIE, "x-other-token": SECRET_VALUE },
    () => {
      calls++
    },
  )

  await assert.rejects(getVqdToken(), (error: unknown) => {
    assert.ok(error instanceof UpstreamResponseError)
    assert.equal(error.status, 502)
    assert.equal(error.code, "missing_vqd_header")
    assert.match(error.message, /x-vqd-4/)
    assert.match(error.message, /x-vqd-hash-1/)
    assert.match(error.message, /HTTP 200/)
    assert.match(error.message, /content-type application\/json/)
    return true
  })

  assert.equal(calls, 1)
  assert.equal(logged.length, 1)
  assert.match(logged[0], /x-vqd-4/)
  assert.match(logged[0], /x-vqd-hash-1/)
  assert.match(logged[0], /HTTP 200/)
  assert.match(logged[0], /set-cookie/)
  assert.match(logged[0], /x-other-token/)
  assert.equal(logged[0].includes("super-secret-cookie"), false)
  assert.equal(logged[0].includes("super-secret-value"), false)
})
