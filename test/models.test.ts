import assert from "node:assert/strict"
import test from "node:test"

import { MODELS, getModelId, type ModelName } from "../src/lib/models.ts"

void test("exposes the duck model catalogue", () => {
  assert.equal(MODELS.object, "list")
  assert.deepEqual(
    MODELS.data.map((model) => model.id),
    ["claude-3-haiku", "gpt-4o-mini", "llama-3.3", "mistral-small", "o3-mini"],
  )

  for (const model of MODELS.data) {
    assert.equal(model.object, "model")
    assert.equal(typeof model.created, "number")
    assert.equal(typeof model.owned_by, "string")
  }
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

void test("rejects unknown model names", () => {
  assert.throws(() => getModelId("does-not-exist" as ModelName), /not found/)
})
