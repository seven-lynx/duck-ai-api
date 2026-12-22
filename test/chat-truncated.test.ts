import assert from "node:assert/strict"
import test from "node:test"

import { postChat, setup, sseData } from "./fixtures/route-harness.ts"

interface ParsedEvent {
  object?: string
  choices?: Array<{ delta: { content?: string } }>
  error?: { type: string; message: string }
}

void test("returns 502 when a non-streaming upstream stream ends without [DONE]", async (t) => {
  const { upstream } = await setup(t, {
    chatResponses: [
      {
        status: 200,
        rawEvents: ['{"message":"partial"}'],
      },
    ],
  })

  const response = await postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
  })

  assert.equal(response.status, 502)
  const body = (await response.json()) as {
    error: { type: string; message: string }
  }
  assert.equal(body.error.type, "upstream_error")
  assert.match(body.error.message, /\[DONE\]/)
  const chats = upstream.requests.filter((item) => item.path.endsWith("/chat"))
  assert.equal(chats.length, 1)
})

void test("flushes the last chunk and sends an SSE error when the stream ends without [DONE]", async (t) => {
  await setup(t, {
    chatResponses: [
      {
        status: 200,
        rawEvents: ['{"message":"partial"}'],
      },
    ],
  })

  const response = await postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
    stream: true,
  })

  assert.equal(response.status, 200)
  const text = await response.text()
  assert.match(text, /event: error/)
  const data = sseData(text)
  assert.ok(!data.includes("[DONE]"))
  const events = data.map((value) => {
    return JSON.parse(value) as ParsedEvent
  })
  const chunk = events.find((value) => value.object === "chat.completion.chunk")
  assert.ok(chunk?.choices)
  assert.equal(chunk.choices[0].delta.content, "partial")
  const errorEvent = events.find((value) => value.error !== undefined)
  assert.ok(errorEvent?.error)
  assert.equal(errorEvent.error.type, "upstream_error")
  assert.match(errorEvent.error.message, /\[DONE\]/)
})
