import consola from "consola"

import { UpstreamResponseError, errorFromUpstreamResponse } from "~/lib/errors"
import { state } from "~/lib/state"
import { getUpstreamClient } from "~/services/upstream/instance"

/**
 * Mainly used to fetch x-vqd-4 token.
 *
 * Send `x-vqd-accept: 1` and the server will respond with `x-vqd-4` in the headers
 */
export async function getStatus() {
  const response = await getUpstreamClient().request("/status", {
    method: "GET",
    headers: {
      ...state.headers,
      "cache-control": "no-store",
      "x-vqd-accept": "1",
    },
  })

  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw errorFromUpstreamResponse(response, "Upstream status request")
  }

  const status = response.status
  const contentType = response.headers.get("content-type")

  let data: StatusResponse
  try {
    data = (await response.json()) as StatusResponse
  } catch (error) {
    throw new UpstreamResponseError(
      "Upstream status response was not valid JSON",
      { cause: error },
    )
  }

  return {
    headers: response.headers,
    response: data,
    status,
    contentType,
  }
}

export async function getXqvd4() {
  const { headers, status, contentType } = await getStatus()
  const xqvd4 = headers.get("x-vqd-4")

  if (!xqvd4) {
    throw missingVqdHeaderError(headers, status, contentType)
  }

  return xqvd4
}

function missingVqdHeaderError(
  headers: Headers,
  status: number,
  contentType: string | null,
): UpstreamResponseError {
  const identity = `HTTP ${status}, content-type ${contentType ?? "none"}`
  const names: Array<string> = []
  // The TS DOM lib exposes Headers.forEach but not the runtime iterator.
  // eslint-disable-next-line unicorn/no-array-for-each
  headers.forEach((_value, name) => {
    names.push(name)
  })
  const headerNames = names.sort().join(", ")
  consola.error(
    `Upstream status response is missing the x-vqd-4 header (${identity}); response header names: ${headerNames}`,
  )
  return new UpstreamResponseError(
    `Upstream status response is missing the x-vqd-4 header (${identity})`,
    { code: "missing_vqd_header" },
  )
}

interface StatusResponse {
  status: string
}
