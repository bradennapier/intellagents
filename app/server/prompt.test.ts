import { describe, expect, it } from 'vitest'
import { ThreadScope } from '../shared/threads'
import {
  addContextBlock,
  capContext,
  CONTEXT_BLOCK_NAME,
  contextBlock,
  coreDataNotes,
  dashboardRules,
  pageContextRules,
  renderingRules,
  scopeRules,
  sharedRecordRules,
  systemPrompt,
  threadScopeLine,
  writingRules,
} from './prompt'

describe('dashboards in the prompt', () => {
  it('tells the model how to build, change, delete and restore a versioned dashboard', () => {
    expect(systemPrompt).toContain(dashboardRules)
    expect(dashboardRules).toContain('Call list_dashboards before you create one.')
    expect(dashboardRules).toContain(
      'To create a dashboard, call create_dashboard once with every widget. Use the title that the user gives, exactly.',
    )
    expect(dashboardRules).toContain('When the user names the widgets, save those widgets and no more.')
    expect(dashboardRules).toContain(
      'Then call update_dashboard with its base_version, a short note, and only the changes',
    )
    expect(dashboardRules).toContain('Never save a second copy of a widget.')
    expect(dashboardRules).toContain('To delete a dashboard, call delete_dashboard with its exact title.')
    expect(dashboardRules).toContain('One failed query saves nothing')
  })

  it('gives widget SQL the variable parameters instead of fixed dates, and keeps the filter rules whole', () => {
    expect(dashboardRules).toContain('ts >= {from:DateTime64(3)} AND ts < {to:DateTime64(3)}')
    expect(dashboardRules).toContain(
      "({project:String} = '' OR project = if({project:String} = '(none)', '', {project:String}))",
    )
    expect(dashboardRules).toContain("({model:String} = '' OR model = {model:String})")
    expect(dashboardRules).toContain('toIntervalSecond({bucket_seconds:UInt32})')
    expect(dashboardRules).toContain('ORDER BY time WITH FILL STEP toIntervalSecond({bucket_seconds:UInt32})')
    expect(dashboardRules).toContain('call list_dashboards with include_deleted, then restore_dashboard')
    expect(systemPrompt).toContain(pageContextRules)
  })

  it('tells the model who sees each change and when the user approves it first', () => {
    expect(systemPrompt).toContain(scopeRules)
    expect(scopeRules).toContain('Notes and tags are shared: every account sees them.')
    expect(scopeRules).toContain('Make a dashboard private unless the user asks for a shared or team dashboard')
    expect(scopeRules).toContain('For a shared dashboard of another account, use change_shared_dashboard')
  })

  it('tells the model that a thread is private or shared, and the scope of the open thread', () => {
    expect(systemPrompt).toContain(sharedRecordRules)
    expect(sharedRecordRules).toContain('A new thread is private: only its account sees its messages and tool results.')
    expect(sharedRecordRules).toContain(
      'SQL cannot read ai.threads, ai.messages, ai.stream_runs, ai.stream_chunks or ai.calls.',
    )
    expect(sharedRecordRules).not.toContain('each Ask thread')
    expect(threadScopeLine(ThreadScope.Private)).toContain('only this account')
    expect(threadScopeLine(ThreadScope.Shared)).toContain('every account')
  })
})

describe('session titles in the prompt', () => {
  it('offers a title after reading a session or subagent and saves it only when asked', () => {
    expect(systemPrompt).toContain(
      'After you read or summarize a session or a subagent session, offer a short title for it.',
    )
    expect(systemPrompt).toContain(
      "When the user asks to save the title, call save_note with kind 'title' and that session_id.",
    )
    expect(systemPrompt).toContain('Use 1–80 characters for the title. Repeat the title in body.')
    expect(systemPrompt).toContain("The saved title becomes the session's default title in every list.")
  })
  it('describes title precedence and the first-prompt fallback', () => {
    expect(coreDataNotes).toContain(
      'The newest AI title takes priority over T3 Code titles, then Claude Desktop titles.',
    )
    expect(coreDataNotes).toContain('When no saved title exists, use the first useful prompt.')
  })
  it('names a project by its alias and filters by the project name (spec settings-onboarding M3)', () => {
    expect(coreDataNotes).toContain('Name a project by its alias when it has one, and filter with the project column.')
  })
})

describe('filters and page context in the prompt', () => {
  it('holds the filter rule and replaces the fixed origin rule', () => {
    expect(systemPrompt).toContain(pageContextRules)
    expect(systemPrompt).not.toContain("Filter origin = 'interactive' unless")
    expect(pageContextRules).toContain('Apply them to every query unless the user asks for another scope.')
    expect(pageContextRules).toContain('Name the filters in one line in each answer.')
    expect(pageContextRules).toContain('say what you widened')
  })
  it('holds the filter-to-column notes of the saved queries', () => {
    expect(pageContextRules).toContain("The value (none) means sessions with no project: project = ''.")
    expect(pageContextRules).toContain('read it from the root session')
    expect(pageContextRules).toContain('use has(models, value)')
  })
  it('holds the reference rule and the session exception', () => {
    expect(pageContextRules).toContain(
      '"this", "this one", "this session", "here", and similar words refer to context.sessionId',
    )
    expect(pageContextRules).toContain('A question about the context session ignores ALL global filters')
  })
  it('holds the no-context rule', () => {
    expect(pageContextRules).toContain('When the newest user message has no filters, apply no global filters.')
    expect(pageContextRules).toContain('"No filters applied (hidden by the user)"')
    expect(pageContextRules).toContain(
      'When the newest user message has no page context, "this", "here", and similar words do not refer to a page.',
    )
  })
})

describe('context data block', () => {
  it('is absent without filters and context', () => {
    expect(contextBlock(undefined, undefined)).toBeUndefined()
    const messages = [{ role: 'user' as const, content: 'Hello' }]
    expect(addContextBlock(messages, undefined, undefined)).toBe(messages)
  })
  it('escapes backticks so stored text cannot close the fence', () => {
    const block = contextBlock(undefined, { route: '/search?q=```x' }) ?? ''
    expect(block).toContain(`\`\`\`json ${CONTEXT_BLOCK_NAME}`)
    expect(block.match(/```/g)).toHaveLength(2)
  })
  it('goes on the newest user message, not on a later assistant message', () => {
    const messages = [
      { role: 'user' as const, content: 'first' },
      { role: 'assistant' as const, content: 'reply' },
      { role: 'user' as const, content: [{ type: 'text' as const, content: 'second' }] },
      { role: 'assistant' as const, content: 'approval' },
    ]
    const next = addContextBlock(messages, { project: 'storefront' }, undefined)
    expect(JSON.stringify(next[0])).not.toContain(CONTEXT_BLOCK_NAME)
    expect(JSON.stringify(next[2])).toContain(CONTEXT_BLOCK_NAME)
    expect(messages[2]?.content).toHaveLength(1)
  })
})

describe('capContext', () => {
  const bytes = (text: string) => new TextEncoder().encode(text).length
  const blockJson = (block: string) => block.split('\n').find((line) => line.startsWith('{')) ?? ''
  it('measures UTF-8 bytes of the escaped JSON, so multibyte text and backticks stay under the cap', () => {
    for (const summary of ['界'.repeat(7000), '`'.repeat(7000)]) {
      const block = contextBlock(undefined, { route: '/', focus: { kind: 'card', title: 'T', summary } }) ?? ''
      expect(bytes(blockJson(block))).toBeLessThanOrEqual(8192 + 40)
      expect(capContext({ route: '/', focus: { kind: 'card', title: 'T', summary } }).focus?.summary).toBeUndefined()
    }
  })
  it('measures the JSON line itself', () => {
    expect(bytes(blockJson(contextBlock(undefined, { route: '/x' }) ?? ''))).toBeGreaterThan(10)
  })
  it('counts the filters against the same budget', () => {
    const filters = { project: '`'.repeat(500), host: '`'.repeat(500) } as never
    const block = contextBlock(filters, { route: `/${'`'.repeat(3000)}` }) ?? ''
    expect(bytes(blockJson(block))).toBeLessThanOrEqual(8192 + 40)
  })
})

describe('writingRules', () => {
  it('is part of the system prompt, covers every text, and guides rather than enforces STE', () => {
    expect(systemPrompt).toContain(writingRules)
    expect(writingRules).toContain(
      'Use Simplified Technical English (ASD-STE100) as a guide, not as a strict standard.',
    )
    expect(writingRules).toContain(
      'chat replies, notes (summary, answer, finding, headline, key points), titles, and tags',
    )
    expect(writingRules).toContain('the purpose of an execute_sql call, link labels')
    expect(writingRules).toContain(
      'Write for an engineer from any team who did not see the conversation, the session, or the project.',
    )
    expect(writingRules).toContain('"M1 + M2"')
    expect(writingRules).toContain('never kind key-points')
    expect(writingRules).toContain('3 to 8 main points')
    expect(writingRules).toContain('Each bullet of a saved summary has one sentence, two at most.')
  })
})

describe('renderingRules', () => {
  it('is part of the system prompt and names what Streamdown renders', () => {
    expect(systemPrompt).toContain(renderingRules)
    expect(renderingRules).toContain('[Source title](<source-URL> "citation")')
    expect(renderingRules).toContain('Never invent a source, title, or excerpt.')
    for (const fact of [
      'Streamdown',
      'pipe tables',
      'language mermaid',
      'chart field of run_query',
      'two dollar signs',
      'Footnotes render',
      'Task lists',
      'Images from other sites do not load',
      'Raw HTML is removed or shown as text',
    ])
      expect(renderingRules).toContain(fact)
  })
})

describe('prompt text style', () => {
  it('has no semicolons and no rule sentence over 25 words', () => {
    const rules = `${writingRules}\n${renderingRules}`.split('\n').filter((line) => line.startsWith('- '))
    for (const line of rules) {
      expect(line.slice(2)).not.toContain(';')
      for (const sentence of line.slice(2).split(/(?<=[.!?])\s+/))
        expect(sentence.split(/\s+/).length).toBeLessThanOrEqual(25)
    }
  })
})
