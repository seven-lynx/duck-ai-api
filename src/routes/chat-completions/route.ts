import consola from "consola"
import { Hono, type Context } from "hono"

import {
  InvalidRequestError,
  UpstreamRateLimitError,
  UpstreamResponseError,
  UpstreamUnavailableError,
  errorResponse,
  toApiError,
} from "~/lib/errors"
import {
  getFallbackChain,
  getModelId,
  resolveModelName,
  type ModelName,
} from "~/lib/models"
import { buildPrompt } from "~/lib/prompt"
import {
  chatCompletion,
  parseChatChunk,
  type ChatCompletionPayload,
} from "~/services/chat/service"

import type {
  ExpectedChatCompletionPayload,
  ExpectedCompletion,
  Message,
} from "./types"

import { handleStreaming, type ChatStream } from "./stream"

export const completionRoutes = new Hono()

interface AbortLink {
  signal: AbortSignal
  abort: () => void
  cleanup: () => void
}

interface ResolvedChat {
  stream: ChatStream
  model: string
}

function linkRequestAbort(requestSignal: AbortSignal): AbortLink {
  const controller = new AbortController()
  const onAbort = () => {
    controller.abort()
  }
  if (requestSignal.aborted) controller.abort()
  else requestSignal.addEventListener("abort", onAbort, { once: true })

  return {
    signal: controller.signal,
    abort: () => {
      controller.abort()
    },
    cleanup: () => {
      requestSignal.removeEventListener("abort", onAbort)
    },
  }
}

function parseRequestPayload(raw: unknown): ExpectedChatCompletionPayload {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new InvalidRequestError("Request body must be a JSON object")
  }
  const record = raw as Record<string, unknown>

  if (typeof record.model !== "string" || record.model.trim() === "") {
    throw new InvalidRequestError("model must be a non-empty string")
  }
  if (!Array.isArray(record.messages) || record.messages.length === 0) {
    throw new InvalidRequestError("messages must be a non-empty array")
  }
  if (record.stream !== undefined && typeof record.stream !== "boolean") {
    throw new InvalidRequestError("stream must be a boolean")
  }

  const messages: Array<Message> = record.messages.map((item, index) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new InvalidRequestError(`messages[${index}] must be an object`)
    }
    const message = item as Record<string, unknown>
    if (
      message.role !== "user"
      && message.role !== "assistant"
      && message.role !== "system"
    ) {
      throw new InvalidRequestError(
        `messages[${index}].role must be user, assistant or system`,
      )
    }
    if (typeof message.content !== "string") {
      throw new InvalidRequestError(
        `messages[${index}].content must be a string`,
      )
    }
    return { role: message.role, content: message.content }
  })

  return { model: record.model, messages, stream: record.stream === true }
}

async function readJsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json()
  } catch {
    throw new InvalidRequestError("Request body must be valid JSON")
  }
}

function shouldFallback(error: unknown): boolean {
  return (
    error instanceof UpstreamUnavailableError
    || error instanceof UpstreamResponseError
    || error instanceof UpstreamRateLimitError
  )
}

function resolveRequestedModel(model: string): ModelName {
  try {
    return resolveModelName(model)
  } catch {
    throw new InvalidRequestError(`Model ${model} not found`)
  }
}

async function openChatStream(
  candidates: Array<ModelName>,
  prompt: string,
  signal: AbortSignal,
): Promise<ResolvedChat> {
  let lastError: unknown

  for (let index = 0; index < candidates.length; index++) {
    const candidate = candidates[index]
    const duckPayload: ChatCompletionPayload = {
      model: getModelId(candidate),
      messages: [
        {
          role: "user",
          content: prompt,
        },
      ],
    }

    try {
      const response = await chatCompletion(duckPayload, { signal })
      return { stream: response.stream, model: duckPayload.model }
    } catch (error) {
      lastError = error
      if (signal.aborted) throw error
      const hasNext = index < candidates.length - 1
      if (!hasNext || !shouldFallback(error)) throw error
      consola.warn(
        `Model ${candidate} failed; trying fallback ${candidates[index + 1]}`,
      )
    }
  }

  throw toApiError(
    lastError ?? new InvalidRequestError("Model could not be resolved"),
  )
}

const handleNonStreaming = async (options: { c: Context } & ResolvedChat) => {
  const expectedResponse: ExpectedCompletion = {
    id: globalThis.crypto.randomUUID(),
    object: "chat.completion",
    created: Date.now(),
    model: options.model,
    choices: [
      {
        finish_reason: "stop",
        index: 0,
        logprobs: null,
        message: {
          role: "assistant",
          content: "",
        },
      },
    ],
  }

  for await (const message of options.stream) {
    if (message.data === undefined) continue
    if (message.data === "[DONE]") break

    expectedResponse.choices[0].message.content += parseChatChunk(
      message.data,
    ).message
  }

  return options.c.json(expectedResponse)
}

async function handleCompletionRequest(
  c: Context,
  payload: ExpectedChatCompletionPayload,
  link: AbortLink,
): Promise<Response> {
  const modelName = resolveRequestedModel(payload.model)
  const prompt = buildPrompt(payload.messages)
  const candidates = [...new Set([modelName, ...getFallbackChain(modelName)])]
  const opened = await openChatStream(candidates, prompt, link.signal)

  if (payload.stream) {
    return handleStreaming({
      c,
      ...opened,
      signal: link.signal,
      abort: link.abort,
      cleanup: link.cleanup,
    })
  }

  const response = await handleNonStreaming({ c, ...opened })
  link.cleanup()
  return response
}

completionRoutes.post("/", async (c) => {
  const link = linkRequestAbort(c.req.raw.signal)

  try {
    const payload = parseRequestPayload(await readJsonBody(c))
    return await handleCompletionRequest(c, payload, link)
  } catch (error) {
    link.cleanup()
    if (link.signal.aborted) return new Response(null, { status: 499 })
    return errorResponse(c, error)
  }
})
