import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { once } from "node:events"
import { readFileSync } from "node:fs"
import { createServer } from "node:net"
import path from "node:path"
import test, { type TestContext } from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { startFakeUpstream } from "./fixtures/fake-upstream.ts"

const run = promisify(execFile)
const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
)
const SCRIPT = path.join(REPO_ROOT, "scripts", "acceptance-live.mjs")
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

/** The probes the plan's Done section names, in the order the script prints them. */
export const PROBE_NAMES = [
  "health",
  "models",
  "chat",
  "chat-stream",
  "image",
] as const

interface ProbeLine {
  probe: string
  status: number
  ms: number
  shape: string
  ok: boolean
}

interface StartedServer {
  origin: string
  close: () => Promise<void>
}

/** Polls `/health` until the spawned server answers, or fails with its output. */
async function waitForHealth(
  port: number,
  output: () => string,
): Promise<void> {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`)
      if (response.ok) return
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 100)
    })
  }
  throw new Error(`server did not answer /health:\n${output()}`)
}

/** The JPEG prefix the fake upstream's inline image carries. */
const IMAGE_PREFIX = "/9j/4AAQSkZJ"

/**
 * Starts the built server on an ephemeral loopback port against the fake
 * upstream, the same way `test/health.test.ts` smoke-tests the build, and waits
 * for `/health` so the probes never race the boot. The upstream sends a cookie,
 * a VQD token and an inline image, so the script's output can be checked for all
 * three.
 */
async function startServer(t: TestContext): Promise<StartedServer> {
  const upstream = await startFakeUpstream({
    vqd: "upstream-vqd-token-value",
    vqdHeader: "x-vqd-4",
    headers: {
      "set-cookie":
        "duck-session=upstream-session-cookie-value; Path=/; HttpOnly",
      // Readable from the client, so a leak of a cookie-shaped header value is
      // observable; `set-cookie` itself is hidden by fetch.
      "x-upstream-cookie": "duck-session=upstream-session-cookie-value",
      "x-vqd-echo": "upstream-vqd-token-value",
    },
    chunks: [
      {
        role: "assistant",
        message: `![image](data:image/jpeg;base64,${IMAGE_PREFIX})`,
        created: 1700000000,
        action: "success",
      },
    ],
  })
  t.after(async () => {
    await upstream.close()
  })
  const port = await ephemeralPort()
  const child = spawn(
    process.execPath,
    [DIST_ENTRY, "--host", "127.0.0.1", "--port", String(port)],
    {
      cwd: REPO_ROOT,
      env: { ...cleanEnv(), DUCK_API_BASE_URL: upstream.url },
      stdio: ["ignore", "pipe", "pipe"],
    },
  )
  let output = ""
  const capture = (chunk: Buffer): void => {
    output += chunk.toString()
  }
  child.stdout.on("data", capture)
  child.stderr.on("data", capture)
  const stop = async (): Promise<void> => {
    if (child.exitCode === null) {
      child.kill()
      await once(child, "exit")
    }
  }
  t.after(stop)
  await waitForHealth(port, () => output)
  return { origin: `http://127.0.0.1:${port}`, close: stop }
}

async function runAcceptance(
  args: Array<string>,
  extraEnv: Record<string, string> = {},
): Promise<{ stdout: string; stderr: string; code: number }> {
  try {
    const { stdout, stderr } = await run(process.execPath, [SCRIPT, ...args], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: { ...cleanEnv(), ...extraEnv },
    })
    return { stdout, stderr, code: 0 }
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string; code?: number }
    return {
      stdout: failed.stdout ?? "",
      stderr: failed.stderr ?? "",
      code: failed.code ?? 1,
    }
  }
}

function probeLines(stdout: string): Array<ProbeLine> {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as ProbeLine)
}

void test("help prints usage and makes no request", async () => {
  const result = await runAcceptance(["--help"])

  assert.equal(result.code, 0)
  assert.match(result.stdout, /acceptance-live/)
  assert.equal(result.stdout.includes("probe"), true)
})

void test("rejects bad arguments with exit 2", async () => {
  for (const args of [["--nope"], ["--base-url"], ["--timeout-ms", "zero"]]) {
    const result = await runAcceptance(args)
    assert.equal(result.code, 2, `expected exit 2 for ${args.join(" ")}`)
  }
})

void test("refuses a non-loopback base URL without opt-in", async () => {
  const result = await runAcceptance([
    "--base-url",
    "http://example.com:4141",
    "--json",
  ])

  assert.equal(result.code, 2)
  assert.match(result.stderr, /loopback/i)
})

void test("prints one line per probe and exits 0 against the fixture", async (t: TestContext) => {
  const server = await startServer(t)

  const result = await runAcceptance(["--base-url", server.origin, "--json"])

  assert.equal(result.code, 0, result.stderr)
  const lines = probeLines(result.stdout)
  assert.deepEqual(
    lines.map((line) => line.probe),
    [...PROBE_NAMES],
    "every probe the plan names must print a line, in order",
  )
  for (const line of lines) {
    assert.equal(line.status, 200, `${line.probe} status`)
    assert.equal(line.ok, true, `${line.probe} ok`)
    assert.equal(typeof line.ms, "number", `${line.probe} ms`)
    assert.equal(typeof line.shape, "string", `${line.probe} shape`)
  }
})

/**
 * Values that reach a probe's response and must never reach the script's
 * output. The cookie is sent by the fixture and dropped by the local server, so
 * it is asserted too: a proxy that stops stripping it would be caught here.
 */
const SECRETS = {
  cookie: "upstream-session-cookie-value",
  vqd: "upstream-vqd-token-value",
  image: IMAGE_PREFIX,
} as const

function assertNoSecret(text: string, mode: string): void {
  for (const [name, value] of Object.entries(SECRETS)) {
    assert.equal(
      text.includes(value),
      false,
      `${mode} output must not print the ${name} value`,
    )
  }
}

void test("does not print a reply body that carries an inline image", async (t: TestContext) => {
  const server = await startServer(t)

  for (const mode of [["--json"], ["--json", "--verbose"], ["--verbose"], []]) {
    const result = await runAcceptance(["--base-url", server.origin, ...mode])
    const label = mode.length === 0 ? "plain" : mode.join(" ")
    assertNoSecret(result.stdout, label)
    assertNoSecret(result.stderr, label)
  }

  // The fixture really does put the image in the chat reply, so the assertions
  // above are not passing over an empty response.
  const chat = await fetch(`${server.origin}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: "hi" }],
    }),
  })
  assert.equal(chat.status, 200)
  assert.equal(
    (await chat.text()).includes(IMAGE_PREFIX),
    true,
    "the fixture must return the inline image, or the leak check proves nothing",
  )
})

void test("a bearer key in the environment is printed nowhere", async (t: TestContext) => {
  const server = await startServer(t)
  const key = "local-bearer-key-value"

  const result = await runAcceptance(["--base-url", server.origin, "--json"], {
    DUCK_API_KEY: key,
  })

  assert.equal(
    result.stdout.includes(key),
    false,
    "stdout must not print the key",
  )
  assert.equal(
    result.stderr.includes(key),
    false,
    "stderr must not print the key",
  )
})

void test("the verification page carries a run made by this command", () => {
  const page = readFileSync(
    path.join(REPO_ROOT, "docs", "live-upstream-verification.md"),
    "utf8",
  )

  assert.match(
    page,
    /scripts\/acceptance-live\.mjs/,
    "the page must name the command that produced its newest run",
  )
  assert.match(
    page,
    /### The acceptance run of \d{4}-\d{2}-\d{2}/,
    "the page must carry a dated acceptance section",
  )
  for (const probe of PROBE_NAMES) {
    assert.equal(
      page.includes(`"probe":"${probe}"`),
      true,
      `the page must quote the ${probe} probe line as the command printed it`,
    )
  }
})

void test("a failed probe reports its error without a response body", async () => {
  const port = await ephemeralPort()

  const result = await runAcceptance([
    "--base-url",
    `http://127.0.0.1:${port}`,
    "--json",
    "--timeout-ms",
    "2000",
  ])

  assert.equal(result.code, 1, "no server means every probe fails")
  const lines = probeLines(result.stdout)
  assert.equal(lines.length, PROBE_NAMES.length)
  for (const line of lines) {
    assert.equal(line.ok, false)
    assert.match(line.shape, /request-failed|non-json|invalid-json/)
  }
})
