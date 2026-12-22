import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from "node:http"
import path from "node:path"
import test, { type TestContext } from "node:test"
import { fileURLToPath } from "node:url"

import {
  DuckClientError,
  chat,
  chatCompletion,
  main,
  parseArgs,
} from "../fleet/duck-client.mjs"
import { MODELS } from "../src/lib/models.ts"

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
)

interface StubRequest {
  method: string | undefined
  url: string | undefined
  headers: IncomingHttpHeaders
  body: string
}

interface StubResponse {
  status?: number
  headers?: Record<string, string>
  body: string
}

interface StubServer {
  url: string
  requests: Array<StubRequest>
}

async function startStub(
  t: TestContext,
  respond: (request: StubRequest) => StubResponse,
): Promise<StubServer> {
  const requests: Array<StubRequest> = []
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Array<Buffer> = []
    req.on("data", (chunk: Buffer) => {
      chunks.push(chunk)
    })
    req.on("end", () => {
      const request: StubRequest = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      }
      requests.push(request)
      const reply = respond(request)
      res.writeHead(reply.status ?? 200, {
        "content-type": "application/json",
        ...reply.headers,
      })
      res.end(reply.body)
    })
  })
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve)
  })
  const address = server.address()
  assert.ok(address !== null && typeof address === "object")
  t.after(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error)
          else resolve()
        })
      }),
  )
  return { url: `http://127.0.0.1:${address.port}/v1`, requests }
}

function completionBody(content: string): string {
  return JSON.stringify({
    id: "chatcmpl-test",
    object: "chat.completion",
    created: 1,
    model: "gpt-4o-mini",
    choices: [
      {
        index: 0,
        finish_reason: "stop",
        logprobs: null,
        message: { role: "assistant", content },
      },
    ],
  })
}

interface ProviderConfig {
  models: {
    mode: string
    providers: Record<
      string,
      {
        baseUrl: string
        api: string
        auth: string
        models: Array<{
          id: string
          name: string
          reasoning: boolean
          input: Array<string>
          cost: Record<string, number>
          compat: Record<string, boolean>
        }>
      }
    >
  }
}

void test("fleet provider config matches the local model catalogue", () => {
  const raw = readFileSync(
    path.join(REPO_ROOT, "fleet", "openclaw-provider.json"),
    "utf8",
  )
  const config = JSON.parse(raw) as ProviderConfig
  const provider = config.models.providers.duck

  assert.equal(config.models.mode, "merge")
  assert.ok(provider)
  assert.equal(provider.baseUrl, "http://127.0.0.1:4141/v1")
  assert.equal(provider.api, "openai-completions")
  assert.equal(provider.auth, "none")
  assert.equal(raw.includes("apiKey"), false)

  assert.deepEqual(
    provider.models.map((model) => model.id),
    MODELS.data.map((model) => model.id),
  )
  for (const model of provider.models) {
    const catalogue = MODELS.data.find((item) => item.id === model.id)
    assert.ok(catalogue, model.id)
    assert.equal(typeof model.name, "string")
    assert.ok(model.name.length > 0)
    assert.equal(model.reasoning, false)
    assert.deepEqual(
      model.input,
      catalogue.capabilities.vision ? ["text", "image"] : ["text"],
    )
    assert.deepEqual(model.cost, {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    })
    assert.deepEqual(model.compat, {
      supportsTools: false,
      supportsUsageInStreaming: false,
    })
  }
})

void test("helper client posts a simple chat completion", async (t) => {
  const stub = await startStub(t, () => ({
    body: completionBody("Hello there"),
  }))

  const reply = await chat("Say hello", {
    baseUrl: `${stub.url}/`,
    model: "llama-3.3",
    system: "Be brief.",
    env: {},
  })

  assert.equal(reply, "Hello there")
  assert.equal(stub.requests.length, 1)
  const request = stub.requests[0]
  assert.equal(request.method, "POST")
  assert.equal(request.url, "/v1/chat/completions")
  assert.equal(request.headers["content-type"], "application/json")
  assert.equal(request.headers.authorization, undefined)

  const body = JSON.parse(request.body) as {
    model: string
    stream: boolean
    messages: Array<{ role: string; content: string }>
  }
  assert.equal(body.model, "llama-3.3")
  assert.equal(body.stream, false)
  assert.deepEqual(body.messages, [
    { role: "system", content: "Be brief." },
    { role: "user", content: "Say hello" },
  ])
})

void test("helper client sends a bearer token and reports rate limits", async (t) => {
  const stub = await startStub(t, () => ({
    status: 429,
    headers: { "retry-after": "1" },
    body: JSON.stringify({ error: { message: "queue full" } }),
  }))

  await assert.rejects(
    () =>
      chatCompletion("hello", {
        baseUrl: stub.url,
        apiKey: "test-key",
        env: {},
      }),
    (error: unknown) => {
      assert.ok(error instanceof DuckClientError)
      assert.equal(error.status, 429)
      assert.equal(error.retryAfter, "1")
      assert.match(error.message, /queue full/)
      assert.match(error.message, /retry after 1s/)
      return true
    },
  )
  assert.equal(stub.requests[0].headers.authorization, "Bearer test-key")
})

void test("cli runs one prompt and prints the reply", async () => {
  const calls: Array<{ url: string; body: string }> = []
  const fetchImpl = (url: string | URL | Request, init?: RequestInit) => {
    let href: string
    if (typeof url === "string") href = url
    else if (url instanceof URL) href = url.href
    else href = url.url
    const body = typeof init?.body === "string" ? init.body : ""
    calls.push({ url: href, body })
    return Promise.resolve(
      new Response(completionBody("Done"), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    )
  }
  let stdout = ""
  let stderr = ""

  const code = await main(
    [
      "summarize this",
      "--model=claude-3-haiku",
      "--base-url",
      "http://127.0.0.1:9999/v1",
    ],
    {
      env: {},
      fetchImpl: fetchImpl as typeof fetch,
      stdout: (text: string) => {
        stdout += text
      },
      stderr: (text: string) => {
        stderr += text
      },
    },
  )

  assert.equal(code, 0)
  assert.equal(stderr, "")
  assert.equal(stdout, "Done\n")
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, "http://127.0.0.1:9999/v1/chat/completions")
  const body = JSON.parse(calls[0].body) as { model: string }
  assert.equal(body.model, "claude-3-haiku")
})

void test("cli rejects a missing prompt and unknown options", async () => {
  let stderr = ""
  let stdout = ""
  const io = {
    env: {},
    stdout: (text: string) => {
      stdout += text
    },
    stderr: (text: string) => {
      stderr += text
    },
  }

  assert.equal(await main([], io), 2)
  assert.match(stderr, /prompt is required/)

  stderr = ""
  assert.equal(await main(["hello", "--bogus"], io), 2)
  assert.match(stderr, /unknown option: --bogus/)

  assert.equal(stdout, "")
  assert.deepEqual(parseArgs(["--help"]).help, true)
})
