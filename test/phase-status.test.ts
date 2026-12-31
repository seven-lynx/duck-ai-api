import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
)

/**
 * The roadmap in `docs/plan.md` is the only place a reader can see which
 * phases exist and whether they are done. It has to be readable as a status,
 * and it has to stop claiming an open phase once that phase closed a segment.
 *
 * The check reads the roadmap section alone, so a phase word in prose above it
 * cannot satisfy a row. A row is a list item under a phase heading; a row done
 * says so and names the tag that landed it, because a done without a tag is a
 * claim nobody can re-run.
 */

const PHASE_LINE = /^- Phase (\d+): /
const PHASE_HEADING = /^### Phase (\d+): (.+)$/
/** A phase heading that carries a status word of its own. */
const PHASE_HEADING_STATUS =
  /^### Phase \d+: .+? - (done|in progress|not started)$/
/** A row that states its status, naming the segment or tag that closed it. */
const ROW_STATUS = /^- (done|in progress|not started): (.+)$/

function readPlan(): string {
  return readFileSync(path.join(REPO_ROOT, "docs", "plan.md"), "utf8")
}

/** The lines between the phase list and the `## Non-goals` heading. */
function roadmapLines(lines: ReadonlyArray<string>): Array<string> {
  const start = lines.indexOf("## Roadmap")
  assert.ok(start !== -1, "docs/plan.md carries a '## Roadmap' heading")
  const end = lines.findIndex(
    (line) => line.startsWith("## ") && line !== "## Roadmap",
  )
  const tail =
    end > start ? lines.slice(start + 1, end) : lines.slice(start + 1)
  return tail
}

/** The list of `- Phase N: name` rows the Roadmap holds. */
function phaseList(lines: ReadonlyArray<string>): Array<string> {
  const roadmap = roadmapLines(lines)
  return roadmap
    .filter((line) => PHASE_LINE.test(line))
    .map((line) => (PHASE_LINE.exec(line) as RegExpExecArray)[1])
}

/** One `### Phase N: name` section, as its heading and its rows. */
type PhaseSection = {
  number: number
  name: string
  rows: Array<string>
}

function phaseSections(lines: ReadonlyArray<string>): Array<PhaseSection> {
  const roadmap = roadmapLines(lines)
  const sections: Array<PhaseSection> = []
  let current: PhaseSection | null = null
  for (const line of roadmap) {
    const heading = PHASE_HEADING.exec(line)
    if (heading) {
      current = { number: Number(heading[1]), name: heading[2], rows: [] }
      sections.push(current)
      continue
    }
    if (/^#{1,3} /.test(line)) {
      current = null
      continue
    }
    if (current && line.startsWith("- ")) current.rows.push(line)
  }
  return sections
}

void test("the roadmap lists every phase once, in order", () => {
  const numbers = phaseList(readPlan().split("\n"))

  assert.ok(
    numbers.length >= 6,
    `roadmap lists its phases, got ${numbers.length}`,
  )
  assert.deepEqual(
    numbers,
    numbers.map((_, index) => String(index + 1)),
    "roadmap rows are numbered 1..n without a gap",
  )
})

void test("every listed phase has a section of its own", () => {
  const lines = readPlan().split("\n")
  const listed = phaseList(lines)
  const sections = phaseSections(lines)

  assert.deepEqual(
    sections.map((section) => String(section.number)),
    listed,
    "each '- Phase N' row has a '### Phase N' section and no other",
  )
})

void test("every phase section says whether it is done and what closed it", () => {
  const sections = phaseSections(readPlan().split("\n"))

  for (const section of sections) {
    assert.match(
      `### Phase ${section.number}: ${section.name}`,
      PHASE_HEADING_STATUS,
      `phase ${section.number} heading carries ' - done|in progress|not started'`,
    )
    assert.ok(
      section.rows.length > 0,
      `phase ${section.number} lists at least one row`,
    )
    for (const row of section.rows) {
      const status = ROW_STATUS.exec(row)
      assert.ok(
        status !== null,
        `phase ${section.number} row states its status: ${row}`,
      )
      assert.match(
        status[2],
        /\bsegment \d+\b|\btag v?\d+\.\d+\.\d+\b/i,
        `phase ${section.number} row names the segment or tag that settled it: ${row}`,
      )
    }
  }
})

void test("the roadmap names phase 6 closed by segment 24, not by its heading alone", () => {
  const sections = phaseSections(readPlan().split("\n"))
  const phase6 = sections.find((section) => section.number === 6)

  assert.ok(phase6, "roadmap carries a phase 6 section")
  assert.match(
    `### Phase ${phase6.number}: ${phase6.name}`,
    PHASE_HEADING_STATUS,
    "phase 6 heading states its status",
  )
  const statuses = phase6.rows.map((row) => ROW_STATUS.exec(row)?.[1] ?? "none")
  assert.equal(
    statuses.every((status) => status === "done"),
    true,
    `every phase 6 row is done, got ${statuses.join(", ")}`,
  )
  const text = phase6.rows.join("\n")
  assert.match(
    text,
    /\bsegment 2[4-7]\b/,
    "phase 6 rows name the segments that closed them",
  )
})
