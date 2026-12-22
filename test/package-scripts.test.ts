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
