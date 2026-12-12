// B3-02: merchant-only read of stored profile terms. Lead times and MOQ are B2 facts, not profile fields.
import { ERROR_CODES } from '@platform/core'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }
const termKeys = ['incoterms', 'ports', 'payment_methods', 'sample_policy', 'warranty', 'after_sales'] as const

function failure(code: 'unauthenticated' | 'forbidden' | 'external_unavailable') {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

export async function GET(): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')

    const db = await getDb()
    const { rows } = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ terms: Record<string, unknown> | null }>(
        `SELECT (SELECT trade_terms FROM company_profile WHERE tenant_id = $1::uuid) AS terms
         WHERE app_member_can($1::uuid, 'fact.manage', 'read')`,
        [session.tenantId],
      ),
    )
    const row = rows[0]
    if (!row) return failure('forbidden')
    const stored = row.terms
    const tradeTerms = stored === null ? null : Object.fromEntries(termKeys.filter((key) => Object.hasOwn(stored, key)).map((key) => [key, stored[key]]))
    return Response.json({ tradeTerms }, { headers })
  } catch (error) {
    // asTenant rejects inactive memberships before executing the permission-checked SELECT.
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
