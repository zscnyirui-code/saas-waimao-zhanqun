// I5-04: the merchant files the export or erasure step for a buyer's public request, after an authenticator code.
import { verifyMerchantTotpFactorInDb } from '@platform/db-repositories/merchant-auth-pg'
import { z } from 'zod'
import { totpEnv } from '@/server/auth'
import { checkBuyerRequestStep, fileBuyerRequestStep } from '@/server/buyer-privacy'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'
import { PRIVATE_HEADERS, readJsonWrite, ticketError, ticketFailure, UUID_RE } from '@/server/support-ticket-thread'
import { loadTwoFactorStatus } from '@/server/two-factor-pg'

export const dynamic = 'force-dynamic'

const schema = z.strictObject({ verificationCode: z.string().regex(/^\d{6}$/) })
const STATUS = { not_found: 404, forbidden: 403, conflict: 409, precondition_failed: 412 } as const

const refused = (code: keyof typeof STATUS) => Response.json({ code }, { status: STATUS[code], headers: PRIVATE_HEADERS })

export async function POST(request: Request, context: { params: Promise<{ requestId: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return ticketFailure('unauthenticated')
    const { requestId } = await context.params
    const input = await readJsonWrite(request)
    if (input instanceof Response) return input
    const parsed = schema.safeParse(input.body)
    if (!UUID_RE.test(requestId) || !parsed.success) return ticketFailure('invalid_input')
    const db = await getDb()
    const before = await checkBuyerRequestStep(db, session, requestId)
    if (before !== 'ok') return refused(before)
    // without two-step sign-in the verifier would count a failed sign-in
    if (!(await loadTwoFactorStatus(db, session)).enabled) return Response.json({ code: 'two_factor_required' }, { status: 409, headers: PRIVATE_HEADERS })
    const verified = await verifyMerchantTotpFactorInDb(db, {
      userId: session.userId,
      tenantId: session.tenantId,
      code: parsed.data.verificationCode,
      env: totpEnv(),
    })
    if (!verified.verified) return ticketFailure('unauthenticated', verified.reason === 'locked' ? 429 : 401)
    const outcome = await fileBuyerRequestStep(db, session, requestId)
    return outcome === 'ok' ? Response.json({ ok: true }, { status: 201, headers: PRIVATE_HEADERS }) : refused(outcome)
  } catch (error) {
    return ticketError(error)
  }
}
