// @vitest-environment happy-dom
// Findings of the browser walk of batch 35, on screen. Only fetch is stubbed.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { InquiryNotificationRecoveryWorkbench } from '@/app/inquiries/notification-recovery/notification-recovery-workbench'
import messages from '@/app/products/new-sku/messages.en.json'
import { TrilingualCopyPanel } from '@/app/products/new-sku/trilingual-copy-panel'
import { MeteredTextBox } from '@/components/ai/metered-text-box'
import { InquiryNotificationRecoveryPanel } from '@/components/desktop/inquiries-notification-recovery'
import { AiReplyBox } from '@/components/inquiries/ai-reply-box'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
let root: ReturnType<typeof createRoot> | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  document.body.innerHTML = ''
})

async function show(element: Parameters<ReturnType<typeof createRoot>['render']>[0]) {
  const host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root?.render(element))
  await act(async () => new Promise((r) => setTimeout(r, 30)))
  return host
}
const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }))

it('names the dearer backup model, keeps the ledger rounding and links to the monthly budget', async () => {
  const price = { inputUsdMicrosPerMtok: '1000000', outputUsdMicrosPerMtok: '2000000' }
  const backup = { inputUsdMicrosPerMtok: '4000000', outputUsdMicrosPerMtok: '8000000' }
  const host = await show(
    h(MeteredTextBox, {
      locale: 'en',
      label: 'Draft',
      run: async () => null,
      status: { state: 'over_budget', upTo: { amountMicros: '7812', currency: 'USD' }, price, backup, canTopUp: true },
    } as never),
  )
  expect(host.textContent).toContain('Up to USD 0.007812 per request')
  expect(host.textContent).toContain('dearer backup model')
  expect(host.querySelector('[data-ai-backup]')?.textContent).toContain('USD 4.00')
  expect(host.querySelector('a')?.getAttribute('href')).toBe('/wallet/transfer')
})

const product = { productRef: 'P', rawProductId: 'a1000000-3737-4000-8000-000000000001', skuLabel: 'S', nameLabel: 'N' }
const panel = (extra: object) =>
  h(TrilingualCopyPanel, { copy: messages, products: [product], selectedProductRef: 'P', onSelectProductRef: () => {}, ...extra } as never)

it('shows the role message and no active button to a member who may not edit', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => json({ copy: null })),
  )
  const host = await show(panel({ canEdit: false }))
  expect(host.querySelector('[data-copy-no-role]')?.textContent).toContain('not edit them')
  for (const action of ['save-locale-copy', 'request-ai-copy']) expect(host.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)?.disabled).toBe(true)
})

it('shows the tick from the start for unticked AI text', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      url.endsWith('/copy/en')
        ? json({ copy: { locale: 'en', title: 'T', description: null, sellingPoints: [], applications: [] }, needsAiCheck: true })
        : json({ copy: null }),
    ),
  )
  const host = await show(panel({}))
  expect(host.querySelector('[data-ai-check]')).not.toBeNull()
  expect(host.querySelector<HTMLButtonElement>('[data-action="save-locale-copy"]')?.disabled).toBe(true)
})

it('asks a sales member to claim an unclaimed inquiry first', async () => {
  const inquiry = {
    id: product.rawProductId,
    status: 'NEW',
    buyerName: 'B',
    message: 'Hi',
    assigneeId: null,
    assigneeName: null,
    receivedAtIso: '2026-01-01T00:00:00Z',
    channel: 'FORM',
    piiRedacted: false,
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(() => json({ inquiry, events: [], draft: null, items: [], deliveries: [] })),
  )
  const host = await show(h(MobileInquiryDetail, { inquiryId: product.rawProductId, locale: 'en', claimFirst: true }))
  expect(host.querySelector('[data-claim-first]')?.textContent).toContain('Claim it first')
  expect(host.querySelector('[data-action="send-reply"]')).toBeNull()
})

it('puts the claim button at the message on the phone, and the reply box works right after it', async () => {
  const inquiry = {
    id: product.rawProductId,
    status: 'NEW',
    buyerName: 'B',
    message: 'Hi',
    assigneeId: null,
    receivedAtIso: '2026-01-01T00:00:00Z',
    channel: 'FORM',
  }
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      url.endsWith('/assign')
        ? json({ inquiry: { assigneeId: 'me', assigneeName: 'Me', status: 'IN_PROGRESS' } })
        : json({ inquiry, events: [], draft: null, outboundMessages: [], items: [], deliveries: [] }),
    ),
  )
  const host = await show(h(MobileInquiryDetail, { inquiryId: product.rawProductId, locale: 'en', claimFirst: true, currentUserId: 'me' }))
  await act(async () => host.querySelector<HTMLButtonElement>('[data-action="claim-inline"]')?.click())
  await act(async () => new Promise((r) => setTimeout(r, 30)))
  expect(host.querySelector('[data-claim-first]')).toBeNull()
  expect(host.querySelector('[data-action="send-reply"]')).not.toBeNull()
  // the AI box is there too, with no reload
  expect(host.querySelector('[data-action="ai-price"], [data-ai-box]')).not.toBeNull()
})

it('tells a sales member who may not see product texts so, with no empty boxes', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => json({ error: 'forbidden' }, 403)),
  )
  const host = await show(panel({ canEdit: false }))
  expect(host.querySelector('[data-copy-no-access]')?.textContent).toContain('cannot see product texts')
  expect(host.querySelector('input[name="copyTitle"]')).toBeNull()
})

it('shows the published price to its last digit', async () => {
  const price = { inputUsdMicrosPerMtok: '195000', outputUsdMicrosPerMtok: '1560000' }
  const host = await show(
    h(MeteredTextBox, {
      locale: 'en',
      label: 'Draft',
      run: async () => null,
      status: { state: 'ready', upTo: null, price, backup: null, canTopUp: true },
    } as never),
  )
  expect(host.textContent).toContain('USD 0.195 per million input')
  expect(host.textContent).toContain('USD 1.56 per million output')
})

it('shows no requested-products list where the products are not known', async () => {
  const host = await show(
    h(InquiryNotificationRecoveryPanel, {
      locale: 'en',
      data: { inquiryCode: 'I', state: 'email_failed', buyerName: 'B', buyerEmail: 'b@x.test', channelLabel: 'Web' },
    } as never),
  )
  expect(host.textContent).not.toContain('Requested products')
})

it('names a product by its model number on an English screen', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (url.includes('/ai-status')) return json({ state: 'ready', upTo: null, price: null, noProduct: true })
      return json({ products: [{ id: 'p1', nameZh: '投光灯', modelNo: 'FL-200', status: 'ACTIVE' }] })
    }),
  )
  const host = await show(
    h(AiReplyBox, { locale: 'en', inquiryId: product.rawProductId, language: 'en', tone: 'DETAILED', hasText: () => false, onApply: () => {} } as never),
  )
  await act(async () => host.querySelector<HTMLButtonElement>('[data-action="ai-price"]')?.click())
  await act(async () => new Promise((r) => setTimeout(r, 30)))
  const option = host.querySelector('select[name="aiLinkProduct"] option[value="p1"]')
  expect(option?.textContent).toBe('FL-200')
})

it('says why a resend is refused to a member who has not claimed the inquiry', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? json({ error: 'forbidden', reason: 'claim_first' }, 403)
        : json({
            inquiryId: product.rawProductId,
            actorRole: 'sales',
            canResend: true,
            mailChannelConfigured: true,
            items: [{ id: 'b1000000-3737-4000-8000-000000000002', channel: 'EMAIL', status: 'FAILED', recipient: 'b@x.test', kind: 'REPLY' }],
          }),
    ),
  )
  const host = await show(h(InquiryNotificationRecoveryWorkbench, { locale: 'en', initialInquiryId: product.rawProductId, initialActorRole: 'sales' } as never))
  await act(async () => host.querySelector<HTMLButtonElement>('[data-recovery-action="resend-original"]')?.click())
  await act(async () => new Promise((r) => setTimeout(r, 30)))
  expect(host.textContent).toContain('Claim it first')
  expect(host.querySelector('[data-permission-state="readonly"]')).toBeNull()
})
