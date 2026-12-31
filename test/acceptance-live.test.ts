import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { once } from "node:events"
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

/**
 * Starts the built server on an ephemeral loopback port against the fake
 * upstream, the same way `test/health.test.ts` smoke-tests the build, and waits
 * for `/health` so the probes never race the boot.
 */
async function startServer(t: TestContext): Promise<StartedServer> {
  const upstream = await startFakeUpstream({
    vqdHeader: "x-vqd-4",
    chunks: [
      {
        role: "assistant",
        message: "![image](data:image/jpeg;base64,/9j/4AAQSkZJ)",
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
): Promise<{ stdout: string; stderr: string; code: number }> {
  try {
    const { stdout, stderr } = await run(process.execPath, [SCRIPT, ...args], {
      cwd: REPO_ROOT,
      encoding: "utf8",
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
