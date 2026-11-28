/**
 * Element-scoped view transitions. TypeScript 7.0's DOM library declares only `Document.startViewTransition`.
 * - Optional, because only Chrome and Edge 147+ ship it. Feature-detect with `'startViewTransition' in Element.prototype`.
 * - Used by `src/gallery/components/useCardTransition.ts`.
 */
interface Element {
  startViewTransition?(update?: ViewTransitionUpdateCallback | StartViewTransitionOptions): ViewTransition
}
