/**
 * The public origin of the explorer. Links that must open the live explorer use it.
 * - Set `VITE_EXPLORER_PUBLIC_ORIGIN` at build time when the explorer runs on another host, for example `https://explorer.example.com`.
 * - Else the browser's own origin: a local install picks its port at setup (`IDB_PORT` in `.env`).
 * - Tests and server code use the default `http://localhost:8080`.
 * @see `EXPLORER_ORIGIN` in `app/server/links.ts`: the server reads `EXPLORER_PUBLIC_ORIGIN` for the same value.
 */
export const SITE_ORIGIN: string =
  (import.meta.env.VITE_EXPLORER_PUBLIC_ORIGIN as string | undefined)?.replace(/\/+$/, '') ||
  (import.meta.env.MODE !== 'test' && typeof window !== 'undefined' ? window.location.origin : '') ||
  'http://localhost:8080'
