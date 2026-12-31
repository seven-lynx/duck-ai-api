import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
)

void test("packages cross-platform local start scripts", () => {
  const pkg = JSON.parse(
    readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
  ) as { scripts: Record<string, string> }

  assert.equal(pkg.scripts["start:local"], "tsx ./src/main.ts")
  assert.equal(pkg.scripts["start:built"], "node ./dist/main.js")
})

const CHAINED = ["lint", "typecheck", "test"]

function readScripts(): Record<string, string> {
  const pkg = JSON.parse(
    readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
  ) as { scripts?: Record<string, string> }

  return pkg.scripts ?? {}
}

void test("keeps one local gate that chains lint, typecheck and the suite", () => {
  const scripts = readScripts()
  const check = scripts.check

  assert.equal(typeof check, "string", "package.json defines no check script")

  for (const name of CHAINED) {
    assert.ok(
      check.includes(`pnpm run ${name}`),
      `the check script stopped chaining pnpm run ${name}: ${check}`,
    )
    assert.equal(
      typeof scripts[name],
      "string",
      `the check script chains pnpm run ${name}, which package.json does not define`,
    )
  }
})

void test("keeps a release check that runs the gate and the production audit", () => {
  const scripts = readScripts()
  const release = scripts["check:release"]

  assert.equal(
    typeof release,
    "string",
    "package.json defines no check:release script",
  )
  assert.ok(
    release.includes("pnpm run check"),
    `check:release stopped running the gate: ${release}`,
  )
  assert.ok(
    release.includes("pnpm audit --prod --audit-level high"),
    `check:release stopped running the production audit: ${release}`,
  )
})

void test("names the local gate in the README and the user guide", () => {
  const scripts = readScripts()
  const readme = readFileSync(path.join(REPO_ROOT, "README.md"), "utf8")
  const guide = readFileSync(
    path.join(REPO_ROOT, "docs", "user-guide.md"),
    "utf8",
  )

  for (const [where, text] of [
    ["README.md", readme],
    ["docs/user-guide.md", guide],
  ] as const) {
    assert.match(text, /pnpm run check\b/, `${where} never names the gate`)
    assert.match(
      text,
      /pnpm run check:release\b/,
      `${where} never names the release gate`,
    )
    assert.doesNotMatch(
      text,
      /\bnpm run check(?![\w:])/,
      `${where} tells a reader to run npm run check, which package.json does not define`,
    )
  }

  assert.equal(typeof scripts.check, "string")
})

void test("documents the upstream-contribution split", () => {
  const readme = readFileSync(path.join(REPO_ROOT, "README.md"), "utf8")

  assert.match(readme, /## Local start/)
  assert.match(readme, /## Upstream and local changes/)
  assert.match(readme, /Upstream candidates/)
  assert.match(readme, /Local-only/)
})

void test("documents the fleet usage guide and measurement", () => {
  const readme = readFileSync(path.join(REPO_ROOT, "README.md"), "utf8")
  const guide = readFileSync(
    path.join(REPO_ROOT, "docs", "fleet-usage.md"),
    "utf8",
  )
  const measurement = readFileSync(
    path.join(REPO_ROOT, "docs", "fleet-calotype-measurement.md"),
    "utf8",
  )

  assert.match(readme, /docs\/fleet-usage\.md/)
  assert.match(readme, /docs\/fleet-calotype-measurement\.md/)
  assert.match(guide, /## When the free lane is allowed/)
  assert.match(guide, /## Privacy rules/)
  assert.match(guide, /## Fallback rules/)
  assert.match(guide, /loopback/i)
  assert.match(guide, /x-vqd-4/)
  assert.match(measurement, /calotype run --limit 1/)
})
