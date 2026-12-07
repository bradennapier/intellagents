"""Tests of the host updater (scripts/updater.py, docs/specs/in-app-updater M4).

- Each test sets HOME to a temporary folder and puts stub `systemctl`, `launchctl` and `docker` first on PATH.
- No test reaches a service manager, a container, the app port of the install or a real remote.
- The git repositories are invented: a local bare repository is the upstream.
- `stack.sql`, `stack.format_sql` and `stack.container` are fakes in each test.
"""
import contextlib
import hashlib
import hmac
import http.server
import importlib.machinery
import importlib.util
import io
import json
import os
from pathlib import Path
import platform
import plistlib
import re
import select
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import types
import unittest

from view_fixture import fake_format

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import updater  # noqa: E402

loader = importlib.machinery.SourceFileLoader('intellagents_cli_updater_test', str(ROOT / 'intellagents'))
cli = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
loader.exec_module(cli)

KEY = 'updater-test-key-0123456789abcdef0123456789'
POLL, REPORT = updater.POLL_PATH, updater.REPORT_PATH
TIMING = ('POLL_SECONDS', 'MAX_RETRY_SECONDS', 'MIN_POLL_GAP_SECONDS', 'WORK_SECONDS', 'CONFIG_SECONDS', 'REQUEST_SECONDS',
          'COMMAND_SECONDS', 'FETCH_KILL_SECONDS', 'POST_WAIT_SECONDS', 'CRASH_SECONDS')
STUB = '#!/bin/sh\nprintf \'%s\\n\' "{name} $*" >> "$STUB_LOG"\nexit "${{{code}:-{default}}}"\n'


class Stop(BaseException):
    """Ends a thread of the updater in a test. It is not an Exception, so it passes the top catch of the thread."""


def git(cwd, *args, email='ann@example.com'):
    identity = {'GIT_AUTHOR_NAME': email.split('@')[0], 'GIT_AUTHOR_EMAIL': email,
                'GIT_COMMITTER_NAME': 'ann', 'GIT_COMMITTER_EMAIL': 'ann@example.com'}
    result = subprocess.run(['git', *args], cwd=cwd, capture_output=True, env={**os.environ, **identity})
    if result.returncode:
        raise AssertionError(f'git {args}: {result.stderr.decode(errors="replace")}')
    return result.stdout.decode('utf-8', 'surrogateescape')


def write_env(folder, project='test-updater', port=1, key=KEY, extra=''):
    (Path(folder) / '.env').write_text(f'COMPOSE_PROJECT_NAME={project}\nIDB_PORT={port}\nIDB_UPDATER_PASSWORD={key}\n{extra}')


class Repos:
    """An upstream bare repository, a seed clone that makes the new commits, and the install checkout `work` that tracks `origin/main`."""

    BASE = {
        '.gitignore': '.env\n',
        'README.md': 'intellagents\n',
        'bin/idb': "VERSION = '0.6.0'\n",
        'compose.yaml': 'services:\n  db:\n    image: clickhouse/clickhouse-server:1\n  app:\n    image: app:local\n',
        'app/main.ts': 'export {}\n',
        'stack/sql/001-schema.sql': 'CREATE OR REPLACE FUNCTION idb_double AS (x) -> x * 2;\nCREATE OR REPLACE FUNCTION idb_unused AS (x) -> x;\n',
        'stack/sql/mv/parts.sql': 'SELECT idb_double(1) AS a FROM __SRC__',
        'stack/sql/mv/usage.sql': 'SELECT 2 AS b FROM __SRC__',
        'stack/sql/mv/links.sql': 'SELECT 3 AS c FROM __SRC__',
    }

    def __init__(self, folder, port=1):
        self.folder = Path(folder)
        self.upstream, self.seed, self.work = self.folder / 'upstream.git', self.folder / 'seed', self.folder / 'work'
        self.folder.mkdir(parents=True)
        git(self.folder, 'init', '-q', '--bare', '-b', 'main', str(self.upstream))
        git(self.folder, 'init', '-q', '-b', 'main', str(self.seed))
        self.commit('Start the project', self.BASE)
        git(self.seed, 'remote', 'add', 'origin', str(self.upstream))
        git(self.seed, 'push', '-q', '-u', 'origin', 'main')
        git(self.folder, 'clone', '-q', str(self.upstream), str(self.work))
        write_env(self.work, port=port)

    @staticmethod
    def write(folder, files):
        for path, text in files.items():
            target = Path(folder) / path
            if text is None:
                target.unlink()
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(text)

    def commit(self, subject, files=None, body=None, email='ann@example.com', folder=None):
        folder = folder or self.seed
        self.write(folder, files or {})
        git(folder, 'add', '-A')
        git(folder, 'commit', '-q', '--allow-empty', '-m', subject, *(['-m', body] if body else []), email=email)

    def merge(self, number, files, body=None, email='bob@example.com'):
        git(self.seed, 'checkout', '-q', '-b', f'pr-{number}')
        self.commit(f'Work of pull request {number}', files, email=email)
        git(self.seed, 'checkout', '-q', 'main')
        git(self.seed, 'merge', '-q', '--no-ff', f'pr-{number}', '-m', f'Merge pull request #{number} from example/pr-{number}',
            *(['-m', body] if body else []))

    def push(self):
        git(self.seed, 'push', '-q', 'origin', 'main')

    def publish(self, subject, files=None, **kwargs):
        """Commit in the seed, push, and fetch in the install checkout."""
        self.commit(subject, files, **kwargs)
        self.push()
        git(self.work, 'fetch', '-q', 'origin')

    def sha(self, revision):
        return git(self.work, 'rev-parse', revision).strip()


class FakeClickHouse:
    """`stack.sql` and `stack.format_sql` of the report. `stored` holds the view keys in idb.view_builds."""

    def __init__(self, lines=5, stored=None, fail=None, format_error=None):
        self.lines, self.stored, self.fail, self.format_error = lines, stored or {}, fail, format_error
        self.queries, self.timeouts, self.format_calls = [], [], 0

    def sql(self, query, fmt=None, params=None, timeout=None):
        self.queries.append(query)
        self.timeouts.append(timeout)
        if self.fail:
            raise SystemExit(self.fail)
        if query.startswith('SELECT count() FROM idb.raw_lines'):
            return f'{self.lines}\n'
        if 'FROM idb.view_builds' in query:
            return ''.join(f'{name}\t{key}\n' for name, key in self.stored.items())
        raise AssertionError(f'unexpected query: {query}')

    def format(self, text):
        self.format_calls += 1
        if self.format_error:
            raise SystemExit(self.format_error)
        return fake_format(text)


class FakeApp:
    """A fake app server on 127.0.0.1. It checks each signature as C2 says and signs its answers.
    - `plan(path, *behaviors)` queues the answers of the next requests to `path`. A behavior is a dict:
      `status` and `body` (signed by default), and `kind`: unsigned, wrong, replay, redirect, hang, large, reset or html.
    - Without a plan: `{request: null, needReport: false}` for a poll, `{ok: true}` for a report.
    - The signing code here does not use scripts/updater.py, so the 2 sides are checked against each other."""

    DEFAULT = {POLL: {'request': None, 'needReport': False}, REPORT: {'ok': True}}

    def __init__(self, key=KEY):
        self.key = key
        self.requests, self.polls, self.reports = [], [], []
        self.plans = {POLL: [], REPORT: []}
        self.used, self.last_n = set(), None
        self.release = threading.Event()
        self.lock = threading.Lock()
        app = self

        class Handler(http.server.BaseHTTPRequestHandler):
            protocol_version = 'HTTP/1.1'

            def log_message(self, *args):
                pass

            def do_POST(self):
                app.handle(self)

        class Server(http.server.ThreadingHTTPServer):
            daemon_threads = True

            def handle_error(self, request, client_address):
                pass

        self.server = Server(('127.0.0.1', 0), Handler)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.release.set()
        self.server.shutdown()
        self.server.server_close()

    def plan(self, path, *behaviors):
        with self.lock:
            self.plans[path].extend(behaviors)

    def hmac(self, text, key=None):
        return hmac.new((key or self.key).encode(), text.encode(), hashlib.sha256).hexdigest()

    def verify(self, handler, body):
        """The `n` of a request with a valid signature, else None."""
        match = re.fullmatch(r't=(\d{1,16}), n=([0-9a-f]{32}), sig=([0-9a-f]{64})', handler.headers.get('X-Intellagents-Updater', ''))
        if not match or handler.headers.get('Authorization') is not None or '?' in handler.path:
            return None
        t, n, sig = match.groups()
        if abs(updater.clock() - int(t)) > 60_000 or n in self.used:
            return None
        expected = self.hmac(f'{handler.command}\n{handler.path}\n{t}\n{n}\n{hashlib.sha256(body).hexdigest()}')
        if not hmac.compare_digest(expected, sig):
            return None
        self.used.add(n)
        return n

    def handle(self, handler):
        body = handler.rfile.read(int(handler.headers.get('Content-Length') or 0))
        n = self.verify(handler, body)
        with self.lock:
            self.requests.append({'path': handler.path, 'head': str(handler.headers), 'body': body, 'n': n})
            plan = self.plans.get(handler.path) or []
            behavior = plan.pop(0) if plan and n is not None else {}
            previous, self.last_n = self.last_n, n or self.last_n
        if n is None:
            return self.send(handler, 401, b'{"error":"The signature is not valid."}', None)
        (self.polls if handler.path == POLL else self.reports).append(json.loads(body))
        kind = behavior.get('kind')
        raw = json.dumps(behavior.get('body', self.DEFAULT.get(handler.path, {}))).encode()
        status = behavior.get('status', 200)
        if kind == 'hang':
            self.release.wait(30)
            handler.close_connection = True
            return
        if kind == 'reset':
            handler.connection.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack('ii', 1, 0))
            handler.connection.close()
            handler.close_connection = True
            return
        if kind == 'html':
            return self.send(handler, 200, b'<!doctype html><title>Other</title>', None, 'text/html')
        if kind == 'redirect':
            return self.send(handler, 302, b'', None, extra={'Location': behavior['to']})
        if kind == 'large':
            raw = b'{"request":null,"needReport":true,"pad":"' + b'a' * (1024 * 1024) + b'"}'
        signed_n, key = (previous or '0' * 32, None) if kind == 'replay' else (n, 'another-key-0123456789abcdef0123456789' if kind == 'wrong' else None)
        signature = None if kind == 'unsigned' else self.hmac(f'answer\n{signed_n}\n{status}\n{hashlib.sha256(raw).hexdigest()}', key)
        self.send(handler, status, raw, signature)

    @staticmethod
    def send(handler, status, raw, signature, content_type='application/json', extra=None):
        handler.send_response(status)
        handler.send_header('Content-Type', content_type)
        handler.send_header('Content-Length', str(len(raw)))
        if signature:
            handler.send_header('X-Intellagents-Answer', f'sig={signature}')
        for name, value in (extra or {}).items():
            handler.send_header(name, value)
        handler.end_headers()
        handler.wfile.write(raw)

    def jobs(self):
        return [poll['job'] for poll in self.polls if poll.get('job')]


class Sandbox(unittest.TestCase):
    """HOME is a temporary folder. Stub `systemctl`, `launchctl` and `docker` come first on PATH. ClickHouse is a fake that refuses each call."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix='updater-test-')
        self.addCleanup(folder.cleanup)
        self.tmp = Path(folder.name)
        self.home = self.tmp / 'home'
        self.home.mkdir()
        self.stubs = self.tmp / 'stub-bin'
        self.stubs.mkdir()
        (self.tmp / 'run').mkdir()
        self.calls_file = self.tmp / 'service-calls.log'
        for name, code, default in (('systemctl', 'STUB_SYSTEMCTL_CODE', 0), ('launchctl', 'STUB_LAUNCHCTL_CODE', 0), ('docker', 'STUB_DOCKER_CODE', 1)):
            (self.stubs / name).write_text(STUB.format(name=name, code=code, default=default))
            (self.stubs / name).chmod(0o755)
        self.setenv(HOME=str(self.home), XDG_CONFIG_HOME=str(self.home / '.config'), XDG_RUNTIME_DIR=str(self.tmp / 'run'),
                    PATH=f'{self.stubs}:{os.environ.get("PATH", "")}', GIT_CONFIG_NOSYSTEM='1', STUB_LOG=str(self.calls_file),
                    DBUS_SESSION_BUS_ADDRESS=None, INTELLAGENTS_UPDATER_JOB=None, INTELLIGENTS_ENV_FILE=None, SSH_AUTH_SOCK=None,
                    DOCKER_HOST=None, DOCKER_CONTEXT=None, GIT_DIR=None, GIT_WORK_TREE=None, STUB_SYSTEMCTL_CODE=None)
        self.logs = []
        self.patch(updater, 'log', self.logs.append)
        self.patch(updater, 'clock', updater.clock)
        for name in TIMING:
            self.patch(updater, name, getattr(updater, name))
        self.clickhouse = FakeClickHouse(fail='ClickHouse error:\nThe test gave no fake.')
        self.patch(updater.stack, 'sql', lambda *args, **kwargs: self.clickhouse.sql(*args, **kwargs))
        self.patch(updater.stack, 'format_sql', lambda text: self.clickhouse.format(text))
        self.patch(updater.stack, 'container', self.no_container)
        self.patch(updater.stack, 'ENV_FILE', updater.stack.ENV_FILE)

    @staticmethod
    def no_container(*args, **kwargs):
        raise AssertionError('A test reached stack.container.')

    def setenv(self, **values):
        for name, value in values.items():
            self.addCleanup(self.restore_env, name, os.environ.get(name))
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value

    @staticmethod
    def restore_env(name, value):
        if value is None:
            os.environ.pop(name, None)
        else:
            os.environ[name] = value

    def patch(self, owner, name, value):
        self.addCleanup(setattr, owner, name, getattr(owner, name))
        setattr(owner, name, value)

    def service_calls(self):
        return self.calls_file.read_text().splitlines() if self.calls_file.exists() else []

    def fake_clock(self, start=1_800_000_000_000):
        self.now = [start]
        self.patch(updater, 'clock', lambda: self.now[0])

    def start_app(self, key=KEY):
        app = FakeApp(key)
        self.addCleanup(app.close)
        return app

    def lock_is_taken(self):
        try:
            os.close(updater.cli().take_lock('test', wait=0))
            return False
        except SystemExit:
            return True


def base_keys():
    """The view keys of Repos.BASE, as idb.view_builds holds them after a rebuild of that version."""
    files = sorted(path for path in Repos.BASE if updater.SQL_FILE.fullmatch(path))
    saved = updater.stack.format_sql
    updater.stack.format_sql = fake_format
    try:
        return updater.stack.view_keys(Repos.BASE.__getitem__, files, ['parts', 'usage', 'links'])
    finally:
        updater.stack.format_sql = saved


SQUASH_BODY = '''* Capture Pi sessions in the collector

Pi is a new harness. The collector reads its files.

* Add Pi to the views
* Say it in plain words
'''


class ReportTest(Sandbox):
    """build_report gives each field of C3 on invented git repositories."""

    def setUp(self):
        super().setUp()
        self.repos = Repos(self.tmp / 'repos')
        self.clickhouse = FakeClickHouse(stored=base_keys())
        self.fake_clock()

    def report(self, check_id=None):
        return updater.build_report(self.repos.work, check_id)

    def test_each_field_with_the_3_kinds_of_commit(self):
        r = self.repos
        r.commit('Fix a typo in the guide', {'docs/guide.md': 'Guide\n'})
        r.merge(7, {'app/button.ts': 'button\n'}, body='Add the update button\n\nThe rail shows it.', email='bob@example.com')
        r.merge(8, {'stack/sql/mv/usage.sql': 'SELECT 20 AS b FROM __SRC__'}, email='cy@example.com')
        r.commit('Capture Pi sessions (#9)', {'bin/idb': "VERSION = '0.7.0'\n", 'scripts/tool.py': 'x = 1\n'}, body=SQUASH_BODY, email='dee@example.com')
        r.publish('Speed up the sweep', {'bin/helper.py': 'x = 2\n'}, email='Ann@Example.com')
        report = self.report(check_id='check-1')
        dates = git(r.work, 'log', '--first-parent', '--format=%cI', 'HEAD..@{u}').split()
        self.assertEqual(report['highlights'], [
            {'title': 'Capture Pi sessions', 'number': 9, 'parts': ['collector', 'install'], 'date': dates[1], 'items': [
                {'title': 'Capture Pi sessions in the collector', 'text': 'Pi is a new harness.'},
                {'title': 'Add Pi to the views', 'text': ''},
                {'title': 'Say it in plain words', 'text': ''}]},
            {'title': 'Merge pull request #8 from example/pr-8', 'number': 8, 'parts': ['database'], 'date': dates[2], 'items': []},
            {'title': 'Add the update button', 'number': 7, 'parts': ['app'], 'date': dates[3], 'items': []},
            {'title': 'Speed up the sweep', 'number': None, 'parts': ['collector'], 'date': dates[0], 'items': []},
        ])
        self.assertEqual({key: report[key] for key in ('checkedAt', 'checkId', 'fetchedAt', 'fetchError', 'state', 'reasonCode', 'branch',
                                                         'upstream', 'behind', 'ahead', 'changes', 'more', 'authors', 'compareUrl', 'conflicts')},
                         {'checkedAt': self.now[0], 'checkId': 'check-1', 'fetchedAt': None, 'fetchError': None, 'state': 'available',
                          'reasonCode': None, 'branch': 'main', 'upstream': 'origin/main', 'behind': 7, 'ahead': 0, 'changes': 5,
                          'more': 1, 'authors': 4, 'compareUrl': None, 'conflicts': []})
        self.assertEqual(report['current'], {'sha': r.sha('HEAD'), 'date': git(r.work, 'log', '-1', '--format=%cI', 'HEAD').strip()})
        self.assertEqual(report['latest'], {'sha': r.sha('@{u}'), 'date': dates[0]})
        self.assertEqual(report['impact'], {'app': True, 'database': True, 'views': ['usage'], 'storedLines': 5,
                                            'collector': {'from': None, 'to': '0.7.0'}})
        self.assertEqual(set(self.clickhouse.timeouts), {60})

    def test_highlight_limits(self):
        r = self.repos
        for number in range(101, 132):
            r.commit(f'Change {number} (#{number})', {'app/x.ts': f'{number}\n'})
        long_items = ''.join(f'* {"T" * 220}\n\n{"word " * 80}end.\n\n' for _ in range(10))
        r.publish('B' * 250 + ' (#132)', {'app/x.ts': 'last\n'}, body=long_items)
        report = self.report()
        self.assertEqual((len(report['highlights']), report['changes'], report['more']), (30, 32, 2))
        first = report['highlights'][0]
        self.assertEqual((first['number'], len(first['title']), len(first['items'])), (132, 200, 8))
        self.assertEqual({(len(item['title']), len(item['text'])) for item in first['items']}, {(200, 300)})
        self.assertNotIn(101, [highlight['number'] for highlight in report['highlights']])

    def test_fit_removes_highlights_from_the_end_until_the_report_is_under_200_kib(self):
        emoji = '\U0001F600'
        highlight = {'title': emoji * 200, 'number': 1, 'parts': ['app'], 'date': 'd',
                     'items': [{'title': emoji * 200, 'text': emoji * 300}] * 8}
        report = updater.fit({'changes': 40, 'more': 0, 'highlights': [dict(highlight, number=n) for n in range(30)]})
        self.assertLess(len(json.dumps(report).encode()), 200 * 1024)
        self.assertTrue(0 < len(report['highlights']) < 30)
        self.assertEqual(report['highlights'][0]['number'], 0)
        self.assertEqual(report['more'], 40 - len(report['highlights']))

    def test_compare_url_names_a_github_repository_only(self):
        r = self.repos
        r.publish('Change the app', {'app/x.ts': '1\n'})
        current, latest = r.sha('HEAD'), r.sha('@{u}')
        for url in ('https://github.com/example/intellagents.git', 'git@github.com:example/intellagents.git',
                    'ssh://git@github.com/example/intellagents', 'https://token@github.com/example/intellagents/'):
            git(r.work, 'remote', 'set-url', 'origin', url)
            self.assertEqual(self.report()['compareUrl'], f'https://github.com/example/intellagents/compare/{current}...{latest}', url)
        for url in ('https://gitlab.com/example/intellagents.git', 'https://github.com.evil.test/example/intellagents.git', str(r.upstream)):
            git(r.work, 'remote', 'set-url', 'origin', url)
            self.assertIsNone(self.report()['compareUrl'], url)

    def test_conflicts_with_an_edited_an_untracked_and_a_renamed_file(self):
        r = self.repos
        odd = 'app/caf\udce9.ts'
        r.commit('Add files', {'app/a.ts': 'a\n', 'docs/old.md': 'old text\n', odd: 'x\n'})
        r.push()
        git(r.work, 'pull', '-q', '--ff-only')
        r.publish('Change files', {'app/a.ts': 'a2\n', 'app/c.ts': 'c\n', 'docs/old.md': None, 'docs/new.md': 'old text\n',
                                   odd: 'y\n', 'app/clean.ts': 'z\n'})
        Repos.write(r.work, {'app/a.ts': 'local\n', 'app/c.ts': 'untracked\n', 'docs/old.md': 'local edit\n', odd: 'local\n',
                             'app/mine.ts': 'not in the update\n'})
        report = self.report()
        self.assertEqual((report['state'], report['reasonCode']), ('blocked', 'conflicts'))
        self.assertEqual(report['conflicts'], ['app/a.ts', 'app/c.ts', odd, 'docs/old.md'])
        self.assertIn('"app/caf\\udce9.ts"', json.dumps(report))

    def test_a_conflict_entry_that_breaks_a_limit_is_left_out_and_the_report_stays_blocked(self):
        r = self.repos
        newline, long_path = 'odd/new\nline.txt', 'deep/' + 'd' * 100 + '/' + 'e' * 100 + '/' + 'f' * 110 + '.txt'
        files = {f'many/f{index:02}.txt': 'u\n' for index in range(25)}
        r.publish('Add many files', {**files, newline: 'u\n', long_path: 'u\n'})
        Repos.write(r.work, {path: 'local\n' for path in [*files, newline, long_path]})
        self.assertEqual(self.report()['conflicts'], [f'many/f{index:02}.txt' for index in range(20)])
        for path in [*files, long_path]:
            (r.work / path).unlink()
        report = self.report()
        self.assertEqual((report['state'], report['reasonCode'], report['conflicts']), ('blocked', 'conflicts', []))

    def test_the_states_and_their_reason_codes(self):
        r = self.repos
        report = self.report()
        self.assertEqual((report['state'], report['reasonCode'], report['behind']), ('current', None, 0))
        r.commit('A local commit', {'app/local.ts': '1\n'}, folder=r.work)
        report = self.report()
        self.assertEqual((report['state'], report['reasonCode'], report['ahead'], report['behind']), ('current', None, 1, 0))
        r.publish('An upstream commit', {'app/up.ts': '1\n'})
        report = self.report()
        self.assertEqual((report['state'], report['reasonCode'], report['ahead'], report['behind']), ('blocked', 'ahead', 1, 1))
        Repos.write(r.work, {'app/up.ts': 'local\n'})
        report = self.report()
        self.assertEqual((report['state'], report['reasonCode'], report['conflicts']), ('blocked', 'ahead', ['app/up.ts']))
        (r.work / 'app/up.ts').unlink()
        git(r.work, 'checkout', '-q', '--detach')
        report = self.report()
        self.assertEqual((report['state'], report['reasonCode'], report['branch'], report['current']['sha']),
                         ('unavailable', 'detached', None, r.sha('HEAD')))
        git(r.work, 'checkout', '-q', '-b', 'local')
        report = self.report()
        self.assertEqual((report['state'], report['reasonCode'], report['branch'], report['upstream'], report['latest']),
                         ('unavailable', 'no-upstream', 'local', None, None))
        plain = self.tmp / 'plain'
        plain.mkdir()
        queries = len(self.clickhouse.queries)
        report = updater.build_report(plain)
        self.assertEqual((report['state'], report['reasonCode'], report['current'], report['impact']['views']),
                         ('unavailable', 'not-git', None, None))
        self.assertEqual(len(self.clickhouse.queries), queries)

    def test_a_fetch_records_its_time_and_a_failed_fetch_keeps_the_old_refs(self):
        r = self.repos
        r.commit('New upstream commit', {'app/x.ts': '1\n'})
        r.push()
        updater.fetch_remote(r.work, 'test-updater')
        report = self.report()
        first = self.now[0]
        self.assertEqual((report['behind'], report['fetchedAt'], report['fetchError']), (1, first, None))
        r.commit('Another upstream commit', {'app/x.ts': '2\n'})
        r.push()
        git(r.work, 'remote', 'set-url', 'origin', str(self.tmp / 'missing.git'))
        self.now[0] += 1000
        updater.fetch_remote(r.work, 'test-updater')
        report = self.report()
        self.assertEqual((report['behind'], report['fetchedAt'], report['state']), (1, first, 'available'))
        self.assertTrue(report['fetchError'].startswith('fatal:'), report['fetchError'])
        self.assertEqual(updater.fetch_info(updater.read_state('test-updater'))['attemptAt'], first + 1000)

    def test_the_lock_is_taken_only_around_git_fetch(self):
        seen, real = [], updater.run_fetch

        def fetch(root, remote):
            seen.append((self.lock_is_taken(), updater.cli().lock_path().read_text().split(' ')[0]))
            return real(root, remote)
        self.patch(updater, 'run_fetch', fetch)
        updater.fetch_remote(self.repos.work, 'test-updater')
        self.assertEqual(seen, [(True, 'updater-fetch')])
        self.assertFalse(self.lock_is_taken())

    def test_another_holder_of_the_lock_means_no_fetch(self):
        holder = updater.cli().take_lock('up', wait=0)
        try:
            with self.assertRaises(updater.LockBusy):
                updater.fetch_remote(self.repos.work, 'test-updater')
        finally:
            os.close(holder)
        self.assertNotIn('fetch', updater.read_state('test-updater'))

    def test_a_slow_fetch_gets_sigterm_then_sigkill(self):
        marker = self.tmp / 'helper.pid'
        slow = self.tmp / 'slow-upload-pack'
        slow.write_text(f'#!/bin/sh\necho $$ > "{marker}"\ntrap "" TERM\nsleep 30\n')
        slow.chmod(0o755)
        git(self.repos.work, 'config', 'remote.origin.uploadpack', str(slow))
        updater.COMMAND_SECONDS, updater.FETCH_KILL_SECONDS = 1, 1
        began = time.monotonic()
        self.assertEqual(updater.run_fetch(self.repos.work, 'origin'), (False, 'git fetch did not end within 1 s.'))
        self.assertLess(time.monotonic() - began, 10)
        pid = int(marker.read_text())
        for _ in range(50):
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                break
            time.sleep(0.05)
        else:
            self.fail('The helper of git fetch still runs after SIGKILL.')

    def test_the_report_leaves_the_git_index_unchanged(self):
        self.repos.publish('Change the app', {'app/main.ts': 'changed\n'})
        Repos.write(self.repos.work, {'app/main.ts': 'local\n'})
        os.utime(self.repos.work / 'README.md', (time.time() + 5, time.time() + 5))
        index = self.repos.work / '.git/index'
        before = (index.read_bytes(), index.stat().st_mtime_ns)
        self.assertEqual(self.report()['conflicts'], ['app/main.ts'])
        self.assertEqual((index.read_bytes(), index.stat().st_mtime_ns), before)

    def test_views_come_from_the_texts_after_the_pull(self):
        r = self.repos
        r.publish('Change the SQL', {'stack/sql/001-schema.sql': Repos.BASE['stack/sql/001-schema.sql'].replace('x * 2', 'x * 3'),
                                     'stack/sql/mv/fresh.sql': 'SELECT 9 AS f FROM __SRC__', 'stack/sql/mv/links.sql': None})
        Repos.write(r.work, {'stack/sql/mv/usage.sql': 'SELECT 22 AS b FROM __SRC__ -- a local edit'})
        report = self.report()
        self.assertEqual(report['state'], 'available')
        self.assertEqual(report['impact']['views'], ['parts', 'usage', 'fresh'])

    def test_no_stored_line_gives_an_empty_view_list(self):
        self.clickhouse.lines = 0
        self.repos.publish('Change a view', {'stack/sql/mv/usage.sql': 'SELECT 20 AS b FROM __SRC__'})
        impact = self.report()['impact']
        self.assertEqual((impact['views'], impact['storedLines'], self.clickhouse.format_calls), ([], 0, 0))

    def test_a_new_db_image_gives_no_view_list(self):
        compose = Repos.BASE['compose.yaml']
        self.repos.publish('Change the app image', {'compose.yaml': compose.replace('app:local', 'app:next'),
                                                    'stack/sql/mv/usage.sql': 'SELECT 20 AS b FROM __SRC__'})
        self.assertEqual(self.report()['impact']['views'], ['usage'])
        self.repos.publish('Change the db image', {'compose.yaml': compose.replace('server:1', 'server:2')})
        impact = self.report()['impact']
        self.assertEqual((impact['views'], impact['storedLines']), (None, 5))

    def test_a_clickhouse_or_formatter_error_gives_null_and_never_stops_the_report(self):
        self.repos.publish('Change a view', {'stack/sql/mv/usage.sql': 'SELECT 20 AS b FROM __SRC__'})
        self.clickhouse.fail = 'ClickHouse did not answer within 60 s.'
        report = self.report()
        self.assertEqual((report['state'], report['impact']['views'], report['impact']['storedLines']), ('available', None, None))
        self.clickhouse.fail, self.clickhouse.format_error = None, 'ClickHouse error:\nCode: 62. Syntax error.'
        impact = self.report()['impact']
        self.assertEqual((impact['views'], impact['storedLines']), (None, None))

    def test_the_collector_change(self):
        collector = self.home / '.local/share/intellagents/collector'
        self.repos.publish('A new collector', {'bin/idb': "VERSION = '0.7.0'\n"})
        self.assertEqual(self.report()['impact']['collector'], {'from': None, 'to': '0.7.0'})
        collector.parent.mkdir(parents=True)
        collector.write_text("#!/usr/bin/env python3\nVERSION = '0.6.0'\n")
        self.assertEqual(self.report()['impact']['collector'], {'from': '0.6.0', 'to': '0.7.0'})
        updater.write_flags('test-updater', ['--no-capture'])
        self.assertIsNone(self.report()['impact']['collector'])
        updater.write_flags('test-updater', [])
        collector.write_text("VERSION = '0.7.0'\n")
        self.assertIsNone(self.report()['impact']['collector'])


class FilesTest(Sandbox):
    """The state file, the flags file and the settings of `.env`."""

    def test_the_state_file_has_mode_0600_and_holds_ascii_json(self):
        path = updater.state_path('p')
        path.parent.mkdir(parents=True)
        path.write_text('{}')
        path.chmod(0o644)
        updater.update_state('p', lambda state: state.update(job={'logTail': ['caf\udce9', 'café']}))
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.assertIn('caf\\udce9', path.read_bytes().decode('ascii'))
        self.assertEqual(updater.read_state('p')['job']['logTail'], ['caf\udce9', 'café'])
        self.assertEqual([p.name for p in path.parent.iterdir()], ['updater-p.json'])
        for text in ('not json', '[1, 2]'):
            path.write_text(text)
            self.assertEqual(updater.read_state('p'), {})

    def test_the_flags_file(self):
        self.assertIsNone(updater.read_flags('p'))
        updater.write_flags('p', ['--no-telemetry', '--no-capture', '--events'])
        self.assertEqual(updater.read_flags('p'), ['--no-capture', '--no-telemetry'])
        self.assertEqual(updater.flags_path('p').stat().st_mode & 0o777, 0o600)
        updater.flags_path('p').write_text('{"flags": ["--no-capture"')
        self.assertIsNone(updater.read_flags('p'))
        updater.flags_path('p').write_text('{"flags": ["--rm", "--no-capture"]}')
        self.assertEqual(updater.read_flags('p'), ['--no-capture'])

    def test_the_update_check_value_rule(self):
        for value in ('off', '"off"', 'OFF', 'off # no fetch', '"off" # no fetch', "'Off'", ' off '):
            self.assertFalse(updater.update_check_on(value), value)
        for value in (None, '', 'on', 'yes', 'offline', '#off'):
            self.assertTrue(updater.update_check_on(value), value)

    def test_the_key_rule_and_a_missing_env(self):
        root = self.tmp / 'install'
        root.mkdir()
        self.assertIsNone(updater.read_config(root))
        for key in ('', 'k' * 31):
            write_env(root, key=key)
            self.assertIsNone(updater.read_config(root), key)
        write_env(root, key='k' * 32, extra='INTELLAGENTS_UPDATE_CHECK="off" # no fetch\n')
        self.assertEqual(updater.read_config(root), ('test-updater', '127.0.0.1:1', 'k' * 32, False))


class ExchangeTest(Sandbox):
    """The signed requests of C2 and the check of each answer signature."""

    def setUp(self):
        super().setUp()
        self.app = self.start_app()
        self.root = self.tmp / 'install'
        self.root.mkdir()
        write_env(self.root, port=self.app.port, extra='EXPLORER_PASSWORD=explorer-secret-value-0123456789\n')
        self.updater = updater.Updater(self.root, exit=self.fail, sleep=self.fail)
        self.config = updater.read_config(self.root)
        updater.REQUEST_SECONDS = 0.5

    def test_each_request_is_signed_with_the_key_of_env_and_a_new_n(self):
        for _ in range(3):
            self.assertEqual(self.updater.poll_once(), updater.POLL_SECONDS)
        self.assertIsNotNone(self.updater.post(self.config, REPORT, {'state': 'current'}))
        self.assertEqual(len(self.app.requests), 4)
        self.assertEqual(len({request['n'] for request in self.app.requests if request['n']}), 4)
        for request in self.app.requests:
            raw = (request['head'] + request['body'].decode()).lower()
            self.assertNotIn('authorization', raw)
            self.assertNotIn(KEY.lower(), raw)
            self.assertNotIn('explorer-secret-value', raw)
            self.assertIn('content-type: application/json', raw)

    def test_a_signed_answer_is_used(self):
        self.app.plan(POLL, {'body': {'request': {'id': 'r-1', 'kind': 'check'}, 'needReport': True}})
        self.updater.poll_once()
        self.assertEqual(self.updater.queue.get_nowait(), ('check', 'r-1'))
        self.assertTrue(self.updater.need_report)
        self.assertTrue(self.updater.answered)

    def test_an_answer_without_a_valid_signature_starts_nothing(self):
        other = self.start_app()
        bodies = [{'request': {'id': 'u-1', 'kind': 'update'}, 'needReport': False},
                  {'request': {'id': 'c-1', 'kind': 'check'}, 'needReport': False},
                  {'request': None, 'needReport': True}]
        cases = [{'kind': kind, 'body': body} for kind in ('unsigned', 'wrong', 'replay') for body in bodies]
        cases += [{'kind': 'redirect', 'to': f'http://127.0.0.1:{other.port}{POLL}'}, {'kind': 'large'}, {'kind': 'reset'},
                  {'kind': 'html'}, {'kind': 'hang'}, {'status': 404, 'body': {'error': 'x'}}]
        self.app.plan(POLL, {})
        self.updater.poll_once()
        for case in cases:
            self.app.plan(POLL, case)
            began = time.monotonic()
            delay = self.updater.poll_once()
            self.assertLess(time.monotonic() - began, 5, case)
            self.assertFalse(self.updater.answered, case)
            self.assertGreaterEqual(delay, updater.POLL_SECONDS, case)
        self.assertTrue(self.updater.queue.empty())
        self.assertFalse(self.updater.need_report)
        self.assertEqual(other.requests, [])
        self.assertEqual(self.updater.poll_once(), updater.POLL_SECONDS)
        self.assertTrue(self.updater.answered)

    def test_the_wait_doubles_up_to_60_s_and_stays_5_s_during_a_job(self):
        waits = []
        for _ in range(7):
            self.app.plan(POLL, {'kind': 'unsigned'})
            waits.append(self.updater.poll_once())
        self.assertEqual(waits, [5, 10, 20, 40, 60, 60, 60])
        self.updater.running = True
        self.app.plan(POLL, {'kind': 'unsigned'})
        self.assertEqual(self.updater.poll_once(), 5)

    def test_a_401_writes_one_log_line_with_repr_and_at_most_200_characters(self):
        write_env(self.root, port=self.app.port, key='z' * 40)
        self.updater.poll_once()
        self.assertEqual([line for line in self.logs if '401' in line],
                         ["The app refused a request with 401: '{\"error\":\"The signature is not valid.\"}'"])

    def test_an_empty_or_short_key_sends_nothing_and_acts_on_nothing(self):
        for key in ('', 'short-key'):
            write_env(self.root, port=self.app.port, key=key)
            self.assertEqual(self.updater.poll_once(), updater.CONFIG_SECONDS)
            self.updater.need_report = True
            self.updater.work_tick(('check', 'c-9'))
        self.assertEqual(self.app.requests, [])
        self.assertEqual(updater.read_state('test-updater'), {})


class UpdaterLoopTest(Sandbox):
    """The rules of the work thread with a fake clock: the timed fetch, the reports and the requests."""

    def setUp(self):
        super().setUp()
        self.app = self.start_app()
        self.repos = Repos(self.tmp / 'repos', port=self.app.port)
        self.clickhouse = FakeClickHouse(stored=base_keys())
        self.fake_clock()
        self.fetches = []
        real = updater.run_fetch

        def counted(root, remote):
            self.fetches.append(self.now[0])
            return real(root, remote)
        self.patch(updater, 'run_fetch', counted)
        updater.POLL_SECONDS = 0
        self.updater = updater.Updater(self.repos.work, exit=self.fail, sleep=self.fail)
        self.updater.start(updater.read_config(self.repos.work))

    def tick(self, item=None):
        self.updater.work_tick(item)

    def no_timed_fetch(self):
        write_env(self.repos.work, port=self.app.port, extra='INTELLAGENTS_UPDATE_CHECK=off\n')

    def test_the_timed_fetch_runs_every_6_hours_while_the_app_answers(self):
        self.tick()
        self.assertEqual(self.fetches, [])
        self.updater.poll_once()
        self.tick()
        self.tick()
        self.now[0] += updater.FETCH_EVERY_MS - 1
        self.tick()
        self.assertEqual(len(self.fetches), 1)
        self.now[0] += 1
        self.tick()
        self.assertEqual(len(self.fetches), 2)

    def test_the_check_setting_turns_the_timed_fetch_off(self):
        self.updater.poll_once()
        self.no_timed_fetch()
        self.tick()
        self.assertEqual(self.fetches, [])
        write_env(self.repos.work, port=self.app.port, extra='INTELLAGENTS_UPDATE_CHECK=on\n')
        self.tick()
        self.assertEqual(len(self.fetches), 1)

    def test_no_timed_fetch_while_the_app_does_not_answer_or_the_lock_is_taken(self):
        self.app.plan(POLL, {'kind': 'unsigned'})
        self.updater.poll_once()
        self.tick()
        self.assertEqual(self.fetches, [])
        self.updater.poll_once()
        holder = updater.cli().take_lock('up', wait=0)
        try:
            self.tick()
        finally:
            os.close(holder)
        self.assertEqual((self.fetches, updater.read_state('test-updater').get('fetch')), ([], None))
        self.tick()
        self.assertEqual(len(self.fetches), 1)

    def test_a_failed_fetch_does_not_fetch_again_in_the_next_loop(self):
        git(self.repos.work, 'remote', 'set-url', 'origin', str(self.tmp / 'missing.git'))
        self.updater.poll_once()
        self.tick()
        self.tick()
        self.assertEqual(len(self.fetches), 1)
        self.assertTrue(self.app.reports[-1]['fetchError'].startswith('fatal:'))

    def test_a_new_report_goes_out_at_start_and_when_head_changes(self):
        self.tick()
        self.tick()
        self.assertEqual(len(self.app.reports), 1)
        self.repos.commit('A local commit', {'app/local.ts': '1\n'}, folder=self.repos.work)
        self.tick()
        self.assertEqual((len(self.app.reports), self.app.reports[-1]['ahead']), (2, 1))

    def test_need_report_makes_a_report_but_not_again_after_a_signed_400(self):
        self.no_timed_fetch()
        self.tick()
        self.app.plan(POLL, {'body': {'request': None, 'needReport': True}})
        self.updater.poll_once()
        self.app.plan(REPORT, {'status': 400, 'body': {'error': 'The report field "state" must be a string.'}})
        self.tick()
        self.assertEqual(len(self.app.reports), 2)
        self.assertIn('The app refused the report: \'The report field "state" must be a string.\'', self.logs)
        self.app.plan(POLL, {'body': {'request': None, 'needReport': True}})
        self.updater.poll_once()
        self.tick()
        self.assertEqual(len(self.app.reports), 2)
        self.repos.commit('A local commit', {'app/local.ts': '1\n'}, folder=self.repos.work)
        self.tick()
        self.assertEqual(len(self.app.reports), 3)

    def test_an_unsigned_400_or_413_does_not_stop_the_reports(self):
        self.no_timed_fetch()
        for status in (400, 413):
            self.app.plan(REPORT, {'kind': 'unsigned', 'status': status, 'body': {'error': 'x'}})
        for _ in range(3):
            self.tick()
        self.assertEqual(len(self.app.reports), 3)

    def test_a_check_request_sends_a_report_with_its_check_id(self):
        self.no_timed_fetch()
        self.tick()
        self.repos.commit('New upstream commit', {'app/x.ts': '1\n'})
        self.repos.push()
        self.app.plan(POLL, {'body': {'request': {'id': 'check-1', 'kind': 'check'}, 'needReport': False}})
        self.updater.poll_once()
        self.tick(self.updater.queue.get_nowait())
        report = self.app.reports[-1]
        self.assertEqual((report['checkId'], report['behind'], report['fetchError'], report['fetchedAt']), ('check-1', 1, None, self.now[0]))
        self.app.plan(POLL, {'body': {'request': {'id': 'check-1', 'kind': 'check'}, 'needReport': False}})
        self.updater.poll_once()
        self.assertTrue(self.updater.queue.empty())

    def test_a_check_while_the_lock_is_taken_sends_the_report_with_the_lock_note(self):
        self.tick()
        holder = updater.cli().take_lock('up', wait=0)
        try:
            self.tick(('check', 'check-2'))
        finally:
            os.close(holder)
        report = self.app.reports[-1]
        self.assertEqual((report['checkId'], report['fetchError']), ('check-2', updater.LOCK_BUSY))
        self.assertEqual(self.fetches, [])


class StartTest(Sandbox):
    """The start rules of the updater."""

    def setUp(self):
        super().setUp()
        self.root = self.tmp / 'install'
        self.root.mkdir()
        write_env(self.root)
        self.fake_clock(int(time.time() * 1000))

    def start(self, state, started, **over):
        job = {'id': 'job-1', 'state': state, 'startedAt': started, 'finishedAt': None, 'steps': {}, 'error': None, 'code': None, 'logTail': [], **over}
        updater.update_state('test-updater', lambda data: data.update(job=job))
        instance = updater.Updater(self.root, exit=self.fail, sleep=self.fail)
        instance.start(updater.read_config(self.root))
        self.assertEqual(updater.read_state('test-updater')['job'], instance.job)
        return instance.job

    def test_the_start_rules_for_the_last_job(self):
        updater.write_flags('test-updater', [])
        changed = updater.flags_path('test-updater').stat().st_mtime * 1000
        for state in ('done', 'failed', 'running'):
            self.assertIsNone(self.start(state, changed - 1000), state)
        job = self.start('running', self.now[0] + 1000)
        self.assertEqual((job['state'], job['finishedAt'], job['error']), ('failed', self.now[0], 'The updater stopped during the update.'))
        for state in ('done', 'failed'):
            self.assertEqual(self.start(state, self.now[0] + 1000, finishedAt=self.now[0] + 2000, code=0)['state'], state)

    def test_serve_waits_for_env_and_a_long_key(self):
        empty = self.tmp / 'empty'
        empty.mkdir()
        waits = []

        def sleep(seconds):
            waits.append(seconds)
            if len(waits) == 2:
                raise Stop()
        with self.assertRaises(Stop):
            updater.Updater(empty, exit=self.fail, sleep=sleep).serve()
        self.assertEqual(waits, [60, 60])
        self.assertEqual(len([line for line in self.logs if line.startswith('Waiting for')]), 1)


FAKE_COMMAND = r'''#!/usr/bin/env python3
import json, os, sys, time
from pathlib import Path
Path(os.environ['FAKE_RECORD']).write_text(json.dumps({
    'argv': sys.argv[1:], 'job': os.environ.get('INTELLAGENTS_UPDATER_JOB'), 'unbuffered': os.environ.get('PYTHONUNBUFFERED'),
    'stdin': sys.stdin.read(), 'cwd': os.getcwd()}))
for item in json.loads(os.environ['FAKE_SCRIPT']):
    kind, value = item[0], item[1]
    if kind == 'event':
        print('@intellagents-event ' + json.dumps(value, separators=(',', ':')), flush=True)
    elif kind == 'line':
        print(value, flush=True)
    elif kind == 'stderr':
        print(value, file=sys.stderr, flush=True)
    elif kind == 'hex':
        sys.stdout.buffer.write(bytes.fromhex(value))
        sys.stdout.flush()
    elif kind == 'sleep':
        time.sleep(value)
sys.exit(int(os.environ.get('FAKE_CODE', '0')))
'''

EVENTS = [{'step': 'fetch', 'state': 'running'}, {'step': 'fetch', 'state': 'done', 'to': 'abc1234'},
          {'step': 'build', 'state': 'running'}, {'step': 'build', 'state': 'done'},
          {'step': 'migrate', 'state': 'running'}, {'step': 'migrate', 'state': 'done'},
          {'step': 'collector', 'state': 'skipped'}, {'step': 'rebuild', 'state': 'skipped'}]


class UpdaterJobTest(Sandbox):
    """An update job with a fake `intellagents` command and the 2 threads of the updater."""

    def setUp(self):
        super().setUp()
        self.app = self.start_app()
        self.root = self.tmp / 'install'
        self.root.mkdir()
        write_env(self.root, port=self.app.port)
        (self.root / 'intellagents').write_text(FAKE_COMMAND)
        self.record = self.tmp / 'command.json'
        self.setenv(FAKE_RECORD=str(self.record), FAKE_CODE='0', FAKE_SCRIPT='[]')
        for name, value in (('POLL_SECONDS', 0.05), ('MIN_POLL_GAP_SECONDS', 0.01), ('WORK_SECONDS', 0.05), ('POST_WAIT_SECONDS', 5)):
            setattr(updater, name, value)
        self.exits, self.sleeps, self.exited = [], [], threading.Event()

    def end(self, code):
        self.exits.append(code)
        self.exited.set()
        raise Stop()

    def make(self):
        instance = updater.Updater(self.root, exit=self.end, sleep=self.sleeps.append)
        instance.start(updater.read_config(self.root))
        return instance

    def run_job(self, *items, code=0, until=None, flags=(), polls=()):
        """Write the flags file (unless `flags` is None), deliver an update request, then answer the next polls with `polls`.
        Both threads run until the job exits."""
        if flags is not None:
            updater.write_flags('test-updater', list(flags))
        os.environ['FAKE_SCRIPT'], os.environ['FAKE_CODE'] = json.dumps(items), str(code)
        self.app.plan(POLL, {'body': {'request': {'id': 'job-1', 'kind': 'update'}, 'needReport': False}}, *polls)
        instance = self.make()
        threads = [threading.Thread(target=instance.guarded, args=(loop,), daemon=True) for loop in (instance.post_loop, instance.work_loop)]
        for thread in threads:
            thread.start()
        try:
            self.assertTrue((until or (lambda: self.exited.wait(20)))(), 'The updater did not reach the expected point within the time limit.')
        finally:
            instance.stop()
            for thread in threads:
                thread.join(10)
        return self.app.jobs()[-1]

    def test_an_update_posts_running_first_then_each_step_and_ends_with_the_code_the_log_tail_a_report_and_exit_0(self):
        items = []
        for event in EVENTS:
            items += [['event', event], ['sleep', 0.15]]
            if event == EVENTS[1]:
                items += [['line', 'Already up to date.'], ['hex', '6261642062797465733a20ff0a'], ['stderr', 'a warning on stderr']]
        final = self.run_job(*items, flags=['--no-telemetry'])
        self.assertEqual(self.exits, [0])
        jobs = self.app.jobs()
        self.assertEqual({key: jobs[0][key] for key in ('id', 'state', 'steps', 'logTail', 'finishedAt', 'code')},
                         {'id': 'job-1', 'state': 'running', 'steps': {}, 'logTail': [], 'finishedAt': None, 'code': None})
        for event in EVENTS:
            fields = {key: value for key, value in event.items() if key != 'step'}
            self.assertTrue(any(job['steps'].get(event['step']) == fields for job in jobs), event)
        self.assertEqual((final['state'], final['code'], final['error']), ('done', 0, None))
        self.assertEqual(final['logTail'], ['Already up to date.', 'bad bytes: �', 'a warning on stderr'])
        self.assertGreaterEqual(self.app.reports[-1]['checkedAt'], final['finishedAt'])
        self.assertEqual(json.loads(self.record.read_text()), {'argv': ['update', '--events', '--no-open', '--no-telemetry'], 'job': 'job-1',
                                                               'unbuffered': '1', 'stdin': '', 'cwd': str(self.root)})
        self.assertEqual(updater.read_state('test-updater')['job'], final)

    def test_a_missing_flags_file_fails_the_job(self):
        job = self.run_job(flags=None, until=lambda: UpdaterJobTest.wait_for(lambda: any(job['state'] == 'failed' for job in self.app.jobs())))
        self.assertEqual((job['state'], job['error'], job['code']), ('failed', 'Run ./intellagents up once in a terminal.', None))
        self.assertFalse(self.record.exists())
        self.assertEqual(self.exits, [])

    def test_a_failed_job_gives_the_message_of_the_failed_step_or_the_exit_code(self):
        job = self.run_job(['event', EVENTS[0]], ['event', EVENTS[1]], code=3)
        self.assertEqual((job['state'], job['error'], job['code']), ('failed', 'The update command ended with code 3.', 3))
        self.exited.clear()
        job = self.run_job(['event', {'step': 'build', 'state': 'failed', 'message': 'The containers did not start.'}], code=1)
        self.assertEqual((job['state'], job['error'], job['code']), ('failed', 'The containers did not start.', 1))

    def test_a_step_with_no_output_keeps_the_polls_going(self):
        self.run_job(['event', {'step': 'build', 'state': 'running'}], ['sleep', 1.5], ['event', {'step': 'build', 'state': 'done'}])
        self.assertGreaterEqual(len([job for job in self.app.jobs() if job['steps'].get('build') == {'state': 'running'}]), 8)

    def test_a_reset_or_html_does_not_stop_the_updater_during_a_job(self):
        job = self.run_job(['event', EVENTS[0]], ['sleep', 0.5], ['event', EVENTS[1]], ['sleep', 0.5], ['event', EVENTS[2]],
                           polls=[{}, {'kind': 'reset'}, {'kind': 'html'}, {'kind': 'reset'}, {'kind': 'html'}])
        self.assertEqual((self.exits, job['state']), ([0], 'done'))

    def test_an_exception_in_a_thread_ends_the_process_with_code_0_after_30_s(self):
        instance = self.make()

        def broken():
            raise RuntimeError('a bug')
        with self.assertRaises(Stop):
            instance.guarded(broken)
        self.assertEqual((self.sleeps, self.exits), ([30], [0]))
        self.assertTrue(any('RuntimeError: a bug' in line for line in self.logs))

        def broken_report(*args, **kwargs):
            raise SystemExit('git broke')
        self.patch(updater, 'build_report', broken_report)
        instance.work_tick()
        self.assertTrue(any('The report failed' in line for line in self.logs))

    def test_the_log_tail_keeps_its_limits(self):
        instance = self.make()
        instance.job = {'logTail': []}
        for index in range(300):
            instance.add_log(f'line {index}')
        self.assertEqual(instance.job['logTail'], [f'line {index}' for index in range(100, 300)])
        instance.add_log('x' * 900)
        self.assertEqual(len(instance.job['logTail'][-1]), 500)
        for _ in range(200):
            instance.add_log('\U0001F600' * 500)
        self.assertLess(len(json.dumps(instance.job['logTail']).encode()), 64 * 1024)

    @staticmethod
    def wait_for(check, seconds=20):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            if check():
                return True
            time.sleep(0.05)
        return False


class UpdaterInstallTest(Sandbox):
    """install and remove with stub `systemctl` and `launchctl`."""

    def setUp(self):
        super().setUp()
        self.root = self.tmp / 'my 100% $HOME checkout'
        self.root.mkdir()
        self.python = '/opt/my python/bin/python3'
        self.real_load = updater.load
        idb = types.SimpleNamespace(stable_python=lambda: self.python, SERVICE_PATH=self.real_load('bin/idb').SERVICE_PATH)
        self.patch(updater, 'load', lambda path: idb if path == 'bin/idb' else self.real_load(path))
        self.patch(platform, 'system', lambda: 'Linux')

    def unit(self, project='p'):
        return updater.unit_path(project).read_text()

    def test_the_linux_unit_with_escaping_and_the_environment(self):
        sock = self.tmp / 'run' / 'ssh-agent.sock'
        self.setenv(DOCKER_HOST='tcp://docker$host%:2375', DOCKER_CONTEXT='colima', SSH_AUTH_SOCK=str(sock),
                    PATH=f'{self.stubs}:/usr/bin:/bin:/usr/bin')
        updater.install(self.root, 'p')
        unit = self.unit()
        path = ':'.join(dict.fromkeys(f'{self.stubs}:/usr/bin:/bin:{self.real_load("bin/idb").SERVICE_PATH}'.split(':')))
        self.assertIn('\nExecStart="/opt/my python/bin/python3" "' + str(self.tmp).replace('%', '%%').replace('$', '$$')
                      + '/my 100%% $$HOME checkout/intellagents" updater\n', unit)
        for line in ('Restart=always', 'RestartSec=5', 'RestartPreventExitStatus=2', f'Environment="PATH={path}"',
                     'Environment="DOCKER_HOST=tcp://docker$host%%:2375"', 'Environment="DOCKER_CONTEXT=colima"',
                     f'Environment="SSH_AUTH_SOCK={sock}"', 'Environment="GIT_TERMINAL_PROMPT=0"', '[Install]', 'WantedBy=default.target'):
            self.assertIn('\n' + line + '\n', unit)
        self.assertEqual(self.service_calls(), ['systemctl --user daemon-reload', 'systemctl --user enable --now p-updater.service',
                                                'systemctl --user restart p-updater.service'])
        self.setenv(SSH_AUTH_SOCK=str(self.tmp / 'elsewhere.sock'))
        updater.install(self.root, 'p')
        self.assertNotIn('SSH_AUTH_SOCK', self.unit())

    def test_quotes_and_backslashes_are_escaped(self):
        self.assertEqual(updater.systemd_quote('a "b" \\c $d %e', True), '"a \\"b\\" \\\\c $$d %%e"')
        self.assertEqual(updater.systemd_quote('a "b" \\c $d %e', False), '"a \\"b\\" \\\\c $d %%e"')

    def test_restart_false_writes_the_unit_and_starts_nothing(self):
        updater.install(self.root, 'p', restart=False)
        self.assertTrue(updater.unit_path('p').exists())
        self.assertEqual(self.service_calls(), ['systemctl --user daemon-reload'])

    def test_a_failing_service_manager_raises_with_the_first_error_line(self):
        self.setenv(STUB_SYSTEMCTL_CODE='1')
        with self.assertRaises(SystemExit) as raised:
            updater.install(self.root, 'p')
        self.assertEqual(str(raised.exception), 'systemctl --user daemon-reload ended with code 1.')

    def test_remove_stops_and_deletes_the_service_and_its_2_state_files_also_when_systemctl_fails(self):
        for setting in ({}, {'STUB_SYSTEMCTL_CODE': '1'}, {'PATH': str(self.tmp / 'run')}):
            self.setenv(**setting)
            updater.unit_path('p').parent.mkdir(parents=True, exist_ok=True)
            updater.unit_path('p').write_text('[Unit]\n')
            updater.write_flags('p', [])
            updater.update_state('p', lambda state: None)
            self.calls_file.unlink(missing_ok=True)
            updater.remove('p')
            for path in (updater.unit_path('p'), updater.flags_path('p'), updater.state_path('p')):
                self.assertFalse(path.exists(), (setting, path))
            if not setting:
                self.assertEqual(self.service_calls(), ['systemctl --user disable --now p-updater.service', 'systemctl --user daemon-reload'])

    def test_the_macos_agent(self):
        self.patch(platform, 'system', lambda: 'Darwin')
        self.setenv(SSH_AUTH_SOCK=str(self.tmp / 'run' / 'agent.sock'))
        updater.install(self.root, 'p')
        data = plistlib.loads(updater.plist_path('p').read_bytes())
        log = str(self.home / 'Library/Logs/p-updater.log')
        self.assertEqual({key: data[key] for key in ('Label', 'ProgramArguments', 'RunAtLoad', 'KeepAlive', 'StandardOutPath', 'StandardErrorPath')},
                         {'Label': 'local.p.updater', 'ProgramArguments': [self.python, str(self.root / 'intellagents'), 'updater'],
                          'RunAtLoad': True, 'KeepAlive': {'SuccessfulExit': True}, 'StandardOutPath': log, 'StandardErrorPath': log})
        self.assertEqual(sorted(data['EnvironmentVariables']), ['GIT_TERMINAL_PROMPT', 'PATH'])
        plist = str(updater.plist_path('p'))
        self.assertEqual(self.service_calls(), [f'launchctl bootout gui/{os.getuid()} {plist}', f'launchctl bootstrap gui/{os.getuid()} {plist}'])
        self.calls_file.unlink()
        updater.install(self.root, 'p', restart=False)
        self.assertEqual(self.service_calls(), [])
        updater.remove('p')
        self.assertFalse(updater.plist_path('p').exists())
        self.assertEqual(self.service_calls(), [f'launchctl bootout gui/{os.getuid()} {plist}'])

    def test_the_python_comes_from_stable_python_of_bin_idb(self):
        idb = self.real_load('bin/idb')
        self.assertEqual(idb.__spec__.origin, str(ROOT / 'bin/idb'))
        updater.load = self.real_load
        updater.install(self.root, 'p')
        self.assertIn(f'ExecStart={updater.systemd_quote(idb.stable_python(), True)} ', self.unit())


class UpCommandTest(Sandbox):
    """`up`, `demo`, `uninstall`, the `updater` command and the `.env` key of `intellagents` (M4)."""

    def setUp(self):
        super().setUp()
        self.real_load = updater.load
        idb = types.SimpleNamespace(stable_python=lambda: '/usr/bin/python3', SERVICE_PATH='/usr/bin')
        self.patch(updater, 'load', lambda path: idb if path == 'bin/idb' else self.real_load(path))
        self.patch(platform, 'system', lambda: 'Linux')
        self.patch(cli, 'LOCK', None)

    def run_up(self, no_capture=False, no_telemetry=False):
        values = {'IDB_DB_PORT': 1, 'IDB_OTLP_PORT': 2, 'IDB_INGEST_PASSWORD': 'x', 'IDB_PORT': 3, 'COMPOSE_PROJECT_NAME': 'test-up'}
        said, links = [], []
        self.patch(cli, 'start', lambda install, step=None, **kwargs: values)
        self.patch(cli, 'collector', lambda *args, **kwargs: type('Done', (), {'returncode': 0})())
        self.patch(cli, 'setup_link', lambda install, values: links.append(1) or 'http://localhost:3/auth/login?setup=SECRET-TOKEN')
        self.patch(cli, 'say', said.append)
        self.patch(cli, 'open_browser', lambda url: None)
        self.patch(cli.stack, 'stale_views', lambda: ([], {}, None))
        self.patch(cli.stack, 'rebuild_views', lambda names, keys, progress=None: None)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            cli.up(type('Args', (), {'no_capture': no_capture, 'no_telemetry': no_telemetry, 'no_open': True, 'events': False})())
        return said, out.getvalue(), links

    def test_up_writes_the_flags_file_and_installs_and_restarts_the_updater(self):
        said, _, _ = self.run_up(no_capture=True, no_telemetry=True)
        self.assertEqual(updater.read_flags('test-up'), ['--no-capture', '--no-telemetry'])
        self.assertIn(f'ExecStart="/usr/bin/python3" "{cli.ROOT}/intellagents" updater', updater.unit_path('test-up').read_text())
        self.assertIn('systemctl --user restart test-up-updater.service', self.service_calls())
        self.assertIn('Open this link to choose your password. It works once:', said)
        self.assertFalse(any('updater service did not start' in line for line in said))

    def test_up_goes_on_when_the_updater_cannot_be_installed(self):
        self.setenv(STUB_SYSTEMCTL_CODE='1')
        said, _, _ = self.run_up()
        self.assertIn('The updater service did not start: systemctl --user daemon-reload ended with code 1. '
                      'The app cannot update itself on this computer.', said)
        self.assertIn('intellagents is running at http://localhost:3', said)

        def no_python(path):
            raise SystemExit('No Python 3.9 or later was found.')
        self.patch(updater, 'load', no_python)
        said, _, _ = self.run_up()
        self.assertIn('The updater service did not start: No Python 3.9 or later was found. The app cannot update itself on this computer.', said)

    def test_up_in_a_job_keeps_the_flags_file_and_prints_no_setup_link(self):
        updater.write_flags('test-up', ['--no-telemetry'])
        old = time.time() - 3600
        os.utime(updater.flags_path('test-up'), (old, old))
        before = (updater.flags_path('test-up').read_bytes(), updater.flags_path('test-up').stat().st_mtime_ns)
        installs = []
        self.patch(updater, 'install', lambda root, project, restart=True: installs.append((root, project, restart)))
        self.setenv(INTELLAGENTS_UPDATER_JOB='job-7')
        said, out, links = self.run_up()
        self.assertEqual((updater.flags_path('test-up').read_bytes(), updater.flags_path('test-up').stat().st_mtime_ns), before)
        self.assertEqual(installs, [(cli.ROOT, 'test-up', False)])
        self.assertEqual(links, [])
        self.assertNotIn('setup=', out + '\n'.join(said))

    def test_demo_does_not_install_the_updater(self):
        calls = []
        self.patch(updater, 'install', lambda *args, **kwargs: calls.append('install'))
        self.patch(updater, 'write_flags', lambda *args, **kwargs: calls.append('flags'))
        self.patch(cli, 'ROOT', self.tmp / 'checkout')
        self.patch(cli, 'start', lambda install, **kwargs: {'IDB_DB_PORT': 1, 'IDB_INGEST_PASSWORD': 'x', 'IDB_PORT': 3})
        self.patch(cli.stack, 'stale_views', lambda: ([], {}, None))
        self.patch(cli.stack, 'sql', lambda *args, **kwargs: '')
        self.patch(cli.stack, 'rebuild_views', lambda names, keys, progress=None: None)
        self.patch(cli.subprocess, 'run', lambda *args, **kwargs: type('Done', (), {'returncode': 0})())
        self.patch(cli, 'collector', lambda *args, **kwargs: type('Done', (), {'returncode': 0})())
        self.patch(cli, 'setup_link', lambda install, values: 'http://localhost:3')
        self.patch(cli, 'say', lambda text: None)
        with contextlib.redirect_stdout(io.StringIO()):
            cli.demo(type('Args', (), {'remove': False, 'no_open': True})())
        self.assertEqual(calls, [])

    def test_uninstall_removes_the_updater_after_down(self):
        order = []

        class Main:
            project = 'intellagents'

            def run(self, *args, **kwargs):
                order.append(('compose',) + args)

            def read(self):
                return {'COMPOSE_PROJECT_NAME': 'test-up'}
        self.patch(cli, 'MAIN', Main())
        self.patch(cli.subprocess, 'run', lambda args, **kwargs: order.append(tuple(args[-2:])))
        self.patch(updater, 'remove', lambda project: order.append(('remove', project)))
        with contextlib.redirect_stdout(io.StringIO()):
            cli.uninstall(type('Args', (), {'delete_data': False})())
        self.assertEqual(order, [('capture', 'off'), ('compose', 'down'), ('remove', 'test-up')])

    def test_the_updater_command_runs_the_service_without_the_lock(self):
        ran = []
        self.patch(updater, 'run', ran.append)
        self.patch(sys, 'argv', ['intellagents', 'updater'])
        cli.main()
        self.assertEqual((ran, cli.LOCK), ([cli.ROOT], None))

    def test_an_old_env_gets_the_updater_key(self):
        folder = self.tmp / 'checkout'
        folder.mkdir()
        env = folder / '.env'
        old = {'COMPOSE_PROJECT_NAME': 'p', 'TZ': 'UTC', 'ASK_BASE_URL': '', 'IDB_PORT': '7317', 'IDB_DB_PORT': '18123', 'IDB_OTLP_PORT': '14318',
               **{name: f'{name.lower()}-old-value' for name in cli.PASSWORDS if name != 'IDB_UPDATER_PASSWORD'}}
        env.write_text(''.join(f'{key}={value}\n' for key, value in old.items()))
        self.patch(cli, 'ROOT', folder)
        values = cli.Install(env, 'p', {'IDB_PORT': 7317, 'IDB_DB_PORT': 18123, 'IDB_OTLP_PORT': 14318}).ensure()
        self.assertGreaterEqual(len(values['IDB_UPDATER_PASSWORD']), 40)
        self.assertEqual({key: values[key] for key in old}, old)
        self.assertEqual(updater.read_config(folder).key, values['IDB_UPDATER_PASSWORD'])


NODE_SERVER = r'''
const { createApp } = await import(process.env.APP_URL)
const server = createApp({ queriesDir: process.env.DIR, appDir: process.env.DIR, clickhouseUrl: 'http://unused.invalid:8123',
  readerPassword: 'unused-reader', explorerPassword: 'unused-explorer-password', updaterKey: process.env.KEY,
  log: { log() {}, error() {} } })
server.listen(0, '127.0.0.1', () => console.log(server.address().port))
'''


@unittest.skipUnless(shutil.which('node'), 'node is not installed, so the explorer server cannot start')
class InteropTest(Sandbox):
    """The updater against the real server of explorer/lib/app.mjs: both sides of C2 must agree byte for byte."""

    def setUp(self):
        super().setUp()
        folder = self.tmp / 'explorer'
        folder.mkdir()
        self.node = subprocess.Popen(['node', '--input-type=module', '-e', NODE_SERVER], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                     text=True, env={**os.environ, 'APP_URL': (ROOT / 'explorer/lib/app.mjs').as_uri(), 'DIR': str(folder), 'KEY': KEY})
        self.addCleanup(self.stop_node)
        ready, _, _ = select.select([self.node.stdout], [], [], 30)
        if not ready:
            self.fail('The explorer server did not start within 30 s.')
        line = self.node.stdout.readline().strip()
        if not line.isdigit():
            self.fail(f'The explorer server did not start: {line} {self.node.stderr.read() if self.node.poll() is not None else ""}')
        self.port = int(line)

    def stop_node(self):
        self.node.kill()
        self.node.wait()
        self.node.stdout.close()
        self.node.stderr.close()

    def exchange(self, path, payload, key=KEY):
        status, body, signed = updater.send_signed(f'127.0.0.1:{self.port}', key, path, payload)
        return status, signed, json.loads(body)

    def test_a_signed_poll_and_report_get_200_with_a_valid_answer_signature(self):
        self.assertEqual(self.exchange(POLL, {'collector': {'version': '0.6.0'}, 'job': None}),
                         (200, True, {'request': None, 'needReport': True}))
        repos = Repos(self.tmp / 'repos', port=self.port)
        self.clickhouse = FakeClickHouse(stored=base_keys())
        odd = 'app/caf\udce9.ts'
        repos.commit('Add a file (#4)', {odd: 'x\n'}, body='* Add a file\n\nIt has a name that is not UTF-8.\n')
        repos.push()
        git(repos.work, 'pull', '-q', '--ff-only')
        repos.publish('Change the file', {odd: 'y\n', 'app/main.ts': 'z\n'})
        Repos.write(repos.work, {odd: 'local edit\n'})
        report = updater.build_report(repos.work, 'check-1')
        self.assertEqual(report['conflicts'], [odd])
        self.assertEqual(self.exchange(REPORT, report), (200, True, {'ok': True}))
        instance = updater.Updater(repos.work, exit=self.fail, sleep=self.fail)
        instance.job = {'id': 'job-1', 'state': 'running', 'startedAt': updater.clock(), 'finishedAt': None,
                        'steps': {'fetch': {'state': 'done', 'to': 'abc1234'}}, 'error': None, 'code': None, 'logTail': ['caf\udce9 �']}
        self.assertEqual(instance.poll_once(), updater.POLL_SECONDS)
        self.assertTrue(instance.answered)
        self.assertFalse(instance.need_report)

    def test_a_forged_request_gets_401(self):
        status, signed, body = self.exchange(POLL, {'collector': None, 'job': None}, key='forged-key-0123456789abcdef0123456789')
        self.assertEqual((status, signed), (401, False))
        self.assertIn('signature', body['error'])
        root = self.tmp / 'install'
        root.mkdir()
        write_env(root, port=self.port, key='forged-key-0123456789abcdef0123456789')
        instance = updater.Updater(root, exit=self.fail, sleep=self.fail)
        self.assertIsNone(instance.post(updater.read_config(root), POLL, {'collector': None, 'job': None}))
        self.assertTrue(any(line.startswith('The app refused a request with 401: ') for line in self.logs))


if __name__ == '__main__':
    unittest.main()
