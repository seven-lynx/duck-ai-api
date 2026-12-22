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
  }
}

export async function getXqvd4() {
  const { headers, response } = await getStatus()
  const xqvd4 = headers.get("x-vqd-4")

  if (!xqvd4) {
    consola.error("x-vqd-4 header not found", headers, response)
    throw new UpstreamResponseError("x-vqd-4 header not found")
  }

  return xqvd4
}

interface StatusResponse {
  status: string
}
