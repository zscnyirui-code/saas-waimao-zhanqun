// D3-07 / A2-02: manage literal template text, never render it or touch existing drafts.
import { AppError, toAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput, insertAuditLog } from './helpers.ts'

type TemplateContent = { id: string; subject: string | null; body: string }

interface ContentEdit {
  readonly templateId: string
  readonly expectedSubject: string | null
  readonly expectedBody: string
  readonly subject: string | null
  readonly body: string
}

const managerScope = `t.id = $1 AND t.status IN ('ACTIVE', 'ONBOARDING')
  AND m.user_id = $2 AND m.status = 'ACTIVE' AND m.role IN ('OWNER', 'ADMIN')`

const denied = () => new AppError('forbidden', 'reply template management required')
const missing = () => new AppError('not_found', 'reply template not found')

function contentError(error: unknown) {
  if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return denied()
  return toAppError(error)
}

// Match PostgreSQL length(text) in code points; reject values that cannot round-trip through UTF-8.
function validText(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= 2 * limit && !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value) && [...value].length <= limit
}

/** Tenant and user IDs must come from the authenticated session. Read permission and content in one snapshot. */
export async function getManagedReplyTemplateContentInDb(db: Db, tenantId: string, userId: string, templateId: string): Promise<TemplateContent> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const template = assertUuidInput(templateId, 'templateId')
  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const { rows } = await tx.query<TemplateContent | { id: null }>(
        `SELECT r.id, r.subject, r.body
           FROM tenant t JOIN membership m ON m.tenant_id = t.id
           LEFT JOIN reply_template r ON r.tenant_id = t.id AND r.id = $3
          WHERE ${managerScope} AND app_member_can(t.id, 'inquiry.reply', 'write')`,
        [tenant, user, template],
      )
      const row = rows[0]
      if (!row) throw denied()
      if (row.id === null) throw missing()
      return row
    })
  } catch (error) {
    throw contentError(error)
  }
}

/** Compare both fields literally, including surrounding whitespace and null versus an empty subject. */
export async function updateManagedReplyTemplateContentInDb(db: Db, tenantId: string, userId: string, input: ContentEdit): Promise<TemplateContent> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const template = assertUuidInput(input?.templateId, 'templateId')
  const { expectedSubject, expectedBody, subject, body } = input
  // A saved 0540 row must pass SQL btrim (space only). New text follows the stricter creation rule.
  if (
    (expectedSubject !== null && !validText(expectedSubject, 500)) ||
    (subject !== null && !validText(subject, 500)) ||
    !validText(expectedBody, 20000) ||
    !/[^ ]/.test(expectedBody) ||
    !validText(body, 20000) ||
    !body.trim()
  ) {
    throw new AppError('invalid_input', 'invalid reply template content')
  }

  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER' }, async (tx) => {
      const manager = await tx.query(`SELECT 1 FROM tenant t JOIN membership m ON m.tenant_id = t.id WHERE ${managerScope} FOR SHARE OF t, m`, [tenant, user])
      if (!manager.rows.length) throw denied()
      // As in rename, check the current permission after any wait for membership locks.
      const permission = await tx.query<{ allowed: boolean }>("SELECT app_member_can($1::uuid, 'inquiry.reply', 'write') AS allowed", [tenant])
      if (!permission.rows[0]?.allowed) throw denied()

      const locked = await tx.query<TemplateContent>('SELECT id, subject, body FROM reply_template WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [
        tenant,
        template,
      ])
      const current = locked.rows[0]
      if (!current) throw missing()
      if (current.subject !== expectedSubject || current.body !== expectedBody) throw new AppError('conflict', 'reply template content changed')
      if (current.subject === subject && current.body === body) return current

      const { rows } = await tx.query<TemplateContent>(
        'UPDATE reply_template SET subject = $3, body = $4 WHERE tenant_id = $1 AND id = $2 RETURNING id, subject, body',
        [tenant, template, subject, body],
      )
      const updated = rows[0]
      if (!updated) throw new AppError('conflict', 'reply template not updated')
      await insertAuditLog(tx, {
        tenantId: tenant,
        actor: { type: 'USER', id: user },
        action: 'reply_template.update_content',
        targetType: 'REPLY_TEMPLATE',
        targetId: updated.id,
        metadata: {},
      })
      return updated
    })
  } catch (error) {
    throw contentError(error)
  }
}

/** Text for putting into a reply: any member who may reply reads it; editing stays with managers. */
export async function readReplyTemplateForUseInDb(db: Db, tenantId: string, userId: string, templateId: string): Promise<TemplateContent> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const template = assertUuidInput(templateId, 'templateId')
  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const { rows } = await tx.query<TemplateContent | { id: null }>(
        `SELECT r.id, r.subject, r.body
           FROM (SELECT 1 WHERE app_member_can($1::uuid, 'inquiry.reply', 'write')) AS permitted
           LEFT JOIN reply_template r ON r.tenant_id = $1 AND r.id = $2`,
        [tenant, template],
      )
      const row = rows[0]
      if (!row) throw denied()
      if (row.id === null) throw missing()
      return row
    })
  } catch (error) {
    throw contentError(error)
  }
}
