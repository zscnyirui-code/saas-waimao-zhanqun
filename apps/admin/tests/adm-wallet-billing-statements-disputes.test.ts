// @vitest-environment happy-dom
// ADM-WALLET-BILLING-STATEMENTS-DISPUTES 独立真库 + UI 闭环验收测试：
// 1. readBillingLedger 真库水合 invoice_ref（含 2 位小数 USD 与 0 位小数 VND 缩放）、WALLET_INVOICE_APPLICATION 工单、
//    月度按量对账样票（STM-YYYYMM）与未结 BILLING_DISPUTE 争议标记，严格租户隔离且零 36 位裸 UUID；
// 2. BillingLiveWorkbench 将争议对话框提交直连 POST /api/wallet/disputes（绝不降级为 2026-12-16T00:00:00Z 本地假回执），
//    写入真实 BILLING_DISPUTE ticket + ticket_message，重读 readBillingLedger 后单据状态持久保持 DISPUTED。

import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({
  db: null as Db | null,
  session: null as AdminSession | null,
}))

vi.mock('@/server/db', () => ({
  getDb: async () => {
    if (!ctx.db) throw new Error('Test DB not initialized')
    return ctx.db
  },
}))
vi.mock('@/server/session', () => ({
  currentSession: async () => ctx.session,
  requireSession: async () => {
    if (!ctx.session) throw new Error('unauthenticated')
    return ctx.session
  },
}))

import { POST as postDispute } from '@/app/api/wallet/disputes/route'
import { POST as postInvoiceApp } from '@/app/api/wallet/invoices/route'
import { POST as chargeSandbox } from '@/app/api/wallet/sandbox-charges/route'
import { POST as confirmPayment } from '@/app/api/wallet/sandbox-payments/[paymentId]/confirm/route'
import { POST as createTopup } from '@/app/api/wallet/topups/route'
import { readBillingLedger } from '@/app/wallet/billing/billing-ledger-read'
import { BillingLiveWorkbench } from '@/app/wallet/billing/billing-live-workbench'
import { formatBillingCents } from '@/app/wallet/billing/wallet-billing-model'

const ORIGIN = 'https://admin.neutral-host.test'
const STAFF_ID = '00000000-0000-4000-8000-000000000000'
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

function setTextareaValue(el: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('ADM-WALLET-BILLING-STATEMENTS-DISPUTES · PostgreSQL statements hydration & live dispute persistence', () => {
  let tdb: TestDb
  let db: Db
  let host: HTMLDivElement
  let root: Root

  const tenantUsd: AdminSession = { tenantId: randomUUID(), userId: randomUUID() }
  const tenantVnd: AdminSession = { tenantId: randomUUID(), userId: randomUUID() }
  const tenantOther: AdminSession = { tenantId: randomUUID(), userId: randomUUID() }

  function makeJsonPostRequest(url: string, rawBody: string): Request {
    const req = new Request(url, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: rawBody,
    })
    if (req.headers.get('origin') !== ORIGIN) {
      const hdrs = new Headers({ origin: ORIGIN, 'content-type': 'application/json' })
      Object.defineProperty(req, 'headers', { value: hdrs })
    }
    return req
  }

  async function apiPost(handler: (req: Request) => Promise<Response>, path: string, session: AdminSession, body: unknown): Promise<Response> {
    ctx.session = session
    return handler(makeJsonPostRequest(`${ORIGIN}${path}`, JSON.stringify(body)))
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    ctx.db = db

    await tdb.db.asPlatform({ staffId: STAFF_ID, reason: 'seed billing statement & dispute workspaces' }, async (tx) => {
      for (const [idx, s, slug, country] of [
        [1, tenantUsd, 'bill-usd', 'SG'],
        [2, tenantVnd, 'bill-vnd', 'VN'],
        [3, tenantOther, 'bill-other', 'MY'],
      ] as const) {
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, $2, $3)', [
          s.userId,
          `owner-${idx}@billing.test`,
          `Billing Owner ${idx}`,
        ])
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           SELECT $1::uuid, $2, $2, $2, $3, pack_code, version, 'ACTIVE' FROM pack_version LIMIT 1`,
          [s.tenantId, slug, country],
        )
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [s.tenantId, s.userId])
      }

      // Seed an official USD invoice_ref on tenantUsd ($120.50 = 12050 minor)
      await tx.query(
        `INSERT INTO invoice_ref (tenant_id, doc_type, source, external_id, number, currency, total_minor, tax_minor, issued_at)
         VALUES ($1::uuid, 'INVOICE', 'BUILTIN', 'ext-usd-001', 'INV-MY-2026-0081', 'USD', 12050, 0, now())`,
        [tenantUsd.tenantId],
      )

      // Seed a zero-decimal VND wallet + official VND invoice_ref on tenantVnd (250,000 VND = 250000 minor)
      await tx.query("INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1::uuid, 'VND', $2::uuid)", [tenantVnd.tenantId, tenantVnd.userId])
      await tx.query(
        `INSERT INTO invoice_ref (tenant_id, doc_type, source, external_id, number, currency, total_minor, tax_minor, issued_at)
         VALUES ($1::uuid, 'INVOICE', 'BUILTIN', 'ext-vnd-001', 'INV-VN-2026-0092', 'VND', 250000, 0, now())`,
        [tenantVnd.tenantId],
      )
    })

    // Seed real metered charge on tenantUsd via sandbox top-up + charge + real invoice application ticket
    process.env.PAYMENT_SANDBOX_ENABLED = '1'
    process.env.PAYMENT_SANDBOX_WORKSPACES = 'bill-usd'
    const orderRes = await apiPost(createTopup, '/api/wallet/topups', tenantUsd, {
      method: 'online_qr',
      currency: 'USD',
      amountMinor: '50000',
    })
    expect(orderRes.status).toBe(201)
    const order = (await orderRes.json()) as { confirmUrl: string }
    const paymentId = order.confirmUrl.split('/').at(-2) ?? ''
    ctx.session = tenantUsd
    await confirmPayment(makeJsonPostRequest(`${ORIGIN}${order.confirmUrl}`, '{}'), { params: Promise.resolve({ paymentId }) })
    await apiPost(chargeSandbox, '/api/wallet/sandbox-charges', tenantUsd, {
      requestId: '00000000-0000-4000-8000-000000000099',
    })
    const invAppRes = await apiPost(postInvoiceApp, '/api/wallet/invoices', tenantUsd, {
      taxId: '2024998877K',
      invoiceTitle: 'Horizon Export Pte Ltd',
      amountRangeNote: 'Current month metered usage',
      contactEmail: 'ap@horizon.test',
    })
    expect(invAppRes.status).toBe(201)
  }, 120_000)

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  afterAll(async () => {
    delete process.env.PAYMENT_SANDBOX_ENABLED
    delete process.env.PAYMENT_SANDBOX_WORKSPACES
    await tdb?.close()
  })

  it('hydrates official invoice_ref, WALLET_INVOICE_APPLICATION tickets, and monthly usage statements with 0-decimal VND scaling and strict tenant isolation', async () => {
    const usdLedger = await readBillingLedger(tenantUsd)
    expect(usdLedger.statements.length).toBeGreaterThanOrEqual(3)

    const issuedInvoice = usdLedger.statements.find((s) => s.officialInvoiceRef === 'INV-MY-2026-0081')
    expect(issuedInvoice).toMatchObject({
      kind: 'official_invoice',
      status: 'ISSUED',
      amountCents: 12050,
    })

    const pendingApp = usdLedger.statements.find((s) => s.kind === 'official_invoice' && s.status === 'PENDING_REVIEW')
    expect(pendingApp).toBeDefined()
    expect(pendingApp?.title).toContain('Horizon Export Pte Ltd')
    expect(pendingApp?.id).not.toMatch(RAW_UUID_RE)

    const monthlySample = usdLedger.statements.find((s) => s.kind === 'sample_statement')
    expect(monthlySample).toBeDefined()
    expect(monthlySample?.status).toBe('SAMPLE_ONLY')
    expect(monthlySample?.amountCents).toBeGreaterThan(0)

    // Verify 0-decimal VND scaling: 250,000 VND minor -> 25,000,000 billing hundredths -> formats as "VND 250,000.00" (never "VND 2,500.00")
    const vndLedger = await readBillingLedger(tenantVnd)
    const vndInvoice = vndLedger.statements.find((s) => s.officialInvoiceRef === 'INV-VN-2026-0092')
    expect(vndInvoice?.amountCents).toBe(25_000_000)
    expect(formatBillingCents(vndInvoice?.amountCents ?? 0, 'en', 'VND')).toBe('VND 250,000.00')

    // Tenant isolation: empty workspace has zero statements
    const otherLedger = await readBillingLedger(tenantOther)
    expect(otherLedger.statements).toEqual([])
  })

  it('submits statement dispute from BillingLiveWorkbench to POST /api/wallet/disputes (never fake 2026-12-16 receipt) and persists DISPUTED status across reload', async () => {
    const before = await readBillingLedger(tenantUsd)
    const targetInvoice = before.statements.find((s) => s.officialInvoiceRef === 'INV-MY-2026-0081')
    expect(targetInvoice).toBeDefined()

    const fetchSpy = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
      if (url.endsWith('/api/wallet/disputes')) {
        ctx.session = tenantUsd
        return postDispute(makeJsonPostRequest(`${ORIGIN}/api/wallet/disputes`, typeof init?.body === 'string' ? init.body : '{}'))
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    })
    vi.stubGlobal('fetch', fetchSpy)

    const locale: EnabledAdminLocale = 'en'
    await act(async () => {
      root.render(
        h(
          NextIntlClientProvider,
          { locale, messages: MESSAGES[locale], timeZone: 'UTC' },
          h(BillingLiveWorkbench, {
            locale,
            ledgerConnected: true,
            availablePeriods: before.availablePeriods,
            initialBalanceCents: before.balanceCents,
            currency: before.currency ?? 'USD',
            sandboxCents: before.sandboxCents,
            statements: before.statements,
            usageItems: before.usageItems,
            adjustments: before.adjustments,
            initialTaxProfile: before.taxProfile,
          }),
        ),
      )
    })

    // Confirm rendered table shows our hydrated PostgreSQL official invoice and zero raw UUIDs
    expect(host.textContent).toContain('INV-MY-2026-0081')
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    const rowEl = host.querySelector<HTMLElement>(`tr[data-doc-row="${targetInvoice?.id}"]`)
    expect(rowEl).not.toBeNull()
    expect(rowEl?.getAttribute('data-doc-status')).toBe('ISSUED')

    const openDisputeBtn = rowEl?.querySelector<HTMLButtonElement>('button[data-action="open-dispute"]')
    expect(openDisputeBtn).not.toBeNull()
    await act(async () => {
      openDisputeBtn?.click()
    })

    const textarea = host.querySelector<HTMLTextAreaElement>('textarea[name="disputeReason"]')
    expect(textarea).not.toBeNull()
    await act(async () => {
      if (textarea) setTextareaValue(textarea, 'Duplicate metered batch billed twice on statement')
    })

    const confirmBtn = host.querySelector<HTMLButtonElement>('button[data-action="confirm-dispute"]')
    expect(confirmBtn).not.toBeNull()
    await act(async () => {
      confirmBtn?.click()
    })

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const receiptSection = host.querySelector<HTMLElement>('[data-section="dispute-receipt"][role="status"]')
    expect(receiptSection).not.toBeNull()
    expect(receiptSection?.textContent).toMatch(/DSP-[A-Z0-9]{8}/)
    expect(receiptSection?.textContent).not.toContain('2026-12-16T00:00:00Z')

    // Row immediately flips to DISPUTED in live UI
    const updatedRowEl = host.querySelector<HTMLElement>(`tr[data-doc-row="${targetInvoice?.id}"]`)
    expect(updatedRowEl?.getAttribute('data-doc-status')).toBe('DISPUTED')

    // Reloading readBillingLedger from PostgreSQL preserves DISPUTED status on the statement!
    const afterReload = await readBillingLedger(tenantUsd)
    const reloadedInvoice = afterReload.statements.find((s) => s.officialInvoiceRef === 'INV-MY-2026-0081')
    expect(reloadedInvoice?.status).toBe('DISPUTED')
  })
})
