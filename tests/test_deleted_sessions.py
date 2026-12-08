"""The collector skips the sessions that the owner deleted in the app (spec settings-onboarding M6). Run: python3 -m unittest discover -s tests"""
import argparse
import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import urllib.error

from test_idb import idb, line


class DeletedSessions(unittest.TestCase):
    """A sweep against a temporary HOME. The hub is a fake: post_rows keeps the rows, fetch_deleted gives the deleted list."""

    def setUp(self):
        self.home = Path(tempfile.mkdtemp())
        self.posted, self.deleted, self.reads = [], (set(), set()), 0

        def fetch(host, password):
            self.reads += 1
            if isinstance(self.deleted, Exception):
                raise self.deleted
            return self.deleted

        stubs = {'HOME': self.home, 'CONFIG': self.home / '.config/intellagents', 'STATE': self.home / '.local/state/intellagents',
                 'post_rows': lambda payload, password: self.posted.extend(json.loads(raw) for raw in payload.decode().splitlines()),
                 'fetch_deleted': fetch, 'fetch_rules': lambda host, password: None, 'post_discovery': lambda *args: None, 'send_check': lambda url: (True, ''), 'idle_priority': lambda: None,
                 'ship_hooks': lambda *args: (0, 0), 'antigravity_metadata': lambda: [], 't3_metadata': lambda path: [], 't3_links': lambda path: []}
        for name, value in stubs.items():
            patcher = patch.object(idb, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        idb.CONFIG.mkdir(parents=True)
        (idb.CONFIG / 'client.json').write_text(json.dumps({'host': 'box', 'db_url': 'http://127.0.0.1:8123'}))
        (idb.CONFIG / 'ingest.env').write_text('IDB_INGEST_PASSWORD=pw\n')
        self.folder = self.home / '.claude/projects/p'
        self.files = {}
        for session in ('gone', 'keep', 'other'):
            self.write(f'{session}.jsonl', [{'type': 'user', 'sessionId': session, 'message': {'role': 'user', 'content': f'{session} 1'}}])
        self.write('gone/subagents/agent-a1.jsonl', [{'type': 'user', 'sessionId': 'gone', 'agentId': 'a1', 'message': {'role': 'user', 'content': 'x'}}])

    def write(self, name, objs):
        path = self.folder / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b''.join(line(obj) for obj in objs))
        self.files[name] = path
        return path

    def sweep(self, **options):
        with contextlib.redirect_stdout(io.StringIO()):
            idb.sweep(**options)
        result = json.loads((idb.STATE / 'last_sweep.json').read_text())
        sessions = sorted({row['session_id'] for row in self.posted})
        self.posted.clear()
        return sessions, result

    def test_the_sweep_the_full_history_pass_and_resend_skip_a_deleted_session(self):
        self.deleted = ({'gone'}, {str(self.files['other.jsonl'])})
        self.assertEqual(self.sweep(max_age_days=0)[0], ['keep'])
        self.assertTrue((idb.STATE / 'history_done').exists())
        state = idb.State(idb.STATE / 'offsets.sqlite3')
        self.assertEqual(state.get(str(self.files['gone.jsonl']))[0], self.files['gone.jsonl'].stat().st_size)
        self.assertEqual(state.get(str(self.files['other.jsonl']))[0], 0)
        with open(self.files['gone.jsonl'], 'ab') as handle:
            handle.write(line({'type': 'user', 'sessionId': 'gone', 'message': {'role': 'user', 'content': 'new line after the delete'}}))
        self.assertEqual(self.sweep()[0], [])
        with contextlib.redirect_stdout(io.StringIO()):
            idb.resend(argparse.Namespace(all=True, path_contains=None))
        self.assertEqual(self.sweep()[0], ['keep'])

    def test_a_failed_read_sends_nothing_and_a_server_without_the_view_sends_all(self):
        self.deleted = urllib.error.URLError('hub down')
        sessions, result = self.sweep(max_age_days=0)
        self.assertEqual((sessions, result['metadata'], result['media']), ([], 0, 0))
        self.assertTrue(result['deleted_error'].startswith('deleted list: URLError'))
        self.assertFalse((idb.STATE / 'history_done').exists())
        self.deleted = None
        self.assertEqual(self.sweep(max_age_days=0)[0], ['a1', 'gone', 'keep', 'other'])

    def test_the_list_is_read_again_before_a_file_when_it_is_older_than_60_seconds(self):
        now = [0.0]
        deleted = idb.DeletedList('box', 'pw', clock=lambda: now[0])
        self.assertEqual(self.reads, 1)
        now[0] = 59
        self.assertTrue(deleted.refresh())
        self.assertEqual(self.reads, 1)
        self.deleted = ({'late'}, set())
        now[0] = 61
        self.assertTrue(deleted.refresh())
        self.assertEqual((self.reads, deleted.sessions), (2, {'late'}))
        self.deleted = urllib.error.URLError('hub down')
        now[0] = 200
        self.assertFalse(deleted.refresh())

    def test_ship_metadata_skips_meta_and_link_records_of_a_deleted_session(self):
        meta = [idb.metadata_record({'title': title}, 't3-code', session) for session, title in (('gone', 'Gone'), ('keep', 'Keep'))]
        links = [{'child_id': child, 'parent_id': parent, 'kind': 'subagent', 'source': 't3-code', 'spawn_ref': '', 'ts': '', 'detail': {}}
                 for child, parent in (('a1', 'gone'), ('gone', 'root'), ('k1', 'keep'))]
        state = idb.State(idb.STATE / 'offsets.sqlite3')
        deleted = idb.DeletedList('box', 'pw')
        deleted.sessions = {'gone'}
        with patch.object(idb, 't3_metadata', lambda path: iter(meta)), patch.object(idb, 't3_links', lambda path: iter(links)):
            self.assertEqual(idb.ship_metadata(state, 'box', 'pw', deleted=deleted), 2)
        self.assertEqual(sorted(row['session_id'] for row in self.posted), ['k1', 'keep'])

    def test_ship_media_gives_up_the_queued_media_of_a_deleted_session(self):
        state = idb.State(idb.STATE / 'offsets.sqlite3')
        for session in ('gone', 'keep'):
            idb.queue_media(state, {'source': idb.MediaSource.IMAGE_PATH, 'key': f'/missing/{session}.png', 'session_id': session, 'file_key': 'f'})
        sent = []
        deleted = idb.DeletedList('box', 'pw')
        deleted.sessions = {'gone'}
        self.assertEqual(idb.ship_media(state, 'box', 'pw', post=lambda table, columns, rows, password: sent.extend(rows), deleted=deleted), (1, None))
        self.assertEqual([row['session_id'] for row in sent], ['keep'])
        outcome = dict(state.db.execute("SELECT json_extract(record, '$.session_id'), sent FROM media"))
        self.assertEqual(outcome, {'gone': idb.MediaQueue.GIVEN_UP, 'keep': idb.MediaQueue.SENT})

    def test_reconcile_does_not_report_the_files_of_a_deleted_session(self):
        self.assertEqual(self.sweep(max_age_days=0)[0], ['a1', 'gone', 'keep', 'other'])
        deleted = idb.DeletedList('box', 'pw')
        deleted.sessions = {'gone'}
        with patch.object(idb, 'fetch_progress', lambda host, password: {}):
            result = idb.reconcile_check('box', 'pw', 0, deleted=deleted)
        self.assertEqual(sorted(Path(key).stem for key, _ in result[idb.MISSING]), ['keep', 'other'])
        self.assertEqual(sorted(Path(key).stem for key, _ in result[idb.OK]), ['agent-a1', 'gone'])


if __name__ == '__main__':
    unittest.main()
