import type { Context, MiddlewareHandler } from "hono"

import consola from "consola"

export interface RequestLogEntry {
  requestId: string
  method: string
  path: string
  status: number
  durationMs: number
  model?: string
}

const MODEL_PATHS = new Set([
  "/chat/completions",
  "/v1/chat/completions",
  "/images/generations",
  "/v1/images/generations",
])

const MAX_LOG_VALUE = 120

function clean(value: string, max = MAX_LOG_VALUE): string {
  // Keep one entry on one line and bound what a client can put in the log.
  let plain = ""
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    plain += code < 32 || code === 127 ? " " : char
  }
  plain = plain.trim()
  return plain.length > max ? `${plain.slice(0, max)}...` : plain
}

/**
 * Keeps the path and query keys for debugging, but replaces every query value.
 * Tokens and other secrets in a URL never reach the log.
 */
export function redactPath(input: string): string {
  const withoutOrigin = input.replace(/^https?:\/\/[^/]+/i, "")
  const question = withoutOrigin.indexOf("?")
  if (question === -1) return clean(withoutOrigin, 240)

  const pathname = withoutOrigin.slice(0, question)
  const query = withoutOrigin.slice(question + 1)
  if (query === "") return clean(pathname, 240)

  const keys = query
    .split("&")
    .map((pair) => pair.split("=")[0].trim())
    .filter((key) => key !== "")
    .map((key) => `${clean(key, 40)}=[redacted]`)
  if (keys.length === 0) return clean(pathname, 240)
  return clean(`${pathname}?${keys.join("&")}`, 300)
}

export function formatRequestLog(entry: RequestLogEntry): string {
  const parts = [
    `request_id=${clean(entry.requestId, 80)}`,
    `method=${clean(entry.method, 16)}`,
    `path=${redactPath(entry.path)}`,
    `status=${entry.status}`,
    `duration_ms=${entry.durationMs}`,
  ]
  if (entry.model !== undefined && entry.model.trim() !== "") {
    parts.push(`model=${clean(entry.model, 80)}`)
  }
  return parts.join(" ")
}

async function readModel(c: Context): Promise<string | undefined> {
  if (c.req.method !== "POST" || !MODEL_PATHS.has(c.req.path)) {
    return undefined
  }
  try {
    const text = await c.req.raw.clone().text()
    if (text.length > 65_536) return undefined
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== "object" || parsed === null) return undefined
    const model = (parsed as Record<string, unknown>).model
    if (typeof model !== "string" || model.trim() === "") return undefined
    return model.trim()
  } catch {
    return undefined
  }
}

/**
 * One redacted line per request: request id, method, path with query values
 * replaced, status, duration and the requested model. Request bodies, prompts,
 * image data and authorization headers are never logged.
 */
export function requestLogger(): MiddlewareHandler {
  return async (c, next) => {
    const started = performance.now()
    const suppliedId = c.req.header("x-request-id")?.trim()
    const requestId =
      suppliedId !== undefined && suppliedId !== "" ?
        clean(suppliedId, 80)
      : globalThis.crypto.randomUUID()
    const model = await readModel(c)
    let status = 500

    try {
      await next()
      status = c.res.status
    } finally {
      c.res.headers.set("x-request-id", requestId)
      const durationMs = Math.max(0, Math.round(performance.now() - started))
      consola.info(
        formatRequestLog({
          requestId,
          method: c.req.method,
          path: c.req.url,
          status,
          durationMs,
          model,
        }),
      )
    }
  }
}
