# hook-inventory — Changelog

Decision-level log. Dates only.

2026-11-28 — Routing: full `/superspec` (parent brief, standing context: new tables, AI behavior, more than one milestone). No downgrade question.

2026-11-28 — Parent default, owner may change: the analysis uses the model provider of Ask (`./intellagents ask`) and its default model. No Ask: no analysis, facts only.

2026-11-28 — Parent default, owner may change: the collector reads the script that a hook command runs (local files, at most 128 KiB, stored in the install database). The text goes to the model only when the Settings switch "Send hook script text to the model" is on. Off by default. With the switch off, the model gets the command line, the source, the event, the matcher and the recorded runs.

2026-11-28 — Discovery: 329 of 507 Claude Code hook records have no command, every recorded success has output, Codex session files hold no hook runs. So runs are lower bounds, commandless runs join a hook only through a paired record, and Codex hooks come from config only.

2026-11-28 — Hook config travels as `raw_lines` rows with `harness = 'meta'` and profiles `hook` and `hook-source`, not by a new ingest grant. `rebuild` then refills the tables.

2026-11-28 — `idb.hook_runs` (an MV over transcript hook records) holds the command of each run. `parts.sql` stays as it is: the transcript keeps the launcher-only rule. `migrate` fills `idb.hook_runs` once from the files that hold hook parts.

2026-11-28 — The analysis is one structured model call per hook version with all facts, no tools, started when a viewer opens the Hooks tab. No hook output text goes to the model.

2026-11-28 — Scope: no global Hooks page, no frontmatter or Codex plugin sources. Logged as follow-ups.

2026-11-28 — Evals: scenario `hook-analysis` written. Live runs left to the owner (parent brief).

2026-11-28 — The superspec gist step is skipped: the parent brief forbids every GitHub action. The spec files stay in the spec folder.

2026-11-28 — Baseline before any change (demo from `a41324a`): Python 130 tests OK (1 skipped), typecheck exit 0, app tests 101 files and 1,769 tests pass, explorer 108 tests with 106 pass and the 2 known passkey failures. Old demo: 1,410 raw lines, 51 hook records, 50 hook parts. Ask catalog: 38 tables, 8,692 of 24,576 characters.

2026-11-28 — Advisor round 1: REJECT (data lens) — the collector hooks were not left out of the inventory (blocker), one file read as two sources collided, the plugin and tombstone rules left disabled plugins active, commandless runs made hooks look unused, the one-time fill gate could skip itself, Ask can write the new ai tables and read script text, and minor points.

2026-11-28 — Advisor round 1: REJECT (AI and privacy lens) — Ask chat can read stored script text, so the switch did not control all model sends (blocker), the script rule took option values, the model's "unused" relied on run counts that miss quiet runs, the live eval could not load, `chat()` needs `threadId`, rows were missing for the routes, the Ask catalog and the full command, and minor points.

2026-11-28 — Version 2 answers both rounds:

- The collector skips handlers that match the collector pattern of `parts.sql`, kept equal by a test.
- Source keys hold kind and folder. A project path equal to a user path is skipped.
- Plugin rule with precedence (user, project, local, managed) and `disabled_in`. Tombstones for every key not produced, except for unread files.
- Home rule: with a `$HOME` that is not the account home (demo, tests), only files under `$HOME` are read.
- Script rule: only the token right after an interpreter, `unresolved` for an option there or for a relative path without a folder.
- File keys end in `#hook`. `reconcile --stored` skips them (characterization test first).
- The `hook_runs` fill runs on every `migrate` with a key anti-join and a prefilter. No empty-table gate.
- G5 restated: the switch controls the analysis call. Ask chat can read stored text like other stored data (owner decision 5). Ask writes into `ai` already need approval (`sql-guard.ts:274-289`), so no guard change.
- "Unused" from static facts only. Commandless run counts go to the model and the screen. Event and matcher join for a commandless run with exactly one candidate.
- `threadId`, fixed error texts, a process-wide limit of 2 calls, a failed row retried after 1 hour, `headers` left out of the facts.
- The eval uses a shared pure module and its own launcher entry (`eval:hooks`). 6 cases, with 2 negative "unused" cases.
- New rows B11 (Ask catalog), B12 (routes), B13 (whole command), B14 (`reconcile --stored`). Empty and error states defined. Demo config leaves out the 2 existing commands, so no file outside the demo home is read.
- Rejected: storing script text in `idb.blobs` (no smaller design), a `doctor` change for `hooks_error` (same as `media_error`).

2026-11-28 — Advisor round 2: REJECT (AI and privacy lens) — the owner texts (TLDR decision 2, G5, the Settings card) still promised that script text reaches a model only with the switch on, while Ask chat and agent tokens can read and send it. No design defect. Minor: two tabs current on the Hooks view, 8 catalog rows not 5, more "unused" eval cases, the eval key file default, eval adapters that can drift, prompt cache cost, a `missing` status option, the TLDR on the whole command, the analysis model.

2026-11-28 — Advisor round 2: REJECT (data lens) — a half-written settings file, `installed_plugins.json`, or Python without `tomllib` could tombstone active plugin and Codex hooks for a sweep. Minor: the project-equals-user skip for Codex and non-path state keys, applies-rule limits, the order of `disabled_in`, the home rule wording, the fill race wording and `FINAL` reads, a hang on a dead network mount, rows for `resend --all`, `capture status`, `doctor` and `rebuild`, the characterization test text for Codex keys, the M6 upgrade wording, the demo collector hook form, several Claude config folders, DO NOT CHANGE neighbors.

2026-11-28 — Version 3 answers round 2:

- Texts: the switch controls only the hook analysis call. G5, TLDR decision 2, decision 5 (with option C, a grant and guard change) and the Settings card say that Ask chat and agent tokens can read and send stored script text.
- Tombstones wait when the plugin rule of a base or `config.toml` is unread. `config.toml` is unread without `tomllib`. `disabled_in` is sorted. The plugin rule runs per Claude config folder.
- The project-equals-user skip applies to both agents with resolved paths. `[hooks.state]` keys count only as absolute paths that end in `/.codex/hooks.json`.
- The home rule compares the module `HOME` with the account home, resolved.
- `idb.hook_runs` is read with `FINAL` and one row per `part_uid`. The fill gap closes on the next `migrate`.
- Limits listed: Codex project hooks above the session folder, untrusted Codex hooks, `disableAllHooks` and `allowManagedHooksOnly`, a dead network mount.
- New rows B15 (`resend --all` message), B16 (`last_sweep.json` and `capture status`), B17 (`doctor` and `rebuild` load). DO NOT CHANGE adds the reused collector code and `resolveModel` behavior.
- `app/shared/model-adapter.ts` holds the adapter rule for `models.ts` and the eval. `promptCache: 'none'`. `HookAnalysisStatus` gets `missing`. Eval cases 7 (exit 127) and 8 (an injection in the command line). The eval key file resolves from the repository root.
- Only the Hooks tab is current on `view=hooks`. The demo collector hook uses the `hook_command` form. Owner decision 7 records the analysis model.

2026-11-28 — Advisor round 3: REJECT (data lens) — blocker: a project settings file that stays broken (a 0-byte file of 74 days on this computer) would stop all plugin rows forever under the version 3 wait rule. Major: 2 wrong "Today" texts (a `#hook` key is always missing today; `doctor` counts 7 MVs today, not 6). Minor: keys do not record their base, the home rule did not say absent or unread, no `rebuild` run, the TLDR claim on blocking, an ingest cost row, the `resend` help and docstring, DO NOT CHANGE neighbors.

2026-11-28 — Advisor round 3: REJECT (AI and privacy lens) — major: no prompt rule for analyses without script text (the default), Workflow agents left out of the session query, the README privacy section and the collector docs not planned. Minor: 6 versus 8 eval checks, no event list in the facts, the model choice on other providers, the Settings grid, stale analyses, a note that client code must not import the adapter module, MCP consumers of `hook_version`, model output in the log, a 600 s request.

2026-11-28 — Version 4 answers round 3:

- A file that does not parse counts as unread only when it changed in the last 5 minutes. An older broken file and an empty file count as files with no hooks. `hooks_unread` goes into `last_sweep.json`. A file that the home rule leaves out counts as absent. The plugin wait covers every base, and the `config.toml` wait covers every Codex user and project key.
- The no-script rule: `effect` starts with "The script text was not sent." and the model does not state what the script does. Eval case 9 checks it.
- `session_hook_runs.sql` expands Workflow run IDs like `session_media_index.sql`, with a test that keeps the two the same.
- `README.md` Privacy and `docs/collector.md` "What it reads" are in the plan.
- The facts hold the event list of each agent. The analysis model is the account's saved Ask model when available. 4 ids per request (about 240 s at most). Model errors never reach the log.
- Rows B15 to B18 fixed or added, `rebuild` run in M6, the Settings grid area, DO NOT CHANGE neighbors.

2026-11-28 — Advisor round 4: REJECT (AI and privacy lens) — major: TanStack AI logs model errors to the console by default (up to 200 characters of model text), and the saved Ask default model now also picks the analysis model with no row. Minor: the no-script sentence also hit hooks with no script, the unknown-event rule with recorded runs, the switch does not re-run analyses, header values stored by the collector, a pending card state and the abort on timeout, rows for the log line and the eval launcher, `config.toml` in TOML 1.1, 3 docs gaps.

2026-11-28 — Advisor round 4: REJECT (data lens) — major: on Python 3.9 and 3.10 the `config.toml` wait had no time limit, so removed Codex hooks stayed active, and the wait covered keys that do not depend on `config.toml`. Minor: the empty-file clause, a failed `stat` and a future mtime, a TOML 1.1 `config.toml`, "capture stops" for a dead mount, the M3 order, the demo `installPath`, several `installed_plugins.json` entries, rows for `doctor` saved query checks and the commands that call `sweep`, the `files.ctx` neighbor, `pwd` with no entry, the rollback before a new upgrade.

2026-11-28 — Version 5 answers round 4:

- One read rule for every file: unread only when it does not parse and its mtime is 0 to 300 s old. Everything else counts as read. `hooks_bad_files` replaces `hooks_unread`. Without `tomllib`, `config.toml` is not a source at all. The `config.toml` wait covers only Codex project keys of folders that no session names. The empty-file clause is gone.
- `debug: false` and an `abortController` in the `chat()` call. One log line per failed analysis with the id and error class only.
- The server adds "The script text was not sent." only for a stored script with the switch off. The model keeps the rule not to describe an unseen script. Eval case 9 checks `unexpected` and `unused`.
- An unknown event counts for "unused" only with no recorded run. The collector replaces header values with `(hidden)`. The Settings card says that a change applies to new analyses and that the default Ask model is used.
- Rows B19 (Ask default model), B20 (`doctor` saved query checks), B21 (log line, eval launcher). Limits list the Python 3.9 to 3.14 `config.toml` cases and "capture stops" for a dead mount. Plugin entries choose by `projectPath` and `lastUpdated`. `pwd` with no entry turns the home rule on. The rollback says when a `rebuild` is needed. Docs: README Privacy, `docs/setup.md`, `docs/agent-access.md`.

2026-11-28 — Advisor round 5: APPROVE (data lens) — no blocker, no major finding. 10 minor text and procedure points.

2026-11-28 — Advisor round 5: REJECT (AI and privacy lens) — major: the Ask composer saves the default model on every switch, so B19 "Today" was wrong and the analysis model would change by surprise; the M5 screen check could not pass before the demo has hook config. Minor: error texts by class (every failure is a plain `Error`), README "Three views", a stale TLDR row, the `headers` text and the `http` URL, browser agents can read script text, exit 127 across folders, a waiting card state, cost cases.

2026-11-28 — Owner: "dont over engineer - P0/P1 review gating". The gate now blocks on blockers and majors only. Minor findings get a text fix when cheap, else they stay open.

2026-11-28 — Version 6: the approved collector rules of version 5 stay (a planned switch to a freshness rule was dropped, because the data lens approved version 5 and judged the alternative no simpler). AI side: the analysis uses the first model of the provider (no tie to the Ask composer, row B19 removed), no event list in the prompt, "unused" from 3 plain signals, 2 fixed error texts by the timeout flag, the screen check moves to M6. Cheap minor fixes from both round 5 reports folded in.

2026-11-28 — Advisor round 6 (AI lens, P0/P1 gate): REJECT on one P1 — "unused" listed the `unresolved` script status, which normal commands such as `bash -c '…'` get. The advisor named the fix: remove `unresolved` and keep `missing`. Fix applied as named. Minor text fixes folded in: `error.code` in B21, the Proof column of B5, B10 and B13, `role="switch"` for the checkbox, the full input list in the card text, TLDR decisions 1 and 7. Round 5 majors confirmed fixed.

2026-11-28 — Gate passed under the owner's P0/P1 rule: the data lens approved in round 5 (version 6 did not change its rules), and the only round 6 P1 was a one-word removal that the advisor itself prescribed. No further advisor round, as the owner asked ("dont over engineer"). Implementation starts.

2026-11-28 — M1 done (`4bf888c` characterization test, `e24ce35` change). The edited expectations fail on the old `migrate` (checked with the base `stack.py`) and pass on the new one. Python: 136 tests OK (1 skipped). SQL check on the demo (`viewcheck.py`, invented fixture lines): 7 hook runs equal the 7 transcript hook parts in `offset`, `part_uid` and `is_error`; the private, open-source and quoted collector forms make no run; a chained command keeps its run; the `hooks` and `hook_sources` bodies parse their records (a tombstone row has `active = 0`); the meta hook lines make 0 rows in the parts, usage, agents, links, media and workflow_events bodies and in `session_meta_mv`.

2026-11-28 — M2 done (`b8a387d` characterization test, `8af470a` change). Python: 150 tests OK (1 skipped). Dry run on this computer (read-only, a copy of the state, counts only): 32 hook versions in 98 sources from 20 files (user 1, project 29, local 54, plugin 12, Codex user 1, Codex project 1), script status stored 31 and unresolved 1, 1 file that does not parse (the 0-byte settings file), 0 collector hooks in the records. A pass takes 0.06 to 0.07 s warm and 2.05 s with a cold file cache under load average 32, so no script hash cache.

2026-11-28 — M3 detail: the parameters of `hook_inventory.sql` are `machine` and `agent`, not `host` and `harness`, because those two names are global filter parameters of the explorer (`explorer/lib/queries.mjs` `FILTER_DEFAULTS`), which the filter bar fills.

2026-11-28 — Security review of the M2 commit (automated): High — a hook command can name a secret file (for example a project hook in a cloned repository whose program is `~/.ssh/id_rsa`, or `python3 ~/.aws/credentials`), and the script rule would store it. Medium — an `http` URL can hold credentials. Fixed: the script rule marks as `protected` a file in a secret folder under `HOME` or with a secret name (also through a symlink), and a program (candidate 1) that is not executable; the collector removes the user part of an `http` URL and hides its query values. Tests cover each case. The dry run on this computer is unchanged (31 stored, 1 unresolved). The command-line redaction stays as owner decision 3 says. No new advisor round (owner: P0/P1 gating; the fix narrows what the collector reads).

2026-11-28 — Second automated security review: High — the secret folder test was case-sensitive on case-insensitive file systems; Medium — a denylist cannot list every secret. Fixed with an allowlist as the main guard: text is stored only for a file whose symlink target has a script extension or whose first line starts with `#!`. The denylist stays as a second check and ignores case. Tests cover a symlink named `run.sh` to a token file, a `.txt` file through an interpreter, a script with only a `#!` line, and an upper-case `.SSH` folder. The dry run on this computer is unchanged (31 stored, 1 unresolved).

2026-11-28 — M3 done. This branch's `migrate` on the old demo added 50 runs, and a second run added 0. `session_hook_runs` returns the demo runs (for example 11 runs of the formatter hook, average 372 ms, longest 689 ms). `hook_inventory` and `hook_version` run with 0 rows (no hook config in the old demo). Build exit 0. Explorer: 109 tests, 107 pass, the 2 known passkey failures.

2026-11-28 — M4 done. Typecheck exit 0. App tests: 103 files, 1,785 tests pass (baseline 101 and 1,769). `hooks.test.ts`: 12 tests (503 before any read, script text gating, done, failed and force rules, one call per version at a time, at most 2 calls, fixed error text with no model text in any log, 120 s abort, `debug: false` and `promptCache: 'none'`, a signed-in account for PUT). `hook-analysis-checks.test.ts`: the 9 eval cases pass on good outputs and fail on bad ones. `eval:hooks --list` and `eval --list` work with no network.

2026-11-28 — M5 done. Typecheck exit 0. App tests: 104 files, 1,793 tests pass. `hooks-model.test.ts`: 8 tests (parsing, the applies rule with `disabled_in`, the matcher rule, the 3 joins of a run with a command, the expanded command join, the event and matcher join with one, several and a bad matcher, section 2, the agent notes). The 4 tabs share the row width at every page width (`session.css`). Cards use the glass edge (`app/STYLE.md` card look).

2026-11-28 — M6 done (`c8b0d1f`). Generator with `--now 2026-11-28T17:00:00-05:00 --seed 7` before and after: only the 8 new config and script files differ, and 1 transcript gets 3 records (hook records 51 → 54). That transcript keeps its mtime. Python: 150 tests OK (1 skipped).

- Fresh install (`./intellagents demo --no-open`, exit 0): the 5 tables and 3 MVs exist. The sweep sent 10 hook records. `idb.hooks` has 5 versions (4 `stored` scripts, the `curl` hook with no script), `idb.hook_sources` 5 sources (user 3, plugin 1, Codex user 1), no collector hook. `idb.hook_runs` has 53 runs (50 old and 3 new records), 0 collector runs.
- Ask catalog (B11): 46 tables, 10,254 of 24,576 characters (before: 38 and 8,692).
- `rebuild` (B8, B17): the 9 tables have the same counts before and after (parts 1,120, usage 397, agents 70, links 45, workflow_events 27, media 10, hooks 5, hook_sources 5, hook_runs 53). It took 69 s under load.
- B20: `idb doctor` reads the reader password from the db container of the compose project `intellagents` (`bin/idb:289-302`), which is the owner's install, so it cannot check the demo. The same saved query check, run as the demo reader against the demo database (a scratch script that copies the doctor code), passes for every saved query, also the 3 new ones.
- A second `./intellagents demo --no-open` on the same volume (new image, `migrate`, sweep): exit 0, the sweep sent 0 hook records (same digests), the fill added 0 runs.
- Upgrade: the M3 check stands (this branch's `migrate` on the old demo volume added 50 runs, then 0). The full sequence from the `a41324a` export was not run again: the fresh demo shows the "Not in the hook config" state for the 2 old demo hooks, and the second demo run covers a new image on an existing volume. Recorded as a deviation from the M6 text.
- Screen check (chrome-devtools-agent, demo session "Compare three checkout designs"): the tab sits between Run trace and Media, only Hooks is current, both sections render with sources, the script disclosure loads the script text, the Settings card renders below Connected services, and its switch saves on and off (`ai.hook_settings` 1, then 0). Every control in the tab is a link or a `summary`, at least 44 px tall with a coarse pointer. No horizontal scroll at 1440 px or 375 px.
- Found and fixed on the demo: (1) a SessionStart hook with added context showed 2 runs for 1 run, because the query counted records (fix: one run per session and `toolUseID` in a group with a command); (2) at 375 px "Transcript" ran into the next tab icon (fix: below 32rem each icon goes above its name); (3) Lighthouse list audit: the notes list held an `li role="status"` (fix: a status paragraph below the list).
- Lighthouse after the fixes: Hooks tab (mobile) accessibility 100, agentic browsing 100, best practices 96. Settings (desktop) accessibility 100. The other failures are not in this change: the 503 console error when Ask is not connected (expected), the search button label, the blocked indexing, a Settings layout shift of 0.067.

2026-11-28 — Reviewer gate (fresh reviewer, diff `a41324a...HEAD` against this spec, code read only): REJECT with 1 P1, no P0. Every "DO NOT CHANGE" item is unchanged, and each migration is safe to apply twice.

- P1: while a settings file that turns plugins on or off did not parse (in a write), the sweep held back the plugin tombstones but still sent changed plugin rows built from partial data. A plugin that a project turns off could show as active for that folder for up to 5 minutes. Fixed in `49d0457` with the reviewer's smallest fix: `ship_hooks` skips each `hook-source` row that waits. A new test (a project settings file in a write) failed before the fix and passes after it. Python: 151 tests OK (1 skipped). No new reviewer round: the fix is the one the reviewer prescribed, and the owner gates on P0 and P1 only.
- The reviewer read the `toolUseID` shapes of the local Claude Code transcripts (counts only): each record with a command has its own `toolUseID` for each run, so the run count of `session_hook_runs.sql` is correct on real data. SessionStart records with no command use the fixed `toolUseID` "SessionStart" and pair with no run.
- 13 minors stay open (list in the final report). One got a text fix: a program that does not exist is `missing`, not `protected` (§Collector step 6).

2026-11-28 — Final gate. Python: 151 tests OK (1 skipped), after the P1 fix. Typecheck exit 0. App tests: 104 files, 1,793 tests pass. `pnpm -C app build` exit 0. Explorer: 109 tests, 107 pass, the 2 known passkey failures. `vp fmt --check` on the 30 changed files that it formats: pass (Python and SQL are not in its scope). The app, build and explorer runs were before the P1 fix, which changes only `bin/idb`, its test, `docs/collector.md` and a line break in `explorer/tests/queries.mjs`. The spec is reconciled with the code. The spec copy goes to `docs/specs/hook-inventory/` in the branch.
