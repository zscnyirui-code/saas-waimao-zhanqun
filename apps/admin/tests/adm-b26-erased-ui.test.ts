// @vitest-environment happy-dom
// Third walk, on the screens: no reply controls for an erased buyer, and an ended session is said on Load inbox.
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InquiryStudioWorkbench } from '@/app/inquiries/studio/inquiry-studio-workbench'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }) }))

const ID = '11111111-1111-4111-8111-111111111199'
const LINE = { en: "The buyer's data has been erased", 'zh-CN': '买家的数据已删除' }
let root: Root | null = null
beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true))
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
async function mount(node: ReactNode) {
  const host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root?.render(node))
  await settle()
  await settle()
  return host
}
const click = async (selector: string) => {
  await act(async () => document.querySelector<HTMLElement>(selector)?.click())
  await settle()
  await settle()
}
const item = {
  id: ID,
  status: 'NEW',
  isMine: true,
  assigneeId: ID,
  channel: 'WEB_FORM',
  buyerName: null,
  buyerCompany: null,
  buyerCountry: null,
  buyerEmail: null,
  buyerPhone: null,
  messagePreview: '[erased]',
  message: '[erased]',
  receivedAtIso: '2026-12-15T09:00:00.000Z',
  updatedAtIso: '2026-12-15T09:00:00.000Z',
  piiRedacted: false,
  buyerErased: true,
}

describe.each(['en', 'zh-CN'] as const)('erased buyer (%s)', (locale) => {
  it('studio shows the line and no reply controls', async () => {
    const host = await mount(
      h(InquiryStudioWorkbench, {
        locale,
        fetchTelemetry: false,
        initialSnapshot: { actorRole: 'admin', channelConfigured: true, initialSelectedInquiryId: ID, inquiries: [item] },
      }),
    )
    expect(host.textContent).toContain(LINE[locale])
    expect(host.querySelector('[data-inq-state-card="needs_approval"]')).toBeNull()
    for (const action of ['edit-draft', 'approve-send', 'create-quote', 'save-draft', 'confirm-pending-commitments']) {
      expect(host.querySelector(`[data-studio-action="${action}"]`), action).toBeNull()
    }
    expect(host.textContent).not.toMatch(/Needs Approval|待审批|需审批/)
  })

  it('desktop inbox drawer has no composer', async () => {
    vi.stubGlobal('fetch', async (url: string) =>
      url.includes(ID) ? Response.json({ inquiry: item, draft: null, outboundMessages: [] }) : Response.json({ items: [item] }),
    )
    await mount(h(SalesInquiriesDesktop, { locale, escalationHref: '/e', escalationLabel: 'E', liveEnabled: true, autoLoad: true }))
    await click('[data-action="open-inquiry-studio"]')
    expect(document.body.textContent).toContain(LINE[locale])
    expect(document.querySelector('[data-inquiry-draft-field]')).toBeNull()
    expect(document.querySelector('[data-inquiry-studio-action="save-draft"]')).toBeNull()
  })

  it('phone detail has no composer', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ inquiry: item, draft: null, outboundMessages: [] }))
    const host = await mount(h(MobileInquiryDetail, { inquiryId: ID, locale }))
    expect(host.textContent).toContain(LINE[locale])
    for (const action of ['generate-draft', 'save-draft']) expect(host.querySelector(`[data-action="${action}"]`), action).toBeNull()
  })
})

describe('session ended', () => {
  it.each([
    ['en', 'Your session has expired'],
    ['zh-CN', '登录已失效'],
  ])('Load inbox says so and drops the old list (%s)', async (locale, words) => {
    let status = 200
    vi.stubGlobal('fetch', async () =>
      status === 200 ? Response.json({ items: [{ ...item, buyerErased: false, buyerName: 'Old Buyer' }] }) : Response.json({}, { status }),
    )
    const host = await mount(h(SalesInquiriesDesktop, { locale, escalationHref: '/e', escalationLabel: 'E', liveEnabled: true }))
    await click('[data-action="load-inquiry-inbox"]')
    expect(host.textContent).toContain('Old Buyer')
    status = 401
    await click('[data-action="load-inquiry-inbox"]')
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(words)
    expect(host.querySelector('a[href="/login"]')).not.toBeNull()
    expect(host.textContent).not.toContain('Old Buyer')
  })
})
