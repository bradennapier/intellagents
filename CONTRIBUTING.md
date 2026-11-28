# Contribute

Thank you for your help. Read [AGENTS.md](AGENTS.md) for the project rules. They apply to people and agents.

## Report a problem

1. Say what you did, what you expected and what you saw.
2. Give the Git commit (`git rev-parse --short HEAD`) and your system (Mac or Linux, Docker version).
3. Add the output of `./intellagents status` and `python3 bin/idb doctor`.
4. Use invented data. Do not paste your own sessions: they can hold secrets.

## Set up a development checkout

You need Node.js 26 and pnpm 12.15, plus the user requirements in the [README](README.md).

```sh
./intellagents up --no-capture     # the database and the app, without collection on this computer
./intellagents demo                # optional: a second install with invented sessions
pnpm -C app install --frozen-lockfile
```

When another install runs on this computer, set a unique `COMPOSE_PROJECT_NAME` in `.env` before the first `up`, and in `.env.demo` before the first `demo`. If you do not, the command recreates the containers of that install with new passwords. For example: `(umask 077; printf 'COMPOSE_PROJECT_NAME=intellagents-dev\n' > .env)`.

| Task                       | Command                                                                                                   |
| -------------------------- | --------------------------------------------------------------------------------------------------------- |
| App unit tests             | `pnpm -C app test`                                                                                        |
| Type check                 | `pnpm -C app typecheck`                                                                                   |
| Server tests               | `node --test explorer/`                                                                                   |
| Collector and schema tests | `python3 -m unittest discover -s tests`                                                                   |
| Format                     | `pnpm fmt` (check only: `pnpm fmt:check`)                                                                 |
| Vite dev server            | Add `IDB_DEV_ORIGINS=http://localhost:5199` to `.env`, run `./intellagents up`, then `app/scripts/dev.sh` |
| Server from this checkout  | `pnpm -C app build`, then `scripts/dev-explorer.sh` (port 8099)                                           |
| Rebuild the app container  | `./intellagents up` (it rebuilds the image when files changed)                                            |

## Send a change

1. Work on a branch. Keep each change small enough to review.
2. Run the tests above for each part that you changed.
3. Check the changed screen in a browser, with the keyboard too.
4. In the pull request, say what changed, how you tested it, and what you did not test.
