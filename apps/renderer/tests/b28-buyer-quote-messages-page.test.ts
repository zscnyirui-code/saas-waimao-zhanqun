// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}
/// <reference lib="dom" />
// E1-06: the published quote page has a message field next to Accept; the page's own compiled script runs here.
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'

const TOKEN = 'b28-message-page-token-0123456789'
const API = `/_api/quote/${TOKEN}`
const demo = buildDemoCompileInput()
const release = createStaticSiteRenderer().compileStaticSiteRelease({
  ...demo,
  buyerPages: { ...demo.buyerPages, quoteCheckoutEntry: { enabled: true } },
  site: { ...demo.site, settings: { ...demo.site.settings, locales: [...new Set([...demo.site.settings.locales, 'zh-TW' as const, 'ar' as const])] } },
})
const settle = () => new Promise((resolve) => setTimeout(resolve, 20))
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

async function openPage(file: string, postStatus = 201, paymentRequests: readonly unknown[] = []) {
  const html = release.files[file]?.content
  if (typeof html !== 'string') throw new Error(`Missing compiled page ${file}`)
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const posted: unknown[] = []
  const fetchStub = async (url: string, init: RequestInit = {}) => {
    if (url === `${API}/messages`) {
      if ((init.method ?? 'GET') === 'GET') return reply(200, { messages: [{ body: 'Earlier <b>question</b>', createdAtIso: '2026-12-20T08:00:00.000Z' }] })
      const sent = JSON.parse(String(init.body)) as { body: string }
      posted.push(sent)
      return reply(postStatus, { body: sent.body, createdAtIso: '2026-12-24T08:00:00.000Z' })
    }
    return reply(200, { quoteNumber: 'QT-2026-0007', revision: 1, status: 'SENT', currency: 'USD', totalMinor: '1', lines: [], paymentRequests })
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
  const submit = async (text: string) => {
    one<HTMLTextAreaElement>('[data-quote-message-form] textarea').value = text
    one('[data-quote-message-form]').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await settle()
  }
  return { one, doc, posted, submit }
}

describe('buyer quote page: messages', () => {
  it.each([
    ['quote/index.html', 'Ask a question or request a change'],
    ['zh-CN/quote/index.html', '提问或要求修改'],
    ['zh-TW/quote/index.html', '提問或要求修改'],
    ['ar/quote/index.html', 'اطرح سؤالاً أو اطلب تعديلاً'],
  ])('%s shows earlier messages as text and sends a new one', async (file, heading) => {
    const page = await openPage(file)
    const form = page.one('[data-quote-message-form]')
    expect(form.querySelector('h2')?.textContent).toBe(heading)
    const list = page.one('[data-quote-messages]')
    expect(list.textContent).toContain('Earlier <b>question</b>')
    expect(list.querySelector('b')).toBeNull()

    await page.submit('   ')
    expect(page.posted).toEqual([])
    expect(page.one('[data-quote-message-error]').hidden).toBe(false)

    await page.submit('  Can you ship by air?  ')
    expect(page.posted).toEqual([{ body: 'Can you ship by air?' }])
    expect(list.textContent).toContain('Can you ship by air?')
    expect(page.one<HTMLTextAreaElement>('textarea').value).toBe('')
  })

  it('keeps the text when the server refuses it', async () => {
    const page = await openPage('quote/index.html', 429)
    await page.submit('One more')
    expect(page.one('[data-quote-message-error]').textContent).toBe('Too many messages. Please try again later.')
    expect(page.one<HTMLTextAreaElement>('textarea').value).toBe('One more')
  })
})

describe('buyer quote page: money sent back', () => {
  const request = (over: Record<string, unknown>) => ({
    id: 'r',
    milestoneSeq: 1,
    milestoneKind: 'DEPOSIT',
    label: 'Deposit',
    method: 'BANK_TRANSFER',
    currency: 'USD',
    amountMinor: '240000',
    status: 'SUCCEEDED',
    checkoutUrl: null,
    transferReference: null,
    bankAccount: null,
    stillDueMinor: '0',
    ...over,
  })

  it.each([
    ['quote/index.html', 'Refunded', 'Returned to you', 'Kept by the seller'],
    ['zh-CN/quote/index.html', '已退款', '已退还给您', '卖家实收'],
  ])('%s says what was returned and offers nothing to pay', async (file, refunded, returned, kept) => {
    const full = await openPage(file, 201, [request({ status: 'REFUNDED', receivedMinor: '0', returnedMinor: '240000' })])
    const card = full.one('#bt-live-milestones .bt-card')
    expect(card.textContent).toContain(refunded)
    expect(card.textContent).toContain(`${returned}: USD 2400.00`)
    expect(card.querySelectorAll('button, form, input')).toHaveLength(0)

    const part = await openPage(file, 201, [request({ receivedMinor: '200000', returnedMinor: '40000' })])
    const text = part.one('[data-payment-received]').textContent ?? ''
    expect(text).toBe(`${kept}: USD 2000.00 · ${returned}: USD 400.00`)
  })
})
