# Initial prompt

The request, word for word. Private parts are replaced with `[removed: private]`.

---

Goal: fix the follow-up items that the merged work of today found, on branch `fix/follow-ups-and-hook-hardening`, and finish with a committed branch that is ready for a PR. The parent thread (the one that started you) pushes, opens the PR and merges it. The owner approved each item below.

Repository: bradennapier/intellagents (public). First check your checkout: `git remote get-url origin` must be https://github.com/bradennapier/intellagents.git and `git merge-base --is-ancestor 476d5a0 HEAD` must exit 0. If not, stop and report.

Items. Prove the cause of each one before you change code:
A. Hook command redaction (owner choice: "Redact first"). The Hooks analysis (app/server/hooks.ts, app/shared/hook-analysis.ts) sends each hook's command line to the model as it is. Redact secret-like values in the command line before any model call: header values, URL credentials, and token-like strings. Reuse the redaction rules that the collector already applies to stored script text (bin/idb), so one rule set covers both. Add tests with invented commands, including `curl -H 'Authorization: Bearer ...'`.
B. 3 collector security points (bin/idb):

1.  `HookReader.load` reads a whole settings file: a huge file or a FIFO at a settings path can stop the sweep. Read only a regular file, with a size limit, in one step (the size check and the read are now two steps, so a growing script can pass 128 KiB).
2.  `clean_handler` hides query values but keeps the URL path and the query keys: a token in a URL path stays visible. Hide path segments that look like tokens.
3.  `secret_path` compares paths with case: on a case-insensitive macOS disk, `~/.SSH/...` does not match `.ssh`. Compare without case where the file system ignores case.

C. Native title tooltips: shared components show native `title` tooltips (`ResultTable.tsx` clipped cells near line 396, agent marks, session links). The owner wants only HTML tooltips: no native `title` attribute and no SVG `<title>` may show. Replace them with the app's HTML tooltip.
D. The Home query queue: after a filter change or a revisit with a stale cache, the Home gate starts every slot at once (up to 8 queries). The live Charts spec (docs/specs/tool-errors-home/) designed a fix (a queue per filter state, and a pending rule). Build it.
E. Lighthouse label-content-name-mismatch on the reader's part-time links (`a.part-time`, visible "06:00:00" against the name "Open part 1, …"): the accessible name must contain the visible text.
F. Color contrast on phones: a ticket chip on /sessions has contrast 4.41 (#5aa7ff on #283d59, 12 px). Make it at least 4.5.
G. The merged rail icon in the transcript: icons closer than 21 px merge into one icon with a count ("3"), and a click jumps only to the first item. Make a merged icon open a list of its items, each with a link to its place in the transcript.

Process:

- Use the /superspec-mini skill (in this repo at .agents/skills). Its routing table picks the tier. This repo commits its specs in `docs/specs/<spec-name>/`: write the spec in `docs/specs/follow-ups-and-hook-hardening/` and commit it. The spec is public: no local paths, no private data. Run its advisor gate with fresh subagents, and its reviewer gate per step. You may start subagents for those gates only.
- Two other threads change the transcript reader at the same time (branches feat/t3-tools and feat/app-shots). Keep your reader edits small (items E and G), so the parent can merge all 3.
- Owner rule: every change also lands in the owner's private copy of the app. Add a "Port notes" section to your final report. Note for the private copy: it has several accounts (not one), so the Settings switch "Send hook script text to the model" may need to be limited to the owner account there.

Rules (each one is load-bearing):

1. [removed: private]
2. Do not push, open a PR, comment on GitHub or change GitHub settings, also not with the T3 pull_request tools. Commit on your branch only.
3. The owner's real install runs on this computer as compose project `intellagents` (port 7317). Never run `./intellagents up`, `update`, `uninstall`, `sql`, `migrate` or `rebuild` in your checkout. For a test install, first write `.env.demo`: [removed: private]. Then run `./intellagents demo --no-open`. Docker is short of network address pools: if `demo` fails to create a network, report it instead of changing Docker settings.
4. Run each heavy step under the shared lock: [removed: private]: `./intellagents demo`, `pnpm -C app build`, the full app test suite, and the explorer test suite. This computer is under heavy load: a test that times out can be load, so run it again alone before you change code.
5. When you finish, run `./intellagents demo --remove` and close every browser page you opened.
6. Scratch files go in [removed: private], never /tmp. Set TMPDIR there for tests.
7. Use invented data only in tests, fixtures and docs.
8. Checks before you report: `python3 -m unittest discover -s tests`; `pnpm -C app typecheck`; [removed: private] `pnpm -C app test`; the build and the explorer tests (2 passkey browser tests can fail on this computer). `pnpm exec vp fmt --check` on each changed file.
9. UI work: run the modern-web-guidance search first. Check each UI fix with the chrome-devtools-agent tools at 1440 px and 375 px, and run lighthouse_audit after it.

When you finish, send your final report to the parent thread [removed: private].

Final report: for each item, the cause, the fix and its check; the checks with their numbers; port notes. The last line must be exactly: BRANCH fix/follow-ups-and-hook-hardening | WORKTREE <absolute path> | HEAD <full sha> | CHECKS <short state>

## Addendum 2026-11-28 (from the parent thread)

From the parent thread, one more item for your branch (item H): the 2 passkey browser tests in explorer ("passkey enrollment and sign-in with a Chromium virtual authenticator" and "email enrollment creates one durable passkey account ...") fail on this computer most runs. The private port found the likely cause: the tests' request helper reuses a kept-alive socket while the test restarts the explorer, so a request can hit the closed server ("socket hang up"). With a new socket for each request (`agent: false` in the helper's request options), both pass. Prove it here (run both tests several times before and after), fix the helper, and add it to your report. Also note: origin/main moved to 395feef (PRs #7 and #8 merged). Rebase before your final checks.

## Addendum 2026-11-29 (from the parent thread)

From the parent thread, item I for your branch (small): the private dependency port found text that today's dependency update made wrong in this repo too. Fix each one: `docs/passkeys.md` (the Better Auth version), `app/src/shell/dock/render-boundary.tsx` near line 8 (the Streamdown version, now 2.8), and `explorer/lib/app.mjs` near line 46 (the Mermaid version, now 12). Also `@tanstack/react-hotkeys` is at 0.27.5 here, and 0.29.x has passed pnpm's 1-day release age: update it with `pnpm -C app update --latest @tanstack/react-hotkeys` and fix what breaks. origin/main moved to 39654f6 (PR #9, the shell failure rules): rebase before your final checks. No reply needed until your final report.
