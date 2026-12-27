// @vitest-environment happy-dom
// Lane P of batch 29: a row opens from its first cell (the action column is off a phone screen), stored codes are not
// shown to merchants, and Home names the sample import button only when it is there.
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, locale: 'zh-CN', getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session, requireSession: async () => browser.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => browser.locale, getTranslations: async () => (key: string) => key }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => h('div', null, children) }))
vi.mock('@/components/mobile/mobile-home-worklist', () => ({ MobileHomeWorklist: () => null }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))

import { FactUsageList } from '@/app/facts/fact-tracking'
import HomePage from '@/app/page'
import { PaymentRequestDetailWorkbench } from '@/app/quotes/payments/[requestId]/payment-request-detail-workbench'
import { ProductsCatalogWorkbench } from '@/components/desktop/catalog-products'
import { SalesCustomersDesktop } from '@/components/desktop/sales-customers'
import { PAYMENT_MESSAGES } from '@/components/sales/payment-messages'
import { specNames } from '@/server/spec-names'

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ code: 'forbidden' }, { status: 403 })),
  )
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})
const render = (node: ReactNode) => act(async () => root.render(node))
const firstCellButton = () => host.querySelector('tbody tr > :first-child button') as HTMLButtonElement | null

const PRODUCT = {
  id: 'b2900000-0000-4000-8000-000000000001',
  categoryId: null,
  categoryNameZh: null,
  sku: null,
  modelNo: 'TD-20',
  nameZh: '轨道射灯 20W',
  slug: 'td-20',
  status: 'DRAFT',
  priceDisplay: '—',
  confirmedFactCount: 0,
  expiredFactCount: 0,
  mainAssetId: null,
  localesWithCopy: [],
  revisionCount: 1,
  updatedAtIso: '2026-12-27T00:00:00.000Z',
}

describe('lists on a phone', () => {
  it.each([
    ['zh-CN', '草稿', '编辑产品'],
    ['en', 'DRAFT', 'Edit product'],
  ])('opens a product from its name and words its status (%s)', async (locale, status, heading) => {
    await render(h(ProductsCatalogWorkbench, { locale, liveEnabled: true, initialSnapshot: { products: [PRODUCT], categories: [], uploadedImageAssets: [] } }))
    const table = host.querySelector('table')?.textContent ?? ''
    expect(table).toContain(status)
    if (locale === 'zh-CN') expect(table).not.toContain('DRAFT')
    expect(firstCellButton()?.textContent).toBe(PRODUCT.nameZh)
    await act(async () => firstCellButton()?.click())
    expect(document.body.textContent).toContain(heading)
    const options = Array.from(document.querySelectorAll('option'), (o) => o.textContent)
    expect(options).toContain(status)
    if (locale === 'zh-CN') expect(options).not.toContain('ACTIVE')
  })

  it('opens a customer from the company name, or the person when there is no company', async () => {
    const row = {
      id: 'c1',
      company: 'Zeta GmbH',
      companyName: 'Zeta GmbH',
      contact: 'Clara',
      email: 'clara@zeta.test',
      country: 'DE',
      domain: 'zeta.test',
      inquiriesCount: 1,
      revenueAmount: 0,
      revenueDisplay: '—',
      lastInteraction: '2026-12-27',
      stage: 'newLead' as const,
      tag: '—',
      source: '—',
      owner: '—',
    }
    await render(
      h(SalesCustomersDesktop, {
        locale: 'en',
        initialState: 'empty',
        items: [row, { ...row, id: 'c2', company: 'Dan', companyName: '', contact: 'Dan' }],
        importHref: '/customers/import',
        importLabel: 'Import',
        followUpsHref: '/customers/follow-ups',
        followUpsLabel: 'Follow-ups',
      }),
    )
    const names = Array.from(host.querySelectorAll<HTMLButtonElement>('tbody tr > :first-child button'))
    expect(names.map((b) => b.textContent)).toEqual(['Zeta GmbH', 'Dan'])
    await act(async () => names[0]?.click())
    expect(document.body.textContent).toContain('clara@zeta.test')
  })
})

describe('stored codes', () => {
  it('names known attributes', async () => {
    expect(specNames('zh-CN')).toMatchObject({ moq: expect.not.stringMatching(/^moq$/), wattage: expect.stringMatching(/功率/) })
    await render(
      h(FactUsageList, {
        locale: 'zh-CN',
        canSync: false,
        specNames: specNames('zh-CN'),
        items: [{ factId: 'f', attributeKey: 'wattage', subject: null, value: '20 W', validUntil: null, expired: false, uses: [] }] as never,
      }),
    )
    expect(host.textContent).toContain('功率')
    expect(host.textContent).not.toContain('wattage')
  })

  it.each([
    ['zh-CN', '创建收款请求', '团队成员'],
    ['en', 'Payment request created', 'Team member'],
  ] as const)('shows the payment request in words (%s)', async (locale, created, member) => {
    await render(
      h(PaymentRequestDetailWorkbench, {
        requestId: 'b2900000-0000-4000-8000-000000000009',
        locale,
        autoFetch: false,
        pollingEnabled: false,
        viewerRole: 'OWNER',
        initialSnapshot: {
          viewerRole: 'OWNER',
          paymentRequest: {
            id: 'b2900000-0000-4000-8000-000000000009',
            quoteNumber: 'QT-2026-0002',
            method: 'BANK_TRANSFER',
            status: 'PENDING',
            currency: 'USD',
            amountMinor: 1000n,
            paidMinor: 0n,
            linkAttributes: { method: 'BANK_TRANSFER', idempotencyKey: 'adm-pr-1798396007969-11939fcf' },
          },
          events: [
            {
              id: 'b2900000-0000-4000-8000-00000000000a',
              type: 'payment_request.create',
              actorLabel: 'USER',
              summary: 'payment_request.create',
              occurredAtIso: '2026-12-27T18:26:00.000Z',
            },
          ],
        } as never,
      }),
    )
    const text = host.textContent ?? ''
    expect(text).toContain(created)
    expect(text).toContain(member)
    for (const code of ['payment_request.create', 'USER', 'BANK_TRANSFER', 'OX01', 'adm-pr-']) expect(text).not.toContain(code)
    expect(JSON.stringify(PAYMENT_MESSAGES[locale])).not.toContain('livemode =')
  })
})

describe('home help text', () => {
  let tdb: TestDb
  const members: Record<string, { tenantId: string; userId: string }> = {}

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const id = async (sql: string, params: unknown[]) => ((await tx.query<{ id: string }>(sql, params)).rows[0] as { id: string }).id
      for (const slug of ['empty', 'stocked']) {
        const tenantId = await id(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
          [`b29-${slug}`],
        )
        const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`${slug}@b29.test`])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
        members[slug] = { tenantId, userId }
      }
      await tx.query('INSERT INTO site (tenant_id) VALUES ($1)', [members.stocked?.tenantId])
      await tx.query("INSERT INTO product (tenant_id, name_zh, slug) VALUES ($1, '筒灯', 'downlight')", [members.stocked?.tenantId])
    })
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it.each([
    ['empty', true],
    ['stocked', false],
  ])('mentions the import button only where there is one (%s workspace)', async (slug, offered) => {
    browser.session = members[slug] ?? null
    browser.locale = 'zh-CN'
    await render(await HomePage())
    expect(host.querySelector('form[action="/api/home/seed-starter"]') !== null).toBe(offered)
    expect(host.textContent?.includes('点击上方“一键导入示例产品与询盘”')).toBe(offered)
  })
})
