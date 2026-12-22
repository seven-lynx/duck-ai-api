import type { ServerSentEventMessage } from "fetch-event-stream"
import type { Context } from "hono"

import consola from "consola"
import { streamSSE, type SSEStreamingApi } from "hono/streaming"

import { UpstreamResponseError, toApiError } from "~/lib/errors"
import {
  parseUpstreamEvent,
  type ChatCompletionChunk,
} from "~/services/chat/service"

import type { ExpectedCompletionChunk } from "./types"

export type ChatStream = AsyncGenerator<ServerSentEventMessage, void, unknown>

export interface HandlerOptions {
  c: Context
  model: string
  stream: ChatStream
  signal: AbortSignal
  abort: () => void
  cleanup: () => void
}

function buildChunk(
  id: string,
  model: string,
  data: ChatCompletionChunk,
): ExpectedCompletionChunk {
  return {
    id,
    created: data.created,
    model,
    object: "chat.completion.chunk",
    choices: [
      {
        index: 0,
        delta: {
          content: data.message,
          role: data.role,
        },
        // can be "stop" when the stream ends, just before [DONE]
        finish_reason: null,
        logprobs: null,
      },
    ],
  }
}

async function writeChunk(
  stream: SSEStreamingApi,
  chunk: ExpectedCompletionChunk,
): Promise<void> {
  await stream.writeSSE({
    event: "chat.completion.chunk",
    data: JSON.stringify(chunk),
  })
}

async function writeDone(
  stream: SSEStreamingApi,
  prevChunk: ExpectedCompletionChunk | undefined,
): Promise<void> {
  if (prevChunk !== undefined) {
    prevChunk.choices[0].finish_reason = "stop"
    await writeChunk(stream, prevChunk)
  }
  await stream.writeSSE({ data: "[DONE]" })
}

async function writeStreamError(
  stream: SSEStreamingApi,
  error: unknown,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return
  const apiError = toApiError(error)
  consola.error(`${apiError.name}: ${apiError.message}`)
  await stream.writeSSE({
    event: "error",
    data: JSON.stringify({
      error: { message: apiError.message, type: apiError.type },
    }),
  })
}

async function consumeStream(
  stream: SSEStreamingApi,
  options: HandlerOptions,
  completionId: string,
): Promise<{
  sawDone: boolean
  prevChunk: ExpectedCompletionChunk | undefined
}> {
  let prevChunk: ExpectedCompletionChunk | undefined

  for await (const message of options.stream) {
    if (options.signal.aborted) break
    if (message.data === undefined) continue

    if (message.data === "[DONE]") {
      await writeDone(stream, prevChunk)
      return { sawDone: true, prevChunk: undefined }
    }

    const event = parseUpstreamEvent(message.data)
    if (event.kind !== "text") continue
    if (prevChunk !== undefined) await writeChunk(stream, prevChunk)
    prevChunk = buildChunk(completionId, options.model, event.chunk)
  }

  return { sawDone: false, prevChunk }
}

async function pumpStream(
  stream: SSEStreamingApi,
  options: HandlerOptions,
): Promise<void> {
  const completionId = globalThis.crypto.randomUUID()

  stream.onAbort(() => {
    options.abort()
  })

  try {
    const { sawDone, prevChunk } = await consumeStream(
      stream,
      options,
      completionId,
    )
    if (!sawDone && !options.signal.aborted) {
      if (prevChunk !== undefined) await writeChunk(stream, prevChunk)
      await writeStreamError(
        stream,
        new UpstreamResponseError("Upstream chat stream ended without [DONE]"),
        options.signal,
      )
    }
  } catch (error) {
    await writeStreamError(stream, error, options.signal)
  } finally {
    if (options.signal.aborted) {
      options.abort()
      await options.stream.return(undefined).catch(() => {})
    }
    options.cleanup()
  }
}

export function handleStreaming(options: HandlerOptions) {
  return streamSSE(options.c, async (stream) => {
    await pumpStream(stream, options)
  })
}
