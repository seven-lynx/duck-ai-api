import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from "node:http"

export interface FakeChunk {
  role: "assistant"
  message: string
  created: number
  action: "success"
}

export interface RecordedRequest {
  method: string
  path: string
  headers: IncomingHttpHeaders
  body: string
}

export interface FakeChatResponse {
  status?: number
  headers?: Record<string, string>
  chunks?: Array<FakeChunk>
  rawEvents?: Array<string>
  delayMs?: number
}

export type FakeVqdHeader = "x-vqd-4" | "x-vqd-hash-1" | null

export interface FakeUpstreamOptions {
  vqd?: string
  vqdSequence?: Array<string>
  vqdHeader?: FakeVqdHeader
  chunks?: Array<FakeChunk>
  statusCode?: number
  chatResponses?: Array<FakeChatResponse>
  /**
   * Extra response headers on every upstream answer, including a `set-cookie`.
   * The acceptance probe test uses this to prove a cookie value cannot reach
   * stdout, so the fixture has to be able to send one.
   */
  headers?: Record<string, string>
}

export interface FakeUpstream {
  url: string
  origin: string
  port: number
  requests: Array<RecordedRequest>
  closedResponses: () => number
  close: () => Promise<void>
}

const DEFAULT_CHUNKS: Array<FakeChunk> = [
  {
    role: "assistant",
    message: "Hello",
    created: 1700000000,
    action: "success",
  },
  {
    role: "assistant",
    message: " world",
    created: 1700000000,
    action: "success",
  },
]

interface ResolvedOptions {
  vqdSequence: Array<string>
  vqdHeader: FakeVqdHeader
  chunks: Array<FakeChunk>
  statusCode: number
  chatResponses: Array<FakeChatResponse>
  headers: Record<string, string>
}

function resolveVqdHeader(header: FakeVqdHeader | undefined): FakeVqdHeader {
  if (header === undefined) return "x-vqd-4"
  return header
}

function writeStatus(
  res: ServerResponse,
  options: ResolvedOptions,
  vqd: string,
): void {
  res.writeHead(options.statusCode, {
    "content-type": "application/json",
    ...options.headers,
    ...(options.vqdHeader === null ? {} : { [options.vqdHeader]: vqd }),
  })
  res.end(JSON.stringify({ status: "ok" }))
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

interface WriteChatOptions {
  payloads: Array<string>
  headers: Record<string, string> | undefined
  delayMs: number
  isClosed: () => boolean
}

async function writeChat(
  res: ServerResponse,
  options: WriteChatOptions,
): Promise<void> {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
    ...options.headers,
  })
  for (const payload of options.payloads) {
    if (options.isClosed() || res.destroyed) return
    res.write(`data: ${payload}\n\n`)
    if (options.delayMs > 0) await sleep(options.delayMs)
  }
  if (!options.isClosed() && !res.destroyed) res.end()
}

interface RequestContext {
  requests: Array<RecordedRequest>
  options: ResolvedOptions
  statusCalls: { count: number }
  chatCalls: { count: number }
  closed: { count: number }
}

function chatResponseFor(context: RequestContext): FakeChatResponse {
  const index = context.chatCalls.count
  context.chatCalls.count += 1
  const list = context.options.chatResponses
  if (list.length === 0) return { status: 200, chunks: context.options.chunks }
  return list[Math.min(index, list.length - 1)]
}

function handleChat(
  context: RequestContext,
  res: ServerResponse,
  isClosed: () => boolean,
): void {
  const chosen = chatResponseFor(context)
  const status = chosen.status ?? 200
  if (status !== 200) {
    res.writeHead(status, {
      "content-type": "application/json",
      ...chosen.headers,
    })
    res.end(JSON.stringify({ error: "upstream error" }))
    return
  }

  const chunks = chosen.chunks ?? context.options.chunks
  const payloads =
    chosen.rawEvents !== undefined ?
      chosen.rawEvents
    : [...chunks.map((chunk) => JSON.stringify(chunk)), "[DONE]"]
  void writeChat(res, {
    payloads,
    headers: { ...context.options.headers, ...chosen.headers },
    delayMs: chosen.delayMs ?? 0,
    isClosed,
  })
}

function handleRequest(
  context: RequestContext,
  req: IncomingMessage,
  res: ServerResponse,
): void {
  const url = new URL(req.url ?? "/", "http://127.0.0.1")
  let body = ""
  let closed = false
  res.on("close", () => {
    if (!res.writableEnded) {
      context.closed.count++
      closed = true
    }
  })
  const isClosed = () => closed

  req.on("data", (chunk: Buffer) => {
    body += chunk.toString()
  })
  req.on("end", () => {
    context.requests.push({
      method: req.method ?? "",
      path: url.pathname,
      headers: req.headers,
      body,
    })

    if (req.method === "GET" && url.pathname === "/duckchat/v1/status") {
      const sequence = context.options.vqdSequence
      const vqd =
        sequence[Math.min(context.statusCalls.count, sequence.length - 1)]
      context.statusCalls.count += 1
      writeStatus(res, context.options, vqd)
      return
    }

    if (req.method === "POST" && url.pathname === "/duckchat/v1/chat") {
      handleChat(context, res, isClosed)
      return
    }

    res.writeHead(404, { "content-type": "application/json" })
    res.end(JSON.stringify({ error: "not found" }))
  })
}

/**
 * Start a local stand-in for duck.ai's /duckchat/v1 endpoints.
 *
 * Tests point the server at this fixture instead of the real upstream. Every request is
 * recorded, status answers with an x-vqd-4 header by default (or x-vqd-hash-1, or no
 * token header when `vqdHeader` is null) and chat answers with an SSE stream.
 * `vqdSequence` varies the token across refreshes and `chatResponses` varies status and
 * chunks per chat request, which is how refresh, retry and fallback paths are exercised.
 */
/** The options a start uses, with every default filled in and the token list checked. */
function resolveOptions(options: FakeUpstreamOptions): ResolvedOptions {
  const vqdSequence = options.vqdSequence ?? [options.vqd ?? "fake-vqd-4"]
  if (vqdSequence.length === 0) {
    throw new Error("vqdSequence must contain at least one token")
  }
  return {
    vqdSequence,
    vqdHeader: resolveVqdHeader(options.vqdHeader),
    chunks: options.chunks ?? DEFAULT_CHUNKS,
    statusCode: options.statusCode ?? 200,
    chatResponses: options.chatResponses ?? [],
    headers: options.headers ?? {},
  }
}

export async function startFakeUpstream(
  options: FakeUpstreamOptions = {},
): Promise<FakeUpstream> {
  const resolved = resolveOptions(options)
  const requests: Array<RecordedRequest> = []
  const context: RequestContext = {
    requests,
    options: resolved,
    statusCalls: { count: 0 },
    chatCalls: { count: 0 },
    closed: { count: 0 },
  }
  const server = createServer((req, res) => {
    handleRequest(context, req, res)
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      resolve()
    })
  })

  const address = server.address()
  const port = typeof address === "object" && address ? address.port : 0

  return {
    url: `http://127.0.0.1:${port}/duckchat/v1`,
    origin: `http://127.0.0.1:${port}`,
    port,
    requests,
    closedResponses: () => context.closed.count,
    close() {
      return new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error)
          else resolve()
        })
      })
    },
  }
}
