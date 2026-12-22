import assert from "node:assert/strict"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import test, { type TestContext } from "node:test"

import { main, render } from "../scripts/badges.mjs"

function makeRoot(t: TestContext): string {
  const root = mkdtempSync(path.join(tmpdir(), "duck-badges-"))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
  })
  return root
}

function writeEntry(root: string, data: unknown): void {
  mkdirSync(path.join(root, "docs"), { recursive: true })
  writeFileSync(
    path.join(root, "docs", "platforms.json"),
    JSON.stringify(data),
    "utf8",
  )
}

const SAMPLE = {
  progress: { closed: 1, total: 2 },
  platforms: [
    { id: "alpha", name: "Alpha", state: "live" },
    { id: "beta", name: "Beta", state: "planned" },
  ],
}

void test("render refuses a missing, invalid or malformed entry with exit 2", (t) => {
  const root = makeRoot(t)
  const missing = render(root)
  assert.equal(missing.code, 2)
  assert.match(
    missing.lines.join("\n"),
    /cannot read .*platforms\.json: ENOENT/,
  )

  mkdirSync(path.join(root, "docs"), { recursive: true })
  writeFileSync(path.join(root, "docs", "platforms.json"), "{bad", "utf8")
  const invalid = render(root)
  assert.equal(invalid.code, 2)
  assert.match(invalid.lines.join("\n"), /cannot read .*platforms\.json/)

  writeEntry(root, { progress: { closed: 0, total: 1 }, platforms: "nope" })
  const malformed = render(root)
  assert.equal(malformed.code, 2)
  assert.match(malformed.lines.join("\n"), /needs a `platforms` array/)
})

void test("render writes deterministic images and keeps unchanged files", (t) => {
  const root = makeRoot(t)
  writeEntry(root, SAMPLE)

  const first = render(root)
  assert.equal(first.code, 0)
  const firstText = first.lines.join("\n")
  assert.match(firstText, /^write docs\/badges\/alpha\.svg$/m)
  assert.match(firstText, /^write docs\/badges\/beta\.svg$/m)
  assert.match(firstText, /^write docs\/badges\/progress\.svg$/m)
  assert.match(firstText, /3 badge\(s\), 3 written/)

  const alphaPath = path.join(root, "docs", "badges", "alpha.svg")
  const alphaBytes = readFileSync(alphaPath)
  assert.equal(
    existsSync(path.join(root, "docs", "badges", "progress.svg")),
    true,
  )

  const second = render(root)
  assert.equal(second.code, 0)
  const secondText = second.lines.join("\n")
  assert.match(secondText, /^keep {2}docs\/badges\/alpha\.svg$/m)
  assert.match(secondText, /3 badge\(s\), 0 written/)
  assert.ok(readFileSync(alphaPath).equals(alphaBytes))

  writeFileSync(alphaPath, "stale", "utf8")
  const updated = render(root)
  assert.equal(updated.code, 0)
  assert.match(updated.lines.join("\n"), /^update docs\/badges\/alpha\.svg$/m)
  assert.match(updated.lines.join("\n"), /3 badge\(s\), 1 written/)
})

void test("render --check reports missing, stale and orphaned images", (t) => {
  const root = makeRoot(t)
  writeEntry(root, SAMPLE)

  const missing = render(root, { check: true })
  assert.equal(missing.code, 1)
  const missingText = missing.lines.join("\n")
  assert.match(missingText, /^missing docs\/badges\/alpha\.svg$/m)
  assert.match(missingText, /^missing docs\/badges\/progress\.svg$/m)
  assert.match(missingText, /3 finding\(s\): run the renderer/)
  assert.equal(existsSync(path.join(root, "docs", "badges")), false)

  assert.equal(render(root).code, 0)
  const current = render(root, { check: true })
  assert.equal(current.code, 0)
  assert.deepEqual(current.lines, ["ok   3 badge(s) current"])

  const badgesDir = path.join(root, "docs", "badges")
  writeFileSync(path.join(badgesDir, "orphan.svg"), "<svg/>", "utf8")
  const orphaned = render(root, { check: true })
  assert.equal(orphaned.code, 1)
  assert.match(orphaned.lines.join("\n"), /^orphan docs\/badges\/orphan\.svg$/m)
  rmSync(path.join(badgesDir, "orphan.svg"))

  writeFileSync(path.join(badgesDir, "alpha.svg"), "stale", "utf8")
  const stale = render(root, { check: true })
  assert.equal(stale.code, 1)
  assert.match(stale.lines.join("\n"), /^stale docs\/badges\/alpha\.svg$/m)
})

void test("main handles --help, unknown flags and --check exit codes", (t) => {
  const root = makeRoot(t)
  const out: Array<string> = []
  const err: Array<string> = []
  const io = {
    stdout: (line?: string) => {
      if (line !== undefined) out.push(line)
    },
    stderr: (line?: string) => {
      if (line !== undefined) err.push(line)
    },
  }

  assert.equal(main(["--help"], io, root), 0)
  assert.match(out.join("\n"), /badges {2}render docs\/platforms\.json/)

  out.length = 0
  assert.equal(main(["--bogus"], io, root), 2)
  assert.match(err.join("\n"), /badges: not a flag: --bogus/)

  err.length = 0
  writeEntry(root, { progress: { closed: 0, total: 1 }, platforms: [] })
  out.length = 0
  assert.equal(main(["--check"], io, root), 1)
  assert.match(out.join("\n"), /missing docs\/badges\/progress\.svg/)

  out.length = 0
  assert.equal(main([], io, root), 0)
  assert.match(out.join("\n"), /write docs\/badges\/progress\.svg/)

  out.length = 0
  assert.equal(main(["--check"], io, root), 0)
  assert.deepEqual(out, ["ok   1 badge(s) current"])

  writeFileSync(path.join(root, "docs", "platforms.json"), "{bad", "utf8")
  out.length = 0
  err.length = 0
  assert.equal(main(["--check"], io, root), 2)
  assert.deepEqual(out, [])
  assert.match(err.join("\n"), /cannot read/)
})
