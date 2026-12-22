export interface MetricsSnapshot {
  activeRequests: number
  queueDepth: number
  maxConcurrent: number
  maxQueued: number
  sessions: number
  maxSessions: number
  sessionTtlSeconds: number
}

function gauge(name: string, help: string, value: number): Array<string> {
  return [`# HELP ${name} ${help}`, `# TYPE ${name} gauge`, `${name} ${value}`]
}

/** Prometheus text exposition (version 0.0.4) for the process gauges. */
export function renderMetrics(snapshot: MetricsSnapshot): string {
  const lines = [
    ...gauge(
      "duck_ai_api_up",
      "1 while the API process is serving requests.",
      1,
    ),
    ...gauge(
      "duck_ai_api_queue_active",
      "Upstream requests currently in flight.",
      snapshot.activeRequests,
    ),
    ...gauge(
      "duck_ai_api_queue_depth",
      "Upstream requests waiting for a concurrency slot.",
      snapshot.queueDepth,
    ),
    ...gauge(
      "duck_ai_api_queue_limit",
      "Maximum concurrent upstream requests.",
      snapshot.maxConcurrent,
    ),
    ...gauge(
      "duck_ai_api_queue_waiting_limit",
      "Maximum queued upstream requests before local overflow.",
      snapshot.maxQueued,
    ),
    ...gauge(
      "duck_ai_api_sessions",
      "Chat sessions currently retained in memory.",
      snapshot.sessions,
    ),
    ...gauge(
      "duck_ai_api_sessions_limit",
      "Maximum chat sessions retained in memory.",
      snapshot.maxSessions,
    ),
    ...gauge(
      "duck_ai_api_session_ttl_seconds",
      "Idle seconds before a chat session expires.",
      snapshot.sessionTtlSeconds,
    ),
  ]
  return `${lines.join("\n")}\n`
}
