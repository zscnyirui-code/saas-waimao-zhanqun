// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}
/// <reference lib="dom" />
// Batch 48: nothing to pay through yet is said plainly, with no card line; a full payment is called that.

import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'

const TOKEN = 'respond-page-token-0123456789abcdef'
const API = `/_api/quote/${TOKEN}`

const demo = buildDemoCompileInput()
const release = createStaticSiteRenderer().compileStaticSiteRelease({
  ...demo,
  buyerPages: { ...demo.buyerPages, quoteCheckoutEntry: { enabled: true } },
  site: { ...demo.site, settings: { ...demo.site.settings, locales: [...new Set([...demo.site.settings.locales, 'zh-TW' as const, 'ar' as const])] } },
})

interface Call {
  readonly method: string
  readonly url: string
  readonly body: unknown
}
interface Reply {
  readonly status: number
  readonly body: unknown
}

const quote = (status: string) => ({
  quoteNumber: 'QT-2026-0007',
  revision: 3,
  status,
  currency: 'USD',
  totalMinor: '760000',
  sellerLegalName: 'Respond Export Ltd.',
  validUntilIso: '2099-01-31T00:00:00.000Z',
  acceptedAtIso: status === 'ACCEPTED' ? '2026-12-20T08:00:00.000Z' : null,
  lines: [],
  paymentRequests: [],
})
const ACCEPT_OK: Reply = {
  status: 200,
  body: { status: 'ACCEPTED', quoteNumber: 'QT-2026-0007', revision: 3, acceptedAtIso: '2026-12-24T08:00:00.000Z', alreadyAccepted: false },
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

async function openPage(options: { file?: string; read?: Reply; view?: Reply; accept?: Reply } = {}) {
  const file = options.file ?? 'quote/index.html'
  const html = release.files[file]?.content
  if (typeof html !== 'string') throw new Error(`Missing compiled page ${file}`)
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const calls: Call[] = []
  const fetchStub = async (url: string, init: RequestInit = {}) => {
    const method = (init.method ?? 'GET').toUpperCase()
    calls.push({ method, url, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined })
    const read = options.read ?? { status: 200, body: quote('SENT') }
    const viewed = options.view ?? { status: 200, body: { status: 'VIEWED', firstViewedAtIso: '2026-12-24T08:00:00.000Z' } }
    const reply = method === 'GET' ? read : url.endsWith('/view') ? viewed : (options.accept ?? ACCEPT_OK)
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'content-type': 'application/json' } })
  }
  const win = {
    addEventListener: () => {},
    location: { pathname: `/${file.replace(/\/index\.html$/, '')}`, search: `?token=${TOKEN}` },
    fetch: fetchStub,
    document: doc,
    URLSearchParams,
    FormData,
    setTimeout,
    clearTimeout,
  }
  for (const [, src] of html.matchAll(/<script[^>]*\ssrc="\/([^"]+)"/g)) {
    const code = release.files[src ?? '']?.content
    if (typeof code === 'string' && code.includes('data-live-quote-entry')) runInNewContext(code, { ...win, window: win }, { timeout: 1000 })
  }
  await settle()

  const one = <T extends HTMLElement>(selector: string): T => {
    const el = doc.querySelector<T>(selector)
    if (!el) throw new Error(`Quote page has no ${selector}`)
    return el
  }
  return {
    doc,
    one,
    posts: (action: string) => calls.filter((c) => c.method === 'POST' && c.url === `${API}/${action}`),
    allPosts: () => calls.filter((c) => c.method === 'POST'),
    submit: (name: string) => {
      one<HTMLInputElement>('form[data-quote-accept-form] input[name="acceptedByName"]').value = name
      const event = new Event('submit', { bubbles: true, cancelable: true })
      one('form[data-quote-accept-form]').dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
    },
  }
}

describe('buyer quote page: before payment is requested', () => {
  const request = { milestoneSeq: 1, milestoneKind: 'DEPOSIT', label: '100% Order Settlement', currency: 'USD', amountMinor: '1', stillDueMinor: '1' }

  it('says the seller will send the details', async () => {
    const page = await openPage({ read: { status: 200, body: { ...quote('ACCEPTED'), paymentRequests: [] } } })
    expect(page.one('#bt-live-milestones').textContent).toBe('The seller will send you the payment details.')
  })

  it('names a whole-amount payment as a full payment', async () => {
    const paymentRequests = [{ ...request, method: 'BANK_TRANSFER', status: 'PENDING' }]
    const page = await openPage({ read: { status: 200, body: { ...quote('ACCEPTED'), paymentRequests } } })
    expect(page.one('#bt-live-milestones').textContent).toContain('Full payment')
    expect(page.one('#bt-live-milestones').textContent).not.toContain('Settlement')
  })

  it('speaks of cards only when a request can be paid by one', async () => {
    for (const [method, hidden] of [
      ['BANK_TRANSFER', true],
      ['PAYMENT_LINK', false],
    ] as const) {
      const read = { status: 200, body: { ...quote('ACCEPTED'), paymentRequests: [{ ...request, method, status: 'PENDING' }] } }
      const page = await openPage({ file: 'quote/checkout/index.html', read })
      expect(page.one('#bt-live-card-note').hidden).toBe(hidden)
    }
  })
})
