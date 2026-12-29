// @vitest-environment happy-dom
// Batch 19 browser walk: FINANCE may read an inquiry but not reply; the detail page offered it the reply controls and the save was refused.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'

const ID = '11111111-1111-4111-8111-111111111101'
const WRITE_ACTIONS = ['generate-draft', 'save-draft', 'send-reply', 'assign-self']
let root: Root | null = null

afterEach(async () => {
  await act(async () => root?.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

async function open(canReply: boolean | undefined, locale: string) {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('fetch', async () =>
    Response.json({
      inquiry: {
        id: ID,
        status: 'NEW',
        channel: 'WEB_FORM',
        buyerName: 'Anna',
        buyerEmail: 'anna@keller-licht.example',
        message: 'Need 500 lamps',
        receivedAtIso: '2026-12-14T08:15:00.000Z',
        piiRedacted: false,
      },
      draft: null,
      outboundMessages: [],
    }),
  )
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root?.render(h(MobileInquiryDetail, { inquiryId: ID, locale, ...(canReply === undefined ? {} : { canReply }) })))
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(host.querySelector('[data-detail-state="loaded"]')).not.toBeNull()
  })
  await act(async () => host.querySelector<HTMLButtonElement>('[data-action="open-inquiry-more-sheet"]')?.click())
  return {
    claimButtons: [...host.querySelectorAll('[data-action="claim-inline"]')].map((el) => el.textContent),
    text: host.textContent ?? '',
    actions: WRITE_ACTIONS.filter((name) => host.querySelector(`[data-action="${name}"]`)),
    fields: host.querySelectorAll('textarea, input[name="subject"]').length,
    menu: [...document.querySelectorAll('[data-action-sheet-item]')].map((el) => el.getAttribute('data-action-sheet-item')),
  }
}

describe('inquiry detail for a role without reply permission', () => {
  it.each([
    ['en', 'cannot claim it, draft or send a reply'],
    ['zh-CN', '不能认领、起草或发送回复'],
  ])('shows the inquiry and the reason, and no reply control (%s)', async (locale, reason) => {
    const page = await open(false, locale)
    expect(page.text).toContain('Need 500 lamps')
    expect(page.text).toContain(reason)
    expect(page.text).not.toMatch(/claim it promptly|claim this inquiry|尽快认领|分给自己/i)
    expect(page.actions).toEqual([])
    expect(page.fields).toBe(0)
    expect(page.menu).toEqual(['copy-link', 'export'])
  })

  it.each([true, undefined])('keeps every control for a role that may reply (%s)', async (canReply) => {
    const page = await open(canReply, 'en')
    expect(page.actions).toEqual(WRITE_ACTIONS)
    expect(page.fields).toBeGreaterThan(1)
    expect(page.menu).toEqual(['assign', 'copy-link', 'export', 'mark-spam'])
  })
})

describe('an unclaimed inquiry on the phone', () => {
  it('has the claim button where it asks to claim it, not only under more actions', async () => {
    expect((await open(true, 'zh-CN')).claimButtons).toEqual(['分给自己处理'])
  })
})
