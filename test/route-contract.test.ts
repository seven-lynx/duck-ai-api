import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"

import type { UpstreamClient } from "../src/services/upstream/client.ts"
import type { FakeUpstream } from "./fixtures/fake-upstream.ts"

import { MODELS } from "../src/lib/models.ts"
import { server } from "../src/server.ts"
import { setUpstreamClient } from "../src/services/upstream/instance.ts"
import { postChat, setup, waitFor } from "./fixtures/route-harness.ts"

const INVALID_CHAT_PAYLOADS: Array<{ name: string; body: unknown }> = [
  { name: "array body", body: [] },
  { name: "null body", body: null },
  { name: "number body", body: 42 },
  { name: "string body", body: '"hi"' },
  {
    name: "missing model",
    body: { messages: [{ role: "user", content: "hi" }] },
  },
  {
    name: "non-string model",
    body: { model: 42, messages: [{ role: "user", content: "hi" }] },
  },
  {
    name: "blank model",
    body: { model: "   ", messages: [{ role: "user", content: "hi" }] },
  },
  { name: "missing messages", body: { model: "gpt-4o-mini" } },
  {
    name: "non-array messages",
    body: { model: "gpt-4o-mini", messages: "hi" },
  },
  {
    name: "non-object message item",
    body: { model: "gpt-4o-mini", messages: ["hi"] },
  },
  {
    name: "invalid role",
    body: {
      model: "gpt-4o-mini",
      messages: [{ role: "tool", content: "hi" }],
    },
  },
  {
    name: "non-string content",
    body: {
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: 42 }],
    },
  },
  {
    name: "non-boolean stream",
    body: {
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: "hi" }],
      stream: "yes",
    },
  },
]

function countRequests(upstream: FakeUpstream, suffix: string): number {
  let count = 0
  for (const request of upstream.requests) {
    if (request.path.endsWith(suffix)) count += 1
  }
  return count
}

function hasChatRequest(upstream: FakeUpstream): boolean {
  return countRequests(upstream, "/chat") > 0
}

void test("rejects invalid chat payload shapes with 400", async (t: TestContext) => {
  const { upstream } = await setup(t)

  for (const item of INVALID_CHAT_PAYLOADS) {
    const response = await postChat(item.body)
    assert.equal(response.status, 400, item.name)
    const body = (await response.json()) as {
      error: { message: string; type: string }
    }
    assert.equal(body.error.type, "invalid_request_error", item.name)
  }
  assert.equal(upstream.requests.length, 0)
})

void test("accepts the /chat/completions alias for chat", async (t: TestContext) => {
  const { upstream } = await setup(t)

  const response = await server.request("http://localhost/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: "hi" }],
    }),
  })

  assert.equal(response.status, 200)
  const body = (await response.json()) as {
    object: string
    choices: Array<{ message: { content: string } }>
  }
  assert.equal(body.object, "chat.completion")
  assert.equal(body.choices[0].message.content, "Hello world")
  assert.equal(countRequests(upstream, "/chat"), 1)
})

void test("serves the /models alias with the same catalogue as /v1/models", async () => {
  const alias = await server.request("http://localhost/models")
  const versioned = await server.request("http://localhost/v1/models")

  assert.equal(alias.status, 200)
  assert.equal(versioned.status, 200)
  const aliasBody = (await alias.json()) as unknown
  const versionedBody = (await versioned.json()) as unknown
  assert.deepEqual(aliasBody, versionedBody)
  const body = aliasBody as {
    object: string
    data: Array<{ id: string }>
  }
  assert.equal(body.object, "list")
  const ids = body.data.map((model) => model.id)
  assert.deepEqual(ids.slice(0, MODELS.data.length), [
    "claude-3-haiku",
    "gpt-4o-mini",
    "llama-3.3",
    "mistral-small",
    "o3-mini",
  ])
  assert.ok(ids.includes("pool/image"), ids.join(", "))
})

void test("maps upstream chat statuses to local error contracts", async (t: TestContext) => {
  const cases = [
    { upstream: 400, local: 400, type: "invalid_request_error", chats: 1 },
    { upstream: 404, local: 400, type: "invalid_request_error", chats: 1 },
    { upstream: 422, local: 400, type: "invalid_request_error", chats: 1 },
    { upstream: 408, local: 503, type: "upstream_unavailable", chats: 3 },
    { upstream: 500, local: 503, type: "upstream_unavailable", chats: 3 },
    { upstream: 403, local: 502, type: "upstream_error", chats: 3 },
  ]

  for (const item of cases) {
    await t.test(`upstream ${item.upstream} -> ${item.local}`, async (t) => {
      const { upstream } = await setup(t, {
        chatResponses: [{ status: item.upstream }],
      })

      const response = await postChat({
        model: "gpt-4o-mini",
        messages: [{ role: "user", content: "hi" }],
      })

      assert.equal(response.status, item.local)
      const body = (await response.json()) as {
        error: { message: string; type: string }
      }
      assert.equal(body.error.type, item.type)
      assert.equal(countRequests(upstream, "/chat"), item.chats)
    })
  }
})

void test("maps upstream status endpoint failures through the route", async (t: TestContext) => {
  await t.test("status 500 -> 503", async (t) => {
    const { upstream } = await setup(t, { statusCode: 500 })

    const response = await postChat({
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: "hi" }],
    })

    assert.equal(response.status, 503)
    const body = (await response.json()) as { error: { type: string } }
    assert.equal(body.error.type, "upstream_unavailable")
    assert.equal(countRequests(upstream, "/status"), 3)
    assert.equal(countRequests(upstream, "/chat"), 0)
  })

  await t.test("status 400 -> 400", async (t) => {
    const { upstream } = await setup(t, { statusCode: 400 })

    const response = await postChat({
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: "hi" }],
    })

    assert.equal(response.status, 400)
    const body = (await response.json()) as { error: { type: string } }
    assert.equal(body.error.type, "invalid_request_error")
    assert.equal(countRequests(upstream, "/status"), 1)
    assert.equal(countRequests(upstream, "/chat"), 0)
  })
})

void test("returns 499 when the client aborts before the response", async (t: TestContext) => {
  await setup(t)

  const response = await postChat(
    { model: "gpt-4o-mini", messages: [{ role: "user", content: "hi" }] },
    { signal: AbortSignal.abort() },
  )

  assert.equal(response.status, 499)
  assert.equal(await response.text(), "")
})

void test("returns 499 on a non-streaming client abort and closes the upstream", async (t: TestContext) => {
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

  const pending = postChat(
    { model: "gpt-4o-mini", messages: [{ role: "user", content: "hi" }] },
    { signal: controller.signal },
  )
  await waitFor(() => hasChatRequest(upstream))
  controller.abort()
  const response = await pending

  assert.equal(response.status, 499)
  await waitFor(() => upstream.closedResponses() > 0)
  assert.ok(upstream.closedResponses() > 0)
})

void test("returns 503 when the health subsystem fails", async (t: TestContext) => {
  const broken = {
    get queueDepth(): number {
      throw new Error("queue unavailable")
    },
    maxRequests: 4,
  } as unknown as UpstreamClient
  setUpstreamClient(broken)
  t.after(() => {
    setUpstreamClient(undefined)
  })

  const response = await server.request("http://localhost/health")

  assert.equal(response.status, 503)
  const body = (await response.json()) as {
    error: { message: string; type: string }
  }
  assert.equal(body.error.type, "server_error")
  assert.match(body.error.message, /health/i)
})

void test("returns 503 when the model catalogue cannot load", async (t: TestContext) => {
  const original = Object.getOwnPropertyDescriptor(MODELS, "data")
  Object.defineProperty(MODELS, "data", {
    configurable: true,
    get() {
      throw new Error("catalogue unavailable")
    },
  })
  t.after(() => {
    if (original !== undefined) Object.defineProperty(MODELS, "data", original)
  })

  const response = await server.request("http://localhost/models")

  assert.equal(response.status, 503)
  const body = (await response.json()) as {
    error: { message: string; type: string }
  }
  assert.equal(body.error.type, "server_error")
  assert.match(body.error.message, /catalogue/i)
})
