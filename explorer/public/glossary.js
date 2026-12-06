/**
 * The glossary and its "?" toggletips. Every toggletip on every page comes from {@link GLOSSARY} through {@link tip}.
 * - Markup (interest-triggered-tooltips guide, "Toggletips"): a `<button>` with `interestfor` and
 *   `popovertarget` + `popovertargetaction="show"`, then directly a `<div popover="hint">`.
 * - {@link wireToggletips} is the guide's wiring script. app.js runs it after each render; it never overrides author ARIA.
 * <agent>To explain a new term, add one entry here and call `tip('key')` next to its label. Ids are unique per instance.</agent>
 */
const GLOSSARY = {
  input_tokens: [
    'Input (uncached)',
    'Tokens the model read new in a request, not from the prompt cache. For Codex: input minus cached input.',
  ],
  cache_write_tokens: [
    'Cache writes',
    'Tokens added to the prompt cache in a request, so later requests can re-read them cheaply.',
  ],
  cache_read_tokens: [
    'Cache reads',
    'Context re-read from the prompt cache. Each request re-reads the whole conversation so far, so this grows with session length. It costs about a tenth of new input per token.',
  ],
  output_tokens: ['Output', 'Tokens the model wrote: replies, thinking and tool calls.'],
  input_side: [
    'Input tokens',
    'Everything the model read in its requests. Cache reads are cached: the earlier context, read again from the prompt cache at about a tenth of the price. Input (uncached) and cache writes are uncached: new context at full price. Cache writes are also saved to the cache for the next request, at a higher price.',
  ],
  cache_hit_rate: [
    'Cached input %',
    'The share of input tokens read from the prompt cache: cache reads ÷ (input (uncached) + cache writes + cache reads). A drop means more of the context was sent again at full price. Common causes: a pause longer than the cache lifetime, a model switch, or a change near the start of the context, such as the system prompt, the tools or CLAUDE.md.',
  ],
  fresh_tokens: ['Fresh tokens', 'Input (uncached) + cache writes + output. The new work in a request.'],
  requests: ['Requests', 'Model calls. One prompt usually makes many requests: one for each round of tool calls.'],
  avg_context_tokens: [
    'Avg context per request',
    'Average of input + cache reads + cache writes per request: how much conversation the model held each time.',
  ],
  session: [
    'Session',
    'One Claude Code, Codex, Antigravity or Pi conversation (one transcript). A session tree also contains its subagents.',
  ],
  subagents: [
    'Subagent',
    "A separate agent started by a tool call (Claude's Agent or Task tool, Codex's spawn_agent). It has its own context; its tokens count toward its parent's session tree.",
  ],
  origin: [
    'Origin',
    'Interactive means you started it (terminal, T3 Code, desktop or phone app). Automated means a program did (Agent SDK, claude -p, codex exec), for example the security-guidance plugin, which reviews each commit.',
  ],
  tool_calls: [
    'Tool calls and tool errors',
    'Calls the model made to tools. Claude marks a result as an error when the tool failed, for example a nonzero exit code. Codex results have no error flag, so Codex errors come from shell exit codes where known.',
  ],
  program: [
    'Shell program',
    'The main program of a shell command, with the subcommand for tools such as git and pnpm (git status, pnpm test). Wrappers such as sudo, env and timeout are skipped.',
  ],
  exit_code: ['Exit code', '0 means the command succeeded. Empty means unknown.'],
  encrypted: ['Encrypted thinking', 'Reasoning the provider returned only in encrypted form. Only its size is stored.'],
  project: [
    'Project',
    'The repository name, or the folder name under projects/ or a worktree folder when the folder no longer exists.',
  ],
  worktree: ['Worktree', 'The git worktree folder name, for example a T3 Code or Claude Code worktree.'],
  ticket: [
    'Ticket',
    'A Linear-style ID (ENG-1234) from the branch or worktree name. Ticket mentions come from your prompts and are less precise.',
  ],
  pr: [
    'PR',
    "A GitHub pull request linked anywhere in the session (owner/repo#123). Research sessions also link other people's PRs.",
  ],
  compaction: [
    'Compaction',
    'Claude Code summarized the conversation to free context. It shows as a sharp drop in context size.',
  ],
  p90: ['p90', '90% of the values are at or below this number.'],
  host: ['Host', 'The machine, by its tailnet name.'],
  client: ['Client', 'The app that ran the session (cli, t3-code, claude-desktop, sdk-py, codex-tui, …).'],
}
GLOSSARY.tool_errors = GLOSSARY.tool_calls
GLOSSARY.p90_ms = GLOSSARY.p90

import { setTileTip } from './core.js'

export const hasTip = (key) => Object.hasOwn(GLOSSARY, key)
let count = 0

/**
 * A "?" toggletip for a glossary key, or null when the key has no entry.
 * Returns `[button, hint]`; put both right after the label, in this order.
 */
export function tip(key) {
  const entry = GLOSSARY[key]
  if (!entry) return null
  const id = `tip-${key}-${++count}`
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'tip-btn'
  button.setAttribute('interestfor', id)
  button.setAttribute('popovertarget', id)
  button.setAttribute('popovertargetaction', 'show')
  button.setAttribute('aria-label', `More about ${entry[0].toLowerCase()}`)
  button.textContent = '?'
  const hint = document.createElement('div')
  hint.id = id
  hint.className = 'hint tip-hint'
  hint.setAttribute('popover', 'hint')
  const inner = document.createElement('div')
  inner.className = 'hint-content'
  const strong = document.createElement('strong')
  strong.textContent = `${entry[0]}: `
  inner.append(strong, entry[1])
  hint.append(inner)
  return [button, hint]
}

/** Toggletip triggers whose `aria-expanded` this script owns (the guide's step 3). */
const owned = new WeakSet()
const nameOf = (el) => {
  const ids = el.getAttribute('aria-labelledby')
  if (ids)
    return ids
      .split(/\s+/)
      .map((i) => document.getElementById(i)?.textContent ?? '')
      .join(' ')
  return el.getAttribute('aria-label') ?? el.textContent ?? el.getAttribute('title') ?? ''
}
const norm = (s) => s.replace(/\s+/g, ' ').trim()

/**
 * The guide's wiring script for every `[interestfor]` trigger under `root` whose target is a `popover="hint"`.
 * Runs in every browser, before any interaction, and again for content added later.
 */
export function wireToggletips(root = document) {
  for (const trigger of root.querySelectorAll('[interestfor]')) {
    const hintEl = document.getElementById(trigger.getAttribute('interestfor'))
    if (!hintEl || hintEl.getAttribute('popover') !== 'hint') continue
    const name = norm(nameOf(trigger))
    if (norm(hintEl.textContent) === name) continue
    if (!hintEl.hasAttribute('role')) hintEl.setAttribute('role', 'tooltip')
    const opens =
      trigger.getAttribute('popovertarget') === hintEl.id || trigger.getAttribute('commandfor') === hintEl.id
    if (!name) {
      if (!trigger.hasAttribute('aria-labelledby')) trigger.setAttribute('aria-labelledby', hintEl.id)
    } else if (opens) {
      if (!trigger.hasAttribute('aria-expanded')) {
        trigger.setAttribute('aria-expanded', String(hintEl.matches(':popover-open')))
        owned.add(trigger)
      }
    } else if (!trigger.hasAttribute('aria-describedby')) {
      trigger.setAttribute('aria-describedby', hintEl.id)
    }
  }
}

/** Keeps `aria-expanded` of owned triggers in sync with their hint (`toggle` does not bubble: capture). */
document.addEventListener(
  'toggle',
  (event) => {
    const target = event.target
    if (!(target instanceof HTMLElement) || !target.id) return
    for (const trigger of document.querySelectorAll(`[interestfor="${CSS.escape(target.id)}"]`)) {
      if (owned.has(trigger)) trigger.setAttribute('aria-expanded', String(event.newState === 'open'))
    }
  },
  true,
)

/**
 * Where `popover="hint"` is not supported, the browser treats it as `manual`, which a click-opened toggletip never closes.
 * Switch such a toggletip to `auto` in `beforetoggle` (the browser reads the type after that event).
 */
const probe = document.createElement('div')
probe.popover = 'hint'
if (probe.popover !== 'hint') {
  document.addEventListener(
    'beforetoggle',
    ({ target, newState }) => {
      const toggletip =
        target.getAttribute?.('popover') === 'hint' &&
        document.querySelector(`[popovertarget="${CSS.escape(target.id)}"]`)
      if (newState === 'open' && toggletip) target.popover = 'auto'
    },
    true,
  )
}

setTileTip((key) => [' ', ...(tip(key) ?? [])])

/** A label text followed by its toggletip, for headings, table headers and field labels. */
export function withTip(text, key) {
  const t = tip(key)
  return t ? [text, ' ', ...t] : [text]
}
