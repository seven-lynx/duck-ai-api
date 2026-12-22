import assert from "node:assert/strict"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import test, { type TestContext } from "node:test"
import { fileURLToPath } from "node:url"

import { VERSION, readVersion } from "../src/lib/version.ts"

function makeTempDir(t: TestContext): string {
  const dir = mkdtempSync(path.join(tmpdir(), "duck-version-"))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

void test("reads the package version from a directory tree", (t: TestContext) => {
  const root = makeTempDir(t)
  writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ version: "9.9.9" }),
  )
  const nested = path.join(root, "a", "b")
  mkdirSync(nested, { recursive: true })

  assert.equal(readVersion(nested), "9.9.9")
})

void test("skips an invalid package version and keeps walking up", (t: TestContext) => {
  const root = makeTempDir(t)
  writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ version: "1.2.3" }),
  )
  const nested = path.join(root, "child")
  mkdirSync(nested, { recursive: true })
  writeFileSync(
    path.join(nested, "package.json"),
    JSON.stringify({ version: "" }),
  )

  assert.equal(readVersion(nested), "1.2.3")
})

void test("falls back to 0.0.0 when no package version is found", () => {
  const root = path.parse(tmpdir()).root

  assert.equal(readVersion(root), "0.0.0")
})

void test("exposes the repository package version", () => {
  const repoRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
  )
  const packageJson = JSON.parse(
    readFileSync(path.join(repoRoot, "package.json"), "utf8"),
  ) as { version: string }

  assert.equal(VERSION, packageJson.version)
})
