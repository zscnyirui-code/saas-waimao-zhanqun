// B3-02: edit only the sample-policy key on an existing merchant profile.
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertNonEmptyText, assertUuidInput, insertAuditLog } from './helpers.ts'

export async function setMerchantCompanySamplePolicy(
  db: Db,
  member: { readonly tenantId: string; readonly userId: string },
  edit: { readonly expectedSamplePolicy: string | null; readonly samplePolicy: string | null },
): Promise<{ readonly samplePolicy: string | null; readonly changed: boolean }> {
  const tenantId = assertUuidInput(member.tenantId, 'tenantId')
  const userId = assertUuidInput(member.userId, 'userId')
  const { expectedSamplePolicy } = edit
  if (expectedSamplePolicy !== null && typeof expectedSamplePolicy !== 'string') {
    throw new AppError('invalid_input', 'expectedSamplePolicy must be a string or null')
  }
  const samplePolicy = edit.samplePolicy === null ? null : assertNonEmptyText(edit.samplePolicy, 'samplePolicy')

  try {
    return await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
      const permission = await tx.query<{ allowed: boolean }>("SELECT app_member_can($1::uuid, 'fact.manage', 'write') AS allowed", [tenantId])
      if (!permission.rows[0]?.allowed) throw new AppError('forbidden', 'company profile write access required')

      // Serialize comparison and write, including concurrent edits to neighbouring keys.
      const profile = await tx.query<{ value: string | null; kind: string | null }>(
        `SELECT trade_terms ->> 'sample_policy' AS value, jsonb_typeof(trade_terms -> 'sample_policy') AS kind
         FROM company_profile
         WHERE tenant_id = $1::uuid
         FOR UPDATE`,
        [tenantId],
      )
      const current = profile.rows[0]
      if (!current) throw new AppError('not_found', 'company profile does not exist')
      if (current.kind !== null && current.kind !== 'null' && current.kind !== 'string') {
        throw new AppError('conflict', 'stored sample policy is not a text value')
      }
      // The existing reader exposes a stored JSON null key, not an absent key.
      const clearStoredNull = samplePolicy === null && current.kind === 'null'
      if (current.value === samplePolicy && !clearStoredNull) return { samplePolicy, changed: false }
      if (current.value !== expectedSamplePolicy) throw new AppError('conflict', 'sample policy changed since it was read')

      const updated = await tx.query(
        `UPDATE company_profile
         SET trade_terms = CASE WHEN $2::text IS NULL THEN trade_terms - 'sample_policy'
                                ELSE jsonb_set(trade_terms, '{sample_policy}', to_jsonb($2::text)) END
         WHERE tenant_id = $1::uuid AND app_member_can($1::uuid, 'fact.manage', 'write')
         RETURNING tenant_id`,
        [tenantId, samplePolicy],
      )
      if (updated.rows.length !== 1) throw new AppError('forbidden', 'company profile write access required')

      await insertAuditLog(tx, {
        tenantId,
        actor: { type: 'USER', id: userId },
        action: 'company_profile.sample_policy.set',
        targetType: 'COMPANY_PROFILE',
        targetId: tenantId,
        metadata: { field: 'sample_policy', operation: samplePolicy === null ? 'clear' : 'set' },
      })
      return { samplePolicy, changed: true }
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', 'company profile write access required')
    }
    throw error
  }
}
