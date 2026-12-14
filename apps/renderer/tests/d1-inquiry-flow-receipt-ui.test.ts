// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}
/// <reference lib="dom" />
// D1-INQUIRY-FLOW-RECEIPT-UI（D1-02、D1-04）：通过真实编译产物在隔离 DOM 环境核对三步 /inquiry 页
// 与 Worker 受理契约字段对齐及回执分类（仅合法 201 首次受理或 200 幂等回放且带有效服务端询盘编号才进入已送出；
// 缺失/异常回执与断网保留输入与预览、显示无法确认并提示勿重复提交、不自动重发、不伪造编号、不掩盖明确失败）。

import { runInNewContext } from 'node:vm'
import type { SiteLocale } from '@platform/core'
import { describe, expect, it, vi } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { type CompiledReleaseArtifact, createStaticSiteRenderer } from '../src/index.ts'

const LOCALE_ROUTES: readonly { readonly locale: SiteLocale; readonly file: string }[] = [
  { locale: 'en', file: 'inquiry/index.html' },
  { locale: 'zh-CN', file: 'zh-CN/inquiry/index.html' },
  { locale: 'zh-TW', file: 'zh-TW/inquiry/index.html' },
]

function compileMultilingualSite(): CompiledReleaseArtifact {
  const demo = buildDemoCompileInput()
  return createStaticSiteRenderer().compileStaticSiteRelease({
    ...demo,
    site: {
      ...demo.site,
      settings: {
        ...demo.site.settings,
        defaultLocale: 'en',
        locales: ['en', 'zh-CN', 'zh-TW'],
      },
    },
  })
}

const ARTIFACT = compileMultilingualSite()

interface SyntheticFetchResponse {
  readonly status: number
  readonly bodyText: string
  readonly contentType?: string
}

type FetchMockImpl = (url: string, init?: RequestInit) => Promise<Response>

function mountCompiledInquiryPage(file: string, fetchImpl: FetchMockImpl) {
  const html = ARTIFACT.files[file]?.content
  if (!html) throw new Error(`Missing compiled inquiry page: ${file}`)
  const doc = new DOMParser().parseFromString(html, 'text/html')

  const scriptSrcs = [...doc.querySelectorAll('script[src]')].map((s) => s.getAttribute('src') ?? '')
  const inquiryJsSrc = scriptSrcs.find((src) => /^\/assets\/inquiry-flow\.[0-9a-f]+\.js$/.test(src))
  if (!inquiryJsSrc) throw new Error(`Missing compiled inquiry-flow script tag in ${file}`)
  const inquiryJs = ARTIFACT.files[inquiryJsSrc.slice(1)]?.content
  if (!inquiryJs) throw new Error(`Missing compiled inquiry-flow asset ${inquiryJsSrc}`)

  const calls: { url: string; init: RequestInit | undefined; parsedBody: Record<string, unknown> }[] = []
  const fetchSpy = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const raw = typeof init?.body === 'string' ? init.body : ''
    calls.push({ url, init, parsedBody: raw ? (JSON.parse(raw) as Record<string, unknown>) : {} })
    return fetchImpl(url, init)
  })

  const win = {
    location: { pathname: file === 'inquiry/index.html' ? '/inquiry' : `/${file.replace(/\/index\.html$/, '')}` },
    crypto: globalThis.crypto,
  }

  runInNewContext(
    inquiryJs,
    {
      document: doc,
      window: win,
      location: win.location,
      crypto: globalThis.crypto,
      fetch: fetchSpy,
    },
    { timeout: 1000 },
  )

  const root = doc.querySelector<HTMLElement>('[data-buyer-inquiry-flow]')
  const form = doc.querySelector<HTMLFormElement>('[data-buyer-inquiry-flow] form')
  const stepEdit = doc.querySelector<HTMLElement>('[data-step="edit"]')
  const stepReview = doc.querySelector<HTMLElement>('[data-step="review"]')
  const stepSent = doc.querySelector<HTMLElement>('[data-step="sent"]')
  const statusEl = doc.querySelector<HTMLElement>('[data-inquiry-status]')
  const refEl = doc.querySelector<HTMLElement>('[data-inquiry-ref]')
  const toReviewBtn = doc.querySelector<HTMLButtonElement>('[data-action="to-review"]')
  const toEditBtn = doc.querySelector<HTMLButtonElement>('[data-action="to-edit"]')
  const submitBtn = doc.querySelector<HTMLButtonElement>('[data-action="submit-inquiry"]')
  if (!root || !form || !stepEdit || !stepReview || !stepSent || !statusEl || !refEl || !toReviewBtn || !toEditBtn || !submitBtn) {
    throw new Error(`Incomplete inquiry DOM in ${file}`)
  }

  const nameInput = form.querySelector<HTMLInputElement>('input[name="name"]')!
  const emailInput = form.querySelector<HTMLInputElement>('input[name="email"]')!
  const companyInput = form.querySelector<HTMLInputElement>('input[name="company"]')!
  const countryInput = form.querySelector<HTMLInputElement>('input[name="country"]')!
  const messageInput = form.querySelector<HTMLTextAreaElement>('textarea[name="message"]')!
  const consentInput = form.querySelector<HTMLInputElement>('input[name="consent"]')!

  const fillValidStep1 = (overrides?: Partial<{ name: string; email: string; company: string; country: string; message: string; consent: boolean }>) => {
    nameInput.value = overrides?.name ?? 'Elena Fischer'
    nameInput.dispatchEvent(new Event('input', { bubbles: true }))
    emailInput.value = overrides?.email ?? 'elena.fischer@nordlicht-example.de'
    emailInput.dispatchEvent(new Event('input', { bubbles: true }))
    companyInput.value = overrides?.company ?? 'Nordlicht <GmbH>'
    companyInput.dispatchEvent(new Event('input', { bubbles: true }))
    countryInput.value = overrides?.country ?? 'Germany'
    countryInput.dispatchEvent(new Event('input', { bubbles: true }))
    messageInput.value = overrides?.message ?? 'Need 1,200 pcs 150W IP65 high-bay fixtures with ENEC datasheet.'
    messageInput.dispatchEvent(new Event('input', { bubbles: true }))
    consentInput.checked = overrides?.consent ?? true
    consentInput.dispatchEvent(new Event('change', { bubbles: true }))
  }

  const currentIndicator = () => doc.querySelector('[data-step-indicator][aria-current="step"]')?.getAttribute('data-step-indicator')
  const reviewValue = (field: string) => doc.querySelector(`[data-review-field="${field}"]`)?.textContent ?? ''

  const submitForm = async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    // 等待 Promise 微任务链完成（同时验证不会触发任何自动重发）
    await new Promise((resolve) => setTimeout(resolve, 15))
  }

  return {
    doc,
    root,
    form,
    stepEdit,
    stepReview,
    stepSent,
    statusEl,
    refEl,
    toReviewBtn,
    toEditBtn,
    submitBtn,
    nameInput,
    emailInput,
    companyInput,
    countryInput,
    messageInput,
    consentInput,
    calls,
    fetchSpy,
    fillValidStep1,
    currentIndicator,
    reviewValue,
    submitForm,
  }
}

function makeResponse({ status, bodyText, contentType = 'application/json; charset=utf-8' }: SyntheticFetchResponse): Response {
  return new Response(bodyText, {
    status,
    headers: { 'content-type': contentType },
  })
}

describe('D1-INQUIRY-FLOW-RECEIPT-UI 三步询盘 Worker 契约字段对齐与可核实回执显示', () => {
  it.each(LOCALE_ROUTES)(
    '1. [$locale] 合法首次受理（HTTP 201 + deduplicated:false + 有效 inquiryId）进入已送出并纯文本渲染编号，请求体对齐 Worker 契约',
    async ({ locale, file }) => {
      const serverId = '550e8400-e29b-41d4-a716-446655440001'
      const page = mountCompiledInquiryPage(file, async () =>
        makeResponse({
          status: 201,
          bodyText: JSON.stringify({
            inquiryId: serverId,
            deduplicated: false,
            status: 'NEW',
            intentTier: 'HIGH_INTENT',
          }),
        }),
      )

      page.fillValidStep1()
      page.toReviewBtn.click()

      expect(page.stepEdit.hidden).toBe(true)
      expect(page.stepReview.hidden).toBe(false)
      expect(page.stepSent.hidden).toBe(true)
      expect(page.currentIndicator()).toBe('review')
      expect(page.reviewValue('company')).toBe('Nordlicht <GmbH>')

      await page.submitForm()

      expect(page.calls).toHaveLength(1)
      const sent = page.calls[0]?.parsedBody ?? {}
      expect(page.calls[0]?.url).toBe('/_api/inquiry')
      expect(typeof sent.idempotencyKey).toBe('string')
      expect((sent.idempotencyKey as string).length).toBeGreaterThanOrEqual(16)
      expect(sent).toMatchObject({
        entryKind: 'CONTACT_FORM',
        buyerName: 'Elena Fischer',
        buyerEmail: 'elena.fischer@nordlicht-example.de',
        companyName: 'Nordlicht <GmbH>',
        message: 'Need 1,200 pcs 150W IP65 high-bay fixtures with ENEC datasheet.',
        consent: true,
        locale,
      })
      expect(sent.turnstileVerified).toBeUndefined()

      expect(page.stepEdit.hidden).toBe(true)
      expect(page.stepReview.hidden).toBe(true)
      expect(page.stepSent.hidden).toBe(false)
      expect(page.currentIndicator()).toBe('sent')
      expect(page.refEl.textContent).toBe(serverId)
      expect(page.refEl.children.length).toBe(0)
      expect(page.statusEl.textContent).toBe('')
      expect(page.doc.activeElement?.tagName).toBe('H2')
    },
  )

  it('2. 合法幂等回放（HTTP 200 + deduplicated:true + 有效 inquiryId）同样进入已送出并显示服务端原编号', async () => {
    const replayId = '550e8400-e29b-41d4-a716-446655440002'
    const page = mountCompiledInquiryPage('inquiry/index.html', async () =>
      makeResponse({
        status: 200,
        bodyText: JSON.stringify({
          inquiryId: replayId,
          deduplicated: true,
          status: 'NEW',
          intentTier: 'NORMAL',
        }),
      }),
    )

    page.fillValidStep1()
    page.toReviewBtn.click()
    await page.submitForm()

    expect(page.calls).toHaveLength(1)
    expect(page.stepSent.hidden).toBe(false)
    expect(page.stepReview.hidden).toBe(true)
    expect(page.currentIndicator()).toBe('sent')
    expect(page.refEl.textContent).toBe(replayId)
  })

  it.each([
    { name: '201 空对象缺 inquiryId', status: 201, bodyText: '{}' },
    { name: '201 空字符串 inquiryId', status: 201, bodyText: JSON.stringify({ inquiryId: '   ', deduplicated: false, status: 'NEW', intentTier: 'NORMAL' }) },
    { name: '201 占位符 inquiryId', status: 201, bodyText: JSON.stringify({ inquiryId: '—', deduplicated: false, status: 'NEW', intentTier: 'NORMAL' }) },
    {
      name: '201 非字符串数字 inquiryId',
      status: 201,
      bodyText: JSON.stringify({ inquiryId: 10086, deduplicated: false, status: 'NEW', intentTier: 'NORMAL' }),
    },
    {
      name: '201 含 HTML 注入字符的非法 inquiryId',
      status: 201,
      bodyText: JSON.stringify({ inquiryId: '<img src=x onerror=alert(1)>', deduplicated: false, status: 'NEW', intentTier: 'NORMAL' }),
    },
    {
      name: '201 却标记 deduplicated:true 违背契约',
      status: 201,
      bodyText: JSON.stringify({ inquiryId: '550e8400-e29b-41d4-a716-446655440009', deduplicated: true, status: 'NEW', intentTier: 'NORMAL' }),
    },
    {
      name: '200 却未标记 deduplicated:true',
      status: 200,
      bodyText: JSON.stringify({ inquiryId: '550e8400-e29b-41d4-a716-446655440009', deduplicated: false, status: 'NEW', intentTier: 'NORMAL' }),
    },
    { name: '200 缺 deduplicated 字段', status: 200, bodyText: JSON.stringify({ inquiryId: '550e8400-e29b-41d4-a716-446655440009' }) },
    { name: '200 非 JSON 网关兜底 HTML', status: 200, bodyText: '<!doctype html><title>OK</title>', contentType: 'text/html' },
    { name: '204 无响应体', status: 204, bodyText: '' },
  ])('3. HTTP 成功但回执缺失或异常（$name）：严禁进入已送出，保留原输入与当前预览，显示无法确认并提示勿重复提交', async (scenario) => {
    const page = mountCompiledInquiryPage('inquiry/index.html', async () => makeResponse(scenario))

    page.fillValidStep1()
    page.toReviewBtn.click()
    await page.submitForm()

    expect(page.calls).toHaveLength(1)
    expect(page.stepSent.hidden).toBe(true)
    expect(page.stepReview.hidden).toBe(false)
    expect(page.stepEdit.hidden).toBe(true)
    expect(page.currentIndicator()).toBe('review')
    expect(page.refEl.textContent).toBe('—')

    // 原填写内容、同意勾选与当前预览全部保留
    expect(page.nameInput.value).toBe('Elena Fischer')
    expect(page.emailInput.value).toBe('elena.fischer@nordlicht-example.de')
    expect(page.companyInput.value).toBe('Nordlicht <GmbH>')
    expect(page.countryInput.value).toBe('Germany')
    expect(page.messageInput.value).toBe('Need 1,200 pcs 150W IP65 high-bay fixtures with ENEC datasheet.')
    expect(page.consentInput.checked).toBe(true)
    expect(page.reviewValue('name')).toBe('Elena Fischer')
    expect(page.reviewValue('email')).toBe('elena.fischer@nordlicht-example.de')
    expect(page.reviewValue('company')).toBe('Nordlicht <GmbH>')
    expect(page.reviewValue('message')).toContain('1,200 pcs')

    // 状态栏显示无法确认且提示不要重复提交，不暗示邮件已发，不阻塞返回修改
    expect(page.statusEl.getAttribute('data-state')).toBe('unconfirmed')
    expect(page.statusEl.textContent).toMatch(/could not be confirmed/i)
    expect(page.statusEl.textContent).toMatch(/do not submit repeatedly/i)
    expect(page.statusEl.textContent).not.toMatch(/email|confirmation is on its way/i)
    expect(page.toEditBtn.disabled).toBe(false)
    expect(page.submitBtn.disabled).toBe(false)
  })

  it.each([
    { locale: 'en' as const, file: 'inquiry/index.html', unconfirmedRe: /could not be confirmed/i, noRepeatRe: /do not submit repeatedly/i },
    { locale: 'zh-CN' as const, file: 'zh-CN/inquiry/index.html', unconfirmedRe: /无法确认/, noRepeatRe: /请勿重复提交/ },
    { locale: 'zh-TW' as const, file: 'zh-TW/inquiry/index.html', unconfirmedRe: /無法確認/, noRepeatRe: /請勿重複送出/ },
  ])(
    '4. [$locale] 无法确认的断网：不自动重发、不进已送出、保留输入与预览；若买家后续手动重试则复用同一 idempotencyKey 衔接幂等回放',
    async ({ file, unconfirmedRe, noRepeatRe }) => {
      let attempt = 0
      const recoveredId = '550e8400-e29b-41d4-a716-446655440077'
      const page = mountCompiledInquiryPage(file, async () => {
        attempt += 1
        if (attempt === 1) {
          throw new TypeError('Network connection lost')
        }
        return makeResponse({
          status: 200,
          bodyText: JSON.stringify({
            inquiryId: recoveredId,
            deduplicated: true,
            status: 'NEW',
            intentTier: 'NORMAL',
          }),
        })
      })

      page.fillValidStep1()
      page.toReviewBtn.click()
      await page.submitForm()

      // 断网后只请求过 1 次（无自动重发），停留在预览步，不生成假编号
      expect(page.calls).toHaveLength(1)
      expect(page.stepSent.hidden).toBe(true)
      expect(page.stepReview.hidden).toBe(false)
      expect(page.currentIndicator()).toBe('review')
      expect(page.refEl.textContent).toBe('—')
      expect(page.nameInput.value).toBe('Elena Fischer')
      expect(page.reviewValue('email')).toBe('elena.fischer@nordlicht-example.de')
      expect(page.statusEl.getAttribute('data-state')).toBe('unconfirmed')
      expect(page.statusEl.textContent).toMatch(unconfirmedRe)
      expect(page.statusEl.textContent).toMatch(noRepeatRe)
      expect(page.toEditBtn.disabled).toBe(false)
      expect(page.submitBtn.disabled).toBe(false)

      // 买家未改动内容时手动再次提交：携带完全相同的 idempotencyKey，收到 200 deduplicated:true 后正常展示原回执号
      const firstKey = page.calls[0]?.parsedBody.idempotencyKey
      await page.submitForm()
      expect(page.calls).toHaveLength(2)
      expect(page.calls[1]?.parsedBody.idempotencyKey).toBe(firstKey)
      expect(page.stepSent.hidden).toBe(false)
      expect(page.refEl.textContent).toBe(recoveredId)
      expect(page.statusEl.textContent).toBe('')
    },
  )

  it('5. 服务端明确拒绝（4xx/5xx）不被掩盖为“无法确认”或“已发送”，且返回修改后重新生成新的 idempotencyKey', async () => {
    let attempt = 0
    const createdId = '550e8400-e29b-41d4-a716-446655440088'
    const page = mountCompiledInquiryPage('inquiry/index.html', async () => {
      attempt += 1
      if (attempt === 1) {
        return makeResponse({
          status: 422,
          bodyText: JSON.stringify({ code: 'validation_failed', message: 'Invalid field' }),
        })
      }
      return makeResponse({
        status: 201,
        bodyText: JSON.stringify({
          inquiryId: createdId,
          deduplicated: false,
          status: 'NEW',
          intentTier: 'NORMAL',
        }),
      })
    })

    page.fillValidStep1()
    page.toReviewBtn.click()
    await page.submitForm()

    expect(page.calls).toHaveLength(1)
    expect(page.stepSent.hidden).toBe(true)
    expect(page.stepReview.hidden).toBe(false)
    expect(page.statusEl.getAttribute('data-state')).toBe('error')
    expect(page.statusEl.textContent).toContain('Unable to submit your inquiry')
    expect(page.statusEl.textContent).not.toMatch(/do not submit repeatedly/i)

    const firstKey = page.calls[0]?.parsedBody.idempotencyKey

    // 返回修改（可恢复交互），更改邮箱后再次预览并提交 -> 必须使用新幂等键
    page.toEditBtn.click()
    expect(page.stepEdit.hidden).toBe(false)
    expect(page.stepReview.hidden).toBe(true)
    expect(page.currentIndicator()).toBe('edit')
    expect(page.messageInput.value).toContain('1,200 pcs')

    page.emailInput.value = 'procurement@nordlicht-example.de'
    page.emailInput.dispatchEvent(new Event('input', { bubbles: true }))
    page.toReviewBtn.click()
    expect(page.reviewValue('email')).toBe('procurement@nordlicht-example.de')

    await page.submitForm()
    expect(page.calls).toHaveLength(2)
    expect(page.calls[1]?.parsedBody.idempotencyKey).not.toBe(firstKey)
    expect(page.calls[1]?.parsedBody.buyerEmail).toBe('procurement@nordlicht-example.de')
    expect(page.stepSent.hidden).toBe(false)
    expect(page.refEl.textContent).toBe(createdId)
  })

  it('6. 第一步必填与同意勾选校验、aria-invalid 无障碍状态同步及键盘焦点路由保持有效', () => {
    const page = mountCompiledInquiryPage('inquiry/index.html', async () => {
      throw new Error('should not submit when step 1 is invalid')
    })

    expect(page.nameInput.getAttribute('aria-invalid')).toBe('false')
    expect(page.consentInput.getAttribute('aria-invalid')).toBe('false')

    // 未填必填项点击核对：拦截并聚焦首个无效控件、标记 aria-invalid="true"
    page.toReviewBtn.click()
    expect(page.stepEdit.hidden).toBe(false)
    expect(page.stepReview.hidden).toBe(true)
    expect(page.nameInput.getAttribute('aria-invalid')).toBe('true')
    expect(page.statusEl.getAttribute('data-state')).toBe('error')

    // 填好文本但未勾选同意框：依然拦截并标记 consent aria-invalid="true"
    page.fillValidStep1({ consent: false })
    expect(page.nameInput.getAttribute('aria-invalid')).toBe('false')
    page.toReviewBtn.click()
    expect(page.stepReview.hidden).toBe(true)
    expect(page.consentInput.getAttribute('aria-invalid')).toBe('true')

    // 勾选同意框后恢复 aria-invalid="false" 并进入预览步，焦点移至预览标题
    page.consentInput.checked = true
    page.consentInput.dispatchEvent(new Event('change', { bubbles: true }))
    expect(page.consentInput.getAttribute('aria-invalid')).toBe('false')
    page.toReviewBtn.click()
    expect(page.stepReview.hidden).toBe(false)
    expect(page.doc.activeElement?.tagName).toBe('H2')
  })
})
