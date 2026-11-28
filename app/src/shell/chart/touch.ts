import { type PointerEvent, useState } from 'react'
import { usePhone } from '../phone'

/** The plot height of a chart on a phone (mobile/MOBILE.md, lane `m-charts`, item 2). */
export const PHONE_CHART_HEIGHT = 220

/**
 * The plot height for a chart with one plot: {@link PHONE_CHART_HEIGHT} on a phone, else `desktop`.
 * - Do not use it for a chart whose height follows its row count (ranked bars, facets, a swarm per project): a fixed height squeezes the rows.
 */
export function useChartHeight(desktop: number): number {
  return usePhone() ? PHONE_CHART_HEIGHT : desktop
}

/**
 * The touch form of "hover shows the readout, a click acts" for a chart whose `onSelect` opens something.
 * - Mouse, pen and keyboard: every select acts, as before.
 * - Touch: the first tap on a mark shows its readout (TanStack Charts focuses the point on `click`). A second tap on the same mark acts.
 * - Spread `frameProps` on the element around `<Chart>`, and call `shouldAct(point.key)` in `onSelect`.
 *
 * <agent>
 * - Without it, a tap on a phone opens the explain sheet or a new tab at once, and the readout never shows (`renderer.js` `handleClick` calls `onSelect` after it paints the focus).
 * - A sideways drag moves the readout through `pointermove`. `touch-action: pan-y` on `.ts-chart-host` (styles.css) keeps vertical drags for the page.
 * </agent>
 */
export function useTapToConfirm(): TapToConfirm {
  const [handlers] = useState(createTapToConfirm)
  return handlers
}

/** What {@link useTapToConfirm} returns. One stable object for the life of the component, so it can sit in a `useMemo` dependency list. */
export interface TapToConfirm {
  frameProps: { onPointerDown: (event: PointerEvent) => void; onKeyDown: () => void }
  /** True when the select must act now. False on a first touch tap: the readout shows, and a second tap on the same `key` acts. */
  shouldAct: (key: string) => boolean
}

/** The state behind {@link useTapToConfirm}. Exported for the unit test. */
export function createTapToConfirm(): TapToConfirm {
  let touch = false
  let shown: string | null = null
  return {
    frameProps: {
      onPointerDown: (event) => {
        touch = event.pointerType === 'touch'
      },
      onKeyDown: () => {
        touch = false
      },
    },
    shouldAct: (key) => {
      if (!touch) return true
      if (shown === key) {
        shown = null
        return true
      }
      shown = key
      return false
    },
  }
}
