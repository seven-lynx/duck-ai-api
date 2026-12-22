import { events, type ServerSentEventMessage } from "fetch-event-stream"

import type { ParsedImage } from "~/lib/images"
import type { ModelId } from "~/lib/models"
import type { UpstreamClient } from "~/services/upstream/client"

import { UPSTREAM_FE_VERSION } from "~/lib/constants"
import { UpstreamResponseError, errorFromUpstreamResponse } from "~/lib/errors"
import { createCookie } from "~/lib/headers"
import {
  SessionNotFoundError,
  type Session,
  type SessionRefreshBudget,
} from "~/lib/sessions"
import { state } from "~/lib/state"
import { getVqdToken } from "~/services/status/service"
import { getUpstreamClient } from "~/services/upstream/instance"

export const DEFAULT_SESSION_ID = "default"

export interface ChatCompletionOptions {
  signal?: AbortSignal
  sessionId?: string
  refreshBudget?: SessionRefreshBudget
  /** Ask the upstream to expose its GenerateImage tool (image route). */
  imageGeneration?: boolean
}

export interface ChatCompletionResult {
  headers: Headers
  stream: AsyncGenerator<ServerSentEventMessage, void, unknown>
}

function ensureSession(
  client: UpstreamClient,
  sessionId: string,
): Promise<Session> {
  const existing = client.sessions.get(sessionId)
  if (existing !== undefined) return Promise.resolve(existing)

  return getVqdToken().then((token) => client.sessions.create(token, sessionId))
}

interface UpstreamChatPayload {
  model: ModelId
  metadata: Record<string, never>
  messages: Array<{
    role: "user" | "assistant"
    content: Array<{ type: "text"; text: string }>
  }>
  canUseTools: boolean
  reasoningEffort: "none"
  canUseApproxLocation: boolean
  canDelegateImageGeneration: boolean
  canUseWebSearch: boolean
  canUploadFiles: boolean
}

/** Translates the wrapper's message list into the current duck.ai request shape. */
export function toUpstreamChatPayload(
  payload: ChatCompletionPayload,
  imageGeneration = false,
): UpstreamChatPayload {
  return {
    model: payload.model,
    metadata: {},
    messages: payload.messages.map((message) => ({
      role: message.role,
      content: [{ type: "text", text: message.content }],
    })),
    canUseTools: imageGeneration,
    reasoningEffort: "none",
    canUseApproxLocation: false,
    canDelegateImageGeneration: imageGeneration,
    canUseWebSearch: false,
    canUploadFiles: false,
  }
}

function featureSignalsHeader(): string {
  return Buffer.from(
    JSON.stringify({ start: Date.now(), events: [], end: 0 }),
    "utf8",
  ).toString("base64")
}

function buildChatHeaders(session: Session): Record<string, string> {
  return {
    ...state.headers,
    accept: "text/event-stream",
    "content-type": "application/json",
    "x-fe-version": UPSTREAM_FE_VERSION,
    "x-fe-signals": featureSignalsHeader(),
    [session.tokenHeader]: session.token,
    cookie: createCookie({ dcs: state.dcs, dcm: state.dcm }),
  }
}

export async function chatCompletion(
  payload: ChatCompletionPayload,
  options: ChatCompletionOptions = {},
): Promise<ChatCompletionResult> {
  const client = getUpstreamClient()
  const sessionId = options.sessionId ?? DEFAULT_SESSION_ID
  await ensureSession(client, sessionId)

  const run = () =>
    client.requestWithSession("/chat", {
      sessionId,
      init: (session) => ({
        method: "POST",
        headers: buildChatHeaders(session),
        body: JSON.stringify(
          toUpstreamChatPayload(payload, options.imageGeneration === true),
        ),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      }),
      refresh: () => getVqdToken(),
      refreshBudget: options.refreshBudget,
    })

  let result: Awaited<ReturnType<typeof run>>
  try {
    result = await run()
  } catch (error) {
    if (!(error instanceof SessionNotFoundError)) throw error
    // The session expired or was evicted between the check and the request: recreate it once.
    const token = await getVqdToken()
    client.sessions.create(token, sessionId)
    result = await run()
  }

  const { response } = result
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw errorFromUpstreamResponse(response, "Upstream chat request")
  }

  return {
    headers: response.headers,
    stream: events(response, options.signal),
  }
}

export type ParsedUpstreamEvent =
  | { kind: "text"; chunk: ChatCompletionChunk }
  | { kind: "image"; image: ParsedImage }
  | { kind: "control" }

function normalizeCreated(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return Math.floor(Date.now() / 1000)
  }
  // Current upstream chunks carry milliseconds; OpenAI clients expect seconds.
  return value > 1_000_000_000_000 ? Math.floor(value / 1000) : value
}

function imageFromRecord(
  record: Record<string, unknown>,
): ParsedImage | undefined {
  if (record.name !== "generate-image") return undefined
  const data = record.data
  if (typeof data !== "object" || data === null) return undefined
  const fields = data as Record<string, unknown>
  if (fields.status !== "success") return undefined
  if (typeof fields.b64Image !== "string" || fields.b64Image === "") {
    return undefined
  }
  const format =
    typeof fields.format === "string" && fields.format.trim() !== "" ?
      fields.format.trim().toLowerCase()
    : "png"
  const normalizedFormat = format === "jpg" ? "jpeg" : format
  const mimeType = `image/${normalizedFormat}`
  return {
    kind: "base64",
    mimeType,
    base64: fields.b64Image,
    dataUri: `data:${mimeType};base64,${fields.b64Image}`,
  }
}

function parseJsonRecord(data: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(data)
  } catch (error) {
    throw new UpstreamResponseError("Upstream chat chunk was not valid JSON", {
      cause: error,
    })
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new UpstreamResponseError(
      "Upstream chat chunk had an unexpected shape",
    )
  }
  return parsed as Record<string, unknown>
}

function isControlRole(role: unknown): boolean {
  return role === "tool-invocation" || role === "tool-result"
}

/** Classifies one upstream SSE data payload. Control events are ignored by text routes. */
export function parseUpstreamEvent(data: string): ParsedUpstreamEvent {
  if (data.startsWith("[") && data.endsWith("]")) {
    return { kind: "control" }
  }
  const record = parseJsonRecord(data)
  if (typeof record.message === "string") {
    return {
      kind: "text",
      chunk: {
        role: "assistant",
        message: record.message,
        created: normalizeCreated(record.created),
        action: "success",
      },
    }
  }
  if (record.role === "ui-component") {
    const image = imageFromRecord(record)
    return image === undefined ? { kind: "control" } : { kind: "image", image }
  }
  if (isControlRole(record.role)) return { kind: "control" }
  throw new UpstreamResponseError("Upstream chat chunk had an unexpected shape")
}

export function parseChatChunk(data: string): ChatCompletionChunk {
  const event = parseUpstreamEvent(data)
  if (event.kind === "text") return event.chunk
  throw new UpstreamResponseError("Upstream chat chunk had an unexpected shape")
}

export interface CollectedChatContent {
  text: string
  images: Array<ParsedImage>
}

/** Collects text deltas and generated images until `[DONE]` or end of stream. */
export async function collectChatContent(
  stream: AsyncGenerator<ServerSentEventMessage, void, unknown>,
): Promise<CollectedChatContent> {
  let text = ""
  const images: Array<ParsedImage> = []
  for await (const message of stream) {
    if (message.data === undefined) continue
    if (message.data === "[DONE]") break
    const event = parseUpstreamEvent(message.data)
    if (event.kind === "text") text += event.chunk.message
    else if (event.kind === "image") images.push(event.image)
  }
  return { text, images }
}

/** Collects every text delta until `[DONE]` or end of stream. */
export async function collectChatText(
  stream: AsyncGenerator<ServerSentEventMessage, void, unknown>,
): Promise<string> {
  return (await collectChatContent(stream)).text
}

export async function chatCompletionContent(
  payload: ChatCompletionPayload,
  options: ChatCompletionOptions = {},
): Promise<CollectedChatContent> {
  const { stream } = await chatCompletion(payload, options)
  return collectChatContent(stream)
}

export async function chatCompletionText(
  payload: ChatCompletionPayload,
  options: ChatCompletionOptions = {},
): Promise<string> {
  return (await chatCompletionContent(payload, options)).text
}

export interface ChatCompletionPayload {
  model: ModelId
  messages: Array<{
    role: "user" | "assistant"
    content: string
  }>
}

export type ChatCompletionChunk = {
  role: "assistant"
  message: string
  /**
   * Unix timestamp
   */
  created: number
  action: "success"
}
