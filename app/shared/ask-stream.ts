/**
 * The heartbeat of an Ask reply stream (server-sent events, `/api/chat`).
 * - The server writes the comment line `: keep-alive` when a reply stream sends nothing for {@link AskHeartbeat.IntervalMs} (`server/chat-streams.ts` `withHeartbeat`). TanStack AI skips comment lines.
 * - The response header {@link AskHeartbeat.Header} names the interval. The browser cuts a silent stream only when this header is present (`src/ask/errors.ts` `watchHeartbeat`), so an older server without heartbeats is never cut.
 * <agent>A proxy that keeps the browser side open after the server died (the Vite dev proxy does this) leaves a reply frozen. The heartbeat and the browser watchdog turn that silence into a reconnect with `Last-Event-ID`.</agent>
 */
export const AskHeartbeat = {
  /** The response header that carries the heartbeat interval in milliseconds. */
  Header: 'X-Ask-Heartbeat-Ms',
  /** Milliseconds of silence after which the server writes a heartbeat. */
  IntervalMs: 10_000,
  /** The browser cuts a stream after this many heartbeat intervals with no byte. More than 3, so one late heartbeat never cuts a healthy reply. */
  MissedBeats: 3.5,
} as const
