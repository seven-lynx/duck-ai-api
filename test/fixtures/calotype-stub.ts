import type { TestContext } from "node:test"

import assert from "node:assert/strict"
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from "node:http"

import { startCalotypeBackend } from "../../fleet/calotype-backend.mjs"

export const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
export const PNG_BYTES = Buffer.from(PNG_BASE64, "base64")

export interface StubRequest {
  method: string | undefined
  url: string | undefined
  headers: IncomingHttpHeaders
  body: string
}

export interface StubReply {
  status?: number
  headers?: Record<string, string>
  body?: Buffer | string
}

export interface DuckStub {
  url: string
  requests: Array<StubRequest>
}

export interface Measurement {
  promptId: string
  model: string
  size: string
  ms: number
  bytes: number
  source: string
}

export interface Backend {
  url: string
  measurements: Array<Measurement>
  close: () => Promise<void>
}

export interface StatsBody {
  system: { comfyui_version: string }
  devices: Array<unknown>
}

export interface PromptBody {
  prompt_id: string
  number: number
}

export interface HistoryBody {
  [id: string]: {
    status: { completed: boolean }
    outputs: Record<string, { images: Array<{ filename: string }> }>
  }
}

export async function startDuckStub(
  t: TestContext,
  respond: (request: StubRequest) => StubReply,
): Promise<DuckStub> {
  const requests: Array<StubRequest> = []
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Array<Buffer> = []
    req.on("data", (chunk: Buffer) => {
      chunks.push(chunk)
    })
    req.on("end", () => {
      const request: StubRequest = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      }
      requests.push(request)
      const reply = respond(request)
      res.writeHead(reply.status ?? 200, {
        "content-type": "application/json",
        ...reply.headers,
      })
      res.end(reply.body ?? "")
    })
  })
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve)
  })
  const address = server.address()
  assert.ok(address !== null && typeof address === "object")
  t.after(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error)
          else resolve()
        })
      }),
  )
  return { url: `http://127.0.0.1:${address.port}/v1`, requests }
}

export interface BackendOptions {
  apiKey?: string
  model?: string
}

export async function startBackend(
  t: TestContext,
  respond: (request: StubRequest) => StubReply,
  options: BackendOptions = {},
): Promise<{ duck: DuckStub; backend: Backend }> {
  const duck = await startDuckStub(t, respond)
  const backend = (await startCalotypeBackend({
    port: 0,
    duckBaseUrl: duck.url,
    log: () => {},
    ...options,
  })) as unknown as Backend
  t.after(() => backend.close())
  return { duck, backend }
}

export function calotypeGraph(prompt: string, width = 1024, height = 1024) {
  return {
    positive: {
      class_type: "CLIPTextEncode",
      inputs: { text: prompt },
    },
    negative: {
      class_type: "CLIPTextEncode",
      inputs: { text: "" },
    },
    latent: {
      class_type: "EmptyFlux2LatentImage",
      inputs: { width, height, batch_size: 1 },
    },
    schedule: {
      class_type: "Flux2Scheduler",
      inputs: { steps: 4, width, height },
    },
    save: {
      class_type: "SaveImage",
      inputs: { filename_prefix: "calotype" },
    },
  }
}

export async function postJson(url: string, body: unknown): Promise<Response> {
  return await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
}

export function imageReply(): StubReply {
  return {
    body: JSON.stringify({
      created: 1,
      data: [{ b64_json: PNG_BASE64 }],
    }),
  }
}

export async function historyOf(
  backend: Backend,
  promptId: string,
): Promise<HistoryBody> {
  const response = await fetch(`${backend.url}/history/${promptId}`)
  return (await response.json()) as HistoryBody
}
