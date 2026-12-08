# Setup and management

## Requirements

| Need                   | Mac                                          | Linux                                                 |
| ---------------------- | -------------------------------------------- | ----------------------------------------------------- |
| Docker with Compose v2 | Docker Desktop or OrbStack                   | Docker Engine and the `docker-compose-plugin` package |
| Python 3.9 or later    | Included (`/usr/bin/python3`)                | Included in most distributions                        |
| Git                    | Included with the Xcode command line tools   | Your package manager                                  |
| Disk                   | About 2 GB for the images, plus your history | Same                                                  |

Apple Silicon and Intel Macs, and x86-64 and ARM Linux, all work. The images exist for both CPU types.

> [!IMPORTANT]
> **The first import needs free disk space.** For some minutes, ClickHouse keeps old copies of the data while it merges it. Example: on a Mac with 16.5 GB of agent history, the database used about 12 GB at its peak and 4.7 GiB after the merges. Before the first `up`, have free space of about three quarters of your history size, plus the 2 GB for the images. `du -sh ~/.claude ~/.codex` shows an upper limit of the history size.

## Start

```sh
git clone https://github.com/bradennapier/intellagents.git
cd intellagents
./intellagents up
```

`up` is safe to run again. Use it after a restart of your computer, or after `./intellagents stop`.

<details>
<summary><b>⚙️ What <code>up</code> does, step by step</b></summary>

1. Checks Docker and Docker Compose.
2. Writes `.env` on the first run (mode 0600): three free ports, six random passwords and your time zone. Later runs keep these values and add a password that is missing.
3. Builds the app image and starts three containers: ClickHouse (`db`), the OpenTelemetry collector (`ingest`) and the app (`app`). It waits until each one is healthy.
4. Applies the database schema and checks the SQL functions.
5. Runs `bin/idb capture on`. That installs the collector in `~/.local/share/intellagents/`, a timer, two Claude Code hooks and (unless `--no-telemetry`) the telemetry settings of each tool that does not send telemetry to another address. See [the collector](collector.md).
6. Installs the updater service (see [Update, stop and remove](#update-stop-and-remove)). If it cannot start, `up` prints a note and goes on.
7. Rebuilds the views whose definition changed. If a rebuild fails, `up` prints the address and exits with code 1.
8. Starts the first sweep in the background. On a new install it only finds your projects. You choose the projects to store in the setup dialog of the first sign-in.
9. Prints the address and a one-time setup link, and opens your browser.

Options: `--no-capture` (app only), `--no-telemetry`, `--no-open`.

</details>

<details>
<summary><b>🔌 Ports and network</b></summary>

Every port listens on `127.0.0.1` only. Other computers cannot connect.

| `.env` name     | First choice | Use                                                |
| --------------- | ------------ | -------------------------------------------------- |
| `IDB_PORT`      | 7317         | The app in your browser                            |
| `IDB_DB_PORT`   | 18123        | ClickHouse HTTP, for the collector                 |
| `IDB_OTLP_PORT` | 14318        | OpenTelemetry, for Claude Code and Codex telemetry |

`up` skips a port that another program uses, so an existing ClickHouse on 8123 or a collector on 4318 keeps working. To change a port later, edit `.env`, run `./intellagents up`, and run `python3 bin/idb capture on --db-url http://127.0.0.1:NEW_PORT` for the collector.

</details>

## Sign in

The first visit uses the setup link that `up` prints. You choose a password for the one account of this install. After that:

- Sign in with the password. Your browser or password manager can save it.
- Add a passkey in **Settings** to sign in with Touch ID, a security key or your phone. Passkeys work at `http://localhost:PORT`, not at `127.0.0.1`. See [passkeys](passkeys.md).
- A session lasts 30 days and renews each day you use it.
- The first sign-in of a new install opens the setup dialog: connect a model, choose the projects to store and the AI features. **Settings → Projects** holds the same choices, and **Open setup** runs the dialog again.
- Forgot the password? Run `./intellagents reset-password`. It prints a new one-time link. Your data, threads and passkeys stay.

Other sign-in methods (Google, Tailscale, any OpenID Connect provider) exist for an install on an HTTPS address. See [sign-in providers](sign-in.md).

## Connect Ask

Ask is an agent that answers questions about your sessions with SQL, and builds charts and dashboards. It needs a model provider with an OpenAI-compatible API (`/v1/models` and `/v1/chat/completions`). Claude models go through the Anthropic API format when the provider marks them as `anthropic`.

```sh
./intellagents ask
```

The command asks for the base address and the API key (hidden), checks that `/v1/models` answers, and restarts the app.

An owner account can also add providers in **Settings → AI providers**: CLIProxyAPI (the app looks for it on port 8317), OpenRouter, Anthropic, OpenAI, a local model server or another address. The app tests each provider before it saves it. The keys stay encrypted in the app-state volume. The browser gets only the last 4 characters of a key. The connection of `./intellagents ask` shows there as **Installer**, and only the command changes it.

**Settings → AI features** sets the model of each feature: the default model of Ask, session titles and summaries, hook analysis and project summaries. Ask uses the first available model when no model is set. The other features stay off until they have a model.

The app checks for AI work every 10 minutes. The edit dialog of each project on the **Projects** page sets its jobs, and the **Defaults** card sets them for the other projects:

- **Session titles:** by default, the job titles the sessions with no title from any source. A T3 Code title stays. "All sessions" also titles those sessions. A project can have its own model for titles and summaries.

Hook analysis is not a job. An owner clicks **Analyze** on a hook card of the **Hooks** tab of a session, or **Analyze N hooks** in **Settings → Hook analysis**. Each hook gets one analysis: two copies of one hook share it. The **Send script text** switch in **Settings → Hook analysis** controls whether the script text goes too (off by default). Only an owner account can start an analysis or change the switch. In a local install, that is its one account.

The jobs take the sessions of the last 7 days with no new line for 30 minutes, at most 30 sessions in each run. **Write summary** in the edit dialog and in **Settings → Projects** writes a short summary of the project with the project summary model.

No job writes a session summary. **Write summary** on a session page writes one: a sentence and up to 6 bullets, with the model of the project, else the model of **Session titles and summaries**. Only an owner account sees the button, and only when one of these models is set. Other accounts see **Ask for a summary**, which opens Ask. When the session has new activity after its summary, the page says so, and an owner can click **Refresh summary**.

| Provider                                                                     | Base address                | Note                                                                                                    |
| ---------------------------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------- |
| [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) on this computer | `http://localhost:8317`     | Uses your Claude, ChatGPT or Antigravity subscription. Any key works unless its config sets `api-keys`. |
| [OpenRouter](https://openrouter.ai)                                          | `https://openrouter.ai/api` | Pay per use, many models                                                                                |
| [Ollama](https://ollama.com) on this computer                                | `http://localhost:11434`    | Local models. Any key works.                                                                            |

`localhost` addresses go to `host.docker.internal`, so the container reaches your computer. The key stays in `.secrets/ask-api-key` (mode 0600). `./intellagents ask --remove` turns Ask off.

## Look around first

```sh
./intellagents demo
```

This starts a separate install with invented sessions on other ports. It does not read your history and does not install the collector. `./intellagents demo --remove` deletes it.

## Update, stop and remove

| Task                                                               | Command                                  |
| ------------------------------------------------------------------ | ---------------------------------------- |
| Get the latest version                                             | `./intellagents update`                  |
| Stop the containers (data stays)                                   | `./intellagents stop`                    |
| Start again                                                        | `./intellagents up`                      |
| Remove the collector and containers (data stays in Docker volumes) | `./intellagents uninstall`               |
| Remove everything, including all stored sessions                   | `./intellagents uninstall --delete-data` |

`up` installs the updater, a service of your user: `<project>-updater` (systemd) or `local.<project>.updater` (launchd). `<project>` is `COMPOSE_PROJECT_NAME`, `intellagents` by default.

- It runs `git fetch` every 6 hours while the app answers. Set `INTELLAGENTS_UPDATE_CHECK=off` in `.env` to stop the timed fetch. **Check for updates** and **Update now** still fetch.
- An owner account can update from the app. The app shows no update controls in the demo, which has no updater. It also shows none until the updater polls the app once after the app starts. On Linux without lingering (`loginctl enable-linger`), the service starts only after you log in.
- `stop` leaves the service on. `uninstall` removes it.
- The update is blocked when you have local edits to a pulled file or local commits. The app says which.
- If the clocks of the Docker virtual machine and the computer differ by more than 60 s (for example after a Mac sleeps), the updater looks stopped.
- To end a stuck update, restart the service: `systemctl --user restart <project>-updater` (Linux) or `launchctl kickstart -k gui/$(id -u)/local.<project>.updater` (macOS).
- The first update to this version runs in a terminal (`./intellagents update`), because the service does not exist before it.
- `.env` has a sixth password, `IDB_UPDATER_PASSWORD`. Only the updater routes use it.
- `.env` has a seventh password, `IDB_CURATOR_PASSWORD`. Only **Delete session** on the session page uses it. `up` adds it to an older `.env`.

The first `up` after an update can fill the transcript parts of stored lines once. It prints a line for each machine. Messages that you sent while the agent worked show after this step. To also store the T3 Code files of those messages, run `python3 bin/idb media-backfill` once on each machine that ran T3 Code.

## Troubleshooting

| What you see                                                  | What to do                                                                                                                                                                          |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Docker is installed but not running`                         | Start Docker Desktop, OrbStack or the Docker service, then run `./intellagents up` again.                                                                                           |
| The build fails while it downloads packages                   | Check the internet connection and run `./intellagents up` again. It continues from the last step.                                                                                   |
| The browser shows "Open your setup link"                      | Use the link that `up` printed. Lost it? Run `./intellagents reset-password`.                                                                                                       |
| No sessions after a few minutes                               | Run `python3 bin/idb doctor`. It names the failing step. Check that `~/.claude/projects` or `~/.codex/sessions` has files.                                                          |
| `./intellagents status` shows `another address` for telemetry | Claude Code or Codex sends telemetry to another collector, so `up` did not change that setting. The history import works. To move the telemetry, see [the collector](collector.md). |
| Some old Codex sessions are missing                           | Your Python cannot read compressed `.jsonl.zst` files. Install Python 3.14 or later (for example with Homebrew or `uv`) and run `./intellagents up` again.                          |
| Ask says the model list is unavailable                        | Run `./intellagents ask` again. Check that the provider runs and that the key is correct.                                                                                           |
| A container restarts                                          | Run `./intellagents logs app` (or `db`, `ingest`).                                                                                                                                  |
| You want to start over                                        | `./intellagents uninstall --delete-data`, then `./intellagents up`.                                                                                                                 |
