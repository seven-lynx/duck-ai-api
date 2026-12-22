import assert from "node:assert/strict"
import test from "node:test"

import {
  BACKEND_VERSION,
  extractImageRequest,
  mapSize,
  startCalotypeBackend,
} from "../fleet/calotype-backend.mjs"
import {
  PNG_BYTES,
  type Backend,
  type HistoryBody,
  type PromptBody,
  type StatsBody,
  calotypeGraph,
  historyOf,
  imageReply,
  postJson,
  startBackend,
  startDuckStub,
} from "./fixtures/calotype-stub.ts"

void test("extracts the prompt and a route-supported size from a graph", () => {
  const request = extractImageRequest(
    calotypeGraph("a matte black tumbler", 1024, 1792),
  )
  assert.equal(request.prompt, "a matte black tumbler")
  assert.equal(request.width, 1024)
  assert.equal(request.height, 1792)
  assert.equal(mapSize(request.width, request.height), "1024x1792")
  assert.equal(mapSize(768, 768), "auto")

  assert.throws(() => extractImageRequest({}), /CLIPTextEncode/)
  assert.throws(() => extractImageRequest(null), /graph object/)
})

void test("answers the engine probes Calotype runs before an edition", async (t) => {
  const { backend } = await startBackend(t, imageReply)

  const statsResponse = await fetch(`${backend.url}/system_stats`)
  assert.equal(statsResponse.status, 200)
  const stats = (await statsResponse.json()) as StatsBody
  assert.equal(stats.system.comfyui_version, BACKEND_VERSION)
  assert.deepEqual(stats.devices, [])

  const queue = (await (await fetch(`${backend.url}/queue`)).json()) as {
    queue_running: Array<string>
    queue_pending: Array<string>
  }
  assert.deepEqual(queue, { queue_running: [], queue_pending: [] })
})

void test("forwards a Calotype graph through the local image endpoint", async (t) => {
  const { duck, backend } = await startBackend(t, imageReply, {
    apiKey: "secret-token",
    model: "gpt-4o-mini",
  })
  const promptId = "11111111-1111-4111-8111-111111111111"

  const promptResponse = await postJson(`${backend.url}/prompt`, {
    prompt: calotypeGraph("a matte black tumbler"),
    prompt_id: promptId,
  })
  assert.equal(promptResponse.status, 200)
  const promptBody = (await promptResponse.json()) as PromptBody
  assert.equal(promptBody.prompt_id, promptId)
  assert.equal(promptBody.number, 1)

  assert.equal(duck.requests.length, 1)
  const duckRequest = duck.requests[0]
  assert.equal(duckRequest.method, "POST")
  assert.equal(duckRequest.url, "/v1/images/generations")
  assert.equal(duckRequest.headers.authorization, "Bearer secret-token")
  assert.deepEqual(JSON.parse(duckRequest.body), {
    prompt: "a matte black tumbler",
    model: "gpt-4o-mini",
    n: 1,
    size: "1024x1024",
    response_format: "b64_json",
  })

  const history = await historyOf(backend, promptId)
  assert.equal(history[promptId].status.completed, true)
  const output = Object.values(history[promptId].outputs)[0]
  const filename = output.images[0].filename
  assert.equal(filename, `duck-${promptId}.png`)

  const viewResponse = await fetch(
    `${backend.url}/view?filename=${encodeURIComponent(filename)}&subfolder=&type=output`,
  )
  assert.equal(viewResponse.status, 200)
  assert.equal(viewResponse.headers.get("content-type"), "image/png")
  assert.ok(Buffer.from(await viewResponse.arrayBuffer()).equals(PNG_BYTES))
})

void test("records a measurement and reuses an existing prompt id", async (t) => {
  const { duck, backend } = await startBackend(t, imageReply)
  const promptId = "22222222-2222-4222-8222-222222222222"
  const body = {
    prompt: calotypeGraph("a cup"),
    prompt_id: promptId,
  }

  assert.equal((await postJson(`${backend.url}/prompt`, body)).status, 200)
  assert.equal((await postJson(`${backend.url}/prompt`, body)).status, 200)
  assert.equal(duck.requests.length, 1)

  assert.equal(backend.measurements.length, 1)
  const measurement = backend.measurements[0]
  assert.equal(measurement.promptId, promptId)
  assert.equal(measurement.size, "1024x1024")
  assert.equal(measurement.bytes, PNG_BYTES.length)
  assert.equal(measurement.source, "b64_json")
  assert.equal(typeof measurement.ms, "number")
})

void test("fetches image bytes when Duck answers with an image URL", async (t) => {
  let duckBase = ""
  const duck = await startDuckStub(t, (request) => {
    if (request.url === "/image.png") {
      return { headers: { "content-type": "image/png" }, body: PNG_BYTES }
    }
    return {
      body: JSON.stringify({
        created: 1,
        data: [{ url: `${duckBase}/image.png` }],
      }),
    }
  })
  duckBase = duck.url.replace(/\/v1$/, "")
  const backend = (await startCalotypeBackend({
    port: 0,
    duckBaseUrl: duck.url,
    log: () => {},
  })) as unknown as Backend
  t.after(() => backend.close())

  const response = await postJson(`${backend.url}/prompt`, {
    prompt: calotypeGraph("a cat"),
  })
  assert.equal(response.status, 200)
  const { prompt_id: promptId } = (await response.json()) as PromptBody
  const history: HistoryBody = await historyOf(backend, promptId)
  const filename = Object.values(history[promptId].outputs)[0].images[0]
    .filename
  const view = await fetch(
    `${backend.url}/view?filename=${encodeURIComponent(filename)}`,
  )
  assert.ok(Buffer.from(await view.arrayBuffer()).equals(PNG_BYTES))
  assert.equal(backend.measurements[0].source, "url")
})

void test("maps invalid graphs and Duck failures to readable errors", async (t) => {
  const { duck, backend } = await startBackend(t, () => ({
    status: 500,
    body: JSON.stringify({ error: { message: "queue full" } }),
  }))

  const invalid = await postJson(`${backend.url}/prompt`, { prompt: {} })
  assert.equal(invalid.status, 400)
  const invalidBody = (await invalid.json()) as {
    error: { type: string; message: string }
  }
  assert.equal(invalidBody.error.type, "invalid_prompt")
  assert.equal(duck.requests.length, 0)

  const failed = await postJson(`${backend.url}/prompt`, {
    prompt: calotypeGraph("a cat"),
  })
  assert.equal(failed.status, 502)
  const failedBody = (await failed.json()) as {
    error: { type: string; message: string }
  }
  assert.equal(failedBody.error.type, "duck_error")
  assert.match(failedBody.error.message, /HTTP 500/)
  assert.match(failedBody.error.message, /queue full/)

  const missing = await fetch(`${backend.url}/history/unknown`)
  assert.deepEqual(await missing.json(), {})
  assert.equal(
    (await fetch(`${backend.url}/view?filename=nope.png`)).status,
    404,
  )
  assert.equal((await fetch(`${backend.url}/nope`)).status, 404)
})

void test("rejects a non-loopback listen host", async () => {
  await assert.rejects(
    () =>
      startCalotypeBackend({
        port: 0,
        host: "0.0.0.0",
        log: () => {},
      }),
    /loopback/,
  )
})
