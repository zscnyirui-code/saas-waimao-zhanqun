// @vitest-environment happy-dom
// E3-10 order tracking: an order in production can be cancelled with a reason (order_lite: "生产中可取消（要写原因）").
// Real migrations, the `admin` database entry, the route handler, and the order list the merchant uses.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const state = vi.hoisted(() => ({ session: null as unknown, getDb: vi.fn(), refresh: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: state.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => state.session }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: state.refresh }) }))

import { POST as advance } from '@/app/api/merchant/orders/[orderId]/route'
import { POST as create, GET as list } from '@/app/api/merchant/orders/route'
import en from '@/app/quotes/orders/messages.en.json'
import { OrderList } from '@/app/quotes/orders/order-list'
import { approveAndSendMerchantQuote, createMerchantQuoteDraft } from '@/server/merchant-quotes-payments'
import type { OrderRow } from '@/server/order-tracking'

const ORIGIN = 'https://admin.neutral-host.test'
const REASON = 'Buyer withdrew the order'

/** happy-dom drops the Origin header from its own Request, so the handler gets the parts it reads. */
const request = (path: string, text: string) =>
  ({
    url: `${ORIGIN}${path}`,
    headers: new Map([
      ['origin', ORIGIN],
      ['content-type', 'application/json'],
    ]),
    body: new Response(text).body,
  }) as unknown as Request

describe('E3-10 cancelling an order', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let root: Root | undefined
  const who = (slug: string) => ({ tenantId: '', userId: '', tenantSlug: slug })
  const owner = who('cancel-one')
  const editor = who('cancel-one')
  const other = who('cancel-two')

  const asPlatform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const step = async (as: typeof owner, orderId: string, body: unknown) => {
    state.session = as
    return advance(request(`/api/merchant/orders/${orderId}`, JSON.stringify(body)), { params: Promise.resolve({ orderId }) })
  }
  const stored = async (orderId: string) =>
    (
      await asPlatform<{ status: string; reason: string | null; cancelled: boolean; audits: number }>(
        `SELECT status, cancel_reason AS reason, cancelled_at IS NOT NULL AS cancelled,
                (SELECT count(*)::int FROM audit_log a WHERE a.tenant_id = o.tenant_id AND a.target_id = o.id AND a.action = 'order.cancel') AS audits
           FROM order_lite o WHERE id = $1`,
        [orderId],
      )
    )[0]
  const listed = async (as: typeof owner) => {
    state.session = as
    return ((await (await list()).json()) as { orders: OrderRow[] }).orders
  }

  /** A quote the buyer accepted, already turned into an order in production. */
  async function orderInProduction(): Promise<string> {
    const quoteId = (
      await createMerchantQuoteDraft(db, owner, { currency: 'EUR', lines: [{ description: 'Brass valve', quantity: '500', unitPriceMinor: '420' }] })
    ).id
    const token = (await approveAndSendMerchantQuote(db, owner, quoteId)).buyerViewToken
    await createEntryDb(tdb.appDriver, 'edge').asPublic({ tenantId: owner.tenantId }, async (tx) => {
      await tx.query(`SELECT set_config('app.buyer_token', $1, true)`, [token])
      await tx.query(`UPDATE quote SET status = 'ACCEPTED' WHERE id = $1::uuid`, [quoteId])
    })
    state.session = owner
    const res = await create(request('/api/merchant/orders', JSON.stringify({ quoteId })))
    expect(res.status).toBe(200)
    return ((await res.json()) as { id: string }).id
  }

  async function show(orders: OrderRow[], canWrite: boolean) {
    const host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    const rows = orders.map((o) => ({ ...o, total: 'EUR 2,100.00', outstanding: 'EUR 2,100.00' }))
    await act(async () => root?.render(h(OrderList, { orders: rows, canWrite, copy: en })))
    return host
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    state.getDb.mockResolvedValue(db)
    for (const [member, role] of [
      [owner, 'OWNER'],
      [editor, 'EDITOR'],
      [other, 'OWNER'],
    ] as const) {
      const [t] = await asPlatform<{ id: string }>(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, 'Example Co', '示例', 'VN', 'lighting', '1.0', 'ACTIVE') ON CONFLICT (slug) DO UPDATE SET slug = EXCLUDED.slug RETURNING id`,
        [member.tenantSlug],
      )
      const [u] = await asPlatform<{ id: string }>(`INSERT INTO user_account (email, display_name, email_verified_at) VALUES ($1, $1, now()) RETURNING id`, [
        `${role}@${member.tenantSlug}.test`,
      ])
      member.tenantId = t?.id ?? ''
      member.userId = u?.id ?? ''
      await asPlatform(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [member.tenantId, member.userId, role])
    }
  }, 180_000)
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = undefined
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })
  afterAll(async () => {
    await tdb?.close()
  })

  it('stores the cancellation and its reason once, however often the request is repeated', async () => {
    const orderId = await orderInProduction()
    const first = await step(owner, orderId, { action: 'cancel', reason: REASON })
    expect(first.status).toBe(200)
    expect(await first.json()).toMatchObject({ status: 'CANCELLED' })
    for (let i = 0; i < 3; i++) expect((await step(owner, orderId, { action: 'cancel', reason: 'Another reason' })).status).toBe(409)
    expect(await stored(orderId)).toEqual({ status: 'CANCELLED', reason: REASON, cancelled: true, audits: 1 })
    expect((await listed(owner)).find((o) => o.orderId === orderId)?.status).toBe('CANCELLED')
    // a cancelled order cannot be shipped
    expect((await step(owner, orderId, { action: 'ship', trackingNumber: 'DHL 123456', acknowledgeUnpaid: true })).status).toBe(409)
  })

  it('refuses a missing reason, another workspace and a role without order rights, and changes nothing', async () => {
    const orderId = await orderInProduction()
    for (const body of [{ action: 'cancel' }, { action: 'cancel', reason: '   ' }, { action: 'cancel', reason: 'x'.repeat(1001) }]) {
      expect((await step(owner, orderId, body)).status).toBe(400)
    }
    expect((await step(other, orderId, { action: 'cancel', reason: REASON })).status).toBe(404)
    expect((await step(editor, orderId, { action: 'cancel', reason: REASON })).status).toBe(403)
    expect(await stored(orderId)).toEqual({ status: 'IN_PRODUCTION', reason: null, cancelled: false, audits: 0 })
  })

  it('refuses to cancel an order that has already shipped', async () => {
    const orderId = await orderInProduction()
    expect((await step(owner, orderId, { action: 'ship', trackingNumber: 'DHL 123456', acknowledgeUnpaid: true })).status).toBe(200)
    expect((await step(owner, orderId, { action: 'cancel', reason: REASON })).status).toBe(409)
    expect(await stored(orderId)).toEqual({ status: 'SHIPPED', reason: null, cancelled: false, audits: 0 })
  })

  it('lets the merchant cancel from the order list, only while the order is in production', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const orderId = await orderInProduction()
    const order = (await listed(owner)).find((o) => o.orderId === orderId) as OrderRow
    const fetchSpy = vi.fn(async (url: string, init: RequestInit) => advance(request(url, String(init.body)), { params: Promise.resolve({ orderId }) }))
    vi.stubGlobal('fetch', fetchSpy)

    const host = await show([order], true)
    const reason = host.querySelector<HTMLInputElement | HTMLTextAreaElement>('[name="cancelReason"]')
    expect(reason, 'the order in production has no field for a cancellation reason').not.toBeNull()
    await act(async () => {
      const proto = reason instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(reason, REASON)
      reason?.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      reason?.closest('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await vi.waitFor(async () => expect((await stored(orderId))?.status).toBe('CANCELLED'))
    expect((await stored(orderId))?.reason).toBe(REASON)
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    const others = await show(
      [
        { ...order, status: 'SHIPPED' },
        { ...order, quoteId: 'q2', status: 'CANCELLED' },
      ],
      true,
    )
    expect(others.querySelector('[name="cancelReason"]')).toBeNull()
    const readOnly = await show([order], false)
    expect(readOnly.querySelector('[name="cancelReason"]')).toBeNull()
  })
})
