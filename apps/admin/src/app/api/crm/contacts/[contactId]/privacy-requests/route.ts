// D4 / I5-04：为买家提交导出或删除申请（先查角色和联系人，再消耗动态码），以及读已提交的申请。
import { verifyMerchantTotpFactorInDb } from '@platform/db-repositories/merchant-auth-pg'
import { z } from 'zod'
import {
  hasConfiguredDatabaseUrl,
  isValidUuid,
  jsonFailure,
  jsonOk,
  mapRouteError,
  NO_STORE_HEADERS,
  requireApiSession,
  requireJsonMutationSession,
} from '@/server/api-http'
import { totpEnv } from '@/server/auth'
import { contactPrivacyAccess, fileContactPrivacyRequest, listContactPrivacyRequests } from '@/server/contact-privacy'
import { getDb } from '@/server/db'
import { loadTwoFactorStatus } from '@/server/two-factor-pg'

export const dynamic = 'force-dynamic'

type Context = { readonly params: Promise<{ readonly contactId: string }> }

const bodySchema = z.strictObject({ action: z.enum(['export', 'erase']), verificationCode: z.string().regex(/^\d{6}$/) })

export async function GET(_request: Request, context: Context): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const { contactId } = await context.params
    if (!isValidUuid(contactId)) return jsonFailure('not_found')
    const outcome = await listContactPrivacyRequests(await getDb(), session, contactId)
    return typeof outcome === 'string' ? jsonFailure(outcome) : jsonOk(outcome)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request, context: Context): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const { contactId } = await context.params
    if (!isValidUuid(contactId)) return jsonFailure('not_found')
    const parsed = bodySchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { session } = gated
    const { action, verificationCode } = parsed.data
    const db = await getDb()
    const access = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) => contactPrivacyAccess(tx, session, contactId, action))
    if (access !== 'ok') return jsonFailure(access)

    // 没开两步验证时不能走校验器：它会记一次登录失败，几次之后连登录也被锁。
    if (!(await loadTwoFactorStatus(db, session)).enabled) {
      return Response.json({ code: 'two_factor_required' }, { status: 409, headers: NO_STORE_HEADERS })
    }
    const verified = await verifyMerchantTotpFactorInDb(db, {
      userId: session.userId,
      tenantId: session.tenantId,
      code: verificationCode,
      env: totpEnv(),
    })
    if (!verified.verified) {
      return jsonFailure('unauthenticated', verified.reason === 'locked' ? 429 : undefined)
    }

    const outcome = await fileContactPrivacyRequest(db, session, contactId, action)
    return typeof outcome === 'string' ? jsonFailure(outcome) : jsonOk(outcome, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
