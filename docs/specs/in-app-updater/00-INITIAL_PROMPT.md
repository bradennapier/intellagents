# Initial prompt (2026-12-06)

Source: one T3 Code thread of the owner. The same thread built Pi capture first (`docs/specs/pi-capture/`). Private parts are replaced with `[removed: private]`.

## The owner's requests, word for word

1. > how do i run migrate from te script? this should all be possible in-app and dont gorget intellagents needs it to
   >
   > like if someone adds a new agent we need it to make sure it is caught up with anything it may have missed (read transcript history and include anything it hasnt processed yet idempotently) and all that

2. > so should be like t3 code how they have an "Update Available" icon and whe you hover they do a html tooltip that shows the new features in the release [an image of the update card of T3 Code] but ours can be cooler!

   The image shows a card that opens above a round update icon at the bottom of the T3 Code sidebar:
   - The title "Update ready to install", then the version and its age ("0.1.15-nightly.20261206.5812 · 4h ago").
   - 7 highlights. Each one has a bold lead phrase and one plain sentence.
   - The line "Plus 27 more bug fixes and performance improvements."
   - A link "40 changes from 9 contributors" with an external-link icon.

3. > yeah this iis basically just a "Update Available"

## The design that the owner saw before the answers

The agent showed this proposal (text copied, with private parts removed):

1. An "Update available" button in the rail of the app, with a hover card of release highlights.
   - Hover: the version, its age and 3 to 7 headline changes, grouped by part (Collector, App, Database), each with its icon. A strip shows each machine with its collector version, for example "laptop 0.4.2 → 0.5.0".
   - Click (owner accounts only): a live progress card in place of a spinner: Get code → Build → Apply database changes → Rebuild changed views (rows done / total) → Collectors updated (each machine ticks off) → History catch-up (Pi: 12 of 40 sessions). Each step shows its own error and a Try again button.
   - The highlights come from the release text: GitHub releases for intellagents, and [removed: private] for the private copy.
2. The hub applies database changes itself. On each update, and on a click on Apply, the app runs `migrate` (the same SQL as now, safe to repeat). It saves a hash of each view body, so it rebuilds only the views whose body changed, from the stored raw lines. Then no terminal step is left.
3. Collectors update themselves from the hub. Each sweep asks the hub for the collector version that the hub serves. When it is newer, the collector downloads that file, checks its SHA-256 and replaces itself. A collector never gets ahead of its hub, so new rows never reach views that are not ready for them.
4. A new harness always catches up. This part shipped with Pi capture (`docs/specs/pi-capture/`): the first sweep of each collector version reads all history once.
5. Both repositories get the updater. [removed: private]

## The owner's answers (2026-12-06)

| Question                                                                                                                              | Answer                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The app runs in a container, so it cannot pull code or restart itself. What should run the update when an owner clicks Update?        | **Host updater.** A small service on the host (systemd on Linux, launchd on macOS) takes update jobs from the app over a local socket. It runs only the fixed update steps of the repo, never other commands. The app keeps no Docker access. |
| To apply database changes itself, the app needs a ClickHouse user that can change tables and views (it reads only today). Is that OK? | **Yes, owner-only.** A separate schema user, used only by the update code path. It runs only the SQL files and view bodies of the installed version, never typed SQL. Only an owner account can start it.                                     |
| Which repo should get the updater first?                                                                                              | **intellagents first.** Build it in the public product with docker compose first, then port it to the private copy. The Pi capture port to intellagents goes in first (done: `docs/specs/pi-capture/`).                                       |

The options that the owner did not choose:

- Update runner: "Docker socket in app" (the app restarts its own containers, but anyone who controls the app process controls the host) and "Show the command only" (nothing in the app can change the install).
- Schema rights: "No, updater only" (only the host updater holds schema rights).
- Order: the private copy first, or both together.

## Addendum (2026-12-06): answers after discovery

| Question                                                                                                                                                                       | Answer                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| The host updater can run migrate as `./intellagents up` does today (the local `default` ClickHouse user, through `docker exec`). Should the app still get its own schema user? | **No, updater only.** The host updater runs migrate and the view rebuilds. The app keeps only its read and Ask users.                     |
| View bodies changed in 10 of 149 commits. What should an update do with the stored rows of a view whose body changed?                                                          | **Rebuild changed views.** Each update rebuilds only the views whose body changed, with live progress. `./intellagents up` does the same. |
| An update check is a new outbound call (a `git fetch`). When should the host updater check?                                                                                    | **Every 6 hours.** One line in `.env` turns it off. The README sentence "Nothing leaves your computer" changes to name this one call.     |
| Import from other computers is off in this version of intellagents. Where should collector self-update from the hub go?                                                        | **In the port to the private copy.** intellagents gets it when its import from other computers is turned on.                              |
