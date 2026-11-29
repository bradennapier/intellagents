# Hook inventory - RFC

**Spec:** hook-inventory
**Date:** 2026-11-28
**Status:** Review

---

## TL;DR

The collector reads the hook config of Claude Code and Codex and stores each unique hook once, with the places that configure it and the text of the script that it runs. A new "Hooks" tab on the session page, before Media, shows the hooks that ran in a session and the active hooks with no recorded run. When Ask is connected, a model explains each hook version once: what it runs, what that does, why it exists, and whether it looks unexpected or unused.

## Why now?

Hook rows fill the transcript, but a reader cannot see what a hook runs, where it comes from, or why it exists. Hooks run on every prompt and every tool call. An unexpected or unused hook costs time and can leak data. The owner asked for one place that shows this per session, with an agent's reading of each hook.

---

## Decisions for the owner

> Parent defaults are in force. The owner can change each one.

### 1. Which provider runs the analysis (parent default)

The model provider of Ask (`./intellagents ask`), with the first available model of its catalog. No Ask: no analysis, facts only.

### 2. Script text to the model (parent default)

The collector stores the script text locally (at most 128 KiB). The hook analysis call gets the text only when the Settings switch "Send hook script text to the model" is on. Off by default. The switch does not control Ask chat or agent tokens (decision 5).

### 3. The command line goes to the model without redaction

**Context:** parent default 2 sends the command line (for an `http` handler, its URL). A command can hold a token, for example a `curl` header. The Hooks tab also shows the whole command, while the transcript keeps showing only the launcher (`parts.sql:9-10`, "the other command arguments can contain secrets").

| Option                                                 | Pros                 | Cons                                      |
| ------------------------------------------------------ | -------------------- | ----------------------------------------- |
| A: send as is (built)                                  | simple, full context | a token in a command reaches the provider |
| B: hide `NAME=value` and `Authorization:` values first | fewer leaks          | a rule that can miss forms, more code     |

**Recommendation:** A now. Revisit if a real command holds a token.

### 4. The analysis runs when a viewer opens the tab

Each hook version costs one model call, once. Nothing runs in the background. At most 2 calls run at a time. An "Analyze again" button runs a new call. A failed call runs again after 1 hour.

### 5. Ask chat can read the stored script text

**Context:** the collector stores script text in the install database (parent default 2). The `reader` user can read every table, so Ask chat and agent tokens can read the text and send it to their model providers. The Ask catalog lists the `script_text` column on every turn. So parent default 2 ("the text goes to the model only when the switch is on") cannot hold as written without a grant change and an SQL guard change. The built switch controls only the hook analysis call.

| Option                                                                                                                              | Pros                                                                                                            | Cons                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| A: store the text, the switch controls the analysis call, the Settings card says that Ask chat and agent tokens can read it (built) | same rule as transcripts, which already hold file contents that Ask can read; the Hooks tab can show the script | Ask chat or an agent token can send script text to a provider with the switch off              |
| B: the collector reads scripts only after a local opt-in (`capture on` option)                                                      | no script text in the database by default                                                                       | a second switch outside the app; the Settings switch cannot turn it on                         |
| C: a column grant (`REVOKE SELECT(script_text)` for `reader`) and an SQL guard rule for `raw_lines` hook rows                       | the switch holds for Ask chat too                                                                               | a grant change in `users.d/idb.xml`, a guard change, and `raw_lines` lines still hold the text |

**Recommendation:** A. Revisit if a hook script on the owner's computers holds a secret.

### 6. The collectors' own hooks are left out

The collector skips each handler that matches the collector pattern of the transcript view (both collectors). So they show nowhere in the Hooks tab, like in the transcript.

### 7. Which model analyzes hooks

The first available model of the Ask provider's catalog, the "Server default" of Ask settings (`claude-opus-5-5` first when the provider has it; with OpenRouter or Ollama, the first model by name). No setting changes it. The Ask composer saves its model choice on every switch, so a tie to the Ask default model would change the analysis model by surprise. A model select on the Hook analysis card is a follow-up. One call can hold about 35,000 input tokens with a 128 KiB script and the switch on.

---

## Trade-offs we are making

| Decision                                                                                                                                  | What we gain                                       | What we give up                                                                                       | Reversible? |
| ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ----------- |
| Hook config travels as `meta` rows of `raw_lines`                                                                                         | no ClickHouse grant change, `rebuild` works        | 2 more record kinds in `raw_lines`                                                                    | Yes         |
| Runs come from transcript records only                                                                                                    | no new hook, no wait on prompts                    | a quiet successful run leaves no record; counts are lower bounds                                      | Yes         |
| The tab shows the current config                                                                                                          | one simple read per sweep                          | a session from last month shows today's config                                                        | Yes         |
| One model call with all facts, no tools                                                                                                   | low cost, no tool access to files                  | the model cannot read more than the collector stored                                                  | Yes         |
| No global Hooks page                                                                                                                      | smaller change                                     | cross-session view only as counts in each card                                                        | Yes         |
| Not read: skill and subagent frontmatter, Codex plugins, Codex managed hooks, Codex project `config.toml`, Claude plugin manifest `hooks` | smaller collector                                  | such hooks show as "not in the hook config" when they run                                             | Yes         |
| "Unused" from the model means "cannot run or cannot have an effect", never "no recorded run"                                              | no false "unused" for quiet guards                 | a hook that runs but does nothing useful is not flagged                                               | Yes         |
| The demo and the tests read only files under their `$HOME`                                                                                | no real file reaches the demo                      | `/etc` sources are not shown in the demo                                                              | Yes         |
| One stored analysis per version                                                                                                           | one model call per version                         | a result that rests on runs (exit 127) stays until "Analyze again"; each card shows the analysis date | Yes         |
| With the switch off, the model does not guess what a stored script does, and the server adds "The script text was not sent."              | no invented script behavior                        | most script hooks get a thin analysis until the switch is on                                          | Yes         |
| A session folder on a network mount that does not answer can hang the sweep                                                               | every known folder is checked, with no extra state | all transcript capture stops until the mount answers (macOS `/Volumes` is never read)                 | Yes         |

---

## Alternative approaches considered

### A new ingest grant and direct inserts into the hook tables _(not chosen)_

- **What it is:** the collector inserts into `idb.hooks` like it does into `idb.attachments`.
- **Why we passed:** a grant change in `users.d/idb.xml`, and `rebuild` could not refill the tables.

### Read hook commands at query time from `raw_lines` _(not chosen)_

- **What it is:** no `idb.hook_runs` table. Each query looks up the raw line of each hook part.
- **Why we passed:** all-time counts would read thousands of `raw_lines` granules.

### A background analysis job _(not chosen)_

- **Why we passed:** it spends money on hooks that nobody looks at, and needs a scheduler in the explorer.

### A daily resend with a freshness rule instead of tombstones _(not chosen)_

- **What it is:** each source row goes out once a day, and a source is active when its host saw it within 36 hours of that host's latest hook sweep.
- **Why we passed:** the data advisor of round 5 approved the tombstone rules of version 5, and a switch would need a new review. It stays the simpler fallback if the tombstone rules show defects in use.
