import './trusted-types'
import './zod-jitless'
import './ui.css'
import './styles.css'
import './shell/overlay.css'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { queryClient } from './data/client'
import { router } from './router'
import { BrowserSession } from './shell/BrowserSession'
import { AgentBrowserTools } from './shell/AgentBrowserTools'
import { DevtoolsShortcut } from './devtools/DevtoolsShortcut'
import { installTextTips } from './shell/tip/text-tip'

installTextTips()

const root = document.getElementById('root')
if (!root) throw new Error('index.html has no element with the id "root".')

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserSession>
        <AgentBrowserTools />
        <RouterProvider router={router} />
        <DevtoolsShortcut />
      </BrowserSession>
    </QueryClientProvider>
  </StrictMode>,
)
