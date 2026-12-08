"""Behavior tests for bin/idb (spec M2-1). Run: python3 -m unittest discover -s tests -v"""
import argparse
import contextlib
import importlib.machinery
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import tempfile
import os
import platform
import re
import shlex
import shutil
import sys
import threading
import time
import unittest
from unittest.mock import patch
import urllib.error

try:
    import tomllib  # Python 3.11 or later
except ImportError:
    tomllib = None

ROOT = Path(__file__).resolve().parents[1]
_loader = importlib.machinery.SourceFileLoader('idb', str(ROOT / 'bin/idb'))
_spec = importlib.util.spec_from_loader('idb', _loader)
assert _spec is not None
idb = importlib.util.module_from_spec(_spec)
_loader.exec_module(idb)

DB = 'http://127.0.0.1:8123'
OTLP = 'http://127.0.0.1:4318'
REMOTE_DB = 'http://db.example.ts.net.:8123'
PRIVATE_HOOK_COMMAND = '/usr/bin/python3 /home/u/.local/share/intelligents-db/idb kick'
"""The hook of another collector that runs as the same user, with the old names. Ours must never match it."""


class FakePost:
    """Stands in for the ClickHouse insert. fail=True raises like an unreachable or failing hub."""

    def __init__(self, fail=False):
        self.fail, self.calls = fail, []

    def __call__(self, payload, password):
        if self.fail:
            raise urllib.error.URLError('hub down')
        self.calls.append([json.loads(line) for line in payload.decode().splitlines()])

    @property
    def rows(self):
        return [row for call in self.calls for row in call]


def line(obj):
    return (json.dumps(obj) + '\n').encode()


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.state = idb.State(self.tmp / 'state.sqlite3')
        idb._repo_cache.clear()

    def ship(self, path, harness='claude-code', profile='.claude', post=None, file_key=None):
        post = post or FakePost()
        key = file_key or (str(path)[:-4] if path.name.endswith('.zst') else str(path))
        try:
            result = idb.ship_file(harness, profile, path, key, self.state, 'testhost', 'pw', post=post)
        except urllib.error.URLError:
            result = None
        return post, result


class Offsets(Base):
    def test_offset_advances_only_after_success(self):
        path = self.tmp / 's.jsonl'
        path.write_bytes(line({'type': 'user', 'sessionId': 's1', 'timestamp': '2026-11-16T06:00:00.000Z'}))
        self.ship(path, post=FakePost(fail=True))
        self.assertEqual(self.state.get(str(path))[0], 0)
        post, _ = self.ship(path)
        self.assertEqual(len(post.rows), 1)
        self.assertEqual(self.state.get(str(path))[0], path.stat().st_size)
        post, _ = self.ship(path)
        self.assertEqual(post.rows, [])

    def test_only_whole_lines_ship(self):
        path = self.tmp / 's.jsonl'
        whole = line({'type': 'user', 'sessionId': 's1'})
        path.write_bytes(whole + b'{"type": "assist')
        post, _ = self.ship(path)
        self.assertEqual(len(post.rows), 1)
        self.assertEqual(self.state.get(str(path))[0], len(whole))

    def test_long_line_cut_and_requests_split(self):
        path = self.tmp / 's.jsonl'
        big = {'type': 'user', 'sessionId': 's1', 'pad': 'x' * (5 * 1024 * 1024)}
        path.write_bytes(line(big) + line(big) + line({'type': 'user', 'sessionId': 's1'}))
        post, _ = self.ship(path)
        self.assertEqual([r['truncated'] for r in post.rows], [1, 1, 0])
        self.assertEqual(len(post.rows[0]['line'].encode()), idb.MAX_LINE)
        self.assertGreater(len(post.calls), 1)
        self.assertTrue(all(sum(len(json.dumps(r).encode()) + 1 for r in call) <= idb.MAX_REQUEST for call in post.calls))

    @unittest.skipUnless(idb.ZSTD, 'compression.zstd needs Python 3.14 or later')
    def test_rename_to_zst_keeps_offset(self):
        import compression.zstd
        path = self.tmp / 'rollout.jsonl'
        first = line({'type': 'session_meta', 'ordinal': 0, 'payload': {'id': 'c1', 'cwd': '/x'}})
        path.write_bytes(first)
        self.ship(path, harness='codex', profile='.codex')
        second = line({'type': 'response_item', 'ordinal': 1, 'payload': {'type': 'message', 'role': 'user', 'content': []}})
        zst = self.tmp / 'rollout.jsonl.zst'
        zst.write_bytes(compression.zstd.compress(first + second))
        path.unlink()
        post, _ = self.ship(zst, harness='codex', profile='.codex')
        self.assertEqual([r['offset'] for r in post.rows], [len(first)])
        self.assertEqual(post.rows[0]['session_id'], 'c1')

    def test_shorter_file_resets_to_zero(self):
        path = self.tmp / 's.jsonl'
        path.write_bytes(line({'type': 'user', 'sessionId': 's1'}) * 3)
        self.ship(path)
        path.write_bytes(line({'type': 'user', 'sessionId': 's2'}))
        post, _ = self.ship(path)
        self.assertEqual([(r['offset'], r['session_id']) for r in post.rows], [(0, 's2')])

    def test_ts_fallback(self):
        path = self.tmp / 's.jsonl'
        path.write_bytes(line({'type': 'mode'}) + line({'type': 'user', 'timestamp': '2026-11-16T06:00:01.500Z'}) + line({'type': 'last-prompt'}))
        post, _ = self.ship(path)
        ts = [r['ts'] for r in post.rows]
        self.assertEqual(ts[0], idb.mtime_time(path))
        self.assertEqual(ts[1:], ['2026-11-16 06:00:01.500', '2026-11-16 06:00:01.500'])


class Context(Base):
    def test_claude_main_context_carries_forward(self):
        path = self.tmp / 'main.jsonl'
        path.write_bytes(line({'type': 'mode'}) + line({'type': 'user', 'sessionId': 's1', 'cwd': '/nope', 'entrypoint': 't3-code', 'version': '2.1.325'})
                         + line({'type': 'assistant', 'sessionId': 's1', 'message': {'model': 'claude-opus-5-5'}}))
        post, _ = self.ship(path, profile='.claude-openrouter')
        last = post.rows[-1]
        self.assertEqual((last['session_id'], last['cwd'], last['client'], last['model'], last['provider']), ('s1', '/nope', 't3-code', 'claude-opus-5-5', 'openrouter'))
        self.assertEqual(post.rows[0]['cwd'], '')

    def test_claude_subagent_context_from_meta(self):
        folder = self.tmp / 'parent-session' / 'subagents'
        folder.mkdir(parents=True)
        path = folder / 'agent-abc123.jsonl'
        path.write_bytes(line({'type': 'user', 'sessionId': 'parent-session', 'agentId': 'abc123', 'cwd': '/w'}))
        (folder / 'agent-abc123.meta.json').write_text(json.dumps({'agentType': 'Explore', 'description': 'Find x', 'toolUseId': 'toolu_1', 'parentAgentId': 'p9'}))
        post, _ = self.ship(path)
        row = post.rows[0]
        self.assertEqual((row['session_id'], row['parent_session_id'], row['spawn_tool_call_id'], row['agent_type'], row['parent_agent_id']),
                         ('abc123', 'parent-session', 'toolu_1', 'Explore', 'p9'))

    def workflow_folder(self):
        folder = self.tmp / 'proj' / 'main-session' / 'subagents' / 'workflows' / 'wf_1860a68e-513'
        folder.mkdir(parents=True)
        return folder

    def test_claude_workflow_agent_is_its_own_node(self):
        folder = self.workflow_folder()
        path = folder / 'agent-a14b9.jsonl'
        path.write_bytes(line({'type': 'user', 'sessionId': 'main-session', 'agentId': 'a14b9', 'cwd': '/w', 'isSidechain': True})
                         + line({'type': 'assistant', 'sessionId': 'main-session', 'agentId': 'a14b9', 'message': {'model': 'claude-opus-5-5'}}))
        (folder / 'agent-a14b9.meta.json').write_text(json.dumps({'agentType': 'workflow-subagent', 'description': 'fix M2 findings', 'workflowPhase': 'Fix', 'spawnDepth': 1}))
        post, _ = self.ship(path)
        self.assertEqual({(r['session_id'], r['parent_session_id'], r['parent_agent_id'], r['spawn_tool_call_id'], r['agent_type'], r['agent_description']) for r in post.rows},
                         {('a14b9', 'main-session', 'wf_1860a68e-513', '', 'workflow-subagent', 'fix M2 findings')})

    def test_claude_workflow_agent_without_meta_or_ids(self):
        path = self.workflow_folder() / 'agent-a77.jsonl'
        path.write_bytes(line({'type': 'user', 'cwd': '/w'}))
        post, _ = self.ship(path)
        row = post.rows[0]
        self.assertEqual((row['session_id'], row['parent_session_id'], row['parent_agent_id'], row['agent_type']), ('a77', 'main-session', 'wf_1860a68e-513', ''))

    def test_claude_workflow_journal_belongs_to_its_workflow(self):
        path = self.workflow_folder() / 'journal.jsonl'
        path.write_bytes(line({'type': 'launched'}) + line({'type': 'started', 'key': 'v2:k', 'agentId': 'a14b9', 'label': 'fix', 'phase': 'Fix'})
                         + line({'type': 'result', 'key': 'v2:k', 'agentId': 'a14b9', 'result': 'done'}))
        post, _ = self.ship(path)
        self.assertEqual({(r['session_id'], r['parent_session_id'], r['parent_agent_id']) for r in post.rows}, {('wf_1860a68e-513', 'main-session', '')})

    def test_claude_file_kinds(self):
        base = self.tmp / 'proj'
        cases = {
            base / 's1.jsonl': (idb.ClaudeFile.MAIN, '', ''),
            base / 's1' / 'subagents' / 'agent-a.jsonl': (idb.ClaudeFile.SUBAGENT, 's1', ''),
            base / 's1' / 'subagents' / 'later-layout' / 'agent-b.jsonl': (idb.ClaudeFile.SUBAGENT, 's1', ''),
            base / 's1' / 'subagents' / 'workflows' / 'wf_x' / 'agent-c.jsonl': (idb.ClaudeFile.WORKFLOW_AGENT, 's1', 'wf_x'),
            base / 's1' / 'subagents' / 'workflows' / 'wf_x' / 'journal.jsonl': (idb.ClaudeFile.JOURNAL, 's1', 'wf_x'),
        }
        self.assertEqual({path: idb.claude_file(path) for path in cases}, cases)

    def codex_file(self, items, name='rollout.jsonl'):
        path = self.tmp / name
        path.write_bytes(b''.join(line(o) for o in items))
        return path

    def test_codex_session_model_and_parent(self):
        path = self.codex_file([
            {'type': 'session_meta', 'ordinal': 0, 'payload': {'id': 'child', 'parent_thread_id': 'parent', 'originator': 'T3 Code', 'cli_version': '0.169.0', 'model_provider': 'cliproxy', 'cwd': '/w', 'thread_source': 'guardian_review'}},
            {'type': 'session_meta', 'ordinal': 1, 'payload': {'id': 'parent', 'originator': 'other'}},
            {'type': 'turn_context', 'ordinal': 2, 'payload': {'model': 'gpt-5.6'}},
            {'type': 'response_item', 'ordinal': 3, 'payload': {'type': 'message'}},
        ])
        post, _ = self.ship(path, harness='codex', profile='.codex')
        last = post.rows[-1]
        self.assertEqual((last['session_id'], last['parent_session_id'], last['client'], last['provider'], last['model'], last['agent_type']),
                         ('child', 'parent', 'T3 Code', 'cliproxy', 'gpt-5.6', 'guardian_review'))
        self.assertEqual(last['parent_agent_id'], '')

    def test_codex_depth_two_keeps_root_and_direct_parent(self):
        spawn = {'parent_thread_id': 'depth1', 'depth': 2, 'agent_path': '/root/review_auth/check_retry', 'agent_nickname': 'Linnaeus'}
        path = self.codex_file([
            {'type': 'session_meta', 'ordinal': 0, 'payload': {'id': 'depth2', 'session_id': 'root', 'parent_thread_id': 'depth1', 'thread_source': 'subagent',
                                                                'source': {'subagent': {'thread_spawn': spawn}}, 'cwd': '/w'}},
            {'type': 'session_meta', 'ordinal': 1, 'payload': {'id': 'depth1', 'session_id': 'root', 'parent_thread_id': 'root'}},
        ])
        post, _ = self.ship(path, harness='codex', profile='.codex')
        self.assertEqual({(r['session_id'], r['parent_session_id'], r['parent_agent_id'], r['agent_type'], r['agent_description']) for r in post.rows},
                         {('depth2', 'root', 'depth1', 'subagent', 'check_retry')})

    def test_codex_depth_one_parent_is_the_root(self):
        path = self.codex_file([{'type': 'session_meta', 'ordinal': 0, 'payload': {'id': 'kid', 'session_id': 'root', 'parent_thread_id': 'root', 'cwd': '/w'}}])
        post, _ = self.ship(path, harness='codex', profile='.codex')
        self.assertEqual((post.rows[0]['parent_session_id'], post.rows[0]['parent_agent_id']), ('root', ''))

    def test_codex_copied_only_when_boundary_reached(self):
        items = [{'type': 'session_meta', 'ordinal': 0, 'payload': {'id': 'c', 'subagent_history_start_ordinal': 2}},
                 {'type': 'response_item', 'ordinal': 1, 'payload': {'type': 'message'}},
                 {'type': 'response_item', 'ordinal': 2, 'payload': {'type': 'message'}}]
        post, _ = self.ship(self.codex_file(items), harness='codex', profile='.codex')
        self.assertEqual([r['copied'] for r in post.rows], [0, 1, 0])  # ordinal 0 is the thread's own session_meta
        migrated = [{'type': 'session_meta', 'ordinal': 0, 'payload': {'id': 'm', 'subagent_history_start_ordinal': 9}},
                    {'type': 'response_item', 'ordinal': 1, 'payload': {'type': 'message'}}]
        post, _ = self.ship(self.codex_file(migrated, 'migrated.jsonl'), harness='codex', profile='.codex')
        self.assertEqual([r['copied'] for r in post.rows], [0, 0])

    def test_codex_usage_line(self):
        tc = lambda n, total: {'type': 'event_msg', 'ordinal': n, 'payload': {'type': 'token_count', 'info': {'total_token_usage': {'output_tokens': total}}}}
        with_tur = [{'type': 'session_meta', 'ordinal': 0, 'payload': {'id': 'a'}}, {'type': 'token_usage_record', 'ordinal': 1, 'payload': {}}, tc(2, 5)]
        post, _ = self.ship(self.codex_file(with_tur), harness='codex', profile='.codex')
        self.assertEqual([r['usage_line'] for r in post.rows], [0, 1, 0])
        old = [{'type': 'session_meta', 'ordinal': 0, 'payload': {'id': 'b'}}, tc(1, 5), tc(2, 5), tc(3, 9)]
        post, _ = self.ship(self.codex_file(old, 'old.jsonl'), harness='codex', profile='.codex')
        self.assertEqual([r['usage_line'] for r in post.rows], [0, 1, 0, 1])


class RepoAndHost(Base):
    def git(self, *args, cwd):
        subprocess.run(['git', *args], cwd=cwd, check=True, capture_output=True)

    def test_repo_rules(self):
        main = self.tmp / 'weather-cli'
        main.mkdir()
        self.git('init', '-q', '-b', 'main', cwd=main)
        self.git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x', cwd=main)
        self.assertEqual(idb.repo_for(str(main)), 'weather-cli')
        worktree = self.tmp / 'wt-feature'
        self.git('worktree', 'add', '-q', str(worktree), cwd=main)
        self.assertEqual(idb.repo_for(str(worktree)), 'weather-cli')
        self.git('remote', 'add', 'origin', 'git@github.com:acme/storefront.git', cwd=main)
        idb._repo_cache.clear()
        self.assertEqual(idb.repo_for(str(worktree)), 'acme/storefront')
        plain = self.tmp / 'plain'
        plain.mkdir()
        self.assertEqual(idb.repo_for(str(plain)), '')
        self.assertEqual(idb.repo_for(str(self.tmp / 'gone')), '')
        self.assertEqual(idb.parse_remote('https://github.com/owner/name.git'), 'owner/name')

    def test_machine_name_is_the_tailnet_label_only_while_tailscale_runs(self):
        status = {'BackendState': 'Running', 'Self': {'HostName': "Alex's Laptop", 'DNSName': 'laptop.example-tailnet.ts.net.'}}
        self.assertEqual(idb.host_from(status, 'Alexs-MacBook-Pro.local'), 'laptop')
        self.assertEqual(idb.host_from({**status, 'BackendState': 'Stopped'}, 'Alexs-MacBook-Pro.local'), 'alexs-macbook-pro')
        self.assertEqual(idb.host_from({'BackendState': 'Running', 'Self': {'DNSName': ''}}, 'Workstation.lan'), 'workstation')
        self.assertEqual(idb.host_from({}, 'Workstation.lan'), 'workstation')
        self.assertEqual(idb.host_from(None, 'WORKSTATION'), 'workstation')


class ConfigEdits(unittest.TestCase):
    def test_settings_merge_then_unmerge_is_byte_equal(self):
        original = json.dumps({'model': 'opus', 'env': {'ENABLE_LSP_TOOL': '1', 'OTEL_LOG_USER_PROMPTS': '1'}, 'hooks': {}}, indent=2) + '\n'
        merged, previous = idb.merge_env(original, idb.managed_env('h', 'pw', OTLP))
        self.assertEqual(json.loads(merged)['env']['OTEL_LOG_USER_PROMPTS'], '0')
        self.assertEqual(json.loads(merged)['env']['OTEL_EXPORTER_OTLP_ENDPOINT'], OTLP)
        self.assertEqual(idb.unmerge_env(merged, previous), original)
        no_env = json.dumps({'model': 'opus'}, indent=2) + '\n'
        merged, previous = idb.merge_env(no_env, idb.managed_env('h', 'pw', OTLP))
        self.assertEqual(idb.unmerge_env(merged, previous), no_env)

    @unittest.skipUnless(tomllib, 'tomllib needs Python 3.11 or later')
    def test_otel_replace_then_restore_is_byte_equal(self):
        original = 'model = "x"\n\n[otel]\nenvironment = "dev"\nexporter = "none"\n\n# keep me\n[tools]\nweb = true\n'
        new, old = idb.replace_otel(original, idb.codex_block('pw', OTLP))
        self.assertEqual(tomllib.loads(new)['otel']['exporter']['otlp-http']['endpoint'], f'{OTLP}/v1/logs')
        self.assertEqual(tomllib.loads(new)['tools'], {'web': True})
        self.assertEqual(idb.restore_otel(new, old), original)
        absent = 'model = "x"\n'
        new, old = idb.replace_otel(absent, idb.codex_block('pw', OTLP))
        tomllib.loads(new)
        self.assertEqual(idb.restore_otel(new, old), absent)

    def test_hooks_merge_then_unmerge_is_byte_equal(self):
        user_stop = {'hooks': [{'type': 'command', 'command': 'notify-send done'}]}
        start = [{'matcher': 'startup', 'hooks': [{'type': 'command', 'command': 'x', 'timeout': 10}]}]
        original = json.dumps({'model': 'opus', 'hooks': {'SessionStart': start, 'Stop': [user_stop]}}, indent=2) + '\n'
        command = '/usr/bin/python3 /home/u/.local/share/intellagents/collector kick'
        ours = {'hooks': [{'type': 'command', 'command': command, 'timeout': idb.HOOK_TIMEOUT}]}
        merged, previous = idb.merge_hooks(original, command)
        hooks = json.loads(merged)['hooks']
        self.assertEqual((hooks['SessionStart'], hooks['Stop'], hooks['SessionEnd']), (start, [user_stop, ours], [ours]))
        again, _ = idb.merge_hooks(merged, command.replace('/usr/bin/', '/opt/homebrew/bin/'))
        self.assertEqual(len(json.loads(again)['hooks']['Stop']), 2)  # a second on updates our entry, it adds none
        self.assertEqual(idb.installed_hook_events(json.loads(merged)), ['Stop', 'SessionEnd'])
        self.assertEqual(idb.unmerge_hooks(merged, previous), original)
        self.assertEqual(idb.unmerge_hooks(original, {}), original)
        plain = json.dumps({'model': 'opus'}, indent=2) + '\n'
        merged, previous = idb.merge_hooks(plain, command)
        self.assertEqual(idb.unmerge_hooks(merged, previous), plain)

    def test_only_our_hook_entries_are_ours(self):
        self.assertTrue(idb.is_our_hook({'type': 'command', 'command': "/usr/bin/python3 '/Users/a b/.local/share/intellagents/collector' kick"}))
        self.assertFalse(idb.is_our_hook({'type': 'command', 'command': PRIVATE_HOOK_COMMAND}))
        self.assertFalse(idb.is_our_hook({'type': 'command', 'command': '/usr/bin/python3 /home/u/.local/share/myintellagents/collector kick'}))
        self.assertFalse(idb.is_our_hook({'type': 'command', 'command': 'bash ~/.claude/hooks/agent-state.sh session'}))
        self.assertFalse(idb.is_our_hook({'type': 'prompt', 'prompt': 'idb kick'}))
        for command in ('echo /home/u/.local/share/intellagents/collector kick',
                        'notify-send done; /usr/bin/python3 /home/u/.local/share/intellagents/collector kick',
                        '/usr/bin/python3 /home/u/.local/share/intellagents/collector kick-off',
                        '/home/u/x;/usr/bin/python3 /home/u/.local/share/intellagents/collector kick',
                        '/home/u/x&&/usr/bin/python3 /home/u/.local/share/intellagents/collector kick',
                        '/home/u/x|/usr/bin/python3 /home/u/.local/share/intellagents/collector kick',
                        '/usr/bin/python3 $(/home/u/x)/.local/share/intellagents/collector kick',
                        '/usr/bin/python3 `/home/u/x`/.local/share/intellagents/collector kick',
                        '/usr/bin/python3 /home/u/x.py;/home/u/.local/share/intellagents/collector kick'):
            self.assertFalse(idb.is_our_hook({'type': 'command', 'command': command}), command)
        for launcher in ('/usr/bin/python3', '/opt/homebrew/bin/python3', '/home/a b/.local/share/mise/shims/python3', '/opt/venv/bin/python',
                         '/usr/bin/python3.13t', '/usr/bin/pypy3'):
            with patch.object(idb, 'hook_python', return_value=launcher):
                command = idb.hook_command(Path("/home/o'b ü/.local/share/intellagents/collector"))
            self.assertTrue(idb.is_our_hook({'type': 'command', 'command': command}), command)
        shared = {'hooks': {'Stop': [{'hooks': [{'type': 'command', 'command': '/usr/bin/python3 /x/.local/share/intellagents/collector kick'}, {'type': 'command', 'command': 'say hi'}]}]}}
        text = json.dumps(shared, indent=2) + '\n'
        self.assertEqual(json.loads(idb.unmerge_hooks(text, {'Stop': True}))['hooks']['Stop'], [{'hooks': [{'type': 'command', 'command': 'say hi'}]}])

    @unittest.skipUnless(tomllib, 'tomllib needs Python 3.11 or later')
    def test_full_codex_config_round_trip(self):
        original = ('model = "gpt-5.6"\nmodel_reasoning_effort = "high"\n\n[mcp_servers.docs]\ncommand = "npx"\nargs = ["-y", "docs-mcp"]\n\n'
                    '[otel]\nenvironment = "prod"\nlog_user_prompt = true\n\n[otel.exporter.otlp-http]\nendpoint = "https://otel.example.com/v1/logs"\n'
                    'protocol = "json"\n\n# Projects that Codex trusts.\n[projects."/home/alex/projects/storefront"]\ntrust_level = "trusted"\n\n'
                    '[[profiles.fast.tools]]\nname = "web"\n')
        new, old = idb.replace_otel(original, idb.codex_block('pw', OTLP))
        parsed = tomllib.loads(new)
        self.assertEqual(parsed['otel']['exporter']['otlp-http']['endpoint'], f'{OTLP}/v1/logs')
        self.assertEqual(parsed['projects'], {'/home/alex/projects/storefront': {'trust_level': 'trusted'}})
        self.assertEqual(idb.restore_otel(new, old), original)

    def test_hooks_of_another_collector_stay_byte_equal(self):
        private = {'hooks': [{'type': 'command', 'command': PRIVATE_HOOK_COMMAND, 'timeout': 3}]}
        original = json.dumps({'hooks': {event: [private] for event in idb.HOOK_EVENTS}}, indent=2) + '\n'
        self.assertEqual(idb.installed_hook_events(json.loads(original)), [])
        ours = idb.hook_command(Path('/home/u/.local/share/intellagents/collector'))
        merged, previous = idb.merge_hooks(original, ours)
        hooks = json.loads(merged)['hooks']
        for event in idb.HOOK_EVENTS:
            self.assertEqual(len(hooks[event]), 2)
            self.assertEqual(json.dumps(hooks[event][0]), json.dumps(private))
            self.assertEqual(hooks[event][1], {'hooks': [{'type': 'command', 'command': ours, 'timeout': idb.HOOK_TIMEOUT}]})
        self.assertEqual(idb.unmerge_hooks(merged, previous), original)

    def test_the_hook_pattern_of_another_collector_does_not_match_ours(self):
        private = re.compile(r"\bidb'?\s+kick\b")
        self.assertTrue(private.search(PRIVATE_HOOK_COMMAND))
        for home in ('/home/u', '/Users/a b'):
            command = idb.hook_command(Path(home) / '.local/share/intellagents/collector')
            self.assertIsNone(private.search(command), command)
            self.assertTrue(idb.is_our_hook({'type': 'command', 'command': command}), command)


class OwnNames(unittest.TestCase):
    """The collector uses its own folders, script, timer and hooks, so it can run next to a collector that uses the old names."""

    def test_capture_on_writes_only_under_its_own_names(self):
        home, tmp, stubs = (Path(tempfile.mkdtemp()) for _ in range(3))
        for folder in (home, tmp, stubs):
            self.addCleanup(shutil.rmtree, folder, ignore_errors=True)
        log = stubs / 'calls.log'
        for name in ('systemctl', 'launchctl', 'docker', 'tailscale'):
            stub = stubs / name
            stub.write_text(f'#!/bin/sh\nprintf "%s\\n" "{name} $*" >> {shlex.quote(str(log))}\nexit 0\n')
            stub.chmod(0o755)
        (home / '.claude').mkdir()
        result = subprocess.run([sys.executable, str(ROOT / 'bin/idb'), 'capture', 'on', '--db-url', 'http://127.0.0.1:1', '--ingest-password-stdin'],
                                input='pw\n', capture_output=True, text=True, env={'HOME': str(home), 'TMPDIR': str(tmp), 'PATH': str(stubs)})
        self.assertEqual(result.returncode, 0, result.stderr)
        script = home / '.local/share/intellagents/collector'
        self.assertTrue(os.access(script, os.X_OK))
        self.assertEqual(json.loads((home / '.config/intellagents/client.json').read_text())['script'], str(script))
        self.assertTrue((home / '.local/state/intellagents/restore.json').exists())
        files = [str(path.relative_to(home)) for path in home.rglob('*')]
        self.assertEqual([path for path in files if 'intelligents-db' in path or 'idb-sweep' in path], [])
        hooks = json.loads((home / '.claude/settings.json').read_text())['hooks']
        commands = [handler['command'] for event in idb.HOOK_EVENTS for group in hooks[event] for handler in group['hooks']]
        self.assertEqual(len(commands), 2)
        self.assertTrue(all(command.endswith(f'{script} kick') for command in commands), commands)
        calls = log.read_text()
        if platform.system() == 'Darwin':
            self.assertIn('launchctl bootstrap', calls)
            self.assertTrue((home / 'Library/LaunchAgents/local.intellagents.sweep.plist').exists())
        else:
            self.assertIn('systemctl --user enable --now intellagents-sweep.timer', calls)
            self.assertTrue((home / '.config/systemd/user/intellagents-sweep.timer').exists())

    def test_timer_install_writes_and_enables_its_own_units(self):
        home = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, home, ignore_errors=True)
        script = home / '.local/share/intellagents/collector'
        calls = []
        with patch.object(idb, 'HOME', home), patch.object(idb.platform, 'system', return_value='Linux'), \
                patch.object(idb.subprocess, 'run', side_effect=lambda command, **kwargs: calls.append(command)):
            idb.timer_install('/usr/bin/python3', script)
        units = home / '.config/systemd/user'
        self.assertEqual(sorted(path.name for path in units.iterdir()), ['intellagents-sweep.service', 'intellagents-sweep.timer'])
        self.assertIn(f'ExecStart=/usr/bin/python3 {script} sweep\n', (units / 'intellagents-sweep.service').read_text())
        self.assertEqual(calls, [['systemctl', '--user', 'daemon-reload'], ['systemctl', '--user', 'enable', '--now', 'intellagents-sweep.timer']])


class SendGuard(unittest.TestCase):
    """send_check: a loopback db_url gets data with no Tailscale check. Any other db_url only over the tailnet."""

    def setUp(self):
        self.lookups = []
        saved = idb.tailscale_status, idb.socket.getaddrinfo
        self.addCleanup(lambda: (setattr(idb, 'tailscale_status', saved[0]), setattr(idb.socket, 'getaddrinfo', saved[1])))

    def resolve(self, *addresses):
        def getaddrinfo(host, port, **kwargs):
            self.lookups.append((host, port))
            return [(None, None, None, None, (address, port)) for address in addresses]
        idb.socket.getaddrinfo = getaddrinfo

    def test_loopback_db_url_needs_no_tailscale(self):
        def no_tailscale():
            raise AssertionError('a loopback db_url must not ask Tailscale')
        idb.tailscale_status = no_tailscale
        for url in ('http://127.0.0.1:8123', 'http://[::1]:8123', 'http://localhost:8123', 'http://LOCALHOST.:8123', 'http://127.0.0.2:8123'):
            self.assertEqual(idb.send_check(url), (True, 'loopback address, no Tailscale check'), url)
        for url in ('http://localhost.example.com:8123', 'http://127.0.0.1.example.com:8123', 'http://10.0.0.5:8123', 'http://100.101.102.103:8123'):
            self.assertFalse(idb.is_loopback(url), url)
        self.assertEqual(idb.send_check(''), (False, 'no db_url in client.json (run idb capture on --db-url URL)'))

    def test_other_db_url_needs_tailscale_and_tailnet_addresses_only(self):
        idb.tailscale_status = lambda: {'BackendState': 'Stopped'}
        self.resolve('100.101.102.103')
        self.assertEqual(idb.send_check(REMOTE_DB), (False, 'Tailscale is not running'))
        self.assertEqual(self.lookups, [])
        idb.tailscale_status = lambda: {'BackendState': 'Running'}
        self.assertTrue(idb.send_check(REMOTE_DB)[0])
        self.assertEqual(self.lookups, [('db.example.ts.net.', 8123)])
        self.resolve('fd7a:115c:a1e0::1%tailscale0')
        self.assertTrue(idb.send_check('https://db.example.ts.net.')[0])
        self.assertEqual(self.lookups[-1], ('db.example.ts.net.', 443))
        self.resolve('93.184.216.34')
        self.assertEqual(idb.send_check(REMOTE_DB), (False, 'db.example.ts.net. resolves to an address outside the tailnet (93.184.216.34)'))
        self.resolve('100.101.102.103', '93.184.216.34')
        self.assertFalse(idb.send_check(REMOTE_DB)[0])
        self.resolve()
        self.assertFalse(idb.send_check(REMOTE_DB)[0])

        def fail(*args, **kwargs):
            raise OSError('Name or service not known')
        idb.socket.getaddrinfo = fail
        self.assertEqual(idb.send_check(REMOTE_DB), (False, 'db.example.ts.net. does not resolve'))

    def test_bad_urls_are_refused(self):
        self.assertEqual(idb.clean_url(' http://127.0.0.1:8123/ ', '--db-url'), DB)
        self.assertEqual(idb.clean_url('https://db.example.ts.net.', '--db-url'), 'https://db.example.ts.net.')
        for value in ('', '127.0.0.1:8123', 'localhost:8123', 'ftp://127.0.0.1:8123', 'http://', 'http://127.0.0.1:port', 'http://127.0.0.1:8123/?user=x'):
            with self.assertRaises(SystemExit, msg=value):
                idb.clean_url(value, '--db-url')


class Timestamps(unittest.TestCase):
    def test_each_python_gives_the_same_time(self):
        cases = {'2026-11-16T06:00:01.500Z': '2026-11-16 06:00:01.500', '2026-11-16T06:00:01Z': '2026-11-16 06:00:01.000',
                 '2026-11-16T06:00:01.123456789Z': '2026-11-16 06:00:01.123', '2026-11-16T06:00:01.5Z': '2026-11-16 06:00:01.500',
                 '2026-11-16T08:00:01.250+02:00': '2026-11-16 06:00:01.250', '2026-11-16T08:00:01.250+0200': '2026-11-16 06:00:01.250',
                 '2026-11-16T06:00:01.250': '2026-11-16 06:00:01.250', '2026-11-16T25:00:01Z': '', '2026-11-16 06:00:01': '',
                 '2026-11-16T06:00:01Zjunk': '', 'yesterday': '', None: '', 17: ''}
        self.assertEqual({value: idb.to_ch_time(value) for value in cases}, cases)


class StablePython(unittest.TestCase):
    def setUp(self):
        self.folder = Path(tempfile.mkdtemp())

    def fake(self, name, output, code=0):
        path = self.folder / name
        path.write_text(f'#!/bin/sh\necho "{output}"\nexit {code}\n')
        path.chmod(0o755)
        return path

    def test_prefers_compression_zstd_then_any_python_39(self):
        old, plain, zstd, broken = self.fake('old', '0 0'), self.fake('plain', '1 0'), self.fake('zstd', '1 1'), self.fake('broken', '', 1)
        self.assertEqual(idb.stable_python([self.folder / 'missing', None, broken, old, plain, zstd]), str(zstd))
        self.assertEqual(idb.stable_python([old, plain, broken]), str(plain))
        with self.assertRaises(SystemExit):
            idb.stable_python([old, broken])
        self.assertEqual(idb.stable_python([sys.executable]), sys.executable)  # the probe runs on this Python too

class CodexForwardOnlyAndGit(Base):
    def test_codex_git_branch_and_repo_from_session_meta(self):
        path = self.tmp / 'rollout.jsonl'
        path.write_bytes(line({'type': 'session_meta', 'ordinal': 0, 'payload': {'id': 'g', 'cwd': '/gone', 'git': {'branch': 'feat/SHOP-142-x', 'repository_url': 'https://github.com/acme/weather-cli.git'}}}))
        post, _ = self.ship(path, harness='codex', profile='.codex')
        self.assertEqual((post.rows[0]['git_branch'], post.rows[0]['repo']), ('feat/SHOP-142-x', 'acme/weather-cli'))

    def test_codex_files_before_since_are_skipped(self):
        import os, time as _time
        codex = self.tmp / '.codex/sessions/2026/11/16'
        codex.mkdir(parents=True)
        old, new = codex / 'old.jsonl', codex / 'new.jsonl'
        old.write_text('{}\n'); new.write_text('{}\n')
        os.utime(old, (_time.time() - 3600, _time.time() - 3600))
        original = idb.HOME
        try:
            idb.HOME = self.tmp
            names = [p.name for h, _, p, _ in idb.iter_files(0, codex_since=_time.time() - 60) if h == 'codex']
        finally:
            idb.HOME = original
        self.assertEqual(names, ['new.jsonl'])

    def test_archived_codex_file_keeps_its_key(self):
        import time as _time
        name = 'rollout-2026-11-16T05-25-24-7c2e5a91-4b3d-48f0-9e6a-2d1f8b7c6a05.jsonl'
        live = self.tmp / '.codex/sessions/2026/11/16' / name
        live.parent.mkdir(parents=True)
        live.write_bytes(line({'type': 'session_meta', 'ordinal': 0, 'payload': {'id': 'c1', 'cwd': '/w'}}))
        original = idb.HOME
        try:
            idb.HOME = self.tmp
            before = [(p, k) for h, _, p, k in idb.iter_files(0) if h == 'codex']
            post, _ = self.ship(live, harness='codex', profile='.codex', file_key=before[0][1])
            archived = self.tmp / '.codex/archived_sessions' / name
            archived.parent.mkdir(parents=True)
            live.rename(archived)
            with open(archived, 'ab') as handle:
                handle.write(line({'type': 'response_item', 'ordinal': 1, 'payload': {'type': 'message', 'role': 'user', 'content': []}}))
            after = [(p, k) for h, _, p, k in idb.iter_files(0) if h == 'codex']
            moved, _ = self.ship(archived, harness='codex', profile='.codex', file_key=after[0][1])
            stub = self.tmp / '.codex/sessions/2026/11/16' / name
            stub.write_bytes(b'')
            os.utime(stub, (_time.time() - 60, _time.time() - 60))
            both = [(p, k) for h, _, p, k in idb.iter_files(0) if h == 'codex']
        finally:
            idb.HOME = original
        self.assertEqual(before, [(live, str(live))])
        self.assertEqual(after, [(archived, str(live))])
        self.assertEqual([r['offset'] for r in moved.rows], [len(line({'type': 'session_meta', 'ordinal': 0, 'payload': {'id': 'c1', 'cwd': '/w'}}))])
        self.assertEqual(moved.rows[0]['session_id'], 'c1')
        self.assertEqual(both, [(archived, str(live))])



class Sandbox(unittest.TestCase):
    """capture on/off and sweep against a temporary HOME; the timer, Tailscale and the network are stubbed."""

    def setUp(self):
        self.home = Path(tempfile.mkdtemp())
        self.saved = {k: getattr(idb, k) for k in ('HOME', 'CONFIG', 'STATE', 'SHARE', 'CLAUDE_SETTINGS', 'CODEX_CONFIG',
                                                   'timer_install', 'timer_remove', 'timer_active', 'stable_python', 'tailscale_status',
                                                   'local_stack_env', 'post_rows', 'fetch_progress', 'fetch_deleted', 'idle_priority',
                                                   'fetch_rules', 'post_discovery')}
        self.saved_config_dir = os.environ.pop('CLAUDE_CONFIG_DIR', None)
        idb.idle_priority = lambda: None
        idb.HOME, idb.CONFIG = self.home, self.home / '.config/intellagents'
        idb.STATE, idb.SHARE = self.home / '.local/state/intellagents', self.home / '.local/share/intellagents'
        idb.CLAUDE_SETTINGS, idb.CODEX_CONFIG = self.home / '.claude/settings.json', self.home / '.codex/config.toml'
        idb.timer_install = idb.timer_remove = lambda *a: None
        idb.timer_active = lambda: False
        idb.stable_python = lambda: '/usr/bin/python3'
        idb.tailscale_status = lambda: {'Self': {'DNSName': 'box.example.ts.net.'}, 'BackendState': 'Running'}
        idb.local_stack_env = lambda: {'IDB_INGEST_PASSWORD': 'pw'}
        self.posted = []
        idb.post_rows = lambda payload, password: self.posted.append(payload)
        idb.fetch_deleted = lambda host, password: (set(), set())
        idb.fetch_rules = lambda host, password: None  # a server before M4: ingest all
        idb.post_discovery = lambda table, columns, rows, password: None
        (self.home / '.claude').mkdir()
        (self.home / '.codex').mkdir()

    def tearDown(self):
        for key, value in self.saved.items():
            setattr(idb, key, value)
        if self.saved_config_dir is not None:
            os.environ['CLAUDE_CONFIG_DIR'] = self.saved_config_dir

    def on(self, db_url=DB, otlp_url=OTLP, no_telemetry=False, stdin=None):
        args = argparse.Namespace(db_url=db_url, otlp_url=otlp_url, no_telemetry=no_telemetry, ingest_password_stdin=stdin is not None)
        with patch.object(idb.sys, 'stdin', io.StringIO(stdin or '')), contextlib.redirect_stdout(io.StringIO()) as out:
            idb.capture_on(args)
        return out.getvalue()

    def client(self):
        return json.loads((idb.CONFIG / 'client.json').read_text())

    def last_sweep(self):
        return json.loads((idb.STATE / 'last_sweep.json').read_text())

    def run_command(self, command, args=None):
        with contextlib.redirect_stdout(io.StringIO()) as out:
            code = command(args)
        return code, out.getvalue()

    def off(self):
        with contextlib.redirect_stdout(io.StringIO()) as out:
            idb.capture_off(None)
        return out.getvalue()

    def settings(self):
        return json.loads(idb.CLAUDE_SETTINGS.read_text())

    def restore(self):
        path = idb.STATE / 'restore.json'
        return json.loads(path.read_text()) if path.exists() else None

    def unreadable_codex(self):
        """This Python cannot check config.toml, as with a TOML 1.1 file and tomllib before Python 3.15. Same on each Python version."""
        if tomllib is None:
            return patch.object(idb, 'tomllib', None)
        return patch.object(idb.tomllib, 'loads', side_effect=tomllib.TOMLDecodeError('Invalid statement', '', 0))

    def on_that_stops_before(self, path, **options):
        """capture on that stops after the restore.json write and before the write of path."""
        real = idb.write_private

        def write(target, text):
            if Path(target) == path:
                raise OSError('No space left on device')
            real(target, text)

        with patch.object(idb, 'write_private', write), self.assertRaises(OSError):
            self.on(**options)

    def test_failed_on_writes_nothing(self):
        settings = '{"model": "x",\n'
        codex = 'model = "x"\n'
        idb.CLAUDE_SETTINGS.write_text(settings)
        idb.CODEX_CONFIG.write_text(codex)
        with self.assertRaises(json.JSONDecodeError):
            self.on()
        self.assertEqual((idb.CLAUDE_SETTINGS.read_text(), idb.CODEX_CONFIG.read_text()), (settings, codex))
        self.assertFalse((idb.STATE / 'restore.json').exists())

    @unittest.skipUnless(tomllib, 'tomllib needs Python 3.11 or later')
    def test_off_keeps_files_created_by_on_when_user_added_content(self):
        self.on()
        data = json.loads(idb.CLAUDE_SETTINGS.read_text())
        data['enabledPlugins'] = {'x': True}
        idb.CLAUDE_SETTINGS.write_text(json.dumps(data, indent=2) + '\n')
        idb.CODEX_CONFIG.write_text(idb.CODEX_CONFIG.read_text() + '\n[projects."/w"]\ntrust_level = "trusted"\n')
        self.off()
        self.assertEqual(json.loads(idb.CLAUDE_SETTINGS.read_text()), {'enabledPlugins': {'x': True}})
        self.assertNotIn(OTLP, idb.CODEX_CONFIG.read_text())
        self.assertIn('trust_level', idb.CODEX_CONFIG.read_text())

    def test_off_removes_files_created_by_on_when_nothing_was_added(self):
        self.on()
        self.off()
        self.assertFalse(idb.CLAUDE_SETTINGS.exists())
        self.assertFalse(idb.CODEX_CONFIG.exists())

    def test_on_twice_and_late_codex_folder_restore_cleanly(self):
        settings = json.dumps({'env': {'A': '1'}}, indent=2) + '\n'
        idb.CLAUDE_SETTINGS.write_text(settings)
        (self.home / '.codex').rmdir()
        self.on()
        (self.home / '.codex').mkdir()
        idb.CODEX_CONFIG.write_text('[otel] # telemetry\nexporter = "none"\n')
        self.on()
        self.on()
        self.off()
        self.assertEqual(idb.CLAUDE_SETTINGS.read_text(), settings)
        self.assertEqual(idb.CODEX_CONFIG.read_text(), '[otel] # telemetry\nexporter = "none"\n')

    def test_on_off_with_other_hooks_is_byte_equal(self):
        settings = json.dumps({'env': {'A': '1'}, 'hooks': {
            'SessionStart': [{'matcher': '^(startup|resume)$', 'hooks': [{'type': 'command', 'command': 'bash s.sh session', 'timeout': 10}]}],
            'Stop': [{'hooks': [{'type': 'command', 'command': 'notify-send done'}]}]}}, indent=2) + '\n'
        idb.CLAUDE_SETTINGS.write_text(settings)
        self.on()
        self.on()
        data = json.loads(idb.CLAUDE_SETTINGS.read_text())
        self.assertEqual(idb.installed_hook_events(data), list(idb.HOOK_EVENTS))
        self.assertEqual(len(data['hooks']['Stop']), 2)
        self.assertTrue(data['hooks']['SessionEnd'][0]['hooks'][0]['command'].endswith(f"{idb.SHARE / 'collector'} kick"))
        self.off()
        self.assertEqual(idb.CLAUDE_SETTINGS.read_text(), settings)

    def test_off_without_restore_record_still_removes_our_hooks(self):
        idb.CLAUDE_SETTINGS.write_text(json.dumps({'hooks': {'Stop': [{'hooks': [{'type': 'command', 'command': 'say hi'}]}]}}, indent=2) + '\n')
        self.on()
        (idb.STATE / 'restore.json').unlink()
        self.off()
        data = json.loads(idb.CLAUDE_SETTINGS.read_text())
        self.assertEqual(idb.installed_hook_events(data), [])
        self.assertEqual(data['hooks']['Stop'], [{'hooks': [{'type': 'command', 'command': 'say hi'}]}])
        self.assertNotIn('SessionEnd', data['hooks'])

    def test_reconcile_finds_each_gap_and_fix_resends_only_those(self):
        self.on()
        server = {}  # file_key -> set of stored offsets, kept by the fake insert

        def insert(payload, password):
            for raw in payload.decode().splitlines():
                row = json.loads(raw)
                server.setdefault(row['file_key'], set()).add(row['offset'])
                self.posted.append(row['file_key'])

        idb.post_rows = insert
        idb.fetch_progress = lambda host, password: {k: (max(v), len(v)) for k, v in server.items() if v}
        folder = self.home / '.claude/projects/p'
        folder.mkdir(parents=True)
        paths = {}
        for name in ('ok', 'pending', 'missing', 'holes', 'behind'):
            paths[name] = folder / f'{name}.jsonl'
            paths[name].write_bytes(b''.join(line({'type': 'user', 'sessionId': name, 'n': n}) for n in range(3)))
        idb.sweep(max_age_days=0)
        with open(paths['pending'], 'ab') as handle:
            handle.write(line({'type': 'user', 'sessionId': 'pending', 'n': 3}))
        offsets = {name: sorted(server[str(path)]) for name, path in paths.items()}
        server[str(paths['missing'])].clear()
        server[str(paths['holes'])].discard(offsets['holes'][1])
        server[str(paths['behind'])].discard(offsets['behind'][2])
        result = idb.reconcile_check('box', 'pw', 0)
        self.assertEqual({name: [Path(k).stem for k, _ in items] for name, items in result.items() if items},
                         {'ok': ['ok'], 'pending': ['pending'], 'missing': ['missing'], 'holes': ['holes'], 'behind': ['behind']})
        self.assertEqual(idb.reconcile(type('A', (), {'fix': False})()), 1)
        self.posted.clear()
        self.assertEqual(idb.reconcile(type('A', (), {'fix': True})()), 0)
        sent = {name: self.posted.count(str(path)) for name, path in paths.items()}
        self.assertEqual(sent, {'ok': 0, 'pending': 1, 'missing': 3, 'holes': 3, 'behind': 3})

    def test_resend_resets_only_matching_files_then_all(self):
        self.on()
        folder = self.home / '.claude/projects/p'
        workflow = folder / 'main' / 'subagents' / 'workflows' / 'wf_1'
        workflow.mkdir(parents=True)
        main, agent = folder / 'main.jsonl', workflow / 'agent-a1.jsonl'
        main.write_bytes(line({'type': 'user', 'sessionId': 'main'}))
        agent.write_bytes(line({'type': 'user', 'sessionId': 'main', 'agentId': 'a1'}))
        sent = []
        idb.post_rows = lambda payload, password: sent.extend(json.loads(raw)['file_key'] for raw in payload.decode().splitlines())
        idb.sweep(max_age_days=0)
        self.assertTrue((idb.STATE / 'history_done').exists())
        state = idb.State(idb.STATE / 'offsets.sqlite3')
        state.db.execute('INSERT INTO meta VALUES (?, ?)', (json.dumps(['t3-code', 's']), 'digest'))
        state.db.commit()
        self.assertEqual(idb.resend(type('A', (), {'all': False, 'path_contains': ''})()), 2)
        self.assertEqual(idb.resend(type('A', (), {'all': False, 'path_contains': '/subagents/workflows/'})()), 0)
        self.assertFalse((idb.STATE / 'history_done').exists())
        self.assertEqual(state.get(str(agent))[0], 0)
        self.assertEqual(state.get(str(main))[0], main.stat().st_size)
        sent.clear()
        idb.sweep()
        self.assertEqual(sent, [str(agent)])
        self.assertEqual(idb.resend(type('A', (), {'all': True, 'path_contains': None})()), 0)
        self.assertEqual(state.db.execute('SELECT count(*) FROM files').fetchone()[0] + state.db.execute('SELECT count(*) FROM meta').fetchone()[0], 0)
        sent.clear()
        idb.sweep()
        self.assertEqual(sorted(sent), sorted([str(main), str(agent)]))

    def test_capture_on_keeps_codex_since_and_defaults_to_all_history(self):
        self.on()
        self.assertEqual(json.loads((idb.CONFIG / 'client.json').read_text())['codex_since'], 0)
        client = json.loads((idb.CONFIG / 'client.json').read_text())
        client['codex_since'] = 1794812464.5
        (idb.CONFIG / 'client.json').write_text(json.dumps(client))
        self.on()
        self.assertEqual(json.loads((idb.CONFIG / 'client.json').read_text())['codex_since'], 1794812464.5)
        client['codex_since'] = 0
        (idb.CONFIG / 'client.json').write_text(json.dumps(client))
        self.on()
        self.assertEqual(json.loads((idb.CONFIG / 'client.json').read_text())['codex_since'], 0)

    def test_reconcile_stored_finds_files_that_are_gone(self):
        self.on()
        claude = self.home / '.claude/projects/p/kept.jsonl'
        claude.parent.mkdir(parents=True)
        claude.write_text('{}\n')
        archived = self.home / '.codex/archived_sessions/rollout-2026-11-16T05-25-24-x.jsonl'
        archived.parent.mkdir(parents=True)
        archived.write_text('{}\n')
        t3 = self.home / '.t3/userdata/statev2.sqlite'
        t3.parent.mkdir(parents=True)
        t3.write_text('')
        stored = {str(claude): (0, 1), str(self.home / '.claude/projects/p/gone.jsonl'): (0, 1),
                  str(self.home / '.codex/sessions/2026/11/16/rollout-2026-11-16T05-25-24-x.jsonl'): (0, 1),
                  str(t3) + '#meta': (0, 1), str(t3) + '#link': (0, 1), str(self.home / 'desktop/a.json') + '#meta': (0, 1)}
        result = idb.stored_check('box', 'pw', fetch=lambda host, password: stored)
        self.assertEqual({kind: (count, [Path(k).name for k in missing]) for kind, (count, missing) in result.items()},
                         {'claude': (2, ['gone.jsonl']), 'codex': (1, []), 'metadata': (3, ['a.json#meta'])})
        idb.fetch_progress = lambda host, password: stored
        self.assertEqual(idb.reconcile(type('A', (), {'fix': False, 'stored': True})()), 1)

    def test_reconcile_stored_with_hook_keys(self):
        """The hook inventory sends config records with file keys that end in #hook (a settings or hooks.json path)."""
        self.on()
        settings = self.home / '.claude/settings.json'
        codex = self.home / '.codex/hooks.json'
        codex.write_text('{}')
        stored = {str(settings) + '#hook': (0, 1), str(codex) + '#hook': (0, 1)}
        result = idb.stored_check('box', 'pw', fetch=lambda host, password: stored)
        self.assertEqual({kind: (count, [Path(k).name for k in missing]) for kind, (count, missing) in result.items()},
                         {})

    def test_symlinked_settings_stay_a_link(self):
        real = self.home / 'dotfiles-settings.json'
        real.write_text(json.dumps({'model': 'x'}, indent=2) + '\n')
        idb.CLAUDE_SETTINGS.symlink_to(real)
        self.on()
        self.off()
        self.assertTrue(idb.CLAUDE_SETTINGS.is_symlink())
        self.assertEqual(json.loads(real.read_text()), {'model': 'x'})

    def write_transcripts(self, count):
        folder = self.home / '.claude/projects/p'
        folder.mkdir(parents=True)
        paths = []
        for i in range(count):
            path = folder / f's{i}.jsonl'
            path.write_bytes(line({'type': 'user', 'sessionId': f's{i}'}))
            old = time.time() - 30 * 86400  # older than the 14-day window
            os.utime(path, (old, old))
            paths.append(path)
        return paths

    def test_unreadable_file_does_not_stop_the_sweep(self):
        self.on()
        bad, good = self.write_transcripts(2)
        bad.chmod(0)
        try:
            idb.sweep()
        finally:
            bad.chmod(0o600)
        result = json.loads((idb.STATE / 'last_sweep.json').read_text())
        self.assertEqual((result['lines'], result['file_errors']), (1, 1))
        self.assertFalse((idb.STATE / 'history_done').exists())

    def test_interrupted_first_sweep_keeps_full_history_mode(self):
        self.on()
        self.write_transcripts(3)
        calls = {'n': 0}

        def flaky(payload, password):
            calls['n'] += 1
            if calls['n'] == 2:
                raise urllib.error.URLError('sleep')
            self.posted.append(payload)

        idb.post_rows = flaky
        idb.sweep()
        self.assertFalse((idb.STATE / 'history_done').exists())
        idb.post_rows = lambda payload, password: self.posted.append(payload)
        idb.sweep()
        self.assertTrue((idb.STATE / 'history_done').exists())
        self.assertEqual(len(self.posted), 3)

    def sent_keys(self):
        return {json.loads(raw)['file_key'] for payload in self.posted for raw in payload.decode().splitlines()}

    def test_a_new_collector_version_reads_all_history_once(self):
        """An older collector wrote an empty history_done. The first sweep of this VERSION reads all history, so an old file that no
        sweep sent (for example of a harness that this version adds) ships. Later sweeps read only the last SWEEP_DAYS days."""
        self.on()
        idb.STATE.mkdir(parents=True, exist_ok=True)
        (idb.STATE / 'history_done').touch()
        old = self.write_transcripts(1)[0]
        idb.post_rows = lambda payload, password: self.posted.append(payload)
        idb.sweep()
        self.assertEqual(self.sent_keys(), {str(old)})
        self.assertEqual((idb.STATE / 'history_done').read_text().strip(), idb.VERSION)
        self.assertTrue(idb.history_current())
        self.posted.clear()
        late = old.parent / 'late.jsonl'
        late.write_bytes(line({'type': 'user', 'sessionId': 'late'}))
        stamp = time.time() - 30 * 86400
        os.utime(late, (stamp, stamp))
        idb.sweep()
        self.assertEqual(self.sent_keys(), set())

    def test_a_failed_sweep_keeps_the_full_history_pass(self):
        self.on()
        idb.STATE.mkdir(parents=True, exist_ok=True)
        (idb.STATE / 'history_done').write_text('0.0.1\n')
        old = self.write_transcripts(1)[0]
        idb.post_rows = lambda payload, password: (_ for _ in ()).throw(urllib.error.URLError('down'))
        idb.sweep()
        self.assertFalse(idb.history_current())
        idb.post_rows = lambda payload, password: self.posted.append(payload)
        idb.sweep()
        self.assertEqual(self.sent_keys(), {str(old)})
        self.assertTrue(idb.history_current())

    def test_capture_on_needs_a_db_url_and_writes_nothing_without_one(self):
        for db_url in (None, 'localhost:8123'):
            with self.assertRaises(SystemExit) as raised:
                self.on(db_url=db_url)
            self.assertIn('--db-url', str(raised.exception))
        self.assertFalse((idb.CONFIG / 'client.json').exists())
        self.assertFalse(idb.CLAUDE_SETTINGS.exists())
        self.assertFalse(idb.SHARE.exists())

    def test_capture_on_stores_the_urls_and_a_rerun_keeps_them(self):
        self.on(db_url=DB + '/', otlp_url=OTLP + '/')
        self.assertEqual((self.client()['db_url'], self.client()['otlp_url']), (DB, OTLP))
        self.on(db_url=None, otlp_url=None)
        self.assertEqual((self.client()['db_url'], self.client()['otlp_url']), (DB, OTLP))
        self.assertEqual(json.loads(idb.CLAUDE_SETTINGS.read_text())['env']['OTEL_EXPORTER_OTLP_ENDPOINT'], OTLP)
        if tomllib:
            self.assertEqual(tomllib.loads(idb.CODEX_CONFIG.read_text())['otel']['exporter']['otlp-http']['endpoint'], f'{OTLP}/v1/logs')
        self.on(db_url='http://localhost:9000', otlp_url=None)
        self.assertEqual((self.client()['db_url'], self.client()['otlp_url']), ('http://localhost:9000', OTLP))

    def test_status_shows_the_urls_and_the_telemetry(self):
        self.on()
        _, out = self.run_command(idb.capture_status)
        self.assertIn(f'database:         {DB}', out)
        self.assertIn(f'telemetry URL:    {OTLP}', out)
        self.assertIn('Claude telemetry: on', out)
        self.assertIn(f'Codex telemetry:  {"on" if tomllib else "not checked"}', out)

    def test_no_telemetry_and_no_otlp_url_change_only_the_hooks(self):
        settings = json.dumps({'model': 'x'}, indent=2) + '\n'
        codex = 'model = "x"\n'
        for options in ({'no_telemetry': True}, {'otlp_url': None}):
            (idb.CONFIG / 'client.json').unlink(missing_ok=True)  # no stored otlp_url
            idb.CLAUDE_SETTINGS.write_text(settings)
            idb.CODEX_CONFIG.write_text(codex)
            out = self.on(**options)
            self.assertIn('Telemetry settings not changed', out)
            data = json.loads(idb.CLAUDE_SETTINGS.read_text())
            self.assertNotIn('env', data)
            self.assertEqual(idb.installed_hook_events(data), list(idb.HOOK_EVENTS))
            self.assertEqual(idb.CODEX_CONFIG.read_text(), codex)
            restore = json.loads((idb.STATE / 'restore.json').read_text())
            self.assertNotIn('claude_env', restore)
            self.assertNotIn('codex_otel', restore)
            self.off()
            self.assertEqual(idb.CLAUDE_SETTINGS.read_text(), settings)
            self.assertEqual(idb.CODEX_CONFIG.read_text(), codex)
        self.assertEqual(self.client()['otlp_url'], '')

    def test_codex_config_is_not_changed_without_tomllib(self):
        idb.CODEX_CONFIG.write_text('model = "x"\n')
        with patch.object(idb, 'tomllib', None):
            out = self.on()
        self.assertIn('idb capture on: Codex telemetry not checked: Python 3.11 or later must check ~/.codex/config.toml. The file did not change.', out)
        self.assertIn('Claude Code telemetry on (new sessions). Telemetry settings not changed: Codex (not checked).', out)
        self.assertEqual(idb.CODEX_CONFIG.read_text(), 'model = "x"\n')

    @unittest.skipUnless(tomllib, 'tomllib needs Python 3.11 or later')
    def test_port_change_and_new_password_stay_ours(self):
        settings, codex = json.dumps({'model': 'x'}, indent=2) + '\n', 'model = "x"\n'
        idb.CLAUDE_SETTINGS.write_text(settings)
        idb.CODEX_CONFIG.write_text(codex)
        self.on(otlp_url='http://127.0.0.1:14318')
        out = self.on(otlp_url='http://127.0.0.1:14319', stdin='second\n')
        self.assertIn('Claude Code and Codex telemetry on (new sessions).', out)
        self.assertEqual(self.settings()['env']['OTEL_EXPORTER_OTLP_ENDPOINT'], 'http://127.0.0.1:14319')
        self.assertEqual(self.settings()['env']['OTEL_EXPORTER_OTLP_HEADERS'], 'Authorization=Bearer second')
        self.assertIn('"http://127.0.0.1:14319/v1/logs"', idb.CODEX_CONFIG.read_text())
        self.assertNotIn('second', json.dumps(self.restore()))  # restore.json keeps hashes, not values
        self.off()
        self.assertEqual((idb.CLAUDE_SETTINGS.read_text(), idb.CODEX_CONFIG.read_text()), (settings, codex))
        self.on(otlp_url='http://127.0.0.1:14320')
        self.assertEqual(self.settings()['env']['OTEL_EXPORTER_OTLP_ENDPOINT'], 'http://127.0.0.1:14320')
        self.assertIn('"http://127.0.0.1:14320/v1/logs"', idb.CODEX_CONFIG.read_text())

    @unittest.skipUnless(tomllib, 'tomllib needs Python 3.11 or later')
    def test_three_ports_without_off_then_off_restore_each_original(self):
        settings = json.dumps({'env': {'CLAUDE_CODE_ENABLE_TELEMETRY': '1', 'A': '1'}}, indent=2) + '\n'
        codex = 'model = "x"\n\n[otel]\nexporter = "none"\n'
        idb.CLAUDE_SETTINGS.write_text(settings)
        idb.CODEX_CONFIG.write_text(codex)
        for port in (14318, 14319, 14320):
            self.on(otlp_url=f'http://127.0.0.1:{port}')
            self.assertEqual(self.settings()['env']['OTEL_EXPORTER_OTLP_ENDPOINT'], f'http://127.0.0.1:{port}')
            self.assertIn(f'"http://127.0.0.1:{port}/v1/logs"', idb.CODEX_CONFIG.read_text())
        self.off()
        self.assertEqual((idb.CLAUDE_SETTINGS.read_text(), idb.CODEX_CONFIG.read_text()), (settings, codex))

    def test_claude_runs_that_stop_before_the_write_keep_the_value_ours(self):
        settings = json.dumps({'model': 'x'}, indent=2) + '\n'
        idb.CLAUDE_SETTINGS.write_text(settings)
        first = 'http://127.0.0.1:14318'
        self.on(otlp_url=first)
        for port in (14319, 14320):
            self.on_that_stops_before(idb.CLAUDE_SETTINGS, otlp_url=f'http://127.0.0.1:{port}')
            self.assertEqual(self.restore()['claude_written']['OTEL_EXPORTER_OTLP_ENDPOINT'],
                             [idb.value_hash(f'http://127.0.0.1:{port}'), idb.value_hash(first)])
            self.assertEqual(self.settings()['env']['OTEL_EXPORTER_OTLP_ENDPOINT'], first)
        out = self.on(otlp_url='http://127.0.0.1:14321')
        self.assertIn('Claude Code', out.split('telemetry on')[0])
        self.assertEqual(self.settings()['env']['OTEL_EXPORTER_OTLP_ENDPOINT'], 'http://127.0.0.1:14321')
        self.off()
        self.assertEqual(idb.CLAUDE_SETTINGS.read_text(), settings)

    @unittest.skipUnless(tomllib, 'tomllib needs Python 3.11 or later')
    def test_codex_run_that_stops_before_the_write_keeps_the_endpoint_ours(self):
        codex = 'model = "x"\n'
        idb.CODEX_CONFIG.write_text(codex)
        self.on(otlp_url='http://127.0.0.1:14318')
        self.on_that_stops_before(idb.CODEX_CONFIG, otlp_url='http://127.0.0.1:14319')
        self.assertEqual(self.restore()['codex_written'], [idb.value_hash('http://127.0.0.1:14319/v1/logs'), idb.value_hash('http://127.0.0.1:14318/v1/logs')])
        self.assertIn('"http://127.0.0.1:14318/v1/logs"', idb.CODEX_CONFIG.read_text())
        out = self.on(otlp_url='http://127.0.0.1:14320')
        self.assertIn('Claude Code and Codex telemetry on (new sessions).', out)
        self.assertIn('"http://127.0.0.1:14320/v1/logs"', idb.CODEX_CONFIG.read_text())
        self.off()
        self.assertEqual(idb.CODEX_CONFIG.read_text(), codex)

    def test_on_leaves_a_codex_config_that_it_cannot_check(self):
        codex = 'model = "x"\n\n[otel]\nexporter = "none"\n'
        idb.CODEX_CONFIG.write_text(codex)
        with self.unreadable_codex():
            out = self.on()
            _, status = self.run_command(idb.capture_status)
        self.assertEqual(idb.CODEX_CONFIG.read_text(), codex)
        self.assertEqual(idb.installed_hook_events(self.settings()), list(idb.HOOK_EVENTS))
        self.assertEqual(self.settings()['env']['OTEL_EXPORTER_OTLP_ENDPOINT'], OTLP)
        self.assertIn('idb capture on: Codex telemetry not checked: ', out)
        self.assertIn('Claude Code telemetry on (new sessions). Telemetry settings not changed: Codex (not checked).', out)
        self.assertIn('Codex telemetry:  not checked', status)

    @unittest.skipUnless(tomllib, 'tomllib needs Python 3.11 or later')
    def test_off_keeps_only_the_codex_records_when_it_cannot_check_codex(self):
        self.on()
        codex = idb.CODEX_CONFIG.read_text()
        records = {key: self.restore()[key] for key in idb.CODEX_RECORDS}
        with self.unreadable_codex():
            self.on()
            self.assertEqual({key: self.restore()[key] for key in idb.CODEX_RECORDS}, records)
            code, out = self.run_command(idb.capture_off)
        self.assertFalse(code)
        self.assertEqual(idb.CODEX_CONFIG.read_text(), codex)
        self.assertEqual(self.restore(), records)
        self.assertIn('Codex telemetry left as it is (not checked)', out)
        self.assertIn('idb capture off: Codex telemetry not checked: ', out)
        self.assertEqual(idb.installed_hook_events(self.settings() if idb.CLAUDE_SETTINGS.exists() else {}), [])
        idb.CLAUDE_SETTINGS.write_text(json.dumps({'env': {'OTEL_LOG_USER_PROMPTS': '1'}}, indent=2) + '\n')
        with self.unreadable_codex():
            self.on()
            self.assertEqual(self.settings()['env']['OTEL_LOG_USER_PROMPTS'], '0')
            self.off()
        self.assertEqual(self.settings(), {'env': {'OTEL_LOG_USER_PROMPTS': '1'}})
        self.assertEqual(idb.CODEX_CONFIG.read_text(), codex)

    @unittest.skipUnless(tomllib, 'tomllib needs Python 3.11 or later')
    def test_off_without_tomllib_leaves_the_codex_table(self):
        self.on()
        codex = idb.CODEX_CONFIG.read_text()
        records = {key: self.restore()[key] for key in idb.CODEX_RECORDS}
        with patch.object(idb, 'tomllib', None):
            out = self.off()
        self.assertEqual(idb.CODEX_CONFIG.read_text(), codex)
        self.assertEqual(self.restore(), records)
        self.assertIn('idb capture off: Codex telemetry not checked: Python 3.11 or later must check ~/.codex/config.toml. '
                      'The [otel] table of this collector stays in the file', out)

    def test_no_telemetry_ignores_a_codex_config_that_it_cannot_check(self):
        codex = 'model = "x"\n'
        idb.CODEX_CONFIG.write_text(codex)
        with self.unreadable_codex():
            out = self.on(no_telemetry=True)
        self.assertIn('Telemetry settings not changed (--no-telemetry).', out)
        self.assertEqual(idb.CODEX_CONFIG.read_text(), codex)

    def test_on_and_off_leave_a_foreign_claude_env(self):
        forms = (({'OTEL_EXPORTER_OTLP_ENDPOINT': 'https://u:secret@ingest.example.com:4318/otlp?k=v',
                   'OTEL_EXPORTER_OTLP_HEADERS': 'Authorization=Bearer other-token'}, 'sends telemetry to https://ingest.example.com:4318'),
                 ({'OTEL_EXPORTER_OTLP_LOGS_ENDPOINT': 'https://ingest.example.com/v1/logs'}, 'sends telemetry to https://ingest.example.com'),
                 ({'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT': 'https://ingest.example.com/v1/traces'}, 'sends telemetry to https://ingest.example.com'),
                 ({'OTEL_EXPORTER_OTLP_HEADERS': 'Authorization=Bearer other-token'}, 'has other telemetry settings (OTEL_EXPORTER_OTLP_HEADERS)'))
        for other, note in forms:
            with self.subTest(keys=sorted(other)):
                env = {'A': '1', **other}
                idb.CLAUDE_SETTINGS.write_text(json.dumps({'env': env}, indent=2) + '\n')
                out = self.on()
                self.assertEqual(self.settings()['env'], env)
                self.assertEqual(idb.installed_hook_events(self.settings()), list(idb.HOOK_EVENTS))
                self.assertFalse({'claude_env', 'claude_written'} & set(self.restore()))
                self.assertIn('Claude Code (another address)', out)
                self.assertIn(f'idb capture on: Claude Code {note}. Left as it is.', out)
                for secret in ('secret', 'u:', '/otlp', 'k=v', '/v1/', 'other-token', 'Bearer'):
                    self.assertNotIn(secret, out)
                _, status = self.run_command(idb.capture_status)
                self.assertIn('Claude telemetry: another address', status)
                out = self.off()
                self.assertEqual(self.settings(), {'env': env})
                self.assertIn('Claude Code telemetry left as it is (another address)', out)
                self.assertNotIn('Claude Code and Codex telemetry settings restored', out)

    def test_our_header_goes_when_the_endpoint_becomes_another_address(self):
        """Our header holds the ingest password, and Claude Code sends it to every endpoint in the env."""
        for command in ('on', 'off'):
            with self.subTest(command=command):
                self.on()
                data = self.settings()
                ours = data['env']['OTEL_EXPORTER_OTLP_HEADERS']
                data['env']['OTEL_EXPORTER_OTLP_ENDPOINT'] = 'https://ingest.example.com'
                idb.CLAUDE_SETTINGS.write_text(json.dumps(data, indent=2) + '\n')
                out = self.on() if command == 'on' else self.off()
                env = self.settings().get('env', {})
                self.assertNotIn('OTEL_EXPORTER_OTLP_HEADERS', env)
                self.assertEqual(env['OTEL_EXPORTER_OTLP_ENDPOINT'], 'https://ingest.example.com')
                self.assertEqual(env['CLAUDE_CODE_ENABLE_TELEMETRY'], '1')  # another collector writes the same value
                self.assertIn(idb.HEADERS_REMOVED, out)
                self.assertNotIn(ours, out)
                idb.CLAUDE_SETTINGS.write_text('{}\n')
                (idb.STATE / 'restore.json').unlink(missing_ok=True)

    def test_our_header_stays_when_no_other_endpoint_is_set(self):
        self.on()
        data = self.settings()
        data['env']['OTEL_EXPORTER_OTLP_PROTOCOL'] = 'grpc'
        idb.CLAUDE_SETTINGS.write_text(json.dumps(data, indent=2) + '\n')
        out = self.on()
        self.assertIn('OTEL_EXPORTER_OTLP_HEADERS', self.settings()['env'])
        self.assertNotIn(idb.HEADERS_REMOVED, out)

    def test_our_header_goes_also_with_no_record(self):
        env = {'OTEL_EXPORTER_OTLP_ENDPOINT': 'https://ingest.example.com', 'OTEL_EXPORTER_OTLP_HEADERS': 'Authorization=Bearer pw'}
        idb.CLAUDE_SETTINGS.write_text(json.dumps({'env': env}, indent=2) + '\n')
        out = self.on()
        self.assertEqual(self.settings()['env'], {'OTEL_EXPORTER_OTLP_ENDPOINT': 'https://ingest.example.com'})
        self.assertIn(idb.HEADERS_REMOVED, out)

    def test_our_header_stays_next_to_our_own_endpoint(self):
        env = {'OTEL_EXPORTER_OTLP_ENDPOINT': OTLP, 'OTEL_EXPORTER_OTLP_HEADERS': 'Authorization=Bearer pw'}
        idb.CLAUDE_SETTINGS.write_text(json.dumps({'env': env}, indent=2) + '\n')
        out = self.on()
        self.assertEqual(self.settings()['env'], env)
        self.assertNotIn(idb.HEADERS_REMOVED, out)

    def test_our_header_goes_when_no_address_is_set(self):
        env = {'OTEL_EXPORTER_OTLP_PROTOCOL': 'grpc', 'OTEL_EXPORTER_OTLP_HEADERS': 'Authorization=Bearer pw', 'CLAUDE_CODE_ENABLE_TELEMETRY': '1'}
        idb.CLAUDE_SETTINGS.write_text(json.dumps({'env': env}, indent=2) + '\n')
        out = self.on()
        self.assertNotIn('OTEL_EXPORTER_OTLP_HEADERS', self.settings()['env'])
        self.assertIn(idb.HEADERS_REMOVED, out)

    def test_off_keeps_our_header_next_to_our_own_endpoint_and_removes_it_without_client_json(self):
        self.on()
        env = {'OTEL_EXPORTER_OTLP_ENDPOINT': OTLP, 'OTEL_EXPORTER_OTLP_HEADERS': 'Authorization=Bearer pw'}
        idb.CLAUDE_SETTINGS.write_text(json.dumps({'env': env}, indent=2) + '\n')
        (idb.STATE / 'restore.json').unlink()
        out = self.off()
        self.assertEqual(self.settings()['env'], env)
        self.assertNotIn(idb.HEADERS_REMOVED, out)
        (idb.CONFIG / 'client.json').unlink()
        out = self.off()
        self.assertEqual(self.settings()['env'], {'OTEL_EXPORTER_OTLP_ENDPOINT': OTLP})
        self.assertIn(idb.HEADERS_REMOVED, out)

    @unittest.skipUnless(tomllib, 'tomllib needs Python 3.11 or later')
    def test_codex_note_skips_a_parent_endpoint_and_our_own_endpoint(self):
        idb.CODEX_CONFIG.write_text('model = "x"\n')
        self.on()
        codex = idb.CODEX_CONFIG.read_text().replace('[otel]\n', '[otel]\nendpoint = "https://other.example.com"\n', 1)
        idb.CODEX_CONFIG.write_text(codex)
        for out in (self.on(), self.on(), self.off()):
            self.assertNotIn(idb.CODEX_PASSWORD_LEFT, out)

    @unittest.skipUnless(tomllib, 'tomllib needs Python 3.11 or later')
    def test_codex_note_only_for_our_header_at_another_endpoint(self):
        idb.CODEX_CONFIG.write_text('model = "x"\n')
        self.on()
        codex = idb.CODEX_CONFIG.read_text().replace('trace_exporter = "none"',
                                                     'trace_exporter = { otlp-http = { endpoint = "https://traces.example.com/v1/traces" } }')
        idb.CODEX_CONFIG.write_text(codex)
        out = self.on()
        self.assertIn('Codex sends telemetry to https://traces.example.com', out)
        self.assertNotIn(idb.CODEX_PASSWORD_LEFT, out)

    @unittest.skipUnless(tomllib, 'tomllib needs Python 3.11 or later')
    def test_codex_warns_when_our_password_stays_next_to_another_address(self):
        idb.CODEX_CONFIG.write_text('model = "x"\n')
        self.on()
        codex = idb.CODEX_CONFIG.read_text().replace(f'{OTLP}/v1/logs', 'https://ingest.example.com/v1/logs')
        idb.CODEX_CONFIG.write_text(codex)
        for out in (self.on(), self.off()):
            self.assertEqual(idb.CODEX_CONFIG.read_text(), codex)
            self.assertIn(idb.CODEX_PASSWORD_LEFT, out)
            self.assertNotIn('Bearer', out)

    @unittest.skipUnless(tomllib, 'tomllib needs Python 3.11 or later')
    def test_on_and_off_leave_a_foreign_codex_endpoint(self):
        codex = 'model = "x"\n\n[otel]\nexporter = { otlp-http = { endpoint = "https://u:secret@example.com:4318/v1/logs?k=v", protocol = "binary" } }\n'
        idb.CODEX_CONFIG.write_text(codex)
        out = self.on()
        self.assertEqual(idb.CODEX_CONFIG.read_text(), codex)
        self.assertIn('Claude Code telemetry on (new sessions). Telemetry settings not changed: Codex (another address).', out)
        self.assertIn('idb capture on: Codex sends telemetry to https://example.com:4318. Left as it is.', out)
        for secret in ('secret', 'u:', '/v1/logs', 'k=v'):
            self.assertNotIn(secret, out)
        self.assertFalse(set(idb.CODEX_RECORDS) & set(self.restore()))
        _, status = self.run_command(idb.capture_status)
        self.assertIn('Codex telemetry:  another address', status)
        out = self.off()
        self.assertEqual(idb.CODEX_CONFIG.read_text(), codex)
        self.assertIn('Claude Code telemetry settings restored, Codex telemetry left as it is (another address).', out)

    @unittest.skipUnless(tomllib, 'tomllib needs Python 3.11 or later')
    def test_each_codex_endpoint_form_of_another_address_stays(self):
        forms = ('[otel]\nexporter = { otlp-grpc = { endpoint = "https://ingest.example.com:4317" } }\n',
                 '[otel]\nexporter = "none"\ntrace_exporter = { otlp-http = { endpoint = "https://ingest.example.com/v1/traces", protocol = "binary" } }\n',
                 '[otel]\nenvironment = "prod"\n\n[otel.exporter.otlp-http]\nendpoint = "https://ingest.example.com/v1/logs"\nprotocol = "json"\n')
        for codex in forms:
            with self.subTest(codex=codex):
                idb.CODEX_CONFIG.write_text(codex)
                out = self.on()
                self.assertEqual(idb.CODEX_CONFIG.read_text(), codex)
                self.assertIn('Codex sends telemetry to https://ingest.example.com', out)
                self.off()
                self.assertEqual(idb.CODEX_CONFIG.read_text(), codex)

    @unittest.skipUnless(tomllib, 'tomllib needs Python 3.11 or later')
    def test_our_codex_table_in_another_layout_stays_ours(self):
        codex = 'model = "x"\n'
        idb.CODEX_CONFIG.write_text(codex)
        self.on()
        ours = idb.codex_block('pw', OTLP)
        layout = ('[otel]\ntrace_exporter = "none"\nmetrics_exporter = "statsig"\n'
                  f'exporter = {{otlp-http = {{protocol = "binary", headers = {{"authorization" = "Bearer pw"}}, endpoint = "{OTLP}/v1/logs"}}}}\n'
                  'environment   =   "dev"\nlog_user_prompt = false\n')
        idb.CODEX_CONFIG.write_text(idb.CODEX_CONFIG.read_text().replace(ours, layout))
        self.assertIn('Claude Code and Codex telemetry on (new sessions).', self.on())
        self.assertIn(ours, idb.CODEX_CONFIG.read_text())
        self.off()
        self.assertEqual(idb.CODEX_CONFIG.read_text(), codex)

    def test_off_leaves_values_that_another_collector_wrote_over_ours(self):
        private = {'hooks': [{'type': 'command', 'command': PRIVATE_HOOK_COMMAND, 'timeout': 3}]}
        idb.CLAUDE_SETTINGS.write_text(json.dumps({'hooks': {event: [private] for event in idb.HOOK_EVENTS}}, indent=2) + '\n')
        self.on()
        data = self.settings()
        data['env'].update({'OTEL_EXPORTER_OTLP_ENDPOINT': 'https://ingest.example.com', 'OTEL_EXPORTER_OTLP_HEADERS': 'Authorization=Bearer other-token'})
        idb.CLAUDE_SETTINGS.write_text(json.dumps(data, indent=2) + '\n')
        out = self.off()
        self.assertEqual(self.settings(), {'hooks': {event: [private] for event in idb.HOOK_EVENTS}, 'env': data['env']})
        self.assertIn('Claude Code telemetry left as it is (another address)', out)
        self.assertIn('idb capture off: Claude Code sends telemetry to https://ingest.example.com. Left as it is.', out)

    @unittest.skipUnless(tomllib, 'tomllib needs Python 3.11 or later')
    def test_off_leaves_a_codex_table_that_another_program_wrote_over_ours(self):
        self.on()
        other = '[otel]\nexporter = { otlp-http = { endpoint = "https://ingest.example.com/v1/logs", protocol = "binary" } }\n'
        idb.CODEX_CONFIG.write_text(other)
        out = self.off()
        self.assertEqual(idb.CODEX_CONFIG.read_text(), other)
        self.assertIsNone(self.restore())
        self.assertIn('Codex telemetry left as it is (another address)', out)
        self.assertIn('idb capture off: Codex sends telemetry to https://ingest.example.com. Left as it is.', out)

    def test_on_keeps_a_value_that_another_program_wrote_over_ours(self):
        self.on()
        data = self.settings()
        data['env']['OTEL_EXPORTER_OTLP_ENDPOINT'] = 'https://ingest.example.com'
        idb.CLAUDE_SETTINGS.write_text(json.dumps(data, indent=2) + '\n')
        out = self.on()
        kept = {key: value for key, value in data['env'].items() if key != 'OTEL_EXPORTER_OTLP_HEADERS'}
        self.assertEqual(self.settings()['env'], kept)  # every value stays, except our header with the ingest password
        self.assertFalse({'claude_env', 'claude_written'} & set(self.restore()))
        self.assertIn('Claude Code (another address)', out)

    def test_off_restores_the_originals_when_our_endpoint_keys_are_gone(self):
        settings = json.dumps({'env': {'A': '1'}}, indent=2) + '\n'
        idb.CLAUDE_SETTINGS.write_text(settings)
        self.on()
        data = self.settings()
        data['env'] = {key: value for key, value in data['env'].items() if not key.startswith('OTEL_EXPORTER_OTLP_')}
        idb.CLAUDE_SETTINGS.write_text(json.dumps(data, indent=2) + '\n')
        self.assertIn('Claude Code and Codex telemetry settings restored', self.off())
        self.assertEqual(idb.CLAUDE_SETTINGS.read_text(), settings)

    def test_password_from_stdin_replaces_the_stored_one(self):
        self.on(stdin='first\n')
        self.assertEqual(idb.ingest_password(), 'first')
        self.on()
        self.assertEqual(idb.ingest_password(), 'first')  # a stored password comes before the db container
        self.on(stdin='second\n')
        self.assertEqual(idb.ingest_password(), 'second')

    def test_machine_name_falls_back_to_the_host_name(self):
        idb.tailscale_status = lambda: {}
        with patch.object(idb.socket, 'gethostname', return_value='Workstation.lan'):
            self.on()
        self.assertEqual((self.client()['host'], self.client()['os_hostname']), ('workstation', 'Workstation.lan'))

    def test_inserts_and_queries_go_to_the_db_url(self):
        self.on(db_url='http://127.0.0.1:18123')
        urls = []

        class Response:
            status = 200

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def read(self):
                return b''

        def urlopen(req, timeout=None):
            urls.append(req.full_url)
            return Response()

        with patch.object(idb.urllib.request, 'urlopen', urlopen):
            self.saved['post_rows'](b'{}\n', 'pw')  # the real one: setUp stubs idb.post_rows
            idb.post_media('blobs', ('sha256',), [{'sha256': 'x'}], 'pw')
            idb.fetch_progress('box', 'pw')
        self.assertEqual([url.split('?')[0] for url in urls], ['http://127.0.0.1:18123/'] * 3)

    def test_sweep_sends_to_a_loopback_db_url_without_tailscale(self):
        idb.tailscale_status = lambda: {'BackendState': 'Stopped'}
        self.on()
        self.write_transcripts(1)
        idb.sweep(max_age_days=0)
        self.assertEqual((len(self.posted), self.last_sweep()['lines']), (1, 1))

    def test_sweep_and_reconcile_skip_a_remote_db_url_when_tailscale_is_off(self):
        self.on(db_url=REMOTE_DB)
        idb.tailscale_status = lambda: {'BackendState': 'Stopped'}
        self.write_transcripts(1)
        idb.sweep(max_age_days=0)
        self.assertEqual(self.posted, [])
        self.assertEqual(self.last_sweep()['skipped'], 'tailnet not ready (Tailscale is not running); nothing sent')
        code, out = self.run_command(idb.reconcile, argparse.Namespace(fix=False, stored=False))
        self.assertEqual((code, out.strip()), (2, 'idb reconcile: tailnet not ready (Tailscale is not running); nothing checked'))

    def test_enroll_refuses_a_loopback_install(self):
        self.on()
        with patch.object(idb.subprocess, 'run') as run, self.assertRaises(SystemExit) as raised:
            idb.enroll(argparse.Namespace(host='laptop'))
        self.assertEqual(str(raised.exception), 'This install accepts history only from this computer. Multi-machine import needs a Tailscale install.')
        run.assert_not_called()

    def test_enroll_gives_the_urls_to_the_other_computer(self):
        self.on(db_url=REMOTE_DB, otlp_url='http://db.example.ts.net.:4318')
        calls = []
        with patch.object(idb.subprocess, 'run', side_effect=lambda command, **kwargs: calls.append((command, kwargs.get('input')))):
            idb.enroll(argparse.Namespace(host='laptop'))
        self.assertEqual(calls[1], (['ssh', 'laptop', 'python3 ~/.local/share/intellagents/collector capture on --ingest-password-stdin '
                                     '--db-url http://db.example.ts.net.:8123 --otlp-url http://db.example.ts.net.:4318'], 'pw\n'))

    def codex_pair(self):
        folder = self.home / '.codex/sessions/2026/11/16'
        folder.mkdir(parents=True)
        plain = folder / 'rollout-2026-11-16T05-25-24-a.jsonl'
        plain.write_bytes(line({'type': 'session_meta', 'ordinal': 0, 'payload': {'id': 'a', 'cwd': '/w'}}))
        packed = folder / 'rollout-2026-11-16T05-25-24-b.jsonl.zst'
        packed.write_bytes(b'not read without compression.zstd')
        return plain, packed

    def test_without_zstd_compressed_codex_files_are_skipped_and_counted(self):
        self.on()
        plain, packed = self.codex_pair()
        fix = '1 file skipped. Install Python 3.14 or later to read compressed Codex files. Then run idb capture on again.'
        with patch.object(idb, 'ZSTD', None), patch.object(idb.urllib.request, 'urlopen', side_effect=urllib.error.URLError('no server')):
            self.assertEqual([p.name for h, _, p, _ in idb.iter_files(0) if h == 'codex'], [plain.name])
            self.assertEqual(idb.skipped_compressed(), 1)
            self.assertEqual(idb.skipped_compressed(codex_since=time.time() + 60), 0)
            self.assertIn(f'compressed Codex: {fix}', self.run_command(idb.capture_status)[1])  # before a sweep: counted here
            idb.sweep(max_age_days=0)
            self.assertEqual((self.last_sweep()['compressed_skipped'], self.last_sweep()['file_errors']), (1, 0))
            self.assertIn(f'compressed Codex: {fix}', self.run_command(idb.capture_status)[1])
            code, out = self.run_command(idb.doctor)
        self.assertEqual(code, 1)
        self.assertIn(f'FAIL compressed Codex files are read — {fix}', out)
        self.assertIn('ok   sweep can send to the database — loopback address, no Tailscale check', out)
        self.assertEqual([json.loads(row)['offset'] for payload in self.posted for row in payload.decode().splitlines()], [0])
        self.assertTrue((idb.STATE / 'history_done').exists())
        self.assertTrue((idb.STATE / 'compressed_skipped').exists())

    @unittest.skipUnless(idb.ZSTD, 'compression.zstd needs Python 3.14 or later')
    def test_a_python_with_zstd_later_sends_the_skipped_files(self):
        self.on()
        _plain, packed = self.codex_pair()
        with patch.object(idb, 'ZSTD', None):
            idb.sweep(max_age_days=0)
        self.posted.clear()
        packed.write_bytes(idb.ZSTD.compress(line({'type': 'session_meta', 'ordinal': 0, 'payload': {'id': 'b', 'cwd': '/w'}})))
        old = time.time() - 30 * 86400  # outside the 14-day window
        os.utime(packed, (old, old))
        idb.sweep()
        self.assertEqual([json.loads(row)['session_id'] for payload in self.posted for row in payload.decode().splitlines()], ['b'])
        self.assertEqual(self.last_sweep()['compressed_skipped'], 0)
        self.assertFalse((idb.STATE / 'compressed_skipped').exists())
        self.assertTrue((idb.STATE / 'history_done').exists())


class ReconcileScan(Base):
    def test_scan_matches_open_lines_across_chunks_and_zst(self):
        first = b'a' * ((1 << 20) - 1) + b'\n'  # ends exactly at the first read chunk
        second = b'b' * 10 + b'\n'
        content = first + second + b'\n' + b'{"partial'
        path = self.tmp / 's.jsonl'
        path.write_bytes(content)
        starts = [start for start, _ in idb.open_lines(path, 0)]
        expected = (len(content), len(starts), starts[-1], len(content) - len(b'{"partial'))
        self.assertEqual(idb.scan_file(path), expected)
        if idb.ZSTD:
            zst = self.tmp / 'r.jsonl.zst'
            zst.write_bytes(idb.ZSTD.compress(content))
            self.assertEqual(idb.scan_file(zst), expected)
        for raw, want in ((b'', (0, 0, 0, 0)), (b'{"open', (6, 0, 0, 0)), (b'x\n', (2, 1, 0, 2))):
            path.write_bytes(raw)
            self.assertEqual(idb.scan_file(path), want)

    def test_classify(self):
        scan = (300, 3, 200, 300)  # lines at offsets 0, 100 and 200
        cases = [
            ((scan, 300, (200, 3)), idb.OK),
            (((310, 3, 200, 300), 300, (200, 3)), idb.OK),  # a partial last line is not shipped yet
            ((scan, 100, (100, 2)), idb.PENDING),  # the store is behind: the next sweep ships it
            ((scan, 400, None), idb.PENDING),  # the file is shorter than the store: the sweep restarts it
            ((scan, 300, None), idb.MISSING),
            ((scan, 300, (200, 2)), idb.HOLES),
            ((scan, 300, (100, 2)), idb.BEHIND),
            (((0, 0, 0, 0), 0, None), idb.OK),
        ]
        for args, want in cases:
            self.assertEqual(idb.classify(*args)[0], want, args)
        self.assertEqual(idb.classify(scan, 400, (200, 3), zst=True)[0], idb.OK)
        # Outside the 14-day window the sweep never visits the file, so a store that is behind is a gap, not pending.
        self.assertEqual(idb.classify(scan, 0, None, sweep_visits=False)[0], idb.MISSING)
        self.assertEqual(idb.classify(scan, 0, (200, 3), sweep_visits=False)[0], idb.OK)

    def test_scan_cache_reused_while_size_and_mtime_match(self):
        path = self.tmp / 's.jsonl'
        path.write_bytes(line({'type': 'user'}) * 2)
        calls, original = [], idb.scan_file
        idb.scan_file = lambda p: calls.append(p) or original(p)
        try:
            first = idb.cached_scan(self.state, path, str(path))
            self.assertEqual(idb.cached_scan(self.state, path, str(path)), first)
            self.assertEqual(len(calls), 1)
            with open(path, 'ab') as handle:
                handle.write(line({'type': 'user'}))
            self.assertEqual(idb.cached_scan(self.state, path, str(path))[0][1], 3)
            stat = path.stat()
            os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 10 ** 9))  # same size, new mtime
            idb.cached_scan(self.state, path, str(path))
            self.assertEqual(len(calls), 3)
        finally:
            idb.scan_file = original


class Kick(unittest.TestCase):
    def setUp(self):
        self.saved_popen, self.saved_config = idb.subprocess.Popen, idb.CONFIG
        idb.CONFIG = Path(tempfile.mkdtemp())

    def tearDown(self):
        idb.subprocess.Popen, idb.CONFIG = self.saved_popen, self.saved_config

    def test_kick_never_raises(self):
        for failure in (FileNotFoundError('systemctl'), PermissionError('launchctl'), RuntimeError('dbus')):
            def fail(*args, failure=failure, **kwargs):
                raise failure
            idb.subprocess.Popen = fail
            self.assertEqual(idb.kick(), 0)

    def test_kick_starts_the_unit_detached(self):
        calls = []
        idb.subprocess.Popen = lambda command, **kwargs: calls.append((command, kwargs))
        self.assertEqual(idb.kick(), 0)
        command, kwargs = calls[0]
        self.assertIn('kickstart' if platform.system() == 'Darwin' else '--no-block', command)
        self.assertTrue(kwargs['start_new_session'])
        self.assertEqual({kwargs[k] for k in ('stdin', 'stdout', 'stderr')}, {idb.subprocess.DEVNULL})
        calls.clear()
        (idb.CONFIG / 'off').touch()
        self.assertEqual(idb.kick(), 0)
        self.assertEqual(calls, [])

    def test_kick_command_exits_0_fast_and_silent(self):
        home = Path(tempfile.mkdtemp())
        started = time.monotonic()
        result = subprocess.run([sys.executable, str(ROOT / 'bin/idb'), 'kick'], capture_output=True, env={'HOME': str(home), 'PATH': ''})
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'', b''))
        self.assertLess(time.monotonic() - started, 1)
        hook_input = {'session_id': '5b8d2e17-6c4a-4f93-a1d0-8e7f3c2b9d64', 'cwd': '/work/source', 'hook_event_name': 'Stop',
                      'last_assistant_message': 'marker from a private reply'}
        result = subprocess.run([sys.executable, str(ROOT / 'bin/idb'), 'kick'], capture_output=True, input=line(hook_input),
                                env={'HOME': str(home), 'PATH': ''})
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'', b''))
        self.assertFalse((home / '.local/state/intellagents').exists())

    def test_iter_files_lists_no_hook_firing_journal(self):
        home = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, home, ignore_errors=True)
        state = home / '.local/state/intellagents'
        (state / 'hook-firings').mkdir(parents=True)
        (state / 'hook-firings/2026-11-20.jsonl').write_text('{"type": "idb_hook", "event": "Stop"}\n')
        transcript = home / '.claude/projects/p/s.jsonl'
        transcript.parent.mkdir(parents=True)
        transcript.write_text('{}\n')
        with patch.object(idb, 'HOME', home), patch.object(idb, 'STATE', state), patch.dict(os.environ):
            os.environ.pop('CLAUDE_CONFIG_DIR', None)
            self.assertEqual([path for _harness, _profile, path, _key in idb.iter_files(0)], [transcript])


class MacPrivacy(unittest.TestCase):
    def test_protected_folders_are_never_touched(self):
        home = '/Users/alex'
        for cwd in ('/Users/alex/Documents/x', '/Users/alex/Library/Mobile Documents/com~apple~CloudDocs/y', '/Users/alex/Desktop', '/Volumes/disk/z'):
            self.assertTrue(idb.mac_protected(cwd, home=home, system='Darwin'), cwd)
        for cwd in ('/Users/alex/projects/storefront', '/Users/alex/.t3/worktrees/a/b', '/Users/alex/Documentsx'):
            self.assertFalse(idb.mac_protected(cwd, home=home, system='Darwin'), cwd)
        self.assertFalse(idb.mac_protected('/home/alex/Documents/x', home='/home/alex', system='Linux'))

    def test_case_of_protected_folders(self):
        """A path typed in another case: macOS disks ignore case by default, so the test ignores case on macOS only."""
        self.assertTrue(idb.mac_protected('/Users/alex/documents/x', home='/Users/alex', system='Darwin'))
        self.assertTrue(idb.mac_protected('/volumes/disk/z', home='/Users/alex', system='Darwin'))
        self.assertTrue(idb.mac_protected('/users/ALEX/DESKTOP', home='/Users/alex', system='Darwin'))
        self.assertFalse(idb.mac_protected('/Users/alex/documentsx', home='/Users/alex', system='Darwin'))
        self.assertFalse(idb.mac_protected('/home/alex/documents/x', home='/home/alex', system='Linux'))


class SessionMetadata(Base):
    def test_cowork_and_protected_repo(self):
        from unittest.mock import patch
        root = self.tmp / 'Library/Application Support/Claude/local-agent-mode-sessions/o/u/local_1/.claude/projects'
        root.mkdir(parents=True)
        (root / 'a.jsonl').write_bytes(line({'type': 'user', 'sessionId': 'native', 'message': {'role': 'user', 'content': 'fixture'}}))
        with patch.object(idb, 'HOME', self.tmp), patch.object(idb.platform, 'system', return_value='Darwin'):
            found = list(idb.iter_files(0))
            self.assertEqual(found[0][:2], ('claude-code', 'claude-desktop-cowork'))
            with patch.object(idb.subprocess, 'run') as run:
                self.assertEqual(idb.repo_for(str(root)), '')
                run.assert_not_called()

    def t3_fixture(self):
        import sqlite3
        path = self.tmp / '.t3/userdata/statev2.sqlite'
        path.parent.mkdir(parents=True)
        db = sqlite3.connect(path)
        db.executescript('''PRAGMA journal_mode=WAL;
          CREATE TABLE projection_projects(project_id, workspace_root);
          CREATE TABLE orchestration_v2_projection_threads(thread_id, project_id, title, payload_json, updated_at);
          CREATE TABLE orchestration_v2_projection_provider_threads(thread_id, payload_json, updated_at);
          CREATE TABLE provider_session_runtime(thread_id, resume_cursor_json);''')
        db.execute('INSERT INTO projection_projects VALUES (?, ?)', ('p', '/repo'))
        db.execute('INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?, ?)',
                   ('t', 'p', 'Real title', json.dumps({'branch': 'main', 'worktreePath': '/worktree'}), '2026-01-01'))
        db.execute('INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?, ?)',
                   ('t', json.dumps({'nativeThreadRef': {'nativeId': 'native'}}), '2026-01-01'))
        db.execute('INSERT INTO provider_session_runtime VALUES (?, ?)', ('t', json.dumps({'threadId': 'import:claudeAgent:legacy', 'resume': 'legacy'})))
        db.execute('INSERT INTO provider_session_runtime VALUES (?, ?)', ('t', json.dumps({'threadId': 'legacy-codex'})))
        db.commit()
        return path, db

    def test_t3_snapshot_includes_wal_and_legacy(self):
        path, db = self.t3_fixture()
        try:
            records = list(idb.t3_metadata(path))
            self.assertEqual({r['session_id'] for r in records}, {'native', 'legacy', 'legacy-codex'})
            self.assertEqual(records[0]['title'], 'Real title')
            self.assertEqual(records[0]['project_root'], '/repo')
            self.assertEqual(records[0]['branch'], 'main')
            self.assertEqual(records[0]['worktree'], '/worktree')
        finally:
            db.close()

    def test_desktop_json_and_prior_sessions(self):
        root = self.tmp / 'desktop'
        path = root / 'org/user/a.json'
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps({'sessionId': 'ui', 'cliSessionId': 'native', 'priorCliSessionIds': ['old'],
                                    'title': 'Desktop title', 'cwd': '/repo', 'prs': ['https://github.com/a/b/pull/1']}))
        records = list(idb.desktop_metadata(root))
        self.assertEqual({r['session_id'] for _, r in records}, {'native', 'old'})
        self.assertEqual(records[0][1]['title'], 'Desktop title')
        path.write_text('{')
        self.assertEqual(list(idb.desktop_metadata(root)), [])

    def test_changes_and_failed_delivery(self):
        from unittest.mock import patch
        path, db = self.t3_fixture()
        post = FakePost()
        try:
            with patch.object(idb, 'HOME', self.tmp), patch.object(idb.platform, 'system', return_value='Linux'):
                with self.assertRaises(urllib.error.URLError):
                    idb.ship_metadata(self.state, 'test', 'pw', FakePost(fail=True))
                self.assertEqual(idb.ship_metadata(self.state, 'test', 'pw', post), 3)
                self.assertEqual(idb.ship_metadata(self.state, 'test', 'pw', post), 0)
                db.execute("UPDATE orchestration_v2_projection_threads SET title = 'Changed title'")
                db.commit()
                self.assertEqual(idb.ship_metadata(self.state, 'test', 'pw', post), 3)
                self.assertEqual(post.rows[0]['offset'], post.rows[3]['offset'])
                self.assertEqual(post.rows[0]['file_key'], str(path) + '#meta')
                self.assertTrue(all(r['harness'] == 'meta' for r in post.rows))
        finally:
            db.close()



class T3Links(Base):
    """T3 Code orchestration rows become idb.links records between native session ids, for any mix of providers."""

    def fixture(self):
        import sqlite3
        path = self.tmp / '.t3/userdata/statev2.sqlite'
        path.parent.mkdir(parents=True)
        db = sqlite3.connect(path)
        db.executescript('''
          CREATE TABLE projection_projects(project_id, workspace_root);
          CREATE TABLE provider_session_runtime(thread_id, resume_cursor_json);
          CREATE TABLE orchestration_v2_projection_threads(thread_id, project_id, title, payload_json, updated_at);
          CREATE TABLE orchestration_v2_projection_provider_threads(provider_thread_id, thread_id, provider, driver, first_run_ordinal, last_run_ordinal, payload_json, updated_at);
          CREATE TABLE orchestration_v2_projection_subagents(subagent_id, thread_id, run_id, child_thread_id, origin, status, driver, started_at, completed_at, payload_json);''')
        def native(thread, driver, first, last, native_id, created):
            db.execute('INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                       (f'pt-{native_id}', thread, driver, driver, first, last, json.dumps({'nativeThreadRef': {'driver': driver, 'nativeId': native_id}, 'createdAt': created}), created))
        native('P', 'claudeAgent', 1, 16, 'claude-main', '2026-11-16T01:00:00.000Z')
        native('P', 'codex', 17, 23, 'codex-cont', '2026-11-16T02:00:00.000Z')
        native('P', 'geminiAgent', 24, 30, 'gem-1', '2026-11-16T03:00:00.000Z')
        native('C', 'codex', 1, 3, 'codex-kid', '2026-11-16T02:10:00.000Z')
        native('L', 'claudeAgent', 1, 1, 'claude-lin', '2026-11-16T01:30:00.000Z')
        for thread, lineage in (('P', {}), ('C', {'parentThreadId': 'P', 'relationshipToParent': 'subagent'}), ('L', {'parentThreadId': 'P', 'relationshipToParent': 'subagent'})):
            db.execute('INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?, ?)', (thread, 'p', thread, json.dumps({'lineage': lineage, 'createdAt': '2026-11-16T01:30:00.000Z'}), '2026'))
        db.execute('INSERT INTO orchestration_v2_projection_subagents VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                   ('node:delegated', 'P', 'run:thread:P:ordinal:18', 'C', 'app_owned', 'completed', 'codex', '2026-11-16T02:10:00.000Z', '2026-11-16T02:20:00.000Z', '{}'))
        db.execute('INSERT INTO orchestration_v2_projection_subagents VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                   ('node:native', 'P', 'run:thread:P:ordinal:2', 'thread:subagent:x', 'provider_native', 'completed', 'claudeAgent', '2026-11-16T01:05:00.000Z', '',
                    json.dumps({'nativeTaskRef': {'driver': 'claudeAgent', 'nativeId': 'a777bb2040faf80e9'}})))
        db.execute('INSERT INTO orchestration_v2_projection_subagents VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                   ('node:workflow', 'P', 'run:thread:P:ordinal:3', 'thread:subagent:w', 'provider_native', 'completed', 'claudeAgent', '2026-11-16T01:10:00.000Z', '',
                    json.dumps({'nativeTaskRef': {'driver': 'claudeAgent', 'nativeId': 'w4f3ic60h'}, 'workflow': {'runHandles': {'runId': 'wf_85a9d6ec-8e7'}}})))
        db.execute('INSERT INTO orchestration_v2_projection_subagents VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                   ('node:background', 'P', 'run:thread:P:ordinal:4', 'thread:subagent:b', 'provider_native', 'completed', 'claudeAgent', '2026-11-16T01:12:00.000Z', '',
                    json.dumps({'nativeTaskRef': {'driver': 'claudeAgent', 'nativeId': 't8b2kq1zp'}})))
        db.commit()
        return path, db

    def test_links_for_delegation_mirror_continuation_and_lineage(self):
        path, db = self.fixture()
        try:
            links = list(idb.t3_links(path))
        finally:
            db.close()
        got = {(r['kind'], r['child_id'], r['parent_id'], r['detail'].get('provider'), r['source']) for r in links}
        self.assertEqual(got, {
            (idb.LinkKind.DELEGATED, 'codex-kid', 'codex-cont', 'codex', 't3-code'),
            (idb.LinkKind.SUBAGENT, 'a777bb2040faf80e9', 'claude-main', 'claude', 't3-code'),
            (idb.LinkKind.WORKFLOW, 'wf_85a9d6ec-8e7', 'claude-main', 'claude', 't3-code'),
            (idb.LinkKind.CONTINUATION, 'codex-cont', 'claude-main', 'codex', 't3-code'),
            (idb.LinkKind.CONTINUATION, 'gem-1', 'claude-main', 'geminiAgent', 't3-code'),
            (idb.LinkKind.DELEGATED, 'claude-lin', 'claude-main', 'claude', 't3-code'),
        })
        delegated = next(r for r in links if r['spawn_ref'] == 'node:delegated')
        self.assertEqual((delegated['ts'], delegated['detail']['parent_thread'], delegated['detail']['child_thread'], delegated['detail']['title']),
                         ('2026-11-16T02:10:00.000Z', 'P', 'C', 'C'))

    def test_t3_workflow_task_maps_to_its_run_and_a_background_task_gives_no_link(self):
        path, db = self.fixture()
        try:
            links = {r['spawn_ref']: r for r in idb.t3_links(path)}
        finally:
            db.close()
        self.assertEqual((links['node:workflow']['kind'], links['node:workflow']['child_id']), (idb.LinkKind.WORKFLOW, 'wf_85a9d6ec-8e7'))
        self.assertNotIn('node:background', links)

    def test_a_pi_thread_links_and_titles_by_its_session_id(self):
        """T3 Code names a Pi session by its file path (nativeThreadRef.nativeId). Each record names the session id of the file name."""
        path, db = self.fixture()
        pi_file = '/home/u/.pi/agent/sessions/--work--/2026-11-16T04-00-00-000Z_pppp1111-0000-4000-8000-000000000009.jsonl'
        pi_id = 'pppp1111-0000-4000-8000-000000000009'
        try:
            db.execute('INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                       ('pt-pi', 'Q', 'pi', 'pi', 1, 2, json.dumps({'nativeThreadRef': {'driver': 'pi', 'nativeId': pi_file},
                                                                    'createdAt': '2026-11-16T04:00:00.000Z'}), '2026'))
            db.execute('INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?, ?)',
                       ('Q', 'p', 'Pi task', json.dumps({'lineage': {'parentThreadId': 'P', 'relationshipToParent': 'subagent'},
                                                           'createdAt': '2026-11-16T04:00:00.000Z'}), '2026'))
            db.commit()
            links = list(idb.t3_links(path))
            titles = {record['session_id']: record['title'] for record in idb.t3_metadata(path)}
        finally:
            db.close()
        self.assertIn((idb.LinkKind.DELEGATED, pi_id), {(r['kind'], r['child_id']) for r in links})
        self.assertNotIn(pi_file, {r['child_id'] for r in links} | {r['parent_id'] for r in links})
        self.assertEqual(titles.get(pi_id), 'Pi task')
        self.assertNotIn(pi_file, titles)

    def test_older_t3_without_orchestration_tables_gives_no_links(self):
        import sqlite3
        path = self.tmp / 'old.sqlite'
        sqlite3.connect(path).close()
        self.assertEqual(list(idb.t3_links(path)), [])

    def launch_fixture(self):
        """The base fixture plus a sender thread S and threads that its messages start (t3_thread_launch).
        - S has 3 native sessions whose run ranges overlap (runs 17-491 and 24-360). Run 30 is in both. at_run picks codex-s2,
          the runs table names claude-s3: the runs table is exact.
        - mcp:launch:k is launched by S. W (web) and N (no sender) get no launch link. D has a subagents row, so the subagents rule covers it."""
        path, db = self.fixture()
        db.executescript('''
          CREATE TABLE orchestration_v2_projection_messages(message_id, thread_id, run_id, role, created_at, payload_json);
          CREATE TABLE orchestration_v2_projection_runs(run_id, thread_id, provider_thread_id);''')

        def native(thread, driver, first, last, native_id, created):
            db.execute('INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                       (f'pt-{native_id}', thread, driver, driver, first, last, json.dumps({'nativeThreadRef': {'driver': driver, 'nativeId': native_id}, 'createdAt': created}), created))

        def thread(thread_id, source):
            db.execute('INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?, ?)',
                       (thread_id, 'p', f'Title {thread_id}', json.dumps({'creationSource': source, 'lineage': {'parentThreadId': None, 'relationshipToParent': None}}), '2026'))

        def message(message_id, thread_id, created, run=None, sender=None):
            body = {'id': message_id, 'threadId': thread_id, 'text': 'invented text', 'createdAt': created}
            if sender:
                body['senderThreadId'] = sender
            db.execute('INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?, ?)',
                       (message_id, thread_id, run, 'user' if sender else 'assistant', created, json.dumps(body)))

        native('S', 'claudeAgent', 1, 16, 'claude-s1', '2026-11-17T01:00:00.000Z')
        native('S', 'codex', 17, 491, 'codex-s2', '2026-11-17T02:00:00.000Z')
        native('S', 'claudeAgent', 24, 360, 'claude-s3', '2026-11-17T03:00:00.000Z')
        native('mcp:launch:k', 'claudeAgent', 1, 2, 'claude-kid', '2026-11-17T04:00:05.000Z')
        native('W', 'claudeAgent', 1, 1, 'claude-web', '2026-11-17T04:10:00.000Z')
        native('N', 'claudeAgent', 1, 1, 'claude-none', '2026-11-17T04:20:00.000Z')
        native('D', 'codex', 1, 1, 'codex-d', '2026-11-17T04:30:00.000Z')
        thread('S', 'web')
        for thread_id in ('mcp:launch:k', 'N', 'D'):
            thread(thread_id, 'mcp')
        thread('W', 'web')
        message('s-30', 'S', '2026-11-17T04:00:00.000Z', run='run:thread:S:ordinal:30')
        message('s-40', 'S', '2026-11-17T05:00:00.000Z', run='run:thread:S:ordinal:40')
        message('mcp:launch:k', 'mcp:launch:k', '2026-11-17T04:00:01.000Z', sender='S')
        message('k-2', 'mcp:launch:k', '2026-11-17T04:00:09.000Z', run='run:thread:mcp:launch:k:ordinal:1')
        message('w-1', 'W', '2026-11-17T04:10:00.000Z', sender='S')
        message('n-1', 'N', '2026-11-17T04:20:00.000Z')
        message('d-1', 'D', '2026-11-17T04:30:00.000Z', sender='S')
        native('mcp:launch:lin', 'claudeAgent', 1, 1, 'claude-lin2', '2026-11-17T04:40:00.000Z')
        db.execute('INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?, ?)',
                   ('mcp:launch:lin', 'p', 'Lineage child', json.dumps({'creationSource': 'mcp', 'lineage': {'parentThreadId': 'S', 'relationshipToParent': 'subagent'}}), '2026'))
        message('mcp:launch:lin', 'mcp:launch:lin', '2026-11-17T04:40:00.000Z', sender='S')
        db.execute('INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, ?)', ('run:thread:S:ordinal:30', 'S', 'pt-claude-s3'))
        db.execute('INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, ?)', ('run:thread:S:ordinal:40', 'S', 'pt-codex-s2'))
        db.execute('INSERT INTO orchestration_v2_projection_subagents VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                   ('node:d', 'S', 'run:thread:S:ordinal:30', 'D', 'app_owned', 'completed', 'codex', '2026-11-17T04:30:00.000Z', '', '{}'))
        db.commit()
        return path, db

    def launch_links(self, db_change=None):
        path, db = self.launch_fixture()
        try:
            if db_change:
                db.executescript(db_change)
                db.commit()
            return list(idb.t3_links(path))
        finally:
            db.close()

    def test_launched_thread_links_to_the_session_that_the_runs_table_names(self):
        links = self.launch_links()
        launched = [r for r in links if r['detail'].get('origin') == 'sender']
        self.assertEqual(len(launched), 1)
        link = launched[0]
        self.assertEqual((link['kind'], link['child_id'], link['parent_id'], link['spawn_ref'], link['ts'], link['source']),
                         (idb.LinkKind.DELEGATED, 'claude-kid', 'claude-s3', 'mcp:launch:k', '2026-11-17T04:00:01.000Z', 't3-code'))
        self.assertEqual({k: link['detail'][k] for k in ('parent_thread', 'child_thread', 'title', 'driver', 'provider')},
                         {'parent_thread': 'S', 'child_thread': 'mcp:launch:k', 'title': 'Title mcp:launch:k', 'driver': 'claudeAgent', 'provider': 'claude'})
        self.assertNotIn('invented text', json.dumps(links))

    def test_launch_parent_falls_back_to_the_run_ranges_without_the_runs_table(self):
        link = next(r for r in self.launch_links('DROP TABLE orchestration_v2_projection_runs') if r['detail'].get('origin') == 'sender')
        self.assertEqual(link['parent_id'], 'codex-s2')

    def test_launch_run_whose_session_has_no_native_id_gives_no_link_yet(self):
        links = self.launch_links("UPDATE orchestration_v2_projection_runs SET provider_thread_id = 'pt-unknown' WHERE run_id = 'run:thread:S:ordinal:30'")
        self.assertEqual([r for r in links if r['detail'].get('origin') == 'sender'], [])

    def test_only_agent_threads_with_a_sender_and_no_other_link_get_a_launch_link(self):
        links = self.launch_links()
        children = {r['child_id'] for r in links}
        self.assertNotIn('claude-web', children)
        self.assertNotIn('claude-none', children)
        self.assertEqual([(r['kind'], r['detail'].get('origin')) for r in links if r['child_id'] == 'codex-d'], [(idb.LinkKind.DELEGATED, 'app_owned')])
        self.assertEqual([r['detail'].get('origin') for r in links if r['child_id'] == 'claude-lin2'], ['lineage'])

    def test_older_messages_table_without_run_ids_gives_no_launch_link(self):
        links = self.launch_links('ALTER TABLE orchestration_v2_projection_messages DROP COLUMN run_id')
        self.assertEqual([r for r in links if r['detail'].get('origin') == 'sender'], [])

    def test_state_file_without_the_messages_table_gives_no_launch_links(self):
        path, db = self.fixture()
        try:
            links = list(idb.t3_links(path))
        finally:
            db.close()
        self.assertEqual(len(links), 6)
        self.assertFalse([r for r in links if r['detail'].get('origin') == 'sender'])

    def test_delegated_task_parent_comes_from_the_runs_table(self):
        link = next(r for r in self.launch_links() if r['child_id'] == 'codex-d')
        self.assertEqual((link['parent_id'], link['key_parent']), ('claude-s3', 'codex-s2'))

    def test_delegated_task_parent_falls_back_to_the_run_ranges(self):
        fallback = next(r for r in self.launch_links("UPDATE orchestration_v2_projection_runs SET provider_thread_id = 'pt-unknown' "
                                                     "WHERE run_id = 'run:thread:S:ordinal:30'") if r['child_id'] == 'codex-d')
        self.assertEqual(fallback['parent_id'], 'codex-s2')
        self.assertNotIn('key_parent', fallback)

    def test_corrected_parent_replaces_the_stored_link_line(self):
        """A parent from the runs table ships with the offset of the at_run parent, so the new raw line replaces the old one."""
        path, db = self.launch_fixture()
        post = FakePost()
        try:
            with patch.object(idb, 'HOME', self.tmp), patch.object(idb.platform, 'system', return_value='Linux'):
                db.execute("UPDATE orchestration_v2_projection_runs SET provider_thread_id = 'pt-unknown' WHERE run_id = 'run:thread:S:ordinal:30'")
                db.commit()
                idb.ship_metadata(self.state, 'test', 'pw', post)
                db.execute("UPDATE orchestration_v2_projection_runs SET provider_thread_id = 'pt-claude-s3' WHERE run_id = 'run:thread:S:ordinal:30'")
                db.commit()
                # The corrected codex-d record and the launch link of mcp:launch:k, which needs run 30 to map to a native session.
                self.assertEqual(idb.ship_metadata(self.state, 'test', 'pw', post), 2)
        finally:
            db.close()
        rows = [r for r in post.rows if r['harness'] == 'link' and r['session_id'] == 'codex-d']
        self.assertEqual([r['parent_session_id'] for r in rows], ['codex-s2', 'claude-s3'])
        self.assertEqual(len({r['offset'] for r in rows}), 1)
        self.assertNotIn('key_parent', json.loads(rows[1]['line']))

    def test_launch_link_ships_once(self):
        path, db = self.launch_fixture()
        post = FakePost()
        try:
            with patch.object(idb, 'HOME', self.tmp), patch.object(idb.platform, 'system', return_value='Linux'):
                idb.ship_metadata(self.state, 'test', 'pw', post)
                self.assertEqual(idb.ship_metadata(self.state, 'test', 'pw', post), 0)
        finally:
            db.close()
        rows = [r for r in post.rows if r['harness'] == 'link' and r['session_id'] == 'claude-kid']
        self.assertEqual([(r['parent_session_id'], json.loads(r['line'])['detail']['origin']) for r in rows], [('claude-s3', 'sender')])

    def test_links_ship_as_link_rows_once(self):
        from unittest.mock import patch
        path, db = self.fixture()
        post = FakePost()
        try:
            with patch.object(idb, 'HOME', self.tmp), patch.object(idb.platform, 'system', return_value='Linux'):
                idb.ship_metadata(self.state, 'test', 'pw', post)
                self.assertEqual(idb.ship_metadata(self.state, 'test', 'pw', post), 0)
        finally:
            db.close()
        links = [r for r in post.rows if r['harness'] == 'link']
        self.assertEqual(len(links), 6)
        row = next(r for r in links if r['session_id'] == 'codex-kid')
        self.assertEqual((row['parent_session_id'], row['file_key'], row['profile'], row['ts']), ('codex-cont', str(path) + '#link', 't3-code', '2026-11-16 02:10:00.000'))
        self.assertEqual(json.loads(row['line'])['kind'], idb.LinkKind.DELEGATED)
        self.assertEqual(len({r['offset'] for r in links}), 6)


class HookInventory(unittest.TestCase):
    """The hook inventory of the collector (spec hook-inventory): sources, the script rule, records, tombstones and waits.
    A temporary HOME is not the account home, so the collector reads only files under it (the home rule)."""

    def setUp(self):
        self.home = Path(tempfile.mkdtemp()).resolve()
        self.saved = {k: getattr(idb, k) for k in ('HOME', 'CONFIG', 'STATE', 'CODEX_CONFIG', 'CLAUDE_MANAGED_SETTINGS',
                                                   'CODEX_SYSTEM_HOOKS', 'MAX_REQUEST', 'tomllib')}
        self.saved_config_dir = os.environ.pop('CLAUDE_CONFIG_DIR', None)
        idb.HOME, idb.CONFIG, idb.STATE = self.home, self.home / '.config/intellagents', self.home / '.local/state/intellagents'
        idb.CODEX_CONFIG = self.home / '.codex/config.toml'
        idb.CLAUDE_MANAGED_SETTINGS = self.home / 'etc/claude-code/managed-settings.json'
        idb.CODEX_SYSTEM_HOOKS = Path('/etc/codex/hooks.json')
        (self.home / '.claude/projects').mkdir(parents=True)
        (self.home / '.codex').mkdir()
        self.state = idb.State(self.home / 'state.sqlite3')
        self.posted = []

    def tearDown(self):
        for key, value in self.saved.items():
            setattr(idb, key, value)
        if self.saved_config_dir is not None:
            os.environ['CLAUDE_CONFIG_DIR'] = self.saved_config_dir
        shutil.rmtree(self.home, ignore_errors=True)

    def write(self, path, value, mode=None):
        path = self.home / path
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(value if isinstance(value, bytes) else (value if isinstance(value, str) else json.dumps(value)).encode())
        if mode:
            path.chmod(mode)
        return path

    def session_folder(self, name, codex=False):
        folder = self.home / name
        folder.mkdir(parents=True, exist_ok=True)
        key = str(self.home / ('.codex/sessions/2026/11/28/rollout-x.jsonl' if codex else f'.claude/projects/p/{name.replace("/", "-")}.jsonl'))
        self.state.put(key, 0, {'cwd': str(folder)}, None, None)
        return folder

    @staticmethod
    def hooks(event, command, matcher=None, **handler):
        group = {'hooks': [{'type': 'command', 'command': command, **handler}]}
        if matcher is not None:
            group['matcher'] = matcher
        return {'hooks': {event: [group]}}

    def inventory(self):
        records, waits, reader = idb.hook_inventory(self.state)
        sources = sorted((r['agent'], r['source_kind'], r['folder'], r['source_label'], r['event'], r['command'])
                         for _fk, kind, r in records.values() if kind == 'hook-source')
        return records, sources, waits, reader

    def ship(self):
        self.posted = []
        sent, bad = idb.ship_hooks(self.state, 'box', 'pw', post=lambda payload, password: self.posted.append(payload))
        rows = [json.loads(raw) for payload in self.posted for raw in payload.decode().splitlines()]
        return sent, bad, rows

    def test_token_pattern_matches_app(self):
        """The marker and the path segment rule of clean_handler are copies in app/shared/redact.ts (spec follow-ups-and-hook-hardening)."""
        source = (ROOT / 'app/shared/redact.ts').read_text()
        self.assertEqual(re.search(r"export const HIDDEN = '([^']*)'", source).group(1), idb.HIDDEN)
        self.assertEqual(re.search(r'export const SEGMENT_TOKEN_PATTERN = String\.raw`([^`]*)`', source).group(1),
                         idb.SEGMENT_TOKEN_PATTERN)

    def test_collector_pattern_equals_the_transcript_view(self):
        literal = re.search(r"match\(hook_command, '((?:[^'\\]|\\.)*)'\) AS collector_hook", (ROOT / 'stack/sql/mv/parts.sql').read_text())
        self.assertEqual(re.sub(r'\\(.)', r'\1', literal.group(1)), idb.COLLECTOR_HOOK_PATTERN)
        self.assertTrue(idb.COLLECTOR_HOOK.fullmatch(idb.hook_command(Path('/home/u/.local/share/intellagents/collector'))))
        self.assertTrue(idb.COLLECTOR_HOOK.fullmatch(PRIVATE_HOOK_COMMAND))
        self.assertIsNone(idb.COLLECTOR_HOOK.fullmatch(PRIVATE_HOOK_COMMAND + '\n'))

    def test_each_source_kind_and_the_skips(self):
        collector = idb.hook_command(self.home / '.local/share/intellagents/collector')
        settings = self.hooks('Stop', '$HOME/.claude/hooks/notify.sh')
        settings['hooks']['SessionEnd'] = [{'hooks': [{'type': 'command', 'command': collector}]}]
        self.write('.claude/settings.json', settings)
        project = self.session_folder('work/app')
        self.write('work/app/.claude/settings.json', self.hooks('PostToolUse', '"$CLAUDE_PROJECT_DIR"/fmt.sh', 'Write|Edit'))
        self.write('work/app/.claude/settings.local.json', self.hooks('UserPromptSubmit', 'echo local'))
        self.state.put(str(self.home / '.claude/projects/p/home.jsonl'), 0, {'cwd': str(self.home)}, None, None)
        self.write('etc/claude-code/managed-settings.json', self.hooks('SessionStart', 'echo managed'))
        self.write('.codex/hooks.json', self.hooks('SessionStart', '$HOME/.codex/banner.sh'))
        codex_project = self.session_folder('work/cx', codex=True)
        self.write('work/cx/.codex/hooks.json', self.hooks('Stop', 'echo codex project'))
        protected = self.session_folder('Documents/p')
        self.write('Documents/p/.claude/settings.json', self.hooks('Stop', 'echo protected'))
        with patch.object(idb.platform, 'system', lambda: 'Darwin'):
            _records, sources, _waits, reader = self.inventory()
        self.assertEqual(sources, sorted([
            ('claude-code', 'managed', '', '', 'SessionStart', 'echo managed'),
            ('claude-code', 'user', '', '.claude', 'Stop', '$HOME/.claude/hooks/notify.sh'),
            ('claude-code', 'project', str(project), str(project), 'PostToolUse', '"$CLAUDE_PROJECT_DIR"/fmt.sh'),
            ('claude-code', 'local', str(project), str(project), 'UserPromptSubmit', 'echo local'),
            ('codex', 'user', '', '', 'SessionStart', '$HOME/.codex/banner.sh'),
            ('codex', 'project', str(codex_project), str(codex_project), 'Stop', 'echo codex project')]))
        self.assertTrue(reader.only_home)
        self.assertNotIn(str(protected), [s[2] for s in sources])

    def test_home_rule(self):
        outside = Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(shutil.rmtree, outside, ignore_errors=True)
        (outside / '.claude').mkdir()
        (outside / '.claude/settings.json').write_text(json.dumps(self.hooks('Stop', 'echo outside')))
        self.state.put(str(self.home / '.claude/projects/p/o.jsonl'), 0, {'cwd': str(outside)}, None, None)
        self.assertEqual(self.inventory()[1], [])
        with patch.object(idb, 'account_home', lambda: self.home):
            self.assertEqual([s[5] for s in self.inventory()[1]], ['echo outside'])
        with patch.object(idb, 'account_home', lambda: None):
            self.assertEqual(self.inventory()[1], [])

    def test_plugin_rule(self):
        def plugin(name, version, event):
            root = self.home / f'.claude/plugins/cache/m/{name}/{version}'
            (root / 'hooks').mkdir(parents=True)
            (root / 'hooks/hooks.json').write_text(json.dumps(self.hooks(event, f'"${{CLAUDE_PLUGIN_ROOT}}"/{name}.sh')))
            return str(root)
        a_old, a_new = plugin('a', '1.0.0', 'Stop'), plugin('a', '2.0.0', 'PostToolUse')
        b = plugin('b', '1.0.0', 'Stop')
        c = plugin('c', '1.0.0', 'Stop')
        self.write('.claude/plugins/installed_plugins.json', {'version': 2, 'plugins': {
            'a@m': [{'scope': 'user', 'installPath': a_old, 'lastUpdated': '2026-01-01'},
                    {'scope': 'user', 'installPath': a_new, 'lastUpdated': '2026-06-01'}],
            'b@m': [{'scope': 'user', 'installPath': b, 'lastUpdated': '2026-06-01'}],
            'c@m': [{'scope': 'user', 'installPath': c, 'lastUpdated': '2026-06-01'}]}})
        self.write('.claude/settings.json', {'enabledPlugins': {'a@m': True, 'b@m': False, 'c@m': True}})
        off = self.session_folder('off')
        self.write('off/.claude/settings.json', {'enabledPlugins': {'a@m': False}})
        on = self.session_folder('on')
        self.write('on/.claude/settings.local.json', {'enabledPlugins': {'b@m': True}})
        self.write('etc/claude-code/managed-settings.json', {'enabledPlugins': {'c@m': False}})
        with patch.object(idb, 'account_home', lambda: self.home):
            records, _sources, _waits, _reader = self.inventory()
        plugins = sorted((r['source_label'], r['folder'], r['event'], r['disabled_in'], r['expanded_command'])
                         for _fk, kind, r in records.values() if kind == 'hook-source' and r['source_kind'] == 'plugin')
        self.assertEqual(plugins, [('a@m', '', 'PostToolUse', [str(off)], f'"{a_new}"/a.sh'),
                                   ('b@m', str(on), 'Stop', [], f'"{b}"/b.sh')])

    def test_script_rule(self):
        reader = idb.HookReader()
        self.write('s.py', 'print(1)\n')
        self.write('s.sh', 'echo 1\n')
        self.write('bin/tool', b'\x7fELF\x00binary', 0o755)
        self.write('big.sh', 'x' * (idb.HOOK_SCRIPT_MAX + 1), 0o755)
        self.write('.ssh/key', 'secret', 0o755)
        self.write('.aws/credentials', 'secret')
        self.write('proj/.env', 'TOKEN=x')
        self.write('proj/scripts/x.sh', 'echo x\n', 0o755)
        self.write('proj/plain.sh', 'echo plain\n')
        self.write('Documents/s.sh', 'echo doc\n', 0o755)
        (self.home / 'link.sh').symlink_to(self.home / '.ssh/key')
        self.write('notes/token.txt', 'example-token')
        (self.home / 'run.sh').symlink_to(self.home / 'notes/token.txt')
        self.write('bin/shebang', '#!/bin/sh\necho shebang\n', 0o755)
        self.write('.SSH/id', '#!/bin/sh\n', 0o755)
        def status(command, folder='', project_dir='', plugin_root='', **handler):
            script = idb.hook_script({'type': 'command', 'command': command, **handler}, reader, folder, project_dir, plugin_root)
            return script['status'], script['path'].replace(str(self.home), '~') if script['path'] else ''
        S = idb.ScriptStatus
        self.assertEqual(status('python3 "$HOME/s.py"'), (S.STORED, '~/s.py'))
        self.assertEqual(status('/usr/bin/python3 ~/s.py'), (S.STORED, '~/s.py'))
        self.assertEqual(status('env FOO=1 bash $HOME/s.sh'), (S.STORED, '~/s.sh'))
        self.assertEqual(status('/usr/bin/env python3 ${HOME}/s.py'), (S.STORED, '~/s.py'))
        self.assertEqual(status('node --env-file .env $HOME/s.py'), (S.UNRESOLVED, ''))
        self.assertEqual(status('$HOME/bin/tool --fast'), (S.BINARY, '~/bin/tool'))
        self.assertEqual(status('cat ~/.ssh/key'), (S.NONE, ''))
        self.assertEqual(status('bash -c "cat ~/.ssh/key"'), (S.UNRESOLVED, ''))
        self.assertEqual(status('scripts/x.sh'), (S.UNRESOLVED, 'scripts/x.sh'))
        self.assertEqual(status('scripts/x.sh', folder=str(self.home / 'proj')), (S.STORED, '~/proj/scripts/x.sh'))
        self.assertEqual(status('"$CLAUDE_PROJECT_DIR"/scripts/x.sh'), (S.UNRESOLVED, '$CLAUDE_PROJECT_DIR/scripts/x.sh'))
        self.assertEqual(status('"$CLAUDE_PROJECT_DIR"/scripts/x.sh', str(self.home / 'proj'), str(self.home / 'proj')),
                         (S.STORED, '~/proj/scripts/x.sh'))
        self.assertEqual(status('$HOME/none.sh'), (S.MISSING, '~/none.sh'))
        self.assertEqual(status('$HOME/.ssh/key'), (S.PROTECTED, '~/.ssh/key'))
        self.assertEqual(status('python3 ~/.aws/credentials'), (S.PROTECTED, '~/.aws/credentials'))
        self.assertEqual(status('bash ./.env', folder=str(self.home / 'proj')), (S.PROTECTED, '~/proj/.env'))
        self.assertEqual(status('$HOME/link.sh'), (S.PROTECTED, '~/link.sh'))
        self.assertEqual(status('$HOME/proj/plain.sh'), (S.PROTECTED, '~/proj/plain.sh'))
        self.assertEqual(status('bash $HOME/proj/plain.sh'), (S.STORED, '~/proj/plain.sh'))
        self.assertEqual(status('bash $HOME/run.sh'), (S.PROTECTED, '~/run.sh'))
        self.assertEqual(status('python3 $HOME/notes/token.txt'), (S.PROTECTED, '~/notes/token.txt'))
        self.assertEqual(status('$HOME/bin/shebang'), (S.STORED, '~/bin/shebang'))
        self.assertEqual(status('$HOME/.SSH/id'), (S.PROTECTED, '~/.SSH/id'))
        self.assertEqual(status('$HOME/big.sh'), (S.TOO_LARGE, '~/big.sh'))
        big = idb.hook_script({'type': 'command', 'command': '$HOME/big.sh'}, reader)
        self.assertEqual((big['bytes'], big['text'], big['sha256']), (idb.HOOK_SCRIPT_MAX + 1, '', ''))
        self.write('bigger.sh', 'x' * (200 * 1024), 0o755)
        self.assertEqual(idb.hook_script({'type': 'command', 'command': '$HOME/bigger.sh'}, reader)['bytes'], 200 * 1024)
        self.assertEqual(status('node', args=['$HOME/s.py']), (S.STORED, '~/s.py'))
        self.assertEqual(status('echo hi'), (S.NONE, ''))
        self.assertEqual(status('/etc/hosts'), (S.PROTECTED, '/etc/hosts'))
        with patch.object(idb.platform, 'system', lambda: 'Darwin'):
            self.assertEqual(status('$HOME/Documents/s.sh'), (S.PROTECTED, '~/Documents/s.sh'))
        script = idb.hook_script({'type': 'command', 'command': 'python3 $HOME/s.py'}, reader)
        self.assertEqual((script['bytes'], script['text']), (9, 'print(1)\n'))
        self.assertEqual(idb.hook_script({'type': 'http', 'url': 'https://x.example/h'}, reader)['status'], S.NONE)

    def test_ids_records_and_hidden_headers(self):
        self.write('.claude/settings.json', {'hooks': {'Stop': [{'hooks': [
            {'type': 'command', 'command': 'python3 $HOME/s.py'},
            {'type': 'http', 'url': 'https://user:example-pass@hooks.example.net/x?token=example-query&a=1#f',
             'headers': {'Authorization': 'Bearer example-token'}}]}]}})
        self.write('s.py', 'print(1)\n')
        first = self.inventory()[0]
        versions = {r['command']: r for _fk, kind, r in first.values() if kind == 'hook'}
        url = 'https://hooks.example.net/x?token=%28hidden%29&a=%28hidden%29'
        self.assertEqual(versions[url]['handler']['headers'], {'Authorization': '(hidden)'})
        self.assertEqual(versions[url]['handler']['url'], url)
        for secret in ('example-token', 'example-pass', 'example-query'):
            self.assertNotIn(secret, json.dumps(first))
        self.write('s.py', 'print(2)\n')
        second = {r['command']: r for _fk, kind, r in self.inventory()[0].values() if kind == 'hook'}
        self.assertEqual(second['python3 $HOME/s.py']['hook_id'], versions['python3 $HOME/s.py']['hook_id'])
        self.assertNotEqual(second['python3 $HOME/s.py']['version_id'], versions['python3 $HOME/s.py']['version_id'])

    def test_url_path_segments(self):
        """Invented webhook URLs: the IDs and the words stay. A token-like segment (SEGMENT_TOKEN_PATTERN) is hidden."""
        def clean(url):
            return idb.clean_handler({'type': 'http', 'url': url})['url']
        self.assertEqual(clean('https://hooks.example.net/services/T0EXAMPLE/B0EXAMPLE/exampleTok3nValue4Demo99/send'),
                         'https://hooks.example.net/services/T0EXAMPLE/B0EXAMPLE/(hidden)/send')
        self.assertEqual(clean('https://chat.example.org/bot123456:AAHexample-Token_part4value99/sendMessage'),
                         'https://chat.example.org/(hidden)/sendMessage')
        for kept in ('https://hooks.example.net/x/y-z', 'https://hooks.example.net/api/v2/format-changed-files-final',
                     'https://hooks.example.net/runs/123456789012345678901234567890', 'https://hooks.example.net/' + 'a' * 40):
            self.assertEqual(clean(kept), kept)

    def test_settings_size(self):
        """A settings file larger than HOOK_CONFIG_MAX (4 MiB) counts as a file that does not parse."""
        self.write('.claude/settings.json', '{"hooks": {}, "pad": "' + 'x' * (5 * 1024 * 1024) + '"}')
        reader = idb.HookReader()
        self.assertIsNone(reader.load(self.home / '.claude/settings.json'))
        self.assertEqual(reader.bad, 1)
        self.write('.claude/settings.json', {'hooks': {}})
        self.assertEqual(idb.HookReader().load(self.home / '.claude/settings.json'), {'hooks': {}})

    def test_settings_fifo_and_folder(self):
        """A FIFO at a settings path returns at once and counts as bad. A folder counts as bad, as before."""
        (self.home / '.claude').mkdir(exist_ok=True)
        os.mkfifo(self.home / '.claude/settings.json')
        (self.home / 'folder.json').mkdir()
        reader = idb.HookReader()
        results = []
        def load_all():
            results.extend(reader.load(self.home / name) for name in ('.claude/settings.json', 'folder.json', 'absent.json'))
        worker = threading.Thread(target=load_all, daemon=True)
        worker.start()
        worker.join(5)
        self.assertFalse(worker.is_alive(), 'the load of a FIFO waits')
        self.assertEqual(results, [None, None, None])
        self.assertEqual(reader.bad, 2)

    def test_read_regular(self):
        """One open: at most limit + 1 bytes and the fstat size, None for a file that is not regular."""
        path = self.write('f.bin', b'x' * 1000)
        self.assertEqual((len(idb.read_regular(path, 100)[0]), idb.read_regular(path, 100)[1]), (101, 1000))
        self.assertEqual(idb.read_regular(path, 5000), (b'x' * 1000, 1000))
        os.mkfifo(self.home / 'pipe')
        self.assertIsNone(idb.read_regular(self.home / 'pipe', 100))
        self.assertIsNone(idb.read_regular(self.home, 100))
        with self.assertRaises(FileNotFoundError):
            idb.read_regular(self.home / 'absent', 100)

    def test_ship_hooks_digests_tombstones_and_rows(self):
        self.write('.claude/settings.json', self.hooks('Stop', 'python3 $HOME/s.py'))
        self.write('s.py', 'print(1)\n')
        sent, bad, rows = self.ship()
        self.assertEqual((sent, bad), (2, 0))
        self.assertEqual(sorted(r['profile'] for r in rows), ['hook', 'hook-source'])
        for row in rows:
            self.assertEqual((row['harness'], row['host']), ('meta', 'box'))
            self.assertTrue(row['file_key'].endswith('/.claude/settings.json#hook'))
            self.assertNotIn('session_id', json.loads(row['line']))
            self.assertNotIn('session_id', row)
        self.assertEqual(self.ship()[0], 0)
        self.write('s.py', 'print(2)\n')
        self.assertEqual(sorted(r['profile'] for r in self.ship()[2]), ['hook', 'hook-source'])
        self.write('.claude/settings.json', {'hooks': {}})
        sent, _bad, rows = self.ship()
        self.assertEqual(sent, 1)
        tomb = json.loads(rows[0]['line'])
        self.assertEqual((tomb['active'], tomb['agent'], tomb['source_kind'], tomb['folder']), (0, 'claude-code', 'user', ''))
        self.assertTrue(tomb['source_path'].endswith('/.claude/settings.json') and len(tomb['hook_id']) == 64)
        self.assertEqual(self.ship()[0], 0)

    def test_batches(self):
        hooks = {'hooks': {'Stop': [{'hooks': [{'type': 'command', 'command': f'echo {i}'} for i in range(6)]}]}}
        self.write('.claude/settings.json', hooks)
        idb.MAX_REQUEST = 2000
        sent, _bad, rows = self.ship()
        self.assertEqual((sent, len(rows)), (12, 12))
        self.assertGreater(len(self.posted), 1)

    def test_a_file_in_a_write_keeps_its_hooks(self):
        folder = self.session_folder('w')
        settings = self.write('w/.claude/settings.json', self.hooks('Stop', 'echo w'))
        self.assertEqual(self.ship()[0], 2)
        settings.write_text('{"hooks": ')
        sent, bad, _rows = self.ship()
        self.assertEqual((sent, bad), (0, 1))
        old = time.time() - idb.HOOK_WRITE_GRACE - 1
        os.utime(settings, (old, old))
        sent, bad, rows = self.ship()
        self.assertEqual((sent, bad, json.loads(rows[0]['line'])['active']), (1, 1, 0))
        settings.write_text('')
        os.utime(settings, (old, old))
        self.assertEqual(self.ship()[:2], (0, 1))
        self.assertTrue(folder.is_dir())

    def test_a_plugin_file_in_a_write_holds_every_plugin_row(self):
        root = self.home / '.claude/plugins/cache/m/a/1'
        self.write('.claude/plugins/cache/m/a/1/hooks/hooks.json', self.hooks('Stop', 'echo a'))
        installed = self.write('.claude/plugins/installed_plugins.json', {'plugins': {'a@m': [{'installPath': str(root)}]}})
        self.write('.claude/settings.json', {'enabledPlugins': {'a@m': True}})
        self.assertEqual(self.ship()[0], 2)
        installed.write_text('{"plugins": ')
        self.assertEqual(self.ship()[:2], (0, 1))
        old = time.time() - idb.HOOK_WRITE_GRACE - 1
        os.utime(installed, (old, old))
        sent, _bad, rows = self.ship()
        self.assertEqual((sent, json.loads(rows[0]['line'])['source_kind']), (1, 'plugin'))

    def test_a_project_settings_file_in_a_write_holds_the_changed_plugin_row(self):
        root = self.home / '.claude/plugins/cache/m/a/1'
        self.write('.claude/plugins/cache/m/a/1/hooks/hooks.json', self.hooks('Stop', 'echo a'))
        self.write('.claude/plugins/installed_plugins.json', {'plugins': {'a@m': [{'installPath': str(root)}]}})
        self.write('.claude/settings.json', {'enabledPlugins': {'a@m': True}})
        folder = self.session_folder('p')
        project = self.write('p/.claude/settings.json', {'enabledPlugins': {'a@m': False}})

        def disabled_in(rows):
            return [json.loads(r['line'])['disabled_in'] for r in rows if json.loads(r['line']).get('source_kind') == 'plugin']
        self.assertEqual(disabled_in(self.ship()[2]), [[str(folder)]])
        project.write_text('{"enabledPlugins": ')
        self.assertEqual(self.ship()[:2], (0, 1))
        old = time.time() - idb.HOOK_WRITE_GRACE - 1
        os.utime(project, (old, old))
        self.assertEqual(disabled_in(self.ship()[2]), [[]])

    def test_codex_config(self):
        if tomllib is None:
            self.skipTest('tomllib needs Python 3.11 or later')
        project = self.home / 'cx'
        (project / '.codex').mkdir(parents=True)
        (project / '.codex/hooks.json').write_text(json.dumps(self.hooks('Stop', 'echo state project')))
        user = self.home / '.codex/hooks.json'
        user.write_text(json.dumps(self.hooks('SessionStart', 'echo user')))
        idb.CODEX_CONFIG.write_text(
            '[[hooks.PreToolUse]]\nmatcher = "^Bash$"\n[[hooks.PreToolUse.hooks]]\ntype = "command"\ncommand = "echo inline"\n'
            f'[hooks.state."{user}:session_start:0:0"]\ntrusted_hash = "sha256:x"\n'
            f'[hooks.state."{project}/.codex/hooks.json:stop:0:0"]\ntrusted_hash = "sha256:y"\n'
            '[hooks.state."lint@market:hooks/hooks.json:stop:0:0"]\ntrusted_hash = "sha256:z"\n')
        self.assertEqual([s[1:] for s in self.inventory()[1] if s[0] == 'codex'], sorted([
            ('project', str(project), str(project), 'Stop', 'echo state project'),
            ('user', '', '', 'PreToolUse', 'echo inline'),
            ('user', '', '', 'SessionStart', 'echo user')]))
        self.assertEqual(self.ship()[0], 6)
        idb.CODEX_CONFIG.write_text('[hooks')
        self.assertEqual(self.ship()[:2], (0, 1))
        idb.tomllib = None
        sent, bad, rows = self.ship()
        self.assertEqual((bad, sorted(json.loads(r['line'])['source_path'] for r in rows)),
                         (0, sorted([str(idb.CODEX_CONFIG), str(project / '.codex/hooks.json')])))
        self.assertEqual(self.ship()[0], 0)

    def test_sweep_records_hooks_and_a_hook_error_does_not_block_history(self):
        idb.CONFIG.mkdir(parents=True)
        (idb.CONFIG / 'client.json').write_text(json.dumps({'host': 'box', 'db_url': DB}))
        (idb.CONFIG / 'ingest.env').write_text('IDB_INGEST_PASSWORD=pw\n')
        self.write('.claude/settings.json', self.hooks('Stop', 'echo sweep'))
        with patch.object(idb, 'post_rows', lambda payload, password: None), patch.object(idb, 'send_check', lambda url: (True, '')), \
                patch.object(idb, 'idle_priority', lambda: None), patch.object(idb, 'fetch_deleted', lambda host, password: None), \
                patch.object(idb, 'fetch_rules', lambda host, password: None), patch.object(idb, 'post_discovery', lambda *args: None), \
                contextlib.redirect_stdout(io.StringIO()):
            idb.sweep(max_age_days=0)
            result = json.loads((idb.STATE / 'last_sweep.json').read_text())
            self.assertEqual((result['hooks'], result['hooks_error'], result['hooks_bad_files']), (2, None, 0))
            (idb.STATE / 'history_done').unlink()
            with patch.object(idb, 'ship_hooks', lambda *a: 1 / 0):
                idb.sweep(max_age_days=0)
        result = json.loads((idb.STATE / 'last_sweep.json').read_text())
        self.assertEqual((result['hooks_error'], result['file_errors']), ('hooks: ZeroDivisionError', 0))
        self.assertTrue((idb.STATE / 'history_done').exists())

    def test_resend_all_names_hook_records(self):
        idb.STATE.mkdir(parents=True)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            idb.resend(argparse.Namespace(all=True, path_contains=''))
        self.assertIn('metadata, link and hook records', out.getvalue())


if __name__ == '__main__':
    unittest.main()
