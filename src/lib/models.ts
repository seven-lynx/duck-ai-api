import type { ExpectedModels, ModelCapabilities } from "~/routes/models/types"

export type ModelName =
  | "claude-3-haiku"
  | "gpt-4o-mini"
  | "llama-3.3"
  | "mistral-small"
  | "o3-mini"

export type ModelId =
  | "claude-haiku-5-5"
  | "gpt-5.4-mini"
  | "tinfoil/gemma4-31b"
  | "mistral-small-2603"
  | "gpt-6-luna"

export interface ModelDefinition {
  id: ModelName
  upstreamId: ModelId
  ownedBy: string
  aliases: ReadonlyArray<string>
  capabilities: Readonly<ModelCapabilities>
  fallback: ReadonlyArray<ModelName>
}

export const MODEL_DEFINITIONS: ReadonlyArray<ModelDefinition> = [
  {
    id: "claude-3-haiku",
    upstreamId: "claude-haiku-5-5",
    ownedBy: "anthropic",
    aliases: ["claude-haiku", "claude-3-haiku-20240307"],
    capabilities: { chat: true, vision: true, image: false },
    fallback: ["gpt-4o-mini", "llama-3.3"],
  },
  {
    id: "gpt-4o-mini",
    upstreamId: "gpt-5.4-mini",
    ownedBy: "openai",
    aliases: ["gpt4o-mini", "gpt-4o-mini-latest"],
    capabilities: { chat: true, vision: true, image: true },
    fallback: ["claude-3-haiku", "mistral-small"],
  },
  {
    id: "llama-3.3",
    upstreamId: "tinfoil/gemma4-31b",
    ownedBy: "meta",
    aliases: [
      "llama",
      "llama-3.3-70b",
      "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    ],
    capabilities: { chat: true, vision: false, image: false },
    fallback: ["mistral-small", "gpt-4o-mini"],
  },
  {
    id: "mistral-small",
    upstreamId: "mistral-small-2603",
    ownedBy: "mistralai",
    aliases: ["mistral", "mistralai/Mistral-Small-24B-Instruct-2501"],
    capabilities: { chat: true, vision: false, image: false },
    fallback: ["llama-3.3", "gpt-4o-mini"],
  },
  {
    id: "o3-mini",
    upstreamId: "gpt-6-luna",
    ownedBy: "openai",
    aliases: ["o3"],
    capabilities: { chat: true, vision: false, image: false },
    fallback: ["gpt-4o-mini", "claude-3-haiku"],
  },
]

const modelLookup = new Map<string, ModelDefinition>()

for (const definition of MODEL_DEFINITIONS) {
  const names = [definition.id, definition.upstreamId, ...definition.aliases]
  for (const name of names) {
    const key = name.trim().toLowerCase()
    const existing = modelLookup.get(key)
    if (existing !== undefined && existing.id !== definition.id) {
      throw new Error(`Model alias ${name} maps to conflicting models`)
    }
    modelLookup.set(key, definition)
  }
}

function findModel(model: string): ModelDefinition | undefined {
  return modelLookup.get(model.trim().toLowerCase())
}

export const getModelId = (model: string): ModelId => {
  const definition = findModel(model)
  if (definition === undefined) throw new Error(`Model ${model} not found`)

  return definition.upstreamId
}

export const resolveModelName = (model: string): ModelName => {
  const definition = findModel(model)
  if (definition === undefined) throw new Error(`Model ${model} not found`)

  return definition.id
}

export const getFallbackChain = (model: string): Array<ModelName> => {
  const definition = findModel(model)
  if (definition === undefined) throw new Error(`Model ${model} not found`)

  return [...definition.fallback]
}

export const getModelCapabilities = (model: string): ModelCapabilities => {
  const definition = findModel(model)
  if (definition === undefined) throw new Error(`Model ${model} not found`)

  return { ...definition.capabilities }
}

const createdAt = Date.now()

const createModel = (definition: ModelDefinition) => ({
  id: definition.id,
  object: "model" as const,
  created: createdAt,
  owned_by: definition.ownedBy,
  aliases: [...definition.aliases],
  capabilities: { ...definition.capabilities },
  fallback: [...definition.fallback],
})

export const MODELS: ExpectedModels = {
  object: "list",
  data: MODEL_DEFINITIONS.map((definition) => createModel(definition)),
}
