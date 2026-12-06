"""The Claude Code and Codex rows of each materialized view body stay the same when a harness branch is added.

tests/fixtures/mv-golden/expected.json holds the rows of the bodies before the Antigravity branches (written by
`python3 tests/mv_sql.py --write-golden`). Needs IDB_TEST_CLICKHOUSE_URL: see tests/mv_sql.py.
"""
import json
import unittest

from mv_sql import BODIES, ENDPOINT, GOLDEN, Fixture, golden_rows


@unittest.skipUnless(ENDPOINT, 'IDB_TEST_CLICKHOUSE_URL is unset')
class MvGolden(unittest.TestCase):
    def test_claude_and_codex_rows_match_the_golden_file(self):
        expected = json.loads((GOLDEN / 'expected.json').read_text())
        fixture = Fixture(golden_rows())
        for name in BODIES:
            with self.subTest(body=name):
                self.assertEqual(fixture.run(name), expected[name])

    def test_the_golden_file_reaches_each_branch(self):
        expected = json.loads((GOLDEN / 'expected.json').read_text())
        kinds = {(row['harness'], row['part_type']) for row in expected['parts']}
        for kind in [('claude-code', t) for t in ('text', 'thinking', 'tool_call', 'tool_result', 'hook', 'event', 'note')] + \
                    [('codex', t) for t in ('text', 'thinking', 'tool_call', 'tool_result', 'note', 'other', 'image')]:
            self.assertIn(kind, kinds)
        self.assertEqual({row['kind'] for row in expected['links']}, {'subagent', 'workflow', 'workflow_agent'})
        self.assertEqual({row['harness'] for row in expected['usage']}, {'claude-code', 'codex'})


if __name__ == '__main__':
    unittest.main()
