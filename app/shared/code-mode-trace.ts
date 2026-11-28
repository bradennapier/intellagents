/** @packageDocumentation Results of database reads that ran inside one Code Mode program. */
import { z } from 'zod'
import { queryInputSchema } from './ask-tools'
import { runQueryOutputSchema, ToolName } from './contract'

export const describeDataInputSchema = z.object({
  database: z.string().min(1).max(255).optional(),
  table: z.string().min(1).max(255).optional(),
})
export const describeDataOutputSchema = z.object({
  columns: z.array(
    z.object({
      database: z.string(),
      table: z.string(),
      name: z.string(),
      type: z.string(),
      comment: z.string().optional(),
    }),
  ),
  notes: z.string().optional(),
})
export type DescribeDataOutput = z.infer<typeof describeDataOutputSchema>

const outcome = {
  status: z.enum(['success', 'error']),
  elapsedMs: z.number().nonnegative(),
  error: z.string().optional(),
  truncated: z.boolean().optional(),
}
const readTraceEntry = z.discriminatedUnion('name', [
  z.object({
    name: z.literal(ToolName.RunQuery),
    input: queryInputSchema,
    output: runQueryOutputSchema.optional(),
    ...outcome,
  }),
  z.object({
    name: z.literal(ToolName.DescribeData),
    input: describeDataInputSchema,
    output: describeDataOutputSchema.optional(),
    ...outcome,
  }),
])
export type CodeModeTraceEntry = z.infer<typeof readTraceEntry>
export const codeModeTraceSchema = z.array(readTraceEntry).max(8)
