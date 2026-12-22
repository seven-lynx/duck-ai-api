import assert from "node:assert/strict"
import test from "node:test"

import { postChat, setup } from "./fixtures/route-harness.ts"

void test("returns the typed 418 error after one refresh and stops without fallback", async (t) => {
  const { upstream } = await setup(t, {
    vqdHeader: "x-vqd-hash-1",
    vqdSequence: ["old-hash", "new-hash"],
    chatResponses: [{ status: 418 }, { status: 418 }],
  })

  const response = await postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
  })

  assert.equal(response.status, 502)
  const body = (await response.json()) as {
    error: { message: string; type: string }
  }
  assert.equal(body.error.type, "upstream_error")
  assert.match(body.error.message, /HTTP 418/)

  const chats = upstream.requests.filter((item) => item.path.endsWith("/chat"))
  assert.equal(chats.length, 2)
  assert.deepEqual(
    chats.map((item) => item.headers["x-vqd-hash-1"]),
    ["old-hash", "new-hash"],
  )
  for (const chat of chats) {
    assert.equal(chat.headers["x-vqd-4"], undefined)
    const payload = JSON.parse(chat.body) as { model: string }
    assert.equal(payload.model, "gpt-4o-mini")
  }

  const statuses = upstream.requests.filter((item) =>
    item.path.endsWith("/status"),
  )
  assert.equal(statuses.length, 2)
})

void test("shares one token refresh across fallback candidates", async (t) => {
  const { upstream } = await setup(t, {
    vqdSequence: ["old-token", "new-token"],
    chatResponses: [{ status: 418 }, { status: 503 }, { status: 418 }],
  })

  const response = await postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
  })

  assert.equal(response.status, 502)
  const body = (await response.json()) as { error: { type: string } }
  assert.equal(body.error.type, "upstream_error")

  const chats = upstream.requests.filter((item) => item.path.endsWith("/chat"))
  assert.equal(chats.length, 3)
  assert.deepEqual(
    chats.map((item) => item.headers["x-vqd-4"]),
    ["old-token", "new-token", "new-token"],
  )
  assert.deepEqual(
    chats.map((item) => (JSON.parse(item.body) as { model: string }).model),
    ["gpt-4o-mini", "gpt-4o-mini", "claude-3-haiku-20240307"],
  )

  const statuses = upstream.requests.filter((item) =>
    item.path.endsWith("/status"),
  )
  assert.equal(statuses.length, 2)
})

void test("refreshes a fallback candidate once when the primary is unavailable", async (t) => {
  const { upstream } = await setup(t, {
    vqdSequence: ["old-token", "new-token"],
    chatResponses: [{ status: 503 }, { status: 418 }, { status: 200 }],
  })

  const response = await postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
  })

  assert.equal(response.status, 200)
  const body = (await response.json()) as { model: string }
  assert.equal(body.model, "claude-3-haiku-20240307")

  const chats = upstream.requests.filter((item) => item.path.endsWith("/chat"))
  assert.equal(chats.length, 3)
  assert.deepEqual(
    chats.map((item) => item.headers["x-vqd-4"]),
    ["old-token", "old-token", "new-token"],
  )
  const statuses = upstream.requests.filter((item) =>
    item.path.endsWith("/status"),
  )
  assert.equal(statuses.length, 2)
})
