import assert from "node:assert/strict"
import test from "node:test"

import { SessionStore } from "../src/lib/sessions.ts"
import {
  QueueOverflowError,
  UpstreamClient,
  UpstreamTimeoutError,
  UpstreamUnavailableError,
} from "../src/services/upstream/client.ts"

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 1_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("condition was not reached")
    await new Promise((resolve) => {
      setTimeout(resolve, 1)
    })
  }
}

void test("retries transient upstream statuses with exponential backoff", async () => {
  const delays: Array<number> = []
  let calls = 0
  const client = new UpstreamClient({
    baseUrl: "http://upstream.test/duckchat/v1",
    retries: 2,
    retryDelayMs: 10,
    sleep: (ms) => {
      delays.push(ms)
      return Promise.resolve()
    },
    fetchImpl: () => {
      const statuses = [503, 500, 200]
      const status = statuses[calls] ?? 200
      calls++
      return Promise.resolve(new Response("{}", { status }))
    },
  })

  const response = await client.request("/status")

  assert.equal(response.status, 200)
  assert.equal(calls, 3)
  assert.deepEqual(delays, [10, 20])
})

void test("returns the last retryable response after retries are exhausted", async () => {
  let calls = 0
  const client = new UpstreamClient({
    baseUrl: "http://upstream.test/duckchat/v1",
    retries: 1,
    retryDelayMs: 0,
    sleep: () => Promise.resolve(),
    fetchImpl: () => {
      calls++
      return Promise.resolve(new Response("{}", { status: 503 }))
    },
  })

  const response = await client.request("/chat")

  assert.equal(response.status, 503)
  assert.equal(calls, 2)
})

void test("times out a stalled upstream request", async () => {
  let calls = 0
  const client = new UpstreamClient({
    baseUrl: "http://upstream.test/duckchat/v1",
    timeoutMs: 20,
    retries: 0,
    fetchImpl: (_input, init) => {
      calls++
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            reject(new Error("aborted"))
          },
          { once: true },
        )
      })
    },
  })

  await assert.rejects(client.request("/chat"), (error: unknown) => {
    assert.ok(error instanceof UpstreamTimeoutError)
    assert.equal(error.status, 504)
    return true
  })
  assert.equal(calls, 1)
  assert.equal(client.activeRequests, 0)
})

void test("does not retry a timed-out upstream request", async () => {
  let calls = 0
  const delays: Array<number> = []
  const client = new UpstreamClient({
    baseUrl: "http://upstream.test/duckchat/v1",
    timeoutMs: 20,
    retries: 2,
    retryDelayMs: 10,
    sleep: (ms) => {
      delays.push(ms)
      return Promise.resolve()
    },
    fetchImpl: (_input, init) => {
      calls++
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            reject(new Error("aborted"))
          },
          { once: true },
        )
      })
    },
  })

  await assert.rejects(client.request("/chat"), (error: unknown) => {
    assert.ok(error instanceof UpstreamTimeoutError)
    assert.equal(error.status, 504)
    return true
  })
  assert.equal(calls, 1)
  assert.deepEqual(delays, [])
  assert.equal(client.activeRequests, 0)
  assert.equal(client.queueDepth, 0)
})

void test("maps exhausted network failures to an unavailable upstream error", async () => {
  let calls = 0
  const client = new UpstreamClient({
    baseUrl: "http://upstream.test/duckchat/v1",
    retries: 1,
    retryDelayMs: 0,
    sleep: () => Promise.resolve(),
    fetchImpl: () => {
      calls++
      return Promise.reject(new Error("connection refused"))
    },
  })

  await assert.rejects(client.request("/status"), (error: unknown) => {
    assert.ok(error instanceof UpstreamUnavailableError)
    assert.equal(error.status, 503)
    return true
  })
  assert.equal(calls, 2)
  assert.equal(client.activeRequests, 0)
})

void test("keeps at most four requests in flight and queues the rest", async () => {
  const gates: Array<ReturnType<typeof deferred<Response>>> = []
  let active = 0
  let peak = 0
  const client = new UpstreamClient({
    baseUrl: "http://upstream.test/duckchat/v1",
    retries: 0,
    fetchImpl: () => {
      active++
      peak = Math.max(peak, active)
      const gate = deferred<Response>()
      gates.push(gate)
      return gate.promise.finally(() => {
        active--
      })
    },
  })

  const requests = Array.from({ length: 6 }, (_, index) =>
    client.request(`/chat/${index}`),
  )

  await waitFor(() => gates.length === 4)
  assert.equal(client.activeRequests, 4)
  assert.equal(client.queueDepth, 2)
  assert.equal(peak, 4)

  for (const gate of gates.slice(0, 4)) {
    gate.resolve(new Response("{}"))
  }
  await waitFor(() => gates.length === 6)
  for (const gate of gates.slice(4)) {
    gate.resolve(new Response("{}"))
  }

  const responses = await Promise.all(requests)
  assert.deepEqual(
    responses.map((response) => response.status),
    [200, 200, 200, 200, 200, 200],
  )
  assert.equal(peak, 4)
  assert.equal(client.activeRequests, 0)
  assert.equal(client.queueDepth, 0)
})

void test("rejects overflow with a 429 queue error and Retry-After value", async () => {
  const gates: Array<ReturnType<typeof deferred<Response>>> = []
  const client = new UpstreamClient({
    baseUrl: "http://upstream.test/duckchat/v1",
    maxConcurrent: 1,
    maxQueued: 1,
    retryAfterSeconds: 2,
    retries: 0,
    fetchImpl: () => {
      const gate = deferred<Response>()
      gates.push(gate)
      return gate.promise
    },
  })

  const first = client.request("/chat/1")
  const second = client.request("/chat/2")

  await waitFor(() => client.activeRequests === 1 && client.queueDepth === 1)

  await assert.rejects(client.request("/chat/3"), (error: unknown) => {
    assert.ok(error instanceof QueueOverflowError)
    assert.equal(error.status, 429)
    assert.equal(error.retryAfter, 2)
    return true
  })

  gates[0].resolve(new Response("{}"))
  await waitFor(() => gates.length === 2)
  gates[1].resolve(new Response("{}"))

  const responses = await Promise.all([first, second])
  assert.deepEqual(
    responses.map((response) => response.status),
    [200, 200],
  )
  assert.equal(client.activeRequests, 0)
  assert.equal(client.queueDepth, 0)
})

void test("refreshes the session once on 418 and retries the request", async () => {
  const store = new SessionStore()
  store.create({ header: "x-vqd-4", value: "stale-token" }, "conversation-1")
  const seenTokens: Array<string> = []
  let refreshCalls = 0

  const client = new UpstreamClient({
    baseUrl: "http://upstream.test/duckchat/v1",
    retries: 0,
    sessionStore: store,
    fetchImpl: (_input, init) => {
      const token = new Headers(init?.headers).get("x-vqd-4") ?? ""
      seenTokens.push(token)
      return Promise.resolve(
        new Response("{}", { status: token === "fresh-token" ? 200 : 418 }),
      )
    },
  })

  const result = await client.requestWithSession("/chat", {
    sessionId: "conversation-1",
    init: (session) => ({ headers: { [session.tokenHeader]: session.token } }),
    refresh: () => {
      refreshCalls++
      return Promise.resolve({ header: "x-vqd-4", value: "fresh-token" })
    },
  })

  assert.equal(refreshCalls, 1)
  assert.deepEqual(seenTokens, ["stale-token", "fresh-token"])
  assert.equal(result.refreshed, true)
  assert.equal(result.response.status, 200)
  assert.equal(result.session.token, "fresh-token")
  assert.equal(store.get("conversation-1")?.token, "fresh-token")
})

void test("retries a 408 response like other transient statuses", async () => {
  const delays: Array<number> = []
  let calls = 0
  const client = new UpstreamClient({
    baseUrl: "http://upstream.test/duckchat/v1",
    retries: 1,
    retryDelayMs: 5,
    sleep: (ms) => {
      delays.push(ms)
      return Promise.resolve()
    },
    fetchImpl: () => {
      const statuses = [408, 200]
      const status = statuses[calls] ?? 200
      calls++
      return Promise.resolve(new Response("{}", { status }))
    },
  })

  const response = await client.request("/chat")

  assert.equal(response.status, 200)
  assert.equal(calls, 2)
  assert.deepEqual(delays, [5])
})
