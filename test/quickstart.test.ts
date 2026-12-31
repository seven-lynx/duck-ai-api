import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
)

// The registry package this repository's name resolves to is the upstream fork.
// `npm view duck-ai-api version` printed 0.0.7 on 2026-12-31 and
// `npm view duck-ai-api repository.url` printed the ericc-ch repository, so a
// quickstart that runs `npx duck-ai-api@latest` installs code this tree no
// longer matches. Publishing under this fork is an owner decision; until then the
// documents have to say which package the first command runs.
const PUBLISHED_BY_UPSTREAM = "0.0.7"
const UPSTREAM_REPO = "ericc-ch/duck-ai-api"

const CHECKOUT_HEADING = "### Start from a checkout"
const NPX_HEADING = "### The npm package is not this repo"

const DOCUMENTS = ["README.md", "docs/user-guide.md"] as const

// A step lands one document at a time, so a document step names the file it
// owns and the rest are held to their final shape by the step after it.
const NAMED_BY_ENV = "QUICKSTART_DOCUMENT"

function read(relative: string): string {
  return readFileSync(path.join(REPO_ROOT, relative), "utf8")
}

// The documents this run checks: all of them, or the one a step names, so a
// step that owns a single document can prove it green without editing the other.
function documentsUnderTest(): ReadonlyArray<string> {
  const named = (process.env[NAMED_BY_ENV] ?? "").trim()
  if (named === "") return DOCUMENTS

  assert.ok(
    (DOCUMENTS as ReadonlyArray<string>).includes(named),
    `${NAMED_BY_ENV} names ${named}, which is not one of ${DOCUMENTS.join(", ")}`,
  )

  return [named]
}

function headingIndex(markdown: string, heading: string): number {
  return markdown.split(/\r?\n/).findIndex((line) => line.trim() === heading)
}

// The text under a heading, up to the next heading of any level.
function sectionBody(markdown: string, heading: string): string | undefined {
  const lines = markdown.split(/\r?\n/)
  const start = headingIndex(markdown, heading)
  if (start < 0) return undefined

  let end = lines.length
  for (let cursor = start + 1; cursor < lines.length; cursor += 1) {
    if (/^#{1,6}\s+/.test(lines[cursor])) {
      end = cursor
      break
    }
  }

  return lines.slice(start + 1, end).join("\n")
}

// Everything outside one heading's section, so a stray quickstart line elsewhere
// is still a failure.
function outsideSection(markdown: string, heading: string, body: string) {
  const start = headingIndex(markdown, heading)
  const lines = markdown.split(/\r?\n/)

  return [
    ...lines.slice(0, start),
    ...lines.slice(start + 1 + body.split(/\r?\n/).length),
  ].join("\n")
}

void test("both quickstarts lead with the checkout start", () => {
  for (const document of documentsUnderTest()) {
    const markdown = read(document)

    assert.ok(
      headingIndex(markdown, CHECKOUT_HEADING) >= 0,
      `${document} never carries a '${CHECKOUT_HEADING}' heading`,
    )

    const install = markdown.indexOf("pnpm install")
    const run = markdown.indexOf("pnpm start:local")

    assert.ok(install > 0, `${document} never shows pnpm install`)
    assert.ok(run > install, `${document} runs before it installs`)
  }
})

void test("the checkout start comes before the npx one", () => {
  for (const document of documentsUnderTest()) {
    const markdown = read(document)
    const checkout = headingIndex(markdown, CHECKOUT_HEADING)
    const withoutInstalling = headingIndex(markdown, NPX_HEADING)

    assert.ok(
      withoutInstalling >= 0,
      `${document} never carries a '${NPX_HEADING}' heading`,
    )
    assert.ok(
      checkout >= 0 && checkout < withoutInstalling,
      `${document} offers the registry package before the checkout`,
    )
  }
})

void test("every npx line sits in a section that names the upstream package", () => {
  for (const document of documentsUnderTest()) {
    const markdown = read(document)
    const body = sectionBody(markdown, NPX_HEADING)

    assert.ok(
      body !== undefined,
      `${document} runs npx duck-ai-api outside a '${NPX_HEADING}' section`,
    )
    assert.ok(
      /npx\s+duck-ai-api/.test(body),
      `${document}: the '${NPX_HEADING}' section never runs npx duck-ai-api`,
    )
    assert.match(
      body,
      new RegExp(PUBLISHED_BY_UPSTREAM.replaceAll(".", String.raw`\.`)),
      `${document} never names the published ${PUBLISHED_BY_UPSTREAM} the registry command downloads`,
    )
    assert.ok(
      body.includes(UPSTREAM_REPO),
      `${document} never names ${UPSTREAM_REPO} as the publisher`,
    )

    const outside = outsideSection(markdown, NPX_HEADING, body)

    assert.doesNotMatch(
      outside,
      /npx\s+duck-ai-api/,
      `${document} runs the registry package outside the section that qualifies it`,
    )
  }
})
