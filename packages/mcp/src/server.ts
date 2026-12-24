import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { AstraApiError, type Query } from './client'

/** The part of the client the tools use, so a test can stand in for ASTRA. */
export interface Api {
  get<T>(path: string, query?: Query): Promise<T>
  post<T>(path: string, body: unknown): Promise<T>
}

/**
 * The seven tools of the design (section 12.2). There is no tool that sets or accepts a status:
 * an outside agent has the authority of a scan, which is to propose.
 */
export const TOOL_NAMES = ['list_benchmarks', 'search_rules', 'get_rule', 'get_checklist_summary', 'list_items', 'get_item', 'propose_status'] as const

const CATEGORY = { 'CAT I': 'high', 'CAT II': 'medium', 'CAT III': 'low' } as const
const Category = z.enum(['CAT I', 'CAT II', 'CAT III'])
const GroupId = z.string().regex(/^V-\d+$/).describe('The rule\'s group ID, such as V-222576.')
const Repository = z.string().min(1).describe('The repository as ASTRA knows it: its full path, such as group/project, or its ID.')
const VersionId = z.string().optional().describe('A release ID from list_benchmarks. Left out, the newest ASD release is used.')

interface Repo { id: string; fullPath: string }
interface Checklist { id: string; state: string; version: number; release: number }
type Result = { content: { type: 'text'; text: string }[]; isError?: boolean }

const ok = (value: unknown): Result => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] })
const fail = (text: string): Result => ({ content: [{ type: 'text', text }], isError: true })

/** A refusal in words an agent can act on, with the reason for each citation when ASTRA gave them. */
function explain(e: unknown): Result {
  if (!(e instanceof AstraApiError)) return fail(e instanceof Error ? e.message : 'The request failed.')
  const data = e.data as { citations?: { path: string; startLine: number; reason: string }[]; issues?: { path: string; message: string }[] } | undefined
  const lines = [e.message]
  for (const c of data?.citations ?? []) lines.push(`${c.path} line ${c.startLine}: ${c.reason}`)
  for (const i of data?.issues ?? []) lines.push(`${i.path}: ${i.message}`)
  if (e.status === 403) lines.push('The token\'s owner does not have the role this needs. Proposing needs the reviewer role in the repository\'s team.')
  return fail(lines.join('\n'))
}

async function repository(api: Api, wanted: string): Promise<Repo> {
  const all = await api.get<Repo[]>('/api/repositories')
  const found = all.find((r) => r.id === wanted) ?? all.find((r) => r.fullPath.toLowerCase() === wanted.toLowerCase())
  if (found) return found
  const seen = all.map((r) => r.fullPath).slice(0, 30)
  throw new AstraApiError(404, `No repository "${wanted}" is visible to this token. ${seen.length ? `It can see: ${seen.join(', ')}.` : 'It can see no repositories.'}`)
}

async function activeChecklist(api: Api, wanted: string): Promise<{ repo: Repo; checklist: Checklist }> {
  const repo = await repository(api, wanted)
  const lists = await api.get<Checklist[]>('/api/checklists', { repositoryId: repo.id })
  const checklist = lists.find((c) => c.state === 'active')
  if (!checklist) throw new AstraApiError(404, `${repo.fullPath} has no checklist yet. Someone has to start one in ASTRA first.`)
  return { repo, checklist }
}

export function createServer(api: Api): McpServer {
  const server = new McpServer({ name: 'astra', version: '0.1.0' }, {
    instructions: 'ASTRA tracks how a repository stands against the DISA Application Security and Development STIG. Read rules and the checklist with these tools. propose_status only proposes: ASTRA checks every citation against the code and a human reviewer accepts or rejects the proposal.',
  })
  const tool = <S extends z.ZodRawShape>(name: (typeof TOOL_NAMES)[number], description: string, inputSchema: S, run: (args: z.infer<z.ZodObject<S>>) => Promise<unknown>) => {
    server.registerTool(name, { description, inputSchema, annotations: { readOnlyHint: name !== 'propose_status', destructiveHint: false, openWorldHint: false } }, (async (args: z.infer<z.ZodObject<S>>) => {
      try { return ok(await run(args)) } catch (e) { return explain(e) }
    }) as never)
  }

  tool('list_benchmarks', 'Lists the STIG benchmarks and releases in ASTRA\'s library, newest first.', {}, async () => {
    const { versions } = await api.get<{ versions: unknown[] }>('/api/library')
    return versions
  })

  tool('search_rules', 'Finds STIG rules by words from their text, by ID (V-, SV- or APSC-DV-), CCI, category or skill family. Returns IDs and titles; use get_rule for the full text.', {
    query: z.string().max(200).optional().describe('Words that must all appear in the rule, or a rule ID.'),
    category: Category.optional().describe('CAT I is the most serious.'),
    cci: z.string().regex(/^CCI-\d{6}$/).optional(),
    family: z.string().optional().describe('A skill family such as asd-session-management.'),
    versionId: VersionId,
  }, (a) => api.get('/api/library/rules', { q: a.query, severity: a.category ? CATEGORY[a.category] : undefined, cci: a.cci, family: a.family, versionId: a.versionId }))

  tool('get_rule', 'Returns one rule in full: discussion, check text, fix text, CCIs, and how ASTRA\'s rule pack checks it (skill family, methods, and whether code alone can answer it).', {
    groupId: GroupId, versionId: VersionId,
  }, (a) => api.get(`/api/library/rules/${a.groupId}`, { versionId: a.versionId }))

  tool('get_checklist_summary', 'Returns the counts by status and category for a repository\'s active checklist.', { repository: Repository }, async (a) => {
    const { repo, checklist } = await activeChecklist(api, a.repository)
    const summary = await api.get<Record<string, unknown>>(`/api/checklists/${checklist.id}/summary`)
    return { repository: repo.fullPath, benchmark: `V${checklist.version}R${checklist.release}`, ...summary }
  })

  tool('list_items', 'Lists the items of a repository\'s active checklist, optionally only some statuses or categories, or only those with a proposal waiting for a reviewer.', {
    repository: Repository,
    status: z.array(z.enum(['not_reviewed', 'open', 'not_a_finding', 'not_applicable'])).optional(),
    category: z.array(Category).optional(),
    pendingProposal: z.boolean().optional().describe('Only items a scan or an agent has left for a person to decide.'),
  }, async (a) => {
    const { checklist } = await activeChecklist(api, a.repository)
    return api.get(`/api/checklists/${checklist.id}/items`, { status: a.status?.join(','), severity: a.category?.map((c) => CATEGORY[c]).join(','), proposed: a.pendingProposal ? '1' : undefined })
  })

  tool('get_item', 'Returns one checklist item with its status, finding details, evidence, any pending proposal and its history.', { repository: Repository, groupId: GroupId }, async (a) => {
    const { repo, checklist } = await activeChecklist(api, a.repository)
    const rows = await api.get<{ id: string; groupId: string }[]>(`/api/checklists/${checklist.id}/items`, { q: a.groupId })
    const row = rows.find((r) => r.groupId === a.groupId)
    if (!row) throw new AstraApiError(404, `${a.groupId} is not in the checklist of ${repo.fullPath}.`)
    return api.get(`/api/items/${row.id}`)
  })

  tool('propose_status', 'Proposes a status for one rule, with citations from the code, exactly as an ASTRA scan does. ASTRA checks each quote against the file at the given ref and refuses the proposal if one does not match. A reviewer then accepts or rejects it; this never sets the status. Open and Not a finding need at least one citation. Not a finding on a CAT I rule is not proposed: the item is flagged for a person.', {
    repository: Repository,
    groupId: GroupId,
    status: z.enum(['open', 'not_a_finding', 'not_applicable']),
    confidence: z.enum(['high', 'medium', 'low']),
    rationale: z.string().max(20_000).describe('Why, in a few sentences a reviewer can check.'),
    findingDetails: z.string().max(50_000).describe('For Open: what is wrong and where, as it should read in the checklist.'),
    citations: z.array(z.object({
      path: z.string().min(1).describe('The file, relative to the repository root.'),
      startLine: z.number().int().min(1),
      endLine: z.number().int().min(1),
      quote: z.string().min(1).describe('The exact text of those lines.'),
    })).max(20),
    ref: z.string().optional().describe('The branch, tag or commit the citations were read from. Left out, the default branch. The commit must be on the code host.'),
  }, async (a) => {
    const repo = await repository(api, a.repository)
    return api.post('/api/proposals', { repositoryId: repo.id, ref: a.ref, assessment: { groupId: a.groupId, status: a.status, confidence: a.confidence, rationale: a.rationale, findingDetails: a.findingDetails, citations: a.citations } })
  })

  return server
}
