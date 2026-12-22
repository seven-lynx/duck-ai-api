import { Hono } from "hono"

import { MODELS } from "~/lib/models"

export const modelRoutes = new Hono()

modelRoutes.get("/", (c) => {
  try {
    return c.json(MODELS)
  } catch {
    return c.json(
      {
        error: {
          message: "Model catalogue unavailable",
          type: "server_error",
        },
      },
      503,
    )
  }
})
