"""An invented Pi home for the Pi tests: one session and one /fork of it, in the line shapes of Pi 1.8.0 (session format version 3).

- MAIN runs ~x-ai/grok-latest on OpenRouter. Its lines hold each entry type and message role of the Pi format that bin/idb and
  stack/sql/mv read, and one type that they do not know (future_entry).
- FORK is a /fork of MAIN: its header names the MAIN file, then copies of the MAIN lines keep their own (older) times, then one new
  user and assistant exchange follows.
- No line comes from a real session.
"""
import json
from pathlib import Path

MAIN = 'pppp1111-0000-4000-8000-000000000001'
FORK = 'pppp1111-0000-4000-8000-000000000002'
CWD = '/work/demo'
FOLDER = '--work-demo--'
MAIN_NAME = f'2026-12-01T10-00-00-000Z_{MAIN}.jsonl'
FORK_NAME = f'2026-12-01T11-00-00-000Z_{FORK}.jsonl'
IMAGE = 'iVBORw0KGgo='  # the first 8 bytes of a PNG file, in base64


def dump(line):
    """One line in Pi's own form: JSON.stringify writes no spaces. stack/sql/mv/media.sql finds image lines by that text."""
    return json.dumps(line, separators=(',', ':')) + '\n'


def usage(input_tokens, output, cache_read=0, cache_write=0, reasoning=0):
    total = input_tokens + output + cache_read + cache_write
    return {'input': input_tokens, 'output': output, 'cacheRead': cache_read, 'cacheWrite': cache_write, 'reasoning': reasoning,
            'totalTokens': total, 'cost': {'input': 0.001, 'output': 0.002, 'cacheRead': 0, 'cacheWrite': 0, 'total': 0.003}}


def entry(entry_type, entry_id, parent, time, **fields):
    return {'type': entry_type, 'id': entry_id, 'parentId': parent, 'timestamp': f'2026-12-01T{time}Z', **fields}


def message(entry_id, parent, time, **fields):
    return entry('message', entry_id, parent, time, message=fields)


def main_lines():
    return [
        {'type': 'session', 'version': 3, 'id': MAIN, 'timestamp': '2026-12-01T10:00:00.000Z', 'cwd': CWD},
        entry('model_change', 'a0000001', None, '10:00:00.100', provider='openrouter', modelId='moonshotai/kimi-k2.7-code'),
        entry('thinking_level_change', 'a0000002', 'a0000001', '10:00:00.200', thinkingLevel='high'),
        entry('model_change', 'a0000003', 'a0000002', '10:00:00.300', provider='openrouter', modelId='~x-ai/grok-latest'),
        message('a0000004', 'a0000003', '10:00:01.000', role='system', content='', timestamp=1,
                sections={'preamble': 'You are a coding agent.', 'old': None}, toolsAdded=[{'name': 'read'}, {'name': 'bash'}]),
        message('a0000005', 'a0000004', '10:00:02.000', role='user', timestamp=2,
                content=[{'type': 'text', 'text': 'List the files.'}, {'type': 'image', 'data': IMAGE, 'mimeType': 'image/png'}]),
        message('a0000006', 'a0000005', '10:00:03.000', role='assistant', api='openai-completions', provider='openrouter',
                model='~x-ai/grok-latest', responseModel='x-ai/grok-4.7', responseId='gen-1', stopReason='toolUse', timestamp=3,
                content=[{'type': 'thinking', 'thinking': 'I list them.', 'thinkingSignature': 'opaque'},
                         {'type': 'thinking', 'thinking': '', 'thinkingSignature': 'c2VjcmV0', 'redacted': True},
                         {'type': 'toolCall', 'id': 'call-1', 'name': 'bash', 'arguments': {'command': 'ls'}}],
                usage=usage(1000, 50, cache_read=200, reasoning=20)),
        message('a0000007', 'a0000006', '10:00:04.000', role='toolResult', toolCallId='call-1', toolName='bash', isError=False, timestamp=4,
                content=[{'type': 'text', 'text': 'a.txt'}, {'type': 'text', 'text': 'b.txt'}]),
        message('a0000008', 'a0000007', '10:00:05.000', role='assistant', api='openai-completions', provider='openrouter',
                model='~x-ai/grok-latest', responseModel='x-ai/grok-4.7', responseId='gen-2', stopReason='stop', timestamp=5,
                content=[{'type': 'text', 'text': 'Two files.'}], usage=usage(30, 10, cache_read=1200)),
        entry('usage', 'a0000009', 'a0000008', '10:00:06.000', kind='cache_warm', provider='openrouter', model='z-ai/glm-5.4',
              usage=usage(0, 0, cache_read=500)),
        message('a0000010', 'a0000008', '10:00:07.000', role='bashExecution', command='git status', output='clean', exitCode=1,
                cancelled=False, truncated=False, timestamp=7),
        entry('custom_message', 'a0000011', 'a0000010', '10:00:08.000', customType='todo', content='Remember the tests.', display=True),
        entry('compaction', 'a0000012', 'a0000011', '10:00:09.000', summary='The user listed files.', firstKeptEntryId='a0000008',
              tokensBefore=2000, usage=usage(400, 60)),
        message('a0000013', 'a0000012', '10:00:10.000', role='assistant', api='openai-completions', provider='openrouter',
                model='~x-ai/grok-latest', stopReason='error', errorMessage='Provider returned 429', content=[], timestamp=10,
                usage=usage(0, 0)),
        entry('session_info', 'a0000014', 'a0000013', '10:00:11.000', name='List files'),
        entry('label', 'a0000015', 'a0000014', '10:00:12.000', targetId='a0000008', label='done'),
        entry('branch_summary', 'a0000020', 'a0000015', '10:00:12.100', summary='The user left a branch.', fromId='a0000008',
              usage=usage(300, 40)),
        entry('custom', 'a0000021', 'a0000020', '10:00:12.200', customType='todo-state', data={'open': 1}),
        entry('context_edit', 'a0000022', 'a0000021', '10:00:12.300', edits=[]),
        message('a0000023', 'a0000022', '10:00:12.400', role='custom', customType='reminder', content='Check the tests.', display=True,
                timestamp=13),
        message('a0000024', 'a0000023', '10:00:12.500', role='hookMessage', customType='old-hook', content='An old hook message.',
                display=True, timestamp=14),
        message('a0000025', 'a0000024', '10:00:12.600', role='branchSummary', summary='Summary of a branch.', fromId='a0000008',
                timestamp=15),
        message('a0000026', 'a0000025', '10:00:12.700', role='compactionSummary', summary='Summary of a compaction.',
                tokensBefore=10, timestamp=16),
        message('a0000027', 'a0000026', '10:00:12.800', role='toolResult', toolCallId='call-2', toolName='read', isError=False,
                timestamp=17, content=[{'type': 'text', 'text': 'Read image a.png'}, {'type': 'image', 'data': IMAGE, 'mimeType': 'image/png'}]),
        entry('future_entry', 'a0000016', 'a0000027', '10:00:13.000', note='a type that this collector does not know'),
    ]


def fork_lines(main_path):
    copies = [line for line in main_lines()[1:9]]
    return [
        {'type': 'session', 'version': 3, 'id': FORK, 'timestamp': '2026-12-01T11:00:00.000Z', 'cwd': CWD, 'parentSession': str(main_path)},
        *copies,
        message('b0000001', 'a0000008', '11:00:01.000', role='user', timestamp=11, content='And the hidden files?'),
        message('b0000002', 'b0000001', '11:00:02.000', role='assistant', api='anthropic-messages', provider='anthropic',
                model='claude-sonnet-5-5', responseId='msg-1', stopReason='stop', timestamp=12,
                content=[{'type': 'text', 'text': 'None.'}], usage=usage(5, 3, cache_write=900)),
    ]


def make_home(tmp):
    """Write the MAIN and FORK files below tmp/home and return (home, main path, fork path)."""
    folder = Path(tmp) / 'home/.pi/agent/sessions' / FOLDER
    folder.mkdir(parents=True)
    main_path, fork_path = folder / MAIN_NAME, folder / FORK_NAME
    main_path.write_text(''.join(dump(line) for line in main_lines()))
    fork_path.write_text(''.join(dump(line) for line in fork_lines(main_path)))
    return Path(tmp) / 'home', main_path, fork_path


def file_usage(path):
    """The token sums of one fixture file that the usage view must give: the usage of each assistant message, usage entry,
    compaction and branch summary, which Pi counts in its session totals (Pi docs/session-format.md). Pi also counts the usage of a
    tool result in its full-session statistics, but the collector leaves it out, because it names no model. A copied fork line
    counts in its source file only."""
    sums = {'input': 0, 'output': 0, 'cacheRead': 0, 'cacheWrite': 0, 'reasoning': 0}
    lines = [json.loads(line) for line in Path(path).read_text().splitlines()]
    fork_time = lines[0]['timestamp'] if lines[0].get('parentSession') else ''
    for line in lines[1:]:
        if fork_time and line['timestamp'] < fork_time:
            continue
        found = line.get('usage') if line['type'] in ('usage', 'compaction', 'branch_summary') else (line.get('message') or {}).get('usage') \
            if (line.get('message') or {}).get('role') == 'assistant' else None
        for key in sums:
            sums[key] += (found or {}).get(key, 0)
    return sums
