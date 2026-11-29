# EXEC: hook-inventory

Epic: `nsfb4t3p` — the hook inventory: tables, collector, saved queries, analysis, Hooks tab.
Spec: [04-SPEC.md](./04-SPEC.md) · Changelog: [02-CHANGELOG.md](./02-CHANGELOG.md)

## Task graph

Dependencies are dex blockers. Dispatch by readiness (`dex list --ready`).

| Step | dex id     | Milestone                                               | Blocked by             | Tier         | Gate                                                                                                                                  |
| ---- | ---------- | ------------------------------------------------------- | ---------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | `p73ek5ts` | M1 — schema, MVs, migration                             | —                      | this session | `TMPDIR=<scratch folder> python3 -m unittest discover -s tests`, SQL check on the demo database                                       |
| 2    | `nm79gnyy` | M2 — collector hook inventory                           | `p73ek5ts`             | this session | the unit test command                                                                                                                 |
| 3    | `dzrjlji2` | M3 — saved queries                                      | `p73ek5ts`             | this session | `flock … pnpm -C app build`, then `flock … node --test .` in `explorer/`                                                              |
| 4    | `w5y6oz94` | M4 — analysis server, eval scenario                     | `p73ek5ts`             | this session | `pnpm -C app typecheck`, `env -u COMPOSE_PROJECT_NAME INTELLIGENTS_ENV_FILE=$PWD/.env.demo flock <shared lock file> pnpm -C app test` |
| 5    | `slp7dvoq` | M5 — Hooks tab, Settings card                           | `dzrjlji2`, `w5y6oz94` | this session | typecheck, app tests                                                                                                                  |
| 6    | `jfbyao8o` | M6 — demo hooks, fresh and upgrade checks, screen check | `nm79gnyy`, `slp7dvoq` | this session | demo counts, screen check at 1440 px and 375 px, `lighthouse_audit`, `./intellagents demo --remove`                                   |

The parent brief allows subagents only for the advisor and reviewer gates, so this session implements every step. Steps 2, 3 and 4 touch separate files.

## Final gate

```bash
TMPDIR=<scratch folder> python3 -m unittest discover -s tests
pnpm -C app typecheck
env -u COMPOSE_PROJECT_NAME INTELLIGENTS_ENV_FILE=$PWD/.env.demo flock <shared lock file> pnpm -C app test
flock <shared lock file> pnpm -C app build
(cd explorer && flock <shared lock file> node --test .)
pnpm exec vp fmt --check <each changed file>
```

The 2 passkey browser tests fail on this computer before the change ("passkey enrollment and sign-in with a Chromium virtual authenticator", "email enrollment creates one durable passkey account ..."). Any other failure blocks.

Then: the behavior diff review (fresh reviewer), `04-SPEC.md` reconciled with the code, the round logged in `02-CHANGELOG.md`, `dex complete nsfb4t3p`.

## Notes

- Every heavy step runs under `flock <shared lock file>`.
- Every test install uses `.env.demo` with `COMPOSE_PROJECT_NAME=intellagents-hooks` and ports 7711, 18711, 14711. Never `./intellagents up`, `update`, `sql`, `migrate` or `rebuild` without that file.
- `.dex/` is in the worktree and not ignored. Stage files by path only.
