/**
 * The asset URLs of the export files in `app/src/gallery/data/`, by file name.
 * - The folder is in `app/.gitignore`: the exported query results hold prompt text and session titles.
 * - `import.meta.glob` matches nothing when the folder is missing, so a fresh clone builds.
 */
const URLS: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(import.meta.glob<string>('./data/*.json', { query: '?url', import: 'default', eager: true })).map(
    ([path, url]) => [path.slice('./data/'.length), url],
  ),
)

/**
 * True when the build has at least one export file.
 * - The export script is not in this repository, so an install from a clone has none. The rail then hides Charts (`RAIL_ITEMS` in `shell/nav.ts`).
 */
export const hasExportFiles = Object.keys(URLS).length > 0

/** The asset URL of one export file, for example `trees.json`. `undefined` when the file is missing. */
export const exportUrl = (file: string): string | undefined => URLS[file]
