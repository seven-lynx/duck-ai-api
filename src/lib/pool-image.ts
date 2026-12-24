import { getConfig } from "../config"
import {
  InvalidRequestError,
  UpstreamRateLimitError,
  UpstreamUnavailableError,
  type ApiError,
} from "./errors"
import {
  imageToOpenAI,
  type ImageResponseFormat,
  type OpenAIImage,
  type ParsedImage,
} from "./images"
import {
  attemptProvider,
  DEFAULT_COOLDOWN_SECONDS,
  DEFAULT_RATE_LIMIT_COOLDOWN_SECONDS,
  ProviderAttemptError,
  type AttemptContext,
} from "./pool-adapters"
import {
  findPoolProviderDefinition,
  loadPoolProviders,
  readProviderCredentials,
  type PoolConfig,
  type ResolvedPoolProvider,
} from "./pool-providers"
import {
  coolingRemainingSeconds,
  markFailure,
  nowMs,
  providerStatus,
} from "./pool-state"

export { resetPoolState, setPoolClock } from "./pool-state"

export const POOL_IMAGE_MODEL = "pool/image"

export interface PoolImageInput {
  prompt: string
  model: string
  size?: string
  responseFormat?: ImageResponseFormat
  signal?: AbortSignal
  env?: Record<string, string | undefined>
  policy?: PoolConfig
  fetchImpl?: typeof fetch
}

export interface PoolImageResult {
  image: OpenAIImage
  provider: string
  model: string
  failoverFrom: Array<string>
  commercial: boolean
  watermark: boolean
}

export type PoolImageSpec =
  | { kind: "pool" }
  | { kind: "pinned"; providerId: string; model: string }

/**
 * `pool/image` selects the best ready provider; `<provider>/<model>` pins one
 * known pool provider. Other model names are not pool models and return undefined.
 */
export function parsePoolImageModel(model: string): PoolImageSpec | undefined {
  const trimmed = model.trim()
  if (trimmed === POOL_IMAGE_MODEL) return { kind: "pool" }
  const slash = trimmed.indexOf("/")
  if (slash <= 0 || slash === trimmed.length - 1) return undefined
  const providerId = trimmed.slice(0, slash)
  if (findPoolProviderDefinition(providerId) === undefined) return undefined
  return { kind: "pinned", providerId, model: trimmed.slice(slash + 1) }
}

function parseSize(size: string | undefined): {
  width: number
  height: number
} {
  if (size === undefined || size === "auto") {
    return { width: 1024, height: 1024 }
  }
  const match = /^(\d+)x(\d+)$/.exec(size)
  if (match === null) {
    throw new InvalidRequestError(
      `size must be one of the allowed sizes, got ${size}`,
    )
  }
  return { width: Number(match[1]), height: Number(match[2]) }
}

function errorForFailure(failure: ProviderAttemptError): ApiError {
  if (failure.kind === "rate_limit") {
    return new UpstreamRateLimitError(
      failure.retryAfterSeconds ?? DEFAULT_RATE_LIMIT_COOLDOWN_SECONDS,
      failure.message,
    )
  }
  if (failure.kind === "quota") {
    return new UpstreamUnavailableError(failure.message, {
      code: "quota_exhausted",
    })
  }
  return new UpstreamUnavailableError(failure.message)
}

interface SuccessInput {
  provider: ResolvedPoolProvider
  model: string
  parsed: ParsedImage
  responseFormat: ImageResponseFormat | undefined
  failoverFrom: Array<string>
}

function successResult(input: SuccessInput): PoolImageResult {
  return {
    image: imageToOpenAI(input.parsed, input.responseFormat),
    provider: input.provider.id,
    model: `${input.provider.id}/${input.model}`,
    failoverFrom: input.failoverFrom,
    commercial: input.provider.commercial,
    watermark: input.provider.watermark,
  }
}

function missingEnv(
  provider: ResolvedPoolProvider,
  env: Record<string, string | undefined>,
): Array<string> {
  return provider.credentialEnv.filter((name) => {
    const value = env[name]
    return value === undefined || value.trim() === ""
  })
}

function resolvePinnedProvider(
  spec: Extract<PoolImageSpec, { kind: "pinned" }>,
  providers: Array<ResolvedPoolProvider>,
): ResolvedPoolProvider {
  const provider = providers.find((item) => item.id === spec.providerId)
  if (provider === undefined) {
    throw new InvalidRequestError(`Unknown pool provider ${spec.providerId}`)
  }
  if (!provider.enabled) {
    throw new UpstreamUnavailableError(
      `Pool provider ${provider.id} is disabled`,
    )
  }
  if (!provider.capabilities.image) {
    throw new InvalidRequestError(
      `Pool provider ${provider.id} does not support image generation`,
    )
  }
  return provider
}

function requireCredentials(
  provider: ResolvedPoolProvider,
  env: Record<string, string | undefined>,
): Record<string, string> {
  const credentials = readProviderCredentials(provider, env)
  if (credentials !== undefined) return credentials
  throw new UpstreamUnavailableError(
    `Pool provider ${provider.id} is not configured; set ${missingEnv(provider, env).join(", ")}`,
  )
}

function assertPinnedReady(provider: ResolvedPoolProvider): void {
  const now = nowMs()
  const status = providerStatus(provider, now)
  if (status === "cooling") {
    const remaining =
      coolingRemainingSeconds(provider.id, now) ?? DEFAULT_COOLDOWN_SECONDS
    throw new UpstreamRateLimitError(
      remaining,
      `Pool provider ${provider.id} is cooling down`,
    )
  }
  if (status === "exhausted") {
    throw new UpstreamUnavailableError(
      `Pool provider ${provider.id} quota is exhausted`,
      { code: "quota_exhausted" },
    )
  }
}

interface PinnedInput {
  spec: Extract<PoolImageSpec, { kind: "pinned" }>
  providers: Array<ResolvedPoolProvider>
  context: AttemptContext
  env: Record<string, string | undefined>
  responseFormat: ImageResponseFormat | undefined
}

async function generatePinned(input: PinnedInput): Promise<PoolImageResult> {
  const provider = resolvePinnedProvider(input.spec, input.providers)
  const credentials = requireCredentials(provider, input.env)
  assertPinnedReady(provider)
  try {
    const parsed = await attemptProvider({
      provider,
      model: input.spec.model,
      credentials,
      context: input.context,
    })
    return successResult({
      provider,
      model: input.spec.model,
      parsed,
      responseFormat: input.responseFormat,
      failoverFrom: [],
    })
  } catch (error) {
    if (error instanceof ProviderAttemptError) {
      markFailure(provider.id, error)
      throw errorForFailure(error)
    }
    throw error
  }
}

interface PoolInput {
  providers: Array<ResolvedPoolProvider>
  context: AttemptContext
  env: Record<string, string | undefined>
  responseFormat: ImageResponseFormat | undefined
}

async function generatePool(input: PoolInput): Promise<PoolImageResult> {
  const candidates = input.providers
    .filter((provider) => provider.enabled && provider.capabilities.image)
    .toSorted(
      (left, right) =>
        left.priority - right.priority || left.id.localeCompare(right.id),
    )
  const failoverFrom: Array<string> = []
  for (const provider of candidates) {
    if (providerStatus(provider, nowMs()) !== "ready") continue
    const credentials = readProviderCredentials(provider, input.env)
    if (credentials === undefined) continue
    const model = provider.defaultModel
    try {
      const parsed = await attemptProvider({
        provider,
        model,
        credentials,
        context: input.context,
      })
      return successResult({
        provider,
        model,
        parsed,
        responseFormat: input.responseFormat,
        failoverFrom,
      })
    } catch (error) {
      if (!(error instanceof ProviderAttemptError)) throw error
      markFailure(provider.id, error)
      failoverFrom.push(`${provider.id}/${model}`)
    }
  }
  if (failoverFrom.length > 0) {
    throw new UpstreamUnavailableError(
      `All pool image providers failed: ${failoverFrom.join(", ")}`,
      { code: "all_providers_exhausted" },
    )
  }
  throw new UpstreamUnavailableError(
    "No pool image provider is ready; configure a provider key or wait for cooldown",
    { code: "pool_unavailable" },
  )
}

export async function generatePoolImage(
  input: PoolImageInput,
): Promise<PoolImageResult> {
  const spec = parsePoolImageModel(input.model)
  if (spec === undefined) {
    throw new InvalidRequestError(
      `Model ${input.model} is not a pool image model`,
    )
  }
  const env = input.env ?? process.env
  const policy = input.policy ?? getConfig().pool
  const providers = loadPoolProviders({ policy, env })
  const context: AttemptContext = {
    prompt: input.prompt,
    size: parseSize(input.size),
    signal: input.signal,
    fetchImpl: input.fetchImpl ?? globalThis.fetch,
  }
  if (spec.kind === "pinned") {
    return await generatePinned({
      spec,
      providers,
      context,
      env,
      responseFormat: input.responseFormat,
    })
  }
  return await generatePool({
    providers,
    context,
    env,
    responseFormat: input.responseFormat,
  })
}
