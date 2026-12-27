// @vitest-environment happy-dom
// A5-05 /wallet/transfer-slip: one wallet, one currency, chosen at the first top-up and fixed afterwards.
// The real page component talks to the real route handlers on migrated PGlite; only the session cookie is controlled.
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' } }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ requireSession: async () => browser.session, currentSession: async () => browser.session }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/components/app-shell', () => ({ AppShell: async ({ children }: { children: unknown }) => children }))

import { GET as getRates } from '@/app/api/wallet/rates/route'
import { GET as getSummary } from '@/app/api/wallet/summary/route'
import { POST as postSlip } from '@/app/api/wallet/transfer-slips/route'
import TransferSlipPage from '@/app/wallet/transfer-slip/page'

const ORIGIN = 'https://admin.neutral-host.test'
const people: Record<string, { tenantId: string; userId: string }> = {}
let tdb: TestDb
let host: HTMLDivElement
let root: Root | null = null
let slipReplies: { status: number; body: Record<string, unknown> }[] = []

const signIn = (who: string) => Object.assign(browser.session, people[who])

/** What a same-origin browser request looks like to the route; happy-dom drops the Origin header. */
function slipRequest(body: unknown): Request {
  const request = new Request(`${ORIGIN}/api/wallet/transfer-slips`, { method: 'POST', body: JSON.stringify(body) })
  Object.defineProperty(request, 'headers', {
    value: new Map([
      ['origin', ORIGIN],
      ['content-type', 'application/json'],
    ]),
  })
  return request
}

async function rows<T>(sql: string, params: unknown[]): Promise<T[]> {
  return tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T & Record<string, unknown>>(sql, params)).rows as T[]
  })
}
const slipsOf = (who: string) =>
  rows<{ currency: string; amount_minor: string }>(
    "SELECT currency, amount_minor::text AS amount_minor FROM topup WHERE tenant_id = $1::uuid AND status = 'PENDING' ORDER BY created_at",
    [people[who]?.tenantId],
  )
const walletOf = async (who: string) =>
  (await rows<{ currency: string }>('SELECT currency FROM wallet WHERE tenant_id = $1::uuid', [people[who]?.tenantId]))[0]?.currency ?? null

function find<E extends Element>(selector: string): E {
  const el = host.querySelector<E>(selector)
  if (!el) throw new Error(`Missing ${selector}`)
  return el
}
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 60))))

async function openPage(who: string) {
  signIn(who)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (url === '/api/wallet/summary') return getSummary(new Request(ORIGIN + url))
    if (url === '/api/wallet/rates') return getRates(new Request(ORIGIN + url))
    if (url !== '/api/wallet/transfer-slips') throw new Error(`Unexpected request ${url}`)
    const reply = await postSlip(slipRequest(JSON.parse(String(init.body))))
    slipReplies.push({ status: reply.status, body: (await reply.clone().json()) as Record<string, unknown> })
    return reply
  })
  const page = (await TransferSlipPage()) as ReactElement
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root?.render(h('div', null, page)))
  await vi.waitFor(async () => {
    await settle()
    expect(find<HTMLButtonElement>('[data-action="refresh-wallet-data"]').disabled).toBe(false)
  }, 10_000)
}

function setValue(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

async function clickSubmit() {
  await act(async () => find<HTMLButtonElement>('[data-action="submit-transfer-slip"]').click())
  // The button is disabled only while a request is in flight
  await vi.waitFor(async () => {
    await settle()
    expect(host.querySelector<HTMLButtonElement>('[data-action="submit-transfer-slip"]')?.disabled ?? false).toBe(false)
  }, 10_000)
}

async function submitSlip(amount: string, reference: string) {
  await act(async () => find<HTMLButtonElement>('[data-action="open-transfer-slip-dialog"]').click())
  await act(async () => {
    setValue(find('input[name="amountMajor"]'), amount)
    setValue(find('input[name="payerAccountName"]'), 'Sample Trading Co')
    setValue(find('input[name="slipReferenceNo"]'), reference)
    const file = find<HTMLInputElement>('input[name="voucherFile"]')
    Object.defineProperty(file, 'files', { configurable: true, value: [{ name: 'slip.pdf', size: 2048, type: 'application/pdf' }] })
    file.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await clickSubmit()
}

const walletCards = () => find('[data-section="wallet-summary"]').textContent ?? ''
const currencySelect = () => find<HTMLSelectElement>('select[name="currency"]')

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  tdb = await createTestDb()
  browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const id = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(sql, params)).rows[0]?.id ?? ''
    const user = (email: string) => id('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [email])
    const staff = await user('staff@platform.test')
    await tx.query("INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')", [staff])
    for (const [slug, currency, credited] of [
      ['dong', 'VND', 500_000],
      ['other', 'VND', 700_000],
      ['dollar', 'USD', 10_000],
      ['fresh', null, 0],
    ] as const) {
      const tenantId = await id(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        [slug],
      )
      const userId = await user(`owner@${slug}.test`)
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
      people[slug] = { tenantId, userId }
      if (!currency) continue
      await tx.query('INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1, $2, $3)', [tenantId, currency, userId])
      const topup = await id("INSERT INTO topup (tenant_id, currency, method, amount_minor, created_by) VALUES ($1, $2, 'MANUAL', $3, $4) RETURNING id", [
        tenantId,
        currency,
        credited,
        userId,
      ])
      await tx.query("UPDATE topup SET status = 'CREDITED', bank_reference = $2, credited_by = $3 WHERE id = $1", [topup, `BANK-${slug}-0001`, staff])
    }
    const sales = await user('sales@dong.test')
    await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'SALES', 'ACTIVE')", [people.dong?.tenantId, sales])
    people.dongSales = { tenantId: people.dong?.tenantId ?? '', userId: sales }
  })
}, 120_000)

afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  host?.remove()
  slipReplies = []
  vi.unstubAllGlobals()
})

afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
})

describe('A5-05 transfer slip page follows the wallet currency', () => {
  it('shows a VND wallet in whole dong, never as yuan with two decimals', async () => {
    await openPage('dong')
    expect(find('[data-summary-card="available"] [data-summary-value]').textContent).toBe('VND 500,000')
    expect(walletCards()).not.toMatch(/CNY|¥/)
  })

  it('records a VND slip once for this workspace only, and refuses a sales member', async () => {
    await openPage('dong')
    await submitSlip('2600000', 'VCB-20261225-01')
    expect(slipReplies.map((r) => r.status)).toEqual([201])
    expect(await slipsOf('dong')).toEqual([{ currency: 'VND', amount_minor: '2600000' }])
    expect(find('[data-receipt-state="pending"]').textContent).toContain('VND 2,600,000')

    await submitSlip('2600000', 'VCB-20261225-01')
    expect(find('[data-receipt-card]').getAttribute('data-receipt-state')).toBe('duplicate')
    expect(await slipsOf('dong')).toHaveLength(1)
    expect(await slipsOf('other')).toEqual([])

    signIn('dongSales')
    const refused = await postSlip(slipRequest({ currency: 'VND', amountMinor: '100000', slipReferenceNo: 'VCB-SALES-01' }))
    expect(refused.status).toBe(403)
    expect(await slipsOf('dong')).toHaveLength(1)
  })

  it('does not tell the merchant a slip is already registered when the currency was refused', async () => {
    await openPage('dollar')
    await act(async () => find<HTMLButtonElement>('[data-action="open-transfer-slip-dialog"]').click())
    // The wallet is USD for good: either no other currency can be picked, or picking one must not end in a false receipt.
    const select = currencySelect()
    const canPickOther = !select.disabled && [...select.options].some((o) => o.value === 'MYR' && !o.disabled)
    if (canPickOther) await act(async () => setValue(select, 'MYR'))
    await submitSlip('150.00', 'MBB-20261225-01')
    if (canPickOther) {
      expect(slipReplies).toEqual([{ status: 409, body: expect.objectContaining({ code: 'conflict' }) }])
      expect(await slipsOf('dollar')).toEqual([])
      expect(host.querySelector('[data-receipt-state]')).toBeNull()
      expect(find('dialog [role="alert"]').textContent).toMatch(/currency/i)
    } else {
      expect(await slipsOf('dollar')).toEqual([{ currency: 'USD', amount_minor: '15000' }])
    }
  })

  it('asks a workspace without a wallet to choose the currency instead of locking it to CNY', async () => {
    await openPage('fresh')
    expect(walletCards()).not.toMatch(/not connected/i)
    await submitSlip('150.00', 'NEW-20261225-01')
    expect(slipReplies).toEqual([])
    expect(await walletOf('fresh')).toBeNull()

    await act(async () => setValue(currencySelect(), 'MYR'))
    await clickSubmit()
    expect(await walletOf('fresh')).toBe('MYR')
    expect(await slipsOf('fresh')).toEqual([{ currency: 'MYR', amount_minor: '15000' }])
  })
})
