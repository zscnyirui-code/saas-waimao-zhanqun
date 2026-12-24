// D4-02: record a deal owned by the signed-in member. Internal CRM only, not a quote or a payment.
import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES, isAppError, isCurrencyCode } from '@platform/core'
import { createOwnDealInDb } from '@platform/db-repositories/own-deal-create'
import { z } from 'zod'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }
const dealSchema = z.strictObject({
  title: z.string().max(400),
  contactId: z.guid().nullable(),
  followUpOn: z.string().max(10).nullable(),
  forecast: z.strictObject({ amount: z.string().max(20), currency: z.string().refine(isCurrencyCode) }).nullable(),
})

const failure = (code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'not_found' | 'external_unavailable') =>
  Response.json({ code }, { status: ERROR_CODES[code], headers })

export async function POST(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    if (request.headers.get('origin') !== publicUrl(request).origin) return failure('forbidden')
    const input = dealSchema.safeParse(await request.json().catch(() => null))
    if (!input.success) return failure('invalid_input')
    const created = await createOwnDealInDb(await getDb(), session.tenantId, session.userId, input.data)
    return Response.json(created, { status: 201, headers })
  } catch (error) {
    if (isAppError(error) && (error.code === 'forbidden' || error.code === 'invalid_input' || error.code === 'not_found')) return failure(error.code)
    return failure('external_unavailable')
  }
}
