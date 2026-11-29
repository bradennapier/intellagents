# superspec best practices

Practices that superspec runs often get wrong. The general conventions of the repository (naming,
comments, formatting, writing) are in `AGENTS.md` and `CONTRIBUTING.md`. Read them there. Do not
restate them here.

## Reference search before text search

Use a language server (hover, find references, incoming calls) when your agent has one. It is the
first move for each symbol that a spec names.

- **Each symbol that the spec names gets a hover and a reference search during discovery**, not
  during execution. A spec written from text-search hits is a spec written from comments and
  strings.
- **Each "orphaned" / "unused" / "nothing calls this" claim gets a reference search before you
  write it down.** An empty reference search is the evidence. A text search that finds nothing is
  not. The same search is the gate for the deletion of a path that the change orphans: prove it,
  then delete it, in the same change.
- Analyze the impact before you change a signature: incoming calls on the function, and
  implementations on the interface. Re-exports and dynamic access hide consumers from a text
  search.
- Use a text search (`rg`) for things that are not code symbols (prose, configuration, SQL, route
  paths, JSON keys), for languages that your language server does not cover, and when you have no
  language server. Say so in the artifact when you did.

## Regression baseline

The point is a _before_ result, captured before you touch anything, so that "still green" is a
comparison and not a feeling.

```bash
# Before implementation: capture the baseline for the part that you will change.
# Write the output to a scratch file outside the repository.
pnpm -C app test > <scratch-folder>/baseline-tests.txt 2>&1

# Narrow it when the full suite is slow (vitest name pattern):
pnpm -C app test -t "session search"
```

After the implementation, run the same command and compare the result with the baseline. Then run
each check of each part that you touched (the table in `CONTRIBUTING.md`).

Notes that keep this honest:

- The app tests use vitest. It narrows by name pattern (`-t`) or by path. A `-t` filter that
  matches no test still exits 0, with every test skipped, so confirm that at least one test ran.
- Never pipe a suite into `tail` or `head` to skim it: the exit code becomes the exit code of the
  pager, and a suite that died at import time reads green. Check the exit code.
- No hook in this repository runs the tests. Run them yourself before you push.
- Tests that sit next to the files that you changed are "related tests". Update them in the same
  change.
- Ask the eval question explicitly: if the premise of the change is a claim about **model output**
  (prompt wording, the shape of an extraction, the behavior of a recommendation), an eval is
  required, ideally red before the fix and green after it.

## Drift protection

A superspec does not usually fail by being wrong on day one. It fails by being right on day one and
out of date on day five.

- **Freshness before discovery, and again before final validation on long work.** A spec written
  against an old base plans for code that no longer exists.
- **Pointers, not copies.** Task descriptions point at spec sections (`Read: <spec-root>/<spec-name>/04-SPEC.md §M2`). The
  spec points at `AGENTS.md`, `CONTRIBUTING.md` and the companion skills. Two copies of a fact will
  disagree within a week, and the reader cannot tell which copy is current. One owner for each
  fact.
- **Guard drift in code the same way:** link to the source of truth (for example `{@link}` or
  `@see` in TSDoc) and do not restate types or the behavior of another module. Then a rename breaks
  the link, and the prose does not become silently wrong.
- **Keep a constraint that can drift next to the thing that it constrains** (for example a type
  assertion in the source module, not a sentence in a doc). Then a divergence fails a check, and
  does not wait for a code review that nobody ran.
- **Converge at the end.** Make `04-SPEC.md` agree with what actually shipped, and commit it again.
  A spec that describes the plan that you abandoned is worse than no spec.

## Task sizing

**One rule:** a task is a coherent deliverable that you can validate on its own, typically 1 to 4
hours and up to about five files. Split it when it spans more than five files or more than one
subsystem. Never size by line count.

Signals that you have one task, not two: one purpose statement with no "and", one validation
command proves it, and someone can review it on its own.

## Scope discipline

Prefer the simplest design that meets the acceptance criteria: no speculative abstraction,
configuration surface or boilerplate when a simple alternative exists. An expansion beyond the
scope of the spec is legitimate **only** with a named signal: hot-path code (AI prompts, sign-in
and access checks, code that writes or deletes stored data), a bug or an unexpected behavior change
that you find during the work, an unhandled edge case, or an antipattern in code that you already
touch. Never act on it silently and never drop it silently. It goes to the approver of the tier
and into the decision record.

## Commits

Follow the "Send a change" part of `CONTRIBUTING.md`. Match the subject style of
`git log --oneline`. Do not restate those rules in spec artifacts. Do not add links to agent
sessions in commits or PR bodies.
