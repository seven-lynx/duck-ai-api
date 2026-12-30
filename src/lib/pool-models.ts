import type { Model } from "../routes/models/types"

import { getConfig } from "../config"
import { POOL_IMAGE_MODEL } from "./pool-image"
import {
  loadPoolProviders,
  type PoolConfig,
  type ProviderTier,
} from "./pool-providers"

/** The license and shape facts a caller needs before it can use a provider. */
export interface PoolModelFacts {
  provider: string
  tier: ProviderTier
  commercial: boolean
  watermark: boolean
  keyless: boolean
  verified: string
}

export interface PoolModel extends Model {
  pool?: PoolModelFacts
}

export interface PoolModelOptions {
  env?: Record<string, string | undefined>
  policy?: PoolConfig
}

const created = Date.now()

/**
 * The pool half of the model catalogue. `pool/image` is always listed because it
 * is a routing model the images route accepts whatever is configured; a pinned
 * `<provider>/<model>` is listed only when its provider is enabled, speaks image
 * and has its credentials, so a listed id never names a call that cannot happen.
 * Records hold no credential values, only the environment variable names.
 */
export function poolModelEntries(
  options: PoolModelOptions = {},
): Array<PoolModel> {
  const policy = options.policy ?? getConfig().pool
  const env = options.env ?? process.env
  const entries: Array<PoolModel> = [
    {
      id: POOL_IMAGE_MODEL,
      object: "model",
      created,
      owned_by: "pool",
      aliases: [],
      capabilities: { chat: false, vision: false, image: true },
      fallback: [],
    },
  ]
  for (const provider of loadPoolProviders({ policy, env })) {
    if (!provider.enabled || !provider.configured) continue
    if (!provider.capabilities.image) continue
    for (const model of provider.models) {
      entries.push({
        id: `${provider.id}/${model}`,
        object: "model",
        created,
        owned_by: provider.id,
        aliases: [],
        capabilities: {
          chat: provider.capabilities.chat,
          vision: provider.capabilities.vision,
          image: provider.capabilities.image,
        },
        fallback: [],
        pool: {
          provider: provider.id,
          tier: provider.tier,
          commercial: provider.commercial,
          watermark: provider.watermark,
          keyless: provider.keyless,
          verified: provider.verified,
        },
      })
    }
  }
  return entries
}
