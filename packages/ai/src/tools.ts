import type { Assessment, ParsedRule } from '@astra/core'
import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import { WorkspaceError, type Workspace } from './workspace'

export const MAX_READ_LINES = 400
export const MAX_MATCHES = 200
const MAX_LISTED = 2000
const SEARCH_BUDGET_MS = 2000
const MAX_LINE_CHARS = 300

const citation = z.object({
  path: z.string().min(1),
  start_line: z.number().int().min(1),
  end_line: z.number().int().min(1),
  quote: z.string().min(1).max(2000),
})
const assessmentShape = z.object({
  group_id: z.string().min(1),
  status: z.enum(['open', 'not_a_finding', 'not_applicable', 'undetermined']),
  confidence: z.enum(['high', 'medium', 'low']),
  rationale: z.string().min(1).max(4000),
  finding_details: z.string().max(8000).default(''),
  citations: z.array(citation).max(20).default([]),
})
/** What `record_assessment` accepts. An Open answer must say what is wrong, because that text goes into the checklist. */
export const assessmentSchema = assessmentShape
  .refine((a) => a.status !== 'open' || a.finding_details.trim().length > 0, { path: ['finding_details'], message: 'An open finding needs finding_details: what is wrong and where.' })
  .refine((a) => a.citations.every((c) => c.end_line >= c.start_line), { path: ['citations'], message: 'A citation must end on or after the line it starts on.' })

export interface RepoToolsContext {
  workspace: Workspace
  rules: Map<string, ParsedRule>
  profile: string
  onAssessment: (a: Assessment) => void
  /** Fix drafting only: adds write_file and delete_file, which edit the workspace overlay and nothing else. */
  allowWrite?: boolean
}

const fail = (e: unknown) => ({ error: e instanceof WorkspaceError ? e.code : 'failed', message: e instanceof Error ? e.message : String(e) })

/**
 * The tools a model gets for one repository snapshot. They list, read and search files, look up
 * rule text and the system profile, and record an assessment. Nothing runs code or reaches the network.
 */
export function buildRepoTools(ctx: RepoToolsContext): ToolSet {
  const { workspace } = ctx
  const tools: ToolSet = {
    list_files: tool({
      description: 'List files in the repository, one per line as "<size in bytes> <path>". Use a glob such as src/**/*.ts to narrow the list.',
      inputSchema: z.object({ glob: z.string().optional(), limit: z.number().int().min(1).max(MAX_LISTED).optional() }),
      execute: async ({ glob, limit }) => {
        const all = workspace.list(glob)
        const cap = limit ?? MAX_LISTED
        return { files: all.slice(0, cap).map((f) => `${f.size} ${f.path}${f.readable ? '' : ' (not readable)'}`), total: all.length, truncated: all.length > cap }
      },
    }),

    read_file: tool({
      description: `Read a file with line numbers, at most ${MAX_READ_LINES} lines per call. Give start_line and end_line to read part of a long file.`,
      inputSchema: z.object({ path: z.string(), start_line: z.number().int().min(1).optional(), end_line: z.number().int().min(1).optional() }),
      execute: async ({ path, start_line, end_line }) => {
        try {
          const lines = workspace.read(path).replace(/\r\n/g, '\n').split('\n')
          const from = Math.min(start_line ?? 1, Math.max(lines.length, 1))
          const to = Math.min(lines.length, end_line ?? lines.length, from + MAX_READ_LINES - 1)
          return { path, start_line: from, end_line: to, total_lines: lines.length, truncated: to < Math.min(lines.length, end_line ?? lines.length), content: lines.slice(from - 1, to).map((l, i) => `${from + i}: ${l}`).join('\n') }
        } catch (e) {
          return fail(e)
        }
      },
    }),

    search_code: tool({
      description: `Search readable files with a case-insensitive regular expression. Returns one "<path>:<line number>: <line>" per match, at most ${MAX_MATCHES}.`,
      inputSchema: z.object({ pattern: z.string().min(1).max(500), glob: z.string().optional(), limit: z.number().int().min(1).max(MAX_MATCHES).optional() }),
      execute: async ({ pattern, glob, limit }) => {
        let re: RegExp
        try {
          re = new RegExp(pattern, 'i')
        } catch (e) {
          return { error: 'invalid_pattern', message: (e as Error).message }
        }
        const cap = limit ?? MAX_MATCHES
        const started = Date.now()
        // Results stay in the conversation and are sent again with every later step, so each is one short line.
        const matches: string[] = []
        let truncated = false
        let timedOut = false
        search: for (const file of workspace.list(glob)) {
          if (!file.readable) continue
          if (Date.now() - started > SEARCH_BUDGET_MS) {
            timedOut = true
            break
          }
          const lines = workspace.read(file.path).split('\n')
          for (let i = 0; i < lines.length; i++) {
            // Very long lines (minified files) are cut before matching so one line cannot use the whole budget.
            if (!re.test(lines[i]!.slice(0, 5000))) continue
            if (matches.length >= cap) {
              truncated = true
              break search
            }
            matches.push(`${file.path}:${i + 1}: ${lines[i]!.trim().slice(0, MAX_LINE_CHARS)}`)
          }
        }
        return { matches, truncated, ...(timedOut ? { timed_out: true, message: 'The search stopped at its time limit. Narrow it with a glob.' } : {}) }
      },
    }),

    get_rule: tool({
      description: 'The full text of a STIG rule: title, discussion, check and fix.',
      inputSchema: z.object({ group_id: z.string() }),
      execute: async ({ group_id }) => {
        const r = ctx.rules.get(group_id)
        if (!r) return { error: 'unknown_rule', message: `${group_id} is not in this checklist.` }
        return { group_id: r.groupId, stig_id: r.stigId, severity: r.severity, title: r.title, discussion: r.discussion, check: r.checkText, fix: r.fixText }
      },
    }),

    get_profile: tool({
      description: 'The system profile: what this application is, its languages, frameworks and what is out of its scope.',
      inputSchema: z.object({}),
      execute: async () => ({ profile: ctx.profile || 'No system profile has been written for this repository yet.' }),
    }),

    record_assessment: tool({
      description: 'Record the assessment of one rule, after looking for its evidence. Use undetermined only when a repository cannot answer the rule. Cite the exact lines that support the answer.',
      inputSchema: assessmentShape,
      execute: async (input) => {
        const parsed = assessmentSchema.safeParse(input)
        if (!parsed.success) return { error: 'invalid', issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) }
        const a = parsed.data
        if (!ctx.rules.has(a.group_id)) return { error: 'unknown_rule', message: `${a.group_id} is not in this checklist.` }
        ctx.onAssessment({
          groupId: a.group_id, status: a.status, confidence: a.confidence, rationale: a.rationale, findingDetails: a.finding_details,
          citations: a.citations.map((c) => ({ path: c.path, startLine: c.start_line, endLine: c.end_line, quote: c.quote })),
        })
        return { accepted: true }
      },
    }),
  }

  if (ctx.allowWrite) {
    tools.write_file = tool({
      description: 'Propose the full new content of a file. The change is held for review; nothing is written to the repository.',
      inputSchema: z.object({ path: z.string(), content: z.string().max(400_000) }),
      execute: async ({ path, content }) => {
        try {
          workspace.write(path, content)
          return { written: path }
        } catch (e) {
          return fail(e)
        }
      },
    })
    tools.delete_file = tool({
      description: 'Propose deleting a file. The change is held for review.',
      inputSchema: z.object({ path: z.string() }),
      execute: async ({ path }) => {
        try {
          workspace.remove(path)
          return { deleted: path }
        } catch (e) {
          return fail(e)
        }
      },
    })
  }
  return tools
}
