import './shell.css'
import './motion.css'
import './scroll-fade.css'
import './events/events.css'
import { Outlet, useRouterState } from '@tanstack/react-router'
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { setDockOpen, useDockOpen } from './agent-context'
import { STATUS_REGION_ID } from './announce'
import { CommandPalette, openPalette } from './command/CommandPalette'
import { Dock, DOCK_ID } from './dock/Dock'
import { DOCK_SHEET_MAX_VIEWPORT, loadDockPrefs, saveDockPrefs } from './dock/dock-state'
import { ExplainPanel } from './explain/ExplainPanel'
import { APP_NAME, skipToContent, useRouteFocus } from './focus'
import { filtersOffNote, ignoresFilters, routeTitle, stripBase } from './nav'
import { Rail } from './Rail'
import { installScrollLatch } from './scroll-latch'
import { SheetHost } from './sheet/Sheet'
import { TabBar } from './TabBar'
import { TopBar } from './TopBar'
import { HiddenProjectsNote } from './HiddenProjectsNote'
import { SetupGate } from './SetupGate'

/** ⌘K on macOS, Ctrl+K elsewhere. Both work everywhere, as in most apps. */
function usePaletteShortcut() {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() !== 'k' ||
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.shiftKey ||
        event.isComposing
      )
        return
      event.preventDefault()
      openPalette()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
}

/**
 * The app shell: rail, sticky top bar, main area and the right dock.
 *
 * <agent>
 * - Layout is one CSS grid (`shell.css` `.app-shell`): rail | main | dock. `--dock-width` is set here from the saved width. A dock drag writes it directly on the element and commits here at pointer-up (`dock/Dock.tsx`).
 * - A saved open dock is restored only on wide screens: on a phone it would open as a full-screen sheet over the page.
 * - The phone tab bar, the shared sheet host, the palette and the live region sit outside the grid. The sheet and the palette render in the top layer.
 * - Under 720 px the rail is hidden and the tab bar (`TabBar.tsx`) is the navigation. `.shell-main` pads its end by `--tabbar-h`, so no content ends under the bar.
 * </agent>
 */
export function AppShell() {
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const ask = useRouterState({ select: (state) => (state.location.search as { ask?: string }).ask })
  /** The path whose view has rendered. `location` changes before the new view mounts, so focus code waits for this one. */
  const resolvedPath = useRouterState({
    select: (state) => state.resolvedLocation?.pathname ?? state.location.pathname,
  })
  const path = stripBase(pathname)
  const dockOpen = useDockOpen()
  const [prefs] = useState(loadDockPrefs)
  const [width, setWidth] = useState(prefs.width)
  const mainRef = useRef<HTMLElement>(null)

  useEffect(() => {
    if (prefs.open && window.innerWidth >= DOCK_SHEET_MAX_VIEWPORT) setDockOpen(true)
  }, [prefs])
  useEffect(() => saveDockPrefs({ open: dockOpen, width }), [dockOpen, width])

  /** `?ask=` opens the agent. The dock shows it expanded while `ask` stays in the URL (`dock/Dock.tsx`). */
  useEffect(() => {
    if (ask) setDockOpen(true)
  }, [ask])

  /** The route's default title, before a view's `ViewHeader` refines it: layout effects run before the view's passive effects. */
  useLayoutEffect(() => {
    document.title = `${routeTitle(path)} · ${APP_NAME}`
  }, [path])

  usePaletteShortcut()
  /** One wheel gesture scrolls one container (`scroll-latch.ts`). */
  useEffect(() => installScrollLatch(), [])
  useRouteFocus(resolvedPath, mainRef, `#${DOCK_ID}`)

  return (
    <>
      <a
        className="skip-link"
        href="#main"
        onClick={(event) => {
          event.preventDefault()
          skipToContent(mainRef.current)
        }}
      >
        Skip to main content
      </a>
      <div
        className="app-shell"
        data-dock={dockOpen ? 'open' : 'closed'}
        style={{ '--dock-width': `${width}px` } as CSSProperties}
      >
        <Rail />
        <div className="shell-body">
          <TopBar dockAvailable filters={!ignoresFilters(path)} offNote={filtersOffNote(path)} />
          <main id="main" ref={mainRef} tabIndex={-1} className="shell-main">
            <HiddenProjectsNote />
            <SetupGate />
            <Outlet />
          </main>
        </div>
        <Dock width={width} onWidth={setWidth} />
      </div>
      <TabBar />
      <SheetHost />
      <CommandPalette />
      <ExplainPanel />
      <div id={STATUS_REGION_ID} className="visually-hidden" aria-live="polite" />
    </>
  )
}
