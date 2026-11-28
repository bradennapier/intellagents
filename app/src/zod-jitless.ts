import { z } from 'zod'

/**
 * Turns off Zod's JIT object parser. `src/main.tsx` imports it before the router, because the route search schemas (`src/shell/filters.ts`, `src/views/<name>/search.ts`) parse on the first load.
 * - Zod 4 probes for eval with `Function('')`. Under `require-trusted-types-for 'script'` and `script-src 'self'` that probe throws and logs a CSP violation on every page load.
 * - The jitless parser gives the same results, a little slower, with no eval.
 */
z.config({ jitless: true })
