# Superspec workflow guide

The detail of each phase behind the phases in `SKILL.md`. The numbers are the same: Phase 0 Route,
Phase 1 Discovery, Phase 2 Specification and Decomposition, Phase 3 Advisor Gate, Phase 4
Execution, Phase 5 Validation and Convergence. If this file and `SKILL.md` disagree, `SKILL.md`
wins, and this file is the bug.

Read this file when you run a phase, not before. Related references: `best-practices.md` (sizing,
decomposition), `task-templates.md` (task shape and `05-EXEC.md`), `dex-integration.md` (the
optional dex CLI), `changelog-template.md`, `tldr-template.md`.

**This file does not restate the repository rules.** Commits and PRs: the "Send a change" part of
`CONTRIBUTING.md`. Checks: the table in `CONTRIBUTING.md`. Project rules: `AGENTS.md` (Claude Code
reads it as `CLAUDE.md`). Context gathering: the `gather-context` skill. Writing: the `asd-ste100`
skill.

---

## Phase 0: Route

Score the routing table in the `superspec-mini` skill (`.agents/skills/superspec-mini/SKILL.md`).
That table is the only authority. Do not restate its signals or limits anywhere.

Two entry paths, two behaviors:

- **Direct `superspec` invocation.** Score the routing table. If the score says that the mini tier
  or a plan alone is sufficient, you MUST offer the downgrade to the user, with your
  recommendation marked. Never downgrade silently, and never continue at the full tier silently
  when the score says otherwise.
- **Entered through a mini escalation.** The Decision Log of the mini spec already records the
  escalation. SKIP the downgrade question: that routing decision is made and logged. Escalation
  goes one way. Do not route back down.

---

## Phase 1: Discovery

**Gate:** write no specification artifacts (`01-TLDR.md`, `04-SPEC.md`, `05-EXEC.md`) before
discovery is complete. `03-DISCOVERY.md` is the deliverable of discovery. `02-CHANGELOG.md` takes
routing entries from Phase 0 on.
`00-CONTEXT.md` is EXEMPT: it is a discovery INPUT that `gather-context` writes, not a spec
artifact. Write it early. That is required, not a violation.

### 1.1 Create the spec folder first

`<spec-root>` is the absolute path that `SKILL.md` shows.

- **Inside the repository** (`docs/specs` in the repository root): the spec folder belongs to the
  checkout. Create the branch or the worktree first, and then create the folder in it. The spec
  files go on the work branch, and you commit them with the work. They are public: follow
  `docs/specs/README.md`.
- **Outside the repository** (`~/.superspec/projects/<repository name>/specs`): the main checkout
  and each worktree share the folder, so the spec folder survives the creation of a worktree.
  Derive the name, create the folder, and start `gather-context` immediately, before or while the
  worktree is created. Nothing is copied and nothing waits.

`<spec-name>` comes from the branch name. Remove a `feat/`-style prefix and change each other `/`
to `-` (full rules: "Spec folder name" in `SKILL.md`). No sequence number.

- On a branch or in a worktree: run `git branch --show-current`, then derive the name from its
  output.
- No branch yet: use `issue-<number>-<title>`, or `<title>` alone.
- Your file tool creates `<spec-root>/<spec-name>/` with the first file, so you need no `mkdir`.

Ordering rule: when `<spec-root>` is outside the repository, you can gather the issue and PR context (no
codebase inspection) before you enter the worktree. When it is inside the repository, enter the
worktree first. ALL codebase investigation (reference searches, file reads that inform the spec)
happens INSIDE the worktree.

### 1.2 Freshness gate (before any investigation)

Write the spec against the latest code.

```bash
git fetch origin
git merge-base --is-ancestor origin/main HEAD
```

Exit 0 is required. In a fork, use the remote of the upstream repository in place of `origin`. On
failure, rebase onto `origin/main` or create a fresh worktree BEFORE you investigate anything. Run
the same check again before final validation when the work spanned more than one session or day.

### 1.3 Gather context

Run `gather-context` and pass the artifact path in the spec folder explicitly. Its default path is
`<spec-root>/<target-slug>/CONTEXT.md`, which is the wrong file name for a spec:

```text
<spec-root>/<spec-name>/00-CONTEXT.md
```

Both tiers use the same file name. After an escalation from mini, the file stays as it is. Do not
gather again what it already verified.

### 1.4 Codebase exploration

The exploration rules are in `best-practices.md`, section "Reference search before text search".
Read them before the first search. That file owns the rules. This file does not restate them.

What is specific to this phase: the work happens **NOW, during discovery**, not during execution.
While you explore, record the existing patterns, prior art and constraints that the spec will
cite.

### 1.5 Data claims on invented data

When a fact about stored data can change your confidence in the problem, its reach or the fix,
measure it on invented data: a test, a test fixture, or the demo install (in this repository,
`./intellagents demo`). Never read, query or copy the real history of a person to prove a spec
claim. Cite the test, the fixture or the steps in `03-DISCOVERY.md`.

### 1.6 Questions: CONDITIONAL, not automatic

Ask the user **only when real ambiguity survives 1.3 and 1.4**. If `00-CONTEXT.md` and the
exploration answered everything, record that fact in `03-DISCOVERY.md` ("no open questions, all
resolved by 00-CONTEXT.md") and continue. The requirement is to DOCUMENT the decision, not to make
up questions.

Never invent filler questions to satisfy the gate. Ask only about ambiguity that you actually hit:
unresolved scope boundaries, real trade-offs with no precedent in the codebase, constraints that
the sources never state, or risks that the user must know before the work starts.

When you ask: 3 or 4 questions in one call, 2 to 4 concrete options for each, the trade-offs in
the option descriptions, and your recommendation marked. Base each option on a specific finding of
1.4. A question with no evidence from the codebase behind it is usually a filler question.

If the answers open NEW uncertainty, explore again where needed and ask again. Do not continue with
unresolved ambiguity.

### 1.7 Write 03-DISCOVERY.md

```markdown
# Discovery: <feature>

## Overview

What we build and why.

## Requirements

Confirmed scope, out-of-scope items and constraints, from 00-CONTEXT.md and, where you asked, the
answers of the user.

| Decision area | Choice | Source or reason |
| ------------- | ------ | ---------------- |

If you asked no questions: "No open questions, all resolved by 00-CONTEXT.md."

## Current state

Existing code and patterns, with the reference-search evidence that established them (symbol →
where it is referenced). Orphan claims cite reference-search results.

## Behavior changes

The map from `SKILL.md` Phase 1 step 4: each changed behavior with today's `file:line`, its
consumers, its data in flight, and its reach when measured. Phase 2 copies the map to the
`04-SPEC.md` table (§2.2).

## Technical approach

Solution direction, patterns to follow, risks and mitigations.

## References

Files, prior art, external docs.
```

**Deliverables:** `00-CONTEXT.md` (when there is an issue or PR target) and
`03-DISCOVERY.md`. Phase 2 builds the task graph, the epic included. This phase does not.

---

## Phase 2: Specification and Decomposition

Specification and decomposition are ONE phase. You write the spec and the task graph together, so
the gate of the graph is not a deliverable of a later phase.

### 2.1 Write the spec artifacts

- `01-TLDR.md`: see `tldr-template.md`.
- `02-CHANGELOG.md`: **decisions only, dates only** (scope and approach changes, and Advisor
  verdicts). It is not an edit log: git already records each edit. See `changelog-template.md`.
- `04-SPEC.md`: the contract (below).
- `05-EXEC.md`: the execution plan for the epic (below).

### 2.2 04-SPEC.md template

```markdown
# <spec-name>

> TLDR: one paragraph. What ships, what it can break, rollback, routing, issue, branch.

## Goal / Non-goals

**Goal:** the outcome that must be true when this is done.
**Non-goals:** what is deliberately excluded, and why.

## Milestones

### M1: <name>

**Goal:** a clear objective.
**Scope:** specific deliverables.
**Success criteria:** statements that you can verify, not activities.
**Validation:** the exact command that proves it.

### M2: <name>

[Same structure. State dependencies explicitly: "M2 depends on M1".]

## Pre-Implementation Verification

The claims that this spec depends on, and the probe that proved each one BEFORE you wrote the tasks
(reference-search output, the exit code of a command, the content of a file). An unproven claim is
an open question, not a requirement.

## Behavior changes

One row for each behavior that this change alters. A behavior is an output that leaves the changed
code. It can reach a user, an API caller, a job, a stored row, an export, an AI prompt or another
system.

| #   | Behavior and input | Today (file:line) → after | Consumers | Data in flight | Reach | Proof |
| --- | ------------------ | ------------------------- | --------- | -------------- | ----- | ----- |

- Behavior and input: the output that changes, and the input case that produces it.
- Consumers: each screen, API caller, payload, export, prompt or table that reads the changed
  value. Use a reference search for code symbols. Use `rg` for route paths, JSON keys, column
  names, SQL and prompt text.
- Data in flight: what happens to queued work, rows in the old shape and cached values. Or "none",
  with the reason.
- Reach: who or what the change reaches, for example each install that has rows in the old shape.
  Cite the measurement (§1.5). Or "not measured", with the reason.
- Proof: the milestone and the check that shows the change, for example "M2: <test name>". Use the
  check that fits the behavior:
  - A changed rule or limit that our code decides: a characterization test, which records today's
    output of the rule. An existing test counts when it already records the changed cases. Else
    add one in its own commit, before the change. Give it one input case for each branch or limit
    that the change touches. Put one test in each part of the code that holds a copy of the rule.
    The milestone that changes the rule first edits the expected output of each changed case. The
    test must then fail. Then the milestone changes the rule. The edit of the expected output is
    the proof.
  - A new behavior: a test or an eval that fails on today's code and passes after the change. For
    an eval, the proof follows the run strategy that the Evals section records.
  - A changed label or copy text, or another change where a test would only copy the
    implementation: "No test", with the reason. Write the manual check in Phase 2. Add its result
    when the milestone lands.

When the change keeps every output the same, write "No behavior change" in place of the table.
Then name the check that shows it. A behavior change that this table does not list is a defect,
also when it looks like a fix.

## DO NOT CHANGE

Files, contracts and behaviors that are explicitly out of bounds. Reviewers and execution
subagents enforce this boundary.

## Evals

YES or NO, with the reason. If the premise of the spec is a claim about MODEL OUTPUT (prompt
wording, the shape of a recommendation, extraction behavior), the answer is YES, and the milestone
names its eval scenario. See Phase 5.

## Rollback

How to undo this: revert the branch, turn off the flag, or the specific steps if neither applies.

## Decisions

The decision history, with each Advisor round and verdict, is in `02-CHANGELOG.md`.
```

### 2.3 05-EXEC.md: epic level ONLY

`05-EXEC.md` is the **execution plan for the epic, one for each spec**. It never holds work orders
for single tasks. A task's own instructions are in its task description (in the task table, or in
dex when you use it), so a subagent reads its instructions from exactly one place.

**The template is in `task-templates.md` §3, the only definition. Do not write a second shape
here.** Start tasks by readiness, never by fixed batches or barriers: a task is ready the moment
its blockers are done.

### 2.4 Decompose into tasks

**Sizing:** one rule, in `task-templates.md`, section "The one sizing rule". Read it there.

**Descriptions are POINTERS, never code.** A task description states what to achieve, which spec
section governs it (`Read: <spec-root>/<spec-name>/04-SPEC.md §M2`), which files are in bounds, the success criteria that
you can verify, and the validation command. It does NOT restate the spec, and it does NOT hold the
implementation diff. A copied plan drifts from the spec the moment the spec changes.

Without dex, the task table of `05-EXEC.md` is the task graph: one row for each task, with its
blockers, its tier and its gate, and a checkbox. With dex (`command -v dex` finds it), keep the
same graph in dex. Run `dex --help` and `dex <command> --help` live before you script anything,
because the CLI changes. `dex-integration.md` holds the checked quick reference. There is no epic
subcommand: an epic is a plain parent task, and milestones and tasks hang from it through
`--parent`.

```bash
# Epic (plain parent task):
dex create "<spec-name>" --description "Spec: <spec-root>/<spec-name>/04-SPEC.md
Goal: <one line>
Scope and DO NOT CHANGE: see 04-SPEC.md
Execution plan: <spec-root>/<spec-name>/05-EXEC.md"

# A task under it, with its blockers set at creation:
dex create "M2: <deliverable>" --parent <epic-id> --blocked-by <id1>,<id2> --description "
Read: <spec-root>/<spec-name>/04-SPEC.md §M2 (governs this task) and its §Behavior changes rows.
In-bounds files: <paths>
Success criteria:
- <statement that you can verify>
Validation: <a check from the CONTRIBUTING.md table, for example pnpm -C app test>
"
```

Set blockers that you know at creation time with the create-only flag above. Add blockers that you
find later with `edit`:

```bash
dex edit <id> --add-blocker <id1>,<id2>
dex edit <id> --remove-blocker <id1>
```

Verify the graph: `dex list` shows the tree by default (no flag needed), and `dex list --ready` and
`dex list --blocked` show its two ends.

**Deliverables:** `01-TLDR.md`, `02-CHANGELOG.md`, `04-SPEC.md`, `05-EXEC.md`, and a task graph
whose blockers match the milestone dependencies of the spec.

---

## Phase 3: Advisor Gate (BLOCKING)

Implement nothing until the plan survives an adversarial review. This gate catches the severe
errors that each earlier read missed.

**Protocol:**

- Start the Advisor as a **fresh-context subagent** on the most capable model. It reads the spec
  artifacts and the code. It does NOT get your reasoning.
- The charge is **default-REJECT**: the spec must earn approval with evidence. "Looks reasonable"
  is a REJECT.
- Use a **fresh Advisor for each round**. An Advisor that saw the previous draft defends its
  earlier read.
- Use two Advisors with different lenses for work that crosses parts of the system.
- Log each round and verdict in `02-CHANGELOG.md` (mini logs into the Decision Log of its SPEC.md).
  Rounds cost little. A wrong plan that runs costs a lot.

**Standing lenses for each Advisor charge:**

1. **Is there a materially simpler design that meets the same acceptance criteria?** A credible
   simpler counter-design is grounds for REJECT. Be thorough in verification, but do not
   over-engineer the design: no speculative abstraction, configuration surface or boilerplate when
   a simple alternative exists.
2. **Did a probe prove each load-bearing claim?** Read the Pre-Implementation Verification
   section. Headline evidence that proves the opposite of the claim is a real failure.
3. **Does the decomposition hide a break across tasks?** Search for consumers of each deleted or
   renamed SYMBOL in the other tasks.
4. **Is dead code left behind?** See Phase 4.
5. **Is the eval answer right?** See Phase 5.
6. **Is each behavior change listed, traced and proven?** See §2.2 Behavior changes. These are
   major findings: an unlisted change, a wrong "Today", and a changed rule or limit with no
   characterization test and no "No test" reason.
7. **Does each data claim cite a test, a fixture or steps on invented data?** A data claim with no
   such citation is a major finding. Private data or real session content in a spec file is a
   blocker.

Repeat until the verdict is APPROVE. Put the findings into the spec, not into a side note.

---

## Phase 4: Execution

### 4.1 Start tasks by readiness

Find the ready tasks: each task whose blockers are all done. Without dex, read the task table of
`05-EXEC.md`. With dex:

```bash
dex list --ready          # the queue
dex show <task-id> --full # the full task description. Read it before anything else
dex start <task-id>
```

There is no resume subcommand. The ready tasks show where to continue, in this session or the
next.

### 4.2 Right-size the subagent

An execution subagent that FOLLOWS a coherent plan does not need the most capable model:

| Work                                                                    | Model            |
| ----------------------------------------------------------------------- | ---------------- |
| Mechanical, scoped, one file, fully specified                           | a smaller model  |
| A well-specified change across several files, with a clear plan         | a mid-tier model |
| Advisors, judges, ambiguous synthesis, design calls that people dispute | the most capable |

The test is **"Does this subagent decide, or does it follow?"** When you are not sure, use the
stronger model.

### 4.3 Tests first, where tests are the definition of done

When the success criteria of a task are behavioral, write the failing test before the
implementation. Confirm that it fails for the RIGHT reason (the behavior is missing, the test is
not broken). Commit the tests apart from the implementation: the red and green pair is the durable
evidence that the regression stays caught. A characterization test passes before the change (§2.2
Proof). Its red step is the edit of its expected output. The milestone makes that edit before it
changes the rule. Narrow the run while you iterate, for example:

```bash
pnpm -C app test -t "<pattern>"
python3 -m unittest discover -s tests -k <pattern>
```

A `-t` filter that matches no test still exits 0, with every test skipped. Confirm that at least
one test ran.

### 4.4 Implement as the task description says

Keep exactly to the boundary of the task. Use a language server to navigate when your agent has
one: hover for signatures, find references before you change a shared symbol, and incoming calls
before you change a contract.

**Dead-code hygiene is part of the SAME change.** When the work orphans a code path (a branch, an
export, a configuration key, a flag, a test or a helper), prove it with a reference search, then
delete it. Never leave an orphan "for later". The next reader cannot tell it from live code.

**Scope expansion is legitimate, with a named signal and an approver.** Simplicity is the default,
but an expansion is right when one of these motivates it: hot-path code (AI prompts, sign-in and
access checks, code that writes or deletes stored data, contracts that two parts share), a
possible bug or an unexpected behavior change that you find during the work, an unhandled edge
case, or an antipattern in code that the work already touches. NEVER act on it silently and NEVER
drop it silently. In full `superspec`, propose it to the user with a comparison (current scope
against expanded scope: what each one catches and what each one costs) and your recommendation
marked. Log the decision in `02-CHANGELOG.md`.

### 4.5 Close the task

Commit as the "Send a change" part of `CONTRIBUTING.md` says. Then mark the task done: check its
row in `05-EXEC.md`, and with dex:

```bash
dex complete <task-id> --result "
What shipped: <one or two lines>
Verification: <the checks that exited 0>. Success criteria met
Notes: <what the next task needs to know>
" --commit <sha>
```

Link a commit to a task that is already done with `dex edit <id> --commit <sha>`. Notes go in the
description through `dex edit <id> -d "..."`. There is no note flag.

There is no parallel team mode.

---

## Phase 5: Validation and Convergence

### 5.1 Validation

Run the checks of each part that the change touches. The table in `CONTRIBUTING.md` is the
authority:

```bash
pnpm -C app typecheck
pnpm -C app test
node --test explorer/
python3 -m unittest discover -s tests
pnpm fmt:check
```

Run the full checks of each affected part before the final push. No hook in this repository runs
them for you, so a broken test reaches the main branch unless you run it. Never read a result
through a pipe to `tail`: you see the exit code of `tail`, and a suite that died reads green.

If the work spanned more than one session or day, run the freshness gate of §1.2 again now.

### 5.2 The eval question: REQUIRED

Ask it explicitly, each time: **does this change need a new eval, an edit to an eval, or the
removal of an eval?**

If the premise of the spec is a claim about MODEL OUTPUT (prompt wording, the shape of a
recommendation, extraction behavior, the output structure), the answer is YES. Capture it red and
green around the fix (it fails before and passes after), so the regression stays caught. In this
repository, the eval harness is `pnpm -C app eval`. Read `app/server/evals/README.md` first.
`pnpm -C app eval --list` lists the scenarios with no credentials and no network. A live run
(`pnpm -C app eval <scenario> --model <model>`) calls a real model. It also reads and changes the install that it targets, by default the
main install with the real history of the user: it reads and summarizes sessions, adds tags, notes
and dashboards, and creates a `zz_eval` database. Its cleanup removes most of these. Start a live
run only after the user agrees to the run and to its target install. Record only PASS or FAIL in
spec files, never the answers of the model. Agree on the run strategy with the user first. Record the answer and its reason in the Evals row of `04-SPEC.md` either way.
"NO" with a reason is a valid answer. "I did not think about it" is not.

### 5.3 Converge the spec with what shipped

A spec that describes the original plan while the code went elsewhere is worse than no spec.

1. Compare the final branch with the milestones, the Behavior changes and the DO NOT CHANGE list of
   `04-SPEC.md`. The behavior diff review in `SKILL.md` Phase 5 checks the Behavior changes part
   with fresh context.
2. Update `04-SPEC.md` so that it describes what actually shipped. Add the decision entries,
   including each deviation and its reason, to `02-CHANGELOG.md`.
3. When `<spec-root>` is in the repository, commit the updated spec files on the work branch.
   Check them for private data first (`docs/specs/README.md`).

### 5.4 Complete the epic

Mark the epic done in `05-EXEC.md`: the date, what shipped, and the checks that passed. With dex:

```bash
dex complete <epic-id> --result "
Summary: what was delivered
Milestones: M1 <summary>. M2 <summary>
Validation: <the checks that exited 0>. Evals <scenario or 'N/A, reason'>
Spec: <spec-root>/<spec-name>/04-SPEC.md (converged)
" --no-commit
```

An epic that dex syncs to an issue tracker REQUIRES `--commit <sha>` or `--no-commit`. Completion
fails without one of them. Use `--commit <sha>` when one commit closes it.

The finished epic IS the durable completion record. There is no marker file. Do not create one,
and do not gate anything on one.

**Optional enforcement (Claude Code):** a Stop hook can run the check of the current step again
and block the end of the turn until it exits 0. Use it when a gate keeps getting skipped. Prose
discipline is the default. Script and settings: `hooks-recipe.md` (same folder).

### Final checklist

- [ ] The checks of each affected part pass, with the full test suites
- [ ] The freshness gate ran again (work across sessions)
- [ ] The eval question is answered and recorded in `04-SPEC.md`
- [ ] Each success criterion in `04-SPEC.md` is verified with evidence
- [ ] The behavior diff review returned `CLEAN` on each PR, and its verdict is logged
- [ ] Orphaned code paths are proven and deleted in the same change
- [ ] `04-SPEC.md` agrees with the shipped code, and `02-CHANGELOG.md` records the deviations
- [ ] The spec files are committed on the work branch and hold no private data (when `<spec-root>`
      is in the repository)
- [ ] Each task is done, and the epic is done with a result

---

## Issue handling

### Task too large

Stop. Split it by the sizing rule (a coherent deliverable that you can validate on its own), then
continue with the pieces. Add the pieces as rows in `05-EXEC.md`. With dex:

```bash
dex create "Subtask 1" --parent <task-id> --description "..."
dex create "Subtask 2" --parent <task-id> --description "..."
```

Update the description of the parent so that it points at the reason for the split.

### Deviation from the plan

Document the deviation and its reason. Update `04-SPEC.md`: the spec is the contract, so fix it,
and do not work around it. Then update the task (its row, and with dex
`dex edit <task-id> -d "Updated description..."`).

If the deviation changes the scope materially, it is a scope-expansion decision. Take it to the
approver as 4.4 says. Do not absorb it silently.

### External blocker

Add a task for the blocker, and make the current task wait for it. With dex:

```bash
dex create "Resolve external blocker: <description>" --description "..."
dex edit <current-task-id> --add-blocker <blocker-task-id>
```

Then continue with the next ready task.

### Test failures

Do NOT continue to the next task. Find which kind of failure it is: an implementation bug (fix the
implementation), a test bug (fix the test, and write down the reason), or a missing edge case (add
the handling). Then run the full validation of the affected part again. A failing test is
information, never noise.

### Merge conflicts

Get the latest code, resolve the conflict so that both intents stay, run the validation again,
then commit the resolution as `CONTRIBUTING.md` says.

---

## Quick reference

### dex (optional)

The checked command reference, with the documented aliases and the forms that do not exist, is
`dex-integration.md` §2. It is the only copy. Nothing is duplicated here. Run `dex --help` and
`dex <command> --help` live before you script anything, because the CLI changes.

### Reference search

`best-practices.md`, section "Reference search before text search", owns the exploration rules.

### Validation

The table in `CONTRIBUTING.md` owns the checks. The common ones:

```bash
pnpm -C app typecheck
pnpm -C app test -t "<pattern>"
node --test explorer/
python3 -m unittest discover -s tests -k <pattern>
pnpm fmt:check
pnpm -C app eval --list    # eval scenarios. A live run needs the user's go-ahead (§5.2)
```
