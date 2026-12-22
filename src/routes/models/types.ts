export interface ModelCapabilities {
  chat: boolean
  vision: boolean
  image: boolean
}

export interface Model {
  id: string
  object: "model"
  created: number
  owned_by: string
  aliases: Array<string>
  capabilities: ModelCapabilities
  fallback: Array<string>
}

export interface ExpectedModels {
  object: "list"
  data: Array<Model>
}
