export type PoolCapability = "chat" | "vision" | "image" | "video"

export interface PoolCapabilities {
  chat: boolean
  vision: boolean
  image: boolean
  video: boolean
}

export type ProviderTier = "official" | "unofficial"

export interface PoolProviderPolicy {
  enabled?: boolean
  priority?: number
}

export interface PoolConfig {
  providers?: Record<string, PoolProviderPolicy>
}

export interface PoolProviderRecord {
  id: string
  capabilities: PoolCapabilities
  tier: ProviderTier
  commercial: boolean
  watermark: boolean
  enabled: boolean
  priority: number
  verified: string
  keyless: boolean
  credentialEnv: ReadonlyArray<string>
  defaultModel: string
  models: ReadonlyArray<string>
}

export interface ResolvedPoolProvider extends PoolProviderRecord {
  configured: boolean
}

export interface LoadPoolProvidersOptions {
  policy?: PoolConfig
  env?: Record<string, string | undefined>
}

export class PoolProviderError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "PoolProviderError"
  }
}

export class PoolConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "PoolConfigError"
  }
}

const SECRET_FIELD_PATTERN =
  /^(?:api[-_]?key|key|token|secret|password|passwd|credential|credentials|auth|bearer)$/i

const PROVIDER_CREDENTIAL_HINTS = new Map<string, string>([
  ["cloudflare", "CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID"],
  ["pollinations", "POLLINATIONS_API_KEY"],
])

function credentialHint(providerId: string): string {
  const known = PROVIDER_CREDENTIAL_HINTS.get(providerId.toLowerCase())
  if (known !== undefined) return known
  return `${providerId.toUpperCase().replaceAll(/[^A-Z0-9]+/g, "_")}_API_KEY`
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function parsePolicyBoolean(value: unknown, source: string): boolean {
  if (typeof value === "boolean") return value
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase()
    if (["1", "on", "true", "yes"].includes(normalized)) return true
    if (["0", "false", "no", "off"].includes(normalized)) return false
  }
  throw new PoolConfigError(`${source}: expected a boolean`)
}

function parsePriority(value: unknown, source: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new PoolConfigError(`${source}: expected a non-negative integer`)
  }
  return value
}

function parseProviderPolicy(
  value: unknown,
  providerId: string,
  source: string,
): PoolProviderPolicy {
  if (!isPlainObject(value)) {
    throw new PoolConfigError(`${source}: expected a JSON object`)
  }

  const policy: PoolProviderPolicy = {}
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_FIELD_PATTERN.test(key)) {
      throw new PoolConfigError(
        `${source}: provider policy must not store credentials in config; set ${credentialHint(providerId)} in the environment`,
      )
    }
    if (key === "enabled") {
      policy.enabled = parsePolicyBoolean(item, `${source}: enabled`)
    } else if (key === "priority") {
      policy.priority = parsePriority(item, `${source}: priority`)
    } else {
      throw new PoolConfigError(
        `${source}: unknown option ${JSON.stringify(key)}`,
      )
    }
  }
  return policy
}

function parseProviderMap(
  value: unknown,
  source: string,
): Record<string, PoolProviderPolicy> {
  if (!isPlainObject(value)) {
    throw new PoolConfigError(
      `${source}.providers: expected a JSON object keyed by provider id`,
    )
  }
  const providers: Record<string, PoolProviderPolicy> = {}
  for (const [providerId, rawPolicy] of Object.entries(value)) {
    if (providerId.trim() === "") {
      throw new PoolConfigError(
        `${source}.providers: provider id must not be empty`,
      )
    }
    providers[providerId] = parseProviderPolicy(
      rawPolicy,
      providerId,
      `${source}.providers.${providerId}`,
    )
  }
  return providers
}

/**
 * Parse the non-secret pool policy from config. Credential-shaped fields are
 * refused rather than stored, and the offending value is never echoed back.
 */
export function parsePoolConfig(value: unknown, source: string): PoolConfig {
  if (!isPlainObject(value)) {
    throw new PoolConfigError(`${source}: expected a JSON object`)
  }
  const pool: PoolConfig = {}
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_FIELD_PATTERN.test(key)) {
      throw new PoolConfigError(
        `${source}: pool must not store credentials in config; use environment variables`,
      )
    }
    if (key !== "providers") {
      throw new PoolConfigError(
        `${source}: unknown option ${JSON.stringify(key)}`,
      )
    }
    pool.providers = parseProviderMap(item, source)
  }
  return pool
}

/**
 * Provider catalogue. Credentials are never stored here: each record names the
 * environment variables it needs (none for a keyless provider) and nothing else.
 */
export const POOL_PROVIDER_DEFINITIONS: ReadonlyArray<PoolProviderRecord> = [
  {
    id: "cloudflare",
    capabilities: { chat: false, vision: false, image: true, video: false },
    tier: "official",
    commercial: true,
    watermark: false,
    enabled: true,
    priority: 1,
    verified: "2026-12-23",
    keyless: false,
    credentialEnv: ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"],
    defaultModel: "flux-1-schnell",
    models: ["flux-1-schnell", "stable-diffusion-xl-base-1.0"],
  },
  {
    id: "pollinations",
    capabilities: { chat: false, vision: false, image: true, video: false },
    tier: "official",
    commercial: true,
    watermark: false,
    enabled: true,
    priority: 5,
    verified: "2026-12-23",
    keyless: true,
    credentialEnv: [],
    defaultModel: "sana",
    models: ["sana"],
  },
]

const definitionsById = new Map(
  POOL_PROVIDER_DEFINITIONS.map((provider) => [provider.id, provider]),
)

export function findPoolProviderDefinition(
  id: string,
): PoolProviderRecord | undefined {
  return definitionsById.get(id)
}

/**
 * Resolve the registry: catalogue values with non-secret policy overrides from
 * config, plus whether each provider's env vars are present. Records never hold
 * credential values, so logging or printing them cannot leak a key.
 */
export function loadPoolProviders(
  options: LoadPoolProvidersOptions = {},
): Array<ResolvedPoolProvider> {
  const policy = options.policy?.providers ?? {}
  for (const providerId of Object.keys(policy)) {
    if (!definitionsById.has(providerId)) {
      throw new PoolProviderError(
        `Unknown pool provider in config: ${JSON.stringify(providerId)}`,
      )
    }
  }

  const env = options.env ?? process.env
  return POOL_PROVIDER_DEFINITIONS.map((definition) => {
    const override: PoolProviderPolicy | undefined =
      Object.hasOwn(policy, definition.id) ? policy[definition.id] : undefined
    const enabled = override?.enabled ?? definition.enabled
    const priority = override?.priority ?? definition.priority
    const configured = readProviderCredentials(definition, env) !== undefined
    return {
      ...definition,
      capabilities: { ...definition.capabilities },
      credentialEnv: [...definition.credentialEnv],
      models: [...definition.models],
      enabled,
      priority,
      configured,
    }
  })
}

export function getPoolProvider(
  id: string,
  options: LoadPoolProvidersOptions = {},
): ResolvedPoolProvider | undefined {
  return loadPoolProviders(options).find((provider) => provider.id === id)
}

/**
 * Read a provider's credential values from the environment only. Returns
 * undefined when any required variable is missing; a keyless provider always
 * resolves to an empty map. The returned values are for the upstream call and
 * must never be logged, serialized into a response, or echoed in an error.
 */
export function readProviderCredentials(
  provider: PoolProviderRecord,
  env: Record<string, string | undefined> = process.env,
): Record<string, string> | undefined {
  if (provider.keyless) return {}
  const values: Record<string, string> = {}
  for (const name of provider.credentialEnv) {
    const value = env[name]
    if (value === undefined || value.trim() === "") return undefined
    values[name] = value
  }
  return values
}

export function isProviderConfigured(
  provider: PoolProviderRecord,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return readProviderCredentials(provider, env) !== undefined
}
