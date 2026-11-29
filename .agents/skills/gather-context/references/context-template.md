# Context: `<target>` — <title>

> Written by the `gather-context` skill. A neutral input for planning, implementation or review.
> When this file is in `docs/specs/`, it is public: it holds no secrets, no credentials, no
> personal data and no real session content (see `docs/specs/README.md`). Name a person only by a
> public GitHub handle, and only when that person agreed.

| Field      | Value                                                              |
| ---------- | ------------------------------------------------------------------ |
| Target     | `<issue / PR / branch / request>` — [canonical source](url-if-any) |
| Consumer   | `<superspec / superspec-mini / simplespec / review / person>`      |
| Generated  | `<YYYY-MM-DD>`                                                     |
| Repository | `<head SHA>` against `<base SHA>`                                  |
| Confidence | `<high / medium / low>` — <reason from the source coverage>        |
| Verdict    | `context complete / complete with caveats / blocked on <X>`        |

## Summary

**Objective:** <the outcome, not the proposed implementation>

**Why now:** <a bug report, a user request, the roadmap, maintenance, or unknown>

**Current state:** <what exists or happens today>

## Blockers

- `<None>` or **<blocker>** — Why it blocks: … Who can resolve it: … Sources: <links>

## Open questions

- `<None>` or **<question>** — Consequence: … Who should answer: … Sources: <links>

## Requirements and decisions

### Acceptance criteria

- [ ] <criterion> — `explicit | implied` — Source: <link>

### Scope

**In scope:**

- …

**Out of scope:**

- …

### Decisions, constraints and ownership

| Item                                      | Status                            | Owner           | Evidence        |
| ----------------------------------------- | --------------------------------- | --------------- | --------------- |
| <decision/constraint/deadline/dependency> | `decided / proposed / unresolved` | <GitHub handle> | <link and date> |

## Verified evidence

### Issues and pull requests

- <fact or decision> — [issue, PR or comment](url)

### Earlier work and specs

- <PR, commit, spec or prior-art finding> — [source](url-or-path)

### Other linked sources

- <fact or decision, or `Not applicable` / `Not verified`> — [source](url)

### Data evidence

- <conclusion from a test, a fixture or the demo install, its steps and its limits, or
  `Not applicable` / `Pending`>

## Repository context

### Affected areas and data flow

- `<path>` — <why it is relevant>

### Earlier implementation and tests

- `<path or PR>` — <the pattern or the warning that it gives>

### Rules that apply

| Scope     | Rule to keep       | Source                                  |
| --------- | ------------------ | --------------------------------------- |
| `<paths>` | <enforceable rule> | `<AGENTS.md / CONTRIBUTING.md / skill>` |

### Risks and invariants

- <access checks, stored data, migrations, AI prompts, compatibility, performance, privacy>

## Contradictions and uncertainty

| Topic             | Source A       | Source B       | Consequence | Classification            |
| ----------------- | -------------- | -------------- | ----------- | ------------------------- |
| <topic or `None`> | <claim + link> | <claim + link> | <impact>    | `blocker / open question` |

## Source ledger

| Source            | Revision or date | Status                                                          | What it gave, or why it was unavailable |
| ----------------- | ---------------- | --------------------------------------------------------------- | --------------------------------------- |
| <URL, id or path> | <date or SHA>    | `verified / not found / unavailable / not applicable / pending` | <summary>                               |

## Link ledger

| Link  | Found in | Status                                      | Result or skip reason |
| ----- | -------- | ------------------------------------------- | --------------------- |
| <URL> | <source> | `read / unavailable / irrelevant / pending` | <finding or reason>   |

## Handoff

- **Facts that the next workflow can rely on:** <summary>
- **Check again before action:** <old or pending evidence>
- **Suggested next workflow:** `<superspec / superspec-mini / simplespec / review / decision owner>`
- **Human notes kept from an earlier artifact:** <notes or `None`>
