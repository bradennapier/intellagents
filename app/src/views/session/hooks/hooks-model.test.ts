import { describe, expect, it } from 'vitest'
import {
  appliesTo,
  buildHookCards,
  type InventoryRow,
  matcherMatches,
  parseInventory,
  parseRunGroups,
  type RunGroup,
  runRuleNote,
  SourceNote,
  toolOf,
} from './hooks-model'

const scope = { host: 'workstation', harness: 'claude-code', cwd: '/home/alex/projects/storefront' }

function source(patch: Partial<InventoryRow>): InventoryRow {
  return {
    sourceKind: 'user',
    sourcePath: '/home/alex/.claude/settings.json',
    sourceLabel: '.claude',
    folder: '',
    disabledIn: [],
    versionId: 'v1',
    event: 'PostToolUse',
    matcher: 'Write|Edit',
    command: '"$HOME"/.claude/hooks/format.sh',
    expandedCommand: '"/home/alex"/.claude/hooks/format.sh',
    scriptPath: '/home/alex/.claude/hooks/format.sh',
    handlerType: 'command',
    scriptStatus: 'stored',
    scriptBytes: 40,
    analysis: null,
    allRuns: 0,
    allFailures: 0,
    commandlessRuns: 0,
    ...patch,
  }
}

function group(patch: Partial<RunGroup>): RunGroup {
  return {
    harness: 'claude-code',
    host: 'workstation',
    event: 'PostToolUse',
    command: '"$HOME"/.claude/hooks/format.sh',
    groupName: '',
    runs: 3,
    failures: 0,
    avgMs: 100,
    maxMs: 200,
    firstTs: '2026-11-01 10:00:00.000',
    lastTs: '2026-11-01 11:00:00.000',
    lastPart: 'u1:0',
    lastFailurePart: '',
    lastNode: 's1',
    hookNames: ['PostToolUse:Write'],
    exitCodes: [0],
    ...patch,
  }
}

describe('the Hooks tab model', () => {
  it('parses the query rows, with empty analysis columns as no analysis', () => {
    const [row] = parseInventory([
      {
        source_kind: 'plugin',
        disabled_in: ['/a'],
        version_id: 'v',
        event: 'Stop',
        analysis_status: '',
        all_runs: 2,
        script_bytes: '5',
      },
    ])
    expect(row).toMatchObject({ sourceKind: 'plugin', disabledIn: ['/a'], analysis: null, allRuns: 2, scriptBytes: 5 })
    const [analyzed] = parseInventory([{ analysis_status: 'done', unexpected: 1, sent_script: 0, analysis_model: 'm' }])
    expect(analyzed!.analysis).toMatchObject({ status: 'done', unexpected: true, sent_script: false, model: 'm' })
    const [run] = parseRunGroups([
      { hook_command: 'x', runs: '4', avg_ms: null, exit_codes: [127], hook_names: ['Stop'] },
    ])
    expect(run).toMatchObject({ command: 'x', runs: 4, avgMs: null, exitCodes: [127], hookNames: ['Stop'] })
  })

  it('applies a global source unless the folder turns it off, and a folder source only to its folder', () => {
    expect(appliesTo(source({}), scope)).toBe(true)
    expect(appliesTo(source({ disabledIn: [scope.cwd] }), scope)).toBe(false)
    expect(appliesTo(source({ folder: scope.cwd, sourceKind: 'project' }), scope)).toBe(true)
    expect(appliesTo(source({ folder: '/home/alex/projects/other', sourceKind: 'project' }), scope)).toBe(false)
  })

  it('matches a matcher by the Claude Code rule', () => {
    expect(matcherMatches('', 'Bash')).toBe(true)
    expect(matcherMatches('*', '')).toBe(true)
    expect(matcherMatches('Write|Edit', 'Edit')).toBe(true)
    expect(matcherMatches('Write|Edit', 'MultiEdit')).toBe(false)
    expect(matcherMatches('Bash', '')).toBe(false)
    expect(matcherMatches('mcp__(', 'mcp__(')).toBe(true)
    expect(matcherMatches('mcp__(', 'mcp__x')).toBe(false)
    expect(toolOf('PostToolUse:Write')).toBe('Write')
    expect(toolOf('tool.call')).toBe('')
  })

  it('joins a run with a command to an applying source, a source of another folder, or nothing', () => {
    const other = source({
      versionId: 'v2',
      folder: '/home/alex/projects/other',
      sourceKind: 'project',
      command: './lint.sh',
      event: 'Stop',
    })
    const cards = buildHookCards(
      [group({}), group({ command: './lint.sh', event: 'Stop' }), group({ command: '/opt/old.sh', event: 'Stop' })],
      [source({}), other],
      scope,
    )
    expect(cards.ran.map((card) => [card.command, card.note, card.versionIds])).toEqual([
      ['"$HOME"/.claude/hooks/format.sh', SourceNote.Applies, ['v1']],
      ['./lint.sh', SourceNote.OtherFolder, ['v2']],
      ['/opt/old.sh', SourceNote.NotInConfig, []],
    ])
    expect(cards.active).toEqual([])
  })

  it('joins a run whose transcript holds the expanded command', () => {
    const cards = buildHookCards([group({ command: '"/home/alex"/.claude/hooks/format.sh' })], [source({})], scope)
    expect(cards.ran[0]).toMatchObject({ note: SourceNote.Applies, versionIds: ['v1'] })
  })

  it('joins a commandless run by event and matcher only when exactly one version matches', () => {
    const write = source({})
    const bash = source({ versionId: 'v3', matcher: 'Bash', command: 'python3 guard.py' })
    const one = buildHookCards([group({ command: '', groupName: 'PostToolUse:Write' })], [write, bash], scope)
    expect(one.ran[0]).toMatchObject({ note: SourceNote.MatchedByEvent, versionIds: ['v1'], command: write.command })
    expect(one.active.map((card) => card.versionIds)).toEqual([['v3']])
    const none = buildHookCards([group({ command: '', groupName: 'tool.call', runs: 7 })], [write, bash], scope)
    expect(none.ran[0]).toMatchObject({ note: SourceNote.NoCommand, command: 'tool.call', versionIds: [] })
    expect(none.active.map((card) => [card.versionIds, card.commandlessRuns])).toEqual([
      [['v1'], 7],
      [['v3'], 7],
    ])
    const broken = buildHookCards(
      [group({ command: '', groupName: 'PostToolUse:x' })],
      [source({ matcher: '(' })],
      scope,
    )
    expect(broken.ran[0]!.note).toBe(SourceNote.NoCommand)
  })

  it('lists in section 2 each applying version with no run, one card per version', () => {
    const user = source({})
    const worktree = source({
      sourceKind: 'project',
      folder: scope.cwd,
      sourcePath: `${scope.cwd}/.claude/settings.json`,
    })
    const elsewhere = source({ versionId: 'v9', folder: '/x', sourceKind: 'project' })
    const cards = buildHookCards([], [user, worktree, elsewhere], scope)
    expect(cards.active).toHaveLength(1)
    expect(cards.active[0]).toMatchObject({ note: SourceNote.NoRun, versionIds: ['v1'], group: null })
    expect(cards.active[0]!.sources).toHaveLength(2)
  })

  it('says how each agent records hook runs', () => {
    expect(runRuleNote('codex')).toMatch(/Codex does not record hook runs/)
    expect(runRuleNote('claude-code')).toMatch(/only when the hook writes output or fails/)
  })
})
