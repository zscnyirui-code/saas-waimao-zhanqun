// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}
/// <reference lib="dom" />
// SITE-BUYER-QUOTE-RESPOND-REAL (E1-06, E1-09): the published quote page records the view and lets the buyer accept.
// Independent acceptance test: runs the page's own compiled script against the compiled HTML, with a scripted server.
// Page contract: form[data-quote-accept-form] with input[name="acceptedByName"] and a submit button;
// [data-quote-accept-error] (role="alert") for refusals; [data-quote-accepted] for the accepted state.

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

const shown = (el: HTMLElement) => el.closest('[hidden]') === null

describe('buyer quote page: view and accept', () => {
  it('shows the quote status in the buyer language, not the stored code', async () => {
    const page = await openPage({ file: 'ar/quote/index.html' })
    const text = page.one('#bt-live-meta-grid').textContent ?? ''
    expect(text).toContain('تمت المشاهدة')
    expect(text).not.toContain('VIEWED')
  })

  it.each([
    ['zh-TW', '銀行匯款', '待付款', '已接受', '30% 訂金'],
    ['ar', 'تحويل بنكي', 'بانتظار الدفع', 'مقبول', '30% دفعة مقدمة'],
  ])('%s: payment request without stored codes, merchant text isolated, accept works', async (locale, method, pending, accepted, stage) => {
    const body = {
      ...quote('SENT'),
      paymentTerms: '30% deposit, balance before shipment.',
      lines: [{ description: 'LED panel (IP65).', sku: 'P-60', quantity: '100', unit: 'pcs', unitPriceMinor: '7600', amountMinor: '760000' }],
      paymentRequests: [
        { milestoneSeq: 1, milestoneKind: 'DEPOSIT', label: '30% deposit', method: 'BANK_TRANSFER', status: 'PENDING', currency: 'USD', amountMinor: '228000' },
      ],
    }
    const page = await openPage({ file: `${locale}/quote/index.html`, read: { status: 200, body } })
    expect(page.doc.documentElement.getAttribute('dir')).toBe(locale === 'ar' ? 'rtl' : 'ltr')

    const card = page.one('#bt-live-milestones').textContent ?? ''
    expect(card).toContain(`${method} · ${pending}`)
    expect(card).not.toMatch(/BANK_TRANSFER|PENDING/)
    expect(card).toContain(`#1 ${stage} · USD 2280.00`)

    // Left-to-right merchant text must keep its own direction inside a right-to-left page
    const isolated = [...page.doc.querySelectorAll('#bt-live-quote-content bdi')].map((el) => el.textContent)
    expect(isolated).toEqual(
      expect.arrayContaining(['Respond Export Ltd.', '30% deposit, balance before shipment.', 'LED panel (IP65).', '100 pcs', `#1 ${stage}`, 'USD 2280.00']),
    )
    expect(page.one('input[name="acceptedByName"]').getAttribute('dir')).toBe('auto')

    page.submit('Clara Hoffmann')
    await settle()
    expect(page.posts('accept')).toHaveLength(1)
    expect(shown(page.one('[data-quote-accepted]'))).toBe(true)
    expect(page.one('#bt-live-meta-grid').textContent).toContain(accepted)
  })

  it.each([
    ['KWD', '760000', 'KWD 760.000'],
    ['BHD', '1234', 'BHD 1.234'],
    ['OMR', '5', 'OMR 0.005'],
    ['JPY', '7600', 'JPY 7600'],
    ['USD', '760000', 'USD 7600.00'],
  ])('shows %s amounts with the decimals of the currency', async (currency, totalMinor, shownAs) => {
    const page = await openPage({ read: { status: 200, body: { ...quote('SENT'), currency, totalMinor } } })
    expect(page.one('#bt-live-meta-grid').textContent).toContain(shownAs)
  })

  it('shows whole quantities without the stored zeros and keeps the screen-reader notice off the screen', async () => {
    const line = { description: 'LED panel', sku: 'P-60', unit: 'pcs', unitPriceMinor: '1', amountMinor: '1' }
    const body = { ...quote('SENT'), lines: ['100.000', '2.500', '100'].map((quantity) => ({ ...line, quantity })) }
    const page = await openPage({ read: { status: 200, body } })
    expect([...page.doc.querySelectorAll('#bt-live-lines-tbody td:nth-of-type(2)')].map((el) => el.textContent)).toEqual(['100 pcs', '2.5 pcs', '100 pcs'])
    expect(page.doc.querySelector('style')?.textContent).toMatch(/\.bt-sr-only\s*\{[^}]*position:\s*absolute/)
  })

  it('keeps bank details aligned with their labels and in their own direction', async () => {
    const bankAccount = {
      holderName: 'Lumen Co., Ltd.',
      bankName: 'Bank of China',
      bankCountry: 'CN',
      accountNumber: 'GB29NWBK60161331927890',
      currency: 'USD',
    }
    const paymentRequests = [{ milestoneSeq: 1, label: 'Deposit', method: 'BANK_TRANSFER', status: 'PENDING', currency: 'USD', amountMinor: '1', bankAccount }]
    const page = await openPage({ file: 'ar/quote/index.html', read: { status: 200, body: { ...quote('SENT'), paymentRequests } } })
    const values = [...page.doc.querySelectorAll<HTMLElement>('[data-bank-account] dd')]
    expect(values.length).toBeGreaterThan(3)
    for (const dd of values) {
      expect(dd.getAttribute('dir')).toBeNull()
      expect(dd.querySelector('bdi')?.textContent).toBe(dd.textContent)
    }
  })

  it('reports the view with one POST after the quote is shown', async () => {
    const page = await openPage()
    expect(page.posts('view')).toHaveLength(1)
    expect(page.allPosts()).toHaveLength(1)
  })

  it('still shows the quote and the accept form when reporting the view fails', async () => {
    const page = await openPage({ view: { status: 500, body: { code: 'internal' } } })
    expect(page.posts('view')).toHaveLength(1)
    expect(shown(page.one('#bt-live-quote-content'))).toBe(true)
    expect(shown(page.one('form[data-quote-accept-form]'))).toBe(true)
  })

  it('a quote that cannot be read sends no POST and offers no accept form', async () => {
    const page = await openPage({ read: { status: 404, body: { code: 'not_found', message: 'Quote not found' } } })
    expect(page.allPosts()).toEqual([])
    expect(shown(page.one('#bt-live-quote-unavailable'))).toBe(true)
    expect(shown(page.one('form[data-quote-accept-form]'))).toBe(false)
  })

  it('sends the name and the version on screen, then shows accepted and leads to checkout', async () => {
    const page = await openPage()
    const input = page.one<HTMLInputElement>('form[data-quote-accept-form] input[name="acceptedByName"]')
    expect(page.doc.querySelector(`label[for="${input.id}"]`)?.textContent?.trim()).toBeTruthy()
    expect(shown(page.one('[data-quote-accepted]'))).toBe(false)

    page.submit('Clara Hoffmann')
    page.submit('Clara Hoffmann')
    await settle()
    expect(page.posts('accept').map((c) => c.body)).toEqual([{ acceptedByName: 'Clara Hoffmann', revision: 3 }])
    expect(shown(page.one('form[data-quote-accept-form]'))).toBe(false)
    expect(shown(page.one('[data-quote-accepted]'))).toBe(true)
    const checkout = page.one('#bt-live-go-checkout')
    expect(shown(checkout)).toBe(true)
    expect(checkout.getAttribute('href')).toBe(`/quote/checkout?token=${TOKEN}`)
  })

  it('does not send an empty name', async () => {
    const page = await openPage()
    page.submit('   ')
    await settle()
    expect(page.posts('accept')).toEqual([])
    expect(shown(page.one('[data-quote-accepted]'))).toBe(false)
  })

  it('an already accepted quote opens as accepted, without the form', async () => {
    const page = await openPage({ read: { status: 200, body: quote('ACCEPTED') } })
    expect(shown(page.one('form[data-quote-accept-form]'))).toBe(false)
    expect(shown(page.one('[data-quote-accepted]'))).toBe(true)
  })

  it.each([
    ['expired or withdrawn', 404, 'not_found'],
    ['replaced by a newer version', 409, 'conflict'],
  ])('%s while the page was open: readable message, not accepted, name kept', async (_label, status, code) => {
    const page = await openPage({ accept: { status, body: { code, message: `raw server text ${code}` } } })
    page.submit('Clara Hoffmann')
    await settle()
    const alert = page.one('[data-quote-accept-error]')
    expect(alert.getAttribute('role')).toBe('alert')
    expect(shown(alert)).toBe(true)
    expect(alert.textContent?.trim()).toBeTruthy()
    expect(alert.textContent).not.toContain('raw server text')
    expect(shown(page.one('[data-quote-accepted]'))).toBe(false)
    expect(page.one<HTMLInputElement>('input[name="acceptedByName"]').value).toBe('Clara Hoffmann')
  })

  it('uses the page language for the form, the accepted state and refusals', async () => {
    const refused = { accept: { status: 404, body: { code: 'not_found' } } }
    const en = await openPage(refused)
    const zh = await openPage({ ...refused, file: 'zh-CN/quote/index.html' })
    for (const page of [en, zh]) page.submit('Clara Hoffmann')
    await settle()
    for (const selector of ['form[data-quote-accept-form] button[type="submit"]', '[data-quote-accepted]', '[data-quote-accept-error]']) {
      expect(en.one(selector).textContent, selector).toMatch(/[A-Za-z]{3}/)
      expect(en.one(selector).textContent, selector).not.toMatch(/\p{Script=Han}/u)
      expect(zh.one(selector).textContent, selector).toMatch(/\p{Script=Han}/u)
    }
  })
})

describe('buyer quote page: when a payment is due', () => {
  it.each([
    ['quote/index.html', 'Payment due: 2099-02-03'],
    ['zh-TW/quote/index.html', '付款期限: 2099-02-03'],
    ['ar/quote/index.html', 'تاريخ استحقاق الدفع: 2099-02-03'],
  ])('%s shows the due date of an open request only', async (file, line) => {
    const request = { milestoneSeq: 1, milestoneKind: 'DEPOSIT', label: 'Deposit', method: 'BANK_TRANSFER', currency: 'USD', amountMinor: '228000' }
    const body = {
      ...quote('SENT'),
      paymentRequests: [
        { ...request, status: 'PENDING', expiresAtIso: '2099-02-03T10:00:00.000Z' },
        { ...request, milestoneSeq: 2, status: 'SUCCEEDED', expiresAtIso: '2099-03-04T10:00:00.000Z' },
      ],
    }
    const page = await openPage({ file, read: { status: 200, body } })
    const card = page.one('#bt-live-milestones').textContent ?? ''
    expect(card).toContain(line)
    expect(card).not.toContain('2099-03-04')
  })
})

describe('buyer quote page: an overdue bank transfer', () => {
  const account = { holderName: 'Link Co', bankName: 'Synthetic Bank', bankCountry: 'CN', swiftBic: null, currency: 'USD', accountNumber: '0000000000' }
  const request = { milestoneSeq: 1, milestoneKind: 'DEPOSIT', label: 'Deposit', method: 'BANK_TRANSFER', currency: 'USD', amountMinor: '228000' }
  const late = { ...request, status: 'PENDING', overdue: true, expiresAtIso: '2001-02-03T10:00:00.000Z' }
  const cardsOf = async (file: string, paymentRequests: unknown[]) => {
    const page = await openPage({ file, read: { status: 200, body: { ...quote('SENT'), paymentRequests } } })
    return page.one('#bt-live-milestones').textContent ?? ''
  }

  it.each([
    ['quote/index.html', 'You can still pay by bank transfer'],
    ['zh-TW/quote/index.html', '您仍可透過銀行匯款付款'],
    ['ar/quote/index.html', 'لا يزال بإمكانك الدفع'],
  ])('%s says so on the overdue request only', async (file, words) => {
    const cards = await cardsOf(file, [
      { ...late, bankAccount: account },
      { ...request, milestoneSeq: 2, status: 'PENDING', overdue: false, expiresAtIso: '2099-03-04T10:00:00.000Z', bankAccount: account },
    ])
    expect(cards.split(words)).toHaveLength(2)
  })

  it.each([
    ['quote/index.html', 'Contact the seller for the account', 'You can still pay'],
    ['zh-TW/quote/index.html', '請聯絡賣家取得收款帳戶', '您仍可透過銀行匯款付款'],
    ['ar/quote/index.html', 'تواصل مع البائع للحصول على بيانات الحساب', 'لا يزال بإمكانك الدفع'],
  ])('%s asks the buyer to contact the seller when no account can be shown', async (file, words, never) => {
    const cards = await cardsOf(file, [{ ...late, bankAccount: null }])
    expect(cards).toContain(words)
    expect(cards).not.toContain(never)
  })
})

describe('buyer quote page: a shipped order', () => {
  it.each([
    ['quote/index.html', 'Tracking number'],
    ['zh-TW/quote/index.html', '運單號'],
  ])('%s shows the carrier and the tracking number', async (file, label) => {
    const body = {
      ...quote('ACCEPTED'),
      paymentRequests: [],
      shipment: { shippedAtIso: '2026-03-01T10:00:00.000Z', carrier: 'DHL', trackingNumber: 'JD0140001' },
    }
    const page = await openPage({ file, read: { status: 200, body } })
    const meta = page.one('#bt-live-meta-grid').textContent ?? ''
    for (const part of [label, 'DHL JD0140001', '2026-03-01']) expect(meta).toContain(part)
  })
})

describe('buyer quote page: our own stage labels in every language', () => {
  const request = {
    milestoneKind: 'DEPOSIT',
    method: 'BANK_TRANSFER',
    currency: 'USD',
    amountMinor: '100',
    status: 'SUCCEEDED',
    expiresAtIso: '2099-01-01T00:00:00.000Z',
  }
  it.each([
    ['zh-TW/quote/index.html', ['30% 訂金', '70% 尾款', '訂單全款']],
    ['ar/quote/index.html', ['30% دفعة مقدمة', '70% الرصيد', 'كامل قيمة الطلب']],
  ])('%s translates them and leaves what the seller typed', async (file, words) => {
    const body = {
      ...quote('SENT'),
      paymentRequests: [
        { ...request, milestoneSeq: 1, label: '30% deposit' },
        { ...request, milestoneSeq: 2, milestoneKind: 'BALANCE', label: '70% balance' },
        { ...request, milestoneSeq: 3, milestoneKind: 'CUSTOM', label: '100% Order Settlement' },
        { ...request, milestoneSeq: 4, label: 'Deposit for tooling' },
      ],
    }
    const page = await openPage({ file, read: { status: 200, body } })
    const cards = page.one('#bt-live-milestones').textContent ?? ''
    for (const part of [...words, 'Deposit for tooling']) expect(cards).toContain(part)
    expect(cards).not.toMatch(/30% deposit|70% balance/)
  })

  it('uses one word for a bank transfer in traditional Chinese', async () => {
    const body = { ...quote('SENT'), paymentRequests: [{ ...request, milestoneSeq: 1, label: 'x', status: 'PENDING', overdue: true, bankAccount: null }] }
    const withAccount = {
      ...body,
      paymentRequests: [
        {
          ...body.paymentRequests[0],
          bankAccount: { holderName: 'a', bankName: 'b', bankCountry: 'CN', swiftBic: null, currency: 'USD', accountNumber: '0000' },
        },
      ],
    }
    const page = await openPage({ file: 'zh-TW/quote/index.html', read: { status: 200, body: withAccount } })
    const cards = page.one('#bt-live-milestones').textContent ?? ''
    expect(cards).toContain('銀行匯款')
    expect(cards).not.toContain('銀行轉帳')
  })
})
