// E3-10 订单跟踪：已接受的报价转成订单（order_lite），生产中 → 已发货（运单号）→ 已完成。
// 尾款 = 报价总额减去同币种已到账的收款；测试模式的收款不算。
import { AppError } from '@platform/core'
import type { Db, Queryable } from '@platform/db'
import { z } from 'zod'
import { LIST_PAGE_SIZE, likeTerm } from '@/components/list-cap'
import { isValidUuid } from '@/server/api-http'
import type { AdminSession } from '@/server/session'

export const createOrderSchema = z.strictObject({ quoteId: z.string().refine(isValidUuid) })

export const advanceOrderSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('ship'),
    carrier: z.string().trim().min(1).max(100).optional(),
    trackingNumber: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9][A-Za-z0-9 ._/-]{2,63}$/),
    acknowledgeUnpaid: z.boolean().optional(),
  }),
  z.strictObject({ action: z.literal('complete') }),
  z.strictObject({ action: z.literal('cancel'), reason: z.string().trim().min(1).max(1000) }),
])

export interface OrderRow {
  /** 还没转订单的已接受报价为 null */
  orderId: string | null
  quoteId: string
  quoteNumber: string | null
  customer: string | null
  status: 'ACCEPTED' | 'IN_PRODUCTION' | 'SHIPPED' | 'COMPLETED' | 'CANCELLED'
  currency: string
  totalMinor: string
  outstandingMinor: string
  carrier: string | null
  trackingNumber: string | null
}

/** What left again for request `pr`: transfers the merchant sent back and provider refunds that succeeded */
export const SENT_BACK = `((SELECT coalesce(sum(b.amount_minor), 0) FROM bank_return b
   WHERE b.tenant_id = pr.tenant_id AND b.payment_request_id = pr.id AND b.currency = pr.currency)
 + (SELECT coalesce(sum(f.amount_minor), 0) FROM refund f
   WHERE f.tenant_id = pr.tenant_id AND f.payment_request_id = pr.id AND f.currency = pr.currency AND f.status = 'SUCCEEDED'))`

/**
 * What the merchant still holds of a settled request `pr`, never below zero or above the amount asked.
 * Returning only an overpayment leaves the request fully paid.
 */
export const KEPT = `greatest(0, least(pr.amount_minor, greatest(pr.amount_minor,
   (SELECT coalesce(sum(c.amount_minor), 0) FROM bank_transfer_claim c
     WHERE c.tenant_id = pr.tenant_id AND c.payment_request_id = pr.id AND c.status = 'ACCEPTED')) - ${SENT_BACK}))`

/** What has really arrived and stayed for quote `q`: same currency, never test money, net of money sent back */
export const PAID = `(SELECT coalesce(sum(${KEPT}), 0) FROM payment_request pr
   WHERE pr.tenant_id = q.tenant_id AND pr.quote_id = q.id AND pr.currency = q.currency
     AND pr.status = 'SUCCEEDED' AND pr.livemode IS DISTINCT FROM false)`

async function requirePermission(tx: Queryable, level: 'read' | 'write') {
  const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'quote.create', $1) AS allowed`, [level])
  if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission for orders')
}

const outstanding = (totalMinor: string, paidMinor: string) => {
  const rest = BigInt(totalMinor) - BigInt(paidMinor)
  return rest > 0n ? rest.toString() : '0'
}

/** One page of orders, newest first; `search` looks through all of them by quote number or buyer */
export async function listOrders(db: Db, session: AdminSession, search?: string, page = 1): Promise<{ orders: OrderRow[]; canWrite: boolean; total: number }> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await requirePermission(tx, 'read')
    const write = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'quote.create', 'write') AS allowed`)
    const res = await tx.query<{
      order_id: string | null
      quote_id: string
      number: string | null
      customer: string | null
      status: OrderRow['status']
      currency: string
      total_minor: string
      paid_minor: string
      carrier: string | null
      tracking_number: string | null
      total: number
    }>(
      `SELECT count(*) OVER ()::int AS total, o.id AS order_id, q.id AS quote_id, q.number,
              coalesce(nullif(concat_ws(' · ', coalesce(co.name, i.buyer_company), coalesce(c.name, i.buyer_name)), ''), c.email, i.buyer_email) AS customer,
              coalesce(o.status, 'ACCEPTED') AS status, q.currency, q.total_minor::text AS total_minor,
              ${PAID}::text AS paid_minor, o.carrier, o.tracking_number
         FROM quote q
         LEFT JOIN order_lite o ON o.tenant_id = q.tenant_id AND o.quote_id = q.id
         LEFT JOIN inquiry i ON i.tenant_id = q.tenant_id AND i.id = q.inquiry_id
         LEFT JOIN contact c ON c.tenant_id = q.tenant_id AND c.id = q.contact_id
         LEFT JOIN company co ON co.tenant_id = c.tenant_id AND co.id = c.company_id
        WHERE q.tenant_id = app_tenant_id() AND (q.status = 'ACCEPTED' OR o.id IS NOT NULL)
          AND ($1::text IS NULL OR q.number ILIKE $1 OR co.name ILIKE $1 OR c.name ILIKE $1 OR c.email ILIKE $1
               OR i.buyer_company ILIKE $1 OR i.buyer_name ILIKE $1 OR o.tracking_number ILIKE $1)
        ORDER BY coalesce(o.updated_at, q.updated_at) DESC, q.id
        LIMIT $2 OFFSET $3`,
      [likeTerm(search), LIST_PAGE_SIZE, (page - 1) * LIST_PAGE_SIZE],
    )
    return {
      canWrite: Boolean(write.rows[0]?.allowed),
      total: res.rows[0]?.total ?? 0,
      orders: res.rows.map((r) => ({
        orderId: r.order_id,
        quoteId: r.quote_id,
        quoteNumber: r.number,
        customer: r.customer,
        status: r.status,
        currency: r.currency,
        totalMinor: r.total_minor,
        outstandingMinor: outstanding(r.total_minor, r.paid_minor),
        carrier: r.carrier,
        trackingNumber: r.tracking_number,
      })),
    }
  })
}

async function audit(tx: Queryable, action: string, orderId: string) {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
     VALUES (app_tenant_id(), 'USER', app_user_id(), $1, 'ORDER', $2::uuid)`,
    [action, orderId],
  )
}

/** 已接受的报价转为订单。有尾款没到账时，发货前先给负责人、财务和报价创建人发一条站内提醒。 */
export async function createOrder(db: Db, session: AdminSession, quoteId: string): Promise<{ id: string }> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await requirePermission(tx, 'write')
    const quote = (
      await tx.query<{ status: string; total_minor: string; paid_minor: string; created_by: string | null; order_id: string | null }>(
        `SELECT q.status, q.total_minor::text AS total_minor, ${PAID}::text AS paid_minor, q.created_by,
                (SELECT o.id FROM order_lite o WHERE o.tenant_id = q.tenant_id AND o.quote_id = q.id) AS order_id
           FROM quote q WHERE q.tenant_id = app_tenant_id() AND q.id = $1::uuid`,
        [quoteId],
      )
    ).rows[0]
    if (!quote) throw new AppError('not_found', 'quote not found')
    if (quote.order_id) return { id: quote.order_id }
    if (quote.status !== 'ACCEPTED') throw new AppError('conflict', 'only an accepted quote can become an order')
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO order_lite (tenant_id, quote_id, created_by) VALUES (app_tenant_id(), $1::uuid, app_user_id()) RETURNING id`,
      [quoteId],
    )
    const id = inserted.rows[0]?.id
    if (!id) throw new AppError('conflict', 'failed to create the order')
    await audit(tx, 'order.create', id)
    if (outstanding(quote.total_minor, quote.paid_minor) !== '0') {
      await tx.query(
        `INSERT INTO notification (tenant_id, user_id, channel, template_key, payload, dedupe_key, status, event_type)
         SELECT app_tenant_id(), m.user_id, 'IN_APP', 'payment.balance_due', jsonb_build_object('order_id', $1::text),
                'order_balance_due:' || $1::text || ':' || m.user_id::text, 'DELIVERED', 'payment.balance_due'
           FROM membership m
          WHERE m.tenant_id = app_tenant_id() AND m.status = 'ACTIVE' AND (m.role IN ('OWNER', 'FINANCE') OR m.user_id = $2::uuid)`,
        [id, quote.created_by],
      )
    }
    return { id }
  })
}

export async function advanceOrder(db: Db, session: AdminSession, orderId: string, input: z.infer<typeof advanceOrderSchema>): Promise<{ status: string }> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await requirePermission(tx, 'write')
    const order = (
      await tx.query<{ status: string; total_minor: string; paid_minor: string }>(
        `SELECT o.status, q.total_minor::text AS total_minor, ${PAID}::text AS paid_minor
           FROM order_lite o JOIN quote q ON q.tenant_id = o.tenant_id AND q.id = o.quote_id
          WHERE o.tenant_id = app_tenant_id() AND o.id = $1::uuid
          FOR UPDATE OF o`,
        [orderId],
      )
    ).rows[0]
    if (!order) throw new AppError('not_found', 'order not found')
    if (input.action === 'ship') {
      if (order.status !== 'IN_PRODUCTION') throw new AppError('conflict', 'only an order in production can be shipped')
      if (outstanding(order.total_minor, order.paid_minor) !== '0' && !input.acknowledgeUnpaid)
        throw new AppError('conflict', 'the balance is unpaid: confirm before shipping')
      await tx.query(`UPDATE order_lite SET status = 'SHIPPED', carrier = $2, tracking_number = $3 WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [
        orderId,
        input.carrier ?? null,
        input.trackingNumber,
      ])
    } else if (input.action === 'cancel') {
      if (order.status !== 'IN_PRODUCTION') throw new AppError('conflict', 'only an order in production can be cancelled')
      // 只改订单状态：已收的钱不在这里退
      await tx.query(`UPDATE order_lite SET status = 'CANCELLED', cancel_reason = $2 WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [
        orderId,
        input.reason,
      ])
    } else {
      if (order.status !== 'SHIPPED') throw new AppError('conflict', 'only a shipped order can be completed')
      await tx.query(`UPDATE order_lite SET status = 'COMPLETED' WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [orderId])
    }
    await audit(tx, `order.${input.action}`, orderId)
    return { status: { ship: 'SHIPPED', complete: 'COMPLETED', cancel: 'CANCELLED' }[input.action] }
  })
}
