import { Hono, type Context } from "hono"

import { linkRequestAbort } from "~/lib/abort"
import {
  InvalidRequestError,
  UpstreamResponseError,
  errorResponse,
} from "~/lib/errors"
import {
  firstInlineImage,
  imageToOpenAI,
  type ImageResponseFormat,
} from "~/lib/images"
import {
  getModelCapabilities,
  getModelId,
  resolveModelName,
  type ModelName,
} from "~/lib/models"
import { generatePoolImage, parsePoolImageModel } from "~/lib/pool-image"
import {
  chatCompletionContent,
  type ChatCompletionPayload,
} from "~/services/chat/service"

import type { ExpectedImageGenerationResponse } from "./types"

export const imageRoutes = new Hono()

const DEFAULT_IMAGE_MODEL: ModelName = "gpt-4o-mini"

const ALLOWED_SIZES = new Set([
  "256x256",
  "512x512",
  "1024x1024",
  "1792x1024",
  "1024x1792",
  "auto",
])

interface ValidatedImageRequest {
  prompt: string
  model: string
  size: string | undefined
  responseFormat: ImageResponseFormat | undefined
}

async function readJsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json()
  } catch {
    throw new InvalidRequestError("Request body must be valid JSON")
  }
}

function parseImagePayload(raw: unknown): ValidatedImageRequest {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new InvalidRequestError("Request body must be a JSON object")
  }
  const record = raw as Record<string, unknown>
  const size = validateCountAndSize(record)

  return {
    prompt: validatePrompt(record.prompt),
    model: validateModel(record.model),
    size,
    responseFormat: validateResponseFormat(record.response_format),
  }
}

function validatePrompt(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new InvalidRequestError("prompt must be a non-empty string")
  }
  return value
}

function validateModel(value: unknown): string {
  if (value === undefined) return DEFAULT_IMAGE_MODEL
  if (typeof value !== "string" || value.trim() === "") {
    throw new InvalidRequestError("model must be a non-empty string")
  }
  return value
}

function validateResponseFormat(
  value: unknown,
): ImageResponseFormat | undefined {
  if (value === undefined) return undefined
  if (value !== "url" && value !== "b64_json") {
    throw new InvalidRequestError("response_format must be url or b64_json")
  }
  return value
}

function validateCountAndSize(
  record: Record<string, unknown>,
): string | undefined {
  if (record.n !== undefined && record.n !== 1) {
    throw new InvalidRequestError("n must be 1")
  }
  if (record.size === undefined) return undefined
  if (typeof record.size !== "string" || !ALLOWED_SIZES.has(record.size)) {
    throw new InvalidRequestError(
      `size must be one of ${[...ALLOWED_SIZES].join(", ")}`,
    )
  }
  return record.size
}

function resolveImageModel(model: string): ModelName {
  let modelName: ModelName
  try {
    modelName = resolveModelName(model)
  } catch {
    throw new InvalidRequestError(`Model ${model} not found`)
  }
  if (!getModelCapabilities(modelName).image) {
    throw new InvalidRequestError(
      `Model ${model} does not support image generation`,
    )
  }
  return modelName
}

function buildImageChatPayload(
  modelName: ModelName,
  prompt: string,
): ChatCompletionPayload {
  return {
    model: getModelId(modelName),
    messages: [
      {
        role: "user",
        content: prompt,
      },
    ],
  }
}

async function generateImage(
  c: Context,
  request: ValidatedImageRequest,
  link: ReturnType<typeof linkRequestAbort>,
): Promise<Response> {
  if (parsePoolImageModel(request.model) !== undefined) {
    const pool = await generatePoolImage({
      prompt: request.prompt,
      model: request.model,
      size: request.size,
      responseFormat: request.responseFormat,
      signal: link.signal,
    })
    link.cleanup()
    return c.json({
      created: Math.floor(Date.now() / 1000),
      data: [pool.image],
      provider: pool.provider,
      model: pool.model,
      failover_from: pool.failoverFrom,
      commercial: pool.commercial,
      watermark: pool.watermark,
    })
  }

  const modelName = resolveImageModel(request.model)
  const payload = buildImageChatPayload(modelName, request.prompt)
  const content = await chatCompletionContent(payload, {
    signal: link.signal,
    imageGeneration: true,
  })
  link.cleanup()

  const image =
    content.images.length > 0 ?
      content.images[0]
    : firstInlineImage(content.text)
  if (image === undefined) {
    throw new UpstreamResponseError("Image missing from upstream response")
  }

  const body: ExpectedImageGenerationResponse = {
    created: Math.floor(Date.now() / 1000),
    data: [imageToOpenAI(image, request.responseFormat)],
  }
  return c.json(body)
}

imageRoutes.post("/", async (c) => {
  const link = linkRequestAbort(c.req.raw.signal)

  try {
    const request = parseImagePayload(await readJsonBody(c))
    return await generateImage(c, request, link)
  } catch (error) {
    link.cleanup()
    if (link.signal.aborted) return new Response(null, { status: 499 })
    return errorResponse(c, error)
  }
})
