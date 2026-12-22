import type { TestContext } from "node:test"

import { server } from "../../src/server.ts"
import {
  UpstreamClient,
  type UpstreamClientOptions,
} from "../../src/services/upstream/client.ts"
import { setUpstreamClient } from "../../src/services/upstream/instance.ts"
import {
  startFakeUpstream,
  type FakeUpstream,
  type FakeUpstreamOptions,
} from "./fake-upstream.ts"

export interface RouteSetup {
  upstream: FakeUpstream
  client: UpstreamClient
}

export async function setup(
  t: TestContext,
  options: FakeUpstreamOptions = {},
  clientOptions: UpstreamClientOptions = {},
): Promise<RouteSetup> {
  const upstream = await startFakeUpstream(options)
  t.after(async () => {
    await upstream.close()
  })
  const client = new UpstreamClient({
    baseUrl: upstream.url,
    retries: 0,
    retryDelayMs: 0,
    timeoutMs: 10_000,
    ...clientOptions,
  })
  setUpstreamClient(client)
  t.after(() => {
    setUpstreamClient(undefined)
  })
  return { upstream, client }
}

export function stubClient(
  t: TestContext,
  options: UpstreamClientOptions,
): UpstreamClient {
  const client = new UpstreamClient(options)
  setUpstreamClient(client)
  t.after(() => {
    setUpstreamClient(undefined)
  })
  return client
}

export async function postChat(
  body: unknown,
  init: RequestInit = {},
): Promise<Response> {
  return await server.request("http://localhost/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
    ...init,
  })
}

export async function postImage(
  body: unknown,
  path = "/v1/images/generations",
): Promise<Response> {
  return await server.request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
}

export function sseData(text: string): Array<string> {
  return text
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data: "))
    .map((line) => line.slice("data: ".length))
}

export async function waitFor(
  predicate: () => boolean,
  timeoutMs = 1_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("condition was not reached")
    await new Promise((resolve) => {
      setTimeout(resolve, 5)
    })
  }
}

export function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input
  if (input instanceof URL) return input.href
  return input.url
}
