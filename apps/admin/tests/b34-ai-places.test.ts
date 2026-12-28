// @vitest-environment happy-dom
// Batch 34: the free template asks before it replaces text, and the AI draft stands in every reply box.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InquiryStudioWorkbench } from '@/app/inquiries/studio/inquiry-studio-workbench'
import { NewSkuWorkbench } from '@/app/products/new-sku/new-sku-workbench'
import { ProductsCatalogWorkbench } from '@/components/desktop/catalog-products'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))

const ID = '11111111-1111-4111-8111-111111111101'
const DRAFT = '22222222-2222-4222-8222-222222222201'
const saved = { id: DRAFT, status: 'DRAFT', tone: 'DETAILED', language: 'en', subject: 'My subject', body: 'My saved text', translation: '', pendingFields: [] }
const inquiry = {
  id: ID,
  buyerName: 'Anna',
  buyerCompany: null,
  buyerCountry: 'DE',
  buyerEmail: 'anna@buyer.example',
  buyerPhone: null,
  channel: 'WEB_FORM',
  status: 'IN_PROGRESS',
  assigneeId: null,
  message: 'Hello',
  receivedAtIso: '2026-12-14T08:15:00.000Z',
  piiRedacted: false,
}
const ai = { subject: 'AI subject', body: 'AI body', translation: '', translationLocale: 'en', pendingFields: [], removed: [] }

let root: Root
let host: HTMLDivElement
let calls: { method: string; url: string; body: string }[] = []

beforeEach(() => {
  calls = []
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    calls.push({ method, url, body: String(init?.body ?? '') })
    if (url.includes('/ai-status')) return Response.json({ state: 'ready', upTo: { amountMicros: '5000', currency: 'USD' }, price: null })
    if (url.endsWith('/ai-draft')) return Response.json({ status: 'ok', draft: ai, charge: { amountMicros: 2600, currency: 'USD' } })
    if (url.endsWith('/reply-draft'))
      return Response.json({ draft: { ...saved, ...JSON.parse(String(init?.body)), id: DRAFT, body: JSON.parse(String(init?.body)).body ?? 'Template text' } })
    if (url.endsWith(`/inquiries/${ID}`)) return Response.json({ inquiry, draft: saved, outboundMessages: [] })
    return Response.json({ templates: [], items: [] })
  })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 20))))
const render = async (element: Parameters<Root['render']>[0]) => {
  await act(async () => root.render(element))
  await settle()
}
const press = async (selector: string) => {
  const button = document.querySelector<HTMLElement>(selector)
  expect(button, selector).not.toBeNull()
  await act(async () => button?.click())
  await settle()
}
const writes = () => calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.url.split('/').pop()}`)

describe('the free template draft', () => {
  it.each([
    ['en', 'Use the free template draft', 'does not use AI'],
    ['zh-CN', '套用免费模板草稿', '不使用 AI'],
  ])('%s: says what it is and asks before it replaces a saved draft', async (locale, label, hint) => {
    await render(h(MobileInquiryDetail, { inquiryId: ID, locale }))
    expect(host.querySelector('[data-action="generate-draft"]')?.textContent).toBe(label)
    expect(host.textContent).toContain(hint)
    await press('[data-action="generate-draft"]')
    expect(writes()).toEqual([])
    await press('[data-action="template-keep"]')
    expect(host.querySelector<HTMLTextAreaElement>('#m-reply-body')?.value).toBe('My saved text')
    await press('[data-action="generate-draft"]')
    await press('[data-action="template-replace"]')
    expect(writes()).toEqual(['PUT reply-draft'])
    expect(host.querySelector<HTMLTextAreaElement>('#m-reply-body')?.value).toBe('Template text')
  })
})

describe('the AI draft in the desktop reply boxes', () => {
  it('inbox drawer: priced, asks before replacing, and what is on screen is saved before it goes', async () => {
    await render(
      h(SalesInquiriesDesktop, {
        locale: 'en',
        liveEnabled: true,
        escalationHref: '/inquiries/escalation',
        escalationLabel: 'Escalation',
        items: [{ id: ID, company: 'Keller', buyerName: 'Anna', channel: 'WEB_FORM', status: 'processing', summary: 'Hello', receivedLabel: 'now' }],
      } as never),
    )
    await press('[data-action="write-reply"]')
    const box = () => document.querySelector<HTMLTextAreaElement>('[data-inquiry-draft-field="body"]')
    expect(box()?.value).toBe('My saved text')
    expect(calls.some((c) => c.url.includes('/ai-status'))).toBe(false)
    await press('[data-action="ai-price"]')
    expect(document.body.textContent).toContain('Up to USD 0.0050 per request')
    await press('[data-action="ai-run"]')
    expect(box()?.value).toBe('My saved text')
    await press('[data-action="ai-use"]')
    expect(box()?.value).toBe('AI body')
    expect(writes()).toEqual(['POST ai-draft'])
    await press('[data-inquiry-studio-action="approve-send"]')
    expect(writes().slice(1, 3)).toEqual(['PUT reply-draft', 'POST reply-send'])
    expect(calls.find((c) => c.method === 'PUT')?.body).toContain('AI body')
  })

  it('reply studio: the same draft; a changed box is saved before sending', async () => {
    await render(
      h(InquiryStudioWorkbench, {
        locale: 'en',
        fetchTelemetry: false,
        initialSnapshot: {
          actorRole: 'OWNER',
          actorMemberId: ID,
          initialSelectedInquiryId: ID,
          inquiries: [{ ...inquiry, isMine: true, draft: saved }],
        },
      } as never),
    )
    await press('[data-action="ai-price"]')
    await press('[data-action="ai-run"]')
    expect(writes()).toEqual(['POST ai-draft'])
    await press('[data-action="ai-use"]')
    expect(document.querySelector<HTMLTextAreaElement>('[data-draft-body="true"]')?.value).toBe('AI body')
    await press('[data-studio-action="approve-send"]')
    expect(writes().slice(1, 3)).toEqual(['PUT reply-draft', 'POST reply-send'])
    expect(calls.find((c) => c.method === 'PUT')?.body).toContain('AI body')
  })
})

const PRODUCT = {
  id: '33333333-3333-4333-8333-333333333301',
  slug: 'panel',
  nameZh: '面板灯',
  sku: 'P-1',
  modelNo: null,
  categoryNameZh: null,
  status: 'DRAFT',
  confirmedFactCount: 0,
  localesWithCopy: [],
  updatedAtIso: '2026-12-27T00:00:00.000Z',
}
const aiHref = `/products/new-sku?tab=copy&product=${PRODUCT.id}`

describe('product AI text and translation is one step away', () => {
  it('the product row and the edit dialog link to it', async () => {
    await render(
      h(ProductsCatalogWorkbench, {
        locale: 'en',
        liveEnabled: true,
        initialSnapshot: { products: [PRODUCT], categories: [], uploadedImageAssets: [] },
      } as never),
    )
    expect(host.querySelector(`tbody a[href="${aiHref}"]`)?.textContent).toBe('AI text and translation')
    await press('[data-product-live-action="edit"]')
    expect(document.querySelector(`[data-product-live-form] a[href="${aiHref}"]`)).not.toBeNull()
  })

  it('the link opens the text tab on that product', async () => {
    const second = { id: PRODUCT.id, sku: 'P-1', nameZh: '面板灯' }
    const first = { id: '33333333-3333-4333-8333-333333333302', sku: 'P-2', nameZh: '另一件' }
    const stub = fetch
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
      url === '/api/merchant/products' ? Response.json({ products: [first, second], categories: [] }) : stub(url, init),
    )
    await render(
      h(NewSkuWorkbench, { locale: 'en', initialContext: { workspaceRef: 'W', actorRef: 'A' }, initialSection: 'copy', initialProductId: PRODUCT.id } as never),
    )
    await settle()
    expect(calls.some((c) => c.url.includes(`/products/${PRODUCT.id}/copy/`))).toBe(true)
    expect(calls.some((c) => c.url.includes(`/products/${first.id}/copy/`))).toBe(false)
  })
})
