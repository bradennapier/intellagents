import { describe, expect, it } from 'vitest'
import { CodeLang, langForPath } from './code-colors'
import {
  answersFromMessage,
  answersFromResult,
  isMarkdownPath,
  isShortNote,
  leadingTag,
  pairQuestions,
  parseAgentMessage,
  parseQuestions,
  prettyJson,
  t3Section,
  t3Totals,
  taskName,
  titleCase,
  toolIdentity,
} from './event-text'

describe('leadingTag', () => {
  it('names a developer message by its outer tag and keeps the inner Markdown', () => {
    const tag = leadingTag('<recommended_plugins>\n## Plugins\n- a\n</recommended_plugins>')
    expect(tag).toMatchObject({
      tag: 'recommended_plugins',
      title: 'Recommended Plugins',
      body: '## Plugins\n- a',
      closed: true,
    })
  })

  it('reads plain words in the opening tag into the title', () => {
    expect(leadingTag('<permissions instructions>\nFilesystem sandboxing…')?.title).toBe('Permissions Instructions')
  })

  it('keeps attributes out of the title', () => {
    expect(leadingTag('<t3_context version="1">\n<context kind="image">')?.title).toBe('T3 Context')
  })

  it('assumes the closing tag when the recorded text is cut', () => {
    const tag = leadingTag('<skills_instructions>\n## Skills\nA skill is a set of local instructions')
    expect(tag).toMatchObject({ closed: false, body: '## Skills\nA skill is a set of local instructions' })
  })

  it('keeps text after the closing tag', () => {
    expect(leadingTag('<command-message>run</command-message>\n<command-name>/foo</command-name>')?.body).toBe(
      'run\n\n<command-name>/foo</command-name>',
    )
  })

  it('returns null for text with no leading tag', () => {
    expect(leadingTag('## Memory\nYou have access to a memory folder')).toBeNull()
    expect(leadingTag('a < b')).toBeNull()
  })
})

describe('titleCase', () => {
  it('splits on underscores and hyphens and keeps known acronyms', () => {
    expect(titleCase('codex_apps_client_time_context')).toBe('Codex Apps Client Time Context')
    expect(titleCase('app-context')).toBe('App Context')
    expect(titleCase('mcp_ui_url')).toBe('MCP UI URL')
  })
})

describe('T3 Code sections', () => {
  it('reads the section and its part number', () => {
    expect(t3Section('t3_code_orchestration_02')).toEqual({ key: 'orchestration', name: 'Orchestration', index: 2 })
    expect(t3Section('t3_code_runtime')).toEqual({ key: 'runtime', name: 'Runtime', index: null })
    expect(t3Section('recommended_plugins')).toBeNull()
  })

  it('counts the parts of each section in the loaded texts', () => {
    const totals = t3Totals([
      '<t3_code_orchestration_01>a',
      '<t3_code_orchestration_03>c',
      '<t3_code_orchestration_02>b',
      '<t3_code_runtime>x',
      'plain',
    ])
    expect(totals.get('orchestration')).toBe(3)
    expect(totals.has('runtime')).toBe(false)
  })
})

describe('isShortNote', () => {
  it('shows known repeated notes and short one-line bodies as one line', () => {
    expect(
      isShortNote(leadingTag('<current_time_reminder>It is 2026-11-19 22:03:54 UTC.</current_time_reminder>')!),
    ).toBe(true)
    expect(isShortNote(leadingTag('<multi_agent_mode>Do not spawn sub-agents.</multi_agent_mode>')!)).toBe(true)
    expect(
      isShortNote(
        leadingTag(
          '<collaboration_mode># Collaboration Mode: Default\n\nYou are now in Default mode.</collaboration_mode>',
        )!,
      ),
    ).toBe(false)
  })
})

describe('parseAgentMessage', () => {
  it('reads the fields and the payload of a final answer', () => {
    const message = parseAgentMessage(
      'Message Type: FINAL_ANSWER\nTask name: /root\nSender: /root/astra_design\nPayload:\nUse **Astra’s list**.\n\n| A | B |\n|---|---|',
    )
    expect(message).toEqual({
      type: 'FINAL_ANSWER',
      typeLabel: 'Final answer',
      task: '/root',
      sender: '/root/astra_design',
      payload: 'Use **Astra’s list**.\n\n| A | B |\n|---|---|',
    })
  })

  it('gives an empty payload when the record holds only the encrypted payload', () => {
    expect(
      parseAgentMessage('Message Type: MESSAGE\nTask name: /root\nSender: /root/astra_features\nPayload:\n\n')?.payload,
    ).toBe('')
  })

  it('returns null for other text', () => {
    expect(parseAgentMessage('Hello from another agent')).toBeNull()
  })

  it('shortens a task path to its last segment', () => {
    expect(taskName('/root/astra_design')).toBe('astra_design')
    expect(taskName('/root')).toBe('/root')
  })
})

describe('questions', () => {
  const codexInput = {
    questions: [
      {
        title: 'Which task should carry the most weight?',
        options: ['Understand a session', 'Find patterns', 'Build dashboards'],
      },
    ],
  }
  const claudeInput = {
    questions: [
      {
        question: 'What do you want me to switch off?',
        header: 'Toggle off',
        multiSelect: true,
        options: [
          { label: 'Failed MCP servers', description: 'Disable 3 servers.' },
          { label: 'Acme plugins', description: 'Disable the plugins.' },
        ],
      },
      {
        question: 'Keep the "old" links?',
        header: 'Links',
        multiSelect: false,
        options: [
          { label: 'Yes', description: '' },
          { label: 'No', description: '' },
        ],
      },
    ],
  }

  it('reads Codex string options and Claude Code option objects into one shape', () => {
    expect(parseQuestions(codexInput)[0]).toEqual({
      title: 'Which task should carry the most weight?',
      header: '',
      multi: false,
      options: [
        { label: 'Understand a session', description: '' },
        { label: 'Find patterns', description: '' },
        { label: 'Build dashboards', description: '' },
      ],
    })
    expect(parseQuestions(claudeInput)[0]).toMatchObject({
      header: 'Toggle off',
      multi: true,
      options: [
        { label: 'Failed MCP servers', description: 'Disable 3 servers.' },
        { label: 'Acme plugins', description: 'Disable the plugins.' },
      ],
    })
    expect(parseQuestions(null)).toEqual([])
  })

  it('reads a Codex answer message that repeats the question', () => {
    const answers = answersFromMessage(
      parseQuestions(codexInput),
      'Which task should carry the most weight?\nUnderstand a session',
    )
    expect(answers).toEqual([{ text: 'Understand a session', chosen: ['Understand a session'] }])
    expect(answersFromMessage(parseQuestions(codexInput), 'Something else')).toBeNull()
  })

  it('reads the answers of a Claude Code result, also with quotes in a question', () => {
    const result =
      'User has answered your questions: "What do you want me to switch off?"="Acme plugins, Failed MCP servers", "Keep the "old" links?"="Yes". You can now continue with the user\'s answers in mind.'
    expect(answersFromResult(parseQuestions(claudeInput), result)).toEqual([
      { text: 'Acme plugins, Failed MCP servers', chosen: ['Failed MCP servers', 'Acme plugins'] },
      { text: 'Yes', chosen: ['Yes'] },
    ])
  })

  it('reads a free text answer with no chosen option', () => {
    const result =
      'The user answered: "What do you want me to switch off?"="Only the hooks, please". You can now continue.'
    expect(answersFromResult(parseQuestions(claudeInput).slice(0, 1), result)).toEqual([
      { text: 'Only the hooks, please', chosen: [] },
    ])
  })

  it('pairs a Codex question call with the later user message that answers it', () => {
    const rows = [
      {
        n: 4,
        role: 'assistant',
        part_type: 'tool_call',
        tool_name: 'request_user_input_async',
        tool_input: JSON.stringify(codexInput),
        text: '',
      },
      { n: 5, role: 'tool', part_type: 'tool_result', tool_name: '', tool_input: '', text: '{"accepted":true}' },
      { n: 6, role: 'user', part_type: 'text', tool_name: '', tool_input: '', text: 'An unrelated prompt' },
      {
        n: 9,
        role: 'user',
        part_type: 'text',
        tool_name: '',
        tool_input: '',
        text: 'Which task should carry the most weight?\nFind patterns',
      },
    ]
    const pairs = pairQuestions(rows)
    expect(pairs.answerOf.get(4)).toEqual({ n: 9, answers: [{ text: 'Find patterns', chosen: ['Find patterns'] }] })
    expect(pairs.questionOf.get(9)).toBe(4)
    expect(pairs.questionOf.has(6)).toBe(false)
  })
})

describe('toolIdentity', () => {
  it('splits an MCP tool into its name and its server', () => {
    expect(toolIdentity('mcp__chrome-devtools__new_page')).toEqual({ name: 'new_page', source: 'chrome-devtools' })
    expect(toolIdentity('mcp__plugin_slack_slack__slack_send_message')).toEqual({
      name: 'slack_send_message',
      source: 'plugin_slack_slack',
    })
  })

  it('keeps a harness tool as recorded, with no source', () => {
    expect(toolIdentity('Bash')).toEqual({ name: 'Bash', source: '' })
    expect(toolIdentity('mcp__broken')).toEqual({ name: 'mcp__broken', source: '' })
  })
})

describe('prettyJson', () => {
  it('indents a TaskStop result', () => {
    expect(prettyJson('{"message":"Successfully stopped task: b5xycx2on","task_id":"b5xycx2on"}')).toBe(
      '{\n  "message": "Successfully stopped task: b5xycx2on",\n  "task_id": "b5xycx2on"\n}',
    )
  })

  it('returns null for text that is not one JSON value', () => {
    expect(prettyJson('{"a": 1} trailing')).toBeNull()
    expect(prettyJson('plain output')).toBeNull()
  })
})

describe('file languages', () => {
  it('maps file extensions to Shiki languages', () => {
    expect(langForPath('/a/b/run-trace.tsx')).toBe(CodeLang.Tsx)
    expect(langForPath('queries/search.sql')).toBe(CodeLang.Sql)
    expect(langForPath('config/app.yaml')).toBe(CodeLang.Yaml)
    expect(langForPath('Dockerfile')).toBe(CodeLang.Dockerfile)
    expect(langForPath('notes.txt')).toBeNull()
  })

  it('marks Markdown files for the Formatted view', () => {
    expect(isMarkdownPath('/specs/BRIEF.md')).toBe(true)
    expect(isMarkdownPath('docs/page.mdx')).toBe(true)
    expect(isMarkdownPath('src/app.ts')).toBe(false)
  })
})
