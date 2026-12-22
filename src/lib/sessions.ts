export const DEFAULT_SESSION_TTL_MS = 30 * 60 * 1000
export const DEFAULT_MAX_SESSIONS = 64

export const VQD4_HEADER = "x-vqd-4"
export const VQD_HASH_HEADER = "x-vqd-hash-1"
export type VqdHeaderName = typeof VQD4_HEADER | typeof VQD_HASH_HEADER

export interface VqdToken {
  header: VqdHeaderName
  value: string
}

export interface Session {
  id: string
  token: string
  tokenHeader: VqdHeaderName
  createdAt: number
  lastUsedAt: number
}

export interface SessionStoreOptions {
  maxSessions?: number
  ttlMs?: number
  now?: () => number
}

export class SessionNotFoundError extends Error {
  constructor(id: string) {
    super(`Session ${id} not found`)
    this.name = "SessionNotFoundError"
  }
}

/**
 * Bounded, in-memory session store. Sessions expire after being idle for `ttlMs`
 * and the least recently used session is evicted when the store is full.
 */
export class SessionStore {
  private readonly sessions = new Map<string, Session>()
  private readonly maxSessions: number
  private readonly ttlMs: number
  private readonly now: () => number

  constructor(options: SessionStoreOptions = {}) {
    const maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS
    const ttlMs = options.ttlMs ?? DEFAULT_SESSION_TTL_MS

    if (!Number.isInteger(maxSessions) || maxSessions < 1) {
      throw new RangeError(
        `maxSessions must be a positive integer, got ${maxSessions}`,
      )
    }
    if (!Number.isFinite(ttlMs) || ttlMs < 0) {
      throw new RangeError(`ttlMs must be a non-negative number, got ${ttlMs}`)
    }

    this.maxSessions = maxSessions
    this.ttlMs = ttlMs
    this.now = options.now ?? Date.now
  }

  get size(): number {
    this.prune(this.now())
    return this.sessions.size
  }

  get capacity(): number {
    return this.maxSessions
  }

  get expirationMs(): number {
    return this.ttlMs
  }

  create(
    token: VqdToken,
    id: string = globalThis.crypto.randomUUID(),
  ): Session {
    const now = this.now()
    this.prune(now)

    const existing = this.sessions.get(id)
    if (existing !== undefined) {
      existing.token = token.value
      existing.tokenHeader = token.header
      existing.lastUsedAt = now
      this.promote(existing)
      return existing
    }

    while (this.sessions.size >= this.maxSessions) {
      this.evictLeastRecent()
    }

    const session: Session = {
      id,
      token: token.value,
      tokenHeader: token.header,
      createdAt: now,
      lastUsedAt: now,
    }
    this.sessions.set(id, session)
    return session
  }

  get(id: string): Session | undefined {
    const now = this.now()
    this.prune(now)
    const session = this.sessions.get(id)
    if (session === undefined) return undefined

    session.lastUsedAt = now
    this.promote(session)
    return session
  }

  refresh(id: string, token: VqdToken): Session | undefined {
    const session = this.get(id)
    if (session === undefined) return undefined
    session.token = token.value
    session.tokenHeader = token.header
    return session
  }

  delete(id: string): boolean {
    return this.sessions.delete(id)
  }

  clear(): void {
    this.sessions.clear()
  }

  prune(now: number = this.now()): number {
    let removed = 0
    for (const [id, session] of this.sessions) {
      if (now - session.lastUsedAt >= this.ttlMs) {
        this.sessions.delete(id)
        removed++
      }
    }
    return removed
  }

  private promote(session: Session): void {
    this.sessions.delete(session.id)
    this.sessions.set(session.id, session)
  }

  private evictLeastRecent(): void {
    const oldest = this.sessions.keys().next()
    if (!oldest.done) this.sessions.delete(oldest.value)
  }
}

export function needsSessionRefresh(status: number): boolean {
  return status === 418 || status === 429
}

export interface SessionRefreshBudget {
  used: boolean
}

export interface CancellableBody {
  cancel: () => unknown
}

export interface SessionRefreshTarget {
  status: number
  body?: CancellableBody | null
}

export interface SessionRefreshOptions {
  store: SessionStore
  sessionId: string
  refresh: (session: Session) => Promise<VqdToken>
  refreshBudget?: SessionRefreshBudget
}

export interface SessionRefreshResult<T> {
  result: T
  session: Session
  refreshed: boolean
}

/**
 * Runs one upstream request with a session. On 418/429 it refreshes the VQD token
 * once and retries. A shared `refreshBudget` caps that refresh at one per caller
 * request across fallback candidates; once spent, a later 418/429 is returned
 * without refreshing or retrying. A second 418/429 is returned to the caller as
 * the failure. The first 418/429 response body is cancelled before the refresh.
 */
export async function requestWithSessionRefresh<T extends SessionRefreshTarget>(
  options: SessionRefreshOptions,
  request: (session: Session) => Promise<T>,
): Promise<SessionRefreshResult<T>> {
  const session = options.store.get(options.sessionId)
  if (session === undefined) {
    throw new SessionNotFoundError(options.sessionId)
  }

  const result = await request(session)
  if (!needsSessionRefresh(result.status)) {
    return { result, session, refreshed: false }
  }
  if (options.refreshBudget?.used === true) {
    return { result, session, refreshed: false }
  }
  if (options.refreshBudget !== undefined) options.refreshBudget.used = true

  await cancelResponseBody(result)

  const token = await options.refresh(session)
  const refreshed = options.store.refresh(options.sessionId, token)
  if (refreshed === undefined) {
    throw new SessionNotFoundError(options.sessionId)
  }

  const retried = await request(refreshed)
  return { result: retried, session: refreshed, refreshed: true }
}

async function cancelResponseBody(target: SessionRefreshTarget): Promise<void> {
  try {
    await target.body?.cancel()
  } catch {
    // The first response is only being dropped; a body that cannot be
    // cancelled is already unusable for the retry.
  }
}
