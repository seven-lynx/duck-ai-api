import assert from "node:assert/strict"
import test from "node:test"

import { MODELS } from "../src/lib/models.ts"
import { parsePoolImageModel } from "../src/lib/pool-image.ts"
import { poolModelEntries } from "../src/lib/pool-models.ts"
import { server } from "../src/server.ts"

const NO_KEYS: Record<string, string> = {
  CLOUDFLARE_API_TOKEN: "",
  CLOUDFLARE_ACCOUNT_ID: "",
  POLLINATIONS_API_KEY: "",
}

const CLOUDFLARE_KEYS: Record<string, string> = {
  ...NO_KEYS,
  CLOUDFLARE_API_TOKEN: "test-token-not-a-secret",
  CLOUDFLARE_ACCOUNT_ID: "test-account-not-a-secret",
}

interface ListedModel {
  id: string
  object: "model"
  created: number
  owned_by: string
  aliases: Array<string>
  fallback: Array<string>
  capabilities: { chat: boolean; vision: boolean; image: boolean }
  pool?: {
    provider: string
    tier: string
    commercial: boolean
    watermark: boolean
    keyless: boolean
    verified: string
  }
}

interface ListedModels {
  object: "list"
  data: Array<ListedModel>
}

async function listModels(): Promise<ListedModels> {
  const response = await server.request("http://localhost/v1/models")
  assert.equal(response.status, 200)
  return (await response.json()) as ListedModels
}

void test("lists pool/image as a routing model even with no provider key", () => {
  const entries = poolModelEntries({ env: NO_KEYS, policy: {} })
  const poolEntry = entries.find((entry) => entry.id === "pool/image")
  assert.ok(poolEntry, "pool/image is missing from the catalogue")
  assert.equal(poolEntry.object, "model")
  assert.equal(poolEntry.owned_by, "pool")
  assert.deepEqual(poolEntry.capabilities, {
    chat: false,
    vision: false,
    image: true,
  })
  assert.equal(typeof poolEntry.created, "number")
})

void test("lists a pinned model only when its provider has credentials", () => {
  const keyless = poolModelEntries({ env: NO_KEYS, policy: {} }).map(
    (entry) => entry.id,
  )
  assert.ok(keyless.includes("pollinations/sana"), keyless.join(", "))
  assert.ok(
    keyless.every((id) => !id.startsWith("cloudflare/")),
    "a provider with no key must not be listed",
  )

  const configured = poolModelEntries({ env: CLOUDFLARE_KEYS, policy: {} })
  const ids = configured.map((entry) => entry.id)
  assert.ok(ids.includes("cloudflare/flux-1-schnell"), ids.join(", "))
  assert.ok(
    ids.includes("cloudflare/stable-diffusion-xl-base-1.0"),
    ids.join(", "),
  )

  const pinned = configured.find(
    (entry) => entry.id === "cloudflare/flux-1-schnell",
  )
  assert.ok(pinned)
  assert.equal(pinned.owned_by, "cloudflare")
  assert.equal(pinned.capabilities.image, true)
  assert.equal(pinned.capabilities.chat, false)
  assert.ok(pinned.pool, "a pinned entry must carry its provider facts")
  assert.equal(pinned.pool.provider, "cloudflare")
  assert.equal(pinned.pool.tier, "official")
  assert.equal(pinned.pool.commercial, true)
  assert.equal(pinned.pool.watermark, false)
  assert.equal(pinned.pool.keyless, false)
  assert.match(pinned.pool.verified, /^\d{4}-\d{2}-\d{2}$/)
})

void test("a disabled provider contributes no pinned model", () => {
  const ids = poolModelEntries({
    env: CLOUDFLARE_KEYS,
    policy: { providers: { cloudflare: { enabled: false } } },
  }).map((entry) => entry.id)
  assert.ok(
    ids.every((id) => !id.startsWith("cloudflare/")),
    ids.join(", "),
  )
})

void test("every listed id is a model the images route accepts", () => {
  for (const env of [NO_KEYS, CLOUDFLARE_KEYS]) {
    for (const entry of poolModelEntries({ env, policy: {} })) {
      assert.ok(
        parsePoolImageModel(entry.id) !== undefined,
        `${entry.id} is listed but the images route would reject it`,
      )
    }
  }
})

void test("GET /v1/models answers with the duck models and the pool", async () => {
  const body = await listModels()
  assert.equal(body.object, "list")
  assert.deepEqual(
    body.data.slice(0, MODELS.data.length).map((entry) => entry.id),
    MODELS.data.map((entry) => entry.id),
  )
  const ids = body.data.map((entry) => entry.id)
  assert.ok(ids.includes("pool/image"), ids.join(", "))
  for (const id of ids) {
    assert.ok(
      parsePoolImageModel(id) !== undefined
        || MODELS.data.some((model) => model.id === id),
      `${id} is listed but no route accepts it`,
    )
  }
})
