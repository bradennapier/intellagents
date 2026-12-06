"""Behavior tests for the Pi capture of bin/idb, on the invented home of tests/pi_fixture.py."""
import contextlib
import io
import json
import os
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

from agy_fixture import load_idb
from pi_fixture import CWD, FOLDER, FORK, IMAGE, MAIN, dump, make_home, main_lines

idb = load_idb()


def write_lines(path, lines):
    path.write_text(''.join(dump(line) for line in lines))


class PiCase(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.home, self.main, self.fork = make_home(self.tmp)
        self.state = idb.State(self.tmp / 'state.sqlite3')
        self.addCleanup(self.state.db.close)
        idb._repo_cache.clear()
        patcher = patch.object(idb, 'HOME', self.home)
        patcher.start()
        self.addCleanup(patcher.stop)

    def ship(self, path):
        rows = []
        post = lambda payload, password: rows.extend(json.loads(line) for line in payload.decode().splitlines())
        result = idb.ship_file(idb.PI, idb.PI_PROFILE, path, str(path), self.state, 'box', 'pw', post=post)
        return result, rows

    def by_id(self, rows):
        return {json.loads(row['line']).get('id'): row for row in rows}


class Files(PiCase):
    def test_iter_files_yields_each_session_file(self):
        found = [(harness, profile, path) for harness, profile, path, _key in idb.iter_files(0) if harness == idb.PI]
        self.assertEqual(found, [(idb.PI, '.pi', self.main), (idb.PI, '.pi', self.fork)])

    def test_session_id_from_file_name(self):
        self.assertEqual(idb.pi_session_id(self.main), MAIN)
        self.assertEqual(idb.pi_session_id('/x/notes.jsonl'), '')

    def test_pi_key_is_each_file_that_iter_files_yields_as_pi(self):
        self.assertTrue(idb.is_pi_key(str(self.main)))
        self.assertTrue(idb.is_pi_key(str(self.main.parent / 'notes.jsonl')))
        self.assertFalse(idb.is_pi_key(str(self.home / '.claude/projects/x' / self.main.name)))

    def test_pi_folders_get_no_claude_code_hook_scan(self):
        self.ship(self.main)
        self.assertEqual(idb.state_folders(self.state), ([], []))

    def test_stored_check_counts_pi_files(self):
        result = idb.stored_check('box', 'pw', fetch=lambda host, password: [str(self.main), str(self.main) + '.gone'])
        self.assertEqual(result, {'claude': [1, [str(self.main) + '.gone']], 'pi': [1, []]})

    def test_pi_kept_follows_the_truthy_rule_of_json_parse(self):
        kept = [raw for raw in (b'{}\n', b'[]\n', b'"x"\n', b'1\n', b'{"type":"session"}\n') if idb.pi_kept(raw)]
        dropped = [raw for raw in (b'\n', b'null\n', b'false\n', b'0\n', b'""\n', b'NaN\n', b'{bad\n') if not idb.pi_kept(raw)]
        self.assertEqual((len(kept), len(dropped)), (5, 7))

    def test_native_session_id_maps_only_a_pi_file_path(self):
        self.assertEqual(idb.native_session_id(str(self.fork)), FORK)
        self.assertEqual(idb.native_session_id('0b1c2d3e-0000-4000-8000-000000000009'), '0b1c2d3e-0000-4000-8000-000000000009')
        self.assertEqual(idb.native_session_id('/x/rollout.jsonl'), '/x/rollout.jsonl')


class Rows(PiCase):
    def test_every_line_ships_with_the_session_context(self):
        (lines, _size), rows = self.ship(self.main)
        self.assertEqual(lines, len(main_lines()))
        self.assertEqual({row['session_id'] for row in rows}, {MAIN})
        self.assertEqual({(row['harness'], row['profile'], row['cwd'], row['parent_session_id']) for row in rows}, {('pi', '.pi', CWD, '')})
        self.assertEqual(rows[1]['ts'], '2026-12-01 10:00:00.100')

    def test_model_is_the_model_that_answered(self):
        _result, rows = self.ship(self.main)
        rows = self.by_id(rows)
        self.assertEqual((rows['a0000001']['provider'], rows['a0000001']['model']), ('openrouter', 'moonshotai/kimi-k2.7-code'))
        self.assertEqual(rows['a0000005']['model'], '~x-ai/grok-latest')
        self.assertEqual(rows['a0000006']['model'], 'x-ai/grok-4.7')
        self.assertEqual(rows['a0000009']['model'], 'z-ai/glm-5.4')
        self.assertEqual(rows['a0000010']['model'], 'x-ai/grok-4.7')

    def test_usage_lines(self):
        """Pi counts the usage of each assistant message, usage entry, compaction and branch summary. A tool result has none here."""
        _result, rows = self.ship(self.main)
        marked = [key for key, row in self.by_id(rows).items() if row['usage_line']]
        self.assertEqual(marked, ['a0000006', 'a0000008', 'a0000009', 'a0000012', 'a0000013', 'a0000020'])

    def test_fork_copies_are_marked_and_count_no_usage(self):
        _result, rows = self.ship(self.fork)
        self.assertEqual({row['session_id'] for row in rows}, {FORK})
        self.assertEqual([row['copied'] for row in rows], [0] + [1] * 8 + [0, 0])
        self.assertEqual([json.loads(row['line']).get('id') for row in rows if row['usage_line']], ['b0000002'])
        self.assertEqual((rows[-1]['provider'], rows[-1]['model']), ('anthropic', 'claude-sonnet-5-5'))

    def test_offset_resumes_after_new_lines(self):
        self.ship(self.main)
        with self.main.open('a') as handle:
            handle.write(dump({'type': 'label', 'id': 'a0000099', 'parentId': None, 'timestamp': '2026-12-01T12:00:00.000Z'}))
        (lines, _size), rows = self.ship(self.main)
        self.assertEqual(lines, 1)
        self.assertEqual((rows[0]['session_id'], rows[0]['model']), (MAIN, '~x-ai/grok-latest'))  # the last assistant line has no responseModel


class Rewrite(PiCase):
    """Pi rewrites a file of session format 1 or 2 when it loads it: the same entries in the same order, one per line, with a new
    header line. The offset of a Pi row is the position of its line, so the rows of a second read replace the rows of the first."""

    def old_file(self, version, session='old'):
        """A file of session format 1 (no ids) or 2 (ids, and the role hookMessage)."""
        path = self.home / '.pi/agent/sessions' / FOLDER / f'2026-11-01T10-00-00-000Z_{session}-v{version}.jsonl'
        header = {'type': 'session', 'version': version, 'id': f'{session}-v{version}', 'timestamp': '2026-11-01T10:00:00.000Z', 'cwd': CWD}
        entries = [{'type': 'message', 'timestamp': '2026-11-01T10:00:01.000Z', 'message': {'role': 'user', 'content': 'Hi', 'timestamp': 1}},
                   {'type': 'message', 'timestamp': '2026-11-01T10:00:02.000Z',
                    'message': {'role': 'hookMessage', 'customType': 'h', 'content': 'A hook message.', 'display': True, 'timestamp': 2}}]
        if version >= 2:
            entries = [{**entry, 'id': f'e{index}', 'parentId': f'e{index - 1}' if index else None} for index, entry in enumerate(entries)]
        return path, header, entries

    def migrate(self, header, entries):
        """Pi's migration: version 3, ids for a format 1 file, and the role hookMessage renamed custom."""
        header = {**header, 'version': 3}
        out, parent = [], None
        for index, entry in enumerate(entries):
            entry = json.loads(json.dumps(entry))
            entry.setdefault('id', f'e{index}')
            entry.setdefault('parentId', parent)
            parent = entry['id']
            if entry['message']['role'] == 'hookMessage':
                entry['message']['role'] = 'custom'
            out.append(entry)
        return header, out

    def new_line(self):
        return {'type': 'message', 'id': 'n1', 'parentId': 'e1', 'timestamp': '2026-12-01T09:00:00.000Z',
                'message': {'role': 'user', 'content': 'Again', 'timestamp': 3}}

    def offsets(self, rows):
        lines = [(row['offset'], json.loads(row['line'])) for row in rows]
        return [(offset, 'session' if line['type'] == 'session' else line['id']) for offset, line in lines]

    def check(self, version, shorter):
        path, header, entries = self.old_file(version)
        write_lines(path, [header] + entries)
        _result, first = self.ship(path)
        self.assertEqual([row['offset'] for row in first], [0, 1, 2])
        before = path.stat().st_size
        header, entries = self.migrate(header, entries)
        write_lines(path, [header] + entries + [self.new_line()])
        self.assertEqual(path.stat().st_size - len(dump(self.new_line())) < before, shorter)
        (lines, _size), rows = self.ship(path)
        self.assertEqual(self.offsets(rows), [(0, 'session'), (1, 'e0'), (2, 'e1'), (3, 'n1')])  # 0 to 2 replace the first rows
        self.assertEqual(json.loads(rows[2]['line'])['message']['role'], 'custom')
        self.assertEqual(self.ship(path)[0], (0, 0))

    def test_a_format_2_file_that_gets_shorter_is_read_again_with_the_same_positions(self):
        self.check(2, shorter=True)

    def test_a_format_1_file_that_gets_longer_is_read_again_with_the_same_positions(self):
        self.check(1, shorter=False)

    def test_a_line_that_pi_drops_gets_no_position(self):
        path, header, entries = self.old_file(2)
        path.write_text(dump(header) + dump(entries[0]) + '\n' + dump(entries[1]))  # a blank line that Pi drops when it loads
        _result, rows = self.ship(path)
        self.assertEqual(self.offsets(rows), [(0, 'session'), (1, 'e0'), (2, 'e1')])
        header, entries = self.migrate(header, entries)
        write_lines(path, [header] + entries + [self.new_line()])
        self.assertEqual(self.offsets(self.ship(path)[1]), [(0, 'session'), (1, 'e0'), (2, 'e1'), (3, 'n1')])

    def test_a_sweep_during_the_rewrite_reads_on_with_the_right_positions(self):
        path, header, entries = self.old_file(2)
        write_lines(path, [header] + entries)
        self.ship(path)
        header, entries = self.migrate(header, entries)
        write_lines(path, [header] + entries[:1])  # Pi has written the header and 1 of 2 entries
        self.assertEqual(self.offsets(self.ship(path)[1]), [(0, 'session'), (1, 'e0')])
        write_lines(path, [header] + entries + [self.new_line()])
        self.assertEqual(self.offsets(self.ship(path)[1]), [(2, 'e1'), (3, 'n1')])

    def test_a_rewrite_during_a_read_sends_and_queues_nothing(self):
        """Pi empties the file and writes it again while a sweep reads it: the header differs before the upload."""
        path, header, entries = self.old_file(2)
        entries[0]['message']['content'] = [{'type': 'image', 'data': IMAGE, 'mimeType': 'image/png'}]
        write_lines(path, [header] + entries)
        hashes = iter(['before', 'after'])
        with patch.object(idb, 'pi_head_hash', lambda _path: next(hashes)), patch.object(idb, 'MAX_LINE', 100), \
                patch.object(idb, 'STATE', self.tmp / 'state'):
            self.assertEqual(self.ship(path), ((0, 0), []))
        self.assertEqual(self.state.get(str(path))[0], 0)
        self.assertEqual(self.state.db.execute('SELECT count(*) FROM media').fetchone()[0], 0)
        self.assertEqual(len(self.ship(path)[1]), 3)

    def test_a_state_of_an_older_collector_is_read_again_from_the_start(self):
        """An older collector stored a byte offset and no pi_lines: the rows get positions from 0."""
        path, header, entries = self.old_file(3)
        write_lines(path, [header] + entries)
        self.state.put(str(path), len(dump(header)), {'session_id': header['id']}, 0, 0)
        self.assertEqual([row['offset'] for row in self.ship(path)[1]], [0, 1, 2])

    def test_new_lines_that_pi_drops_are_passed_once(self):
        path, header, entries = self.old_file(3)
        write_lines(path, [header] + entries)
        self.ship(path)
        with path.open('a') as handle:
            handle.write('{"type":"message","id":"cut\n')  # Pi ends a cut line with a newline when it loads the file
        self.assertEqual(self.ship(path), ((0, 0), []))
        self.assertEqual(self.state.get(str(path))[0], path.stat().st_size)

    def test_a_dropped_first_line_keeps_the_rewrite_check(self):
        path, header, entries = self.old_file(1)
        path.write_text('\n' + ''.join(dump(line) for line in [header] + entries))
        self.assertEqual([row['offset'] for row in self.ship(path)[1]], [0, 1, 2])
        header, entries = self.migrate(header, entries)
        write_lines(path, [header] + entries + [self.new_line()])  # Pi drops the blank line when it rewrites the file
        self.assertEqual(self.offsets(self.ship(path)[1]), [(0, 'session'), (1, 'e0'), (2, 'e1'), (3, 'n1')])

    def test_a_failed_second_upload_keeps_the_positions(self):
        path, header, entries = self.old_file(3)
        write_lines(path, [header] + entries)
        calls = []

        def post(payload, password):
            calls.append(payload)
            if len(calls) == 2:
                raise idb.urllib.error.URLError('down')

        with patch.object(idb, 'MAX_REQUEST', 1), self.assertRaises(idb.urllib.error.URLError):
            idb.ship_file(idb.PI, idb.PI_PROFILE, path, str(path), self.state, 'box', 'pw', post=post)
        self.assertEqual([row['offset'] for row in self.ship(path)[1]], [1, 2])

    def test_a_rewrite_right_after_the_header_read_sends_nothing(self):
        """The header is read once, before the size: a rewrite after that read is found before the upload."""
        path, header, entries = self.old_file(1)
        write_lines(path, [header] + entries)
        self.ship(path)
        new_header, new_entries = self.migrate(header, entries)
        real, calls = idb.pi_head_hash, []

        def read_then_rewrite(file):
            value = real(file)
            if not calls:
                write_lines(path, [new_header] + new_entries + [self.new_line()])
            calls.append(value)
            return value

        with patch.object(idb, 'pi_head_hash', read_then_rewrite):
            self.assertEqual(self.ship(path), ((0, 0), []))
        self.assertEqual(self.offsets(self.ship(path)[1]), [(0, 'session'), (1, 'e0'), (2, 'e1'), (3, 'n1')])

    def test_another_session_at_the_same_path_is_read_from_the_start(self):
        path, header, entries = self.old_file(3)
        write_lines(path, [header] + entries)
        self.ship(path)
        write_lines(path, [{**header, 'id': 'other-session', 'timestamp': '2026-12-01T09:00:00.000Z'}] + entries)
        (lines, _size), rows = self.ship(path)
        self.assertEqual((lines, {row['session_id'] for row in rows}, [row['offset'] for row in rows]), (3, {'other-session'}, [0, 1, 2]))

    def in_state_folder(self):
        """Patch STATE to a folder of this test and open its offsets store, as reconcile_check and resend read it."""
        folder = self.tmp / 'state'
        folder.mkdir(exist_ok=True)
        patcher = patch.object(idb, 'STATE', folder)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.state = idb.State(folder / 'offsets.sqlite3')
        self.addCleanup(self.state.db.close)

    def test_reconcile_compares_positions_and_resend_replaces_the_same_rows(self):
        """Format 1: the rewrite makes each line longer, and no entry follows."""
        self.in_state_folder()
        path, header, entries = self.old_file(1)
        write_lines(path, [header] + entries)
        self.ship(path)
        header, entries = self.migrate(header, entries)
        write_lines(path, [header] + entries)
        _result, rows = self.ship(path)
        server = {str(path): (max(row['offset'] for row in rows), len(rows))}
        result = idb.reconcile_check('box', 'pw', 0, fetch=lambda host, password: server)
        self.assertIn(str(path), [key for key, _detail in result[idb.OK]])
        with contextlib.redirect_stdout(io.StringIO()):
            idb.resend(type('A', (), {'all': False, 'path_contains': 'old-v1'})())
        self.assertEqual([row['offset'] for row in self.ship(path)[1]], [0, 1, 2])

    def test_reconcile_counts_only_the_lines_that_pi_keeps(self):
        self.in_state_folder()
        path, header, entries = self.old_file(3)
        path.write_text(dump(header) + dump(entries[0]) + '{"type":"message","id":"cut\n' + dump(entries[1]))
        _result, rows = self.ship(path)
        server = {str(path): (max(row['offset'] for row in rows), len(rows))}
        result = idb.reconcile_check('box', 'pw', 0, fetch=lambda host, password: server)
        self.assertIn(str(path), [key for key, _detail in result[idb.OK]])

    def test_reconcile_finds_a_missing_position(self):
        self.in_state_folder()
        path, header, entries = self.old_file(3)
        write_lines(path, [header] + entries)
        self.ship(path)
        result = idb.reconcile_check('box', 'pw', 0, fetch=lambda host, password: {str(path): (1, 2)})
        self.assertIn(str(path), [key for key, _detail in result[idb.BEHIND]])

    def test_a_rewrite_of_the_same_size_is_read_again(self):
        """Format 2 with no hookMessage: only the version digit changes, so the size stays the same."""
        path, header, entries = self.old_file(2)
        entries = [entries[0]]
        write_lines(path, [header] + entries)
        self.ship(path)
        stamp = path.stat().st_mtime + 5
        write_lines(path, [{**header, 'version': 3}] + entries)
        os.utime(path, (stamp, stamp))
        self.assertEqual([row['offset'] for row in self.ship(path)[1]], [0, 1])
        self.assertEqual(self.ship(path)[0], (0, 0))

    def test_reconcile_lists_an_unreadable_pi_file(self):
        """The second run has the scan in its cache, so the kept-line count is the first read of the file."""
        self.in_state_folder()
        path, header, entries = self.old_file(3)
        write_lines(path, [header] + entries)
        self.ship(path)
        idb.reconcile_check('box', 'pw', 0, fetch=lambda host, password: {})
        path.chmod(0)
        try:
            result = idb.reconcile_check('box', 'pw', 0, fetch=lambda host, password: {})
        finally:
            path.chmod(0o600)
        self.assertIn(str(path), [key for key, _detail in result[idb.UNREADABLE]])

    def test_reconcile_skips_a_pi_file_removed_during_the_check(self):
        self.in_state_folder()
        path, header, entries = self.old_file(3)
        write_lines(path, [header] + entries)
        self.ship(path)
        idb.reconcile_check('box', 'pw', 0, fetch=lambda host, password: {})

        def gone(file, offset):
            raise FileNotFoundError(file)

        with patch.object(idb, 'open_lines', gone):
            result = idb.reconcile_check('box', 'pw', 0, fetch=lambda host, password: {})
        self.assertNotIn(str(path), [key for items in result.values() for key, _detail in items])

    def test_reconcile_counts_no_line_that_pi_appends_during_the_check(self):
        self.in_state_folder()
        path, header, entries = self.old_file(3)
        write_lines(path, [header] + entries)
        _result, rows = self.ship(path)
        server = {str(path): (max(row['offset'] for row in rows), len(rows))}
        real = idb.cached_scan

        def scan_then_append(state, file, key):
            result = real(state, file, key)
            with path.open('a') as handle:
                handle.write(dump(self.new_line()))
            return result

        with patch.object(idb, 'cached_scan', scan_then_append):
            result = idb.reconcile_check('box', 'pw', 0, fetch=lambda host, password: server)
        self.assertIn(str(path), [key for key, _detail in result[idb.OK]])


class Media(PiCase):
    def test_a_cut_line_spools_its_image_and_a_copied_line_spools_nothing(self):
        """A line longer than MAX_LINE is cut. Its images go to the cut-line spool, except on a copied fork line."""
        with patch.object(idb, 'STATE', self.tmp / 'state'), patch.object(idb, 'MAX_LINE', 200):  # the copied prompt image line is cut too
            self.ship(self.main)
            main_records = [json.loads(text) for (text,) in self.state.db.execute('SELECT record FROM media')]
            self.ship(self.fork)
            records = [json.loads(text) for (text,) in self.state.db.execute('SELECT record FROM media')]
        self.assertEqual({(r['source'], r['session_id'], r['mime']) for r in main_records}, {('cut-line', MAIN, 'image/png')})
        self.assertEqual(len(records), len(main_records))

    def test_media_backfill_uses_the_positions_of_the_sweep_and_skips_copied_lines(self):
        with patch.object(idb, 'STATE', self.tmp / 'state'), patch.object(idb, 'MAX_LINE', 200):
            self.ship(self.main)
            self.ship(self.fork)
            shipped = sorted((r['session_id'], r['offset']) for r in (json.loads(t) for (t,) in self.state.db.execute('SELECT record FROM media')))
            self.state.db.execute('DELETE FROM media')
            self.state.db.commit()
            idb.queue_media_history(self.state)
            again = sorted((r['session_id'], r['offset']) for r in (json.loads(t) for (t,) in self.state.db.execute('SELECT record FROM media')))
        self.assertEqual(again, shipped)
        self.assertEqual({session for session, _offset in again}, {MAIN})

    def test_media_backfill_gives_a_dropped_line_no_position(self):
        path = self.main.parent / '2026-12-01T12-00-00-000Z_with-cut.jsonl'
        image = {'type': 'message', 'id': 'i1', 'parentId': None, 'timestamp': '2026-12-01T12:00:02.000Z',
                 'message': {'role': 'user', 'content': [{'type': 'image', 'data': IMAGE, 'mimeType': 'image/png'}], 'timestamp': 2}}
        path.write_text(dump({'type': 'session', 'version': 3, 'id': 'with-cut', 'timestamp': '2026-12-01T12:00:00.000Z', 'cwd': CWD})
                        + '{"type":"message","id":"cut\n' + dump(image))
        with patch.object(idb, 'STATE', self.tmp / 'state'), patch.object(idb, 'MAX_LINE', 100):
            self.ship(path)
            shipped = [json.loads(t)['offset'] for (t,) in self.state.db.execute('SELECT record FROM media')]
            self.state.db.execute('DELETE FROM media')
            self.state.db.commit()
            idb.queue_media_history(self.state)
            again = [json.loads(t)['offset'] for (t,) in self.state.db.execute("SELECT record FROM media")]
        self.assertEqual((shipped, again), ([1], [1]))

    def test_line_media_reads_the_images_of_an_extension_message_entry(self):
        line = {'type': 'custom_message', 'customType': 'x', 'content': [{'type': 'text', 'text': 'x'}, {'type': 'image', 'data': IMAGE, 'mimeType': 'image/png'}]}
        self.assertEqual(idb.line_media(line), [(0, 0, 'image/png', IMAGE)])

    def test_line_media_reads_a_pi_image_block(self):
        line = json.loads(self.main.read_text().splitlines()[5])
        self.assertEqual(idb.line_media(line), [(1, 0, 'image/png', IMAGE)])

    def test_line_media_gives_the_images_of_a_tool_result_part_0(self):
        line = next(json.loads(raw) for raw in self.main.read_text().splitlines() if '"a0000027"' in raw)
        self.assertEqual(idb.line_media(line), [(0, 0, 'image/png', IMAGE)])


if __name__ == '__main__':
    unittest.main()
