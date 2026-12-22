import assert from "node:assert/strict"
import test from "node:test"

import { buildPrompt } from "../src/lib/prompt.ts"

void test("formats system messages before the conversation", () => {
  const prompt = buildPrompt([
    { role: "user", content: "What is the capital of France?" },
    { role: "system", content: "Be brief." },
    { role: "assistant", content: "Paris." },
    { role: "user", content: "And of Italy?" },
  ])

  const systemAt = prompt.indexOf("SYSTEM: Be brief.")
  const userAt = prompt.indexOf("USER: What is the capital of France?")
  const assistantAt = prompt.indexOf("ASSISTANT: Paris.")
  const lastUserAt = prompt.indexOf("USER: And of Italy?")

  assert.notEqual(systemAt, -1)
  assert.ok(systemAt < userAt)
  assert.ok(userAt < assistantAt)
  assert.ok(assistantAt < lastUserAt)
  assert.ok(prompt.includes("very last message"))
})

void test("keeps message role labels uppercase", () => {
  const prompt = buildPrompt([{ role: "user", content: "ping" }])

  assert.ok(prompt.includes("USER: ping"))
})
