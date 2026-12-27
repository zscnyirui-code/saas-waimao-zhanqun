// D1 手工录入询盘（展会名片、电话）：直接落库，幂等；按分配规则定负责人，给其他经手成员发站内提醒；绝不给买家发任何消息。
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { autoAssignInquiryInTx } from '@platform/db-repositories/inquiry-auto-assignment'
import { z } from 'zod'
import type { AdminSession } from '@/server/session'

const optional = (schema: z.ZodString) => schema.optional()
export const manualInquirySchema = z.strictObject({
  idempotencyKey: z.uuid(),
  buyerName: z.string().trim().min(1).max(200),
  message: z.string().trim().min(1).max(20000),
  buyerEmail: optional(
    z
      .string()
      .trim()
      .toLowerCase()
      .max(320)
      .regex(/^[^@\s]+@[^@\s]+$/),
  ),
  buyerCompany: optional(z.string().trim().min(1).max(300)),
  buyerCountry: optional(
    z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/),
  ),
})

/** The in-app "new inquiry" notice website inquiries get, for everyone who handles this one except the person who typed it in. */
async function alertOthers(tx: Tx, inquiryId: string): Promise<void> {
  await tx.query(
    `INSERT INTO notification (tenant_id, user_id, template_key, payload, status, dedupe_key, event_type)
     SELECT m.tenant_id, m.user_id, 'inquiry.received', jsonb_strip_nulls(jsonb_build_object('inquiryId', i.id, 'country', i.buyer_country)),
            'DELIVERED', 'inquiry.received:' || i.id, 'inquiry.received'
       FROM inquiry i
       JOIN tenant t ON t.id = i.tenant_id
       JOIN membership m ON m.tenant_id = i.tenant_id AND m.status = 'ACTIVE' AND m.role IN ('OWNER', 'ADMIN', 'SALES')
      WHERE i.tenant_id = app_tenant_id() AND i.id = $1::uuid AND m.user_id <> app_user_id()
        AND (m.role <> 'SALES' OR NOT t.sales_sees_own_inquiries_only OR m.user_id IS NOT DISTINCT FROM i.assignee_id)
        -- whoever it was assigned to has the assignment notice (1412)
        AND m.user_id IS DISTINCT FROM i.assignee_id`,
    [inquiryId],
  )
}

/** The contact of this address. A new one keeps the typed company (a company of that name is reused); others stay as they are. */
async function keepContact(tx: Tx, input: z.infer<typeof manualInquirySchema>, email: string): Promise<string | null> {
  const added = await tx.query<{ id: string }>(
    `INSERT INTO contact (tenant_id, name, email, country, source) VALUES (app_tenant_id(), $1, $2, $3, 'MANUAL')
     ON CONFLICT (tenant_id, email) DO NOTHING RETURNING id`,
    [input.buyerName, email, input.buyerCountry ?? null],
  )
  const id = added.rows[0]?.id
  if (!id) {
    const kept = await tx.query<{ id: string }>('SELECT id FROM contact WHERE tenant_id = app_tenant_id() AND email = $1', [email])
    return kept.rows[0]?.id ?? null
  }
  if (input.buyerCompany) {
    await tx.query(
      `WITH found AS (SELECT c.id FROM company c WHERE c.tenant_id = app_tenant_id() AND lower(btrim(c.name)) = lower($2) ORDER BY c.created_at, c.id LIMIT 1),
            made AS (INSERT INTO company (tenant_id, name, country, source, created_by)
                     SELECT app_tenant_id(), $2, $3, 'MANUAL', app_user_id() WHERE NOT EXISTS (SELECT 1 FROM found) RETURNING id)
       UPDATE contact SET company_id = coalesce((SELECT id FROM found), (SELECT id FROM made)) WHERE tenant_id = app_tenant_id() AND id = $1::uuid`,
      [id, input.buyerCompany, input.buyerCountry ?? null],
    )
  }
  return id
}

export async function createManualInquiry(
  db: Db,
  session: AdminSession,
  input: z.infer<typeof manualInquirySchema>,
): Promise<{ readonly id: string; readonly created: boolean }> {
  const memberCtx = { tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' } as const
  const key = `manual:${input.idempotencyKey}`

  return db.asTenant(memberCtx, async (tx) => {
    const can = await tx.query<{ ok: boolean; own_only: boolean }>(
      `SELECT app_member_can(app_tenant_id(), 'inquiry.reply', 'write') AS ok,
              m.role = 'SALES' AND t.sales_sees_own_inquiries_only AS own_only
         FROM membership m JOIN tenant t ON t.id = m.tenant_id
        WHERE m.tenant_id = app_tenant_id() AND m.user_id = app_user_id() AND m.status = 'ACTIVE'`,
    )
    if (!can.rows[0]?.ok) throw new AppError('forbidden', 'insufficient permission to add an inquiry')

    const contactId = input.buyerEmail ? await keepContact(tx, input, input.buyerEmail) : null
    // A sales member who only sees their own inquiries keeps what they enter
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO inquiry (tenant_id, channel, idempotency_key, buyer_name, buyer_email, buyer_company, buyer_country, message, contact_id, assignee_id)
       VALUES (app_tenant_id(), 'MANUAL', $1, $2, $3, $4, $5, $6, $7::uuid, $8::uuid)
       ON CONFLICT (tenant_id, idempotency_key) DO NOTHING RETURNING id`,
      [
        key,
        input.buyerName,
        input.buyerEmail ?? null,
        input.buyerCompany ?? null,
        input.buyerCountry ?? null,
        input.message,
        contactId,
        can.rows[0].own_only ? session.userId : null,
      ],
    )
    const id = inserted.rows[0]?.id
    if (id) {
      await autoAssignInquiryInTx(tx, session.tenantId, id, { type: 'USER', id: session.userId })
      await alertOthers(tx, id)
      return { id, created: true }
    }
    const existing = await tx.query<{ id: string }>('SELECT id FROM inquiry WHERE tenant_id = app_tenant_id() AND idempotency_key = $1', [key])
    if (!existing.rows[0]) throw new AppError('conflict', 'this entry was already saved')
    return { id: existing.rows[0].id, created: false }
  })
}
