// D4-02: read and record deals owned by the signed-in member. Internal CRM only, not a quote or a payment.
import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES, isAppError, isCurrencyCode } from '@platform/core'
import { createOwnDealInDb } from '@platform/db-repositories/own-deal-create'
import { z } from 'zod'
import { queryOwnOpenDealDetails } from '@/app/customers/open-deals/workspace'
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

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')

    const query = new URL(request.url).searchParams
    const rawLimit = query.get('limit') ?? '50'
    const expectedKeys = query.has('limit') ? 1 : 0
    if (query.size !== expectedKeys || !/^(?:[1-9]|[1-9][0-9]|[1-4][0-9]{2}|500)$/.test(rawLimit)) {
      return failure('invalid_input')
    }

    const details = await queryOwnOpenDealDetails(await getDb(), session, Number(rawLimit))
    if (details === 'forbidden') return failure('forbidden')
    return Response.json({ items: details }, { headers })
  } catch (error) {
    if (isAppError(error) && (error.code === 'unauthenticated' || error.code === 'forbidden' || error.code === 'invalid_input')) {
      return failure(error.code)
    }
    return failure('external_unavailable')
  }
}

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
