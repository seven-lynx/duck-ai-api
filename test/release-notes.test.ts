import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
)
const RELEASES = path.join(REPO_ROOT, "docs", "releases")

function read(relative: string): string {
  return readFileSync(path.join(REPO_ROOT, relative), "utf8")
}

/** Every tag this clone carries, from git itself, not from a list a person typed. */
function tags(): Array<string> {
  const out = execFileSync(
    "git",
    ["for-each-ref", "refs/tags", "--format=%(refname:short)"],
    { cwd: REPO_ROOT, encoding: "utf8" },
  )
  return out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^v\d+\.\d+\.\d+$/.test(line))
}

function notes(): Array<string> {
  if (!existsSync(RELEASES)) return []
  return readdirSync(RELEASES).filter((name) =>
    /^v\d+\.\d+\.\d+\.md$/.test(name),
  )
}

void test("sanity: git reports the tags this test reads", () => {
  const found = tags()
  assert.ok(found.length >= 7, `expected at least 7 tags, got ${found.length}`)
  assert.ok(found.includes("v0.0.7"), "v0.0.7 is tagged")
})

void test("every tag has a release note", () => {
  const have = new Set(notes())
  const missing = tags().filter((tag) => !have.has(`${tag}.md`))
  assert.deepEqual(
    missing,
    [],
    `tags without docs/releases/<tag>.md: ${missing.join(", ")}`,
  )
})

void test("every release note names its tag and a date", () => {
  for (const tag of tags()) {
    const file = `docs/releases/${tag}.md`
    const body = read(file)
    const tagLine = new RegExp(
      `^Tag: ${tag.replaceAll(".", String.raw`\.`)}$`,
      "m",
    )
    assert.match(body, tagLine, `${file} carries a "Tag: ${tag}" line`)
    assert.match(
      body,
      /^Date: \d{4}-\d{2}-\d{2}$/m,
      `${file} carries a "Date: YYYY-MM-DD" line`,
    )
    assert.match(
      body,
      /^# v\d+\.\d+\.\d+$/m,
      `${file} opens with its version heading`,
    )
  }
})

void test("CHANGELOG links the release-notes folder", () => {
  assert.match(
    read("CHANGELOG.md"),
    /docs\/releases\//,
    "CHANGELOG.md points at docs/releases/",
  )
})

void test("no release note is left for a tag that no longer exists", () => {
  const known = new Set(tags().map((tag) => `${tag}.md`))
  const stale = notes().filter((name) => !known.has(name))
  assert.deepEqual(
    stale,
    [],
    `notes for tags git does not have: ${stale.join(", ")}`,
  )
})
