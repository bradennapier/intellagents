import { modelFamily, modelLabel, modelVersion, ModelFamily, sum } from '../format'
import { FAMILY_ORDER, FAMILY_STEPS, familyColor, NEUTRAL } from '../palette'

/** Series key and label of the segment that collects small models. */
export const OTHER_MODELS = 'Other models'

export interface ModelSeriesEntry {
  /** Raw model id, or {@link OTHER_MODELS}. */
  key: string
  label: string
  color: string
  family: ModelFamily
}

export interface ModelSeries {
  /** Stack order, bottom to top: family order, then newest version first, then {@link OTHER_MODELS}. */
  list: readonly ModelSeriesEntry[]
  seriesOf: (model: string) => string
  labelOf: (key: string) => string
}

/**
 * Models that get their own segment, with their family color.
 * - A model stays when its share reaches `minShare` in at least one measure, so a measure toggle never changes the set.
 * - Inside a family the newest version takes color step 1. A family keeps {@link FAMILY_STEPS} versions; older ones join {@link OTHER_MODELS}.
 */
export function modelSeries<Row extends { model: string }>(
  rows: readonly Row[],
  measures: readonly (keyof Row & string)[],
  minShare: number,
): ModelSeries {
  const kept = new Set<string>()
  for (const measure of measures) {
    const totals = new Map<string, number>()
    const value = (row: Row) => {
      const raw = row[measure]
      return typeof raw === 'number' ? raw : 0
    }
    for (const row of rows) totals.set(row.model, (totals.get(row.model) ?? 0) + value(row))
    const total = sum(totals.values())
    for (const [model, amount] of totals)
      if (total > 0 && amount / total >= minShare && modelFamily(model) !== ModelFamily.other) kept.add(model)
  }
  const list: ModelSeriesEntry[] = []
  for (const family of FAMILY_ORDER) {
    const members = [...kept]
      .filter((model) => modelFamily(model) === family)
      .sort((a, b) => modelVersion(b) - modelVersion(a))
    members
      .slice(0, FAMILY_STEPS)
      .forEach((model, index) =>
        list.push({ key: model, label: modelLabel(model), color: familyColor(family, index + 1), family }),
      )
  }
  const own = new Set(list.map((entry) => entry.key))
  list.push({ key: OTHER_MODELS, label: OTHER_MODELS, color: NEUTRAL, family: ModelFamily.other })
  const labels = new Map(list.map((entry) => [entry.key, entry.label]))
  return {
    list,
    seriesOf: (model) => (own.has(model) ? model : OTHER_MODELS),
    labelOf: (key) => labels.get(key) ?? key,
  }
}
