import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"

import {
  createCalotypeBackend,
  main,
  startCalotypeBackend,
} from "../fleet/calotype-backend.mjs"
import {
  PNG_BASE64,
  PNG_BYTES,
  type Backend,
  type HistoryBody,
  type PromptBody,
  type StubReply,
  calotypeGraph,
  historyOf,
  imageReply,
  postJson,
  startBackend,
} from "./fixtures/calotype-stub.ts"

interface ErrorBody {
  error: { type: string; message: string }
}

function errorOf(body: unknown): { type: string; message: string } {
  return (body as ErrorBody).error
}

async function startWithFetch(
  t: TestContext,
  fetchImpl: typeof fetch,
  timeoutMs = 25,
): Promise<Backend> {
  const backend = (await startCalotypeBackend({
    port: 0,
    duckBaseUrl: "http://127.0.0.1:4141/v1",
    timeoutMs,
    fetchImpl,
    log: () => {},
  })) as unknown as Backend
  t.after(() => backend.close())
  return backend
}

function rejectingFetch(name: string, message: string): typeof fetch {
  return (() => {
    const error = new Error(message)
    error.name = name
    return Promise.reject(error)
  }) as unknown as typeof fetch
}

function generationUrlFetch(failureName: string): typeof fetch {
  return ((url: string | URL | Request) => {
    let href: string
    if (typeof url === "string") href = url
    else if (url instanceof URL) href = url.href
    else href = url.url
    if (href.endsWith("/images/generations")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({ data: [{ url: "http://127.0.0.1:9/image.png" }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
    }
    const error = new Error("image fetch failed")
    error.name = failureName
    return Promise.reject(error)
  }) as unknown as typeof fetch
}

function captureIo() {
  const out: Array<string> = []
  const err: Array<string> = []
  return {
    out,
    err,
    io: {
      stdout: (text: string) => {
        out.push(text)
      },
      stderr: (text: string) => {
        err.push(text)
      },
    },
  }
}

void test("rejects invalid and oversized request bodies", async (t) => {
  const { backend } = await startBackend(t, imageReply)

  const invalid = await fetch(`${backend.url}/prompt`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{not json",
  })
  assert.equal(invalid.status, 400)
  const invalidError = errorOf(await invalid.json())
  assert.equal(invalidError.type, "body")
  assert.match(invalidError.message, /valid JSON/)

  const oversized = await fetch(`${backend.url}/prompt`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "x".repeat(1_000_001) }),
  })
  assert.equal(oversized.status, 413)
  const oversizedError = errorOf(await oversized.json())
  assert.equal(oversizedError.type, "body")
  assert.match(oversizedError.message, /too large/)
})

void test("maps a Duck timeout to 504 duck_timeout", async (t) => {
  const backend = await startWithFetch(
    t,
    rejectingFetch("TimeoutError", "timed out"),
  )
  const response = await postJson(`${backend.url}/prompt`, {
    prompt: calotypeGraph("a cat"),
  })
  assert.equal(response.status, 504)
  const error = errorOf(await response.json())
  assert.equal(error.type, "duck_timeout")
  assert.match(error.message, /timed out after 25ms/)
})

void test("maps an unreachable Duck endpoint to 502 duck_unreachable", async (t) => {
  const backend = await startWithFetch(
    t,
    rejectingFetch("Error", "connect ECONNREFUSED"),
  )
  const response = await postJson(`${backend.url}/prompt`, {
    prompt: calotypeGraph("a cat"),
  })
  assert.equal(response.status, 502)
  const error = errorOf(await response.json())
  assert.equal(error.type, "duck_unreachable")
  assert.match(error.message, /unreachable/)
  assert.match(error.message, /ECONNREFUSED/)
})

void test("maps a non-PNG Duck reply to 502 duck_response", async (t) => {
  const { backend } = await startBackend(t, () => ({
    body: JSON.stringify({
      data: [{ b64_json: Buffer.from("not a png").toString("base64") }],
    }),
  }))
  const response = await postJson(`${backend.url}/prompt`, {
    prompt: calotypeGraph("a cat"),
  })
  assert.equal(response.status, 502)
  const error = errorOf(await response.json())
  assert.equal(error.type, "duck_response")
  assert.match(error.message, /not a PNG/)
})

void test("maps empty and malformed Duck replies to 502 duck_response", async (t) => {
  let reply: StubReply = { body: JSON.stringify({ data: [] }) }
  const { backend } = await startBackend(t, () => reply)

  const empty = await postJson(`${backend.url}/prompt`, {
    prompt: calotypeGraph("a cat"),
  })
  assert.equal(empty.status, 502)
  const emptyError = errorOf(await empty.json())
  assert.equal(emptyError.type, "duck_response")
  assert.match(emptyError.message, /no image data/)

  reply = { body: "not json" }
  const malformed = await postJson(`${backend.url}/prompt`, {
    prompt: calotypeGraph("a cat"),
  })
  assert.equal(malformed.status, 502)
  const malformedError = errorOf(await malformed.json())
  assert.equal(malformedError.type, "duck_response")
  assert.match(malformedError.message, /no image data/)
})

void test("maps a failing image URL and accepts a data URL", async (t) => {
  let duckBase = ""
  let mode: "non-ok" | "data" = "non-ok"
  const { duck, backend } = await startBackend(t, (request) => {
    if (request.url === "/image.png") {
      return { status: 500, body: "oops" }
    }
    const image =
      mode === "data" ?
        `data:image/png;base64,${PNG_BASE64}`
      : `${duckBase}/image.png`
    return { body: JSON.stringify({ data: [{ url: image }] }) }
  })
  duckBase = duck.url.replace(/\/v1$/, "")

  const failed = await postJson(`${backend.url}/prompt`, {
    prompt: calotypeGraph("a cat"),
  })
  assert.equal(failed.status, 502)
  const failedError = errorOf(await failed.json())
  assert.equal(failedError.type, "duck_response")
  assert.match(failedError.message, /image URL answered HTTP 500/)

  mode = "data"
  const accepted = await postJson(`${backend.url}/prompt`, {
    prompt: calotypeGraph("a cat"),
  })
  assert.equal(accepted.status, 200)
  const { prompt_id: promptId } = (await accepted.json()) as PromptBody
  const history: HistoryBody = await historyOf(backend, promptId)
  const filename = Object.values(history[promptId].outputs)[0].images[0]
    .filename
  const view = await fetch(
    `${backend.url}/view?filename=${encodeURIComponent(filename)}`,
  )
  assert.ok(Buffer.from(await view.arrayBuffer()).equals(PNG_BYTES))
  assert.equal(backend.measurements[0].source, "url")
})

void test("maps an image URL timeout to 504 duck_timeout", async (t) => {
  const backend = await startWithFetch(t, generationUrlFetch("TimeoutError"))
  const response = await postJson(`${backend.url}/prompt`, {
    prompt: calotypeGraph("a cat"),
  })
  assert.equal(response.status, 504)
  const error = errorOf(await response.json())
  assert.equal(error.type, "duck_timeout")
  assert.match(error.message, /timed out fetching image URL after 25ms/)
})

void test("maps an image URL network error to 502 duck_response", async (t) => {
  const backend = await startWithFetch(t, generationUrlFetch("Error"))
  const response = await postJson(`${backend.url}/prompt`, {
    prompt: calotypeGraph("a cat"),
  })
  assert.equal(response.status, 502)
  const error = errorOf(await response.json())
  assert.equal(error.type, "duck_response")
  assert.match(error.message, /could not fetch image URL: image fetch failed/)
})

void test("cli main prints help and maps argument errors", async () => {
  const help = captureIo()
  assert.equal(await main(["--help"], help.io), 0)
  assert.match(help.out.join(""), /usage: node fleet\/calotype-backend\.mjs/)

  const bogus = captureIo()
  assert.equal(await main(["--bogus"], bogus.io), 2)
  assert.match(bogus.err.join(""), /unknown option: --bogus/)

  const missing = captureIo()
  assert.equal(await main(["--port"], missing.io), 2)
  assert.match(missing.err.join(""), /--port requires a value/)
})

void test("cli main maps startup errors and starts on port 0", async () => {
  const badPort = captureIo()
  assert.equal(await main(["--port", "abc"], badPort.io), 1)
  assert.match(badPort.err.join(""), /port must be between/)

  const nonLoopback = captureIo()
  assert.equal(
    await main(["--port", "0", "--host", "0.0.0.0"], nonLoopback.io),
    1,
  )
  assert.match(nonLoopback.err.join(""), /loopback/)

  const badUrl = captureIo()
  assert.equal(
    await main(["--port", "0", "--duck-url", "ftp://x"], badUrl.io),
    1,
  )
  assert.match(badUrl.err.join(""), /duck URL must start/)

  assert.throws(
    () => createCalotypeBackend({ duckBaseUrl: "ftp://example" }),
    /duck URL must start/,
  )

  const started = captureIo()
  const result = await main(
    ["--port", "0", "--duck-url", "http://127.0.0.1:4141/v1"],
    started.io,
  )
  assert.notEqual(typeof result, "number")
  const backend = result as unknown as Backend
  assert.match(
    started.out.join(""),
    /calotype backend http:\/\/127\.0\.0\.1:\d+ -> http:\/\/127\.0\.0\.1:4141\/v1/,
  )
  assert.equal(started.err.join(""), "")
  await backend.close()
})
