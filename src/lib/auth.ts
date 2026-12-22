import type { MiddlewareHandler } from "hono"

import { createHash, timingSafeEqual } from "node:crypto"

import { getConfig } from "~/config"
import { UnauthorizedError, errorResponse } from "~/lib/errors"

const PUBLIC_PATHS = new Set(["/", "/health"])

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest()
}

export function extractBearerToken(
  header: string | undefined,
): string | undefined {
  if (header === undefined) return undefined
  const trimmed = header.trim()
  const space = trimmed.search(/\s/)
  if (space === -1) return undefined
  if (trimmed.slice(0, space).toLowerCase() !== "bearer") return undefined
  const token = trimmed.slice(space).trim()
  return token === "" ? undefined : token
}

export function bearerMatches(
  header: string | undefined,
  expected: string,
): boolean {
  const token = extractBearerToken(header)
  if (token === undefined) return false
  return timingSafeEqual(digest(token), digest(expected))
}

export function isPublicPath(path: string): boolean {
  return PUBLIC_PATHS.has(path)
}

/**
 * Requires `Authorization: Bearer <apiKey>` on every route except the liveness
 * endpoints when `apiKey` is configured. With no `apiKey`, every route stays open.
 */
export function bearerAuth(): MiddlewareHandler {
  return async (c, next) => {
    const apiKey = getConfig().apiKey
    if (
      apiKey === undefined
      || apiKey === ""
      || c.req.method === "OPTIONS"
      || isPublicPath(c.req.path)
    ) {
      await next()
      return
    }

    if (!bearerMatches(c.req.header("authorization"), apiKey)) {
      c.header("WWW-Authenticate", "Bearer")
      return errorResponse(c, new UnauthorizedError())
    }
    await next()
  }
}
