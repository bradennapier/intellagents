#!/usr/bin/env python3
"""Write a demo home folder with invented Claude Code and Codex session history.

Usage:
  python3 scripts/demo/make-demo-home.py OUTPUT_DIR [--now ISO_TIME] [--seed N] [--org NAME] [--otlp-out FILE] [--otlp-host NAME]

- The script writes OUTPUT_DIR/.claude/projects/... and OUTPUT_DIR/.codex/sessions/...
- `HOME=OUTPUT_DIR idb sweep` (or `idb backfill`) imports the history.
- --otlp-out FILE also writes the Claude Code telemetry of the same sessions: one OTLP/HTTP JSON logs payload, the body of
  `POST /v1/logs`. It holds an api_request event for each Claude Code model request and a tool_result event for each Claude Code
  tool call, with the transcript times, request IDs and tool_use IDs. The cost and shell duration screens read these events.
- Every name, path, ID and text is invented. The person is Alex Rivera. The paths in the records use /home/alex.
- The same --now, --seed and --org give the same files. A --now without a UTC offset is UTC.
- Standard library only. Python 3.9 or later.

<agent>
- The record shapes copy the files that bin/idb reads (iter_files, claude_row, codex_row, claude_subagent_meta) and the
  JSON fields that stack/sql/mv/*.sql and stack/sql/09*.sql extract. Change a shape only together with those readers.
- Stories are data: all_stories() returns them in time order. schedule() gives each story a start time.
- The default --org is acme-labs, because idb_pr_placeholder (stack/sql/001-schema.sql) drops PR links of the owner acme.
- Ticket IDs have 3 digits, because idb_project_tickets (stack/sql/097-projects.sql) accepts only 3 or 4 digits.
- Telemetry (--otlp-out) uses no random numbers, so the transcript files are the same with or without it. The attribute names copy real
  Claude Code events: queries/home_cost.sql and queries/compare_cost.sql read api_request, stack/sql/091-shell.sql reads tool_result.
</agent>
"""
import argparse
import base64
import collections
import datetime
import hashlib
import json
import os
import random
import re
import string
import sys
from pathlib import Path

HOME = '/home/alex'
OPUS = 'claude-opus-5-5'
SONNET = 'claude-sonnet-5-5'
CODEX_MODEL = 'gpt-6-astra'
UTC = datetime.timezone.utc
B62 = string.digits + string.ascii_letters
B36 = string.digits + string.ascii_lowercase
STORE = f'{HOME}/projects/storefront'
WX = f'{HOME}/projects/weather-cli'
BILL = f'{HOME}/projects/billing-api'
DOCS = f'{HOME}/projects/docs-site'
NOTICE = '<task-notification>'
PRICES = {OPUS: (5.0, 25.0, 10.0, 0.50), SONNET: (3.0, 15.0, 6.0, 0.30)}
"""US dollars for each million tokens: (input, output, 1-hour cache write, cache read). Demo values, not a price list."""
OTLP_SCOPE = 'com.anthropic.claude_code.events'
EPOCH = datetime.datetime(1970, 1, 1, tzinfo=datetime.timezone.utc)
"""A turn prompt with this value is the completion notice of the last Workflow call of the session."""


def iso(when):
    when = when.astimezone(UTC)
    return when.strftime('%Y-%m-%dT%H:%M:%S.') + f'{when.microsecond // 1000:03d}Z'


def tok(text):
    """An approximate token count: 4 characters for each token."""
    return max(1, len(text or '') // 4)


def seconds(value):
    return datetime.timedelta(seconds=value)


def claude_folder(cwd):
    """The project folder name that Claude Code uses: each character that is not a letter or a digit becomes '-'."""
    return re.sub(r'[^A-Za-z0-9]', '-', cwd)


# ---------- story steps ----------

def T(prompt, *steps, gap=None):
    """One turn: a user prompt and the model requests that answer it. gap: minutes after the previous turn."""
    return {'prompt': prompt, 'steps': list(steps), 'gap': gap}


def R(think=None, say=None, *calls):
    """One model request: thinking (Claude) or reasoning summary (Codex), visible text, and tool calls."""
    return {'think': think, 'say': say, 'calls': list(calls)}


def bash(cmd, out='', code=0, desc='', secs=None, timeout=None):
    spec = {'command': cmd}
    if desc:
        spec['description'] = desc
    if timeout:
        spec['timeout'] = timeout
    return {'kind': 'bash', 'name': 'Bash', 'input': spec, 'out': out, 'code': code, 'secs': secs}


def read(path, text, offset=None, limit=None):
    return {'kind': 'read', 'name': 'Read', 'path': path, 'text': text, 'offset': offset, 'limit': limit}


def read_missing(path):
    return {'kind': 'read_missing', 'name': 'Read', 'path': path}


def edit(path, old, new, fail=False):
    return {'kind': 'edit', 'name': 'Edit', 'path': path, 'old': old, 'new': new, 'fail': fail}


def write(path, content):
    return {'kind': 'write', 'name': 'Write', 'path': path, 'content': content}


def grep(pattern, matches, path=None, glob=None, files_only=False):
    """matches: 'relative/path:line:text' items, or relative paths when files_only is True."""
    return {'kind': 'grep', 'name': 'Grep', 'pattern': pattern, 'matches': matches, 'path': path, 'glob': glob, 'files_only': files_only}


def globf(pattern, files):
    return {'kind': 'glob', 'name': 'Glob', 'pattern': pattern, 'files': files}


def todo(*items):
    """items: (status, content, active form)."""
    return {'kind': 'todo', 'name': 'TodoWrite', 'todos': [{'content': c, 'status': s, 'activeForm': a} for s, c, a in items]}


def fetch(url, prompt, result):
    return {'kind': 'fetch', 'name': 'WebFetch', 'input': {'url': url, 'prompt': prompt}, 'result': result}


def agent(subagent_type, desc, prompt, steps, report, model=SONNET):
    """A native subagent. The steps run in its own transcript file. The report is its final reply."""
    return {'kind': 'agent', 'name': '', 'type': subagent_type, 'desc': desc, 'prompt': prompt, 'steps': steps, 'report': report, 'model': model}


def workflow(name, script, args, phases, summary):
    """A Workflow run. phases: [(phase, [(label, prompt, steps, result)])]. The agents of one phase run at the same time."""
    return {'kind': 'workflow', 'name': 'Workflow', 'wf_name': name, 'script': script, 'args': args, 'phases': phases, 'summary': summary}


def sh(cmd, out='', code=0, secs=None):
    """A Codex shell command through the exec tool."""
    return {'kind': 'exec', 'cmd': cmd, 'out': out, 'code': code, 'secs': secs}


def patch(path, body, add=False):
    """A Codex apply_patch command. body: the hunk lines ('@@', '-old', '+new') or, with add=True, the new file text."""
    if add:
        lines = '\n'.join('+' + line for line in body.rstrip('\n').split('\n'))
        text = f'*** Begin Patch\n*** Add File: {path}\n{lines}\n*** End Patch'
        result = f'Success. Updated the following files:\nA {path}\n'
    else:
        text = f'*** Begin Patch\n*** Update File: {path}\n{body.rstrip(chr(10))}\n*** End Patch'
        result = f'Success. Updated the following files:\nM {path}\n'
    return sh(f"apply_patch <<'PATCH'\n{text}\nPATCH", result, secs=0.3)


def spawn(task_name, nickname, message, steps, final):
    """A Codex spawn_agent call. The child thread runs the steps in its own rollout file."""
    return {'kind': 'spawn', 'task_name': task_name, 'nickname': nickname, 'message': message, 'steps': steps, 'final': final}


def wait_agents():
    return {'kind': 'wait'}


# ---------- the world: IDs, time, files ----------

class World:
    """Random IDs from one seed, the output folder and the counts for the summary."""

    def __init__(self, out, now, tz, seed, org, otlp_host='alex-laptop'):
        self.out, self.now, self.tz, self.org, self.otlp_host = Path(out), now, tz, org, otlp_host
        self.rng = random.Random(seed)
        self.counts = collections.Counter()
        self.first_ts, self.last_ts = None, None
        self.events = []

    def event(self, name, when, log, attrs):
        """Keep one Claude Code telemetry event (--otlp-out). The attribute names are the names that Claude Code sends.
        - session.id is the main session also for a subagent. agent_id names the subagent, as in real telemetry."""
        s = log.s
        base = {'event.name': name, 'event.timestamp': iso(when), 'session.id': s['id'], 'prompt.id': log.prompt_id,
                'app.version': s['version'], 'app.entrypoint': s['entrypoint'], 'terminal.type': s['terminal'], 'host.name': self.otlp_host,
                'anthropic.provider': 'firstParty', 'vcs.provider.name': 'github', 'vcs.owner.name': self.org,
                'vcs.repository.name': s['repo'], 'vcs.repository.url.full': f"https://github.com/{self.org}/{s['repo']}"}
        if name == 'tool_result':
            base['vcs.ref.head.name'] = s['branch']
        if log.agent_id:
            base['agent_id'] = log.agent_id
        if log.parent_agent:
            base['parent_agent_id'] = log.parent_agent
        if log.workflow:
            base['workflow.name'], base['workflow.run_id'] = log.workflow
        base.update(attrs)
        self.events.append((when, len(self.events), s['version'], base))

    def pick(self, low, high):
        return self.rng.uniform(low, high)

    def chars(self, alphabet, n):
        return ''.join(self.rng.choice(alphabet) for _ in range(n))

    def hex(self, n):
        return self.chars('0123456789abcdef', n)

    def uuid4(self):
        h = self.hex(32)
        h = h[:12] + '4' + h[13:16] + self.rng.choice('89ab') + h[17:]
        return f'{h[:8]}-{h[8:12]}-{h[12:16]}-{h[16:20]}-{h[20:]}'

    def uuid7(self, when):
        h = f'{int(when.timestamp() * 1000):012x}' + '7' + self.hex(3) + self.rng.choice('89ab') + self.hex(15)
        return f'{h[:8]}-{h[8:12]}-{h[12:16]}-{h[16:20]}-{h[20:]}'

    def agent_id(self):
        return 'a' + self.hex(16)

    def signature(self):
        return base64.b64encode(bytes(self.rng.getrandbits(8) for _ in range(self.rng.randint(160, 420)))).decode()

    def note_time(self, when):
        self.first_ts = when if self.first_ts is None or when < self.first_ts else self.first_ts
        self.last_ts = when if self.last_ts is None or when > self.last_ts else self.last_ts

    def write_jsonl(self, path, records, mtime):
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, 'w', encoding='utf-8') as handle:
            for record in records:
                handle.write(json.dumps(record, ensure_ascii=False, separators=(',', ':')) + '\n')
        self.set_mtime(path, mtime)
        self.counts['files'] += 1

    def write_json(self, path, obj, mtime):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(obj, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
        self.set_mtime(path, mtime)

    @staticmethod
    def set_mtime(path, when):
        stamp = when.timestamp()
        os.utime(path, (stamp, stamp))


# ---------- Claude Code transcripts ----------

class ClaudeLog:
    """The records of one Claude Code transcript file: a main session, a subagent or a workflow agent.
    - Each content block of one model response is its own line. The lines share message.id, requestId and usage, as Claude Code writes them.
    - usage: the context grows with each request. Cache reads hold the earlier context, cache writes hold the new tokens."""

    def __init__(self, world, session, path, start, model, agent_id='', depth=0, base_tokens=None):
        self.w, self.s, self.path, self.t, self.model = world, session, path, start, model
        self.agent_id, self.depth = agent_id, depth
        self.lines, self.last_uuid = [], None
        self.context = base_tokens or world.rng.randint(18000, 26000)
        self.pending, self.cold = 0, True
        self.tool_calls, self.last_usage, self.todos, self.notice = 0, {}, [], None
        self.prompt_id, self.parent_agent, self.workflow, self.query_source = '', '', None, 'repl_main_thread'

    def _record(self, kind, body, when, head=None, mid=None):
        rec = {'parentUuid': self.last_uuid, 'isSidechain': bool(self.agent_id)}
        rec.update(head or {})
        if self.agent_id:
            rec['agentId'] = self.agent_id
        rec['type'] = kind
        rec.update(body)
        rec['uuid'] = self.w.uuid4()
        rec['timestamp'] = iso(when)
        rec.update(mid or {})
        rec.update(userType='external', entrypoint=self.s['entrypoint'], cwd=self.s['cwd'], sessionId=self.s['id'],
                   version=self.s['version'], gitBranch=self.s['branch'])
        self.lines.append(rec)
        self.last_uuid = rec['uuid']
        self.w.note_time(when)
        return rec

    def abs(self, path):
        return path if path.startswith('/') else f"{self.s['cwd']}/{path}"

    def prompt(self, text, origin=None):
        mid = {'permissionMode': 'acceptEdits'}
        if origin:
            mid['origin'] = {'kind': origin}
        self.prompt_id = self.w.uuid4()
        self._record('user', {'message': {'role': 'user', 'content': text}}, self.t, head={'promptId': self.prompt_id}, mid=mid)
        self.pending += tok(text)
        self.t += seconds(self.w.pick(0.5, 1.8))

    def turn(self, turn):
        if self.lines:
            minutes = turn['gap'] if turn['gap'] is not None else self.w.pick(2, 11)
            self.t += datetime.timedelta(minutes=minutes)
            self.cold = self.cold or minutes > 55
        text, origin = turn['prompt'], None
        if text == NOTICE:
            notice = self.notice
            self.t = max(self.t, notice['end'] + seconds(self.w.pick(1.5, 4)))
            text = (f"<task-notification>\n<task-id>{notice['task']}</task-id>\n<tool-use-id>{notice['call']}</tool-use-id>\n"
                    f"<status>completed</status>\n<summary>Workflow \"{notice['name']}\" completed. {notice['agents']} agents finished.</summary>\n"
                    f"<note>The run results are in {notice['dir']}/journal.jsonl.</note>\n</task-notification>")
            origin = 'task-notification'
        self.prompt(text, origin)
        for step in turn['steps']:
            self.request(step)
        hook = self.s['hooks'].get('Stop')
        if hook and not self.agent_id:
            self.hook('Stop', self.t + seconds(0.4), ok=hook == 'ok')

    def _usage(self, out):
        rng = self.w.rng
        if self.cold:
            read = 0 if self.agent_id or rng.random() < 0.4 else min(self.context, rng.randint(9000, 14000))
            write = self.context + self.pending - read
        else:
            read, write = self.context, self.pending
        inp = rng.randint(1, 9)
        self.context, self.pending, self.cold = read + write + inp, out, False
        self.last_usage = {'input_tokens': inp, 'cache_creation_input_tokens': write, 'cache_read_input_tokens': read, 'output_tokens': out,
                           'server_tool_use': {'web_search_requests': 0, 'web_fetch_requests': 0}, 'service_tier': 'standard',
                           'cache_creation': {'ephemeral_1h_input_tokens': write, 'ephemeral_5m_input_tokens': 0}}
        return self.last_usage

    def request(self, step):
        w = self.w
        blocks = []
        if step['think']:
            blocks.append({'type': 'thinking', 'thinking': step['think'], 'signature': w.signature()})
        if step['say']:
            blocks.append({'type': 'text', 'text': step['say']})
        calls = step['calls']
        for call in calls:
            call['id'] = 'toolu_01' + w.chars(B62, 22)
            blocks.append({'type': 'tool_use', 'id': call['id'], 'name': self.tool_name(call), 'input': self.tool_input(call)})
        thinking = tok(step['think']) * 5 + w.rng.randint(40, 320) if step['think'] else 0
        out = thinking + int(tok(step['say']) * 1.2) + sum(tok(json.dumps(b.get('input', ''))) for b in blocks) + w.rng.randint(20, 160)
        usage = self._usage(out)
        ttft, gen = w.pick(1.1, 3.4), out / w.pick(55, 95)
        msg_id, req_id = 'msg_01' + w.chars(B62, 22), 'req_011C' + w.chars(B62, 20)
        call_uuid = {}
        for index, block in enumerate(blocks):
            message = {'model': self.model, 'id': msg_id, 'type': 'message', 'role': 'assistant', 'content': [block],
                       'stop_reason': 'tool_use' if calls else 'end_turn', 'stop_sequence': None, 'usage': usage}
            rec = self._record('assistant', {'message': message}, self.t + seconds(ttft + gen * (index + 1) / len(blocks)), mid={'requestId': req_id})
            if block['type'] == 'tool_use':
                call_uuid[block['id']] = rec['uuid']
        end_of_response = self.t + seconds(ttft + gen)
        w.event('api_request', end_of_response, self, self.request_attrs(usage, req_id, ttft, gen))
        self.t = end_of_response
        call_start = self.t + seconds(0.05)
        results = [self.run(call, call_start) for call in calls]
        for call, content, error, result, end in sorted(results, key=lambda r: r[4]):
            w.event('tool_result', end, self, self.tool_attrs(call, content, error, req_id, (end - call_start).total_seconds()))
            self._record('user', {'message': {'role': 'user', 'content': [{'tool_use_id': call['id'], 'type': 'tool_result', 'content': content, 'is_error': error}]}},
                         end, mid={'toolUseResult': result, 'sourceToolAssistantUUID': call_uuid[call['id']]})
            self.pending += tok(content if isinstance(content, str) else json.dumps(content)) + w.rng.randint(20, 160)
            self.tool_calls += 1
            w.counts['claude_tool_calls'] += 1
            w.counts['tool_errors'] += int(error)
            if call['kind'] in ('edit', 'write') and not error and self.s['hooks'].get('PostToolUse'):
                self.hook('PostToolUse', end + seconds(w.pick(0.2, 0.7)), call=call)
        if results:
            self.t = max(r[4] for r in results) + seconds(w.pick(0.3, 1.2))

    def request_attrs(self, usage, req_id, ttft, gen):
        """The api_request attributes of one model request. client_request_id comes from a hash, so it uses no random numbers."""
        price_in, price_out, price_write, price_read = PRICES[self.model]
        cost = (usage['input_tokens'] * price_in + usage['output_tokens'] * price_out + usage['cache_creation_input_tokens'] * price_write
                + usage['cache_read_input_tokens'] * price_read) / 1e6
        digest = hashlib.sha256(req_id.encode()).hexdigest()
        return {'model': self.model, 'cost_usd': repr(round(cost, 9)), 'cost_usd_micros': str(round(cost * 1e6)),
                'duration_ms': str(int((ttft + gen) * 1000)), 'ttft_ms': str(int(ttft * 1000)),
                'input_tokens': str(usage['input_tokens']), 'output_tokens': str(usage['output_tokens']),
                'cache_read_tokens': str(usage['cache_read_input_tokens']), 'cache_creation_tokens': str(usage['cache_creation_input_tokens']),
                'cache_creation_5m_tokens': '0', 'cache_creation_1h_tokens': str(usage['cache_creation_input_tokens']),
                'request_id': req_id, 'client_request_id': f'{digest[:8]}-{digest[8:12]}-4{digest[13:16]}-a{digest[17:20]}-{digest[20:32]}',
                'query_source': self.query_source, 'speed': 'normal', 'effort': 'high' if self.model == OPUS else 'medium'}

    def tool_attrs(self, call, content, error, req_id, duration):
        """The tool_result attributes of one tool call. tool_use_id is the transcript call id (stack/sql/091-shell.sql joins on it)."""
        text = content if isinstance(content, str) else json.dumps(content, ensure_ascii=False)
        attrs = {'tool_name': self.tool_name(call), 'tool_use_id': call['id'], 'success': 'false' if error else 'true',
                 'duration_ms': str(max(1, int(duration * 1000))), 'decision_type': 'accept', 'decision_source': 'config',
                 'tool_input_size_bytes': str(len(json.dumps(self.tool_input(call), ensure_ascii=False).encode())),
                 'tool_result_size_bytes': str(len(text.encode())), 'request_id': req_id}
        if error:
            attrs['error'] = 'Shell command failed' if call['kind'] == 'bash' else re.sub(r'</?tool_use_error>', '', text).split('\n')[0]
            if call['kind'] == 'bash':
                attrs['error_type'] = 'ShellError'
        return attrs

    def tool_name(self, call):
        return self.s['agent_tool'] if call['kind'] == 'agent' else call['name']

    def tool_input(self, call):
        kind = call['kind']
        if kind in ('read', 'read_missing'):
            spec = {'file_path': self.abs(call['path'])}
            if call.get('offset'):
                spec['offset'] = call['offset']
            if call.get('limit'):
                spec['limit'] = call['limit']
            return spec
        if kind == 'edit':
            return {'file_path': self.abs(call['path']), 'old_string': call['old'], 'new_string': call['new'], 'replace_all': False}
        if kind == 'write':
            return {'file_path': self.abs(call['path']), 'content': call['content']}
        if kind == 'grep':
            spec = {'pattern': call['pattern']}
            if call['path']:
                spec['path'] = self.abs(call['path'])
            if call['glob']:
                spec['glob'] = call['glob']
            spec['output_mode'] = 'files_with_matches' if call['files_only'] else 'content'
            if not call['files_only']:
                spec['-n'] = True
            return spec
        if kind == 'glob':
            return {'pattern': call['pattern']}
        if kind == 'todo':
            return {'todos': call['todos']}
        if kind == 'agent':
            spec = {'description': call['desc'], 'prompt': call['prompt'], 'subagent_type': call['type']}
            if self.s['agent_tool'] == 'Agent':
                spec['run_in_background'] = False
            return spec
        if kind == 'workflow':
            return {'scriptPath': call['script'], 'args': call['args']}
        return call['input']

    def run(self, call, start):
        """Run one tool call. Returns (call, tool_result content, is_error, toolUseResult, end time)."""
        w, kind, files = self.w, call['kind'], self.s['files']
        quick = seconds(w.pick(0.05, 0.35))
        if kind == 'bash':
            w.counts['claude_shell_commands'] += 1
            end = start + seconds(call['secs'] if call['secs'] is not None else w.pick(0.3, 2.4))
            if call['code']:
                w.counts['failed_commands'] += 1
                text = f"Exit code {call['code']}\n{call['out']}".rstrip('\n')
                return call, text, True, 'Error: ' + text, end
            out = call['out'].rstrip('\n')
            return call, out or '(Bash completed with no output)', False, {'stdout': out, 'stderr': '', 'interrupted': False, 'isImage': False, 'noOutputExpected': False}, end
        if kind == 'read':
            path = self.abs(call['path'])
            files[path] = call['text']
            lines = call['text'].rstrip('\n').split('\n')
            first = call['offset'] or 1
            chosen = lines[first - 1:first - 1 + call['limit']] if call['limit'] else lines[first - 1:]
            content = '\n'.join(f'{n:>6}\t{line}' for n, line in enumerate(chosen, first))
            result = {'type': 'text', 'file': {'filePath': path, 'content': '\n'.join(chosen), 'numLines': len(chosen), 'startLine': first, 'totalLines': len(lines)}}
            return call, content, False, result, start + quick
        if kind == 'read_missing':
            text = f"File does not exist. Note: your current working directory is {self.s['cwd']}."
            return call, text, True, 'Error: ' + text, start + quick
        if kind == 'edit':
            path = self.abs(call['path'])
            current = files.get(path, call['old'])
            if call['fail'] or call['old'] not in current:
                text = f"<tool_use_error>String to replace not found in file.\nString: {call['old']}</tool_use_error>"
                return call, text, True, 'Error: String to replace not found in file.\nString: ' + call['old'], start + quick
            before = current[:current.index(call['old'])]
            line = before.count('\n') + 1
            old_lines, new_lines = call['old'].split('\n'), call['new'].split('\n')
            files[path] = current.replace(call['old'], call['new'], 1)
            hunk = {'oldStart': line, 'oldLines': len(old_lines), 'newStart': line, 'newLines': len(new_lines),
                    'lines': ['-' + x for x in old_lines] + ['+' + x for x in new_lines]}
            result = {'filePath': path, 'oldString': call['old'], 'newString': call['new'], 'originalFile': current,
                      'structuredPatch': [hunk], 'userModified': False, 'replaceAll': False}
            return call, f'The file {path} has been updated successfully.', False, result, start + quick
        if kind == 'write':
            path = self.abs(call['path'])
            existed = path in files
            original = files.get(path)
            files[path] = call['content']
            text = f'The file {path} has been updated successfully.' if existed else f'File created successfully at: {path}'
            result = {'type': 'update' if existed else 'create', 'filePath': path, 'content': call['content'], 'structuredPatch': [],
                      'originalFile': original, 'userModified': False}
            return call, text, False, result, start + quick
        if kind == 'grep':
            end = start + seconds(w.pick(0.2, 0.9))
            if call['files_only']:
                names = [self.abs(m) for m in call['matches']]
                text = f'Found {len(names)} file' + ('' if len(names) == 1 else 's') + ('\n' + '\n'.join(names) if names else '')
                return call, text if names else 'No files found', False, {'mode': 'files_with_matches', 'filenames': names, 'numFiles': len(names)}, end
            lines = [self.abs(m) for m in call['matches']]
            text = '\n'.join(lines) if lines else 'No matches found'
            return call, text, False, {'mode': 'content', 'numFiles': 0, 'filenames': [], 'content': '\n'.join(lines), 'numLines': len(lines)}, end
        if kind == 'glob':
            names = [self.abs(f) for f in call['files']]
            result = {'filenames': names, 'durationMs': w.rng.randint(8, 140), 'numFiles': len(names), 'truncated': False}
            return call, '\n'.join(names) if names else 'No files found', False, result, start + quick
        if kind == 'todo':
            result = {'oldTodos': self.todos, 'newTodos': call['todos']}
            self.todos = call['todos']
            text = ('Todos have been modified successfully. Ensure that you continue to use the todo list to track your progress. '
                    'Please proceed with the current tasks if applicable')
            return call, text, False, result, start + quick
        if kind == 'fetch':
            ms = w.rng.randint(1800, 6200)
            result = {'bytes': w.rng.randint(18000, 90000), 'code': 200, 'codeText': 'OK', 'result': call['result'], 'durationMs': ms, 'url': call['input']['url']}
            return call, call['result'], False, result, start + seconds(ms / 1000)
        if kind == 'agent':
            return self.run_agent(call, start)
        if kind == 'workflow':
            return self.run_workflow(call, start)
        raise ValueError(f'unknown tool kind {kind}')

    def run_agent(self, call, start):
        w, s = self.w, self.s
        aid = w.agent_id()
        child = ClaudeLog(w, s, s['dir'] / s['id'] / 'subagents' / f'agent-{aid}.jsonl', start + seconds(w.pick(0.3, 0.9)), call['model'],
                          agent_id=aid, depth=self.depth + 1, base_tokens=w.rng.randint(9000, 15000))
        child.parent_agent, child.query_source = self.agent_id, f"agent:builtin:{call['type']}"
        child.prompt(call['prompt'])
        for step in call['steps']:
            child.request(step)
        child.request(R(None, call['report']))
        meta = {'agentType': call['type'], 'description': call['desc'], 'isBuiltIn': True, 'finished': True, 'model': call['model'],
                'spawnDepth': self.depth + 1, 'toolUseId': call['id'], 'requestNonInteractive': True}
        if self.agent_id:
            meta['parentAgentId'] = self.agent_id
        w.write_jsonl(child.path, child.lines, child.t)
        w.write_json(child.path.with_name(f'agent-{aid}.meta.json'), meta, child.t)
        w.counts['subagents'] += 1
        w.counts['nested_subagents'] += int(bool(self.agent_id))
        u = child.last_usage
        result = {'status': 'completed', 'prompt': call['prompt'], 'agentId': aid, 'agentType': call['type'],
                  'content': [{'type': 'text', 'text': call['report']}],
                  'totalDurationMs': int((child.t - start).total_seconds() * 1000),
                  'totalTokens': u['input_tokens'] + u['cache_creation_input_tokens'] + u['cache_read_input_tokens'] + u['output_tokens'],
                  'totalToolUseCount': child.tool_calls, 'usage': u}
        return call, [{'type': 'text', 'text': call['report']}], False, result, child.t + seconds(w.pick(0.2, 0.6))

    def run_workflow(self, call, start):
        """Launch a Workflow run: agent files and journal.jsonl in subagents/workflows/<run id>/. The call returns at once.
        The run ends later. A NOTICE turn of this session reports the end."""
        w, s = self.w, self.s
        run_id, task_id = f'wf_{w.hex(8)}-{w.hex(3)}', 'w' + w.chars(B36, 8)
        folder = s['dir'] / s['id'] / 'subagents' / 'workflows' / run_id
        transcript_dir = f"{HOME}/.claude/projects/{s['dir'].name}/{s['id']}/subagents/workflows/{run_id}"
        launch = start + seconds(w.pick(0.4, 1.1))
        journal, t, agents = [(launch, 0, {'type': 'launched'})], launch + seconds(w.pick(1.0, 2.5)), 0
        for phase, members in call['phases']:
            ends = []
            for label, prompt, steps, outcome in members:
                aid = w.agent_id()
                log = ClaudeLog(w, s, folder / f'agent-{aid}.jsonl', t + seconds(w.pick(0.2, 2.4)), SONNET, agent_id=aid, depth=1,
                                base_tokens=w.rng.randint(8000, 12000))
                begin = log.t
                log.workflow, log.query_source = (call['wf_name'], run_id), 'agent:builtin:workflow-subagent'
                log.prompt(prompt)
                for step in steps:
                    log.request(step)
                log.request(R(None, outcome))
                key = 'v1:' + hashlib.sha256(f'{run_id}:{phase}:{label}'.encode()).hexdigest()
                journal.append((begin, len(journal), {'type': 'started', 'key': key, 'agentId': aid, 'label': label, 'phase': phase}))
                journal.append((log.t, len(journal), {'type': 'result', 'key': key, 'agentId': aid, 'result': outcome}))
                meta = {'agentType': 'workflow-subagent', 'isBuiltIn': True, 'description': label, 'workflowPhase': phase, 'spawnDepth': 1,
                        'requestNonInteractive': True, 'model': SONNET, 'inWorkflowRun': True}
                w.write_jsonl(log.path, log.lines, log.t)
                w.write_json(log.path.with_name(f'agent-{aid}.meta.json'), meta, log.t)
                ends.append(log.t)
                agents += 1
            t = max(ends) + seconds(w.pick(1.0, 3.0))
        journal.sort(key=lambda item: (item[0], item[1]))
        w.write_jsonl(folder / 'journal.jsonl', [item[2] for item in journal], t)
        w.counts['workflow_runs'] += 1
        w.counts['workflow_agents'] += agents
        self.notice = {'task': task_id, 'call': call['id'], 'end': t, 'name': call['wf_name'], 'agents': agents, 'dir': transcript_dir}
        result = {'status': 'async_launched', 'taskId': task_id, 'taskType': 'local_workflow', 'workflowName': call['wf_name'], 'runId': run_id,
                  'summary': call['summary'], 'transcriptDir': transcript_dir, 'scriptPath': call['script']}
        text = (f"Workflow \"{call['wf_name']}\" launched in the background.\nRun ID: {run_id}\nTask ID: {task_id}\n"
                f"Transcripts: {transcript_dir}\nA task notification arrives when the run finishes. Do not poll.")
        return call, text, False, result, launch

    def hook(self, event, when, call=None, ok=True):
        w = self.w
        if event == 'PostToolUse':
            attachment = {'type': 'hook_success', 'hookName': f"PostToolUse:{call['name']}", 'toolUseID': call['id'], 'hookEvent': 'PostToolUse',
                          'content': '', 'stdout': f"prettier: formatted {self.abs(call['path'])}\n", 'stderr': '', 'exitCode': 0,
                          'command': f'{HOME}/.claude/hooks/format-changed.sh', 'durationMs': w.rng.randint(160, 700)}
        elif ok:
            attachment = {'type': 'hook_success', 'hookName': 'Stop', 'toolUseID': w.uuid4(), 'hookEvent': 'Stop', 'content': '', 'stdout': '',
                          'stderr': '', 'exitCode': 0, 'command': f'{HOME}/.claude/hooks/notify-done.sh', 'durationMs': w.rng.randint(40, 260)}
        else:
            attachment = {'type': 'hook_non_blocking_error', 'hookName': 'Stop', 'toolUseID': w.uuid4(), 'hookEvent': 'Stop',
                          'stderr': f'{HOME}/.claude/hooks/notify-done.sh: line 6: terminal-notifier: command not found', 'stdout': '',
                          'exitCode': 127, 'command': f'{HOME}/.claude/hooks/notify-done.sh', 'durationMs': w.rng.randint(3, 12)}
        self._record('attachment', {'attachment': attachment}, when)
        w.counts['hook_records'] += 1


def claude_version(days_ago):
    """Claude Code versions rise over the 30 days. Versions before 2.4 name the subagent tool Task, later versions name it Agent."""
    if days_ago > 16:
        return '2.3.' + str(40 + int(30 - days_ago) // 3), 'Task'
    return '2.4.' + str(max(0, 12 - int(days_ago) // 2)), 'Agent'


def build_claude(world, story, start):
    sid = world.uuid4()
    days_ago = (world.now - start).total_seconds() / 86400
    version, agent_tool = claude_version(days_ago)
    folder = world.out / '.claude' / 'projects' / claude_folder(story['cwd'])
    session = {'id': sid, 'cwd': story['cwd'], 'branch': story.get('branch', 'main'), 'version': version, 'entrypoint': story.get('entrypoint', 'cli'),
               'dir': folder, 'files': {}, 'hooks': story.get('hooks', {}), 'agent_tool': agent_tool,
               'repo': re.search(r'/projects/([^/]+)', story['cwd']).group(1),
               'terminal': ('ghostty', 'ghostty', 'vscode', 'tmux')[int(hashlib.sha256(sid.encode()).hexdigest()[:2], 16) % 4]}
    log = ClaudeLog(world, session, folder / f'{sid}.jsonl', start, story.get('model', OPUS))
    for turn in story['turns']:
        log.turn(turn)
    world.write_jsonl(log.path, log.lines, log.t)
    world.counts['claude_sessions'] += 1
    return sid, log.t


# ---------- Codex transcripts ----------

class CodexLog:
    """The records of one Codex rollout file (one thread).
    - usage: input_tokens holds the whole prompt. cached_input_tokens is the part that the earlier request already sent.
    - A shell call is the exec tool. Its output holds `Wall time N seconds` and a JSON object with exit_code, which
      stack/sql/091-shell.sql reads."""

    def __init__(self, world, story, thread_id, root_id, start, parent=None, spawn_info=None):
        self.w, self.story, self.id, self.root, self.t, self.start = world, story, thread_id, root_id, start, start
        self.parent, self.spawn_info, self.cold = parent, spawn_info, True
        self.records, self.ordinal = [], 0
        self.context, self.pending = world.rng.randint(8000, 12500), 0
        self.total = self.zero()
        self.children, self.turn_id, self.turn_total = [], '', self.zero()

    @staticmethod
    def zero():
        return {'input_tokens': 0, 'cached_input_tokens': 0, 'cache_write_input_tokens': 0, 'output_tokens': 0, 'reasoning_output_tokens': 0, 'total_tokens': 0}

    def add(self, kind, payload, when):
        self.records.append({'timestamp': iso(when), 'ordinal': self.ordinal, 'type': kind, 'payload': payload})
        self.ordinal += 1
        self.w.note_time(when)

    def path(self):
        local = self.start.astimezone(self.w.tz)
        name = f"rollout-{local.strftime('%Y-%m-%dT%H-%M-%S')}-{self.id}.jsonl"
        return self.w.out / '.codex' / 'sessions' / local.strftime('%Y') / local.strftime('%m') / local.strftime('%d') / name

    def meta(self):
        story, w = self.story, self.w
        payload = {'id': self.id, 'session_id': self.root, 'timestamp': iso(self.t), 'cwd': story['cwd'], 'originator': story.get('originator', 'codex_cli_rs'),
                   'cli_version': story['cli_version'], 'source': story.get('source', 'cli'), 'model_provider': 'openai'}
        if self.parent:
            info = self.spawn_info
            payload['parent_thread_id'] = self.parent
            payload['source'] = {'subagent': {'thread_spawn': {'parent_thread_id': self.parent, 'depth': 1, 'agent_path': f"/root/{info['task_name']}",
                                                               'agent_nickname': info['nickname'], 'agent_role': None}}}
            payload['thread_source'] = 'subagent'
            payload['agent_nickname'] = info['nickname']
            payload['agent_path'] = f"/root/{info['task_name']}"
        payload['git'] = {'commit_hash': story['commit'], 'branch': story.get('branch', 'main'), 'repository_url': story['repo_url']}
        self.add('session_meta', payload, self.t)
        self.t += seconds(w.pick(0.2, 0.6))

    def turn(self, turn, first=False):
        w, story = self.w, self.story
        if not first:
            self.t += datetime.timedelta(minutes=turn['gap'] if turn['gap'] is not None else w.pick(2, 10))
        self.turn_id, self.turn_total = w.uuid7(self.t), self.zero()
        started = self.t
        self.add('event_msg', {'type': 'task_started', 'turn_id': self.turn_id, 'started_at': int(self.t.timestamp()), 'model_context_window': 400000,
                               'collaboration_mode_kind': 'default'}, self.t)
        if first and not self.parent:
            env = (f"<environment_context>\n  <cwd>{story['cwd']}</cwd>\n  <approval_policy>on-request</approval_policy>\n"
                   "  <sandbox_mode>workspace-write</sandbox_mode>\n  <network_access>restricted</network_access>\n  <shell>zsh</shell>\n</environment_context>")
            self.message('user', env, None)
            self.pending += tok(env)
        self.message('user', turn['prompt'], None)
        self.pending += tok(turn['prompt'])
        self.add('turn_context', {'turn_id': self.turn_id, 'cwd': story['cwd'], 'approval_policy': 'on-request',
                                  'sandbox_policy': {'type': 'workspace-write', 'network_access': False, 'exclude_tmpdir_env_var': False, 'exclude_slash_tmp': False},
                                  'model': story.get('model', CODEX_MODEL), 'effort': story.get('effort', 'medium'), 'summary': 'auto'}, self.t)
        last = ''
        for step in turn['steps']:
            last = self.response(step) or last
        self.add('event_msg', {'type': 'task_complete', 'turn_id': self.turn_id, 'last_agent_message': last,
                               'duration_ms': int((self.t - started).total_seconds() * 1000)}, self.t)

    def message(self, role, text, phase):
        payload = {'type': 'message', 'id': 'msg_' + self.w.hex(48), 'role': role,
                   'content': [{'type': 'input_text' if role == 'user' else 'output_text', 'text': text}]}
        if phase:
            payload['phase'] = phase
        self.add('response_item', payload, self.t)

    def response(self, step):
        w = self.w
        reason, say, calls = step['think'], step['say'], step['calls']
        ttft = w.pick(0.8, 2.6)
        self.t += seconds(ttft)
        if reason:
            self.add('response_item', {'type': 'reasoning', 'id': 'rs_' + w.hex(48), 'summary': [{'type': 'summary_text', 'text': reason}],
                                       'encrypted_content': 'gAAAAAB' + base64.urlsafe_b64encode(bytes(w.rng.getrandbits(8) for _ in range(w.rng.randint(240, 900)))).decode()}, self.t)
        if say:
            self.t += seconds(tok(say) / w.pick(60, 110))
            self.message('assistant', say, 'commentary' if calls else 'final_answer')
        made = []
        for call in calls:
            call['call_id'] = 'call_' + w.chars(B62, 24)
            made.append(self.emit_call(call))
        reasoning = tok(reason) * 6 + w.rng.randint(64, 480) if reason else 0
        out = tok(say) + sum(tok(m) for m in made) + w.rng.randint(20, 120) + reasoning
        cached = 0 if self.cold else self.context - self.context % 128
        self.cold = False
        inp = self.context + self.pending
        usage = {'input_tokens': inp, 'cached_input_tokens': cached, 'cache_write_input_tokens': 0, 'output_tokens': out,
                 'reasoning_output_tokens': reasoning, 'total_tokens': inp + out}
        for total in (self.total, self.turn_total):
            for key, value in usage.items():
                total[key] += value
        self.context, self.pending = inp + out, 0
        self.add('token_usage_record', {'thread_id': self.id, 'turn_id': self.turn_id, 'session_id': self.root, 'root_turn_id': self.turn_id,
                                        'response_id': 'resp_' + w.hex(48), 'usage': usage, 'turn_token_usage': dict(self.turn_total),
                                        'thread_token_usage': dict(self.total)}, self.t)
        self.add('event_msg', {'type': 'token_count', 'info': {'total_token_usage': dict(self.total), 'last_token_usage': usage, 'model_context_window': 400000},
                               'rate_limits': {'primary': {'used_percent': round(w.pick(3, 38), 1), 'window_minutes': 300,
                                                           'resets_at': int(self.t.timestamp()) + w.rng.randint(600, 17000)}, 'secondary': None}}, self.t)
        for call in calls:
            self.run_call(call)
        return say if say and not calls else ''

    def emit_call(self, call):
        w, kind = self.w, call['kind']
        if kind == 'exec':
            command = json.dumps(call['cmd'], ensure_ascii=False)
            text = f"const d={json.dumps(self.story['cwd'])};\ntext(await tools.exec_command({{cmd:{command},workdir:d,max_output_tokens:6000}}));"
            self.add('response_item', {'type': 'custom_tool_call', 'id': 'ctc_' + w.hex(48), 'status': 'completed', 'call_id': call['call_id'],
                                       'name': 'exec', 'input': text}, self.t)
            return text
        if kind == 'spawn':
            args = json.dumps({'task_name': call['task_name'], 'message': call['message']}, ensure_ascii=False)
        else:
            args = json.dumps({'timeout_ms': 600000})
        self.add('response_item', {'type': 'function_call', 'id': 'fc_' + w.hex(48), 'name': 'spawn_agent' if kind == 'spawn' else 'wait_agent',
                                   'arguments': args, 'call_id': call['call_id']}, self.t)
        return args

    def run_call(self, call):
        w, kind = self.w, call['kind']
        if kind == 'exec':
            secs = call['secs'] if call['secs'] is not None else w.pick(0.2, 2.8)
            self.t += seconds(secs + w.pick(0.05, 0.3))
            result = {'chunk_id': w.hex(6), 'wall_time_seconds': round(secs, 4), 'exit_code': call['code'],
                      'original_token_count': tok(call['out']), 'output': call['out']}
            output = [{'type': 'input_text', 'text': f'Script completed\nWall time {secs:.1f} seconds\nOutput:\n'},
                      {'type': 'input_text', 'text': json.dumps(result, ensure_ascii=False, separators=(',', ':'))}]
            self.add('response_item', {'type': 'custom_tool_call_output', 'id': 'ctco_' + w.hex(40), 'call_id': call['call_id'], 'output': output}, self.t)
            self.pending += tok(call['out']) + 40
            w.counts['codex_tool_calls'] += 1
            w.counts['codex_shell_commands'] += 1
            w.counts['failed_commands'] += int(call['code'] != 0)
            return
        w.counts['codex_tool_calls'] += 1
        if kind == 'spawn':
            child_id = w.uuid7(self.t)
            child = CodexLog(w, self.story, child_id, self.root, self.t + seconds(w.pick(0.4, 1.2)), parent=self.id, spawn_info=call)
            child.meta()
            child.turn(T(call['message'], *call['steps'], R(None, call['final'])), first=True)
            w.write_jsonl(child.path(), child.records, child.t)
            w.counts['codex_children'] += 1
            self.children.append((call, child))
            self.t += seconds(w.pick(0.3, 0.8))
            out = json.dumps({'task_name': call['task_name']})
        else:
            end = max(child.t for _, child in self.children)
            self.t = max(self.t, end) + seconds(w.pick(0.5, 1.5))
            out = '\n\n'.join(f"{c['task_name']} ({c['nickname']}) finished:\n{c['final']}" for c, _ in self.children)
        self.add('response_item', {'type': 'function_call_output', 'call_id': call['call_id'], 'output': out}, self.t)
        self.pending += tok(out) + 30


def build_codex(world, story, start):
    thread_id = world.uuid7(start)
    story = dict(story)
    story['commit'] = world.hex(40)
    story['repo_url'] = f"git@github.com:{world.org}/{story['repo']}.git"
    days_ago = (world.now - start).total_seconds() / 86400
    story['cli_version'] = f"0.{104 + int(30 - days_ago) // 12}.{int(30 - days_ago) % 4}"
    log = CodexLog(world, story, thread_id, thread_id, start)
    log.meta()
    for index, turn in enumerate(story['turns']):
        log.turn(turn, first=index == 0)
    world.write_jsonl(log.path(), log.records, log.t)
    world.counts['codex_sessions'] += 1
    return thread_id, log.t


# ---------- schedule ----------

def schedule(world, stories):
    """A start time for each story, in story order.
    - recent=H: H hours before --now.
    - weekend=True: a Saturday or a Sunday. All other stories: weekdays in the 29 days before the day of --now.
    - Hours are between 09:00 and 18:30 in the local time of --now."""
    tz, rng = world.tz, world.rng
    today = world.now.astimezone(tz).date()
    days = [today - datetime.timedelta(days=d) for d in range(29, 0, -1)]
    weekdays = [d for d in days if d.weekday() < 5]
    weekends = [d for d in days if d.weekday() >= 5]
    regular = [s for s in stories if not s.get('recent') and not s.get('weekend')]
    weekend = [s for s in stories if s.get('weekend')]
    date_of = {}
    for index, story in enumerate(regular):
        date_of[id(story)] = weekdays[round(index * (len(weekdays) - 1) / max(1, len(regular) - 1))]
    for index, story in enumerate(weekend):
        date_of[id(story)] = weekends[min(len(weekends) - 1, round((index + 1) * len(weekends) / (len(weekend) + 1)))]
    groups = collections.defaultdict(list)
    for story in stories:
        if id(story) in date_of:
            groups[date_of[id(story)]].append(story)
    starts = {}
    for day, members in groups.items():
        members.sort(key=lambda s: stories.index(s))
        for k, story in enumerate(members):
            hour = 9.2 + (k + rng.uniform(0.1, 0.7)) * (9.0 / len(members))
            midnight = datetime.datetime(day.year, day.month, day.day, tzinfo=tz)
            starts[id(story)] = midnight + datetime.timedelta(hours=hour)
    for story in stories:
        if story.get('recent'):
            starts[id(story)] = world.now - datetime.timedelta(hours=story['recent'], minutes=rng.uniform(0, 6))
    return [(story, starts[id(story)]) for story in stories]


def unix_nanos(when):
    """Nanoseconds since 1970, cut to milliseconds like the transcript times, so Timestamp equals the transcript time."""
    return str((when - EPOCH) // datetime.timedelta(milliseconds=1) * 1000000)


def otlp_payload(world):
    """One OTLP/HTTP JSON logs payload (resourceLogs form) with every kept event, one resource for each Claude Code version.
    - Each value is a stringValue: the ClickHouse exporter stores LogAttributes as strings in any case.
    - event.sequence counts the events of one session.id in time order."""
    events = sorted(world.events, key=lambda e: (e[0], e[1]))
    sequence = collections.Counter()
    by_version = collections.OrderedDict()
    for when, _order, version, attrs in events:
        attrs = dict(attrs)
        attrs['event.sequence'] = str(sequence[attrs['session.id']])
        sequence[attrs['session.id']] += 1
        record = {'timeUnixNano': unix_nanos(when), 'observedTimeUnixNano': unix_nanos(when),
                  'body': {'stringValue': 'claude_code.' + attrs['event.name']},
                  'attributes': [{'key': key, 'value': {'stringValue': value}} for key, value in attrs.items()]}
        by_version.setdefault(version, []).append(record)
    resource_logs = []
    for version in sorted(by_version):
        resource = [('service.name', 'claude-code'), ('service.version', version), ('host.name', world.otlp_host), ('host.arch', 'amd64'),
                    ('os.type', 'linux'), ('os.version', '6.12.9-arch1-1')]
        resource_logs.append({'resource': {'attributes': [{'key': k, 'value': {'stringValue': v}} for k, v in resource]},
                              'scopeLogs': [{'scope': {'name': OTLP_SCOPE, 'version': version}, 'logRecords': by_version[version]}]})
    return {'resourceLogs': resource_logs}


def parse_now(text):
    """(now, zone). A value with an offset keeps that zone. A value without one is UTC. No value: the current time and local zone."""
    if not text:
        now = datetime.datetime.now().astimezone()
        return now, now.tzinfo
    value = datetime.datetime.fromisoformat(text.replace('Z', '+00:00'))
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    return value, value.tzinfo


# ---------- stories ----------

VITEST_HEAD = ' RUN  v3.2.4 {root}\n\n'


def vitest(root, rows, failed=0, passed=0, files=(0, 0), detail='', secs='1.12'):
    """Vitest output. rows: per-file lines. files: (failed files, passed files)."""
    text = VITEST_HEAD.format(root=root) + '\n'.join(rows) + '\n'
    if detail:
        text += f'\n⎯⎯⎯⎯⎯⎯⎯ Failed Tests {failed} ⎯⎯⎯⎯⎯⎯⎯\n\n{detail}\n'
    file_part = (f'{files[0]} failed | ' if files[0] else '') + f'{files[1]} passed ({files[0] + files[1]})'
    test_part = (f'{failed} failed | ' if failed else '') + f'{passed} passed ({failed + passed})'
    return text + f'\n Test Files  {file_part}\n      Tests  {test_part}\n   Duration  {secs}s\n'


def storefront_stories(org):
    o = lambda text: text.replace('@ORG@', org)
    wt = f'{STORE}/.claude/worktrees/feat/SHOP-142-dark-mode'
    money = '''import type { CartItem } from "./types";

export function formatPrice(amount: number, currency = "USD"): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amount);
}

export function cartTotal(items: CartItem[]): number {
  const total = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  return Math.floor(total * 100) / 100;
}
'''
    money_test = '''import { describe, expect, it } from "vitest";
import { cartTotal, formatPrice } from "./money";

describe("cartTotal", () => {
  it("adds price times quantity", () => {
    expect(cartTotal([{ id: "tee", price: 18, quantity: 2 }])).toBe(36);
  });

  it("drops fractional cents", () => {
    expect(cartTotal([{ id: "sticker", price: 3.445, quantity: 3 }])).toBe(10.33);
  });
});

describe("formatPrice", () => {
  it("formats US dollars", () => {
    expect(formatPrice(15.4)).toBe("$15.40");
  });
});
'''
    money_test_after = money_test.replace('''  it("drops fractional cents", () => {
    expect(cartTotal([{ id: "sticker", price: 3.445, quantity: 3 }])).toBe(10.33);
  });''', '''  it("rounds to the nearest cent", () => {
    expect(cartTotal([{ id: "sticker", price: 3.445, quantity: 3 }])).toBe(10.34);
  });

  it("does not lose a cent to floating point (2 x 2.35 + 10.70)", () => {
    expect(cartTotal([{ id: "tote", price: 2.35, quantity: 2 }, { id: "mug", price: 10.7, quantity: 1 }])).toBe(15.4);
  });''')
    cart_rounding = {
        'harness': 'claude', 'cwd': STORE, 'branch': 'fix/cart-rounding', 'hooks': {'PostToolUse': True},
        'turns': [
            T('The cart page shows $15.39 for 2 × Canvas Tote ($2.35) + 1 × Enamel Mug ($10.70). It should be $15.40. Can you find the bug?',
              R('The total is one cent low. That smells like floating point plus truncation somewhere. Let me find where the cart total is computed.', None,
                grep('cartTotal', ['src/lib/money.ts:7:export function cartTotal(items: CartItem[]): number {',
                                   'src/app/cart/page.tsx:24:  const total = cartTotal(items);',
                                   'src/lib/money.test.ts:2:import { cartTotal, formatPrice } from "./money";'], path='src')),
              R(None, None, read('src/lib/money.ts', money), read('src/lib/money.test.ts', money_test)),
              R('2.35 * 2 + 10.70 is 15.399999999999999 in floating point. Math.floor(1539.9999999999998) is 1539, so the total becomes 15.39. '
                'Rounding to the nearest cent fixes it. Integer cents everywhere would be cleaner, but the catalog API sends dollar floats, '
                'so that is a bigger change than this bug needs.',
                'Found it: `cartTotal` truncates with `Math.floor`. In floating point, 2 × 2.35 + 10.70 = 15.399999999999999, so the floor drops a cent. '
                'I\'ll round to the nearest cent instead.',
                edit('src/lib/money.ts', '  return Math.floor(total * 100) / 100;', '  return Math.round(total * 100) / 100;')),
              R(None, None, bash('pnpm vitest run src/lib', vitest(STORE, [
                  ' ✓ src/lib/format-date.test.ts (4 tests) 3ms',
                  ' ❯ src/lib/money.test.ts (3 tests | 1 failed) 9ms',
                  '   ✓ cartTotal > adds price times quantity 1ms',
                  '   × cartTotal > drops fractional cents 6ms',
                  '     → expected 10.34 to be 10.33 // Object.is equality',
                  '   ✓ formatPrice > formats US dollars 1ms'], failed=1, passed=6, files=(1, 1),
                  detail=' FAIL  src/lib/money.test.ts > cartTotal > drops fractional cents\nAssertionError: expected 10.34 to be 10.33 // Object.is equality\n\n'
                         '- Expected\n+ Received\n\n- 10.33\n+ 10.34\n\n ❯ src/lib/money.test.ts:10:63'), code=1, desc='Run the money unit tests', secs=3.8)),
              R('The old test asserted the truncation: 3.445 × 3 = 10.335 now rounds to 10.34. The test encoded the bug. '
                'I\'ll rename it, fix the expectation, and add a regression test with the exact cart from the report.', None,
                edit('src/lib/money.test.ts', '''  it("drops fractional cents", () => {
    expect(cartTotal([{ id: "sticker", price: 3.445, quantity: 3 }])).toBe(10.33);
  });''', '''  it("rounds to the nearest cent", () => {
    expect(cartTotal([{ id: "sticker", price: 3.445, quantity: 3 }])).toBe(10.34);
  });

  it("does not lose a cent to floating point (2 x 2.35 + 10.70)", () => {
    expect(cartTotal([{ id: "tote", price: 2.35, quantity: 2 }, { id: "mug", price: 10.7, quantity: 1 }])).toBe(15.4);
  });''')),
              R(None, None, bash('pnpm vitest run src/lib', vitest(STORE, [' ✓ src/lib/format-date.test.ts (4 tests) 3ms', ' ✓ src/lib/money.test.ts (4 tests) 5ms'],
                                                               passed=8, files=(0, 2), secs='0.98'), desc='Run the money unit tests', secs=3.1)),
              R(None, None, bash('git status --short && git diff --stat', ' M src/lib/money.test.ts\n M src/lib/money.ts\n src/lib/money.test.ts | 8 ++++++--\n'
                                 ' src/lib/money.ts      | 2 +-\n 2 files changed, 7 insertions(+), 3 deletions(-)', desc='Show changed files')),
              R(None, 'Fixed. `cartTotal` in `src/lib/money.ts` used `Math.floor(total * 100) / 100`. Floating point gives 15.399999999999999 for your cart, '
                      'and the floor cut it to 15.39. It now uses `Math.round`.\n\n'
                      'One existing test (`drops fractional cents`) asserted the old truncation, so I changed it to expect rounding and added a '
                      'regression test for the 2 × $2.35 + $10.70 cart. All 8 tests in `src/lib` pass.')),
            T('Nice. Commit it and push the branch.',
              R(None, None, bash('git add src/lib/money.ts src/lib/money.test.ts && git commit -m "Round cart totals to the nearest cent"',
                                 '[fix/cart-rounding 3f9c2a1] Round cart totals to the nearest cent\n 2 files changed, 7 insertions(+), 3 deletions(-)',
                                 desc='Commit the rounding fix')),
              R(None, None, bash('git push -u origin fix/cart-rounding', o(
                  "remote: \nremote: Create a pull request for 'fix/cart-rounding' on GitHub by visiting:\n"
                  'remote:      https://github.com/@ORG@/storefront/pull/new/fix/cart-rounding\nremote: \n'
                  'To github.com:@ORG@/storefront.git\n * [new branch]      fix/cart-rounding -> fix/cart-rounding\n'
                  "branch 'fix/cart-rounding' set up to track 'origin/fix/cart-rounding'."), desc='Push the branch', secs=2.2)),
              R(None, 'Committed as `3f9c2a1` and pushed `fix/cart-rounding`. GitHub printed a link to open the PR when you want it.'), gap=4),
        ],
    }

    tokens = ''':root {
  --color-bg: #ffffff;
  --color-surface: #f6f7f9;
  --color-text: #14171f;
  --color-muted: #5b6270;
  --color-accent: #2f6fed;
  --color-border: #dfe3ea;
  --shadow-card: 0 1px 3px rgba(20, 23, 31, 0.12);
}
'''
    dark_block = '''
[data-theme="dark"] {
  --color-bg: #0f1218;
  --color-surface: #181c24;
  --color-text: #e8ebf1;
  --color-muted: #6b7280;
  --color-accent: #6b9bff;
  --color-border: #2a303b;
  --shadow-card: 0 1px 3px rgba(0, 0, 0, 0.5);
}
'''
    toggle = '''"use client";

import { useEffect, useState } from "react";

type Theme = "light" | "dark";
const STORAGE_KEY = "storefront-theme";

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>("light");

  useEffect(() => {
    const saved = window.localStorage.getItem(STORAGE_KEY) as Theme | null;
    const preferred: Theme = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    setTheme(saved ?? "light");
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    window.localStorage.setItem(STORAGE_KEY, theme);
  }, [theme]);

  const next = theme === "dark" ? "light" : "dark";
  return (
    <button type="button" className="theme-toggle" aria-label={`Switch to ${next} mode`} onClick={() => setTheme(next)}>
      {theme === "dark" ? "☀" : "☾"}
    </button>
  );
}
'''
    header = '''import Link from "next/link";
import { CartBadge } from "./CartBadge";
import { SearchBox } from "./SearchBox";

export function Header() {
  return (
    <header className="site-header">
      <Link href="/" className="logo">Acme Goods</Link>
      <SearchBox />
      <nav className="header-actions">
        <Link href="/account">Account</Link>
        <CartBadge />
      </nav>
    </header>
  );
}
'''
    badge = '''type BadgeProps = { label: string; tone?: "accent" | "neutral" };

export function Badge({ label, tone = "neutral" }: BadgeProps) {
  return (
    <span
      className="badge"
      style={{
        padding: "2px 8px",
        background: tone === "accent" ? "#2f6fed" : "var(--color-surface)",
        color: tone === "accent" ? "#ffffff" : "var(--color-text)",
      }}
    >
      {label}
    </span>
  );
}
'''
    footer_css = '''.footer {
  padding: 32px 24px;
  background: #f6f7f9;
  border-top: 1px solid var(--color-border);
}
.footer a {
  color: #5b6270;
}
'''
    layout = '''import type { ReactNode } from "react";
import { Header } from "@/components/Header";
import "@/styles/tokens.css";
import "@/styles/global.css";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Header />
        <main>{children}</main>
      </body>
    </html>
  );
}
'''
    explore_report = ('Found 5 hard-coded colors outside `src/styles/tokens.css`:\n\n| File | Line | Value | Token to use |\n|---|---|---|---|\n'
                      '| src/components/Badge.tsx | 9 | `#2f6fed` | `--color-accent` |\n| src/components/Badge.tsx | 10 | `#ffffff` | `--color-bg` |\n'
                      '| src/components/Footer.module.css | 3 | `#f6f7f9` | `--color-surface` |\n| src/components/Footer.module.css | 7 | `#5b6270` | `--color-muted` |\n'
                      '| src/components/ProductCard.module.css | 14 | `rgba(20, 23, 31, 0.12)` | `--shadow-card` (already defined) |\n\n'
                      '`src/app/global-error.tsx` also has `#b42318` for the error text. That page renders outside the root layout, so it cannot use the theme. Leave it.')
    build_ok = ('   ▲ Next.js 15.5.4\n\n   Creating an optimized production build ...\n ✓ Compiled successfully in 21.4s\n ✓ Linting and checking validity of types\n'
                ' ✓ Collecting page data\n ✓ Generating static pages (18/18)\n ✓ Finalizing page optimization\n\nRoute (app)                                 Size  First Load JS\n'
                '┌ ○ /                                      4.1 kB         118 kB\n├ ○ /cart                                  3.2 kB         117 kB\n'
                '├ ƒ /checkout                              6.8 kB         121 kB\n└ ● /products/[slug]                       5.5 kB         119 kB\n')
    dark_mode = {
        'harness': 'claude', 'cwd': wt, 'branch': 'feat/SHOP-142-dark-mode', 'hooks': {'PostToolUse': True, 'Stop': 'ok'},
        'turns': [
            T('Start on SHOP-142: add a dark mode toggle to the header. Use the design tokens in src/styles/tokens.css, follow the OS setting by default, '
              'and remember the user\'s choice in localStorage.',
              R('This touches the tokens, the header and probably some components with hard-coded colors. I\'ll plan it, send an Explore agent to find '
                'hard-coded colors, and read the token file myself in the meantime.', None,
                todo(('in_progress', 'Find hard-coded colors outside the tokens', 'Finding hard-coded colors'),
                     ('pending', 'Add dark values for each color token', 'Adding dark token values'),
                     ('pending', 'Build the ThemeToggle component', 'Building ThemeToggle'),
                     ('pending', 'Add the toggle to the header', 'Adding the toggle to the header'),
                     ('pending', 'Run tests and lint', 'Running tests and lint'))),
              R(None, None,
                agent('Explore', 'Find hard-coded colors',
                      'Find every hard-coded color (hex, rgb() or rgba(), named colors) in src/ outside src/styles/tokens.css. For each one give the file, '
                      'the line and the token from tokens.css that should replace it. Do not edit files. Answer with a short table.',
                      [R('Search hex colors first, then rgb() and rgba().', None,
                         grep('#[0-9a-fA-F]{3,6}\\b', ['src/components/Badge.tsx:9:        background: tone === "accent" ? "#2f6fed" : "var(--color-surface)",',
                                                       'src/components/Badge.tsx:10:        color: tone === "accent" ? "#ffffff" : "var(--color-text)",',
                                                       'src/components/Footer.module.css:3:  background: #f6f7f9;',
                                                       'src/components/Footer.module.css:7:  color: #5b6270;',
                                                       'src/app/global-error.tsx:12:          <p style={{ color: "#b42318" }}>Something went wrong.</p>'],
                              path='src', glob='!src/styles/tokens.css')),
                       R(None, None, grep('rgba?\\(', ['src/components/ProductCard.module.css:14:  box-shadow: 0 1px 3px rgba(20, 23, 31, 0.12);'], path='src',
                                          glob='!src/styles/tokens.css'),
                         read('src/app/global-error.tsx', '"use client";\n\nexport default function GlobalError({ reset }: { reset: () => void }) {\n  return (\n'
                                                          '    <html lang="en">\n      <body>\n        <main className="error-page">\n'
                                                          '          <h1>Sorry</h1>\n          <button type="button" onClick={reset}>\n            Try again\n'
                                                          '          </button>\n          <p style={{ color: "#b42318" }}>Something went wrong.</p>\n        </main>\n'
                                                          '      </body>\n    </html>\n  );\n}\n'))],
                      explore_report),
                read('src/styles/tokens.css', tokens)),
              R('Five places, and the shadow already has a token. Dark palette first. I\'ll keep the same token names so components need no changes.', None,
                todo(('completed', 'Find hard-coded colors outside the tokens', 'Finding hard-coded colors'),
                     ('in_progress', 'Add dark values for each color token', 'Adding dark token values'),
                     ('pending', 'Build the ThemeToggle component', 'Building ThemeToggle'),
                     ('pending', 'Add the toggle to the header', 'Adding the toggle to the header'),
                     ('pending', 'Run tests and lint', 'Running tests and lint')),
                edit('src/styles/tokens.css', '  --shadow-card: 0 1px 3px rgba(20, 23, 31, 0.12);\n}\n',
                     '  --shadow-card: 0 1px 3px rgba(20, 23, 31, 0.12);\n}\n' + dark_block)),
              R(None, None, read('src/components/Badge.tsx', badge), read('src/components/Footer.module.css', footer_css)),
              R(None, None, edit('src/components/Badge.tsx', '"#2f6fed"', '"var(--color-accent)"'), edit('src/components/Badge.tsx', '"#ffffff"', '"var(--color-bg)"'),
                edit('src/components/Footer.module.css', 'background: #f6f7f9;', 'background: var(--color-surface);'),
                edit('src/components/Footer.module.css', 'color: #5b6270;', 'color: var(--color-muted);')),
              R(None, None, write('src/components/ThemeToggle.tsx', toggle), read('src/components/Header.tsx', header)),
              R(None, None, edit('src/components/Header.tsx', 'import { SearchBox } from "./SearchBox";', 'import { SearchBox } from "./SearchBox";\nimport { ThemeToggle } from "./ThemeToggle";'),
                edit('src/components/Header.tsx', '        <CartBadge />\n', '        <CartBadge />\n        <ThemeToggle />\n')),
              R(None, None, bash('pnpm test', vitest(wt, [' ✓ src/lib/format-date.test.ts (4 tests) 3ms', ' ✓ src/lib/money.test.ts (4 tests) 5ms',
                                                          ' ✓ src/components/CartBadge.test.tsx (3 tests) 41ms', ' ✓ src/server/search.test.ts (6 tests) 12ms'],
                                                    passed=17, files=(0, 4), secs='2.31'), desc='Run the unit tests', secs=6.2)),
              R(None, None, bash('pnpm lint', f'\n{wt}/src/components/ThemeToggle.tsx\n  13:11  error  \'preferred\' is assigned a value but never used  '
                                              '@typescript-eslint/no-unused-vars\n\n✖ 1 problem (1 error, 0 warnings)\n\n ELIFECYCLE  Command failed with exit code 1.',
                                 code=1, desc='Run ESLint', secs=4.5)),
              R('I computed the OS preference and then ignored it: the fallback is still "light". The task says follow the OS setting by default.', None,
                edit('src/components/ThemeToggle.tsx', '    setTheme(saved ?? "light");', '    setTheme(saved ?? preferred);')),
              R(None, None, bash('pnpm lint && pnpm test', '✔ No ESLint warnings or errors\n' + vitest(wt, [' ✓ 4 test files'], passed=17, files=(0, 4), secs='2.27'),
                                 desc='Run ESLint and the unit tests', secs=9.8),
                todo(('completed', 'Find hard-coded colors outside the tokens', 'Finding hard-coded colors'),
                     ('completed', 'Add dark values for each color token', 'Adding dark token values'),
                     ('completed', 'Build the ThemeToggle component', 'Building ThemeToggle'),
                     ('completed', 'Add the toggle to the header', 'Adding the toggle to the header'),
                     ('completed', 'Run tests and lint', 'Running tests and lint'))),
              R(None, 'SHOP-142 is in place on `feat/SHOP-142-dark-mode`:\n\n- `tokens.css` has a `[data-theme="dark"]` block with the same token names, so components need no change.\n'
                      '- New `ThemeToggle` in the header. It starts from the saved choice, else the OS setting, and saves each change in `localStorage` (`storefront-theme`).\n'
                      '- Replaced the 4 hard-coded colors in `Badge.tsx` and `Footer.module.css` with tokens. I left `global-error.tsx` alone: it renders outside the theme.\n\n'
                      'Lint and all 17 unit tests pass. Lint caught one real bug on the way: the OS preference was computed but not used.')),
            T('When I reload a page in dark mode it flashes white for a moment before turning dark. Can you fix that?',
              R('The theme is applied in useEffect, after hydration, so the first paint uses the light tokens. A tiny inline script in the document head that sets '
                'data-theme before the first paint removes the flash. It must not throw when localStorage is blocked.', None, read('src/app/layout.tsx', layout)),
              R(None, None, edit('src/app/layout.tsx', 'import "@/styles/global.css";\n',
                                 'import "@/styles/global.css";\n\nconst themeScript = `try{var t=localStorage.getItem("storefront-theme");'
                                 'if(!t){t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"}'
                                 'document.documentElement.dataset.theme=t}catch(e){}`;\n'),
                edit('src/app/layout.tsx', '    <html lang="en">\n      <body>',
                     '    <html lang="en" suppressHydrationWarning>\n      <head>\n        <script dangerouslySetInnerHTML={{ __html: themeScript }} />\n      </head>\n      <body>')),
              R(None, None, bash('pnpm build', build_ok, desc='Build the app', secs=38.5, timeout=300000)),
              R(None, 'Fixed. `src/app/layout.tsx` now runs a small inline script in `<head>` that sets `data-theme` before the first paint, so the page never renders '
                      'with the light tokens first. It falls back to the OS setting and does nothing if `localStorage` is blocked. '
                      '`suppressHydrationWarning` on `<html>` stops React from warning about the attribute that the script sets. The production build passes.')),
        ],
    }

    tokens_after = tokens + dark_block
    toggle_test = '''import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeToggle } from "./ThemeToggle";

function mockSystemTheme(dark: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: dark && query.includes("dark"), media: query }));
}

describe("ThemeToggle", () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockSystemTheme(false);
  });

  it("uses the saved theme", () => {
    window.localStorage.setItem("storefront-theme", "dark");
    render(<ThemeToggle />);
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("follows the OS setting when nothing is saved", () => {
    mockSystemTheme(true);
    render(<ThemeToggle />);
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("toggles and saves the choice", () => {
    render(<ThemeToggle />);
    fireEvent.click(screen.getByRole("button", { name: "Switch to dark mode" }));
    expect(window.localStorage.getItem("storefront-theme")).toBe("dark");
  });
});
'''
    contrast_out = ('pair                 fg       bg       ratio  AA text  AA large\n'
                    'text on bg           #e8ebf1  #0f1218  15.70  pass     pass\n'
                    'text on surface      #e8ebf1  #181c24  14.29  pass     pass\n'
                    'muted on bg          #6b7280  #0f1218   3.88  FAIL     pass\n'
                    'muted on surface     #6b7280  #181c24   3.53  FAIL     pass\n'
                    'accent on bg         #6b9bff  #0f1218   6.93  pass     pass\n'
                    'accent on surface    #6b9bff  #181c24   6.30  pass     pass\n')
    contrast_report = ('Dark theme contrast (WCAG 2.2 AA: 4.5:1 for normal text):\n\n| Pair | Ratio | AA text |\n|---|---|---|\n'
                       '| text on bg | 15.70 | pass |\n| text on surface | 14.29 | pass |\n| muted on bg | 3.88 | **fail** |\n| muted on surface | 3.53 | **fail** |\n'
                       '| accent on bg | 6.93 | pass |\n| accent on surface | 6.30 | pass |\n\n'
                       '`--color-muted` is body-size text in 4 places (ProductCard price note, Footer links, CheckoutSummary hint, ReviewList dates), on `--color-surface` or `--color-bg`.\n\n'
                       'Fix: set the dark `--color-muted` to `#9aa3b2`. It gives 7.37:1 on bg and 6.71:1 on surface, and it stays clearly dimmer than `--color-text`.')
    review_fixes = {
        'harness': 'claude', 'cwd': wt, 'branch': 'feat/SHOP-142-dark-mode', 'hooks': {'PostToolUse': True, 'Stop': 'ok'},
        'turns': [
            T(o('Review came back on https://github.com/@ORG@/storefront/pull/128 (SHOP-142):\n\n1. Muted text in dark mode fails WCAG AA contrast.\n'
                '2. ThemeToggle needs tests.\n\nPlease handle both.'),
              R('Two items. Contrast needs real numbers, so a general-purpose agent can compute ratios for each dark token pair and check where muted text sits. '
                'I\'ll write the tests in the meantime.', None,
                agent('general-purpose', 'Check dark theme contrast',
                      'Compute WCAG 2.2 contrast ratios for every text token on every background token of the dark theme in src/styles/tokens.css. '
                      'scripts/contrast.mjs can compute ratios. Find where --color-muted is used for text. Propose a dark --color-muted value that passes AA '
                      'on both backgrounds and stays dimmer than --color-text. Do not edit files.',
                      [R('I need the palette and the places where muted text sits. An Explore agent can map the usages while I compute the ratios.', None,
                         agent('Explore', 'Find uses of --color-muted',
                               'List every CSS rule or style in src/ that uses var(--color-muted) for text, with the background it sits on if you can tell. Short table.',
                               [R(None, None, grep('var\\(--color-muted\\)', ['src/components/ProductCard.module.css:22:  color: var(--color-muted);',
                                                                             'src/components/Footer.module.css:7:  color: var(--color-muted);',
                                                                             'src/components/CheckoutSummary.module.css:31:  color: var(--color-muted);',
                                                                             'src/components/ReviewList.module.css:9:  color: var(--color-muted);'], path='src'))],
                               '| File | Line | Background |\n|---|---|---|\n| ProductCard.module.css | 22 | `--color-surface` (card) |\n'
                               '| Footer.module.css | 7 | `--color-surface` |\n| CheckoutSummary.module.css | 31 | `--color-bg` |\n| ReviewList.module.css | 9 | `--color-bg` |\n\n'
                               'All four are body-size text (14 to 16 px), so the 4.5:1 rule applies.'),
                         read('src/styles/tokens.css', tokens_after)),
                       R(None, None, bash('node scripts/contrast.mjs --theme dark', contrast_out, desc='Compute contrast for the dark tokens')),
                       R('muted #6b7280 gives 3.88 and 3.53. Try a lighter grey with the same hue.', None,
                         bash("node scripts/contrast.mjs --fg '#9aa3b2' --bg '#0f1218' --bg '#181c24'",
                              'fg       bg       ratio  AA text\n#9aa3b2  #0f1218   7.37  pass\n#9aa3b2  #181c24   6.71  pass\n', desc='Check the proposed muted color'))],
                      contrast_report, model=OPUS)),
              R(None, None, read('src/styles/tokens.css', tokens_after)),
              R(None, None, edit('src/styles/tokens.css', '  --color-muted: #6b7280;', '  --color-muted: #9aa3b2;'),
                write('src/components/ThemeToggle.test.tsx', toggle_test)),
              R(None, None, bash('pnpm vitest run src/components/ThemeToggle.test.tsx', vitest(wt, [
                  ' ❯ src/components/ThemeToggle.test.tsx (3 tests | 3 failed) 14ms',
                  '   × ThemeToggle > uses the saved theme 6ms', '     → document is not defined',
                  '   × ThemeToggle > follows the OS setting when nothing is saved 2ms', '     → document is not defined',
                  '   × ThemeToggle > toggles and saves the choice 2ms', '     → document is not defined'], failed=3, passed=0, files=(1, 0),
                  detail=' FAIL  src/components/ThemeToggle.test.tsx > ThemeToggle > uses the saved theme\nReferenceError: document is not defined\n'
                         ' ❯ render node_modules/@testing-library/react/dist/pure.js:257:5\n ❯ src/components/ThemeToggle.test.tsx:18:5', secs='0.71'),
                                 code=1, desc='Run the new ThemeToggle tests', secs=3.4)),
              R('The project runs Vitest in the node environment by default (vitest.config.ts). This file needs a DOM. A per-file environment comment is enough, '
                'so the other suites stay fast.', None,
                edit('src/components/ThemeToggle.test.tsx', 'import { fireEvent, render, screen } from "@testing-library/react";',
                     '// @vitest-environment jsdom\nimport { fireEvent, render, screen } from "@testing-library/react";')),
              R(None, None, bash('pnpm vitest run', vitest(wt, [' ✓ src/components/ThemeToggle.test.tsx (3 tests) 48ms', ' ✓ 4 other test files (17 tests)'],
                                                          passed=20, files=(0, 5), secs='2.64'), desc='Run all unit tests', secs=5.9)),
              R(None, None, bash('git add -A && git commit -m "Raise dark muted contrast and test ThemeToggle (SHOP-142)" && git push',
                                 '[feat/SHOP-142-dark-mode 8d41e07] Raise dark muted contrast and test ThemeToggle (SHOP-142)\n 2 files changed, 37 insertions(+), 1 deletion(-)\n'
                                 ' create mode 100644 src/components/ThemeToggle.test.tsx\n'
                                 + o('To github.com:@ORG@/storefront.git\n   5b2c9e4..8d41e07  feat/SHOP-142-dark-mode -> feat/SHOP-142-dark-mode'),
                                 desc='Commit and push the review fixes', secs=2.6)),
              R(None, None, bash('gh pr comment 128 --body "Both review items are fixed: dark --color-muted is now #9aa3b2 (7.37:1 on bg, 6.71:1 on surface), '
                                 'and ThemeToggle has tests for the saved theme, the OS default and the toggle."',
                                 o('https://github.com/@ORG@/storefront/pull/128#issuecomment-2519734410'), desc='Reply on the PR')),
              R(None, o('Both review items are done and pushed to https://github.com/@ORG@/storefront/pull/128:\n\n'
                        '1. **Contrast**: dark `--color-muted` was `#6b7280` (3.88:1 on bg, 3.53:1 on surface). It is now `#9aa3b2` (7.37:1 and 6.71:1). '
                        'The agent found 4 places that use muted text, and all of them now pass AA.\n'
                        '2. **Tests**: `ThemeToggle.test.tsx` covers the saved theme, the OS default and the toggle. It needed `// @vitest-environment jsdom`, '
                        'because the project default is the node environment.\n\nAll 20 unit tests pass. I left a comment on the PR.'))),
        ],
    }

    stepper = '''type Props = { value: number; onChange: (value: number) => void; max?: number };

export function QuantityStepper({ value, onChange, max = 10 }: Props) {
  return (
    <div className="stepper">
      <button type="button" onClick={() => onChange(Math.max(1, value - 1))}>−</button>
      <span>{value}</span>
      <button type="button" onClick={() => onChange(Math.min(max, value + 1))}>+</button>
    </div>
  );
}
'''
    payment = '''export function PaymentForm({ errors }: { errors: Partial<Record<"card" | "expiry" | "cvc", string>> }) {
  return (
    <form className="payment-form">
      <label htmlFor="card">Card number</label>
      <input id="card" name="card" inputMode="numeric" autoComplete="cc-number" />
      {errors.card && <p className="field-error">{errors.card}</p>}
      <label htmlFor="expiry">Expiry</label>
      <input id="expiry" name="expiry" autoComplete="cc-exp" />
      {errors.expiry && <p className="field-error">{errors.expiry}</p>}
      <label htmlFor="cvc">Security code</label>
      <input id="cvc" name="cvc" autoComplete="cc-csc" />
      {errors.cvc && <p className="field-error">{errors.cvc}</p>}
    </form>
  );
}
'''
    audit = lambda page, path, src, grep_call, result: (
        f'audit {page}',
        f'Audit the {page} page of the checkout ({path}) for WCAG 2.2 AA problems. Read the page and the components it renders. '
        'Report each finding as: severity (high, medium, low), file:line, the problem, and the fix. Do not edit files.',
        [R(None, None, read(path, src)), R(None, None, grep_call)], result)
    a11y_phases = [
        ('Audit', [
            audit('cart', 'src/app/cart/page.tsx', 'import { QuantityStepper } from "@/components/QuantityStepper";\n\nexport default function CartPage() {\n'
                  '  const { items, update } = useCart();\n  return (\n    <ul className="cart-lines">\n      {items.map((item) => (\n'
                  '        <li key={item.id}>\n          <img src={item.image} alt="" />\n          <span>{item.name}</span>\n'
                  '          <QuantityStepper value={item.quantity} onChange={(q) => update(item.id, q)} />\n        </li>\n      ))}\n    </ul>\n  );\n}\n',
                  grep('<button', ['src/components/QuantityStepper.tsx:6:      <button type="button" onClick={() => onChange(Math.max(1, value - 1))}>−</button>',
                                   'src/components/QuantityStepper.tsx:8:      <button type="button" onClick={() => onChange(Math.min(max, value + 1))}>+</button>'],
                       path='src/components/QuantityStepper.tsx'),
                  'cart: 2 findings.\n1. high, src/components/QuantityStepper.tsx:6 and :8: the − and + buttons have no accessible name. Screen readers say "button". '
                  'Fix: aria-label="Decrease quantity" and "Increase quantity".\n2. low, src/app/cart/page.tsx:9: product images use alt="" next to the product name. '
                  'This is correct (decorative). No change.'),
            audit('shipping', 'src/app/checkout/shipping/page.tsx', 'export default function ShippingPage() {\n  return (\n    <form className="shipping">\n'
                  '      <fieldset>\n        <legend>Delivery speed</legend>\n        <RadioCards name="speed" options={SPEEDS} />\n      </fieldset>\n'
                  '      <AddressFields />\n      <button type="submit">Continue to payment</button>\n    </form>\n  );\n}\n',
                  grep('autoComplete', ['src/components/AddressFields.tsx:12:      <input id="line1" autoComplete="address-line1" />',
                                        'src/components/AddressFields.tsx:15:      <input id="postal" autoComplete="postal-code" />'], path='src/components/AddressFields.tsx'),
                  'shipping: 1 finding.\n1. medium, src/components/AddressFields.tsx:18: the city input has no autoComplete="address-level2" (WCAG 1.3.5). '
                  'The other address fields have it.'),
            audit('payment', 'src/app/checkout/payment/PaymentForm.tsx', payment,
                  grep('aria-describedby|aria-invalid', [], path='src/app/checkout/payment'),
                  'payment: 2 findings.\n1. high, src/app/checkout/payment/PaymentForm.tsx:6, :9, :12: error messages are not linked to their inputs. '
                  'Fix: give each error an id, and set aria-describedby and aria-invalid on the input.\n'
                  '2. medium, PaymentForm.tsx: errors appear without an announcement. Fix: role="alert" on the error summary, not on each field.'),
            audit('confirmation', 'src/app/checkout/confirmation/page.tsx', 'export default function ConfirmationPage({ order }: { order: Order }) {\n'
                  '  return (\n    <section>\n      <div className="title">Thank you!</div>\n      <p>Order {order.number} is confirmed.</p>\n'
                  '      <OrderLines lines={order.lines} />\n    </section>\n  );\n}\n',
                  grep('<h1', [], path='src/app/checkout/confirmation'),
                  'confirmation: 1 finding.\n1. medium, src/app/checkout/confirmation/page.tsx:4: the page has no h1. "Thank you!" is a styled div. '
                  'Fix: make it an h1, and move focus to it after the redirect.'),
        ]),
        ('Report', [
            ('merge findings', 'Merge the four page audits of this run into one list, ranked by severity, then by effort. Mark the fixes that take less than '
                               '15 minutes as quick. Keep file:line references.', [],
             'Checkout accessibility audit: 6 findings, 1 is not a problem.\n\n| # | Severity | Where | Problem | Quick |\n|---|---|---|---|---|\n'
             '| 1 | high | QuantityStepper.tsx:6, :8 | − and + buttons have no accessible name | yes |\n'
             '| 2 | high | PaymentForm.tsx:6, :9, :12 | errors are not linked to inputs | yes |\n'
             '| 3 | medium | confirmation/page.tsx:4 | no h1, focus is not moved | no (needs the redirect change) |\n'
             '| 4 | medium | PaymentForm.tsx | errors are not announced | no (needs an error summary design) |\n'
             '| 5 | medium | AddressFields.tsx:18 | city input has no autocomplete | yes |\n'
             '| 6 | low | cart/page.tsx:9 | decorative alt="" | not a problem |'),
        ]),
    ]
    a11y = {
        'harness': 'claude', 'cwd': STORE, 'branch': 'chore/SHOP-163-checkout-a11y', 'hooks': {'PostToolUse': True},
        'turns': [
            T('Before we ship SHOP-163 (the new checkout), run the checkout accessibility audit workflow over the cart, shipping, payment and confirmation pages. '
              'Then fix whatever is quick.',
              R('There is a workflow script for this in .claude/workflows: one agent per page, then a report agent that merges the findings. '
                'I\'ll launch it with the four pages.', None,
                workflow('checkout-a11y-audit', f'{STORE}/.claude/workflows/checkout-a11y-audit.mjs', {'pages': ['cart', 'shipping', 'payment', 'confirmation']},
                         a11y_phases, 'Audit the four checkout pages for WCAG 2.2 AA problems, one agent per page, then merge the findings into one ranked list.')),
              R(None, 'The audit runs in the background: four page agents in parallel, then one report agent. I\'ll continue when it finishes.')),
            T(NOTICE,
              R('The run finished. The merged report has 6 findings. Three are quick: the stepper button names, the payment error links and the city autocomplete. '
                'I\'ll fix those and list the rest.', None,
                read('src/components/QuantityStepper.tsx', stepper), read('src/app/checkout/payment/PaymentForm.tsx', payment),
                read('src/components/AddressFields.tsx', 'export function AddressFields() {\n  return (\n    <>\n      <label htmlFor="line1">Address</label>\n'
                     '      <input id="line1" autoComplete="address-line1" />\n      <label htmlFor="postal">Postal code</label>\n'
                     '      <input id="postal" autoComplete="postal-code" />\n      <label htmlFor="city">City</label>\n      <input id="city" />\n    </>\n  );\n}\n')),
              R(None, None,
                edit('src/components/QuantityStepper.tsx', '<button type="button" onClick={() => onChange(Math.max(1, value - 1))}>',
                     '<button type="button" aria-label="Decrease quantity" onClick={() => onChange(Math.max(1, value - 1))}>'),
                edit('src/components/QuantityStepper.tsx', '<button type="button" onClick={() => onChange(Math.min(max, value + 1))}>',
                     '<button type="button" aria-label="Increase quantity" onClick={() => onChange(Math.min(max, value + 1))}>'),
                edit('src/components/AddressFields.tsx', '<input id="city" />', '<input id="city" autoComplete="address-level2" />')),
              R(None, None,
                edit('src/app/checkout/payment/PaymentForm.tsx', '<input id="card" name="card" inputMode="numeric" autoComplete="cc-number" />\n'
                     '      {errors.card && <p className="field-error">{errors.card}</p>}',
                     '<input id="card" name="card" inputMode="numeric" autoComplete="cc-number"\n        aria-invalid={!!errors.card} '
                     'aria-describedby={errors.card ? "card-error" : undefined} />\n      {errors.card && <p id="card-error" className="field-error">{errors.card}</p>}'),
                edit('src/app/checkout/payment/PaymentForm.tsx', '<input id="expiry" name="expiry" autoComplete="cc-exp" />\n'
                     '      {errors.expiry && <p className="field-error">{errors.expiry}</p>}',
                     '<input id="expiry" name="expiry" autoComplete="cc-exp"\n        aria-invalid={!!errors.expiry} '
                     'aria-describedby={errors.expiry ? "expiry-error" : undefined} />\n      {errors.expiry && <p id="expiry-error" className="field-error">{errors.expiry}</p>}'),
                edit('src/app/checkout/payment/PaymentForm.tsx', '<input id="cvc" name="cvc" autoComplete="cc-csc" />\n'
                     '      {errors.cvc && <p className="field-error">{errors.cvc}</p>}',
                     '<input id="cvc" name="cvc" autoComplete="cc-csc"\n        aria-invalid={!!errors.cvc} '
                     'aria-describedby={errors.cvc ? "cvc-error" : undefined} />\n      {errors.cvc && <p id="cvc-error" className="field-error">{errors.cvc}</p>}')),
              R(None, None, bash('pnpm vitest run src/components src/app/checkout', vitest(STORE, [
                  ' ✓ src/components/CartBadge.test.tsx (3 tests) 39ms', ' ✓ src/components/ThemeToggle.test.tsx (3 tests) 51ms',
                  ' ✓ src/app/checkout/payment/PaymentForm.test.tsx (5 tests) 63ms'], passed=11, files=(0, 3), secs='1.92'),
                                 desc='Run the component and checkout tests', secs=4.7)),
              R(None, 'The audit (4 page agents, 1 report agent) found 6 items. I fixed the 3 quick ones:\n\n'
                      '- `QuantityStepper`: the − and + buttons now have `aria-label`s.\n- `PaymentForm`: each error has an id, and its input has `aria-describedby` and `aria-invalid`.\n'
                      '- `AddressFields`: the city input has `autoComplete="address-level2"`.\n\nStill open for SHOP-163:\n\n'
                      '| Severity | Where | Problem |\n|---|---|---|\n| medium | `checkout/confirmation/page.tsx` | no h1, and focus does not move after the redirect |\n'
                      '| medium | `PaymentForm` | errors are not announced. This needs an error summary design. |\n\n'
                      'The cart image `alt=""` finding is not a problem: those images are decorative. The component and checkout tests pass (11).')),
        ],
    }

    spec = '''import { expect, test } from "@playwright/test";

test("add to cart updates the badge", async ({ page }) => {
  await page.goto("/products/enamel-mug");
  await page.getByRole("button", { name: "Add to cart" }).click();
  await page.waitForTimeout(500);
  const count = await page.locator("[data-testid=cart-count]").textContent();
  expect(count).toBe("1");
});
'''
    flaky = {
        'harness': 'claude', 'cwd': STORE, 'branch': 'fix/product-e2e-flake',
        'turns': [
            T('e2e/product.spec.ts fails about 1 in 5 runs on CI with a timeout on "add to cart updates the badge". Can you make it stable?',
              R(None, None, read('e2e/product.spec.ts', spec)),
              R('waitForTimeout(500) and then a one-time textContent() read. If the cart API takes longer than 500 ms, the badge still says 0. '
                'Let me confirm by repeating the test.', None,
                bash('pnpm playwright test e2e/product.spec.ts --repeat-each=5 --reporter=line',
                     'Running 5 tests using 3 workers\n[chromium] › e2e/product.spec.ts:3:5 › add to cart updates the badge (repeat 3)\n\n'
                     '  1) [chromium] › e2e/product.spec.ts:3:5 › add to cart updates the badge (repeat 3) ─────────────\n\n'
                     '    Error: expect(received).toBe(expected) // Object.is equality\n\n    Expected: "1"\n    Received: "0"\n\n'
                     '       6 |   await page.waitForTimeout(500);\n       7 |   const count = await page.locator("[data-testid=cart-count]").textContent();\n'
                     '    >  8 |   expect(count).toBe("1");\n         |                 ^\n\n  1 failed\n    [chromium] › e2e/product.spec.ts:3:5 › add to cart updates the badge (repeat 3)\n'
                     '  4 passed (14.2s)', code=1, desc='Repeat the product e2e test 5 times', secs=19.6, timeout=180000)),
              R('Reproduced: 1 of 5 failed with "0". Replace the fixed sleep with a web-first assertion. toHaveText retries until the timeout, '
                'and waiting for the POST /api/cart response makes the intent clear.', None,
                edit('e2e/product.spec.ts', '''  await page.getByRole("button", { name: "Add to cart" }).click();
  await page.waitForTimeout(500);
  const count = await page.locator("[data-testid=cart-count]").textContent();
  expect(count).toBe("1");''', '''  const added = page.waitForResponse((r) => r.url().endsWith("/api/cart") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Add to cart" }).click();
  await added;
  await expect(page.getByTestId("cart-count")).toHaveText("1");''')),
              R(None, None, bash('pnpm playwright test e2e/product.spec.ts --repeat-each=20 --reporter=line',
                                 'Running 20 tests using 3 workers\n  20 passed (41.8s)', desc='Repeat the fixed test 20 times', secs=46.3, timeout=300000)),
              R(None, 'Stable now: 20 of 20 runs pass (before: 1 of 5 failed).\n\nThe test slept 500 ms and then read the badge once. When the cart API was slower, '
                      'it read "0". It now waits for the `POST /api/cart` response and uses `expect(...).toHaveText("1")`, which retries until Playwright\'s timeout. '
                      'There are no fixed sleeps left in `e2e/product.spec.ts`.')),
        ],
    }

    checkout_schema = '''import { z } from "zod";

export const checkoutSchema = z.object({
  email: z.string().email(),
  items: z.array(z.object({ id: z.string(), quantity: z.number().int().positive() })).nonempty(),
  shipping: z.object({
    line1: z.string().min(1),
    postal: z.string().min(3),
    city: z.string().min(1),
  }),
  giftCards: z.record(z.number().nonnegative()).optional(),
});
'''
    product_schema = '''import { z } from "zod";

export const productSchema = z.object({ id: z.string(), slug: z.string(), price: z.number() });

export function parseProduct(input: unknown) {
  const result = productSchema.safeParse(input);
  if (!result.success) {
    throw new Error(result.error.errors.map((e) => e.message).join("; "));
  }
  return result.data;
}
'''
    zod4 = {
        'harness': 'claude', 'cwd': STORE, 'branch': 'chore/upgrade-zod',
        'turns': [
            T('Bump zod to v4 and fix whatever breaks.',
              R(None, None, bash('pnpm add zod@^4.1.0', 'Packages: +1 -1\n+-\nProgress: resolved 812, reused 790, downloaded 1, added 1, done\n\n'
                                 'dependencies:\n- zod 3.24.2\n+ zod 4.1.5\n\nDone in 3.9s', desc='Upgrade zod', secs=5.1)),
              R(None, None, bash('pnpm tsc --noEmit', 'src/server/schemas/checkout.ts(12,14): error TS2554: Expected 2-3 arguments, but got 1.\n'
                                 'src/server/schemas/product.ts(8,35): error TS2339: Property \'errors\' does not exist on type \'ZodError<{ id: string; slug: string; price: number; }>\'.\n'
                                 'src/server/validate.ts(9,40): error TS2339: Property \'errors\' does not exist on type \'ZodError<unknown>\'.\n\nFound 3 errors in 3 files.',
                                 code=2, desc='Type-check the project', secs=11.2)),
              R('Two kinds of break, both documented in the v4 changelog: z.record() needs an explicit key schema, and ZodError.errors is now only .issues.', None,
                read('src/server/schemas/checkout.ts', checkout_schema), read('src/server/schemas/product.ts', product_schema)),
              R(None, None, edit('src/server/schemas/checkout.ts', '  giftCards: z.record(z.number().nonnegative()).optional(),',
                                 '  giftCards: z.record(z.string(), z.number().nonnegative()).optional(),'),
                edit('src/server/schemas/product.ts', '    throw new Error(result.error.errors.map((e) => e.message).join(";"));',
                     '    throw new Error(result.error.issues.map((e) => e.message).join(";"));', fail=True)),
              R('The edit missed: the original joins with "; " (a space after the semicolon).', None,
                edit('src/server/schemas/product.ts', 'result.error.errors.map((e) => e.message).join("; ")', 'result.error.issues.map((e) => e.message).join("; ")'),
                read('src/server/validate.ts', 'import type { ZodType } from "zod";\n\nexport function validate<T>(schema: ZodType<T>, input: unknown): T {\n'
                     '  const parsed = schema.safeParse(input);\n  if (parsed.success) {\n    return parsed.data;\n  }\n'
                     '  const message = parsed.error.errors[0]?.message ?? "Invalid input";\n  throw new Response(message, { status: 400 });\n}\n')),
              R(None, None, edit('src/server/validate.ts', 'parsed.error.errors[0]?.message', 'parsed.error.issues[0]?.message')),
              R(None, None, bash('pnpm tsc --noEmit && pnpm vitest run', vitest(STORE, [' ✓ 9 test files (52 tests)'], passed=52, files=(0, 9), secs='3.05'),
                                 desc='Type-check and run the unit tests', secs=17.4)),
              R(None, 'zod is on 4.1.5. Type-check and all 52 unit tests pass.\n\nThree breaking changes needed edits:\n\n'
                      '| File | v3 | v4 |\n|---|---|---|\n| `schemas/checkout.ts` | `z.record(value)` | `z.record(z.string(), value)` |\n'
                      '| `schemas/product.ts` | `error.errors` | `error.issues` |\n| `validate.ts` | `error.errors[0]` | `error.issues[0]` |\n\n'
                      '`z.string().email()` still works in v4 but is deprecated in favor of `z.email()`. I left it for a separate cleanup.')),
        ],
    }

    search = '''import { sql } from "./db";

export async function searchProducts(query: string, limit = 24) {
  return sql`
    SELECT p.id, p.slug, p.name, v.price, v.image
    FROM products p
    JOIN product_variants v ON v.product_id = p.id
    WHERE p.search_vector @@ plainto_tsquery('english', ${query})
    ORDER BY ts_rank(p.search_vector, plainto_tsquery('english', ${query})) DESC
    LIMIT ${limit}
  `;
}
'''
    dupes = {
        'harness': 'claude', 'cwd': STORE, 'branch': 'fix/SHOP-171-search-dupes', 'recent': 2.4, 'hooks': {'PostToolUse': True},
        'turns': [
            T('SHOP-171: searching for "mug" returns the Enamel Mug twice. I think it happens for products with two variants. Fix it and open a PR.',
              R(None, None, grep('searchProducts', ['src/server/search.ts:3:export async function searchProducts(query: string, limit = 24) {',
                                                    'src/app/search/page.tsx:11:  const results = await searchProducts(q);',
                                                    'src/server/search.test.ts:4:import { searchProducts } from "./search";'], path='src')),
              R(None, None, read('src/server/search.ts', search)),
              R('Confirmed: the JOIN on product_variants gives one row per variant. Search results should be one row per product. The card shows the lowest price '
                'and the first variant image, so DISTINCT ON (p.id) with ORDER BY price works, but then the rank order needs an outer query.', None,
                edit('src/server/search.ts', '''    SELECT p.id, p.slug, p.name, v.price, v.image
    FROM products p
    JOIN product_variants v ON v.product_id = p.id
    WHERE p.search_vector @@ plainto_tsquery('english', ${query})
    ORDER BY ts_rank(p.search_vector, plainto_tsquery('english', ${query})) DESC
    LIMIT ${limit}''', '''    SELECT * FROM (
      SELECT DISTINCT ON (p.id) p.id, p.slug, p.name, v.price, v.image,
        ts_rank(p.search_vector, plainto_tsquery('english', ${query})) AS rank
      FROM products p
      JOIN product_variants v ON v.product_id = p.id
      WHERE p.search_vector @@ plainto_tsquery('english', ${query})
      ORDER BY p.id, v.price ASC
    ) AS one_per_product
    ORDER BY rank DESC
    LIMIT ${limit}''')),
              R(None, None, read('src/server/search.test.ts', 'import { beforeAll, describe, expect, it } from "vitest";\nimport { seedCatalog } from "../../test/seed";\n'
                                 'import { searchProducts } from "./search";\n\ndescribe("searchProducts", () => {\n  beforeAll(seedCatalog);\n\n'
                                 '  it("finds products by name", async () => {\n    const rows = await searchProducts("tote");\n'
                                 '    expect(rows.map((r) => r.slug)).toEqual(["canvas-tote"]);\n  });\n});\n')),
              R(None, None, edit('src/server/search.test.ts', '    expect(rows.map((r) => r.slug)).toEqual(["canvas-tote"]);\n  });\n',
                                 '    expect(rows.map((r) => r.slug)).toEqual(["canvas-tote"]);\n  });\n\n'
                                 '  it("returns a product with two variants once, at its lowest price (SHOP-171)", async () => {\n'
                                 '    const rows = await searchProducts("mug");\n    expect(rows.filter((r) => r.slug === "enamel-mug")).toHaveLength(1);\n'
                                 '    expect(rows.find((r) => r.slug === "enamel-mug")?.price).toBe(10.7);\n  });\n')),
              R(None, None, bash('pnpm vitest run src/server/search.test.ts', vitest(STORE, [' ✓ src/server/search.test.ts (7 tests) 184ms'], passed=7, files=(0, 1), secs='1.48'),
                                 desc='Run the search tests', secs=4.2)),
              R(None, None, bash('git checkout -b fix/SHOP-171-search-dupes 2>/dev/null; git add -A && git commit -m "Return one search result per product (SHOP-171)" '
                                 '&& git push -u origin fix/SHOP-171-search-dupes',
                                 '[fix/SHOP-171-search-dupes 41ad7c3] Return one search result per product (SHOP-171)\n 2 files changed, 17 insertions(+), 6 deletions(-)\n'
                                 + o('To github.com:@ORG@/storefront.git\n * [new branch]      fix/SHOP-171-search-dupes -> fix/SHOP-171-search-dupes'),
                                 desc='Commit and push the fix', secs=2.4)),
              R(None, None, bash('gh pr create --title "Return one search result per product (SHOP-171)" --body "Search joined product_variants, so a product with two '
                                 'variants came back twice. The query now keeps one row per product (its cheapest variant) and still orders by rank. '
                                 'Adds a regression test for the Enamel Mug."', o('https://github.com/@ORG@/storefront/pull/131'), desc='Open the pull request', secs=3.1)),
              R(None, o('Fixed and opened https://github.com/@ORG@/storefront/pull/131.\n\nCause: `searchProducts` joined `product_variants`, so the Enamel Mug '
                        '(2 variants) came back as 2 rows. The query now uses `DISTINCT ON (p.id)` to keep the cheapest variant, then orders the outer query by rank, '
                        'so relevance order does not change. A new test checks that the mug appears once at $10.70. The search tests pass (7).'))),
        ],
    }

    machine = '''import { assign, setup } from "xstate";

export const checkoutMachine = setup({
  types: {} as { context: CheckoutContext; events: CheckoutEvent },
  guards: { hasItems: ({ context }) => context.items.length > 0, paid: ({ event }) => event.type === "PAYMENT_OK" },
}).createMachine({
  id: "checkout",
  initial: "cart",
  states: {
    cart: { on: { CONTINUE: { target: "shipping", guard: "hasItems" } } },
    shipping: { on: { CONTINUE: "payment", BACK: "cart", SET_ADDRESS: { actions: assign({ address: ({ event }) => event.address }) } } },
    payment: {
      on: { BACK: "shipping", SUBMIT: "processing" },
    },
    processing: {
      invoke: { src: "chargeCard", onDone: "confirmation", onError: { target: "payment", actions: "storeError" } },
    },
    confirmation: { type: "final" },
  },
});
'''
    explain = {
        'harness': 'claude', 'cwd': STORE, 'branch': 'main', 'model': SONNET,
        'turns': [
            T('How does the checkout state machine work? I need to add a "gift wrap" step and I want to know where it would go.',
              R(None, None, globf('src/app/checkout/**/*.ts*', ['src/app/checkout/machine.ts', 'src/app/checkout/CheckoutProvider.tsx', 'src/app/checkout/page.tsx',
                                                               'src/app/checkout/shipping/page.tsx', 'src/app/checkout/payment/PaymentForm.tsx',
                                                               'src/app/checkout/payment/page.tsx', 'src/app/checkout/confirmation/page.tsx'])),
              R(None, None, read('src/app/checkout/machine.ts', machine), grep('send\\(\\{ type:', [
                  'src/app/checkout/page.tsx:18:        onClick={() => send({ type: "CONTINUE" })}',
                  'src/app/checkout/shipping/page.tsx:27:  const onBack = () => send({ type: "BACK" });',
                  'src/app/checkout/shipping/page.tsx:31:    send({ type: "SET_ADDRESS", address });',
                  'src/app/checkout/payment/page.tsx:22:  const submit = () => send({ type: "SUBMIT" });'], path='src/app/checkout')),
              R(None, 'The checkout is one XState v5 machine in `src/app/checkout/machine.ts`. `CheckoutProvider.tsx` runs it, and each page sends events to it.\n\n'
                      '```\ncart --CONTINUE (guard: hasItems)--> shipping --CONTINUE--> payment --SUBMIT--> processing --done--> confirmation\n'
                      '  ^                                  |  ^                       |                     |\n'
                      '  +-------------- BACK --------------+  +---------- BACK --------+                     +--error--> payment (storeError)\n```\n\n'
                      '- **cart**: leaves only when the `hasItems` guard passes.\n- **shipping**: `SET_ADDRESS` saves the address in context. `CONTINUE` goes to payment.\n'
                      '- **payment**: `SUBMIT` goes to `processing`, which invokes `chargeCard`. An error comes back to `payment` with the message in context.\n'
                      '- **confirmation** is final.\n\n**Gift wrap** fits best between `shipping` and `payment`: it changes the total, so it must come before the charge, '
                      'and it does not depend on the card. You would:\n\n1. Add a `giftWrap` state with `CONTINUE: "payment"` and `BACK: "shipping"`, and change '
                      'shipping\'s `CONTINUE` to target it.\n2. Add `giftWrap?: { message: string }` to `CheckoutContext` and a `SET_GIFT_WRAP` event with an `assign`.\n'
                      '3. Add `src/app/checkout/gift-wrap/page.tsx`. The routes follow the state through `CheckoutProvider`, which maps the state value to a path.\n\n'
                      'If gift wrap is optional, a `skip` guard on shipping\'s `CONTINUE` can go straight to `payment` when the cart has no giftable items.')),
        ],
    }

    lint_out = (f'\n{STORE}/src/components/ProductGallery.tsx\n  21:9  warning  Using `<img>` could result in slower LCP. Use `<Image />` from `next/image`  @next/next/no-img-element\n'
                '  34:6  warning  React Hook useEffect has a missing dependency: \'images.length\'. Either include it or remove the dependency array  react-hooks/exhaustive-deps\n\n'
                f'{STORE}/src/components/SearchBox.tsx\n  12:7  warning  \'debounceMs\' is assigned a value but never used  @typescript-eslint/no-unused-vars\n\n'
                '✖ 3 problems (0 errors, 3 warnings)\n\nESLint found too many warnings (maximum: 0).')
    codex_lint = {
        'harness': 'codex', 'cwd': STORE, 'repo': 'storefront', 'branch': 'chore/lint-warnings',
        'turns': [
            T('Run eslint on src/components and fix the warnings. Don\'t change behavior.',
              R('**Checking current lint warnings**\n\nI\'ll run ESLint on src/components with zero warnings allowed to see the list.', None,
                sh('pnpm eslint src/components --max-warnings=0', lint_out, code=1, secs=5.2)),
              R('**Reading the two files**\n\nThree warnings in two files. I need the gallery effect and the unused variable in SearchBox.', None,
                sh('sed -n 15,40p src/components/ProductGallery.tsx && sed -n 1,20p src/components/SearchBox.tsx',
                   '  return (\n    <div className="gallery">\n      {images.map((src, i) => (\n        <button key={src} onClick={() => setIndex(i)}>\n'
                   '          <img src={src} alt="" width={96} height={96} />\n        </button>\n      ))}\n    </div>\n  );\n\n'
                   '  useEffect(() => {\n    const id = setInterval(() => setIndex((i) => (i + 1) % images.length), 5000);\n    return () => clearInterval(id);\n  }, []);\n'
                   '"use client";\n\nimport { useState } from "react";\nimport { useDebouncedCallback } from "@/lib/use-debounced";\n\n'
                   'export function SearchBox() {\n  const [q, setQ] = useState("");\n  const debounceMs = 250;\n  const search = useDebouncedCallback(go, 250);\n')),
              R('**Fixing without behavior changes**\n\nThe effect should restart when the image count changes; adding images.length is correct. '
                'debounceMs was meant to be passed to the hook. Thumbnails are 96 px and decorative, so next/image is fine with fixed width and height.', None,
                patch('src/components/ProductGallery.tsx', '@@\n-import { useEffect, useState } from "react";\n+import Image from "next/image";\n'
                      '+import { useEffect, useState } from "react";\n@@\n-          <img src={src} alt="" width={96} height={96} />\n'
                      '+          <Image src={src} alt="" width={96} height={96} />\n@@\n-  }, []);\n+  }, [images.length]);')),
              R(None, None, patch('src/components/SearchBox.tsx', '@@\n-  const search = useDebouncedCallback(go, 250);\n+  const search = useDebouncedCallback(go, debounceMs);')),
              R(None, None, sh('pnpm eslint src/components --max-warnings=0 && pnpm vitest run src/components', '\n' + vitest(STORE, [' ✓ 2 test files (6 tests)'], passed=6, files=(0, 2), secs='1.02'),
                               secs=9.6)),
              R(None, 'ESLint is clean for `src/components` (it had 3 warnings), and the component tests pass.\n\n'
                      '- `ProductGallery.tsx`: `<img>` became `next/image` with the same 96×96 size, and the autoplay effect now depends on `images.length`.\n'
                      '- `SearchBox.tsx`: the unused `debounceMs` now feeds `useDebouncedCallback`. The value is still 250 ms, so the behavior is the same.')),
        ],
    }

    codex_tests = {
        'harness': 'codex', 'cwd': STORE, 'repo': 'storefront', 'branch': 'test/format-price',
        'turns': [
            T('Add unit tests for formatPrice: other currencies, negative amounts and zero.',
              R('**Reading formatPrice**', None, sh('cat src/lib/money.ts && sed -n 1,40p src/lib/money.test.ts', money.replace('Math.floor', 'Math.round') + '\n' + money_test_after)),
              R('**Adding the cases**\n\nformatPrice wraps Intl.NumberFormat with the en-US locale. I\'ll add EUR, JPY, a negative amount and zero.', None,
                patch('src/lib/money.test.ts', '@@\n   it("formats US dollars", () => {\n     expect(formatPrice(15.4)).toBe("$15.40");\n   });\n'
                      '+\n+  it("formats other currencies in the en-US locale", () => {\n+    expect(formatPrice(12.5, "EUR")).toBe("12,50 €");\n'
                      '+    expect(formatPrice(1200, "JPY")).toBe("¥1,200");\n+  });\n+\n+  it("formats negative amounts and zero", () => {\n'
                      '+    expect(formatPrice(-5)).toBe("-$5.00");\n+    expect(formatPrice(0)).toBe("$0.00");\n+  });')),
              R(None, None, sh('pnpm vitest run src/lib/money.test.ts', vitest(STORE, [' ❯ src/lib/money.test.ts (6 tests | 1 failed) 11ms',
                                                                                     '   × formatPrice > formats other currencies in the en-US locale 4ms',
                                                                                     "     → expected '€12.50' to be '12,50 €' // Object.is equality"],
                                                                      failed=1, passed=5, files=(1, 0), secs='0.66'), code=1, secs=2.9)),
              R('**Fixing the expectation**\n\nThe locale is en-US, so euros format as €12.50. My expectation used the German format.', None,
                patch('src/lib/money.test.ts', '@@\n-    expect(formatPrice(12.5, "EUR")).toBe("12,50 €");\n+    expect(formatPrice(12.5, "EUR")).toBe("€12.50");')),
              R(None, None, sh('pnpm vitest run src/lib/money.test.ts', vitest(STORE, [' ✓ src/lib/money.test.ts (6 tests) 6ms'], passed=6, files=(0, 1), secs='0.61'), secs=2.7)),
              R(None, 'Added 2 tests to `src/lib/money.test.ts` (6 tests now, all pass):\n\n- EUR and JPY in the en-US locale: `€12.50`, `¥1,200` (no decimals for yen).\n'
                      '- `-5` gives `-$5.00` and `0` gives `$0.00`.\n\nMy first EUR expectation used the German format, and the test caught it.')),
        ],
    }
    return {'cart_rounding': cart_rounding, 'dark_mode': dark_mode, 'review_fixes': review_fixes, 'a11y': a11y, 'flaky': flaky, 'zod4': zod4,
            'dupes': dupes, 'explain': explain, 'codex_lint': codex_lint, 'codex_tests': codex_tests}


def pytest_out(root, lines, summary, failures='', short=''):
    text = (f'============================= test session starts ==============================\nplatform linux -- Python 3.12.7, pytest-8.3.4, pluggy-1.5.0\n'
            f'rootdir: {root}\nconfigfile: pyproject.toml\nplugins: respx-0.22.0\ncollected {summary[1]} items\n\n' + '\n'.join(lines) + '\n')
    if failures:
        text += '\n=================================== FAILURES ===================================\n' + failures + '\n'
    if short:
        text += '=========================== short test summary info ============================\n' + short + '\n'
    return text + summary[0]


def weather_stories(org):
    o = lambda text: text.replace('@ORG@', org)
    cli = '''import json

import click

from weather.api import fetch_current
from weather.format import render_current


@click.command()
@click.argument("city")
@click.option("--json", "as_json", is_flag=True, help="Print the raw JSON response.")
def main(city: str, as_json: bool) -> None:
    """Show the current weather for CITY."""
    data = fetch_current(city)
    if as_json:
        click.echo(json.dumps(data, indent=2))
        return
    click.echo(render_current(data))
'''
    api = '''import os

import httpx

BASE_URL = "https://api.weatherdata.example/2.5"


def fetch_current(city: str) -> dict:
    response = httpx.get(
        f"{BASE_URL}/weather",
        params={"q": city, "appid": os.environ["WEATHER_API_KEY"], "units": "metric"},
        timeout=10,
    )
    return response.json()
'''
    fmt = '''def render_current(data: dict) -> str:
    temp = data["main"]["temp"]
    feels = data["main"]["feels_like"]
    wind = data["wind"]["speed"] * 3.6
    desc = data["weather"][0]["description"]
    return f"{data['name']}: {temp:.0f}°C (feels like {feels:.0f}°C), {desc}, wind {wind:.0f} km/h"
'''
    test_fmt = '''from weather.format import render_current

SAMPLE = {
    "name": "Lisbon",
    "main": {"temp": 18.6, "feels_like": 18.1},
    "wind": {"speed": 4.2},
    "weather": [{"description": "scattered clouds"}],
}


def test_render_current_metric():
    assert render_current(SAMPLE) == "Lisbon: 19°C (feels like 18°C), scattered clouds, wind 15 km/h"
'''
    units = {
        'harness': 'claude', 'cwd': WX, 'branch': 'feat/WX-117-units-flag',
        'turns': [
            T('WX-117: add a --units option (metric or imperial, default metric). Imperial shows temperatures in °F and wind in mph.',
              R(None, None, read('weather/cli.py', cli), read('weather/api.py', api), read('weather/format.py', fmt)),
              R('The API already takes a units parameter: metric returns °C and m/s, imperial returns °F and mph. So pass the option through to the API, '
                'and let the formatter pick the labels and the wind factor (3.6 for m/s to km/h, 1.0 for mph).', None,
                edit('weather/api.py', 'def fetch_current(city: str) -> dict:', 'def fetch_current(city: str, units: str = "metric") -> dict:'),
                edit('weather/api.py', '"units": "metric"}', '"units": units}')),
              R(None, None, edit('weather/format.py', '''def render_current(data: dict) -> str:
    temp = data["main"]["temp"]
    feels = data["main"]["feels_like"]
    wind = data["wind"]["speed"] * 3.6
    desc = data["weather"][0]["description"]
    return f"{data['name']}: {temp:.0f}°C (feels like {feels:.0f}°C), {desc}, wind {wind:.0f} km/h"''', '''UNITS = {"metric": ("°C", "km/h", 3.6), "imperial": ("°F", "mph", 1.0)}


def render_current(data: dict, units: str) -> str:
    temp_unit, wind_unit, wind_factor = UNITS[units]
    temp = data["main"]["temp"]
    feels = data["main"]["feels_like"]
    wind = data["wind"]["speed"] * wind_factor
    desc = data["weather"][0]["description"]
    return f"{data['name']}: {temp:.0f}{temp_unit} (feels like {feels:.0f}{temp_unit}), {desc}, wind {wind:.0f} {wind_unit}"''')),
              R(None, None, edit('weather/cli.py', '@click.option("--json", "as_json", is_flag=True, help="Print the raw JSON response.")\ndef main(city: str, as_json: bool) -> None:',
                                 '@click.option("--json", "as_json", is_flag=True, help="Print the raw JSON response.")\n'
                                 '@click.option("--units", type=click.Choice(["metric", "imperial"]), default="metric", show_default=True)\n'
                                 'def main(city: str, as_json: bool, units: str) -> None:'),
                edit('weather/cli.py', '    data = fetch_current(city)', '    data = fetch_current(city, units)'),
                edit('weather/cli.py', '    click.echo(render_current(data))', '    click.echo(render_current(data, units))')),
              R(None, None, bash('uv run pytest -q', pytest_out(WX, ['tests/test_api.py ......                                                 [ 26%]',
                                                                      'tests/test_cli.py ..F.                                                   [ 43%]',
                                                                      'tests/test_format.py F............                                       [100%]'],
                                                                ('========================= 2 failed, 21 passed in 0.84s =========================', 23),
                                                                failures='__________________________ test_render_current_metric __________________________\n\n'
                                                                         '    def test_render_current_metric():\n>       assert render_current(SAMPLE) == "Lisbon: 19°C (feels like 18°C), scattered clouds, wind 15 km/h"\n'
                                                                         "E       TypeError: render_current() missing 1 required positional argument: 'units'\n\ntests/test_format.py:12: TypeError",
                                                                short="FAILED tests/test_cli.py::test_json_flag_skips_format - TypeError: render_current() missing 1 required positional argument: 'units'\n"
                                                                      "FAILED tests/test_format.py::test_render_current_metric - TypeError: render_current() missing 1 required positional argument: 'units'"),
                                 code=1, desc='Run the test suite', secs=2.1)),
              R('Two callers still use the old signature. Metric was the only behavior before, so a default of "metric" keeps them right and matches the CLI default.', None,
                edit('weather/format.py', 'def render_current(data: dict, units: str) -> str:', 'def render_current(data: dict, units: str = "metric") -> str:'),
                read('tests/test_format.py', test_fmt)),
              R(None, None, edit('tests/test_format.py', 'scattered clouds, wind 15 km/h"\n',
                                 'scattered clouds, wind 15 km/h"\n\n\ndef test_render_current_imperial():\n'
                                 '    data = {**SAMPLE, "main": {"temp": 65.5, "feels_like": 64.9}, "wind": {"speed": 9.4}}\n'
                                 '    assert render_current(data, "imperial") == "Lisbon: 66°F (feels like 65°F), scattered clouds, wind 9 mph"\n')),
              R(None, None, bash('uv run pytest -q', pytest_out(WX, ['tests/test_api.py ......                                                 [ 25%]',
                                                                      'tests/test_cli.py ....                                                   [ 41%]',
                                                                      'tests/test_format.py ..............                                      [100%]'],
                                                                ('============================== 24 passed in 0.79s ==============================', 24)),
                                 desc='Run the test suite', secs=1.9),
                bash('uv run weather Lisbon --units imperial', 'Lisbon: 66°F (feels like 65°F), scattered clouds, wind 9 mph', desc='Try the new option', secs=0.9)),
              R(None, 'WX-117 done: `weather CITY --units imperial` now asks the API for imperial units and shows °F and mph. Metric stays the default.\n\n'
                      '- `api.fetch_current(city, units)` passes the units to the API.\n- `format.render_current(data, units="metric")` picks the labels and the wind factor.\n'
                      '- New test for imperial output. All 24 tests pass.')),
            T('Also mention the units in the --help output and open a PR.',
              R(None, None, edit('weather/cli.py', 'default="metric", show_default=True)',
                                 'default="metric", show_default=True,\n              help="Units: metric (°C, km/h) or imperial (°F, mph).")')),
              R(None, None, bash('uv run weather --help', 'Usage: weather [OPTIONS] CITY\n\n  Show the current weather for CITY.\n\nOptions:\n'
                                 '  --json                     Print the raw JSON response.\n  --units [metric|imperial]  Units: metric (°C, km/h) or imperial (°F, mph).\n'
                                 '                             [default: metric]\n  --help                     Show this message and exit.', desc='Show the help text')),
              R(None, None, bash('git add -A && git commit -m "Add --units metric|imperial (WX-117)" && git push -u origin feat/WX-117-units-flag',
                                 '[feat/WX-117-units-flag 2d91b6e] Add --units metric|imperial (WX-117)\n 4 files changed, 22 insertions(+), 8 deletions(-)\n'
                                 + o('To github.com:@ORG@/weather-cli.git\n * [new branch]      feat/WX-117-units-flag -> feat/WX-117-units-flag'), desc='Commit and push', secs=2.3)),
              R(None, None, bash('gh pr create --fill --title "Add --units metric|imperial (WX-117)"', o('https://github.com/@ORG@/weather-cli/pull/42'), desc='Open the pull request', secs=2.8)),
              R(None, o('The help text now explains both unit systems, and the PR is open: https://github.com/@ORG@/weather-cli/pull/42 (WX-117).')), gap=6),
        ],
    }

    api_after = api.replace('def fetch_current(city: str) -> dict:', 'def fetch_current(city: str, units: str = "metric") -> dict:').replace('"units": "metric"}', '"units": units}')
    trace = ('Traceback (most recent call last):\n  File "/home/alex/projects/weather-cli/.venv/bin/weather", line 10, in <module>\n    sys.exit(main())\n'
             '  ...\n  File "/home/alex/projects/weather-cli/weather/cli.py", line 20, in main\n    click.echo(render_current(data, units))\n'
             '  File "/home/alex/projects/weather-cli/weather/format.py", line 6, in render_current\n    temp = data["main"]["temp"]\nKeyError: \'main\'')
    not_found = {
        'harness': 'claude', 'cwd': WX, 'branch': 'fix/city-not-found', 'hooks': {'Stop': 'ok'},
        'turns': [
            T('`weather Atlantis` crashes with a KeyError instead of saying the city doesn\'t exist. Can you make it print a proper error?',
              R(None, None, bash('uv run weather Atlantis', trace, code=1, desc='Reproduce the crash', secs=1.1),
                bash('uv run weather Atlantis --json', '{\n  "cod": "404",\n  "message": "city not found"\n}', desc='See the raw API response', secs=0.9)),
              R('The API answers 404 with {"cod": "404", "message": "city not found"}, and fetch_current never checks the status. '
                'The formatter then reads data["main"]. The check belongs in the API layer, and the CLI turns it into a click error (exit code 1, no trace).', None,
                read('weather/api.py', api_after)),
              R(None, None, edit('weather/api.py', 'BASE_URL = "https://api.weatherdata.example/2.5"\n',
                                 'BASE_URL = "https://api.weatherdata.example/2.5"\n\n\nclass CityNotFound(Exception):\n    """The API has no city with this name."""\n'),
                edit('weather/api.py', '        timeout=10,\n    )\n    return response.json()',
                     '        timeout=10,\n    )\n    if response.status_code == 404:\n        raise CityNotFound(city)\n    response.raise_for_status()\n    return response.json()')),
              R(None, None, edit('weather/cli.py', 'from weather.api import fetch_current', 'from weather.api import CityNotFound, fetch_current'),
                edit('weather/cli.py', '    data = fetch_current(city, units)', '    try:\n        data = fetch_current(city, units)\n    except CityNotFound:\n'
                                                                              '        raise click.ClickException(f"No city named {city!r} was found.")')),
              R(None, None, read('tests/test_api.py', 'import httpx\nimport respx\n\nfrom weather.api import BASE_URL, fetch_current\n\n\n@respx.mock\n'
                                 'def test_fetch_current_sends_units(monkeypatch):\n    monkeypatch.setenv("WEATHER_API_KEY", "test-key")\n'
                                 '    route = respx.get(f"{BASE_URL}/weather").mock(return_value=httpx.Response(200, json={"name": "Oslo"}))\n'
                                 '    fetch_current("Oslo", "imperial")\n    assert route.calls.last.request.url.params["units"] == "imperial"\n')),
              R(None, None, edit('tests/test_api.py', 'from weather.api import BASE_URL, fetch_current', 'import pytest\n\nfrom weather.api import BASE_URL, CityNotFound, fetch_current'),
                edit('tests/test_api.py', '    assert route.calls.last.request.url.params["units"] == "imperial"\n',
                     '    assert route.calls.last.request.url.params["units"] == "imperial"\n\n\n@respx.mock\ndef test_unknown_city_raises(monkeypatch):\n'
                     '    monkeypatch.setenv("WEATHER_API_KEY", "test-key")\n'
                     '    respx.get(f"{BASE_URL}/weather").mock(return_value=httpx.Response(404, json={"cod": "404", "message": "city not found"}))\n'
                     '    with pytest.raises(CityNotFound):\n        fetch_current("Atlantis")\n')),
              R(None, None, bash('uv run pytest -q', pytest_out(WX, ['tests/test_api.py .......                                                [ 28%]',
                                                                      'tests/test_cli.py ....                                                   [ 44%]',
                                                                      'tests/test_format.py ..............                                      [100%]'],
                                                                ('============================== 25 passed in 0.81s ==============================', 25)), desc='Run the tests', secs=1.8),
                bash('uv run weather Atlantis', "Error: No city named 'Atlantis' was found.", code=1, desc='Check the new error message', secs=0.9)),
              R(None, '`weather Atlantis` now prints `Error: No city named \'Atlantis\' was found.` and exits with code 1, with no traceback.\n\n'
                      '- `api.py`: a 404 raises the new `CityNotFound`. Other HTTP errors now raise through `raise_for_status()` instead of failing later in the formatter.\n'
                      '- `cli.py`: turns `CityNotFound` into a `click.ClickException`.\n- New test `test_unknown_city_raises`. All 25 tests pass.')),
        ],
    }

    changelog_report = ('## 1.4.0\n\n### Added\n\n- `--units metric|imperial` option (WX-117).\n- Responses are cached on disk for 10 minutes in the XDG cache folder (WX-121).\n\n'
                        '### Fixed\n\n- An unknown city prints a clear error instead of a traceback.\n\n### Changed\n\n- httpx 0.28.1.')
    release = {
        'harness': 'claude', 'cwd': WX, 'branch': 'main', 'weekend': True,
        'turns': [
            T('Cut the 1.4.0 release: changelog from the commits since v1.3.2, bump the version, build, and tag. Don\'t publish to PyPI yet.',
              R('The changelog is a summary job, so an agent can draft it from git log while I read the version files.', None,
                agent('general-purpose', 'Draft the 1.4.0 changelog',
                      'Write the CHANGELOG.md entry for weather-cli 1.4.0 from the commits since the tag v1.3.2. Group them as Added, Changed and Fixed. '
                      'Keep only user-facing changes and keep ticket IDs. Answer with the Markdown only.',
                      [R(None, None, bash('git log v1.3.2..HEAD --oneline --no-merges', '9c1d2e7 Cache API responses on disk for 10 minutes (WX-121)\n'
                                          '5a07f3b Isolate the cache folder in tests\n4be8a10 Show a clear error when the city does not exist\n'
                                          '7f3a5c2 Mention units in --help\n2d91b6e Add --units metric|imperial (WX-117)\n1c6e9d0 Add type hints to weather/units.py\n'
                                          'e05c4a8 Bump httpx to 0.28.1', desc='List the commits since v1.3.2'))],
                      changelog_report),
                read('CHANGELOG.md', '# Changelog\n\n## 1.3.2\n\n### Fixed\n\n- `--json` prints valid JSON when the description has quotes.\n'),
                read('pyproject.toml', '[project]\nname = "weather-cli"\nversion = "1.3.2"\ndescription = "Current weather in your terminal"\n'
                     'requires-python = ">=3.9"\ndependencies = ["click>=8.1", "httpx>=0.28"]\n\n[project.scripts]\nweather = "weather.cli:main"\n')),
              R(None, None, edit('CHANGELOG.md', '# Changelog\n\n', '# Changelog\n\n' + changelog_report + '\n\n'),
                edit('pyproject.toml', 'version = "1.3.2"', 'version = "1.4.0"')),
              R(None, None, bash('uv run pytest -q && uv build', '27 passed in 0.88s\nBuilding source distribution...\nBuilding wheel from source distribution...\n'
                                 'Successfully built dist/weather_cli-1.4.0.tar.gz\nSuccessfully built dist/weather_cli-1.4.0-py3-none-any.whl',
                                 desc='Test and build the release', secs=6.4)),
              R(None, None, bash('git commit -am "Release 1.4.0" && git tag -a v1.4.0 -m "weather-cli 1.4.0" && git push --follow-tags',
                                 '[main 0b7d4f1] Release 1.4.0\n 2 files changed, 15 insertions(+), 1 deletion(-)\n'
                                 + o('To github.com:@ORG@/weather-cli.git\n   9c1d2e7..0b7d4f1  main -> main\n * [new tag]         v1.4.0 -> v1.4.0'),
                                 desc='Commit, tag and push the release', secs=2.7)),
              R(None, 'Release 1.4.0 is tagged and pushed (`v1.4.0`, commit `0b7d4f1`). Nothing went to PyPI.\n\n'
                      '- CHANGELOG.md has the 1.4.0 entry: `--units` (WX-117), the 10-minute disk cache (WX-121), the unknown-city error, and httpx 0.28.1.\n'
                      '- `dist/` has the sdist and the wheel. When you are ready: `uv publish dist/weather_cli-1.4.0*`.')),
        ],
    }

    cache_src = '''import hashlib
import json
import os
import time
from pathlib import Path

MAX_AGE_SECONDS = 600


def cache_dir() -> Path:
    base = os.environ.get("XDG_CACHE_HOME") or str(Path.home() / ".cache")
    return Path(base) / "weather-cli"


def _path(key: str) -> Path:
    return cache_dir() / (hashlib.sha256(key.encode()).hexdigest()[:16] + ".json")


def load(key: str, max_age: float = MAX_AGE_SECONDS) -> dict | None:
    path = _path(key)
    try:
        if time.time() - path.stat().st_mtime > max_age:
            return None
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return None


def save(key: str, data: dict) -> None:
    path = _path(key)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data))
'''
    py39 = {
        'harness': 'claude', 'cwd': WX, 'branch': 'fix/py39-annotations',
        'turns': [
            T('CI fails on the Python 3.9 job: "TypeError: unsupported operand type(s) for |: \'type\' and \'NoneType\'". We still support 3.9 until March.',
              R(None, None, bash('uv run --python 3.9 pytest -q', 'ImportError while loading conftest \'/home/alex/projects/weather-cli/tests/conftest.py\'.\n'
                                 'tests/conftest.py:3: in <module>\n    from weather.api import fetch_current\nweather/api.py:5: in <module>\n    from weather import cache\n'
                                 'weather/cache.py:19: in <module>\n    def load(key: str, max_age: float = MAX_AGE_SECONDS) -> dict | None:\n'
                                 "E   TypeError: unsupported operand type(s) for |: 'type' and 'NoneType'", code=4, desc='Run the tests on Python 3.9', secs=3.6)),
              R('PEP 604 unions in annotations are evaluated when the function is defined, and 3.9 cannot evaluate dict | None. '
                'from __future__ import annotations makes annotations lazy strings, which fixes every annotation in a module at once. Let me find all of them.', None,
                grep('\\| None', ['weather/cache.py:19:def load(key: str, max_age: float = MAX_AGE_SECONDS) -> dict | None:'], path='weather')),
              R('Only one annotation, but the future import is the safer fix: the next contributor can write X | None in this module without breaking 3.9.', None,
                read('weather/cache.py', cache_src)),
              R(None, None, edit('weather/cache.py', 'import hashlib\n', 'from __future__ import annotations\n\nimport hashlib\n')),
              R(None, None, bash('uv run --python 3.9 pytest -q && uv run --python 3.12 pytest -q', '27 passed in 1.02s\n27 passed in 0.86s',
                                 desc='Run the tests on Python 3.9 and 3.12', secs=8.2)),
              R(None, 'Fixed: `weather/cache.py` was the only module with an `X | None` annotation (`load() -> dict | None`, added with the WX-121 cache). '
                      'It now starts with `from __future__ import annotations`, so Python 3.9 keeps annotations as strings and never evaluates the `|`.\n\n'
                      'All 27 tests pass on 3.9 and 3.12. To catch this earlier, you could set `target-version = "py39"` in the ruff config: rule UP007 then stops '
                      'suggesting `X | None` for 3.9 code.')),
        ],
    }

    units_src = '''def c_to_f(value):
    return value * 9 / 5 + 32


def ms_to_kmh(value):
    return value * 3.6


def format_temp(value, unit="C"):
    return f"{round(value)}°{unit}"
'''
    codex_mypy = {
        'harness': 'codex', 'cwd': WX, 'repo': 'weather-cli', 'branch': 'chore/units-types',
        'turns': [
            T('Add type hints to weather/units.py and make mypy pass in strict mode for that file.',
              R('**Running mypy strict**', None, sh('uv run mypy --strict weather/units.py', 'weather/units.py:1: error: Function is missing a type annotation  [no-untyped-def]\n'
                                                     'weather/units.py:5: error: Function is missing a type annotation  [no-untyped-def]\n'
                                                     'weather/units.py:9: error: Function is missing a type annotation  [no-untyped-def]\n'
                                                     'Found 3 errors in 1 file (checked 1 source file)', code=1, secs=3.9)),
              R('**Reading the module**', None, sh('cat weather/units.py', units_src)),
              R('**Annotating**\n\nAll three take numbers. Callers pass floats from the API JSON; int works too through float. The unit is a one-letter label.', None,
                patch('weather/units.py', '@@\n-def c_to_f(value):\n+def c_to_f(value: float) -> float:\n@@\n-def ms_to_kmh(value):\n+def ms_to_kmh(value: float) -> float:\n'
                      '@@\n-def format_temp(value, unit="C"):\n+def format_temp(value: float, unit: str = "C") -> str:')),
              R(None, None, sh('uv run mypy --strict weather/units.py && uv run pytest -q tests/test_units.py', 'Success: no issues found in 1 source file\n6 passed in 0.05s', secs=4.4)),
              R(None, '`weather/units.py` passes `mypy --strict` now (it had 3 errors). The three functions take `float` and return `float` or `str`, '
                      'and `unit` is `str = "C"`. Behavior is unchanged, and the 6 unit tests pass.')),
        ],
    }

    codex_cache = {
        'harness': 'codex', 'cwd': WX, 'repo': 'weather-cli', 'branch': 'feat/WX-121-cache',
        'turns': [
            T('WX-121: cache API responses on disk for 10 minutes so repeated calls don\'t hit the rate limit. Put the cache in the XDG cache dir.',
              R('**Finding the fetch path**', None, sh('rg -n "def fetch_current" -A 14 weather/api.py', '16:def fetch_current(city: str, units: str = "metric") -> dict:\n'
                                                       '17-    response = httpx.get(\n18-        f"{BASE_URL}/weather",\n'
                                                       '19-        params={"q": city, "appid": os.environ["WEATHER_API_KEY"], "units": units},\n20-        timeout=10,\n21-    )\n'
                                                       '22-    if response.status_code == 404:\n23-        raise CityNotFound(city)\n24-    response.raise_for_status()\n25-    return response.json()')),
              R('**Adding a small file cache**\n\nOne JSON file per (city, units) key under $XDG_CACHE_HOME/weather-cli, fresh for 600 seconds by file mtime. '
                'No new dependency.', None, patch('weather/cache.py', cache_src, add=True)),
              R(None, None, patch('weather/api.py', '@@\n import httpx\n+\n+from weather import cache\n@@\n def fetch_current(city: str, units: str = "metric") -> dict:\n'
                                  '+    key = f"current:{city.lower()}:{units}"\n+    hit = cache.load(key)\n+    if hit is not None:\n+        return hit\n'
                                  '     response = httpx.get(\n@@\n     response.raise_for_status()\n-    return response.json()\n+    data = response.json()\n'
                                  '+    cache.save(key, data)\n+    return data')),
              R(None, None, patch('tests/test_cache.py', 'import os\nimport time\n\nfrom weather import cache\n\n\ndef test_round_trip(tmp_path, monkeypatch):\n'
                                  '    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path))\n    cache.save("k", {"a": 1})\n    assert cache.load("k") == {"a": 1}\n\n\n'
                                  'def test_expires_after_max_age(tmp_path, monkeypatch):\n    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path))\n'
                                  '    cache.save("k", {"a": 1})\n    old = time.time() - 601\n    os.utime(cache._path("k"), (old, old))\n    assert cache.load("k") is None\n', add=True)),
              R(None, None, sh('uv run pytest -q', pytest_out(WX, ['tests/test_api.py F......                                                [ 26%]',
                                                                    'tests/test_cache.py ..                                                   [ 33%]',
                                                                    'tests/test_cli.py ....                                                   [ 48%]',
                                                                    'tests/test_format.py ..............                                      [100%]'],
                                                              ('========================= 1 failed, 26 passed in 0.92s =========================', 27),
                                                              short='FAILED tests/test_api.py::test_fetch_current_sends_units - AssertionError: assert False\n'
                                                                    ' +  where False = <Route <Scheme eq \'https\'> AND <Path eq \'/2.5/weather\'>>.called'),
                               code=1, secs=2.6)),
              R('**Isolating the cache in tests**\n\nThe API test now reads a cached response from the real ~/.cache written by an earlier run, so the mocked '
                'route is never called. Every test needs its own cache folder. An autouse fixture in conftest.py does that.', None,
                patch('tests/conftest.py', '@@\n import pytest\n+\n+\n+@pytest.fixture(autouse=True)\n+def isolated_cache(tmp_path, monkeypatch):\n'
                      '+    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path / "cache"))')),
              R(None, None, sh('uv run pytest -q', '27 passed in 0.89s', secs=2.4)),
              R(None, 'WX-121 is in place on `feat/WX-121-cache`:\n\n- New `weather/cache.py`: one JSON file per city and units in `$XDG_CACHE_HOME/weather-cli` '
                      '(default `~/.cache/weather-cli`), fresh for 10 minutes.\n- `fetch_current` returns a fresh cached response before it calls the API, and saves each new response.\n'
                      '- `tests/conftest.py` gives every test its own cache folder. Without it, `test_fetch_current_sends_units` read a cached response and failed.\n\nAll 27 tests pass.')),
        ],
    }

    codex_slow = {
        'harness': 'codex', 'cwd': WX, 'repo': 'weather-cli', 'branch': 'main', 'recent': 4.6,
        'turns': [
            T('test_forecast_parsing takes about 9 seconds. Why? The rest of the suite runs in under a second.',
              R('**Measuring durations**', None, sh('uv run pytest --durations=5 -q', '27 passed in 9.31s\n============================= slowest 5 durations =============================\n'
                                                    '9.02s call     tests/test_forecast.py::test_forecast_parsing\n0.03s call     tests/test_api.py::test_unknown_city_raises\n'
                                                    '0.02s call     tests/test_cache.py::test_expires_after_max_age\n0.01s setup    tests/test_api.py::test_fetch_current_sends_units\n'
                                                    '0.01s call     tests/test_cli.py::test_units_option', secs=10.1)),
              R('**Reading the test and the retry code**', None, sh('sed -n 1,30p tests/test_forecast.py && rg -n "sleep|backoff" weather/api.py',
                                                                    '@respx.mock\ndef test_forecast_parsing(monkeypatch):\n    monkeypatch.setenv("WEATHER_API_KEY", "test-key")\n'
                                                                    '    respx.get(f"{BASE_URL}/forecast").mock(side_effect=[httpx.ConnectError("boom"), httpx.ConnectError("boom"), '
                                                                    'httpx.Response(200, json=FORECAST)])\n    days = fetch_forecast("Oslo")\n    assert [d.date for d in days][:2] == ["2026-11-02", "2026-11-03"]\n'
                                                                    '31:RETRY_BACKOFF = (3, 6)\n44:            time.sleep(RETRY_BACKOFF[attempt])')),
              R('**Cause found**\n\nThe test makes the first two calls fail to cover the retry path, so fetch_forecast really sleeps 3 s and then 6 s. '
                'The test should keep the retries but not the wait.', None,
                patch('tests/test_forecast.py', '@@\n def test_forecast_parsing(monkeypatch):\n     monkeypatch.setenv("WEATHER_API_KEY", "test-key")\n'
                      '+    monkeypatch.setattr("weather.api.time.sleep", lambda seconds: None)')),
              R(None, None, sh('uv run pytest --durations=3 -q', '27 passed in 0.31s\n============================= slowest 3 durations =============================\n'
                                                                  '0.03s call     tests/test_api.py::test_unknown_city_raises\n0.02s call     tests/test_forecast.py::test_forecast_parsing\n'
                                                                  '0.02s call     tests/test_cache.py::test_expires_after_max_age', secs=1.2)),
              R(None, 'The test was slow because it tests the retry path for real: the mock fails the first two requests, and `fetch_forecast` sleeps '
                      '`RETRY_BACKOFF = (3, 6)` seconds between attempts. That is 9 s of sleep.\n\nI patched `weather.api.time.sleep` to a no-op inside that test. '
                      'The retries still run, without the wait. The suite now takes 0.31 s (it took 9.31 s).')),
        ],
    }
    return {'units': units, 'not_found': not_found, 'release': release, 'py39': py39, 'codex_mypy': codex_mypy, 'codex_cache': codex_cache,
            'codex_slow': codex_slow}


def billing_stories(org):
    o = lambda text: text.replace('@ORG@', org)
    mod = o('github.com/@ORG@/billing-api')
    wt = f'{BILL}/.claude/worktrees/fix/BILL-209-proration'
    router = o('''package httpapi

import (
	"net/http"

	"github.com/@ORG@/billing-api/internal/store"
)

func NewRouter(db *store.DB) http.Handler {
	mux := http.NewServeMux()
	mux.Handle("POST /v1/invoices", createInvoice(db))
	mux.Handle("GET /v1/invoices/{id}", getInvoice(db))
	mux.Handle("POST /v1/refunds", createRefund(db))
	return withRequestID(withLogging(mux))
}
''')
    health = '''package httpapi

import (
	"context"
	"net/http"
	"time"
)

type pinger interface {
	PingContext(ctx context.Context) error
}

// healthz answers 200 when the database answers a ping within 500 ms, else 503.
func healthz(db pinger) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 500*time.Millisecond)
		defer cancel()
		if err := db.PingContext(ctx); err != nil {
			http.Error(w, "database unavailable", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	}
}
'''
    health_test = '''package httpapi

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

type fakePinger struct{ err error }

func (f fakePinger) PingContext(context.Context) error { return f.err }

func TestHealthz(t *testing.T) {
	for _, tc := range []struct {
		name string
		err  error
		want int
	}{
		{"database up", nil, http.StatusOK},
		{"database down", errors.New("connection refused"), http.StatusServiceUnavailable},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			healthz(fakePinger{tc.err})(rec, httptest.NewRequest("GET", "/healthz", nil))
			if rec.Code != tc.want {
				t.Fatalf("status = %d, want %d", rec.Code, tc.want)
			}
		})
	}
}
'''
    healthz_story = {
        'harness': 'claude', 'cwd': BILL, 'branch': 'feat/healthz', 'model': SONNET,
        'turns': [
            T('Add GET /healthz that returns 200 when the database answers a ping within 500 ms, else 503. Kubernetes will use it as the readiness probe.',
              R(None, None, read('internal/httpapi/router.go', router)),
              R(None, None, write('internal/httpapi/health.go', health), write('internal/httpapi/health_test.go', health_test)),
              R(None, None, edit('internal/httpapi/router.go', '	mux := http.NewServeMux()\n', '	mux := http.NewServeMux()\n	mux.Handle("GET /healthz", healthz(db))\n')),
              R(None, None, bash('go test ./internal/httpapi/ -run TestHealthz -v', '=== RUN   TestHealthz\n=== RUN   TestHealthz/database_up\n'
                                 '=== RUN   TestHealthz/database_down\n--- PASS: TestHealthz (0.00s)\n    --- PASS: TestHealthz/database_up (0.00s)\n'
                                 f'    --- PASS: TestHealthz/database_down (0.00s)\nPASS\nok  \t{mod}/internal/httpapi\t0.011s', desc='Run the health check tests', secs=3.2)),
              R(None, None, bash('curl -s -i localhost:8080/healthz', "curl: (7) Failed to connect to localhost port 8080 after 0 ms: Couldn't connect to server",
                                 code=7, desc='Call the endpoint on a local server')),
              R(None, 'Added `GET /healthz` in `internal/httpapi/health.go`. It pings the database with a 500 ms timeout: 200 `ok` when the ping works, '
                      '503 `database unavailable` when it fails or times out. The route sits before the logging middleware, so probes do not flood the logs.\n\n'
                      'The table test covers both cases and passes. No server runs on port 8080 here, so the curl check could not run. '
                      'For Kubernetes: `readinessProbe.httpGet.path: /healthz`, with `timeoutSeconds: 1`.')),
        ],
    }

    proration = '''package billing

import "time"

// Prorate returns the part of amountCents that covers the time from changeAt to periodEnd.
func Prorate(amountCents int64, periodStart, periodEnd, changeAt time.Time) int64 {
	total := periodEnd.Sub(periodStart).Hours() / 24
	remaining := periodEnd.Sub(changeAt).Hours() / 24
	return int64(float64(amountCents) * remaining / total)
}
'''
    proration_test = '''package billing

import (
	"testing"
	"time"
)

func day(n int) time.Time { return time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC).AddDate(0, 0, n) }

func TestProrate(t *testing.T) {
	tests := []struct {
		name   string
		amount int64
		change time.Time
		want   int64
	}{
		{"whole period", 3000, day(0), 3000},
		{"half period", 3000, day(15), 1500},
		{"last day", 3000, day(29), 100},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := Prorate(tt.amount, day(0), day(30), tt.change); got != tt.want {
				t.Errorf("Prorate(%d, change %s) = %d, want %d", tt.amount, tt.change.Format("Jan 2"), got, tt.want)
			}
		})
	}
}
'''
    proration_story = {
        'harness': 'claude', 'cwd': wt, 'branch': 'fix/BILL-209-proration',
        'turns': [
            T('BILL-209: customers who upgrade mid-cycle sometimes pay one cent less than the finance spreadsheet says. Example: $29.99 plan, 30-day period, '
              'upgrade with 13 days left. Finance says $13.00, we charge $12.99. Finance rounds half up.',
              R(None, None, grep('func Prorate', ['internal/billing/proration.go:6:func Prorate(amountCents int64, periodStart, periodEnd, changeAt time.Time) int64 {'],
                                 path='internal')),
              R(None, None, read('internal/billing/proration.go', proration), read('internal/billing/proration_test.go', proration_test)),
              R('2999 × 13 / 30 = 1299.57. int64() truncates toward zero, so we charge 1299 where finance rounds to 1300. The existing tests only use 3000, '
                'which divides evenly, so they never hit this. Test first, with the exact case from the ticket.', None,
                edit('internal/billing/proration_test.go', '		{"last day", 3000, day(29), 100},\n',
                     '		{"last day", 3000, day(29), 100},\n		{"13 of 30 days left (BILL-209)", 2999, day(17), 1300},\n		{"half cent rounds up", 1001, day(15), 501},\n')),
              R(None, None, bash('go test ./internal/billing/ -run TestProrate', '--- FAIL: TestProrate (0.00s)\n    --- FAIL: TestProrate/13_of_30_days_left_(BILL-209) (0.00s)\n'
                                 '        proration_test.go:27: Prorate(2999, change Nov 18) = 1299, want 1300\n    --- FAIL: TestProrate/half_cent_rounds_up (0.00s)\n'
                                 f'        proration_test.go:27: Prorate(1001, change Nov 16) = 500, want 501\nFAIL\nFAIL\t{mod}/internal/billing\t0.006s\nFAIL',
                                 code=1, desc='Run the proration tests', secs=2.8)),
              R('Both new cases fail as expected. Fix with integer math in seconds, rounding half up: (amount × remaining + total / 2) / total. '
                'No floats, so the result does not depend on how the hours divide. int64 is safe: amounts stay under 10^7 cents and periods under 4 × 10^7 seconds, '
                'so the product stays far below 9.2 × 10^18.', None,
                edit('internal/billing/proration.go', '''	total := periodEnd.Sub(periodStart).Hours() / 24
	remaining := periodEnd.Sub(changeAt).Hours() / 24
	return int64(float64(amountCents) * remaining / total)''', '''	total := int64(periodEnd.Sub(periodStart) / time.Second)
	remaining := int64(periodEnd.Sub(changeAt) / time.Second)
	if total <= 0 || remaining <= 0 {
		return 0
	}
	// Round half up, like the finance spreadsheet (BILL-209).
	return (amountCents*remaining + total/2) / total''')),
              R(None, None, bash('go test ./internal/billing/... && go vet ./...', f'ok  \t{mod}/internal/billing\t0.005s', desc='Run the billing tests and go vet', secs=4.1)),
              R(None, 'Fixed BILL-209 in `internal/billing/proration.go`.\n\n**Cause:** `Prorate` computed in float days and converted with `int64()`, which truncates. '
                      '2999 × 13/30 = 1299.57, so we charged 1299 instead of 1300.\n\n**Fix:** integer math in seconds with half-up rounding: '
                      '`(amount*remaining + total/2) / total`. It also returns 0 for a change at or after the period end.\n\n'
                      'I added the ticket case and a half-cent case to the table test. All proration tests and `go vet` pass.')),
            T('Great. Open a PR and link the ticket.',
              R(None, None, bash('git add -A && git commit -m "Round prorated charges half up (BILL-209)" && git push -u origin fix/BILL-209-proration',
                                 '[fix/BILL-209-proration c4e18a2] Round prorated charges half up (BILL-209)\n 2 files changed, 9 insertions(+), 3 deletions(-)\n'
                                 + o('To github.com:@ORG@/billing-api.git\n * [new branch]      fix/BILL-209-proration -> fix/BILL-209-proration'),
                                 desc='Commit and push', secs=2.1)),
              R(None, None, bash('gh pr create --title "Round prorated charges half up (BILL-209)" --body "Fixes BILL-209. Prorate truncated float days, so '
                                 '2999 cents x 13/30 days gave 1299 instead of 1300. It now uses integer seconds and rounds half up, like the finance spreadsheet."',
                                 o('https://github.com/@ORG@/billing-api/pull/57'), desc='Open the pull request', secs=2.9)),
              R(None, o('PR is open: https://github.com/@ORG@/billing-api/pull/57. The title and body name BILL-209, so the tracker links it.')), gap=3),
        ],
    }

    idem = '''package httpapi

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"sync"
	"time"

	"github.com/@ORG@/billing-api/internal/store"
)

const idempotencyTTL = 24 * time.Hour

type recordingWriter struct {
	http.ResponseWriter
	mu     sync.Mutex
	status int
	body   bytes.Buffer
}

func (w *recordingWriter) WriteHeader(code int) { w.status = code; w.ResponseWriter.WriteHeader(code) }
func (w *recordingWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.body.Write(p)
	return w.ResponseWriter.Write(p)
}

// withIdempotency replays the stored response for a repeated Idempotency-Key with the same body,
// and answers 422 for the same key with a different body. Keys expire after 24 hours.
func withIdempotency(db *store.DB, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key := r.Header.Get("Idempotency-Key")
		if key == "" {
			next.ServeHTTP(w, r)
			return
		}
		raw, err := io.ReadAll(r.Body)
		if err != nil {
			http.Error(w, "cannot read body", http.StatusBadRequest)
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(raw))
		sum := sha256.Sum256(raw)
		hash := hex.EncodeToString(sum[:])
		if saved, ok, err := db.FindIdempotencyKey(r.Context(), key, r.URL.Path); err == nil && ok {
			if saved.RequestHash != hash {
				http.Error(w, "Idempotency-Key was used with a different request body", http.StatusUnprocessableEntity)
				return
			}
			w.WriteHeader(saved.Status)
			_, _ = w.Write(saved.Body)
			return
		}
		rec := &recordingWriter{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)
		saved := *rec
		_ = db.SaveIdempotencyKey(r.Context(), key, r.URL.Path, hash, saved.status, saved.body.Bytes(), idempotencyTTL)
	})
}
'''.replace('@ORG@', org)
    migration11 = '''-- 0011: Idempotency-Key storage for POST /v1/invoices and POST /v1/refunds.
CREATE TABLE idempotency_keys (
    key          TEXT        NOT NULL,
    path         TEXT        NOT NULL,
    request_hash TEXT        NOT NULL,
    status       INTEGER     NOT NULL,
    body         BYTEA       NOT NULL,
    expires_at   TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (key, path)
);

CREATE INDEX idempotency_keys_expires_at ON idempotency_keys (expires_at);
'''
    idempotency_story = {
        'harness': 'claude', 'cwd': BILL, 'branch': 'feat/idempotency-keys', 'hooks': {'Stop': 'ok'},
        'turns': [
            T('Add Idempotency-Key support to POST /v1/invoices and POST /v1/refunds. Keep keys in Postgres for 24 hours. A replay with the same key and body '
              'returns the stored response. The same key with a different body returns 422.',
              R('I need two things before I write code: how the handler stack and middleware are built, and how migrations and store methods are written here. '
                'They are independent, so two Explore agents can map them in parallel.', None,
                agent('Explore', 'Map the HTTP middleware stack',
                      'In internal/httpapi, describe how routes and middleware are built: the router function, the middleware signature, how handlers get the '
                      'store, and how errors are written. Give file:line references. Keep it under 15 lines.',
                      [R(None, None, read('internal/httpapi/router.go', router.replace('	mux := http.NewServeMux()\n', '	mux := http.NewServeMux()\n	mux.Handle("GET /healthz", healthz(db))\n'))),
                       R(None, None, grep('func with[A-Z]', ['internal/httpapi/middleware.go:12:func withRequestID(next http.Handler) http.Handler {',
                                                             'internal/httpapi/middleware.go:27:func withLogging(next http.Handler) http.Handler {'], path='internal/httpapi'))],
                      '- `router.go:9` `NewRouter(db *store.DB)` builds a `http.ServeMux` with Go 1.22 method patterns, then wraps it: `withRequestID(withLogging(mux))`.\n'
                      '- Middleware signature: `func withX(next http.Handler) http.Handler` (`middleware.go:12`, `:27`).\n'
                      '- Handlers are constructors that close over the store: `createInvoice(db)` returns `http.Handler`.\n'
                      '- Errors use `http.Error(w, msg, code)`. There is no JSON error helper.\n'
                      '- To wrap only two routes, wrap those handlers at registration: `mux.Handle("POST /v1/invoices", withIdempotency(db, createInvoice(db)))`.'),
                agent('Explore', 'Find the migration and store patterns',
                      'How are database migrations named and written in this repo, and how do store methods in internal/store look (context, errors, '
                      'not-found handling)? Give one short example of each. Keep it under 15 lines.',
                      [R(None, None, globf('migrations/*.sql', [f'migrations/00{n:02d}_{name}.sql' for n, name in [
                          (1, 'customers'), (2, 'plans'), (3, 'subscriptions'), (4, 'invoices'), (5, 'invoice_items'), (6, 'payments'), (7, 'refunds'),
                          (8, 'webhook_events'), (9, 'subscription_changes'), (10, 'invoice_numbers')]])),
                       R(None, None, read('internal/store/invoices.go', '''func (db *DB) FindInvoice(ctx context.Context, id string) (Invoice, bool, error) {
	var inv Invoice
	err := db.pool.QueryRow(ctx, `SELECT id, customer_id, total_cents, status FROM invoices WHERE id = $1`, id).
		Scan(&inv.ID, &inv.CustomerID, &inv.TotalCents, &inv.Status)
	if errors.Is(err, pgx.ErrNoRows) {
		return Invoice{}, false, nil
	}
	return inv, err == nil, err
}
'''))],
                      '- Migrations: `migrations/NNNN_name.sql`, plain SQL, forward only. The newest is `0010_invoice_numbers.sql`, so the next is `0011`.\n'
                      '- `make migrate-test` applies all migrations to a throwaway Postgres.\n'
                      '- Store methods take `ctx` first and use `db.pool` (pgx v5). A lookup returns `(T, found bool, err error)`, with `pgx.ErrNoRows` mapped to `found=false, err=nil`. '
                      'Example: `internal/store/invoices.go` `FindInvoice`.')),
              R('Clear patterns. Middleware wraps only the two POST handlers. The store gets FindIdempotencyKey and SaveIdempotencyKey with the found-bool style. '
                'Migration 0011.', None,
                write('migrations/0011_idempotency_keys.sql', migration11), write('internal/httpapi/idempotency.go', idem)),
              R(None, None, read('internal/httpapi/router.go', router.replace('	mux := http.NewServeMux()\n', '	mux := http.NewServeMux()\n	mux.Handle("GET /healthz", healthz(db))\n'))),
              R(None, None, edit('internal/httpapi/router.go', '	mux.Handle("POST /v1/invoices", createInvoice(db))', '	mux.Handle("POST /v1/invoices", withIdempotency(db, createInvoice(db)))'),
                edit('internal/httpapi/router.go', '	mux.Handle("POST /v1/refunds", createRefund(db))', '	mux.Handle("POST /v1/refunds", withIdempotency(db, createRefund(db)))')),
              R(None, None, bash('go build ./... && go vet ./...', f'# {mod}/internal/httpapi\n# [{mod}/internal/httpapi]\n'
                                 f'internal/httpapi/idempotency.go:67:12: assignment copies lock value to saved: {mod}/internal/httpapi.recordingWriter contains sync.Mutex',
                                 code=1, desc='Build and vet', secs=6.3)),
              R('go vet is right: `saved := *rec` copies the struct with its mutex. The copy is not needed at all. Read from rec directly. '
                'The mutex is also more than this needs, because one request writes from one goroutine, but removing it is a separate change.', None,
                edit('internal/httpapi/idempotency.go', '		saved := *rec\n		_ = db.SaveIdempotencyKey(r.Context(), key, r.URL.Path, hash, saved.status, saved.body.Bytes(), idempotencyTTL)',
                     '		_ = db.SaveIdempotencyKey(r.Context(), key, r.URL.Path, hash, rec.status, rec.body.Bytes(), idempotencyTTL)')),
              R(None, None, bash('go vet ./... && make migrate-test && go test ./...', 'applying migrations/0001_customers.sql ... ok\n...\n'
                                 'applying migrations/0011_idempotency_keys.sql ... ok\n'
                                 f'ok  \t{mod}/internal/billing\t0.007s\nok  \t{mod}/internal/httpapi\t0.214s\nok  \t{mod}/internal/store\t1.882s\n'
                                 f'?   \t{mod}/cmd/billing-api\t[no test files]', desc='Vet, apply migrations and run all tests', secs=24.6, timeout=300000)),
              R(None, 'Idempotency keys are in place for `POST /v1/invoices` and `POST /v1/refunds`:\n\n'
                      '- `migrations/0011_idempotency_keys.sql`: table keyed by (key, path), with the request hash, the stored status and body, and `expires_at`.\n'
                      '- `internal/httpapi/idempotency.go`: `withIdempotency` hashes the body. Same key and same hash: replay the stored response. '
                      'Same key and a different hash: 422. New key: run the handler and store the response for 24 hours.\n'
                      '- Router wraps only the two POST handlers.\n\n`go vet` caught a copied mutex, which I removed. Migrations apply cleanly and all tests pass.\n\n'
                      'Not done yet: a job that deletes expired keys (the `expires_at` index is ready for it), and a handler test for the 422 path. '
                      'Do you want those in this PR?')),
        ],
    }

    tax_cents_story = {
        'harness': 'claude', 'cwd': BILL, 'branch': 'feat/BILL-214-tax-cents',
        'turns': [
            T('BILL-214: add a tax_cents column to invoice_items (bigint, not null, default 0, never negative) and include it in the invoice totals.',
              R(None, None, globf('migrations/*.sql', [f'migrations/00{n:02d}_{name}.sql' for n, name in [
                  (1, 'customers'), (2, 'plans'), (3, 'subscriptions'), (4, 'invoices'), (5, 'invoice_items'), (6, 'payments'), (7, 'refunds'),
                  (8, 'webhook_events'), (9, 'subscription_changes'), (10, 'invoice_numbers'), (11, 'idempotency_keys')]])),
              R(None, None, write('migrations/0012_invoice_items_tax_cents.sql',
                                  '-- 0012: tax per invoice item (BILL-214).\nALTER TABLE invoice_items\n    ADD COLUMN tax_cents BIGINT NOT NULL DEFAULT 0 CHECK tax_cents >= 0;\n')),
              R(None, None, bash('make migrate-test', 'applying migrations/0011_idempotency_keys.sql ... ok\napplying migrations/0012_invoice_items_tax_cents.sql ... \n'
                                 'ERROR: syntax error at or near "tax_cents" (SQLSTATE 42601)\nmake: *** [Makefile:31: migrate-test] Error 1',
                                 code=2, desc='Apply all migrations to a test database', secs=9.7)),
              R('A column CHECK needs parentheses around its expression. I\'ll name the constraint too, so an error message says which rule failed.', None,
                write('migrations/0012_invoice_items_tax_cents.sql', '-- 0012: tax per invoice item (BILL-214).\nALTER TABLE invoice_items\n'
                      '    ADD COLUMN tax_cents BIGINT NOT NULL DEFAULT 0\n    CONSTRAINT invoice_items_tax_cents_nonnegative CHECK (tax_cents >= 0);\n')),
              R(None, None, bash('make migrate-test', 'applying migrations/0011_idempotency_keys.sql ... ok\napplying migrations/0012_invoice_items_tax_cents.sql ... ok\n'
                                 'all 12 migrations applied', desc='Apply all migrations to a test database', secs=8.9)),
              R(None, None, read('internal/billing/invoice.go', '''package billing

type Item struct {
	Description   string
	QuantityCents int64
	Quantity      int64
}

type Invoice struct {
	Items []Item
}

// Total is the sum of quantity times unit price for all items.
func (inv Invoice) Total() int64 {
	var total int64
	for _, it := range inv.Items {
		total += it.QuantityCents * it.Quantity
	}
	return total
}
''')),
              R('The field name QuantityCents is odd (it is the unit price), but renaming it is out of scope. I\'ll add TaxCents, add it per item, '
                'and keep Total as the amount the customer pays.', None,
                edit('internal/billing/invoice.go', '	Quantity      int64\n}', '	Quantity      int64\n	TaxCents      int64 // tax for the whole line, from invoice_items.tax_cents\n}'),
                edit('internal/billing/invoice.go', '// Total is the sum of quantity times unit price for all items.', '// Total is the sum of quantity times unit price plus tax for all items.'),
                edit('internal/billing/invoice.go', '		total += it.QuantityCents * it.Quantity\n', '		total += it.QuantityCents*it.Quantity + it.TaxCents\n')),
              R(None, None, bash('go test ./internal/billing/... ./internal/store/...', f'ok  \t{mod}/internal/billing\t0.006s\nok  \t{mod}/internal/store\t1.904s',
                                 desc='Run the billing and store tests', secs=7.3)),
              R(None, 'BILL-214 is done on `feat/BILL-214-tax-cents`:\n\n- `migrations/0012_invoice_items_tax_cents.sql` adds `tax_cents BIGINT NOT NULL DEFAULT 0` with the '
                      'named check `invoice_items_tax_cents_nonnegative`. My first version missed the parentheses that a CHECK needs.\n'
                      '- `billing.Item` has `TaxCents`, and `Invoice.Total()` adds it per line.\n\nAll 12 migrations apply and the tests pass. '
                      'The docs need the new field next. The billing API reference lists the invoice item fields.')),
        ],
    }

    handler = '''func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	var evt Event
	if err := json.NewDecoder(r.Body).Decode(&evt); err != nil {
		http.Error(w, "bad payload", http.StatusBadRequest)
		return
	}
	body, _ := json.Marshal(evt)
	if !Verify(h.secret, r.Header.Get("Payment-Signature"), body, time.Now()) {
		http.Error(w, "invalid signature", http.StatusUnauthorized)
		return
	}
	h.dispatch(r.Context(), evt)
	w.WriteHeader(http.StatusNoContent)
}'''
    codex_webhook = {
        'harness': 'codex', 'cwd': BILL, 'repo': 'billing-api', 'branch': 'fix/webhook-signature',
        'turns': [
            T('Webhook signature checks fail for some events the payment provider retries. Look at internal/webhook.',
              R('**Locating verification**', None, sh('rg -n "Verify\\(" internal/webhook', 'internal/webhook/signature.go:18:func Verify(secret, header string, body []byte, now time.Time) bool {\n'
                                                       'internal/webhook/handler.go:31:	if !Verify(h.secret, r.Header.Get("Payment-Signature"), body, time.Now()) {\n'
                                                       'internal/webhook/signature_test.go:22:	if !Verify(secret, header, body, now) {')),
              R(None, None, sh('sed -n 24,38p internal/webhook/handler.go', handler)),
              R('**Cause**\n\nThe handler decodes the JSON and verifies a re-encoded body. The provider signs the raw bytes. Retried events carry an extra '
                '`attempt` field and keep the provider\'s key order, so json.Marshal of our struct produces different bytes and the HMAC fails. '
                'I\'ll add a test with a raw retry payload first.', None,
                patch('internal/webhook/handler_test.go', '@@\n+func TestHandlerVerifiesRawBody(t *testing.T) {\n'
                      '+	raw := []byte(`{"type":"invoice.paid","attempt":2,"id":"evt_9f2c41","data":{"invoice":"inv_1042"}}`)\n'
                      '+	h := &Handler{secret: "whsec_test", dispatch: func(context.Context, Event) {}}\n'
                      '+	req := httptest.NewRequest("POST", "/webhooks/payments", bytes.NewReader(raw))\n'
                      '+	req.Header.Set("Payment-Signature", sign("whsec_test", raw, time.Now()))\n+	rec := httptest.NewRecorder()\n+	h.ServeHTTP(rec, req)\n'
                      '+	if rec.Code != http.StatusNoContent {\n+		t.Fatalf("status = %d, want 204", rec.Code)\n+	}\n+}')),
              R(None, None, sh('go test ./internal/webhook/', '--- FAIL: TestHandlerVerifiesRawBody (0.00s)\n    handler_test.go:58: status = 401, want 204\n'
                                                              f'FAIL\nFAIL\t{mod}/internal/webhook\t0.009s\nFAIL', code=1, secs=3.1)),
              R('**Verifying the raw bytes**', None, patch('internal/webhook/handler.go', '@@\n-	var evt Event\n-	if err := json.NewDecoder(r.Body).Decode(&evt); err != nil {\n'
                                                            '+	body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))\n+	if err != nil {\n+		http.Error(w, "cannot read body", http.StatusBadRequest)\n'
                                                            '+		return\n+	}\n+	if !Verify(h.secret, r.Header.Get("Payment-Signature"), body, time.Now()) {\n'
                                                            '+		http.Error(w, "invalid signature", http.StatusUnauthorized)\n+		return\n+	}\n+	var evt Event\n'
                                                            '+	if err := json.Unmarshal(body, &evt); err != nil {\n 		http.Error(w, "bad payload", http.StatusBadRequest)\n 		return\n 	}\n'
                                                            '-	body, _ := json.Marshal(evt)\n-	if !Verify(h.secret, r.Header.Get("Payment-Signature"), body, time.Now()) {\n'
                                                            '-		http.Error(w, "invalid signature", http.StatusUnauthorized)\n-		return\n-	}')),
              R(None, None, sh('go test ./internal/webhook/ && go vet ./internal/webhook/', f'ok  \t{mod}/internal/webhook\t0.012s', secs=3.6)),
              R(None, 'Found and fixed it in `internal/webhook/handler.go`.\n\nThe handler decoded the event and then verified the signature over `json.Marshal(evt)`. '
                      'The provider signs the raw request bytes. A retry has an extra `attempt` field and the provider\'s own key order, so the re-encoded bytes differed '
                      'and the HMAC failed.\n\nThe handler now reads the raw body (1 MiB limit), verifies it, and decodes after that. '
                      'The new test `TestHandlerVerifiesRawBody` failed with 401 before the fix and passes now.')),
        ],
    }

    codex_ci = {
        'harness': 'codex', 'cwd': BILL, 'repo': 'billing-api', 'branch': 'main', 'originator': 'codex_exec', 'source': 'exec', 'effort': 'low',
        'turns': [
            T('Read ci/last-run.log. Name each failing test and the most likely cause, one line each. Do not change files.',
              R('**Scanning the log for failures**', None, sh('grep -n -E "^(--- FAIL|FAIL|panic:)" ci/last-run.log',
                                                               '412:--- FAIL: TestCreateRefund_PartialAmount (0.03s)\n'
                                                               f'418:FAIL\t{mod}/internal/httpapi\t0.311s\n'
                                                               '873:--- FAIL: TestStore_SaveIdempotencyKey_Expired (1.20s)\n'
                                                               f'880:FAIL\t{mod}/internal/store\t2.044s')),
              R(None, None, sh('sed -n 405,418p ci/last-run.log && sed -n 866,880p ci/last-run.log',
                               '=== RUN   TestCreateRefund_PartialAmount\n    refunds_test.go:88: POST /v1/refunds: status = 409, want 201\n'
                               '    refunds_test.go:89: body: refund exceeds remaining amount (remaining 0, requested 1200)\n--- FAIL: TestCreateRefund_PartialAmount (0.03s)\n'
                               '=== RUN   TestStore_SaveIdempotencyKey_Expired\n    idempotency_test.go:41: FindIdempotencyKey found an expired key\n'
                               '    idempotency_test.go:42: expires_at = 2026-11-14 09:00:00 +0000 UTC, now = 2026-11-14 09:00:00 +0000 UTC\n'
                               '--- FAIL: TestStore_SaveIdempotencyKey_Expired (1.20s)')),
              R(None, '- `internal/httpapi` `TestCreateRefund_PartialAmount`: 409 "remaining 0". The fixture invoice is probably not marked paid before the refund, '
                      'so nothing is refundable.\n- `internal/store` `TestStore_SaveIdempotencyKey_Expired`: a key that expires exactly at "now" still counts as found. '
                      'The query likely uses `expires_at >= now()` where it should use `expires_at > now()`.')),
        ],
    }

    handlers_final = ('One hit in the handlers: `internal/httpapi/refunds.go:88` logs `req.CardNumber` in full in the "refund rejected" warning '
                      '(`slog.Warn("refund rejected", "card", req.CardNumber, ...)`). No other handler logs card fields.')
    workers_final = ('One hit in the workers: `internal/worker/retry_charges.go:54` logs the whole charge with `%+v`, and `Charge` has a `CardNumber` field. '
                     '`internal/worker/receipts.go` already logs only the last 4 digits.')
    codex_mask = {
        'harness': 'codex', 'cwd': f'{HOME}/.codex/worktrees/7c1e/billing-api', 'repo': 'billing-api', 'branch': 'chore/mask-card-numbers',
        'turns': [
            T('Make sure we never log full card numbers. Check the HTTP handlers and the background workers in parallel, then mask anything you find '
              '(keep the last 4 digits).',
              R('**Splitting the search**\n\nHandlers and workers are separate packages. One agent each, then I apply one shared masking helper.',
                'I\'ll start two agents: one for internal/httpapi, one for internal/worker.',
                spawn('scan_handlers', 'Lovelace', 'Search internal/httpapi for log calls (slog, log, fmt.Print*) that can include a full card number. '
                      'Report file:line and the field. Do not edit files.',
                      [R('**Searching handlers**', None, sh('rg -n "slog\\.(Info|Warn|Error|Debug)|log\\.Print" internal/httpapi | rg -i "card|pan"',
                                                            'internal/httpapi/refunds.go:88:		slog.Warn("refund rejected", "card", req.CardNumber, "reason", err)'))],
                      handlers_final),
                spawn('scan_workers', 'Hopper', 'Search internal/worker for log calls that can include a full card number, also through %v or %+v of a struct '
                      'with a CardNumber field. Report file:line. Do not edit files.',
                      [R('**Searching workers**', None, sh('rg -n "CardNumber" internal && rg -n "%\\+?v" internal/worker',
                                                           'internal/store/charges.go:14:	CardNumber string\ninternal/httpapi/refunds.go:88:		slog.Warn("refund rejected", "card", req.CardNumber, "reason", err)\n'
                                                           'internal/worker/retry_charges.go:54:		log.Printf("retrying charge %+v: %v", charge, err)\n'
                                                           'internal/worker/receipts.go:31:		log.Printf("receipt for card ending %s", last4(c.CardNumber))'))],
                      workers_final)),
              R(None, None, wait_agents()),
              R('**Adding one masking helper**\n\nTwo leaks. A redact package keeps the rule in one place, and Charge gets a LogValue method so slog and %+v callers '
                'cannot leak it again.', None,
                patch('internal/redact/card.go', 'package redact\n\n// Card keeps only the last 4 digits of a card number.\nfunc Card(number string) string {\n'
                      '\tif len(number) <= 4 {\n\t\treturn "****"\n\t}\n\treturn "**** " + number[len(number)-4:]\n}\n', add=True)),
              R(None, None, patch('internal/httpapi/refunds.go', '@@\n-		slog.Warn("refund rejected", "card", req.CardNumber, "reason", err)\n'
                                  '+		slog.Warn("refund rejected", "card", redact.Card(req.CardNumber), "reason", err)'),
                patch('internal/worker/retry_charges.go', '@@\n-		log.Printf("retrying charge %+v: %v", charge, err)\n'
                      '+		log.Printf("retrying charge %s (card %s): %v", charge.ID, redact.Card(charge.CardNumber), err)')),
              R(None, None, sh('gofmt -l internal && go vet ./... && go test ./...', f'ok  \t{mod}/internal/billing\t0.006s\nok  \t{mod}/internal/httpapi\t0.229s\n'
                               f'ok  \t{mod}/internal/redact\t0.003s\nok  \t{mod}/internal/store\t1.871s\nok  \t{mod}/internal/worker\t0.140s', secs=21.4)),
              R(None, 'Two places logged full card numbers. Both are masked now (only the last 4 digits stay):\n\n'
                      '| Where | Before | After |\n|---|---|---|\n| `internal/httpapi/refunds.go:88` | `req.CardNumber` | `redact.Card(req.CardNumber)` |\n'
                      '| `internal/worker/retry_charges.go:54` | the whole charge with `%+v` | charge ID and `redact.Card(...)` |\n\n'
                      'The helper is in the new `internal/redact` package. `go vet` and all tests pass. The two agents found no other log call with card data. '
                      '`receipts.go` already masked correctly.')),
        ],
    }
    return {'healthz': healthz_story, 'proration': proration_story, 'idempotency': idempotency_story, 'tax_cents': tax_cents_story,
            'codex_webhook': codex_webhook, 'codex_ci': codex_ci, 'codex_mask': codex_mask}


def docs_stories(org):
    o = lambda text: text.replace('@ORG@', org)
    astro_build = (' building client (vite)\n✓ 41 modules transformed.\n generating static routes\n▶ src/pages/index.astro\n'
                   '▶ src/pages/[...slug].astro\n  ├─ /weather-cli/getting-started/index.html (+12ms)\n  ├─ /billing-api/invoices/index.html (+9ms)\n'
                   '  └─ ... 61 more\n✓ Completed in 1.84s.\n\n 64 page(s) built in 6.21s\n Complete!')
    links = {
        'harness': 'claude', 'cwd': DOCS, 'branch': 'fix/broken-links',
        'turns': [
            T('The link check job is red. Fix the broken links.',
              R(None, None, bash('pnpm build && pnpm check:links', astro_build + '\n\n' + o(
                  f'✗ [ERR] file://{DOCS}/dist/weather-cli/configuration/ | Cannot find file\n'
                  '✗ [404] https://github.com/@ORG@/weather-cli/blob/main/docs/units.md | Network error: Not Found\n'
                  f'✗ [ERR] file://{DOCS}/dist/billing-api/webhook-events/ | Cannot find file\n\n'
                  'Issues found in 2 inputs. Find details below.\n\n[dist/weather-cli/getting-started/index.html]:\n'
                  f'   [ERR] file://{DOCS}/dist/weather-cli/configuration/ | Cannot find file\n'
                  '   [404] https://github.com/@ORG@/weather-cli/blob/main/docs/units.md | Network error: Not Found\n\n'
                  f'[dist/billing-api/index.html]:\n   [ERR] file://{DOCS}/dist/billing-api/webhook-events/ | Cannot find file\n\n'
                  '🔍 214 Total (in 3s) ✅ 205 OK 🚫 3 Errors 👻 6 Excluded'), code=2, desc='Build the site and check links', secs=14.2)),
              R('Two internal pages that do not exist, and one GitHub file that moved. Let me see what pages exist with similar names.', None,
                globf('src/content/docs/**/*.md', ['src/content/docs/index.md', 'src/content/docs/weather-cli/getting-started.md', 'src/content/docs/weather-cli/config.md',
                                                   'src/content/docs/weather-cli/units.md', 'src/content/docs/billing-api/index.md', 'src/content/docs/billing-api/invoices.md',
                                                   'src/content/docs/billing-api/webhooks.md', 'src/content/docs/billing-api/errors.md']),
                grep('configuration/|webhook-events/|docs/units\\.md', ['src/content/docs/weather-cli/getting-started.md:41:See [Configuration](/weather-cli/configuration/) for the config file.',
                                                                         o('src/content/docs/weather-cli/getting-started.md:52:The unit rules are in [units.md](https://github.com/@ORG@/weather-cli/blob/main/docs/units.md).'),
                                                                         'src/content/docs/billing-api/index.md:18:- [Webhook events](/billing-api/webhook-events/)'], path='src/content')),
              R('All three are renames: configuration became config, webhook-events became webhooks, and the units notes moved into this site as weather-cli/units.', None,
                read('src/content/docs/weather-cli/getting-started.md', '---\ntitle: Getting started\n---\n\n' + '\n'.join(f'Line {n} of the old page.' for n in range(5, 41))
                     + '\nSee [Configuration](/weather-cli/configuration/) for the config file.\n' + '\n'.join(f'Line {n} of the old page.' for n in range(42, 52))
                     + o('\nThe unit rules are in [units.md](https://github.com/@ORG@/weather-cli/blob/main/docs/units.md).\n'), offset=38, limit=16),
                read('src/content/docs/billing-api/index.md', '---\ntitle: Billing API\n---\n\nThe billing API creates invoices, charges cards and sends webhooks.\n\n'
                     '## Pages\n\n- [Invoices](/billing-api/invoices/)\n- [Errors](/billing-api/errors/)\n\n## Webhooks\n\nEach event is signed.\n\n'
                     'Read more:\n\n- [Webhook events](/billing-api/webhook-events/)\n')),
              R(None, None, edit('src/content/docs/weather-cli/getting-started.md', '(/weather-cli/configuration/)', '(/weather-cli/config/)'),
                edit('src/content/docs/weather-cli/getting-started.md', o('[units.md](https://github.com/@ORG@/weather-cli/blob/main/docs/units.md)'), '[Units](/weather-cli/units/)'),
                edit('src/content/docs/billing-api/index.md', '(/billing-api/webhook-events/)', '(/billing-api/webhooks/)')),
              R(None, None, bash('pnpm build && pnpm check:links', astro_build + '\n\n🔍 214 Total (in 3s) ✅ 208 OK 🚫 0 Errors 👻 6 Excluded',
                                 desc='Build the site and check links', secs=13.6)),
              R(None, 'The link check passes again (208 OK, 0 errors). All three links pointed at old names:\n\n'
                      '| Page | Old link | New link |\n|---|---|---|\n| weather-cli/getting-started | `/weather-cli/configuration/` | `/weather-cli/config/` |\n'
                      '| weather-cli/getting-started | `weather-cli/blob/main/docs/units.md` on GitHub | `/weather-cli/units/` on this site |\n'
                      '| billing-api/index | `/billing-api/webhook-events/` | `/billing-api/webhooks/` |')),
        ],
    }

    page = '''---
title: Getting started with weather-cli
description: Install weather-cli, run it, and choose units and output.
---

weather-cli shows the current weather for a city in your terminal.

## Install

```sh
pipx install weather-cli
```

Or with uv:

```sh
uv tool install weather-cli
```

Set your API key once:

```sh
export WEATHER_API_KEY=your-key
```

## First run

```sh
weather Lisbon
```

```text
Lisbon: 19°C (feels like 18°C), scattered clouds, wind 15 km/h
```

## Units

Metric is the default. Use `--units imperial` for °F and mph.

## JSON output

`--json` prints the API response as JSON, for scripts and `jq`.

:::note
Responses are cached for 10 minutes in `~/.cache/weather-cli`, so repeated calls do not count against your API limit.
:::
'''
    getting_started = {
        'harness': 'claude', 'cwd': DOCS, 'branch': 'docs/weather-cli-getting-started',
        'turns': [
            T('Write a Getting started page for weather-cli at src/content/docs/weather-cli/getting-started.md. Cover install, first run, --units and --json. '
              'Use the real help text of the CLI.',
              R('The facts live in the weather-cli repo next door. An Explore agent can collect them, and I\'ll check how this site writes callouts.', None,
                agent('Explore', 'Collect weather-cli usage facts',
                      f'Read {WX}/README.md and {WX}/weather/cli.py, and run `uv run weather --help` in {WX}. Report: install commands, required environment '
                      'variables, every option with its help text and default, one example output line, and any caching behavior. Do not edit files.',
                      [R(None, None, read(f'{WX}/README.md', '# weather-cli\n\nCurrent weather in your terminal.\n\n```sh\npipx install weather-cli\n'
                                                           'export WEATHER_API_KEY=...\nweather Lisbon\n```\n'),
                         bash(f'cd {WX} && uv run weather --help', 'Usage: weather [OPTIONS] CITY\n\n  Show the current weather for CITY.\n\nOptions:\n'
                              '  --json                     Print the raw JSON response.\n  --units [metric|imperial]  Units: metric (°C, km/h) or imperial (°F, mph).\n'
                              '                             [default: metric]\n  --help                     Show this message and exit.', desc='Show the weather-cli help text')),
                       R(None, None, grep('MAX_AGE_SECONDS|XDG_CACHE_HOME', [f'{WX}/weather/cache.py:8:MAX_AGE_SECONDS = 600',
                                                                             f'{WX}/weather/cache.py:12:    base = os.environ.get("XDG_CACHE_HOME") or str(Path.home() / ".cache")'],
                                          path=f'{WX}/weather'))],
                      '- Install: `pipx install weather-cli` (README). `uv tool install weather-cli` also works, because it is a normal console script.\n'
                      '- Required: `WEATHER_API_KEY`.\n- Usage: `weather [OPTIONS] CITY`.\n- `--json`: "Print the raw JSON response."\n'
                      '- `--units [metric|imperial]`: "Units: metric (°C, km/h) or imperial (°F, mph)." Default: metric.\n'
                      '- Example (from tests): `Lisbon: 19°C (feels like 18°C), scattered clouds, wind 15 km/h`.\n'
                      '- Cache: responses are kept 600 s in `$XDG_CACHE_HOME/weather-cli` (default `~/.cache/weather-cli`).'),
                fetch('https://starlight.astro.build/guides/authoring-content/', 'How do I write a note callout (aside) in Starlight Markdown?',
                      'Starlight supports asides with a custom Markdown syntax: a block that starts with `:::note` (or `:::tip`, `:::caution`, `:::danger`) and ends '
                      'with `:::`. You can give a custom title in square brackets, for example `:::tip[Did you know?]`.')),
              R(None, None, write('src/content/docs/weather-cli/getting-started.md', page)),
              R(None, None, bash('pnpm build', astro_build, desc='Build the site', secs=9.4)),
              R(None, 'Wrote `src/content/docs/weather-cli/getting-started.md`: install (pipx or uv), the `WEATHER_API_KEY` variable, a first run with real output, '
                      '`--units`, `--json`, and a note about the 10-minute cache. The option texts come from `weather --help`. The site builds.')),
            T('Use tabs for the pipx and uv install commands instead of two separate blocks.',
              R('Tabs are a component, so the page must become MDX. Starlight has Tabs and TabItem in @astrojs/starlight/components.', None,
                bash('git mv src/content/docs/weather-cli/getting-started.md src/content/docs/weather-cli/getting-started.mdx', desc='Rename the page to MDX')),
              R(None, None, write('src/content/docs/weather-cli/getting-started.mdx', page.replace(
                  '---\n\nweather-cli shows', "---\n\nimport { Tabs, TabItem } from '@astrojs/starlight/components';\n\nweather-cli shows").replace(
                  '## Install\n\n```sh\npipx install weather-cli\n```\n\nOr with uv:\n\n```sh\nuv tool install weather-cli\n```\n',
                  '## Install\n\n<Tabs>\n  <TabItem label="pipx">\n\n```sh\npipx install weather-cli\n```\n\n  </TabItem>\n  <TabItem label="uv">\n\n'
                  '```sh\nuv tool install weather-cli\n```\n\n  </TabItem>\n</Tabs>\n'))),
              R(None, None, bash('pnpm build', astro_build, desc='Build the site', secs=9.1)),
              R(None, 'Done. The page is now `getting-started.mdx` (renamed with `git mv`, so history follows), and the install commands sit in pipx and uv tabs. '
                      'The URL stays `/weather-cli/getting-started/`, and the build passes.')),
        ],
    }

    invoices_md = '''---
title: Invoices
---

## The invoice object

| Field | Type | Description |
|---|---|---|
| `id` | string | Invoice ID, for example `inv_1042`. |
| `customer_id` | string | The customer. |
| `items` | array | The invoice items. |
| `subtotal_cents` | integer | Sum of quantity × unit price. |
| `total_cents` | integer | The amount the customer pays. |

### Invoice item

| Field | Type | Description |
|---|---|---|
| `description` | string | Shown on the invoice. |
| `unit_price_cents` | integer | Price for one unit. |
| `quantity` | integer | Number of units. |

```json
{
  "description": "Pro plan, November",
  "unit_price_cents": 2999,
  "quantity": 1
}
```
'''
    tax_docs = {
        'harness': 'claude', 'cwd': DOCS, 'branch': 'docs/BILL-214-tax-cents', 'recent': 1.2, 'hooks': {'Stop': 'ok'},
        'turns': [
            T('BILL-214 shipped. Update the billing API reference for invoice items: the new tax_cents field and how totals include it. Then open a PR.',
              R(None, None, grep('subtotal_cents|unit_price_cents', ['src/content/docs/billing-api/invoices.md:12:| `subtotal_cents` | integer | Sum of quantity × unit price. |',
                                                                     'src/content/docs/billing-api/invoices.md:21:| `unit_price_cents` | integer | Price for one unit. |'],
                                 path='src/content')),
              R(None, None, read('src/content/docs/billing-api/invoices.md', invoices_md)),
              R(None, None,
                edit('src/content/docs/billing-api/invoices.md', '| `quantity` | integer | Number of units. |',
                     '| `quantity` | integer | Number of units. |\n| `tax_cents` | integer | Tax for the whole line. Never negative. `0` when no tax applies. |'),
                edit('src/content/docs/billing-api/invoices.md', '| `total_cents` | integer | The amount the customer pays. |',
                     '| `total_cents` | integer | The amount the customer pays: `subtotal_cents` plus the `tax_cents` of every item. |'),
                edit('src/content/docs/billing-api/invoices.md', '  "unit_price_cents": 2999,\n  "quantity": 1\n',
                     '  "unit_price_cents": 2999,\n  "quantity": 1,\n  "tax_cents": 690\n')),
              R(None, None, bash('pnpm build', astro_build, desc='Build the site', secs=8.8)),
              R(None, None, bash('git add -A && git commit -m "Document invoice item tax_cents (BILL-214)" && git push -u origin docs/BILL-214-tax-cents',
                                 '[docs/BILL-214-tax-cents 6a2f9d3] Document invoice item tax_cents (BILL-214)\n 1 file changed, 4 insertions(+), 2 deletions(-)\n'
                                 + o('To github.com:@ORG@/docs-site.git\n * [new branch]      docs/BILL-214-tax-cents -> docs/BILL-214-tax-cents'),
                                 desc='Commit and push', secs=2.0)),
              R(None, None, bash(o('gh pr create --title "Document invoice item tax_cents (BILL-214)" --body "Adds the tax_cents field of invoice items and explains that '
                                   'total_cents includes it. Follows https://github.com/@ORG@/billing-api/pull/57 and the BILL-214 migration."'),
                                 o('https://github.com/@ORG@/docs-site/pull/23'), desc='Open the pull request', secs=2.6)),
              R(None, o('Updated `billing-api/invoices.md` and opened https://github.com/@ORG@/docs-site/pull/23:\n\n'
                        '- The invoice item table has `tax_cents` (integer, tax for the whole line, never negative, `0` without tax).\n'
                        '- `total_cents` now says it is `subtotal_cents` plus every item\'s `tax_cents`.\n- The item JSON example shows `"tax_cents": 690`.\n\nThe site builds.'))),
        ],
    }

    prose = '''---
const { class: className } = Astro.props;
---

<article class:list={["prose", className]}>
  <slot />
</article>

<style>
  .prose pre {
    position: relative;
    padding: 16px;
    border-radius: 8px;
  }
</style>
'''
    copy_script = '''const LABEL = "Copy";

for (const pre of document.querySelectorAll<HTMLPreElement>(".prose pre")) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "copy-code";
  button.textContent = LABEL;
  button.addEventListener("click", async () => {
    await navigator.clipboard.writeText(pre.querySelector("code")?.innerText ?? pre.innerText);
    button.textContent = "Copied";
    setTimeout(() => (button.textContent = LABEL), 1500);
  });
  pre.append(button);
}
'''
    copy_button = {
        'harness': 'claude', 'cwd': DOCS, 'branch': 'feat/copy-code', 'model': SONNET, 'hooks': {'Stop': 'error'},
        'turns': [
            T('Add a copy button to every code block in the docs.',
              R(None, None, read_missing('src/components/CodeBlock.astro')),
              R('No CodeBlock component. Code blocks come from Markdown, so the button must be added to the rendered <pre> elements. Let me find the layout that wraps the content.', None,
                globf('src/components/*.astro', ['src/components/Header.astro', 'src/components/Prose.astro', 'src/components/Sidebar.astro', 'src/components/TableOfContents.astro'])),
              R(None, None, read('src/components/Prose.astro', prose)),
              R(None, None, write('src/scripts/copy-code.ts', copy_script)),
              R(None, None, edit('src/components/Prose.astro', '<style>\n', '<script>\n  import "../scripts/copy-code.ts";\n</script>\n\n<style>\n'),
                edit('src/components/Prose.astro', '    border-radius: 8px;\n  }\n', '    border-radius: 8px;\n  }\n  .prose :global(.copy-code) {\n'
                     '    position: absolute;\n    top: 8px;\n    right: 8px;\n    font-size: 12px;\n  }\n')),
              R(None, None, bash('pnpm build', astro_build, desc='Build the site', secs=9.0)),
              R(None, 'Every code block inside `Prose` now gets a **Copy** button in its top-right corner. It copies the code text and shows "Copied" for 1.5 seconds.\n\n'
                      '- `src/scripts/copy-code.ts` adds the buttons. Astro bundles it once, so it does not repeat on each page.\n'
                      '- `Prose.astro` imports the script and positions the button.\n\nThe site builds. There was no `CodeBlock` component to change: '
                      'code blocks come straight from Markdown.')),
        ],
    }

    codex_search = {
        'harness': 'codex', 'cwd': DOCS, 'repo': 'docs-site', 'branch': 'feat/search',
        'turns': [
            T('Add Pagefind search to the site. It should index the built pages after astro build.',
              R('**Adding the build step**', None, patch('package.json', '@@\n-    "build": "astro build",\n+    "build": "astro build && pagefind --site dist",')),
              R(None, None, sh('pnpm build', astro_build + '\nsh: 1: pagefind: not found\n ELIFECYCLE  Command failed.', code=127, secs=8.7)),
              R('**Installing pagefind**\n\nThe binary is not a dependency yet.', None, sh('pnpm add -D pagefind', 'devDependencies:\n+ pagefind 1.3.0\n\nDone in 4.2s', secs=5.0)),
              R(None, None, sh('pnpm build', astro_build + '\n\nRunning Pagefind v1.3.0\nRunning from: "/home/alex/projects/docs-site"\nSource:       "dist"\n'
                               'Output:       "dist/pagefind"\n\n[Walking source directory]\nFound 64 files matching **/*.{html}\n\n[Building search indexes]\n'
                               'Total:\n  Indexed 1 language\n  Indexed 64 pages\n  Indexed 3912 words\n  Indexed 0 filters\n  Indexed 0 sorts\n\nFinished in 0.612 seconds', secs=10.4)),
              R('**Adding the search UI**', None, patch('src/components/Search.astro', '<link href="/pagefind/pagefind-ui.css" rel="stylesheet" />\n'
                                                        '<script is:inline src="/pagefind/pagefind-ui.js"></script>\n<div id="search"></div>\n<script is:inline>\n'
                                                        '  window.addEventListener("DOMContentLoaded", () => {\n    new PagefindUI({ element: "#search", showSubResults: true });\n  });\n</script>\n', add=True),
                patch('src/components/Header.astro', '@@\n ---\n+import Search from "./Search.astro";\n ---\n@@\n   <nav class="top-nav">\n+    <Search />')),
              R(None, None, sh('pnpm build >/dev/null && ls dist/pagefind | head -n 5', 'fragment\nindex\npagefind-entry.json\npagefind-highlight.js\npagefind-ui.css', secs=10.9)),
              R(None, 'Pagefind search is in:\n\n- `package.json`: `build` runs `astro build && pagefind --site dist`. It indexed 64 pages.\n'
                      '- `pagefind` 1.3.0 is a dev dependency. The first build failed with `pagefind: not found` before I installed it.\n'
                      '- New `src/components/Search.astro` loads the Pagefind UI, and `Header.astro` shows it in the top nav.\n\n'
                      'Search works only on a built site (`pnpm build && pnpm preview`), not in `astro dev`, because the index is made after the build.')),
        ],
    }

    codex_typo = {
        'harness': 'codex', 'cwd': DOCS, 'repo': 'docs-site', 'branch': 'main', 'weekend': True, 'effort': 'low',
        'turns': [
            T('The sidebar says "Biling API". Fix the typo.',
              R(None, None, sh('rg -n "Biling" src', "src/config/sidebar.ts:14:  { label: 'Biling API', items: billingPages },")),
              R(None, None, patch('src/config/sidebar.ts', "@@\n-  { label: 'Biling API', items: billingPages },\n+  { label: 'Billing API', items: billingPages },")),
              R(None, None, sh('rg -n "Biling" src; pnpm build >/dev/null && echo build ok', 'build ok', secs=8.3)),
              R(None, 'Fixed in `src/config/sidebar.ts:14`: the label is now "Billing API". No other "Biling" is left in `src`, and the site builds.')),
        ],
    }
    return {'links': links, 'getting_started': getting_started, 'tax_docs': tax_docs, 'copy_button': copy_button, 'codex_search': codex_search,
            'codex_typo': codex_typo}


def all_stories(org):
    """The 30 main sessions in time order. Each story is a dict: harness, cwd, branch, turns, and schedule flags."""
    store = storefront_stories(org)
    wx = weather_stories(org)
    bill = billing_stories(org)
    docs = docs_stories(org)
    order = [store['cart_rounding'], wx['codex_mypy'], bill['healthz'], docs['links'], wx['units'], store['dark_mode'], bill['codex_webhook'],
             bill['proration'], store['review_fixes'], store['codex_lint'], wx['not_found'], bill['idempotency'], wx['codex_cache'], docs['getting_started'],
             store['flaky'], bill['codex_mask'], wx['release'], docs['codex_typo'], store['zod4'], bill['tax_cents'], docs['codex_search'],
             store['explain'], bill['codex_ci'], wx['py39'], store['codex_tests'], store['a11y'], docs['copy_button'], wx['codex_slow'],
             store['dupes'], docs['tax_docs']]
    return order


def main(argv=None):
    parser = argparse.ArgumentParser(description='Write a demo home folder with invented Claude Code and Codex history.')
    parser.add_argument('output_dir', help='The folder that becomes HOME for `idb sweep`. It must not hold .claude/projects or .codex/sessions.')
    parser.add_argument('--now', help='The end of the 30-day history, as ISO 8601 (for example 2026-11-28T17:00:00-05:00). Default: the current time.')
    parser.add_argument('--seed', type=int, default=7, help='The random seed for IDs, times and token counts. Default: 7.')
    parser.add_argument('--org', default='acme-labs', help='The GitHub owner in repository URLs and PR links. Default: acme-labs.')
    parser.add_argument('--otlp-out', help='Also write the Claude Code telemetry as one OTLP/HTTP JSON logs payload (the body of POST /v1/logs) to this file.')
    parser.add_argument('--otlp-host', default='alex-laptop',
                        help='The host.name of the telemetry. Use the host that the transcript rows get from idb. Default: alex-laptop.')
    args = parser.parse_args(argv)
    out = Path(args.output_dir).expanduser().resolve()
    if out == Path.home().resolve():
        raise SystemExit('OUTPUT_DIR is your real home folder. Give an empty folder for the demo home.')
    for sub in ('.claude/projects', '.codex/sessions'):
        if (out / sub).is_dir() and any((out / sub).iterdir()):
            raise SystemExit(f'{out / sub} is not empty. Give an empty folder, so that old demo files do not mix with new ones.')
    now, tz = parse_now(args.now)
    world = World(out, now, tz, args.seed, args.org, args.otlp_host)
    stories = all_stories(args.org)
    for story, start in schedule(world, stories):
        if story['harness'] == 'claude':
            build_claude(world, story, start)
        else:
            build_codex(world, story, start)
    c = world.counts
    summary = {
        'output': str(out), 'now': iso(now), 'first_record': iso(world.first_ts), 'last_record': iso(world.last_ts),
        'claude_sessions': c['claude_sessions'], 'codex_sessions': c['codex_sessions'], 'subagents': c['subagents'],
        'nested_subagents': c['nested_subagents'], 'workflow_runs': c['workflow_runs'], 'workflow_agents': c['workflow_agents'],
        'codex_child_threads': c['codex_children'], 'tool_calls': c['claude_tool_calls'] + c['codex_tool_calls'],
        'shell_commands': c['claude_shell_commands'] + c['codex_shell_commands'], 'failed_commands': c['failed_commands'],
        'claude_tool_errors': c['tool_errors'], 'hook_records': c['hook_records'], 'files': c['files'],
    }
    if args.otlp_out:
        target = Path(args.otlp_out).expanduser()
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps(otlp_payload(world), ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
        names = collections.Counter(e[3]['event.name'] for e in world.events)
        summary.update(otlp_out=str(target), otlp_api_requests=names['api_request'], otlp_tool_results=names['tool_result'],
                       otlp_cost_usd=round(sum(float(e[3]['cost_usd']) for e in world.events if e[3]['event.name'] == 'api_request'), 2))
    print(json.dumps(summary, indent=2))
    if world.last_ts > now:
        print('Warning: a record time is later than --now.', file=sys.stderr)
    return 0


if __name__ == '__main__':
    sys.exit(main())
