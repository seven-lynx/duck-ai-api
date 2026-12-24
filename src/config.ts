import { existsSync, readFileSync } from "node:fs"
import path from "node:path"

import type { PoolConfig } from "./lib/pool-providers"

import { DEFAULT_BASE_URL } from "./lib/constants"
import { parsePoolConfig } from "./lib/pool-providers"

export interface AppConfig {
  host: string
  port: number
  verbose: boolean
  baseUrl: string
  apiKey?: string
  corsOrigins?: Array<string>
  pool?: PoolConfig
}

export interface ConfigOverrides {
  host?: string
  port?: number | string
  verbose?: boolean
  baseUrl?: string
  apiKey?: string
  corsOrigins?: Array<string> | string
}

export interface LoadConfigOptions {
  cwd?: string
  env?: Record<string, string | undefined>
  configPath?: string
  overrides?: ConfigOverrides
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ConfigError"
  }
}

export const DEFAULT_CONFIG: AppConfig = {
  host: "127.0.0.1",
  port: 4141,
  verbose: false,
  baseUrl: DEFAULT_BASE_URL,
}

const CONFIG_FILE_NAME = "duck-ai-api.config.json"

export function isLoopbackHost(host: string): boolean {
  const value = host
    .trim()
    .toLowerCase()
    .replaceAll(/^\[|\]$/g, "")
  if (value === "localhost" || value === "::1") return true

  const parts = value.split(".")
  if (parts.length !== 4 || parts[0] !== "127") return false
  return parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
}

export function assertLoopbackHost(host: string): void {
  if (!isLoopbackHost(host)) {
    throw new ConfigError(
      `host must be a loopback address (localhost, 127.0.0.0/8 or ::1), got ${JSON.stringify(host)}`,
    )
  }
}

function parseString(value: unknown, source: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ConfigError(`${source}: expected a non-empty string`)
  }
  return value.trim()
}

function parseBoolean(value: unknown, source: string): boolean {
  if (typeof value === "boolean") return value
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase()
    if (["1", "on", "true", "yes"].includes(normalized)) return true
    if (["0", "false", "no", "off"].includes(normalized)) return false
  }
  throw new ConfigError(
    `${source}: expected a boolean, got ${JSON.stringify(value)}`,
  )
}

function parsePort(value: unknown, source: string): number {
  const port =
    typeof value === "string" && value.trim() !== "" ? Number(value) : value
  if (
    typeof port !== "number"
    || !Number.isInteger(port)
    || port < 0
    || port > 65535
  ) {
    throw new ConfigError(
      `${source}: expected an integer port between 0 and 65535, got ${JSON.stringify(value)}`,
    )
  }
  return port
}

function parseBaseUrl(value: unknown, source: string): string {
  const text = parseString(value, source)
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new ConfigError(
      `${source}: expected a valid URL, got ${JSON.stringify(value)}`,
    )
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ConfigError(
      `${source}: expected an http(s) URL, got ${JSON.stringify(value)}`,
    )
  }
  return text.replace(/\/+$/, "")
}

function parseOrigin(value: unknown, source: string): string {
  const text = parseString(value, source)
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new ConfigError(
      `${source}: expected a valid origin URL, got ${JSON.stringify(value)}`,
    )
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ConfigError(
      `${source}: expected an http(s) origin, got ${JSON.stringify(value)}`,
    )
  }
  if (url.username !== "" || url.password !== "") {
    throw new ConfigError(`${source}: an origin must not include credentials`)
  }
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
    throw new ConfigError(
      `${source}: expected a bare origin like https://localhost:5173, got ${JSON.stringify(value)}`,
    )
  }
  return url.origin
}

function parseCorsOrigins(value: unknown, source: string): Array<string> {
  let items: Array<unknown>
  if (Array.isArray(value)) {
    items = value
  } else if (typeof value === "string") {
    items = value
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item !== "")
  } else {
    throw new ConfigError(
      `${source}: expected a list of origins or a comma-separated string`,
    )
  }

  const origins: Array<string> = []
  for (const item of items) {
    const origin = parseOrigin(item, source)
    if (!origins.includes(origin)) origins.push(origin)
  }
  return origins
}

function parseConfigData(
  data: Record<string, unknown>,
  source: string,
): Partial<AppConfig> {
  const result: Partial<AppConfig> = {}
  if (data.host !== undefined) {
    result.host = parseString(data.host, `${source}: host`)
  }
  if (data.port !== undefined) {
    result.port = parsePort(data.port, `${source}: port`)
  }
  if (data.verbose !== undefined) {
    result.verbose = parseBoolean(data.verbose, `${source}: verbose`)
  }
  if (data.baseUrl !== undefined) {
    result.baseUrl = parseBaseUrl(data.baseUrl, `${source}: baseUrl`)
  }
  if (data.apiKey !== undefined) {
    result.apiKey = parseString(data.apiKey, `${source}: apiKey`)
  }
  if (data.corsOrigins !== undefined) {
    result.corsOrigins = parseCorsOrigins(
      data.corsOrigins,
      `${source}: corsOrigins`,
    )
  }
  if (data.pool !== undefined) {
    try {
      result.pool = parsePoolConfig(data.pool, `${source}: pool`)
    } catch (error) {
      if (error instanceof Error) throw new ConfigError(error.message)
      throw error
    }
  }
  return result
}

function readConfigFile(filePath: string): Partial<AppConfig> {
  let text: string
  try {
    text = readFileSync(filePath, "utf8")
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new ConfigError(`cannot read config file ${filePath}: ${reason}`)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new ConfigError(`invalid JSON in config file ${filePath}: ${reason}`)
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ConfigError(`config file ${filePath}: expected a JSON object`)
  }

  return parseConfigData(parsed as Record<string, unknown>, filePath)
}

function readEnv(env: Record<string, string | undefined>): Partial<AppConfig> {
  const result: Partial<AppConfig> = {}
  if (env.DUCK_API_HOST !== undefined) {
    result.host = parseString(env.DUCK_API_HOST, "DUCK_API_HOST")
  }
  if (env.DUCK_API_PORT !== undefined) {
    result.port = parsePort(env.DUCK_API_PORT, "DUCK_API_PORT")
  }
  if (env.DUCK_API_VERBOSE !== undefined) {
    result.verbose = parseBoolean(env.DUCK_API_VERBOSE, "DUCK_API_VERBOSE")
  }
  if (env.DUCK_API_BASE_URL !== undefined) {
    result.baseUrl = parseBaseUrl(env.DUCK_API_BASE_URL, "DUCK_API_BASE_URL")
  }
  if (env.DUCK_API_KEY !== undefined) {
    result.apiKey = parseString(env.DUCK_API_KEY, "DUCK_API_KEY")
  }
  if (env.DUCK_API_CORS_ORIGINS !== undefined) {
    result.corsOrigins = parseCorsOrigins(
      env.DUCK_API_CORS_ORIGINS,
      "DUCK_API_CORS_ORIGINS",
    )
  }
  return result
}

function readOverrides(overrides: ConfigOverrides): Partial<AppConfig> {
  const result: Partial<AppConfig> = {}
  if (overrides.host !== undefined) {
    result.host = parseString(overrides.host, "--host")
  }
  if (overrides.port !== undefined) {
    result.port = parsePort(overrides.port, "--port")
  }
  if (overrides.verbose !== undefined) {
    result.verbose = parseBoolean(overrides.verbose, "--verbose")
  }
  if (overrides.baseUrl !== undefined) {
    result.baseUrl = parseBaseUrl(overrides.baseUrl, "baseUrl")
  }
  if (overrides.apiKey !== undefined) {
    result.apiKey = parseString(overrides.apiKey, "apiKey")
  }
  if (overrides.corsOrigins !== undefined) {
    result.corsOrigins = parseCorsOrigins(overrides.corsOrigins, "corsOrigins")
  }
  return result
}

export function loadConfig(options: LoadConfigOptions = {}): AppConfig {
  const cwd = options.cwd ?? process.cwd()
  const env = options.env ?? process.env
  const explicitPath = options.configPath ?? env.DUCK_API_CONFIG
  const defaultPath = path.join(cwd, CONFIG_FILE_NAME)

  let fileConfig: Partial<AppConfig> = {}
  if (explicitPath !== undefined && explicitPath.trim() !== "") {
    fileConfig = readConfigFile(path.resolve(cwd, explicitPath.trim()))
  } else if (existsSync(defaultPath)) {
    fileConfig = readConfigFile(defaultPath)
  }

  const config: AppConfig = {
    ...DEFAULT_CONFIG,
    ...fileConfig,
    ...readEnv(env),
    ...readOverrides(options.overrides ?? {}),
  }
  assertLoopbackHost(config.host)
  return config
}

let runtimeConfig: AppConfig | undefined

export function setConfig(config: AppConfig): void {
  assertLoopbackHost(config.host)
  runtimeConfig = config
}

export function getConfig(): AppConfig {
  runtimeConfig ??= loadConfig()
  return runtimeConfig
}

export function resetConfig(): void {
  runtimeConfig = undefined
}

export function redactConfig(config: AppConfig): AppConfig {
  if (config.apiKey === undefined) return config
  return { ...config, apiKey: "[redacted]" }
}
