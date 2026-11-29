"""The history type registry (stack/history-types.tsv) and its checks in scripts/history.py (docs/specs/app-shots).

- The registry tests need nothing.
- The parts tests need a test ClickHouse: set IDB_TEST_CLICKHOUSE_URL, for example http://127.0.0.1:<IDB_DB_PORT>/?user=agent&password=<IDB_AGENT_PASSWORD>
  of a test install (the agent user can make temporary tables).
- test_install_has_no_unknown_type reads the line types of the local install, as the app tests find it: INTELLIGENTS_ENV_FILE, else the
  repository .env. It reads type names and counts only, and skips when no install is set or the install does not answer.
"""
import importlib.util
import json
import os
from pathlib import Path
import unittest
from urllib.error import URLError
from urllib.parse import urlencode, urlsplit, urlunsplit
from urllib.request import Request, urlopen
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('history', ROOT / 'scripts/history.py')
assert spec and spec.loader
history = importlib.util.module_from_spec(spec)
spec.loader.exec_module(history)

ENDPOINT = os.environ.get('IDB_TEST_CLICKHOUSE_URL')


def http_query(endpoint: str, session=None, timeout=60):
    """A `query(sql, params=None)` function over the ClickHouse HTTP interface. A session keeps temporary tables between calls."""
    def query(sql, params=None):
        parts = urlsplit(endpoint)
        extra = {**({'session_id': session, 'session_timeout': 60} if session else {}),
                 **{f'param_{key}': value for key, value in (params or {}).items()}}
        url = urlunsplit(parts._replace(query='&'.join(filter(None, (parts.query, urlencode(extra))))))
        with urlopen(Request(url, data=sql.encode()), timeout=timeout) as response:
            return response.read().decode()
    return query


def install_endpoint():
    """The reader URL of the local install, or None: INTELLIGENTS_ENV_FILE, else the repository .env (app/server/global-setup.ts)."""
    path = Path(os.environ.get('INTELLIGENTS_ENV_FILE') or ROOT / '.env')
    try:
        values = dict(line.split('=', 1) for line in path.read_text().splitlines() if '=' in line and not line.lstrip().startswith('#'))
    except OSError:
        return None
    port, password = values.get('IDB_DB_PORT', '').strip(), values.get('IDB_READER_PASSWORD', '').strip()
    if not port or not password:
        return None
    return f'http://127.0.0.1:{port}/?' + urlencode({'user': 'reader', 'password': password})


class Registry(unittest.TestCase):
    def test_registry_rows_are_complete(self):
        rows = history.history_types()
        self.assertGreater(len(rows), 100)
        handlings = {history.Handling.PART, history.Handling.OTHER, history.Handling.SKIP}
        seen = set()
        for row in rows:
            key = (row['harness'], row['line_type'], row['subtype'])
            self.assertEqual(set(row), {'harness', 'line_type', 'subtype', 'handling', 'reason'}, key)
            self.assertIn(row['harness'], history.HARNESSES, key)
            self.assertIn(row['handling'], handlings, key)
            self.assertGreater(len(row['reason']), 10, key)
            self.assertNotIn(key, seen, 'duplicate row')
            seen.add(key)

    def test_fixture_lines_match_their_rows(self):
        for row, line in zip(history.history_types(), history.fixture_lines()):
            key = (row['harness'], row['line_type'], row['subtype'])
            self.assertEqual(line['harness'], row['harness'], key)
            if row['line_type'] == history.CUT:
                self.assertEqual(line['truncated'], 1, key)
                with self.assertRaises(ValueError):
                    json.loads(line['line'])
                continue
            obj = json.loads(line['line'])
            self.assertEqual(obj['type'], row['line_type'], key)
            subtype = (obj.get('attachment', {}).get('type') if obj['type'] == 'attachment' else obj.get('subtype') if obj['type'] == 'system' else '') \
                if row['harness'] == 'claude-code' else obj.get('payload', {}).get('type', '')
            self.assertEqual(subtype or '', row['subtype'], key)


@unittest.skipUnless(ENDPOINT, 'IDB_TEST_CLICKHOUSE_URL is unset')
class PartsFollowTheRegistry(unittest.TestCase):
    def test_parts_follow_the_registry(self):
        wrong = history.check_parts(http_query(ENDPOINT, 'idb-history-test-' + uuid4().hex))
        self.assertEqual(wrong, [], 'parts.sql and stack/history-types.tsv disagree:\n' + '\n'.join(
            f"{w['harness']} {w['line_type']} {w['subtype']}: registry {w['handling']}, parts {w['parts']}" for w in wrong))


class InstallHasNoUnknownType(unittest.TestCase):
    def test_install_has_no_unknown_type(self):
        endpoint = install_endpoint()
        if not endpoint:
            self.skipTest('No local install: set INTELLIGENTS_ENV_FILE or write the repository .env')
        query = http_query(endpoint, timeout=120)
        try:
            query('SELECT 1')
        except (URLError, OSError) as failure:
            self.skipTest(f'The local install does not answer: {failure}')
        unknown = history.unknown_types(query)
        self.assertEqual(unknown, [], 'Line types with no decision in stack/history-types.tsv. Add a row for each one:\n' + '\n'.join(
            f"{g['harness']}\t{g['line_type']}\t{g['subtype']}\t({g['lines']} lines)" for g in unknown))


if __name__ == '__main__':
    unittest.main()
