// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}
/// <reference lib="dom" />
// E2 / E3-09: the quote page shows what was received and is still due, says when a slip was not accepted, and shows no
// stored codes. Runs the page's own compiled script against the compiled HTML.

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
const ACCEPT_OK: Reply = { status: 200, body: {} }
const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

async function openPage(options: { file?: string; read?: Reply; reread?: Reply; view?: Reply; accept?: Reply } = {}) {
  let reads = 0
  const file = options.file ?? 'quote/index.html'
  const html = release.files[file]?.content
  if (typeof html !== 'string') throw new Error(`Missing compiled page ${file}`)
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const calls: Call[] = []
  const fetchStub = async (url: string, init: RequestInit = {}) => {
    const method = (init.method ?? 'GET').toUpperCase()
    calls.push({ method, url, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined })
    // `reread` answers every read after the first: what the server holds once a slip went in
    const first = options.read ?? { status: 200, body: quote('SENT') }
    const read = method === 'GET' && reads++ > 0 && options.reread ? options.reread : first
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

const request = (over: Record<string, unknown> = {}) => ({
  id: 'pr-1',
  milestoneSeq: 2,
  milestoneKind: 'BALANCE',
  label: '70% balance',
  method: 'BANK_TRANSFER',
  status: 'PENDING',
  currency: 'USD',
  amountMinor: '129500',
  receivedMinor: '100000',
  stillDueMinor: '29500',
  slipRejected: false,
  ...over,
})
const cards = async (file: string, ...paymentRequests: Record<string, unknown>[]) => {
  const page = await openPage({ file, read: { status: 200, body: { ...quote('VIEWED'), paymentRequests } } })
  return page.one('#bt-live-milestones')
}
const EN = 'quote/index.html'
const ZH = 'zh-CN/quote/index.html'

describe('buyer quote page: what was paid and what was refused', () => {
  it('shows received and still due with the currency decimals', async () => {
    expect((await cards(EN, request())).textContent).toContain('Received: USD 1000.00 · Still due: USD 295.00')
    const kwd = await cards(ZH, request({ currency: 'KWD', amountMinor: '129500', receivedMinor: '100000', stillDueMinor: '29500' }))
    expect(kwd.textContent).toContain('已收到: KWD 100.000 · 还需支付: KWD 29.500')
  })

  it('prefills the slip amount with what is still due', async () => {
    expect((await cards(EN, request())).querySelector<HTMLInputElement>('[data-slip-form] input[name="amount"]')?.value).toBe('295.00')
  })

  it('says nothing about money while nothing is confirmed', async () => {
    const card = await cards(EN, request({ receivedMinor: '0', stillDueMinor: '129500' }))
    expect(card.textContent).not.toContain('Received')
    expect(card.querySelector('[data-slip-rejected]')).toBeNull()
  })

  it.each([
    [EN, 'could not match'],
    [ZH, '无法将您的转账凭证'],
    ['zh-TW/quote/index.html', '無法將您的匯款憑證'],
    ['ar/quote/index.html', 'تعذّرت مطابقة'],
  ])('%s: says that the slip was not accepted and keeps the upload form', async (file, wording) => {
    const card = await cards(file, request({ slipRejected: true }))
    expect(card.querySelector('[data-slip-rejected]')?.textContent).toContain(wording)
    expect(card.querySelector('[data-slip-form]')).not.toBeNull()
  })

  it.each([
    [202, false],
    [500, true],
  ])('a new slip answered with %i: the old refusal is still shown = %s', async (status, stillShown) => {
    const paymentRequests = [request({ slipRejected: true })]
    const after = [request({ slipSentAtIso: '2026-12-28T09:30:00.000Z', slipCoversDue: true })]
    const page = await openPage({
      read: { status: 200, body: { ...quote('VIEWED'), paymentRequests } },
      reread: { status: 200, body: { ...quote('VIEWED'), paymentRequests: after } },
      accept: { status, body: {} },
    })
    const input = page.one<HTMLInputElement>('[data-slip-form] input[name="slip"]')
    Object.defineProperty(input, 'files', { value: [new File(['%PDF-1.4'], 'slip.pdf', { type: 'application/pdf' })] })
    page.one('[data-slip-form]').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await settle()
    expect(page.one('[data-slip-message]').textContent).toContain(status === 202 ? 'We received your slip' : 'was not sent')
    expect(page.doc.querySelector('[data-slip-rejected]') !== null).toBe(stillShown)
    expect(page.one('[data-payment-status]').textContent).toBe(status === 202 ? 'Slip received, being checked' : 'Awaiting payment')
  })

  it.each([EN, ZH, 'zh-TW/quote/index.html', 'ar/quote/index.html'])('%s: names every method and state the database allows', async (file) => {
    const methods = ['PSP', 'BANK_TRANSFER', 'PAYMENT_LINK']
    const states = ['PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'EXPIRED', 'REFUNDED', 'DISPUTED']
    const list = await cards(file, ...states.map((status, i) => request({ id: `pr-${i}`, status, method: methods[i % 3] })))
    expect(list.textContent).not.toMatch(new RegExp([...methods, ...states].join('|')))
    for (const status of ['SENT', 'VIEWED', 'ACCEPTED']) {
      const page = await openPage({ file, read: { status: 200, body: quote(status) }, view: { status: 500, body: {} } })
      expect(page.one('#bt-live-meta-grid').textContent).not.toContain(status)
    }
  })

  it.each([
    [EN, 'We received your bank slip on 2026-12-28', 'being checked', 'Send another file', 'Awaiting payment'],
    [ZH, '我们已于 2026-12-28 收到您的转账凭证', '核对中', '再发送一个文件', '待付款'],
    ['zh-TW/quote/index.html', '我們已於 2026-12-28 收到您的匯款憑證', '核對中', '再傳送一個檔案', '待付款'],
    ['ar/quote/index.html', '2026-12-28', 'قيد التحقق', 'إرسال ملف آخر', 'بانتظار الدفع'],
  ])('%s: b45: a slip that waits is said, and another file is a step of its own', async (file, received, checking, another, waitingWords) => {
    const card = await cards(file, request({ slipSentAtIso: '2026-12-28T09:30:00.000Z', slipCoversDue: true, overdue: true }))
    expect(card.querySelector('[data-slip-waiting]')?.textContent).toContain(received)
    const state = card.querySelector('[data-payment-status]')?.textContent
    expect(state).toContain(checking)
    expect(state).not.toContain(waitingWords)
    expect(card.querySelector('[data-payment-overdue]')).toBeNull()
    const form = card.querySelector<HTMLFormElement>('[data-slip-form]')
    expect(form?.hidden).toBe(true)
    const more = card.querySelector<HTMLButtonElement>('[data-slip-another]')
    expect(more?.textContent).toBe(another)
    more?.click()
    expect(form?.hidden).toBe(false)
    expect(card.querySelector('[data-slip-another]')).toBeNull()
  })

  it.each([
    [EN, 'the rest of the amount is still due', 'no need to pay', 'Awaiting payment'],
    [ZH, '其余款项仍需支付', '无需重复付款', '待付款'],
    ['zh-TW/quote/index.html', '其餘款項仍需支付', '無需重複付款', '待付款'],
    ['ar/quote/index.html', 'لا يزال باقي المبلغ مستحقًا', 'لا حاجة إلى الدفع', 'بانتظار الدفع'],
  ])('%s: b45: a waiting slip that does not cover what is due keeps the rest due', async (file, rest, settled, waitingWords) => {
    const card = await cards(file, request({ slipSentAtIso: '2026-12-28T09:30:00.000Z', slipCoversDue: false, overdue: true }))
    const said = card.querySelector('[data-slip-waiting]')?.textContent
    expect(said).toContain('2026-12-28')
    expect(said).toContain(rest)
    expect(said).not.toContain(settled)
    expect(card.querySelector('[data-payment-status]')?.textContent).toBe(waitingWords)
    expect(card.querySelector('[data-payment-overdue]')).not.toBeNull()
    expect(card.querySelector<HTMLFormElement>('[data-slip-form]')?.hidden).toBe(true)
  })

  const DATE = '2026-12-28T09:30:00.000Z'
  const body = (over: Record<string, unknown>) => ({ status: 200, body: { ...quote('VIEWED'), paymentRequests: [request({ overdue: true, ...over })] } })
  const sendSlip = async (page: Awaited<ReturnType<typeof openPage>>, amount: string) => {
    const input = page.one<HTMLInputElement>('[data-slip-form] input[name="slip"]')
    Object.defineProperty(input, 'files', { value: [new File(['%PDF-1.4'], 'slip.pdf', { type: 'application/pdf' })] })
    page.one<HTMLInputElement>('[data-slip-form] input[name="amount"]').value = amount
    page.one('[data-slip-form]').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await settle()
  }

  it.each([
    [EN, 'We received your slip', 'still due', 'Slip received, being checked'],
    [ZH, '我们已收到您的凭证', '仍需支付', '凭证已收到，核对中'],
    ['zh-TW/quote/index.html', '我們已收到您的憑證', '仍需支付', '憑證已收到，核對中'],
    ['ar/quote/index.html', 'استلمنا إيصالك', 'لا يزال باقي المبلغ مستحقًا', 'استُلم الإيصال وهو قيد التحقق'],
  ])('%s: b45: a second slip that completes the sum ends the call to pay, as the server now says', async (file, received, rest, checking) => {
    const page = await openPage({
      file,
      read: body({ slipSentAtIso: DATE, slipCoversDue: false }),
      reread: body({ slipSentAtIso: DATE, slipCoversDue: true }),
      accept: { status: 202, body: {} },
    })
    // what is left to cover would tell the slip's amount: the server does not say it, so nothing is filled in
    expect(page.one<HTMLInputElement>('[data-slip-form] input[name="amount"]').value).toBe('')
    page.one<HTMLButtonElement>('[data-slip-another]').click()
    await sendSlip(page, '195.00')
    const said = page.one('[data-slip-message]').textContent
    expect(said).toContain(received)
    expect(said).not.toContain(rest)
    expect(page.one('[data-payment-status]').textContent).toBe(checking)
    expect(page.doc.querySelector('[data-slip-waiting]')).toBeNull()
    expect(page.doc.querySelector('[data-payment-overdue]')).toBeNull()
  })

  it('b45: an upload of less than what is due says the rest is still due', async () => {
    const page = await openPage({ read: body({}), reread: body({ slipSentAtIso: DATE, slipCoversDue: false }), accept: { status: 202, body: {} } })
    await sendSlip(page, '100.00')
    expect(page.one('[data-slip-message]').textContent).toContain('the rest of the amount is still due')
    expect(page.one('[data-payment-status]').textContent).toBe('Awaiting payment')
    expect(page.doc.querySelector('[data-payment-overdue]')).not.toBeNull()
  })

  it('b45: when the quote cannot be read again, only the receipt of the slip is said', async () => {
    const page = await openPage({
      read: body({ slipSentAtIso: DATE, slipCoversDue: false }),
      reread: { status: 500, body: {} },
      accept: { status: 202, body: {} },
    })
    page.one<HTMLButtonElement>('[data-slip-another]').click()
    await sendSlip(page, '195.00')
    expect(page.one('[data-slip-message]').textContent).toBe('We received your slip. The seller will check it against their bank account.')
    expect(page.doc.querySelector('[data-slip-waiting]')).toBeNull()
    expect(page.one('[data-payment-status]').textContent).toBe('Awaiting payment')
  })

  it('translates the platform default stage labels on the Chinese page and leaves typed text alone', async () => {
    const card = await cards(
      ZH,
      request({ milestoneSeq: 1, milestoneKind: 'DEPOSIT', label: '30% deposit' }),
      request(),
      request({ milestoneKind: 'DEPOSIT', label: '100% Order Settlement' }),
      request({ label: '70% balance before shipment' }),
    )
    const titles = [...card.querySelectorAll('h3')].map((h) => h.textContent)
    expect(titles[0]).toContain('#1 30% 定金')
    expect(titles[1]).toContain('#2 70% 尾款')
    expect(titles[2]).toContain('订单全款')
    expect(titles[3]).toContain('70% balance before shipment')
    expect((await cards(EN, request())).textContent).toContain('70% balance')
  })
})
