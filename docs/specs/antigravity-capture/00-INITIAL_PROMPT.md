# Initial prompt (2026-12-06)

Source: the parent T3 Code thread (orchestrator agent, for the owner).

The owner asked for this work on 2026-12-06: capture Antigravity transcripts, messages and events in the private app, and prepare the same pattern for pi or OpenCode next. Another thread verified the facts below on the owner's Linux host. This worktree starts from origin/main. The facts about bin/idb came from an older local copy, so read the current code before you rely on them.

# Brief: capture Antigravity sessions in the private app

Goal: add Antigravity (Google's `agy` CLI) as a new harness in the private app capture. Build it so that pi and OpenCode can be added next with the same pattern. Write all text with the asd-ste100 skill (strict mode for the spec and the report).

Process: use the superspec-mini skill. Spec path: docs/specs/antigravity-capture/SPEC.md (docs/specs is a link to that folder). Pass its Advisor gate, then implement in this worktree. Read README.md section "Add a harness" and the repo AGENTS.md/CLAUDE.md first. Scratch files go in [removed: private]/, never under /tmp.

## Verified facts (2026-12-06, agy 1.5.25, the owner's Linux host)

1. Transcripts are JSONL, one line per step: `<root>/brain/<conversation id>/.system_generated/logs/transcript_full.jsonl`.
   - Roots: `~/.gemini/antigravity-cli` (terminal CLI) and each T3 Code instance profile `~/.t3/userdata/providers/antigravity/<sha256 of instance id>/antigravity-acp`. The agy hooks doc also names `~/.gemini/antigravity` (Antigravity 2.0 app) and `~/.gemini/antigravity-ide` (IDE). Confirm the macOS paths on the owner's Mac (read only, SSH).
   - Read only `transcript_full.jsonl`. `transcript.jsonl` is the same file with long fields cut (`truncated_fields`). Ignore the `chunks/` copies.
2. agy only appends to `transcript_full.jsonl`: 270 samples during an 8-line run showed the same inode and unchanged earlier bytes. The offset sweep (`ship_file` in bin/idb) fits.
3. Line fields: `step_index`, `type`, `source`, `status`, `created_at` (UTC ISO), `content`.
   - `USER_INPUT` (source `USER_EXPLICIT`): the prompt. T3 Code wraps it in `<USER_REQUEST>` with `<t3_code_instructions>`.
   - `PLANNER_RESPONSE` (source `MODEL`): `model`, `input_tokens`, `output_tokens`, `cache_read_tokens`, optional `thinking`, optional `tool_calls` (list of `{name, args}`, no call ID), optional `content`.
   - `GENERIC`: one tool result per line, in the order of the `tool_calls` before it. Text starts with `Created At:` / `Completed At:`. Check this pairing on more files and record each exception.
4. Metadata: `<root>/conversation_summaries.db` (SQLite with WAL, open read-only): `conversation_id`, `title`, `step_count`, `workspace_uris` (JSON list of `file://` URIs), `status`, `source`, `agent_name`, `parent_conversation_id`, `nesting_depth`, `last_modified_time`. The transcript has no working folder, so take it from here. Skip T3 Code sign-in checks: `step_count` 0 in `/tmp/t3-antigravity-setup-*`.
5. `~/.gemini/antigravity-cli/history.jsonl` has `workspace` and `conversationId` per CLI prompt. `<root>/conversations/<id>.db` holds protobuf blobs. Do not parse them.
6. T3 Code instances on both hosts: `antigravity` ("Antigravity (Pro)") and `antigravity_vertex_adc` ("Antigravity (Vertex ADC)"), plus two disabled keyed instances. bin/idb already reads T3 Code's SQLite read-only (`t3_metadata`, `t3_links`). Check if T3 Code stores the agy conversation ID per thread, so T3 titles and thread links apply.
7. Test conversations `<id>`, `<id>`, `<id>` in `~/.gemini/antigravity-cli/brain/` are real runs. Capture them like others.

## Requirements

- bin/idb: Antigravity roots in `iter_files`, a context reader like `codex_row` (session ID = conversation ID, cwd and parent from the summaries database, model and usage from `PLANNER_RESPONSE`), one profile per root. Subagents: `parent_session_id` and `parent_agent_id` per the README rule.
- stack/sql/mv/: an Antigravity branch in each file that needs one (parts: user text, thinking, reply, tool calls, tool results. usage: one row per `PLANNER_RESPONSE`. links if needed). Stable part IDs for calls and results.
- Explorer and app: add the harness wherever code lists harnesses (filters, logos, provider labels). Use the typescript-intelligence skill if available, else say so.
- Keep per-harness code in one small unit (roots, context reader, SQL branches). Check pi and OpenCode transcript locations only to confirm the pattern fits. Do not implement them.
- Tests in tests/ for the context reader and parsers, with small fixtures. Run the existing suites.

## Limits

- Do not run `mise run migrate`, `scripts/stack.py rebuild`, `stack.py release`, `idb capture on`, `idb enroll`, `idb resend`, or any write to the hub ClickHouse or an enrolled machine. Read-only hub queries are allowed.
- Commit on this worktree's branch. No push, no pull request.
- No secrets and no whole transcript lines in the report.

## Report

1. Status and reason. 2. Spec path and Advisor verdict. 3. Changed files, one line each. 4. Tests and results. 5. Exact hub and per-machine commands to start capture, in order, with effects (the owner approves before anyone runs them). 6. Changes the public port needs (the open-source clone, specs committed in docs/specs, no private data). 7. Open questions and what was not verified.

## Addendum (2026-12-06, from the parent thread)

Update from the parent thread. The owner ran an Antigravity session and asked to make sure that it ingests correctly. Use it as the acceptance test. Add these facts to the spec.

Acceptance fixture (host the owner's Mac, terminal CLI root `~/.gemini/antigravity-cli`, read only):

- Parent `<id>`, title [removed: private], 10 steps, workspace [removed: private].
- Subagent `<id>`, `agent_name` `image-generator`, `nesting_depth` 1, `parent_conversation_id` = the parent, 6 steps.
- The finished feature must show both sessions on the hub, with the subagent below the parent in the session tree, the tool calls paired with their results, the token counts, and the generated image.

New facts from these two files:

1. Step type `SYSTEM_MESSAGE` (source `SYSTEM`) exists. The parent gets one when the subagent finishes. The subagent's first line is one (its instructions).
2. Subagent spawn: the parent calls tool `invoke_subagent`. The child reports back with tool `send_message`. The parent folder has `.system_generated/subagents/<child id>.json` with keys `conversationId`, `spawnStepIndex`, `state`, `subagentDescriptor`, `workspaceUris`. `spawnStepIndex` (1 here) is the parent step that spawned the child. Use it for `spawn_tool_call_id`.
3. `GENERIC` lines can have a `media` key: a list of `{mime_type, uri}`. The URI is a path to a file in `brain/<id>/` (here `<image name>_<n>.jpg`, 141-character URI). The line holds no image bytes. The media capture must read the file at that path.
4. Large tool outputs are also in `.system_generated/steps/<step>/output.txt` and `.system_generated/messages/*.json`. In this session the `GENERIC` content (524 characters) and `steps/2/output.txt` (446 bytes) were both short. Check whether `content` is cut when an output is long.
5. `input_tokens` excludes cache reads. Session `<id>` on the owner's Mac: step 1 had 24,393 input and 0 cached, later steps had about 2,400 input and 22,000 to 24,000 cached. So the prompt size is `input_tokens + cache_read_tokens`. Map the fields to the usage columns on that basis.
6. Model names carry a level suffix: `gemini-4-hydrogen-high` (parent), `gemini-4-hydrogen-tiered-high` (subagent).
7. Tool-call pairing held on <id> (16 lines): each `PLANNER_RESPONSE` with N calls was followed by exactly N `GENERIC` lines. The planner tool `update_steps` counts as a call.
8. `history.jsonl` on the owner's Mac has no line for several conversations. Use `conversation_summaries.db` for the working folder, not `history.jsonl`.
9. On the owner's Mac, `sqlite3 -readonly` and a `file:...?mode=ro` URI both failed with SQLITE_CANTOPEN (14) on `conversation_summaries.db` over SSH. A copy of the file opened. Reuse the read-only pattern that bin/idb already uses for T3 Code's database, and test it on the owner's Mac.
10. Conversations whose workspace is under `~/.claude-scratch` (`<id>` and `<id>` on the owner's Mac, `<id>` on the owner's Linux host) are agent probe runs. Capture them like all others. Do not add a filter.

## Addendum 2 (2026-12-06, from the parent thread): feature inventory

The owner asked that capture include every Antigravity-specific feature, for example its own tools such as image generation. Put each item in the spec with one of three states: handled, stored raw only (shown as a generic part), or out of scope. Give the reason for each state.

Design rule: an unknown step `type`, an unknown line key, or an unknown tool name must not break the parser or drop data. Show it as a generic part, so that a new agy version stays visible.

A. Observed in sessions (have fixtures):

1. Step types: `USER_INPUT`, `PLANNER_RESPONSE`, `GENERIC`, `SYSTEM_MESSAGE`. Fields beyond the common ones: `GENERIC.error` (a failed tool, 1 case), `GENERIC.media`, `PLANNER_RESPONSE.thinking` (plain text, not encrypted).
2. Tools seen: `run_command` 34, `read_file` 17, `update_steps` 9 (live checklist, like a todo tool), `edit_file`, `search_web` (results with URL citations), `generate_image`, `invoke_subagent`, `send_message`, and MCP tools named `mcp_<server>_<tool>` (for example `mcp_gemini-api_gemini-api-docs_gemini_search_docs`). Split MCP names into server and tool for tool statistics, the way the app does for Claude MCP tools.
3. Images: `generate_image` (in the `image-generator` subagent) and `read_file` of an image put `media: [{mime_type, uri}]` on the result line. Files: `brain/<id>/<name>.jpg` and `.system_generated/logs/media/step_<n>_media_<k>.jpg`. Store them through the existing media pipeline.
4. Offloaded output: 49 files `.system_generated/steps/<n>/output.txt`, and `.system_generated/messages/*.json`. Background command logs: `.system_generated/tasks/task-<n>.log`. Decide if `GENERIC.content` is ever cut, and if so, read the full output from `steps/<n>/output.txt`.
5. T3 Code wraps the prompt in `<USER_REQUEST>`, `<t3_code_instructions>` and `<ADDITIONAL_METADATA>` blocks. Titles, search and the first-prompt rule must use the user's own text.

B. Billing route and metadata: 6. A T3 Code profile folder is `sha256(instance id)` in hex. Verified: `ac0a3dfd…` = `antigravity` (Google AI Pro plan), `db25e8aa…` = `antigravity_vertex_adc` (Vertex AI, API prices), `8e1d58c2…` = `antigravity_antigravitytokens` and `e3dd6b74…` = `antigravity_antigravity_keyed` (API keys, disabled). Map the folder to the instance ID, and read `providerInstances.<id>.config.authMethod` from `~/.t3/userdata/settings.json` (read only), so each session records its route. Cost reports need it: only API-key and Agent Platform sessions cost money per token. 7. The CLI root has no sign-in method in `~/.gemini/antigravity-cli/settings.json`. Keys seen: `gcp.project`, `gcp.location`, `model`, and on the owner's Mac `useG1Credits`. Record the route of a CLI session as unknown unless you find a reliable source. 8. `conversation_summaries.db` also has `tags`-like fields through the ConversationService: title, archived, pinned, starred, tags, `group_id`, `project_id`, `agent_name`, `battle_id`, `winning_conversation_id`, `source`, `app_data_dir`, `last_user_input_time`. `workspace_uris` is a list (a conversation can have more than one folder). `annotations/<id>.pbtxt` (text protobuf) holds the user-set title. A user title must win over the generated one. 9. Model names carry a level suffix: `gemini-4-hydrogen-high`, `gemini-4-hydrogen-tiered-high`. Keep the full name, and add the base model and the level for grouping, if the app groups models elsewhere.

C. In agy 1.5.25 but not yet in any session (from agy's own tool list and docs). Make the parser tolerant. Get a fixture with one short `agy -p` run on the owner's Linux host where that is cheap, or mark the item unverified: 10. `run_workflow`: Python scripts that run several agents (like Claude's Workflow tool). Check how the child conversations and any run journal are stored. 11. `swarm` (`/swarm`): a coordinator and workers. The coordinator writes `.system_generated/swarm/plan.json`. A board, a roster and a screenshot timeline exist. 12. `define_subagent` (custom subagent types), `manage_subagents`. Built-in subagent types: `self`, `research`, `image-generator`. 13. `schedule` and scheduled automations: a cron sidecar starts a new conversation on each run (`agentapi new-conversation`), or continues the last one. Record that a conversation came from a schedule, if the summaries row or another file shows it. 14. Battle mode: `battle_id`, `winning_conversation_id`, and the `battle_mode_infos` table. Two conversations answer one prompt and one wins. 15. `ask_question` (structured multiple-choice questions to the user) and `manage_task` (background tasks). 16. `.user_uploaded/` in each brain folder: files that the user attached. Store them like Claude Code image attachments. 17. `read_file` also reads PDF, audio and video. Expect other `mime_type` values in `media`. 18. agy hooks (`hooks.json`: `PreToolUse`, `PostToolUse`, `SessionStart`, `PreInvocation`, `PostInvocation`, `Stop`) give `transcriptPath`. A `Stop` hook could run `idb kick`, like the Claude Code hooks. Treat it as optional. The 60-second timer is enough. 19. Out of scope unless you find a reason: `--remote-agent` conversations (they run on Google's side), `implicit/*.pb`, `jetbox_summaries_proto.pb`, `presence/`, `persistent_terminals/`, the Antigravity 2.0 app root `~/.gemini/antigravity` (on the owner's Mac it holds only skills, no conversations).

## Addendum 3 (2026-12-06, from the parent thread): tools and MCP

1. MCP calls have two forms.
   - Direct: one tool per MCP tool, named `mcp_<server id>_<tool>`, for example `mcp_gemini-api_gemini-api-docs_gemini_search_docs`.
   - Generic: large servers (Linear on the owner's Mac) go through one tool, `call_mcp_tool`, plus `list_resources` and `read_resource`. The real server and tool are in the call arguments. No session has a `call_mcp_tool` call yet, so the argument format is not verified. Get a fixture with one read-only call, or mark it unverified. Without this, every Linear call counts as one tool named `call_mcp_tool`.
2. agy caches each MCP tool as `<root>/mcp/<server id>/<tool>.json` (keys `name`, `description`, `parameters`). Seen on the owner's Mac in `~/.gemini/antigravity-cli/mcp/`: `gemini-api_gemini-api-docs`, `google-cloud-developer_developer-knowledge`, `google-home-developer_HomeDevelopers`, `linear_linear`. A server ID has the form `<plugin>_<server>` and contains underscores, and tool names contain underscores too. So split `mcp_<server id>_<tool>` with the folder names of this cache, not with a plain split. Check the T3 Code profiles (`<profile>/antigravity-acp/mcp/`) as well.
3. Tool sets differ per agent type and per surface. `generate_image` exists only in the `image-generator` subagent, not in the main agent. The owner saw a shorter list in one place, probably T3 Code. Do not hard-code a tool list. Record the tools that were called.
4. agy configuration on the owner's Linux host is in `~/.gemini/config/`: `hooks.json` (it already has a hook named `herdr`), `mcp_config.json`, `config.json`, and `plugins/` (for example `typescript-intelligence` with its own `hooks.json`). If the spec adds an agy `Stop` hook that runs `idb kick`, it must merge one entry into the existing `hooks.json`, never replace the file, and `idb capture off` must remove only that entry.

## Addendum 4 (2026-12-06, from the parent thread): Antigravity mark

- Harness marks are in `app/src/shell/agents/AgentMarks.tsx`. Source: LobeHub Icons, `@lobehub/icons-static-svg` 1.107.0, MIT (github.com/lobehub/lobe-icons). Full color `icons/antigravity-color.svg` (local copy [removed: private]). One color `icons/antigravity.svg` (local copy [removed: private]). T3 Code colors the driver `#5b87bf`.

1. Add `AntigravityMark` with the full-color SVG, use it in `HarnessMark` for the Antigravity harness, with a TSDoc source and license line like the GitHub mark.
2. Make the mask and filter ids unique per instance (React `useId`).
3. Keep the one-color path as a fallback. Add `--brand-antigravity: #5b87bf` next to `--brand-claude` and `--brand-openai`.
4. Harness label "Antigravity".
5. The public port needs the same mark (report section 6).

## Addendum 5 (2026-12-06, from the parent thread): Google account per session

- The same T3 Code instance can use different Google accounts on different machines (2026-12-06: `antigravity` used one account on the owner's Linux host and another on the owner's Mac, with different plans and model lists). The instance ID alone does not identify the plan.
- Where the account shows: each agy start writes `<profile>/antigravity-acp/log/acp-server-<date>_<time>-<pid>.log` with a line `server_oauth.go:221] applyAuthResult: email=<account>, authMethod=<consumer|...>, quotaProject=<project>`. On Linux the T3 profile also has `antigravity-acp/antigravity-oauth-token`, which contains the email. On macOS that file does not exist, so the log is the only file source there.
- If it is cheap, record the account and `authMethod` per session from the log whose time range covers the session. If not, list it as a follow-up in the spec. Never read or send the token itself.
- On macOS, use `/bin/ls`, not `ls` (the owner's shell maps `ls` to `eza`).
