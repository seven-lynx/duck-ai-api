import { Hono } from "hono"
import { cors } from "hono/cors"

import { getConfig } from "./config"
import { bearerAuth } from "./lib/auth"
import { renderMetrics } from "./lib/metrics"
import { MODELS } from "./lib/models"
import { requestLogger } from "./lib/request-log"
import { VERSION } from "./lib/version"
import { completionRoutes } from "./routes/chat-completions/route"
import { imageRoutes } from "./routes/images/route"
import { modelRoutes } from "./routes/models/route"
import { getPoolHealth } from "./services/status/service"
import { getUpstreamClient } from "./services/upstream/instance"

export const server = new Hono()

server.use(requestLogger())
server.use(
  cors({
    origin: (origin) => {
      const allowed = getConfig().corsOrigins ?? []
      return allowed.includes(origin) ? origin : null
    },
    allowMethods: ["GET", "POST", "OPTIONS"],
    allowHeaders: ["Authorization", "Content-Type"],
    exposeHeaders: ["x-request-id", "Retry-After"],
    maxAge: 600,
  }),
)
server.use(bearerAuth())

server.get("/", (c) => c.text("Server running"))

server.get("/health", (c) => {
  try {
    const client = getUpstreamClient()
    return c.json({
      status: "ok",
      version: VERSION,
      modelCount: MODELS.data.length,
      queueDepth: client.queueDepth,
      queueMax: client.maxRequests,
      pool: getPoolHealth(),
    })
  } catch {
    return c.json(
      {
        error: {
          message: "Health check failed",
          type: "server_error",
        },
      },
      503,
    )
  }
})

server.get("/metrics", (c) => {
  const client = getUpstreamClient()
  const body = renderMetrics({
    activeRequests: client.activeRequests,
    queueDepth: client.queueDepth,
    maxConcurrent: client.maxRequests,
    maxQueued: client.maxQueuedRequests,
    sessions: client.sessions.size,
    maxSessions: client.sessions.capacity,
    sessionTtlSeconds: Math.ceil(client.sessions.expirationMs / 1000),
  })
  return c.body(body, 200, {
    "content-type": "text/plain; version=0.0.4; charset=utf-8",
    "cache-control": "no-store",
  })
})

server.route("/chat/completions", completionRoutes)
server.route("/images/generations", imageRoutes)
server.route("/models", modelRoutes)

// Compatibility with tools that expect v1/ prefix
server.route("/v1/chat/completions", completionRoutes)
server.route("/v1/images/generations", imageRoutes)
server.route("/v1/models", modelRoutes)
