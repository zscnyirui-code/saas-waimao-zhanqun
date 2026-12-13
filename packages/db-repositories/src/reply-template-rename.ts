// D3-07 / A2-02: this managed write does not change the inventory or SALES permissions.
import { AppError, toAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput, insertAuditLog } from './helpers.ts'

interface RenameInput {
  readonly templateId: string
  readonly expectedName: string
  readonly name: string
}

type InventoryItem = { id: string; name: string; purpose: string; language: string }

function checkedName(value: unknown): string {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (!trimmed || trimmed.length > 200 || trimmed.includes('\0') || /[\uD800-\uDFFF]/u.test(trimmed) || [...trimmed].length > 100) {
    throw new AppError('invalid_input', 'invalid reply template name')
  }
  return trimmed
}

/** Tenant and user IDs must come from the authenticated session. */
export async function renameManagedReplyTemplateInDb(db: Db, tenantId: string, userId: string, input: RenameInput): Promise<InventoryItem> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const templateId = assertUuidInput(input?.templateId, 'templateId')
  // Legacy inventory names can have surrounding spaces. Validate the trimmed length but compare the exact stored value.
  const { expectedName } = input
  checkedName(expectedName)
  const name = checkedName(input.name)

  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER' }, async (tx) => {
      const manager = await tx.query(
        `SELECT 1 FROM tenant t JOIN membership m ON m.tenant_id = t.id
          WHERE t.id = $1 AND t.status IN ('ACTIVE', 'ONBOARDING')
            AND m.user_id = $2 AND m.status = 'ACTIVE' AND m.role IN ('OWNER', 'ADMIN')
          FOR SHARE OF t, m`,
        [tenant, user],
      )
      if (!manager.rows.length) throw new AppError('forbidden', 'reply template management required')
      // Check the current role after any wait for the membership lock.
      const permission = await tx.query<{ allowed: boolean }>("SELECT app_member_can($1::uuid, 'inquiry.reply', 'write') AS allowed", [tenant])
      if (!permission.rows[0]?.allowed) throw new AppError('forbidden', 'reply template management required')

      const locked = await tx.query<InventoryItem>('SELECT id, name, purpose, language FROM reply_template WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [
        tenant,
        templateId,
      ])
      const current = locked.rows[0]
      if (!current) throw new AppError('not_found', 'reply template not found')
      if (current.name === name) return current
      if (current.name !== expectedName) throw new AppError('conflict', 'reply template name changed')

      const updated = await tx.query<InventoryItem>(
        'UPDATE reply_template SET name = $3 WHERE tenant_id = $1 AND id = $2 RETURNING id, name, purpose, language',
        [tenant, templateId, name],
      )
      const item = updated.rows[0]
      if (!item) throw new AppError('conflict', 'reply template not updated')
      await insertAuditLog(tx, {
        tenantId: tenant,
        actor: { type: 'USER', id: user },
        action: 'reply_template.rename',
        targetType: 'REPLY_TEMPLATE',
        targetId: item.id,
        metadata: {},
      })
      return item
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', 'reply template management required')
    }
    // Let the database arbitrate concurrent attempts to take the same tenant/language name.
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === '23505' &&
      'constraint' in error &&
      error.constraint === 'reply_template_name_uq'
    ) {
      throw new AppError('conflict', 'reply template already exists')
    }
    throw toAppError(error)
  }
}
