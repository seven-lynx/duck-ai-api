import assert from "node:assert/strict"
import test from "node:test"

import {
  postChat,
  requestUrl,
  setup,
  stubClient,
  waitFor,
} from "./fixtures/route-harness.ts"

function statusResponse(): Response {
  return new Response(JSON.stringify({ status: "ok" }), {
    status: 200,
    headers: { "x-vqd-4": "vqd" },
  })
}

void test("maps an upstream timeout to 504", async (t) => {
  stubClient(t, {
    baseUrl: "http://upstream.test/duckchat/v1",
    retries: 0,
    timeoutMs: 25,
    fetchImpl: (input, init) => {
      if (requestUrl(input).endsWith("/status")) {
        return Promise.resolve(statusResponse())
      }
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

  const response = await postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
  })

  assert.equal(response.status, 504)
  const body = (await response.json()) as { error: { type: string } }
  assert.equal(body.error.type, "upstream_timeout")
})

void test("maps local queue overflow to 429 with Retry-After", async (t) => {
  let chatStarted = false
  let releaseChat: ((response: Response) => void) | undefined

  stubClient(t, {
    baseUrl: "http://upstream.test/duckchat/v1",
    maxConcurrent: 1,
    maxQueued: 0,
    retryAfterSeconds: 3,
    retries: 0,
    fetchImpl: (input) => {
      if (requestUrl(input).endsWith("/status")) {
        return Promise.resolve(statusResponse())
      }
      chatStarted = true
      return new Promise<Response>((resolve) => {
        releaseChat = resolve
      })
    },
  })

  const first = postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "one" }],
  })
  await waitFor(() => chatStarted)

  const second = await postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "two" }],
  })

  assert.equal(second.status, 429)
  assert.equal(second.headers.get("retry-after"), "3")
  const body = (await second.json()) as {
    error: { type: string; code?: string }
  }
  assert.equal(body.error.type, "rate_limit_error")
  assert.equal(body.error.code, "queue_overflow")

  releaseChat?.(
    new Response(
      'data: {"role":"assistant","message":"ok","created":1,"action":"success"}\n\ndata: [DONE]\n\n',
      {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      },
    ),
  )
  const firstResponse = await first
  assert.equal(firstResponse.status, 200)
})

void test("aborts the upstream stream when the client disconnects", async (t) => {
  const chunks = Array.from({ length: 20 }, (_, index) => ({
    role: "assistant" as const,
    message: `chunk ${index}`,
    created: 1_700_000_000,
    action: "success" as const,
  }))
  const { upstream } = await setup(t, {
    chatResponses: [{ status: 200, chunks, delayMs: 15 }],
  })
  const controller = new AbortController()

  const response = await postChat(
    {
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: "hi" }],
      stream: true,
    },
    { signal: controller.signal },
  )
  assert.equal(response.status, 200)

  const reader = response.body?.getReader()
  assert.ok(reader)
  const first = await reader.read()
  assert.equal(first.done, false)

  controller.abort()
  await reader.cancel().catch(() => {})
  await waitFor(() => upstream.closedResponses() > 0)
  assert.ok(upstream.closedResponses() > 0)
})
