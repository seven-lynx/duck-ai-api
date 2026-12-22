import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import test, { type TestContext } from "node:test"
import { fileURLToPath } from "node:url"

import {
  ConfigError,
  DEFAULT_CONFIG,
  isLoopbackHost,
  loadConfig,
} from "../src/config.ts"

const DIST_ENTRY = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "dist",
  "main.js",
)

const ENV_KEYS = new Set([
  "DUCK_API_HOST",
  "DUCK_API_PORT",
  "DUCK_API_VERBOSE",
  "DUCK_API_BASE_URL",
  "DUCK_API_CONFIG",
  "DUCK_API_KEY",
  "DUCK_API_CORS_ORIGINS",
])

function makeTempDir(t: TestContext): string {
  const dir = mkdtempSync(path.join(tmpdir(), "duck-ai-api-"))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !ENV_KEYS.has(key)),
  )
  return { ...env, ...extra }
}

void test("uses loopback defaults", (t: TestContext) => {
  const cwd = makeTempDir(t)

  assert.deepEqual(loadConfig({ cwd, env: {} }), DEFAULT_CONFIG)
  assert.equal(DEFAULT_CONFIG.host, "127.0.0.1")
  assert.equal(DEFAULT_CONFIG.port, 4141)
  assert.equal(DEFAULT_CONFIG.verbose, false)
})

void test("reads env vars", (t: TestContext) => {
  const cwd = makeTempDir(t)

  const config = loadConfig({
    cwd,
    env: {
      DUCK_API_HOST: "localhost",
      DUCK_API_PORT: "5050",
      DUCK_API_VERBOSE: "true",
      DUCK_API_BASE_URL: "http://127.0.0.1:9000/duckchat/v1/",
    },
  })

  assert.deepEqual(config, {
    host: "localhost",
    port: 5050,
    verbose: true,
    baseUrl: "http://127.0.0.1:9000/duckchat/v1",
  })
})

void test("reads a config file and merges env and overrides", (t: TestContext) => {
  const cwd = makeTempDir(t)
  const configFile = path.join(cwd, "custom.json")
  writeFileSync(
    configFile,
    JSON.stringify({
      host: "127.0.0.2",
      port: 6000,
      verbose: true,
      baseUrl: "http://127.0.0.1:7000/duckchat/v1/",
    }),
  )

  const fromFile = loadConfig({
    cwd,
    env: { DUCK_API_CONFIG: configFile },
  })
  assert.deepEqual(fromFile, {
    host: "127.0.0.2",
    port: 6000,
    verbose: true,
    baseUrl: "http://127.0.0.1:7000/duckchat/v1",
  })

  const fromEnv = loadConfig({
    cwd,
    env: { DUCK_API_CONFIG: configFile, DUCK_API_PORT: "6001" },
  })
  assert.equal(fromEnv.port, 6001)
  assert.equal(fromEnv.host, "127.0.0.2")

  const withOverrides = loadConfig({
    cwd,
    env: { DUCK_API_CONFIG: configFile, DUCK_API_PORT: "6001" },
    configPath: configFile,
    overrides: { host: "localhost", port: "6002", verbose: false },
  })
  assert.deepEqual(withOverrides, {
    host: "localhost",
    port: 6002,
    verbose: false,
    baseUrl: "http://127.0.0.1:7000/duckchat/v1",
  })
})

void test("reads duck-ai-api.config.json from the working directory", (t: TestContext) => {
  const cwd = makeTempDir(t)
  writeFileSync(
    path.join(cwd, "duck-ai-api.config.json"),
    JSON.stringify({ port: 6100, baseUrl: "https://example.test/duckchat/v1" }),
  )

  const config = loadConfig({ cwd, env: {} })

  assert.equal(config.port, 6100)
  assert.equal(config.baseUrl, "https://example.test/duckchat/v1")
  assert.equal(config.host, "127.0.0.1")
})

void test("rejects invalid config values", (t: TestContext) => {
  const cwd = makeTempDir(t)

  assert.throws(
    () => loadConfig({ cwd, env: { DUCK_API_PORT: "abc" } }),
    ConfigError,
  )
  assert.throws(
    () => loadConfig({ cwd, env: { DUCK_API_PORT: "70000" } }),
    /port/,
  )
  assert.throws(
    () => loadConfig({ cwd, env: { DUCK_API_VERBOSE: "maybe" } }),
    /boolean/,
  )
  assert.throws(
    () => loadConfig({ cwd, env: { DUCK_API_BASE_URL: "not a url" } }),
    /URL/,
  )
  assert.throws(
    () => loadConfig({ cwd, env: { DUCK_API_CONFIG: "missing.json" } }),
    /cannot read/,
  )

  const badJson = path.join(cwd, "bad.json")
  writeFileSync(badJson, "{")
  assert.throws(
    () => loadConfig({ cwd, env: { DUCK_API_CONFIG: badJson } }),
    /JSON/,
  )

  const arrayJson = path.join(cwd, "array.json")
  writeFileSync(arrayJson, "[]")
  assert.throws(
    () => loadConfig({ cwd, env: { DUCK_API_CONFIG: arrayJson } }),
    /JSON object/,
  )
})

void test("guards that the host is loopback", (t: TestContext) => {
  const cwd = makeTempDir(t)

  for (const host of [
    "127.0.0.1",
    "127.1.2.3",
    "localhost",
    "LOCALHOST",
    "::1",
    "[::1]",
  ]) {
    assert.equal(isLoopbackHost(host), true, host)
  }

  for (const host of ["0.0.0.0", "::", "192.168.1.2", "example.com", ""]) {
    assert.equal(isLoopbackHost(host), false, host)
    assert.throws(
      () => loadConfig({ cwd, env: { DUCK_API_HOST: host } }),
      ConfigError,
      host,
    )
  }
})

void test("--print-config prints resolved JSON and exits 0", (t: TestContext) => {
  const cwd = makeTempDir(t)
  const configFile = path.join(cwd, "print.json")
  writeFileSync(configFile, JSON.stringify({ port: 5001, verbose: true }))

  const result = spawnSync(
    process.execPath,
    [
      DIST_ENTRY,
      "--print-config",
      "--config",
      configFile,
      "--host",
      "localhost",
    ],
    {
      cwd,
      encoding: "utf8",
      env: cleanEnv({ DUCK_API_PORT: "5002" }),
    },
  )

  assert.equal(result.status, 0, result.stderr)
  const parsed: unknown = JSON.parse(result.stdout)
  assert.deepEqual(parsed, {
    host: "localhost",
    port: 5002,
    verbose: true,
    baseUrl: DEFAULT_CONFIG.baseUrl,
  })
  assert.equal(result.stdout.includes("Server started"), false)
})

void test("--print-config honors direct --port and --verbose flags", (t: TestContext) => {
  const cwd = makeTempDir(t)

  const result = spawnSync(
    process.execPath,
    [DIST_ENTRY, "--print-config", "--port", "5055", "--verbose"],
    { cwd, encoding: "utf8", env: cleanEnv() },
  )

  assert.equal(result.status, 0, result.stderr)
  const parsed = JSON.parse(result.stdout) as {
    host: string
    port: number
    verbose: boolean
  }
  assert.equal(parsed.port, 5055)
  assert.equal(parsed.verbose, true)
  assert.equal(parsed.host, "127.0.0.1")
})

void test("--print-config rejects a non-loopback host", (t: TestContext) => {
  const cwd = makeTempDir(t)

  const result = spawnSync(
    process.execPath,
    [DIST_ENTRY, "--print-config", "--host", "0.0.0.0"],
    { cwd, encoding: "utf8", env: cleanEnv() },
  )

  assert.notEqual(result.status, 0)
  assert.match(`${result.stdout}${result.stderr}`, /loopback/)
  assert.equal(result.stdout.includes('"host"'), false)
})

void test("reads optional apiKey and CORS origins from env and file", (t: TestContext) => {
  const cwd = makeTempDir(t)

  const fromEnv = loadConfig({
    cwd,
    env: {
      DUCK_API_KEY: "local-secret",
      DUCK_API_CORS_ORIGINS: "http://localhost:5173, https://app.example.test/",
    },
  })
  assert.equal(fromEnv.apiKey, "local-secret")
  assert.deepEqual(fromEnv.corsOrigins, [
    "http://localhost:5173",
    "https://app.example.test",
  ])

  const configFile = path.join(cwd, "safety.json")
  writeFileSync(
    configFile,
    JSON.stringify({
      apiKey: "file-secret",
      corsOrigins: ["http://localhost:3000/"],
    }),
  )
  const fromFile = loadConfig({
    cwd,
    env: { DUCK_API_CONFIG: configFile },
  })
  assert.equal(fromFile.apiKey, "file-secret")
  assert.deepEqual(fromFile.corsOrigins, ["http://localhost:3000"])
})

void test("rejects malformed apiKey and CORS origins", (t: TestContext) => {
  const cwd = makeTempDir(t)

  assert.throws(
    () => loadConfig({ cwd, env: { DUCK_API_KEY: "   " } }),
    ConfigError,
  )
  for (const bad of [
    "not a url",
    "ftp://localhost:5173",
    "http://user:pass@localhost:5173",
    "http://localhost:5173/path",
  ]) {
    assert.throws(
      () => loadConfig({ cwd, env: { DUCK_API_CORS_ORIGINS: bad } }),
      ConfigError,
      bad,
    )
  }
  assert.throws(
    () =>
      loadConfig({
        cwd,
        env: { DUCK_API_CORS_ORIGINS: "http://localhost:5173, bad" },
      }),
    ConfigError,
  )
})

void test("--print-config redacts a configured apiKey", (t: TestContext) => {
  const cwd = makeTempDir(t)

  const result = spawnSync(process.execPath, [DIST_ENTRY, "--print-config"], {
    cwd,
    encoding: "utf8",
    env: cleanEnv({ DUCK_API_KEY: "do-not-print" }),
  })

  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.includes("do-not-print"), false)
  const parsed = JSON.parse(result.stdout) as { apiKey: string }
  assert.equal(parsed.apiKey, "[redacted]")
})
