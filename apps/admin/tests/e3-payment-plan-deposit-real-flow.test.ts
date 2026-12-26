// @vitest-environment happy-dom
// E3-01 付款计划：由报价生成定金（比例可设）与尾款。The merchant sets the deposit percentage in the create dialog on /payments;
// the dialog's request goes through the real route handler into the migrated database.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const state = vi.hoisted(() => ({ session: null as unknown, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: state.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => state.session }))

import { POST as createRequest, GET as listRequests } from '@/app/api/payment-requests/route'
import type { PaymentWorkbenchSnapshot } from '@/components/sales/payment-model'
import { PaymentRequestsWorkbench } from '@/components/sales/payment-requests-workbench'
import { approveAndSendMerchantQuote, createMerchantQuoteDraft, listMerchantQuotesAndPayments } from '@/server/merchant-quotes-payments'

const ORIGIN = 'https://admin.neutral-host.test'

/** happy-dom drops the Origin header from its own Request, so the handler gets the parts it reads. */
const request = (text: string) =>
  ({
    url: `${ORIGIN}/api/payment-requests`,
    headers: new Map([
      ['origin', ORIGIN],
      ['content-type', 'application/json'],
    ]),
    body: new Response(text).body,
  }) as unknown as Request

describe('E3-01 deposit and balance from a quote', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let root: Root | undefined
  const owner = { tenantId: '', userId: '', tenantSlug: 'plan-one' }
  const other = { tenantId: '', userId: '', tenantSlug: 'plan-two' }
  const posted: string[] = []

  const asPlatform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const plans = async (quoteId: string) =>
    (
      await asPlatform<{ milestones: { seq: number; kind: string; amount_minor: number }[] }>('SELECT milestones FROM payment_plan WHERE quote_id = $1', [
        quoteId,
      ])
    ).map((p) => p.milestones.map((m) => [m.seq, m.kind, m.amount_minor]))
  const requests = async (quoteId: string) =>
    (
      await asPlatform<{ seq: number; kind: string; amount: string }>(
        'SELECT milestone_seq AS seq, milestone_kind AS kind, amount_minor::text AS amount FROM payment_request WHERE quote_id = $1 ORDER BY milestone_seq',
        [quoteId],
      )
    ).map((r) => [r.seq, r.kind, r.amount])

  /** A sent quote of USD 1,000.01, so that a 30% deposit does not divide evenly. */
  async function sentQuote(who = owner): Promise<string> {
    const { id } = await createMerchantQuoteDraft(db, who, {
      currency: 'USD',
      lines: [{ description: 'LED panel', quantity: '1', unitPriceMinor: '100001' }],
    })
    await approveAndSendMerchantQuote(db, who, id)
    return id
  }

  async function openDialog(quoteId: string, locale: 'en' | 'zh-CN' = 'en'): Promise<void> {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    posted.length = 0
    state.session = owner
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return listRequests(request(''))
      posted.push(String(init.body))
      return createRequest(request(String(init.body)))
    })
    const all = (await listMerchantQuotesAndPayments(db, owner as never)) as unknown as PaymentWorkbenchSnapshot
    const snapshot = { ...all, quotes: all.quotes?.filter((q) => q.id === quoteId) }
    const host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root?.render(h(PaymentRequestsWorkbench, { locale, initialSnapshot: snapshot })))
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-payments-action="open-create"]')?.click())
    expect(document.querySelector<HTMLSelectElement>('select[name="quoteId"]')?.value).toBe(quoteId)
  }

  const percent = () => document.querySelector<HTMLInputElement>('input[name="depositPercent"]')
  async function type(value: string) {
    const input = percent()
    expect(input, 'the create dialog has no field for the deposit percentage').not.toBeNull()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
      input?.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const submit = () => act(async () => document.querySelector<HTMLButtonElement>('button[data-payments-action="submit-create"]')?.click())

  /** Waits until the submitted request has been answered: an alert is shown, or the dialog has closed. */
  const settled = async () => {
    await vi.waitFor(() => expect(posted).toHaveLength(1))
    await vi.waitFor(async () => {
      await act(async () => {})
      const alert = document.querySelector('dialog [role="alert"]')
      expect(alert !== null || document.querySelector('dialog')?.open !== true).toBe(true)
    })
  }

  /** Milestones as the dialog sends them. */
  const splitAt = (deposit: number) => [
    { seq: 1, kind: 'DEPOSIT', label: '30% deposit', amountMinor: String(deposit) },
    { seq: 2, kind: 'BALANCE', label: '70% balance', amountMinor: String(100001 - deposit) },
  ]
  let keys = 0
  /** A create request sent straight to the route, as `who`, with a fresh idempotency key. */
  async function send(who: typeof owner, quoteId: string, extra: Record<string, unknown> = {}) {
    state.session = who
    const link = (await asPlatform<{ id: string }>(`SELECT id FROM payment_link WHERE label = 'Link'`))[0]?.id
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString()
    const body = { quoteId, method: 'PAYMENT_LINK', paymentLinkId: link, expiresAt, idempotencyKey: `direct-key-${String(++keys).padStart(8, '0')}`, ...extra }
    return createRequest(request(JSON.stringify(body)))
  }
  async function sendOk(quoteId: string, extra: Record<string, unknown> = {}): Promise<string> {
    const res = await send(owner, quoteId, extra)
    expect(res.status).toBe(201)
    return ((await res.json()) as { paymentRequest: { id: string } }).paymentRequest.id
  }
  /** What the void action stores; the action itself needs a second-factor code. */
  const voidRequest = (requestId: string) =>
    db.asTenant({ ...owner, actor: 'MEMBER' }, (tx) => tx.query(`UPDATE payment_request SET status = 'EXPIRED' WHERE id = $1::uuid`, [requestId]))
  /** Everything a create request can write for the workspace. */
  const written = async (quoteId: string) => ({
    plans: await plans(quoteId),
    requests: await requests(quoteId),
    links: await asPlatform('SELECT count(*)::int AS n FROM payment_link'),
    audits: await asPlatform(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'payment_request.create'`),
  })

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    state.getDb.mockResolvedValue(db)
    await asPlatform(`INSERT INTO payment_link_domain (host, provider_label) VALUES ('buy.stripe.com', 'Stripe') ON CONFLICT DO NOTHING`)
    for (const member of [owner, other]) {
      const [t] = await asPlatform<{ id: string }>(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, 'Example Co', '示例', 'VN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        [member.tenantSlug],
      )
      const [u] = await asPlatform<{ id: string }>(`INSERT INTO user_account (email, display_name, email_verified_at) VALUES ($1, $1, now()) RETURNING id`, [
        `owner@${member.tenantSlug}.test`,
      ])
      member.tenantId = t?.id ?? ''
      member.userId = u?.id ?? ''
      await asPlatform(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [member.tenantId, member.userId])
    }
    // the only way to collect in this workspace is a payment link, so the dialog preselects it
    await db.asTenant({ ...owner, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `INSERT INTO payment_link (tenant_id, kind, label, url, created_by) VALUES (app_tenant_id(), 'URL', 'Link', 'https://buy.stripe.com/plan', app_user_id())`,
      ),
    )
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

  it('asks for the whole amount when no percentage is given', async () => {
    const quoteId = await sentQuote()
    await openDialog(quoteId)
    await submit()
    await vi.waitFor(async () => expect(await requests(quoteId)).toEqual([[1, 'DEPOSIT', '100001']]))
  })

  it('splits the quote into a 30% deposit and a balance that add up to the total, once', async () => {
    const quoteId = await sentQuote()
    await openDialog(quoteId)
    await type('30')
    await submit()
    await vi.waitFor(async () => expect(await requests(quoteId)).toEqual([[1, 'DEPOSIT', '30000']]))
    const split = [
      [
        [1, 'DEPOSIT', 30000],
        [2, 'BALANCE', 70001],
      ],
    ]
    expect(await plans(quoteId)).toEqual(split)

    // the same request again, and from another workspace, changes nothing
    const body = posted[0] ?? ''
    for (let i = 0; i < 3; i++) await createRequest(request(body))
    state.session = other
    expect((await createRequest(request(body))).status).toBe(404)
    expect(await plans(quoteId)).toEqual(split)
    expect(await requests(quoteId)).toEqual([[1, 'DEPOSIT', '30000']])
  })

  it('collects the balance from the stored plan and no longer offers a percentage', async () => {
    const quoteId = await sentQuote()
    await openDialog(quoteId)
    await type('30')
    await submit()
    await vi.waitFor(async () => expect(await requests(quoteId)).toHaveLength(1))
    await act(async () => root?.unmount())
    document.body.innerHTML = ''

    await openDialog(quoteId)
    expect(percent()).toBeNull()
    const seq = document.querySelector<HTMLSelectElement>('select[name="milestoneSeq"]')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(seq, '2')
      seq?.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await submit()
    await vi.waitFor(async () =>
      expect(await requests(quoteId)).toEqual([
        [1, 'DEPOSIT', '30000'],
        [2, 'BALANCE', '70001'],
      ]),
    )
  })

  it.each([
    ['en', /payment plan/i, 'An active payment request already exists'],
    ['zh-CN', /付款计划/, '已存在有效收款请求'],
  ] as const)('keeps the dialog open and says in %s that the quote already has another plan', async (locale, says, wrongReason) => {
    const quoteId = await sentQuote()
    await openDialog(quoteId, locale) // no plan yet, so the page offers the percentage
    // meanwhile a colleague asks for the whole amount and voids it: the 100% plan stays active
    await voidRequest(await sendOk(quoteId))
    const before = await written(quoteId)
    expect(before.plans).toEqual([[[1, 'DEPOSIT', 100001]]])

    await type('30')
    await submit()
    await vi.waitFor(() => expect(posted).toHaveLength(1))
    // either outcome has settled once the submit button is usable again or the dialog is closed
    await vi.waitFor(async () => {
      await act(async () => {})
      const alert = document.querySelector('dialog [role="alert"]')
      expect(alert !== null || document.querySelector('dialog')?.open !== true).toBe(true)
    })
    expect(await written(quoteId)).toEqual(before)
    expect(document.querySelector('dialog')?.open).toBe(true)
    const alert = document.querySelector('dialog [role="alert"]')?.textContent ?? ''
    expect(alert).toMatch(says)
    expect(alert).not.toContain(wrongReason) // no request is active here
  })

  it.each([
    ['en', /payment plan.*changed/i],
    ['zh-CN', /付款计划.*(变|改)/],
  ] as const)('does not use a split stored since the page was loaded for an empty field, and says so in %s', async (locale, says) => {
    const quoteId = await sentQuote()
    const foreignQuoteId = await sentQuote(other)
    await openDialog(quoteId, locale) // no plan yet: the empty field means the whole amount
    // meanwhile a colleague stores a 30/70 plan and voids its deposit request
    await voidRequest(await sendOk(quoteId, { planMilestones: splitAt(30000) }))
    const before = await written(quoteId)
    expect(before.requests).toEqual([[1, 'DEPOSIT', '30000']])

    expect(percent()?.value).toBe('')
    await submit()
    await settled()
    expect(await written(quoteId)).toEqual(before)
    expect(document.querySelector('dialog')?.open).toBe(true)
    expect(document.querySelector('dialog [role="alert"]')?.textContent ?? '').toMatch(says)

    // the same request sent again is refused every time
    for (let i = 0; i < 3; i++) expect((await createRequest(request(posted[0] ?? ''))).status).toBe(409)
    expect(await written(quoteId)).toEqual(before)

    // the quote of another workspace has no plan and can still be collected in full
    expect(await plans(foreignQuoteId)).toEqual([])
    const link = { paymentLinkId: undefined, paymentLinkUrl: 'https://buy.stripe.com/other', paymentLinkLabel: 'Other' }
    expect((await send(other, foreignQuoteId, link)).status).toBe(201)
    expect(await plans(foreignQuoteId)).toEqual([[[1, 'DEPOSIT', 100001]]])
    expect(await requests(foreignQuoteId)).toEqual([[1, 'DEPOSIT', '100001']])
    expect(await plans(quoteId)).toEqual(before.plans)
  })

  it.each([
    ['no plan is stored', false, 1],
    ['a 100% plan was stored since and its request voided', true, 2],
  ])('asks for the whole amount once for an empty field when %s', async (_name, stored, count) => {
    const quoteId = await sentQuote()
    await openDialog(quoteId)
    if (stored) await voidRequest(await sendOk(quoteId))
    expect(percent()?.value).toBe('')
    await submit()
    await settled()
    expect(document.querySelector('dialog [role="alert"]')).toBeNull()
    const whole = Array.from({ length: count }, () => [1, 'DEPOSIT', '100001'])
    expect(await requests(quoteId)).toEqual(whole)
    expect(await plans(quoteId)).toEqual([[[1, 'DEPOSIT', 100001]]])

    // the same request sent again adds nothing
    for (let i = 0; i < 3; i++) await createRequest(request(posted[0] ?? ''))
    expect(await requests(quoteId)).toEqual(whole)
  })

  it.each([
    ['a split against a stored 100% plan', undefined, { planMilestones: splitAt(30000) }],
    ['another split', splitAt(30000), { planMilestones: splitAt(50000) }],
    ['another split, for the free balance milestone', splitAt(30000), { planMilestones: splitAt(50000), milestoneSeq: 2 }],
    ['100% against a stored split', splitAt(30000), { planMilestones: [{ seq: 1, kind: 'DEPOSIT', label: 'All', amountMinor: '100001' }] }],
    ['the same amounts as other kinds', splitAt(30000), { planMilestones: splitAt(30000).map((m) => ({ ...m, kind: 'CUSTOM' })) }],
  ])('refuses %s with 409 every time and writes nothing', async (_name, stored, sent) => {
    const quoteId = await sentQuote()
    await voidRequest(await sendOk(quoteId, stored ? { planMilestones: stored } : {}))
    const before = await written(quoteId)
    // the same request sent three times, with a payment link that would be stored too
    const body = { ...sent, paymentLinkId: undefined, paymentLinkUrl: 'https://buy.stripe.com/new', idempotencyKey: `refused-key-${quoteId}` }
    for (let i = 0; i < 3; i++) {
      const res = await send(owner, quoteId, body)
      expect(res.status).toBe(409)
      expect(await res.json()).toMatchObject({ code: 'conflict' })
    }
    // another workspace learns nothing about the plan
    expect((await send(other, quoteId, body)).status).toBe(404)
    expect(await written(quoteId)).toEqual(before)
  })

  it('accepts the stored milestones sent again, or none, and asks for the stored amounts', async () => {
    const quoteId = await sentQuote()
    await voidRequest(await sendOk(quoteId, { planMilestones: splitAt(30000) }))
    await voidRequest(await sendOk(quoteId, { planMilestones: splitAt(30000) }))
    await sendOk(quoteId)
    await sendOk(quoteId, { planMilestones: splitAt(30000), milestoneSeq: 2 })
    expect(await requests(quoteId)).toEqual([
      [1, 'DEPOSIT', '30000'],
      [1, 'DEPOSIT', '30000'],
      [1, 'DEPOSIT', '30000'],
      [2, 'BALANCE', '70001'],
    ])
    expect(await plans(quoteId)).toEqual([
      [
        [1, 'DEPOSIT', 30000],
        [2, 'BALANCE', 70001],
      ],
    ])
  })

  it.each(['0', '100', '-5'])('refuses %s percent in the dialog and sends nothing', async (value) => {
    const quoteId = await sentQuote()
    await openDialog(quoteId)
    await type(value)
    await submit()
    expect(document.querySelector('dialog [role="alert"]')?.textContent).toBeTruthy()
    expect(posted).toEqual([])
    expect(await plans(quoteId)).toEqual([])
  })
})
