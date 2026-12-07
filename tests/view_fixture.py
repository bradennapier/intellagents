"""Helpers for the tests of the view keys (scripts/stack.py view_keys).

- `fake_format` stands in for `clickhouse format --multiquery --oneline`: it removes comments, joins white space and gives one line for each statement.
- `real_format_command` runs the real formatter in a throwaway container, never in an install. `docker_formatter_problem` says why it cannot run.
"""
import subprocess

IMAGE = 'clickhouse/clickhouse-server:26.11.5.8'
"""The ClickHouse image of compose.yaml. The real-formatter tests use exactly this version."""


def fake_format(text):
    """Remove `--` and `/* */` comments, join the white space and split on `;` outside strings. Each statement ends with `;`."""
    statements, current, i, quote = [], [], 0, None
    while i < len(text):
        char = text[i]
        if quote:
            current.append(char)
            if char == '\\' and i + 1 < len(text):
                current.append(text[i + 1])
                i += 1
            elif char == quote:
                quote = None
        elif char in "'`\"":
            quote = char
            current.append(char)
        elif text.startswith('--', i):
            i = text.find('\n', i) if '\n' in text[i:] else len(text)
            continue
        elif text.startswith('/*', i):
            end = text.find('*/', i + 2)
            i = len(text) if end < 0 else end + 2
            current.append(' ')
            continue
        elif char == ';':
            statement = ' '.join(''.join(current).split())
            if statement:
                statements.append(statement + ';')
            current = []
        else:
            current.append(char)
        i += 1
    rest = ' '.join(''.join(current).split())
    if rest:
        statements.append(rest)
    return statements


def real_format_command():
    """The command of the real formatter, in a throwaway container with no data."""
    return ['docker', 'run', '--rm', '-i', '--entrypoint', 'clickhouse', IMAGE, 'format', '--multiquery', '--oneline']


def docker_formatter_problem():
    """None when docker can start the formatter image, else the reason as a short text."""
    try:
        result = subprocess.run(['docker', 'run', '--rm', '--entrypoint', 'clickhouse', IMAGE, '--version'], capture_output=True, text=True, timeout=120)
    except (OSError, subprocess.TimeoutExpired) as failure:
        return f'docker cannot start {IMAGE}: {failure}'
    if result.returncode:
        return f'docker cannot start {IMAGE}: {result.stderr.strip()[:200]}'
    return None
