import { events, type ServerSentEventMessage } from "fetch-event-stream"

import type { ModelId } from "~/lib/models"
import type { UpstreamClient } from "~/services/upstream/client"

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
        headers: {
          ...state.headers,
          accept: "text/event-stream",
          "content-type": "application/json",
          [session.tokenHeader]: session.token,
          cookie: createCookie({
            dcs: state.dcs,
            dcm: state.dcm,
          }),
        },
        body: JSON.stringify(payload),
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

export function parseChatChunk(data: string): ChatCompletionChunk {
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

  const record = parsed as Partial<ChatCompletionChunk>
  if (typeof record.message !== "string") {
    throw new UpstreamResponseError(
      "Upstream chat chunk had an unexpected shape",
    )
  }

  return {
    role: "assistant",
    message: record.message,
    created:
      typeof record.created === "number" ?
        record.created
      : Math.floor(Date.now() / 1000),
    action: "success",
  }
}

/** Collects every text delta until `[DONE]` or end of stream. */
export async function collectChatText(
  stream: AsyncGenerator<ServerSentEventMessage, void, unknown>,
): Promise<string> {
  let text = ""
  for await (const message of stream) {
    if (message.data === undefined) continue
    if (message.data === "[DONE]") break
    text += parseChatChunk(message.data).message
  }
  return text
}

export async function chatCompletionText(
  payload: ChatCompletionPayload,
  options: ChatCompletionOptions = {},
): Promise<string> {
  const { stream } = await chatCompletion(payload, options)
  return collectChatText(stream)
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
