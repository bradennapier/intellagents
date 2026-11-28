/**
 * @packageDocumentation
 * The dashboards that the signed-in account pins to the rail. The server keeps them per account (`ai.dashboard_pins`), so a pin follows the account to every device.
 * - The rail (`shell/NavList.tsx`) and the dashboard pages share one React Query entry, so a pin shows in the rail at once.
 * - Fable's browser pins (localStorage `idb.dashboards.pinned.v1`, keyed by panel group name) are not moved. Decision of the review (finding dashboards-11): the app had no users yet, and an old group gets a new dashboard ID when it moves into dashboards.
 */
import { useMutation, useQuery } from '@tanstack/react-query'
import type { PinnedDashboard } from '../../../shared/dashboard'
import { queryClient } from '../../data/client'
import { createHttpDashboardsApi, dashboardKeys, type DashboardsApi } from './api'

/**
 * The most pins that the rail shows.
 */
export const MAX_RAIL_PINS = 8

const NO_PINS: readonly PinnedDashboard[] = []

/**
 * The pinned dashboards of the account, oldest pin first. Empty while they load, when Ask is not deployed, or when nobody is signed in.
 * <agent>The rail calls this on every page: no retry, and a one-minute stale time, so a missing Ask module costs one request.</agent>
 */
export function usePinnedDashboards(api: DashboardsApi = defaultApi, demo = false): readonly PinnedDashboard[] {
  const pins = useQuery({
    queryKey: dashboardKeys.pins(demo),
    queryFn: () => api.pins(),
    retry: false,
    staleTime: 60_000,
  })
  return pins.data ?? NO_PINS
}

const defaultApi = createHttpDashboardsApi()

/**
 * Pins or unpins one dashboard. The rail list updates before the server answers, and returns to the server list after.
 */
export function usePinToggle(api: DashboardsApi, demo: boolean) {
  return useMutation({
    mutationFn: ({ dashboardId, pinned }: { dashboardId: string; title: string; pinned: boolean }) =>
      api.setPin(dashboardId, pinned),
    onMutate: async ({ dashboardId, title, pinned }) => {
      const key = dashboardKeys.pins(demo)
      await queryClient.cancelQueries({ queryKey: key })
      const before = queryClient.getQueryData<PinnedDashboard[]>(key)
      const rest = (before ?? []).filter((item) => item.dashboardId !== dashboardId)
      queryClient.setQueryData<PinnedDashboard[]>(key, pinned ? [...rest, { dashboardId, title }] : rest)
      return { before }
    },
    onError: (_error, _input, context) => queryClient.setQueryData(dashboardKeys.pins(demo), context?.before),
    onSuccess: (pins) => queryClient.setQueryData(dashboardKeys.pins(demo), pins),
    onSettled: () => queryClient.invalidateQueries({ queryKey: dashboardKeys.list(demo) }),
  })
}
