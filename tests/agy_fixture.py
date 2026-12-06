"""The invented Antigravity (agy) home of tests/fixtures/antigravity, copied into a temporary folder.

- home/.gemini/antigravity-cli holds a parent conversation (…0001) and its image-generator subagent (…0002), in the shapes of agy 1.5.25.
- `{HOME}` in a text file becomes the temporary home. summaries.json becomes conversation_summaries.db, with the columns of agy 1.5.25.
"""
import contextlib
import importlib.machinery
import importlib.util
import json
from pathlib import Path
import shutil
import sqlite3

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = ROOT / 'tests/fixtures/antigravity'
PARENT = 'aaaa1111-0000-4000-8000-000000000001'
CHILD = 'aaaa1111-0000-4000-8000-000000000002'
SUMMARY_COLUMNS = ('conversation_id text PRIMARY KEY, title text, preview text, step_count integer, last_modified_time datetime, '
                   'workspace_uris text, status text, source text, project_id text, agent_name text, parent_conversation_id text, '
                   'nesting_depth integer, battle_id text, app_data_dir text, raw_summary blob')


def load_idb():
    loader = importlib.machinery.SourceFileLoader('idb_agy', str(ROOT / 'bin/idb'))
    spec = importlib.util.spec_from_loader('idb_agy', loader)
    assert spec is not None
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


def write_summaries(db_path, rows):
    with contextlib.closing(sqlite3.connect(db_path)) as db, db:
        db.execute(f'CREATE TABLE IF NOT EXISTS conversation_summaries ({SUMMARY_COLUMNS})')
        for row in rows:
            db.execute(f'INSERT OR REPLACE INTO conversation_summaries ({", ".join(row)}) VALUES ({", ".join("?" * len(row))})', tuple(row.values()))


def make_home(tmp):
    """Copy the fixture home to tmp/home and return it."""
    home = Path(tmp) / 'home'
    shutil.copytree(FIXTURE / 'home', home)
    for path in home.rglob('*'):
        if path.is_file() and path.suffix in ('.jsonl', '.json', '.pbtxt'):
            path.write_text(path.read_text().replace('{HOME}', str(home)))
    rows = json.loads((FIXTURE / 'summaries.json').read_text().replace('{HOME}', str(home)))
    write_summaries(home / '.gemini/antigravity-cli/conversation_summaries.db', rows)
    return home


def transcript(home, conversation, root='.gemini/antigravity-cli'):
    return home / root / 'brain' / conversation / '.system_generated/logs/transcript_full.jsonl'
