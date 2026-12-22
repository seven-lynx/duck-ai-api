#!/usr/bin/env node
// Read-only diagnostic for duck.ai's /status endpoint.
//
// It sends the same header set the client sends from `getStatus()` in
// src/services/status/service.ts (browser-like headers plus `cache-control:
// no-store` and `x-vqd-accept: 1`), then reports the HTTP status, whether the
// `x-vqd-4` and `x-vqd-hash-1` response headers are present, and the shape of
// the JSON response. Header names are printed, never header values, so cookies,
// VQD tokens and the base64 challenge script cannot leak to stdout or stderr.

import { realpathSync } from "node:fs"
import { fileURLToPath, pathToFileURL } from "node:url"

const DEFAULT_BASE_URL = "https://duck.ai/duckchat/v1"
const DEFAULT_TIMEOUT_MS = 15_000

const USAGE = [
  "probe-status  report duck.ai /status reachability and VQD header presence",
  "",
  "  node scripts/probe-status.mjs            human-readable report",
  "  node scripts/probe-status.mjs --json     machine-readable JSON",
  "  node scripts/probe-status.mjs --help     this text (no network request)",
  "",
  "options",
  "  --json             print one JSON object instead of lines",
  "  --base-url URL     upstream base URL (default " + DEFAULT_BASE_URL + ")",
  "  --timeout-ms N     request timeout in milliseconds (default 15000)",
  "  --help, -h         show this help and exit 0",
  "",
  "The request is read-only. The output never includes cookie values, header",
  "values other than content-type, or the x-vqd-4 / x-vqd-hash-1 tokens themselves.",
]

export const STATUS_HEADERS = {
  accept: "*/*",
  "accept-language": "en-US,en;q=0.5",
  "accept-encoding": "gzip, deflate, br, zstd",
  "cache-control": "no-store",
  connection: "keep-alive",
  dnt: "1",
  origin: "https://duckduckgo.com",
  priority: "u=1, i",
  referer: "https://duckduckgo.com/",
  "sec-ch-ua":
    '"Not:A-Brand";v="99", "Chromium";v="134", "Google Chrome";v="134"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"Windows"',
  "sec-fetch-dest": "empty",
  "sec-fetch-mode": "cors",
  "sec-fetch-site": "same-origin",
  "user-agent":
    "Mozilla/5.0 (Windows NT 10.0; rv:136.0) Gecko/20100101 Firefox/136.0",
  "x-vqd-accept": "1",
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
    baseUrl: process.env.DUCK_API_BASE_URL ?? DEFAULT_BASE_URL,
    timeoutMs: DEFAULT_TIMEOUT_MS,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--help" || arg === "-h") options.help = true
    else if (arg === "--json") options.json = true
    else if (arg === "--base-url") {
      const value = argv[++i]
      if (!value) return { error: "--base-url needs a value" }
      options.baseUrl = value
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
  return { options }
}

function headerNamesOf(headers) {
  const names = []
  headers.forEach((_value, name) => {
    names.push(name.toLowerCase())
  })
  return names.sort()
}

async function probe(options, fetchImpl) {
  const url = `${options.baseUrl}/status`
  const response = await fetchImpl(url, {
    method: "GET",
    headers: STATUS_HEADERS,
    signal: AbortSignal.timeout(options.timeoutMs),
  })

  const text = await response.text()
  let responseShape
  const contentType = response.headers.get("content-type")
  if ((contentType ?? "").toLowerCase().includes("json")) {
    try {
      responseShape = shapeOf(JSON.parse(text))
    } catch {
      responseShape = `invalid-json(text ${text.length} bytes)`
    }
  } else {
    responseShape = `non-json(text ${text.length} bytes)`
  }

  return {
    url,
    status: response.status,
    ok: response.ok,
    contentType: contentType ?? null,
    hasVqd4: response.headers.has("x-vqd-4"),
    hasVqdHash1: response.headers.has("x-vqd-hash-1"),
    headerNames: headerNamesOf(response.headers),
    responseShape,
  }
}

function printHuman(result, stdout) {
  stdout(`url          ${result.url}`)
  stdout(`status       ${result.status}`)
  stdout(`ok           ${result.ok}`)
  stdout(`content-type ${result.contentType ?? "(none)"}`)
  stdout(`x-vqd-4      ${result.hasVqd4 ? "present" : "missing"}`)
  stdout(`x-vqd-hash-1 ${result.hasVqdHash1 ? "present" : "missing"}`)
  stdout(`headers      ${result.headerNames.join(", ")}`)
  stdout(`shape        ${result.responseShape}`)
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
    stderr(`probe-status: ${parsed.error}`)
    return 2
  }
  if (parsed.options.help) {
    for (const line of USAGE) stdout(line)
    return 0
  }

  let result
  try {
    result = await probe(parsed.options, fetchImpl)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    if (parsed.options.json) {
      stdout(
        JSON.stringify(
          { url: `${parsed.options.baseUrl}/status`, error: reason },
          null,
          2,
        ),
      )
    } else {
      stderr(`probe-status: request failed: ${reason}`)
    }
    return 1
  }

  if (parsed.options.json) stdout(JSON.stringify(result, null, 2))
  else printHuman(result, stdout)
  return 0
}

function isEntry(file) {
  if (typeof file !== "string" || file === "") return false
  try {
    const here = pathToFileURL(realpathSync(fileURLToPath(import.meta.url))).href
    return pathToFileURL(realpathSync(file)).href === here
  } catch {
    return false
  }
}

if (isEntry(process.argv[1])) {
  process.exit(await main(process.argv.slice(2)))
}
