"""Discovery and the ingest choice of the collector (spec settings-onboarding M4). Run: python3 -m unittest discover -s tests

Each test sweeps a temporary HOME with invented sessions. The hub is a fake: it keeps the rows of each table, and it answers the
rules read like idb.ingest_rules from the discovery rows that it got, so a new folder gets its rule in the same sweep.
"""
import contextlib
import io
import json
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch
import urllib.error

from test_idb import idb, line

STORE, WEATHER = '/home/alex/projects/storefront', '/home/alex/projects/weather-cli'
"""The 2 invented project folders. They do not exist, so the collector finds no repository."""


class Discovery(unittest.TestCase):
    def setUp(self):
        self.home = Path(tempfile.mkdtemp())
        self.raw, self.tables, self.on, self.default = [], {}, set(), 'off'
        self.rules_failure, self.deleted = None, (set(), set())

        def post_discovery(table, columns, rows, password):
            self.tables.setdefault(table, []).extend(rows)

        def fetch_rules(host, password):
            if self.rules_failure is not None:
                if self.rules_failure == 'missing':
                    return None
                raise self.rules_failure
            folders = {row['cwd'] for row in self.tables.get('discovered', []) if row['host'] == host}
            return {cwd: 'on' if cwd in self.on else self.default for cwd in folders}

        stubs = {'HOME': self.home, 'CONFIG': self.home / '.config/intellagents', 'STATE': self.home / '.local/state/intellagents',
                 'CLAUDE_SETTINGS': self.home / '.claude/settings.json', 'CODEX_CONFIG': self.home / '.codex/config.toml',
                 'post_rows': lambda payload, password: self.raw.extend(json.loads(raw) for raw in payload.decode().splitlines()),
                 'post_discovery': post_discovery, 'fetch_rules': fetch_rules, 'fetch_deleted': lambda host, password: self.deleted,
                 'send_check': lambda url: (True, ''), 'idle_priority': lambda: None, 'antigravity_metadata': lambda: [],
                 't3_metadata': lambda path: [], 't3_links': lambda path: []}
        for name, value in stubs.items():
            patcher = patch.object(idb, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        idb._repo_cache.clear()
        idb.CONFIG.mkdir(parents=True)
        (idb.CONFIG / 'client.json').write_text(json.dumps({'host': 'laptop', 'db_url': 'http://127.0.0.1:8123'}))
        (idb.CONFIG / 'ingest.env').write_text('IDB_INGEST_PASSWORD=pw\n')
        self.store = self.claude('-home-alex-projects-storefront', 's1', STORE)
        self.weather = self.claude('-home-alex-projects-weather-cli', 'w1', WEATHER)
        self.codex = self.home / '.codex/sessions/2026/01/02/rollout-2026-01-02T10-00-00-c1.jsonl'
        self.codex.parent.mkdir(parents=True)
        self.codex.write_bytes(line({'type': 'session_meta', 'timestamp': '2026-01-02T10:00:00Z', 'payload': {'id': 'c1', 'cwd': STORE}})
                               + line({'type': 'event_msg', 'timestamp': '2026-01-02T10:00:01Z', 'payload': {'type': 'user_message'}}))

    def claude(self, folder, session, cwd, age_days=0):
        path = self.home / '.claude/projects' / folder / f'{session}.jsonl'
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b''.join(line({'type': 'user', 'sessionId': session, 'cwd': cwd, 'timestamp': '2026-01-01T00:00:0%dZ' % i,
                                        'message': {'role': 'user', 'content': f'{session} prompt {i}'}}) for i in range(2)))
        if age_days:
            old = time.time() - age_days * 86400
            os.utime(path, (old, old))
        return path

    def sweep(self, **options):
        with contextlib.redirect_stdout(io.StringIO()):
            idb.sweep(**options)
        result = json.loads((idb.STATE / 'last_sweep.json').read_text())
        sessions = sorted({row['session_id'] for row in self.raw if row['harness'] not in ('meta', 'link')})
        self.raw.clear()
        return sessions, result

    def offset(self, path):
        return idb.State(idb.STATE / 'offsets.sqlite3').get(str(path))[0]

    def folders(self):
        """{(harness, cwd): (files, bytes)} of the newest discovery row of each key."""
        return {(row['harness'], row['cwd']): (row['files'], row['bytes']) for row in self.tables.get('discovered', [])}

    def test_a_new_install_discovers_only(self):
        sessions, result = self.sweep()
        self.assertEqual(sessions, [])
        self.assertEqual(self.folders(), {('claude-code', STORE): (1, self.store.stat().st_size), ('codex', STORE): (1, self.codex.stat().st_size),
                                          ('claude-code', WEATHER): (1, self.weather.stat().st_size)})
        self.assertEqual((result['ingest_off_files'], result['rules_error'], self.offset(self.store)), (3, None, 0))
        scans = self.tables['discovery_scans']
        self.assertEqual((scans[-1]['files_total'], scans[-1]['files_seen'], scans[-1]['done_at'] != idb.NO_TIME), (3, 3, True))
        self.tables.clear()
        with patch.object(idb, 'read_head', side_effect=AssertionError('read again')):
            self.assertEqual(self.sweep()[0], [])
        self.assertEqual(self.tables, {}, 'a sweep with no change sends no row')

    def test_one_folder_turned_on_sends_its_sessions_only(self):
        self.sweep()
        self.on = {STORE}
        self.assertEqual(self.sweep()[0], ['c1', 's1'])
        self.assertEqual(self.offset(self.weather), 0)
        self.on = set()
        with open(self.store, 'ab') as handle:
            handle.write(line({'type': 'user', 'sessionId': 's1', 'cwd': STORE, 'message': {'role': 'user', 'content': 'later'}}))
        self.assertEqual(self.sweep()[0], [], 'a folder turned off sends no new line')
        self.default = 'on'
        self.assertEqual(self.sweep()[0], ['s1', 'w1'], 'ingest all: the new line and the other folder')

    def test_a_folder_turned_on_gets_its_full_history(self):
        old = self.claude('-home-alex-projects-weather-cli', 'w0', WEATHER, age_days=30)
        self.claude('-home-alex-projects-storefront', 's0', STORE, age_days=30)
        self.sweep()
        self.assertTrue((idb.STATE / 'history_done').exists())
        self.on = {WEATHER}
        self.assertEqual(self.sweep()[0], ['w0', 'w1'], 'the 30-day-old file of the folder too')
        self.assertEqual(self.offset(old), old.stat().st_size)
        self.assertEqual(self.sweep()[0], [])
        self.on = {WEATHER, STORE}
        self.assertEqual(self.sweep()[0], ['c1', 's0', 's1'])

    def test_a_workflow_journal_follows_the_folder_of_its_main_session(self):
        journal = self.store.parent / 's1/subagents/workflows/wf_1/journal.jsonl'
        journal.parent.mkdir(parents=True)
        journal.write_bytes(line({'type': 'launched'}))
        self.sweep()
        self.assertEqual(self.folders()[('claude-code', STORE)], (2, self.store.stat().st_size + journal.stat().st_size))
        self.on = {STORE}
        self.assertEqual(self.sweep()[0], ['c1', 's1', 'wf_1'])

    def test_the_failure_rule(self):
        self.default = 'on'
        self.rules_failure = urllib.error.HTTPError('http://hub', 500, 'busy', {}, None)
        (self.home / '.claude/settings.json').write_text(json.dumps({'hooks': {'Stop': [{'hooks': [{'type': 'command', 'command': 'echo hi'}]}]}}))
        sessions, result = self.sweep()
        self.assertEqual((sessions, result['metadata'], result['hooks'], result['media']), ([], 0, 0, 0))
        self.assertTrue(result['rules_error'].startswith('ingest rules: HTTPError'))
        self.assertFalse((idb.STATE / 'history_done').exists())
        self.rules_failure = 'missing'
        sessions, result = self.sweep()
        self.assertEqual((sessions, result['hooks']), (['c1', 's1', 'w1'], 2), 'a server before M4: all, as before')

    def test_the_deleted_sessions_and_the_rules_apply_together(self):
        self.claude('-home-alex-projects-storefront', 's2', STORE)
        self.deleted = ({'s2'}, set())
        self.sweep()
        self.on = {STORE}
        self.assertEqual(self.sweep()[0], ['c1', 's1'])
        self.deleted = (set(), set())
        self.assertEqual(self.sweep()[0], [], 'the offset of a deleted session moved past its lines')
        self.on = {STORE, WEATHER}
        self.deleted = ({'w1'}, set())
        self.assertEqual(self.sweep()[0], [])

    def test_metadata_links_and_hooks_follow_the_folder(self):
        meta = [{'session_id': sid, 'source': 't3-code', 'title': f'{sid} title'} for sid in ('s1', 'w1', 'unknown')]
        links = [{'child_id': 'w1', 'parent_id': 's1', 'kind': 'delegated', 'source': 't3-code', 'spawn_ref': '', 'ts': '', 'detail': {}}]
        (self.home / '.claude/settings.json').write_text(json.dumps({'hooks': {'Stop': [{'hooks': [{'type': 'command', 'command': 'echo hi'}]}]}}))
        with patch.object(idb, 't3_metadata', lambda path: [dict(record) for record in meta]), \
                patch.object(idb, 't3_links', lambda path: [dict(record) for record in links]):
            self.assertEqual(self.sweep()[1]['hooks'], 0, 'no folder is on: no user hook')
            self.on = {STORE}
            sessions, result = self.sweep()
            self.assertEqual((sessions, result['metadata'], result['hooks']), (['c1', 's1'], 1, 2))
            self.on = {STORE, WEATHER}
            sessions, result = self.sweep()
            self.assertEqual((sessions, result['metadata']), (['w1'], 2), 'the meta of w1 and the link to w1')


class HookRules(unittest.TestCase):
    """ship_hooks with IngestRules: a folder hook follows its folder, and a hook version ships only with a source that ships."""

    def test_a_hook_version_ships_only_with_a_shipped_source(self):
        home = Path(tempfile.mkdtemp())
        folder = home / 'work/storefront'
        (folder / '.claude').mkdir(parents=True)
        (folder / '.claude/settings.json').write_text(json.dumps({'hooks': {'Stop': [{'hooks': [{'type': 'command', 'command': 'echo folder'}]}]}}))
        with patch.object(idb, 'HOME', home), patch.object(idb, 'CODEX_CONFIG', home / '.codex/config.toml'), \
                patch.object(idb, 'CLAUDE_MANAGED_SETTINGS', home / 'managed.json'), patch.object(idb, 'CODEX_SYSTEM_HOOKS', home / 'codex-hooks.json'):
            state = idb.State(home / 'state.sqlite3')
            state.put('/x/s.jsonl', 1, {'cwd': str(folder)}, 1, 1)
            rows = []
            post = lambda payload, password: rows.extend(json.loads(raw)['profile'] for raw in payload.decode().splitlines())  # noqa: E731
            off = idb.IngestRules({str(folder): 'off'}, {}, {})
            self.assertEqual(idb.ship_hooks(state, 'laptop', 'pw', post, off), (0, 0))
            on = idb.IngestRules({str(folder): 'on'}, {}, {})
            self.assertEqual(idb.ship_hooks(state, 'laptop', 'pw', post, on), (2, 0))
            self.assertEqual(sorted(rows), ['hook', 'hook-source'])


if __name__ == '__main__':
    unittest.main()
