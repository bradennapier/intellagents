# History coverage and app shots - RFC

**Spec:** app-shots
**Date:** 2026-11-28
**Status:** Review

## TL;DR

The transcript reader drops 30 kinds of history lines today, for example a message that the user sends while the agent works. This work shows each of them. A registry records a decision for every kind of line. A test fails when the registry and the transcript view disagree. Each update warns about new kinds of lines. The Python test suite fails on a new kind of line when a local install is set up, as the app tests already connect to one. Then it shows a T3 Code app shot as one card: the app name, the window title, the image and the element tree.

## Why now?

The owner sent an app shot while the agent worked, and the reader showed nothing. Install B holds 7,255 such mid-turn messages and 15,445 other dropped history lines.

## Open questions

None that block the work. The owner decides later:

1. The Codex app shot format. No sample exists. The parser has one adapter per source, so a sample adds one adapter.
2. Whether `async_hook_response` and `stop_hook_summary` lines show. The merged hook inventory (`idb.hook_runs`) reads only the `hook_*` attachments, so it shows neither.
3. The unknown line type test reads the type names and counts of the local install, as the app tests read it. It reads no text. It skips when no install is set up.
4. Whether to add the T3 Code store capture (M7, dropped). It would add the app icon, the app ID and the capture time. The prompt text already holds the whole capture.

## Trade-offs

| Decision                                                         | Gain                                            | Cost                                                                          | Reversible |
| ---------------------------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------- | ---------- |
| A one-time step in `migrate`, recorded in `idb.backfills`        | Old lines get their parts with no manual step   | The same reads as `rebuild` on the first `up`, in batches (time not measured) | Yes        |
| Mid-turn messages from the user count as prompts                 | Prompt counts and turns match what the user did | Counts in session lists rise                                                  | Yes        |
| The element tree stays in search                                 | Words that the window showed find the app shot  | Search for words such as "button" also finds app shots                        | Yes        |
| Old T3 Code files of mid-turn messages need `idb media-backfill` | No long automatic pass on each computer         | One manual command per computer                                               | Yes        |

## Alternatives not chosen

- **A new column in `idb.parts` for the message origin.** A schema change for one flag. `tool_name` already carries the hook event on hook parts.
- **Deduplication of mid-turn messages.** The check of 8,222 queued lines in the files of 2 computers found no copy that Claude Code writes.
- **Removal of the element tree from search.** It needs a pattern step on every part in 2 search queries.
