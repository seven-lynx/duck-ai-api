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

export interface FakeUpstreamOptions {
  vqd?: string
  chunks?: Array<FakeChunk>
  statusCode?: number
}

export interface FakeUpstream {
  url: string
  origin: string
  port: number
  requests: Array<RecordedRequest>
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

function writeStatus(
  res: ServerResponse,
  statusCode: number,
  vqd: string,
): void {
  res.writeHead(statusCode, {
    "content-type": "application/json",
    "x-vqd-4": vqd,
  })
  res.end(JSON.stringify({ status: "ok" }))
}

function writeChat(res: ServerResponse, chunks: Array<FakeChunk>): void {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  })
  for (const chunk of chunks) {
    res.write(`data: ${JSON.stringify(chunk)}\n\n`)
  }
  res.write("data: [DONE]\n\n")
  res.end()
}

interface RequestContext {
  requests: Array<RecordedRequest>
  options: Required<FakeUpstreamOptions>
}

function handleRequest(
  context: RequestContext,
  req: IncomingMessage,
  res: ServerResponse,
): void {
  const url = new URL(req.url ?? "/", "http://127.0.0.1")
  let body = ""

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
      writeStatus(res, context.options.statusCode, context.options.vqd)
      return
    }

    if (req.method === "POST" && url.pathname === "/duckchat/v1/chat") {
      writeChat(res, context.options.chunks)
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
 * recorded, status answers with an x-vqd-4 header and chat answers with an SSE stream.
 */
export async function startFakeUpstream(
  options: FakeUpstreamOptions = {},
): Promise<FakeUpstream> {
  const resolved: Required<FakeUpstreamOptions> = {
    vqd: options.vqd ?? "fake-vqd-4",
    chunks: options.chunks ?? DEFAULT_CHUNKS,
    statusCode: options.statusCode ?? 200,
  }
  const requests: Array<RecordedRequest> = []
  const context: RequestContext = { requests, options: resolved }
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
