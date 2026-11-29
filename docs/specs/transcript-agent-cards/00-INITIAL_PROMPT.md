# Initial prompt

This is the public copy of the request. The owner's words are verbatim. Each screenshot is described in generic words, and its file is not part of the repository.

## 2026-11-28 — owner message, verbatim

> another thing i noticed is that its not always clear in the transcript history when things like dynamic workflows are run or subagents... i can navigate easily here [screenshot 1] but it seems like transcript history just renders them like this maybe? [screenshot 2] ??
>
> We hsould richly render dynamic workflows and subagents better in parents and properly link them so they should have thie rown card, preview, and then ability to open the sub transcript easily

Screenshots:

- 1: the Session tree panel of a large session: the main session, many subagents and workflow runs, a timeline row for each, and a detail pane with an "Open workflow run" button.
- 2: the transcript of that session: two "Hook Stop" rows, then a "System message: Task Notification" that shows the raw `<task-id>`, `<tool-use-id>`, `<output-file>`, `<status>` and `<summary>` text of a background command, then an Agent turn.

## 2026-11-28 — addendum, verbatim

> i do see ONE workflow run in the transcript ... but the history seems to indicate tons of them which dont show up

(The session tree of that session listed many more workflow runs and subagents than the transcript showed as cards.)

## 2026-11-28 — addendum 2, verbatim

> ah so i do see workflow run - and it seems like one shows up when it says there are 3 maybe? [screenshot 3] but the rich preview of workflow runs tshould definitely be like a mini version of [screenshot 4] the nice ui you built for it ... but meant as just a kind of view only preview with the link to view the full workflow

Screenshots:

- 3: a "Workflow run" card in the transcript (its summary, an agent count, its run time, the phases as one line of text, an "Open the workflow run" link and a "Launch result" fold). The events rail beside it shows a merged icon with the count "3".
- 4: the full workflow run view: the totals (agents, done, fresh tokens, the completion notice), the concurrency line, and a timeline of phases and agents with durations and error badges.

Owner intent: the transcript card for a workflow run is a small, view-only version of the workflow run view, with a link to the full view.

## 2026-11-28 — brief of the coordinating thread (summary)

Work on the branch `feat/transcript-agent-cards` and finish with one branch that is ready for one pull request. Commit a public copy of the spec in this folder.

## 2026-11-28 — owner rule during the work, verbatim

> dont over engineer - P0/P1 review gating
