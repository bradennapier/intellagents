"""The view rows of Pi sessions: bin/idb ships the invented session and fork of tests/pi_fixture.py, and the stack/sql/mv bodies run on
the shipped rows. Needs IDB_TEST_CLICKHOUSE_URL: see tests/mv_sql.py."""
import json
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

from agy_fixture import load_idb
from mv_sql import ENDPOINT, Fixture
from pi_fixture import FORK, MAIN, file_usage, make_home

idb = load_idb()


def shipped_rows():
    tmp = Path(tempfile.mkdtemp())
    try:
        home, main, fork = make_home(tmp)
        rows = []
        post = lambda payload, password: rows.extend(json.loads(line) for line in payload.decode().splitlines())
        with patch.object(idb, 'HOME', home):
            state = idb.State(tmp / 'state.sqlite3')
            for path in (main, fork):
                idb.ship_file(idb.PI, idb.PI_PROFILE, path, str(path), state, 'box', 'pw', post=post)
            state.db.close()
        def link(offset, child, parent):
            return {'host': 'box', 'harness': 'link', 'profile': 't3-code', 'file_key': '/t3/statev2.sqlite#link', 'offset': offset,
                    'ts': '2026-12-01 11:00:00.000', 'session_id': '', 'line': json.dumps({
                        'child_id': child, 'parent_id': parent, 'kind': 'delegated', 'source': 't3-code', 'spawn_ref': f'node:{offset}', 'detail': {}})}

        # Link records of a collector before the Pi harness: T3 Code's file path of a Pi session as the child or the parent id.
        rows += [link(1, str(fork), 'claude-main'), link(2, 'codex-kid', str(main)),
                 link(3, '0b1c2d3e-0000-4000-8000-000000000001', '0b1c2d3e-0000-4000-8000-000000000002')]
        # A cut Pi line (no part), and an extension message entry with an image.
        pi = {'host': 'box', 'harness': 'pi', 'profile': '.pi', 'ts': '2026-12-01 12:00:00.000', 'copied': 0, 'usage_line': 0}
        rows.append({**pi, 'file_key': '/p/cut.jsonl', 'offset': 0, 'session_id': 'pi-cut', 'truncated': 1,
                     'line': '{"type":"message","id":"c1","message":{"role":"user","content":"abc'})
        rows.append({**pi, 'file_key': '/p/ext.jsonl', 'offset': 0, 'session_id': 'pi-ext', 'line': json.dumps({
            'type': 'custom_message', 'id': 'x1', 'customType': 'shot', 'display': True,
            'content': [{'type': 'text', 'text': 'A screenshot.'}, {'type': 'image', 'data': 'iVBORw0KGgo=', 'mimeType': 'image/png'}]},
            separators=(',', ':'))})
        # A fork of a session file with another name (pi --session /work/notes.jsonl): no link, because the name holds no id.
        rows.append({**pi, 'file_key': '/p/notes-fork.jsonl', 'offset': 0, 'session_id': 'pi-notes-fork', 'cwd': '/work', 'line': json.dumps({
            'type': 'session', 'version': 3, 'id': 'pi-notes-fork', 'timestamp': '2026-12-01T12:00:00.000Z', 'cwd': '/work',
            'parentSession': '/work/notes.jsonl'}, separators=(',', ':'))})
        return rows, file_usage(main), file_usage(fork)
    finally:
        shutil.rmtree(tmp, True)


@unittest.skipUnless(ENDPOINT, 'IDB_TEST_CLICKHOUSE_URL is unset')
class PiViews(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        rows, cls.main_usage, cls.fork_usage = shipped_rows()
        cls.fixture = Fixture(rows)

    def parts(self, session):
        rows = [row for row in self.fixture.run('parts') if row['session_id'] == session]
        return sorted(rows, key=lambda row: (int(row['offset']), row['part_index']))

    def test_main_parts(self):
        shape = [(row['role'], row['part_type'], row['tool_name'], row['tool_input'] if row['part_type'] == 'note' else '')
                 for row in self.parts(MAIN)]
        self.assertEqual(shape, [
            ('system', 'note', '', 'system_prompt'),
            ('user', 'text', '', ''), ('user', 'image', '', ''),
            ('assistant', 'thinking', '', ''), ('assistant', 'thinking', '', ''), ('assistant', 'tool_call', 'bash', ''),
            ('tool', 'tool_result', '', ''),
            ('assistant', 'text', '', ''),
            ('system', 'note', '', 'bash_execution'),
            ('system', 'note', '', 'custom:todo'),
            ('system', 'note', '', 'compacted'),
            ('system', 'note', '', 'error'),
            ('system', 'note', '', 'branch_summary'),
            ('system', 'note', '', 'custom:reminder'),
            ('system', 'note', '', 'custom:old-hook'),
            ('system', 'note', '', 'branch_summary'),
            ('system', 'note', '', 'compacted'),
            ('tool', 'tool_result', '', ''),
            ('system', 'other', '', ''),
        ])

    def test_part_details(self):
        parts = self.parts(MAIN)
        self.assertEqual(parts[0]['text'], '## preamble\n\nYou are a coding agent.\n\n## old (removed)\n\nTools added: read, bash')
        thinking = [row for row in parts if row['part_type'] == 'thinking']
        self.assertEqual([(row['text'], row['thinking_encrypted'], int(row['encrypted_bytes'])) for row in thinking],
                         [('I list them.', 0, 0), ('', 1, 8)])
        call, result = parts[5], parts[6]
        self.assertEqual((call['tool_call_id'], json.loads(call['tool_input'])), ('call-1', {'command': 'ls'}))
        self.assertEqual((result['tool_call_id'], result['text'], result['is_error']), ('call-1', 'a.txt\nb.txt', 0))
        self.assertEqual((parts[8]['text'], parts[8]['is_error']), ('$ git status\nclean', 1))
        self.assertEqual((parts[11]['text'], parts[11]['is_error']), ('Provider returned 429', 1))
        self.assertEqual([row['text'] for row in parts[12:17]],
                         ['The user left a branch.', 'Check the tests.', 'An old hook message.', 'Summary of a branch.', 'Summary of a compaction.'])
        self.assertEqual((parts[17]['tool_call_id'], parts[17]['text']), ('call-2', 'Read image a.png'))
        self.assertEqual(parts[18]['tool_input'], 'future_entry')

    def test_media_of_a_prompt_image_and_a_tool_result_image(self):
        media = sorted((row['session_id'], int(row['offset']) > 0, row['part_index'], row['item_index'], row['role'], row['mime'], row['tool_call_id'])
                       for row in self.fixture.run('media') if row['harness'] == 'pi')
        self.assertEqual(media, sorted([(MAIN, True, 0, 0, 'tool', 'image/png', 'call-2'), (MAIN, True, 1, 0, 'user', 'image/png', ''),
                                        ('pi-ext', False, 0, 0, 'system', 'image/png', '')]))  # no row for the copied image of the fork

    def test_a_fork_of_a_file_with_another_name_gives_no_link(self):
        self.assertEqual([row for row in self.fixture.run('links') if row['child_id'] == 'pi-notes-fork' or row['parent_id'] == ''], [])

    def test_a_cut_pi_line_gives_no_part(self):
        self.assertEqual(self.parts('pi-cut'), [])

    def test_an_extension_message_entry_is_one_note(self):
        self.assertEqual([(row['part_index'], row['tool_input'], row['text']) for row in self.parts('pi-ext')], [(0, 'custom:shot', 'A screenshot.')])

    def test_fork_parts_leave_out_the_copies(self):
        shape = [(row['role'], row['part_type'], row['text']) for row in self.parts(FORK)]
        self.assertEqual(shape, [('user', 'text', 'And the hidden files?'), ('assistant', 'text', 'None.')])

    def test_usage_equals_the_file_totals(self):
        names = {'input': 'input_tokens', 'output': 'output_tokens', 'cacheRead': 'cache_read_tokens', 'cacheWrite': 'cache_write_tokens',
                 'reasoning': 'reasoning_tokens'}
        rows = self.fixture.run('usage')
        for session, expected in ((MAIN, self.main_usage), (FORK, self.fork_usage)):
            mine = [row for row in rows if row['session_id'] == session]
            self.assertEqual({key: sum(int(row[column]) for row in mine) for key, column in names.items()}, expected)
        # The compaction takes the model of the last answer. The failed request names only the alias (no responseModel).
        self.assertEqual(sorted((row['session_id'], row['model'], row['request_id']) for row in rows), sorted([
            (MAIN, 'x-ai/grok-4.7', 'gen-1'), (MAIN, 'x-ai/grok-4.7', 'gen-2'), (MAIN, 'z-ai/glm-5.4', ''), (MAIN, 'x-ai/grok-4.7', ''),
            (MAIN, '~x-ai/grok-latest', ''), (MAIN, '~x-ai/grok-latest', ''), (FORK, 'claude-sonnet-5-5', 'msg-1')]))

    def test_fork_link_and_agents(self):
        links = [row for row in self.fixture.run('links') if row['child_id'] == FORK]
        self.assertEqual(sorted((row['parent_id'], row['root_id'], row['kind'], row['source']) for row in links),
                         [('claude-main', FORK, 'delegated', 't3-code'), (MAIN, FORK, 'continuation', 'pi')])
        all_links = self.fixture.run('links')
        self.assertEqual([row for row in all_links if row['child_id'].endswith('.jsonl') or row['parent_id'].endswith('.jsonl')], [])
        self.assertIn(('codex-kid', MAIN), {(row['child_id'], row['parent_id']) for row in all_links})
        self.assertIn(('0b1c2d3e-0000-4000-8000-000000000001', '0b1c2d3e-0000-4000-8000-000000000002'),
                      {(row['child_id'], row['parent_id']) for row in all_links})
        agents = {(row['session_id'], row['harness'], row['root_session_id'], row['cwd']) for row in self.fixture.run('agents')
                  if row['session_id'] in (MAIN, FORK)}
        self.assertEqual(agents, {(MAIN, 'pi', MAIN, '/work/demo'), (FORK, 'pi', FORK, '/work/demo')})


if __name__ == '__main__':
    unittest.main()
