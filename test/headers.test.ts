import assert from "node:assert/strict"
import test from "node:test"

import {
  BROWSER_BASE_HEADERS,
  BROWSER_USER_AGENT,
  STATIC_HEADERS,
  createCookie,
  generateRandomHeaders,
  randomDcm,
  randomDcs,
} from "../src/lib/headers.ts"

void test("formats cookie pairs", () => {
  assert.equal(createCookie({ dcs: "1", dcm: "5" }), "dcs=1; dcm=5")
  assert.equal(createCookie({}), "")
  assert.equal(createCookie({ a: "x=y", b: "2" }), "a=x=y; b=2")
})

void test("generates dcs and dcm values within their ranges", () => {
  for (let index = 0; index < 100; index++) {
    const dcs = randomDcs()
    assert.match(dcs, /^(?:10|\d)$/)
    const dcm = randomDcm()
    assert.match(dcm, /^[0-8]$/)
  }
})

void test("uses one consistent Chromium fingerprint for upstream requests", () => {
  assert.equal(BROWSER_BASE_HEADERS["User-Agent"], BROWSER_USER_AGENT)
  assert.match(BROWSER_USER_AGENT, /Chrome\/134\.0\.0\.0/)
  assert.match(
    BROWSER_BASE_HEADERS["Sec-Ch-UA"] ?? "",
    /Google Chrome";v="134"/,
  )
  assert.equal(BROWSER_BASE_HEADERS.Origin, "https://duck.ai")
  assert.equal(BROWSER_BASE_HEADERS.Referer, "https://duck.ai/")
})

void test("generates browser-like headers with the required values", () => {
  const headers = generateRandomHeaders()

  assert.match(headers["User-Agent"] ?? "", /^Mozilla\/5\.0 \(/)
  assert.ok((headers["Accept-Language"] ?? "").includes("en-US"))
  assert.ok((headers["Accept-Encoding"] ?? "").includes("gzip"))

  assert.equal(STATIC_HEADERS.Host, "duckduckgo.com")
  assert.equal(STATIC_HEADERS.Referer, "https://duckduckgo.com/")
  assert.equal(STATIC_HEADERS.Origin, "https://duckduckgo.com/")
  assert.match(STATIC_HEADERS["User-Agent"], /Firefox\//)
})
