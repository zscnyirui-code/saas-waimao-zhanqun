// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}
/// <reference lib="dom" />

// D1-PLAIN-FORM-RECEIPT-UI 独立验收测试（J2-03 TDD 先行锁定）：
// 基于 #1009 普通表单同源 Worker 契约，在真实编译页面与隔离 DOM 环境核对普通联系/询盘表单（form[data-inquiry-form]）回执反馈：
// 1. 仅当同源返回 200 或 201 且 JSON 含有效 inquiryId（无 error/code）时才展示已受理状态；
// 2. 200/201 缺 inquiryId、空串、占位值、非 JSON/HTML、202/204、以及断网异常时一律提示未确认并完整保留买家输入，绝不误报成功；
// 3. 4xx/5xx 明确拒收时提示未被受理并保留买家输入；
// 4. 状态提示沿用当前页面语言（en / zh-CN / zh-TW），且默认文案不声称商户已收到或已持久化。

import { runInNewContext } from 'node:vm'
import type { SiteLocale } from '@platform/core'
import { describe, expect, it, vi } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { type CompiledReleaseArtifact, createStaticSiteRenderer } from '../src/index.ts'

const renderer = createStaticSiteRenderer()

function compilePlainFormsSite(): CompiledReleaseArtifact {
  const demo = buildDemoCompileInput()
  const contactPage = demo.site.pages.find((p) => p.type === 'CONTACT')
  if (!contactPage) throw new Error('Missing demo CONTACT page')

  const makeContactDoc = (title: string, formTitle: string, submitLabel: string, consentText: string) => ({
    root: { props: { title } },
    content: [
      {
        type: 'ContactForm',
        props: {
          id: 'plain-contact-form',
          _v: 1,
          title: formTitle,
          showPhone: true,
          showSubject: true,
          submitLabel,
          consentText,
        },
      },
    ],
  })

  const makeHomeInquiryDoc = (title: string, formTitle: string, submitLabel: string, successMessage: string, consentText: string) => ({
    root: { props: { title } },
    content: [
      {
        type: 'InquiryForm',
        props: {
          id: 'plain-home-inquiry',
          _v: 1,
          title: formTitle,
          extraFields: ['company', 'country'],
          submitLabel,
          successMessage,
          consentText,
        },
      },
    ],
  })

  const pages = demo.site.pages.map((page) => {
    if (page.type === 'HOME') {
      return {
        ...page,
        document: {
          schemaVersion: 1,
          locales: {
            en: makeHomeInquiryDoc('Home', 'Request Quote', 'Send inquiry', 'Thank you. Acceptance recorded.', 'I agree to inquiry processing.'),
            'zh-CN': makeHomeInquiryDoc('首页', '获取报价', '发送询盘', '感谢提交，本次请求已受理。', '我同意为处理本次询盘使用联系方式。'),
            'zh-TW': makeHomeInquiryDoc('首頁', '索取報價', '送出詢價', '感謝送出，本次請求已受理。', '我同意為處理本次詢價使用聯絡方式。'),
          },
        },
      }
    }
    if (page.type === 'CONTACT') {
      return {
        ...page,
        document: {
          schemaVersion: 1,
          locales: {
            en: makeContactDoc('Contact', 'Contact Engineering', 'Send message', 'I consent to contact processing.'),
            'zh-CN': makeContactDoc('联系我们', '联系工程顾问', '提交留言', '我同意处理本次联系信息。'),
            'zh-TW': makeContactDoc('聯絡我們', '聯絡工程顧問', '送出留言', '我同意處理本次聯絡資訊。'),
          },
        },
      }
    }
    const rawDoc = page.document as { schemaVersion: number; locales: Record<string, unknown> }
    return {
      ...page,
      document: {
        ...rawDoc,
        locales: {
          ...rawDoc.locales,
          'zh-TW': rawDoc.locales['zh-CN'] ?? rawDoc.locales.en,
        },
      },
    }
  })

  return renderer.compileStaticSiteRelease({
    ...demo,
    trustLevel: 'T1',
    site: {
      settings: {
        ...demo.site.settings,
        defaultLocale: 'en',
        locales: ['en', 'zh-CN', 'zh-TW'],
        header: {
          ...demo.site.settings.header,
          nav: demo.site.settings.header.nav.map((item) => ({
            ...item,
            label: { ...item.label, 'zh-TW': item.label['zh-CN'] ?? item.label.en },
          })),
          inquiryButton: {
            ...demo.site.settings.header.inquiryButton,
            label: {
              ...demo.site.settings.header.inquiryButton.label,
              'zh-TW': '立即詢價',
            },
          },
        },
        footer: {
          ...demo.site.settings.footer,
          copyright: {
            ...demo.site.settings.footer.copyright,
            'zh-TW': '諾光照明。保留所有權利。',
          },
        },
        seo: {
          ...demo.site.settings.seo,
          titleTemplate: {
            ...demo.site.settings.seo.titleTemplate,
            'zh-TW': '%s · 諾光照明',
          },
          defaultDescription: {
            ...demo.site.settings.seo.defaultDescription,
            'zh-TW': '面向全球工程專案的商用 LED 照明供應商。',
          },
        },
      },
      pages,
    },
  })
}

const ARTIFACT = compilePlainFormsSite()

type FetchResponder = (url: string, init?: RequestInit) => Promise<Response>

function mountPlainFormPage(htmlFilePath: string, fetchImpl: FetchResponder) {
  const html = ARTIFACT.files[htmlFilePath]?.content
  if (!html) throw new Error(`Missing compiled HTML: ${htmlFilePath}`)
  const doc = new DOMParser().parseFromString(html, 'text/html')

  const siteJsPath = ARTIFACT.hashedInteractiveJsPath
  if (!siteJsPath) throw new Error('Expected compiled interactive site.<hash>.js')
  const siteJs = ARTIFACT.files[siteJsPath]?.content
  if (!siteJs) throw new Error(`Missing compiled script asset: ${siteJsPath}`)

  const calls: { url: string; init?: RequestInit }[] = []
  const fetchSpy = vi.fn((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    calls.push({ url, init })
    return fetchImpl(url, init)
  })

  const win = {
    addEventListener: () => {},
    matchMedia: () => ({ matches: true }),
    location: { pathname: htmlFilePath === 'index.html' ? '/' : `/${htmlFilePath.replace(/\/index\.html$/, '')}`, search: '' },
    fetch: fetchSpy,
    document: doc,
    FormData: globalThis.FormData,
    URLSearchParams: globalThis.URLSearchParams,
    crypto: globalThis.crypto,
  }

  runInNewContext(
    siteJs,
    {
      ...win,
      window: win,
    },
    { timeout: 1000 },
  )

  const form = doc.querySelector<HTMLFormElement>('form[data-inquiry-form]')
  const statusEl = form?.querySelector<HTMLElement>('.form-status')
  const submitBtn = form?.querySelector<HTMLButtonElement>('button[type="submit"]')
  if (!form || !statusEl || !submitBtn) {
    throw new Error(`Incomplete plain inquiry form DOM in ${htmlFilePath}`)
  }

  const nameInput = form.querySelector<HTMLInputElement>('input[name="name"]')!
  const emailInput = form.querySelector<HTMLInputElement>('input[name="email"]')!
  const messageInput = form.querySelector<HTMLTextAreaElement>('textarea[name="message"]')!
  const consentInput = form.querySelector<HTMLInputElement>('input[name="consent"]')!

  const fillValidInputs = () => {
    nameInput.value = 'Clara Hoffmann'
    emailInput.value = 'clara@hoffmann-licht.de'
    messageInput.value = 'Need quotation for 400 pcs 150W IP65 high-bay fixtures.'
    consentInput.checked = true
    const phoneInput = form.querySelector<HTMLInputElement>('input[name="phone"]')
    if (phoneInput) phoneInput.value = '+49-89-5550144'
    const companyInput = form.querySelector<HTMLInputElement>('input[name="company"]')
    if (companyInput) companyInput.value = 'Hoffmann Lichttechnik GmbH'
  }

  const assertInputsPreserved = () => {
    expect(nameInput.value).toBe('Clara Hoffmann')
    expect(emailInput.value).toBe('clara@hoffmann-licht.de')
    expect(messageInput.value).toBe('Need quotation for 400 pcs 150W IP65 high-bay fixtures.')
    expect(consentInput.checked).toBe(true)
  }

  const submit = async () => {
    const ev = new Event('submit', { bubbles: true, cancelable: true })
    form.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 15))
  }

  return {
    doc,
    form,
    statusEl,
    submitBtn,
    calls,
    fillValidInputs,
    assertInputsPreserved,
    submit,
  }
}

describe('D1-PLAIN-FORM-RECEIPT-UI 普通买家联系/询盘表单可核实回执反馈', () => {
  it.each<{ locale: SiteLocale; homeFile: string; contactFile: string; expectedHomeSuccess: string; expectedLangKeyword: RegExp }>([
    {
      locale: 'en',
      homeFile: 'index.html',
      contactFile: 'contact/index.html',
      expectedHomeSuccess: 'Thank you. Acceptance recorded.',
      expectedLangKeyword: /accepted/i,
    },
    {
      locale: 'zh-CN',
      homeFile: 'zh-CN/index.html',
      contactFile: 'zh-CN/contact/index.html',
      expectedHomeSuccess: '感谢提交，本次请求已受理。',
      expectedLangKeyword: /已受理/,
    },
    {
      locale: 'zh-TW',
      homeFile: 'zh-TW/index.html',
      contactFile: 'zh-TW/contact/index.html',
      expectedHomeSuccess: '感謝送出，本次請求已受理。',
      expectedLangKeyword: /已受理/,
    },
  ])(
    '[$locale] 201 首次受理与 200 幂等重放含有效 inquiryId 时展示已受理；默认文案沿用当前语言且不声称商户已收到或已持久化',
    async ({ homeFile, contactFile, expectedHomeSuccess, expectedLangKeyword }) => {
      // 1. 带 data-success-message 的 InquiryForm：201 + 有效 inquiryId
      const home = mountPlainFormPage(
        homeFile,
        async () =>
          new Response(
            JSON.stringify({
              inquiryId: 'd1000000-0000-4000-8000-000000001009',
              deduplicated: false,
              status: 'NEW',
              intentTier: 'HIGH',
            }),
            { status: 201, headers: { 'content-type': 'application/json' } },
          ),
      )
      home.fillValidInputs()
      await home.submit()

      expect(home.calls).toHaveLength(1)
      expect(home.calls[0]?.url).toBe('/_api/inquiry')
      expect(home.submitBtn.disabled).toBe(false)
      expect(home.statusEl.getAttribute('data-state')).toBe('accepted')
      expect(home.statusEl.getAttribute('data-inquiry-id')).toBe('d1000000-0000-4000-8000-000000001009')
      expect(home.statusEl.textContent).toBe(expectedHomeSuccess)

      // 2. 无 data-success-message 的 ContactForm：200 幂等回放 + 有效 inquiryId -> 沿用当前语言默认已受理文案
      const contact = mountPlainFormPage(
        contactFile,
        async () =>
          new Response(
            JSON.stringify({
              inquiryId: 'inq-replay-20261214-01',
              deduplicated: true,
              status: 'NEW',
              intentTier: 'STANDARD',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
      )
      contact.fillValidInputs()
      await contact.submit()

      expect(contact.submitBtn.disabled).toBe(false)
      expect(contact.statusEl.getAttribute('data-state')).toBe('accepted')
      expect(contact.statusEl.getAttribute('data-inquiry-id')).toBe('inq-replay-20261214-01')
      const msg = contact.statusEl.textContent ?? ''
      expect(msg).toMatch(expectedLangKeyword)
      expect(msg).toContain('inq-replay-20261214-01')
      // 不声称商户已收到或已持久化
      expect(msg).not.toMatch(/商户已收到|商家已收到|已持久化|已入库|received by (the )?(merchant|supplier)|saved to database|persisted/i)
    },
  )

  it.each<{ name: string; responder: FetchResponder }>([
    {
      name: '200 空响应体',
      responder: async () => new Response('', { status: 200 }),
    },
    {
      name: '204 No Content',
      responder: async () => new Response(null, { status: 204 }),
    },
    {
      name: '202 Accepted 异步排队无最终受理态',
      responder: async () =>
        new Response(JSON.stringify({ inquiryId: 'inq-queued-202', status: 'QUEUED' }), {
          status: 202,
          headers: { 'content-type': 'application/json' },
        }),
    },
    {
      name: '200 返回 HTML 网关兜底页而非 JSON',
      responder: async () => new Response('<!doctype html><html><body>OK</body></html>', { status: 200, headers: { 'content-type': 'text/html' } }),
    },
    {
      name: '201 JSON 缺失 inquiryId',
      responder: async () => new Response(JSON.stringify({ ok: true, status: 'NEW' }), { status: 201, headers: { 'content-type': 'application/json' } }),
    },
    {
      name: '200 JSON inquiryId 为空白或占位词 null',
      responder: async () => new Response(JSON.stringify({ inquiryId: '  null  ' }), { status: 200, headers: { 'content-type': 'application/json' } }),
    },
    {
      name: '200 JSON 同时携带 error 字段',
      responder: async () =>
        new Response(JSON.stringify({ inquiryId: 'inq-err-001', error: 'upstream_timeout' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    },
    {
      name: '网络中断 fetch reject',
      responder: async () => {
        throw new TypeError('Failed to fetch')
      },
    },
  ])('无有效可核实回执时（$name）：绝不显示已受理，保留全部输入并按当前语言提示未确认', async ({ responder }) => {
    for (const { file, unconfirmedPattern, forbiddenSuccess } of [
      { file: 'index.html', unconfirmedPattern: /could not be confirmed|unconfirmed/i, forbiddenSuccess: 'Thank you. Acceptance recorded.' },
      { file: 'zh-CN/index.html', unconfirmedPattern: /未确认|未能确认/, forbiddenSuccess: '感谢提交，本次请求已受理。' },
      { file: 'zh-TW/index.html', unconfirmedPattern: /未確認|未能確認/, forbiddenSuccess: '感謝送出，本次請求已受理。' },
    ]) {
      const page = mountPlainFormPage(file, responder)
      page.fillValidInputs()
      await page.submit()

      expect(page.calls).toHaveLength(1)
      expect(page.submitBtn.disabled).toBe(false)
      expect(page.statusEl.getAttribute('data-state')).toBe('unconfirmed')
      expect(page.statusEl.getAttribute('data-inquiry-id')).toBeNull()
      expect(page.statusEl.textContent).not.toContain(forbiddenSuccess)
      expect(page.statusEl.textContent).not.toBe('Submitted')
      expect(page.statusEl.textContent ?? '').toMatch(unconfirmedPattern)
      page.assertInputsPreserved()
    }
  })

  it('4xx / 5xx 明确拒收时展示未受理错误提示、保留用户输入，且整站仍满足 C7-08 首屏脚本性能预算', async () => {
    for (const status of [403, 503]) {
      const enPage = mountPlainFormPage(
        'contact/index.html',
        async () =>
          new Response(JSON.stringify({ code: 'rejected', message: 'Turnstile failed' }), {
            status,
            headers: { 'content-type': 'application/json' },
          }),
      )
      enPage.fillValidInputs()
      await enPage.submit()
      expect(enPage.statusEl.getAttribute('data-state')).toBe('error')
      expect(enPage.statusEl.getAttribute('data-inquiry-id')).toBeNull()
      expect(enPage.statusEl.textContent ?? '').toMatch(/not accepted/i)
      enPage.assertInputsPreserved()

      const zhPage = mountPlainFormPage(
        'zh-CN/contact/index.html',
        async () =>
          new Response(JSON.stringify({ code: 'rejected', message: 'Turnstile failed' }), {
            status,
            headers: { 'content-type': 'application/json' },
          }),
      )
      zhPage.fillValidInputs()
      await zhPage.submit()
      expect(zhPage.statusEl.getAttribute('data-state')).toBe('error')
      expect(zhPage.statusEl.textContent ?? '').toContain('未被受理')
      zhPage.assertInputsPreserved()
    }

    const perf = renderer.auditCompiledReleasePerformance(ARTIFACT, 'index.html')
    expect(perf.withinBudget).toBe(true)
    expect(perf.thirdPartyScriptCount).toBe(0)
  })
})
