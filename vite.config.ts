/**
 * @packageDocumentation The formatter of the whole repository: Vite+ `vp fmt` (oxfmt). Run `pnpm fmt` or `pnpm fmt:check` at the repository root.
 * - Only the formatter lives here. The app keeps its own Vite, Vitest and build config in app/ (app/vite.config.ts has no `fmt` block, so this one applies there too).
 * - The options match the code style that the code had before the first format pass: single quotes, no semicolons, trailing commas, parentheses around every arrow parameter, 120 columns.
 * - Python, SQL, shell, XML and TOML files are outside oxfmt.
 */
import { defineConfig } from 'vite-plus'

export default defineConfig({
  fmt: {
    singleQuote: true,
    semi: false,
    jsxSingleQuote: false,
    trailingComma: 'all',
    arrowParens: 'always',
    printWidth: 120,
    sortPackageJson: false,
    ignorePatterns: [
      'explorer/public/vendor/**',
      '**/pnpm-lock.yaml',
      '**/fixtures/**',
      '**/*.sse',
      '**/*.jsonl',
      'app/src/gallery/data/**',
      'app/dist/**',
      'app/dist-server/**',
    ],
  },
})
