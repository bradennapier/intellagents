import { lazy, Suspense, useState } from 'react'
import { enablePanelTemplates } from '../trusted-types'
import { router } from '../router'

const Query = lazy(async () => {
  await enablePanelTemplates()
  return { default: (await import('@tanstack/react-query-devtools/production')).ReactQueryDevtoolsPanel }
})
const Router = lazy(async () => {
  await enablePanelTemplates()
  return { default: (await import('@tanstack/react-router-devtools')).TanStackRouterDevtoolsPanelInProd }
})
const AI = lazy(async () => {
  await enablePanelTemplates()
  return import('./AiPanel')
})

const panels = ['AI', 'Query', 'Router'] as const
type Panel = (typeof panels)[number]

export default function Panels({ onClose }: { onClose: () => void }) {
  const [panel, selectPanel] = useState<Panel>()
  return (
    <>
      <div className="idb-devtools-picker" role="group" aria-label="Developer tools">
        {panels.map((name) => (
          <button type="button" key={name} aria-pressed={name === panel} onClick={() => selectPanel(name)}>
            {name}
          </button>
        ))}
      </div>
      <section className="idb-devtools-content" aria-label={panel ? `${panel} tools` : 'Choose a tool'}>
        <Suspense fallback={<p role="status">Loading tools…</p>}>
          {!panel && (
            <p>
              Select a tool to inspect this tab. The tools can show chat messages, query results, and route details.
            </p>
          )}
          {panel === 'AI' && <AI />}
          {panel === 'Query' && <Query onClose={onClose} />}
          {panel === 'Router' && <Router router={router} />}
        </Suspense>
      </section>
    </>
  )
}
