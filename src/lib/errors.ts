import type { Context } from "hono"
import type { ContentfulStatusCode } from "hono/utils/http-status"

import consola from "consola"

import { QUEUE_RETRY_AFTER_SECONDS } from "./constants"

export interface ApiErrorOptions {
  cause?: unknown
  code?: string
  retryAfterSeconds?: number
  type?: string
}

/**
 * Base class for every error that has an intentional OpenAI-shaped HTTP response.
 * Anything that is not an ApiError is reported as a 500 unknown_error without leaking
 * its details to the client.
 */
export class ApiError extends Error {
  readonly status: number
  readonly type: string
  readonly code: string | undefined
  readonly retryAfterSeconds: number | undefined

  constructor(status: number, message: string, options: ApiErrorOptions = {}) {
    super(
      message,
      options.cause === undefined ? undefined : { cause: options.cause },
    )
    this.name = "ApiError"
    this.status = status
    this.type = options.type ?? "server_error"
    this.code = options.code
    this.retryAfterSeconds = options.retryAfterSeconds
  }
}

export class InvalidRequestError extends ApiError {
  constructor(message: string, options: ApiErrorOptions = {}) {
    super(400, message, { ...options, type: "invalid_request_error" })
    this.name = "InvalidRequestError"
  }
}

export class UnauthorizedError extends ApiError {
  constructor(message = "Invalid or missing bearer token") {
    super(401, message, {
      type: "authentication_error",
      code: "invalid_api_key",
    })
    this.name = "UnauthorizedError"
  }
}

export class UpstreamTimeoutError extends ApiError {
  constructor(
    message = "Upstream request timed out",
    options: ApiErrorOptions = {},
  ) {
    super(504, message, { ...options, type: "upstream_timeout" })
    this.name = "UpstreamTimeoutError"
  }
}

export class QueueOverflowError extends ApiError {
  readonly retryAfter: number

  constructor(retryAfter: number = QUEUE_RETRY_AFTER_SECONDS) {
    super(429, "Local upstream request queue is full", {
      type: "rate_limit_error",
      code: "queue_overflow",
      retryAfterSeconds: retryAfter,
    })
    this.name = "QueueOverflowError"
    this.retryAfter = retryAfter
  }
}

export class UpstreamRateLimitError extends ApiError {
  readonly retryAfter: number

  constructor(
    retryAfter: number = QUEUE_RETRY_AFTER_SECONDS,
    message = "Upstream rate limit exceeded",
  ) {
    super(429, message, {
      type: "rate_limit_error",
      code: "upstream_rate_limit",
      retryAfterSeconds: retryAfter,
    })
    this.name = "UpstreamRateLimitError"
    this.retryAfter = retryAfter
  }
}

export class UpstreamUnavailableError extends ApiError {
  constructor(message: string, options: ApiErrorOptions = {}) {
    super(503, message, { ...options, type: "upstream_unavailable" })
    this.name = "UpstreamUnavailableError"
  }
}

export class UpstreamResponseError extends ApiError {
  constructor(message: string, options: ApiErrorOptions = {}) {
    super(502, message, { ...options, type: "upstream_error" })
    this.name = "UpstreamResponseError"
  }
}

export class SessionTokenRejectedError extends UpstreamResponseError {
  constructor(message: string) {
    super(message)
    this.name = "SessionTokenRejectedError"
  }
}

export function parseRetryAfter(
  value: string | null | undefined,
): number | undefined {
  if (value === null || value === undefined) return undefined
  const trimmed = value.trim()
  if (trimmed === "") return undefined
  if (/^\d+$/.test(trimmed)) return Number(trimmed)

  const date = Date.parse(trimmed)
  if (Number.isNaN(date)) return undefined
  const seconds = Math.ceil((date - Date.now()) / 1000)
  return Math.max(0, seconds)
}

/** Maps a non-2xx upstream response to the typed error the local API reports. */
export function errorFromUpstreamResponse(
  response: Response,
  context = "Upstream request",
): ApiError {
  const status = response.status

  if (status === 429) {
    const retryAfter =
      parseRetryAfter(response.headers.get("retry-after"))
      ?? QUEUE_RETRY_AFTER_SECONDS
    return new UpstreamRateLimitError(
      retryAfter,
      `${context} was rate limited (HTTP 429)`,
    )
  }
  if (status === 418) {
    return new SessionTokenRejectedError(
      `${context} rejected the session token (HTTP 418)`,
    )
  }
  if (status === 408 || status >= 500) {
    return new UpstreamUnavailableError(`${context} failed with HTTP ${status}`)
  }
  if (status === 400 || status === 404 || status === 422) {
    return new InvalidRequestError(
      `${context} rejected the request (HTTP ${status})`,
    )
  }
  return new UpstreamResponseError(`${context} returned HTTP ${status}`)
}

/** Every error as an ApiError, so callers that only render a response need one shape. */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error
  return new ApiError(500, "An unknown error occurred", {
    type: "unknown_error",
    cause: error,
  })
}

export function errorResponse(c: Context, error: unknown): Response {
  const apiError = toApiError(error)

  if (!(error instanceof ApiError)) {
    consola.error("Unexpected error:", error)
  } else {
    consola.error(`${apiError.name}: ${apiError.message}`)
  }

  if (apiError.retryAfterSeconds !== undefined) {
    c.header(
      "Retry-After",
      String(Math.max(0, Math.ceil(apiError.retryAfterSeconds))),
    )
  }

  return c.json(
    {
      error: {
        message: apiError.message,
        type: apiError.type,
        ...(apiError.code === undefined ? {} : { code: apiError.code }),
      },
    },
    apiError.status as ContentfulStatusCode,
  )
}
