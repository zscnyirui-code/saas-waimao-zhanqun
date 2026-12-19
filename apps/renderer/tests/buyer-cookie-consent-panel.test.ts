// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}
/// <reference lib="dom" />
// 买家站 Cookie 偏好原生弹窗、拒绝零追踪守卫、隐私中心状态与三语页脚合规入口独立验收锁定测试（J2-03 TDD 先红后锁再绿）。

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import {
  BUYER_CONSENT_COOKIE_NAME,
  BUYER_COOKIE_DECISIONS,
  type BuyerCookieConsentPageInput,
  bindBuyerCookieConsentInteractions,
  buildLocalizedComplianceHref,
  createDefaultBuyerCookieConsentState,
  dispatchConsentGuardedPageview,
  maskBuyerConsentReferenceId,
  normalizeBuyerCookieConsentState,
  parseBuyerConsentCookie,
  renderBuyerComplianceFooterNav,
  renderBuyerCookieConsentOverlay,
  renderBuyerCookieConsentPrivacyPage,
  sanitizeBuyerComplianceHref,
  serializeBuyerConsentCookie,
  shouldDispatchPageview,
} from '../src/buyer-cookie-consent-panel.ts'
import { auditBuyerTemplateHtml } from '../src/buyer-pages-templates.ts'

const TEST_DIR = dirname(fileURLToPath(import.meta.url))
const SAMPLE_RAW_UUID = '550e8400-e29b-41d4-a716-446655440000'
const SECOND_RAW_UUID = 'f47ac10b-58cc-4372-a567-0e02b2c3d479'

const BASE_PAGE_FIXTURE: BuyerCookieConsentPageInput = {
  locale: 'en',
  themePreset: 'industrial-catalog',
  brandName: 'LUMENPRO LIGHTING',
  legalEntityName: 'Shenzhen LumenPro Optoelectronics Co., Ltd.',
  companyAddress: 'No. 88 Industrial Rd, Nanshan District, Shenzhen, China',
  contactEmail: 'compliance@lumenpro.example.com',
  privacyEmail: 'privacy@lumenpro.example.com',
  controllerName: 'Shenzhen LumenPro Optoelectronics Co., Ltd.',
  reportSiteHref: '/report',
}

const SIMPLIFIED_RESIDUE_IN_ZHTW = [
  '隐私',
  '设置',
  '选项',
  '统计',
  '关闭',
  '开启',
  '协议',
  '条款',
  '举报',
  '清单',
  '确认',
  '商户',
  '处理',
  '数据',
  '更新时间',
  '拒绝',
  '网站',
  '询价车',
  '产品目录',
  '联系',
  '说明',
  '服务',
  '记录',
  '状态',
  '严禁',
  '默认',
] as const

const FORBIDDEN_INTERNAL_CODES = [
  'UI-BY-03a',
  'UI-BY-03',
  'BL/T04',
  'BM/T01',
  'B-010',
  'B-008',
  'B-006',
  'I5-02',
  'I5-03',
  'BUYER-COOKIE-CONSENT-PANEL',
] as const

function stripNonVisibleBlocks(html: string): string {
  return html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<div class="bt-lang-switch"[\s\S]*?<\/div>/gi, '')
}

function extractVisibleText(html: string): string {
  return stripNonVisibleBlocks(html)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function mountHtmlInDom(html: string): Document {
  document.open()
  document.write(html)
  document.close()
  Reflect.set(document, 'cookie', `${BUYER_CONSENT_COOKIE_NAME}=; Max-Age=0; Path=/`)
  return document
}

describe('买家站 Cookie 偏好面板 · 一方 Cookie 序列化、安全解析与偏好分类硬边界', () => {
  it('1. serializeBuyerConsentCookie 仅输出 SameSite=Lax; Path=/ 一方属性，parseBuyerConsentCookie 损坏或缺失时严格失败关闭', () => {
    expect(BUYER_CONSENT_COOKIE_NAME).toBe('sp_buyer_consent')
    expect(BUYER_COOKIE_DECISIONS).toEqual(['undecided', 'essential_only', 'analytics_granted'])

    const defaultState = createDefaultBuyerCookieConsentState()
    expect(defaultState).toEqual({
      decision: 'undecided',
      strictlyNecessary: true,
      analytics: false,
      version: 1,
    })

    const declinedCookie = serializeBuyerConsentCookie({ analytics: false, updatedAt: '2026-12-17T10:00:00Z' })
    expect(declinedCookie).toContain(`${BUYER_CONSENT_COOKIE_NAME}=`)
    expect(declinedCookie).toContain('Path=/')
    expect(declinedCookie).toContain('SameSite=Lax')
    expect(declinedCookie).toContain('Max-Age=')
    expect(declinedCookie).not.toMatch(/SameSite=None/i)
    expect(declinedCookie).not.toMatch(/\bDomain=/i)

    const parsedDeclined = parseBuyerConsentCookie(`other_key=1; ${declinedCookie.split(';')[0] ?? ''}; lang=zh-TW`)
    expect(parsedDeclined.decision).toBe('essential_only')
    expect(parsedDeclined.strictlyNecessary).toBe(true)
    expect(parsedDeclined.analytics).toBe(false)
    expect(parsedDeclined.updatedAt).toBe('2026-12-17T10:00:00Z')

    const grantedCookie = serializeBuyerConsentCookie({ analytics: true, updatedAt: '2026-12-17T11:30:00Z' }, { secure: true })
    expect(grantedCookie).toContain('SameSite=Lax')
    expect(grantedCookie).toContain('Path=/')
    expect(grantedCookie).toContain('Secure')

    const parsedGranted = parseBuyerConsentCookie(grantedCookie.split(';')[0])
    expect(parsedGranted.decision).toBe('analytics_granted')
    expect(parsedGranted.strictlyNecessary).toBe(true)
    expect(parsedGranted.analytics).toBe(true)
    expect(parsedGranted.updatedAt).toBe('2026-12-17T11:30:00Z')

    for (const malformed of [
      undefined,
      null,
      '',
      'lang=en; theme=light',
      `${BUYER_CONSENT_COOKIE_NAME}=%7Bbroken-json`,
      `${BUYER_CONSENT_COOKIE_NAME}=${encodeURIComponent(JSON.stringify({ v: 1, n: 0, a: 1 }))}`,
      `${BUYER_CONSENT_COOKIE_NAME}=${'x'.repeat(2048)}`,
    ]) {
      const fallback = parseBuyerConsentCookie(malformed)
      expect(fallback.decision).toBe('undecided')
      expect(fallback.strictlyNecessary).toBe(true)
      expect(fallback.analytics).toBe(false)
    }
  })

  it('2. 必要项（Strictly Necessary）永久开启且锁定不可关闭，统计分析项（Analytics）默认关闭且支持买家自主开关', () => {
    const tamperedState = normalizeBuyerCookieConsentState({
      decision: 'essential_only',
      strictlyNecessary: false as unknown as true,
      analytics: false,
    })
    expect(tamperedState.strictlyNecessary).toBe(true)
    expect(tamperedState.analytics).toBe(false)

    const page = renderBuyerCookieConsentPrivacyPage(BASE_PAGE_FIXTURE)
    const doc = mountHtmlInDom(page.html)

    const necessaryToggle = doc.querySelector<HTMLInputElement>('input[type="checkbox"][data-cookie-category="necessary"]')
    const analyticsToggle = doc.querySelector<HTMLInputElement>('input[type="checkbox"][data-cookie-category="analytics"]')

    expect(necessaryToggle).not.toBeNull()
    expect(necessaryToggle?.checked).toBe(true)
    expect(necessaryToggle?.disabled).toBe(true)
    expect(doc.querySelector(`label[for="${necessaryToggle?.id ?? ''}"]`)).not.toBeNull()

    expect(analyticsToggle).not.toBeNull()
    expect(analyticsToggle?.checked).toBe(false)
    expect(analyticsToggle?.disabled).toBe(false)
    expect(doc.querySelector(`label[for="${analyticsToggle?.id ?? ''}"]`)).not.toBeNull()

    // 即使客户端 DOM 被恶意强行取消必要项勾选，控制器保存时依然强制锁定 strictlyNecessary = true
    const controller = bindBuyerCookieConsentInteractions(doc, {
      nowIso: () => '2026-12-17T12:00:00Z',
    })
    if (necessaryToggle && analyticsToggle) {
      necessaryToggle.disabled = false
      necessaryToggle.checked = false
      analyticsToggle.checked = true
    }
    doc.querySelector<HTMLButtonElement>('[data-cookie-action="save-preferences"]')?.click()

    expect(controller.getState().strictlyNecessary).toBe(true)
    expect(controller.getState().analytics).toBe(true)
    expect(necessaryToggle?.checked).toBe(true)
    expect(necessaryToggle?.disabled).toBe(true)
    controller.destroy()
  })
})

describe('买家站 Cookie 偏好面板 · 硬性验收规则 1：拒绝或未授权时零 /_api/pageview 请求硬守卫', () => {
  it('3. 未做出选择、拒绝非必要、关闭统计开关、Cookie 损坏或外链端点时，/_api/pageview 请求调用次数严格等于 0', async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ ok: true, counted: true }), { status: 200 }))

    const blockedInputs = [
      undefined,
      null,
      '',
      createDefaultBuyerCookieConsentState(),
      normalizeBuyerCookieConsentState('undecided'),
      normalizeBuyerCookieConsentState('essential_only'),
      normalizeBuyerCookieConsentState({ decision: 'analytics_granted', analytics: false }),
      serializeBuyerConsentCookie({ analytics: false }).split(';')[0],
      `${BUYER_CONSENT_COOKIE_NAME}=corrupted`,
    ]

    for (const consent of blockedInputs) {
      expect(shouldDispatchPageview(consent)).toBe(false)
      const res = await dispatchConsentGuardedPageview({
        consent,
        payload: { pathname: '/products/led-high-bay' },
        fetchImpl: fetchSpy,
      })
      expect(res.dispatched).toBe(false)
      expect(res.reason).toBe('blocked_no_consent')
    }

    // 即使已同意统计，也严禁向任何跨源第三方 URL 发送追踪请求
    const grantedConsent = normalizeBuyerCookieConsentState('analytics_granted')
    const crossOriginAttempt = await dispatchConsentGuardedPageview({
      consent: grantedConsent,
      endpoint: 'https://tracker.third-party.invalid/_api/pageview',
      payload: { pathname: '/' },
      fetchImpl: fetchSpy,
    })
    expect(crossOriginAttempt.dispatched).toBe(false)
    expect(crossOriginAttempt.reason).toBe('blocked_invalid_endpoint')

    // 全程 fetchSpy 调用次数必须严格为 0
    expect(fetchSpy).toHaveBeenCalledTimes(0)
  })

  it('4. 显式同意开启统计项后允许发送同源 POST /_api/pageview（跨包对齐 storefront-worker 契约），撤回同意后立即清零停发', async () => {
    const workerApiSource = readFileSync(resolve(TEST_DIR, '../../storefront-worker/src/api.ts'), 'utf8')
    expect(workerApiSource).toContain("pathname === '/_api/pageview'")
    expect(workerApiSource).toContain('handlePageview(')

    const calls: Array<{ url: string; init: RequestInit }> = []
    const fetchSpy = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      return new Response(JSON.stringify({ ok: true, counted: true }), { status: 200 })
    })

    const page = renderBuyerCookieConsentPrivacyPage(BASE_PAGE_FIXTURE)
    const doc = mountHtmlInDom(page.html)
    const controller = bindBuyerCookieConsentInteractions(doc, {
      nowIso: () => '2026-12-17T14:00:00Z',
    })

    // 1) 初始未授权：发送 0 次
    const beforeChoice = await controller.dispatchPageview({ pathname: '/products' }, fetchSpy)
    expect(beforeChoice.dispatched).toBe(false)
    expect(fetchSpy).toHaveBeenCalledTimes(0)

    // 2) 点击横幅“拒绝非必要”：发送 0 次
    doc.querySelector<HTMLButtonElement>('[data-cookie-banner="true"] [data-cookie-action="reject-optional"]')?.click()
    expect(controller.getState().decision).toBe('essential_only')
    const afterReject = await controller.dispatchPageview({ pathname: '/products' }, fetchSpy)
    expect(afterReject.dispatched).toBe(false)
    expect(fetchSpy).toHaveBeenCalledTimes(0)

    // 3) 打开偏好弹窗并开启统计开关保存：允许发送同源 POST /_api/pageview
    doc.querySelector<HTMLButtonElement>('#bcp-center-manage-btn')?.click()
    const analyticsCheckbox = doc.querySelector<HTMLInputElement>('input[data-cookie-category="analytics"]')
    if (analyticsCheckbox) {
      analyticsCheckbox.checked = true
    }
    doc.querySelector<HTMLButtonElement>('[data-cookie-action="save-preferences"]')?.click()

    expect(shouldDispatchPageview(controller.getState())).toBe(true)
    expect(shouldDispatchPageview(doc.cookie)).toBe(true)

    const afterGrant = await controller.dispatchPageview(
      {
        pathname: `/products/item-${SAMPLE_RAW_UUID}`,
        referrerHost: 'partner.example.com',
        utmCampaign: 'winter_fair',
        countryCode: 'DE',
      },
      fetchSpy,
    )
    expect(afterGrant.dispatched).toBe(true)
    expect(afterGrant.reason).toBe('consent_granted')
    expect(afterGrant.status).toBe(200)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(calls[0]?.url).toBe('/_api/pageview')
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.credentials).toBe('same-origin')
    const sentBodyStr = String(calls[0]?.init.body ?? '')
    expect(sentBodyStr).not.toContain(SAMPLE_RAW_UUID)
    const sentJson = JSON.parse(sentBodyStr) as Record<string, string>
    expect(sentJson.referrerHost).toBe('partner.example.com')
    expect(sentJson.utmCampaign).toBe('winter_fair')
    expect(sentJson.countryCode).toBe('DE')

    // 4) 在隐私中心点击“撤回”后，再次调用立即被拦截，请求次数维持 1 不再增长
    doc.querySelector<HTMLButtonElement>('[data-cookie-action="withdraw-consent"]')?.click()
    expect(controller.getState().analytics).toBe(false)
    expect(shouldDispatchPageview(doc.cookie)).toBe(false)

    const afterWithdraw = await controller.dispatchPageview({ pathname: '/factory' }, fetchSpy)
    expect(afterWithdraw.dispatched).toBe(false)
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    controller.destroy()
  })
})

describe('买家站 Cookie 偏好面板 · 原生 <dialog> 语义、Esc 关闭回滚与焦点精确归还', () => {
  it('5. 横幅含全部接受/拒绝非必要/管理选项三按钮，原生 <dialog> 仅用 aria-labelledby 且不叠冗余 role="dialog" 或 aria-modal', () => {
    const overlayHtml = renderBuyerCookieConsentOverlay({ locale: 'zh-CN' })
    const doc = mountHtmlInDom(`<!doctype html><html lang="zh-CN"><body>${overlayHtml}</body></html>`)

    const banner = doc.querySelector('[data-cookie-banner="true"]')
    expect(banner).not.toBeNull()
    expect(banner?.hasAttribute('hidden')).toBe(false)

    const acceptBtn = banner?.querySelector('button[data-cookie-action="accept-all"]')
    const rejectBtn = banner?.querySelector('button[data-cookie-action="reject-optional"]')
    const manageBtn = banner?.querySelector('button[data-cookie-action="open-preferences"]')
    expect(acceptBtn?.textContent).toContain('全部接受')
    expect(rejectBtn?.textContent).toContain('拒绝非必要')
    expect(manageBtn?.textContent).toContain('管理选项')

    const dialog = doc.querySelector<HTMLDialogElement>('dialog[data-cookie-dialog="true"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.hasAttribute('open')).toBe(false)
    expect(dialog?.hasAttribute('role')).toBe(false)
    expect(dialog?.hasAttribute('aria-modal')).toBe(false)

    const labelledBy = dialog?.getAttribute('aria-labelledby') ?? ''
    expect(labelledBy.length).toBeGreaterThan(0)
    const heading = doc.getElementById(labelledBy)
    expect(heading).not.toBeNull()
    expect((heading?.textContent ?? '').trim().length).toBeGreaterThan(2)

    const fullPage = renderBuyerCookieConsentPrivacyPage({ ...BASE_PAGE_FIXTURE, locale: 'zh-CN' })
    expect(fullPage.html).toContain('dialog:modal')
    expect(fullPage.html).toContain('overscroll-behavior: contain')
    expect(fullPage.html).toContain('dialog::backdrop')
    expect(fullPage.html).not.toMatch(/(?:html|body)\s*\{[^}]*overflow\s*:\s*hidden/i)
  })

  it('6. 原生 <dialog> 支持 Esc 键与 cancel 事件关闭，自动回滚未保存开关草稿并将焦点精确归还对应触发按钮', () => {
    const page = renderBuyerCookieConsentPrivacyPage({ ...BASE_PAGE_FIXTURE, locale: 'zh-CN' })
    const doc = mountHtmlInDom(page.html)
    const controller = bindBuyerCookieConsentInteractions(doc)

    const dialog = doc.querySelector<HTMLDialogElement>('dialog[data-cookie-dialog="true"]')
    const bannerManageBtn = doc.querySelector<HTMLButtonElement>('#bcp-banner-manage-btn')
    const footerCookieBtn = doc.querySelector<HTMLButtonElement>('#bcp-footer-cookie-btn')
    const centerManageBtn = doc.querySelector<HTMLButtonElement>('#bcp-center-manage-btn')
    const analyticsCheckbox = doc.querySelector<HTMLInputElement>('input[data-cookie-category="analytics"]')

    expect(dialog).not.toBeNull()
    expect(bannerManageBtn).not.toBeNull()
    expect(footerCookieBtn).not.toBeNull()
    expect(centerManageBtn).not.toBeNull()

    // 场景 A：从横幅“管理选项”触发打开 -> 临时勾选统计但按 Esc 取消 -> 焦点精确归还横幅“管理选项”按钮且草稿回滚
    bannerManageBtn?.focus()
    bannerManageBtn?.click()
    expect(dialog?.hasAttribute('open')).toBe(true)
    if (analyticsCheckbox) {
      analyticsCheckbox.checked = true
    }

    dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(dialog?.hasAttribute('open')).toBe(false)
    expect(dialog?.returnValue).toBe('')
    expect(controller.getState().decision).toBe('undecided')
    expect(controller.getState().analytics).toBe(false)
    expect(analyticsCheckbox?.checked).toBe(false)
    expect(doc.activeElement).toBe(bannerManageBtn)

    // 场景 B：从页脚常驻“Cookie 设置”按钮触发打开 -> 触发原生 cancel 事件关闭 -> 焦点精确归还页脚触发按钮
    footerCookieBtn?.focus()
    footerCookieBtn?.click()
    expect(dialog?.hasAttribute('open')).toBe(true)

    dialog?.dispatchEvent(new Event('cancel', { bubbles: false, cancelable: true }))
    expect(dialog?.hasAttribute('open')).toBe(false)
    expect(doc.activeElement).toBe(footerCookieBtn)

    // 场景 C：从隐私中心“变更 Cookie 偏好”按钮触发打开 -> 点击关闭按钮 -> 焦点精确归还隐私中心按钮
    centerManageBtn?.focus()
    centerManageBtn?.click()
    expect(dialog?.hasAttribute('open')).toBe(true)

    doc.querySelector<HTMLButtonElement>('[data-cookie-action="close-dialog"]')?.click()
    expect(dialog?.hasAttribute('open')).toBe(false)
    expect(doc.activeElement).toBe(centerManageBtn)

    controller.destroy()
  })
})

describe('买家站 Cookie 偏好面板 · 隐私中心状态视图、子处理方诚实降级与三语页脚合规入口', () => {
  it('7. 保存偏好后渲染隐私中心状态视图，清晰显示“已开启可选统计追踪”或“已关闭可选统计追踪”与更新时间，并支持随时撤回或更改', () => {
    const enabledPage = renderBuyerCookieConsentPrivacyPage({
      ...BASE_PAGE_FIXTURE,
      locale: 'zh-CN',
      brandName: '明光光电',
      legalEntityName: '深圳明光光电有限公司',
      consent: {
        decision: 'analytics_granted',
        analytics: true,
        updatedAt: '2026-12-17 15:20',
      },
    })
    const enabledDoc = mountHtmlInDom(enabledPage.html)
    const statusCard = enabledDoc.querySelector('[data-privacy-center-status="true"]')
    expect(statusCard).not.toBeNull()
    expect(statusCard?.getAttribute('data-consent-effective-status')).toBe('analytics_granted')
    expect(statusCard?.textContent).toContain('已开启可选统计追踪')
    expect(enabledDoc.querySelector('[data-consent-updated-at="true"]')?.textContent).toContain('2026-12-17 15:20')
    // 已保存决策时横幅默认隐藏
    expect(enabledDoc.querySelector('[data-cookie-banner="true"]')?.hasAttribute('hidden')).toBe(true)

    const controller = bindBuyerCookieConsentInteractions(enabledDoc, {
      nowIso: () => '2026-12-17T16:45:00Z',
      formatTimestamp: () => '2026-12-17 16:45',
    })

    // 点击“撤回”按钮立即切换为“已关闭可选统计追踪”并刷新更新时间与 role="status" 回执
    const withdrawBtn = enabledDoc.querySelector<HTMLButtonElement>('[data-cookie-action="withdraw-consent"]')
    expect(withdrawBtn?.disabled).toBe(false)
    withdrawBtn?.click()

    expect(statusCard?.getAttribute('data-consent-effective-status')).toBe('essential_only')
    expect(statusCard?.textContent).toContain('已关闭可选统计追踪')
    expect(enabledDoc.querySelector('[data-consent-updated-at="true"]')?.textContent).toContain('2026-12-17 16:45')
    const liveReceipt = enabledDoc.querySelector('[data-consent-live-receipt="true"]')
    expect(liveReceipt?.getAttribute('role')).toBe('status')
    expect(liveReceipt?.textContent).toContain('已关闭可选统计追踪')

    controller.destroy()
  })

  it('8. 子处理方清单诚实降级：subProcessors 非空时逐项渲染名称/用途/地区；subProcessors: [] 时诚实显示三语“子处理方清单待商户确认”且零伪造名单', () => {
    const populatedPage = renderBuyerCookieConsentPrivacyPage({
      ...BASE_PAGE_FIXTURE,
      locale: 'zh-CN',
      brandName: '明光光电',
      legalEntityName: '深圳明光光电有限公司',
      subProcessors: [
        {
          name: '亚太边缘安全网关服务',
          purpose: 'DDoS 防护与静态目录加速',
          region: '新加坡',
        },
        {
          name: '商务邮件投递网关',
          purpose: '发送买家询盘确认回执邮件',
          region: '法兰克福',
        },
      ],
    })
    const popDoc = mountHtmlInDom(populatedPage.html)
    expect(popDoc.querySelector('[data-subprocessors-empty="true"]')).toBeNull()
    const table = popDoc.querySelector('table[data-subprocessors-table="true"]')
    expect(table).not.toBeNull()
    expect(table?.querySelector('caption')).not.toBeNull()
    expect(table?.querySelectorAll('thead th[scope="col"]').length).toBeGreaterThanOrEqual(3)
    const rows = [...(table?.querySelectorAll('tbody tr') ?? [])]
    expect(rows.length).toBe(2)
    expect(rows[0]?.textContent).toContain('亚太边缘安全网关服务')
    expect(rows[0]?.textContent).toContain('DDoS 防护与静态目录加速')
    expect(rows[0]?.textContent).toContain('新加坡')

    const expectedEmptyTexts = {
      en: 'Sub-processor list pending merchant confirmation',
      'zh-CN': '子处理方清单待商户确认',
      'zh-TW': '子處理方清單待商戶確認',
    } as const

    for (const [locale, expectedNotice] of Object.entries(expectedEmptyTexts) as Array<[keyof typeof expectedEmptyTexts, string]>) {
      const emptyPage = renderBuyerCookieConsentPrivacyPage({
        ...BASE_PAGE_FIXTURE,
        locale,
        brandName: locale === 'zh-TW' ? '明光光電' : locale === 'zh-CN' ? '明光光电' : 'LUMENPRO LIGHTING',
        legalEntityName: locale === 'zh-TW' ? '明光光電股份有限公司' : locale === 'zh-CN' ? '深圳明光光电有限公司' : 'Shenzhen LumenPro Co., Ltd.',
        subProcessors: [],
      })
      const emptyDoc = mountHtmlInDom(emptyPage.html)
      expect(emptyDoc.querySelector('table[data-subprocessors-table="true"]')).toBeNull()
      const emptyBox = emptyDoc.querySelector('[data-subprocessors-empty="true"]')
      expect(emptyBox).not.toBeNull()
      expect(emptyBox?.textContent).toContain(expectedNotice)

      // 严禁伪造任何常见第三方供应商假名单
      for (const fakeVendor of ['Cloudflare', 'OpenAI', 'Amazon Web Services', 'AWS', 'Google Analytics', 'Stripe', 'Vercel']) {
        expect(emptyPage.html).not.toContain(fakeVendor)
      }
    }
  })

  it('9. 页脚合规入口组常驻渲染四项（法律条款、隐私中心、举报不当内容与 Cookie 设置触发按钮）且拦截 /_api/* 死链与伪协议', () => {
    expect(buildLocalizedComplianceHref('en', 'legal')).toBe('/legal')
    expect(buildLocalizedComplianceHref('zh-CN', 'privacy-center')).toBe('/zh-CN/privacy-center')
    expect(buildLocalizedComplianceHref('zh-TW', 'report')).toBe('/zh-TW/report')
    expect(sanitizeBuyerComplianceHref('/_api/report', '/report')).toBe('/report')
    expect(sanitizeBuyerComplianceHref('javascript:alert(1)', '/legal')).toBe('/legal')
    expect(sanitizeBuyerComplianceHref('//evil.example/phish', '/privacy-center')).toBe('/privacy-center')

    const footerHtml = renderBuyerComplianceFooterNav({
      locale: 'zh-CN',
      legalHref: '/_api/legal-dead',
      privacyCenterHref: 'javascript:void(0)',
      reportHref: '/_api/report',
    })
    const doc = mountHtmlInDom(`<!doctype html><html lang="zh-CN"><body><footer>${footerHtml}</footer></body></html>`)
    const nav = doc.querySelector('nav[data-buyer-compliance-footer="true"]')
    expect(nav).not.toBeNull()

    const legalLink = nav?.querySelector<HTMLAnchorElement>('a[data-footer-compliance-item="legal"]')
    const privacyLink = nav?.querySelector<HTMLAnchorElement>('a[data-footer-compliance-item="privacy-center"]')
    const reportLink = nav?.querySelector<HTMLAnchorElement>('a[data-footer-compliance-item="report"]')
    const cookieBtn = nav?.querySelector<HTMLButtonElement>('button[data-footer-compliance-item="cookie-settings"]')

    expect(legalLink?.textContent?.trim()).toBe('法律条款')
    expect(legalLink?.getAttribute('href')).toBe('/zh-CN/legal')
    expect(privacyLink?.textContent?.trim()).toBe('隐私中心')
    expect(privacyLink?.getAttribute('href')).toBe('/zh-CN/privacy-center')
    expect(reportLink?.textContent?.trim()).toBe('举报不当内容')
    expect(reportLink?.getAttribute('href')).toBe('/zh-CN/report')

    expect(cookieBtn).not.toBeNull()
    expect(cookieBtn?.getAttribute('type')).toBe('button')
    expect(cookieBtn?.getAttribute('data-cookie-action')).toBe('open-preferences')
    expect(cookieBtn?.textContent?.trim()).toBe('Cookie 设置')
  })

  it('10. 硬性验收规则 2：zh-TW 页脚四项合规入口与面板文案为地道繁体中文，除专有名词 Cookie 外零英文单词残留且零简体错字', () => {
    const twPage = renderBuyerCookieConsentPrivacyPage({
      ...BASE_PAGE_FIXTURE,
      locale: 'zh-TW',
      brandName: '明光光電',
      legalEntityName: '明光光電股份有限公司',
      companyAddress: '台灣台北市內湖區瑞光路 88 號',
      contactEmail: undefined,
      privacyEmail: undefined,
      controllerName: '明光光電股份有限公司',
      updatedAtLabel: '2026-12-17 15:30',
      subProcessors: [],
    })

    const doc = mountHtmlInDom(twPage.html)
    const footerNav = doc.querySelector('[data-buyer-compliance-footer="true"]')
    expect(footerNav).not.toBeNull()

    const legalText = footerNav?.querySelector('[data-footer-compliance-item="legal"]')?.textContent?.trim() ?? ''
    const privacyText = footerNav?.querySelector('[data-footer-compliance-item="privacy-center"]')?.textContent?.trim() ?? ''
    const reportText = footerNav?.querySelector('[data-footer-compliance-item="report"]')?.textContent?.trim() ?? ''
    const cookieText = footerNav?.querySelector('[data-footer-compliance-item="cookie-settings"]')?.textContent?.trim() ?? ''

    expect(legalText).toBe('法律條款')
    expect(privacyText).toBe('隱私權中心')
    expect(reportText).toBe('檢舉不當內容')
    expect(cookieText).toBe('Cookie 偏好設定')

    // 页脚整体文本剥离专有名词 Cookie 后，不得残留任何英文字母（包括 Legal / Privacy / Report / Terms / Manage / DSAR 等）
    const footerFullText = (doc.querySelector('footer')?.textContent ?? '').replace(/\bCookie\b/g, '')
    expect(footerFullText).not.toMatch(/\b(?:Legal|Privacy|Report|Terms|Manage|Settings|Analytics|Necessary|Optional|Accept|Reject|DSAR)\b/i)
    expect(footerFullText).not.toMatch(/[A-Za-z]/)

    // 主面板（包含横幅、偏好 <dialog>、隐私中心状态卡片与子处理方空态）剥离 Cookie 后同样零英文残留
    const mainPanelText = (doc.querySelector('main')?.textContent ?? '').replace(/\bCookie\b/g, '')
    expect(mainPanelText).not.toMatch(/\b(?:Legal|Privacy|Report|Terms|Manage|Settings|Analytics|Necessary|Optional|Accept|Reject|DSAR)\b/i)
    expect(mainPanelText).not.toMatch(/[A-Za-z]/)

    // 整页可见文案零简体错字残留
    const visibleTwHtml = stripNonVisibleBlocks(twPage.html)
    for (const simplifiedWord of SIMPLIFIED_RESIDUE_IN_ZHTW) {
      expect(visibleTwHtml, `zh-TW leaked simplified Chinese word: ${simplifiedWord}`).not.toContain(simplifiedWord)
    }

    // 反向校验：en 语言下可见文案零中文字符残留
    const enPage = renderBuyerCookieConsentPrivacyPage({
      ...BASE_PAGE_FIXTURE,
      locale: 'en',
      subProcessors: [],
    })
    expect(extractVisibleText(enPage.html)).not.toMatch(/[\u4e00-\u9fff]/)
  })
})

describe('买家站 Cookie 偏好面板 · 安全卫生、Tokens v2 零硬编码色值、>=44px 触控与零内部编号', () => {
  it('11. 36 位 UUID 全量确定性脱敏与全字段 HTML 转义防 XSS', () => {
    const masked1 = maskBuyerConsentReferenceId(SAMPLE_RAW_UUID)
    const masked2 = maskBuyerConsentReferenceId(SAMPLE_RAW_UUID.toUpperCase())
    expect(masked1).toMatch(/^CNS-[A-F0-9]{4}-[A-F0-9]{4}$/)
    expect(masked1).toBe(masked2)
    expect(masked1).not.toContain('550E')
    expect(masked1).not.toContain('0000')

    const xssPage = renderBuyerCookieConsentPrivacyPage({
      ...BASE_PAGE_FIXTURE,
      brandName: `Brand <script>alert(1)</script> ${SAMPLE_RAW_UUID}`,
      legalEntityName: `Entity "onload=alert(2)" ${SECOND_RAW_UUID}`,
      controllerName: `Controller <img src=x onerror=alert(3)> ${SAMPLE_RAW_UUID}`,
      consentReferenceId: SAMPLE_RAW_UUID,
      updatedAtLabel: `2026-12-17 ${SECOND_RAW_UUID} <svg onload=alert(4)>`,
      subProcessors: [
        {
          name: `<script>evil()</script> Edge Node ${SAMPLE_RAW_UUID}`,
          purpose: `Routing " onmouseover="alert(5)"`,
          region: `EU-Central ${SECOND_RAW_UUID}`,
        },
      ],
    })

    expect(xssPage.html).not.toContain(SAMPLE_RAW_UUID)
    expect(xssPage.html).not.toContain(SECOND_RAW_UUID)
    expect(xssPage.html).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)

    const doc = mountHtmlInDom(xssPage.html)
    expect(doc.querySelectorAll('main script, footer script').length).toBe(0)
    expect(doc.querySelector('img[onerror]')).toBeNull()
    expect(doc.querySelector('svg[onload]')).toBeNull()
  })

  it('12. Tokens v2 硬约束：模块源码与专属样式零硬编码十六进制色值（#...）、零 rgb()/hsl() 与零 100vw', () => {
    const moduleSource = readFileSync(resolve(TEST_DIR, '../src/buyer-cookie-consent-panel.ts'), 'utf8')
    expect(moduleSource).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(moduleSource).not.toMatch(/\brgba?\s*\(/i)
    expect(moduleSource).not.toMatch(/\bhsla?\s*\(/i)
    expect(moduleSource).not.toContain('100vw')

    const page = renderBuyerCookieConsentPrivacyPage(BASE_PAGE_FIXTURE)
    const scopedCssMatch = /\/\* buyer-cookie-consent-panel-css-start \*\/([\s\S]*?)\/\* buyer-cookie-consent-panel-css-end \*\//.exec(page.html)
    expect(scopedCssMatch).not.toBeNull()
    const scopedCss = scopedCssMatch?.[1] ?? ''
    expect(scopedCss).toContain('var(--bt-')
    expect(scopedCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(scopedCss).not.toMatch(/\brgba?\s*\(/i)
    expect(scopedCss).not.toMatch(/\bhsla?\s*\(/i)
    expect(scopedCss).not.toContain('100vw')
  })

  it('13. >=44px 触控目标高度、三套主题与 en/zh-CN/zh-TW/ar（RTL）全量 100% 通过 auditBuyerTemplateHtml', () => {
    const presets = ['warm-architectural', 'midnight-technical', 'industrial-catalog'] as const
    const locales = ['en', 'zh-CN', 'zh-TW', 'ar'] as const

    for (const locale of locales) {
      for (const themePreset of presets) {
        const artifact = renderBuyerCookieConsentPrivacyPage({
          ...BASE_PAGE_FIXTURE,
          locale,
          themePreset,
          consent: locale === 'zh-CN' ? 'analytics_granted' : 'undecided',
        })

        expect(artifact.html).toContain('--bt-target-min: 44px')
        expect(artifact.html).toContain('min-block-size: var(--bt-target-min, 44px)')
        if (locale === 'ar') {
          expect(artifact.html).toContain('<html lang="ar" dir="rtl"')
        } else {
          expect(artifact.html).toContain(`<html lang="${locale}" dir="ltr"`)
        }

        const audit = auditBuyerTemplateHtml(artifact.html)
        expect(audit.passed, `${locale}/${themePreset} failed audit: ${audit.violations.join('; ')}`).toBe(true)
        expect(audit.thirdPartyScriptCount).toBe(0)
        expect(audit.externalResourceCount).toBe(0)
      }
    }
  })

  it('14. 严禁泄露任何内部规格或画框代号（UI-BY-03a、BX、BL/T04、B-010 等）', () => {
    const moduleSource = readFileSync(resolve(TEST_DIR, '../src/buyer-cookie-consent-panel.ts'), 'utf8')
    for (const token of FORBIDDEN_INTERNAL_CODES) {
      expect(moduleSource, `source leaked internal token ${token}`).not.toContain(token)
    }
    expect(moduleSource).not.toMatch(/\bBX\b/)

    for (const locale of ['en', 'zh-CN', 'zh-TW', 'ar'] as const) {
      const artifact = renderBuyerCookieConsentPrivacyPage({
        ...BASE_PAGE_FIXTURE,
        locale,
      })
      for (const token of FORBIDDEN_INTERNAL_CODES) {
        expect(artifact.html, `${locale} html leaked internal token ${token}`).not.toContain(token)
      }
      expect(artifact.html).not.toMatch(/\bBX\b/)
      expect(artifact.html).not.toContain('B11_PRIVACY_DSAR')
    }
  })
})
