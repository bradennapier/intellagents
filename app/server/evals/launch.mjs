/** Resolve local TypeScript imports with the installed Node 26 type stripper. */
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
const roots = ['./', '../../shared/'].map((path) => fileURLToPath(new URL(path, import.meta.url)))
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.startsWith('file:') &&
      roots.some((root) => fileURLToPath(context.parentURL).startsWith(root)) &&
      specifier.startsWith('.') &&
      !/\.[a-z]+$/i.test(specifier)
    ) {
      return nextResolve(`${specifier}.ts`, context)
    }
    return nextResolve(specifier, context)
  },
})
/** `--hooks` runs the hook analysis eval (`pnpm -C app eval:hooks`), `--summaries` the summaries eval (`pnpm -C app eval:summaries`). With neither, the Ask eval runs. */
await import(
  process.argv.includes('--hooks')
    ? './hook-analysis.ts'
    : process.argv.includes('--summaries')
      ? './summaries.ts'
      : './run.ts'
)
