import consola from "consola"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"

import { UpstreamResponseError } from "../src/lib/errors.ts"
import { getXqvd4 } from "../src/services/status/service.ts"
import { UpstreamClient } from "../src/services/upstream/client.ts"
import { setUpstreamClient } from "../src/services/upstream/instance.ts"

const SECRET_COOKIE = "session=super-secret-cookie"
const SECRET_VALUE = "super-secret-value"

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

function useTokenlessClient(t: TestContext, onFetch: () => void): void {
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
          headers: {
            "content-type": "application/json",
            "set-cookie": SECRET_COOKIE,
            "x-other-token": SECRET_VALUE,
          },
        }),
      )
    },
  })
  setUpstreamClient(client)
  t.after(() => {
    setUpstreamClient(undefined)
  })
}

void test("throws a typed missing-header error without logging secret values", async (t: TestContext) => {
  const logged = captureConsolaError(t)
  let calls = 0
  useTokenlessClient(t, () => {
    calls++
  })

  await assert.rejects(getXqvd4(), (error: unknown) => {
    assert.ok(error instanceof UpstreamResponseError)
    assert.equal(error.status, 502)
    assert.equal(error.code, "missing_vqd_header")
    assert.match(error.message, /x-vqd-4/)
    assert.match(error.message, /HTTP 200/)
    assert.match(error.message, /content-type application\/json/)
    return true
  })

  assert.equal(calls, 1)
  assert.equal(logged.length, 1)
  assert.match(logged[0], /x-vqd-4/)
  assert.match(logged[0], /HTTP 200/)
  assert.match(logged[0], /set-cookie/)
  assert.match(logged[0], /x-other-token/)
  assert.equal(logged[0].includes("super-secret-cookie"), false)
  assert.equal(logged[0].includes("super-secret-value"), false)
})
