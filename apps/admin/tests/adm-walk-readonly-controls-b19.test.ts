// @vitest-environment happy-dom
// Batch 19 browser walk: a read-only member is not offered write controls, and the automatic receipt mail is not shown as a reply.
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MobileProductsList } from '@/app/mobile/products/mobile-products-list'
import { MobileQuotesView } from '@/app/mobile/quotes/mobile-quotes-view'
import { FactsDesktopWorkbench, type MerchantFactsSnapshotView } from '@/components/desktop/catalog-facts'
import { type MerchantProductsSnapshotView, ProductsCatalogWorkbench } from '@/components/desktop/catalog-products'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { SalesQuotesDesktop } from '@/components/desktop/sales-quotes'
import { MobileInquiriesLive } from '@/components/mobile/mobile-inquiries-live'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}))

const ID = '3c000000-0000-4000-8000-000000000001'
let host: HTMLDivElement
let root: Root
let outbound: { kind: string; status: string; deliveryEnvironment: string }[] = []

const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  outbound = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === `/api/merchant/inquiries/${ID}`)
        return reply({
          inquiry: { message: 'Need 100 lamps', buyerName: 'Bo' },
          draft: { id: ID, subject: 'Re', body: 'Hello', translation: null, pendingFields: [{ key: 'unit_price', kind: 'PRICE', label: 'Unit Price' }] },
          outboundMessages: outbound,
        })
      return reply({})
    }),
  )
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

async function render(node: ReactNode) {
  await act(async () => root.render(node))
}
const found = (selector: string) => document.body.querySelector(selector)
async function click(selector: string) {
  const el = found(selector) as HTMLElement | null
  expect(el, selector).not.toBeNull()
  await act(async () => el?.click())
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
}
const button = (text: string) => [...document.body.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)

const facts: MerchantFactsSnapshotView = {
  utcToday: '2026-12-01',
  counts: { pending: 1, confirmed: 0, expired: 0, rejected: 0, all: 1 } as MerchantFactsSnapshotView['counts'],
  items: [
    {
      id: ID,
      subjectType: 'COMPANY',
      subjectId: null,
      subjectLabel: 'Company',
      attributeKey: 'moq',
      valueDisplay: '100',
      riskLevel: 'LOW',
      status: 'DRAFT',
      effectiveStatus: 'pending',
      effectiveExpired: false,
      validUntil: null,
      updatedAtIso: '2026-12-01T00:00:00.000Z',
    },
  ],
}

const factsPage = (canWrite: boolean) =>
  h(FactsDesktopWorkbench, {
    locale: 'en',
    incotermsTitle: 'Incoterms',
    liveEnabled: true,
    initialSnapshot: facts,
    reviewDetails: { sources: { [ID]: { editableText: '100' } }, expiringCertificates: 0 } as never,
    canWrite,
  })

describe('facts review panel', () => {
  it('keeps verify, reject and edit for a writer', async () => {
    await render(factsPage(true))
    for (const action of ['open-confirm', 'open-reject', 'open-edit']) expect(found(`[data-fact-queue-action="${action}"]`), action).not.toBeNull()
  })

  it('offers none of them to a read-only member', async () => {
    await render(factsPage(false))
    expect(found(`[data-fact-queue-item="${ID}"]`)).not.toBeNull()
    for (const action of ['open-confirm', 'open-reject', 'open-edit']) expect(found(`[data-fact-queue-action="${action}"]`), action).toBeNull()
  })
})

const products = {
  canWrite: false,
  categories: [],
  uploadedImageAssets: [],
  unscannedAssetIds: [],
  products: [
    {
      id: ID,
      nameZh: 'Lamp',
      slug: 'lamp',
      sku: null,
      modelNo: null,
      categoryNameZh: null,
      confirmedFactCount: 0,
      localesWithCopy: [],
      status: 'DRAFT',
      updatedAtIso: '2026-12-01T00:00:00.000Z',
      mainAssetId: null,
    },
  ],
} as unknown as MerchantProductsSnapshotView

describe('products', () => {
  const desktop = (canWrite: boolean, snapshot: MerchantProductsSnapshotView) =>
    h(ProductsCatalogWorkbench, { locale: 'en', liveEnabled: true, initialSnapshot: snapshot, canWrite })

  it.each([true, false])('offers edit, save and sync to a writer only (%s)', async (canWrite) => {
    await render(desktop(canWrite, products))
    expect(found('[data-product-live-action="edit"]')?.textContent).toBe(canWrite ? 'Edit' : 'View')
    await click('[data-product-live-action="edit"]')
    for (const action of ['save', 'sync-site']) expect(found(`[data-product-live-action="${action}"]`) !== null, action).toBe(canWrite)
    expect((found('[data-product-live-form]') as HTMLFieldSetElement).disabled).toBe(!canWrite)
  })

  it('offers no create button in the empty state of a read-only member', async () => {
    await render(desktop(false, { ...products, products: [] }))
    expect([...host.querySelectorAll('button')].some((b) => /create|add product|new product/i.test(b.textContent ?? ''))).toBe(false)
  })

  it('offers no edit on a phone either', async () => {
    const items = [{ id: ID, nameZh: 'Lamp', modelNo: null, sku: null, status: 'DRAFT' }]
    await render(h(MobileProductsList, { locale: 'en', products: items }))
    expect(button('Quick edit')).toBeDefined()
    await render(h(MobileProductsList, { locale: 'en', products: items, canWrite: false }))
    expect(button('Quick edit')).toBeUndefined()
  })
})

describe('quotes', () => {
  const empty = { quotes: [], paymentRequests: [], channels: { pspConnections: [], payoutAccounts: [] } } as never

  it('offers no new quote in the empty state of a read-only member', async () => {
    const page = (canCreate: boolean) => h(SalesQuotesDesktop, { locale: 'en', liveEnabled: true, initialSnapshot: empty, initialState: 'empty', canCreate })
    await render(page(true))
    expect(button('New quote')).toBeDefined()
    await render(page(false))
    expect(button('New quote')).toBeUndefined()
  })

  it('offers no revise, approve or sample order on a phone without the permission', async () => {
    await render(h(MobileQuotesView, { locale: 'en' }))
    expect(found('[data-quotes-action="reject"]')).not.toBeNull()
    expect(found('[data-quotes-action="approve"]')).not.toBeNull()
    expect(found('[data-quotes-form="sample"]')).not.toBeNull()
    await render(h(MobileQuotesView, { locale: 'en', canCreate: false, canApprove: false }))
    expect(found('[data-quotes-action="reject"]')).toBeNull()
    expect(found('[data-quotes-action="approve"]')).toBeNull()
    expect(found('[data-quotes-form="sample"]')).toBeNull()
  })
})

const row = {
  id: ID,
  buyerName: 'Bo',
  company: 'Buyer Co',
  country: 'US',
  channel: 'WEB_FORM',
  email: 'bo@buyer.test',
  status: 'new' as const,
  summary: 'Need lamps',
  receivedLabel: 'today',
  owner: '',
  mine: false,
  phone: '',
  source: '',
  history: '',
}

async function studio(props: Record<string, unknown> = {}) {
  await render(h(SalesInquiriesDesktop, { locale: 'en', liveEnabled: true, items: [row], escalationHref: '/e', escalationLabel: 'E', ...props }))
  await click('[data-action="open-inquiry-studio"]')
}

const WRITE = [
  '[data-inquiry-studio-action="save-draft"]',
  '[data-inquiry-studio-action="clear-pending-fields"]',
  '[data-inquiry-followup-action="status-spam"]',
  '[data-inquiry-followup-action="create-quote"]',
]

describe('inquiry studio', () => {
  it('keeps the write controls for a member who may reply', async () => {
    await studio()
    for (const s of WRITE) expect(found(s), s).not.toBeNull()
  })

  it('offers none of them to a read-only member', async () => {
    await studio({ canReply: false, canCreateQuote: false })
    for (const s of [...WRITE, '[data-inquiry-studio-action="approve-send"]', '[data-action="claim-inquiry"]']) expect(found(s), s).toBeNull()
  })

  it('offers no quote to a member who may reply but not create quotes', async () => {
    await studio({ canCreateQuote: false })
    expect(found('[data-inquiry-followup-action="create-quote"]')).toBeNull()
  })

  it('names the source of the inquiry in words, not as the stored code', async () => {
    await studio()
    expect(document.body.textContent).toContain('Web form')
    expect(document.body.textContent).not.toContain('WEB_FORM')
  })

  it('does not report the automatic receipt mail as a reply', async () => {
    outbound = [{ kind: 'RECEIPT', status: 'SENT', deliveryEnvironment: 'LIVE' }]
    await studio()
    expect(found('[data-inquiry-delivery-receipt]')).toBeNull()
  })

  it('reports a reply the merchant sent', async () => {
    outbound = [
      { kind: 'REPLY', status: 'SENT', deliveryEnvironment: 'LIVE' },
      { kind: 'RECEIPT', status: 'SENT', deliveryEnvironment: 'LIVE' },
    ]
    await studio()
    expect(found('[data-inquiry-delivery-receipt="LIVE"]')).not.toBeNull()
  })

  it('offers no manual entry on a phone to a read-only member', async () => {
    await render(h(MobileInquiriesLive, { locale: 'en' }))
    expect(found('[data-action="mobile-manual-inquiry"]')).not.toBeNull()
    await render(h(MobileInquiriesLive, { locale: 'en', canReply: false }))
    expect(found('[data-action="mobile-manual-inquiry"]')).toBeNull()
  })
})
