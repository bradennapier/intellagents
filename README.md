> [!NOTE]
> **Preview.** intellagents started as a personal tool, built over many agent sessions. Expect rough edges and changes between versions. Multi-computer import over Tailscale is in the code, but it is not on in this version.

<div align="center">

<img src="docs/images/logo.svg" width="64" height="64" alt="">

# intellagents

**Every Claude Code, Codex, Antigravity and Pi session you ever ran, searchable and charted, on your own computer.**

[![Mac and Linux](https://img.shields.io/badge/runs_on-Mac_%7C_Linux-1f6feb)](#-quick-start)
[![Docker](https://img.shields.io/badge/needs-Docker-2496ed)](docs/setup.md#requirements)
[![Local only](https://img.shields.io/badge/data-stays_on_your_computer-2ea043)](#-privacy)
[![Agents](https://img.shields.io/badge/reads-Claude_Code_%C2%B7_Codex_%C2%B7_T3_Code_%C2%B7_Antigravity_%C2%B7_Pi-8957e5)](docs/collector.md)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

<img src="docs/images/home.png" alt="The Home screen with totals for a custom date range (25 sessions, 235 tool calls, 16 tool errors, 6.96 dollars of cost), fresh tokens per day split by model, and the cache hit rate." width="900">

_It's intelligence for your agents: **intell**igence + **agents** = **intellagents**!_<br>
<sub>Yes its a pun, spellcheck filed a complaint. We overruled it.</sub>

</div>

---

intellagents reads the history files that your coding agents already write, keeps every message, thought and tool call in a local database, and gives you an app to find, read, compare and chart all of it. Setup is one command.

## 🚀 Quick start

```sh
git clone https://github.com/bradennapier/intellagents.git
cd intellagents
./intellagents up
```

Your browser opens. Choose a password, and your history starts to appear. Your history never leaves your computer. The updater checks for new versions with `git fetch`.

- **Want to look first?** Run `./intellagents demo` to open a separate copy with invented sessions.
- **Prefer an agent?** Tell Claude Code or Codex: _"Read AGENTS.md and set up intellagents for me."_
- **Needs:** Docker (Docker Desktop or OrbStack on a Mac), Python 3.9 or later, and Git.
- **Disk:** About 2 GB for the images. The first import also needs free space of about three quarters of your agent history size for some minutes. The database is smaller after that. See [Requirements](docs/setup.md#requirements).

## ✨ What you get

|                           |                                                                                                                                                                                                                             |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🔎 **Find anything**      | Search every prompt, reply, thought, tool call and shell command, across every project.                                                                                                                                     |
| 📖 **Read any session**   | Four views of each session: the **Transcript** with every tool call, result and thought, the **Run trace** with where the time went, the **Hooks** that ran and what each one does, and a **Media** gallery of every image. |
| 🌳 **See the whole run**  | Claude and Codex subagents, Workflow agents and continued sessions as one tree and timeline: who did what, when, for how long, at what cost.                                                                                |
| 📈 **Chart your work**    | Tokens, cost, requests, tool errors and sessions per day or week, split by model, project, agent or machine, against the previous period.                                                                                   |
| ⚖️ **Compare**            | Any metric grouped by project, model, tool, branch, ticket and more, and split by a second dimension.                                                                                                                       |
| 🤖 **Ask**                | An agent that answers questions about your history with SQL and builds dashboards for you.                                                                                                                                  |
| 📊 **Dashboards and SQL** | Save charts, write your own ClickHouse SQL, and share links to any view.                                                                                                                                                    |
| 🔒 **Private by default** | One local account, ports on `127.0.0.1` only, and no outside service unless you connect one. The only other call is the update check (`git fetch`).                                                                         |

## 🖼️ Gallery

<table>
<tr>
<td colspan="2"><img src="docs/images/tree.png" alt="A session tree with 21 rows: a Claude Code main session, Claude Code and Codex subagents (one Codex agent with two Codex children of its own), two Workflow runs and a continued session, each with a bar on a shared timeline of 3 hours."><br><b>Follow every agent.</b> Claude Code and Codex subagents, Workflow runs and continued sessions on one timeline. Select a row to see its tokens, errors, prompt and reply.</td>
</tr>
<tr>
<td width="50%"><img src="docs/images/session.png" alt="A transcript: a type check fails with two TypeScript errors, then the agent's thinking, two edits with line counts, two hook runs and the next test run."><br><b>Read a session.</b> The <b>Transcript</b> view shows each command, its output, exit code and run time, with thinking, edits and hooks in line. Find in this transcript jumps to any match.</td>
<td width="50%"><img src="docs/images/media.png" alt="The Media view of a session: three pasted checkout mockups in the main session, and screenshots from its subagents."><br><b>See every image.</b> The <b>Media</b> view collects each screenshot that you pasted or that an agent read, grouped by the session or subagent that holds it.</td>
</tr>
<tr>
<td><img src="docs/images/trends.png" alt="Charts of four token types per day, each split by model, with totals for the period."><br><b>Spot trends.</b> Pick a metric, day or week, and a split.</td>
<td><img src="docs/images/compare.png" alt="A bar chart of cost by project, split by model, above a table of cost, requests and tokens."><br><b>Compare slices.</b> Group by one dimension and split by another.</td>
</tr>
<tr>
<td><img src="docs/images/search.png" alt="Search results for dark mode, grouped by session, with the match highlighted in a prompt and in a tool input."><br><b>Search everything.</b> Prompts, replies, thinking and tool input and output, grouped by session.</td>
<td><img src="docs/images/sessions.png" alt="The session list with titles, summaries, tickets, pull request links and token columns."><br><b>Browse sessions.</b> Each row has its summary, ticket, PR, machine and token use. Sort by any column.</td>
</tr>
</table>

<details>
<summary><b>🧭 A tour of every screen</b></summary>

| Screen              | What it shows                                                                                                                                                                                                                                                                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Home**            | Totals for the period against the period before, usage per day, cache use, the top models, agents, projects and tools, a weekday-by-hour heatmap, and the newest or largest sessions.                                                                                                                                                                      |
| **Sessions**        | Every session with its title, project, branch, models, subagent count, tokens and cost. Sort, filter, tag and group subagents under their parent.                                                                                                                                                                                                          |
| **Session**         | Four views: **Transcript** (every event and tool call, with an events rail to jump between them), **Run trace** (runs, steering and where the time went), **Hooks** (each hook that ran or is active, with its source, runs and analysis) and **Media** (every image and file of the session and its subagents). The **Session tree** opens over any view. |
| **Search**          | Full-text search over prompts, replies, thinking, tool input and tool output.                                                                                                                                                                                                                                                                              |
| **Trends**          | Any of 17 metrics per day or week, split by model, project, agent, machine and more, with the biggest movers.                                                                                                                                                                                                                                              |
| **Compare**         | Any metric grouped by one of 16 dimensions and split by another, with distributions.                                                                                                                                                                                                                                                                       |
| **Projects**        | Each repository with its sessions and its ticket and pull request links.                                                                                                                                                                                                                                                                                   |
| **Queries and SQL** | More than 40 saved queries with charts, and a SQL editor with automatic charts.                                                                                                                                                                                                                                                                            |
| **Dashboards**      | Panels from your own SQL, with time and filter variables. Ask can build them for you.                                                                                                                                                                                                                                                                      |
| **Ask**             | A chat agent with read access to your history. It can save tags, notes and dashboards.                                                                                                                                                                                                                                                                     |

The filter bar at the top applies to every screen: time range, project, machine, agent, client, model, ticket and pull request.

</details>

<details>
<summary><b>⚙️ What <code>./intellagents up</code> does</b></summary>

1. Checks Docker, then writes `.env` with free ports, random passwords and your time zone.
2. Builds the app and starts three containers: ClickHouse, an OpenTelemetry collector and the app.
3. Applies the database schema.
4. Installs the collector, a small Python script that runs every 60 seconds and reads new lines from your agents' history files.
5. Installs the updater, a small service that checks for new versions every 6 hours.
6. Rebuilds the views whose definition changed.
7. Finds the projects in your history. A new install stores no session until you choose projects in the setup dialog of the first sign-in.
8. Prints a one-time setup link and opens your browser.

Run it again any time. It keeps your settings and data. Details: [setup and management](docs/setup.md).

</details>

<details>
<summary><b>📥 What it collects, and what it never touches</b></summary>

It reads:

- **Claude Code** transcripts in `~/.claude/projects`, including subagents and Workflow runs.
- **Codex** sessions in `~/.codex/sessions` and `~/.codex/archived_sessions`.
- **Antigravity** (`agy`) transcripts in `~/.gemini/antigravity-cli` and in the Antigravity profiles of T3 Code.
- **Pi** sessions in `~/.pi/agent/sessions`, from the terminal and from T3 Code.
- **T3 Code** and **Claude Desktop** titles and links, read-only.
- **Telemetry** from Claude Code and Codex (cost, permission decisions, API errors), if you allow it.

It never:

- Changes or deletes a history file.
- Runs inside a session or slows one down.
- Sends data to any address other than your local database. The updater, not the collector, runs `git fetch`.

To collect telemetry, it adds settings to `~/.claude/settings.json` and `~/.codex/config.toml`. When a tool already sends telemetry to another address, it leaves the settings of that tool as they are and prints a note. There is one exception. When Claude Code has another address, it removes the ingest password of this install (`OTEL_EXPORTER_OTLP_HEADERS`) from the Claude Code settings. `./intellagents up --no-telemetry` skips this. Details: [the collector](docs/collector.md).

</details>

<details>
<summary><b>🤖 Connect Ask to a model</b></summary>

Ask needs a model API that speaks the OpenAI format. Run `./intellagents ask` and enter the address and key. You can also add providers in **Settings → AI providers**, and choose the model of each AI feature in **Settings → AI features**.

| Provider                                                                                                            | Address                     |
| ------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) (uses your Claude, ChatGPT or Antigravity subscription) | `http://localhost:8317`     |
| [OpenRouter](https://openrouter.ai)                                                                                 | `https://openrouter.ai/api` |
| [Ollama](https://ollama.com) (local models)                                                                         | `http://localhost:11434`    |

Then ask things like _"Which project had the most failed tests last week?"_ or _"Make a dashboard of daily cost by model."_ Details: [Connect Ask](docs/setup.md#connect-ask).

</details>

<details>
<summary><b>🔐 Privacy</b></summary>

- Your sessions can hold passwords, keys and private code. intellagents keeps them on your computer.
- All ports listen on `127.0.0.1`. Other computers on your network cannot connect.
- The app has one account. You set its password with a one-time link. Add a passkey in **Settings**.
- The collector sends lines only to the local database, with a password that can insert but cannot read.
- The updater runs `git fetch` on the upstream remote of your checkout every 6 hours while the app answers. It sends no history. **Check for updates** and **Update now** also fetch. `INTELLAGENTS_UPDATE_CHECK=off` in `.env` stops the timed fetch only. An owner account can start an update on your computer. The update runs `./intellagents update` and nothing else.
- Ask sends your question and the query results it needs to the model provider that you choose. Ask is off until you connect one.
- Hook analysis runs only when an owner clicks **Analyze** on the **Hooks** tab of a session, or **Analyze N hooks** in **Settings → Hook analysis**. It needs a hook analysis model in **Settings → AI features**. Each analysis sends the facts of one hook to that provider: the command, the settings, the sources and their paths, the event, the trigger rules and the run counts. Never hook output. Two copies of one hook share one analysis. The script text goes only when the **Send script text** switch in **Settings → Hook analysis** is on (off by default). Only an owner account can start an analysis or change this setting: the one account of a local install, or an account whose sign-in email is on `ownerEmails` when you use sign-in providers ([docs/sign-in.md](docs/sign-in.md)). Before the call, the server replaces literal secret values, such as header values, URL credentials and token-like strings, with `(hidden)`.
- When **Settings → AI features** sets a model for session titles and summaries, a job sends the first 3 prompts and the last answer of each new session to that provider once, cut to 1,500 and 3,000 characters, with literal secret values replaced by `(hidden)`. The job writes titles only. By default it titles only the sessions with no title. Each project can turn titles off on the **Projects** page. **Write summary** on a session page sends the same text of that session, and only when an owner clicks it. **Write summary** on the **Projects** page sends the names, counts, titles and summaries of a project, not its transcripts.
- The collector also stores the hook settings of Claude Code and Codex and the text of each hook script (up to 128 KiB, files that look like scripts only). Ask chat and agent tokens can read this text like other stored data.

</details>

<details>
<summary><b>🧰 Commands</b></summary>

| Command                                 | What it does                                                                                  |
| --------------------------------------- | --------------------------------------------------------------------------------------------- |
| `./intellagents up`                     | Start everything and import your history                                                      |
| `./intellagents demo`                   | Start a separate copy with invented sessions (`--remove` deletes it)                          |
| `./intellagents status`                 | Show the containers and the collector                                                         |
| `./intellagents open`                   | Open the app in your browser                                                                  |
| `./intellagents ask`                    | Connect Ask to a model provider                                                               |
| `./intellagents reset-password`         | Print a new one-time link to set a new password                                               |
| `./intellagents logs [app\|db\|ingest]` | Follow the logs                                                                               |
| `./intellagents update`                 | Get the latest version and restart. The app has an update button for this.                    |
| `./intellagents stop`                   | Stop the containers. Your data stays. The updater service stays on.                           |
| `./intellagents uninstall`              | Remove the collector, the updater and the containers (`--delete-data` also deletes your data) |

</details>

<details>
<summary><b>🏗️ How it works</b></summary>

```mermaid
flowchart LR
    files["History files of Claude Code, Codex, T3 Code, Antigravity and Pi"] --> collector["Collector (bin/idb), every 60 seconds"]
    agents["Claude Code and Codex telemetry"] --> otel["OpenTelemetry collector"]
    collector --> db[("ClickHouse")]
    otel --> db
    db --> app["intellagents app"]
    app --> browser["Your browser"]
    app -. "optional" .-> model["Model provider for Ask"]
    updater["Updater service on the host"] <--> app
    updater -- "git fetch, every 6 hours" --> remote["Upstream git remote"]
```

- **Collector** (`bin/idb`): standard-library Python. It reads new lines and keeps an offset per file, so nothing is lost when the database is down.
- **Updater** (`scripts/updater.py`): a service of your user (systemd or launchd). It runs `git fetch` and starts `./intellagents update` when an owner account asks. It does not fetch while the app does not answer.
- **ClickHouse** keeps every original line in `idb.raw_lines`. Materialized views split the lines into parts, requests, agents, links and shell commands.
- **The app** is a Node server (`explorer/`) and a React app (`app/`). Saved queries live in `queries/` as plain SQL.

</details>

<details>
<summary><b>🗺️ Roadmap</b></summary>

- **More computers.** Send the history of a laptop and a desktop to one install over Tailscale. The collector already refuses any address that is not local or on your tailnet.
- **Deeper charts.** Split, group and metric choices on every chart, including dashboards.
- **Ready-made images**, so the first start takes seconds instead of a build.

</details>

## 🤝 Contribute

Read [CONTRIBUTING.md](CONTRIBUTING.md). Use invented data in every issue, test and screenshot. `./intellagents demo` gives you some.

## 📄 License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
