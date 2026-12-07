# EXEC: in-app-updater

Epic: none: this table is the task graph — the owner updates the install from the app, and `up` rebuilds changed views.
Spec: [04-SPEC.md](./04-SPEC.md) · Changelog: [02-CHANGELOG.md](./02-CHANGELOG.md)

## Task graph

The "Blocked by" column holds the dependencies. Start a step when each of its blockers is done.

| Done | Step | Milestone                                  | Blocked by | Model        | Gate                                                                                |
| ---- | ---- | ------------------------------------------ | ---------- | ------------ | ----------------------------------------------------------------------------------- |
| [ ]  | 1    | M1 — rebuild changed views                 | —          | mid-tier     | `python3 -m unittest discover -s tests`, with and without `IDB_TEST_CLICKHOUSE_URL` |
| [ ]  | 2    | M2 — one update at a time, and step events | 1          | mid-tier     | `python3 -m unittest discover -s tests`                                             |
| [ ]  | 3    | M3 — collector progress file               | —          | smaller      | `python3 -m unittest discover -s tests`                                             |
| [ ]  | 4    | M4 — host updater                          | 2, 3       | mid-tier     | `python3 -m unittest discover -s tests`                                             |
| [ ]  | 5    | M5 — update routes in the server           | —          | mid-tier     | `pnpm -C app build`, then `node --test explorer/`                                   |
| [ ]  | 6    | M6 — update button, hover card and dialog  | 5          | mid-tier     | `pnpm -C app typecheck` and `pnpm -C app test`                                      |
| [ ]  | 7    | M7 — docs                                  | 4, 6       | smaller      | `pnpm fmt:check` (no new failure), and a read of the changed lines                  |
| [ ]  | 8    | PR 1 behavior diff review (steps 1 and 2)  | 2          | most capable | A fresh reviewer returns `CLEAN`                                                    |
| [ ]  | 9    | End-to-end check on a scratch clone        | 4, 6       | —            | The manual check below passes                                                       |
| [ ]  | 10   | PR 2 behavior diff review (steps 3 to 7)   | 7, 9       | most capable | A fresh reviewer returns `CLEAN`                                                    |

Steps 1, 3 and 5 have no blockers, and they change different files (step 5 changes `explorer/` and `compose.yaml` only), so they can start together, each in its own worktree on its own short-lived branch. Before step 4, the PR 2 branch starts from the PR 1 branch and takes the branches of steps 3 and 5. Step 6 starts from the branch of step 5, and the PR 2 branch takes it after step 6. Only step 1 sets `IDB_TEST_CLICKHOUSE_URL`, because the C4 guard drops the `idb_*` functions of that server. Steps 2 and 4 both change `intellagents`, so step 4 waits for step 2.

## Pull requests

- **PR 1** (steps 1 and 2): `up` rebuilds changed views, the lock, and the step events. It is useful alone: a terminal update then rebuilds changed views.
- **PR 2** (steps 3 to 7): the collector progress file, the host updater, the routes, the screen and the docs. Its base is `main` after PR 1 merges.
- Each PR body names `docs/specs/in-app-updater/`. The spec folder is committed with PR 1 and again with each change.

## Model rule

Ask of each step: **does this subagent decide, or does it follow?**

- It follows a coherent plan, and the work is mechanical or tightly scoped: a smaller model.
- It follows a well-specified plan across several files: a mid-tier model.
- It decides (Advisor gate, judging, ambiguous synthesis): the most capable model.
- You are not sure: use the stronger model.

## End-to-end check (step 9)

This computer can hold a real main install with real history. The check uses invented data only, and it must not change that install: it runs no `./intellagents uninstall` (its `capture off` turns off the collector of the whole user, `intellagents:365-366`), and it restores the shared image tag.

1. Record the state of the main install, each item only when it exists: the image ID of the tag (`docker image inspect intellagents-app:local --format '{{.Id}}'`), the image of each main container (`docker inspect intellagents-app-1 intellagents-db-1 intellagents-ingest-1 --format '{{.Name}} {{.Image}}'`), the state of `intellagents-sweep.timer` (`systemctl --user is-enabled` and `is-active`), whether `~/.config/intellagents/off` exists, and the SHA-256 of `~/.local/share/intellagents/collector`, `~/.config/intellagents/client.json` and `~/.config/intellagents/ingest.env`. Do not print their content.
2. Make a local bare copy of the PR 2 branch. Clone the bare copy into a scratch folder, so that its branch has the bare copy as upstream.
3. In the clone, write an `.env` with free ports and `COMPOSE_PROJECT_NAME=intellagents-e2e`. Run `./intellagents up --no-capture --no-open`. The service is `intellagents-e2e-updater`. Record the image ID of `intellagents-app:local` now.
4. Load invented history into the scratch install, as `demo` does (`intellagents:250-269`): `scripts/demo/make-demo-home.py` into a scratch home folder, a `client.json` and an `ingest.env` for the scratch install in that folder, then `env -u CLAUDE_CONFIG_DIR HOME=<scratch home> python3 bin/idb backfill` (`bin/idb:363-365` reads `CLAUDE_CONFIG_DIR`). Then check that `SELECT DISTINCT host FROM idb.raw_lines` in the scratch install gives only the invented host.
5. Push 2 invented commits to the bare copy: one with a squash-style body that changes the SQL of `stack/sql/mv/usage.sql`, and one that changes `app/`.
6. Sign in as the owner. Open Settings and click "Check for updates" in the "Updates" card. The rail button shows "Update available · 2". The hover card shows the impact lines "Rebuild and restart the app", "Apply database changes" and "Rebuild 1 view (usage) from N stored lines", then both highlights with their part chips.
7. Record the process ID of `intellagents-e2e-updater`. Click "Update now". The steps run in the order Get the new code, Build and restart the app, Apply database changes, Update the collector (Skipped), Rebuild changed views (with its percent). Each one shows Running, then Done, also while the app restarts. "Reload the page" appears. The process ID of the service is new. After the reload, the button is gone. The 3 hashes of step 1 are still the same. Record the image ID of `intellagents-app:local` again.
8. Run `./intellagents sql "SELECT name FROM idb.view_builds FINAL"` in the clone. It lists all 9 views.
9. Check the dialog with the keyboard. Take screenshots at 1440 px and 375 px. Run `lighthouse_audit` on the page with the dialog open.
10. Clean up without `uninstall`, in this order:
    - Remove `intellagents-e2e-updater` with Rollback step 2 of `04-SPEC.md`, with `<project>` = `intellagents-e2e`.
    - `docker compose --project-directory <clone> --env-file <clone>/.env down --volumes`.
    - When step 1 found the tag: `docker tag <id from step 1> intellagents-app:local`, then check that the tag has that ID again. When it found none: `docker image rm intellagents-app:local`.
    - Remove the images that steps 3 and 7 built, by their IDs. Skip an ID that equals the ID of step 1, and accept "No such image".
    - Delete `~/.local/state/intellagents/up-<checkout id of the clone>.lock`.
    - Check that the main install did not change: each item of step 1 has the same value now.

## Final gate

```bash
python3 -m unittest discover -s tests
pnpm -C app typecheck
pnpm -C app test
pnpm -C app build && node --test explorer/
pnpm fmt:check
```

Narrow one failure with `pnpm -C app test -t "<pattern>"`. A `-t` filter that matches no test still exits 0, so confirm that at least one test ran.

Then make `04-SPEC.md` agree with what shipped, log the round in `02-CHANGELOG.md`, and check the epic here.

## Notes

- Steps that run at the same time must not change the same files.
- There is no parallel team mode.
