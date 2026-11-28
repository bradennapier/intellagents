import { z } from 'zod'

/**
 * Width presets of the dock. A click on the resize handle without a drag steps through them (single-pointer alternative to dragging).
 * - The first preset is the default: 400 px leaves the page most of a 1440 px window.
 */
export const DOCK_WIDTH_PRESETS = [400, 560, 720] as const
export const DOCK_MIN_WIDTH = 320
export const DOCK_MAX_WIDTH = 760
/** Below this viewport width the dock is a full-screen sheet (spec U1). Keep equal to the `900px` queries in shell.css. */
export const DOCK_SHEET_MAX_VIEWPORT = 900
/**
 * Below this viewport width (and from {@link DOCK_SHEET_MAX_VIEWPORT}) the docked panel floats over the page. From it, the dock narrows the page. Keep equal to the `960px` dock queries in shell.css.
 * - 960 px keeps the page at least 560 px wide beside the smallest dock ({@link DOCK_MIN_WIDTH}) and the 84 px rail. The page column is a size container, so its components adapt to that width.
 */
export const DOCK_OVERLAY_MAX_VIEWPORT = 960
/** Largest share of the viewport that the docked column takes. Keep equal to `35vw` in shell.css. */
export const DOCK_MAX_SHARE = 0.35
/** Largest share of the viewport that the floating panel covers, under {@link DOCK_OVERLAY_MAX_VIEWPORT}. Keep equal to `70vw` in shell.css. */
export const DOCK_OVERLAY_MAX_SHARE = 0.7

const STORAGE_KEY = 'idb.dock'

/** The version that {@link saveDockPrefs} writes. Stored state with no version is from before the 400 px default. */
const PREFS_VERSION = 2

const storedSchema = z.object({ open: z.boolean(), width: z.number(), v: z.number().optional() })
export type DockPrefs = Pick<z.infer<typeof storedSchema>, 'open' | 'width'>

const DEFAULTS: DockPrefs = { open: false, width: DOCK_WIDTH_PRESETS[0] }

/**
 * Earlier defaults. Before {@link PREFS_VERSION} 2, every visit saved the default, so an unversioned 460 or 560 means "never chosen" and gets the new default, one time.
 * - A versioned 560 is a choice (560 is also the middle preset) and stays (review M5).
 */
const LEGACY_DEFAULT_WIDTHS: readonly number[] = [460, 560]

/**
 * Dock state from the stored JSON, or the defaults when it is missing or invalid.
 * - The width is the user's choice. It is never clamped to the viewport here: CSS caps the width on screen, so a narrow window does not overwrite the choice.
 */
export function prefsFromStored(raw: string | null): DockPrefs {
  if (!raw) return DEFAULTS
  try {
    const parsed = storedSchema.safeParse(JSON.parse(raw))
    if (!parsed.success) return DEFAULTS
    const unversioned = parsed.data.v === undefined
    const width = unversioned && LEGACY_DEFAULT_WIDTHS.includes(parsed.data.width) ? DEFAULTS.width : parsed.data.width
    return { open: parsed.data.open, width: Math.round(Math.min(DOCK_MAX_WIDTH, Math.max(DOCK_MIN_WIDTH, width))) }
  } catch {
    return DEFAULTS
  }
}

/** The widest dock on screen for this viewport: {@link DOCK_MAX_SHARE} when docked, {@link DOCK_OVERLAY_MAX_SHARE} when it floats. The same caps are in shell.css. */
export function maxDockWidth(viewport: number = typeof window === 'undefined' ? 1440 : window.innerWidth): number {
  const share = viewport < DOCK_OVERLAY_MAX_VIEWPORT ? DOCK_OVERLAY_MAX_SHARE : DOCK_MAX_SHARE
  return Math.max(DOCK_MIN_WIDTH, Math.min(DOCK_MAX_WIDTH, Math.round(viewport * share)))
}

/** A width that the dock can show at this viewport. Drag, click and arrow keys store only such a width. */
export function clampDockWidth(width: number, viewport?: number): number {
  return Math.round(Math.min(maxDockWidth(viewport), Math.max(DOCK_MIN_WIDTH, width)))
}

/**
 * Reads the saved dock state. Storage can be missing or throw (private window, blocked site data), so every read falls back to the defaults.
 * The dock thread id has its own key in `dock-store.ts`; do not add it here.
 */
export function loadDockPrefs(): DockPrefs {
  try {
    return prefsFromStored(window.localStorage.getItem(STORAGE_KEY))
  } catch {
    return DEFAULTS
  }
}

export function saveDockPrefs(prefs: DockPrefs): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ open: prefs.open, width: prefs.width, v: PREFS_VERSION }))
  } catch {
    /* Storage is blocked: the state lasts for this page only. */
  }
}

/**
 * The next width step after `width`, wrapping at the end.
 * - The steps are the presets that fit in `max`, then `max` itself when the widest preset does not fit. So a click always changes the width.
 */
export function nextPreset(width: number, max: number = DOCK_MAX_WIDTH): number {
  const steps: number[] = DOCK_WIDTH_PRESETS.filter((preset) => preset <= max)
  const widest = DOCK_WIDTH_PRESETS[DOCK_WIDTH_PRESETS.length - 1] ?? DOCK_MAX_WIDTH
  if (steps.at(-1) !== max && max < widest) steps.push(max)
  return steps.find((step) => step > width + 4) ?? steps[0] ?? DOCK_MIN_WIDTH
}
