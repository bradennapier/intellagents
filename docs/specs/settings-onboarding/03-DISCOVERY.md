# Discovery

Research for the settings and onboarding spec, with `file:line` receipts from `main` at `a9074a7`. Each receipt is relative to the repository root.

## 1. Settings, owner and first run

- Settings is a page at `/settings`, loaded lazily (`app/src/router.tsx:210-213`). No general Settings modal exists.
- The page has 6 cards: Account, Passkeys, Agent tokens, Connected services, Hook analysis and Updates (`app/src/views/settings/SettingsPage.tsx:80-121`).
- Ask has its own settings `<dialog>` (`app/src/ask/ChatSettings.tsx:100-391`). The Projects page has an edit dialog for each project, and a sheet on a phone (`app/src/views/projects/ProjectsPage.tsx:138-178`).
- The identity module decides the owner (`app/server/explorer-identity.ts:393-398`). The explorer sets `req.explorerInstallOwner` (`explorer/lib/app.mjs:468-469`). `isInstallOwner(req)` reads it (`app/server/account.ts:29-37`).
- `/api/account` sends no owner flag (`explorer/lib/app.mjs:495`, `app/server/explorer-identity.ts:417-422`). The app learns the owner state only through `canChange` (`app/server/hooks.ts:348`) and `canUpdate` (`explorer/lib/updates.mjs:443-447`).
- No first-run detection exists in the app or the server. The server deletes the setup token after the first sign-in (`app/server/explorer-identity.ts:520`) and goes to `/` (`:541`).
- `PUT` and `DELETE /api/ai/projects/<project>` do not check the owner (`app/server/rest.ts:66-76`).

## 2. Projects and project identity

- `idb_project_of(repo, cwd)` names the project (`stack/sql/001-schema.sql:5-12`). It takes the last part of `repo`, else a path rule, else `''`. `migrate` tests it against `PROJECT_OF_CASES` (`scripts/stack.py:24`, `:446-449`).
- The materialized views store `project` in `idb.parts`, `idb.usage` and `idb.agents` (`stack/sql/001-schema.sql:63`, `:74`, `:82`). `idb.raw_lines` has `cwd` and `repo`, not `project` (`stack/sql/001-schema.sql:49-57`).
- The collector gets `repo` from `repo_for(cwd)`: owner/name of the origin remote, else the folder name of the main worktree (`bin/idb:338-355`).
- `ai.projects` holds per-project settings: `project`, `repo_url`, `ticket_prefixes`, `ticket_url`, `deleted` and times (`stack/sql/097-projects.sql:5-9`). The row `*` holds the defaults, and the row `''` is "No project" (`app/shared/contract.ts:393-401`).
- No alias, display name or hidden flag exists. `format.ts` only maps `''` to "No project" (`app/src/data/format.ts:269-281`).
- `GET /api/ai/projects` feeds the Projects page (`app/server/rest.ts:61-64`, `app/server/projects.ts:275-289`). Each item already has harnesses, folders per host, hosts, detected repository, last activity, session count, worktree count and branch count (`app/shared/contract.ts:479-550`). It has no token or cost totals.
- `idb_project_tickets` reads `ai.projects` inside each query through a SQL function (`stack/sql/097-projects.sql:16-31`). A stored setting can therefore reach every query.

## 3. Collector and ingest

- The collector finds transcripts of Claude Code, Codex, Antigravity and Pi by path (`bin/idb:394-431`). T3 Code and Claude Desktop give metadata only (`bin/idb:751-757`, `:774-777`).
- The collector ingests every project. No include or exclude rule exists. The only filter is `codex_since`, a time limit with the default 0 (`bin/idb:398-401`, `:3056-3058`).
- The first sweep reads all history until `history_done` holds the current version. Later sweeps read the last 14 days (`bin/idb:2052-2062`, `:2247-2248`, `:67`).
- The collector config is in `~/.config/intellagents/client.json` and `ingest.env` on each computer (`bin/idb:3054-3061`). The server and the app cannot change it.
- The `ingest` user may insert into `idb.raw_lines`, `idb.blobs` and `idb.attachments`. It may read only `idb.file_progress`, a `SQL SECURITY DEFINER` view (`stack/clickhouse/users.d/idb.xml:41`).
- The `reader` user may read every table (`stack/clickhouse/users.d/idb.xml:57`). The `agent` user (Ask) may read every table and write outside `idb` and `otel` (`:66-73`). A secret in ClickHouse is therefore visible to the Ask model.

## 4. Hiding projects

- The global filter `project` keeps one project. No exclude filter exists (`app/src/shell/filters.ts:62-74`, `:139-140`).
- 33 of 59 saved queries apply the project filter by hand, for example `queries/sessions_list.sql:83`. A new exclude parameter would need a change in each query, in the Ask SQL and in ad-hoc SQL.
- **Test, 2026-12-07, ClickHouse 26.11.5.8 in a throwaway container:** a user filter in the users XML file, `<databases><idb><parts><filter>project NOT IN (SELECT project FROM ai.projects FINAL WHERE hidden = 1)</filter></parts></idb></databases>`, hid the rows of the hidden project from `reader`. The filter read `ai.projects` at query time. A change to `ai.projects` took effect on the next query, with no restart. A SQL `CREATE ROW POLICY` with the same condition gave the same result. The `default` user still saw all rows.

## 5. AI providers and models

- `./intellagents ask` asks for one OpenAI-compatible base address and one key (`intellagents:469-502`). It checks `GET {base}/v1/models`, changes `localhost` to `host.docker.internal`, writes `ASK_BASE_URL` to `.env` and the key to `.secrets/ask-api-key`, then restarts the app.
- The server reads the key file on each call (`app/server/models.ts:28-32`). With no key, it answers 503 `ASK_NOT_CONNECTED` (`:25-30`).
- `GET /api/ai/models` sends only `id`, `label`, `provider` and `unavailableReason` (`app/shared/contract.ts:219-224`). The browser never gets the base address or the key.
- The catalog comes from `GET {base}/v1/models` on each request, with no cache (`app/server/models.ts:34-41`, `:66-84`).
- `owned_by === 'anthropic'` selects the Anthropic adapter. Every other row uses the OpenAI chat completions adapter with `baseURL: base + '/v1'` (`app/shared/model-adapter.ts:20-27`). OpenRouter and CLIProxyAPI already work this way.
- The Ask model picker saves one `defaultModel` for each account, in the `settings` table of `grants.sqlite` in the app-state volume (`app/shared/chat-settings.ts:43-48`, `app/server/connector-store.ts:46-51`, `:130-147`). No per-thread model exists.
- CLIProxyAPI appears only in docs (`README.md:138-146`, `docs/setup.md:72-84`). No code detects it. "Any key works unless its config sets `api-keys`" (`docs/setup.md:84`).

## 6. AI features

- Only 2 code paths call a model: Ask chat (`app/server/chat.ts:175`) and hook analysis (`app/server/hooks.ts:81`). No background job or scheduler exists.
- **Session titles and summaries:** Ask writes them with `save_note` only when the user asks (`app/server/prompt.ts:223-226`, `app/shared/ask-tools.ts:12-40`). The view `idb.session_meta_preferred` ranks `ai` over `t3-code` over others (`stack/sql/096-ai-titles.sql:4-5`). No rule skips a session that has a title.
- **Hook analysis:** opening a session's Hooks tab posts each hook version without an analysis (`app/src/views/session/hooks/SessionHooks.tsx:65-133`). The server runs at most 2 calls at once, with a 120 s timeout, and retries a failure after 1 h (`app/server/hooks.ts:34-39`). It uses the first catalog model and ignores `defaultModel` (`app/server/entry.ts:63-65`). No switch turns it off. The repository records no live run (`docs/specs/hook-inventory/04-SPEC.md:27`). It needs structured output from whatever model sorts first (`app/server/hooks.ts:81-90`).
- **Project summaries:** none exist.

## 7. Model icons

- `HarnessMark` draws a fixed mark for Claude Code, Codex and Antigravity. Only `pi` uses the model vendor icon (`app/src/shell/agents/AgentMarks.tsx:283-302`).
- `modelVendor('x-ai/grok-4')` returns `grok` (`app/src/shell/agents/model-vendor.ts:17-77`). `vendor-icons.ts` holds SVG paths copied by hand from `@lobehub/icons-static-svg` 1.107.0 (`app/src/shell/agents/vendor-icons.ts:1-16`).
- A Grok model shows no icon for these reasons:
  - 3 callers pass no model, so a Pi session shows the Pi mark: `app/src/shell/agents/AgentLine.tsx:90`, `:104`, `app/src/views/projects/ProjectsList.tsx:151`.
  - The model rows of session cards are text only (`app/src/shell/agents/AgentLine.tsx:73-78`).
  - The Ask model picker is a native `<select>` with text only (`app/src/ask/components/ModelPicker.tsx:29-52`).

## 8. External facts

### `@lobehub/icons`

- The agent skill entry point is `https://icons.lobehub.com/skills.md`. The address in the request answers 404.
- Version 6.21.0 lists `react ^19`, `react-dom ^19`, `@lobehub/ui ^6` and `lucide-react` as peers. The app has React 19.3.1 and lucide-react 1.82.0, and not `@lobehub/ui`.
- Each brand is a plain SVG component (`src/Grok/components/Mono.tsx` in `lobehub/lobe-icons`). The package exports each brand form on its own path: `@lobehub/icons/es/<Brand>/components/Mono` (the `./es/*/Mono` export pattern). The file `es/Grok/components/Mono.mjs` imports only `react` and `../style.mjs`. `Avatar.mjs` imports `IconAvatar`.
- `ModelIcon` imports `modelMappings`, which imports every brand. Its default `avatar` mode uses `@lobehub/ui`. Its `mono` and `color` modes render only the SVG.

### TanStack AI

| Package                                          | Version      | Needs                                                            | Note                                                  |
| ------------------------------------------------ | ------------ | ---------------------------------------------------------------- | ----------------------------------------------------- |
| `@tanstack/ai-openrouter`                        | 1.1.3        | `@tanstack/ai ^1.10.1`                                           | OpenRouter already works through the OpenAI adapter   |
| `@tanstack/ai-acp`                               | 1.1.1        | `@tanstack/ai ^1.11.0`, `ai-harness ^0.6.2`, `ai-sandbox ^1.7.0` | Transport for harness adapters                        |
| `@tanstack/ai-claude-code`, `@tanstack/ai-codex` | 1.1.0, 1.2.0 | `@tanstack/ai ^1.10.1`, `ai-sandbox ^1.7.0`                      | Run the agent as the chat backend, with its own tools |

The app has `@tanstack/ai` 1.8.0. The harness adapters replace the Ask tool loop with another agent's tools. That is a change of architecture, not a provider setting.

### Web platform (Modern Web Guidance)

- A blocking step uses a native `<dialog>` with `showModal()`, `aria-labelledby`, `autofocus` on the first control, and no `role`, `aria-modal`, focus trap or `Esc` handler.
- A dialog with unsaved input uses `closedby="none"` and an explicit close path.
- `dialog:modal { overscroll-behavior: contain }` and `dialog::backdrop { overflow: hidden; overscroll-behavior: contain }` stop the page scroll.
- A switch is `<input type="checkbox" switch>`. Chrome, Edge and Firefox do not support `switch`. Load `input-switch-polyfill` only when `'switch' in HTMLInputElement.prototype` is false.
- A field shows an error only after input (`:user-invalid`), with text that says how to fix it.
- A scan shows a native `<progress>`: determinate when the total is known.
