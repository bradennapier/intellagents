/** @packageDocumentation Close the app and discard cached data after the server ends this browser session. */
import { useQueryClient } from '@tanstack/react-query'
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'

const EndSession = createContext<() => void>(() => {})
export const useEndSession = () => useContext(EndSession)

export function BrowserSession({ children }: { children: ReactNode }) {
  const client = useQueryClient()
  const [ended, setEnded] = useState(false)
  useEffect(() => {
    if (ended) {
      client.clear()
      document.title = 'Signed out · intelligents'
    }
  }, [ended, client])
  if (ended)
    return (
      <main className="view">
        <h1>Signed out of intelligents</h1>
        <a href="/auth/login?return=/settings">Sign in again</a>
      </main>
    )
  return <EndSession.Provider value={() => setEnded(true)}>{children}</EndSession.Provider>
}
