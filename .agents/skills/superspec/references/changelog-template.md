# `02-CHANGELOG.md` template

A **decision log**, not an edit log. One line for each decision that changed the plan: what you
decided, why, and what it moved. Dates only (`YYYY-MM-DD`). No clock times and no record of each
edit.

If an entry does not record a decision, it does not belong here.

---

```markdown
# Changelog — <spec-name>

Decision history for this spec. Append only.

- 2026-08-09 — Routing: full `superspec` (signal 1: schema migration in `stack/sql/`).
- 2026-08-09 — Scope: export of search results moved to a follow-up issue. SPEC §M3 removed.
- 2026-08-10 — Approach: the tag index moved to a materialized view. The query on the main table
  was too slow for 100 000 invented sessions. SPEC §M2 rewritten.
- 2026-08-10 — Scope expansion (approved): also fix the date filter of the session list, found
  while editing it. Hot path and suspected bug. SPEC §M5 added.
- 2026-08-11 — Advisor round 1: REJECT (2 findings: an unproven orphan claim, a gate that cannot
  run). Fixed in the spec.
- 2026-08-11 — Advisor round 2: APPROVE.
- 2026-08-12 — Converged: SPEC agrees with the shipped code. Spec files committed again.
```

---

## What to record

- Routing decisions (the tier, an escalation or a downgrade, and the signal that caused it).
- Scope changes: additions, removals, and approved scope expansions with the named signal.
- Approach changes, with the evidence that forced them.
- Advisor rounds: the verdict, the number of findings, and whether you fixed them.
- Convergence: the spec agrees with what shipped.

## What not to record

- Times more precise than a date.
- Lists of edits for each file, wording fixes, formatting passes.
- Anything that a reader can get from `04-SPEC.md` as it is now.

## Rules

1. **Append only.** Never rewrite or delete an entry. A reversed decision is a new line.
2. **One line, maybe two.** The decision first, the reason second, the spec section last.
3. **Log at the moment of the decision,** not in a batch at the end.
