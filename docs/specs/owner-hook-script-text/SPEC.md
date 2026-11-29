# owner-hook-script-text

> TLDR: Only the owner account can change the hook analysis setting "Send hook script text to the model". An analysis sends script text only when the switch is on and the owner starts the analysis. The owner is the one password account of a local install, the rule that `localOwner()` already applies. In a local install the owner is the only person account, so the same person can change the switch as before. An install with OIDC sign-in has no owner, so after this change nobody there can turn the switch on or off, and no analysis there sends script text. Roll back with a revert of the commits. No stored data changes.
> Routing: mini (signal 9: more than 3 files, in `app/` and `explorer/`). Issue: none. Branch: `fix/owner-hook-script-text`.

## Goal / Non-goals

Goal:

- One server function, `isInstallOwner(req)`, says if the account of a request is the owner.
- `PUT /api/ai/hooks/settings`: a non-owner gets 403 with the text "Only an owner account can change this setting.". Nothing is written.
- `POST /api/ai/hooks/analyze`: the facts get the script text only when the switch is on and `isInstallOwner(req)` is true.
- `GET /api/ai/hooks/settings` returns `canChange`. The Settings card disables the switch for a non-owner and shows one sentence that says why.
- Fail closed: with no owner, nobody can turn the switch on, and no analysis sends script text.

Non-goals:

- No roles table, no new sign-in rule, no schema change.
- No owner rule for the OIDC mode. The code has none (see Evidence). A later change can add one, for example an owner email in the OIDC client file.
- No change to the Ask SQL tools. The `agent` database user can write `ai.hook_settings` through `execute_sql` after an approval in the chat. Two callers can do this:
  - A signed-in account. In a local install that is the owner. In an OIDC install the write has no effect, because no analysis there sends script text.
  - A machine request with Basic auth on `/api/chat` (a machine route, `explorer/lib/app.mjs:464-466`), which can approve its own call (`app/server/chat.ts:131-161`). In a local install that write turns on script text for the later analyses of the owner. The machine credential is the install password in `.env`, so only a person who controls the install can do this.
  - Revisit this when an OIDC owner rule exists. Then an `enabled = 1` row that exists before that change starts to send script text at once.
- No change to the other ways that script text can reach a model: Ask chat, saved queries and agent tokens can read `idb.hooks.script_text` (`stack/sql/099-hooks.sql:5-6`, and the help text at `app/src/views/settings/HookAnalysisSettings.tsx:67-70`).

## Evidence

The TypeScript language server is not available in this session (the `LSP` tool returned "No LSP server available for file type: .ts"). Symbol and reference searches use `rg`.

The owner rule that exists:

- `app/server/local-sign-in.ts:2-5`: "A local install has one account: the owner. The first password comes from a one-time setup link." `localOwnerEmail` is `owner@local.invalid` (`:19`).
- `app/server/explorer-identity.ts:314-323`: `ownerQuery` reads the `credential` accounts, `LIMIT 2`. `localOwner()` returns the user id only when exactly one exists. "A second row means a copied or damaged file, so nobody is the owner." It returns `undefined` when `localPassword` is false (`:320`).
- `app/server/explorer-identity.ts:443-462`: the setup link signs up the one `credential` account (`signUpEmail` with `localOwnerEmail`), or resets its password. `:324` writes a setup token while no owner exists.
- `app/server/explorer-identity.ts:302`: a `credential` account is permitted only when it is `localOwner()`.

Sign-in modes:

- `explorer/server.mjs:22-45`: `EXPLORER_OIDC_ISSUER` or `EXPLORER_OIDC_CLIENT_FILE` starts the OIDC mode, with `allowedEmails`. `:46-57`: else `localPassword: true`, with no providers and no `allowedEmails`.
- `compose.yaml:60` sets only `EXPLORER_ORIGINS`. So a standard install and the demo use the local mode. `docs/sign-in.md:3`: "A local install uses one password and optional passkeys."
- `app/server/email-enrollment.ts:58-59,64`: email enrollment is on only when `allowedEmails` holds Gmail addresses and a trial token exists. Google One Tap needs a client id (`app/server/google-one-tap.ts:30-35`). The local mode has neither, so its only person account is the owner. More than one person account exists only in the OIDC mode. There the invite list is `allowedEmails` in the client file, not an account, and the code has no install owner (`rg -n -i owner` in `app/server`, `explorer/lib`, `docs/sign-in.md` found only Google links, enrolled emails, thread, dashboard, connector and token owners).

How the account reaches the hook routes:

- `app/server/explorer-identity.ts:343-367`: `account(req)` returns `{ id, username, signInMethod }` for a permitted session.
- `explorer/lib/app.mjs:454-463`: the explorer sets `req.explorerAccountId`, `req.explorerAccountName` and `req.explorerAccountOrigin` only for a cookie session. `:485` sends the same `account` object as `GET /api/account`. `app/server/account.ts:5-13` reads `explorerAccountId`.

Every path that can start an analysis (`rg -n "analyzeHookVersions|readSendScriptText|readFacts|handleHooks|HOOK_ANALYZE_PATH|hooks/analyze"`):

| Path                                                                                                                                                                                                        | Today                                                                                                                    | After                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| Browser `POST /api/ai/hooks/analyze` (`app/src/views/session/hooks/SessionHooks.tsx:88`) → `app/server/entry.ts:58-67` → `handleHooks` (`app/server/hooks.ts:349-355`) → `analyzeHookVersions` (`:243-250`) | Any signed-in account. Script text when the switch is on.                                                                | Script text only when the switch is on and the account is the owner. |
| Machine request (Basic auth)                                                                                                                                                                                | `/api/ai/hooks/*` is not a machine route: 401 (`explorer/lib/app.mjs:464-477`).                                          | Same.                                                                |
| Agent token (Bearer)                                                                                                                                                                                        | Only saved queries and `handleAgentMcp`. Every other route: 403 (`explorer/lib/app.mjs:406-430`).                        | Same.                                                                |
| MCP `/api/ai/mcp`                                                                                                                                                                                           | Read tools only (`app/server/mcp.ts:55-59`). No hook tool.                                                               | Same.                                                                |
| Ask chat tools                                                                                                                                                                                              | No hook tool (`rg -i hook app/server/tools.ts app/server/chat.ts app/server/code-mode.ts` finds nothing).                | Same.                                                                |
| Background jobs                                                                                                                                                                                             | None. The only timer in `hooks.ts` is the model timeout (`:259`). `bin/idb` has no analysis (`rg -i analy bin/idb`).     | Same.                                                                |
| Eval `pnpm -C app eval:hooks`                                                                                                                                                                               | Calls the model with invented facts (`app/server/evals/hook-analysis.ts:43`). It never reads `idb.hooks` or the setting. | Same.                                                                |

The setting today:

- `app/server/hooks.ts:341-347`: `PUT` calls `accountId(req)`, writes the row and returns `{ sendScriptText }`. `:336`: `GET` returns `{ sendScriptText }`.
- `app/server/hooks.ts:250,254`: `analyzeHookVersions` reads the switch once and passes it to `readFacts`. `:197,222`: the text goes in when the switch is on and `script_status` is `stored`.
- `app/shared/hook-analysis.ts:103`: `hookSettingsSchema` is a strict object `{ sendScriptText }`. The server parses the `PUT` body with it (`hooks.ts:342`). The client parses the `GET` and `PUT` responses with it (`HookAnalysisSettings.tsx:17,26`). `HookAnalysisSettings.tsx` is the only reader of this route (`rg -n "hooks/settings|HOOK_SETTINGS_PATH"`).
- `app/server/hooks.test.ts:368-399` records today's rule: `acct-1`, a plain signed-in account, writes `enabled: 1`.
- Ask SQL: `stack/clickhouse/users.d/idb.xml:66-73` lets the `agent` user insert into `ai.*`. `app/server/sql-guard.ts:274-290` classifies an `INSERT INTO ai.…` as destructive, so `execute_sql` needs an approval first (`app/server/tools.ts:134-145`).
- Comments that state today's rule: `app/shared/hook-analysis.ts:69`, `app/server/hooks.ts:2-3,325-326`, `app/src/views/settings/HookAnalysisSettings.tsx:2`, `stack/sql/098-hook-analyses.sql:4`, `stack/sql/099-hooks.sql:5-6`.

Test setup:

- `app/server/explorer-identity.ts:4` imports `./google-one-tap-client.js?auth-client`. Only the build has the plugin for that import (`app/vite.server.config.ts:12-29`). The script calls `document.querySelector` when it loads (`app/server/google-one-tap-client.js:4-5`). Both Advisors of round 1 ran a vitest probe in a scratch folder: the import fails with `ReferenceError: document is not defined`. With `vi.mock('./google-one-tap-client.js?auth-client', () => ({ default: '' }))` the import works, `createIdentity({ localPassword: true, ... })` starts, and the setup link POST through `identity.handle` returns 303.
- No test runs the local password mode today (`rg -n "localPassword" explorer/tests app/server/*.test.ts` finds nothing).
- `explorer/tests/ask-routes.mjs:45-49`: `start()` always uses `testIdentity`, which has no `isOwner` (`explorer/tests/helpers.mjs:9-11`).

## Plan

- [ ] 1. Owner flag from the identity to the request.
  - `createIdentity` returns `isOwner(userId)`, a sync function with TSDoc: true only when `userId` is a nonempty string and equals `localOwner()`.
  - `explorer/lib/app.mjs`: in the `if (account)` block, set `req.explorerInstallOwner = identity.isOwner?.(account.id) === true`. An identity module without `isOwner`, or with an async `isOwner`, gives false.
  - New vitest file `app/server/install-owner.test.ts`. It starts with `vi.mock('./google-one-tap-client.js?auth-client', () => ({ default: '' }))`. Its `describe` name contains "install owner". It uses a temporary folder under `TMPDIR` and an invented password. Cases: local mode before setup gives false. After the setup link POST through `identity.handle` on a test HTTP server, the owner id gives true and an invented id gives false. A second `credential` row (with its `user` row first, because the database has `foreign_keys = 1`) gives false. The OIDC mode gives false for every id.
  - `explorer/tests/ask-routes.mjs`: `start()` gets an optional identity argument (default `testIdentity`). A new test: the Ask module sees `explorerInstallOwner === true` for an owner session, no flag for a machine request, and false when the identity has no `isOwner`.
  - Check: the Validation form of `pnpm -C app test -t "install owner"` and of `node --test .` in `explorer/`. Both outputs name the new tests as passed.
- [ ] 2. Server rule for the setting and the analysis.
  - First edit the expected output of `app/server/hooks.test.ts` "needs a signed-in account to change the setting": `acct-1` without the owner flag gets 403 with the exact text, and `db.inserts` stays empty. Also add the non-owner analysis test (below). Run both: they must fail on today's code.
  - `app/server/account.ts`: `isInstallOwner(req)`, with TSDoc, returns true only when `req.explorerInstallOwner === true` and `req.explorerAccountId` is a nonempty string.
  - `app/shared/hook-analysis.ts`: `hookSettingsResponseSchema = z.strictObject({ sendScriptText, canChange })` for the `GET` response. `hookSettingsSchema` stays the `PUT` body and the `PUT` response.
  - `app/server/hooks.ts`:
    - `PUT` checks `accountId(req)`, then `isInstallOwner(req)` (else `RequestError('Only an owner account can change this setting.', 403)`), then parses and writes. The response stays `{ sendScriptText }`, so a browser tab with the old bundle still parses it.
    - `GET` returns `{ sendScriptText, canChange: isInstallOwner(req) }`.
    - `POST` analyze calls `analyzeHookVersions({ ...analyzeRequestSchema.parse(ctx.body), startedByOwner: isInstallOwner(req) }, deps)`. The new field goes in the first argument. The strict request schema refuses a client that sends it.
    - `analyzeHookVersions` reads the switch only when `input.startedByOwner === true`. A missing value counts as false. The property gets TSDoc.
  - `HookAnalysisSettings.tsx`: parse `GET` with `hookSettingsResponseSchema`, and after a `PUT` put `{ ...saved, canChange: true }` in the query cache. This client part is in step 2, so that no commit has a server that the card cannot parse.
  - Update the comments that state the old rule: `app/shared/hook-analysis.ts:69,79`, `app/server/hooks.ts:2-3,238-242,325-326`.
  - New tests in `hooks.test.ts` (invented emails as account ids): the owner turns the switch on, then off (two rows, `enabled` 1 then 0). A request with no owner flag gets 403 for every account. `GET` gives `canChange` true for the owner and false for a non-owner. With the switch on, a non-owner analysis through `handleHooks` `POST` (a request with no owner flag) gives facts with `scriptTextSent: false`, no `script.text`, and a row with `sent_script: 0`. The same analysis through `handleHooks` for the owner gives the text.
  - Edit "writes one row with the cut texts, the model id and sent_script" to pass `startedByOwner: true`, so it keeps `sent_script: 1`.
  - Check: the Validation form of `pnpm -C app test -t "hook"` names the hook tests as passed. `pnpm -C app typecheck` exits 0.
- [ ] 3. Settings card, comments and docs.
  - `HookAnalysisSettings.tsx`: disable the switch when `canChange` is false. Then show one sentence, linked by `aria-describedby`: "Only the owner account of a local install can change this setting." Change "This setting applies to the whole install." so that it says that only an analysis that the owner starts gets the script text. Update the file comment (`:2`).
  - Comment-only edits in `stack/sql/098-hook-analyses.sql:4` and `stack/sql/099-hooks.sql:5-6`: the analysis sends the text when the switch is on and the owner starts it. No statement changes.
  - `README.md:154`, `docs/setup.md:78`: only the owner account can change the setting. `docs/sign-in.md`: one sentence that an install with providers has no owner account, so the hook analysis never sends script text there.
  - Check: browser check in a demo with its own `COMPOSE_PROJECT_NAME`. As the owner: the switch is not disabled, a click sends `PUT` with 200, and a second click turns it off. For a non-owner, `evaluate_script` makes the page `fetch` return `canChange: false` for this route before a client-side move to Settings: the switch is disabled and the sentence shows. `pnpm -C app build` exits 0. `TMPDIR=<scratch> python3 -m unittest discover -s tests` passes (it reads the SQL files).

## Behavior changes

| #   | Behavior and input                                                 | Today (file:line) → after                                                                                                              | Consumers                                                                                                                                      | Data in flight                                                                                                                                                                                                                                                                                                                                           | Reach                                                                                                                                                   | Proof                                                             |
| --- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| 1   | `PUT /api/ai/hooks/settings` by a signed-in non-owner              | 200 and a row (`hooks.ts:341-347`) → 403 `Only an owner account can change this setting.`, no row                                      | Settings card (shows the error text through `requestJson`, `app/src/data/account.ts:25-28`)                                                    | The stored row stays as it is.                                                                                                                                                                                                                                                                                                                           | Each OIDC install (no owner). A local install has no non-owner person account. The reach follows from the sign-in mode, so no data measurement applies. | Step 2: the edited characterization test fails first, then passes |
| 2   | `GET /api/ai/hooks/settings`                                       | `{ sendScriptText }` (`hooks.ts:336`) → `{ sendScriptText, canChange }`                                                                | Settings card, the only reader. A browser tab with the old bundle parses with the old strict schema and shows "could not load" until a reload. | none                                                                                                                                                                                                                                                                                                                                                     | each install                                                                                                                                            | Step 2: `GET` test                                                |
| 3a  | `analyzeHookVersions` called with no `startedByOwner`              | reads the switch (`hooks.ts:250`) → does not read it, so no script text                                                                | `handleHooks` (`hooks.ts:353`) and `hooks.test.ts` only (`rg analyzeHookVersions`)                                                             | none                                                                                                                                                                                                                                                                                                                                                     | none outside the code                                                                                                                                   | Step 2: the existing analysis tests with no `startedByOwner`      |
| 3   | `POST /api/ai/hooks/analyze` by a non-owner while the switch is on | facts with `script.text` (`hooks.ts:197,222,250`) → no text, `sent_script = 0`, `effect` starts with `NO_SCRIPT_SENTENCE`              | model request (`hookAnalysisRequest`), `ai.hook_analyses` rows, Hooks tab cards                                                                | Old rows with `sent_script = 1` stay until a new analysis of the same version replaces them (`force`, or the 1-hour retry of a failed row, `hooks.ts:307-313`, recorded by the test at `hooks.test.ts:225-250`). The `running` map (`hooks.ts:94`) can give an owner request the result of a non-owner run that is in progress: that result has no text. | Each OIDC install with the switch on. Same reason as row 1.                                                                                             | Step 2: non-owner analysis test                                   |
| 4   | Request object of the Ask module                                   | no owner flag → `req.explorerInstallOwner` true for the owner session, false for other sessions, absent for machine and token requests | `isInstallOwner` (`app/server/account.ts`) only                                                                                                | none                                                                                                                                                                                                                                                                                                                                                     | each install                                                                                                                                            | Step 1: `ask-routes.mjs` test                                     |
| 5   | Object of `createIdentity`                                         | no `isOwner` → `isOwner(userId)`                                                                                                       | `explorer/lib/app.mjs` only                                                                                                                    | none                                                                                                                                                                                                                                                                                                                                                     | each install                                                                                                                                            | Step 1: `install-owner.test.ts`                                   |
| 6   | Settings card for a non-owner                                      | switch usable → disabled, with the owner sentence                                                                                      | people on the Settings page                                                                                                                    | React Query cache key `hook-settings`: a reload fetches the new shape. An OIDC install with an `enabled = 1` row shows a checked, disabled switch. Nobody can turn it off on the screen, and it has no effect.                                                                                                                                           | OIDC installs                                                                                                                                           | Step 3: browser check with a `canChange: false` response          |
| 7   | Settings help text, SQL comments and docs                          | "This setting applies to the whole install." → also says that only an analysis that the owner starts gets the text                     | readers                                                                                                                                        | none                                                                                                                                                                                                                                                                                                                                                     | each install                                                                                                                                            | No test: copy text. Step 3 browser check reads the help text.     |

## DO NOT CHANGE

- `localOwner()` and `ownerQuery` (`app/server/explorer-identity.ts:314-323`): the sign-in uses the same rule (`:302`, `:388-486`). Reuse it. Do not edit it.
- `account(req)` and its return shape (`app/server/explorer-identity.ts:343-367`): `GET /api/account` sends it (`explorer/lib/app.mjs:485`), and the client schema reads it (`app/src/data/account.ts:6-11`).
- `accountId` and `viewerAccount` (`app/server/account.ts`): many routes use them.
- `analyzeRequestSchema` and `hookSettingsSchema` (`app/shared/hook-analysis.ts:93-103`): the request shapes stay strict, so a client cannot send `startedByOwner` or `canChange`.
- The `PUT` response shape `{ sendScriptText }`: a browser tab with the old bundle parses it.
- `readFacts` and its script text rule (`app/server/hooks.ts:149-236`).
- The SQL statements of `stack/sql/098-hook-analyses.sql` and `stack/sql/099-hooks.sql`: only their comments change. No schema change.
- `app/server/sql-guard.ts` and `app/shared/redact.ts`: out of scope (see Non-goals).
- The Bearer gate and the `machineRoute` list in `explorer/lib/app.mjs:406-430,464-467`: they keep `/api/ai/hooks/*` away from token and machine requests. Step 1 edits the block next to them.

## Validation

The commands come from the `app/package.json` scripts `test`, `typecheck` and `build`, the `explorer/package.json` script `test` (`node --test .`), the root script `fmt:check` (`vp fmt --check`) and the CONTRIBUTING.md table. The command for `verified-identity.test.mjs` is in neither: `docs/passkeys.md:34` uses it. `node --test .` in `explorer/` also runs it: the run in step 1 counted 112 tests, with the OIDC identity tests, and these tests need the build first.

```text
# Each command runs with TMPDIR=<scratch folder>. The worktree has no .env, so every app test command needs the
# env prefix: without it, the test setup asks docker for the reader password of the real install.
pnpm -C app typecheck
flock <scratch lock> env -u COMPOSE_PROJECT_NAME INTELLIGENTS_ENV_FILE=<worktree>/.env.demo pnpm -C app test
flock <scratch lock> pnpm -C app build
flock <scratch lock> sh -c 'cd explorer && node --test .'
node --test explorer/tests/verified-identity.test.mjs     # after the build: the OIDC identity tests still pass
python3 -m unittest discover -s tests
pnpm exec vp fmt --check <changed files>
# A -t filter that matches no test still exits 0 with every test skipped. Confirm that the output names the new tests.
```

## Evals

No. The premise is an access rule, not a claim about model output. The prompt code does not change, and facts without script text are an input that exists today when the switch is off.

## Rollback

Revert the commits of this branch. No stored row or schema changes, so the revert restores the old rule at once.

## Decision Log

- 2026-11-29 — Routing: mini (signal 9). Signal 2 checked: `req.explorerInstallOwner` and `canChange` are new fields between the explorer, the Ask module and the app bundle. All three ship in the same image (`app/vite.server.config.ts:43` builds `ai.mjs` and `identity.mjs` together). A missing field gives false (fail closed). So the tier stays mini.
- 2026-11-29 — Owner rule: `localOwner()` of the local password mode. The OIDC mode has no owner rule, so it has no owner. This follows the fail-closed requirement. A first-account rule for OIDC was rejected: it is a new sign-in rule, and the first account can lose access later.
- 2026-11-29 — The owner flag goes through a new `identity.isOwner(userId)`, not a new field in `account(req)`, so `GET /api/account` keeps its shape.
- 2026-11-29 — The Ask SQL write path to `ai.hook_settings` stays as it is (see Non-goals). Revisit when an OIDC owner rule exists.
- 2026-11-29 — Requirement 6 (fail closed) decides the OIDC case. The final report must tell the requester that an OIDC install loses the switch for every account.
- 2026-11-29 — Advisor round 1: REJECT (Advisor 1) and APPROVE (Advisor 2). Major finding: a vitest test cannot import `explorer-identity.ts` without a mock of `google-one-tap-client.js?auth-client`. Minor findings: stale comments, the OIDC state with `enabled = 1`, the machine `/api/chat` write path, the routing signals, the Validation source of `verified-identity.test.mjs`, the place of `startedByOwner`, the old-bundle `PUT` parse, the `start()` identity option. Revised: all of them. The `PUT` response stays `{ sendScriptText }`. The UI sentence names the local install.
- 2026-11-29 — Advisor round 2: APPROVE (Advisor 3) and APPROVE (Advisor 4). Minor findings applied: the step checks use the Validation form with the env prefix and `TMPDIR`. The client parse of `GET` moves into step 2. The non-owner analysis test goes through `handleHooks` and runs first. A row for the `startedByOwner` default. A test citation for row 3. The Bearer gate and the machine-route list join DO NOT CHANGE. `isOwner` is sync. TSDoc for the new symbols and two more comments.
