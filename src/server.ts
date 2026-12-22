import { Hono } from "hono"
import { cors } from "hono/cors"
import { logger } from "hono/logger"

import { MAX_CONCURRENT_REQUESTS } from "./lib/constants"
import { MODELS } from "./lib/models"
import { VERSION } from "./lib/version"
import { completionRoutes } from "./routes/chat-completions/route"
import { imageRoutes } from "./routes/images/route"
import { modelRoutes } from "./routes/models/route"

export const server = new Hono()

server.use(logger())
server.use(cors())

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
