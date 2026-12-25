// A7-03: the site owner's "form delivery test". Same host → published site resolution and the same database write as a
// buyer's inquiry (acceptPublicInquiryInDb, app_public), but marked is_test and admitted by a short-lived signature from the
// merchant admin instead of the Turnstile bot check. No mails, webhooks or statistics.
import { createHmac, timingSafeEqual } from 'node:crypto'
import { acceptPublicInquiryInDb } from '../../../packages/db-repositories/src/public-inquiry-intake.ts'
import { jsonResponse } from './http.ts'
import type { StorefrontWorkerConfig } from './types.ts'

export function signFormSelfTest(secret: string, hostname: string, idempotencyKey: string, expiresAt: number): string {
  return createHmac('sha256', secret).update(`form-selftest:v1\n${hostname}\n${idempotencyKey}\n${expiresAt}`).digest('hex')
}

export async function handleFormSelfTest(request: Request, hostname: string, config: StorefrontWorkerConfig, nowMs: number): Promise<Response> {
  const answer = (status: number, body: Record<string, unknown>) => jsonResponse(status, body, { noindex: true })
  const secret = process.env.SESSION_SECRET?.trim()
  const given = request.headers.get('x-selftest-signature') ?? ''
  const body = (await request.json().catch(() => null)) as { idempotencyKey?: unknown; expiresAt?: unknown } | null
  const key = body?.idempotencyKey
  const expiresAt = body?.expiresAt
  if (request.method !== 'POST' || !secret || typeof key !== 'string' || typeof expiresAt !== 'number') return answer(403, { code: 'forbidden' })
  const expected = Buffer.from(signFormSelfTest(secret, hostname, key, expiresAt))
  const actual = Buffer.from(given)
  if (expiresAt < nowMs || expiresAt > nowMs + 120_000 || actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return answer(403, { code: 'forbidden' })
  }
  if (!config.pgEdge) return answer(503, { code: 'service_unavailable' })
  const pointer = await config.runtime.adapters.edgeKv.resolveHost(hostname)
  if (!pointer?.tenantId || !pointer.releaseId) return answer(404, { code: 'not_found' })
  // As for a buyer: a resolver that does not confirm this published site rejects the submission
  const resolve = config.pgEdge.resolveSiteTarget
  const target = resolve ? await resolve({ hostname, pointer }) : null
  if (resolve && (target?.tenantId !== pointer.tenantId || target.releaseId !== pointer.releaseId)) return answer(404, { code: 'not_found' })
  await acceptPublicInquiryInDb(
    config.pgEdge.edgeDb,
    { tenantId: pointer.tenantId, siteId: target?.siteId ?? null },
    {
      idempotencyKey: key,
      message: 'Form delivery test run by the site owner. No buyer sent this.',
      consent: { version: 'form-selftest', at: new Date(nowMs).toISOString() },
      buyerName: 'Form delivery test',
      isTest: true,
    },
  )
  return answer(202, { accepted: true, botCheck: Boolean(process.env.TURNSTILE_SECRET_KEY?.trim()) })
}
