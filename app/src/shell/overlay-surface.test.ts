import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Guards for the one overlay surface and the select menus (REQUEST.md follow-ups 5, 7 and 12, `app/STYLE.md` "Owner rules for every page").
 * - Reads the source files as text: these are rules about markup and CSS that no type check can see.
 */
const SRC = join(import.meta.dirname, '..')

/** The folders of the shell area: the shell without its event cards and the dock, and the analytics, settings and gallery pages. */
const SHELL_AREA = [
  'shell',
  'views/home',
  'views/compare',
  'views/trends',
  'views/queries',
  'views/sql',
  'views/projects',
  'views/settings',
  'gallery',
]
const SHELL_EXCLUDED = ['shell/events', 'shell/dock']

/** The folders whose selects must open as the shared menu, in addition to the shell area: the Sessions list, Search and the session page (tree controls). */
const SELECT_AREA = ['views/sessions', 'views/search', 'views/session']

function filesUnder(folder: string, extension: string): string[] {
  return readdirSync(join(SRC, folder), { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith(extension))
    .map((name) => join(folder, name))
}

function shellAreaFiles(extension: string): string[] {
  return SHELL_AREA.flatMap((folder) => filesUnder(folder, extension)).filter(
    (file) => !SHELL_EXCLUDED.some((excluded) => file.startsWith(excluded)),
  )
}

/** The selector list of the shared overlay rule: the first rule of `overlay.css`. */
function overlayClasses(): Set<string> {
  const css = readFileSync(join(SRC, 'shell/overlay.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const selectors = css.slice(0, css.indexOf('{'))
  return new Set([...selectors.matchAll(/\.([\w-]+)/g)].map((match) => match[1] ?? ''))
}

describe('the one overlay surface', () => {
  it('styles every popover of the shell area through overlay.css', () => {
    const shared = overlayClasses()
    const missing: string[] = []
    for (const file of shellAreaFiles('.tsx')) {
      const source = readFileSync(join(SRC, file), 'utf8')
      for (const match of source.matchAll(/<\w+[^>]*?\bpopover=[^>]*?className=["'`{]+([\w -]+)/g)) {
        const classes = (match[1] ?? '').trim().split(/\s+/)
        /** A `.hovercard` is a transparent box: its `.hc-card` child is the surface. */
        if (classes.includes('hovercard')) continue
        if (!classes.some((name) => shared.has(name))) missing.push(`${file}: ${classes.join(' ')}`)
      }
    }
    expect(missing).toEqual([])
  })

  it('opens every select of the shell area, the lists and the session page as the shared menu', () => {
    const plain: string[] = []
    for (const file of [...shellAreaFiles('.tsx'), ...SELECT_AREA.flatMap((folder) => filesUnder(folder, '.tsx'))]) {
      const source = readFileSync(join(SRC, file), 'utf8')
      for (const match of source.matchAll(/<select\b[^>]*>/g)) {
        if (!/className="[^"]*\b(menu-select|filter-select)\b/.test(match[0]))
          plain.push(`${file}: ${match[0].slice(0, 60)}`)
      }
    }
    expect(plain).toEqual([])
  })

  it('never holds the end of an animation, except a scroll-driven one, a view transition or an exit', () => {
    const held: string[] = []
    for (const file of filesUnder('.', '.css')) {
      const css = readFileSync(join(SRC, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
      for (const match of css.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
        const selector = match[1]?.trim() ?? ''
        const body = match[2] ?? ''
        if (!/animation(-fill-mode)?\s*:[^;]*\b(both|forwards)\b/.test(body)) continue
        if (
          /animation-timeline/.test(body) ||
          /::view-transition/.test(selector) ||
          /\[data-state=['"]?closed/.test(selector)
        )
          continue
        held.push(`${relative(SRC, join(SRC, file))}: ${selector}`)
      }
    }
    expect(held).toEqual([])
  })
})
