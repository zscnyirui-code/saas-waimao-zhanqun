// D2-06 / A2-02 / A2-06. Tenant and user IDs must come from the authenticated member session.
import { AppError, toAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput, insertAuditLog, toJsonbParam } from './helpers.ts'

export interface OwnInquiryTags {
  readonly id: string
  readonly tags: readonly string[]
}

interface TagEdit {
  readonly expectedTags: readonly string[]
  readonly tags: readonly string[]
}

const denied = () => new AppError('forbidden', 'assigned inquiry access required')
const invalid = () => new AppError('invalid_input', 'invalid inquiry tags')

// 0510 counts code points including separators, not UTF-16 units. Copy before awaiting the transaction.
function checkedTags(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 20) throw invalid()
  const tags: string[] = []
  let length = Math.max(0, value.length - 1)
  for (const tag of value) {
    if (typeof tag !== 'string' || !tag || tag.length > 1600 || tag.includes('\0') || /[\uD800-\uDFFF]/u.test(tag)) throw invalid()
    length += [...tag].length
    if (length > 800) throw invalid()
    tags.push(tag)
  }
  return tags
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((tag, index) => tag === b[index])

const assigned = `FROM tenant t
  JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'
  JOIN inquiry i ON i.tenant_id = t.id AND i.id = $3 AND i.assignee_id = m.user_id
 WHERE t.id = $1 AND t.status IN ('ACTIVE', 'ONBOARDING') AND NOT i.is_test AND i.status <> 'SPAM'`

async function accessTags(db: Db, tenantId: string, userId: string, inquiryId: string, edit?: TagEdit): Promise<OwnInquiryTags> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const inquiry = assertUuidInput(inquiryId, 'inquiryId')
  const ids = [tenant, user, inquiry]
  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER', readOnly: !edit }, async (tx) => {
      if (edit) {
        // Serialize editors and stabilize assignment, membership and tenant. Check permissions in a fresh snapshot after any wait.
        const lock = await tx.query(`SELECT 1 ${assigned} FOR SHARE OF t, m FOR NO KEY UPDATE OF i`, ids)
        if (!lock.rowCount) throw denied()
      }
      const { rows } = await tx.query<OwnInquiryTags>(
        `SELECT i.id, to_jsonb(i.tags) AS tags ${assigned}
          AND app_member_can(t.id, 'inquiry.view', 'read') AND app_member_can(t.id, 'inquiry.reply', 'write')`,
        ids,
      )
      const current = rows[0]
      if (!current) throw denied()
      if (!edit) return current
      // Compare under the inquiry row lock, including on retries that already match the desired value.
      if (!same(current.tags, edit.expectedTags)) throw new AppError('conflict', 'inquiry tags changed')
      if (same(current.tags, edit.tags)) return current

      const updated = await tx.query<OwnInquiryTags>(
        `UPDATE inquiry SET tags = ARRAY(SELECT jsonb_array_elements_text($4::jsonb))
          WHERE tenant_id = $1 AND assignee_id = $2 AND id = $3
          RETURNING id, to_jsonb(tags) AS tags`,
        [...ids, toJsonbParam(edit.tags)],
      )
      if (!updated.rows[0]) throw denied()
      await tx.query(
        `INSERT INTO inquiry_event (tenant_id, actor_id, inquiry_id, type, actor_type, payload)
         VALUES ($1, $2, $3, 'TAGS_CHANGED', 'USER', '{}'::jsonb)`,
        ids,
      )
      await insertAuditLog(tx, {
        tenantId: tenant,
        actor: { type: 'USER', id: user },
        action: 'inquiry.tags_changed',
        targetType: 'INQUIRY',
        targetId: inquiry,
        metadata: {},
      })
      return updated.rows[0]
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') throw denied()
    throw toAppError(error)
  }
}

export async function getOwnInquiryTagsInDb(db: Db, tenantId: string, userId: string, inquiryId: string): Promise<OwnInquiryTags> {
  return accessTags(db, tenantId, userId, inquiryId)
}

export async function setOwnInquiryTagsInDb(
  db: Db,
  tenantId: string,
  userId: string,
  input: TagEdit & { readonly inquiryId: string },
): Promise<OwnInquiryTags> {
  const expectedTags = checkedTags(input?.expectedTags)
  const tags = checkedTags(input?.tags)
  return accessTags(db, tenantId, userId, input.inquiryId, { expectedTags, tags })
}
