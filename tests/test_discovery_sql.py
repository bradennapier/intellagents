"""The one-time ingest default and the ingest rules view (spec settings-onboarding M4, stack/sql/100-discovery.sql).

- The test starts a throwaway container of the compose image with the users and config files of this checkout (test_hidden_projects
  Server). It never connects to an install. It skips when docker cannot start the image.
- It runs the real `migrate` there 2 times for a new install, and 2 times for an install that has stored lines.
"""
import contextlib
import io
import unittest

from test_hidden_projects import Server, stack
from view_fixture import docker_formatter_problem

STORE, WEATHER = '/home/alex/projects/storefront', '/home/alex/projects/weather-cli/src'
"""Invented folders of 2 projects."""


class DiscoverySqlTest(unittest.TestCase):
    server = None
    versions = 0

    @classmethod
    def setUpClass(cls):
        problem = docker_formatter_problem()
        if problem:
            raise unittest.SkipTest(problem)
        cls.server = Server('m4-discovery-test-')
        try:
            stack.sql = lambda query, fmt=None, params=None, timeout=None: cls.server.run(query, fmt=fmt, params=params)
            stack.wait_ready = lambda seconds=120: None
            cls.server.run('CREATE DATABASE IF NOT EXISTS otel; CREATE TABLE IF NOT EXISTS otel.otel_logs (Timestamp DateTime64(9), '
                           'ServiceName LowCardinality(String), Body String, LogAttributes Map(LowCardinality(String), String)) '
                           'ENGINE = MergeTree ORDER BY Timestamp', fmt=None)
            cls.migrate()
        except BaseException:
            cls.server.stop()
            raise

    @classmethod
    def tearDownClass(cls):
        if cls.server:
            cls.server.stop()

    @classmethod
    def migrate(cls):
        with contextlib.redirect_stdout(io.StringIO()):
            stack.migrate(None)

    def set_ingest(self, project, ingest):
        """Writes a newer version of a settings row, as the app server does (app/server/projects.ts)."""
        DiscoverySqlTest.versions += 1
        self.server.run(f"""INSERT INTO ai.projects SELECT * REPLACE ('{ingest}' AS ingest, now64(3) + {self.versions} AS updated_at)
          FROM ai.projects FINAL WHERE project = '{project}'""", fmt=None)

    def state(self):
        star = self.server.run("SELECT toString(ingest) FROM ai.projects FINAL WHERE project = '*'").strip()
        markers = self.server.run("SELECT name FROM idb.backfills FINAL WHERE name LIKE 'ingest-default-%' ORDER BY name").split()
        return star, markers

    def test_a_migrate_decides_the_default_once(self):
        self.assertEqual(self.state(), ('off', ['ingest-default-new']), 'a new install discovers only')
        self.migrate()
        self.assertEqual(self.state(), ('off', ['ingest-default-new']))
        self.set_ingest('*', 'on')
        self.migrate()
        self.assertEqual(self.state(), ('on', ['ingest-default-new']), 'migrate keeps the choice of the owner')
        self.server.run("""INSERT INTO idb.raw_lines (host, harness, file_key, offset, session_id, line) VALUES ('laptop', 'test', 'x.jsonl', 0, 's', '{}');
          ALTER TABLE idb.backfills DELETE WHERE name LIKE 'ingest-default-%' SETTINGS mutations_sync = 2""", fmt=None)
        self.set_ingest('*', 'inherit')
        for _ in range(2):
            self.migrate()
            self.assertEqual(self.state(), ('on', ['ingest-default-existing']), 'an install with stored lines keeps ingest all')

    def test_the_rules_of_one_computer(self):
        self.server.run(f"""INSERT INTO idb.discovered (host, harness, cwd, repo, files, scanned_at) VALUES
          ('laptop', 'claude-code', '{STORE}', 'acme/storefront', 2, now64(3)), ('laptop', 'codex', '{STORE}', 'acme/storefront', 1, now64(3)),
          ('laptop', 'claude-code', '{WEATHER}', '', 1, now64(3)), ('laptop', 'pi', '/tmp/scratch', '', 1, now64(3)),
          ('desk', 'claude-code', '/home/sam/projects/other', '', 1, now64(3));
          INSERT INTO ai.projects (project, repo_url, ticket_prefixes, ticket_url, ingest) VALUES ('storefront', '', [], '', 'on'),
            ('weather-cli', '', [], '', 'off')""", fmt=None)
        rules = lambda: self.server.run("SELECT cwd, project, ingest FROM idb.ingest_rules(host = 'laptop') ORDER BY cwd", 'ingest')  # noqa: E731
        self.set_ingest('*', 'off')
        self.assertEqual(rules(), f'*\t*\toff\n{STORE}\tstorefront\ton\n{WEATHER}\tweather-cli\toff\n/tmp/scratch\t\toff\n')
        self.set_ingest('*', 'on')
        self.assertEqual(rules(), f'*\t*\ton\n{STORE}\tstorefront\ton\n{WEATHER}\tweather-cli\toff\n/tmp/scratch\t\ton\n')
        self.server.run("INSERT INTO idb.discovery_scans (host, started_at, done_at, files_total, files_seen) VALUES ('laptop', now64(3), 0, 4, 1)", 'ingest')
        with self.assertRaisesRegex(AssertionError, 'ACCESS_DENIED'):
            self.server.run('SELECT count() FROM idb.discovered', 'ingest')
        self.assertEqual(self.server.run('SELECT files_total, files_seen FROM idb.discovery_scans FINAL', 'reader'), '4\t1\n')


if __name__ == '__main__':
    unittest.main()
