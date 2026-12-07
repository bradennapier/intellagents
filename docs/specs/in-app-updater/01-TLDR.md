# In-app updates - RFC

**Spec:** in-app-updater
**Date:** 2026-12-06
**Status:** Approved

---

## TL;DR

The app tells the owner when a new version exists, shows what it brings and what it will do on this computer, and installs it with one click. A small helper service on the computer does the work, because the app cannot change its own install. The terminal update does the same steps, including the rebuild of stored data that a new version needs.

## Why now?

- Today each update is a terminal command, and the owner must know which extra commands a version needs. One of them, the rebuild of stored rows after a change to the views, is a hidden command that most owners never run. Their pages then show old results for old sessions.
- A new harness (such as Pi) must read its older history. That part shipped with Pi capture. This change shows its progress.
- The owner asked for an "Update available" button like the one of T3 Code, with a hover card of highlights, "but cooler".

---

## Open questions (we need your input)

None. The owner answered 7 questions on 2026-12-06 (`00-INITIAL_PROMPT.md`).

---

## Trade-offs that we make

| Decision                                                        | What we get                                                                                                                                                                  | What we give                                                                    | Reversible? |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ----------- |
| A helper service on the computer runs the update                | The app gets no access to Docker or to the database schema                                                                                                                   | One more background service on the computer                                     | Yes         |
| The helper service asks the app for work, every 5 seconds       | No shared folder and no network listener. It works the same on Linux and macOS. The app stores nothing: the helper service holds the job and sends it again after a restart. | A small local request every 5 seconds. It writes no log line.                   | Yes         |
| A check for a new version every 6 hours (`git fetch`)           | The button can appear by itself                                                                                                                                              | One outbound call to the place the install came from. One line turns it off.    | Yes         |
| Each update rebuilds only the views whose logic changed         | Old sessions show the same results as new ones                                                                                                                               | Updates take longer when views changed. Some pages show partial data meanwhile. | Yes         |
| The first update after this change rebuilds all views once      | Installs that never ran the hidden rebuild command get correct results                                                                                                       | One long first update on a large install                                        | No          |
| Highlights come from the commit history, not from release notes | No extra writing for contributors                                                                                                                                            | The text is only as good as the PR titles                                       | Yes         |

---

## Other approaches that we considered

### Approach 1: Docker access for the app _(not chosen)_

- **What it is:** mount the Docker socket into the app, so the app restarts its own containers.
- **Why we considered it:** fewer parts.
- **Why we did not choose it:** anyone who controls the app process then controls the computer.
- **We can choose it later if:** never for this app.

### Approach 2: A schema user for the app _(not chosen)_

- **What it is:** a database user that lets the app apply database changes itself.
- **Why we considered it:** the owner first agreed to it.
- **Why we did not choose it:** the helper service already applies database changes the way the terminal does. A second copy of that logic and a new password add risk and give nothing.
- **We can choose it later if:** the app must apply changes on an install with no helper service.

### Approach 3: Show the command only _(not chosen)_

- **What it is:** the app shows "Update available" and the command to copy.
- **Why we did not choose it:** the owner wants no terminal step.

---

## Risks

| Risk                                                                                                            | Likelihood | Impact | Mitigation                                                                                                                                                                                                                                                                                                        | Discuss? |
| --------------------------------------------------------------------------------------------------------------- | ---------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| The app restarts during its own update, and the page loses the progress                                         | High       | Medium | The helper service holds the progress and sends it again. The page keeps what it saw and connects again by itself.                                                                                                                                                                                                | No       |
| A view rebuild takes a long time on a large install                                                             | Medium     | Medium | The card says this before the click, with the number of stored lines. Only changed views rebuild.                                                                                                                                                                                                                 | Yes      |
| A view rebuild fails each time, for example from a lack of memory                                               | Low        | Medium | Views rebuild one at a time, so only the failed view stays partly empty. The error shows in the dialog and in the terminal, and the collector and the updater still run.                                                                                                                                          | Yes      |
| An update fails halfway                                                                                         | Low        | Medium | The failed step shows its error and a "Try again" button. "Try again" works also after the new code is in place, and a half rebuild runs again. When the build fails, the old containers keep running.                                                                                                            | No       |
| A local process takes the free port of the app while the app is stopped, to catch the helper service's requests | Low        | Medium | The helper service and the app sign each request and each answer, and no password goes over the wire. The process cannot post data that the app accepts, and it cannot make the helper service start an update or a check. An open page still sends its sign-in cookie to whatever listens on the port, as today. | Yes      |
| The helper service stops when the person logs out (Linux without lingering)                                     | Medium     | Low    | The docs say how to keep user services running. The collector timer has the same limit today.                                                                                                                                                                                                                     | No       |
| A checkout with local commits, or with local edits in files that the update changes, cannot update              | Low        | Low    | The card says why and gives the git steps for each cause, and shows no Update button. A failed update does not hide these steps.                                                                                                                                                                                  | No       |

---

## What changes

### For users

- The owner sees "Update available · 12" at the foot of the rail, or in the "More" sheet on a phone. The demo and an install with no helper service show no update controls.
- A hover shows what the update will do on this computer and up to 3 highlights, each with chips for its parts (Collector, Database, App, Install).
- A click opens a dialog with "Update now". The dialog shows each step live, also while the app restarts.
- Settings gets an "Updates" card with "Check for updates" for the owner.
- After the update: "Updated to <commit>" and a "Reload the page" button.

### For the system

- `./intellagents up` rebuilds the views whose logic changed: the SQL of the view, or a SQL function that it uses.
- A second `up` cannot start while one runs.
- A helper service, `intellagents-updater` (named after the install), runs on the computer of the main install. It starts at login.
- The collector writes a progress file while it reads all history.
- The app has new routes for the helper service and for the owner.

### Not in scope (explicitly)

- Self-update of collectors on other computers (import from other computers is off in this version).
- Version numbers and release notes.
- A rollback button.
- Automatic updates without a click.

---

## Phases

| Phase                         | Description                         | Status          |
| ----------------------------- | ----------------------------------- | --------------- |
| Route                         | Tier chosen                         | Done            |
| Discovery                     | Context gathered, codebase verified | Done            |
| Specification & decomposition | Technical plan and task graph       | Done            |
| Advisor gate                  | Fresh-context review                | Done (round 11) |
| Execution                     | Feature built                       | Pending         |
| Validation & convergence      | Gates green, spec agrees with code  | Pending         |

---

_Technical details: [04-SPEC.md](./04-SPEC.md) | Research: [03-DISCOVERY.md](./03-DISCOVERY.md) |
Decisions: [02-CHANGELOG.md](./02-CHANGELOG.md)_
