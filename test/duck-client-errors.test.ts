import assert from "node:assert/strict"
import test from "node:test"

import {
  DuckClientError,
  chatCompletion,
  extractContent,
  main,
  parseArgs,
  resolveOptions,
} from "../fleet/duck-client.mjs"

function rejectingFetch(name: string, message: string): typeof fetch {
  return (() => {
    const error = new Error(message)
    error.name = name
    return Promise.reject(error)
  }) as unknown as typeof fetch
}

function responseFetch(response: Response): typeof fetch {
  return (() => Promise.resolve(response)) as unknown as typeof fetch
}

void test("cli parser refuses empty option values and extra positionals", () => {
  assert.throws(
    () => parseArgs(["hello", "--model="]),
    /--model requires a value/,
  )
  assert.throws(
    () => parseArgs(["hello", "--model"]),
    /--model requires a value/,
  )
  assert.throws(
    () => parseArgs(["hello", "--api-key="]),
    /--api-key requires a value/,
  )
  assert.throws(
    () => parseArgs(["hello", "--timeout-ms="]),
    /--timeout-ms requires a value/,
  )
  assert.throws(
    () => parseArgs(["hello", "extra"]),
    /unexpected argument: extra/,
  )
  assert.throws(() => parseArgs(["--unknown"]), /unknown option: --unknown/)

  const parsed = parseArgs([
    "hello",
    "--model=llama-3.3",
    "--timeout-ms",
    "500",
    "--json",
  ])
  assert.equal(parsed.model, "llama-3.3")
  assert.equal(parsed.timeoutMs, 500)
  assert.equal(parsed.json, true)
  assert.equal(parseArgs(["--", "-prompt"]).prompt, "-prompt")
})

void test("resolveOptions validates base URL, model and timeout", () => {
  assert.throws(
    () => resolveOptions({ baseUrl: "ftp://x" }, {}),
    /base URL must start/,
  )
  assert.throws(
    () => resolveOptions({ model: "   " }, {}),
    /model must be a non-empty string/,
  )
  assert.throws(
    () => resolveOptions({ timeoutMs: 0 }, {}),
    /timeout must be a positive number/,
  )
  assert.throws(
    () => resolveOptions({ timeoutMs: Number.NaN }, {}),
    /timeout must be a positive number/,
  )
  assert.throws(
    () => resolveOptions({ timeoutMs: "50" as unknown as number }, {}),
    /timeout must be a positive number/,
  )

  const resolved = resolveOptions(
    {},
    {
      DUCK_CLIENT_BASE_URL: " http://example.test/v1/ ",
      DUCK_CLIENT_MODEL: " llama-3.3 ",
      DUCK_API_KEY: " key ",
    },
  )
  assert.deepEqual(resolved, {
    baseUrl: "http://example.test/v1",
    model: "llama-3.3",
    apiKey: "key",
    timeoutMs: 60_000,
  })
  assert.equal(resolveOptions({}, { DUCK_API_KEY: "   " }).apiKey, undefined)
})

void test("helper client maps timeout and abort failures to DuckClientError", async () => {
  const timeout = rejectingFetch("TimeoutError", "timed out")
  await assert.rejects(
    () =>
      chatCompletion("hi", {
        baseUrl: "http://127.0.0.1:9/v1",
        timeoutMs: 50,
        env: {},
        fetchImpl: timeout,
      }),
    (error: unknown) => {
      assert.ok(error instanceof DuckClientError)
      assert.match(error.message, /timed out after 50ms/)
      assert.equal(error.status, undefined)
      return true
    },
  )

  const abort = rejectingFetch("AbortError", "aborted")
  await assert.rejects(
    () =>
      chatCompletion("hi", {
        baseUrl: "http://127.0.0.1:9/v1",
        timeoutMs: 50,
        env: {},
        fetchImpl: abort,
      }),
    /timed out after 50ms/,
  )
})

void test("helper client maps network and non-JSON failures", async () => {
  const network = rejectingFetch("Error", "connect ECONNREFUSED 127.0.0.1:9")
  await assert.rejects(
    () =>
      chatCompletion("hi", {
        baseUrl: "http://127.0.0.1:9/v1",
        env: {},
        fetchImpl: network,
      }),
    (error: unknown) => {
      assert.ok(error instanceof DuckClientError)
      assert.match(
        error.message,
        /could not reach http:\/\/127\.0\.0\.1:9\/v1: connect ECONNREFUSED/,
      )
      return true
    },
  )

  const nonJson = responseFetch(
    new Response("not json", {
      status: 200,
      headers: { "content-type": "text/plain" },
    }),
  )
  await assert.rejects(
    () =>
      chatCompletion("hi", {
        baseUrl: "http://127.0.0.1:9/v1",
        env: {},
        fetchImpl: nonJson,
      }),
    /non-JSON response/,
  )
})

void test("helper client reports text HTTP errors with status", async () => {
  const fetchImpl = responseFetch(
    new Response("upstream exploded", {
      status: 500,
      headers: { "content-type": "text/plain" },
    }),
  )
  await assert.rejects(
    () =>
      chatCompletion("hi", {
        baseUrl: "http://127.0.0.1:9/v1",
        env: {},
        fetchImpl,
      }),
    (error: unknown) => {
      assert.ok(error instanceof DuckClientError)
      assert.equal(error.status, 500)
      assert.match(error.message, /HTTP 500: upstream exploded/)
      return true
    },
  )
})

void test("extractContent rejects a completion without content", () => {
  assert.equal(
    extractContent({ choices: [{ message: { content: "ok" } }] }),
    "ok",
  )
  assert.throws(
    () => extractContent({}),
    /did not contain choices\[0\]\.message\.content/,
  )
  assert.throws(
    () => extractContent({ choices: [{ message: { content: 1 } }] }),
    /did not contain choices\[0\]\.message\.content/,
  )
})

void test("cli reads a stdin prompt and prints JSON output", async () => {
  const calls: Array<{ body: string }> = []
  const completion = {
    id: "chatcmpl-stdin",
    choices: [{ message: { role: "assistant", content: "from stdin" } }],
  }
  const fetchImpl = ((_url: string | URL | Request, init?: RequestInit) => {
    calls.push({ body: typeof init?.body === "string" ? init.body : "" })
    return Promise.resolve(
      new Response(JSON.stringify(completion), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    )
  }) as unknown as typeof fetch
  let stdout = ""
  let stderr = ""
  let readStdinCalls = 0

  const code = await main(["-", "--json"], {
    env: {},
    fetchImpl,
    readStdin: () => {
      readStdinCalls += 1
      return Promise.resolve("prompt from stdin")
    },
    stdout: (text: string) => {
      stdout += text
    },
    stderr: (text: string) => {
      stderr += text
    },
  })

  assert.equal(code, 0)
  assert.equal(stderr, "")
  assert.equal(readStdinCalls, 1)
  assert.deepEqual(JSON.parse(stdout), completion)
  assert.ok(stdout.endsWith("\n"))
  const body = JSON.parse(calls[0].body) as {
    messages: Array<{ role: string; content: string }>
  }
  assert.deepEqual(body.messages, [
    { role: "user", content: "prompt from stdin" },
  ])
})

void test("cli prints help and reports runtime failures with exit 1", async () => {
  let stdout = ""
  let stderr = ""
  const io = {
    env: {},
    stdout: (text: string) => {
      stdout += text
    },
    stderr: (text: string) => {
      stderr += text
    },
  }

  assert.equal(await main(["--help"], io), 0)
  assert.match(stdout, /usage: node fleet\/duck-client\.mjs <prompt>/)

  const failing = rejectingFetch("Error", "socket closed")
  assert.equal(await main(["hello"], { ...io, fetchImpl: failing }), 1)
  assert.match(
    stderr,
    /error: could not reach http:\/\/127\.0\.0\.1:4141\/v1: socket closed/,
  )

  stderr = ""
  assert.equal(await main(["   "], { ...io, fetchImpl: failing }), 1)
  assert.match(stderr, /error: prompt must be a non-empty string/)
})
