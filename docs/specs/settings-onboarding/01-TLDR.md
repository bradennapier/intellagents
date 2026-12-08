# Settings and onboarding: summary

## What the owner gets

- **A setup dialog at the first sign-in.** 3 short steps: connect a model (optional), choose the projects to store, turn on AI features (optional).
- **Nothing is stored before the owner chooses.** The collector first lists the projects that it finds: folders, computers, agents, git repository, last activity and size. A switch "Ingest all discovered projects and sessions" stores all of them.
- **Easy model setup.** The app finds CLIProxyAPI on its usual port, so the owner's subscriptions work with one click. OpenRouter, Anthropic, OpenAI, a local model server and any compatible service also work.
- **A model for each AI feature.** Ask, session titles and summaries, hook analysis and project summaries can each use a different model.
- **Project aliases.** A short display name for any project.
- **Hidden projects.** One switch hides a project from every page, search and Ask answer, for example before a screen recording. Nothing is deleted.
- **AI titles only where needed.** Sessions that already have a T3 Code title keep it.
- **Model icons everywhere.** A Grok model through OpenRouter shows the Grok icon.
- **Delete a session.** The owner can delete a session, its subagents and the Ask threads that name it, for example after a secret leaked. The collector does not send it again. The transcript files on the computers stay, and the app shows where they are.

## What stays the same

- An existing install keeps ingesting everything. It does not see the setup dialog.
- `./intellagents ask` keeps working.
- Keys never reach the browser or the database.

## Plan

6 pull requests: icons, session delete, project settings, providers, setup with discovery, AI jobs. The first 3 depend on nothing else. Full detail: [04-SPEC.md](04-SPEC.md).
