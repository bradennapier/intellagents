# Initial prompt (2026-11-28)

Sent by the parent agent thread. Copied word for word, with 3 exceptions: rule 1 of "Rules" bans a list of words in spec files, so this file gives only its summary. Local paths of the build computer show as `<spec root>`, `<shared lock file>` and `<scratch folder>`.

---

Goal: fix 7 small problems that the release checks of intellagents found, on branch `fix/release-check-items`, and finish with a committed branch that is ready for a PR. The parent thread (the one that started you) pushes, opens the PR and merges it.

Repository: bradennapier/intellagents (public). First check your checkout: `git remote get-url origin` must be https://github.com/bradennapier/intellagents.git and `git merge-base --is-ancestor a41324a HEAD` must exit 0. If not, stop and report.

The 7 items. Prove the cause of each one before you change code. If an item turns out to need a large change, record it in your report and skip it.

1. Docs: the first import needs free disk space. On a Mac with 16.5 GB of agent history, the database settled at 4.7 GiB, but ClickHouse merges kept old copies for some minutes and the use peaked at about 12 GB. Add a short note to the requirements in docs/setup.md and to the README quick start.
2. Console warning when the reader shows KaTeX math: "Trusted Types default policy: DOMPurify removed element semantics, element annotation". Find the default policy. Make the KaTeX MathML pass safely, or keep it out of the sanitize step. Do not weaken the policy for other markup.
3. Console error once after sign-in: "Uncaught (in promise) InvalidStateError: Transition was aborted because of invalid state. ViewTransition opt-in disabled". Check whether commit 05e4d8b (before the dependency update) shows it too. Fix the cause.
4. Lighthouse label-content-name-mismatch on the top bar search button (`button.search-trigger`, visible text "Search sessions, transcripts and pages Ctrl K"): the accessible name must contain the visible text.
5. Lighthouse target-size on the project link in search results (`a.sr-project`, 58.6 by 18.8 px): a target must be at least 24 by 24 px, or have that spacing.
6. The explain_slice query keeps running after the explain panel closes. Stop the request when the panel closes (app/src/shell/explain/, queries/explain_slice.sql).
7. The Compare page shows "(not for this metric)" while its data loads. Show a loading state instead.
   Do not change Home: another thread owns it.

Process:

- Use the /superspec-mini skill routing table to pick the tier. Small items need no spec. If a spec is needed, the spec root is `<spec root>`; use the folder release-check-items/ there, by its full path. Run a fresh reviewer subagent over your diff before you report. You may start subagents for review only.

Rules (each one is load-bearing):

1. [Summary: a list of banned words that must not appear in code, tests, fixtures, docs, commit messages, branch names or spec files. A pre-push guard blocks them.]
2. Do not push, open a PR, comment on GitHub or change GitHub settings, also not with the T3 pull_request tools: they act as a GitHub account whose name must not appear on this repo. Commit on your branch only.
3. The owner's real install runs on this computer as compose project `intellagents` (port 7317). Never run `./intellagents up`, `update`, `uninstall`, `sql`, `migrate` or `rebuild` in your checkout: with no `.env`, they target the owner's install. For a test install, first write `.env.demo`: `umask 077; printf 'COMPOSE_PROJECT_NAME=intellagents-fixes\nIDB_PORT=7714\nIDB_DB_PORT=18714\nIDB_OTLP_PORT=14714\n' > .env.demo`. Then run `./intellagents demo --no-open`. Query it with `docker exec -i intellagents-fixes-db-1 clickhouse-client`.
4. Run each heavy step under the shared lock: `flock <shared lock file> <command>`. Heavy steps: `./intellagents demo`, `pnpm -C app build`, and the explorer test suite. All installs share the app image tag `intellagents-app:local`, and the lock stops one build from replacing another's image. Three other threads work on other branches of this repo at the same time.
5. When you finish, run `./intellagents demo --remove` and close every browser page you opened.
6. Scratch files go in `<scratch folder>`, never /tmp. Set TMPDIR there for tests.
7. Use invented demo data only in tests, fixtures, docs and screenshots.
8. Checks before you report: `TMPDIR=<scratch folder> python3 -m unittest discover -s tests`; `pnpm -C app typecheck`; `env -u COMPOSE_PROJECT_NAME INTELLIGENTS_ENV_FILE=$PWD/.env.demo pnpm -C app test`; the explorer tests (`flock ... pnpm -C app build`, then in explorer/ `flock ... node --test .`). Two passkey browser tests always fail on this computer ("passkey enrollment and sign-in with a Chromium virtual authenticator" and "email enrollment creates one durable passkey account ..."). Any other failure is yours. Run `pnpm exec vp fmt --check` on each changed file.
9. UI work: run the modern-web-guidance search first. Check each UI fix with the chrome-devtools-agent tools and run lighthouse_audit after it. Only HTML tooltips: no native `title` attribute and no SVG `<title>` tooltip may show.

Final report: for each item, the cause, the fix or the reason you skipped it, and its check. Then the checks with their numbers. The last line must be exactly: BRANCH fix/release-check-items | WORKTREE <absolute path> | HEAD <full sha> | CHECKS <short state>

---

## Addendum (2026-11-28, from the parent thread)

From the parent thread, a change from the owner: this repo keeps specs in the repository and commits them with the work. If you write a spec, write it in `docs/specs/release-check-items/` in your branch and commit it. If you already wrote one under the local spec root, copy it there. Rules for the committed copy: it is public, so remove every local path of this computer and any private data. The word rule and the pre-push guard apply to these files. Do not create `docs/specs/README.md`: another branch adds it. If your items need no spec, write none.
