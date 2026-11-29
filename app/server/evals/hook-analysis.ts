/**
 * The live hook analysis eval (spec hook-inventory). `pnpm -C app eval:hooks` runs it through `launch.mjs --hooks`.
 * - It calls the model provider directly with the same request and adapter as the server, not a deployed explorer:
 *   the analyze route takes stored hook versions only, and the eval uses invented hooks.
 * - Imports `shared/` and packages only, so the launcher can load it.
 * - An error prints only the usage text: a transport error can hold the key or the address.
 * @packageDocumentation
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { chat } from '@tanstack/ai'
import { finishAnalysis, hookAnalysisOutputSchema, hookAnalysisRequest } from '../../shared/hook-analysis'
import { createTextAdapter } from '../../shared/model-adapter'
import { checkHookCase, hookEvalCases } from './hook-analysis-checks'

const usage =
  'Usage: EVAL_ASK_BASE_URL=<model API address> pnpm -C app eval:hooks --model <id> --provider anthropic|openai [case], or --list.'

async function main() {
  const args = process.argv.slice(2).filter((arg) => arg !== '--hooks')
  if (args.includes('--list')) {
    console.log(hookEvalCases.map((testCase) => testCase.name).join('\n'))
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
  const cases = hookEvalCases.filter((testCase) => !only || testCase.name === only)
  if (!model || !baseURL || !['anthropic', 'openai'].includes(provider) || !cases.length) throw new Error(usage)
  /** The key file of `./intellagents ask`, from the repository root (`pnpm -C app` runs in `app/`). */
  const keyFile =
    process.env.EVAL_ASK_KEY_FILE || fileURLToPath(new URL('../../../.secrets/ask-api-key', import.meta.url))
  const adapter = createTextAdapter({ id: model, provider }, { apiKey: readFileSync(keyFile, 'utf8').trim(), baseURL })
  let failed = 0
  for (const testCase of cases) {
    const request = hookAnalysisRequest(testCase.facts)
    let failures: string[]
    try {
      const output = await chat({
        adapter,
        threadId: `hook-eval-${testCase.name}`,
        systemPrompts: request.systemPrompts,
        messages: request.messages,
        outputSchema: hookAnalysisOutputSchema,
        promptCache: 'none',
        debug: false,
      })
      failures = checkHookCase(testCase, finishAnalysis(testCase.facts, output))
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
