# Execution plan

Each milestone is one branch and one pull request. Build them in this order: M1, M6, M3, M2, M4, M5. M1, M6 and M3 depend on nothing. M6 comes early, because a leaked secret should not wait. M4 and M5 need M2 and M3.

## Gates

Each milestone passes these commands with exit code 0 before its pull request leaves draft. Each command exists in this repository (`app/package.json`, `package.json`, `CONTRIBUTING.md`).

| Gate         | Command                                                                                          |
| ------------ | ------------------------------------------------------------------------------------------------ |
| Types        | `pnpm -C app typecheck`                                                                          |
| App tests    | `pnpm -C app exec vitest run src`                                                                |
| Server tests | `node --test explorer/` (after `pnpm -C app build`, because the tests import `app/dist-server/`) |
| Build        | `pnpm -C app build`                                                                              |
| Python tests | `python3 -m unittest discover -s tests`                                                          |
| Format       | `pnpm fmt:check` reports no file of the change                                                   |

## Steps

### M1: model icons

1. Add `@lobehub/icons` and the pnpm peer rule. Map each `modelVendor()` vendor to its brand file.
2. Use the vendor icon in `HarnessMark`, the `AgentLine` model rows and the 3 call sites with no model.
3. Remove the copied paths in `vendor-icons.ts`. Compare the build size before and after.

### M3: alias and hidden projects

1. Add `alias` and `hidden` to `ai.projects`, the contract and the store. Add the owner check to `PUT` and `DELETE`.
2. Add `idb.hidden_sessions` and the row filters in `idb.xml`. Test each filtered table with the throwaway ClickHouse of `tests/`.
3. Add the Settings "Projects" card, the alias display and the "projects are hidden" notice.

### M2: providers

1. Add the `providers` store, the `installer` provider and the provider routes, with the key rules.
2. Add detection, the test call and the presets.
3. Change `defaultModel` to a model choice, with the migration. Give hook analysis its own model.
4. Add the "AI providers" and "AI features" cards and the `base-select` model picker.

### M4: discovery and setup

1. Add `idb.discovered`, `idb.discovery_scans`, the `ingest` column, `idb.ingest_rules` and the `ingest` user grants. `migrate` sets the `*` row.
2. Collector: discover rows, rule reads, skipped offsets, the full-history pass and the failure rule, with tests on invented history.
3. Add `GET /api/setup`, the discovery route and the setup dialog.
4. Turn the Settings "Projects" card into the discovery list.

### M5: AI jobs

1. Add the per-project AI columns and the job runner.
2. Add the title and summary job, then the hook analysis job, and remove the Hooks tab trigger.
3. Add "Write summary" and the summary display.

### M6: delete a session

1. Add the `curator` user, `IDB_CURATOR_PASSWORD` in `ensure()` and compose, `idb.deleted_sessions` and its definer view for `ingest`.
2. Add the owner-only delete route: the scope count, the typed confirmation, the mutations and the tombstone rows.
3. Collector: skip deleted sessions in the sweep, the full-history pass and `resend`.
4. Add "Delete session" and its dialog to the session page.
