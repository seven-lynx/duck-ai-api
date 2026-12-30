import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
)

function read(relative: string): string {
  return readFileSync(path.join(REPO_ROOT, relative), "utf8")
}

function numberConstant(source: string, name: string): number {
  const match = new RegExp(
    `export const ${name}\\s*=\\s*([\\d\\s*_]+?)\\s*(?:\\n|export|//)`,
  ).exec(source)
  assert.ok(match, `${name} is declared in src/lib`)
  const value = Number(eval(match[1].replaceAll("_", "")))
  assert.ok(Number.isFinite(value), `${name} parses as a number`)
  return value
}

void test("README opens on the title, not on working notes", () => {
  const readme = read("README.md")
  const firstLine = readme.split(/\r?\n/).find((line) => line.trim() !== "")

  assert.equal(firstLine, "# Duck AI API")
  assert.match(readme, /docs\/user-guide\.md/)
  assert.match(readme, /CHANGELOG\.md/)
})

void test("the user guide documents every route the server registers", () => {
  const server = read("src/server.ts")
  const guide = read("docs/user-guide.md")

  const registered = [
    ...server.matchAll(/server\.(?:get|route)\(\s*"([^"]+)"/g),
  ].map((match) => match[1])

  assert.ok(
    registered.includes("/v1/chat/completions"),
    "the server still registers the chat route",
  )
  assert.ok(
    registered.includes("/v1/images/generations"),
    "the server still registers the image route",
  )
  assert.ok(
    registered.includes("/v1/models"),
    "the server still registers the model route",
  )

  for (const route of registered) {
    assert.ok(
      guide.includes(route),
      `docs/user-guide.md never names the registered route ${route}`,
    )
  }
})

void test("the user guide covers install, endpoints, limits and the safety controls", () => {
  const guide = read("docs/user-guide.md")

  assert.match(guide, /^# Duck AI API user guide/m)
  assert.match(guide, /## Install/)
  assert.match(guide, /npx duck-ai-api@latest/)
  assert.match(guide, /pnpm start:local/)
  assert.match(guide, /## Endpoints/)
  assert.match(guide, /## Limits/)
  assert.match(guide, /DUCK_API_KEY/)
  assert.match(guide, /DUCK_API_CORS_ORIGINS/)
  assert.match(guide, /loopback/i)
  assert.match(guide, /## Troubleshooting/)
  assert.match(guide, /Retry-After/)
})

void test("the limits table repeats the values the source declares", () => {
  const guide = read("docs/user-guide.md")
  const constants = read("src/lib/constants.ts")
  const sessions = read("src/lib/sessions.ts")

  const concurrent = numberConstant(constants, "MAX_CONCURRENT_REQUESTS")
  const queued = numberConstant(constants, "MAX_QUEUED_REQUESTS")
  const timeoutSeconds = numberConstant(constants, "UPSTREAM_TIMEOUT_MS") / 1000
  const ttlMinutes = numberConstant(sessions, "DEFAULT_SESSION_TTL_MS") / 60_000
  const maxSessions = numberConstant(sessions, "DEFAULT_MAX_SESSIONS")

  assert.match(
    guide,
    new RegExp(
      `\\|\\s*Concurrent upstream requests\\s*\\|\\s*${concurrent}\\s*\\|`,
    ),
  )
  assert.match(
    guide,
    new RegExp(`\\|\\s*Queued upstream requests\\s*\\|\\s*${queued}\\s*\\|`),
  )
  assert.match(
    guide,
    new RegExp(
      `\\|\\s*Upstream timeout\\s*\\|\\s*${timeoutSeconds}\\s*s\\s*\\|`,
    ),
  )
  assert.match(
    guide,
    new RegExp(`\\|\\s*Session idle TTL\\s*\\|\\s*${ttlMinutes}\\s*min\\s*\\|`),
  )
  assert.match(
    guide,
    new RegExp(`\\|\\s*Retained sessions\\s*\\|\\s*${maxSessions}\\s*\\|`),
  )
})

void test("the changelog carries an Unreleased section and the published versions", () => {
  const changelog = read("CHANGELOG.md")
  const pkg = JSON.parse(
    readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
  ) as {
    version: string
  }

  assert.match(changelog, /^# Changelog/m)
  assert.match(changelog, /Keep a Changelog/)
  assert.match(changelog, /## \[Unreleased\]/)
  assert.match(
    changelog,
    new RegExp(`## \\[${pkg.version.replaceAll(".", String.raw`\.`)}\\]`),
    "the changelog names the version package.json declares",
  )
  assert.match(changelog, /compare\/v0\.0\.1\.\.\.v0\.0\.7/)
})
