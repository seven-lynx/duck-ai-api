import consola from "consola"

import { UpstreamResponseError, errorFromUpstreamResponse } from "~/lib/errors"
import { getPoolStatusCounts, type PoolStatusCounts } from "~/lib/pool-state"
import { VQD4_HEADER, VQD_HASH_HEADER, type VqdToken } from "~/lib/sessions"
import { state } from "~/lib/state"
import { isVqdChallengeToken, solveVqdChallenge } from "~/lib/vqd-challenge"
import { getUpstreamClient } from "~/services/upstream/instance"

/**
 * Mainly used to fetch the status VQD token.
 *
 * Send `x-vqd-accept: 1` and the server responds with `x-vqd-hash-1` on current
 * upstreams, or `x-vqd-4` on older ones, in the headers.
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

export async function getVqdToken(): Promise<VqdToken> {
  const { headers, status, contentType } = await getStatus()

  // Older upstreams still answer with x-vqd-4; keep preferring it when both
  // headers are present so an older response keeps its protocol.
  const vqd4 = headers.get(VQD4_HEADER)
  if (vqd4) return { header: VQD4_HEADER, value: vqd4 }

  const vqdHash1 = headers.get(VQD_HASH_HEADER)
  if (vqdHash1) {
    if (!isVqdChallengeToken(vqdHash1)) {
      return { header: VQD_HASH_HEADER, value: vqdHash1 }
    }
    const value = await solveVqdChallenge(vqdHash1, {
      origin: new URL(getUpstreamClient().baseUrl).origin,
    })
    return { header: VQD_HASH_HEADER, value }
  }

  throw missingVqdHeaderError(headers, status, contentType)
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
  const message = `Upstream status response is missing the ${VQD4_HEADER} or ${VQD_HASH_HEADER} header (${identity})`
  consola.error(`${message}; response header names: ${headerNames}`)
  return new UpstreamResponseError(message, {
    code: "missing_vqd_header",
  })
}

interface StatusResponse {
  status: string
}

/** Pool readiness summary for `/health`; counts only, never credential values. */
export function getPoolHealth(
  env?: Record<string, string | undefined>,
): PoolStatusCounts {
  return getPoolStatusCounts({ env })
}
