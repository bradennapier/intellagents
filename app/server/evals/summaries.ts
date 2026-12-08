/**
 * The live summaries eval (spec ai-feature-followups M4, Evals). `pnpm -C app eval:summaries` runs it through `launch.mjs --summaries`.
 * - It calls the model provider directly with the prompts, the schemas and the redaction of the server. It reads and writes no install.
 * - Run it with the model of the AI feature "Session titles and summaries".
 * - An error prints only the usage text: a transport error can hold the key or the address.
 * @packageDocumentation
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { chat } from '@tanstack/ai'
import {
  cleanMarkdown,
  PROJECT_SUMMARY_SYSTEM_PROMPT,
  projectSummaryContent,
  projectSummaryOutputSchema,
  SESSION_SUMMARY_SYSTEM_PROMPT,
  sessionInputContent,
  sessionSummaryOutputSchema,
  SummaryChars,
} from '../../shared/ai-summaries'
import { createTextAdapter } from '../../shared/model-adapter'
import { redactText, redactValue } from '../../shared/redact'
import { type SummaryEvalCase, summaryEvalCases, summaryFailures, SummaryKind } from './summary-checks'

const usage =
  'Usage: EVAL_ASK_BASE_URL=<model API address> pnpm -C app eval:summaries --model <id> --provider anthropic|openai [case], or --list.'

/** The system prompt, the user message, the schema and the character limit of one case, as the server sends them. */
function request(testCase: SummaryEvalCase) {
  if (testCase.kind === SummaryKind.Session)
    return {
      system: SESSION_SUMMARY_SYSTEM_PROMPT,
      content: sessionInputContent({
        prompts: testCase.input.prompts.map(redactText),
        lastAnswer: redactText(testCase.input.lastAnswer),
      }),
      schema: sessionSummaryOutputSchema,
      chars: SummaryChars.Session,
    }
  return {
    system: PROJECT_SUMMARY_SYSTEM_PROMPT,
    content: projectSummaryContent(redactValue(testCase.facts)),
    schema: projectSummaryOutputSchema,
    chars: SummaryChars.Project,
  }
}

async function main() {
  const args = process.argv.slice(2).filter((arg) => arg !== '--summaries')
  const all = summaryEvalCases()
  if (args.includes('--list')) {
    console.log(all.map((testCase) => testCase.name).join('\n'))
    return
  }
  let model = ''
  let provider = 'anthropic'
  let only = ''
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (arg === '--model') model = args[++i] ?? ''
    else if (arg === '--provider') provider = args[++i] ?? ''
    else only = arg
  }
  const baseURL = process.env.EVAL_ASK_BASE_URL?.replace(/\/+$/, '').replace(/\/v1$/, '') ?? ''
  const cases = all.filter((testCase) => !only || testCase.name === only)
  if (!model || !baseURL || !['anthropic', 'openai'].includes(provider) || !cases.length) throw new Error(usage)
  /** The key file of `./intellagents ask`, from the repository root (`pnpm -C app` runs in `app/`). */
  const keyFile =
    process.env.EVAL_ASK_KEY_FILE || fileURLToPath(new URL('../../../.secrets/ask-api-key', import.meta.url))
  const adapter = createTextAdapter({ id: model, provider }, { apiKey: readFileSync(keyFile, 'utf8').trim(), baseURL })
  let failed = 0
  for (const testCase of cases) {
    const { system, content, schema, chars } = request(testCase)
    let failures: string[]
    try {
      const output = await chat({
        adapter,
        threadId: `summary-eval-${testCase.name}`,
        systemPrompts: [system],
        messages: [{ role: 'user', content }],
        outputSchema: schema,
        promptCache: 'none',
        debug: false,
      })
      failures = summaryFailures(cleanMarkdown(output.summary, chars), testCase.kind, testCase.absent)
    } catch {
      failures = ['the model call failed']
    }
    failed += failures.length ? 1 : 0
    console.log(
      `${failures.length ? 'FAIL' : 'PASS'} ${testCase.name}${failures.length ? `: ${failures.join('; ')}` : ''}`,
    )
  }
  process.exitCode = failed ? 1 : 0
}

await main().catch((error: unknown) => {
  console.error(error instanceof Error && error.message === usage ? usage : `FAIL: The eval could not start. ${usage}`)
  process.exitCode = 1
})
