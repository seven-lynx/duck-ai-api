import { getConfig } from "~/config"

import { UpstreamClient } from "./client"

let cached: UpstreamClient | undefined
let cachedBaseUrl: string | undefined
let override: UpstreamClient | undefined

/**
 * Replaces the shared client for a test process (or clears the replacement).
 * Production code never calls this; the real client is created lazily from the
 * resolved config so importing this module before loadConfig stays safe.
 */
export function setUpstreamClient(client: UpstreamClient | undefined): void {
  override = client
  if (client === undefined) {
    cached = undefined
    cachedBaseUrl = undefined
  }
}

export function getUpstreamClient(): UpstreamClient {
  if (override !== undefined) return override

  const baseUrl = getConfig().baseUrl
  if (cached === undefined || cachedBaseUrl !== baseUrl) {
    cached = new UpstreamClient({ baseUrl })
    cachedBaseUrl = baseUrl
  }
  return cached
}
