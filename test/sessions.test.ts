import assert from "node:assert/strict"
import test from "node:test"

import {
  DEFAULT_SESSION_TTL_MS,
  SessionNotFoundError,
  SessionStore,
  requestWithSessionRefresh,
  type Session,
} from "../src/lib/sessions.ts"

void test("expires sessions idle past the ttl", () => {
  let now = 1_000
  const store = new SessionStore({
    ttlMs: 500,
    now: () => now,
  })
  const created = store.create("vqd-1", "conversation-1")

  assert.equal(created.id, "conversation-1")
  assert.equal(created.vqd4, "vqd-1")
  assert.equal(created.createdAt, 1_000)
  assert.equal(created.lastUsedAt, 1_000)

  now = 1_499
  assert.equal(store.get("conversation-1")?.lastUsedAt, 1_499)

  now = 1_999
  assert.equal(store.get("conversation-1"), undefined)
  assert.equal(store.size, 0)
})

void test("defaults to a 30 minute idle ttl", () => {
  assert.equal(DEFAULT_SESSION_TTL_MS, 30 * 60 * 1000)
})

void test("evicts the least recently used session when bound is reached", () => {
  let now = 0
  const store = new SessionStore({ maxSessions: 2, now: () => now })

  store.create("vqd-a", "a")
  now = 10
  store.create("vqd-b", "b")

  now = 20
  assert.equal(store.get("a")?.id, "a")

  now = 30
  store.create("vqd-c", "c")

  assert.equal(store.size, 2)
  assert.equal(store.get("a")?.id, "a")
  assert.equal(store.get("b"), undefined)
  assert.equal(store.get("c")?.id, "c")
})

void test("refresh updates the token and last used time", () => {
  let now = 100
  const store = new SessionStore({ now: () => now })
  store.create("old-token", "conversation-1")

  now = 200
  const refreshed = store.refresh("conversation-1", "new-token")

  assert.ok(refreshed)
  assert.equal(refreshed.vqd4, "new-token")
  assert.equal(refreshed.lastUsedAt, 200)
  assert.equal(store.get("conversation-1")?.vqd4, "new-token")
})

void test("refreshes a session once on 418 and retries", async () => {
  const store = new SessionStore()
  store.create("stale-token", "conversation-1")

  const seenTokens: Array<string> = []
  let refreshCalls = 0

  const result = await requestWithSessionRefresh(
    {
      store,
      sessionId: "conversation-1",
      refresh: () => {
        refreshCalls++
        return Promise.resolve("fresh-token")
      },
    },
    (session: Session) => {
      seenTokens.push(session.vqd4)
      return Promise.resolve({
        status: session.vqd4 === "fresh-token" ? 200 : 418,
      })
    },
  )

  assert.equal(refreshCalls, 1)
  assert.deepEqual(seenTokens, ["stale-token", "fresh-token"])
  assert.equal(result.refreshed, true)
  assert.equal(result.result.status, 200)
  assert.equal(result.session.vqd4, "fresh-token")
  assert.equal(store.get("conversation-1")?.vqd4, "fresh-token")
})

void test("refreshes once on 429 and returns a second failure without looping", async () => {
  const store = new SessionStore()
  store.create("stale-token", "conversation-1")

  let requests = 0
  let refreshCalls = 0

  const result = await requestWithSessionRefresh(
    {
      store,
      sessionId: "conversation-1",
      refresh: () => {
        refreshCalls++
        return Promise.resolve("fresh-token")
      },
    },
    () => {
      requests++
      return Promise.resolve({ status: 429 })
    },
  )

  assert.equal(requests, 2)
  assert.equal(refreshCalls, 1)
  assert.equal(result.refreshed, true)
  assert.equal(result.result.status, 429)
  assert.equal(store.get("conversation-1")?.vqd4, "fresh-token")
})

void test("does not refresh on a successful response", async () => {
  const store = new SessionStore()
  store.create("token", "conversation-1")

  let refreshCalls = 0
  const result = await requestWithSessionRefresh(
    {
      store,
      sessionId: "conversation-1",
      refresh: () => {
        refreshCalls++
        return Promise.resolve("unused")
      },
    },
    () => Promise.resolve({ status: 200 }),
  )

  assert.equal(refreshCalls, 0)
  assert.equal(result.refreshed, false)
  assert.equal(result.result.status, 200)
})

void test("rejects a request for a missing session", async () => {
  const store = new SessionStore()

  await assert.rejects(
    requestWithSessionRefresh(
      {
        store,
        sessionId: "missing",
        refresh: () => Promise.resolve("unused"),
      },
      () => Promise.resolve({ status: 200 }),
    ),
    SessionNotFoundError,
  )
})
