#!/usr/bin/env node
// The acceptance run the plan's Done section asks for, as one command.
//
// It measures a running server - start it with `node ./dist/main.js` first - on
// the five surfaces the plan names: `/health`, `/v1/models`, one non-streamed
// chat reply, one streamed chat reply and one image. Every probe prints one JSON
// line with the probe name, the HTTP status, the duration in milliseconds and a
// shape summary. The summary describes the response by type and key, the same way
// `scripts/probe-status.mjs` does, so a cookie, a VQD token, a bearer value or an
// image body never reaches stdout.

import { realpathSync } from "node:fs"
import { fileURLToPath, pathToFileURL } from "node:url"

const DEFAULT_BASE_URL = "http://127.0.0.1:4141"
const DEFAULT_TIMEOUT_MS = 60_000
const DEFAULT_MODEL = "gpt-4o-mini"

const USAGE = [
  "acceptance-live  run the plan's acceptance set against a running server",
  "",
  "  node scripts/acceptance-live.mjs                        human-readable lines",
  "  node scripts/acceptance-live.mjs --json                 one JSON object per probe",
  "  node scripts/acceptance-live.mjs --help                 this text (no request)",
  "",
  "options",
  "  --base-url URL     local server base URL (default " + DEFAULT_BASE_URL + ")",
  "  --model NAME       chat and image model (default " + DEFAULT_MODEL + ")",
  "  --timeout-ms N     per-probe timeout in milliseconds (default 60000)",
  "  --json             print one JSON object per probe instead of lines",
  "  --verbose          say which probes ran before the results",
  "  --allow-remote     permit a base URL that is not loopback",
  "  --help, -h         show this help and exit 0",
  "",
  "exit",
  "  0  every probe passed",
  "  1  at least one probe failed, or the server did not answer",
  "  2  bad arguments, or a non-loopback base URL without --allow-remote",
  "",
  "Probes: health, models, chat, chat-stream, image.",
  "No output line carries a cookie, a VQD header value or an image body.",
]

/** Loopback is the machine the server runs on; anything else is opt-in. */
function isLoopback(baseUrl) {
  let host
  try {
    host = new URL(baseUrl).hostname
  } catch {
    return false
  }
  return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]"
}

/** Describe a parsed JSON value by type and keys, never by leaf values. */
export function shapeOf(value, depth = 0) {
  if (value === null) return "null"
  if (Array.isArray(value)) {
    if (depth >= 3) return "array"
    if (value.length === 0) return "array<empty>"
    return `array(${value.length})<${shapeOf(value[0], depth + 1)}>`
  }
  if (typeof value === "object") {
    if (depth >= 3) return "object"
    const fields = Object.keys(value)
      .sort()
      .map((key) => `${key}: ${shapeOf(value[key], depth + 1)}`)
    return `{${fields.join(", ")}}`
  }
  return typeof value
}

function parseArgs(argv) {
  const options = {
    help: false,
    json: false,
    verbose: false,
    allowRemote: false,
    baseUrl: process.env.DUCK_API_BASE_URL ?? DEFAULT_BASE_URL,
    model: process.env.DUCK_API_ACCEPTANCE_MODEL ?? DEFAULT_MODEL,
    timeoutMs: DEFAULT_TIMEOUT_MS,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--help" || arg === "-h") options.help = true
    else if (arg === "--json") options.json = true
    else if (arg === "--verbose") options.verbose = true
    else if (arg === "--allow-remote") options.allowRemote = true
    else if (arg === "--base-url") {
      const value = argv[++i]
      if (!value) return { error: "--base-url needs a value" }
      options.baseUrl = value
    } else if (arg === "--model") {
      const value = argv[++i]
      if (!value) return { error: "--model needs a value" }
      options.model = value
    } else if (arg === "--timeout-ms") {
      const value = Number(argv[++i])
      if (!Number.isFinite(value) || value <= 0)
        return { error: "--timeout-ms needs a positive number" }
      options.timeoutMs = value
    } else {
      return { error: `unknown argument: ${arg}` }
    }
  }
  options.baseUrl = options.baseUrl.replace(/\/+$/, "")
  if (!options.allowRemote && !isLoopback(options.baseUrl)) {
    return {
      error: `refusing a non-loopback base URL (${options.baseUrl}); pass --allow-remote to measure another host`,
    }
  }
  return { options }
}

function chatBody(model, stream) {
  return JSON.stringify({
    model,
    messages: [{ role: "user", content: "Reply with the single word OK." }],
    stream,
  })
}

const IMAGE_BODY = (model) =>
  JSON.stringify({
    model,
    prompt: "A simple red circle centered on a white background",
    n: 1,
    size: "1024x1024",
    response_format: "b64_json",
  })

/** The five probes, in the order the plan's Done section names them. */
export const PROBES = [
  {
    name: "health",
    request: (options) => ({
      path: "/health",
      init: { method: "GET" },
    }),
  },
  {
    name: "models",
    request: () => ({
      path: "/v1/models",
      init: { method: "GET" },
    }),
  },
  {
    name: "chat",
    request: (options) => ({
      path: "/v1/chat/completions",
      init: {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: chatBody(options.model, false),
      },
    }),
  },
  {
    name: "chat-stream",
    request: (options) => ({
      path: "/v1/chat/completions",
      init: {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: chatBody(options.model, true),
      },
    }),
  },
  {
    name: "image",
    request: (options) => ({
      path: "/v1/images/generations",
      init: {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: IMAGE_BODY(options.model),
      },
    }),
  },
]

/** The stream probe answers with SSE frames, so it is summarized by frame count. */
function streamShape(text) {
  const frames = text
    .split(/\n\n/)
    .map((frame) => frame.trim())
    .filter((frame) => frame !== "")
  const done = text.includes("[DONE]")
  return `sse(frames ${frames.length}${done ? ", done" : ", no done"})`
}

function textShape(text, contentType) {
  if ((contentType ?? "").toLowerCase().includes("json")) {
    try {
      return shapeOf(JSON.parse(text))
    } catch {
      return `invalid-json(text ${text.length} bytes)`
    }
  }
  return `non-json(text ${text.length} bytes)`
}

async function probe(entry, options, fetchImpl) {
  const { path: pathname, init } = entry.request(options)
  const url = `${options.baseUrl}${pathname}`
  const started = Date.now()
  const response = await fetchImpl(url, {
    ...init,
    signal: AbortSignal.timeout(options.timeoutMs),
  })
  const text = await response.text()
  const ms = Date.now() - started
  const shape =
    entry.name === "chat-stream"
      ? streamShape(text)
      : textShape(text, response.headers.get("content-type"))
  return {
    probe: entry.name,
    url,
    status: response.status,
    ok: response.ok,
    ms,
    shape,
  }
}

function printHuman(result, stdout) {
  stdout(
    `${result.probe.padEnd(12)} status ${String(result.status).padEnd(4)} ${String(result.ms).padStart(6)} ms  ${result.shape}`,
  )
}

export async function main(
  argv = [],
  {
    fetchImpl = globalThis.fetch,
    stdout = (line) => process.stdout.write(`${line}\n`),
    stderr = (line) => process.stderr.write(`${line}\n`),
  } = {},
) {
  const parsed = parseArgs(argv)
  if (parsed.error !== undefined) {
    stderr(`acceptance-live: ${parsed.error}`)
    return 2
  }
  const options = parsed.options
  if (options.help) {
    for (const line of USAGE) stdout(line)
    return 0
  }

  if (options.verbose) stderr(`acceptance-live: probing ${options.baseUrl}`)

  let failed = 0
  for (const entry of PROBES) {
    let result
    try {
      result = await probe(entry, options, fetchImpl)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      result = {
        probe: entry.name,
        status: 0,
        ok: false,
        ms: 0,
        shape: `request-failed(${reason})`,
      }
    }
    if (!result.ok) failed += 1
    if (options.json) stdout(JSON.stringify(result))
    else printHuman(result, stdout)
  }

  return failed === 0 ? 0 : 1
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href

if (invokedDirectly) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code
    },
    (error) => {
      process.stderr.write(
        `acceptance-live: ${error instanceof Error ? error.message : String(error)}\n`,
      )
      process.exitCode = 1
    },
  )
}
