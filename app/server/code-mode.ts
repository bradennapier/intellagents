/** @packageDocumentation Run short analytics programs in a QuickJS WebAssembly isolate. */
import { codeModeTraceSchema, type CodeModeTraceEntry } from '../shared/code-mode-trace'
import { recordReadOutput, startReadTrace } from './code-mode-trace'
import type { ToolExecutionContext } from '@tanstack/ai'
import { fileURLToPath } from 'node:url'
import {
  createCodeModeTool,
  generateTypeStubs,
  stripTypeScript,
  toolsToBindings,
  type CodeModeTool,
  type ExecuteTypescriptInput,
} from '@tanstack/ai-code-mode'
import { createQuickJSIsolateDriver } from '@tanstack/ai-isolate-quickjs'

const codeLimits = {
  sourceChars: 16_384,
  resultChars: 32_768,
  toolResultChars: 262_144,
  toolCalls: 8,
  logLines: 8,
  logChars: 256,
  timeoutMs: 3_000,
  memoryMb: 16,
} as const

const driver = createQuickJSIsolateDriver(
  import.meta.env.PROD ? { wasmLocation: fileURLToPath(new URL('./quickjs.wasm', import.meta.url)) } : {},
)

export function createAnalyticsCodeMode(tools: CodeModeTool[]) {
  const traces = new WeakMap<AbortSignal, CodeModeTraceEntry[]>()
  const codeTool = createCodeModeTool({
    tools,
    driver,
    timeout: codeLimits.timeoutMs,
    memoryLimit: codeLimits.memoryMb,
    debug: false,
    aroundCalls: (context, signal) => {
      const trace = context?.abortSignal && traces.get(context.abortSignal)
      let remaining = codeLimits.toolCalls
      return async (call, run) => {
        signal.throwIfAborted()
        if (remaining-- <= 0) throw new Error('Each program can make up to eight tool calls.')
        if (JSON.stringify(call.args).length > codeLimits.sourceChars)
          throw new Error('The tool arguments are too large.')
        const entry = startReadTrace(call)
        if (entry) trace?.push(entry)
        const start = performance.now()
        try {
          const result = await run()
          if (entry) recordReadOutput(entry, result)
          if (JSON.stringify(result).length > codeLimits.toolResultChars)
            throw new Error('The tool returned too much data. Request fewer rows or columns.')
          if (entry) {
            entry.status = 'success'
            delete entry.error
          }
          return result
        } catch (error) {
          if (entry) entry.error = (error instanceof Error ? error.message : 'The tool call failed.').slice(0, 2000)
          throw error
        } finally {
          if (entry) entry.elapsedMs = Math.round(performance.now() - start)
        }
      }
    },
    async transpile(source) {
      if (source.length > codeLimits.sourceChars)
        throw new Error('The program is too long. Use up to 16,384 characters.')
      const code = await stripTypeScript(source)
      // Limit each console call before QuickJS sends text to the host log buffer.
      return `
        (() => {
          let remaining = ${codeLimits.logLines};
          const slice = Function.call.bind(String.prototype.slice);
          const stringify = String;
          const limited = (write) => (message) => {
            if (remaining-- > 0) write(slice(stringify(message), 0, ${codeLimits.logChars}));
          };
          Object.defineProperty(globalThis, 'console', { value: Object.freeze({
            log: limited(console.log), info: limited(console.info),
            warn: limited(console.warn), error: limited(console.error)
          }), writable: false, configurable: false });
        })();
        const encode = JSON.stringify;
        const decode = JSON.parse;
        const result = encode(await (async () => {\n${code}\n})());
        if (result === undefined) return null;
        if (result.length > ${codeLimits.resultChars}) throw new Error('Return a smaller result. Use up to 32,768 characters.');
        return decode(result);
      `
    },
  })
  const run = codeTool.execute
  if (!run) throw new Error('The Code Mode tool has no server implementation.')
  const execute = async (input: ExecuteTypescriptInput, context?: ToolExecutionContext) => {
    const finish = new AbortController()
    const signals = [finish.signal, AbortSignal.timeout(codeLimits.timeoutMs)]
    if (context?.abortSignal) signals.push(context.abortSignal)
    const signal = AbortSignal.any(signals)
    const trace: CodeModeTraceEntry[] = []
    traces.set(signal, trace)
    let events = 0
    try {
      const output = await run(input, {
        ...context,
        context: context?.context,
        abortSignal: signal,
        emitCustomEvent(name, data, options) {
          if (++events > 32) return
          // The program returns its answer once. Nested calls report only their name.
          if (name.startsWith('code_mode:external_')) {
            context?.emitCustomEvent?.(name, { function: data.function }, options)
          } else if (name === 'code_mode:console') {
            context?.emitCustomEvent?.(name, data, options)
          } else if (name === 'code_mode:execution_started' || name === 'code_mode:execution_finished') {
            context?.emitCustomEvent?.(
              name,
              { timestamp: data.timestamp, phase: data.phase, success: data.success, durationMs: data.durationMs },
              options,
            )
          }
        },
      })
      if (JSON.stringify(output).length > codeLimits.resultChars + codeLimits.logLines * codeLimits.logChars + 1024) {
        return {
          success: false,
          trace: structuredClone(trace),
          error: { message: 'The output is too large. Return a smaller result.' },
        }
      }
      return trace.length ? { ...output, trace: structuredClone(trace) } : output
    } finally {
      traces.delete(signal)
      finish.abort()
    }
  }
  const types = generateTypeStubs(toolsToBindings(tools, 'external_'))
  const systemPrompt = `Code Mode is active. For every database read, write a TypeScript program and call execute_typescript.
Read the live schema supplied with the question. For details, await external_describe_data({ database, table }).
Use the external_ functions inside the program whenever the instructions name a read tool, including list_tags or link_to.
For a table or chart, return the complete query result, including the SQL and chart. Limit the rows or aggregate in SQL to fit the result.
A simple program follows.
\`\`\`typescript
return await external_run_query({ sql: 'SELECT 1 AS value', title: 'One' })
\`\`\`
Each program can make eight tool calls in three seconds and return up to 32,768 characters.
Use the available write tools directly for database changes.

${types}`
  const outputSchema = codeTool.outputSchema?.extend({ trace: codeModeTraceSchema.optional() })
  return { tools: [{ ...codeTool, outputSchema, execute }], systemPrompt }
}
