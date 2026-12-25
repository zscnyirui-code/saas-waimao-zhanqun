// D3-07 / A2-02: managed creation and deletion. Existing SALES inventory and SQL paths are unchanged.
import { AppError, toAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput, insertAuditLog } from './helpers.ts'

const purposes = new Set(['FIRST_REPLY', 'QUOTE_FOLLOW_UP', 'SAMPLE_CONFIRMATION', 'PAYMENT_REMINDER', 'OTHER'])
const languagePattern = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/

interface TemplateInput {
  readonly purpose: string
  readonly name: string
  readonly language: string
  readonly subject?: string | null
  readonly body: string
}

type InventoryItem = { id: string; name: string; purpose: string; language: string }

// SQL 0540 counts Unicode code points. Reject NUL and lone surrogates before UTF-8 encoding.
function validText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= 2 * max && !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value) && [...value].length <= max
}

/** Tenant and user come from the trusted session. Subject and body are literal text, never evaluated or sent. */
export async function createManagedReplyTemplateInDb(db: Db, tenantId: string, userId: string, input: TemplateInput): Promise<InventoryItem> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  if (!input || typeof input.name !== 'string') throw new AppError('invalid_input', 'template name required')
  const { purpose, language, body, subject = null } = input
  const name = input.name.trim()
  if (
    !purposes.has(purpose) ||
    typeof language !== 'string' ||
    !languagePattern.test(language) ||
    !name ||
    !validText(name, 100) ||
    (subject !== null && !validText(subject, 500)) ||
    !validText(body, 20000) ||
    !body.trim()
  ) {
    throw new AppError('invalid_input', 'invalid reply template')
  }

  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER' }, async (tx) => {
      // Hold membership and tenant status stable through both the insert and audit.
      const allowed = await tx.query(
        `SELECT 1 FROM tenant t JOIN membership m ON m.tenant_id = t.id
          WHERE t.id = $1 AND t.status IN ('ACTIVE', 'ONBOARDING')
            AND m.user_id = $2 AND m.status = 'ACTIVE' AND m.role IN ('OWNER', 'ADMIN')
            AND app_member_can(t.id, 'inquiry.reply', 'write')
          FOR SHARE OF t, m`,
        [tenant, user],
      )
      if (!allowed.rows.length) throw new AppError('forbidden', 'reply template management required')

      const { rows } = await tx.query<InventoryItem>(
        `INSERT INTO reply_template (tenant_id, purpose, name, language, subject, body, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT ON CONSTRAINT reply_template_name_uq DO NOTHING
         RETURNING id, name, purpose, language`,
        [tenant, purpose, name, language, subject, body, user],
      )
      const item = rows[0]
      if (!item) throw new AppError('conflict', 'reply template already exists')
      await insertAuditLog(tx, {
        tenantId: tenant,
        actor: { type: 'USER', id: user },
        action: 'reply_template.create',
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
    throw toAppError(error)
  }
}

/** Drafts keep their own text; the database only clears their link to the deleted template. */
export async function deleteManagedReplyTemplateInDb(db: Db, tenantId: string, userId: string, templateId: string): Promise<void> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const template = assertUuidInput(templateId, 'templateId')
  try {
    await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER' }, async (tx) => {
      const allowed = await tx.query(
        `SELECT 1 FROM tenant t JOIN membership m ON m.tenant_id = t.id
          WHERE t.id = $1 AND t.status IN ('ACTIVE', 'ONBOARDING')
            AND m.user_id = $2 AND m.status = 'ACTIVE' AND m.role IN ('OWNER', 'ADMIN')
            AND app_member_can(t.id, 'inquiry.reply', 'write')
          FOR SHARE OF t, m`,
        [tenant, user],
      )
      if (!allowed.rows.length) throw new AppError('forbidden', 'reply template management required')
      const { rows } = await tx.query('DELETE FROM reply_template WHERE tenant_id = $1 AND id = $2 RETURNING id', [tenant, template])
      if (!rows.length) throw new AppError('not_found', 'reply template not found')
      await insertAuditLog(tx, {
        tenantId: tenant,
        actor: { type: 'USER', id: user },
        action: 'reply_template.delete',
        targetType: 'REPLY_TEMPLATE',
        targetId: template,
        metadata: {},
      })
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', 'reply template management required')
    }
    throw toAppError(error)
  }
}
