import assert from "node:assert/strict"
import test from "node:test"

import { STATUS_HEADERS, main, shapeOf } from "../scripts/probe-status.mjs"

interface CapturedRequest {
  url: string
  init: RequestInit | undefined
}

function hrefOf(url: string | URL | Request): string {
  if (typeof url === "string") return url
  if (url instanceof URL) return url.href
  return url.url
}

function fakeFetch(
  respond: (
    url: string,
    init: RequestInit | undefined,
  ) => Response | Promise<Response>,
) {
  const calls: Array<CapturedRequest> = []
  const fetchImpl = (url: string | URL | Request, init?: RequestInit) => {
    const href = hrefOf(url)
    calls.push({ url: href, init })
    return Promise.resolve(respond(href, init))
  }
  return { calls, fetchImpl: fetchImpl as typeof fetch }
}

function capture() {
  const out: Array<string> = []
  const err: Array<string> = []
  return {
    out,
    err,
    options: {
      stdout: (line: string) => {
        out.push(line)
        return true
      },
      stderr: (line: string) => {
        err.push(line)
        return true
      },
    },
  }
}

void test("shapeOf describes structure without leaf values", () => {
  assert.equal(shapeOf(null), "null")
  assert.equal(shapeOf("secret-token"), "string")
  assert.equal(shapeOf(42), "number")
  assert.equal(shapeOf(true), "boolean")
  assert.equal(shapeOf([]), "array<empty>")
  assert.equal(shapeOf([{ secret: "value" }]), "array(1)<{secret: string}>")
  assert.equal(shapeOf({ b: 1, a: "x" }), "{a: string, b: number}")
  assert.equal(shapeOf({ a: { b: { c: { d: 1 } } } }), "{a: {b: {c: object}}}")
  assert.equal(shapeOf([[[[1]]]]), "array(1)<array(1)<array(1)<array>>>")
})

void test("--help exits 0 without a network request", async () => {
  const { calls, fetchImpl } = fakeFetch(() => {
    throw new Error("must not fetch")
  })
  const { out, err, options } = capture()

  const code = await main(["--help"], { fetchImpl, ...options })

  assert.equal(code, 0)
  assert.equal(calls.length, 0)
  assert.match(out.join("\n"), /probe-status {2}report duck\.ai \/status/)
  assert.match(out.join("\n"), /--base-url URL/)
  assert.deepEqual(err, [])
})

void test("invalid arguments exit 2 without a network request", async () => {
  const { calls, fetchImpl } = fakeFetch(() => {
    throw new Error("must not fetch")
  })

  for (const [argv, pattern] of [
    [["--bogus"], /unknown argument: --bogus/],
    [["--base-url"], /--base-url needs a value/],
    [["--timeout-ms", "0"], /--timeout-ms needs a positive number/],
    [["--timeout-ms", "-5"], /--timeout-ms needs a positive number/],
    [["--timeout-ms", "abc"], /--timeout-ms needs a positive number/],
  ] as Array<[Array<string>, RegExp]>) {
    const { out, err, options } = capture()
    const code = await main(argv, { fetchImpl, ...options })
    assert.equal(code, 2, argv.join(" "))
    assert.deepEqual(out, [])
    assert.match(err.join("\n"), pattern)
  }
  assert.equal(calls.length, 0)
})

void test("--json reports status, headers and shape without secrets", async () => {
  const secrets = ["COOKIE_SECRET", "VQD4_SECRET", "HASH_SECRET", "LEAF_SECRET"]
  const { calls, fetchImpl } = fakeFetch(
    () =>
      new Response(JSON.stringify({ status: "ok", grant: secrets[3] }), {
        status: 200,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "set-cookie": `dcs=${secrets[0]}; Path=/`,
          "x-vqd-4": secrets[1],
          "x-vqd-hash-1": secrets[2],
        },
      }),
  )
  const { out, err, options } = capture()
  const code = await main(
    [
      "--json",
      "--base-url",
      "http://127.0.0.1:9999/duckchat/v1/",
      "--timeout-ms",
      "250",
    ],
    { fetchImpl, ...options },
  )
  assert.equal(code, 0)
  assert.deepEqual(err, [])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, "http://127.0.0.1:9999/duckchat/v1/status")
  const init = calls[0].init
  assert.ok(init)
  assert.equal(init.method, "GET")
  assert.deepEqual(init.headers, STATUS_HEADERS)
  assert.equal(init.signal instanceof AbortSignal, true)

  const text = out.join("\n")
  for (const secret of secrets) assert.equal(text.includes(secret), false)
  const result = JSON.parse(text) as Record<string, unknown>
  assert.equal(result.url, "http://127.0.0.1:9999/duckchat/v1/status")
  assert.equal(result.status, 200)
  assert.equal(result.ok, true)
  assert.equal(result.contentType, "application/json; charset=utf-8")
  assert.equal(result.hasVqd4, true)
  assert.equal(result.hasVqdHash1, true)
  const names = result.headerNames as Array<string>
  for (const name of ["set-cookie", "x-vqd-4", "x-vqd-hash-1"]) {
    assert.ok(names.includes(name))
  }
  assert.equal(result.responseShape, "{grant: string, status: string}")
})

void test("human output reports both VQD header states without values", async () => {
  const secretHash = "SECRET_HASH_ONLY"
  const secretLeaf = "SECRET_LEAF_ONLY"
  const { fetchImpl } = fakeFetch(
    () =>
      new Response(JSON.stringify({ grant: null, status: secretLeaf }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-vqd-hash-1": secretHash,
        },
      }),
  )
  const { out, err, options } = capture()

  const code = await main(["--base-url", "http://stub.test/v1"], {
    fetchImpl,
    ...options,
  })

  assert.equal(code, 0)
  assert.deepEqual(err, [])
  const text = out.join("\n")
  assert.match(text, /x-vqd-4 {6}missing/)
  assert.match(text, /x-vqd-hash-1 present/)
  assert.match(text, /headers {6}content-type, x-vqd-hash-1/)
  assert.match(text, /shape {8}\{grant: null, status: string\}/)
  assert.equal(text.includes(secretHash), false)
  assert.equal(text.includes(secretLeaf), false)
})

void test("request failures exit 1 in human and JSON modes", async () => {
  const failure = new Error("connect ECONNREFUSED")
  const fetchImpl = (() => Promise.reject(failure)) as unknown as typeof fetch

  const human = capture()
  assert.equal(
    await main(["--base-url", "http://127.0.0.1:1/v1"], {
      fetchImpl,
      ...human.options,
    }),
    1,
  )
  assert.deepEqual(human.out, [])
  assert.match(
    human.err.join("\n"),
    /probe-status: request failed: connect ECONNREFUSED/,
  )

  const json = capture()
  assert.equal(
    await main(["--json", "--base-url", "http://127.0.0.1:1/v1"], {
      fetchImpl,
      ...json.options,
    }),
    1,
  )
  assert.deepEqual(json.err, [])
  const payload = JSON.parse(json.out.join("\n")) as {
    url: string
    error: string
  }
  assert.equal(payload.url, "http://127.0.0.1:1/v1/status")
  assert.match(payload.error, /connect ECONNREFUSED/)
})

void test("describes non-JSON and malformed bodies without echoing them", async () => {
  const nonJson = fakeFetch(
    () =>
      new Response("SECRET_BODY", {
        status: 503,
        headers: { "content-type": "text/html" },
      }),
  )
  const first = capture()
  assert.equal(
    await main(["--json", "--base-url", "http://stub.test/v1"], {
      fetchImpl: nonJson.fetchImpl,
      ...first.options,
    }),
    0,
  )
  const firstText = first.out.join("\n")
  assert.equal(firstText.includes("SECRET_BODY"), false)
  const firstResult = JSON.parse(firstText) as Record<string, unknown>
  assert.equal(firstResult.status, 503)
  assert.equal(firstResult.ok, false)
  assert.equal(firstResult.responseShape, "non-json(text 11 bytes)")

  const badJson = fakeFetch(
    () =>
      new Response("SECRET_HALF", {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  )
  const second = capture()
  assert.equal(
    await main(["--json", "--base-url", "http://stub.test/v1"], {
      fetchImpl: badJson.fetchImpl,
      ...second.options,
    }),
    0,
  )
  const secondText = second.out.join("\n")
  assert.equal(secondText.includes("SECRET_HALF"), false)
  const secondResult = JSON.parse(secondText) as Record<string, unknown>
  assert.equal(secondResult.responseShape, "invalid-json(text 11 bytes)")
})
