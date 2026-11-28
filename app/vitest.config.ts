import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    globalSetup: ['./server/global-setup.ts'],
    /** `src/**` holds pure-function tests only (filters, projection, the search codec). Clicks are checked in the browser with agent-browser: no jsdom. */
    include: ['server/**/*.test.ts', 'src/**/*.test.ts'],
    testTimeout: 150_000,
  },
})
