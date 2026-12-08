import { describe, expect, it } from 'vitest'
import type { HookAnalysis } from '../../../../shared/hook-analysis'
import {
  analyzeTarget,
  scriptSource,
  appliesTo,
  buildHookCards,
  buildSections,
  CardKind,
  CardStatus,
  cardAnalysis,
  type HookCard,
  hookName,
  type InventoryRow,
  matcherMatches,
  OTHER_RUNS,
  parseInventory,
  parseRunGroups,
  type RunGroup,
  runRuleNote,
  SourceNote,
  sourceName,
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
    hookKey: 'k1',
    event: 'PostToolUse',
    matcher: 'Write|Edit',
    ifRule: '',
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

function analysis(patch: Partial<HookAnalysis>): HookAnalysis {
  return {
    status: 'done',
    model: 'model-a',
    sent_script: false,
    executes: 'Runs a script.',
    effect: 'It formats the file.',
    purpose: 'Keep the code formatted.',
    unexpected: false,
    unexpected_reason: '',
    unused: false,
    unused_reason: '',
    error: '',
    updated_at: '2026-11-20T10:00:00.000Z',
    ...patch,
  }
}

const byKind = (cards: HookCard[], kind: string) => cards.filter((card) => card.kind === kind)

describe('the Hooks tab model', () => {
  it('parses the query rows, with empty analysis columns as no analysis', () => {
    const [row] = parseInventory([
      {
        source_kind: 'plugin',
        disabled_in: ['/a'],
        version_id: 'v',
        hook_key: 'k',
        if_rule: 'Bash(git push*)',
        event: 'Stop',
        analysis_status: '',
        all_runs: 2,
        script_bytes: '5',
      },
    ])
    expect(row).toMatchObject({
      sourceKind: 'plugin',
      disabledIn: ['/a'],
      hookKey: 'k',
      ifRule: 'Bash(git push*)',
      analysis: null,
      allRuns: 2,
      scriptBytes: 5,
    })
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

  it('names a card by its script file, else its command, and a source in plain words', () => {
    expect(hookName('bash ~/.claude/hooks/check.sh', '/home/alex/.claude/hooks/check.sh')).toBe('check.sh')
    expect(hookName('npx prettier --write', '')).toBe('npx prettier --write')
    expect(sourceName({ sourceKind: 'plugin', sourceLabel: 'security-guidance@claude-plugins-official' })).toBe(
      'Plugin security-guidance',
    )
    expect(sourceName({ sourceKind: 'user', sourceLabel: '.claude' })).toBe('Your settings')
    expect(sourceName({ sourceKind: 'managed', sourceLabel: '' })).toBe('Managed policy')
  })

  it('joins a run with a command to an applying key, or makes a card of other runs for a command with no source', () => {
    const cards = buildHookCards(
      [group({}), group({ command: '/opt/old.sh', event: 'Stop', hookNames: ['Stop'] })],
      [source({})],
      scope,
    )
    expect(cards.map((card) => [card.kind, card.keys, card.group, card.status, card.notes])).toEqual([
      [CardKind.NotInConfig, [], OTHER_RUNS, CardStatus.Ran, [SourceNote.NotInConfig]],
      [CardKind.Hook, ['k1'], 'user', CardStatus.Ran, []],
    ])
  })

  it('joins a run whose transcript holds the expanded command', () => {
    const cards = buildHookCards([group({ command: '"/home/alex"/.claude/hooks/format.sh' })], [source({})], scope)
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({ kind: CardKind.Hook, keys: ['k1'], runs: { runs: 3 } })
  })

  it('another folder keeps its key', () => {
    const other = source({
      versionId: 'v2',
      hookKey: 'k2',
      folder: '/home/alex/projects/other',
      sourceKind: 'project',
      sourcePath: '/home/alex/projects/other/.claude/settings.json',
      command: './lint.sh',
      expandedCommand: './lint.sh',
      event: 'Stop',
      analysis: analysis({ purpose: 'Lint the code.' }),
    })
    const cards = buildHookCards([group({ command: './lint.sh', event: 'Stop', hookNames: ['Stop'] })], [other], scope)
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({ keys: ['k2'], group: 'project', notes: [SourceNote.OtherFolder] })
    expect(cardAnalysis(cards[0]!, new Map())?.purpose).toBe('Lint the code.')
    expect(analyzeTarget(cards[0]!)).toEqual({ key: 'k2', versionId: 'v2' })
  })

  it('joins a commandless run by event and matcher only when exactly one key matches', () => {
    const write = source({})
    const bash = source({
      versionId: 'v3',
      hookKey: 'k3',
      matcher: 'Bash',
      command: 'python3 guard.py',
      scriptPath: '',
    })
    const one = buildHookCards([group({ command: '', groupName: 'PostToolUse:Write' })], [write, bash], scope)
    expect(one.map((card) => [card.keys, card.status, card.notes])).toEqual([
      [['k1'], CardStatus.Ran, [SourceNote.MatchedByEvent]],
      [['k3'], CardStatus.None, []],
    ])
    const broken = buildHookCards(
      [group({ command: '', groupName: 'PostToolUse:x' })],
      [source({ matcher: '(' })],
      scope,
    )
    expect(byKind(broken, CardKind.NoCommand)).toHaveLength(1)
    expect(analyzeTarget(byKind(broken, CardKind.NoCommand)[0]!)).toBeNull()
  })

  it('no card per tool', () => {
    const write = source({ matcher: '' })
    const other = source({ versionId: 'v4', hookKey: 'k4', matcher: '*', command: 'echo done', scriptPath: '' })
    const groups = [
      group({ command: '', groupName: 'PostToolUse:Write', hookNames: ['PostToolUse:Write'], runs: 2 }),
      group({ command: '', groupName: 'PostToolUse:Edit', hookNames: ['PostToolUse:Edit'], runs: 5 }),
    ]
    const cards = buildHookCards(groups, [write, other], scope)
    const unnamed = byKind(cards, CardKind.NoCommand)
    expect(unnamed).toHaveLength(1)
    expect(unnamed[0]).toMatchObject({
      name: 'Runs that name no command',
      group: OTHER_RUNS,
      tools: ['Edit', 'Write'],
      runs: { runs: 7 },
    })
    expect(byKind(cards, CardKind.Hook).map((card) => [card.keys, card.commandlessRuns])).toEqual([
      [['k1'], 7],
      [['k4'], 7],
    ])
  })

  it('one card per key: one script under 3 matchers, 2 plugin copies and 2 tools', () => {
    const plugin = (patch: Partial<InventoryRow>) =>
      source({
        sourceKind: 'plugin',
        sourceLabel: 'security-guidance@claude-plugins-official',
        sourcePath: '/home/alex/.claude/plugins/cache/security-guidance/1.2.0/hooks/hooks.json',
        event: 'PreToolUse',
        command: 'python3 ${CLAUDE_PLUGIN_ROOT}/hooks/security_check.py',
        expandedCommand: 'python3 /home/alex/.claude/plugins/cache/security-guidance/1.2.0/hooks/security_check.py',
        scriptPath: '/home/alex/.claude/plugins/cache/security-guidance/1.2.0/hooks/security_check.py',
        hookKey: 'k-scan',
        analysis: analysis({ purpose: 'Check each change for security mistakes.' }),
        ...patch,
      })
    const sources = [
      plugin({ versionId: 'p1', matcher: 'Bash', ifRule: 'Bash(git push*)' }),
      plugin({ versionId: 'p2', matcher: 'Bash', ifRule: 'Bash(git commit*)' }),
      plugin({ versionId: 'p3', matcher: 'Edit|Write' }),
      plugin({
        versionId: 'p4',
        matcher: 'Edit|Write',
        folder: scope.cwd,
        sourcePath: '/home/alex/.claude/plugins/cache/security-guidance/1.3.0/hooks/hooks.json',
      }),
    ]
    const command = sources[0]!.command
    const cards = buildHookCards(
      [
        group({ event: 'PreToolUse', command, hookNames: ['PreToolUse:Bash'], runs: 4 }),
        group({ event: 'PreToolUse', command: sources[0]!.expandedCommand, hookNames: ['PreToolUse:Edit'], runs: 2 }),
      ],
      sources,
      scope,
    )
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({
      keys: ['k-scan'],
      name: 'security_check.py',
      group: 'plugin:security-guidance',
      tools: ['Bash', 'Edit'],
      runs: { runs: 6 },
    })
    expect(cards[0]!.sources).toHaveLength(4)
    expect(cardAnalysis(cards[0]!, new Map())?.purpose).toBe('Check each change for security mistakes.')
    expect(analyzeTarget(cards[0]!)).toEqual({ key: 'k-scan', versionId: 'p1' })
  })

  it('a run group that matches 2 keys makes 1 card and counts once', () => {
    const user = source({ hookKey: 'k-user', scriptStatus: 'unresolved', analysis: analysis({ purpose: 'Older.' }) })
    const project = source({
      versionId: 'v5',
      hookKey: 'k-project',
      sourceKind: 'project',
      folder: scope.cwd,
      sourcePath: `${scope.cwd}/.claude/settings.json`,
      analysis: analysis({ purpose: 'Newer.', updated_at: '2026-11-25T10:00:00.000Z' }),
    })
    const failed = analysis({
      status: 'failed',
      error: 'The model did not return an analysis.',
      updated_at: '2026-11-30T10:00:00.000Z',
    })
    const cards = buildHookCards([group({ runs: 3, failures: 1, lastFailurePart: 'u1:2' })], [project, user], scope)
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({ keys: ['k-user', 'k-project'], group: 'user', status: CardStatus.Failed })
    expect(cardAnalysis(cards[0]!, new Map())?.purpose).toBe('Newer.')
    expect(cardAnalysis(cards[0]!, new Map([['k-user', failed]]))?.purpose).toBe('Newer.')
    expect(analyzeTarget(cards[0]!)).toEqual({ key: 'k-project', versionId: 'v5' })
    expect(scriptSource(cards[0]!)?.versionId).toBe('v5')
    const [section] = buildSections(cards, scope.harness, () => false)
    expect(section).toMatchObject({ hooks: 1, runs: 3, failures: 1 })
  })

  it('groups the cards by event in run order and by source, and opens a section with runs or a flag', () => {
    const plugin = source({
      versionId: 'p',
      hookKey: 'kp',
      sourceKind: 'plugin',
      sourceLabel: 'auto-format@team-tools',
      command: 'bash format.sh',
      scriptPath: '',
    })
    const local = source({
      versionId: 'l',
      hookKey: 'kl',
      sourceKind: 'local',
      folder: scope.cwd,
      command: 'echo local',
      scriptPath: '',
    })
    const user = source({})
    const end = source({ versionId: 'e', hookKey: 'ke', event: 'SessionEnd', command: 'echo bye', scriptPath: '' })
    const start = source({ versionId: 's', hookKey: 'ks', event: 'SessionStart', command: 'echo hi', scriptPath: '' })
    const cards = buildHookCards(
      [group({ command: 'echo local', failures: 1 }), group({ command: '/opt/gone.sh' })],
      [end, user, local, plugin, start],
      scope,
    )
    const sections = buildSections(cards, scope.harness, (card) => card.keys.includes('ks'))
    expect(sections.map((section) => [section.event, section.open])).toEqual([
      ['SessionStart', true],
      ['PostToolUse', true],
      ['SessionEnd', false],
    ])
    const post = sections[1]!
    expect(post.groups.map((item) => [item.name, item.extra, item.cards.map((card) => card.name)])).toEqual([
      ['Plugin auto-format', 'from team-tools', ['bash format.sh']],
      ['Your settings', '', ['format.sh']],
      ['Local project settings', '', ['echo local']],
      ['Other runs', '', ['/opt/gone.sh']],
    ])
    expect(post).toMatchObject({ hooks: 4, runs: 6, failures: 1, status: CardStatus.Failed })
    expect(buildSections(cards, 'codex', () => false)[2]!.open).toBe(true)
  })

  it('puts failed cards first, then cards with runs, then the rest', () => {
    const names = ['a.sh', 'b.sh', 'c.sh']
    const sources = names.map((name, index) =>
      source({ versionId: name, hookKey: name, command: name, scriptPath: '', matcher: String(index) }),
    )
    const cards = buildHookCards([group({ command: 'b.sh' }), group({ command: 'c.sh', failures: 2 })], sources, scope)
    const [section] = buildSections(cards, scope.harness, () => false)
    expect(section!.groups[0]!.cards.map((card) => [card.name, card.status])).toEqual([
      ['c.sh', CardStatus.Failed],
      ['b.sh', CardStatus.Ran],
      ['a.sh', CardStatus.None],
    ])
  })

  it('says how each agent records hook runs', () => {
    expect(runRuleNote('codex')).toMatch(/Codex does not record hook runs/)
    expect(runRuleNote('claude-code')).toMatch(/only when the hook writes output or fails/)
  })
})
