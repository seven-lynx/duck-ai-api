import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"

import {
  isVqdChallengeToken,
  solveVqdChallenge,
} from "../src/lib/vqd-challenge.ts"

function sha256Base64(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("base64")
}

function encodeChallenge(script: string): string {
  return Buffer.from(script, "utf8").toString("base64")
}

const INNER_HTML_CHALLENGE = `(async function(){const el=document.createElement("div");el.innerHTML="<p><div></p><p></div";const value=String(5184+el.innerHTML.length*el.querySelectorAll("*").length);return {"server_hashes":["s1"],"client_hashes":["ua-test",value],"signals":{},"meta":{"v":"4","challenge_id":"id-1","timestamp":"1","debug":"d"}};})()`

const BROWSER_SHIM_CHALLENGE = `(async function(){const iframe=window.top.document.querySelector("#jsa");const meta=iframe.contentDocument.querySelector('meta[http-equiv="Content-Security-Policy"]');const value=[meta.getAttribute("content")==="default-src 'none'; script-src 'unsafe-inline';",iframe.getAttribute("sandbox")==="allow-scripts allow-same-origin",window.top.hasOwnProperty("__DDG_BE_VERSION__"),window.top.hasOwnProperty("__DDG_FE_CHAT_HASH__"),navigator.webdriver===true].map(Number).reduce((a,b)=>a+b,0);return {"server_hashes":[],"client_hashes":[navigator.userAgent,value],"signals":{},"meta":{"v":"4","challenge_id":"id-2","timestamp":"2"}};})()`

void test("recognizes only base64-encoded challenge scripts", () => {
  assert.equal(isVqdChallengeToken(encodeChallenge(INNER_HTML_CHALLENGE)), true)
  assert.equal(isVqdChallengeToken("hash-token"), false)
  assert.equal(isVqdChallengeToken(""), false)
  assert.equal(isVqdChallengeToken("   "), false)
})

void test("solves the innerHTML challenge like the duck.ai browser and adds meta", async () => {
  const token = encodeChallenge(INNER_HTML_CHALLENGE)
  const header = await solveVqdChallenge(token, {
    origin: "https://duck.ai",
    now: () => 1000,
  })

  const solved = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as {
    server_hashes: Array<string>
    client_hashes: Array<string>
    signals: Record<string, unknown>
    meta: Record<string, unknown>
  }

  // Chromium normalizes "<p><div></p><p></div" to 32 characters with 4 descendants.
  assert.deepEqual(solved.client_hashes, [
    sha256Base64("ua-test"),
    sha256Base64("5312"),
  ])
  assert.deepEqual(solved.server_hashes, ["s1"])
  assert.deepEqual(solved.signals, {})
  assert.equal(solved.meta.v, "4")
  assert.equal(solved.meta.challenge_id, "id-1")
  assert.equal(solved.meta.origin, "https://duck.ai")
  assert.equal(solved.meta.duration, "0")
  assert.equal(typeof solved.meta.stack, "string")
  assert.ok(String(solved.meta.stack).length > 0)
})

void test("provides the #jsa iframe and window globals the challenge checks", async () => {
  const token = encodeChallenge(BROWSER_SHIM_CHALLENGE)
  const header = await solveVqdChallenge(token, {
    origin: "https://duck.ai",
    now: () => 5000,
  })
  const solved = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as {
    client_hashes: Array<string>
  }
  const expectedValue = "4"

  assert.equal(
    solved.client_hashes[0],
    sha256Base64(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36",
    ),
  )
  assert.equal(solved.client_hashes[1], sha256Base64(expectedValue))
})

void test("rejects a challenge response with an unexpected shape", async () => {
  const token = encodeChallenge(
    `(async function(){return {"client_hashes":"not-an-array","async function":true};})()`,
  )
  await assert.rejects(
    solveVqdChallenge(token, { origin: "https://duck.ai" }),
    /unexpected shape/,
  )
})
