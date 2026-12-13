// B3-02: atomically edit the warranty and after-sales policy on an existing merchant profile.
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertNonEmptyText, assertUuidInput, insertAuditLog } from './helpers.ts'

type Policy = string | null
type StoredTerms = {
  warranty: Policy
  warranty_kind: string | null
  after_sales: Policy
  after_sales_kind: string | null
}

function expectedPolicy(value: unknown, field: string): Policy {
  if (value === null || typeof value === 'string') return value
  throw new AppError('invalid_input', `${field} must be a string or null`)
}

function storedPolicyIsReadable(kind: string | null): boolean {
  return kind === null || kind === 'null' || kind === 'string'
}

function changesPolicy(old: Policy, kind: string | null, next: Policy): boolean {
  // An existing JSON null is visible to the merchant reader; clearing it removes the key.
  return old !== next || (next === null && kind === 'null')
}

export async function setMerchantCompanyWarrantyAfterSales(
  db: Db,
  member: { readonly tenantId: string; readonly userId: string },
  edit: { readonly expectedWarranty: Policy; readonly expectedAfterSales: Policy; readonly warranty: Policy; readonly afterSales: Policy },
): Promise<{ readonly warranty: Policy; readonly afterSales: Policy; readonly changed: boolean }> {
  const tenantId = assertUuidInput(member.tenantId, 'tenantId')
  const userId = assertUuidInput(member.userId, 'userId')
  const expectedWarranty = expectedPolicy(edit.expectedWarranty, 'expectedWarranty')
  const expectedAfterSales = expectedPolicy(edit.expectedAfterSales, 'expectedAfterSales')
  const warranty = edit.warranty === null ? null : assertNonEmptyText(edit.warranty, 'warranty')
  const afterSales = edit.afterSales === null ? null : assertNonEmptyText(edit.afterSales, 'afterSales')

  try {
    return await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
      const permission = await tx.query<{ allowed: boolean }>("SELECT app_member_can($1::uuid, 'fact.manage', 'write') AS allowed", [tenantId])
      if (!permission.rows[0]?.allowed) throw new AppError('forbidden', 'company profile write access required')

      const current = (
        await tx.query<StoredTerms>(
          `SELECT trade_terms ->> 'warranty' AS warranty, jsonb_typeof(trade_terms -> 'warranty') AS warranty_kind,
                  trade_terms ->> 'after_sales' AS after_sales, jsonb_typeof(trade_terms -> 'after_sales') AS after_sales_kind
           FROM company_profile WHERE tenant_id = $1::uuid FOR UPDATE`,
          [tenantId],
        )
      ).rows[0]
      if (!current) throw new AppError('not_found', 'company profile does not exist')
      if (!storedPolicyIsReadable(current.warranty_kind) || !storedPolicyIsReadable(current.after_sales_kind)) {
        throw new AppError('conflict', 'stored warranty or after-sales policy is not a text value')
      }

      const fields: string[] = []
      if (changesPolicy(current.warranty, current.warranty_kind, warranty)) fields.push('warranty')
      if (changesPolicy(current.after_sales, current.after_sales_kind, afterSales)) fields.push('after_sales')
      if (fields.length === 0) return { warranty, afterSales, changed: false }
      if (current.warranty !== expectedWarranty || current.after_sales !== expectedAfterSales) {
        throw new AppError('conflict', 'warranty or after-sales policy changed since it was read')
      }

      // Replace exactly these two keys. SQL null becomes a missing key; other stored terms survive untouched.
      const updated = await tx.query(
        `UPDATE company_profile
         SET trade_terms = (trade_terms - ARRAY['warranty', 'after_sales']::text[])
           || jsonb_strip_nulls(jsonb_build_object('warranty', $2::text, 'after_sales', $3::text))
         WHERE tenant_id = $1::uuid AND app_member_can($1::uuid, 'fact.manage', 'write')
         RETURNING tenant_id`,
        [tenantId, warranty, afterSales],
      )
      if (updated.rows.length !== 1) throw new AppError('forbidden', 'company profile write access required')

      await insertAuditLog(tx, {
        tenantId,
        actor: { type: 'USER', id: userId },
        action: 'company_profile.warranty_after_sales.set',
        targetType: 'COMPANY_PROFILE',
        targetId: tenantId,
        metadata: { fields },
      })
      return { warranty, afterSales, changed: true }
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', 'company profile write access required')
    }
    throw error
  }
}
