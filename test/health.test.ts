import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { readFileSync } from "node:fs"
import { createServer } from "node:net"
import path from "node:path"
import test, { type TestContext } from "node:test"
import { fileURLToPath } from "node:url"

import { MAX_CONCURRENT_REQUESTS } from "../src/lib/constants.ts"

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
)
const DIST_ENTRY = path.join(REPO_ROOT, "dist", "main.js")
const ENV_KEYS = new Set([
  "DUCK_API_HOST",
  "DUCK_API_PORT",
  "DUCK_API_VERBOSE",
  "DUCK_API_BASE_URL",
  "DUCK_API_CONFIG",
  "DUCK_API_KEY",
  "DUCK_API_CORS_ORIGINS",
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
  "POLLINATIONS_API_KEY",
])

function cleanEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !ENV_KEYS.has(key)),
  )
}

async function ephemeralPort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      resolve()
    })
  })
  const address = server.address()
  const port = typeof address === "object" && address ? address.port : 0
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error)
      else resolve()
    })
  })
  return port
}

function startBuiltServer(
  port: number,
  t: TestContext,
): { output: () => string } {
  const child = spawn(
    process.execPath,
    [DIST_ENTRY, "--host", "127.0.0.1", "--port", String(port)],
    { cwd: REPO_ROOT, env: cleanEnv(), stdio: ["ignore", "pipe", "pipe"] },
  )
  let output = ""
  child.stdout.on("data", (chunk: Buffer) => {
    output += chunk.toString()
  })
  child.stderr.on("data", (chunk: Buffer) => {
    output += chunk.toString()
  })
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill()
      await once(child, "exit")
    }
  })
  return {
    output: () => output,
  }
}

async function waitForHealth(
  url: string,
  output: () => string,
  timeoutMs = 10_000,
): Promise<Response> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url)
      if (response.ok) return response
      lastError = new Error(`health returned ${response.status}`)
    } catch (error) {
      lastError = error
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 100)
    })
  }
  const reason =
    lastError instanceof Error ? lastError.message : String(lastError)
  throw new Error(`server did not answer /health: ${reason}\n${output()}`)
}

void test("built server answers /health on an ephemeral port", async (t: TestContext) => {
  const port = await ephemeralPort()
  const started = startBuiltServer(port, t)

  const response = await waitForHealth(
    `http://127.0.0.1:${port}/health`,
    started.output,
  )

  assert.equal(response.status, 200)
  assert.match(response.headers.get("content-type") ?? "", /application\/json/)

  const packageJson: unknown = JSON.parse(
    readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
  )
  const expectedVersion = (packageJson as { version: string }).version
  const body: unknown = await response.json()

  assert.deepEqual(body, {
    status: "ok",
    version: expectedVersion,
    modelCount: 5,
    queueDepth: 0,
    queueMax: MAX_CONCURRENT_REQUESTS,
    pool: { ready: 1, cooling: 0, exhausted: 0, unconfigured: 1 },
  })
})

void test("built server still answers /v1/models", async (t: TestContext) => {
  const port = await ephemeralPort()
  const started = startBuiltServer(port, t)

  const response = await waitForHealth(
    `http://127.0.0.1:${port}/v1/models`,
    started.output,
  )

  assert.equal(response.status, 200)
  const body = (await response.json()) as {
    object: string
    data: Array<{
      id: string
      capabilities: { chat: boolean; vision: boolean; image: boolean }
      aliases: Array<string>
      fallback: Array<string>
    }>
  }
  assert.equal(body.object, "list")
  assert.deepEqual(
    body.data.slice(0, 5).map((model) => model.id),
    ["claude-3-haiku", "gpt-4o-mini", "llama-3.3", "mistral-small", "o3-mini"],
  )
  assert.ok(
    body.data.some((model) => model.id === "pool/image"),
    "the built server must list the pool",
  )

  const gpt = body.data.find((model) => model.id === "gpt-4o-mini")
  assert.ok(gpt)
  assert.deepEqual(gpt.capabilities, { chat: true, vision: true, image: true })
  assert.ok(gpt.aliases.includes("gpt4o-mini"))
  assert.ok(gpt.fallback.includes("claude-3-haiku"))
})

void test("built server reads a POST body on a model path", async (t: TestContext) => {
  const port = await ephemeralPort()
  const started = startBuiltServer(port, t)
  await waitForHealth(`http://127.0.0.1:${port}/health`, started.output)

  const response = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
    signal: AbortSignal.timeout(5000),
  })

  assert.equal(response.status, 400)
  const body = (await response.json()) as { error: { type: string } }
  assert.equal(body.error.type, "invalid_request_error")
})
