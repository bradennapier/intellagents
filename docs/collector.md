# The collector

The collector is one Python file, `bin/idb`. It reads the history files that Claude Code and Codex write on your computer and sends each line to the local database. `./intellagents up` installs it and turns it on.

- It uses the Python standard library only. Python 3.9 or later works. Python 3.14 or later also reads compressed (`.jsonl.zst`) Codex files.
- It never changes a history file. It only reads them.
- It never runs inside a session, so it never slows one down.

## What it reads

| Source               | Files                                                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Claude Code          | `~/.claude*/projects/**/*.jsonl`, with subagent and Workflow agent files below `subagents/`                           |
| Codex                | `~/.codex/sessions/**` and `~/.codex/archived_sessions/`                                                              |
| T3 Code              | Session titles, worktrees and agent links from its SQLite database, read-only                                         |
| Claude Desktop (Mac) | Code-tab titles, and Cowork transcripts below `~/Library/Application Support/Claude/local-agent-mode-sessions/`       |
| Telemetry (optional) | Cost, tool time, permission decisions, API errors and lines changed, sent by Claude Code and Codex over OpenTelemetry |

<details>
<summary><b>📦 What the database keeps from each source</b></summary>

| Data                                          | Where it comes from                                                                                                                                                |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Messages, thinking, tool calls and results    | Transcript files. Encrypted thinking is marked with its size.                                                                                                      |
| Tokens per request                            | Transcript usage, counted once per request                                                                                                                         |
| Session titles                                | T3 Code first, then Claude Desktop, then the first useful prompt                                                                                                   |
| Project, repository, worktree, folder, branch | The session folder, its Git remote and the branch in the transcript. A deleted worktree still gets a project from its path.                                        |
| Tickets                                       | Linear-style IDs (`ENG-1234`) in the branch or worktree name. Set your prefixes on the **Projects** page. Mentions in prompts are kept apart as `ticket_mentions`. |
| Pull requests                                 | GitHub PR links in the session (`owner/repo#123`)                                                                                                                  |
| Session tree                                  | Subagents, Workflow runs, Codex child threads and T3 Code delegations (`idb.links`)                                                                                |
| Workflow journal                              | Agent start, result and failure records of each run (`idb.workflow_events`)                                                                                        |
| Shell commands                                | One row per command, with the program, subcommand, exit code and run time (`idb.shell_commands`)                                                                   |
| Machine                                       | The Tailscale name of the computer when Tailscale runs, else its short host name                                                                                   |

The main tables are `idb.parts` (one row per content part), `idb.usage_unique` (one row per model request) and `idb.sessions` (one row per session or subagent). `idb.raw_lines` keeps every original line, so `./intellagents rebuild` can always rebuild the other tables.

</details>

## How it runs

1. A timer starts `idb sweep` every 60 seconds at idle CPU and disk priority. Linux uses the systemd user timer `intellagents-sweep.timer`. macOS uses the launchd agent `local.intellagents.sweep`, which runs as a background process.
2. Claude Code `Stop` and `SessionEnd` hooks run `~/.local/share/intellagents/collector kick`. That asks the timer for one extra sweep, so a reply shows up within seconds. The hook exits at once and prints nothing. The app does not show the records of these hooks, also not the records of a collector at `~/.local/share/intelligents-db/idb`. So their failures do not show either. Every other hook shows.
3. The sweep reads only new lines. It keeps an offset for each file in `~/.local/state/intellagents/`.
4. When the database is down, nothing is lost. The files are the queue. The next sweep continues from the stored offsets.

The first sweep imports all your history. A file older than 14 days is read again only by `idb backfill` or `idb reconcile --fix`.

<details>
<summary><b>🔒 Where it may send data</b></summary>

- The address in `~/.config/intellagents/client.json` (`db_url`). `./intellagents up` sets it to `http://127.0.0.1:<port>`.
- A local address (`127.0.0.1`, `::1` or `localhost`) is always allowed.
- Any other address is allowed only when Tailscale runs and the name resolves to Tailscale addresses only. This keeps the password and your transcripts off other networks. Multi-computer import over Tailscale comes in a later release.
- The ingest password is in `~/.config/intellagents/ingest.env` (mode 0600). The `ingest` database user can insert lines and read file offsets. It cannot read any transcript text.

</details>

<details>
<summary><b>📡 What telemetry changes</b></summary>

With telemetry on (the default), `capture on` adds OpenTelemetry settings to two files:

- `~/.claude/settings.json`: the `env` block for Claude Code.
- `~/.codex/config.toml`: the `[otel]` table for Codex.

Both send to the local collector at `http://127.0.0.1:<port>`. A running session keeps its old settings until it restarts. `idb capture off` restores the settings that it changed. To keep both files unchanged, run `./intellagents up --no-telemetry`. Cost and permission charts then stay empty.

Claude Code and Codex send telemetry to one address only. So the collector changes the settings of a tool only when they are not set or are its own:

| Tool        | The collector changes the settings when                                                            | Else                                                                                                                                                   |
| ----------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude Code | `env` has no `OTEL_EXPORTER_OTLP_*` key, or each such key holds the value that the collector wrote | It leaves `env` as it is. When another address is set, it removes `OTEL_EXPORTER_OTLP_HEADERS` when that key holds the ingest password of this install |
| Codex       | The `[otel]` table has no `endpoint` value, or only the endpoint that the collector wrote          | It leaves the table as it is                                                                                                                           |

- `capture on` and `capture off` use the same rule. The hooks and the history import work in each case.
- `~/.local/state/intellagents/restore.json` keeps a SHA-256 hash of each value that the collector wrote, not the value.
- When a tool sends telemetry to another address, `capture on` prints a note with the scheme, host and port of that address. `idb capture status` shows `another address`.
- When this Python cannot read `config.toml`, the collector does not change Codex, and `idb capture status` shows `not checked`. Python before 3.11 has no TOML reader. Python before 3.15 reads TOML 1.0 only, but Codex reads TOML 1.1.

To move the telemetry of a tool to this install, remove the other setting first, for example with the `capture off` command of the other collector. Then run `./intellagents up`.

</details>

<details>
<summary><b>🧹 Settings that can stay after capture off</b></summary>

- You change the address of this collector by hand, or remove it. The next `capture on` or `capture off` removes `OTEL_EXPORTER_OTLP_HEADERS`, because it holds the ingest password of this install and Claude Code sends it to every address. The other keys of this collector stay. Remove them by hand.
- You change a key that is not an address, for example `OTEL_EXPORTER_OTLP_PROTOCOL`, and the address of this collector stays. `capture off` then keeps all keys of this collector, also the ingest password. After `./intellagents uninstall`, Claude Code sends to a port where no collector runs. Remove the keys by hand.
- A collector without this rule can record the values of this collector as its originals, and write them back later.
- A collector without this rule writes the values of this collector back after `capture off` removed its records. This collector then sees its own address as another address. Remove its keys by hand, then run `./intellagents up`.
- You change a setting after `capture on`, but you set no other address. `capture off` then writes back each original value, and your change goes. Examples: `OTEL_LOG_USER_PROMPTS=1`, or a Codex `[otel]` table with no endpoint in place of the table of this collector.
- Another endpoint is added inside the Codex table of this collector. The table then counts as another address, and the table and its ingest password stay after `capture off`. When the ingest password is in the headers of an exporter with another address, a note asks you to remove it by hand.
- This Python cannot read `config.toml` at `capture off` or `./intellagents uninstall`. The Codex table of this collector and its ingest password then stay, and Codex sends to a port where no collector runs. The note says so. Remove the table by hand, or run `capture off` again with a Python that can read the file.
- Before each change, `capture on` and `capture off` copy `settings.json` and `config.toml` to `~/.local/state/intellagents/backups/<time>/`. Each time folder has mode 0700. When the files hold the token of another collector, the copies hold it too.

</details>

## Commands

Run `./intellagents status` for a summary. For details, use the installed collector at `~/.local/share/intellagents/collector`, or `python3 bin/idb` from the project folder. `idb` in the table means either of them.

| Command                           | What it does                                                                         |
| --------------------------------- | ------------------------------------------------------------------------------------ |
| `idb capture status`              | Shows what is on, the hooks and the last sweep                                       |
| `idb doctor`                      | Checks the address, the password, the timer, the hooks and the last sweep            |
| `idb capture off`                 | Removes the timer and the hooks, and restores the telemetry settings that it changed |
| `idb backfill`                    | Runs one sweep with no age limit                                                     |
| `idb reconcile`                   | Checks that the database has every line of every local history file                  |
| `idb reconcile --fix`             | Sends each file with a gap again from the start, then checks again                   |
| `idb reconcile --stored`          | Checks that every file the database has for this computer still exists here          |
| `idb resend --path-contains TEXT` | Sends matching files again on the next sweep, for example one session ID             |

<details>
<summary><b>✅ Check that nothing is missing</b></summary>

`idb reconcile` compares each local history file with the database. It reads the files at idle priority. It asks the database only for offsets and line counts, through the view `idb.file_progress`.

| Result       | Meaning                                                    |
| ------------ | ---------------------------------------------------------- |
| `ok`         | The database has every whole line of the file              |
| `pending`    | The next sweep sends the new lines                         |
| `missing`    | The database has no line of a file that the collector sent |
| `holes`      | The database has fewer lines than the file                 |
| `behind`     | The database stops before the last line of the file        |
| `unreadable` | The collector cannot read the file                         |

The exit code is 0 when each file is `ok` or `pending`, 1 when a gap remains, and 2 when the check cannot run. `--fix` resends each file with a gap. A line sent twice is safe: the database merges rows with the same computer, file and offset.

</details>
