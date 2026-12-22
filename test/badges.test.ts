import assert from "node:assert/strict"
import test from "node:test"

import {
  COLORS,
  PROGRESS_ID,
  STATES,
  STATE_COLORS,
  badgesOf,
  colorOf,
  endpointOf,
  hexOf,
  measure,
  platformBadge,
  progressBadge,
  progressColor,
  progressText,
  svgOf,
} from "../scripts/badges.mjs"

const SAMPLE = {
  progress: { closed: 1, total: 2 },
  platforms: [
    { id: "alpha", name: "Alpha", state: "live" },
    { id: "beta", name: "Beta", state: "planned" },
  ],
}

void test("maps the seven states to shields colors", () => {
  assert.deepEqual(STATES, [
    "planned",
    "building",
    "beta",
    "live",
    "deprecated",
    "paused",
    "archived",
  ])
  assert.deepEqual(Object.keys(STATE_COLORS), STATES)
  assert.equal(colorOf("live"), "brightgreen")
  assert.equal(colorOf("unknown"), "")
  assert.equal(hexOf("brightgreen"), "#4c1")
  assert.equal(hexOf("unknown"), "")
  assert.equal(Object.keys(COLORS).length, 7)
  assert.equal(PROGRESS_ID, "progress")
})

void test("derives progress text and color and refuses bad counts", () => {
  assert.equal(progressText({ closed: 0, total: 3 }), "0/3")
  assert.equal(progressText({ closed: 3, total: 3 }), "3/3")
  assert.equal(progressColor({ closed: 0, total: 3 }), "lightgrey")
  assert.equal(progressColor({ closed: 1, total: 3 }), "orange")
  assert.equal(progressColor({ closed: 3, total: 3 }), "brightgreen")
  assert.throws(() => progressText({ closed: 4, total: 3 }), /more than/)
  assert.throws(() => progressText({ closed: -1, total: 3 }), /whole number/)
  assert.throws(() => progressText({ closed: 1, total: 1.5 }), /whole number/)
  assert.throws(() => progressColor({ closed: 4, total: 3 }), /more than/)
  assert.throws(() => progressColor({ closed: 1.5, total: 3 }), /whole number/)
})

void test("measures printable ASCII and refuses unmeasurable text", () => {
  assert.equal(measure("a"), 7)
  assert.equal(measure("ab"), 14)
  assert.equal(measure("A&B"), 26)
  assert.throws(() => measure(""), /non-empty/)
  assert.throws(() => measure(5 as unknown as string), /non-empty/)
  assert.throws(() => measure("caf\u00e9"), /U\+00E9/)
  assert.throws(() => measure("\u{1F642}"), /U\+1F642/)
})

void test("renders deterministic flat-square SVG with escaped text", () => {
  const badge = { label: "A&B", message: "live", color: "brightgreen" }
  const first = svgOf(badge)
  const second = svgOf({ ...badge })

  assert.equal(first, second)
  assert.match(
    first,
    /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="66" height="20" role="img" aria-label="A&amp;B: live">/,
  )
  assert.ok(first.includes("<title>A&amp;B: live</title>"))
  assert.ok(first.includes('<rect width="36" height="20" fill="#555"/>'))
  assert.ok(first.includes('<rect x="36" width="30" height="20" fill="#4c1"/>'))
  assert.ok(first.endsWith("</svg>\n"))
  assert.throws(
    () => svgOf({ ...badge, color: "purple" }),
    /not a shields color/,
  )
})

void test("builds endpoint, platform and progress badges", () => {
  const badge = { label: "Alpha", message: "live", color: "brightgreen" }
  assert.deepEqual(endpointOf(badge), {
    schemaVersion: 1,
    label: "Alpha",
    message: "live",
    color: "brightgreen",
  })
  assert.throws(
    () => endpointOf({ ...badge, color: "purple" }),
    /not a shields color/,
  )
  assert.deepEqual(
    platformBadge({ id: "alpha", name: "Alpha", state: "beta" }),
    { label: "Alpha", message: "beta", color: "yellow" },
  )
  assert.deepEqual(
    platformBadge({ id: "alpha", name: "Alpha", state: "planned" }, "live"),
    { label: "Alpha", message: "live", color: "brightgreen" },
  )
  assert.throws(
    () => platformBadge({ id: "alpha", name: "Alpha", state: "unknown" }),
    /not one of the seven states/,
  )
  assert.deepEqual(progressBadge({ closed: 2, total: 5 }), {
    label: "progress",
    message: "2/5",
    color: "orange",
  })
})

void test("badgesOf lists platform images in order then progress", () => {
  const wanted = badgesOf(SAMPLE) as Array<{
    id: string
    file: string
    text: string
  }>
  assert.deepEqual(
    wanted.map((item) => [item.id, item.file]),
    [
      ["alpha", "docs/badges/alpha.svg"],
      ["beta", "docs/badges/beta.svg"],
      ["progress", "docs/badges/progress.svg"],
    ],
  )
  assert.ok(wanted[0].text.includes("Alpha"))
  assert.ok(wanted[0].text.includes("live"))
  assert.ok(wanted[2].text.includes("1/2"))
})

void test("badgesOf applies state overrides and refuses bad entries", () => {
  const overridden = badgesOf({
    progress: { closed: 0, total: 1 },
    states: { alpha: "archived" },
    platforms: [{ id: "alpha", name: "Alpha", state: "live" }],
  }) as Array<{ text: string }>
  assert.ok(overridden[0].text.includes("archived"))

  assert.throws(() => badgesOf({ platforms: [] }), /needs a `progress` object/)
  assert.throws(
    () => badgesOf({ progress: { closed: 0, total: 1 } }),
    /needs a `platforms` array/,
  )
  assert.throws(
    () =>
      badgesOf({
        progress: { closed: 0, total: 1 },
        platforms: [{ id: "Bad Id", name: "X", state: "live" }],
      }),
    /not a platform id/,
  )
  assert.throws(
    () =>
      badgesOf({
        progress: { closed: 0, total: 1 },
        platforms: [{ id: "progress", name: "X", state: "live" }],
      }),
    /no platform may claim it/,
  )
  assert.throws(
    () =>
      badgesOf({
        progress: { closed: 0, total: 1 },
        platforms: [
          { id: "a", name: "A", state: "live" },
          { id: "a", name: "B", state: "beta" },
        ],
      }),
    /share the id/,
  )
  assert.throws(
    () =>
      badgesOf({
        progress: { closed: 0, total: 1 },
        platforms: [{ id: "a", name: "A", state: "bogus" }],
      }),
    /not one of the seven states/,
  )
})
