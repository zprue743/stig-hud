import { randomUUID } from 'node:crypto'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { AstraApiError, type Query } from './client'

export const VERSION = '0.3.0'

/** The part of the client the tools use, so a test can stand in for ASTRA. */
export interface Api {
  get<T>(path: string, query?: Query): Promise<T>
  post<T>(path: string, body: unknown): Promise<T>
  /** The address of a page in ASTRA, for the person to open. */
  link(path: string): string
}

/**
 * The tools of the design (section 12.2). There is no tool that sets or accepts a status:
 * an outside agent has the authority of a scan, which is to propose.
 */
export const TOOL_NAMES = [
  'list_benchmarks', 'search_rules', 'get_rule', 'get_review_method', 'get_checklist_summary', 'list_items', 'get_item', 'propose_status',
  'start_scan', 'list_scans', 'get_scan', 'stop_scan',
] as const
/** The tools that change something in ASTRA. None of them changes an answer on the checklist. */
export const WRITING_TOOLS: readonly string[] = ['propose_status', 'start_scan', 'stop_scan']

/** Agents cut or refuse a long tool result, so lists come in pages and long histories are shortened. */
const PAGE = 50
const MAX_PAGE = 100
const HISTORY_KEPT = 20
const Limit = z.number().int().min(1).max(MAX_PAGE).optional().describe(`How many to return, ${PAGE} when left out.`)
const Offset = z.number().int().min(0).optional().describe('How many to skip: nextOffset from the page before.')

function page<T>(name: string, rows: T[], a: { limit?: number; offset?: number }) {
  const from = a.offset ?? 0
  const to = from + (a.limit ?? PAGE)
  return { total: rows.length, [name]: rows.slice(from, to), ...(to < rows.length ? { nextOffset: to } : {}) }
}

const CATEGORY = { 'CAT I': 'high', 'CAT II': 'medium', 'CAT III': 'low' } as const
const Category = z.enum(['CAT I', 'CAT II', 'CAT III'])
const GroupId = z.string().regex(/^V-\d+$/).describe('The rule\'s group ID, such as V-222576.')
const Repository = z.string().min(1).describe('The repository as ASTRA knows it: its full path, such as group/project, or its ID.')
const VersionId = z.string().optional().describe('A release ID from list_benchmarks. Left out, the newest ASD release is used.')

interface Repo { id: string; fullPath: string }
interface Checklist { id: string; state: string; version: number; release: number }
type Result = { content: { type: 'text'; text: string }[]; isError?: boolean }

const ok = (value: unknown): Result => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] })
const fail = (text: string): Result => ({ content: [{ type: 'text', text }], isError: true })

const CITATION_PROBLEM: Record<string, string> = {
  file_not_found: 'there is no such file at that commit. Give the path from the repository root, and push the file if it is new.',
  bad_range: 'those lines are not in the file. Read it again at that commit.',
  quote_mismatch: 'the quote is not on those lines at that commit. Copy the lines exactly, without line numbers. If your copy has changes that are not pushed, push them and pass the branch as ref.',
}

/** A refusal in words an agent can act on, with the reason for each citation when ASTRA gave them. */
function explain(e: unknown): Result {
  if (!(e instanceof AstraApiError)) return fail(e instanceof Error ? e.message : 'The request failed.')
  const data = e.data as { citations?: { path: string; startLine: number; reason: string }[]; issues?: { path: string; message: string }[] } | undefined
  const lines = [e.message]
  for (const c of data?.citations ?? []) lines.push(`${c.path} line ${c.startLine}: ${CITATION_PROBLEM[c.reason] ?? c.reason}`)
  for (const i of data?.issues ?? []) lines.push(`${i.path}: ${i.message}`)
  if (e.status === 403 && /^You do not have access/.test(e.message)) lines.push('The token\'s owner does not have the role this needs. Proposing and scanning need the reviewer role in the repository\'s team.')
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

interface ItemRow { id: string; groupId: string; stigId: string; title: string; severity: string; status: string; needsDecision: boolean; needsRereview: boolean; proposal: { status: string; confidence: string } | null }
const catOf = (severity: string) => Object.entries(CATEGORY).find(([, s]) => s === severity)?.[0] ?? severity
/** One checklist row with only what helps to choose the next rule. */
const brief = (r: ItemRow) => ({
  groupId: r.groupId, stigId: r.stigId, category: catOf(r.severity), status: r.status, title: r.title,
  ...(r.proposal ? { pendingProposal: { status: r.proposal.status, confidence: r.proposal.confidence } } : {}),
  ...(r.needsDecision ? { needsDecision: true } : {}), ...(r.needsRereview ? { needsRereview: true } : {}),
})

/** What ASTRA knows before a scan starts: the models it would use, its limit, and which rules someone or something has already looked at. */
interface ScanOptions { ready: boolean; notReadyReason: string | null; models: Record<string, string> | null; defaultTokenBudget: number; rules: { groupId: string; evaluated: boolean }[] }
const scanOptions = (api: Api, repo: Repo) => api.get<ScanOptions>('/api/scans/options', { repositoryId: repo.id })

interface Scan {
  id: string; repositoryId: string; trigger: string; state: string; phase: string | null; scope: { kind: string; groupIds?: string[] }; depth: string; ref: string; commitSha: string | null
  counters: Record<string, unknown>; tokensUsed: number; tokenBudget: number; error: string | null; agentName: string | null; startedByName: string | null; createdAt: string; finishedAt: string | null
}
interface ScanDetail extends Scan {
  proposals: { groupId: string; status: string; confidence: string; state: string }[]
  summary: { proposals?: number; reconfirmed?: number; manualReview?: number; undetermined?: string[]; reasons?: Record<string, string> } | null
}
const scanFinished = (s: Scan) => s.state !== 'queued' && s.state !== 'running'
function scanBrief(api: Api, s: Scan) {
  const { tokenDetail: _detail, tokens: _tokens, ...progress } = s.counters
  return {
    scanId: s.id, kind: s.trigger === 'agent' ? 'agent_review' : 'scan', state: s.state, finished: scanFinished(s), ...(scanFinished(s) ? {} : { phase: s.phase }),
    scope: s.scope.kind === 'rules' ? `${s.scope.groupIds?.length ?? 0} selected rule(s)` : s.scope.kind, ref: s.ref, commit: s.commitSha, startedBy: s.startedByName, agent: s.agentName,
    startedAt: s.createdAt, finishedAt: s.finishedAt, progress, tokensUsed: s.tokensUsed, tokenLimit: s.tokenBudget, error: s.error, url: api.link(`/repos/${s.repositoryId}/scans/${s.id}`),
  }
}

/** What an outside agent has to read differently in a method written for ASTRA's own scans. */
const METHOD_NOTE = `This is the method ASTRA's own scans follow. Used through this server, three things differ:
- Read the code with your own tools where it names list_files, search_code and read_file. Read it at the commit you will cite.
- Record an answer with propose_status. For rules, get_rule has the check text.
- There is no "undetermined" here. Propose nothing for such a rule, and tell the person what they should check.

`

export function createServer(api: Api): McpServer {
  const server = new McpServer({ name: 'astra', version: VERSION }, {
    instructions: 'ASTRA tracks how a repository stands against the DISA Application Security and Development STIG. To review rules: get_checklist_summary, then list_items for the rules to look at, get_rule for the check text and family, get_review_method for how to judge that family, then propose_status. propose_status only proposes: ASTRA checks every citation against the code and a human reviewer accepts or rejects the proposal.',
  })
  // One process serves one sitting of one agent, so everything it proposes is shown as one review.
  const reviewId = randomUUID()
  const agentName = () => {
    const c = server.server.getClientVersion()
    return (c?.title || c?.name || '').trim().slice(0, 60) || undefined
  }
  const tool = <S extends z.ZodRawShape>(name: (typeof TOOL_NAMES)[number], description: string, inputSchema: S, run: (args: z.infer<z.ZodObject<S>>) => Promise<unknown>) => {
    server.registerTool(name, { description, inputSchema, annotations: { readOnlyHint: !WRITING_TOOLS.includes(name), destructiveHint: false, openWorldHint: false } }, (async (args: z.infer<z.ZodObject<S>>) => {
      try { return ok(await run(args)) } catch (e) { return explain(e) }
    }) as never)
  }

  tool('list_benchmarks', 'Lists the STIG benchmarks and releases in ASTRA\'s library, newest first.', {}, async () => {
    const { versions } = await api.get<{ versions: { id: string; slug: string; title: string; version: number; release: number; releaseDate: string | null; ruleCount: number }[] }>('/api/library')
    return versions.map((v) => ({ versionId: v.id, benchmark: v.slug, title: v.title, release: `V${v.version}R${v.release}`, releaseDate: v.releaseDate, ruleCount: v.ruleCount }))
  })

  tool('search_rules', 'Finds STIG rules by words from their text, by ID (V-, SV- or APSC-DV-), CCI, category or skill family. Returns IDs and titles in pages; use get_rule for the full text.', {
    query: z.string().max(200).optional().describe('Words that must all appear in the rule, or a rule ID.'),
    category: Category.optional().describe('CAT I is the most serious.'),
    cci: z.string().regex(/^CCI-\d{6}$/).optional(),
    family: z.string().optional().describe('A skill family such as asd-session-management.'),
    versionId: VersionId, limit: Limit, offset: Offset,
  }, async (a) => {
    const found = await api.get<{ version: { version: number; release: number }; rules: { groupId: string; stigId: string; severity: string; title: string; family: string }[] }>('/api/library/rules', { q: a.query, severity: a.category ? CATEGORY[a.category] : undefined, cci: a.cci, family: a.family, versionId: a.versionId })
    return { release: `V${found.version.version}R${found.version.release}`, ...page('rules', found.rules.map((x) => ({ groupId: x.groupId, stigId: x.stigId, category: catOf(x.severity), family: x.family, title: x.title })), a) }
  })

  tool('get_rule', 'Returns one rule in full: discussion, check text, fix text, CCIs, and how ASTRA\'s rule pack checks it (skill family, methods, and whether code alone can answer it).', {
    groupId: GroupId, versionId: VersionId,
  }, (a) => api.get(`/api/library/rules/${a.groupId}`, { versionId: a.versionId }))

  tool('get_review_method', 'Returns how to review one family of rules: what the rules require, where the evidence usually is and what counts as a finding. Read it before proposing a status for a rule of that family. The method "stig-finding-writing" says how to write finding details.', {
    family: z.string().regex(/^[a-z0-9-]{1,80}$/).describe('The family get_rule or search_rules gives, such as asd-session-management.'),
  }, async (a) => METHOD_NOTE + (await api.get<{ text: string }>(`/api/library/skills/${a.family}`)).text)

  tool('get_checklist_summary', 'Returns how a repository\'s active checklist stands: counts by status and category, how many rules wait for a person, re-reviews due, and which AI models an ASTRA scan would use. Use list_items for the rules themselves.', { repository: Repository }, async (a) => {
    const { repo, checklist } = await activeChecklist(api, a.repository)
    const [s, waiting, scan] = await Promise.all([
      api.get<{ total: number; counts: Record<string, Record<string, number>>; reviews: unknown; upgrade: { version: number; release: number } | null }>(`/api/checklists/${checklist.id}/summary`),
      api.get<unknown[]>(`/api/checklists/${checklist.id}/items`, { proposed: '1' }),
      scanOptions(api, repo),
    ])
    const byStatus: Record<string, number> = {}
    for (const counts of Object.values(s.counts)) for (const [status, n] of Object.entries(counts)) byStatus[status] = (byStatus[status] ?? 0) + n
    return {
      repository: repo.fullPath, benchmark: `V${checklist.version}R${checklist.release}`, total: s.total, byStatus,
      byCategory: Object.fromEntries(Object.entries(s.counts).map(([severity, counts]) => [catOf(severity), counts])),
      waitingForAPerson: waiting.length, notEvaluated: scan.rules.filter((r) => !r.evaluated).length, reviews: s.reviews,
      scans: scan.ready ? { ready: true, models: scan.models, tokenLimit: scan.defaultTokenBudget } : { ready: false, reason: scan.notReadyReason },
      ...(s.upgrade ? { newerRelease: `V${s.upgrade.version}R${s.upgrade.release}` } : {}), url: api.link(`/repos/${repo.id}`),
    }
  })

  tool('list_items', 'Lists the items of a repository\'s active checklist, optionally only some statuses or categories, only those with a proposal waiting for a reviewer, or only those nobody has evaluated. A not_reviewed row marked evaluatedBefore was already looked at: a scan could not decide it, or a reviewer turned a proposal down. Returns short rows in pages; use get_item for one in full.', {
    repository: Repository,
    status: z.array(z.enum(['not_reviewed', 'open', 'not_a_finding', 'not_applicable'])).optional(),
    category: z.array(Category).optional(),
    pendingProposal: z.boolean().optional().describe('Only items a scan or an agent has left for a person to decide.'),
    notEvaluated: z.boolean().optional().describe('Only rules with no status, no proposal and no scan result yet.'),
    limit: Limit, offset: Offset,
  }, async (a) => {
    const { repo, checklist } = await activeChecklist(api, a.repository)
    const rows = await api.get<ItemRow[]>(`/api/checklists/${checklist.id}/items`, { status: a.status?.join(','), severity: a.category?.map((c) => CATEGORY[c]).join(','), proposed: a.pendingProposal ? '1' : undefined })
    const { rules } = await scanOptions(api, repo)
    const evaluated = new Set(rules.filter((r) => r.evaluated).map((r) => r.groupId))
    const wanted = a.notEvaluated ? rows.filter((r) => !evaluated.has(r.groupId)) : rows
    return page('items', wanted.map((r) => ({ ...brief(r), ...(r.status === 'not_reviewed' && !r.proposal && !r.needsDecision && evaluated.has(r.groupId) ? { evaluatedBefore: true } : {}) })), a)
  })

  tool('get_item', 'Returns one checklist item with its status, finding details, evidence, any pending proposal and its history.', { repository: Repository, groupId: GroupId }, async (a) => {
    const { repo, checklist } = await activeChecklist(api, a.repository)
    const rows = await api.get<{ id: string; groupId: string }[]>(`/api/checklists/${checklist.id}/items`, { q: a.groupId })
    const row = rows.find((r) => r.groupId === a.groupId)
    if (!row) throw new AstraApiError(404, `${a.groupId} is not in the checklist of ${repo.fullPath}.`)
    const item = await api.get<{ events?: unknown[] }>(`/api/items/${row.id}`)
    const events = item.events ?? []
    return { ...item, events: events.slice(-HISTORY_KEPT), ...(events.length > HISTORY_KEPT ? { olderEventsLeftOut: events.length - HISTORY_KEPT } : {}), url: api.link(`/repos/${repo.id}/checklist/${a.groupId}`) }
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
    const made = await api.post<{ scanId?: string }>('/api/proposals', { repositoryId: repo.id, ref: a.ref, agent: agentName(), reviewId, assessment: { groupId: a.groupId, status: a.status, confidence: a.confidence, rationale: a.rationale, findingDetails: a.findingDetails, citations: a.citations } })
    return { ...made, url: api.link(`/repos/${repo.id}/checklist/${a.groupId}`), ...(made.scanId ? { reviewUrl: api.link(`/repos/${repo.id}/scans/${made.scanId}`) } : {}) }
  })

  tool('start_scan', 'Starts an ASTRA scan: ASTRA\'s own AI model reads the repository and proposes a status for each rule. This spends the AI provider\'s credits, so start one only when the person asked for a scan, and with the smallest scope that answers them. The models are the ones chosen in ASTRA and cannot be picked here; get_checklist_summary names them, so tell the person before a large scan. To review rules yourself, use propose_status instead. Works only with an API token whose owner allowed it to start scans. Returns at once; follow the scan with get_scan.', {
    repository: Repository,
    scope: z.enum(['rules', 'changed', 'full']).describe('rules: only those in groupIds. changed: what the files changed since the last completed scan affect, plus every rule never assessed, which on a new checklist is nearly all of them. full: every rule that code can answer, which is the most expensive.'),
    groupIds: z.array(GroupId).min(1).max(400).optional().describe('The rules to scan, for the scope "rules".'),
    ref: z.string().max(250).optional().describe('A branch, tag or commit on the code host. Left out, the default branch.'),
    depth: z.enum(['standard', 'deep']).optional().describe('deep adds a second review of every answer and costs more.'),
    tokenLimit: z.number().int().min(10_000).optional().describe('Stop after about this many tokens. Never raises the limit set in ASTRA.'),
  }, async (a) => {
    if (a.scope === 'rules' && !a.groupIds) throw new Error('Give groupIds with the scope "rules". Nothing was started.')
    if (a.scope !== 'rules' && a.groupIds) throw new Error(`groupIds goes only with the scope "rules", not "${a.scope}". Nothing was started.`)
    const repo = await repository(api, a.repository)
    const { models } = await scanOptions(api, repo)
    const { id } = await api.post<{ id: string }>('/api/scans', { repositoryId: repo.id, scope: a.groupIds ?? a.scope, ref: a.ref, depth: a.depth, tokenBudget: a.tokenLimit, agent: agentName() })
    return { scanId: id, state: 'queued', models, message: 'Started. A scan of a few rules takes minutes; a full one can take much longer. Check with get_scan about once a minute at most.', url: api.link(`/repos/${repo.id}/scans/${id}`) }
  })

  tool('list_scans', 'Lists a repository\'s newest scans and agent reviews, with their state and result counts.', {
    repository: Repository, limit: z.number().int().min(1).max(50).optional().describe('How many to return, 10 when left out.'),
  }, async (a) => {
    const repo = await repository(api, a.repository)
    return (await api.get<Scan[]>('/api/scans', { repositoryId: repo.id })).slice(0, a.limit ?? 10).map((s) => scanBrief(api, s))
  })

  tool('get_scan', 'Returns one scan\'s progress and, as it finishes, its result: the proposals it made and the rules it could not decide, with the reason. The proposals wait for a reviewer.', {
    scanId: z.uuid(), limit: Limit, offset: Offset,
  }, async (a) => {
    const s = await api.get<ScanDetail>(`/api/scans/${a.scanId}`)
    const undecided = s.summary?.undetermined ?? []
    return {
      ...scanBrief(api, s),
      ...(s.summary ? { result: { proposals: s.summary.proposals ?? 0, confirmedAgain: s.summary.reconfirmed ?? 0, needAPerson: s.summary.manualReview ?? 0, undecided: undecided.length } } : {}),
      ...page('proposals', s.proposals.map((p) => ({ groupId: p.groupId, status: p.status, confidence: p.confidence, state: p.state })), a),
      ...(undecided.length ? { undecided: undecided.slice(0, MAX_PAGE).map((g) => ({ groupId: g, reason: s.summary?.reasons?.[g] ?? 'no_answer' })) } : {}),
    }
  })

  tool('stop_scan', 'Stops a scan this token started. What it has already answered is kept.', { scanId: z.uuid() }, async (a) => {
    await api.post(`/api/scans/${a.scanId}/stop`, {})
    return { scanId: a.scanId, message: 'Stopping. What it has already answered is kept.' }
  })

  return server
}
