import { describe, expect, it } from 'vitest'
import { ToolName } from '../../../shared/contract'
import { approvalTools } from '../runtime'
import { askToolkit } from '../toolkit'
import { removePanelLabel, savePanelLabel } from './ConfirmCards'
import { changeText, scopeSentence, updateLines, writeLabel } from './DashboardCards'
import { AskChange, DASHBOARD_WRITE_TOOLS, WidgetKind } from '../../../shared/dashboard'

/** The names of a `clientTools(...)` result: an array of tools, or a record by name. */
const namesOf = (tools: unknown): string[] =>
  Array.isArray(tools)
    ? tools.map((tool: { name: string }) => tool.name)
    : Object.values(tools as Record<string, { name: string }>).map((tool) => tool.name)

describe('dashboard panel cards', () => {
  it('labels a save_panel call as a save or as a change of a panel', () => {
    expect(savePanelLabel({ rejected: false, done: false, replace: false })).toBe('Panel')
    expect(savePanelLabel({ rejected: false, done: true, replace: false })).toBe('Panel saved')
    expect(savePanelLabel({ rejected: true, done: false, replace: false })).toBe('Panel rejected')
    expect(savePanelLabel({ rejected: false, done: false, replace: true })).toBe('Panel change')
    expect(savePanelLabel({ rejected: false, done: true, replace: true })).toBe('Panel changed')
    expect(savePanelLabel({ rejected: true, done: false, replace: true })).toBe('Panel change rejected')
  })

  it('labels a remove_panel call', () => {
    expect(removePanelLabel({ rejected: false, done: false })).toBe('Panel removal')
    expect(removePanelLabel({ rejected: false, done: true })).toBe('Panel removed')
    expect(removePanelLabel({ rejected: true, done: false })).toBe('Panel removal rejected')
  })
})

describe('the Ask toolkit and approvals', () => {
  it('has a card for every tool name, so no tool falls back to the card with no approval controls', () => {
    for (const name of Object.values(ToolName)) expect(Object.keys(askToolkit)).toContain(name)
  })

  it('can answer the approval of each tool that the server can gate', () => {
    const names = namesOf(approvalTools)
    for (const name of [
      ToolName.ExecuteSql,
      ToolName.TagItems,
      ToolName.SaveNote,
      ToolName.SavePanel,
      ToolName.RemovePanel,
    ])
      expect(names).toContain(name)
    for (const name of DASHBOARD_WRITE_TOOLS) expect(names).toContain(name)
  })
})

describe('dashboard cards', () => {
  it('names the scope of a dashboard before the approval', () => {
    expect(scopeSentence('shared')).toBe('Shared: every account sees this dashboard and its data.')
    expect(scopeSentence('private')).toBe('Private: only your account sees this dashboard.')
    expect(writeLabel('New dashboard', { rejected: false, done: true })).toBe('New dashboard saved')
    expect(writeLabel('Dashboard change', { rejected: true, done: false })).toBe('Dashboard change rejected')
  })

  it('writes one line for each Ask change', () => {
    expect(
      changeText({
        op: AskChange.AddWidget,
        widget: { kind: WidgetKind.Number, title: 'Total', sql: 'SELECT 1 AS v', column: 'v', group: 'Summary' },
      }),
    ).toBe('Add key number: Total (group Summary)')
    expect(changeText({ op: AskChange.RemoveWidget, widget_id: 'w_00000001' })).toBe('Remove w_00000001')
    expect(changeText({ op: AskChange.MoveWidget, widget_id: 'w_00000001', group: 'Trends', position: 0 })).toBe(
      'Move w_00000001 to group Trends at place 1',
    )
    expect(changeText({ op: AskChange.RenameGroup, group: 'A', new_title: 'B' })).toBe('Rename group A to B')
  })

  it('names each changed widget by its title in the version that the change starts from', () => {
    const titles = new Map([
      ['w_tools001', 'Tool calls'],
      ['w_note0001', 'About'],
    ])
    expect(
      changeText(
        {
          op: AskChange.ReplaceWidget,
          widget_id: 'w_tools001',
          widget: { kind: WidgetKind.Number, title: 'Tool calls (distinct)', sql: 'SELECT 1 AS v', column: 'v' },
        },
        titles,
      ),
    ).toBe('Replace "Tool calls" with key number: Tool calls (distinct)')
    expect(changeText({ op: AskChange.RemoveWidget, widget_id: 'w_note0001' }, titles)).toBe('Remove "About"')
    expect(changeText({ op: AskChange.RemoveWidget, widget_id: 'w_zzzzzzzz' }, titles)).toBe('Remove w_zzzzzzzz')
    expect(
      updateLines(
        { changes: [{ op: AskChange.MoveWidget, widget_id: 'w_note0001', position: 0 }], title: 'Team board' },
        titles,
      ),
    ).toEqual(['Move "About" at place 1', 'Rename the dashboard to Team board'])
  })
})
