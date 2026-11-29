# superspec task templates

Shapes for the task graph and for `05-EXEC.md`. Everything here assumes that the spec folder
`<spec-root>/<spec-name>/` already holds `04-SPEC.md`, the single source of truth for scope,
milestones, constraints and validation.

The task table of `05-EXEC.md` is the task graph. When you use the optional `dex` CLI, keep the
same graph in dex, and run `dex --help` and `dex <command> --help` live before you script anything.
These shapes are stable. The CLI is not.

---

## The one sizing rule

A task is **one coherent deliverable that you can validate on its own**, typically 1 to 4 hours
and up to about five files.

Split it when it touches more than about 5 files, spans more than one subsystem, or leaves a broken
state if only half of it lands. Never size by line count. With dex, split with `--parent <id>`.
The child uses the same task shape.

## Descriptions are pointers, never code

A task description is a **pointer into `04-SPEC.md`**, not a second copy of the plan. A copied
detail drifts the moment the spec changes, and the agent then follows the old copy.

Shape: **a title, 2 or 3 lines of orientation, and the pointer line.**

The pointer has one literal form that you can search for. It is fully qualified, so it still works
when someone reads the task outside the spec folder:

```text
Read: <spec-root>/<spec-name>/04-SPEC.md §M2
```

Use it word for word (only the spec name and the milestone id change). A bare `SPEC §M2` is
ambiguous when someone reads the task outside the spec folder, and you can audit a task graph only
when each description has the same shape.

- Do not paste code, diffs, tables of files and lines, naming rules or validation blocks into a
  task.
- Conventions (naming, comments, formatting) are in `AGENTS.md`. Point to them. Do not restate
  them.
- Commit and branch rules are in `CONTRIBUTING.md`. Point to them. Do not restate them.
- Symbol verification is a reference search: see `best-practices.md`.

| Belongs in `04-SPEC.md`                                  | Belongs in the task description                |
| -------------------------------------------------------- | ---------------------------------------------- |
| Milestone scope, acceptance criteria, DO NOT CHANGE list | The milestone id and a one-line outcome        |
| Plan for each file, code shape, traps, edge cases        | `Read: <spec-root>/<spec-name>/04-SPEC.md §M2` |
| Validation commands and gates                            | The gate that this task must pass              |

---

## 1. Epic (a dex parent task)

Without dex, the header of `05-EXEC.md` is the epic. With dex, the epic is a plain parent task with
each milestone under it. There is no epic subcommand.

```bash
dex create "<spec-name>: <one-line outcome>" --description "Epic for <spec-root>/<spec-name>/.
Read: <spec-root>/<spec-name>/04-SPEC.md §Milestones
Execution plan: <spec-root>/<spec-name>/05-EXEC.md"
```

The epic description holds only pointers, plus at most the goal sentence and the rollback line
from `04-SPEC.md`.

## 2. Milestone task (the primary unit)

Without dex, a milestone task is a row of the task table in §3. With dex:

```bash
dex create "M2: write tags in the collector" --parent <epic-id> --blocked-by <m1-id> --description "Write the tags of each session when the collector imports it, so the app can filter by tag.
Touches the import path (hot path). Read §DO NOT CHANGE before you edit.
Gate: python3 -m unittest discover -s tests
Read: <spec-root>/<spec-name>/04-SPEC.md §M2"
```

Notes:

- `--blocked-by` sets blockers at creation time, and only then. After creation, use
  `edit --add-blocker`.
- Keep the description to three or four lines. If it needs more, the missing content belongs in
  `04-SPEC.md`, and the task points at it.
- Notes and revisions go in the description through `dex edit <id> -d "..."`. There is no note
  flag.
- Completion is the durable record: `dex complete <id> -r "..." --commit <sha>`. The result says
  what shipped, what you decided and what remains. Aliases: add → create, update → edit, done →
  complete.

## 3. `05-EXEC.md`: the execution plan for the epic

**One definition, at the epic level only.** `05-EXEC.md` maps the task graph, not the content of a
task. It never restates a task description, and it never grows into instructions for each task.

It holds four things for each task: the id, the dependency edges, the gate that the task must
pass, and the model that the task runs on. Without dex, the ids are the step numbers, and the
checkbox of each row is the record that the task is done.

````markdown
# EXEC: <spec-name>

Epic: <dex id, or "none: this table is the task graph"> — <one-line outcome>
Spec: [04-SPEC.md](./04-SPEC.md) · Changelog: [02-CHANGELOG.md](./02-CHANGELOG.md)

## Task graph

The "Blocked by" column holds the dependencies. Start a task when each of its blockers is done
(`dex list --ready` with dex), not by wave number.

| Done | Step | Milestone                        | Blocked by | Model    | Gate                                           |
| ---- | ---- | -------------------------------- | ---------- | -------- | ---------------------------------------------- |
| [ ]  | 1    | M1 — tag column in the schema    | —          | smaller  | `python3 -m unittest discover -s tests`        |
| [ ]  | 2    | M2 — write tags in the collector | 1          | mid-tier | `python3 -m unittest discover -s tests`        |
| [ ]  | 3    | M3 — tag filter in the app       | 1          | smaller  | `pnpm -C app typecheck` and `pnpm -C app test` |
| [ ]  | 4    | M4 — remove the old tag guess    | 2          | smaller  | `python3 -m unittest discover -s tests`        |

Steps 2 and 3 share only step 1, so they are ready together and can run at the same time.

## Model rule

Ask of each step: **does this subagent decide, or does it follow?**

- It follows a coherent plan, and the work is mechanical or tightly scoped: a smaller model.
- It follows a well-specified plan across several files: a mid-tier model.
- It decides (Advisor gate, judging, ambiguous synthesis): the most capable model.
- You are not sure: use the stronger model.

## Final gate

Run each check of each part that the epic touched (the table in CONTRIBUTING.md), for example:

```bash
pnpm -C app typecheck
pnpm -C app test
python3 -m unittest discover -s tests
pnpm fmt:check
```

Narrow one failure with `pnpm -C app test -t "<pattern>"`. A `-t` filter that matches no test
still exits 0, so confirm that at least one test ran.

Then make `04-SPEC.md` agree with what actually shipped, log the round in `02-CHANGELOG.md`, and
close the epic (check it here, and `dex complete <epic-id> -r "..."` with dex).

## Notes

- Steps that run at the same time must not change the same files. If they would, add a blocker
  edge.
- There is no parallel team mode. Do not plan for one.
````

With dex, read the progress with bare `dex status` (the dashboard) and `dex list --ready`. There is
no resume subcommand: `dex list --ready` shows where to continue.

---

## Usage guidelines

1. **Write `04-SPEC.md` first.** Tasks come from milestones. A task that cannot cite a milestone
   means that the spec is not complete.
2. **Prefer the simplest decomposition that meets the acceptance criteria.** Do not add tasks,
   phases or abstraction to look thorough. Over-engineered plans cost review time and hide the
   real dependency edges.
3. **Dead code is part of the task that orphans it.** When a step leaves a branch, an export, a
   flag, a helper or a test unused, its deletion (after a reference search proves it) belongs to
   that same step. Give it a line in the task, not a follow-up.
4. **Scope expansion needs a named signal and the approver of the tier.** Hot-path code, a
   suspected bug, an unhandled edge case, or an antipattern in code that you already touch can
   justify an expansion. Report it. Never act on it silently and never drop it silently.
5. **Define done as a command.** The gate of each task is a command that runs, not a feeling.

## Common mistakes

- Spec content pasted into a task description: it drifts, and the agent follows the old copy.
- Sizing by line count, not by coherent deliverable.
- Order written as wave numbers, not as blocker edges, so nobody can compute readiness.
- Vague requirements ("make it faster") in place of measurable ones ("the session list loads in
  less than 300 ms for 10 000 invented sessions").
- A gate that cannot run, or that names a script that this repository does not define.
