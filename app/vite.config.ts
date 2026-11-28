import { explorerDevConfig } from './vite.explorer.ts'
import { globSync, readFileSync, realpathSync } from 'node:fs'
import { findPackageJSON } from 'node:module'
import { dirname, join } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, parseAst, type Plugin } from 'vite'

const moduleName = 'virtual:idb-devtools-templates'

function packageManifest(name: string, from: string): string {
  const path = findPackageJSON('@tanstack/' + name, from)
  if (!path) throw new Error(`Cannot find the TanStack package ${name}.`)
  return realpathSync(path)
}

/** Solid uses innerHTML for its compiled controls. Extract only complete, literal templates from these installed panels. */
function devtoolsTemplates(): Plugin {
  return {
    name: 'idb-devtools-templates',
    resolveId(id) {
      if (id === moduleName) return '\0' + id
    },
    load(id) {
      if (id !== '\0' + moduleName) return
      const ai = packageManifest('ai-devtools-core', packageManifest('react-ai-devtools', import.meta.url))
      const distributions = [
        [packageManifest('query-devtools', packageManifest('react-query-devtools', import.meta.url)), 'build'],
        [packageManifest('router-devtools-core', packageManifest('react-router-devtools', import.meta.url)), 'dist'],
        [ai, 'dist/production'],
        [packageManifest('devtools-ui', ai), 'dist/esm'],
        [packageManifest('devtools-utils', ai), 'dist/solid-class/esm'],
      ] as const

      const html = new Set<string>()
      for (const [manifest, dist] of distributions) {
        const cwd = join(dirname(manifest), dist)
        for (const filename of globSync('**/*.js', { cwd })) {
          const code = readFileSync(join(cwd, filename), 'utf8')
          if (!code.includes('_tmpl$')) continue
          for (const statement of parseAst(code).body) {
            if (statement.type !== 'VariableDeclaration') continue
            for (const { id: binding, init } of statement.declarations) {
              if (binding.type !== 'Identifier' || !binding.name.startsWith('_tmpl$')) continue
              if (
                init?.type !== 'CallExpression' ||
                init.callee.type !== 'Identifier' ||
                init.callee.name !== 'template'
              )
                continue
              const arg = init.arguments[0]
              if (arg?.type !== 'TemplateLiteral' || arg.expressions.length) continue
              const literal = arg.quasis[0]?.value.cooked
              if (literal) html.add(literal)
            }
          }
        }
      }
      return `const templates = new Set(${JSON.stringify([...html])}); export const isPanelTemplate = input => templates.has(input);`
    },
  }
}

const dev = explorerDevConfig()
export default defineConfig({
  base: '/',
  plugins: [...(dev.plugins ?? []), react(), tailwindcss(), devtoolsTemplates()],
  server: dev.server ?? {},
  build: {
    target: 'es2023',
    chunkSizeWarningLimit: 1200,
    /**
     * Fonts always ship as files. Vite inlines assets under 4 KB as `data:` URLs, which turned one KaTeX `.woff2` into a `data:font` that the production CSP (`font-src 'self'`) blocks. Other small assets keep Vite's default.
     */
    assetsInlineLimit: (file) => (/\.(woff2?|ttf|otf|eot)$/.test(file) ? false : undefined),
  },
})
