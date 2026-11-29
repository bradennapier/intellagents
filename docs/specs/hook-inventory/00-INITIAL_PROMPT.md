# Initial prompt

The owner messages are verbatim, except one paraphrase that is marked.

Repository: `bradennapier/intellagents`.
Related: `../side-by-side-collector/` (hides the hook rows of the two collectors; other hooks still show).

## 2026-11-28 — owner messages, verbatim

> another thing - in session history i noticed lots of hooksl ike [screenshot: Hook PreToolUse rows, "PreToolUse:REPL", "PreToolUse:Poll", Source "Session transcript", Completed, output {}] -- is this for the session history system? we should probably just hide items that are from the system / app itself as they are noisy

(Paraphrase. The original message names the folder of the private collector.) Hooks should show in general. Only the hooks of the two collectors (the open-source collector and the private collector) should not show.

> should we be "collecting" from more hooks than just pre tool use?

> ideallly hooks would be more useful / visible / clear what they actually do?
>
> maybe we should have some sort of setup that allows us to store hooks used in their own table since they are often reused many many times when shown... then have a way of just showing hooks that the session uee, what those hooks actually do, and what their actual purpose / reason for existing is?
>
> we need some way of doing agentic reasoning over hooks one time for each unique hook / change of hooks across agents (codex, claude, future hooks since we will want to suppportt other agents like antigravity/gemini , opencode, etc in future)
>
> think of best way to show this data - perhaps another tab for session before the image gallery to show session hooks that are used with their data ?
>
> this is especially critical to understand hooks that are used, if hooks are active that are unexpected / unused, and their actual purpose by an agent checking what they do, what they execute, what that does and its purpose

## Standing context

- Routing: full `/superspec` (new table, AI behavior, more than one milestone).
- Start after `side-by-side-collector` lands and the end-to-end import of the owner's real history runs, so the design uses real hook data.
- Open decisions for the owner at Phase 1: which model provider runs the hook analysis (Ask is optional, `./intellagents ask`), and whether hook script text may go to that provider (scripts can hold secrets).

## 2026-11-28 — addendum from the parent thread (verbatim summary of its brief)

- Summary: store each unique hook (Claude Code, Codex, and later other agents) in its own table. Add a session tab before Media that shows the hooks that the session used: what each hook runs, its config source, its event and matcher, its runs, failures and durations. Run one agent analysis for each unique hook version: what it executes, what that does, its purpose, and whether it looks unexpected or unused. Show hooks that are active but unexpected or unused.
- Already on main: the hook rows of both collectors make no transcript part (`stack/sql/mv/parts.sql`, collector_hook). Other hooks still show. Keep that.
- Parent default 1 (owner may change): the analysis uses the model provider that the install's Ask uses (`./intellagents ask`). When Ask is not connected, no analysis runs, and the section shows the facts only.
- Parent default 2 (owner may change): the collector may read the text of a script file that a hook command names (local files only, with a size limit, stored in the local database). The text goes to the model only when a Settings switch "Send hook script text to the model" is on. The switch is off by default. With the switch off, the analysis uses the command line, the config source, the event, the matcher and the recorded runs.
- Process: full /superspec. Advisor gate and reviewer gate with fresh subagents. Write the eval scenario. Do not run live model evals ("live runs left to the owner").
- Branch `feat/hook-inventory`. Commit only. No push, no PR, no GitHub action.
