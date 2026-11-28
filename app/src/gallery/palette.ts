import { type ModelFamily, ModelFamily as Family } from './format'

/**
 * CSS-variable paints for chart marks. The hex values live in `styles.css`, one set per color scheme.
 *
 * <agent>
 * - Every categorical set here passed `validate_palette.js` in light and dark mode (dataviz skill). Re-run it before you add a slot or change an order.
 * - Scatter and treemap are all-pairs forms: they may use 3 hues plus {@link NEUTRAL} only. Their triples are {@link PROJECT_COLORS} and {@link AGENT_KIND_COLORS}.
 * - Text never uses these paints. Labels and values use the ink tokens.
 * </agent>
 */
export const SERIES = [
  'var(--series-1)',
  'var(--series-2)',
  'var(--series-3)',
  'var(--series-4)',
  'var(--series-5)',
  'var(--series-6)',
  'var(--series-7)',
  'var(--series-8)',
] as const

/** De-emphasis gray for "Other" groups. Not a categorical slot. */
export const NEUTRAL = 'var(--series-other)'

/** Documented first three slots: the only set that passes the all-pairs check in both modes with blue first. */
export const PROJECT_COLORS = [SERIES[0], SERIES[1], SERIES[2]] as const

/** Magenta, green and violet: an all-pairs triple that keeps clear of the model-family hues. */
export const AGENT_KIND_COLORS = [SERIES[4], SERIES[5], SERIES[6]] as const

/** Family order in a model stack, bottom to top. The adjacent pairs in this order passed validation. */
export const FAMILY_ORDER: readonly ModelFamily[] = [
  Family.opus,
  Family.gpt,
  Family.fable,
  Family.sonnet,
  Family.haiku,
  Family.other,
]

/**
 * Paint of one model.
 * - Hue = family. Step 1 = the newest version shown, step 2 = the version before it. Both steps of each family passed the categorical checks in both modes.
 * - A third version would sit too close to one of the two steps, so `other` and any step past 2 use {@link NEUTRAL}.
 */
export function familyColor(family: ModelFamily, step = 1): string {
  if (family === Family.other || step > FAMILY_STEPS) return NEUTRAL
  return `var(--family-${family}-${Math.max(1, step)})`
}

/** Versions per family that get their own color. */
export const FAMILY_STEPS = 2

/** Sequential blue ramp, steps 1..7. Step 0 = no activity. */
export const sequentialColor = (step: number): string => `var(--seq-${Math.min(7, Math.max(0, step))})`
export const SEQUENTIAL_STEPS = 7
