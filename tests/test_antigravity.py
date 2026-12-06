"""Behavior tests for the Antigravity (agy) capture of bin/idb, on the invented home of tests/fixtures/antigravity."""
import contextlib
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import tempfile
import time
import unittest
from unittest.mock import patch

from agy_fixture import CHILD, PARENT, load_idb, make_home, transcript, write_summaries

idb = load_idb()


class FakePost:
    def __init__(self):
        self.rows = []

    def __call__(self, payload, password):
        self.rows.extend(json.loads(line) for line in payload.decode().splitlines())


class AgyCase(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.home = make_home(self.tmp)
        self.state = idb.State(self.tmp / 'state.sqlite3')
        self.addCleanup(self.state.db.close)
        self.root = self.home / '.gemini/antigravity-cli'
        idb._agy_summaries.clear()
        idb._agy_roots.clear()
        idb.agy_errors.clear()
        idb._repo_cache.clear()
        patcher = patch.object(idb, 'HOME', self.home)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(shutil.rmtree, self.tmp, True)

    def ship(self, conversation, post=None):
        post = post or FakePost()
        path = transcript(self.home, conversation)
        result = idb.ship_file(idb.ANTIGRAVITY, 'antigravity-cli', path, str(path), self.state, 'box', 'pw', post=post)
        return result, post.rows

    def media(self):
        return [json.loads(text) for (text,) in self.state.db.execute('SELECT record FROM media ORDER BY rowid')]


class Roots(AgyCase):
    def test_roots_profiles_and_routes(self):
        providers = self.home / '.t3/userdata/providers/antigravity'
        for name in ('agy_pro', 'agy_vertex', 'gone'):
            (providers / hashlib.sha256(name.encode()).hexdigest() / 'antigravity-acp/brain').mkdir(parents=True)
        (self.home / '.gemini/antigravity').mkdir()  # an app root with no brain folder is not a root
        (self.home / '.t3/userdata/settings.json').write_text(json.dumps({'providerInstances': {
            'agy_pro': {'driver': 'antigravity'}, 'agy_vertex': {'driver': 'antigravity', 'config': {'authMethod': 'agent-platform'}}}}))
        found = {profile: route for profile, _root, route in idb.antigravity_roots()}
        self.assertEqual(found, {'antigravity-cli': '', 't3-agy_pro': idb.AgyRoute.GOOGLE_ACCOUNT, 't3-agy_vertex': 'agent-platform',
                                 't3-' + hashlib.sha256(b'gone').hexdigest()[:12]: ''})

    def test_iter_files_yields_each_transcript_with_its_path_as_key(self):
        files = [(h, p, path.parents[2].name, key == str(path)) for h, p, path, key in idb.iter_files(0) if h == idb.ANTIGRAVITY]
        self.assertEqual(files, [(idb.ANTIGRAVITY, 'antigravity-cli', PARENT, True), (idb.ANTIGRAVITY, 'antigravity-cli', CHILD, True)])
        self.assertTrue(all(idb.is_antigravity_key(key) for h, _p, _path, key in idb.iter_files(0) if h == idb.ANTIGRAVITY))
        self.assertFalse(idb.is_antigravity_key(str(self.home / '.claude/projects/p/s.jsonl')))


class Context(AgyCase):
    def test_parent_lines_get_the_root_context(self):
        (lines, _size), rows = self.ship(PARENT)
        self.assertEqual(lines, 11)
        first = rows[0]
        self.assertEqual((first['harness'], first['session_id'], first['parent_session_id'], first['parent_agent_id'], first['spawn_tool_call_id']),
                         (idb.ANTIGRAVITY, PARENT, '', '', ''))
        self.assertEqual((first['cwd'], first['client'], first['provider']), (str(self.home / 'projects/demo site'), 'antigravity-cli', ''))
        self.assertEqual(first['ts'], '2026-11-30 09:00:00.000')
        self.assertEqual([row['usage_line'] for row in rows], [0, 1, 0, 1, 0, 1, 0, 0, 0, 1, 0])
        self.assertEqual([row['model'] for row in rows][:2], ['', 'gemini-4-hydrogen-high'])

    def test_subagent_lines_name_parent_root_and_spawn_call(self):
        (lines, _size), rows = self.ship(CHILD)
        self.assertEqual(lines, 6)
        row = rows[0]
        self.assertEqual((row['session_id'], row['parent_session_id'], row['parent_agent_id'], row['spawn_tool_call_id']),
                         (CHILD, PARENT, '', f'{PARENT}:2'))
        self.assertEqual((row['agent_type'], row['agent_description']), ('image-generator', 'Image Generator'))
        self.assertEqual(rows[-1]['model'], 'gemini-4-hydrogen-tiered-high')

    def test_a_nested_subagent_names_the_root_and_its_direct_parent(self):
        grandchild = 'aaaa1111-0000-4000-8000-000000000003'
        path = transcript(self.home, grandchild)
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps({'step_index': 0, 'type': 'SYSTEM_MESSAGE', 'source': 'SYSTEM', 'status': 'DONE',
                                    'created_at': '2026-11-30T09:01:00Z', 'content': 'Go.'}) + '\n')
        write_summaries(self.root / 'conversation_summaries.db', [dict(conversation_id=grandchild, step_count=1, workspace_uris='[]',
                                                                       parent_conversation_id=CHILD, nesting_depth=2, app_data_dir='antigravity-cli')])
        (lines, _size), rows = self.ship(grandchild)
        self.assertEqual(lines, 1)
        self.assertEqual((rows[0]['parent_session_id'], rows[0]['parent_agent_id']), (PARENT, CHILD))


class BadValues(AgyCase):
    def test_a_workspace_value_that_does_not_parse_gives_no_cwd(self):
        write_summaries(self.root / 'conversation_summaries.db', [dict(conversation_id=PARENT, step_count=11, workspace_uris='not json',
                                                                       parent_conversation_id='', nesting_depth=0, app_data_dir='antigravity-cli')])
        (lines, _size), rows = self.ship(PARENT)
        self.assertEqual((lines, rows[0]['cwd']), (11, ''))


class ReadyRule(AgyCase):
    def test_a_child_with_no_summaries_row_waits_then_ships_with_the_spawn_file_parent(self):
        with contextlib.closing(sqlite3.connect(self.root / 'conversation_summaries.db')) as db, db:
            db.execute('DELETE FROM conversation_summaries WHERE conversation_id = ?', (CHILD,))
        self.assertEqual(self.ship(CHILD)[0], (0, 0))
        self.assertEqual(self.state.get(str(transcript(self.home, CHILD)))[0], 0)
        old = time.time() - idb.AGY_READY_WAIT - 60
        os.utime(transcript(self.home, CHILD), (old, old))
        idb._agy_summaries.clear()
        (lines, _size), rows = self.ship(CHILD)
        self.assertEqual(lines, 6)
        self.assertEqual((rows[0]['parent_session_id'], rows[0]['spawn_tool_call_id']), (PARENT, f'{PARENT}:2'))

    def test_a_child_waits_while_the_walk_does_not_reach_the_top(self):
        write_summaries(self.root / 'conversation_summaries.db', [dict(conversation_id=PARENT, step_count=11, workspace_uris='[]',
                                                                       parent_conversation_id='not-written-yet', nesting_depth=1, app_data_dir='antigravity-cli')])
        self.assertEqual(self.ship(CHILD)[0], (0, 0))

    def test_a_summaries_database_that_does_not_open_gives_no_rows_and_no_exception(self):
        (self.root / 'conversation_summaries.db').write_bytes(b'not a database')
        self.assertEqual(self.ship(PARENT)[0], (0, 0))
        self.assertEqual(list(idb.antigravity_metadata()), [])
        self.assertEqual(len(idb.agy_errors), 1)
        post = FakePost()
        idb.ship_metadata(self.state, 'box', 'pw', post=post)  # the other metadata sources still run
        self.assertEqual(post.rows, [])


class Media(AgyCase):
    def test_images_cut_output_and_uploads_are_queued_with_resolved_paths(self):
        self.ship(PARENT)
        self.ship(CHILD)
        brain = (self.root / 'brain').resolve()
        found = sorted((r['source'], Path(r['path']).relative_to(brain).as_posix(), r['session_id'][-1], r['mime']) for r in self.media())
        self.assertEqual(found, [
            (idb.MediaSource.ANTIGRAVITY_MEDIA, f'{PARENT}/.system_generated/logs/media/step_6_media_0.jpg', '1', 'image/jpeg'),
            (idb.MediaSource.ANTIGRAVITY_MEDIA, f'{PARENT}/lighthouse.jpg', '2', 'image/jpeg'),
            (idb.MediaSource.ANTIGRAVITY_OUTPUT, f'{PARENT}/.system_generated/steps/8/output.txt', '1', 'text/plain'),
            (idb.MediaSource.ANTIGRAVITY_UPLOAD, f'{PARENT}/.user_uploaded/sketch.png', '1', 'image/png'),
        ])
        self.ship(PARENT)  # a second sweep queues nothing new
        self.assertEqual(len(self.media()), 4)

    def test_a_path_outside_the_brain_folder_is_never_named(self):
        outside = self.tmp / 'secret.txt'
        outside.write_text('private')
        link = self.root / 'brain' / PARENT / 'link.jpg'
        link.symlink_to(outside)
        path = transcript(self.home, PARENT)
        for uri in (f'file://{outside}', f'file://{link}', f'file://{self.root}/brain/{PARENT}/../../../../secret.txt'):
            line = {'type': 'GENERIC', 'step_index': 6, 'content': '', 'media': [{'mime_type': 'image/jpeg', 'uri': uri}]}
            self.assertEqual(idb.antigravity_media(line, path), [], uri)

    def test_a_short_result_with_a_larger_output_file_is_not_a_cut(self):
        steps = self.root / 'brain' / PARENT / '.system_generated/steps/6'
        steps.mkdir(parents=True)
        (steps / 'output.txt').write_text('z' * 900)
        line = {'type': 'GENERIC', 'step_index': 6, 'content': 'short'}
        self.assertEqual(idb.antigravity_media(line, transcript(self.home, PARENT)), [])


class Metadata(AgyCase):
    def test_titles_prefer_the_user_title_and_skip_empty_conversations(self):
        records = {record['session_id']: (record['title'], record['project_root'], record['source']) for _path, record in idb.antigravity_metadata()}
        self.assertEqual(records, {PARENT: ('Lighthouse "Dusk" été', str(self.home / 'projects/demo site'), idb.ANTIGRAVITY),
                                   CHILD: ('Draw The Lighthouse', str(self.home / 'projects/demo site'), idb.ANTIGRAVITY)})

    def test_ship_metadata_sends_the_antigravity_records(self):
        post = FakePost()
        self.assertEqual(idb.ship_metadata(self.state, 'box', 'pw', post=post), 2)
        self.assertEqual({(row['harness'], row['profile']) for row in post.rows}, {('meta', idb.ANTIGRAVITY)})

    def test_text_protobuf_escapes(self):
        self.assertEqual(idb.pbtxt_string(r'a\"b\\c\n\303\251\x41'), 'a"b\\c\né' + 'A')


class Inventory(AgyCase):
    def test_hook_folders_skip_antigravity_files(self):
        self.ship(PARENT)
        self.assertEqual(idb.state_folders(self.state), ([], []))

    def test_stored_check_labels_antigravity_files(self):
        key = str(transcript(self.home, PARENT))
        result = idb.stored_check('box', 'pw', fetch=lambda host, password: {key: (0, 1), key[:-6] + 'gone.jsonl': (0, 1)})
        self.assertEqual(result[idb.ANTIGRAVITY][0], 1)

    def test_reconcile_lists_old_unsent_files_as_missing_after_history_is_done(self):
        state = self.tmp / 'state'
        state.mkdir()
        old = time.time() - (idb.SWEEP_DAYS + 1) * 86400
        for conversation in (PARENT, CHILD):
            os.utime(transcript(self.home, conversation), (old, old))
        with patch.object(idb, 'STATE', state):
            (state / 'history_done').touch()  # an older collector: the next sweep of this version reads all history
            result = idb.reconcile_check('box', 'pw', 0, fetch=lambda host, password: {})
            self.assertEqual(sorted(Path(key).parents[2].name for key, _detail in result[idb.PENDING]), [PARENT, CHILD])
            (state / 'history_done').write_text(idb.VERSION + '\n')
            result = idb.reconcile_check('box', 'pw', 0, fetch=lambda host, password: {})
        self.assertEqual(sorted(Path(key).parents[2].name for key, _detail in result[idb.MISSING]), [PARENT, CHILD])


if __name__ == '__main__':
    unittest.main()
