import { getConfig } from "../config"
import {
  DEFAULT_COOLDOWN_SECONDS,
  type ProviderAttemptError,
} from "./pool-adapters"
import {
  loadPoolProviders,
  type PoolConfig,
  type ResolvedPoolProvider,
} from "./pool-providers"

export type ProviderState =
  | { kind: "cooling"; until: number }
  | { kind: "exhausted" }

export type ProviderStatus =
  | "ready"
  | "cooling"
  | "exhausted"
  | "unconfigured"
  | "disabled"

export interface PoolStatusCounts {
  ready: number
  cooling: number
  exhausted: number
  unconfigured: number
}

const providerStates = new Map<string, ProviderState>()
let clock: () => number = Date.now

export function resetPoolState(): void {
  providerStates.clear()
  clock = Date.now
}

/** Test hook: make cooldown math deterministic without waiting on wall time. */
export function setPoolClock(now: () => number): void {
  clock = now
}

export function nowMs(): number {
  return clock()
}

export function providerStatus(
  provider: ResolvedPoolProvider,
  now: number,
): ProviderStatus {
  if (!provider.enabled) return "disabled"
  if (!provider.configured) return "unconfigured"
  const state = providerStates.get(provider.id)
  if (state?.kind === "exhausted") return "exhausted"
  if (state?.kind === "cooling" && state.until > now) return "cooling"
  return "ready"
}

export function coolingRemainingSeconds(
  providerId: string,
  now: number,
): number | undefined {
  const state = providerStates.get(providerId)
  if (state?.kind !== "cooling") return undefined
  return Math.max(1, Math.ceil((state.until - now) / 1000))
}

export function markFailure(
  providerId: string,
  failure: ProviderAttemptError,
): void {
  if (failure.kind === "quota") {
    providerStates.set(providerId, { kind: "exhausted" })
    return
  }
  const seconds = failure.retryAfterSeconds ?? DEFAULT_COOLDOWN_SECONDS
  providerStates.set(providerId, {
    kind: "cooling",
    until: clock() + seconds * 1000,
  })
}

export function getPoolStatusCounts(
  options: {
    env?: Record<string, string | undefined>
    policy?: PoolConfig
  } = {},
): PoolStatusCounts {
  const providers = loadPoolProviders({
    policy: options.policy ?? getConfig().pool,
    env: options.env ?? process.env,
  })
  const counts: PoolStatusCounts = {
    ready: 0,
    cooling: 0,
    exhausted: 0,
    unconfigured: 0,
  }
  const now = clock()
  for (const provider of providers) {
    const status = providerStatus(provider, now)
    if (status !== "disabled") counts[status] += 1
  }
  return counts
}
