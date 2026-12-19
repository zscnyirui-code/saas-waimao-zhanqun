// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}
/// <reference lib="dom" />
// BUYER-REPORT-FORM-RECEIPT 独立验收锁定测试（J2-03 TDD 先红后锁再绿）。
// 覆盖：
// 1. 跨包核验 apps/storefront-worker/src/api.ts 与 packages/db-repositories/src/footer-report-intake.ts 的 POST /_api/report 路由契约与 8 类举报枚举一致性；
// 2. form 态：8 类合规举报类型枚举、必填违规情况说明（minlength="10"）、可选举报人联系邮箱、同源人机验证令牌槽位（cf-turnstile-response / verificationToken 零外链脚本）及 MWG 无障碍错误播报增强；
// 3. 全页零 <a href="/_api/*"> 死链硬守卫：本地化 /report、/zh-CN/report、/zh-TW/report、/ar/report 路由生成与污染链接强制净化，全页 <a href> 扫描断言 0 命中 /_api/；
// 4. receipt / reportok 态：role="status" + aria-live="polite" 播报 36 位 UUID 确定性脱敏短码（绝不暴露原始 UUID 或其片段）、举报分类摘要、受理时间、信任安全团队处理说明，以及返回站点首页与再次提交本地化 /report 链接；
// 5. validation_error 态：保留已选分类、已填说明与联系邮箱草稿（含 XSS 转义防护），渲染错误摘要与 aria-invalid + aria-describedby 字段级无障碍错误关联；
// 6. en / zh-CN / zh-TW（及 ar RTL）多语对称（zh-TW 地道繁体零简体残留、en 零中文残留、全页零内部研发编号泄露）、noindex、1280/390 响应式 >=44px 触控目标、Tokens v2 零硬编码十六进制色值，以及 100% 通过 auditBuyerTemplateHtml。

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  BUYER_REPORT_CATEGORIES,
  BUYER_REPORT_PAGE_STATES,
  type BuyerReportCategory,
  type BuyerReportFormReceiptPageInput,
  buildLocalizedBuyerHomeHref,
  buildLocalizedBuyerReportHref,
  getBuyerReportCategoryLabel,
  maskBuyerReportReceiptCode,
  normalizeBuyerReportSubmissionUuid,
  renderBuyerReportFormReceiptPage,
  sanitizeBuyerReportNavHref,
  scanDisallowedApiAnchorHrefs,
} from '../src/buyer-report-form-receipt.ts'
import { auditBuyerTemplateHtml } from '../src/index.ts'

const TEST_DIR = dirname(fileURLToPath(import.meta.url))
const SAMPLE_SUBMISSION_UUID = 'f47ac10b-58cc-4372-a567-0e02b2c3d479'
const SAMPLE_RECEIPT_UUID = 'a8098c1a-f86e-4da7-911f-9a7b3c4d5e6f'

const BASE_REPORT_FIXTURE: BuyerReportFormReceiptPageInput = {
  locale: 'en',
  themePreset: 'industrial-catalog',
  brandName: 'LUMENPRO LIGHTING',
  legalEntityName: 'Shenzhen LumenPro Optoelectronics Co., Ltd.',
  companyAddress: 'No. 88 Industrial Rd, Shenzhen, China',
  contactEmail: 'compliance@lumenpro.example.com',
  canonicalSiteUrl: 'https://lumenpro.sites.neutral-host.test/',
  submissionId: SAMPLE_SUBMISSION_UUID,
  state: 'form',
}

const SIMPLIFIED_RESIDUE_IN_ZHTW = [
  '举报',
  '网站',
  '违禁',
  '物项',
  '欺诈',
  '虚假',
  '陈述',
  '著作权',
  '商标',
  '侵权',
  '企业',
  '合规问题',
  '说明',
  '必填',
  '选填',
  '邮箱',
  '联系',
  '验证',
  '人机',
  '提交回执',
  '回执编号',
  '受理时间',
  '团队',
  '处理',
  '首页',
  '再次',
  '错误',
  '检查',
  '至少',
  '字符',
  '隐私政策',
  '条款',
  '设置',
  '询价车',
  '产品目录',
  '工厂',
  '技术下载',
] as const

const FORBIDDEN_INTERNAL_CODES = ['UI-BY-04', 'BUYER-REPORT-FORM-RECEIPT', 'FRZ09', 'T02'] as const

function stripNonVisibleCopy(html: string): string {
  return html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<div class="bt-lang-switch"[\s\S]*?<\/div>/gi, '')
}

function extractAllAnchorHrefs(html: string): readonly string[] {
  const tags = html.match(/<a\b[^>]*>/gi) ?? []
  const hrefs: string[] = []
  for (const tag of tags) {
    const match = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag)
    const raw = match?.[1] ?? match?.[2] ?? match?.[3] ?? ''
    hrefs.push(raw)
  }
  return hrefs
}

function mountReportHtmlInDom(html: string): {
  readonly doc: Document
  readonly runInlineScripts: () => void
} {
  document.open()
  document.write(html)
  document.close()

  const runInlineScripts = () => {
    const scripts = [...document.querySelectorAll('script')]
    for (const s of scripts) {
      if (s.getAttribute('type') === 'application/ld+json' || s.hasAttribute('src')) continue
      const code = s.textContent?.trim() ?? ''
      if (code.length > 0) {
        const fn = new Function(code)
        fn()
      }
    }
  }

  return { doc: document, runInlineScripts }
}

describe('BUYER-REPORT-FORM-RECEIPT · 跨包核验 storefront-worker POST /_api/report 路由与 8 类举报枚举契约', () => {
  it('跨包读取 apps/storefront-worker/src/api.ts 与 footer-report-intake.ts，确认 POST /_api/report 路由及 8 类枚举真实存在且与表单完全一致', () => {
    const workerApiSource = readFileSync(resolve(TEST_DIR, '../../storefront-worker/src/api.ts'), 'utf8')
    const repoIntakeSource = readFileSync(resolve(TEST_DIR, '../../../packages/db-repositories/src/footer-report-intake.ts'), 'utf8')

    expect(workerApiSource).toContain("pathname === '/_api/report'")
    expect(workerApiSource).toContain('handleFooterReport(')
    expect(workerApiSource).toContain("requireFormString(fields, 'category')")
    expect(workerApiSource).toContain("requireFormString(fields, 'submissionId')")

    expect(BUYER_REPORT_CATEGORIES).toEqual([
      'COUNTERFEIT',
      'PROHIBITED_GOODS',
      'EXPORT_CONTROLLED',
      'FRAUD',
      'COPYRIGHT',
      'TRADEMARK',
      'IMPERSONATION',
      'OTHER',
    ])

    for (const category of BUYER_REPORT_CATEGORIES) {
      expect(repoIntakeSource, `DB intake missing category ${category}`).toContain(`'${category}'`)
    }

    const out = renderBuyerReportFormReceiptPage(BASE_REPORT_FIXTURE)
    const { doc } = mountReportHtmlInDom(out.html)
    const form = doc.querySelector<HTMLFormElement>('form[data-buyer-report-form="true"]')
    expect(form).not.toBeNull()
    expect(form?.getAttribute('method')?.toLowerCase()).toBe('post')
    expect(form?.getAttribute('action')).toBe('/_api/report')
  })
})

describe('BUYER-REPORT-FORM-RECEIPT · form 态表单控件、minlength="10"、同源人机校验槽位与 MWG 无障碍错误同步', () => {
  it('完整渲染 8 类举报下拉项、必填违规说明（minlength=10）、可选邮箱、submissionId UUID 与零外链同源人机验证槽位', () => {
    const out = renderBuyerReportFormReceiptPage({
      ...BASE_REPORT_FIXTURE,
      turnstileSiteKey: '0x4AAAAAAATestSameOriginSlot',
      verificationToken: 'test_same_origin_xxxx',
      returnToPageHref: '/products/high-bay-150w',
    })

    const audit = auditBuyerTemplateHtml(out.html)
    expect(audit.passed, audit.violations.join('; ')).toBe(true)
    expect(audit.thirdPartyScriptCount).toBe(0)
    expect(audit.externalResourceCount).toBe(0)
    expect(out.html).not.toMatch(/challenges\.cloudflare\.com/i)

    const { doc, runInlineScripts } = mountReportHtmlInDom(out.html)

    const submissionInput = doc.querySelector<HTMLInputElement>('form input[type="hidden"][name="submissionId"]')
    expect(submissionInput?.value).toBe(SAMPLE_SUBMISSION_UUID)

    const categorySelect = doc.querySelector<HTMLSelectElement>('select#buyer-report-category[name="category"]')
    expect(categorySelect).not.toBeNull()
    expect(categorySelect?.hasAttribute('required')).toBe(true)
    expect(categorySelect?.getAttribute('aria-invalid')).toBe('false')
    expect(doc.querySelector('label[for="buyer-report-category"]')).not.toBeNull()

    const enabledOptions = [...(categorySelect?.querySelectorAll('option') ?? [])].filter((opt) => opt.value !== '')
    expect(enabledOptions.map((opt) => opt.value)).toEqual([...BUYER_REPORT_CATEGORIES])
    for (const opt of enabledOptions) {
      expect((opt.textContent ?? '').trim().length).toBeGreaterThan(3)
    }

    const detailsTextarea = doc.querySelector<HTMLTextAreaElement>('textarea#buyer-report-details[name="details"]')
    expect(detailsTextarea).not.toBeNull()
    expect(detailsTextarea?.hasAttribute('required')).toBe(true)
    expect(detailsTextarea?.getAttribute('minlength')).toBe('10')
    expect(Number(detailsTextarea?.getAttribute('maxlength') ?? '0')).toBeLessThanOrEqual(512)
    expect(detailsTextarea?.getAttribute('aria-invalid')).toBe('false')
    // 初始未交互态 aria-describedby 仅关联格式提示，不提前暴露隐藏错误文案（遵循 MWG accessible-error-announcement）
    expect(detailsTextarea?.getAttribute('aria-describedby')).toBe('buyer-report-details-hint')
    expect(detailsTextarea?.getAttribute('data-error')).toBe('buyer-report-details-error')
    expect(doc.querySelector('label[for="buyer-report-details"]')).not.toBeNull()

    const emailInput = doc.querySelector<HTMLInputElement>('input#buyer-report-email[type="email"][name="reporterEmail"]')
    expect(emailInput).not.toBeNull()
    expect(emailInput?.hasAttribute('required')).toBe(false)
    expect(emailInput?.getAttribute('autocomplete')).toBe('email')
    expect(emailInput?.getAttribute('autocorrect')).toBe('off')
    expect(emailInput?.getAttribute('autocapitalize')).toBe('none')
    expect(emailInput?.getAttribute('spellcheck')).toBe('false')
    expect(emailInput?.getAttribute('aria-invalid')).toBe('false')
    expect(doc.querySelector('label[for="buyer-report-email"]')).not.toBeNull()

    // 同源人机验证令牌槽位（无任何第三方外链脚本）
    const verifySlot = doc.querySelector('[data-same-origin-turnstile-slot="true"]')
    expect(verifySlot).not.toBeNull()
    expect(verifySlot?.getAttribute('data-sitekey')).toBe('0x4AAAAAAATestSameOriginSlot')
    const cfTokenInput = doc.querySelector<HTMLInputElement>('input[name="cf-turnstile-response"]')
    const verificationTokenInput = doc.querySelector<HTMLInputElement>('input[name="verificationToken"]')
    expect(cfTokenInput?.value).toBe('test_same_origin_xxxx')
    expect(verificationTokenInput?.value).toBe('test_same_origin_xxxx')

    const submitBtn = doc.querySelector<HTMLButtonElement>('button[type="submit"][data-primary-action="submit-buyer-report"]')
    expect(submitBtn).not.toBeNull()
    expect(submitBtn?.disabled).toBe(false)

    const cancelLink = doc.querySelector<HTMLAnchorElement>('a[data-secondary-action="return-to-storefront"]')
    expect(cancelLink?.getAttribute('href')).toBe('/products/high-bay-150w')

    // 运行渐进增强脚本：触发 invalid 事件时同步 aria-invalid="true" 并把 data-error 挂载进 aria-describedby
    runInlineScripts()
    expect(doc.querySelector('[data-report-live-announcer="true"][aria-live="polite"]')).not.toBeNull()
    detailsTextarea?.dispatchEvent(new Event('invalid', { bubbles: false, cancelable: true }))
    expect(detailsTextarea?.getAttribute('aria-invalid')).toBe('true')
    expect(detailsTextarea?.getAttribute('aria-describedby')).toContain('buyer-report-details-error')
  })

  it('normalizeBuyerReportSubmissionUuid 对非法或空 submissionId 确定性派生合法 UUID v4，兼容后端严格校验', () => {
    expect(normalizeBuyerReportSubmissionUuid(SAMPLE_SUBMISSION_UUID.toUpperCase())).toBe(SAMPLE_SUBMISSION_UUID)
    const derivedA = normalizeBuyerReportSubmissionUuid('not-a-uuid', 'https://lumenpro.sites.neutral-host.test/')
    const derivedB = normalizeBuyerReportSubmissionUuid('not-a-uuid', 'https://lumenpro.sites.neutral-host.test/')
    expect(derivedA).toBe(derivedB)
    expect(derivedA).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })
})

describe('BUYER-REPORT-FORM-RECEIPT · 全页零 <a href="/_api/*"> 死链硬守卫与本地化路由构建', () => {
  it('buildLocalizedBuyerReportHref 与 sanitizeBuyerReportNavHref 生成本地化 /report 路径并强制拦截任何 /_api/* 链接', () => {
    expect(buildLocalizedBuyerReportHref('en')).toBe('/report')
    expect(buildLocalizedBuyerReportHref('zh-CN')).toBe('/zh-CN/report')
    expect(buildLocalizedBuyerReportHref('zh-TW')).toBe('/zh-TW/report')
    expect(buildLocalizedBuyerReportHref('ar')).toBe('/ar/report')
    expect(buildLocalizedBuyerReportHref('en', 'zh-CN')).toBe('/en/report')
    expect(buildLocalizedBuyerReportHref('zh-CN', 'zh-CN')).toBe('/report')

    expect(buildLocalizedBuyerHomeHref('en')).toBe('/')
    expect(buildLocalizedBuyerHomeHref('zh-CN')).toBe('/zh-CN')
    expect(buildLocalizedBuyerHomeHref('zh-TW')).toBe('/zh-TW')
    expect(buildLocalizedBuyerHomeHref('ar')).toBe('/ar')

    expect(sanitizeBuyerReportNavHref('/_api/report', '/report')).toBe('/report')
    expect(sanitizeBuyerReportNavHref('/_api/report?lang=zh-CN', '/zh-CN/report')).toBe('/zh-CN/report')
    expect(sanitizeBuyerReportNavHref('https://lumenpro.example.com/_api/report', '/report')).toBe('/report')
    expect(sanitizeBuyerReportNavHref('//evil.example/report', '/report')).toBe('/report')
    expect(sanitizeBuyerReportNavHref('javascript:alert(1)', '/report')).toBe('/report')
    expect(sanitizeBuyerReportNavHref('/zh-TW/report', '/report')).toBe('/zh-TW/report')

    expect(scanDisallowedApiAnchorHrefs('<a href="/report">ok</a>')).toEqual([])
    expect(scanDisallowedApiAnchorHrefs('<a class="x" href="/_api/report">bad</a>')).toEqual(['/_api/report'])
  })

  it('即使上游传入指向 /_api/* 的污染导航参数，全态 × 全语种输出 HTML 中所有 <a href> 仍 100% 零 /_api/ 命中', () => {
    const allStates = [...BUYER_REPORT_PAGE_STATES, 'reportok'] as const
    const locales = ['en', 'zh-CN', 'zh-TW', 'ar'] as const

    for (const locale of locales) {
      const expectedReportHref = buildLocalizedBuyerReportHref(locale)
      const expectedHomeHref = buildLocalizedBuyerHomeHref(locale)

      for (const state of allStates) {
        const out = renderBuyerReportFormReceiptPage({
          ...BASE_REPORT_FIXTURE,
          locale,
          state,
          // 故意注入全部指向 /_api/* 的历史死链或非法链接，验证渲染器硬净化守卫
          reportSiteHref: '/_api/report',
          homeHref: '/_api/health',
          returnToPageHref: '/_api/inquiry',
          submitAnotherReportHref: '/_api/report?retry=1',
          whatsappHref: '/_api/chat',
          languageSwitchHrefs: {
            en: '/_api/report',
            'zh-CN': '/_api/report?locale=zh-CN',
            'zh-TW': '/_api/dsar',
            ar: '/_api/pageview',
          },
        })

        expect(scanDisallowedApiAnchorHrefs(out.html), `locale=${locale} state=${state} leaked /_api/ anchor`).toEqual([])

        const allHrefs = extractAllAnchorHrefs(out.html)
        expect(allHrefs.length).toBeGreaterThan(5)
        for (const href of allHrefs) {
          expect(href, `locale=${locale} state=${state} anchor href=${href} must never point to /_api/`).not.toMatch(/\/_api(?:\/|$|\?|#)/i)
        }

        // 页脚举报链接必须已被净化为对应语种的本地化 /report 路由
        const { doc } = mountReportHtmlInDom(out.html)
        const footerReportLink = [...doc.querySelectorAll<HTMLAnchorElement>('footer a')].find((a) => a.getAttribute('href') === expectedReportHref)
        expect(footerReportLink, `locale=${locale} footer missing localized ${expectedReportHref}`).toBeDefined()

        if (state === 'receipt' || state === 'reportok') {
          expect(doc.querySelector('a[data-return-home-link="true"]')?.getAttribute('href')).toBe(expectedHomeHref)
          expect(doc.querySelector('a[data-submit-another-report-link="true"]')?.getAttribute('href')).toBe(expectedReportHref)
        }
      }
    }
  })
})

describe('BUYER-REPORT-FORM-RECEIPT · receipt / reportok 回执态 role="status" 脱敏短码播报与零原始 UUID 泄露', () => {
  it('36 位 UUID 确定性脱敏为 RPT-XXXX-XXXX 短码且绝不暴露原始 UUID 或其分段；receipt 与 reportok 均通过 role="status" + aria-live="polite" 播报', () => {
    const masked1 = maskBuyerReportReceiptCode(SAMPLE_RECEIPT_UUID)
    const masked2 = maskBuyerReportReceiptCode(SAMPLE_RECEIPT_UUID.toUpperCase())
    const maskedOther = maskBuyerReportReceiptCode(SAMPLE_SUBMISSION_UUID)

    expect(masked1).toBe(masked2)
    expect(masked1).toMatch(/^RPT-[A-F0-9]{4}-[A-F0-9]{4}$/)
    expect(masked1).not.toBe(maskedOther)
    for (const rawPart of SAMPLE_RECEIPT_UUID.split('-')) {
      expect(masked1.toLowerCase()).not.toContain(rawPart.toLowerCase())
    }

    for (const state of ['receipt', 'reportok'] as const) {
      const out = renderBuyerReportFormReceiptPage({
        ...BASE_REPORT_FIXTURE,
        locale: 'zh-CN',
        state,
        category: 'EXPORT_CONTROLLED',
        submissionId: SAMPLE_SUBMISSION_UUID,
        receiptId: SAMPLE_RECEIPT_UUID,
        receivedAtLabel: `2026-12-17 10:35 UTC (${SAMPLE_RECEIPT_UUID})`,
      })

      // 整页严禁出现任何 36 位原始 UUID 或其首尾原始片段
      expect(out.html).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
      expect(out.html.toLowerCase()).not.toContain('a8098c1a')
      expect(out.html.toLowerCase()).not.toContain('9a7b3c4d5e6f')
      expect(out.html.toLowerCase()).not.toContain('f47ac10b')
      expect(out.html.toLowerCase()).not.toContain('0e02b2c3d479')

      const { doc } = mountReportHtmlInDom(out.html)
      expect(doc.querySelector('form[data-buyer-report-form="true"]')).toBeNull()

      const liveStatus = doc.querySelector('[data-report-receipt-status="true"]')
      expect(liveStatus).not.toBeNull()
      expect(liveStatus?.getAttribute('role')).toBe('status')
      expect(liveStatus?.getAttribute('aria-live')).toBe('polite')
      expect(liveStatus?.textContent).toContain(masked1)

      expect(doc.querySelector('[data-receipt-code-value="true"]')?.textContent?.trim()).toBe(masked1)
      expect(doc.querySelector('[data-receipt-category-label="true"]')?.textContent).toContain(getBuyerReportCategoryLabel('EXPORT_CONTROLLED', 'zh-CN'))
      expect(doc.querySelector('[data-receipt-site-url="true"]')?.textContent).toContain('https://lumenpro.sites.neutral-host.test/')
      expect(doc.querySelector('[data-receipt-received-at="true"]')?.textContent).toContain('2026-12-17 10:35 UTC')
      expect((doc.querySelector('[data-trust-safety-notice="true"]')?.textContent ?? '').trim().length).toBeGreaterThan(12)

      expect(doc.querySelector('a[data-return-home-link="true"]')?.getAttribute('href')).toBe('/zh-CN')
      expect(doc.querySelector('a[data-submit-another-report-link="true"]')?.getAttribute('href')).toBe('/zh-CN/report')
    }
  })
})

describe('BUYER-REPORT-FORM-RECEIPT · validation_error 校验失败态保留草稿与字段级无障碍错误关联', () => {
  it('保留已选举报类型、违规说明与邮箱输入（严格转义 XSS），精准标记失败字段 aria-invalid="true" 与 aria-describedby 错误 ID', () => {
    const draftDetails = 'Too short"><script>alert(1)</script>'
    const draftEmail = 'bad-email-format@'

    const out = renderBuyerReportFormReceiptPage({
      ...BASE_REPORT_FIXTURE,
      locale: 'en',
      state: 'validation_error',
      draft: {
        category: 'TRADEMARK',
        details: draftDetails,
        reporterEmail: draftEmail,
      },
      validationErrors: {
        category: false,
        details: true,
        reporterEmail: true,
      },
    })

    expect(out.html).not.toContain('<script>alert(1)</script>')

    const audit = auditBuyerTemplateHtml(out.html)
    expect(audit.passed, audit.violations.join('; ')).toBe(true)

    const { doc, runInlineScripts } = mountReportHtmlInDom(out.html)
    runInlineScripts()

    // 顶部错误汇总横幅带 role="alert" 与锚点跳转链接
    const summary = doc.querySelector('[data-report-error-summary="true"]')
    expect(summary).not.toBeNull()
    expect(summary?.getAttribute('role')).toBe('alert')
    const summaryHrefs = [...(summary?.querySelectorAll('a') ?? [])].map((a) => a.getAttribute('href'))
    expect(summaryHrefs).toContain('#buyer-report-details')
    expect(summaryHrefs).toContain('#buyer-report-email')
    expect(summaryHrefs).not.toContain('#buyer-report-category')

    // 已选分类保留且未误标为 invalid
    const select = doc.querySelector<HTMLSelectElement>('select#buyer-report-category')
    const selectedOpt = select?.querySelector<HTMLOptionElement>('option[value="TRADEMARK"]')
    expect(selectedOpt?.hasAttribute('selected')).toBe(true)
    expect(select?.value).toBe('TRADEMARK')
    expect(select?.getAttribute('aria-invalid')).toBe('false')
    expect(select?.getAttribute('aria-describedby') ?? '').not.toContain('buyer-report-category-error')

    // 失败字段保留输入值并正确挂载 aria-invalid="true" 与 aria-describedby
    const textarea = doc.querySelector<HTMLTextAreaElement>('textarea#buyer-report-details')
    expect(textarea?.value).toBe(draftDetails)
    expect(textarea?.getAttribute('aria-invalid')).toBe('true')
    expect(textarea?.getAttribute('aria-describedby')).toContain('buyer-report-details-hint')
    expect(textarea?.getAttribute('aria-describedby')).toContain('buyer-report-details-error')
    expect((doc.querySelector('#buyer-report-details-error')?.textContent ?? '').trim().length).toBeGreaterThan(5)

    const emailInput = doc.querySelector<HTMLInputElement>('input#buyer-report-email')
    expect(emailInput?.value).toBe(draftEmail)
    expect(emailInput?.getAttribute('aria-invalid')).toBe('true')
    expect(emailInput?.getAttribute('aria-describedby')).toContain('buyer-report-email-hint')
    expect(emailInput?.getAttribute('aria-describedby')).toContain('buyer-report-email-error')
    expect((doc.querySelector('#buyer-report-email-error')?.textContent ?? '').trim().length).toBeGreaterThan(5)
  })
})

describe('BUYER-REPORT-FORM-RECEIPT · en / zh-CN / zh-TW（含 ar RTL）多语红线、Tokens v2 与买家模板审计', () => {
  it('三语及 ar RTL 全态对称渲染：zh-TW 零简体残留、en 零中文残留、零内部编号泄露、noindex、>=44px 触控目标、零硬编码十六进制色值且 100% 通过 auditBuyerTemplateHtml', () => {
    const presets = ['warm-architectural', 'midnight-technical', 'industrial-catalog'] as const

    for (const state of BUYER_REPORT_PAGE_STATES) {
      for (const themePreset of presets) {
        const en = renderBuyerReportFormReceiptPage({
          ...BASE_REPORT_FIXTURE,
          locale: 'en',
          themePreset,
          state,
          category: 'COPYRIGHT',
          receiptId: SAMPLE_RECEIPT_UUID,
          draft: state === 'validation_error' ? { category: '', details: 'short', reporterEmail: 'bad@' } : undefined,
        })
        const cn = renderBuyerReportFormReceiptPage({
          ...BASE_REPORT_FIXTURE,
          locale: 'zh-CN',
          themePreset,
          brandName: '明光光电',
          legalEntityName: '深圳明光光电科技有限公司',
          companyAddress: '中国深圳市工业路 88 号',
          state,
          category: 'COPYRIGHT',
          receiptId: SAMPLE_RECEIPT_UUID,
          draft: state === 'validation_error' ? { category: '', details: '太短', reporterEmail: 'bad@' } : undefined,
        })
        const tw = renderBuyerReportFormReceiptPage({
          ...BASE_REPORT_FIXTURE,
          locale: 'zh-TW',
          themePreset,
          brandName: '明光光電',
          legalEntityName: '明光光電股份有限公司',
          companyAddress: '台灣台北市內湖區瑞光路 88 號',
          state,
          category: 'COPYRIGHT',
          receiptId: SAMPLE_RECEIPT_UUID,
          draft: state === 'validation_error' ? { category: '', details: '過短', reporterEmail: 'bad@' } : undefined,
        })
        const ar = renderBuyerReportFormReceiptPage({
          ...BASE_REPORT_FIXTURE,
          locale: 'ar',
          themePreset,
          state,
          category: 'COPYRIGHT',
          receiptId: SAMPLE_RECEIPT_UUID,
          draft: state === 'validation_error' ? { category: '', details: 'قصير', reporterEmail: 'bad@' } : undefined,
        })

        expect(en.html).toContain('<html lang="en" dir="ltr"')
        expect(cn.html).toContain('<html lang="zh-CN" dir="ltr"')
        expect(tw.html).toContain('<html lang="zh-TW" dir="ltr"')
        expect(ar.html).toContain('<html lang="ar" dir="rtl"')

        for (const [locLabel, page] of [
          ['en', en],
          ['zh-CN', cn],
          ['zh-TW', tw],
          ['ar', ar],
        ] as const) {
          expect(page.html).toContain('<meta name="robots" content="noindex, nofollow">')
          expect(page.html).toContain('--bt-container-max: 1280px')
          expect(page.html).toContain('--bt-target-min: 44px')
          expect(page.html).not.toContain('100vw')

          const audit = auditBuyerTemplateHtml(page.html)
          expect(audit.passed, `${locLabel}/${state}/${themePreset} audit failed: ${audit.violations.join('; ')}`).toBe(true)
          expect(audit.thirdPartyScriptCount).toBe(0)
          expect(audit.externalResourceCount).toBe(0)

          for (const internalCode of FORBIDDEN_INTERNAL_CODES) {
            expect(page.html, `${locLabel}/${state} leaked internal code ${internalCode}`).not.toContain(internalCode)
          }
          expect(page.html).not.toMatch(/\bBX\b/)

          const scopedCssMatch = /\/\* buyer-report-form-receipt-css-start \*\/([\s\S]*?)\/\* buyer-report-form-receipt-css-end \*\//.exec(page.html)
          expect(scopedCssMatch, `${locLabel}/${state} missing scoped CSS markers`).not.toBeNull()
          expect(scopedCssMatch?.[1] ?? '').not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
        }

        const enH1 = mountReportHtmlInDom(en.html).doc.querySelector('main h1')?.textContent?.trim()
        const cnH1 = mountReportHtmlInDom(cn.html).doc.querySelector('main h1')?.textContent?.trim()
        const twH1 = mountReportHtmlInDom(tw.html).doc.querySelector('main h1')?.textContent?.trim()
        expect(enH1).toBeTruthy()
        expect(enH1).not.toBe(cnH1)
        expect(twH1).not.toBe(enH1)
        expect(twH1).not.toBe(cnH1)

        // 英文可见文案零中文残留
        const visibleEn = stripNonVisibleCopy(en.html).replace(/<[^>]+>/g, ' ')
        expect(visibleEn).not.toMatch(/[\u4e00-\u9fff]/)

        // 繁体可见文案零简体残留，且 8 类举报枚举标签简繁全部地道对称
        const visibleTw = stripNonVisibleCopy(tw.html)
        for (const bad of SIMPLIFIED_RESIDUE_IN_ZHTW) {
          expect(visibleTw, `zh-TW/${state} has Simplified residue: ${bad}`).not.toContain(bad)
        }
      }
    }

    for (const cat of BUYER_REPORT_CATEGORIES as readonly BuyerReportCategory[]) {
      const enLabel = getBuyerReportCategoryLabel(cat, 'en')
      const cnLabel = getBuyerReportCategoryLabel(cat, 'zh-CN')
      const twLabel = getBuyerReportCategoryLabel(cat, 'zh-TW')
      expect(enLabel).not.toMatch(/[\u4e00-\u9fff]/)
      expect(cnLabel).not.toBe(enLabel)
      expect(twLabel).not.toBe(enLabel)
      expect(twLabel).not.toBe(cnLabel)
      for (const bad of SIMPLIFIED_RESIDUE_IN_ZHTW) {
        expect(twLabel).not.toContain(bad)
      }
    }
  })
})
