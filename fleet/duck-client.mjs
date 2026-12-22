#!/usr/bin/env node
import path from "node:path"
import process from "node:process"
import { pathToFileURL } from "node:url"

export const DEFAULT_BASE_URL = "http://127.0.0.1:4141/v1"
export const DEFAULT_MODEL = "gpt-4o-mini"
export const DEFAULT_TIMEOUT_MS = 60_000

export const USAGE = `usage: node fleet/duck-client.mjs <prompt> [options]

One-shot chat against the local Duck AI endpoint (OpenAI-compatible).

options:
  --model <name>       model id or alias (default: ${DEFAULT_MODEL})
  --system <text>      optional system prompt
  --base-url <url>     API base URL (default: ${DEFAULT_BASE_URL})
  --api-key <key>      bearer token (default: DUCK_API_KEY)
  --timeout-ms <ms>    request timeout in milliseconds (default: ${DEFAULT_TIMEOUT_MS})
  --json               print the full chat completion JSON instead of the reply
  -h, --help           show this help

environment:
  DUCK_CLIENT_BASE_URL  overrides the default base URL
  DUCK_CLIENT_MODEL     overrides the default model
  DUCK_API_KEY          bearer token for a server started with an API key

Pass "-" as the prompt to read it from stdin.
`

export class DuckClientError extends Error {
  constructor(message, options = {}) {
    super(message)
    this.name = "DuckClientError"
    this.status = options.status
    this.retryAfter = options.retryAfter
  }
}

function normalizeBaseUrl(value) {
  const trimmed = value.trim().replace(/\/+$/, "")
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new DuckClientError(
      `base URL must start with http:// or https://, got ${JSON.stringify(value)}`,
    )
  }
  return trimmed
}

export function resolveOptions(explicit = {}, env = process.env) {
  const baseUrl = normalizeBaseUrl(
    explicit.baseUrl ?? env.DUCK_CLIENT_BASE_URL ?? DEFAULT_BASE_URL,
  )
  const model = (explicit.model ?? env.DUCK_CLIENT_MODEL ?? DEFAULT_MODEL).trim()
  if (model === "") throw new DuckClientError("model must be a non-empty string")

  const apiKey = (explicit.apiKey ?? env.DUCK_API_KEY)?.trim() || undefined
  const timeoutMs = explicit.timeoutMs ?? DEFAULT_TIMEOUT_MS
  if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new DuckClientError("timeout must be a positive number of milliseconds")
  }

  return { baseUrl, model, apiKey, timeoutMs }
}

export function parseArgs(argv) {
  const parsed = {
    prompt: undefined,
    model: undefined,
    system: undefined,
    baseUrl: undefined,
    apiKey: undefined,
    timeoutMs: undefined,
    json: false,
    help: false,
  }
  const args = [...argv]
  const positional = []

  while (args.length > 0) {
    const arg = args.shift()
    if (arg === "--") {
      positional.push(...args)
      break
    }
    if (arg === "-h" || arg === "--help") {
      parsed.help = true
      continue
    }
    if (arg === "--json") {
      parsed.json = true
      continue
    }
    if (arg.startsWith("--")) {
      const equals = arg.indexOf("=")
      const flag = equals === -1 ? arg : arg.slice(0, equals)
      const inline = equals === -1 ? undefined : arg.slice(equals + 1)
      const takeValue = () => {
        const value = inline ?? args.shift()
        if (value === undefined || value === "") {
          throw new DuckClientError(`${flag} requires a value`)
        }
        return value
      }
      switch (flag) {
        case "--model":
          parsed.model = takeValue()
          break
        case "--system":
          parsed.system = takeValue()
          break
        case "--base-url":
          parsed.baseUrl = takeValue()
          break
        case "--api-key":
          parsed.apiKey = takeValue()
          break
        case "--timeout-ms":
          parsed.timeoutMs = Number(takeValue())
          break
        default:
          throw new DuckClientError(`unknown option: ${flag}`)
      }
      continue
    }
    positional.push(arg)
  }

  if (positional.length > 1) {
    throw new DuckClientError(`unexpected argument: ${positional[1]}`)
  }
  if (positional.length === 1) parsed.prompt = positional[0]
  return parsed
}

async function readErrorDetail(response) {
  try {
    const text = await response.text()
    if (!text) return ""
    let body
    try {
      body = JSON.parse(text)
    } catch {
      body = undefined
    }
    const message = body?.error?.message ?? body?.message
    if (typeof message === "string" && message.trim() !== "") {
      return message.trim()
    }
    return text.trim().slice(0, 200)
  } catch {
    return ""
  }
}

export async function chatCompletion(prompt, options = {}) {
  if (typeof prompt !== "string" || prompt.trim() === "") {
    throw new DuckClientError("prompt must be a non-empty string")
  }
  const resolved = resolveOptions(options, options.env ?? process.env)
  const messages = []
  if (typeof options.system === "string" && options.system.trim() !== "") {
    messages.push({ role: "system", content: options.system })
  }
  messages.push({ role: "user", content: prompt })

  const headers = {
    "content-type": "application/json",
    "accept": "application/json",
  }
  if (resolved.apiKey) headers.authorization = `Bearer ${resolved.apiKey}`

  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  if (typeof fetchImpl !== "function") {
    throw new DuckClientError(
      "no fetch implementation available (Node 22 or newer is required)",
    )
  }
  const signal = options.signal ?? AbortSignal.timeout(resolved.timeoutMs)

  let response
  try {
    response = await fetchImpl(`${resolved.baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: resolved.model,
        messages,
        stream: false,
      }),
      signal,
    })
  } catch (error) {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new DuckClientError(
        `Duck request timed out after ${resolved.timeoutMs}ms`,
      )
    }
    const reason = error instanceof Error ? error.message : String(error)
    throw new DuckClientError(`could not reach ${resolved.baseUrl}: ${reason}`)
  }

  if (!response.ok) {
    const retryAfter = response.headers?.get?.("retry-after") ?? undefined
    const detail = await readErrorDetail(response)
    const suffix = retryAfter ? `; retry after ${retryAfter}s` : ""
    throw new DuckClientError(
      `Duck request failed with HTTP ${response.status}${detail ? `: ${detail}` : ""}${suffix}`,
      { status: response.status, retryAfter },
    )
  }

  let payload
  try {
    payload = await response.json()
  } catch {
    payload = undefined
  }
  if (payload === undefined || typeof payload !== "object" || payload === null) {
    throw new DuckClientError("Duck endpoint returned a non-JSON response")
  }
  return payload
}

export function extractContent(completion) {
  const content = completion?.choices?.[0]?.message?.content
  if (typeof content !== "string") {
    throw new DuckClientError(
      "completion response did not contain choices[0].message.content",
    )
  }
  return content
}

export async function chat(prompt, options = {}) {
  const completion = await chatCompletion(prompt, options)
  return extractContent(completion)
}

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"))
  }
  return chunks.join("")
}

export async function main(argv, io = {}) {
  const env = io.env ?? process.env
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
  if (parsed.prompt === undefined) {
    writeErr("error: prompt is required (pass text, - for stdin, or --help)\n")
    return 2
  }

  try {
    if (parsed.prompt === "-") {
      parsed.prompt = await (io.readStdin ?? readStdin)()
    }
    const completion = await chatCompletion(parsed.prompt, {
      model: parsed.model,
      system: parsed.system,
      baseUrl: parsed.baseUrl,
      apiKey: parsed.apiKey,
      timeoutMs: parsed.timeoutMs,
      env,
      fetchImpl: io.fetchImpl,
      signal: io.signal,
    })
    if (parsed.json) {
      writeOut(`${JSON.stringify(completion, null, 2)}\n`)
    } else {
      writeOut(`${extractContent(completion)}\n`)
    }
    return 0
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    writeErr(`error: ${message}\n`)
    return 1
  }
}

const invokedPath = process.argv[1]
if (
  invokedPath
  && import.meta.url === pathToFileURL(path.resolve(invokedPath)).href
) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code
  })
}
