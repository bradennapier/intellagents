"""Check the parts of Codex T3 Code calls with a temporary table on a test ClickHouse server.

Set IDB_TEST_CLICKHOUSE_URL to the test server's HTTP URL, with a user that can create a temporary table.
Apply 001-schema.sql and 095-worktree-name.sql there first (./intellagents demo does).
"""
import json
import os
from pathlib import Path
import unittest
from urllib.parse import urlencode, urlsplit, urlunsplit
from urllib.request import Request, urlopen
from uuid import uuid4


ENDPOINT = os.environ.get('IDB_TEST_CLICKHOUSE_URL')
ROOT = Path(__file__).resolve().parents[1]
PR_LINK = 'https://github.com/acme-labs/storefront/pull/134'


def function_call(name, namespace, call_id):
    return {'type': 'response_item', 'payload': {'type': 'function_call', 'name': name, 'namespace': namespace, 'arguments': '{"title":"Invented"}',
                                                 'call_id': call_id}}


def item(item_id, server, tool, content, status='completed', is_error=False):
    """A Codex item_completed event of an MCP tool call, as Codex writes it for a call from an exec script."""
    return {'type': 'event_msg', 'payload': {'type': 'item_completed', 'thread_id': 'thread-1', 'turn_id': 'turn-1', 'started_at_ms': 1795000000000,
                                             'completed_at_ms': 1795000000056, 'item': {
                                                 'type': 'McpToolCall', 'id': item_id, 'server': server, 'tool': tool,
                                                 'arguments': {'threadId': 'thread-2', 'limit': 5}, 'readOnlyHint': True, 'status': status,
                                                 'result': {'content': content, 'structuredContent': {}, 'isError': is_error}, 'duration': {'secs': 0, 'nanos': 56000000}}}}


def text(value):
    return {'type': 'text', 'text': value}


@unittest.skipUnless(ENDPOINT, 'IDB_TEST_CLICKHOUSE_URL is unset')
class CodexT3Parts(unittest.TestCase):
    def query(self, sql):
        endpoint = urlsplit(ENDPOINT or '')
        params = urlencode({'session_id': self.fixture, 'session_timeout': 10})
        url = urlunsplit(endpoint._replace(query='&'.join(filter(None, (endpoint.query, params)))))
        with urlopen(Request(url, data=sql.encode()), timeout=30) as response:
            return [json.loads(line) for line in response.read().splitlines()]

    def test_t3_code_calls_get_the_parts_of_a_claude_code_call(self):
        self.fixture = 'idb-codex-t3-test-' + uuid4().hex
        self.query('CREATE TEMPORARY TABLE raw_codex_fixtures AS idb.raw_lines ENGINE = Memory')
        records = [
            (0, function_call('delegate_task', 'mcp__t3_code_direct', 'call-direct')),
            (0, function_call('spawn_agent', 'collaboration', 'call-native')),
            (0, function_call('_fetch', 'mcp__codex_apps__notion', 'call-app')),
            (0, item('item-read', 't3-code', 't3_thread_read', [text('{"thread":{"id":"thread-2"}}')])),
            (0, item('item-direct', 't3-code-direct', 'delegate_task', [text('{"taskId":"task-1"}')])),
            (0, item('item-other', 'typescript', 'hover', [text('{}')])),
            (1, item('item-copied', 't3-code', 't3_thread_read', [text('{}')])),
            (0, item('item-failed', 't3-code', 't3_thread_send', [text('Thread not found.')], status='failed', is_error=True)),
            (0, item('item-flagged', 't3-code', 'pull_request_read', [text('{"_tag":"OrchestratorMcpFailure"}')], is_error=True)),
            (0, item('item-mixed', 't3-code', 'html_preview', [text('first'), {'type': 'image', 'data': 'aGk=', 'mimeType': 'image/png'}, text('second')])),
            (0, item('item-pr', 't3-code', 'pull_request_read', [text(json.dumps({'url': PR_LINK, 'state': 'open'}))])),
        ]
        rows = [dict(ts='2026-11-18 12:00:00.000', host='fixture', harness='codex', profile='.codex', file_key='/fx/codex/rollout.jsonl',
                     offset=offset, session_id='codex-session', copied=copied, line=json.dumps(record))
                for offset, (copied, record) in enumerate(records)]
        self.query('INSERT INTO raw_codex_fixtures FORMAT JSONEachRow\n' + '\n'.join(json.dumps(row) for row in rows))

        body = (ROOT / 'stack/sql/mv/parts.sql').read_text().replace('__SRC__', 'raw_codex_fixtures')
        parts = self.query(f'SELECT * FROM ({body}) ORDER BY offset, part_index FORMAT JSONEachRow')
        calls = {p['tool_call_id']: p for p in parts if p['part_type'] == 'tool_call'}
        results = {p['tool_call_id']: p for p in parts if p['part_type'] == 'tool_result'}

        self.assertEqual(calls['call-direct']['tool_name'], 'mcp__t3-code__delegate_task')
        self.assertEqual(calls['call-native']['tool_name'], 'spawn_agent')
        self.assertEqual(calls['call-app']['tool_name'], '_fetch')

        read = [p for p in parts if p['tool_call_id'] == 'item-read']
        self.assertEqual([(p['part_index'], p['role'], p['part_type'], p['tool_name']) for p in read],
                         [(0, 'assistant', 'tool_call', 'mcp__t3-code__t3_thread_read'), (1, 'tool', 'tool_result', '')])
        self.assertEqual(json.loads(read[0]['tool_input']), {'threadId': 'thread-2', 'limit': 5})
        self.assertEqual((read[1]['text'], read[1]['is_error']), ('{"thread":{"id":"thread-2"}}', 0))
        self.assertEqual({p['ts'] for p in read}, {'2026-11-18 12:00:00.000'})

        # The duplicate item of a direct call, another server and a copied line give no part.
        for skipped in ('item-direct', 'item-other', 'item-copied'):
            self.assertNotIn(skipped, calls)
            self.assertNotIn(skipped, results)

        self.assertEqual(results['item-failed']['is_error'], 1)
        self.assertEqual(results['item-flagged']['is_error'], 1)
        # As for a Claude Code result: each content item gives its text (an image gives ''), joined with a newline.
        self.assertEqual(results['item-mixed']['text'], 'first\n\nsecond')
        self.assertEqual(results['item-pr']['pr_refs'], ['acme-labs/storefront#134'])


if __name__ == '__main__':
    unittest.main()
