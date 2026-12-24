import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { HostEvent } from './types'

/**
 * Checking and reading webhook deliveries (spec 11A.3). A delivery is trusted only after its secret
 * or signature has been checked against what this installation holds; everything here returns null
 * for a delivery that fails that check, and `ignored` for a genuine one ASTRA has no use for.
 */
export interface WebhookSecrets {
  /** Made by ASTRA: the GitHub webhook secret, or GitLab's secret token. */
  secret: string
  /** GitLab only: the signing token GitLab shows for the webhook (`whsec_...`), when an admin has pasted it in. */
  signingToken?: string
}
export type Delivery = HostEvent | { type: 'ignored' } | null
/** How far a signed delivery's timestamp may be from now. Older ones may be replays. */
export const SIGNATURE_TOLERANCE_MS = 5 * 60_000
const IGNORED = { type: 'ignored' } as const

export const newWebhookSecret = (): string => randomBytes(32).toString('base64url')

/** Compares without revealing, by timing, how much of a guess was right. */
function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.byteLength === b.byteLength && timingSafeEqual(a, b)
}
const text = (s: string) => new TextEncoder().encode(s)
function json(body: Uint8Array): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(new TextDecoder().decode(body))
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})
const branchOf = (ref: unknown): string | null => (typeof ref === 'string' && ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : null)
const isSha = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{40,64}$/.test(v) && !/^0+$/.test(v)

/** GitHub signs the body with HMAC-SHA256 and sends it as `x-hub-signature-256: sha256=<hex>`. */
export function parseGitHubWebhook(headers: Headers, body: Uint8Array, secrets: WebhookSecrets): Delivery {
  const sent = /^sha256=([0-9a-f]{64})$/.exec(headers.get('x-hub-signature-256') ?? '')
  if (!secrets.secret || !sent) return null
  if (!same(Buffer.from(sent[1]!, 'hex'), createHmac('sha256', secrets.secret).update(body).digest())) return null
  const event = headers.get('x-github-event')
  const p = json(body)
  if (!p) return IGNORED
  const externalId = String(obj(p.repository).id ?? '')
  if (!externalId) return IGNORED
  if (event === 'push') {
    const ref = branchOf(p.ref)
    return ref && isSha(p.after) && p.deleted !== true ? { type: 'push', externalId, ref, sha: p.after } : IGNORED
  }
  if (event === 'pull_request') {
    const pull = obj(p.pull_request)
    const sha = obj(pull.head).sha
    const action = p.action === 'opened' || p.action === 'reopened' ? 'opened' : p.action === 'synchronize' ? 'updated' : p.action === 'closed' ? (pull.merged === true ? 'merged' : 'closed') : null
    return action && typeof p.number === 'number' && isSha(sha) ? { type: 'change_request', externalId, number: p.number, action, sha } : IGNORED
  }
  return IGNORED
}

/**
 * GitLab sends a signature when the webhook has a signing token: `webhook-signature: v1,<base64>` over
 * `{webhook-id}.{webhook-timestamp}.{body}` with HMAC-SHA256, keyed by the token without its `whsec_`
 * prefix, base64-decoded. When this installation holds that token the signature is required. Without
 * one, the plain secret token in `X-Gitlab-Token` is compared.
 */
export function parseGitLabWebhook(headers: Headers, body: Uint8Array, secrets: WebhookSecrets, now: Date = new Date()): Delivery {
  if (secrets.signingToken) {
    const id = headers.get('webhook-id'), ts = headers.get('webhook-timestamp'), signatures = headers.get('webhook-signature')
    if (!id || !ts || !signatures || !/^\d+$/.test(ts)) return null
    if (Math.abs(now.getTime() - Number(ts) * 1000) > SIGNATURE_TOLERANCE_MS) return null
    const key = Buffer.from(secrets.signingToken.replace(/^whsec_/, ''), 'base64')
    if (!key.byteLength) return null
    const expected = createHmac('sha256', key).update(`${id}.${ts}.`).update(body).digest()
    const ok = signatures.split(' ').some((s) => s.startsWith('v1,') && same(Buffer.from(s.slice(3), 'base64'), expected))
    if (!ok) return null
  } else {
    const sent = headers.get('x-gitlab-token')
    if (!secrets.secret || !sent || !same(text(sent), text(secrets.secret))) return null
  }
  const p = json(body)
  if (!p) return IGNORED
  const externalId = String(obj(p.project).id ?? '')
  if (!externalId) return IGNORED
  if (p.object_kind === 'push') {
    const ref = branchOf(p.ref)
    return ref && isSha(p.after) ? { type: 'push', externalId, ref, sha: p.after } : IGNORED
  }
  if (p.object_kind === 'merge_request') {
    const a = obj(p.object_attributes)
    const sha = obj(a.last_commit).id
    const action = a.action === 'open' || a.action === 'reopen' ? 'opened' : a.action === 'update' ? 'updated' : a.action === 'merge' ? 'merged' : a.action === 'close' ? 'closed' : null
    return action && typeof a.iid === 'number' && isSha(sha) ? { type: 'change_request', externalId, number: a.iid, action, sha } : IGNORED
  }
  return IGNORED
}

/** The hidden line that marks ASTRA's own comment on a change request, so it is edited rather than repeated. */
export const commentMark = (marker: string) => `<!-- ${marker} -->`
export const markedComment = (marker: string, body: string) => `${body.trim()}\n\n${commentMark(marker)}`
