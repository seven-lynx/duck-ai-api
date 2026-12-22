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
