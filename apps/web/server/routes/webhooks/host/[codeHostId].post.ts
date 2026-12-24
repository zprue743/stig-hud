import { createError, getRequestHeaders, getRouterParam, readRawBody } from 'h3'
import { receiveWebhook } from '../../../repos/triggers'
import { definePublic } from '../../../utils/access'

/** Larger than any delivery a code host sends (GitHub caps a payload at 25 MB). */
const MAX_BYTES = 25 * 1024 * 1024

/**
 * Where a code host reports pushes and pull or merge requests. There is no session here: a delivery
 * is trusted only once its signature or secret token matches what this installation holds for the
 * connection, and every failure gets the same 401.
 */
export default definePublic(async (event, db) => {
  const headers = new Headers()
  for (const [k, v] of Object.entries(getRequestHeaders(event))) if (v !== undefined) headers.set(k, v)
  if (Number(headers.get('content-length') ?? 0) > MAX_BYTES) throw createError({ statusCode: 413, statusMessage: 'The delivery is too large.' })
  const raw = await readRawBody(event, false)
  const body = raw ? new Uint8Array(raw) : new Uint8Array()
  if (body.byteLength > MAX_BYTES) throw createError({ statusCode: 413, statusMessage: 'The delivery is too large.' })
  if (!(await receiveWebhook(db, getRouterParam(event, 'codeHostId') ?? '', headers, body))) throw createError({ statusCode: 401, statusMessage: 'The delivery could not be verified.' })
  return { ok: true }
})
