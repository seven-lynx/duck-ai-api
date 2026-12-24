#!/usr/bin/env node
import { readFileSync } from "node:fs"
import path from "node:path"
import process from "node:process"
import { pathToFileURL } from "node:url"

export const KNOWN_FREE_TIER_MIN_INTERVAL_MS = {
  pollinations: 45_000,
  cloudflare: 0,
}

export const DEFAULT_GRID = {
  prompts: [
    "a ceramic cup on a plain white table",
    "a red bicycle beside a canal at noon",
    "a houseplant by a sunny window",
    "a wooden sign with the word OPEN",
  ],
  sizes: ["512x512", "1024x1024"],
  seeds: [7],
  repeats: 2,
}

const PAID_TIERS = new Set(["paid", "commercial-paid"])

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function requireCondition(condition, message) {
  if (!condition) throw new Error(message)
}

export function validateGrid(input) {
  const grid = input ?? DEFAULT_GRID
  requireCondition(isObject(grid), "grid must be an object")
  const { prompts, sizes, seeds, repeats } = grid
  requireCondition(
    Array.isArray(prompts) && prompts.length > 0 && prompts.every((prompt) => typeof prompt === "string" && prompt.trim() !== ""),
    "grid.prompts must be a non-empty list of strings",
  )
  requireCondition(
    Array.isArray(sizes) && sizes.length > 0 && sizes.every((size) => typeof size === "string" && /^\d+x\d+$/.test(size)),
    "grid.sizes must be a non-empty list of WIDTHxHEIGHT strings",
  )
  requireCondition(
    Array.isArray(seeds) && seeds.length > 0 && seeds.every((seed) => Number.isInteger(seed)),
    "grid.seeds must be a non-empty list of integers",
  )
  requireCondition(
    Number.isInteger(repeats) && repeats >= 2,
    "grid.repeats must be an integer of at least 2",
  )
  return { prompts: [...prompts], sizes: [...sizes], seeds: [...seeds], repeats }
}

export function gridPoints(grid) {
  const points = []
  for (const prompt of grid.prompts) {
    for (const size of grid.sizes) {
      for (const seed of grid.seeds) {
        for (let repeat = 1; repeat <= grid.repeats; repeat += 1) {
          points.push({ prompt, size, seed, repeat })
        }
      }
    }
  }
  return points
}

export function pacingWaitMs(minIntervalMs, lastStartAt, now) {
  if (lastStartAt === null || lastStartAt === undefined) return 0
  const interval = Number.isFinite(minIntervalMs) && minIntervalMs > 0 ? minIntervalMs : 0
  return Math.max(0, interval - (now - lastStartAt))
}

export function classifyOutcome(outcome) {
  requireCondition(isObject(outcome), "each run outcome must be an object")
  const latencyMs = Number(outcome.latencyMs)
  requireCondition(Number.isFinite(latencyMs) && latencyMs >= 0, "outcome.latencyMs must be a non-negative number")
  const bytes = Number.isFinite(Number(outcome.bytes)) ? Math.max(0, Number(outcome.bytes)) : 0
  if (outcome.timeout === true) {
    return { kind: "timeout", latencyMs, bytes: 0, status: outcome.status ?? null, error: "timeout" }
  }
  if (outcome.error !== undefined && outcome.error !== null) {
    return { kind: "error", latencyMs, bytes: 0, status: outcome.status ?? null, error: String(outcome.error) }
  }
  const status = outcome.status ?? 200
  if (status === 200) return { kind: "ok", latencyMs, bytes, status, error: null }
  if (status === 429) return { kind: "rate_429", latencyMs, bytes: 0, status, error: "rate_limited" }
  return { kind: "error", latencyMs, bytes: 0, status, error: `http_${status}` }
}

function percentile(sorted, fraction) {
  if (sorted.length === 0) return null
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))
  return sorted[index]
}

function meanRounded(values) {
  if (values.length === 0) return 0
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length)
}

export function summarizeProvider(provider, outcomes, meta = {}) {
  const counts = { ok: 0, rate_429: 0, timeouts: 0, errors: 0 }
  const latencies = []
  const bytes = []
  for (const outcome of outcomes) {
    const result = classifyOutcome(outcome)
    if (result.kind === "ok") {
      counts.ok += 1
      latencies.push(result.latencyMs)
      bytes.push(result.bytes)
    } else if (result.kind === "rate_429") {
      counts.rate_429 += 1
    } else if (result.kind === "timeout") {
      counts.timeouts += 1
    } else {
      counts.errors += 1
    }
  }
  const runs = outcomes.length
  const sortedLatencies = [...latencies].sort((left, right) => left - right)
  const model = typeof provider.model === "string" && provider.model.trim() !== "" ? provider.model : "image"
  return {
    rank: null,
    provider: provider.id,
    model: `${provider.id}/${model}`,
    resolved_model: model,
    tier: provider.tier ?? "official",
    commercial: provider.commercial === true,
    watermark: provider.watermark === true,
    runs,
    ok: counts.ok,
    failures: runs - counts.ok,
    rate_429: counts.rate_429,
    timeouts: counts.timeouts,
    errors: counts.errors,
    ok_rate: runs === 0 ? 0 : Number((counts.ok / runs).toFixed(4)),
    p50_ms: percentile(sortedLatencies, 0.5),
    p95_ms: percentile(sortedLatencies, 0.95),
    mean_bytes: meanRounded(bytes),
    pacing_ms: Math.round(meta.pacingMs ?? 0),
    source: meta.source ?? "unknown",
    date: meta.date ?? new Date().toISOString(),
  }
}

export function rankProviders(summaries) {
  const ranked = summaries
    .filter((summary) => summary.ok > 0)
    .sort(
      (left, right) =>
        right.ok / right.runs - left.ok / left.runs
        || (left.p50_ms ?? Number.POSITIVE_INFINITY) - (right.p50_ms ?? Number.POSITIVE_INFINITY)
        || left.provider.localeCompare(right.provider),
    )
    .map((summary, index) => ({ ...summary, rank: index + 1 }))
  const unranked = summaries
    .filter((summary) => summary.ok === 0)
    .sort((left, right) => left.provider.localeCompare(right.provider))
    .map((summary) => ({ ...summary, rank: null }))
  return [...ranked, ...unranked]
}

export function recommendedOrder(summaries) {
  return summaries
    .filter((summary) => summary.rank !== null && summary.commercial && !summary.watermark)
    .map((summary) => summary.model)
}

export function runMockBenchmark(fixture) {
  requireCondition(isObject(fixture), "fixture must be a JSON object")
  const grid = validateGrid(fixture.grid)
  const points = gridPoints(grid)
  const date = typeof fixture.date === "string" && fixture.date.trim() !== "" ? fixture.date : new Date().toISOString()
  const source = typeof fixture.source === "string" && fixture.source.trim() !== "" ? fixture.source : "mock-fixture"
  requireCondition(Array.isArray(fixture.providers), "fixture.providers must be a list")
  const excludedPaid = []
  const summaries = []
  for (const provider of fixture.providers) {
    requireCondition(isObject(provider) && typeof provider.id === "string" && provider.id.trim() !== "", "each provider needs an id")
    if (provider.paid === true || provider.tier === "paid" || PAID_TIERS.has(provider.tier)) {
      excludedPaid.push(provider.id)
      continue
    }
    const outcomes = provider.runs ?? provider.outcomes
    requireCondition(
      Array.isArray(outcomes) && outcomes.length === points.length,
      `provider ${provider.id}: expected ${points.length} runs from the fixture, got ${Array.isArray(outcomes) ? outcomes.length : 0}`,
    )
    const minIntervalMs = provider.minIntervalMs ?? KNOWN_FREE_TIER_MIN_INTERVAL_MS[provider.id] ?? 0
    let now = 0
    let lastStartAt = null
    let pacingMs = 0
    for (const outcome of outcomes) {
      const wait = pacingWaitMs(minIntervalMs, lastStartAt, now)
      if (wait > 0) {
        pacingMs += wait
        now += wait
      }
      lastStartAt = now
      const result = classifyOutcome(outcome)
      now += result.latencyMs
    }
    summaries.push(summarizeProvider(provider, outcomes, { date, source, pacingMs }))
  }
  const ranked = rankProviders(summaries)
  return {
    tool: "bench-pool",
    version: 1,
    modality: fixture.modality ?? "image",
    date,
    source,
    grid: {
      prompts: grid.prompts,
      sizes: grid.sizes,
      seeds: grid.seeds,
      repeats: grid.repeats,
      runs_per_provider: points.length,
    },
    providers: ranked,
    recommended: recommendedOrder(ranked),
    excluded_paid: excludedPaid,
  }
}

function formatCell(value, width) {
  return String(value).padEnd(width)
}

export function formatTable(report) {
  const lines = []
  const { grid } = report
  lines.push(
    `pool benchmark - ${report.date} - modality: ${report.modality} - grid: ${grid.prompts.length} prompts x ${grid.sizes.length} sizes x ${grid.seeds.length} seeds x ${grid.repeats} repeats (${grid.runs_per_provider} runs/provider)`,
  )
  lines.push(`source: ${report.source}`)
  lines.push("")
  const headers = [
    "rank",
    "provider/model",
    "tier",
    "ok",
    "p50_ms",
    "p95_ms",
    "rate429",
    "timeout",
    "errors",
    "bytes",
    "commercial",
    "watermark",
    "pacing_ms",
  ]
  const rows = report.providers.map((summary) => [
    summary.rank === null ? "-" : String(summary.rank),
    summary.model,
    summary.tier,
    `${summary.ok}/${summary.runs}`,
    summary.p50_ms === null ? "-" : String(summary.p50_ms),
    summary.p95_ms === null ? "-" : String(summary.p95_ms),
    String(summary.rate_429),
    String(summary.timeouts),
    String(summary.errors),
    String(summary.mean_bytes),
    summary.commercial ? "yes" : "no",
    summary.watermark ? "visible" : "none",
    String(summary.pacing_ms),
  ])
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...rows.map((row) => row[index].length)),
  )
  lines.push(headers.map((header, index) => formatCell(header, widths[index])).join("  ").trimEnd())
  for (const row of rows) {
    lines.push(row.map((cell, index) => formatCell(cell, widths[index])).join("  ").trimEnd())
  }
  lines.push("")
  lines.push(
    `recommended failover order (commercial): ${report.recommended.length > 0 ? report.recommended.join(", ") : "none"}`,
  )
  if (report.excluded_paid.length > 0) {
    lines.push(`excluded paid providers: ${report.excluded_paid.join(", ")}`)
  }
  return `${lines.join("\n")}\n`
}

export function formatJson(report) {
  return `${JSON.stringify(report, null, 2)}\n`
}

function parseArgs(argv) {
  const options = { json: false, mockFixture: "", url: "http://127.0.0.1:4141", models: "", timeoutMs: 60_000, help: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === "--json") options.json = true
    else if (arg === "--help" || arg === "-h") options.help = true
    else if (arg === "--mock-fixture") {
      options.mockFixture = argv[index + 1] ?? ""
      index += 1
    } else if (arg.startsWith("--mock-fixture=")) options.mockFixture = arg.slice("--mock-fixture=".length)
    else if (arg === "--url") {
      options.url = argv[index + 1] ?? options.url
      index += 1
    } else if (arg === "--models") {
      options.models = argv[index + 1] ?? ""
      index += 1
    } else if (arg === "--timeout-ms") {
      options.timeoutMs = Number(argv[index + 1] ?? options.timeoutMs)
      index += 1
    } else {
      throw new Error(`unknown argument: ${arg}`)
    }
  }
  return options
}

function defaultIo() {
  return {
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => {
      setTimeout(resolve, ms)
    }),
  }
}

async function liveOutcome(url, model, point, timeoutMs) {
  const started = Date.now()
  try {
    const response = await fetch(`${url.replace(/\/+$/, "")}/v1/images/generations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, prompt: point.prompt, size: point.size, seed: point.seed }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const text = await response.text()
    const latencyMs = Date.now() - started
    if (!response.ok) return { status: response.status, latencyMs, bytes: 0 }
    return { status: response.status, latencyMs, bytes: Buffer.byteLength(text, "utf8") }
  } catch (error) {
    const latencyMs = Date.now() - started
    const name = error instanceof Error ? error.name : ""
    if (name === "TimeoutError" || name === "AbortError") return { timeout: true, latencyMs }
    return { error: error instanceof Error ? error.message : String(error), latencyMs }
  }
}

export async function runLiveBenchmark(options, io = defaultIo()) {
  const models = String(options.models ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "")
  requireCondition(models.length > 0, "live mode needs --models provider/model[,provider/model]")
  const grid = validateGrid(undefined)
  const points = gridPoints(grid)
  const date = new Date().toISOString()
  const summaries = []
  for (const fullModel of models) {
    const slash = fullModel.indexOf("/")
    requireCondition(slash > 0 && slash < fullModel.length - 1, `model must be <provider>/<model>, got ${fullModel}`)
    const providerId = fullModel.slice(0, slash)
    const minIntervalMs = KNOWN_FREE_TIER_MIN_INTERVAL_MS[providerId] ?? 0
    const outcomes = []
    let lastStartAt = null
    let pacingMs = 0
    for (const point of points) {
      const wait = pacingWaitMs(minIntervalMs, lastStartAt, io.now())
      if (wait > 0) {
        pacingMs += wait
        await io.sleep(wait)
      }
      lastStartAt = io.now()
      outcomes.push(await liveOutcome(options.url, fullModel, point, options.timeoutMs))
    }
    summaries.push(
      summarizeProvider(
        { id: providerId, model: fullModel.slice(slash + 1), tier: "official", commercial: true, watermark: false },
        outcomes,
        { date, source: "live", pacingMs },
      ),
    )
  }
  const ranked = rankProviders(summaries)
  return {
    tool: "bench-pool",
    version: 1,
    modality: "image",
    date,
    source: "live",
    grid: {
      prompts: grid.prompts,
      sizes: grid.sizes,
      seeds: grid.seeds,
      repeats: grid.repeats,
      runs_per_provider: points.length,
    },
    providers: ranked,
    recommended: recommendedOrder(ranked),
    excluded_paid: [],
  }
}

export async function main(argv) {
  const options = parseArgs(argv)
  if (options.help) {
    process.stdout.write(
      [
        "usage: node scripts/bench-pool.mjs --mock-fixture FILE [--json]",
        "       node scripts/bench-pool.mjs --models provider/model,... [--url URL] [--timeout-ms N] [--json]",
        "",
        "Runs the fixed free-AI image prompt/size/seed grid (at least two repeats),",
        "records 429s, timeouts, errors, latency and bytes, and ranks providers.",
        "A provider with zero successes is unranked. Paid providers never enter the table.",
      ].join("\n") + "\n",
    )
    return 0
  }
  let report
  if (options.mockFixture !== "") {
    const file = path.resolve(options.mockFixture)
    let fixture
    try {
      fixture = JSON.parse(readFileSync(file, "utf8"))
    } catch (error) {
      throw new Error(`cannot read mock fixture ${file}: ${error instanceof Error ? error.message : String(error)}`)
    }
    report = runMockBenchmark(fixture)
  } else {
    report = await runLiveBenchmark(options)
  }
  process.stdout.write(options.json ? formatJson(report) : formatTable(report))
  return 0
}

const invoked = process.argv[1] === undefined ? "" : pathToFileURL(path.resolve(process.argv[1])).href
if (import.meta.url === invoked) {
  try {
    process.exitCode = await main(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`bench-pool: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}
