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
/** `--hooks` runs the hook analysis eval (`pnpm -C app eval:hooks`). Without it, the Ask eval runs as before. */
await import(process.argv.includes('--hooks') ? './hook-analysis.ts' : './run.ts')
