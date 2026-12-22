import assert from "node:assert/strict"
import test from "node:test"

import { UpstreamResponseError } from "../src/lib/errors.ts"
import {
  firstInlineImage,
  imageToOpenAI,
  parseInlineImages,
} from "../src/lib/images.ts"

void test("parses markdown, html, bare data URI and bare image URLs in order", () => {
  const text = [
    "Here is one: ![a](data:image/png;base64,QUJD)",
    "and ![b](https://example.test/b.jpg?x=1)",
    '<img src="https://example.test/c.webp">',
    "bare https://example.test/d.gif and a page https://example.test/page",
    "![dup](https://example.test/b.jpg?x=1)",
    "data:image/jpeg;base64,REVG",
  ].join("\n")

  const images = parseInlineImages(text)

  assert.deepEqual(images, [
    {
      kind: "base64",
      mimeType: "image/png",
      base64: "QUJD",
      dataUri: "data:image/png;base64,QUJD",
    },
    { kind: "url", url: "https://example.test/b.jpg?x=1" },
    { kind: "url", url: "https://example.test/c.webp" },
    { kind: "url", url: "https://example.test/d.gif" },
    {
      kind: "base64",
      mimeType: "image/jpeg",
      base64: "REVG",
      dataUri: "data:image/jpeg;base64,REVG",
    },
  ])
})

void test("ignores non-image links and malformed data URIs", () => {
  const text = [
    "[plain](https://example.test/page)",
    "![broken](data:image/png;base64,!!!)",
    "nothing to see here",
  ].join("\n")

  assert.deepEqual(parseInlineImages(text), [])
  assert.equal(firstInlineImage(text), undefined)
})

void test("returns the first inline image", () => {
  const image = firstInlineImage(
    "prefix ![x](https://example.test/x.png) suffix ![y](https://example.test/y.png)",
  )

  assert.deepEqual(image, { kind: "url", url: "https://example.test/x.png" })
})

void test("converts a parsed image to the requested OpenAI shape", () => {
  const base64 = {
    kind: "base64" as const,
    mimeType: "image/png",
    base64: "QUJD",
    dataUri: "data:image/png;base64,QUJD",
  }
  const url = { kind: "url" as const, url: "https://example.test/a.png" }

  assert.deepEqual(imageToOpenAI(base64), { b64_json: "QUJD" })
  assert.deepEqual(imageToOpenAI(base64, "b64_json"), { b64_json: "QUJD" })
  assert.deepEqual(imageToOpenAI(base64, "url"), {
    url: "data:image/png;base64,QUJD",
  })
  assert.deepEqual(imageToOpenAI(url), { url: "https://example.test/a.png" })
  assert.deepEqual(imageToOpenAI(url, "url"), {
    url: "https://example.test/a.png",
  })
})

void test("rejects a URL image when b64_json is requested", () => {
  const url = { kind: "url" as const, url: "https://example.test/a.png" }

  assert.throws(
    () => imageToOpenAI(url, "b64_json"),
    (error: unknown) => {
      assert.ok(error instanceof UpstreamResponseError)
      assert.equal(error.status, 502)
      assert.equal(error.type, "upstream_error")
      assert.match(error.message, /b64_json/)
      assert.match(error.message, /URL/)
      return true
    },
  )
})
