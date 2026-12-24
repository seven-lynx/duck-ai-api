import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import test, { type TestContext } from "node:test"
import { fileURLToPath } from "node:url"

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
)
const SCRIPT = path.join(REPO_ROOT, "scripts", "bench-pool.mjs")
const FIXTURE = path.join(REPO_ROOT, "test", "fixtures", "pool-mock.json")

const DATE = "2026-12-24T17:30:00Z"

interface Summary {
  rank: number | null
  provider: string
  model: string
  resolved_model: string
  tier: string
  commercial: boolean
  watermark: boolean
  runs: number
  ok: number
  failures: number
  rate_429: number
  timeouts: number
  errors: number
  ok_rate: number
  p50_ms: number | null
  p95_ms: number | null
  mean_bytes: number
  pacing_ms: number
  source: string
  date: string
}

interface Report {
  date: string
  source: string
  grid: { runs_per_provider: number }
  providers: Array<Summary>
  recommended: Array<string>
  excluded_paid: Array<string>
}

interface RunResult {
  status: number
  stdout: string
  stderr: string
}

function runScript(args: Array<string>): RunResult {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  })
  return {
    status: Number(result.status),
    stdout: String(result.stdout),
    stderr: String(result.stderr),
  }
}

function runFixture(
  t: TestContext,
  fixture: unknown,
  extra: Array<string> = [],
): RunResult {
  const dir = mkdtempSync(path.join(tmpdir(), "bench-pool-"))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  const file = path.join(dir, "fixture.json")
  writeFileSync(file, JSON.stringify(fixture))
  return runScript(["--mock-fixture", file, ...extra])
}

function readReport(result: RunResult): Report {
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout) as Report
}

function findProvider(report: Report, id: string): Summary {
  const found = report.providers.find((item) => item.provider === id)
  assert.ok(found, id)
  return found
}

void test("mock fixture prints a stable ranked table", () => {
  const first = runScript(["--mock-fixture", FIXTURE])
  const second = runScript(["--mock-fixture", FIXTURE])

  assert.equal(first.status, 0, first.stderr)
  assert.equal(second.status, 0, second.stderr)
  assert.equal(first.stdout, second.stdout)
  assert.match(
    first.stdout,
    /^pool benchmark - 2026-12-24T17:30:00Z - modality: image - grid: 2 prompts x 2 sizes x 1 seeds x 2 repeats \(8 runs\/provider\)$/m,
  )
  assert.match(
    first.stdout,
    /^1\s+cloudflare\/flux-1-schnell\s+official\s+7\/8\s+1300\s+1500\s+1\s+0\s+0\s+\d+\s+yes\s+none\s+0$/m,
  )
  assert.match(
    first.stdout,
    /^2\s+pollinations\/sana\s+official\s+3\/8\s+2300\s+2500\s+2\s+2\s+1\s+38000\s+yes\s+none\s+220450$/m,
  )
  assert.match(
    first.stdout,
    /^-\s+broken\/image-1\s+official\s+0\/8\s+-\s+-\s+0\s+0\s+8\s+0\s+yes\s+none\s+0$/m,
  )
  assert.equal(first.stdout.includes("paid-cloud/pro-model"), false)
  assert.match(
    first.stdout,
    /^recommended failover order \(commercial\): cloudflare\/flux-1-schnell, pollinations\/sana$/m,
  )
})

void test("mock JSON report records header, ranking and paid exclusion", () => {
  const report = readReport(runScript(["--mock-fixture", FIXTURE, "--json"]))
  assert.equal(report.date, DATE)
  assert.equal(report.source, "fixture")
  assert.equal(report.grid.runs_per_provider, 8)
  assert.equal(report.providers.length, 3)
  assert.deepEqual(
    report.providers.map((item) => [item.provider, item.rank]),
    [
      ["cloudflare", 1],
      ["pollinations", 2],
      ["broken", null],
    ],
  )
  assert.deepEqual(report.excluded_paid, ["paid-cloud"])
  assert.deepEqual(report.recommended, [
    "cloudflare/flux-1-schnell",
    "pollinations/sana",
  ])
})

void test("mock JSON records cloudflare latency, bytes, 429 and metadata", () => {
  const cloudflare = findProvider(
    readReport(runScript(["--mock-fixture", FIXTURE, "--json"])),
    "cloudflare",
  )
  assert.equal(cloudflare.rank, 1)
  assert.equal(cloudflare.model, "cloudflare/flux-1-schnell")
  assert.equal(cloudflare.resolved_model, "flux-1-schnell")
  assert.equal(cloudflare.commercial, true)
  assert.equal(cloudflare.watermark, false)
  assert.equal(cloudflare.runs, 8)
  assert.equal(cloudflare.ok, 7)
  assert.equal(cloudflare.failures, 1)
  assert.equal(cloudflare.rate_429, 1)
  assert.equal(cloudflare.timeouts, 0)
  assert.equal(cloudflare.errors, 0)
  assert.equal(cloudflare.p50_ms, 1300)
  assert.equal(cloudflare.p95_ms, 1500)
  assert.equal(cloudflare.mean_bytes, 47714)
  assert.equal(cloudflare.pacing_ms, 0)
  assert.equal(cloudflare.source, "fixture")
  assert.equal(cloudflare.date, DATE)
})

void test("mock JSON records pollinations failures and broken zero-success provider", () => {
  const report = readReport(runScript(["--mock-fixture", FIXTURE, "--json"]))
  const pollinations = findProvider(report, "pollinations")
  assert.equal(pollinations.rank, 2)
  assert.equal(pollinations.ok, 3)
  assert.equal(pollinations.failures, 5)
  assert.equal(pollinations.rate_429, 2)
  assert.equal(pollinations.timeouts, 2)
  assert.equal(pollinations.errors, 1)
  assert.equal(pollinations.p50_ms, 2300)
  assert.equal(pollinations.p95_ms, 2500)
  assert.equal(pollinations.mean_bytes, 38000)
  assert.equal(pollinations.pacing_ms, 220450)

  const broken = findProvider(report, "broken")
  assert.equal(broken.rank, null)
  assert.equal(broken.ok, 0)
  assert.equal(broken.failures, 8)
  assert.equal(broken.errors, 8)
  assert.equal(broken.timeouts, 0)
  assert.equal(broken.rate_429, 0)
  assert.equal(broken.p50_ms, null)
  assert.equal(broken.p95_ms, null)
  assert.equal(broken.mean_bytes, 0)
})

function ok(latencyMs: number, bytes: number) {
  return { status: 200, latencyMs, bytes }
}

function provider(
  id: string,
  runs: Array<unknown>,
  extra: Record<string, unknown> = {},
) {
  return { id, model: id, commercial: true, runs, ...extra }
}

function scenarioFixture() {
  return {
    date: "2026-01-01T00:00:00Z",
    source: "unit",
    grid: {
      prompts: ["a"],
      sizes: ["512x512"],
      seeds: [1],
      repeats: 2,
    },
    providers: [
      provider("watermarked", [ok(50, 100), ok(50, 100)], { watermark: true }),
      provider("fast", [ok(100, 100), ok(100, 100)], { minIntervalMs: 180 }),
      provider("slow", [ok(900, 200), ok(900, 200)]),
      provider("flaky", [ok(200, 50), { status: 429, latencyMs: 10 }]),
      provider("zero", [
        { timeout: true, latencyMs: 5000 },
        { status: 503, latencyMs: 100 },
      ]),
      {
        id: "paid",
        model: "paid",
        tier: "paid",
        paid: true,
        runs: [ok(1, 0), ok(1, 0)],
      },
    ],
  }
}

void test("ranking orders by success rate then p50 and counts each failure kind", (t: TestContext) => {
  const report = readReport(runFixture(t, scenarioFixture(), ["--json"]))

  assert.deepEqual(
    report.providers.map((item) => [item.provider, item.rank]),
    [
      ["watermarked", 1],
      ["fast", 2],
      ["slow", 3],
      ["flaky", 4],
      ["zero", null],
    ],
  )
  assert.deepEqual(report.excluded_paid, ["paid"])
  assert.deepEqual(report.recommended, [
    "fast/fast",
    "slow/slow",
    "flaky/flaky",
  ])

  const flaky = findProvider(report, "flaky")
  assert.equal(flaky.ok, 1)
  assert.equal(flaky.failures, 1)
  assert.equal(flaky.rate_429, 1)
  assert.equal(flaky.timeouts, 0)
  assert.equal(flaky.errors, 0)
  assert.equal(flaky.p50_ms, 200)
  assert.equal(flaky.mean_bytes, 50)

  const zero = findProvider(report, "zero")
  assert.equal(zero.ok, 0)
  assert.equal(zero.failures, 2)
  assert.equal(zero.timeouts, 1)
  assert.equal(zero.errors, 1)
  assert.equal(zero.rate_429, 0)
  assert.equal(zero.p50_ms, null)
  assert.equal(zero.mean_bytes, 0)

  const fast = findProvider(report, "fast")
  assert.equal(fast.pacing_ms, 80)
  assert.equal(fast.source, "unit")
  assert.equal(fast.date, "2026-01-01T00:00:00Z")
})

void test("grid rejects fewer than two repeats and missing runs", (t: TestContext) => {
  const badGrid = runFixture(t, {
    grid: {
      prompts: ["a"],
      sizes: ["512x512"],
      seeds: [1],
      repeats: 1,
    },
    providers: [],
  })
  assert.notEqual(badGrid.status, 0)
  assert.match(badGrid.stderr, /at least 2/)

  const shortRuns = runFixture(t, {
    grid: {
      prompts: ["a"],
      sizes: ["512x512"],
      seeds: [1],
      repeats: 2,
    },
    providers: [{ id: "short", model: "m", runs: [] }],
  })
  assert.notEqual(shortRuns.status, 0)
  assert.match(shortRuns.stderr, /expected 2 runs/)
})
