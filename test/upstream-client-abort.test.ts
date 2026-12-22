import assert from "node:assert/strict"
import test from "node:test"

import { UpstreamClient } from "../src/services/upstream/client.ts"

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 1_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("condition was not reached")
    await new Promise((resolve) => {
      setTimeout(resolve, 1)
    })
  }
}

void test("rejects a queued request when its signal aborts", async () => {
  let firstGate: ReturnType<typeof deferred<Response>> | undefined
  let calls = 0
  const client = new UpstreamClient({
    baseUrl: "http://upstream.test/duckchat/v1",
    maxConcurrent: 1,
    maxQueued: 1,
    retries: 0,
    fetchImpl: (_input, init) => {
      calls++
      if (calls === 1) {
        firstGate = deferred<Response>()
        return firstGate.promise
      }
      return new Promise<Response>((_resolve, reject) => {
        if (init?.signal?.aborted) {
          reject(new Error("aborted"))
          return
        }
        init?.signal?.addEventListener(
          "abort",
          () => {
            reject(new Error("aborted"))
          },
          { once: true },
        )
      })
    },
  })

  const first = client.request("/chat/1")
  await waitFor(() => client.activeRequests === 1)

  const controller = new AbortController()
  const queued = client.request("/chat/2", { signal: controller.signal })
  await waitFor(() => client.queueDepth === 1)

  controller.abort()
  firstGate?.resolve(new Response("{}"))
  await first

  await assert.rejects(queued, /aborted/)
  assert.equal(client.activeRequests, 0)
  assert.equal(client.queueDepth, 0)
})
