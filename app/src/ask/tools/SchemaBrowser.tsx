/** Browse the databases, tables and columns returned by the schema reader. */
import {
  ChevronRightIcon,
  Columns3Icon,
  DatabaseIcon,
  FolderTreeIcon,
  SearchIcon,
  Table2Icon,
  XIcon,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import type { DescribeDataOutput } from '../../../shared/code-mode-trace'
import './schema-browser.css'

type SchemaColumn = DescribeDataOutput['columns'][number]
type SchemaTable = { database: string; name: string; columns: SchemaColumn[] }

function groupTables(columns: SchemaColumn[]) {
  const databases = new Map<string, Map<string, SchemaTable>>()
  for (const column of columns) {
    const tables = databases.get(column.database) ?? new Map<string, SchemaTable>()
    databases.set(column.database, tables)
    const table = tables.get(column.table) ?? { database: column.database, name: column.table, columns: [] }
    table.columns.push(column)
    tables.set(column.table, table)
  }
  return Array.from(databases, ([name, tables]) => ({ name, tables: Array.from(tables.values()) }))
}

function typeLabel(type: string) {
  // The short label helps scan the column list. The complete database type is shown beside it.
  if (/Date|Time/.test(type)) return 'date'
  if (/Int|Float|Decimal/.test(type)) return '#'
  if (/String|Enum|UUID/.test(type)) return 'Aa'
  if (/Bool/.test(type)) return 'tf'
  return '[]'
}

export function SchemaBrowser({ output }: { output: DescribeDataOutput }) {
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<SchemaTable>()
  const [closed, setClosed] = useState<string[]>([])
  const databases = useMemo(() => groupTables(output.columns), [output.columns])
  const needle = search.trim().toLowerCase()
  const visible = useMemo(
    () =>
      databases
        .map((database) => ({
          ...database,
          tables: database.tables.filter(
            (table) =>
              `${database.name}.${table.name}`.toLowerCase().includes(needle) ||
              table.columns.some((column) => column.name.toLowerCase().includes(needle)),
          ),
        }))
        .filter((database) => database.tables.length),
    [databases, needle],
  )
  const current =
    visible.find((db) => db.name === selected?.database)?.tables.find((table) => table.name === selected?.name) ??
    visible[0]?.tables[0]
  return (
    <section className="schema-browser" aria-label="Database schema">
      <label className="schema-filter">
        <SearchIcon aria-hidden />
        <input
          type="search"
          placeholder="Find a table or column…"
          aria-label="Find a table or column"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        {search && (
          <button type="button" aria-label="Clear schema search" onClick={() => setSearch('')}>
            <XIcon aria-hidden />
          </button>
        )}
      </label>
      {current ? (
        <div className="schema-panes">
          <nav aria-label="Databases and tables" className="schema-sidebar">
            {visible.map((database) => {
              const open = !!needle || !closed.includes(database.name)
              return (
                <div key={database.name} className="schema-group">
                  <button
                    type="button"
                    className="schema-db"
                    aria-expanded={open}
                    disabled={!!needle}
                    onClick={() =>
                      setClosed((names) =>
                        open ? [...names, database.name] : names.filter((name) => name !== database.name),
                      )
                    }
                  >
                    <ChevronRightIcon aria-hidden className="schema-caret" />
                    <DatabaseIcon aria-hidden />
                    <span>{database.name}</span>
                    <small>{database.tables.length}</small>
                  </button>
                  {open && (
                    <ul>
                      {database.tables.map((table) => (
                        <li key={table.name}>
                          <button
                            type="button"
                            className="schema-table"
                            aria-current={table === current ? 'true' : undefined}
                            onClick={() => setSelected(table)}
                          >
                            <Table2Icon aria-hidden />
                            <span>{table.name}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )
            })}
          </nav>
          <div className="schema-inspector" aria-label="Selected table">
            <header>
              <span className="schema-emblem">
                <Table2Icon aria-hidden />
              </span>
              <div>
                <span className="schema-path">{current.database}</span>
                <strong>{current.name}</strong>
              </div>
            </header>
            <div className="schema-columns-label">
              <Columns3Icon aria-hidden />
              Columns <span>{current.columns.length}</span>
            </div>
            <dl className="schema-columns">
              {current.columns.map((column) => (
                <div
                  key={column.name}
                  data-match={needle && column.name.toLowerCase().includes(needle) ? true : undefined}
                >
                  <dt>
                    <span className="schema-type-icon" aria-hidden>
                      {typeLabel(column.type)}
                    </span>
                    <code>{column.name}</code>
                  </dt>
                  <dd>
                    <code>{column.type}</code>
                    {column.comment && <p>{column.comment}</p>}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      ) : (
        <p className="schema-empty">
          {needle ? 'No tables or columns match your search.' : 'The database returned no columns.'}
        </p>
      )}
      {output.notes && (
        <details className="disclose schema-notes">
          <summary>
            <ChevronRightIcon aria-hidden />
            <FolderTreeIcon aria-hidden />
            Data notes
          </summary>
          <p>{output.notes}</p>
        </details>
      )}
    </section>
  )
}
