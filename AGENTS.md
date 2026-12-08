# Agent guide

This file is for coding agents. Claude Code reads it through `CLAUDE.md`.

## Set up intellagents for a user

The user wants their own Claude Code and Codex history in the app on this computer.

1. Check the requirements. Run `docker info`, `docker compose version` and `python3 --version` (3.9 or later). If Docker is missing, tell the user which app to install: Docker Desktop or OrbStack on a Mac, Docker Engine with the Compose plugin on Linux. Stop until it runs.
2. Ask one question: "Do you want Claude Code and Codex telemetry (cost and permission charts)? It adds settings to `~/.claude/settings.json` and `~/.codex/config.toml`." Use `--no-telemetry` for no. When a tool already sends telemetry to another address, `up` does not change the settings of that tool and prints a note. There is one exception. When Claude Code has another address, `up` removes the ingest password of this install (`OTEL_EXPORTER_OTLP_HEADERS`) from its settings. When Codex sends the password to another address, a note says to remove it by hand. Give the note to the user.
3. Run `./intellagents up --no-open` (add `--no-telemetry` if needed). The first run builds the app image. Expect a few minutes.
4. Give the user the setup link that the command prints. It works once. The user opens it and chooses a password. Do not open it yourself, and do not put it in a file. After the password, a setup dialog asks which projects to store. Until the user chooses, the collector stores no session.
5. Run `./intellagents status`. Report the address, the container health and the collector state.
6. Optional: if the user wants Ask, follow [Connect Ask](docs/setup.md#connect-ask). The user types the API key. Never ask for it in chat.

If a step fails, run `./intellagents logs` or `python3 bin/idb doctor`, and use [Troubleshooting](docs/setup.md#troubleshooting). Do not change files outside this folder, except through `./intellagents` and `bin/idb`.

To show the app without the user's history, run `./intellagents demo`. It uses invented sessions in separate containers.

## Rules for changes to this project

- **Private data.** Sessions can hold passwords, keys, customer data and private code. Use invented data in tests, fixtures, screenshots and bug reports. `scripts/demo/make-demo-home.py` writes invented history.
- **Same route as the user.** Test a change through the screen or command a person uses. For a bug, reproduce it with invented data first.
- **Layout.** `explorer/` is the Node server. `app/` is the React app and the Ask server module (`app/server`). `queries/` holds the saved SQL. `stack/` holds the ClickHouse users, the OpenTelemetry collector settings and the schema. `bin/idb` is the collector. `intellagents` and `scripts/stack.py` manage an install.
- **Schema changes.** Put them in `stack/sql/`. `./intellagents migrate` applies every file again, so each statement must be safe to repeat. `./intellagents up` rebuilds the views whose definition changed. After a change to `stack/sql/mv/`, run `up`. Run `./intellagents rebuild` for a full refill.
- **Checks.** Run the checks in [CONTRIBUTING.md](CONTRIBUTING.md) before you finish.
- **Writing.** Use ASD-STE100 Simplified Technical English in docs, screens, messages and comments: short sentences, active voice, one instruction per sentence, one name for each thing. The `asd-ste100` skill applies the rules.

## Agent skills

The skills are in `.agents/skills/<name>/SKILL.md`. Codex reads that folder. `.claude/skills` (for Claude Code) and `.codex/skills` are relative links to it. Change a skill only in `.agents/skills/`. `tests/test_agent_skills.py` checks the links and the front matter of each skill.

| Skill            | Use it for                                                                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `simplespec`     | One issue and one PR. It writes one `SPEC.md`, gets a fresh reviewer to approve it, then makes the change.                                                |
| `superspec-mini` | A bounded change with real risk, for example a deletion or a change to shared code. Its routing table picks the tier. Start here when you are not sure.   |
| `superspec`      | Large work, for example a schema migration in `stack/sql/` or work that needs more than one PR.                                                           |
| `gather-context` | Read an issue, a PR or a task and its linked sources, and write a neutral `CONTEXT.md`. The spec skills run it first.                                     |
| `asd-ste100`     | Write docs, screens, messages, comments and specs in ASD-STE100. Do not add the ASD-STE100 dictionary to the repository: ASD does not allow copies of it. |

- **Specs.** The spec skills write each spec to `docs/specs/<spec-name>/`. Commit the spec files with the work, on the same branch. They are public: read [docs/specs/README.md](docs/specs/README.md) first.
- **Routing.** The routing table in `.agents/skills/superspec-mini/SKILL.md` decides between no spec, `simplespec` or `superspec-mini`, and `superspec`. The rows above give examples only. A small change with no ambiguity needs no spec.
- **Optional tools.** `superspec` can keep its task graph in the `dex` CLI when `command -v dex` finds it. Without `dex`, the task table in `05-EXEC.md` is the task graph. No check needs `dex`.
