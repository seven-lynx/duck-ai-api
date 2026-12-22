import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"

import { DEFAULT_CONFIG, setConfig } from "../src/config.ts"
import { renderMetrics } from "../src/lib/metrics.ts"
import { server } from "../src/server.ts"
import {
  postChat,
  requestUrl,
  stubClient,
  waitFor,
} from "./fixtures/route-harness.ts"

function sseResponse(): Response {
  return new Response(
    'data: {"role":"assistant","message":"ok","created":1,"action":"success"}\n\ndata: [DONE]\n\n',
    {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    },
  )
}

void test("renders Prometheus gauges for queue and sessions", () => {
  const text = renderMetrics({
    activeRequests: 1,
    queueDepth: 2,
    maxConcurrent: 4,
    maxQueued: 16,
    sessions: 3,
    maxSessions: 64,
    sessionTtlSeconds: 1800,
  })

  assert.ok(text.includes("# TYPE duck_ai_api_up gauge"))
  assert.ok(text.includes("duck_ai_api_up 1\n"))
  assert.ok(text.includes("duck_ai_api_queue_active 1\n"))
  assert.ok(text.includes("duck_ai_api_queue_depth 2\n"))
  assert.ok(text.includes("duck_ai_api_queue_limit 4\n"))
  assert.ok(text.includes("duck_ai_api_queue_waiting_limit 16\n"))
  assert.ok(text.includes("duck_ai_api_sessions 3\n"))
  assert.ok(text.includes("duck_ai_api_sessions_limit 64\n"))
  assert.ok(text.includes("duck_ai_api_session_ttl_seconds 1800\n"))
  assert.equal(text.endsWith("\n"), true)
})

void test("/metrics reports configured limits and live sessions", async (t: TestContext) => {
  const client = stubClient(t, {
    baseUrl: "http://upstream.test/duckchat/v1",
    maxConcurrent: 2,
    maxQueued: 3,
  })
  client.sessions.create({ header: "x-vqd-4", value: "vqd-1" }, "one")
  client.sessions.create({ header: "x-vqd-4", value: "vqd-2" }, "two")

  const response = await server.request("http://localhost/metrics")

  assert.equal(response.status, 200)
  assert.match(
    response.headers.get("content-type") ?? "",
    /text\/plain; version=0\.0\.4/,
  )
  const text = await response.text()
  assert.match(text, /duck_ai_api_queue_active 0\n/)
  assert.match(text, /duck_ai_api_queue_depth 0\n/)
  assert.match(text, /duck_ai_api_queue_limit 2\n/)
  assert.match(text, /duck_ai_api_queue_waiting_limit 3\n/)
  assert.match(text, /duck_ai_api_sessions 2\n/)
  assert.match(text, /duck_ai_api_sessions_limit 64\n/)
  assert.match(text, /duck_ai_api_session_ttl_seconds 1800\n/)
})

void test("/metrics requires bearer auth when apiKey is configured", async (t: TestContext) => {
  stubClient(t, { baseUrl: "http://upstream.test/duckchat/v1" })
  setConfig({ ...DEFAULT_CONFIG, apiKey: "metrics-secret" })
  t.after(() => {
    setConfig({ ...DEFAULT_CONFIG })
  })

  const blocked = await server.request("http://localhost/metrics")
  assert.equal(blocked.status, 401)

  const allowed = await server.request("http://localhost/metrics", {
    headers: { authorization: "Bearer metrics-secret" },
  })
  assert.equal(allowed.status, 200)
})

function delayedClient(t: TestContext) {
  const pending: Array<() => void> = []
  let chatFetches = 0
  const client = stubClient(t, {
    baseUrl: "http://upstream.test/duckchat/v1",
    maxConcurrent: 1,
    maxQueued: 2,
    retries: 0,
    fetchImpl: (input) => {
      if (requestUrl(input).endsWith("/status")) {
        return Promise.resolve(
          new Response(JSON.stringify({ status: "ok" }), {
            status: 200,
            headers: { "x-vqd-4": "vqd" },
          }),
        )
      }
      chatFetches++
      return new Promise<Response>((resolve) => {
        pending.push(() => {
          resolve(sseResponse())
        })
      })
    },
  })
  return {
    client,
    fetches: () => chatFetches,
    releaseNext: () => {
      const next = pending.shift()
      if (next !== undefined) next()
    },
  }
}

void test("queue and session gauges follow an in-flight request", async (t: TestContext) => {
  const { client, fetches, releaseNext } = delayedClient(t)

  const first = postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "one" }],
  })
  await waitFor(() => fetches() === 1)
  const second = postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "two" }],
  })
  await waitFor(() => client.queueDepth === 1)

  const metrics = await server.request("http://localhost/metrics")
  const text = await metrics.text()
  assert.match(text, /duck_ai_api_queue_active 1\n/)
  assert.match(text, /duck_ai_api_queue_depth 1\n/)
  assert.match(text, /duck_ai_api_sessions 1\n/)

  const health = await server.request("http://localhost/health")
  const healthBody = (await health.json()) as {
    queueDepth: number
    queueMax: number
  }
  assert.equal(healthBody.queueDepth, 1)
  assert.equal(healthBody.queueMax, 1)

  releaseNext()
  await first
  await waitFor(() => fetches() === 2)
  releaseNext()
  await second
})
