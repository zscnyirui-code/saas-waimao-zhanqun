// @vitest-environment happy-dom
// I5-04 / I5-01: /settings/privacy-dsar shows the merchant the data requests its buyers made: who asked, for what, by when,
// and a way to answer them. Payload shape: see i5-04-buyer-data-requests-real-flow.test.ts.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildDsarAccountSummary, formatDsarTimestamp } from '@/app/settings/privacy-dsar/privacy-dsar-model'
import { PrivacyDsarWorkbench } from '@/app/settings/privacy-dsar/privacy-dsar-workbench'

const NOW = Date.parse('2026-12-20T00:00:00.000Z')
const BUYER = 'hannah@buyer.example.invalid'
const BUYER_REQUEST = {
  id: 'a1520000-0000-4000-8000-000000000031',
  kind: 'erasure',
  status: 'RECEIVED',
  requesterName: 'Hannah Koch',
  requesterEmail: BUYER as string | null,
  note: 'Please erase my enquiry.',
  createdAt: '2026-12-01T08:00:00.000Z',
  dueAt: '2026-12-31T08:00:00.000Z',
}

describe('I5-04 buyer data requests on /settings/privacy-dsar', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  async function show(locale: 'zh-CN' | 'en', buyerRequests: unknown[]) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ actorRole: 'owner', requests: [], buyerRequests })),
    )
    const accountSummary = buildDsarAccountSummary({
      rawTenantId: 'a1520000-0000-4000-8000-000000000001',
      rawUserId: 'a1520000-0000-4000-8000-000000000011',
      locale,
    })
    await act(async () => root.render(h(PrivacyDsarWorkbench, { locale, accountSummary, nowMs: NOW })))
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0))
    })
    expect(host.querySelector('[data-collection-status="ready"]')).not.toBeNull()
  }

  for (const locale of ['zh-CN', 'en'] as const) {
    it(`${locale}: names the buyer, the request and the deadline, and lets the merchant write back`, async () => {
      await show(locale, [BUYER_REQUEST])
      expect(host.textContent).toContain('Hannah Koch')
      expect(host.textContent).toContain('Please erase my enquiry.')
      expect(host.textContent).toContain(formatDsarTimestamp(BUYER_REQUEST.dueAt, locale))
      expect(host.querySelector(`a[href^="mailto:${BUYER}"]`)).not.toBeNull()
      expect(host.innerHTML).not.toContain(BUYER_REQUEST.id)
    })
  }

  it('offers no reply link when the contact is withheld from a viewer', async () => {
    await show('en', [{ ...BUYER_REQUEST, requesterName: null, requesterEmail: null }])
    expect(host.textContent).toContain('Please erase my enquiry.')
    expect(host.querySelector('a[href^="mailto:"]')).toBeNull()
  })
})
