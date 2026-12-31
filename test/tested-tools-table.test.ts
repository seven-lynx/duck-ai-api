import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
)

function readme(): string {
  return readFileSync(path.join(REPO_ROOT, "README.md"), "utf8")
}

// The tools table lists external clients. Each row must say where the tool has
// to run, because this server binds loopback only and a tool on another machine
// cannot reach it.
const TOOLS = ["Aider", "bolt.diy", "Page Assist", "Kobold AI Lite"]

function section(readmeText: string): string {
  const start = readmeText.indexOf("## Tested Tools Compatibility")
  assert.ok(
    start !== -1,
    "README.md carries a Tested Tools Compatibility section",
  )
  const rest = readmeText.slice(start)
  const nextHeading = rest.indexOf("\n## ", 1)
  return nextHeading === -1 ? rest : rest.slice(0, nextHeading)
}

function tableRows(readmeText: string): Array<string> {
  return section(readmeText)
    .split(/\r?\n/)
    .filter((line) => line.trim().startsWith("|") && line.includes("]("))
}

void test("the tools table states when and how it was verified", () => {
  const text = section(readme())

  assert.match(
    text,
    /verified on \d{4}-\d{2}-\d{2}/i,
    "the section names the date it was last verified",
  )
  assert.match(
    text,
    /`(?:POST |GET )?\/v1\/chat\/completions`/,
    "the section names the chat endpoint a tool must call",
  )
  assert.match(
    text,
    /`(?:POST |GET )?\/v1\/models`/,
    "the section names the models endpoint a tool must call",
  )
})

void test("every listed tool states where it has to run", () => {
  const header = section(readme())
    .split(/\r?\n/)
    .find((line) => line.trim().startsWith("|") && /runs on/i.test(line))

  assert.ok(header, "the table carries a Runs on column")

  const rows = tableRows(readme())
  assert.ok(
    rows.length >= TOOLS.length,
    "the table still lists the known tools",
  )

  for (const tool of TOOLS) {
    const row = rows.find((line) => line.includes(tool))
    assert.ok(row, `${tool} is still listed in the tools table`)
    const cells: Array<string> = row.split("|").map((cell) => cell.trim())
    // | Tool | Status | Runs on | Notes |
    const runsOn = cells[3] ?? ""
    assert.ok(
      runsOn !== "" && runsOn !== "-",
      `${tool} states where it has to run`,
    )
    assert.match(
      runsOn,
      /same machine|same host/i,
      `${tool} says whether it must share the server's machine`,
    )
  }
})

void test("the section explains the loopback bind behind the caveat", () => {
  const text = section(readme())

  assert.match(text, /loopback/i, "the section explains the loopback-only bind")
  // The bind itself is documented once, in the configuration section.
  assert.match(
    readme(),
    /only binds to loopback addresses/,
    "README still documents the loopback-only bind",
  )
})
