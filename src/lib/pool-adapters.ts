import type { ParsedImage } from "./images"
import type { ResolvedPoolProvider } from "./pool-providers"

import {
  InvalidRequestError,
  UpstreamResponseError,
  parseRetryAfter,
} from "./errors"

export const DEFAULT_COOLDOWN_SECONDS = 30
export const DEFAULT_RATE_LIMIT_COOLDOWN_SECONDS = 60
export const POLLINATIONS_BASE_URL = "https://image.pollinations.ai"
export const CLOUDFLARE_API_BASE_URL = "https://api.cloudflare.com/client/v4"

const CLOUDFLARE_MODEL_IDS: Record<string, string> = {
  "flux-1-schnell": "@cf/black-forest-labs/flux-1-schnell",
  "stable-diffusion-xl-base-1.0":
    "@cf/stabilityai/stable-diffusion-xl-base-1.0",
}

export type FailureKind = "rate_limit" | "quota" | "unavailable" | "network"

export class ProviderAttemptError extends Error {
  constructor(
    readonly kind: FailureKind,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message)
    this.name = "ProviderAttemptError"
  }
}

export interface AttemptContext {
  prompt: string
  size: { width: number; height: number }
  signal?: AbortSignal
  fetchImpl: typeof fetch
}

export interface ImageAttempt {
  provider: ResolvedPoolProvider
  model: string
  credentials: Record<string, string>
  context: AttemptContext
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ?
      value.trim()
    : undefined
}

function base64Image(raw: string, fallbackMime = "image/png"): ParsedImage {
  const trimmed = raw.trim()
  if (trimmed.startsWith("data:")) {
    const comma = trimmed.indexOf(",")
    if (comma > 0) {
      const header = trimmed.slice("data:".length, comma)
      const mime = header.split(";")[0] ?? fallbackMime
      const base64 = trimmed.slice(comma + 1)
      return { kind: "base64", mimeType: mime, base64, dataUri: trimmed }
    }
  }
  return {
    kind: "base64",
    mimeType: fallbackMime,
    base64: trimmed,
    dataUri: `data:${fallbackMime};base64,${trimmed}`,
  }
}

function imageFromResult(
  result: Record<string, unknown>,
): ParsedImage | undefined {
  const base64 =
    stringValue(result.image)
    ?? stringValue(result.b64_json)
    ?? stringValue(result.base64)
  if (base64 !== undefined) return base64Image(base64)
  const url = stringValue(result.url)
  if (url !== undefined) return { kind: "url", url }
  return undefined
}

function itemImage(item: string): ParsedImage {
  return item.startsWith("http://") || item.startsWith("https://") ?
      { kind: "url", url: item }
    : base64Image(item)
}

function imageFromJson(payload: unknown): ParsedImage | undefined {
  if (!isRecord(payload)) return undefined
  const result = isRecord(payload.result) ? payload.result : payload
  const direct = imageFromResult(result)
  if (direct !== undefined) return direct
  const data = payload.data
  if (Array.isArray(data) && data.length > 0 && isRecord(data[0])) {
    const item = stringValue(data[0].b64_json) ?? stringValue(data[0].url)
    if (item !== undefined) return itemImage(item)
  }
  return undefined
}

async function parseImageResponse(
  response: Response,
  provider: string,
): Promise<ParsedImage> {
  const contentType = (response.headers.get("content-type") ?? "").toLowerCase()
  if (contentType.includes("application/json")) {
    let payload: unknown
    try {
      payload = await response.json()
    } catch (error) {
      throw new UpstreamResponseError(`${provider} returned invalid JSON`, {
        cause: error,
      })
    }
    const image = imageFromJson(payload)
    if (image === undefined) {
      throw new UpstreamResponseError(
        `${provider} response did not contain an image`,
      )
    }
    return image
  }
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.length === 0) {
    throw new UpstreamResponseError(`${provider} returned an empty image`)
  }
  const mime =
    contentType.startsWith("image/") ?
      (contentType.split(";")[0] ?? "image/png")
    : "image/png"
  const base64 = Buffer.from(bytes).toString("base64")
  return {
    kind: "base64",
    mimeType: mime,
    base64,
    dataUri: `data:${mime};base64,${base64}`,
  }
}

const UNAVAILABLE_STATUSES = new Set([502, 503, 504])
const INVALID_REQUEST_STATUSES = new Set([400, 404, 422])

async function responseFailure(
  response: Response,
  provider: string,
): Promise<Error> {
  const status = response.status
  await response.body?.cancel().catch(() => undefined)
  if (status === 429) {
    const retryAfter =
      parseRetryAfter(response.headers.get("retry-after"))
      ?? DEFAULT_RATE_LIMIT_COOLDOWN_SECONDS
    return new ProviderAttemptError(
      "rate_limit",
      `${provider} was rate limited (HTTP 429)`,
      retryAfter,
    )
  }
  if (status === 402) {
    return new ProviderAttemptError(
      "quota",
      `${provider} quota exhausted (HTTP 402)`,
    )
  }
  if (UNAVAILABLE_STATUSES.has(status)) {
    return new ProviderAttemptError(
      "unavailable",
      `${provider} unavailable (HTTP ${status})`,
    )
  }
  if (status === 401 || status === 403) {
    return new ProviderAttemptError(
      "unavailable",
      `${provider} rejected credentials (HTTP ${status})`,
    )
  }
  if (INVALID_REQUEST_STATUSES.has(status)) {
    return new InvalidRequestError(
      `${provider} rejected the request (HTTP ${status})`,
    )
  }
  return new ProviderAttemptError(
    "unavailable",
    `${provider} returned HTTP ${status}`,
  )
}

interface FetchRequest {
  url: string | URL
  init: RequestInit
}

async function fetchOrFail(
  fetchImpl: typeof fetch,
  provider: string,
  request: FetchRequest,
): Promise<Response> {
  try {
    return await fetchImpl(request.url, request.init)
  } catch (error) {
    if (request.init.signal?.aborted === true) throw error
    const reason = error instanceof Error ? error.message : String(error)
    throw new ProviderAttemptError(
      "network",
      `${provider} network error: ${reason}`,
    )
  }
}

async function requestPollinations(
  attempt: ImageAttempt,
): Promise<ParsedImage> {
  const { provider, model, context } = attempt
  const width = Math.min(context.size.width, 768)
  const height = Math.min(context.size.height, 768)
  const url = new URL(
    `/prompt/${encodeURIComponent(context.prompt)}`,
    POLLINATIONS_BASE_URL,
  )
  url.searchParams.set("model", model)
  url.searchParams.set("width", String(width))
  url.searchParams.set("height", String(height))
  url.searchParams.set("nologo", "true")
  const response = await fetchOrFail(context.fetchImpl, provider.id, {
    url,
    init: {
      method: "GET",
      signal: context.signal,
    },
  })
  if (!response.ok) throw await responseFailure(response, provider.id)
  return await parseImageResponse(response, provider.id)
}

async function requestCloudflare(attempt: ImageAttempt): Promise<ParsedImage> {
  const { provider, model, credentials, context } = attempt
  const accountId = credentials.CLOUDFLARE_ACCOUNT_ID
  const apiModel = CLOUDFLARE_MODEL_IDS[model] ?? model
  const url = `${CLOUDFLARE_API_BASE_URL}/accounts/${encodeURIComponent(accountId)}/ai/run/${apiModel}`
  const response = await fetchOrFail(context.fetchImpl, provider.id, {
    url,
    init: {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${credentials.CLOUDFLARE_API_TOKEN}`,
      },
      body: JSON.stringify({ prompt: context.prompt }),
      signal: context.signal,
    },
  })
  if (!response.ok) throw await responseFailure(response, provider.id)
  return await parseImageResponse(response, provider.id)
}

export async function attemptProvider(
  attempt: ImageAttempt,
): Promise<ParsedImage> {
  if (attempt.provider.id === "pollinations") {
    return await requestPollinations(attempt)
  }
  if (attempt.provider.id === "cloudflare") {
    return await requestCloudflare(attempt)
  }
  throw new InvalidRequestError(
    `Pool provider ${attempt.provider.id} has no image adapter`,
  )
}
