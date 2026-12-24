import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import test, { type TestContext } from "node:test"
import { fileURLToPath } from "node:url"

import { ConfigError, loadConfig, redactConfig } from "../src/config.ts"
import {
  PoolProviderError,
  getPoolProvider,
  isProviderConfigured,
  loadPoolProviders,
  readProviderCredentials,
} from "../src/lib/pool-providers.ts"

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
)
const MAIN_ENTRY = path.join(REPO_ROOT, "src", "main.ts")
const FAKE_TOKEN = "fake-cloudflare-token-never-echo"
const FAKE_ACCOUNT = "fake-account-id-never-echo"
const FAKE_POLLINATIONS_KEY = "fake-pollinations-key-never-echo"

const ENV_KEYS = new Set([
  "DUCK_API_HOST",
  "DUCK_API_PORT",
  "DUCK_API_VERBOSE",
  "DUCK_API_BASE_URL",
  "DUCK_API_CONFIG",
  "DUCK_API_KEY",
  "DUCK_API_CORS_ORIGINS",
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
  "POLLINATIONS_API_KEY",
])

function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !ENV_KEYS.has(key)),
  )
  return { ...env, ...extra }
}

function makeTempDir(t: TestContext): string {
  const dir = mkdtempSync(path.join(tmpdir(), "duck-ai-api-pool-"))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function writeJson(dir: string, name: string, body: unknown): string {
  const file = path.join(dir, name)
  writeFileSync(file, JSON.stringify(body))
  return file
}

function runPrintConfig(
  args: Array<string>,
  env: NodeJS.ProcessEnv,
): ReturnType<typeof spawnSync> {
  return spawnSync(
    process.execPath,
    ["--import", "tsx", MAIN_ENTRY, "--print-config", ...args],
    { cwd: REPO_ROOT, encoding: "utf8", env },
  )
}

void test("registry loads pollinations and cloudflare with the required metadata", () => {
  const providers = loadPoolProviders({ env: {} })
  assert.deepEqual(
    providers.map((provider) => provider.id),
    ["cloudflare", "pollinations"],
  )

  const pollinations = providers.find(
    (provider) => provider.id === "pollinations",
  )
  assert.ok(pollinations)
  assert.deepEqual(pollinations.capabilities, {
    chat: false,
    vision: false,
    image: true,
    video: false,
  })
  assert.equal(pollinations.tier, "official")
  assert.equal(pollinations.commercial, true)
  assert.equal(pollinations.watermark, false)
  assert.equal(pollinations.enabled, true)
  assert.equal(pollinations.priority, 5)
  assert.equal(pollinations.verified, "2026-12-23")
  assert.equal(pollinations.keyless, true)
  assert.deepEqual(pollinations.credentialEnv, [])

  const cloudflare = providers.find((provider) => provider.id === "cloudflare")
  assert.ok(cloudflare)
  assert.deepEqual(cloudflare.capabilities, {
    chat: false,
    vision: false,
    image: true,
    video: false,
  })
  assert.equal(cloudflare.tier, "official")
  assert.equal(cloudflare.commercial, true)
  assert.equal(cloudflare.watermark, false)
  assert.equal(cloudflare.enabled, true)
  assert.equal(cloudflare.priority, 1)
  assert.equal(cloudflare.verified, "2026-12-23")
  assert.equal(cloudflare.keyless, false)
  assert.deepEqual(cloudflare.credentialEnv, [
    "CLOUDFLARE_API_TOKEN",
    "CLOUDFLARE_ACCOUNT_ID",
  ])
})

void test("every provider record exposes metadata fields", () => {
  for (const provider of loadPoolProviders({ env: {} })) {
    assert.ok(provider.id.trim() !== "")
    assert.equal(typeof provider.commercial, "boolean")
    assert.equal(typeof provider.watermark, "boolean")
    assert.equal(typeof provider.enabled, "boolean")
    assert.ok(Number.isInteger(provider.priority))
    assert.match(provider.verified, /^\d{4}-\d{2}-\d{2}$/)
  }
})

void test("non-secret config policy overrides enabled and priority", (t: TestContext) => {
  const cwd = makeTempDir(t)
  const configFile = writeJson(cwd, "pool.json", {
    pool: {
      providers: {
        cloudflare: { enabled: false, priority: 9 },
        pollinations: { priority: 2 },
      },
    },
  })

  const config = loadConfig({ cwd, env: { DUCK_API_CONFIG: configFile } })
  assert.deepEqual(config.pool, {
    providers: {
      cloudflare: { enabled: false, priority: 9 },
      pollinations: { priority: 2 },
    },
  })

  const providers = loadPoolProviders({ policy: config.pool, env: {} })
  const cloudflare = providers.find((provider) => provider.id === "cloudflare")
  const pollinations = providers.find(
    (provider) => provider.id === "pollinations",
  )
  assert.ok(cloudflare)
  assert.ok(pollinations)
  assert.equal(cloudflare.enabled, false)
  assert.equal(cloudflare.priority, 9)
  assert.equal(pollinations.enabled, true)
  assert.equal(pollinations.priority, 2)

  assert.throws(
    () =>
      loadPoolProviders({
        policy: { providers: { doesNotExist: { enabled: true } } },
        env: {},
      }),
    PoolProviderError,
  )
})

void test("rejects malformed pool policy", (t: TestContext) => {
  const cwd = makeTempDir(t)
  const cases: Array<unknown> = [
    { pool: { providers: { cloudflare: { priority: "high" } } } },
    { pool: { providers: { cloudflare: { enabled: "maybe" } } } },
    { pool: { providers: [] } },
    { pool: { providers: { cloudflare: { turbo: true } } } },
    { pool: { apiKey: "nope" } },
  ]
  for (const [index, body] of cases.entries()) {
    const configFile = writeJson(cwd, `bad-${index}.json`, body)
    assert.throws(
      () => loadConfig({ cwd, env: { DUCK_API_CONFIG: configFile } }),
      ConfigError,
      `case ${index}`,
    )
  }
})

void test("credentials come from env only and never enter the records", () => {
  const env = {
    CLOUDFLARE_API_TOKEN: FAKE_TOKEN,
    CLOUDFLARE_ACCOUNT_ID: FAKE_ACCOUNT,
  }
  const providers = loadPoolProviders({ env })
  const cloudflare = providers.find((provider) => provider.id === "cloudflare")
  const pollinations = providers.find(
    (provider) => provider.id === "pollinations",
  )
  assert.ok(cloudflare)
  assert.ok(pollinations)

  assert.equal(cloudflare.configured, true)
  assert.equal(pollinations.configured, true)

  const serialized = JSON.stringify(providers)
  assert.equal(serialized.includes(FAKE_TOKEN), false)
  assert.equal(serialized.includes(FAKE_ACCOUNT), false)
  assert.equal("credentials" in cloudflare, false)

  assert.deepEqual(readProviderCredentials(cloudflare, env), {
    CLOUDFLARE_API_TOKEN: FAKE_TOKEN,
    CLOUDFLARE_ACCOUNT_ID: FAKE_ACCOUNT,
  })
  assert.equal(readProviderCredentials(cloudflare, {}), undefined)
  assert.equal(
    readProviderCredentials(cloudflare, { CLOUDFLARE_API_TOKEN: FAKE_TOKEN }),
    undefined,
  )
  assert.deepEqual(readProviderCredentials(pollinations, {}), {})
  assert.equal(isProviderConfigured(cloudflare, {}), false)
  assert.equal(isProviderConfigured(pollinations, {}), true)
  assert.equal(getPoolProvider("cloudflare", { env: {} })?.configured, false)
})

void test("secret-shaped provider fields are rejected without echoing the value", (t: TestContext) => {
  const cwd = makeTempDir(t)

  for (const [provider, secret] of [
    ["cloudflare", FAKE_TOKEN],
    ["pollinations", FAKE_POLLINATIONS_KEY],
  ] as const) {
    const file = writeJson(cwd, `secret-${provider}.json`, {
      pool: { providers: { [provider]: { token: secret } } },
    })
    let message = ""
    try {
      loadConfig({ cwd, env: { DUCK_API_CONFIG: file } })
    } catch (error) {
      assert.ok(error instanceof ConfigError)
      message = error.message
    }
    assert.match(message, /environment/)
    assert.equal(message.includes(secret), false, message)
  }

  let cloudflareMessage = ""
  try {
    const file = writeJson(cwd, "secret-cloudflare-key.json", {
      pool: { providers: { cloudflare: { apiKey: FAKE_TOKEN } } },
    })
    loadConfig({ cwd, env: { DUCK_API_CONFIG: file } })
  } catch (error) {
    assert.ok(error instanceof ConfigError)
    cloudflareMessage = error.message
  }
  assert.match(cloudflareMessage, /CLOUDFLARE_API_TOKEN/)
  assert.equal(cloudflareMessage.includes(FAKE_TOKEN), false, cloudflareMessage)
})

void test("--print-config prints pool policy and never echoes provider keys", (t: TestContext) => {
  const cwd = makeTempDir(t)
  const configFile = writeJson(cwd, "print.json", {
    pool: { providers: { cloudflare: { enabled: true, priority: 1 } } },
  })

  const result = runPrintConfig(
    ["--config", configFile],
    cleanEnv({
      CLOUDFLARE_API_TOKEN: FAKE_TOKEN,
      CLOUDFLARE_ACCOUNT_ID: FAKE_ACCOUNT,
      POLLINATIONS_API_KEY: FAKE_POLLINATIONS_KEY,
    }),
  )

  assert.equal(result.status, 0, String(result.stderr))
  const output = String(result.stdout)
  assert.equal(output.includes(FAKE_TOKEN), false, output)
  assert.equal(output.includes(FAKE_ACCOUNT), false, output)
  assert.equal(output.includes(FAKE_POLLINATIONS_KEY), false, output)
  const parsed = JSON.parse(output) as {
    pool?: { providers?: Record<string, unknown> }
  }
  assert.deepEqual(parsed.pool, {
    providers: { cloudflare: { enabled: true, priority: 1 } },
  })
})

void test("--print-config error path does not echo a fake key in config", (t: TestContext) => {
  const cwd = makeTempDir(t)
  const configFile = writeJson(cwd, "bad.json", {
    pool: { providers: { cloudflare: { apiKey: FAKE_TOKEN } } },
  })

  const result = runPrintConfig(
    ["--config", configFile],
    cleanEnv({ CLOUDFLARE_API_TOKEN: FAKE_TOKEN }),
  )

  assert.notEqual(result.status, 0)
  const output = `${String(result.stdout)}${String(result.stderr)}`
  assert.equal(output.includes(FAKE_TOKEN), false, output)
  assert.match(output, /CLOUDFLARE_API_TOKEN/)
})

void test("redactConfig keeps pool policy visible and redacts the local apiKey", () => {
  const pool = { providers: { cloudflare: { enabled: true, priority: 1 } } }
  const redacted = redactConfig({
    host: "127.0.0.1",
    port: 4141,
    verbose: false,
    baseUrl: "http://127.0.0.1:9000/duckchat/v1",
    apiKey: "local-secret",
    pool,
  })
  assert.equal(redacted.apiKey, "[redacted]")
  assert.deepEqual(redacted.pool, pool)
})
