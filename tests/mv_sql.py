"""Run the materialized view bodies of stack/sql/mv/ on fixture rows, with a temporary table on a test ClickHouse server.

- Set IDB_TEST_CLICKHOUSE_URL to the HTTP URL of a throwaway server (for example a `clickhouse/clickhouse-server:26.3.64.3` container,
  the production image). Apply stack/sql/001-schema.sql, 095-worktree-name.sql and 099-media.sql there first.
- Never point it at the live hub: the rows are invented, but the server must be one that a test may use.
- `python3 tests/mv_sql.py --write-golden` saves the rows of the current bodies for tests/fixtures/mv-golden/lines.jsonl as
  tests/fixtures/mv-golden/expected.json. Run it only on a commit whose MV bodies are the reference (test_mv_golden.py).
"""
import json
import os
from pathlib import Path
import sys
from urllib.parse import urlencode, urlsplit, urlunsplit
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from uuid import uuid4

ENDPOINT = os.environ.get('IDB_TEST_CLICKHOUSE_URL')
ROOT = Path(__file__).resolve().parents[1]
GOLDEN = ROOT / 'tests/fixtures/mv-golden'
# The MV bodies that every harness feeds. ingested_at is the insert time, so it is left out of each row.
BODIES = ('parts', 'usage', 'agents', 'links')


class Fixture:
    """One temporary copy of idb.raw_lines, in one HTTP session of the test server."""

    def __init__(self, rows):
        self.session = 'idb-mv-test-' + uuid4().hex
        self.query('CREATE TEMPORARY TABLE raw_fixture AS idb.raw_lines ENGINE = Memory')
        body = ''.join(json.dumps(row) + '\n' for row in rows)
        self.query('INSERT INTO raw_fixture FORMAT JSONEachRow\n' + body)

    def query(self, sql):
        endpoint = urlsplit(ENDPOINT or '')
        params = urlencode({'session_id': self.session, 'session_timeout': 30})
        url = urlunsplit(endpoint._replace(query='&'.join(filter(None, (endpoint.query, params)))))
        try:
            with urlopen(Request(url, data=sql.encode()), timeout=60) as response:
                return [json.loads(line) for line in response.read().splitlines() if line.strip()]
        except HTTPError as error:
            raise AssertionError(error.read().decode(errors='replace')[:2000]) from None

    def run(self, name, body=None):
        """The rows of one MV body on the fixture, sorted, without ingested_at."""
        body = (body if body is not None else (ROOT / f'stack/sql/mv/{name}.sql').read_text()).replace('__SRC__', 'raw_fixture')
        rows = self.query(f'SELECT * EXCEPT ingested_at FROM ({body}) FORMAT JSONEachRow')
        return sorted(rows, key=lambda row: json.dumps(row, sort_keys=True))


def read_rows(path):
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def golden_rows():
    """The fixture rows of the golden test: the shared raw_lines fixture and the per-branch lines."""
    return read_rows(ROOT / 'tests/fixtures/raw_lines.jsonl') + read_rows(GOLDEN / 'lines.jsonl')


if __name__ == '__main__' and sys.argv[1:] == ['--write-golden']:
    if not ENDPOINT:
        raise SystemExit('Set IDB_TEST_CLICKHOUSE_URL.')
    fixture = Fixture(golden_rows())
    expected = {name: fixture.run(name) for name in BODIES}
    (GOLDEN / 'expected.json').write_text(json.dumps(expected, indent=1, sort_keys=True, ensure_ascii=False) + '\n')
    print({name: len(rows) for name, rows in expected.items()})
