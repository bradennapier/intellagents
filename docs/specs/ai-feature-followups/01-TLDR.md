# AI feature follow-ups - RFC

**Spec:** ai-feature-followups
**Date:** 2026-12-08
**Status:** Review

---

## TL;DR

The app now uses AI models for Ask, session titles, session summaries, hook analysis and project summaries. This work lets the owner test each model, see every AI call, and decide when the costly AI work runs. Summaries become short, plain lists that anyone can read. Each hook and each project gets one clear place in the app.

## Why now?

- The owner chose models but cannot check that they work before a feature needs them.
- Nothing records what the AI features did, when, or why a call failed.
- The project summary feature had a model picker but no way to run it for many projects.
- The Hooks tab shows the same hook many times and reads as a wall of text.
- Summaries are one long sentence, not key points.

---

## Trade-offs that we make

| Decision                          | What we get                           | What we give                                                                                 | Reversible? |
| --------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------- | ----------- |
| Hook analysis only on request     | No surprise model costs               | No analysis appears on its own                                                               | Yes         |
| Session summaries only on request | No surprise model costs               | Each summary needs a click                                                                   | Yes         |
| Call log keeps facts only         | No second copy of session text        | The log cannot show what the model wrote                                                     | Yes         |
| The queue lives in memory         | A small design with no new store      | A restart drops the waiting calls                                                            | Yes         |
| One analysis for each hook script | One analysis serves thousands of runs | Two scripts that the collector cannot read share one analysis when their command is the same | Yes         |

---

## Other approaches that we considered

### A queue stored in the database _(not chosen)_

- **What it is:** each waiting call is a row, so a restart keeps it.
- **Why we did not choose it:** ClickHouse is a poor fit for a queue, and the Settings checks find the remaining work again after a restart.
- **We can choose it later if:** batches get large enough that a restart in the middle costs real time.

### A new analysis table keyed by hook _(not chosen)_

- **What it is:** a new table with one row for each hook key.
- **Why we did not choose it:** the existing table already works. A read-time join by key gives the same result with no migration of old rows.

---

## Risks

| Risk                                         | Likelihood | Impact | Mitigation                                                     |
| -------------------------------------------- | ---------- | ------ | -------------------------------------------------------------- |
| A provider does not report token counts      | Medium     | Low    | The log shows the call with empty token columns                |
| The new summary prompt writes long text      | Medium     | Medium | The eval checks the length and the shape                       |
| The port to the private repository conflicts | High       | Low    | One PR for each milestone, with the conflicts fixed in each PR |

---

## What changes

### For users

- A Test button next to each AI feature model.
- An "AI calls" page: what runs now, what waits, and the history.
- Each hook shows once in a session, grouped by when it runs, with its purpose first.
- An Analyze button on each hook, and a Settings list of hooks with no analysis.
- A "Write summary" button on each session. Summaries are short lists in plain English.
- A Settings list of projects with no summary, or an old one.
- A page for each project.

### For the system

- A new table `ai.calls` and a queue in the app server.
- A SQL function that gives one key for each hook script.
- The 10-minute job writes session titles only.

### Not in scope (explicitly)

- Prompt and reply text in the log.
- Money cost from a price table.
- A change to how the collector reads hooks.

---

## Phases

| Phase                         | Description                         | Status  |
| ----------------------------- | ----------------------------------- | ------- |
| Route                         | Tier chosen                         | Done    |
| Discovery                     | Context gathered, codebase verified | Done    |
| Specification & decomposition | Technical plan and task graph       | Done    |
| Advisor gate                  | Fresh-context review                | Pending |
| Execution                     | Feature built                       | Pending |
| Validation & convergence      | Gates green, spec agrees with code  | Pending |

---

_Technical details: [04-SPEC.md](./04-SPEC.md) | Research: [03-DISCOVERY.md](./03-DISCOVERY.md) |
Decisions: [02-CHANGELOG.md](./02-CHANGELOG.md)_
