import assert from "node:assert/strict"
import test from "node:test"

import type { FakeChatResponse, FakeChunk } from "./fixtures/fake-upstream.ts"

import { server } from "../src/server.ts"
import {
  postImage,
  requestUrl,
  setup,
  stubClient,
} from "./fixtures/route-harness.ts"

function imageResponse(message: string): FakeChatResponse {
  const chunk: FakeChunk = {
    role: "assistant",
    message,
    created: 1_700_000_000,
    action: "success",
  }
  return { status: 200, chunks: [chunk] }
}

void test("returns a base64 image from inline markdown in the chat reply", async (t) => {
  const { upstream } = await setup(t, {
    chatResponses: [
      imageResponse("Here you go: ![cat](data:image/png;base64,QUJD)"),
    ],
  })

  const response = await postImage({ prompt: "a cat", size: "1024x1024" })

  assert.equal(response.status, 200)
  const body = (await response.json()) as {
    created: number
    data: Array<{ b64_json?: string; url?: string }>
  }
  assert.equal(typeof body.created, "number")
  assert.equal(body.data.length, 1)
  assert.equal(body.data[0].b64_json, "QUJD")
  assert.equal(body.data[0].url, undefined)

  const chats = upstream.requests.filter((item) => item.path.endsWith("/chat"))
  assert.equal(chats.length, 1)
  const payload = JSON.parse(chats[0].body) as {
    model: string
    messages: Array<{ content: Array<{ type: string; text: string }> }>
    canUseTools: boolean
    canDelegateImageGeneration: boolean
  }
  assert.equal(payload.model, "gpt-5.4-mini")
  assert.ok(payload.messages[0].content[0].text.includes("a cat"))
  assert.equal(payload.canUseTools, true)
  assert.equal(payload.canDelegateImageGeneration, true)
})

void test("returns a base64 image from a generate-image ui-component event", async (t) => {
  const partial = JSON.stringify({
    action: "success",
    role: "ui-component",
    state: "data",
    name: "generate-image",
    data: { type: "image-partial", status: "partial", b64Image: "PARTIAL" },
  })
  const success = JSON.stringify({
    action: "success",
    role: "ui-component",
    state: "data",
    name: "generate-image",
    data: { status: "success", b64Image: "QUJD", format: "png" },
  })
  await setup(t, {
    chatResponses: [
      {
        status: 200,
        rawEvents: [
          "[PING]",
          partial,
          JSON.stringify({
            role: "tool-invocation",
            state: "result",
            toolName: "GenerateImage",
          }),
          success,
          "[DONE]",
        ],
      },
    ],
  })

  const response = await postImage({
    prompt: "a cat",
    response_format: "b64_json",
  })

  assert.equal(response.status, 200)
  const body = (await response.json()) as {
    data: Array<{ b64_json?: string }>
  }
  assert.equal(body.data[0].b64_json, "QUJD")
})

void test("returns a URL image and honors the /images alias", async (t) => {
  await setup(t, {
    chatResponses: [imageResponse("![cat](https://cdn.example.test/cat.png)")],
  })

  const response = await postImage({ prompt: "a cat" }, "/images/generations")

  assert.equal(response.status, 200)
  const body = (await response.json()) as {
    data: Array<{ b64_json?: string; url?: string }>
  }
  assert.equal(body.data.length, 1)
  assert.equal(body.data[0].url, "https://cdn.example.test/cat.png")
  assert.equal(body.data[0].b64_json, undefined)
})

void test("returns a data URL when response_format asks for url", async (t) => {
  await setup(t, {
    chatResponses: [imageResponse("![cat](data:image/png;base64,QUJD)")],
  })

  const response = await postImage({
    prompt: "a cat",
    response_format: "url",
  })

  assert.equal(response.status, 200)
  const body = (await response.json()) as {
    data: Array<{ url?: string }>
  }
  assert.equal(body.data[0].url, "data:image/png;base64,QUJD")
})

void test("reports 502 when b64_json is requested but upstream returns a URL", async (t) => {
  await setup(t, {
    chatResponses: [imageResponse("![cat](https://cdn.example.test/cat.png)")],
  })

  const response = await postImage({
    prompt: "a cat",
    response_format: "b64_json",
  })

  assert.equal(response.status, 502)
  const body = (await response.json()) as {
    error: { message: string; type: string }
  }
  assert.equal(body.error.type, "upstream_error")
  assert.match(body.error.message, /b64_json/)
  assert.match(body.error.message, /URL/)
})

void test("reports 502 when the chat reply has no image", async (t) => {
  await setup(t, {
    chatResponses: [imageResponse("I cannot draw that.")],
  })

  const response = await postImage({ prompt: "a cat" })

  assert.equal(response.status, 502)
  const body = (await response.json()) as {
    error: { message: string; type: string }
  }
  assert.equal(body.error.type, "upstream_error")
  assert.match(body.error.message, /image/i)
})

void test("rejects invalid prompts, sizes, models and formats with 400", async (t) => {
  const { upstream } = await setup(t)

  const cases: Array<unknown> = [
    {},
    { prompt: "   " },
    { prompt: "a cat", size: "999x999" },
    { prompt: "a cat", n: 2 },
    { prompt: "a cat", model: "llama-3.3" },
    { prompt: "a cat", model: "does-not-exist" },
    { prompt: "a cat", response_format: "bmp" },
    "{",
  ]

  for (const body of cases) {
    const response = await postImage(body)
    assert.equal(response.status, 400, JSON.stringify(body))
    const parsed = (await response.json()) as {
      error: { type: string }
    }
    assert.equal(parsed.error.type, "invalid_request_error")
  }
  assert.equal(upstream.requests.length, 0)
})

void test("maps an upstream timeout on image generation to 504", async (t) => {
  stubClient(t, {
    baseUrl: "http://upstream.test/duckchat/v1",
    retries: 0,
    timeoutMs: 25,
    fetchImpl: (input, init) => {
      if (requestUrl(input).endsWith("/status")) {
        return Promise.resolve(
          new Response(JSON.stringify({ status: "ok" }), {
            status: 200,
            headers: { "x-vqd-4": "vqd" },
          }),
        )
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

  const response = await postImage({ prompt: "a cat" })

  assert.equal(response.status, 504)
  const body = (await response.json()) as { error: { type: string } }
  assert.equal(body.error.type, "upstream_timeout")
})

void test("refreshes the session once on an image-route 418 and retries", async (t) => {
  const { upstream } = await setup(t, {
    vqdSequence: ["old-token", "new-token"],
    chatResponses: [
      { status: 418 },
      imageResponse("![cat](data:image/png;base64,QUJD)"),
    ],
  })

  const response = await postImage({ prompt: "a cat" })

  assert.equal(response.status, 200)
  const body = (await response.json()) as {
    data: Array<{ b64_json?: string }>
  }
  assert.equal(body.data[0].b64_json, "QUJD")
  const chats = upstream.requests.filter((item) => item.path.endsWith("/chat"))
  assert.equal(chats.length, 2)
  assert.deepEqual(
    chats.map((item) => item.headers["x-vqd-4"]),
    ["old-token", "new-token"],
  )
  const statuses = upstream.requests.filter((item) =>
    item.path.endsWith("/status"),
  )
  assert.equal(statuses.length, 2)
})

void test("refreshes the session once on an image-route 429 and retries", async (t) => {
  const { upstream } = await setup(t, {
    vqdSequence: ["old-token", "new-token"],
    chatResponses: [
      { status: 429, headers: { "retry-after": "3" } },
      imageResponse("![cat](data:image/png;base64,QUJD)"),
    ],
  })

  const response = await postImage({ prompt: "a cat" })

  assert.equal(response.status, 200)
  const body = (await response.json()) as {
    data: Array<{ b64_json?: string }>
  }
  assert.equal(body.data[0].b64_json, "QUJD")
  const chats = upstream.requests.filter((item) => item.path.endsWith("/chat"))
  assert.equal(chats.length, 2)
  assert.deepEqual(
    chats.map((item) => item.headers["x-vqd-4"]),
    ["old-token", "new-token"],
  )
})

void test("maps an exhausted upstream 503 on image generation to 503", async (t) => {
  const { upstream } = await setup(t, {
    chatResponses: [{ status: 503 }],
  })

  const response = await postImage({ prompt: "a cat" })

  assert.equal(response.status, 503)
  const body = (await response.json()) as { error: { type: string } }
  assert.equal(body.error.type, "upstream_unavailable")
  const chats = upstream.requests.filter((item) => item.path.endsWith("/chat"))
  assert.equal(chats.length, 1)
})

void test("returns 499 when the image request aborts before the response", async (t) => {
  await setup(t)

  const response = await server.request(
    "http://localhost/v1/images/generations",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "a cat" }),
      signal: AbortSignal.abort(),
    },
  )

  assert.equal(response.status, 499)
})
