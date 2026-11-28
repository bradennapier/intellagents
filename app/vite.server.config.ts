import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { build, defineConfig } from 'vite'

// The release contains no node_modules. Ship the same WebAssembly binary that the driver uses.
const fromDriver = createRequire(import.meta.resolve('@tanstack/ai-isolate-quickjs'))
const fromQuickJS = createRequire(fromDriver.resolve('quickjs-emscripten'))

export default defineConfig({
  ssr: { noExternal: true },
  plugins: [
    {
      name: 'public-google-sign-in',
      async load(id) {
        if (!id.endsWith('?auth-client')) return
        const result = await build({
          configFile: false,
          logLevel: 'error',
          define: {
            'process.env.NODE_ENV': JSON.stringify('production'),
            'process.env': '{}',
          },
          build: { write: false, lib: { entry: id.split('?')[0]!, name: 'googleLogin', formats: ['iife'] } },
        })
        const bundle = Array.isArray(result) ? result[0] : result
        if (!bundle || !('output' in bundle)) throw new Error('Cannot build the public sign-in script.')
        return 'export default ' + JSON.stringify(bundle.output[0].code)
      },
    },
    {
      name: 'quickjs-runtime',
      generateBundle() {
        const wasm = fromQuickJS.resolve('@jitl/quickjs-wasmfile-release-sync/wasm')
        this.emitFile({ type: 'asset', fileName: 'quickjs.wasm', source: readFileSync(wasm) })
      },
    },
  ],
  build: {
    emitAssets: true,
    target: 'node24',
    outDir: 'dist-server',
    rollupOptions: {
      input: { ai: 'server/entry.ts', identity: 'server/explorer-identity.ts' },
      output: { entryFileNames: '[name].mjs' },
    },
  },
})
