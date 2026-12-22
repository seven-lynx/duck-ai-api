import { Hono } from "hono"
import { cors } from "hono/cors"

import { getConfig } from "./config"
import { bearerAuth } from "./lib/auth"
import { MAX_CONCURRENT_REQUESTS } from "./lib/constants"
import { MODELS } from "./lib/models"
import { requestLogger } from "./lib/request-log"
import { VERSION } from "./lib/version"
import { completionRoutes } from "./routes/chat-completions/route"
import { imageRoutes } from "./routes/images/route"
import { modelRoutes } from "./routes/models/route"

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

server.get("/health", (c) =>
  c.json({
    status: "ok",
    version: VERSION,
    modelCount: MODELS.data.length,
    queueDepth: 0,
    queueMax: MAX_CONCURRENT_REQUESTS,
  }),
)

server.route("/chat/completions", completionRoutes)
server.route("/images/generations", imageRoutes)
server.route("/models", modelRoutes)

// Compatibility with tools that expect v1/ prefix
server.route("/v1/chat/completions", completionRoutes)
server.route("/v1/images/generations", imageRoutes)
server.route("/v1/models", modelRoutes)
