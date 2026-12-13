// D2-02 / D1-02: only the buyer's explicit selections, not inferred product IDs or today's catalog.
import { AppError, toAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

type OwnInquiryItem = {
  readonly id: string
  readonly productId: string | null
  readonly productName: string
  readonly quantity: string | null
  readonly unit: string | null
}

type ItemRow = { visible: boolean; id: null } | (OwnInquiryItem & { visible: true; position: number })
const pageSize = 20
const denied = () => new AppError('forbidden', 'inquiry view and reply access required')

// Only a sort key. Each page independently checks the current assignment and rights.
function decodeCursor(after: string | null) {
  if (after === null) return null
  if (typeof after !== 'string' || after.length > 64) throw new AppError('invalid_input', 'invalid inquiry item cursor')
  const bytes = Buffer.from(after, 'base64url')
  const [version, position, id, extra] = bytes.toString('utf8').split('|')
  if (bytes.toString('base64url') !== after || version !== 'v1' || extra !== undefined || !position || !/^(0|[1-9]\d?)$/.test(position)) {
    throw new AppError('invalid_input', 'invalid inquiry item cursor')
  }
  return { position: Number(position), id: assertUuidInput(id, 'after') }
}

/** Tenant and user must come from the authenticated member session. */
export async function listOwnInquiryItemsInDb(
  db: Db,
  tenantId: string,
  userId: string,
  inquiryId: string,
  options: { after?: string | null } = {},
): Promise<{ readonly items: readonly OwnInquiryItem[]; readonly nextCursor: string | null } | null> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const inquiry = assertUuidInput(inquiryId, 'inquiryId')
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new AppError('invalid_input', 'page options required')
  const cursor = decodeCursor(options.after ?? null)

  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // Separate no permission (no row), no assignment (visible=false) and an empty page (NULL item).
      const { rows } = await tx.query<ItemRow>(
        `SELECT i.id IS NOT NULL AS visible, it.id, it.position, it.product_id AS "productId",
                it.product_name AS "productName", it.quantity::text AS quantity, it.unit
           FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'
           LEFT JOIN inquiry i ON i.tenant_id = t.id AND i.id = $3 AND i.assignee_id = m.user_id
             AND NOT i.is_test AND i.status <> 'SPAM'
           LEFT JOIN inquiry_item it ON it.tenant_id = i.tenant_id AND it.inquiry_id = i.id
             AND ($4::smallint IS NULL OR (it.position, it.id) > ($4, $5::uuid))
          WHERE t.id = $1 AND t.status IN ('ACTIVE', 'ONBOARDING')
            AND app_member_can(t.id, 'inquiry.view', 'read')
            AND app_member_can(t.id, 'inquiry.reply', 'write')
          ORDER BY it.position ASC, it.id ASC
          LIMIT $6`,
        [tenant, user, inquiry, cursor?.position ?? null, cursor?.id ?? null, pageSize + 1],
      )
      if (!rows[0]) throw denied()
      if (!rows[0].visible) return null
      const items: OwnInquiryItem[] = []
      let nextCursor: string | null = null
      for (const row of rows.slice(0, pageSize)) {
        if (row.id === null) continue
        const { id, productId, productName, quantity, unit } = row
        items.push({ id, productId, productName, quantity, unit })
        if (items.length === pageSize && rows.length > pageSize) {
          nextCursor = Buffer.from(`v1|${row.position}|${id}`).toString('base64url')
        }
      }
      return { items, nextCursor }
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') throw denied()
    throw toAppError(error)
  }
}
