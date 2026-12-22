import { getConfig } from "~/config"
import {
  MAX_CONCURRENT_REQUESTS,
  MAX_QUEUED_REQUESTS,
  QUEUE_RETRY_AFTER_SECONDS,
  UPSTREAM_MAX_RETRIES,
  UPSTREAM_RETRY_DELAY_MS,
  UPSTREAM_TIMEOUT_MS,
} from "~/lib/constants"
import {
  SessionStore,
  requestWithSessionRefresh,
  type Session,
} from "~/lib/sessions"

const RETRYABLE_STATUSES = new Set([408, 500, 502, 503, 504])

export class UpstreamTimeoutError extends Error {
  readonly status = 504

  constructor(message = "Upstream request timed out") {
    super(message)
    this.name = "UpstreamTimeoutError"
  }
}

export class QueueOverflowError extends Error {
  readonly status = 429
  readonly retryAfter: number

  constructor(retryAfter: number = QUEUE_RETRY_AFTER_SECONDS) {
    super("Local upstream request queue is full")
    this.name = "QueueOverflowError"
    this.retryAfter = retryAfter
  }
}

export class UpstreamUnavailableError extends Error {
  readonly status = 503

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = "UpstreamUnavailableError"
  }
}

export interface UpstreamClientOptions {
  baseUrl?: string
  maxConcurrent?: number
  maxQueued?: number
  timeoutMs?: number
  retries?: number
  retryDelayMs?: number
  retryAfterSeconds?: number
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  sessionStore?: SessionStore
}

export interface SessionRequestOptions {
  sessionId: string
  init?: RequestInit | ((session: Session) => RequestInit)
  refresh: (session: Session) => Promise<string>
}

interface ResolvedUpstreamOptions {
  baseUrl: string
  maxConcurrent: number
  maxQueued: number
  timeoutMs: number
  retries: number
  retryDelayMs: number
  retryAfterSeconds: number
  fetchImpl: typeof fetch
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function assertIntegerOption(
  value: number,
  name: string,
  minimum: number,
): void {
  if (!Number.isInteger(value) || value < minimum) {
    throw new RangeError(
      `${name} must be an integer >= ${minimum}, got ${value}`,
    )
  }
}

function assertNumberOption(
  value: number,
  name: string,
  minimum: number,
): void {
  if (!Number.isFinite(value) || value < minimum) {
    throw new RangeError(`${name} must be a number >= ${minimum}, got ${value}`)
  }
}

function resolveOptions(
  options: UpstreamClientOptions,
): ResolvedUpstreamOptions {
  const maxConcurrent = options.maxConcurrent ?? MAX_CONCURRENT_REQUESTS
  const maxQueued = options.maxQueued ?? MAX_QUEUED_REQUESTS
  const timeoutMs = options.timeoutMs ?? UPSTREAM_TIMEOUT_MS
  const retries = options.retries ?? UPSTREAM_MAX_RETRIES
  const retryDelayMs = options.retryDelayMs ?? UPSTREAM_RETRY_DELAY_MS
  const retryAfterSeconds =
    options.retryAfterSeconds ?? QUEUE_RETRY_AFTER_SECONDS
  const baseUrl = (options.baseUrl ?? getConfig().baseUrl).replace(/\/+$/, "")
  const fetchImpl = options.fetchImpl ?? globalThis.fetch

  assertIntegerOption(maxConcurrent, "maxConcurrent", 1)
  assertIntegerOption(maxQueued, "maxQueued", 0)
  assertNumberOption(timeoutMs, "timeoutMs", 0.001)
  assertIntegerOption(retries, "retries", 0)
  assertNumberOption(retryDelayMs, "retryDelayMs", 0)
  assertNumberOption(retryAfterSeconds, "retryAfterSeconds", 0)

  return {
    baseUrl,
    maxConcurrent,
    maxQueued,
    timeoutMs,
    retries,
    retryDelayMs,
    retryAfterSeconds,
    fetchImpl,
  }
}

/**
 * Client for the upstream duck.ai HTTP API. Every attempt runs through a bounded
 * concurrency queue with its own timeout, and transient failures are retried with
 * exponential backoff.
 */
export class UpstreamClient {
  readonly sessions: SessionStore

  private readonly baseUrl: string
  private readonly maxConcurrent: number
  private readonly maxQueued: number
  private readonly timeoutMs: number
  private readonly retries: number
  private readonly retryDelayMs: number
  private readonly retryAfterSeconds: number
  private readonly fetchImpl: typeof fetch
  private readonly sleep: (ms: number) => Promise<void>

  private active = 0
  private readonly waiting: Array<() => void> = []

  constructor(options: UpstreamClientOptions = {}) {
    const resolved = resolveOptions(options)
    this.baseUrl = resolved.baseUrl
    this.maxConcurrent = resolved.maxConcurrent
    this.maxQueued = resolved.maxQueued
    this.timeoutMs = resolved.timeoutMs
    this.retries = resolved.retries
    this.retryDelayMs = resolved.retryDelayMs
    this.retryAfterSeconds = resolved.retryAfterSeconds
    this.fetchImpl = resolved.fetchImpl
    this.sleep = options.sleep ?? defaultSleep
    this.sessions = options.sessionStore ?? new SessionStore()
  }

  get activeRequests(): number {
    return this.active
  }

  get queueDepth(): number {
    return this.waiting.length
  }

  get maxRequests(): number {
    return this.maxConcurrent
  }

  request(path: string, init: RequestInit = {}): Promise<Response> {
    return this.requestWithRetries(this.resolveUrl(path), init)
  }

  async requestWithSession(
    path: string,
    options: SessionRequestOptions,
  ): Promise<{ response: Response; session: Session; refreshed: boolean }> {
    const initFor = (session: Session): RequestInit =>
      typeof options.init === "function" ?
        options.init(session)
      : (options.init ?? {})
    const { result, session, refreshed } = await requestWithSessionRefresh(
      {
        store: this.sessions,
        sessionId: options.sessionId,
        refresh: options.refresh,
      },
      (session) => this.request(path, initFor(session)),
    )
    return { response: result, session, refreshed }
  }

  private resolveUrl(path: string): string {
    if (/^https?:\/\//i.test(path)) return path
    return `${this.baseUrl}/${path.replace(/^\/+/, "")}`
  }

  private async requestWithRetries(
    url: string,
    init: RequestInit,
  ): Promise<Response> {
    let lastError: unknown

    for (let attempt = 0; attempt <= this.retries; attempt++) {
      try {
        const response = await this.withSlot(() =>
          this.fetchWithTimeout(url, init),
        )

        if (this.shouldRetryStatus(response, attempt)) {
          await this.discard(response)
          await this.sleep(this.delayFor(attempt))
          continue
        }

        return response
      } catch (error) {
        if (error instanceof QueueOverflowError) throw error
        if (init.signal?.aborted === true) throw error

        lastError = error
        if (attempt >= this.retries) break
        await this.sleep(this.delayFor(attempt))
      }
    }

    throw this.exhaustedError(lastError)
  }

  private shouldRetryStatus(response: Response, attempt: number): boolean {
    return RETRYABLE_STATUSES.has(response.status) && attempt < this.retries
  }

  private exhaustedError(lastError: unknown): Error {
    if (lastError instanceof UpstreamTimeoutError) return lastError
    if (lastError instanceof Error) {
      return new UpstreamUnavailableError(
        `Upstream request failed: ${lastError.message}`,
        { cause: lastError },
      )
    }
    return new UpstreamUnavailableError("Upstream request failed", {
      cause: lastError,
    })
  }

  private async discard(response: Response): Promise<void> {
    try {
      await response.body?.cancel()
    } catch {
      // The response is only being dropped; a body that cannot be cancelled is
      // already unusable for a retry.
    }
  }

  private delayFor(attempt: number): number {
    return this.retryDelayMs * 2 ** attempt
  }

  private async withSlot<T>(operation: () => Promise<T>): Promise<T> {
    await this.acquire()
    try {
      return await operation()
    } finally {
      this.release()
    }
  }

  private acquire(): Promise<void> {
    if (this.active < this.maxConcurrent) {
      this.active++
      return Promise.resolve()
    }
    if (this.waiting.length >= this.maxQueued) {
      return Promise.reject(new QueueOverflowError(this.retryAfterSeconds))
    }
    return new Promise((resolve) => {
      this.waiting.push(resolve)
    })
  }

  private release(): void {
    const next = this.waiting.shift()
    if (next === undefined) {
      this.active--
    } else {
      next()
    }
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
  ): Promise<Response> {
    const controller = new AbortController()
    const external = init.signal ?? undefined
    const onAbort = () => {
      controller.abort(external?.reason)
    }
    if (external !== undefined) {
      if (external.aborted) controller.abort(external.reason)
      else external.addEventListener("abort", onAbort, { once: true })
    }

    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new UpstreamTimeoutError())
        controller.abort()
      }, this.timeoutMs)
    })

    try {
      return await Promise.race([
        this.fetchImpl(url, { ...init, signal: controller.signal }),
        timeout,
      ])
    } finally {
      clearTimeout(timer)
      external?.removeEventListener("abort", onAbort)
    }
  }
}
