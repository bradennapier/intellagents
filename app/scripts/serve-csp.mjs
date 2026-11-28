#!/usr/bin/env node
/**
 * Serves the production build under the explorer's CSP, to prove that the charts work under it.
 *
 * - Usage: `node scripts/serve-csp.mjs [dir] [port]`. Defaults: `dist`, 5299. Binds 127.0.0.1 only.
 * - The CSP is the one that `explorer/lib/app.mjs` sends, with two changes:
 *   - `trusted-types dompurify default`: `src/trusted-types.ts` registers a `default` policy, because TanStack Charts 1.5.0 assigns plain strings to `innerHTML`.
 *   - `style-src-attr 'unsafe-inline'`: the chart root `<svg>` carries a `style` attribute in the markup that TanStack Charts parses.
 * - The build uses Vite `base: '/'`, so the app is served at `/`, as the explorer does since U5. `/api/*` and `/classic/` are not served here.
 * - Unknown paths without a file extension get `index.html`, so router URLs load.
 * - `style-src 'unsafe-inline'` matches the explorer: Mermaid puts a `<style>` element inside each diagram SVG.
 */
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join, normalize, resolve, sep } from 'node:path'

export const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "style-src-attr 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "require-trusted-types-for 'script'",
  'trusted-types dompurify default',
].join('; ')

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}

const root = resolve(process.argv[2] ?? 'dist')
const port = Number(process.argv[3] ?? 5299)

async function fileFor(urlPath) {
  let decoded
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0] ?? '/')
  } catch {
    return null
  }
  const candidate = normalize(join(root, decoded))
  if (candidate !== root && !candidate.startsWith(root + sep)) return null
  const info = await stat(candidate).catch(() => null)
  if (info?.isFile()) return candidate
  if (info?.isDirectory() || extname(candidate) === '') return join(root, 'index.html')
  return null
}

createServer(async (request, response) => {
  const file = await fileFor(request.url ?? '/')
  const headers = {
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  }
  if (!file) {
    response.writeHead(404, { ...headers, 'Content-Type': 'text/plain; charset=utf-8' })
    response.end('Not found')
    return
  }
  response.writeHead(200, { ...headers, 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' })
  createReadStream(file).pipe(response)
}).listen(port, '127.0.0.1', () => {
  console.log(`Serving ${root} on http://127.0.0.1:${port}/ with CSP: ${CSP}`)
})
