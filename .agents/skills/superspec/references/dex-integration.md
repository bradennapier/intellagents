# Optional: the dex CLI for superspec

How the superspec skill can use the `dex` CLI as a persistent task graph behind a spec. dex is
optional. Without it, the task table of `05-EXEC.md` is the task graph (see `task-templates.md`
§3).

## 1. The live-help rule

**The CLI is the authority on its own flags. This file is a memory aid, not a contract.**

Before you script anything against `dex`, run the help live in the current session and read what
it actually prints:

```bash
dex --help
dex create --help
dex edit --help
dex list --help
dex complete --help
dex show --help
```

Flags change between releases. If the help disagrees with the quick reference below, the help
wins, and this file is out of date. Fix it in the same change.

### Availability

```bash
command -v dex >/dev/null 2>&1 || echo "dex not found: use the task table of 05-EXEC.md"
```

When the command finds no `dex`, use the task table of `05-EXEC.md` and continue. Do not install
dex unless the user asks. This file gives no install command on purpose: `dex --help` cannot
verify the package name, and the prime rule says that a command goes into an artifact only after
this session confirmed that it exists.

The first use on a computer needs `dex init`, which writes `~/.config/dex/dex.toml`. That command
comes straight from the help.

## 2. Checked quick reference (v0.16.0)

| Need                  | Command                                                                         |
| --------------------- | ------------------------------------------------------------------------------- |
| Create a task         | `dex create "Name" -d "…"` (`-d` = `--description`)                             |
| Create a child task   | `dex create "Name" -d "…" --parent <id>`                                        |
| Create a blocked task | `dex create "Name" -d "…" --blocked-by <id>,<id>` (only on create)              |
| Rename or re-describe | `dex edit <id> -n "New name"` · `dex edit <id> -d "…"`                          |
| Add or remove blocker | `dex edit <id> --add-blocker <id>,<id>` · `dex edit <id> --remove-blocker <id>` |
| Link a commit later   | `dex edit <id> -c <sha>`                                                        |
| See the graph         | `dex list` (the tree is the default view)                                       |
| See what is ready     | `dex list --ready` · machine-readable: `dex list --json`                        |
| Read one task         | `dex show <id> --full` · `dex show <id> --json`                                 |
| Claim a task          | `dex start <id>` (`--force` to claim one that is already in progress)           |
| Finish a task         | `dex complete <id> -r "…" -c <sha>` (or `--no-commit`)                          |
| Dashboard             | `dex status` (bare. It takes no task id)                                        |

Documented aliases: `add` → `create`, `update` → `edit`, `done` → `complete`. Use the one that
reads better. They are the same commands.

Forms that people try and that do not exist:

- There is no epic subcommand. Epics are plain parent tasks (see §3).
- `list` shows the tree by default (no flag needed). To filter by status, use the named switches
  that the list help prints (`--ready`, `--blocked`, `--in-progress`, `--completed`, `--all`).
- There is no resume subcommand. `dex list --ready` shows where to continue.
- Notes go in the description through `edit -d`. There is no note flag.
- `--blocked-by` works only on `create`. After creation, use `edit --add-blocker`.
- `--json` is documented for `list` and `show`. To get ids after you create tasks, read them back
  with `dex list --json`. Do not parse the create output.

## 3. Shape of a superspec task graph

Epics are **plain parent tasks**: a task with no parent, with other tasks under it through
`--parent`. There is no separate epic type or command.

```bash
# Parent task (the "epic"), one for each spec.
dex create "issue-42 Session tags" -d "Spec: <spec-root>/issue-42-session-tags/04-SPEC.md"

# Children, created against the parent id printed above.
dex create "M1 — tag column and tests" -d "Read: <spec-root>/issue-42-session-tags/04-SPEC.md §M1" --parent <epic-id>
dex create "M2 — tag filter in the session list" -d "Read: <spec-root>/issue-42-session-tags/04-SPEC.md §M2" --parent <epic-id> --blocked-by <m1-id>
```

A depth beyond parent and child is optional. Add a third level only when a child really splits into
pieces that you can validate on their own.

Sizing is the one rule from the skill: a coherent deliverable that you can validate on its own,
typically 1 to 4 hours and up to about five files. Split anything that spans more files or more
than one subsystem. Never size by line count.

Set blockers when you create the tasks (`dex create … --blocked-by …`), so `dex list --ready` is
correct from the first minute. Use `edit --add-blocker` when you find a dependency later.

## 4. Descriptions are pointers: the only sync model

**04-SPEC.md is the single source of truth. dex descriptions point at it. The pointer goes one
way.**

A task description says _which section of the spec governs this work_, plus what an agent needs to
find the work. It does not restate requirements, and it never holds code:

```text
Good (pointer):
  M2: tag filter in the session list.
  Read: <spec-root>/<spec-name>/04-SPEC.md §M2 and §"DO NOT CHANGE".

Bad (copy):
  <the whole milestone pasted in, plus a TypeScript snippet that is already out of date>
```

Why: pasted requirements and pasted code drift the moment the spec or the codebase changes, and
nothing tells you which copy is current. With a pointer there is exactly one place to edit when the
plan changes (the spec), and each agent that reads `dex show <id>` gets the current text when it
follows the pointer.

The consequences are the whole sync protocol:

- **The plan changed?** Edit 04-SPEC.md. Touch the dex task only if the _pointer_ changed (a
  renamed section, a split task, a new dependency).
- **A task is done?** Run `dex complete <id> -r "…" -c <sha>`, then check the matching box in
  05-EXEC.md. That is the only write-back.
- **You made a decision?** It goes in 02-CHANGELOG.md (decisions only, dates only). Do not copy it
  into task descriptions.
- Do not try to keep the spec, the changelog and the task graph as mirrors of each other. There is
  no reconciliation pass, no periodic comparison of checkbox state with task state, and no "update
  all locations" step.

`dex complete … -r "…"` is the durable record that a unit of work landed. There is no
completion-marker file anywhere in the spec folder.

## 5. Execution loop

```bash
dex list --ready          # what can start now
dex show <id> --full      # read the pointer, then read the SPEC section that it names
dex start <id>            # claim it
# …implement, then commit as the "Send a change" part of CONTRIBUTING.md says…
dex complete <id> -r "What landed, what was decided, what to watch" -c <sha>
```

Write the result text well: the next session reads it, and does not need to work it out again.
Say what landed, each decision that differs from the spec (and why), and each follow-up that the
change needs. If the work orphaned a code path, say so. Its removal is part of the same change,
after a reference search proves that the path is dead.
