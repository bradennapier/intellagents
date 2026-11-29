import { Component, type ErrorInfo, type ReactNode } from 'react'

/**
 * True when a dynamic `import()` failed: the network dropped, or a deploy removed the old chunk.
 * - Chrome text: "Failed to fetch dynamically imported module: <url>". Vite's CSS preload text: "Unable to preload CSS for <url>".
 * <agent>
 * - React.lazy keeps a rejected import for the life of the page. A remount of the same lazy component throws again at once, so the only recovery for this error is a page reload ({@link reloadPage}).
 * - Streamdown 2.8 has two module-level lazy chunks: the Mermaid block and the code block body (`node_modules/streamdown/dist/chunk-*.js`).
 * </agent>
 */
export function isChunkLoadError(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error)
  return /dynamically imported module|Importing a module script failed|Unable to preload CSS|ChunkLoadError/i.test(text)
}

/** Loads the page again. The server keeps each Ask reply, and Ask rejoins a running reply after the load. */
export function reloadPage(): void {
  location.reload()
}

/** What a {@link RenderBoundary} fallback receives. */
export interface RenderFailure {
  error: unknown
  /** Renders the children again. Use it only when {@link isChunkLoadError} is false. */
  reset: () => void
}

interface RenderBoundaryProps {
  /** Called on each render while the boundary holds an error, so it can show live props of the parent (for example the text of a reply that still streams). */
  fallback: (failure: RenderFailure) => ReactNode
  children: ReactNode
}

/**
 * Keeps a render error inside one part of the page.
 * - Without it, an error in Ask reaches the route `errorComponent` (`router.tsx`), which replaces the rail and the page with "This page did not load".
 * <agent>Used by the dock (`Dock.tsx` `DockProblem`) and by each part of an Ask reply (`ask/components/PartBoundary.tsx` `withPartBoundary`, applied in `Thread.tsx` and `toolkit.ts`).</agent>
 */
export class RenderBoundary extends Component<RenderBoundaryProps, { error: unknown; failed: boolean }> {
  override state = { error: undefined as unknown, failed: false }

  static getDerivedStateFromError(error: unknown) {
    return { error, failed: true }
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    console.warn('A part of Ask did not render.', error, info.componentStack)
  }

  private readonly reset = () => this.setState({ error: undefined, failed: false })

  override render() {
    if (this.state.failed) return this.props.fallback({ error: this.state.error, reset: this.reset })
    return this.props.children
  }
}
