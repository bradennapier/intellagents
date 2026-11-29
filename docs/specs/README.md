# Specs

This folder holds the spec folders of the agent skills in `.agents/skills/`: `superspec`, `superspec-mini`, `simplespec` and `gather-context`. Each spec is in `docs/specs/<spec-name>/`. `superspec` and `superspec-mini` take the folder name from the branch name (`feat/issue-42-session-search` gives `issue-42-session-search`). `simplespec` uses `issue-<number>-<short-title>`, or `no-issue-<short-title>` when there is no issue. `gather-context` on its own writes `<target-slug>/CONTEXT.md`, and takes the folder name from the branch name too.

The skills find this folder on their own. Their `scripts/spec-root.sh` prints `docs/specs` when it is a real folder in the repository root and git ignores no spec file in it. When `docs/specs` is missing, is a symlink or has ignored spec files, the skills use `~/.superspec/projects/<repository name>/specs`, outside the repository, and do not commit the spec files.

## What a spec folder holds

| File                   | Skill                                           | Content                                                          |
| ---------------------- | ----------------------------------------------- | ---------------------------------------------------------------- |
| `00-INITIAL_PROMPT.md` | `superspec`, `superspec-mini`                   | The request, word for word, and later steering with dates        |
| `00-CONTEXT.md`        | all three spec skills, through `gather-context` | The issue, the PR and their linked sources, with a source ledger |
| `CONTEXT.md`           | `gather-context`, when you run it on its own    | The same content as `00-CONTEXT.md`                              |
| `SPEC.md`              | `superspec-mini`, `simplespec`                  | The spec, the plan, the behavior changes and the decision log    |
| `01-TLDR.md`           | `superspec`                                     | A summary for readers who do not read code                       |
| `02-CHANGELOG.md`      | `superspec`                                     | The decisions, one line each, with dates                         |
| `03-DISCOVERY.md`      | `superspec`                                     | Research with `file:line` receipts, risks and answers            |
| `04-SPEC.md`           | `superspec`                                     | Milestones, behavior changes, DO NOT CHANGE, evals and rollback  |
| `05-EXEC.md`           | `superspec`                                     | The task graph: steps, blockers, models and gates                |

## Spec files are public

Commit each spec folder with the work that it describes, on the same branch. The pull request then carries the spec, and each contributor can read it. After the merge, the spec files are public, like the code.

- **No secrets.** Write no passwords, API keys, tokens, setup links, ingest passwords or private addresses.
- **No private data.** Write no real session content, no customer data, no personal data and no private code. Sessions can hold all of these. Use invented data, as the "Private data" rule in [AGENTS.md](../../AGENTS.md) says. `scripts/demo/make-demo-home.py` writes invented history, and `./intellagents demo` shows it.
- **No private names.** Do not name an employer, a client or a private project of a contributor. Do not copy private tickets, chat messages, internal paths or the names of private computers.
- **Copied requests.** `00-INITIAL_PROMPT.md` and the Request section of `SPEC.md` hold the request word for word. Before you commit, replace each private part with `[removed: private]`.
- **People.** Name a person only by a public GitHub handle, and only when that person agreed.
- **Text.** Write the specs in ASD-STE100, with the `asd-ste100` skill.

The maintainers check spec files for private data, like every other file, and do not merge a pull request whose spec files hold private data.

## Older specs

Code comments name 3 specs from before this folder was public: `ask-agent`, `unified-explorer` and `llm-telemetry-store`. Their step names, such as "milestone M4" or "step U5", come from those specs. The specs hold private history, so they are not in this repository. The code, its comments and its tests are the reference for that work.
