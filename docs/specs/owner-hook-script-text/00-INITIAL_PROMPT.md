# Initial prompt

The request, word for word. Private parts are replaced with `[removed: private]`.

---

Make only the owner account of this app able to change the hook analysis setting "Send hook script text to the model". Commit the work on this branch. Do not push. Report back when done (see the end).

Write all text (spec, commit messages, code comments, your report) in ASD-STE100 plain English: short sentences, active voice, no semicolons.

## The problem

- `app/server/hooks.ts`, `handleHooks`: `PUT /api/ai/hooks/settings` checks only `accountId(req)`, then writes `ai.hook_settings` (`HookSetting.SendScriptText`). So every signed-in account can turn the switch on.
- `POST` to `HOOK_ANALYZE_PATH` also checks only `accountId(req)`, then calls `analyzeHookVersions`. When the switch is on, the analysis sends hook script text to the model (after `app/shared/redact.ts`).
- This app can have more than one account: email enrollment (`app/server/email-enrollment*.ts`) lets the owner invite other email accounts.

## What to build

1. Find how this app knows its owner: for example the account that the setup link of `./intellagents password` makes, or the first account. Use a rule that already exists in the code if there is one. Do not add a roles table or a new auth system. Write the rule and its evidence (file:line) in the spec.
2. One server function that says if the account of a request is the owner.
3. `PUT /api/ai/hooks/settings`: a non-owner gets 403 with the text "Only an owner account can change this setting." and nothing is written.
4. Hook analysis: send script text only when the switch is on AND the account that starts the analysis is the owner. Find every path that can start an analysis (request routes, background jobs, the Ask agent, MCP tools, agent tokens). For a path with no request account, send no script text.
5. `GET /api/ai/hooks/settings` also returns `canChange`. The Settings UI shows the switch as disabled for a non-owner, with one short sentence that says why.
6. Fail closed: when the app cannot find an owner, nobody can turn the switch on, and the analysis sends no script text.
7. Tests with invented emails: the owner can turn the switch on and off, a non-owner gets 403, no owner blocks everyone, and a non-owner analysis sends no script text while the switch is on.

## Process

- Use the repo skill `superspec-mini` (`.agents/skills/`). This repo commits its specs: write them in `docs/specs/owner-hook-script-text/` and commit them. Run its advisor gate before you change code.
- If the TypeScript LSP skill `typescript-intelligence` is available, use it. If not, say so in your report.

## Checks

- Python tests: `TMPDIR=<scratch folder> python3 -m unittest discover -s tests`.
- `pnpm -C app typecheck`, `pnpm -C app build`, `pnpm exec vp fmt --check <changed files>`.
- App tests use the shared test install: `env -u COMPOSE_PROJECT_NAME INTELLIGENTS_ENV_FILE=<this worktree>/.env.demo pnpm -C app test`, with the file copied from [removed: private]. Run app tests, the build and `node --test .` in `explorer/` under `flock [removed: private]`.
- A browser check: use your own demo with a unique `COMPOSE_PROJECT_NAME` in this worktree's `.env.demo`, never the shared one. Remove it at the end (`./intellagents demo --remove`). Close each browser page that you open.

## Limits

- DANGER: never run `./intellagents up`, `update` or `uninstall` in this worktree or in [removed: private]. With no `.env` they make the compose project `intellagents`, which recreates the owner's real install with new passwords. The owner's install lives in [removed: private]. Do not touch it.
- This repo is public. Never write the word [removed: private] in any form [removed: private], no local paths under [removed: private], no host names, no real emails, no session text. A pre-push guard checks this.
- Commit with `git -c user.name=[removed: private] -c user.email=[removed: private] commit ...`.
- Use [removed: private] for scratch files. Never use [removed: private]. Set `TMPDIR` to a folder under [removed: private].
- No session links in commits.

## Report

Send your final report with `t3_thread_send` to threadId [removed: private]: the owner rule and its evidence, each analysis path and what it does now, the tests, the checks with results, and the last line `BRANCH <name> | WORKTREE <path> | HEAD <sha> | CHECKS <state>`.
