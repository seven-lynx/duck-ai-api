export interface AbortLink {
  signal: AbortSignal
  abort: () => void
  cleanup: () => void
}

/**
 * Ties one downstream request's abort signal to a local controller, so a
 * streaming handler can abort the upstream fetch without owning the listener.
 */
export function linkRequestAbort(requestSignal: AbortSignal): AbortLink {
  const controller = new AbortController()
  const onAbort = () => {
    controller.abort()
  }
  if (requestSignal.aborted) controller.abort()
  else requestSignal.addEventListener("abort", onAbort, { once: true })

  return {
    signal: controller.signal,
    abort: () => {
      controller.abort()
    },
    cleanup: () => {
      requestSignal.removeEventListener("abort", onAbort)
    },
  }
}
