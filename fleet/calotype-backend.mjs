#!/usr/bin/env node
import { randomUUID } from "node:crypto"
import { createServer } from "node:http"
import path from "node:path"
import process from "node:process"
import { pathToFileURL } from "node:url"

export const DEFAULT_HOST = "127.0.0.1"
export const DEFAULT_PORT = 4142
export const DEFAULT_DUCK_BASE_URL = "http://127.0.0.1:4141/v1"
export const DEFAULT_MODEL = "gpt-4o-mini"
export const DEFAULT_TIMEOUT_MS = 120_000
export const BACKEND_VERSION = "duck-ai-api-calotype-backend/1"

const ALLOWED_SIZES = new Set([
  "256x256",
  "512x512",
  "1024x1024",
  "1792x1024",
  "1024x1792",
  "auto",
])

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const LOOPBACK = /^(localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|::1|\[::1\])$/i

const USAGE = `usage: node fleet/calotype-backend.mjs [options]

ComfyUI-compatible HTTP backend for Calotype that generates each image
through the local Duck AI /v1/images/generations endpoint.

options:
  --port <n>          listen port (default: ${DEFAULT_PORT})
  --host <addr>       loopback listen address (default: ${DEFAULT_HOST})
  --duck-url <url>    local Duck API base URL (default: ${DEFAULT_DUCK_BASE_URL})
  --api-key <key>     bearer token (default: DUCK_API_KEY)
  --model <name>      image model (default: ${DEFAULT_MODEL})
  --timeout-ms <ms>   Duck request timeout (default: ${DEFAULT_TIMEOUT_MS})
  -h, --help          show this help

Point calotype.json at http://${DEFAULT_HOST}:${DEFAULT_PORT} (engine.url) and leave
engine.home empty so no ComfyUI weights are expected.
`

export class BackendError extends Error {
  constructor(message, { status = 500, code = "backend_error" } = {}) {
    super(message)
    this.name = "BackendError"
    this.status = status
    this.code = code
  }
}

function normalizeBaseUrl(value) {
  const trimmed = value.trim().replace(/\/+$/, "")
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new BackendError(
      `duck URL must start with http:// or https://, got ${JSON.stringify(value)}`,
      { status: 400, code: "config" },
    )
  }
  return trimmed
}

function textOfNode(node) {
  const text = node?.inputs?.text
  return typeof text === "string" ? text.trim() : ""
}

/**
 * Reads the prompt and canvas size out of a Calotype-filled ComfyUI graph. The
 * flux2 graph declares the prompt on `positive` and the size on `latent` and
 * `schedule`, but the generic fallbacks keep a renamed node working.
 */
export function extractImageRequest(graph) {
  if (typeof graph !== "object" || graph === null || Array.isArray(graph)) {
    throw new BackendError("prompt must be a ComfyUI API graph object", {
      status: 400,
      code: "invalid_prompt",
    })
  }
  let prompt = textOfNode(graph.positive)
  if (prompt === "") {
    const fallback = Object.entries(graph).find(
      ([id, node]) =>
        id !== "negative"
        && node?.class_type === "CLIPTextEncode"
        && textOfNode(node) !== "",
    )
    if (fallback) prompt = textOfNode(fallback[1])
  }
  if (prompt === "") {
    throw new BackendError("graph has no non-empty CLIPTextEncode prompt", {
      status: 400,
      code: "invalid_prompt",
    })
  }
  const dimensions = graph.latent?.inputs ?? graph.schedule?.inputs ?? {}
  const width = Number.isInteger(dimensions.width) ? dimensions.width : 1024
  const height = Number.isInteger(dimensions.height) ? dimensions.height : 1024
  return { prompt, width, height }
}

export function mapSize(width, height) {
  const size = `${width}x${height}`
  return ALLOWED_SIZES.has(size) ? size : "auto"
}

function isPng(bytes) {
  return (
    bytes.length >= PNG_MAGIC.length
    && bytes.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)
  )
}

async function errorDetail(response) {
  try {
    const text = await response.text()
    if (!text) return ""
    try {
      const body = JSON.parse(text)
      const message = body?.error?.message ?? body?.message
      if (typeof message === "string" && message.trim() !== "") {
        return message.trim()
      }
    } catch {
      // Not JSON: fall back to the response text.
    }
    return text.trim().slice(0, 200)
  } catch {
    return ""
  }
}

async function imageBytesFrom(payload, { fetchImpl, timeoutMs }) {
  const item = payload?.data?.[0]
  if (item === undefined || item === null) {
    throw new BackendError("duck endpoint returned no image data", {
      status: 502,
      code: "duck_response",
    })
  }
  if (typeof item.b64_json === "string" && item.b64_json !== "") {
    return { bytes: Buffer.from(item.b64_json, "base64"), source: "b64_json" }
  }
  if (typeof item.url === "string" && item.url !== "") {
    if (item.url.startsWith("data:")) {
      const comma = item.url.indexOf(",")
      const base64 = comma === -1 ? "" : item.url.slice(comma + 1)
      return { bytes: Buffer.from(base64, "base64"), source: "url" }
    }
    let response
    try {
      response = await fetchImpl(item.url, {
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      if (error?.name === "TimeoutError" || error?.name === "AbortError") {
        throw new BackendError(
          `timed out fetching image URL after ${timeoutMs}ms`,
          { status: 504, code: "duck_timeout" },
        )
      }
      throw new BackendError(
        `could not fetch image URL: ${error instanceof Error ? error.message : String(error)}`,
        { status: 502, code: "duck_response" },
      )
    }
    if (!response.ok) {
      throw new BackendError(
        `image URL answered HTTP ${response.status}`,
        { status: 502, code: "duck_response" },
      )
    }
    return {
      bytes: Buffer.from(await response.arrayBuffer()),
      source: "url",
    }
  }
  throw new BackendError("duck endpoint returned no image data", {
    status: 502,
    code: "duck_response",
  })
}

async function callDuckImage({
  duckBaseUrl,
  apiKey,
  model,
  timeoutMs,
  fetchImpl,
  prompt,
  size,
}) {
  const url = `${duckBaseUrl}/images/generations`
  const headers = {
    "content-type": "application/json",
    "accept": "application/json",
  }
  if (apiKey) headers.authorization = `Bearer ${apiKey}`

  let response
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        prompt,
        model,
        n: 1,
        size,
        response_format: "b64_json",
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new BackendError(
        `duck endpoint timed out after ${timeoutMs}ms at ${url}`,
        { status: 504, code: "duck_timeout" },
      )
    }
    throw new BackendError(
      `duck endpoint unreachable at ${url}: ${error instanceof Error ? error.message : String(error)}`,
      { status: 502, code: "duck_unreachable" },
    )
  }

  if (!response.ok) {
    const retryAfter = response.headers?.get?.("retry-after")
    const detail = await errorDetail(response)
    const suffix = retryAfter ? `; retry after ${retryAfter}s` : ""
    throw new BackendError(
      `duck endpoint answered HTTP ${response.status}${detail ? `: ${detail}` : ""}${suffix}`,
      { status: 502, code: "duck_error" },
    )
  }

  let payload
  try {
    payload = await response.json()
  } catch {
    payload = undefined
  }
  const image = await imageBytesFrom(payload, { fetchImpl, timeoutMs })
  if (!isPng(image.bytes)) {
    throw new BackendError(
      `duck endpoint returned ${image.bytes.length} bytes that are not a PNG`,
      { status: 502, code: "duck_response" },
    )
  }
  return image
}

async function readJsonBody(req, limit = 1_000_000) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk
    size += buffer.length
    if (size > limit) {
      throw new BackendError("request body is too large", {
        status: 413,
        code: "body",
      })
    }
    chunks.push(buffer)
  }
  const text = Buffer.concat(chunks).toString("utf8")
  if (text.trim() === "") return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new BackendError("request body must be valid JSON", {
      status: 400,
      code: "body",
    })
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  })
  res.end(body)
}

export function createCalotypeBackend(options = {}) {
  const duckBaseUrl = normalizeBaseUrl(
    options.duckBaseUrl ?? process.env.DUCK_CLIENT_BASE_URL ?? DEFAULT_DUCK_BASE_URL,
  )
  const apiKey = (options.apiKey ?? process.env.DUCK_API_KEY)?.trim() || undefined
  const model = options.model ?? DEFAULT_MODEL
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const log = options.log ?? ((line) => process.stderr.write(`${line}\n`))

  const outputs = new Map()
  const history = new Map()
  const measurements = []
  let sequence = 0

  async function route(req, res) {
    const url = new URL(req.url ?? "/", "http://127.0.0.1")

    if (req.method === "GET" && url.pathname === "/system_stats") {
      sendJson(res, 200, {
        system: {
          comfyui_version: BACKEND_VERSION,
          python_version: process.version,
          os: process.platform,
        },
        devices: [],
      })
      return
    }
    if (req.method === "GET" && url.pathname === "/object_info") {
      sendJson(res, 200, {})
      return
    }
    if (req.method === "GET" && url.pathname === "/queue") {
      sendJson(res, 200, { queue_running: [], queue_pending: [] })
      return
    }
    if (req.method === "POST" && url.pathname === "/free") {
      sendJson(res, 200, {})
      return
    }
    if (req.method === "GET" && url.pathname.startsWith("/history/")) {
      const id = decodeURIComponent(url.pathname.slice("/history/".length))
      const entry = history.get(id)
      sendJson(res, 200, entry ? { [id]: entry } : {})
      return
    }
    if (req.method === "GET" && url.pathname === "/view") {
      const filename = url.searchParams.get("filename") ?? ""
      const output = [...outputs.values()].find(
        (item) => item.filename === filename,
      )
      if (output === undefined) {
        sendJson(res, 404, { error: "image not found" })
        return
      }
      res.writeHead(200, {
        "content-type": "image/png",
        "content-length": output.bytes.length,
      })
      res.end(output.bytes)
      return
    }
    if (req.method === "POST" && url.pathname === "/prompt") {
      const body = await readJsonBody(req)
      const { prompt, width, height } = extractImageRequest(body?.prompt)
      const requestedId =
        typeof body?.prompt_id === "string" && body.prompt_id !== ""
          ? body.prompt_id
          : ""
      const id = requestedId || randomUUID()
      const existing = history.get(id)
      if (existing !== undefined) {
        sendJson(res, 200, { prompt_id: id, number: sequence })
        return
      }

      const size = mapSize(width, height)
      const started = performance.now()
      const image = await callDuckImage({
        duckBaseUrl,
        apiKey,
        model,
        timeoutMs,
        fetchImpl,
        prompt,
        size,
      })
      const ms = Math.round(performance.now() - started)
      const filename = `duck-${id}.png`
      outputs.set(filename, { filename, bytes: image.bytes })
      history.set(id, {
        status: { status_str: "success", completed: true, messages: [] },
        outputs: {
          save: { images: [{ filename, subfolder: "", type: "output" }] },
        },
      })
      sequence += 1
      const measurement = {
        promptId: id,
        model,
        size,
        ms,
        bytes: image.bytes.length,
        source: image.source,
      }
      measurements.push(measurement)
      log(JSON.stringify({ event: "image", ...measurement }))
      sendJson(res, 200, { prompt_id: id, number: sequence })
      return
    }
    sendJson(res, 404, { error: "not found" })
  }

  const server = createServer((req, res) => {
    route(req, res).catch((error) => {
      if (res.headersSent) {
        res.end()
        return
      }
      const status = error instanceof BackendError ? error.status : 500
      const code = error instanceof BackendError ? error.code : "backend_error"
      const message = error instanceof Error ? error.message : String(error)
      sendJson(res, status, {
        error: { type: code, message },
        node_errors: {},
      })
    })
  })

  return {
    server,
    duckBaseUrl,
    model,
    outputs,
    history,
    measurements,
    async listen({
      port = DEFAULT_PORT,
      host = DEFAULT_HOST,
    } = {}) {
      if (!LOOPBACK.test(host)) {
        throw new BackendError(
          `host must be a loopback address (localhost, 127.0.0.0/8 or ::1), got ${JSON.stringify(host)}`,
          { status: 400, code: "config" },
        )
      }
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new BackendError(`port must be between 0 and 65535, got ${JSON.stringify(port)}`, {
          status: 400,
          code: "config",
        })
      }
      await new Promise((resolve, reject) => {
        const onError = (error) => {
          server.off("listening", onListening)
          reject(error)
        }
        const onListening = () => {
          server.off("error", onError)
          resolve()
        }
        server.once("error", onError)
        server.once("listening", onListening)
        server.listen(port, host)
      })
      const address = server.address()
      const actualPort =
        typeof address === "object" && address !== null ? address.port : port
      const formattedHost =
        host.includes(":") && !host.startsWith("[") ? `[${host}]` : host
      return {
        host,
        port: actualPort,
        url: `http://${formattedHost}:${actualPort}`,
      }
    },
    async close() {
      if (!server.listening) return
      await new Promise((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error)
          else resolve()
        })
        server.closeAllConnections?.()
      })
    },
  }
}

export async function startCalotypeBackend(options = {}) {
  const backend = createCalotypeBackend(options)
  const address = await backend.listen({
    port: options.port ?? DEFAULT_PORT,
    host: options.host ?? DEFAULT_HOST,
  })
  return { ...backend, ...address }
}

function parseArgs(argv) {
  const parsed = {
    port: DEFAULT_PORT,
    host: DEFAULT_HOST,
    duckBaseUrl: undefined,
    apiKey: undefined,
    model: undefined,
    timeoutMs: undefined,
    help: false,
  }
  const args = [...argv]
  while (args.length > 0) {
    const arg = args.shift()
    if (arg === "-h" || arg === "--help") {
      parsed.help = true
      continue
    }
    const take = () => {
      const value = args.shift()
      if (value === undefined || value === "") {
        throw new BackendError(`${arg} requires a value`, { status: 400 })
      }
      return value
    }
    switch (arg) {
      case "--port":
        parsed.port = Number(take())
        break
      case "--host":
        parsed.host = take()
        break
      case "--duck-url":
        parsed.duckBaseUrl = take()
        break
      case "--api-key":
        parsed.apiKey = take()
        break
      case "--model":
        parsed.model = take()
        break
      case "--timeout-ms":
        parsed.timeoutMs = Number(take())
        break
      default:
        throw new BackendError(`unknown option: ${arg}`, { status: 400 })
    }
  }
  return parsed
}

export async function main(argv, io = {}) {
  const writeOut = io.stdout ?? ((text) => process.stdout.write(text))
  const writeErr = io.stderr ?? ((text) => process.stderr.write(text))
  let parsed
  try {
    parsed = parseArgs(argv)
  } catch (error) {
    writeErr(`error: ${error.message}\n`)
    return 2
  }
  if (parsed.help) {
    writeOut(USAGE)
    return 0
  }
  try {
    const backend = await startCalotypeBackend({
      port: parsed.port,
      host: parsed.host,
      duckBaseUrl: parsed.duckBaseUrl,
      apiKey: parsed.apiKey,
      model: parsed.model,
      timeoutMs: parsed.timeoutMs,
      fetchImpl: io.fetchImpl,
    })
    writeOut(`calotype backend ${backend.url} -> ${backend.duckBaseUrl}\n`)
    return backend
  } catch (error) {
    writeErr(`error: ${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  }
}

const invokedPath = process.argv[1]
if (
  invokedPath
  && import.meta.url === pathToFileURL(path.resolve(invokedPath)).href
) {
  main(process.argv.slice(2)).then((result) => {
    if (typeof result === "number") process.exitCode = result
  })
}
