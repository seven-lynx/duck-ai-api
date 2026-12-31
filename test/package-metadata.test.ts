import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
)

const OWN_SLUG = "seven-lynx/duck-ai-api"
const UPSTREAM_SLUG = "ericc-ch/duck-ai-api"

type Manifest = {
  homepage?: string
  bugs?: string | { url?: string }
  repository?: string | { url?: string }
}

function readManifest(): Manifest {
  return JSON.parse(
    readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
  ) as Manifest
}

function bugUrl(manifest: Manifest): string {
  const { bugs } = manifest
  if (typeof bugs === "string") return bugs
  return bugs?.url ?? ""
}

function repoUrl(manifest: Manifest): string {
  const { repository } = manifest
  if (typeof repository === "string") return repository
  return repository?.url ?? ""
}

void test("names this fork as the package home", () => {
  const manifest = readManifest()

  assert.ok(
    (manifest.homepage ?? "").includes(OWN_SLUG),
    `homepage must name ${OWN_SLUG}, got ${String(manifest.homepage)}`,
  )
})

void test("points bug reports at this fork", () => {
  const manifest = readManifest()

  assert.ok(
    bugUrl(manifest).includes(OWN_SLUG),
    `bugs must name ${OWN_SLUG}, got ${bugUrl(manifest)}`,
  )
})

void test("clones from this fork", () => {
  const manifest = readManifest()

  assert.ok(
    repoUrl(manifest).includes(OWN_SLUG),
    `repository.url must name ${OWN_SLUG}, got ${repoUrl(manifest)}`,
  )
})

void test("names no repository other than this fork in the manifest", () => {
  const raw = readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")

  assert.equal(
    raw.includes(UPSTREAM_SLUG),
    false,
    `package.json must not advertise ${UPSTREAM_SLUG}`,
  )
})

void test("keeps the fork relationship readable in the README", () => {
  const readme = readFileSync(path.join(REPO_ROOT, "README.md"), "utf8")

  assert.match(readme, /## Upstream and local changes/)
  assert.match(readme, new RegExp(UPSTREAM_SLUG.replace("/", String.raw`\/`)))
})
