export const DEFAULT_BASE_URL = "https://duck.ai/duckchat/v1"

// The duck.ai client falls back to "dev-hash" until its page globals load; the
// upstream accepts the same fallback in the x-fe-version header.
export const UPSTREAM_FE_VERSION = "dev-hash"

export const MAX_CONCURRENT_REQUESTS = 4
export const MAX_QUEUED_REQUESTS = 16
export const UPSTREAM_TIMEOUT_MS = 30_000
export const UPSTREAM_MAX_RETRIES = 2
export const UPSTREAM_RETRY_DELAY_MS = 250
export const QUEUE_RETRY_AFTER_SECONDS = 1
