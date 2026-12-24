import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"

import { resetPoolState, setPoolClock } from "../src/lib/pool-image.ts"
import { server } from "../src/server.ts"
import { postImage } from "./fixtures/route-harness.ts"

const FAKE_TOKEN = "fake-cloudflare-token"
const FAKE_ACCOUNT = "fake-account-id"
const POOL_ENV_KEYS = [
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
  "POLLINATIONS_API_KEY",
]

interface PoolBody {
  created: number
  data: Array<{ b64_json?: string; url?: string }>
  provider: string
  model: string
  failover_from: Array<string>
  commercial: boolean
  watermark: boolean
}

interface HealthBody {
  pool: {
    ready: number
    cooling: number
    exhausted: number
    unconfigured: number
  }
}

interface FetchCall {
  url: string
  headers: Headers
}

type Handler = (url: string, init: RequestInit) => Promise<Response> | Response

function beginTest(t: TestContext, env: Record<string, string> = {}): void {
  const saved = POOL_ENV_KEYS.map((key) => [key, process.env[key]] as const)
  for (const key of POOL_ENV_KEYS) Reflect.deleteProperty(process.env, key)
  Object.assign(process.env, env)
  resetPoolState()
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) Reflect.deleteProperty(process.env, key)
      else process.env[key] = value
    }
    resetPoolState()
  })
}

function inputUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input
  if (input instanceof URL) return input.href
  return input.url
}

function stubFetch(t: TestContext, handler: Handler): Array<FetchCall> {
  const original = globalThis.fetch
  const calls: Array<FetchCall> = []
  globalThis.fetch = async (input, init = {}) => {
    const url = inputUrl(input)
    calls.push({
      url,
      headers: new Headers(init.headers),
    })
    return await handler(url, init)
  }
  t.after(() => {
    globalThis.fetch = original
  })
  return calls
}

function imageResponse(): Response {
  return new Response("ABC", {
    status: 200,
    headers: { "content-type": "image/png" },
  })
}

function cloudflareJson(base64 = "QUJD"): Response {
  const payload = JSON.stringify({ success: true, result: { image: base64 } })
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "application/json" },
  })
}

async function readPoolBody(response: Response): Promise<PoolBody> {
  return (await response.json()) as PoolBody
}

async function readPoolHealth(): Promise<HealthBody["pool"]> {
  const response = await server.request("http://localhost/health")
  assert.equal(response.status, 200)
  return ((await response.json()) as HealthBody).pool
}

function cloudflareEnv(): Record<string, string> {
  return {
    CLOUDFLARE_API_TOKEN: FAKE_TOKEN,
    CLOUDFLARE_ACCOUNT_ID: FAKE_ACCOUNT,
  }
}

void test("pool/image fails over on 429 with metadata and request shape", async (t: TestContext) => {
  beginTest(t, cloudflareEnv())
  setPoolClock(() => 1_000_000)
  const calls = stubFetch(t, (url) => {
    if (url.includes("api.cloudflare.com")) {
      return new Response("busy", {
        status: 429,
        headers: { "retry-after": "120" },
      })
    }
    return imageResponse()
  })

  const response = await postImage({
    prompt: "a cat",
    model: "pool/image",
    size: "512x512",
  })

  assert.equal(response.status, 200)
  const body = await readPoolBody(response)
  assert.equal(body.provider, "pollinations")
  assert.equal(body.model, "pollinations/sana")
  assert.deepEqual(body.failover_from, ["cloudflare/flux-1-schnell"])
  assert.equal(body.commercial, true)
  assert.equal(body.watermark, false)
  assert.equal(body.data[0]?.b64_json, "QUJD")

  const cloudflareCall = calls.find((call) =>
    call.url.includes("api.cloudflare.com"),
  )
  assert.ok(cloudflareCall)
  assert.ok(cloudflareCall.url.includes(`/accounts/${FAKE_ACCOUNT}/ai/run/`))
  assert.equal(
    cloudflareCall.headers.get("authorization"),
    `Bearer ${FAKE_TOKEN}`,
  )
  const pollinationsCall = calls.find((call) =>
    call.url.includes("image.pollinations.ai"),
  )
  assert.ok(pollinationsCall)
  const pollinationsUrl = new URL(pollinationsCall.url)
  assert.equal(pollinationsUrl.searchParams.get("model"), "sana")
  assert.equal(pollinationsUrl.searchParams.get("width"), "512")
  assert.equal(pollinationsUrl.searchParams.get("height"), "512")
  assert.deepEqual(await readPoolHealth(), {
    ready: 1,
    cooling: 1,
    exhausted: 0,
    unconfigured: 0,
  })
})

void test("pool/image skips a cooling provider and retries it after Retry-After", async (t: TestContext) => {
  beginTest(t, cloudflareEnv())
  let now = 2_000_000
  setPoolClock(() => now)
  let cloudflareCalls = 0
  stubFetch(t, (url) => {
    if (!url.includes("api.cloudflare.com")) return imageResponse()
    cloudflareCalls += 1
    if (cloudflareCalls === 1) {
      return new Response("busy", {
        status: 429,
        headers: { "retry-after": "120" },
      })
    }
    return cloudflareJson()
  })

  const first = await postImage({ prompt: "a cat", model: "pool/image" })
  assert.equal(first.status, 200)
  assert.equal((await readPoolBody(first)).provider, "pollinations")

  now += 60_000
  const second = await postImage({ prompt: "a cat", model: "pool/image" })
  assert.equal(second.status, 200)
  const secondBody = await readPoolBody(second)
  assert.equal(secondBody.provider, "pollinations")
  assert.deepEqual(secondBody.failover_from, [])
  assert.equal(cloudflareCalls, 1)
  assert.equal((await readPoolHealth()).cooling, 1)

  now += 61_000
  assert.deepEqual(await readPoolHealth(), {
    ready: 2,
    cooling: 0,
    exhausted: 0,
    unconfigured: 0,
  })
  const third = await postImage({ prompt: "a cat", model: "pool/image" })
  assert.equal(third.status, 200)
  const thirdBody = await readPoolBody(third)
  assert.equal(thirdBody.provider, "cloudflare")
  assert.equal(thirdBody.model, "cloudflare/flux-1-schnell")
  assert.deepEqual(thirdBody.failover_from, [])
})

void test("pool/image fails over on 402 quota and marks the provider exhausted", async (t: TestContext) => {
  beginTest(t, cloudflareEnv())
  let cloudflareCalls = 0
  stubFetch(t, (url) => {
    if (url.includes("api.cloudflare.com")) {
      cloudflareCalls += 1
      return new Response("quota", { status: 402 })
    }
    return imageResponse()
  })

  const first = await postImage({ prompt: "a cat", model: "pool/image" })
  assert.equal(first.status, 200)
  assert.equal((await readPoolBody(first)).provider, "pollinations")
  assert.deepEqual(await readPoolHealth(), {
    ready: 1,
    cooling: 0,
    exhausted: 1,
    unconfigured: 0,
  })

  const second = await postImage({ prompt: "a cat", model: "pool/image" })
  assert.equal(second.status, 200)
  assert.equal(cloudflareCalls, 1)
})

void test("pool/image fails over on network errors and 5xx responses", async (t: TestContext) => {
  beginTest(t, cloudflareEnv())
  let mode = "network"
  stubFetch(t, (url) => {
    if (!url.includes("api.cloudflare.com")) return imageResponse()
    if (mode === "network") throw new TypeError("fetch failed")
    return new Response("unavailable", { status: Number(mode) })
  })

  for (const current of ["network", "502", "503", "504"]) {
    mode = current
    resetPoolState()
    const response = await postImage({ prompt: "a cat", model: "pool/image" })
    assert.equal(response.status, 200, current)
    const body = await readPoolBody(response)
    assert.equal(body.provider, "pollinations", current)
    assert.deepEqual(body.failover_from, ["cloudflare/flux-1-schnell"], current)
    assert.equal((await readPoolHealth()).cooling, 1, current)
  }
})

void test("a pinned provider never falls back", async (t: TestContext) => {
  beginTest(t, cloudflareEnv())
  const calls = stubFetch(t, (url) => {
    if (url.includes("api.cloudflare.com")) {
      return new Response("busy", {
        status: 429,
        headers: { "retry-after": "60" },
      })
    }
    return imageResponse()
  })

  const response = await postImage({
    prompt: "a cat",
    model: "cloudflare/flux-1-schnell",
  })

  assert.equal(response.status, 429)
  assert.equal(response.headers.get("retry-after"), "60")
  const body = (await response.json()) as { error: { type: string } }
  assert.equal(body.error.type, "rate_limit_error")
  assert.equal(calls.length, 1)
  assert.equal(
    calls.some((call) => call.url.includes("pollinations")),
    false,
  )
  assert.equal((await readPoolHealth()).cooling, 1)

  const again = await postImage({
    prompt: "a cat",
    model: "cloudflare/flux-1-schnell",
  })
  assert.equal(again.status, 429)
  assert.equal(calls.length, 1)
})

void test("a pinned provider returns metadata without touching other providers", async (t: TestContext) => {
  beginTest(t, cloudflareEnv())
  const calls = stubFetch(t, (url) => {
    if (url.includes("api.cloudflare.com")) return cloudflareJson("QUJD")
    return imageResponse()
  })

  const response = await postImage({
    prompt: "a cat",
    model: "cloudflare/flux-1-schnell",
  })

  assert.equal(response.status, 200)
  const body = await readPoolBody(response)
  assert.equal(body.provider, "cloudflare")
  assert.equal(body.model, "cloudflare/flux-1-schnell")
  assert.deepEqual(body.failover_from, [])
  assert.equal(body.commercial, true)
  assert.equal(body.watermark, false)
  assert.equal(body.data[0]?.b64_json, "QUJD")
  assert.equal(calls.length, 1)
  assert.match(calls[0]?.url ?? "", /black-forest-labs\/flux-1-schnell/)
  assert.equal(calls[0]?.headers.get("authorization"), `Bearer ${FAKE_TOKEN}`)
})

void test("/health reports pool ready, cooling, exhausted and unconfigured counts", async (t: TestContext) => {
  beginTest(t)

  assert.deepEqual(await readPoolHealth(), {
    ready: 1,
    cooling: 0,
    exhausted: 0,
    unconfigured: 1,
  })
  process.env.CLOUDFLARE_API_TOKEN = FAKE_TOKEN
  process.env.CLOUDFLARE_ACCOUNT_ID = FAKE_ACCOUNT
  assert.deepEqual(await readPoolHealth(), {
    ready: 2,
    cooling: 0,
    exhausted: 0,
    unconfigured: 0,
  })
})
