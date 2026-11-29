"""Media capture in bin/idb: attachment records, the images of cut lines, and their upload (spec combined-explorer WS8).
Run: python3 -m unittest discover -s tests -v"""
import base64
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
import urllib.error

from test_idb import Base, FakePost, idb, line

PNG = bytes.fromhex('89504e470d0a1a0a0000000d49484452') + b'pixels'
PNG_B64 = base64.b64encode(PNG).decode()


def t3_prompt(attachments, folder, extra=''):
    contexts = ''.join(
        f'<context kind="image" id="image_{i}">\nname: shot-{i}.png\nmimeType: image/png\nsizeBytes: {len(PNG)}\nattachmentId: {a}\n</context>\n'
        for i, a in enumerate(attachments))
    lines = ''.join(f'\n[Attached image "shot-{i}.png" is saved at: {folder}/{a}.png]\n' for i, a in enumerate(attachments))
    return f'Look at these\n\n<t3_context version="1">\n{contexts}<context kind="image" id="image_x" unavailable="true"/>\n</t3_context>\n{lines}{extra}'


def claude_user(text, **extra):
    return {'type': 'user', 'uuid': 'u-1', 'timestamp': '2026-11-19T10:00:00.000Z', 'sessionId': 's-1',
            'message': {'role': 'user', 'content': [{'type': 'text', 'text': text}]}, **extra}


class FakeMediaPost:
    """Stands in for post_media. fail is None, 'http' (the hub has no media tables), 'network', or 'refuse' (the hub refuses the
    rows of the records whose source_key is in refuse_keys with HTTP 400)."""

    def __init__(self, fail=None, refuse_keys=()):
        self.fail, self.refuse_keys, self.calls = fail, set(refuse_keys), []

    def __call__(self, table, columns, rows, password):
        if self.fail == 'http':
            raise urllib.error.HTTPError('http://hub', 404, 'Unknown table', {}, None)
        if self.fail == 'network':
            raise urllib.error.URLError('hub down')
        if self.fail == 'refuse' and any(row.get('source_key') in self.refuse_keys for row in rows):
            raise urllib.error.HTTPError('http://hub', 400, 'Cannot parse input', {}, None)
        for row in rows:
            self.assert_columns(columns, row)
        self.calls.append((table, rows))

    @staticmethod
    def assert_columns(columns, row):
        assert tuple(row) == tuple(columns), (columns, tuple(row))

    def rows(self, table):
        return [row for t, rows in self.calls if t == table for row in rows]


class MediaBase(Base):
    def setUp(self):
        super().setUp()
        self.folder = self.tmp / 't3-attachments'
        self.folder.mkdir()
        self.saved_state = idb.STATE
        idb.STATE = self.tmp / 'state'
        self.addCleanup(setattr, idb, 'STATE', self.saved_state)

    def attachment(self, attachment_id, data=PNG, suffix='.png'):
        path = self.folder / f'{attachment_id}{suffix}'
        path.write_bytes(data)
        return path

    def queued(self):
        return [json.loads(text) for (text,) in self.state.db.execute('SELECT record FROM media ORDER BY rowid')]


class References(MediaBase):
    def test_t3_context_and_attached_lines_name_files_in_the_t3_folder_only(self):
        self.attachment('thread-0001-aaaa')
        text = t3_prompt(['thread-0001-aaaa'], self.folder, extra='\n[Attached image "x.png" is saved at: /etc/thread-0002-bbbb.png]\n')
        refs = idb.media_refs(claude_user(text), self.folder)
        self.assertEqual([(r['source'], r['key']) for r in refs], [(idb.MediaSource.T3, 'thread-0001-aaaa')])
        self.assertEqual(refs[0]['name'], 'shot-0.png')
        self.assertEqual(refs[0]['size'], len(PNG))
        self.assertEqual(refs[0]['path'], str(self.folder / 'thread-0001-aaaa.png'))

    def test_image_source_notes_must_be_images_in_an_images_folder(self):
        text = '[Image: source: /home/u/.scratch/s/images/1.png]\n[Image: source: /home/u/.ssh/id_rsa]\n[Image: source: /home/u/images/../x.png]'
        refs = idb.media_refs(claude_user(text), self.folder)
        self.assertEqual([r['key'] for r in refs], ['/home/u/.scratch/s/images/1.png'])

    def test_a_size_that_is_not_ascii_digits_is_unknown(self):
        text = t3_prompt(['thread-0001-aaaa'], self.folder).replace(f'sizeBytes: {len(PNG)}', 'sizeBytes: \u00b2')
        refs = idb.media_refs(claude_user(text), self.folder)
        self.assertEqual([(r['key'], r['size']) for r in refs], [('thread-0001-aaaa', 0)])

    def test_only_user_prompt_text_counts(self):
        text = '[Image: source: /home/u/images/1.png]'
        assistant = {'type': 'assistant', 'message': {'role': 'assistant', 'content': [{'type': 'text', 'text': text}]}}
        result = {'type': 'user', 'message': {'role': 'user', 'content': [{'type': 'tool_result', 'content': text}]}}
        codex = {'type': 'response_item', 'payload': {'type': 'message', 'role': 'user', 'content': [{'type': 'input_text', 'text': text}]}}
        self.assertEqual(idb.media_refs(assistant, self.folder), [])
        self.assertEqual(idb.media_refs(result, self.folder), [])
        self.assertEqual(len(idb.media_refs(codex, self.folder)), 1)


def queued(prompt, **attachment):
    """A Claude Code queued_command attachment line: a message that reached the agent during its turn (docs/specs/app-shots)."""
    return {'type': 'attachment', 'uuid': 'q-1', 'timestamp': '2026-11-19T10:00:00.000Z', 'sessionId': 's-1',
            'attachment': {'type': 'queued_command', 'prompt': prompt, **attachment}}


class QueuedReferences(MediaBase):
    def test_human_mid_turn_prompts_name_files_and_other_senders_do_not(self):
        self.attachment('thread-0001-aaaa')
        text = t3_prompt(['thread-0001-aaaa'], self.folder)
        human = [queued(text, origin={'kind': 'human'}, commandMode='prompt'), queued(text, commandMode='prompt'),
                 queued([{'type': 'image', 'source': {'type': 'base64', 'media_type': 'image/png', 'data': PNG_B64}},
                         {'type': 'text', 'text': text}], commandMode='prompt')]
        for obj in human:
            self.assertEqual([r['key'] for r in idb.media_refs(obj, self.folder)], ['thread-0001-aaaa'])
        others = [queued(text, origin={'kind': 'peer'}), queued(text, origin={'kind': 'coordinator'}, isMeta=True),
                  queued(text, origin={'kind': 'task-notification'}, commandMode='task-notification'),
                  queued(text, commandMode='task-notification'), queued(text, origin={'kind': 'a-later-kind'})]
        for obj in others:
            self.assertEqual(idb.media_refs(obj, self.folder), [])

    def test_the_origin_rule_matches_the_views(self):
        self.assertEqual(idb.queued_origin({'origin': {'kind': 'peer'}, 'commandMode': 'prompt'}), 'peer')
        self.assertEqual(idb.queued_origin({'commandMode': 'task-notification'}), 'task-notification')
        self.assertEqual(idb.queued_origin({'commandMode': 'prompt'}), 'human')
        self.assertEqual(idb.queued_origin({'origin': {}}), 'human')


class LineMedia(unittest.TestCase):
    def test_mid_turn_prompt_blocks_follow_the_media_view_numbers(self):
        image = {'type': 'image', 'source': {'type': 'base64', 'media_type': 'image/png', 'data': PNG_B64}}
        for origin in ('human', 'peer'):
            obj = queued([{'type': 'text', 'text': ''}, image], origin={'kind': origin})
            self.assertEqual([(i, j, m) for i, j, m, _ in idb.line_media(obj)], [(1, 0, 'image/png')])
        self.assertEqual(idb.line_media(queued('Only text.')), [])

    def test_claude_image_tool_result_and_document_follow_the_media_view_numbers(self):
        obj = {'message': {'content': [
            {'type': 'text', 'text': 'x'},
            {'type': 'image', 'source': {'type': 'base64', 'media_type': 'image/png', 'data': PNG_B64}},
            {'type': 'tool_result', 'content': [{'type': 'text', 'text': 'r'}, {'type': 'image', 'source': {'type': 'base64', 'media_type': 'image/jpeg', 'data': PNG_B64}}]},
            {'type': 'document', 'source': {'type': 'base64', 'media_type': 'application/pdf', 'data': PNG_B64}},
            {'type': 'image', 'source': {'type': 'url', 'url': 'https://example.org/a.png'}},
        ]}}
        self.assertEqual([(i, j, m) for i, j, m, _ in idb.line_media(obj)], [(1, 0, 'image/png'), (2, 0, 'image/jpeg'), (3, 0, 'application/pdf')])

    def test_odd_values_are_skipped(self):
        obj = {'message': {'content': [
            {'type': 'input_image', 'image_url': 5},
            {'type': 'input_image', 'image_url': {'url': None}},
            {'type': 'image', 'source': 'not an object'},
            {'type': 'image', 'source': {'type': 'base64', 'media_type': 7, 'data': PNG_B64}},
        ]}}
        self.assertEqual([(i, j, m) for i, j, m, _ in idb.line_media(obj)], [(3, 0, 'application/octet-stream')])

    def test_codex_message_and_tool_output(self):
        message = {'payload': {'type': 'message', 'content': [{'type': 'input_text', 'text': 'x'}, {'type': 'input_image', 'image_url': f'data:image/png;base64,{PNG_B64}'}]}}
        output = {'payload': {'type': 'function_call_output', 'output': [{'type': 'input_image', 'image_url': {'url': f'data:image/webp;base64,{PNG_B64}'}}]}}
        self.assertEqual([(i, j, m) for i, j, m, _ in idb.line_media(message)], [(1, 0, 'image/png')])
        self.assertEqual([(i, j, m) for i, j, m, _ in idb.line_media(output)], [(0, 0, 'image/webp')])


class Capture(MediaBase):
    def write(self, name, objs):
        path = self.tmp / name
        path.write_bytes(b''.join(line(o) for o in objs))
        return path

    def test_ship_file_queues_attachments_once_and_ship_media_sends_each_blob_once(self):
        self.attachment('thread-0001-aaaa')
        self.attachment('thread-0001-bbbb')  # the same bytes: one blob
        saved = idb.T3_ATTACHMENTS
        idb.T3_ATTACHMENTS = self.folder
        self.addCleanup(setattr, idb, 'T3_ATTACHMENTS', saved)
        path = self.write('s-1.jsonl', [claude_user(t3_prompt(['thread-0001-aaaa', 'thread-0001-bbbb', 'thread-0001-gone'], self.folder))])
        self.ship(path)
        self.ship(path)  # nothing new: no second queue entry
        self.assertEqual([r['key'] for r in self.queued()], ['thread-0001-aaaa', 'thread-0001-bbbb', 'thread-0001-gone'])
        self.assertEqual(self.queued()[0]['session_id'], 's-1')
        post = FakeMediaPost()
        sent, error = idb.ship_media(self.state, 'testhost', 'pw', post=post, folder=self.folder)
        self.assertEqual((sent, error), (3, None))
        blobs = post.rows('blobs')
        self.assertEqual(len(blobs), 1)
        self.assertEqual(blobs[0]['sha256'], hashlib.sha256(PNG).hexdigest())
        self.assertEqual(base64.b64decode(blobs[0]['data_b64']), PNG)
        rows = post.rows('attachments')
        self.assertEqual([(r['source_key'], r['status']) for r in rows],
                         [('thread-0001-aaaa', 'stored'), ('thread-0001-bbbb', 'stored'), ('thread-0001-gone', 'missing')])
        self.assertEqual(rows[2]['sha256'], '')
        self.assertEqual(rows[0]['session_id'], 's-1')
        self.assertEqual(idb.ship_media(self.state, 'testhost', 'pw', post=FakeMediaPost(), folder=self.folder), (0, None))

    def test_errors_keep_the_queue_and_never_stop_transcript_lines(self):
        self.attachment('thread-0001-aaaa')
        path = self.write('s-1.jsonl', [claude_user(t3_prompt(['thread-0001-aaaa'], self.folder))])
        post, _ = self.ship(path)
        self.assertEqual(len(post.rows), 1)  # the line ships while media waits
        for fail in ('http', 'network'):
            sent, error = idb.ship_media(self.state, 'testhost', 'pw', post=FakeMediaPost(fail), folder=self.folder)
            self.assertEqual(sent, 0)
            self.assertTrue(error.startswith('media:'))
        self.assertEqual(idb.ship_media(self.state, 'testhost', 'pw', post=FakeMediaPost(), folder=self.folder), (1, None))

    def test_a_media_error_never_stops_the_line_or_the_lines_after_it(self):
        def broken(*_args, **_kwargs):
            raise ValueError('odd media')
        saved = idb.queue_line_media
        idb.queue_line_media = broken
        self.addCleanup(setattr, idb, 'queue_line_media', saved)
        reply = {'type': 'assistant', 'uuid': 'u-2', 'timestamp': '2026-11-19T10:00:01.000Z', 'sessionId': 's-1',
                 'message': {'role': 'assistant', 'content': [{'type': 'text', 'text': 'later reply'}]}}
        path = self.write('s-1.jsonl', [claude_user(t3_prompt(['thread-0001-aaaa'], self.folder)), reply])
        post, result = self.ship(path)
        self.assertEqual(len(post.rows), 2)
        self.assertEqual(result, (2, path.stat().st_size))
        self.assertEqual(self.state.get(str(path))[0], path.stat().st_size)
        self.assertEqual(len(self.state.media_errors), 1)
        self.assertIn('ValueError: odd media', self.state.media_errors[0])

    def test_one_bad_record_never_blocks_the_records_after_it(self):
        images = self.tmp / 'images'
        images.mkdir()
        unreadable, refused, good = images / '1.png', images / '2.png', images / '3.png'
        for path, data in ((unreadable, b'one'), (refused, b'two'), (good, b'three')):
            path.write_bytes(data)
            idb.queue_media(self.state, dict(source=idb.MediaSource.IMAGE_PATH, key=str(path), name=path.name, mime='image/png', size=0,
                                             path=str(path), session_id='s-1', file_key='f', offset=0, ts='2026-11-19T10:00:00.000Z'))
        saved = Path.read_bytes

        def read_bytes(path):
            if path == unreadable:
                raise PermissionError(13, 'Permission denied')
            return saved(path)
        Path.read_bytes = read_bytes
        self.addCleanup(setattr, Path, 'read_bytes', saved)
        for sweep in range(idb.MEDIA_ATTEMPTS):
            post = FakeMediaPost('refuse', refuse_keys=[str(refused)])
            sent, error = idb.ship_media(self.state, 'testhost', 'pw', post=post, folder=self.folder)
            self.assertEqual(sent, 2 if sweep == 0 else 0)
            if sweep == 0:
                self.assertTrue(error.startswith('media:'))
                rows = post.rows('attachments')
                self.assertEqual([(Path(r['source_key']).name, r['status']) for r in rows], [('1.png', 'unreadable'), ('3.png', 'stored')])
        states = dict(self.state.db.execute('SELECT record_key, sent FROM media'))
        self.assertEqual(sorted(states.values()), [idb.MediaQueue.SENT, idb.MediaQueue.SENT, idb.MediaQueue.GIVEN_UP])
        self.assertEqual(idb.ship_media(self.state, 'testhost', 'pw', post=FakeMediaPost(), folder=self.folder), (0, None))

    def test_a_corrupt_record_is_given_up(self):
        self.state.db.execute("INSERT INTO media (record_key, record) VALUES ('k', '[1, 2]')")
        self.state.db.commit()
        sent, error = idb.ship_media(self.state, 'testhost', 'pw', post=FakeMediaPost(), folder=self.folder)
        self.assertEqual(sent, 0)
        self.assertIn('corrupt record', error)
        self.assertEqual(self.state.db.execute('SELECT sent FROM media').fetchone()[0], idb.MediaQueue.GIVEN_UP)

    def test_images_of_a_cut_line_are_spooled_then_sent_as_blobs(self):
        saved = idb.MAX_LINE
        idb.MAX_LINE = 200
        self.addCleanup(setattr, idb, 'MAX_LINE', saved)
        obj = claude_user('look')
        obj['message']['content'].append({'type': 'image', 'source': {'type': 'base64', 'media_type': 'image/png', 'data': base64.b64encode(PNG * 20).decode()}})
        path = self.write('s-1.jsonl', [obj])
        post, _ = self.ship(path)
        self.assertEqual(post.rows[0]['truncated'], 1)
        record = self.queued()[0]
        self.assertEqual(record['source'], idb.MediaSource.CUT_LINE)
        self.assertEqual(record['key'], f'{path}:0:1:0')
        spool = Path(record['path'])
        self.assertTrue(spool.is_file())
        self.assertEqual(spool.stat().st_mode & 0o777, 0o600)
        media = FakeMediaPost()
        self.assertEqual(idb.ship_media(self.state, 'testhost', 'pw', post=media, folder=self.folder), (1, None))
        self.assertEqual(base64.b64decode(media.rows('blobs')[0]['data_b64']), PNG * 20)
        self.assertFalse(spool.exists())

    def test_history_reads_only_lines_that_earlier_sweeps_shipped(self):
        self.attachment('thread-0001-aaaa')
        saved = idb.T3_ATTACHMENTS
        idb.T3_ATTACHMENTS = self.folder
        self.addCleanup(setattr, idb, 'T3_ATTACHMENTS', saved)
        first = claude_user(t3_prompt(['thread-0001-aaaa'], self.folder))
        path = self.write('s-1.jsonl', [first])
        self.ship(path)
        self.state.db.execute('DELETE FROM media')
        with path.open('ab') as handle:
            handle.write(line(claude_user(t3_prompt(['thread-0001-later'], self.folder))))
        saved_iter = idb.iter_files
        idb.iter_files = lambda days, since=0.0: iter([('claude-code', '.claude', path, str(path))])
        self.addCleanup(setattr, idb, 'iter_files', saved_iter)
        self.assertEqual(idb.queue_media_history(self.state), 1)
        self.assertEqual([r['key'] for r in self.queued()], ['thread-0001-aaaa'])


if __name__ == '__main__':
    unittest.main()
