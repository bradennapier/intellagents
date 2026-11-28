/** Keep API requests with the app that served this page, including worktree previews. */
export function apiPath(path: `/api/${string}`): string {
  return import.meta.env.BASE_URL + path.slice(1)
}
