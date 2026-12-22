#!/usr/bin/env node

import { defineCommand, runMain } from "citty"
import consola from "consola"
import { serve, type ServerHandler } from "srvx"

import {
  ConfigError,
  loadConfig,
  redactConfig,
  setConfig,
  type AppConfig,
  type ConfigOverrides,
} from "./config"
import { server } from "./server"

export function runServer(options: AppConfig) {
  setConfig(options)

  if (options.verbose) {
    consola.level = 5
    consola.info("Verbose logging enabled")
  }

  const displayHost =
    options.host.includes(":") ? `[${options.host}]` : options.host
  const serverUrl = `http://${displayHost}:${options.port}`
  consola.box(`Server started at ${serverUrl}`)

  serve({
    fetch: server.fetch as ServerHandler,
    port: options.port,
    hostname: options.host,
  })
}

const main = defineCommand({
  args: {
    port: {
      alias: "p",
      type: "string",
      description: "Port to listen on (default 4141)",
    },
    host: {
      alias: "h",
      type: "string",
      description: "Loopback host to bind (localhost, 127.0.0.0/8 or ::1)",
    },
    config: {
      alias: "c",
      type: "string",
      description: "Path to a JSON config file",
    },
    verbose: {
      alias: "v",
      type: "boolean",
      default: false,
      description: "Enable verbose logging",
    },
    "print-config": {
      type: "boolean",
      default: false,
      description: "Print the resolved configuration as JSON and exit",
    },
  },
  run({ args }) {
    const overrides: ConfigOverrides = {}
    if (args.port) overrides.port = args.port
    if (args.host) overrides.host = args.host
    if (args.verbose) overrides.verbose = true

    try {
      const config = loadConfig({
        env: process.env,
        configPath: args.config,
        overrides,
      })

      if (args["print-config"]) {
        process.stdout.write(
          `${JSON.stringify(redactConfig(config), null, 2)}\n`,
        )
        return
      }

      runServer(config)
    } catch (error) {
      if (error instanceof ConfigError) {
        consola.error(error.message)
        process.exitCode = 1
        return
      }
      throw error
    }
  },
})

await runMain(main)
