import assert from "node:assert/strict"
import test from "node:test"

import {
  DEFAULT_SESSION_TTL_MS,
  SessionNotFoundError,
  SessionStore,
  requestWithSessionRefresh,
  type Session,
  type VqdToken,
} from "../src/lib/sessions.ts"

const vqd4 = (value: string): VqdToken => ({ header: "x-vqd-4", value })
const hash1 = (value: string): VqdToken => ({ header: "x-vqd-hash-1", value })

void test("expires sessions idle past the ttl", () => {
  let now = 1_000
  const store = new SessionStore({
    ttlMs: 500,
    now: () => now,
  })
  const created = store.create(vqd4("vqd-1"), "conversation-1")

  assert.equal(created.id, "conversation-1")
  assert.equal(created.token, "vqd-1")
  assert.equal(created.tokenHeader, "x-vqd-4")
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

  store.create(vqd4("vqd-a"), "a")
  now = 10
  store.create(vqd4("vqd-b"), "b")

  now = 20
  assert.equal(store.get("a")?.id, "a")

  now = 30
  store.create(vqd4("vqd-c"), "c")

  assert.equal(store.size, 2)
  assert.equal(store.get("a")?.id, "a")
  assert.equal(store.get("b"), undefined)
  assert.equal(store.get("c")?.id, "c")
})

void test("refresh updates the token and last used time", () => {
  let now = 100
  const store = new SessionStore({ now: () => now })
  store.create(vqd4("old-token"), "conversation-1")

  now = 200
  const refreshed = store.refresh("conversation-1", vqd4("new-token"))

  assert.ok(refreshed)
  assert.equal(refreshed.token, "new-token")
  assert.equal(refreshed.lastUsedAt, 200)
  assert.equal(store.get("conversation-1")?.token, "new-token")
})

void test("stores the token header and updates it on refresh", () => {
  const store = new SessionStore()
  const created = store.create(hash1("hash-token"), "conversation-1")

  assert.equal(created.token, "hash-token")
  assert.equal(created.tokenHeader, "x-vqd-hash-1")

  const refreshed = store.refresh("conversation-1", vqd4("vqd-token"))
  assert.equal(refreshed?.token, "vqd-token")
  assert.equal(refreshed.tokenHeader, "x-vqd-4")
  assert.equal(store.get("conversation-1")?.tokenHeader, "x-vqd-4")
})

void test("refreshes a session once on 418 and retries", async () => {
  const store = new SessionStore()
  store.create(vqd4("stale-token"), "conversation-1")

  const seenTokens: Array<string> = []
  let refreshCalls = 0

  const result = await requestWithSessionRefresh(
    {
      store,
      sessionId: "conversation-1",
      refresh: () => {
        refreshCalls++
        return Promise.resolve(vqd4("fresh-token"))
      },
    },
    (session: Session) => {
      seenTokens.push(session.token)
      return Promise.resolve({
        status: session.token === "fresh-token" ? 200 : 418,
      })
    },
  )

  assert.equal(refreshCalls, 1)
  assert.deepEqual(seenTokens, ["stale-token", "fresh-token"])
  assert.equal(result.refreshed, true)
  assert.equal(result.result.status, 200)
  assert.equal(result.session.token, "fresh-token")
  assert.equal(store.get("conversation-1")?.token, "fresh-token")
})

void test("refreshes once on 429 and returns a second failure without looping", async () => {
  const store = new SessionStore()
  store.create(vqd4("stale-token"), "conversation-1")

  let requests = 0
  let refreshCalls = 0

  const result = await requestWithSessionRefresh(
    {
      store,
      sessionId: "conversation-1",
      refresh: () => {
        refreshCalls++
        return Promise.resolve(vqd4("fresh-token"))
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
  assert.equal(store.get("conversation-1")?.token, "fresh-token")
})

void test("cancels the first 418/429 response body before refreshing and retrying", async () => {
  for (const status of [418, 429] as const) {
    const store = new SessionStore()
    store.create(vqd4("stale-token"), "conversation-1")

    const order: Array<string> = []
    let requests = 0
    const result = await requestWithSessionRefresh(
      {
        store,
        sessionId: "conversation-1",
        refresh: () => {
          order.push("refresh")
          return Promise.resolve(vqd4("fresh-token"))
        },
      },
      () => {
        requests++
        order.push(`request-${requests}`)
        if (requests === 1) {
          return Promise.resolve({
            status,
            body: {
              cancel: () => {
                order.push("cancel")
                return Promise.resolve()
              },
            },
          })
        }
        return Promise.resolve({ status: 200 })
      },
    )

    assert.deepEqual(order, ["request-1", "cancel", "refresh", "request-2"])
    assert.equal(result.refreshed, true)
    assert.equal(result.result.status, 200)
  }
})

void test("still refreshes when cancelling the first body fails", async () => {
  const store = new SessionStore()
  store.create(vqd4("stale-token"), "conversation-1")

  let requests = 0
  const result = await requestWithSessionRefresh(
    {
      store,
      sessionId: "conversation-1",
      refresh: () => Promise.resolve(vqd4("fresh-token")),
    },
    () => {
      requests++
      if (requests === 1) {
        return Promise.resolve({
          status: 418,
          body: {
            cancel: () => Promise.reject(new Error("body locked")),
          },
        })
      }
      return Promise.resolve({ status: 200 })
    },
  )

  assert.equal(requests, 2)
  assert.equal(result.refreshed, true)
  assert.equal(result.result.status, 200)
})

void test("returns a failure body without cancelling it when the refresh budget is spent", async () => {
  const store = new SessionStore()
  store.create(vqd4("stale-token"), "conversation-1")

  let cancelCalls = 0
  const result = await requestWithSessionRefresh(
    {
      store,
      sessionId: "conversation-1",
      refreshBudget: { used: true },
      refresh: () => Promise.resolve(vqd4("unused")),
    },
    () =>
      Promise.resolve({
        status: 418,
        body: {
          cancel: () => {
            cancelCalls++
            return Promise.resolve()
          },
        },
      }),
  )

  assert.equal(result.refreshed, false)
  assert.equal(result.result.status, 418)
  assert.equal(cancelCalls, 0)
})

void test("spends a shared refresh budget only once across requests", async () => {
  const store = new SessionStore()
  store.create(vqd4("stale-token"), "conversation-1")

  const budget = { used: false }
  let refreshCalls = 0
  let firstRequests = 0
  let secondRequests = 0
  const options = {
    store,
    sessionId: "conversation-1",
    refreshBudget: budget,
    refresh: () => {
      refreshCalls++
      return Promise.resolve(vqd4("fresh-token"))
    },
  }

  const first = await requestWithSessionRefresh(options, () => {
    firstRequests++
    return Promise.resolve({ status: firstRequests === 1 ? 418 : 200 })
  })
  const second = await requestWithSessionRefresh(options, () => {
    secondRequests++
    return Promise.resolve({ status: 418 })
  })

  assert.equal(first.refreshed, true)
  assert.equal(firstRequests, 2)
  assert.equal(second.refreshed, false)
  assert.equal(second.result.status, 418)
  assert.equal(secondRequests, 1)
  assert.equal(refreshCalls, 1)
  assert.equal(budget.used, true)
})

void test("does not refresh on a successful response", async () => {
  const store = new SessionStore()
  store.create(vqd4("token"), "conversation-1")

  let refreshCalls = 0
  const result = await requestWithSessionRefresh(
    {
      store,
      sessionId: "conversation-1",
      refresh: () => {
        refreshCalls++
        return Promise.resolve(vqd4("unused"))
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
        refresh: () => Promise.resolve(vqd4("unused")),
      },
      () => Promise.resolve({ status: 200 }),
    ),
    SessionNotFoundError,
  )
})
