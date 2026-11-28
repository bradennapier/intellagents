/**
 * @packageDocumentation Loads the reader credentials of a local install before Vitest starts its test workers.
 * - The SQL guard tests need a running ClickHouse. Start one with `./intelligents up --no-capture`.
 * - Order: `CLICKHOUSE_URL` and `IDB_READER_PASSWORD` from the environment, then the repository `.env`, then the `db` container.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

function installSettings(): Record<string, string> {
  try {
    const text = readFileSync(process.env.INTELLIGENTS_ENV_FILE || join(import.meta.dirname, '../../.env'), 'utf8')
    return Object.fromEntries(
      text
        .split('\n')
        .filter((line) => line.includes('=') && !line.trimStart().startsWith('#'))
        .map((line) => [line.slice(0, line.indexOf('=')).trim(), line.slice(line.indexOf('=') + 1).trim()]),
    )
  } catch {
    return {}
  }
}

export default function setup(): void {
  const install = installSettings()
  process.env.CLICKHOUSE_URL ||= install.IDB_DB_PORT
    ? `http://127.0.0.1:${install.IDB_DB_PORT}`
    : 'http://localhost:18123'
  // process.env stores every value as a string, so an undefined value would become 'undefined'.
  if (!process.env.IDB_READER_PASSWORD && install.IDB_READER_PASSWORD)
    process.env.IDB_READER_PASSWORD = install.IDB_READER_PASSWORD
  if (process.env.IDB_READER_PASSWORD) return
  try {
    const options = { encoding: 'utf8', stdio: 'pipe', timeout: 10_000 } as const
    const project = process.env.COMPOSE_PROJECT_NAME || 'intelligents'
    const containers = execFileSync(
      'docker',
      [
        'ps',
        '-q',
        '--filter',
        `label=com.docker.compose.project=${project}`,
        '--filter',
        'label=com.docker.compose.service=db',
      ],
      options,
    )
      .trim()
      .split(/\s+/)
      .filter(Boolean)
    if (containers.length !== 1 || !containers[0]) throw new Error('Expected one database container.')
    const password = execFileSync('docker', ['exec', containers[0], 'printenv', 'IDB_READER_PASSWORD'], options).trim()
    if (!password) throw new Error('The reader password is empty.')
    process.env.IDB_READER_PASSWORD = password
  } catch {
    throw new Error(
      'Set IDB_READER_PASSWORD, or start a local install with ./intelligents up --no-capture. SQL guard tests cannot run without it.',
    )
  }
}
