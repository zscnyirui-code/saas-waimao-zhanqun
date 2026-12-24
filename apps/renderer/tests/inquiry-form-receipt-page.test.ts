// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}
/// <reference lib="dom" />

// SITE-INQUIRY-RECEIPT-REAL: independent acceptance tests for the page script of the plain inquiry form.
// The script asks for the same receipt the /inquiry page uses (X-Inquiry-Receipt-Mode: durable-ref) and shows success
// only for a complete receipt answer, 202 { accepted: true, receiptRef: "INQ-<16 HEX>" }. Anything else keeps the buyer's
// entries and is never shown as success. Holds for sites built with and without a human check (Turnstile) site key.

import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { type CompiledReleaseArtifact, createStaticSiteRenderer } from '../src/index.ts'

const RECEIPT_REF = 'INQ-0123456789ABCDEF'
const SUCCESS = { en: 'Thank you, we will reply soon.', 'zh-CN': '感谢您的询盘，我们会尽快回复。' }

function compileSite(turnstileSiteKey?: string): CompiledReleaseArtifact {
  const demo = buildDemoCompileInput()
  const formDocument = (block: 'InquiryForm' | 'ContactForm') => {
    const page = (locale: 'en' | 'zh-CN') => ({
      root: { props: { title: 'Form page' } },
      content: [
        {
          type: block,
          props: {
            id: 'receipt-form',
            _v: 1,
            title: 'Ask us',
            submitLabel: 'Send',
            consentText: 'I agree to be contacted.',
            ...(block === 'InquiryForm' ? { extraFields: ['company'], successMessage: SUCCESS[locale] } : { showPhone: true, showSubject: true }),
          },
        },
      ],
    })
    return { schemaVersion: 1, locales: { en: page('en'), 'zh-CN': page('zh-CN') } }
  }
  return createStaticSiteRenderer().compileStaticSiteRelease({
    ...demo,
    ...(turnstileSiteKey ? { turnstileSiteKey } : {}),
    site: {
      ...demo.site,
      pages: demo.site.pages.map((page) => {
        if (page.type === 'HOME') return { ...page, document: formDocument('InquiryForm') }
        if (page.type === 'CONTACT') return { ...page, document: formDocument('ContactForm') }
        return page
      }),
    },
  })
}

const PLAIN_SITE = compileSite()
const CHECKED_SITE = compileSite('0x4AAAAAAATestTurnstileKey001')

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

async function submitForm(site: CompiledReleaseArtifact, file: string, answer: Response) {
  const doc = new DOMParser().parseFromString(site.files[file]!.content, 'text/html')
  const script = site.files[site.hashedInteractiveJsPath!]!.content
  const fetchSpy = vi.fn(async (_url: string, _init?: RequestInit) => answer)
  const globals = {
    document: doc,
    location: { pathname: '/', search: '' },
    addEventListener: () => {},
    matchMedia: () => ({ matches: true }),
    fetch: fetchSpy,
    FormData: globalThis.FormData,
    URLSearchParams: globalThis.URLSearchParams,
    crypto: globalThis.crypto,
  }
  runInNewContext(script, { ...globals, window: globals }, { timeout: 1000 })

  const form = doc.querySelector<HTMLFormElement>('form[data-inquiry-form]')!
  // The human check widget adds this hidden field in a real browser.
  const token = doc.createElement('input')
  token.type = 'hidden'
  token.name = 'cf-turnstile-response'
  token.value = 'test-turnstile-pass'
  form.appendChild(token)
  const email = form.querySelector<HTMLInputElement>('[name="email"]')!
  const message = form.querySelector<HTMLTextAreaElement>('[name="message"]')!
  form.querySelector<HTMLInputElement>('[name="name"]')!.value = 'Clara Hoffmann'
  email.value = 'clara@buyer.example.test'
  message.value = 'Please quote 400 pcs.'
  form.querySelector<HTMLInputElement>('[name="consent"]')!.checked = true

  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await new Promise((resolve) => setTimeout(resolve, 15))

  expect(fetchSpy).toHaveBeenCalledTimes(1)
  const [url, init] = fetchSpy.mock.calls[0]!
  return {
    url,
    receiptMode: new Headers(init?.headers).get('x-inquiry-receipt-mode'),
    text: form.textContent ?? '',
    statusText: form.querySelector('.form-status')!.textContent ?? '',
    state: form.querySelector('.form-status')!.getAttribute('data-state'),
    expectEntriesKept() {
      expect(email.value).toBe('clara@buyer.example.test')
      expect(message.value).toBe('Please quote 400 pcs.')
    },
  }
}

describe('Inquiry form page script: receipt', () => {
  it.each([
    { name: 'home, English', file: 'index.html', success: SUCCESS.en },
    { name: 'home, Chinese', file: 'zh-CN/index.html', success: SUCCESS['zh-CN'] },
    { name: 'contact, English', file: 'contact/index.html', success: 'accepted' },
    { name: 'contact, Chinese', file: 'zh-CN/contact/index.html', success: '已受理' },
  ])('$name: asks for a receipt and shows success together with the receipt number', async ({ file, success }) => {
    const result = await submitForm(PLAIN_SITE, file, json(202, { accepted: true, receiptRef: RECEIPT_REF }))
    expect(result.url).toBe('/_api/inquiry')
    expect(result.receiptMode).toBe('durable-ref')
    expect(result.state).toBe('accepted')
    expect(result.text).toContain(success)
    expect(result.text).toContain(RECEIPT_REF)
  })

  it.each([
    { name: 'no receipt number', body: { accepted: true } },
    { name: 'malformed receipt number', body: { accepted: true, receiptRef: 'FAKE-123' } },
    { name: 'not accepted', body: { accepted: false, receiptRef: RECEIPT_REF } },
    { name: 'error next to a receipt number', body: { accepted: true, receiptRef: RECEIPT_REF, error: 'upstream_timeout' } },
  ])('202 with $name is shown as unconfirmed, never as success', async ({ body }) => {
    const result = await submitForm(PLAIN_SITE, 'index.html', json(202, body))
    expect(result.state).toBe('unconfirmed')
    expect(result.statusText).toMatch(/could not be confirmed/i)
    expect(result.text).not.toContain(SUCCESS.en)
    expect(result.text).not.toContain(RECEIPT_REF)
    result.expectEntriesKept()
  })

  it('a refusal is never shown as success, even if it carries a receipt number', async () => {
    const result = await submitForm(PLAIN_SITE, 'index.html', json(403, { accepted: true, receiptRef: RECEIPT_REF }))
    expect(result.state).toBe('error')
    expect(result.statusText).toMatch(/not accepted/i)
    expect(result.text).not.toContain(SUCCESS.en)
    expect(result.text).not.toContain(RECEIPT_REF)
    result.expectEntriesKept()
  })

  it('site built with a human check key: a stored inquiry shows its receipt number', async () => {
    const result = await submitForm(CHECKED_SITE, 'index.html', json(202, { accepted: true, receiptRef: RECEIPT_REF }))
    expect(result.receiptMode).toBe('durable-ref')
    expect(result.text).toContain(SUCCESS.en)
    expect(result.text).toContain(RECEIPT_REF)
  })

  it('site built with a human check key: an answer without a receipt is not shown as success', async () => {
    const result = await submitForm(CHECKED_SITE, 'index.html', json(202, { accepted: true }))
    expect(result.text).not.toContain(SUCCESS.en)
    expect(result.statusText).toMatch(/could not be confirmed/i)
    result.expectEntriesKept()
  })

  it('site built with a human check key: a second, different message after a success is accepted too', async () => {
    const doc = new DOMParser().parseFromString(CHECKED_SITE.files['index.html']!.content, 'text/html')
    const form = doc.querySelector<HTMLFormElement>('form[data-inquiry-form]')!
    const token = doc.createElement('input')
    token.type = 'hidden'
    token.name = 'cf-turnstile-response'
    token.value = 'token-1'
    form.appendChild(token)
    // Like the real service, each human check token is good for one request only.
    const used = new Set<string>()
    const fetchSpy = vi.fn(async (_url: string, init?: RequestInit) => {
      const sent = String((init!.body as FormData).get('cf-turnstile-response'))
      if (used.has(sent)) return json(403, { error: 'verification_failed' })
      used.add(sent)
      return json(202, { accepted: true, receiptRef: RECEIPT_REF })
    })
    const globals = {
      document: doc,
      location: { pathname: '/', search: '' },
      addEventListener: () => {},
      matchMedia: () => ({ matches: true }),
      fetch: fetchSpy,
      FormData: globalThis.FormData,
      URLSearchParams: globalThis.URLSearchParams,
      crypto: globalThis.crypto,
      turnstile: { reset: () => (token.value = `token-${used.size + 1}`) },
    }
    runInNewContext(CHECKED_SITE.files[CHECKED_SITE.hashedInteractiveJsPath!]!.content, { ...globals, window: globals }, { timeout: 1000 })
    form.querySelector<HTMLInputElement>('[name="name"]')!.value = 'Clara Hoffmann'
    form.querySelector<HTMLInputElement>('[name="email"]')!.value = 'clara@buyer.example.test'
    form.querySelector<HTMLInputElement>('[name="consent"]')!.checked = true

    for (const text of ['Please quote 400 pcs.', 'Please also quote 900 pcs.']) {
      form.querySelector<HTMLTextAreaElement>('[name="message"]')!.value = text
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await new Promise((resolve) => setTimeout(resolve, 15))
      expect(form.querySelector('.form-status')!.textContent).toContain(RECEIPT_REF)
    }
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })
})
