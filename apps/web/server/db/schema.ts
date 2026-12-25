import { sql } from 'drizzle-orm'
import {
  boolean, customType, date, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, type AnyPgColumn,
} from 'drizzle-orm/pg-core'
import { v7 as uuidv7 } from 'uuid'

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' })

const base = {
  id: uuid('id').primaryKey().$defaultFn(() => uuidv7()),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}
const ts = (name: string) => timestamp(name, { withTimezone: true })

// People, teams and access (spec 5A)

export const users = pgTable('users', {
  ...base,
  subject: text('subject').notNull(),
  login: text('login').notNull(),
  name: text('name').notNull().default(''),
  email: text('email').notNull().default(''),
  isAdmin: boolean('is_admin').notNull().default(false),
  active: boolean('active').notNull().default(true),
  theme: text('theme').notNull().default('system'),
  lastSeenAt: ts('last_seen_at'),
}, (t) => [uniqueIndex('users_subject_uq').on(t.subject)])

export const teams = pgTable('teams', {
  ...base,
  name: text('name').notNull(),
  slug: text('slug').notNull(),
  archivedAt: ts('archived_at'),
  settings: jsonb('settings').notNull().default({}),
  monthlyTokenLimit: integer('monthly_token_limit'),
  managedByFile: boolean('managed_by_file').notNull().default(false),
}, (t) => [uniqueIndex('teams_slug_uq').on(t.slug)])

export const accessGrants = pgTable('access_grants', {
  ...base,
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  teamId: uuid('team_id').references(() => teams.id, { onDelete: 'cascade' }),
  role: text('role').notNull(),
  source: text('source').notNull().default('manual'),
  grantedBy: uuid('granted_by').references(() => users.id, { onDelete: 'set null' }),
}, (t) => [index('access_grants_user_idx').on(t.userId)])

export const groupMappings = pgTable('group_mappings', {
  ...base,
  groupPath: text('group_path').notNull(),
  teamId: uuid('team_id').references(() => teams.id, { onDelete: 'cascade' }),
  role: text('role').notNull(),
  managedByFile: boolean('managed_by_file').notNull().default(false),
}, (t) => [index('group_mappings_group_idx').on(t.groupPath)])

export const invitations = pgTable('invitations', {
  ...base,
  login: text('login').notNull(),
  teamId: uuid('team_id').notNull().references(() => teams.id, { onDelete: 'cascade' }),
  role: text('role').notNull(),
  invitedBy: uuid('invited_by').references(() => users.id, { onDelete: 'set null' }),
  acceptedAt: ts('accepted_at'),
})

// Installation settings: a single row with a fixed key.

export const settings = pgTable('settings', {
  ...base,
  singleton: boolean('singleton').notNull().default(true),
  marking: jsonb('marking').notNull().default({ preset: 'unclassified', position: 'top' }),
  sessionIdleMinutes: integer('session_idle_minutes').notNull().default(15),
  exclusionGlobs: text('exclusion_globs').array().notNull().default(sql`'{}'::text[]`),
  defaultTokenBudget: integer('default_token_budget').notNull().default(2_000_000),
  workerCount: integer('worker_count').notNull().default(4),
  reviewIntervalDays: integer('review_interval_days').default(90),
  poamDueDays: jsonb('poam_due_days').notNull().default({ high: 30, medium: 90, low: 180 }),
}, (t) => [uniqueIndex('settings_singleton_uq').on(t.singleton)])

// AI providers (spec 11)

export const providerConfigs = pgTable('provider_configs', {
  ...base,
  kind: text('kind').notNull(),
  name: text('name').notNull(),
  baseUrl: text('base_url'),
  keyCiphertext: text('key_ciphertext'),
  keyLast4: text('key_last4'),
  aws: jsonb('aws'),
  capabilities: jsonb('capabilities').notNull().default({}),
  lastTestedAt: ts('last_tested_at'),
})

export const modelRoles = pgTable('model_roles', {
  ...base,
  role: text('role').notNull(),
  providerConfigId: uuid('provider_config_id').notNull().references(() => providerConfigs.id, { onDelete: 'cascade' }),
  modelId: text('model_id').notNull(),
}, (t) => [uniqueIndex('model_roles_role_uq').on(t.role)])

// STIG catalog (spec 6)

export const benchmarks = pgTable('benchmarks', {
  ...base,
  slug: text('slug').notNull(),
  title: text('title').notNull(),
}, (t) => [uniqueIndex('benchmarks_slug_uq').on(t.slug)])

export const benchmarkVersions = pgTable('benchmark_versions', {
  ...base,
  benchmarkId: uuid('benchmark_id').notNull().references(() => benchmarks.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  release: integer('release').notNull(),
  releaseDate: date('release_date'),
  source: text('source').notNull(),
  sha256: text('sha256').notNull(),
  ruleCount: integer('rule_count').notNull(),
  xccdf: text('xccdf').notNull(),
}, (t) => [
  uniqueIndex('benchmark_versions_uq').on(t.benchmarkId, t.version, t.release),
  index('benchmark_versions_sha_idx').on(t.sha256),
])

export const rules = pgTable('rules', {
  ...base,
  benchmarkVersionId: uuid('benchmark_version_id').notNull().references(() => benchmarkVersions.id, { onDelete: 'cascade' }),
  ordinal: integer('ordinal').notNull().default(0),
  groupId: text('group_id').notNull(),
  ruleId: text('rule_id').notNull(),
  stigId: text('stig_id').notNull(),
  severity: text('severity').notNull(),
  title: text('title').notNull(),
  discussion: text('discussion').notNull(),
  checkText: text('check_text').notNull(),
  fixText: text('fix_text').notNull(),
  ccis: text('ccis').array().notNull().default(sql`'{}'::text[]`),
  legacyIds: text('legacy_ids').array().notNull().default(sql`'{}'::text[]`),
  contentHash: text('content_hash').notNull(),
}, (t) => [uniqueIndex('rules_version_group_uq').on(t.benchmarkVersionId, t.groupId)])

export const catalogChecks = pgTable('catalog_checks', {
  ...base,
  source: text('source').notNull(),
  at: ts('at').notNull().defaultNow(),
  result: text('result').notNull(),
  detail: text('detail').notNull().default(''),
})

// Code hosts and repositories (spec 11A)

export const codeHosts = pgTable('code_hosts', {
  ...base,
  kind: text('kind').notNull(),
  name: text('name').notNull(),
  baseUrl: text('base_url').notNull(),
  authKind: text('auth_kind').notNull(),
  credentialsCiphertext: text('credentials_ciphertext'),
  tokenExpiresAt: ts('token_expires_at'),
  webhookSecretCiphertext: text('webhook_secret_ciphertext'),
  webhookMode: text('webhook_mode').notNull().default('scheduled_check'),
  oauthClient: text('oauth_client'),
  capabilities: jsonb('capabilities').notNull().default({}),
  lastTestedAt: ts('last_tested_at'),
})

export const linkedIdentities = pgTable('linked_identities', {
  ...base,
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  codeHostId: uuid('code_host_id').notNull().references(() => codeHosts.id, { onDelete: 'cascade' }),
  externalLogin: text('external_login').notNull(),
  tokenCiphertext: text('token_ciphertext'),
  expiresAt: ts('expires_at'),
}, (t) => [uniqueIndex('linked_identities_uq').on(t.userId, t.codeHostId)])

export const repositories = pgTable('repositories', {
  ...base,
  teamId: uuid('team_id').notNull().references(() => teams.id, { onDelete: 'restrict' }),
  codeHostId: uuid('code_host_id').references(() => codeHosts.id, { onDelete: 'restrict' }),
  externalId: text('external_id').notNull().default(''),
  fullPath: text('full_path').notNull(),
  installationId: integer('installation_id'),
  defaultBranch: text('default_branch').notNull().default('main'),
  scanOnPush: boolean('scan_on_push').notNull().default(false),
  scanOnPr: boolean('scan_on_pr').notNull().default(false),
  weeklyScan: boolean('weekly_scan').notNull().default(false),
  recordInRepo: boolean('record_in_repo').notNull().default(false),
  /** The newest commit of the default branch ASTRA has heard of, from a webhook or the scheduled check. */
  lastSeenHead: text('last_seen_head'),
}, (t) => [index('repositories_team_idx').on(t.teamId)])

export const systemProfiles = pgTable('system_profiles', {
  ...base,
  repositoryId: uuid('repository_id').notNull().references(() => repositories.id, { onDelete: 'cascade' }),
  facts: jsonb('facts').notNull().default({}),
  notes: text('notes').notNull().default(''),
  editedBy: uuid('edited_by').references(() => users.id, { onDelete: 'set null' }),
}, (t) => [uniqueIndex('system_profiles_repo_uq').on(t.repositoryId)])

// Checklists (spec 5)

export const checklists = pgTable('checklists', {
  ...base,
  repositoryId: uuid('repository_id').notNull().references(() => repositories.id, { onDelete: 'cascade' }),
  benchmarkVersionId: uuid('benchmark_version_id').notNull().references(() => benchmarkVersions.id, { onDelete: 'restrict' }),
  state: text('state').notNull().default('active'),
  target: jsonb('target').notNull().default({}),
  upgradedFromId: uuid('upgraded_from_id'),
}, (t) => [index('checklists_repo_idx').on(t.repositoryId)])

export const checklistItems = pgTable('checklist_items', {
  ...base,
  checklistId: uuid('checklist_id').notNull().references(() => checklists.id, { onDelete: 'cascade' }),
  groupId: text('group_id').notNull(),
  status: text('status').notNull().default('not_reviewed'),
  findingDetails: text('finding_details').notNull().default(''),
  comments: text('comments').notNull().default(''),
  severityOverride: text('severity_override'),
  overrideJustification: text('override_justification').notNull().default(''),
  needsDecision: boolean('needs_decision').notNull().default(false),
  decisionReason: text('decision_reason').notNull().default(''),
  /** Who raised the flag: `scan` (the CAT I safeguard) or `person` (a blocker for leadership, shown in reports). */
  decisionSource: text('decision_source'),
  needsRereview: boolean('needs_rereview').notNull().default(false),
  rereviewReason: text('rereview_reason'),
  reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
  reviewedAt: ts('reviewed_at'),
  reviewedCommit: text('reviewed_commit'),
  reviewedVersionId: uuid('reviewed_version_id'),
  decidedManually: boolean('decided_manually').notNull().default(false),
  reviewIntervalDays: integer('review_interval_days'),
  reviewDueAt: ts('review_due_at'),
  openedAt: ts('opened_at'),
  plan: jsonb('plan').notNull().default({}),
  version: integer('version').notNull().default(1),
}, (t) => [uniqueIndex('checklist_items_uq').on(t.checklistId, t.groupId)])

export const itemEvents = pgTable('item_events', {
  ...base,
  checklistItemId: uuid('checklist_item_id').notNull().references(() => checklistItems.id, { onDelete: 'cascade' }),
  actor: text('actor').notNull(),
  kind: text('kind').notNull(),
  payload: jsonb('payload').notNull().default({}),
  at: ts('at').notNull().defaultNow(),
}, (t) => [index('item_events_item_idx').on(t.checklistItemId, t.at)])

// Scans (spec 7)

export const scans = pgTable('scans', {
  ...base,
  repositoryId: uuid('repository_id').notNull().references(() => repositories.id, { onDelete: 'cascade' }),
  checklistId: uuid('checklist_id').notNull().references(() => checklists.id, { onDelete: 'cascade' }),
  ref: text('ref').notNull(),
  commitSha: text('commit_sha'),
  trigger: text('trigger').notNull().default('manual'),
  /** The pull or merge request a `pull_request` scan reads and comments on. */
  changeRequestNumber: integer('change_request_number'),
  scope: jsonb('scope').notNull().default({ kind: 'full' }),
  depth: text('depth').notNull().default('standard'),
  state: text('state').notNull().default('queued'),
  phase: text('phase'),
  counters: jsonb('counters').notNull().default({}),
  tokensUsed: integer('tokens_used').notNull().default(0),
  tokenBudget: integer('token_budget').notNull(),
  /** How many times a restart has cut this scan off. A second time fails it rather than running it again. */
  interruptions: integer('interruptions').notNull().default(0),
  /** Written every few seconds by the process running the scan, so another replica can tell a live scan from one that was cut off. */
  heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }),
  models: jsonb('models').notNull().default({}),
  packHash: text('pack_hash'),
  profileSnapshot: jsonb('profile_snapshot'),
  error: text('error'),
  /** The coding agent behind a scan or a review, as it named itself. Null when a person or a trigger started it. */
  agentName: text('agent_name'),
  /** The API token the agent used. */
  agentTokenId: uuid('agent_token_id').references((): AnyPgColumn => apiTokens.id, { onDelete: 'set null' }),
  /** An agent's own ID for one sitting, so the answers of one review are one entry. */
  agentReviewId: uuid('agent_review_id'),
  startedBy: uuid('started_by').references(() => users.id, { onDelete: 'set null' }),
  finishedAt: ts('finished_at'),
}, (t) => [index('scans_repo_idx').on(t.repositoryId, t.createdAt), index('scans_agent_review_idx').on(t.agentReviewId),
  // One unfinished scan for each token and repository: an agent that asks twice at once does not pay twice.
  uniqueIndex('scans_agent_active_uq').on(t.agentTokenId, t.repositoryId).where(sql`${t.state} in ('queued', 'running')`)])

export const scanEvents = pgTable('scan_events', {
  ...base,
  scanId: uuid('scan_id').notNull().references(() => scans.id, { onDelete: 'cascade' }),
  seq: integer('seq').notNull(),
  at: ts('at').notNull().defaultNow(),
  worker: text('worker').notNull().default(''),
  kind: text('kind').notNull(),
  payload: jsonb('payload').notNull().default({}),
}, (t) => [uniqueIndex('scan_events_uq').on(t.scanId, t.seq)])

export const proposals = pgTable('proposals', {
  ...base,
  scanId: uuid('scan_id').notNull().references(() => scans.id, { onDelete: 'cascade' }),
  checklistItemId: uuid('checklist_item_id').notNull().references(() => checklistItems.id, { onDelete: 'cascade' }),
  status: text('status').notNull(),
  confidence: text('confidence').notNull(),
  rationale: text('rationale').notNull().default(''),
  draftFindingDetails: text('draft_finding_details').notNull().default(''),
  regression: jsonb('regression'),
  flags: jsonb('flags').notNull().default({}),
  state: text('state').notNull().default('pending'),
}, (t) => [index('proposals_item_idx').on(t.checklistItemId, t.state)])

export const evidence = pgTable('evidence', {
  ...base,
  checklistItemId: uuid('checklist_item_id').references(() => checklistItems.id, { onDelete: 'cascade' }),
  proposalId: uuid('proposal_id').references(() => proposals.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  path: text('path'),
  startLine: integer('start_line'),
  endLine: integer('end_line'),
  commitSha: text('commit_sha'),
  quote: text('quote'),
  verified: boolean('verified').notNull().default(false),
  url: text('url'),
  note: text('note'),
  fileName: text('file_name'),
  fileBytes: bytea('file_bytes'),
  addedBy: uuid('added_by').references(() => users.id, { onDelete: 'set null' }),
}, (t) => [index('evidence_item_idx').on(t.checklistItemId), index('evidence_proposal_idx').on(t.proposalId)])

// Fixes (spec 8A)

export const fixes = pgTable('fixes', {
  ...base,
  repositoryId: uuid('repository_id').notNull().references(() => repositories.id, { onDelete: 'cascade' }),
  groupIds: text('group_ids').array().notNull().default(sql`'{}'::text[]`),
  title: text('title').notNull(),
  summary: text('summary').notNull().default(''),
  baseSha: text('base_sha').notNull(),
  branch: text('branch'),
  changes: jsonb('changes').notNull().default([]),
  state: text('state').notNull().default('drafting'),
  verifyScanId: uuid('verify_scan_id'),
  prNumber: integer('pr_number'),
  prUrl: text('pr_url'),
  /** What the person asked the model to do differently, if anything. */
  guidance: text('guidance').notNull().default(''),
  /** The result of re-assessing the changed code: `{ fixed, worse, unconfirmed }`, each a list of group IDs. */
  verify: jsonb('verify'),
  error: text('error'),
  tokensUsed: integer('tokens_used').notNull().default(0),
  /** What is being done on this fix right now, for the live indicators. Null when nothing is running. */
  progress: jsonb('progress'),
  /** Written every few seconds while the fix is being drafted or re-assessed, so a fix cut off by a restart can be told from a live one. */
  heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
}, (t) => [index('fixes_repo_idx').on(t.repositoryId, t.createdAt)])

// Reporting (spec 8B)

/** A personal API token (spec 12.2). It acts as its owner, checked on every call, and is kept only as a hash. */
export const apiTokens = pgTable('api_tokens', {
  ...base,
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  /** The last four characters, so a person can tell their tokens apart. */
  hint: text('hint').notNull(),
  /** Whether an agent may start scans with it. Scans spend the AI provider's credits, so this is off unless its owner turns it on. */
  canStartScans: boolean('can_start_scans').notNull().default(false),
  expiresAt: ts('expires_at').notNull(),
  lastUsedAt: ts('last_used_at'),
  revokedAt: ts('revoked_at'),
}, (t) => [index('api_tokens_user_idx').on(t.userId)])

/** A frozen copy of a report behind a link. The link's token is kept only as a hash. */
export const reportShares = pgTable('report_shares', {
  ...base,
  tokenHash: text('token_hash').notNull().unique(),
  /** Every team whose repositories are in the report. A reader must be able to see all of them. */
  teamIds: uuid('team_ids').array().notNull(),
  /** What the report covers, in words, as its maker saw it. */
  scope: text('scope').notNull(),
  data: jsonb('data').notNull(),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
})

export const statusSnapshots = pgTable('status_snapshots', {
  ...base,
  checklistId: uuid('checklist_id').notNull().references(() => checklists.id, { onDelete: 'cascade' }),
  day: date('day').notNull(),
  counts: jsonb('counts').notNull(),
  evidenceCounts: jsonb('evidence_counts').notNull().default({}),
  overdueReviews: integer('overdue_reviews').notNull().default(0),
  openAges: jsonb('open_ages').notNull().default({}),
  scopeNote: text('scope_note'),
}, (t) => [uniqueIndex('status_snapshots_uq').on(t.checklistId, t.day)])

export const reportSnapshots = pgTable('report_snapshots', {
  ...base,
  token: text('token').notNull(),
  teamId: uuid('team_id').notNull().references(() => teams.id, { onDelete: 'cascade' }),
  repositoryId: uuid('repository_id').references(() => repositories.id, { onDelete: 'cascade' }),
  period: jsonb('period').notNull(),
  data: jsonb('data').notNull(),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
}, (t) => [uniqueIndex('report_snapshots_token_uq').on(t.token)])

// Audit (spec 13)

export const auditLog = pgTable('audit_log', {
  ...base,
  actor: text('actor').notNull(),
  teamId: uuid('team_id'),
  action: text('action').notNull(),
  subject: text('subject').notNull().default(''),
  at: ts('at').notNull().defaultNow(),
  detail: jsonb('detail').notNull().default({}),
}, (t) => [index('audit_log_at_idx').on(t.at)])
