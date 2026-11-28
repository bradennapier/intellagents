# Setup and management

## Requirements

| Need | Mac | Linux |
| --- | --- | --- |
| Docker with Compose v2 | Docker Desktop or OrbStack | Docker Engine and the `docker-compose-plugin` package |
| Python 3.9 or later | Included (`/usr/bin/python3`) | Included in most distributions |
| Git | Included with the Xcode command line tools | Your package manager |
| Disk | About 2 GB for the images, plus your history | Same |

Apple Silicon and Intel Macs, and x86-64 and ARM Linux, all work. The images exist for both CPU types.

## Start

```sh
git clone https://github.com/bradennapier/ai.intelligents.git
cd ai.intelligents
./intelligents up
```

`up` is safe to run again. Use it after a restart of your computer, or after `./intelligents stop`.

<details>
<summary><b>⚙️ What <code>up</code> does, step by step</b></summary>

1. Checks Docker and Docker Compose.
2. Writes `.env` on the first run (mode 0600): three free ports, five random database passwords and your time zone. Later runs keep these values.
3. Builds the app image and starts three containers: ClickHouse (`db`), the OpenTelemetry collector (`ingest`) and the app (`app`). It waits until each one is healthy.
4. Applies the database schema and checks the SQL functions.
5. Runs `bin/idb capture on`. That installs the collector in `~/.local/share/intelligents-db/`, a timer, two Claude Code hooks and (unless `--no-telemetry`) the telemetry settings. See [the collector](collector.md).
6. Starts the first import in the background.
7. Prints the address and a one-time setup link, and opens your browser.

Options: `--no-capture` (app only), `--no-telemetry`, `--no-open`.

</details>

<details>
<summary><b>🔌 Ports and network</b></summary>

Every port listens on `127.0.0.1` only. Other computers cannot connect.

| `.env` name | First choice | Use |
| --- | --- | --- |
| `IDB_PORT` | 7317 | The app in your browser |
| `IDB_DB_PORT` | 18123 | ClickHouse HTTP, for the collector |
| `IDB_OTLP_PORT` | 14318 | OpenTelemetry, for Claude Code and Codex telemetry |

`up` skips a port that another program uses, so an existing ClickHouse on 8123 or a collector on 4318 keeps working. To change a port later, edit `.env`, run `./intelligents up`, and run `python3 bin/idb capture on --db-url http://127.0.0.1:NEW_PORT` for the collector.

</details>

## Sign in

The first visit uses the setup link that `up` prints. You choose a password for the one account of this install. After that:

- Sign in with the password. Your browser or password manager can save it.
- Add a passkey in **Settings** to sign in with Touch ID, a security key or your phone. Passkeys work at `http://localhost:PORT`, not at `127.0.0.1`. See [passkeys](passkeys.md).
- A session lasts 30 days and renews each day you use it.
- Forgot the password? Run `./intelligents reset-password`. It prints a new one-time link. Your data, threads and passkeys stay.

Other sign-in methods (Google, Tailscale, any OpenID Connect provider) exist for an install on an HTTPS address. See [sign-in providers](sign-in.md).

## Connect Ask

Ask is an agent that answers questions about your sessions with SQL, and builds charts and dashboards. It needs a model provider with an OpenAI-compatible API (`/v1/models` and `/v1/chat/completions`). Claude models go through the Anthropic API format when the provider marks them as `anthropic`.

```sh
./intelligents ask
```

The command asks for the base address and the API key (hidden), checks that `/v1/models` answers, and restarts the app.

| Provider | Base address | Note |
| --- | --- | --- |
| [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) on this computer | `http://localhost:8317` | Uses your Claude or ChatGPT subscription. Any key works unless its config sets `api-keys`. |
| [OpenRouter](https://openrouter.ai) | `https://openrouter.ai/api` | Pay per use, many models |
| [Ollama](https://ollama.com) on this computer | `http://localhost:11434` | Local models. Any key works. |

`localhost` addresses go to `host.docker.internal`, so the container reaches your computer. The key stays in `.secrets/ask-api-key` (mode 0600). `./intelligents ask --remove` turns Ask off.

## Look around first

```sh
./intelligents demo
```

This starts a separate install with invented sessions on other ports. It does not read your history and does not install the collector. `./intelligents demo --remove` deletes it.

## Update, stop and remove

| Task | Command |
| --- | --- |
| Get the latest version | `./intelligents update` |
| Stop the containers (data stays) | `./intelligents stop` |
| Start again | `./intelligents up` |
| Remove the collector and containers (data stays in Docker volumes) | `./intelligents uninstall` |
| Remove everything, including all stored sessions | `./intelligents uninstall --delete-data` |

## Troubleshooting

| What you see | What to do |
| --- | --- |
| `Docker is installed but not running` | Start Docker Desktop, OrbStack or the Docker service, then run `./intelligents up` again. |
| The build fails while it downloads packages | Check the internet connection and run `./intelligents up` again. It continues from the last step. |
| The browser shows "Open your setup link" | Use the link that `up` printed. Lost it? Run `./intelligents reset-password`. |
| No sessions after a few minutes | Run `python3 bin/idb doctor`. It names the failing step. Check that `~/.claude/projects` or `~/.codex/sessions` has files. |
| Some old Codex sessions are missing | Your Python cannot read compressed `.jsonl.zst` files. Install Python 3.14 or later (for example with Homebrew or `uv`) and run `./intelligents up` again. |
| Ask says the model list is unavailable | Run `./intelligents ask` again. Check that the provider runs and that the key is correct. |
| A container restarts | Run `./intelligents logs app` (or `db`, `ingest`). |
| You want to start over | `./intelligents uninstall --delete-data`, then `./intelligents up`. |
