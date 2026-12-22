import assert from "node:assert/strict"
import test from "node:test"

import {
  MODELS,
  getFallbackChain,
  getModelCapabilities,
  getModelId,
  resolveModelName,
  type ModelName,
} from "../src/lib/models.ts"

void test("exposes the duck model catalogue with capabilities and metadata", () => {
  assert.equal(MODELS.object, "list")
  assert.deepEqual(
    MODELS.data.map((model) => model.id),
    ["claude-3-haiku", "gpt-4o-mini", "llama-3.3", "mistral-small", "o3-mini"],
  )

  const knownIds = new Set(MODELS.data.map((model) => model.id))
  for (const model of MODELS.data) {
    assert.equal(model.object, "model")
    assert.equal(typeof model.created, "number")
    assert.equal(typeof model.owned_by, "string")
    assert.ok(Array.isArray(model.aliases))
    assert.ok(Array.isArray(model.fallback))
    assert.equal(typeof model.capabilities.chat, "boolean")
    assert.equal(typeof model.capabilities.vision, "boolean")
    assert.equal(typeof model.capabilities.image, "boolean")
    assert.equal(model.capabilities.chat, true)
    for (const fallback of model.fallback) {
      assert.ok(knownIds.has(fallback), fallback)
    }
  }
})

void test("marks vision and image capability flags per model", () => {
  assert.deepEqual(getModelCapabilities("claude-3-haiku"), {
    chat: true,
    vision: true,
    image: false,
  })
  assert.deepEqual(getModelCapabilities("gpt-4o-mini"), {
    chat: true,
    vision: true,
    image: true,
  })
  assert.deepEqual(getModelCapabilities("llama-3.3"), {
    chat: true,
    vision: false,
    image: false,
  })
})

void test("maps public model names to upstream ids", () => {
  assert.equal(getModelId("claude-3-haiku"), "claude-3-haiku-20240307")
  assert.equal(getModelId("gpt-4o-mini"), "gpt-4o-mini")
  assert.equal(
    getModelId("llama-3.3"),
    "meta-llama/Llama-3.3-70B-Instruct-Turbo",
  )
  assert.equal(
    getModelId("mistral-small"),
    "mistralai/Mistral-Small-24B-Instruct-2501",
  )
  assert.equal(getModelId("o3-mini"), "o3-mini")
})

void test("resolves aliases and upstream ids to canonical models", () => {
  assert.equal(getModelId("llama"), "meta-llama/Llama-3.3-70B-Instruct-Turbo")
  assert.equal(getModelId("LLAMA"), "meta-llama/Llama-3.3-70B-Instruct-Turbo")
  assert.equal(
    getModelId("mistral"),
    "mistralai/Mistral-Small-24B-Instruct-2501",
  )
  assert.equal(getModelId("claude-haiku"), "claude-3-haiku-20240307")
  assert.equal(getModelId("o3"), "o3-mini")
  assert.equal(resolveModelName("claude-haiku"), "claude-3-haiku")
  assert.equal(resolveModelName("  mistral  "), "mistral-small")
})

void test("returns ordered fallback chains for a model or alias", () => {
  assert.deepEqual(getFallbackChain("claude-3-haiku"), [
    "gpt-4o-mini",
    "llama-3.3",
  ])
  assert.deepEqual(getFallbackChain("claude-haiku"), [
    "gpt-4o-mini",
    "llama-3.3",
  ])
  assert.deepEqual(getFallbackChain("o3-mini"), [
    "gpt-4o-mini",
    "claude-3-haiku",
  ])
})

void test("rejects unknown model names and aliases", () => {
  assert.throws(() => getModelId("does-not-exist" as ModelName), /not found/)
  assert.throws(() => resolveModelName("does-not-exist"), /not found/)
  assert.throws(() => getFallbackChain("does-not-exist"), /not found/)
  assert.throws(() => getModelCapabilities("does-not-exist"), /not found/)
})
