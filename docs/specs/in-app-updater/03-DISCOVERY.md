# Discovery: in-app updater

Base: `origin/main` at `23e06e3` ("Capture Pi sessions (#18)"). The freshness gate passed (`git merge-base --is-ancestor origin/main HEAD` exits 0). Code search used `rg` and file reads. No language server was used for the Python and JavaScript files. The TypeScript symbols that the spec names were found with `rg` and read at the cited lines.

## Overview

The owner wants the app to show "Update available" with the highlights of the new version, and to run the whole update from the app: new code, database changes, view rebuilds, the collector, and the history catch-up. Today each of these is a terminal command, and the app knows nothing about versions.

## Requirements

From `00-INITIAL_PROMPT.md`:

1. An "Update available" button with a hover card of highlights, richer than the card of T3 Code.
2. An owner-only action in the app that runs the update, with live progress for each step.
3. A host updater service runs the update steps. The app gets no Docker access and no schema rights (answers of 2026-12-06).
4. Each update rebuilds only the views whose body changed. `./intellagents up` does the same.
5. The host updater checks for a new version every 6 hours. One line in `.env` turns the check off.
6. A new harness catches up its history. This shipped with Pi capture (`bin/idb:2052-2062`, `bin/idb:2247-2248`). The updater shows its progress. The catch-up runs in the background after `kick` (`intellagents:204-205`) and often lasts longer than the update job, so the rail and the Settings card show it, not only the dialog.
7. Collector self-update for other computers belongs to the port to the private copy, not here.

## Current state

### Install and update path

- `./intellagents` is a Python script that uses only the standard library (`intellagents:1-17`). It imports `scripts/stack.py` (`intellagents:36-38`).
- `update` runs `git pull --ff-only`, then `os.execv` of the pulled `intellagents up` with the same flags (`intellagents:355-361`).
- `up` runs `check_docker`, then `start(MAIN)`: `docker compose up -d --wait --build` and `stack.migrate` (`intellagents:159-170`, `intellagents:193-195`). Then, without `--no-capture`, it runs `bin/idb capture on` and `bin/idb kick` (`intellagents:196-205`). Without `--no-open`, it opens the browser (`intellagents:212-213`).
- The flags of `up` are not stored anywhere. `update` passes only the flags that it got (`intellagents:359-360`).
- `demo` uses the same `start` with `.env.demo` and the project `intellagents-demo` (`intellagents:241-280`, `intellagents:113`). Both installs share the image tag `intellagents-app:local` (`compose.yaml:50`).
- Nothing stops two `up` runs at the same time.
- The repository has no tags, no GitHub releases, no CHANGELOG and no `.github/` folder (checked with `git tag -l`, `gh release list` and `ls`).
- The collector `VERSION` is `0.6.0` (`bin/idb:57`). It changes by hand. It changed once in 149 commits.

### Database changes and view rebuilds

- `stack.migrate` applies the SQL files, then runs `CREATE MATERIALIZED VIEW IF NOT EXISTS` and `ALTER TABLE ... MODIFY QUERY` for each of the 9 views of `MVS` (`scripts/stack.py:20`, `scripts/stack.py:297-310`). Each statement is safe to repeat (`AGENTS.md:25`).
- `stack.sql` runs SQL as the localhost `default` user through `docker exec ... clickhouse-client` (`scripts/stack.py:265-279`). Values go only through `params`. `escaped` prepares a parameter value with newlines (`scripts/stack.py:79-81`).
- A new body applies only to new rows. Stored rows keep the output of the old body until `rebuild` runs.
- `stack.rebuild` test-inserts 0 rows into each view table, truncates all 9 tables, and refills them from `idb.raw_lines FINAL` for each host and 32 file buckets (`scripts/stack.py:429-444`). Then it writes the history backfill marker (`scripts/stack.py:446-449`, `scripts/history.py:205-206`).
- `rebuild` is a hidden command (`intellagents:414-415`). Neither `up` nor `update` calls it. `AGENTS.md:25` tells contributors to run it by hand after a change in `stack/sql/mv/`. Nothing tells an install owner.
- View bodies changed in 10 of 149 commits. `parts.sql` changed in 9 of them (`git rev-list --count HEAD -- stack/sql/mv/<name>.sql`).
- No code stores a hash of a view body. The only stored migration state is `idb.backfills` (`stack/sql/001-schema.sql:124`).
- While a view table is empty or half full, the pages that read it show partial data. The materialized view keeps writing new rows during the refill. The view tables are `ReplacingMergeTree`, so a row that the refill and the view both write is kept once (`stack/sql/001-schema.sql:69,77,85,105,115`).

### Probe: a body hash that ignores comments

- ClickHouse `formatQuery` removes `--` and `/* */` comments, keeps the text of strings, and accepts the `__SRC__` placeholder. Probe: `clickhouse local` 26.11.5.8 (the image of `compose.yaml:8`), `formatQuery('SELECT a, -- note\n b FROM __SRC__ /* x */ WHERE c = ''-- not a comment''')` gave `SELECT a, b FROM __SRC__ WHERE c = '-- not a comment'`.
- Each of the 9 files in `stack/sql/mv/` passes through `formatQuery`. `hex(SHA256(formatQuery(body)))` stays the same after an added comment line and an added inline comment. Probe: each file as `RawBLOB` input to `clickhouse local`, with and without the edits.
- So a comment or a whitespace edit does not start a rebuild. A change to the SQL does.
- `clickhouse format --multiquery --oneline` (in the same image) parses each `stack/sql/*.sql` file with exit code 0 and prints one statement on each line. It found all 27 functions. On an invented file, it removed a comment that ends with `;` inside a function, a comment after the final `;` and a block comment, and it printed a newline in a string as `\n`. A view body with `__SRC__` replaced and `;` added gives 1 line.
- 4 views call 8 SQL functions (`parts`, `usage`, `agents` and `media`). Each function is one `CREATE OR REPLACE FUNCTION <name> AS` statement in `stack/sql/` (`stack/sql/001-schema.sql:6-37`, `stack/sql/095-worktree-name.sql:2`, `stack/sql/099-media.sql:12-20`). Their output is stored in view columns, so a function change also needs a rebuild. `scripts/stack.py:395-402` is a hand repair after one such change.

### App container and server

- The app container runs as `node` over files that root owns (`Dockerfile:22-27`). It has no Docker socket, no `.git` and no repository mount (`compose.yaml:72-79`, `.dockerignore:4`). It cannot update itself.
- The app does not know its version: `app/package.json:4` says `0.0.0`, and the image has no git data.
- Compose publishes every port on `127.0.0.1` only (`compose.yaml:20-22,42-43,80-81`). The host reaches the app at `http://127.0.0.1:<IDB_PORT>`.
- The server is plain `node:http` with one `handle` function (`explorer/lib/app.mjs:398-503`).
- Machine calls use HTTP Basic with `EXPLORER_PASSWORD` on a fixed list of routes (`explorer/lib/app.mjs:431-433`, `explorer/lib/app.mjs:466-469`). The password is in `.env` (`intellagents:85-88`).
- `/api/ai/*` refuses a POST, PUT, PATCH or DELETE without `Sec-Fetch-Site: same-origin`, except native MCP (`explorer/lib/app.mjs:262-264`). A host process cannot send that header in good faith, so the routes of the host updater cannot live under `/api/ai/`.
- `agent-tokens.mjs` is the model for a route family of the explorer with its own store and its own origin checks (`explorer/lib/agent-tokens.mjs:10-30`, `explorer/lib/agent-tokens.mjs:66-80`). Its store is a `node:sqlite` file in `ASK_CONNECTOR_DIR` (`explorer/server.mjs:22`, `explorer/server.mjs:60`). Compose sets that folder to the `app-state` volume (`compose.yaml:63`).
- The client has no toast. The live region `announce` exists (`app/src/shell/announce.ts:1-21`).
- The browser cannot call GitHub: the CSP has `connect-src 'self'` (`explorer/lib/app.mjs:53`).

### Owner rule

- `isInstallOwner(req)` is the owner check (`app/server/account.ts:29-37`). The explorer sets `req.explorerInstallOwner` from `identity.isOwner` (`explorer/lib/app.mjs:461`).
- Local mode: the owner is the one password account. OIDC mode: an account whose verified email is on `ownerEmails`. No list gives no owner (`app/server/explorer-identity.ts:393-398`).
- One route is owner-only today: `PUT /api/ai/hooks/settings` (`app/server/hooks.ts:353-355`).
- `GET /api/account` sends the identity object without an owner flag (`explorer/lib/app.mjs:487`). The client schema drops unknown keys (`app/src/data/account.ts:6-11`). So the client cannot know today whether the viewer is the owner.

### App shell

- `RailFooter` holds `AccountStatus` and the Classic link at the foot of the rail (`app/src/shell/Rail.tsx:12-22`). The rail is hidden below 720 px (`app/src/shell/shell.css:230-234`). The phone "More" sheet holds the same footer items (`app/src/shell/TabBar.tsx:16-47`).
- `NAV_ITEMS` holds routes only (`app/src/shell/nav.ts:38-51`). An update button is not a route, so it does not go in `NAV_ITEMS`.
- `HoverCard` is a `popover="hint"` with an `inert` body and no pointer events. Its source says to put nothing clickable in a card (`app/src/shell/hovercard/HoverCard.tsx:275`, `app/src/shell/hovercard/HoverCard.tsx:372`, `app/src/shell/hovercard/hovercard.css:35`). Hover cards render only for a fine pointer (`app/src/shell/phone.ts:13`).
- Every popover uses a class from `overlay.css`. `overlay-surface.test.ts` enforces it (`app/src/shell/overlay-surface.test.ts:47-61`).
- The dashboards `Dialog` is a modal `<dialog>` (`app/src/views/dashboards/Dialog.tsx:13-40`).
- Client tests have no DOM. They test pure functions or static markup (`app/vitest.config.ts:5-8`).

### Collector

- Import from other computers is off in this version. `up` always writes a loopback hub address (`intellagents:198`), and `enroll` refuses one (`bin/idb:3251-3252`). The README says so (`README.md:2`, `docs/collector.md:88`). So the only collector is on the hub computer, and `up` replaces it on each update (`bin/idb:3043-3047`).
- The first sweep of a new `VERSION` reads all history and writes `history_done` only after a clean pass (`bin/idb:2247-2248`, `bin/idb:2285-2286`). `iter_files` is a generator, so the sweep does not know the file count in advance (`bin/idb:2250`).
- The collector writes `last_sweep.json` only at the end of a sweep (`bin/idb:2290-2293`). Nothing reports progress during a long full pass.
- The sweep runs from a systemd user timer or a launchd agent with the absolute script path (`bin/idb:2928-2979`). A replaced file takes effect on the next run.

### Probe: highlights from git history

- A prototype read `git log --first-parent` between two commits of this repository (public history) and found 3 kinds of first-parent commit:
  - A merge commit: subject "Merge pull request #17 from ...", and the first body line holds the PR title.
  - A squash merge: subject "Capture Pi sessions (#18)". Its body holds one `* <title>` line for each commit of the PR, followed by a paragraph.
  - A commit pushed straight to `main`, for example "Apply the review notes of the OIDC owner rule".
- The changed paths of each commit give its parts: `bin/` is the collector, `stack/` is the database, `app/`, `explorer/` and `queries/` are the app, and `intellagents`, `scripts/`, `compose.yaml` and `Dockerfile` are the install.
- The prototype gave "Capture Pi sessions" (App, Collector, Database) with 5 lines, such as "Show Pi sessions with the mark of the model vendor: One Pi session can use models of many vendors".
- Direct commits include spec and review-note commits. They must rank below PRs, or they fill the card.

## Behavior changes (map)

`04-SPEC.md` holds the table with proofs. The changed outputs:

1. `./intellagents up` (and so `update` and `demo`) rebuilds each view whose stored body hash differs from the current body. The first run rebuilds all 9 views, because no hash is stored yet. Today: never.
2. `./intellagents rebuild` records the hash of each view.
3. A new table `idb.view_builds`.
4. A second `up` while one runs stops with a message. Today both run.
5. `up --events` and `update --events` print one JSON line for each step. Without the flag, the output does not change.
6. `up` installs and starts the host updater for the main install. `uninstall` removes it.
7. The host updater runs `git fetch` every 6 hours, unless `.env` turns it off. This is a new outbound call.
8. The collector writes a progress file during a full-history sweep.
9. New routes: `/api/update` for signed-in accounts (`canUpdate` for the owner) and `/api/updater/*` for the host updater. `GET /api/account` does not change.
10. A "Check for updates" card on the Settings page for the owner.
11. The rail and the phone "More" sheet show an update button to the owner when a new version exists.
12. The README sentence "Nothing leaves your computer" changes.

## Risks and edge cases

- **The app restarts during its own update.** `docker compose up --build` recreates the app container. The page must survive that: the host updater holds the job state and sends it in each poll, and the page keeps the last known state and polls until the app is back.
- **The updater updates its own code.** A running Python process keeps its loaded code. The updater exits after each update job, and the service manager starts it again with the new code. A launchd `bootout` during a job would stop the job, so `up` does not reinstall the updater service while an updater job runs.
- **The first rebuild after this ships** rebuilds all 9 views. On an install with many stored lines, this takes a long time, and pages show partial data until it ends. The update card says this before the owner clicks.
- **A failed rebuild** leaves a view half full. The stored hash stays old, so the next `up` (or "Try again") rebuilds that view again from the start.
- **The checkout has local commits or edits.** `git pull --ff-only` fails. The report counts local commits and conflicting edits, and the card then gives the git steps for each cause.
- **No upstream, or not a git checkout.** The report says that updates are not available, and the button stays hidden.
- **The service manager stops user services at logout** on Linux without lingering. The sweep timer has the same limit today (`bin/idb:2978-2979`).
- **`uninstall` acts on the whole user.** It runs `capture off` on the installed collector for any checkout (`intellagents:365-366`), which turns off the sweep timer of the main install. A test install must not run it.
- **Two installs on one computer.** The demo gets no updater. A second checkout with the same compose project name already conflicts today (`intellagents:74`). So the updater service and its state file take the compose project name.
- **Owner missing.** An OIDC install with no `ownerEmails` has no owner, so nobody sees the button. The docs say this.

## Technical approach

- **Host updater:** a hidden command `./intellagents updater` in a new module `scripts/updater.py`. The service manager runs it (systemd user service or launchd agent). It polls the app at `http://127.0.0.1:<IDB_PORT>/api/updater/*`. It signs each request with `IDB_UPDATER_PASSWORD` and checks the signature of each answer (a later decision, C2 of `04-SPEC.md`). The direction (the updater asks the app for work) needs no shared folder, no Unix socket across Docker Desktop, and no listener on a Docker bridge.
- **Update job:** the updater runs `./intellagents update --events --no-open` plus the flags of the `up` run that installed it, and forwards each event line to the app.
- **View rebuilds:** `idb.view_builds` keeps the key that the stored rows of each view were built with: a hash of the formatted body and of the formatted SQL functions that it calls. `up` and `demo` compute the stale views right after `start()` and rebuild them at their end.
- **Highlights and impact:** the updater builds a report from `git fetch`, `git log --first-parent` and `git diff --name-only` between `HEAD` and the upstream. It adds the impact: app rebuild, database changes, views to rebuild with the stored line count, and the collector version change.
- **App:** an explorer route family `explorer/lib/updates.mjs` that keeps the report, the last poll and one request in memory (the host updater holds the job and sends it again after a restart), a `canUpdate` flag in `GET /api/update`, a rail button with a hover card and an update dialog, and a Settings card with "Check for updates".

## References

- T3 Code update card: the image in `00-INITIAL_PROMPT.md`.
- `docs/specs/pi-capture/SPEC.md`: the version-based history catch-up.
- ClickHouse `formatQuery`: probed in this session on 26.11.5.8.

## Questions

All answered on 2026-12-06 (`00-INITIAL_PROMPT.md`, addendum). No open questions.
