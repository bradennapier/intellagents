import { defineToolkit } from '@assistant-ui/react'
import type { ComponentType } from 'react'
import { ToolName } from '../../shared/contract'
import {
  DescribeDataCard,
  ListTagsCard,
  RemovePanelCard,
  SaveNoteCard,
  SavePanelCard,
  TagItemsCard,
} from './tools/ConfirmCards'
import { CodeModeCard } from './tools/CodeModeCard'
import {
  ChangeSharedDashboardCard,
  CreateDashboardCard,
  DeleteDashboardCard,
  ListDashboardsCard,
  ReadDashboardCard,
  RestoreDashboardCard,
  UpdateDashboardCard,
} from './tools/DashboardCards'
import { toolPartText, type ToolPartText, withPartBoundary } from './components/PartBoundary'
import { ExecuteSqlCard } from './tools/ExecuteSqlCard'
import { LinkToCard } from './tools/LinkToCard'
import { RunQueryCard } from './tools/RunQueryCard'

/** Backend tool display: every card stands alone in the message, outside the collapsed tool group. */
const STANDALONE = 'standalone'
const BACKEND = 'backend'

/** A card in its own render boundary ({@link withPartBoundary}): a card that fails shows the raw input and result of its call, and the thread stays. */
const guarded = <P extends ToolPartText>(Card: ComponentType<P>) => withPartBoundary(Card, toolPartText)

/**
 * Cards for the server's tools. All tools run on the server (`app/server/`); this toolkit only renders their calls.
 * <agent>One entry per {@link ToolName}, each card wrapped with `guarded` at registration. A tool without an entry renders through `FallbackToolCard` in `components/Thread.tsx`, which has the same boundary.</agent>
 */
export const askToolkit = defineToolkit({
  [ToolName.ListDashboards]: { type: BACKEND, display: STANDALONE, render: guarded(ListDashboardsCard) },
  [ToolName.ReadDashboard]: { type: BACKEND, display: STANDALONE, render: guarded(ReadDashboardCard) },
  [ToolName.CreateDashboard]: { type: BACKEND, display: STANDALONE, render: guarded(CreateDashboardCard) },
  [ToolName.UpdateDashboard]: { type: BACKEND, display: STANDALONE, render: guarded(UpdateDashboardCard) },
  [ToolName.DeleteDashboard]: { type: BACKEND, display: STANDALONE, render: guarded(DeleteDashboardCard) },
  [ToolName.RestoreDashboard]: { type: BACKEND, display: STANDALONE, render: guarded(RestoreDashboardCard) },
  [ToolName.ChangeSharedDashboard]: { type: BACKEND, display: STANDALONE, render: guarded(ChangeSharedDashboardCard) },
  [ToolName.RunQuery]: { type: BACKEND, display: STANDALONE, render: guarded(RunQueryCard) },
  execute_typescript: { type: BACKEND, display: STANDALONE, render: guarded(CodeModeCard) },
  [ToolName.ExecuteSql]: { type: BACKEND, display: STANDALONE, render: guarded(ExecuteSqlCard) },
  [ToolName.ExecuteAdditiveSql]: { type: BACKEND, display: STANDALONE, render: guarded(ExecuteSqlCard) },
  [ToolName.SaveNote]: { type: BACKEND, display: STANDALONE, render: guarded(SaveNoteCard) },
  [ToolName.TagItems]: { type: BACKEND, display: STANDALONE, render: guarded(TagItemsCard) },
  [ToolName.ListTags]: { type: BACKEND, display: STANDALONE, render: guarded(ListTagsCard) },
  [ToolName.SavePanel]: { type: BACKEND, display: STANDALONE, render: guarded(SavePanelCard) },
  [ToolName.RemovePanel]: { type: BACKEND, display: STANDALONE, render: guarded(RemovePanelCard) },
  [ToolName.DescribeData]: { type: BACKEND, display: STANDALONE, render: guarded(DescribeDataCard) },
  [ToolName.LinkTo]: { type: BACKEND, display: STANDALONE, render: guarded(LinkToCard) },
})
