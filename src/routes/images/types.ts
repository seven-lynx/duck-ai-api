export interface ExpectedImageGenerationPayload {
  prompt?: unknown
  model?: unknown
  n?: unknown
  size?: unknown
  response_format?: unknown
  user?: unknown
}

export interface ImageGenerationData {
  url?: string
  b64_json?: string
}

export interface ExpectedImageGenerationResponse {
  created: number
  data: Array<ImageGenerationData>
}
