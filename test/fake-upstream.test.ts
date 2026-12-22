import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"

import {
  startFakeUpstream,
  type FakeUpstream,
} from "./fixtures/fake-upstream.ts"

void test("answers status with a vqd token", async (t: TestContext) => {
  const upstream = await startUpstream(t)

  const response = await fetch(`${upstream.url}/status`)

  assert.equal(response.status, 200)
  assert.equal(response.headers.get("x-vqd-4"), "test-vqd-4")
  assert.deepEqual(await response.json(), { status: "ok" })
})

void test("answers status with x-vqd-hash-1 when configured", async (t: TestContext) => {
  const upstream = await startFakeUpstream({
    vqd: "test-vqd-hash-1",
    vqdHeader: "x-vqd-hash-1",
  })
  t.after(async () => {
    await upstream.close()
  })

  const response = await fetch(`${upstream.url}/status`)

  assert.equal(response.status, 200)
  assert.equal(response.headers.get("x-vqd-hash-1"), "test-vqd-hash-1")
  assert.equal(response.headers.get("x-vqd-4"), null)
})

void test("streams chat chunks and done marker", async (t: TestContext) => {
  const upstream = await startUpstream(t)

  const response = await fetch(`${upstream.url}/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "gpt-4o-mini", messages: [] }),
  })

  assert.equal(response.status, 200)
  assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/)

  const events = (await response.text())
    .split("\n\n")
    .filter((frame) => frame.trim() !== "")
    .map((frame) => {
      const line = frame.trim()
      assert.ok(line.startsWith("data: "))
      return line.slice("data: ".length)
    })

  assert.deepEqual(
    events.map((event) => {
      const parsed: unknown = event === "[DONE]" ? event : JSON.parse(event)
      return parsed
    }),
    [
      {
        role: "assistant",
        message: "Hello",
        created: 1700000000,
        action: "success",
      },
      {
        role: "assistant",
        message: " world",
        created: 1700000000,
        action: "success",
      },
      "[DONE]",
    ],
  )
  assert.equal(upstream.requests.length, 1)
  assert.equal(upstream.requests[0].method, "POST")
  assert.equal(upstream.requests[0].path, "/duckchat/v1/chat")
})

void test("records request headers and body", async (t: TestContext) => {
  const upstream = await startUpstream(t)
  const payload = {
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
  }

  await fetch(`${upstream.url}/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-vqd-4": "chain-1" },
    body: JSON.stringify(payload),
  })

  assert.equal(upstream.requests[0].headers["x-vqd-4"], "chain-1")
  const recorded: unknown = JSON.parse(upstream.requests[0].body)
  assert.deepEqual(recorded, payload)
})

void test("returns 404 for unknown paths", async (t: TestContext) => {
  const upstream = await startUpstream(t)

  const response = await fetch(`${upstream.url}/unknown`)

  assert.equal(response.status, 404)
})

async function startUpstream(t: TestContext): Promise<FakeUpstream> {
  const upstream = await startFakeUpstream({ vqd: "test-vqd-4" })
  t.after(async () => {
    await upstream.close()
  })
  return upstream
}
