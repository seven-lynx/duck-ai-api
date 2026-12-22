import assert from "node:assert/strict"
import test from "node:test"

import { postChat, setup, sseData } from "./fixtures/route-harness.ts"

void test("streams SSE chunks with OpenAI shape and a stop finish reason", async (t) => {
  const { upstream } = await setup(t)

  const response = await postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
    stream: true,
  })

  assert.equal(response.status, 200)
  assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/)

  const data = sseData(await response.text())
  assert.equal(data.at(-1), "[DONE]")

  const chunks = data.slice(0, -1).map((value) => {
    return JSON.parse(value) as {
      object: string
      model: string
      choices: Array<{
        delta: { content?: string; role?: string }
        finish_reason: string | null
      }>
    }
  })
  assert.equal(chunks.length, 2)
  assert.equal(chunks[0].object, "chat.completion.chunk")
  assert.equal(chunks[0].model, "gpt-5.4-mini")
  assert.equal(chunks[0].choices[0].delta.content, "Hello")
  assert.equal(chunks[0].choices[0].delta.role, "assistant")
  assert.equal(chunks[0].choices[0].finish_reason, null)
  assert.equal(chunks[1].choices[0].delta.content, " world")
  assert.equal(chunks[1].choices[0].finish_reason, "stop")

  const chats = upstream.requests.filter((item) => item.path.endsWith("/chat"))
  assert.equal(chats.length, 1)
  assert.equal(chats[0].headers["x-vqd-4"], "fake-vqd-4")
  const payload = JSON.parse(chats[0].body) as {
    model: string
    messages: Array<{
      role: string
      content: Array<{ type: string; text: string }>
    }>
  }
  assert.equal(payload.model, "gpt-5.4-mini")
  assert.equal(payload.messages[0].content[0].type, "text")
  assert.ok(payload.messages[0].content[0].text.includes("USER: hi"))
  assert.equal(chats[0].headers["x-fe-version"], "dev-hash")
  assert.equal(typeof chats[0].headers["x-fe-signals"], "string")
})

void test("returns a non-streaming JSON chat completion", async (t) => {
  const { upstream } = await setup(t)

  const response = await postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
  })

  assert.equal(response.status, 200)
  const body = (await response.json()) as {
    object: string
    model: string
    choices: Array<{
      finish_reason: string
      message: { role: string; content: string }
    }>
  }
  assert.equal(body.object, "chat.completion")
  assert.equal(body.model, "gpt-5.4-mini")
  assert.equal(body.choices[0].message.role, "assistant")
  assert.equal(body.choices[0].message.content, "Hello world")
  assert.equal(body.choices[0].finish_reason, "stop")
  assert.equal(upstream.requests.length, 2)
})

void test("rejects invalid chat requests with a 400 error", async (t) => {
  const { upstream } = await setup(t)

  const empty = await postChat({ model: "gpt-4o-mini", messages: [] })
  assert.equal(empty.status, 400)
  const emptyBody = (await empty.json()) as {
    error: { message: string; type: string }
  }
  assert.equal(emptyBody.error.type, "invalid_request_error")
  assert.match(emptyBody.error.message, /messages/)

  const badJson = await postChat("{")
  assert.equal(badJson.status, 400)

  const unknown = await postChat({
    model: "nope",
    messages: [{ role: "user", content: "hi" }],
  })
  assert.equal(unknown.status, 400)
  const unknownBody = (await unknown.json()) as {
    error: { message: string }
  }
  assert.match(unknownBody.error.message, /not found/)
  assert.equal(upstream.requests.length, 0)
})

void test("retries a transient upstream chat status and succeeds", async (t) => {
  const { upstream } = await setup(
    t,
    { chatResponses: [{ status: 503 }, { status: 200 }] },
    { retries: 1, retryDelayMs: 0 },
  )

  const response = await postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
  })

  assert.equal(response.status, 200)
  const chats = upstream.requests.filter((item) => item.path.endsWith("/chat"))
  assert.equal(chats.length, 2)
})

void test("refreshes the session once on 418 and retries the chat", async (t) => {
  const { upstream } = await setup(t, {
    vqdSequence: ["old-token", "new-token"],
    chatResponses: [{ status: 418 }, { status: 200 }],
  })

  const response = await postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
  })

  assert.equal(response.status, 200)
  const chats = upstream.requests.filter((item) => item.path.endsWith("/chat"))
  assert.equal(chats.length, 2)
  assert.equal(chats[0].headers["x-vqd-4"], "old-token")
  assert.equal(chats[1].headers["x-vqd-4"], "new-token")
  const statuses = upstream.requests.filter((item) =>
    item.path.endsWith("/status"),
  )
  assert.equal(statuses.length, 2)
})

void test("uses x-vqd-hash-1 when the status response carries it", async (t) => {
  const { upstream } = await setup(t, {
    vqdHeader: "x-vqd-hash-1",
    vqd: "hash-token",
  })

  const response = await postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
  })

  assert.equal(response.status, 200)
  const chats = upstream.requests.filter((item) => item.path.endsWith("/chat"))
  assert.equal(chats.length, 1)
  assert.equal(chats[0].headers["x-vqd-hash-1"], "hash-token")
  assert.equal(chats[0].headers["x-vqd-4"], undefined)
  const statuses = upstream.requests.filter((item) =>
    item.path.endsWith("/status"),
  )
  assert.equal(statuses.length, 1)
})

void test("keeps x-vqd-4 for older status responses", async (t) => {
  const { upstream } = await setup(t, {
    vqdHeader: "x-vqd-4",
    vqd: "old-vqd-4",
  })

  const response = await postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
  })

  assert.equal(response.status, 200)
  const chats = upstream.requests.filter((item) => item.path.endsWith("/chat"))
  assert.equal(chats.length, 1)
  assert.equal(chats[0].headers["x-vqd-4"], "old-vqd-4")
  assert.equal(chats[0].headers["x-vqd-hash-1"], undefined)
})

void test("refreshes a session once when x-vqd-hash-1 is rotated on 418", async (t) => {
  const { upstream } = await setup(t, {
    vqdHeader: "x-vqd-hash-1",
    vqdSequence: ["old-hash", "new-hash"],
    chatResponses: [{ status: 418 }, { status: 200 }],
  })

  const response = await postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
  })

  assert.equal(response.status, 200)
  const chats = upstream.requests.filter((item) => item.path.endsWith("/chat"))
  assert.equal(chats.length, 2)
  assert.equal(chats[0].headers["x-vqd-hash-1"], "old-hash")
  assert.equal(chats[1].headers["x-vqd-hash-1"], "new-hash")
  assert.equal(chats[0].headers["x-vqd-4"], undefined)
  assert.equal(chats[1].headers["x-vqd-4"], undefined)
  const statuses = upstream.requests.filter((item) =>
    item.path.endsWith("/status"),
  )
  assert.equal(statuses.length, 2)
})

void test("fails with a typed missing-header error when status has neither token header", async (t) => {
  const { upstream } = await setup(t, { vqdHeader: null })

  const response = await postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
  })

  assert.equal(response.status, 502)
  const body = (await response.json()) as {
    error: { type: string; code?: string; message: string }
  }
  assert.equal(body.error.type, "upstream_error")
  assert.equal(body.error.code, "missing_vqd_header")
  assert.match(body.error.message, /x-vqd-4/)
  assert.match(body.error.message, /x-vqd-hash-1/)
  // The route walks its bounded model fallback chain (three candidates), and
  // each candidate asks /status once; no chat request is sent without a token.
  const statuses = upstream.requests.filter((item) =>
    item.path.endsWith("/status"),
  )
  assert.equal(statuses.length, 3)
  const chats = upstream.requests.filter((item) => item.path.endsWith("/chat"))
  assert.equal(chats.length, 0)
})

void test("maps an upstream 429 after refresh to 429 with Retry-After", async (t) => {
  const { upstream } = await setup(t, {
    vqdSequence: ["old-token", "new-token"],
    chatResponses: [
      { status: 418 },
      { status: 429, headers: { "retry-after": "7" } },
    ],
  })

  const response = await postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
  })

  assert.equal(response.status, 429)
  assert.equal(response.headers.get("retry-after"), "7")
  const body = (await response.json()) as {
    error: { type: string; code?: string }
  }
  assert.equal(body.error.type, "rate_limit_error")
  assert.equal(body.error.code, "upstream_rate_limit")
  const chats = upstream.requests.filter((item) => item.path.endsWith("/chat"))
  assert.equal(chats.length, 2)
})

void test("falls back to the next model when the primary is unavailable", async (t) => {
  const { upstream } = await setup(t, {
    chatResponses: [{ status: 503 }, { status: 200 }],
  })

  const response = await postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
  })

  assert.equal(response.status, 200)
  const body = (await response.json()) as {
    model: string
    choices: Array<{ message: { content: string } }>
  }
  assert.equal(body.model, "claude-haiku-5-5")
  assert.equal(body.choices[0].message.content, "Hello world")

  const chats = upstream.requests.filter((item) => item.path.endsWith("/chat"))
  assert.equal(chats.length, 2)
  const first = JSON.parse(chats[0].body) as { model: string }
  const second = JSON.parse(chats[1].body) as { model: string }
  assert.equal(first.model, "gpt-5.4-mini")
  assert.equal(second.model, "claude-haiku-5-5")
})

void test("maps an exhausted upstream fallback chain to 503", async (t) => {
  const { upstream } = await setup(t, {
    chatResponses: [{ status: 503 }],
  })

  const response = await postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
  })

  assert.equal(response.status, 503)
  const body = (await response.json()) as { error: { type: string } }
  assert.equal(body.error.type, "upstream_unavailable")
  const chats = upstream.requests.filter((item) => item.path.endsWith("/chat"))
  assert.equal(chats.length, 3)
})

void test("maps a malformed upstream chunk to a 502 shape error", async (t) => {
  await setup(t, {
    chatResponses: [{ status: 200, rawEvents: ['{"message":42}'] }],
  })

  const response = await postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
  })

  assert.equal(response.status, 502)
  const body = (await response.json()) as { error: { type: string } }
  assert.equal(body.error.type, "upstream_error")
})

void test("sends an SSE error event for a malformed upstream chunk", async (t) => {
  await setup(t, {
    chatResponses: [{ status: 200, rawEvents: ['{"message":42}', "[DONE]"] }],
  })

  const response = await postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
    stream: true,
  })

  assert.equal(response.status, 200)
  const text = await response.text()
  assert.match(text, /event: error/)
  assert.match(text, /upstream_error/)
})
