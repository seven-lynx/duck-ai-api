import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

/**
 * The production dependency set carries no advisory at high severity.
 *
 * The floors below are the patched versions `pnpm audit --prod --audit-level high`
 * printed on 2026-12-31 for this repository. The highest Hono floor came from
 * GHSA-88fw-hqm2-52qc (CORS middleware reflecting any Origin with credentials)
 * and the srvx floor from GHSA-p36q-q72m-gchr (middleware bypass via an absolute
 * URI in the request line). `done 24-.../01` records the audit run itself; this
 * test is what fails when someone drops a range back below a floor.
 */

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
)

/** Lowest release of each package the high-severity advisories accept. */
const FLOORS: Record<string, readonly [number, number, number]> = {
  hono: [4, 12, 25],
  srvx: [0, 11, 13],
}

type Range = string | Record<string, string>

type Manifest = { dependencies?: Range; devDependencies?: Range }

function readText(relative: string): string {
  return readFileSync(path.join(REPO_ROOT, relative), "utf8")
}

function readManifest(): Manifest {
  return JSON.parse(readText("package.json")) as Manifest
}

function rangeOf(field: Range | undefined, name: string): string {
  if (typeof field === "string") return field
  return field?.[name] ?? ""
}

/** The lowest version a caret or tilde range resolves to. */
function floorOf(range: string): [number, number, number] | null {
  const match = /^[\^~]?\s*(\d+)\.(\d+)\.(\d+)$/.exec(range.trim())
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function compare(
  left: readonly [number, number, number],
  right: readonly [number, number, number],
): number {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index]
  }
  return 0
}

function format(version: readonly [number, number, number]): string {
  return version.join(".")
}

/** Version strings the lockfile importer records for one package. */
function lockedVersions(name: string): Array<string> {
  const lock = readText("pnpm-lock.yaml")
  const found = new Set<string>()
  const spec = new RegExp(String.raw`^\s{2}${name}:\s*$`, "m")
  const match = spec.exec(lock)
  if (match) {
    const after = lock.slice(match.index + match[0].length)
    const block = after.split(/^\s{2}\S/m)[0] ?? ""
    for (const hit of block.matchAll(/version:\s*([^\s(]+)/g)) {
      found.add(hit[1])
    }
  }
  for (const hit of lock.matchAll(
    new RegExp(String.raw`^\s{2}${name}@([^:\s]+):`, "gm"),
  )) {
    found.add(hit[1])
  }
  return [...found]
}

for (const [name, floor] of Object.entries(FLOORS)) {
  void test(`${name} is not declared below ${format(floor)}`, () => {
    const manifest = readManifest()
    const declared = [
      rangeOf(manifest.dependencies, name),
      rangeOf(manifest.devDependencies, name),
    ].filter((range) => range !== "")

    assert.ok(declared.length > 0, `${name} is declared in package.json`)

    for (const range of declared) {
      const lowest = floorOf(range)
      assert.ok(
        lowest !== null,
        `${name} "${range}" is a plain semver range this test can read`,
      )
      assert.ok(
        compare(lowest, floor) >= 0,
        `${name} "${range}" resolves below the patched ${format(floor)}`,
      )
    }
  })

  void test(`${name} is locked at or above ${format(floor)}`, () => {
    const locked = lockedVersions(name)

    assert.ok(
      locked.length > 0,
      `pnpm-lock.yaml records a resolved ${name} version`,
    )

    for (const version of locked) {
      const parsed = floorOf(version)
      assert.ok(
        parsed !== null,
        `locked ${name}@${version} is a plain version this test can read`,
      )
      assert.ok(
        compare(parsed, floor) >= 0,
        `pnpm-lock.yaml locks ${name}@${version}, below ${format(floor)}`,
      )
    }
  })
}

void test("the lockfile is not behind package.json", () => {
  const manifest = readManifest()
  const lock = readText("pnpm-lock.yaml")

  for (const name of Object.keys(FLOORS)) {
    const declared = rangeOf(manifest.dependencies, name)
    if (declared === "") continue
    assert.ok(
      lock.includes(`${name}:\n        specifier: ${declared}`)
        || new RegExp(
          String.raw`${name}:\s*\n\s+specifier: ${declared.replaceAll(".", String.raw`\.`)}(?=\s|$)`,
        ).test(lock),
      `pnpm-lock.yaml importer specifier for ${name} matches "${declared}"`,
    )
  }
})
