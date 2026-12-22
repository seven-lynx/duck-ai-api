import assert from "node:assert/strict"
import test from "node:test"

import { postChat, setup, sseData } from "./fixtures/route-harness.ts"

void test("ignores control events and normalizes millisecond timestamps", async (t) => {
  const { upstream } = await setup(t, {
    chatResponses: [
      {
        status: 200,
        rawEvents: [
          "[CHAT_TITLE:Hello]",
          "[PING]",
          JSON.stringify({
            role: "ui-component",
            state: "placement",
            name: "generate-image",
          }),
          JSON.stringify({
            role: "tool-invocation",
            state: "call",
            toolName: "GenerateImage",
          }),
          JSON.stringify({
            role: "assistant",
            message: "Hello",
            created: 1_797_979_221_893,
            action: "success",
          }),
          "[DONE]",
        ],
      },
    ],
  })

  const response = await postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
    stream: true,
  })

  assert.equal(response.status, 200)
  const data = sseData(await response.text())
  assert.equal(data.at(-1), "[DONE]")
  const chunk = JSON.parse(data[0]) as {
    created: number
    choices: Array<{ delta: { content?: string } }>
  }
  assert.equal(chunk.created, 1_797_979_221)
  assert.equal(chunk.choices[0].delta.content, "Hello")
  const chats = upstream.requests.filter((item) => item.path.endsWith("/chat"))
  assert.equal(chats.length, 1)
})

void test("skips control events for non-streaming chat completions", async (t) => {
  await setup(t, {
    chatResponses: [
      {
        status: 200,
        rawEvents: [
          "[PING]",
          JSON.stringify({
            role: "tool-invocation",
            state: "result",
            toolName: "GenerateImage",
          }),
          JSON.stringify({
            role: "assistant",
            message: "Done",
            created: 1_797_979_221_893,
            action: "success",
          }),
          "[DONE]",
        ],
      },
    ],
  })

  const response = await postChat({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
  })

  assert.equal(response.status, 200)
  const body = (await response.json()) as {
    choices: Array<{ message: { content: string } }>
  }
  assert.equal(body.choices[0].message.content, "Done")
})
