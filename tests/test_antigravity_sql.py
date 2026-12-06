"""The view rows of an Antigravity session: bin/idb ships the invented acceptance pair of tests/fixtures/antigravity, and the
stack/sql/mv bodies run on the shipped rows. Needs IDB_TEST_CLICKHOUSE_URL: see tests/mv_sql.py."""
import json
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

from agy_fixture import CHILD, PARENT, load_idb, make_home, transcript
from mv_sql import ENDPOINT, Fixture

idb = load_idb()


def shipped_rows():
    tmp = Path(tempfile.mkdtemp())
    try:
        home = make_home(tmp)
        rows = []
        post = lambda payload, password: rows.extend(json.loads(line) for line in payload.decode().splitlines())
        with patch.object(idb, 'HOME', home):
            state = idb.State(tmp / 'state.sqlite3')
            for conversation in (PARENT, CHILD):
                path = transcript(home, conversation)
                idb.ship_file(idb.ANTIGRAVITY, 'antigravity-cli', path, str(path), state, 'box', 'pw', post=post)
            state.db.close()
        return rows
    finally:
        shutil.rmtree(tmp, True)


@unittest.skipUnless(ENDPOINT, 'IDB_TEST_CLICKHOUSE_URL is unset')
class AntigravityViews(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fixture = Fixture(shipped_rows())

    def parts(self, session):
        return [row for row in self.fixture.run('parts') if row['session_id'] == session]

    def test_parent_parts(self):
        parts = sorted(self.parts(PARENT), key=lambda row: (int(row['offset']), row['part_index']))
        shape = [(row['role'], row['part_type'], row['tool_name']) for row in parts]
        self.assertEqual(shape, [
            ('user', 'text', ''),
            ('assistant', 'thinking', ''), ('assistant', 'tool_call', 'invoke_subagent'),
            ('tool', 'tool_result', ''),
            ('assistant', 'text', ''),
            ('system', 'note', ''),
            ('assistant', 'tool_call', 'read_file'), ('assistant', 'tool_call', 'run_command'), ('assistant', 'tool_call', 'mcp_linear_linear_list_issues'),
            ('tool', 'tool_result', ''), ('tool', 'tool_result', ''), ('tool', 'tool_result', ''),
            ('assistant', 'thinking', ''), ('assistant', 'text', ''),
            ('system', 'other', ''),
        ])
        self.assertEqual(parts[0]['text'], 'Draw a lighthouse at dusk.')
        self.assertEqual(parts[5]['tool_input'], 'system_message')
        self.assertEqual(parts[5]['text'], 'Subagent image-generator finished: the image is lighthouse.jpg.')
        self.assertEqual(parts[-1]['tool_input'], 'CHECKPOINT')
        self.assertEqual(parts[-1]['text'], 'A step type that this collector does not know.')

    def test_each_call_pairs_with_its_result(self):
        parts = self.parts(PARENT) + self.parts(CHILD)
        calls = {row['tool_call_id']: row['tool_name'] for row in parts if row['part_type'] == 'tool_call'}
        results = {row['tool_call_id']: row for row in parts if row['part_type'] == 'tool_result'}
        self.assertEqual(set(calls), set(results))
        self.assertEqual(calls[f'{PARENT}:2'], 'invoke_subagent')
        self.assertEqual(calls[f'{PARENT}:7'], 'run_command')
        self.assertEqual((results[f'{PARENT}:7']['is_error'], results[f'{PARENT}:7']['text']), (1, 'Command exited with code 1.'))
        self.assertEqual(sum(row['is_error'] for row in results.values()), 1)
        self.assertEqual(calls[f'{CHILD}:2'], 'generate_image')

    def test_usage_rows(self):
        usage = sorted((row for row in self.fixture.run('usage')), key=lambda row: (row['session_id'], int(row['offset'])))
        parent = [(int(r['input_tokens']), int(r['cache_read_tokens']), int(r['output_tokens'])) for r in usage if r['session_id'] == PARENT]
        self.assertEqual(parent, [(27000, 0, 600), (2900, 25000, 30), (2300, 26000, 240), (2500, 27000, 900)])
        self.assertEqual({r['model'] for r in usage if r['session_id'] == CHILD}, {'gemini-4-hydrogen-tiered-high'})
        self.assertEqual(len({r['request_uid'] for r in usage}), len(usage))
        self.assertEqual({(int(r['cache_write_tokens']), int(r['reasoning_tokens']), r['request_id']) for r in usage}, {(0, 0, '')})

    def test_agents_and_the_subagent_link(self):
        agents = {row['session_id']: row for row in self.fixture.run('agents')}
        self.assertEqual((agents[CHILD]['parent_session_id'], agents[CHILD]['root_session_id'], agents[CHILD]['agent_type']),
                         (PARENT, PARENT, 'image-generator'))
        self.assertEqual(agents[PARENT]['root_session_id'], PARENT)
        links = self.fixture.run('links')
        self.assertEqual([(r['child_id'], r['parent_id'], r['root_id'], r['kind'], r['source'], r['spawn_ref']) for r in links],
                         [(CHILD, PARENT, PARENT, 'subagent', idb.ANTIGRAVITY, f'{PARENT}:2')])


if __name__ == '__main__':
    unittest.main()
