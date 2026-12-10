// B3-01: company figures are current B2 facts, not draft profile fields.
import { ERROR_CODES, type FactValue, factValueSchema } from '@platform/core'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
const keys = ['founded_year', 'employee_count', 'factory_area_sqm', 'production_lines', 'annual_capacity'] as const
type NumericFacts = Partial<Record<(typeof keys)[number], Extract<FactValue, { t: 'number' }>>>

function failure(code: 'unauthenticated' | 'forbidden' | 'external_unavailable') {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

export async function GET(): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')

    const db = await getDb()
    const numericFacts = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const permitted = await tx.query("SELECT 1 WHERE app_member_can($1::uuid, 'fact.manage', 'read')", [session.tenantId])
      if (!permitted.rows.length) return null
      const { rows } = await tx.query<{ attribute_key: (typeof keys)[number]; value: unknown }>(
        `SELECT attribute_key,
                CASE WHEN value ? 'unit' OR unit IS NULL THEN value ELSE value || jsonb_build_object('unit',unit) END AS value
         FROM fact WHERE tenant_id=$1 AND subject_type='COMPANY' AND subject_id IS NULL
           AND attribute_key=ANY($2::text[]) AND status='CONFIRMED'
           AND (valid_until IS NULL OR valid_until>(now() AT TIME ZONE 'UTC')::date)
           AND value->>'t'='number'`,
        [session.tenantId, keys],
      )
      const result: NumericFacts = {}
      for (const row of rows) {
        const parsed = factValueSchema.safeParse(row.value)
        if (parsed.success && parsed.data.t === 'number') result[row.attribute_key] = parsed.data
      }
      return result
    })
    if (numericFacts === null) return failure('forbidden')
    return Response.json({ numericFacts }, { headers })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
