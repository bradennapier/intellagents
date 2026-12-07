"""The host updater of one install (docs/specs/in-app-updater, M4).

- It polls the app, runs `./intellagents update` for an update request, and sends a report from git (C3).
- Each request and each answer is signed (C2). explorer/lib/updates.mjs is the server side: the signatures must agree byte for byte.
- `./intellagents updater` runs `run()`. `up` calls `write_flags` and `install`. `uninstall` calls `remove`.
- Standard library only. Python 3.9 or later.
"""
import collections
import contextlib
import copy
import functools
import hashlib
import hmac
import importlib.machinery
import importlib.util
import json
import os
from pathlib import Path
import platform
import plistlib
import queue
import re
import secrets
import signal
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.error
import urllib.request

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import stack  # noqa: E402  (scripts/stack.py: the view keys and the ClickHouse calls of the report)

KEY_NAME = 'IDB_UPDATER_PASSWORD'
"""The `.env` key that signs each request and each answer. The updater never sends it."""
POLL_PATH = '/api/updater/poll'
REPORT_PATH = '/api/updater/report'
ANSWER_SIGNATURE = re.compile(r'sig=([0-9a-f]{64})')

POLL_SECONDS = 5
MAX_RETRY_SECONDS = 60
MIN_POLL_GAP_SECONDS = 0.5
"""Job changes within this gap go out in one poll."""
WORK_SECONDS = 5
CONFIG_SECONDS = 60
REQUEST_SECONDS = 10
COMMAND_SECONDS = 60
"""The time limit of each git, Docker and ClickHouse command of a report."""
FETCH_KILL_SECONDS = 5
"""A slow `git fetch` gets SIGTERM, and SIGKILL after this time, so that git can remove its lock files first."""
FETCH_EVERY_MS = 6 * 3600 * 1000
CRASH_SECONDS = 30
POST_WAIT_SECONDS = 10
"""How long a job waits for the app to see its first and its last snapshot."""
LOCK_BUSY = 'Another command of this checkout runs now. Check again later.'
"""The `fetchError` of a check while another command holds the lock of the checkout."""
UPSTREAM = '@{u}'
"""The git revision of the newest version: the upstream branch of the checkout."""


class Limit:
    """The limits of C2 rule 7. The server refuses a report that breaks one, so the updater keeps them before it sends.
    Each size is in bytes of the JSON as sent (`ensure_ascii=True`). The server refuses a body over 256 KiB."""

    HIGHLIGHTS, HIGHLIGHT_ITEMS, CONFLICTS = 30, 8, 20
    TITLE, ITEM_TEXT, FETCH_ERROR, CONFLICT = 200, 300, 300, 300
    POLL_TEXT, LOG_LINES, LOG_LINE = 500, 200, 500
    LOG_BYTES, REPORT_BYTES, ANSWER_BYTES = 64 * 1024, 200 * 1024, 1024 * 1024


class JobState:
    """`JobSnapshot.state` (C2)."""

    RUNNING, DONE, FAILED = 'running', 'done', 'failed'


class ReportState:
    """`Report.state` (C3)."""

    CURRENT, AVAILABLE, BLOCKED, UNAVAILABLE = 'current', 'available', 'blocked', 'unavailable'


class ReasonCode:
    """`Report.reasonCode` (C3). The screen turns each code into its text, so the report holds no instruction text."""

    NOT_GIT, DETACHED, NO_UPSTREAM, AHEAD, CONFLICTS = 'not-git', 'detached', 'no-upstream', 'ahead', 'conflicts'


class Part:
    """`Highlight.parts` (C3), in the order of a highlight."""

    COLLECTOR, DATABASE, APP, INSTALL, DOCS = 'collector', 'database', 'app', 'install', 'docs'


class UpFlag:
    """The `up` flags that the flags file stores and the update job passes on."""

    NO_CAPTURE = '--no-capture'
    """The collector files belong to another install: the poll and the report send no collector."""
    NO_TELEMETRY = '--no-telemetry'


UP_FLAGS = (UpFlag.NO_CAPTURE, UpFlag.NO_TELEMETRY)
APP_DIRS = ('app/', 'explorer/', 'queries/')
APP_FILES = ('Dockerfile', '.dockerignore', 'package.json', 'pnpm-lock.yaml')
"""A change to one of these files rebuilds the app image (C3 `impact.app`)."""
INSTALL_FILES = ('intellagents', 'compose.yaml') + APP_FILES

clock = lambda: int(time.time() * 1000)  # noqa: E731
"""Milliseconds since the epoch. Tests replace it."""


def log(text):
    print(f'{time.strftime("%Y-%m-%d %H:%M:%S")} {text}', flush=True)


def hard_exit(code):
    """End the whole process from any thread. `os._exit` does not flush, so flush first."""
    with contextlib.suppress(Exception):
        sys.stdout.flush()
        sys.stderr.flush()
    os._exit(code)


def first_line(text):
    return next((line.strip() for line in str(text).splitlines() if line.strip()), '')


def sent_size(value):
    return len(json.dumps(value))


# ---------- Files ----------

def state_dir():
    return Path.home() / '.local/state/intellagents'


def flags_path(project):
    """The `up` flags of this install. Only `up` writes it, never during an update job."""
    return state_dir() / f'updater-{project}-flags.json'


def state_path(project):
    """The last fetch and the last job. Only the work thread of the updater writes it."""
    return state_dir() / f'updater-{project}.json'


def unit_path(project):
    return Path.home() / '.config/systemd/user' / f'{project}-updater.service'


def plist_path(project):
    return Path.home() / 'Library/LaunchAgents' / f'local.{project}.updater.plist'


def write_private_json(path, data):
    """Write `data` as ASCII JSON with mode 0600 (from `mkstemp`), through a temporary file and a rename."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(dir=path.parent, prefix=f'.{path.name}.')
    try:
        with os.fdopen(fd, 'w') as handle:
            json.dump(data, handle)
        os.replace(temp, path)
    except BaseException:
        Path(temp).unlink(missing_ok=True)
        raise


def read_json(path):
    """The JSON object in `path`, or None when the file is missing or is not a JSON object."""
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def read_state(project):
    return read_json(state_path(project)) or {}


def update_state(project, change):
    """Read the state file, run `change(state)`, and write the file again. Returns the new state."""
    state = read_state(project)
    change(state)
    write_private_json(state_path(project), state)
    return state


def fetch_info(state):
    """`attemptAt`, `fetchedAt` (of the last good fetch) and `error` (of the last fetch) from the state file."""
    return {'attemptAt': None, 'fetchedAt': None, 'error': None, **state.get('fetch', {})}


def write_flags(project, flags):
    write_private_json(flags_path(project), {'flags': [flag for flag in UP_FLAGS if flag in flags]})


def read_flags(project):
    """The stored `up` flags, or None when `up` did not store them."""
    flags = (read_json(flags_path(project)) or {}).get('flags')
    return [flag for flag in flags if flag in UP_FLAGS] if isinstance(flags, list) else None


def captures(project):
    return UpFlag.NO_CAPTURE not in (read_flags(project) or [])


def read_env(root):
    """The `key=value` lines of `<root>/.env`, read as `Install.read` of `intellagents` reads them."""
    try:
        text = (Path(root) / '.env').read_text(errors='replace')
    except OSError:
        return {}
    pairs = (line.split('=', 1) for line in text.splitlines() if '=' in line and not line.lstrip().startswith('#'))
    return {key.strip(): value.strip() for key, value in pairs}


def project_of(root):
    return read_env(root).get('COMPOSE_PROJECT_NAME') or 'intellagents'


def update_check_on(value):
    """False when `INTELLAGENTS_UPDATE_CHECK` is `off`, in any case, with or without quotes and a ` #` comment."""
    return re.split(r'\s#', value or '')[0].strip().strip('"\'').strip().lower() != 'off'


Config = collections.namedtuple('Config', 'project address key check')
"""`address` is `<host>:<port>` of the app."""


def read_config(root):
    """The settings of `<root>/.env`, or None while it has no port or its key has fewer than 32 characters."""
    values = read_env(root)
    key, port = values.get(KEY_NAME, ''), values.get('IDB_PORT', '')
    if len(key) < 32 or not port.isdigit():
        return None
    return Config(values.get('COMPOSE_PROJECT_NAME') or 'intellagents', f'127.0.0.1:{port}', key, update_check_on(values.get('INTELLAGENTS_UPDATE_CHECK')))


def version_of(text):
    found = re.search(r"^VERSION\s*=\s*['\"]([^'\"]+)['\"]", text or '', re.MULTILINE)
    return found.group(1) if found else None


def installed_version():
    """The `VERSION` of the installed collector, or None. The hook-hiding pattern of stack/sql/mv/parts.sql depends on this path."""
    try:
        return version_of((Path.home() / '.local/share/intellagents/collector').read_text(errors='replace'))
    except OSError:
        return None


@functools.lru_cache(maxsize=None)
def load(path):
    """A script of this checkout that has no `.py` name (`intellagents`, `bin/idb`), loaded once by its path."""
    loader = importlib.machinery.SourceFileLoader(f'updater_{Path(path).name}', str(HERE.parent / path))
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
    loader.exec_module(module)
    return module


def cli():
    """The `intellagents` module. Its `take_lock`, `StepState` and `EVENT_PREFIX` are the source of truth (M2)."""
    return load('intellagents')


class LockBusy(Exception):
    """Another `./intellagents` command of this checkout holds the lock."""


# ---------- Git ----------

def git_run(root, *args, check=True):
    """One git command in `root` with a 60 s limit. `GIT_OPTIONAL_LOCKS=0` keeps `.git/index` as it is. No password prompt."""
    result = subprocess.run(['git', '-C', str(root), *args], stdin=subprocess.DEVNULL, capture_output=True, timeout=COMMAND_SECONDS,
                            env={**os.environ, 'GIT_OPTIONAL_LOCKS': '0', 'GIT_TERMINAL_PROMPT': '0'})
    if check and result.returncode:
        raise RuntimeError(first_line(result.stderr.decode(errors='replace')) or f'git {args[0]} ended with code {result.returncode}.')
    return result


def git(root, *args, check=True):
    """The output of one git command. `surrogateescape` keeps the bytes of a path that is not valid UTF-8."""
    return git_run(root, *args, check=check).stdout.decode('utf-8', 'surrogateescape')


def split_z(text):
    return [item for item in text.split('\0') if item]


def show(root, revision, path):
    """The text of `path` at `revision`, or None when that revision has no such file."""
    result = git_run(root, 'show', f'{revision}:{path}', check=False)
    return result.stdout.decode() if result.returncode == 0 else None


def commit_of(root, revision):
    """`{sha, date}` of a commit (the committer date, ISO 8601), or None."""
    fields = git(root, 'log', '-1', '--format=%H%x00%cI', revision, check=False).strip().split('\0')
    return {'sha': fields[0], 'date': fields[1]} if len(fields) == 2 else None


def run_fetch(root, remote):
    """`git fetch --quiet <remote>`. Returns `(ok, the first error line)`.
    After 60 s, the process group of git gets SIGTERM, then SIGKILL 5 s later, so that its helpers stop too."""
    with tempfile.TemporaryFile() as errors:
        process = subprocess.Popen(['git', '-C', str(root), 'fetch', '--quiet', remote], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                   stderr=errors, env={**os.environ, 'GIT_TERMINAL_PROMPT': '0'}, start_new_session=True)
        try:
            code = process.wait(timeout=COMMAND_SECONDS)
        except subprocess.TimeoutExpired:
            for number, wait in ((signal.SIGTERM, FETCH_KILL_SECONDS), (signal.SIGKILL, None)):
                with contextlib.suppress(ProcessLookupError, PermissionError):
                    os.killpg(process.pid, number)
                with contextlib.suppress(subprocess.TimeoutExpired):
                    process.wait(timeout=wait)
            return False, f'git fetch did not end within {COMMAND_SECONDS} s.'
        if code == 0:
            return True, None
        errors.seek(0)
        return False, first_line(errors.read().decode(errors='replace')) or f'git fetch ended with code {code}.'


def tracking(root):
    """`(branch, remote)` of the checkout: the branch, or '' when HEAD is detached, and the remote of the branch, or ''."""
    branch = git(root, 'symbolic-ref', '-q', '--short', 'HEAD', check=False).strip()
    return branch, branch and git(root, 'config', '--get', f'branch.{branch}.remote', check=False).strip()


def fetch_remote(root, project):
    """Fetch the remote of the branch, and record the attempt and its result in the state file.
    - The lock of the checkout covers only `git fetch`. While another command holds it: raise LockBusy, and record nothing.
    - A checkout with no branch remote records only the attempt, so that the timed fetch does not try again at once."""
    attempt = clock()
    _, remote = tracking(root)
    ok, error = False, None
    if remote:
        try:
            lock = cli().take_lock(cli().FETCH_HOLDER, wait=0)
        except SystemExit as refused:
            raise LockBusy(str(refused.code)) from None
        try:
            ok, error = run_fetch(root, remote)
        finally:
            os.close(lock)

    def record(state):
        fetch = dict(fetch_info(state), attemptAt=attempt)
        if ok:
            fetch.update(fetchedAt=clock(), error=None)
        elif error:
            # A git error can quote a remote URL: remove its user name or token, so that the screen cannot show it.
            fetch['error'] = re.sub(r'([a-zA-Z][a-zA-Z0-9+.-]*://)[^/@\s]+@', r'\1', error)[:Limit.FETCH_ERROR]
        state['fetch'] = fetch
    update_state(project, record)


# ---------- The report (C3) ----------

def part_of(path):
    if path.startswith('bin/'):
        return Part.COLLECTOR
    if path.startswith('stack/'):
        return Part.DATABASE
    if path.startswith(APP_DIRS):
        return Part.APP
    if path in INSTALL_FILES or path.startswith('scripts/'):
        return Part.INSTALL
    return Part.DOCS


def squash_items(body):
    """Each body line `* <title>` gives one item. Its text is the first sentence of the next paragraph.
    The text is empty when that paragraph starts with `* ` or does not exist."""
    lines, items = body.splitlines(), []
    for index, line in enumerate(lines):
        if not line.startswith('* '):
            continue
        rest = lines[index + 1:]
        while rest and not rest[0].strip():
            rest.pop(0)
        paragraph = []
        for following in rest:
            if not following.strip():
                break
            paragraph.append(following.strip())
        text = ' '.join(paragraph) if paragraph and not paragraph[0].startswith('* ') else ''
        sentence = re.match(r'(.*?[.!?])(?:\s|$)', text)
        items.append({'title': line[2:].strip()[:Limit.TITLE], 'text': (sentence.group(1) if sentence else text)[:Limit.ITEM_TEXT]})
    return items


MERGE_SUBJECT = re.compile(r'Merge pull request #(\d+) from \S')
SQUASH_SUBJECT = re.compile(r'(.*) \(#(\d+)\)')


def highlights_of(root):
    """The highlights of `HEAD..UPSTREAM` (C3): numbered commits first, then the other commits that change more than docs. At most 30."""
    fields = git(root, 'log', '--first-parent', '-z', '--format=%H%x00%P%x00%cI%x00%s%x00%b', f'HEAD..{UPSTREAM}').split('\0')
    numbered, other = [], []
    for start in range(0, len(fields) - 4, 5):
        sha, parents, date, subject, body = fields[start:start + 5]
        parents = parents.split()
        paths = split_z(git(root, 'diff', '-z', '--no-renames', '--name-only', parents[0], sha)) if parents else []
        merge, squash = MERGE_SUBJECT.match(subject), SQUASH_SUBJECT.fullmatch(subject)
        items = []
        if merge and len(parents) > 1:
            title, number = first_line(body) or subject, int(merge.group(1))
        elif squash:
            title, number = squash.group(1), int(squash.group(2))
            items = squash_items(body)[:Limit.HIGHLIGHT_ITEMS]
        else:
            title, number = subject, None
        found = {part_of(path) for path in paths}
        parts = [part for part in (Part.COLLECTOR, Part.DATABASE, Part.APP, Part.INSTALL, Part.DOCS) if part in found]
        highlight = {'title': title[:Limit.TITLE], 'number': number, 'parts': parts, 'date': date, 'items': items}
        if number is not None:
            numbered.append(highlight)
        elif found - {Part.DOCS}:
            other.append(highlight)
    return (numbered + other)[:Limit.HIGHLIGHTS]


GITHUB_URL = re.compile(r'(?:https://(?:[^/@]+@)?github\.com/|ssh://git@github\.com/|git@github\.com:)([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+?)(?:\.git)?/?')


def compare_url(root, remote, current, latest):
    """`https://github.com/<owner>/<repo>/compare/<current>...<latest>` when the URL of `remote` names a GitHub repository, else None."""
    match = remote and GITHUB_URL.fullmatch(git(root, 'config', '--get', f'remote.{remote}.url', check=False).strip())
    return f'https://github.com/{match.group(1)}/{match.group(2)}/compare/{current["sha"]}...{latest["sha"]}' if match and latest else None


def db_image(text):
    """The ClickHouse image of a compose file. Another image can format SQL in another way, and so give other view keys."""
    found = re.search(r'^\s*image:\s*(clickhouse/clickhouse-server\S*)', text or '', re.MULTILINE)
    return found and found.group(1)


SQL_FILE = re.compile(r'stack/sql/(?:mv/)?[^/]+\.sql')
VIEW_FILE = re.compile(r'stack/sql/mv/([^/]+)\.sql')


def keys_after_pull(root, changed):
    """The key of each view after the pull (C4).
    - The files: the working tree, minus the changed paths that `UPSTREAM` does not have, plus the changed SQL paths that `UPSTREAM` adds.
    - The text of a changed path comes from `UPSTREAM`. The text of each other file comes from the working tree.
    - The views come from these files, so a view that the update adds is listed and a deleted view is not."""
    working = {path.relative_to(root).as_posix() for pattern in ('stack/sql/*.sql', 'stack/sql/mv/*.sql') for path in root.glob(pattern)}
    upstream = set(split_z(git(root, 'ls-tree', '-r', '-z', '--name-only', UPSTREAM, '--', 'stack/sql')))
    changed = set(changed)
    files = sorted({path for path in working if path not in changed or path in upstream}
                   | {path for path in changed & upstream if SQL_FILE.fullmatch(path)})

    def read(path):
        text = show(root, UPSTREAM, path) if path in changed else (root / path).read_text()
        if text is None:
            raise SystemExit(f'git show {UPSTREAM}:{path} gave no text.')
        return text
    names = {match.group(1) for match in map(VIEW_FILE.fullmatch, files) if match}
    return stack.view_keys(read, files, [name for name in stack.MVS if name in names] + sorted(names - set(stack.MVS)))


def view_impact(root, changed):
    """`(views, storedLines)` of the impact (C3).
    - `views` is [] with 0 stored lines, and None when the update changes the ClickHouse image.
    - Any ClickHouse, Docker or formatter error, or time limit, gives `(None, None)` and never stops the updater."""
    try:
        lines = int(stack.sql('SELECT count() FROM idb.raw_lines', 'TSV', timeout=COMMAND_SECONDS).strip())
        if 'compose.yaml' in changed and db_image(show(root, 'HEAD', 'compose.yaml')) != db_image(show(root, UPSTREAM, 'compose.yaml')):
            return None, lines
        if lines == 0:
            return [], 0
        keys = keys_after_pull(root, changed)
        stored = stack.stored_keys(timeout=COMMAND_SECONDS)
    except (SystemExit, Exception) as failure:  # noqa: BLE001 — C3: a ClickHouse or Docker error sets views and storedLines to null
        log(f'The report has no view list: {first_line(failure)[:300]!r}')
        return None, None
    return [name for name in keys if stored.get(name) != keys[name]], lines


def collector_change(root, project):
    """`{from, to}` when the collector of `UPSTREAM` has another `VERSION` than the installed collector, else None."""
    latest, current = version_of(show(root, UPSTREAM, 'bin/idb')), installed_version()
    return {'from': current, 'to': latest} if captures(project) and latest is not None and latest != current else None


def fit(report):
    """Remove highlights from the end until the report is under 200 KiB as sent. `more` counts the commits that no highlight shows."""
    while report['highlights'] and sent_size(report) >= Limit.REPORT_BYTES:
        report['highlights'].pop()
    report['more'] = report['changes'] - len(report['highlights'])
    return report


def build_report(root, check_id=None):
    """The report of C3 for the checkout `root`. It runs no fetch: `fetchedAt` and `fetchError` come from the state file."""
    root = Path(root)
    project = project_of(root)
    fetch = fetch_info(read_state(project))
    report = {'checkedAt': clock(), 'checkId': check_id, 'fetchedAt': fetch['fetchedAt'], 'fetchError': fetch['error'],
              'state': ReportState.UNAVAILABLE, 'reasonCode': None, 'branch': None, 'upstream': None,
              'current': None, 'latest': None, 'behind': 0, 'ahead': 0, 'changes': 0, 'conflicts': [],
              'highlights': [], 'more': 0, 'authors': 0, 'compareUrl': None,
              'impact': {'app': False, 'database': False, 'views': None, 'storedLines': None, 'collector': None}}
    top = git_run(root, 'rev-parse', '--show-toplevel', check=False)
    if top.returncode or os.path.realpath(top.stdout.decode('utf-8', 'surrogateescape').strip()) != os.path.realpath(root):
        return dict(report, reasonCode=ReasonCode.NOT_GIT)
    report['current'] = commit_of(root, 'HEAD')
    branch, remote = tracking(root)
    if not branch:
        return dict(report, reasonCode=ReasonCode.DETACHED)
    report['branch'] = branch
    upstream = git_run(root, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', UPSTREAM, check=False)
    if upstream.returncode or report['current'] is None:
        return dict(report, reasonCode=ReasonCode.NO_UPSTREAM)
    upstream = upstream.stdout.decode('utf-8', 'surrogateescape').strip()
    latest = commit_of(root, UPSTREAM)
    ahead, behind = (int(value) for value in git(root, 'rev-list', '--left-right', '--count', f'HEAD...{UPSTREAM}').split())
    changed = split_z(git(root, 'diff', '-z', '--no-renames', '--name-only', 'HEAD', UPSTREAM))
    # `--no-renames` gives one entry `XY <path>` for each path, so a rename gives its old and its new path.
    dirty = {entry[3:] for entry in split_z(git(root, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'))}
    conflicts = [path for path in changed if path in dirty]
    if behind == 0:
        state, reason = ReportState.CURRENT, None
    elif ahead or conflicts:
        state, reason = ReportState.BLOCKED, ReasonCode.AHEAD if ahead else ReasonCode.CONFLICTS
    else:
        state, reason = ReportState.AVAILABLE, None
    views, lines = view_impact(root, changed)
    report.update(
        state=state, reasonCode=reason, upstream=upstream, latest=latest, ahead=ahead, behind=behind,
        # A path that breaks a limit of the server is left out, never cut. The report stays blocked.
        conflicts=[path for path in conflicts if len(path) <= Limit.CONFLICT and not re.search(r'[\x00-\x1f\x7f]', path)][:Limit.CONFLICTS],
        changes=int(git(root, 'rev-list', '--first-parent', '--count', f'HEAD..{UPSTREAM}').strip()),
        authors=len({email.lower() for email in split_z(git(root, 'log', '-z', '--format=%ae', f'HEAD..{UPSTREAM}'))}),
        highlights=highlights_of(root), compareUrl=compare_url(root, remote, report['current'], latest),
        impact={'app': any(path.startswith(APP_DIRS) or path in APP_FILES for path in changed),
                'database': any(path.startswith('stack/') for path in changed),
                'views': views, 'storedLines': lines, 'collector': collector_change(root, project)})
    return fit(report)


# ---------- Signed requests (C2) ----------

def hmac_hex(key, text):
    return hmac.new(key.encode(), text.encode(), hashlib.sha256).hexdigest()


def request_signature(key, method, path, t, n, body):
    """HMAC-SHA256 over `<method>\\n<path>\\n<t>\\n<n>\\n<SHA-256 hex of the body bytes>`."""
    return hmac_hex(key, f'{method}\n{path}\n{t}\n{n}\n{hashlib.sha256(body).hexdigest()}')


def answer_signature(key, n, status, body):
    """HMAC-SHA256 over `answer\\n<n of the request>\\n<status>\\n<SHA-256 hex of the answer body bytes>`."""
    return hmac_hex(key, f'answer\n{n}\n{status}\n{hashlib.sha256(body).hexdigest()}')


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """A 3xx answer stays an answer. It has no valid signature."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
"""No proxy of the environment and no redirect."""


def send_signed(address, key, path, payload):
    """POST `payload` to `http://<address><path>` with the signature header of C2. Returns `(status, body, signed)`.
    - `signed` is true only for an answer with a valid `X-Intellagents-Answer` signature.
    - The request has no `Authorization` header, no query string and no password. A network error or an answer over 1 MiB raises."""
    body = json.dumps(payload).encode('ascii')
    t, n = clock(), secrets.token_hex(16)
    request = urllib.request.Request(f'http://{address}{path}', data=body, method='POST', headers={
        'X-Intellagents-Updater': f't={t}, n={n}, sig={request_signature(key, "POST", path, t, n, body)}',
        'Content-Type': 'application/json'})
    try:
        response = OPENER.open(request, timeout=REQUEST_SECONDS)
    except urllib.error.HTTPError as refused:
        response = refused
    with contextlib.closing(response):
        status, given = response.getcode(), ANSWER_SIGNATURE.fullmatch((response.headers.get('X-Intellagents-Answer') or '').strip())
        data = response.read(Limit.ANSWER_BYTES + 1)
    if len(data) > Limit.ANSWER_BYTES:
        raise ValueError('The answer is larger than 1 MiB.')
    return status, data, given is not None and hmac.compare_digest(given.group(1), answer_signature(key, n, status, data))


# ---------- The service ----------

class Updater:
    """The service of one checkout, with 2 threads.
    - The poster polls every 5 s, and soon after each change of the job. A slow fetch or job never delays a poll.
    - The work thread makes the reports and the fetches, and runs the jobs. Only it writes the state file.
    - Tests replace `exit` and `sleep`, and call `stop()`."""

    def __init__(self, root, python=None, exit=hard_exit, sleep=time.sleep):
        self.root = Path(root)
        self.python = python or sys.executable
        self.exit, self.sleep = exit, sleep
        self.lock = threading.Condition()
        """Guards the job and the poll state, and wakes the poster after a change of the job."""
        self.job = None
        self.tail_sizes = []
        self.version = self.sent = self.posted = 0
        """`version` grows with each change of the job. `sent` and `posted` are the versions of the last poll and of the last signed 200."""
        self.answered = False
        self.running = False
        self.poll_failures = 0
        self.need_report = False
        self.offered = set()
        self.queue = queue.Queue()
        self.revision = None
        """The output of `git rev-parse HEAD UPSTREAM` at the last report. A new report goes out when it changes."""
        self.refused = None
        """The revision of a report that got a signed 400. `needReport` makes no new report until the revision changes."""
        self.pending = None
        """A report that did not reach the app yet."""
        self.report_failures = 0
        self.retry_at = 0.0
        self.stopping = threading.Event()

    def stop(self):
        self.stopping.set()
        with self.lock:
            self.lock.notify_all()
        self.queue.put(None)

    def start(self, config):
        """Load the last job. A job that started before the last change of the flags file (the last `up`) is dropped.
        A job that is still `running` failed, because the updater stopped during it."""
        try:
            flags_changed = flags_path(config.project).stat().st_mtime * 1000
        except OSError:
            flags_changed = None

        def change(state):
            job = state.get('job')
            if job and flags_changed is not None and job['startedAt'] < flags_changed:
                job = None
            if job and job['state'] == JobState.RUNNING:
                job.update(state=JobState.FAILED, finishedAt=clock(), error='The updater stopped during the update.')
            state['job'] = job
        self.job = update_state(config.project, change)['job']

    def serve(self):
        """Wait for `.env` and its key, load the last job, then run the 2 threads until the process ends."""
        config = read_config(self.root)
        if config is None:
            log(f'Waiting for {self.root / ".env"} with an {KEY_NAME} of 32 or more characters.')
        while config is None:
            self.sleep(CONFIG_SECONDS)
            config = read_config(self.root)
        self.start(config)
        threads = [threading.Thread(target=self.guarded, args=(loop,), daemon=True) for loop in (self.post_loop, self.work_loop)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()

    def guarded(self, loop):
        """Log an unexpected exception, wait 30 s, then end the whole process with code 0, so that the service manager starts it again."""
        try:
            loop()
        except (SystemExit, Exception):  # noqa: BLE001 — the service manager starts a fresh process
            log('Unexpected error. The updater ends and starts again.\n' + traceback.format_exc())
            self.sleep(CRASH_SECONDS)
            self.exit(0)

    # --- the poster ---

    def changed_job(self, save=False):
        """Call with `self.lock` held after each change of the job. It wakes the poster. `save` also writes the job to the state file."""
        self.version += 1
        self.lock.notify_all()
        if save:
            job = copy.deepcopy(self.job)
            update_state(project_of(self.root), lambda state: state.update(job=job))

    def wait_posted(self):
        """Wait up to 10 s until a poll with the newest job got a signed 200."""
        with self.lock:
            self.lock.wait_for(lambda: self.posted >= self.version or self.stopping.is_set(), POST_WAIT_SECONDS)

    def post(self, config, path, payload):
        """One signed request. Returns `(status, data)` of a signed JSON answer, or None when the app does not answer:
        an error, no answer within 10 s, an answer over 1 MiB, or an answer without a valid signature."""
        try:
            status, body, signed = send_signed(config.address, config.key, path, payload)
            if status == 401:
                log(f'The app refused a request with 401: {body.decode(errors="replace")[:200]!r}')
            return (status, json.loads(body)) if signed else None
        except Exception:  # noqa: BLE001 — C2: each failure counts as "the app does not answer"
            return None

    def poll_once(self):
        """Send one poll with the collector and the newest job, and act on the answer. Returns the seconds until the next poll.
        When the app does not answer: 5 s during a job, else 5 s that doubles for each failure, up to 60 s."""
        config = read_config(self.root)
        if config is None:
            return CONFIG_SECONDS
        with self.lock:
            job, version = copy.deepcopy(self.job), self.version
            self.sent = version
        answer = self.post(config, POLL_PATH, {'collector': {'version': installed_version()} if captures(config.project) else None, 'job': job})
        data = answer[1] if answer and answer[0] == 200 and isinstance(answer[1], dict) else None
        with self.lock:
            self.answered = data is not None
            if data is None:
                self.poll_failures += 1
                return POLL_SECONDS if self.running else min(POLL_SECONDS * 2 ** (self.poll_failures - 1), MAX_RETRY_SECONDS)
            self.poll_failures = 0
            self.posted = max(self.posted, version)
            self.lock.notify_all()
            self.need_report = self.need_report or data.get('needReport') is True
        request = data.get('request')
        if isinstance(request, dict) and request.get('id') and request['id'] not in self.offered:
            self.offered.add(request['id'])
            self.queue.put((request.get('kind'), request['id']))
        elif data.get('needReport') is True:
            self.queue.put(None)
        return POLL_SECONDS

    def post_loop(self):
        while not self.stopping.is_set():
            delay = self.poll_once()
            time.sleep(MIN_POLL_GAP_SECONDS)
            with self.lock:
                self.lock.wait_for(lambda: self.stopping.is_set() or (self.answered and self.version > self.sent),
                                   max(0.0, delay - MIN_POLL_GAP_SECONDS))

    # --- the work thread ---

    def work_loop(self):
        while not self.stopping.is_set():
            try:
                item = self.queue.get(timeout=WORK_SECONDS)
            except queue.Empty:
                item = None
            self.work_tick(item)

    def work_tick(self, item=None):
        """One step: a request, then a report when `HEAD` or `UPSTREAM` changed or the app asks for one, then a due timed fetch."""
        config = read_config(self.root)
        if config is None:
            return
        if item:
            kind, request_id = item
            if kind == 'check':
                self.fetch_and_report(config, request_id)
            elif kind == 'update':
                self.run_job(config, request_id)
        revision = self.current_revision()
        with self.lock:
            need, self.need_report = self.need_report, False
        stale = revision != self.revision or (need and self.pending is None and revision != self.refused)
        if stale and time.monotonic() >= self.retry_at and self.make_report():
            self.revision = revision
        self.deliver(config)
        attempt = fetch_info(read_state(config.project))['attemptAt']
        if config.check and self.answered and (attempt is None or clock() - attempt >= FETCH_EVERY_MS):
            self.fetch_and_report(config, None)

    def current_revision(self):
        try:
            result = git_run(self.root, 'rev-parse', 'HEAD', UPSTREAM, check=False)
        except (OSError, subprocess.SubprocessError):
            return self.revision
        return result.returncode, result.stdout

    def backoff(self):
        self.report_failures += 1
        self.retry_at = time.monotonic() + min(POLL_SECONDS * 2 ** (self.report_failures - 1), MAX_RETRY_SECONDS)

    def make_report(self, check_id=None, busy=False):
        """Build the report that goes out next. A failure is logged and waits like a failed send. Returns True for a new report."""
        try:
            report = build_report(self.root, check_id)
        except (SystemExit, Exception) as failure:  # noqa: BLE001 — C2: a failed report counts as "the app does not answer"
            log(f'The report failed: {first_line(failure)[:300]!r}')
            self.backoff()
            return False
        if busy:
            report['fetchError'] = LOCK_BUSY
        self.pending, self.report_failures, self.retry_at = report, 0, 0.0
        return True

    def deliver(self, config):
        """Send the pending report. A signed 400 is logged and drops it. Any other failure waits, then sends it again."""
        if self.pending is None or time.monotonic() < self.retry_at:
            return
        answer = self.post(config, REPORT_PATH, self.pending)
        if answer and answer[0] == 200:
            self.pending = None
        elif answer and answer[0] == 400:
            log(f'The app refused the report: {str(answer[1].get("error") if isinstance(answer[1], dict) else None)[:300]!r}')
            self.pending, self.refused = None, self.revision
        else:
            self.backoff()

    def fetch_and_report(self, config, check_id):
        """Fetch, then send a report. While another command holds the lock: skip a timed fetch, and send a check report with a note."""
        busy = False
        try:
            fetch_remote(self.root, config.project)
        except LockBusy:
            if check_id is None:
                return
            busy = True
        except (SystemExit, Exception) as failure:  # noqa: BLE001 — the report still goes out with the last fetch result
            log(f'The fetch failed: {first_line(failure)[:300]!r}')
        if self.make_report(check_id, busy):
            self.revision = self.current_revision()
            self.deliver(config)

    def run_job(self, config, job_id):
        """Post `running` first, run `./intellagents update`, end the job, send a report, then exit with code 0, so that the new code starts.
        Without the flags file the job fails, and the updater goes on."""
        with self.lock:
            self.running = True
            self.job = {'id': job_id, 'state': JobState.RUNNING, 'startedAt': clock(), 'finishedAt': None, 'steps': {},
                        'error': None, 'code': None, 'logTail': []}
            self.tail_sizes = []
            self.changed_job(save=True)
        self.wait_posted()
        flags = read_flags(config.project)
        if flags is None:
            self.end_job(JobState.FAILED, 'Run ./intellagents up once in a terminal.', None)
            with self.lock:
                self.running = False
            return
        code, failed = self.run_command(job_id, flags)
        if code:
            self.end_job(JobState.FAILED, failed or f'The update command ended with code {code}.', code)
        else:
            self.end_job(JobState.DONE, None, code)
        if self.make_report():
            self.deliver(config)
        self.wait_posted()
        self.exit(0)

    def end_job(self, state, error, code):
        with self.lock:
            self.job.update(state=state, finishedAt=clock(), error=error and error[:Limit.POLL_TEXT], code=code)
            self.changed_job(save=True)

    def run_command(self, job_id, flags):
        """Run the update command (`job_command`). Returns `(code, the message of the failed step or None)`.
        - stderr joins stdout, and `PYTHONUNBUFFERED=1` keeps the order of the lines. Bytes that are not UTF-8 become U+FFFD.
        - Each event line updates its step. Each other line goes to `logTail`."""
        events = cli()
        process = subprocess.Popen(job_command(self.python, self.root, flags),
                                   stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, cwd=str(self.root),
                                   env={**os.environ, 'INTELLAGENTS_UPDATER_JOB': job_id, 'PYTHONUNBUFFERED': '1'})
        failed = None
        with process.stdout:
            for raw in iter(lambda: process.stdout.readline(64 * 1024), b''):
                line = raw.decode('utf-8', 'replace').rstrip('\r\n')
                event = parse_event(line, events.EVENT_PREFIX)
                with self.lock:
                    if event is None:
                        self.add_log(line)
                        self.changed_job()
                        continue
                    step = event.pop('step')
                    if event['state'] == events.StepState.FAILED:
                        failed = event.get('message') or failed
                    self.job['steps'][step] = event
                    self.changed_job(save=True)
        return process.wait(), failed

    def add_log(self, line):
        """Add one line to `logTail` (with `self.lock` held): at most 200 lines of at most 500 characters, under 64 KiB as sent."""
        tail = self.job['logTail']
        tail.append(line[:Limit.LOG_LINE])
        self.tail_sizes.append(sent_size(tail[-1]))
        while len(tail) > Limit.LOG_LINES or 2 + sum(self.tail_sizes) + 2 * (len(tail) - 1) >= Limit.LOG_BYTES:
            tail.pop(0)
            self.tail_sizes.pop(0)


def job_command(python, root, flags):
    """The command of an update job. It prints the C1 event lines."""
    return [python, str(Path(root) / 'intellagents'), 'update', '--events', '--no-open', *flags]


def parse_event(line, prefix):
    """The C1 event of an event line with its long texts cut, or None for any other line."""
    try:
        event = json.loads(line[len(prefix):]) if line.startswith(prefix) else None
    except ValueError:
        return None
    if not isinstance(event, dict) or not isinstance(event.get('step'), str) or not isinstance(event.get('state'), str):
        return None
    for key in ('message', 'to'):
        if isinstance(event.get(key), str):
            event[key] = event[key][:Limit.POLL_TEXT]
    return event


def run(root):
    """`./intellagents updater`: the service. It never returns.
    - It exits only with code 0: after an update job, and 30 s after an unexpected exception. launchd starts it again only after code 0.
    - Python itself exits with code 2 when the checkout is gone. systemd then does not start it again."""
    stack.ENV_FILE = Path(root) / '.env'
    service = Updater(root)
    service.guarded(service.serve)
    hard_exit(0)


# ---------- The service manager ----------

def service_environment(service_path):
    """The environment of the service.
    - `PATH`: the `PATH` of the installing shell, then `service_path` (the `PATH` of the collector timer), without repeated entries.
    - `DOCKER_HOST` and `DOCKER_CONTEXT` when they are set, and `GIT_TERMINAL_PROMPT=0`.
    - Linux only: `SSH_AUTH_SOCK` when it is under `$XDG_RUNTIME_DIR`, because only that path stays the same after a new login."""
    entries = (os.environ.get('PATH', '') + ':' + service_path).split(':')
    environment = {'PATH': ':'.join(dict.fromkeys(entry for entry in entries if entry))}
    environment.update({name: os.environ[name] for name in ('DOCKER_HOST', 'DOCKER_CONTEXT') if os.environ.get(name)})
    sock, runtime = os.environ.get('SSH_AUTH_SOCK'), os.environ.get('XDG_RUNTIME_DIR')
    if platform.system() != 'Darwin' and sock and runtime and os.path.realpath(sock).startswith(os.path.realpath(runtime) + os.sep):
        environment['SSH_AUTH_SOCK'] = sock
    environment['GIT_TERMINAL_PROMPT'] = '0'
    return environment


def systemd_quote(text, dollar):
    """A double-quoted systemd value: quotes and backslashes escaped, and `%` as `%%`.
    `dollar` (ExecStart) also turns `$` into `$$`. systemd does not expand `$` in `Environment=`."""
    text = text.replace('\\', '\\\\').replace('"', '\\"').replace('\n', '\\n').replace('%', '%%')
    return '"' + (text.replace('$', '$$') if dollar else text) + '"'


def service_call(*args):
    """One call of the service manager that must work. Raises SystemExit with the first error line."""
    result = subprocess.run(list(args), stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=COMMAND_SECONDS)
    if result.returncode:
        detail = first_line(result.stderr) or first_line(result.stdout)
        raise SystemExit(f'{" ".join(args)} ended with code {result.returncode}' + (f': {detail}' if detail else '.'))


def quiet_call(*args):
    """One call of the service manager whose failure does not matter."""
    with contextlib.suppress(OSError, subprocess.SubprocessError):
        subprocess.run(list(args), stdin=subprocess.DEVNULL, capture_output=True, timeout=COMMAND_SECONDS)


def service_args(root):
    """`(script, argument)` that start the updater of `root`."""
    return str(Path(root) / 'intellagents'), 'updater'


def install(root, project, restart=True):
    """Write the service of this install and, with `restart`, start it again. A failure raises. `up` then prints a note and goes on.
    - Linux: a systemd user unit and `daemon-reload`. With `restart`: `enable --now` and `restart`.
    - macOS: a launchd agent. With `restart`: `bootout` (its error does not matter) and `bootstrap`.
    - An update job calls it with `restart` false from inside the running updater. The new unit applies when the updater starts again."""
    idb = load('bin/idb')
    python, environment = idb.stable_python(), service_environment(idb.SERVICE_PATH)
    script, command = service_args(root)
    if platform.system() == 'Darwin':
        path, log_file = plist_path(project), str(Path.home() / f'Library/Logs/{project}-updater.log')
        path.parent.mkdir(parents=True, exist_ok=True)
        (Path.home() / 'Library/Logs').mkdir(parents=True, exist_ok=True)
        path.write_bytes(plistlib.dumps({'Label': f'local.{project}.updater', 'ProgramArguments': [python, script, command],
                                         'EnvironmentVariables': environment, 'RunAtLoad': True, 'KeepAlive': {'SuccessfulExit': True},
                                         'StandardOutPath': log_file, 'StandardErrorPath': log_file}))
        if restart:
            quiet_call('launchctl', 'bootout', f'gui/{os.getuid()}', str(path))
            service_call('launchctl', 'bootstrap', f'gui/{os.getuid()}', str(path))
        return
    path = unit_path(project)
    lines = ['[Unit]', f'Description=The intellagents updater of {project.replace("%", "%%")}', '', '[Service]',
             f'ExecStart={systemd_quote(python, True)} {systemd_quote(script, True)} {command}',
             'Restart=always', 'RestartSec=5', 'RestartPreventExitStatus=2']
    lines += [f'Environment={systemd_quote(f"{name}={value}", False)}' for name, value in environment.items()]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text('\n'.join(lines + ['', '[Install]', 'WantedBy=default.target']) + '\n')
    service_call('systemctl', '--user', 'daemon-reload')
    if restart:
        service_call('systemctl', '--user', 'enable', '--now', path.name)
        service_call('systemctl', '--user', 'restart', path.name)


def remove(project):
    """Stop and remove the service of `project`, and delete its 2 state files. A failure of the service manager does not matter."""
    if platform.system() == 'Darwin':
        quiet_call('launchctl', 'bootout', f'gui/{os.getuid()}', str(plist_path(project)))
        plist_path(project).unlink(missing_ok=True)
    else:
        quiet_call('systemctl', '--user', 'disable', '--now', unit_path(project).name)
        unit_path(project).unlink(missing_ok=True)
        quiet_call('systemctl', '--user', 'daemon-reload')
    flags_path(project).unlink(missing_ok=True)
    state_path(project).unlink(missing_ok=True)
