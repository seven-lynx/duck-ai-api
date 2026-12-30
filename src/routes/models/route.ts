import { Hono } from "hono"

import { MODELS } from "~/lib/models"
import { poolModelEntries } from "~/lib/pool-models"

export const modelRoutes = new Hono()

modelRoutes.get("/", (c) => {
  try {
    return c.json({
      object: "list" as const,
      data: [...MODELS.data, ...poolModelEntries()],
    })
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
