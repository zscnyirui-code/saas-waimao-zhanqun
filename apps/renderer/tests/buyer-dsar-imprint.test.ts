// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}
/// <reference lib="dom" />
// BUYER-DSAR-IMPRINT · 买家站 DSAR 分类型表单回执、站点政策汇总页（/legal）与 Imprint 法定披露模块化渲染器独立锁定验收测试（J2-03 TDD 测试先行）。
// 覆盖：
// 1. 跨包读取 apps/storefront-worker/src/api.ts 源码做 Worker 路由契约硬守卫断言：
//    - 默认编译态（未显式开启已核验契约）绝不输出 action="/_api/dsar" 或任何指向 /_api/* 的死链接，诚实降级为 mailto: 隐私联系人申请入口与离线说明；
//    - 当传入不含 /_api/dsar 的 Worker 路由源码（或被注释路由）时，即使 dsarEndpointEnabled=true 也强制失败关闭为 mailto: 降级态；
//    - 仅当 dsarEndpointEnabled=true 且经已核验的 Worker /_api/dsar POST 路由契约开启时才输出 POST 表单，且表单字段与 Worker api.ts 入参契约一致；
// 2. DSAR 三类型（access 查阅与可携带、correct 更正、erase 删除）专属语义化字段差异化渲染与无障碍关联（label[for] + aria-invalid="false"）；
// 3. DSAR receipt 回执态强制输出 <meta name="robots" content="noindex, nofollow">、36 位 UUID 确定性脱敏回执编号（零原始 UUID 泄露）、请求类型、提交时间与法定处理时限（role="status"）；
// 4. /legal 站点政策汇总页输出隐私政策、服务条款、Cookie 政策摘要与更新时间，且仅在商户法定三要素齐备时展示 Imprint 入口；
// 5. /imprint 法定信息披露页展示法定名称、注册地址、注册号与联系渠道；任一必填法定字段缺失或为空白时整页严格返回 null（绝不输出空壳或占位符）；
// 6. en / zh-CN / zh-TW（及 ar RTL）三语完整覆盖（zh-TW 零简体残留、en 零中文残留、可见文案零内部规格编号）、1280/390 响应式 >=44px 触控目标、Tokens v2 零硬编码十六进制色值，全部生成 HTML 100% 通过 auditBuyerTemplateHtml。

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BUYER_DSAR_REQUEST_TYPES,
  BUYER_DSAR_STATES,
  type BuyerDsarPageInput,
  type BuyerImprintPageInput,
  type BuyerLegalHubPageInput,
  inspectWorkerDsarRouteContract,
  isConfirmedImprintProfileComplete,
  maskDsarReceiptId,
  renderBuyerDsarPage,
  renderBuyerImprintPage,
  renderBuyerLegalHubPage,
  resolveDsarFormActionEnabled,
} from '../src/buyer-dsar-imprint.ts'
import { auditBuyerTemplateHtml } from '../src/buyer-pages-templates.ts'

function readStorefrontWorkerApiSource(): string {
  const fromPackageDir = resolve(process.cwd(), '../storefront-worker/src/api.ts')
  if (existsSync(fromPackageDir)) {
    return readFileSync(fromPackageDir, 'utf8')
  }
  return readFileSync(resolve(process.cwd(), 'apps/storefront-worker/src/api.ts'), 'utf8')
}

const WORKER_API_TS_SOURCE = readStorefrontWorkerApiSource()

const BASE_DSAR_FIXTURE: BuyerDsarPageInput = {
  locale: 'en',
  themePreset: 'industrial-catalog',
  brandName: 'LUMENPRO LIGHTING',
  legalEntityName: 'Shenzhen LumenPro Optoelectronics Co., Ltd.',
  companyAddress: 'No. 88 Industrial Rd, Nanshan District, Shenzhen, China',
  contactEmail: 'sales@lumenpro.example.com',
  privacyEmail: 'privacy@lumenpro.example.com',
  controllerName: 'Shenzhen LumenPro Optoelectronics Co., Ltd.',
  basketCount: 2,
  includeStickyMobileBar: true,
  reportSiteHref: '/report',
  state: 'access',
  idempotencyKey: 'dsar_req_20261217_0001_fixed',
  defaultJurisdiction: 'DE',
  receiptId: '550e8400-e29b-41d4-a716-446655440000',
  submittedRequestType: 'erase',
  submittedAtLabel: '2026-12-17 14:20 UTC',
  slaDays: 30,
}

const BASE_IMPRINT_FIXTURE: BuyerImprintPageInput = {
  locale: 'en',
  themePreset: 'industrial-catalog',
  brandName: 'LUMENPRO LIGHTING',
  legalEntityName: 'Shenzhen LumenPro Optoelectronics Co., Ltd.',
  registeredAddress: 'No. 88 Industrial Rd, Nanshan District, Shenzhen, Guangdong, China',
  registrationNumber: '91440300MA5DR8892X',
  jurisdictionLabel: 'Shenzhen Market Supervision Administration',
  authorizedRepresentative: 'Lin Wei',
  vatOrTaxId: 'CN-TAX-4403058892',
  contactEmail: 'compliance@lumenpro.example.com',
  privacyEmail: 'privacy@lumenpro.example.com',
  contactPhone: '+86 755 8800 1234',
  contactPageHref: '/contact',
  legalHubHref: '/legal',
  updatedAtLabel: '2026-12-15',
  reportSiteHref: '/report',
}

const BASE_LEGAL_FIXTURE: BuyerLegalHubPageInput = {
  locale: 'en',
  themePreset: 'industrial-catalog',
  brandName: 'LUMENPRO LIGHTING',
  legalEntityName: 'Shenzhen LumenPro Optoelectronics Co., Ltd.',
  companyAddress: 'No. 88 Industrial Rd, Nanshan District, Shenzhen, China',
  contactEmail: 'compliance@lumenpro.example.com',
  reportSiteHref: '/report',
  privacyPolicy: {
    href: '/privacy',
    updatedAtLabel: '2026-12-10',
  },
  termsOfService: {
    href: '/terms',
    updatedAtLabel: '2026-12-08',
  },
  cookiePolicy: {
    href: '/privacy#cookies',
    updatedAtLabel: '2026-12-10',
  },
  imprintHref: '/imprint',
  imprintUpdatedAtLabel: '2026-12-15',
  imprintProfile: {
    legalEntityName: 'Shenzhen LumenPro Optoelectronics Co., Ltd.',
    registeredAddress: 'No. 88 Industrial Rd, Nanshan District, Shenzhen, Guangdong, China',
    registrationNumber: '91440300MA5DR8892X',
  },
  dsarHref: '/privacy-center#dsar',
}

const SIMPLIFIED_RESIDUE_IN_ZHTW = [
  '隐私政策',
  '服务条款',
  '设置',
  '权利',
  '数据',
  '查阅',
  '订单',
  '询盘',
  '联系',
  '说明',
  '确认',
  '记录',
  '删除',
  '财务',
  '留存',
  '编号',
  '处理',
  '时限',
  '时间',
  '注册号',
  '地址',
  '企业',
  '档案',
  '汇总',
  '更新',
  '邮箱',
  '验证',
  '携带',
  '范围',
  '请求',
  '离线',
  '发送',
  '返回',
  '站点',
  '未接通',
  '举报',
] as const

const FORBIDDEN_INTERNAL_SPEC_TOKENS = [
  'UI-BY-03b',
  'BUYER-DSAR-IMPRINT',
  'B-010',
  'B-008',
  'B-006',
  'B11',
  'BX',
  'C10-01',
  'C10-06',
  'C10-07',
  'I5-04',
  'dsaraccess',
  'dsarcorrect',
  'dsarerase',
  'dsarok',
] as const

function stripNonVisibleCopy(html: string): string {
  return html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<div class="bt-lang-switch"[\s\S]*?<\/div>/gi, '')
}

function extractVisibleText(html: string): string {
  const withoutBlocks = stripNonVisibleCopy(html).replace(/<[^>]+>/g, ' ')
  return withoutBlocks.replace(/\s+/g, ' ').trim()
}

function mountHtmlInDom(html: string): Document {
  document.open()
  document.write(html)
  document.close()
  return document
}

describe('BUYER-DSAR-IMPRINT · 跨包 Worker 路由表契约硬守卫（防 404 死表单与 /_api/* 死链接）', () => {
  it('默认编译态（未显式开启已核验契约）在全部 DSAR 状态下绝不输出 action="/_api/dsar" 或任何 /_api/* 链接，诚实降级为 mailto: 入口', () => {
    expect(BUYER_DSAR_REQUEST_TYPES).toEqual(['access', 'correct', 'erase'])
    expect(BUYER_DSAR_STATES).toEqual(['access', 'correct', 'erase', 'receipt'])
    expect(resolveDsarFormActionEnabled()).toBe(false)
    expect(resolveDsarFormActionEnabled({ dsarEndpointEnabled: false, workerRouteSource: WORKER_API_TS_SOURCE })).toBe(false)
    expect(resolveDsarFormActionEnabled({ workerRouteSource: WORKER_API_TS_SOURCE })).toBe(false)

    for (const state of BUYER_DSAR_STATES) {
      const defaultOut = renderBuyerDsarPage({
        ...BASE_DSAR_FIXTURE,
        state,
        // 故意传入指向 /_api/report 的历史遗留链接，验证渲染器也会拦截清零 /_api/* 死链
        reportSiteHref: '/_api/report',
      })

      expect(defaultOut.html).not.toContain('action="/_api/dsar"')
      expect(defaultOut.html).not.toMatch(/(?:href|action)\s*=\s*["']\/_api\//i)

      const doc = mountHtmlInDom(defaultOut.html)
      expect(doc.querySelector('form[action="/_api/dsar"]')).toBeNull()

      if (state !== 'receipt') {
        const fallbackCard = doc.querySelector('[data-dsar-intake-mode="mailto-fallback"]')
        expect(fallbackCard, `state=${state} should render mailto fallback card by default`).not.toBeNull()
        const mailtoLink = doc.querySelector<HTMLAnchorElement>('a[data-primary-action="dsar-mailto-request"]')
        expect(mailtoLink).not.toBeNull()
        expect(mailtoLink?.getAttribute('href')).toMatch(/^mailto:privacy@lumenpro\.example\.com\?subject=/i)
      }
    }
  })

  it('跨包读取 apps/storefront-worker/src/api.ts 做真实源码契约核验：路由缺失或被注释时强制失败关闭，仅当路由契约核验通过且显式开启时才输出 POST 表单', () => {
    const realInspection = inspectWorkerDsarRouteContract(WORKER_API_TS_SOURCE)
    expect(typeof realInspection.endpointReadyForForm).toBe('boolean')

    // 构造剥离 /_api/dsar 路由分支后的 Worker 路由表源码（模拟未注册 /_api/dsar 的 Worker）
    const unwiredWorkerSource = WORKER_API_TS_SOURCE.replace(/if\s*\(\s*pathname\s*===\s*['"]\/_api\/dsar['"]\s*\)\s*\{[\s\S]*?\n\s*\}/, '')
    const unwiredInspection = inspectWorkerDsarRouteContract(unwiredWorkerSource)
    expect(unwiredInspection.routeRegistered).toBe(false)
    expect(unwiredInspection.endpointReadyForForm).toBe(false)

    // 被注释掉的路由绝不能误判为已注册
    const commentedRouteSource = `
      // if (pathname === '/_api/dsar') { return handleDsarRequest() }
      if (pathname === '/_api/inquiry') { if (method !== 'POST') return; }
    `
    expect(inspectWorkerDsarRouteContract(commentedRouteSource).endpointReadyForForm).toBe(false)

    // 即使调用方误传 dsarEndpointEnabled: true，只要 workerRouteSource 未注册 /_api/dsar，必须强制拦截并回退到 mailto:
    const blockedByWorkerContract = renderBuyerDsarPage({
      ...BASE_DSAR_FIXTURE,
      state: 'access',
      dsarEndpointEnabled: true,
      workerRouteSource: unwiredWorkerSource,
    })
    expect(blockedByWorkerContract.html).not.toContain('action="/_api/dsar"')
    expect(blockedByWorkerContract.html).not.toMatch(/(?:href|action)\s*=\s*["']\/_api\//i)
    expect(mountHtmlInDom(blockedByWorkerContract.html).querySelector('[data-dsar-intake-mode="mailto-fallback"]')).not.toBeNull()

    // 跨包不变量断言：传入真实 Worker api.ts 且 dsarEndpointEnabled=true 时，输出与真实 Worker 路由表严格一致
    const withRealWorker = renderBuyerDsarPage({
      ...BASE_DSAR_FIXTURE,
      state: 'access',
      dsarEndpointEnabled: true,
      workerRouteSource: WORKER_API_TS_SOURCE,
    })
    if (!realInspection.endpointReadyForForm) {
      expect(withRealWorker.html).not.toContain('action="/_api/dsar"')
    } else {
      expect(withRealWorker.html).toContain('action="/_api/dsar"')
      const doc = mountHtmlInDom(withRealWorker.html)
      const form = doc.querySelector<HTMLFormElement>('form[action="/_api/dsar"]')
      expect(form?.getAttribute('method')?.toLowerCase()).toBe('post')
      // 校验与 apps/storefront-worker/src/api.ts handleDsarRequest 字段契约一致
      expect(form?.querySelector('input[name="requestType"]')?.getAttribute('value')).toBe('ACCESS')
      expect(form?.querySelector('input[name="requesterEmail"]')).not.toBeNull()
      const idemVal = form?.querySelector('input[name="idempotencyKey"]')?.getAttribute('value') ?? ''
      expect(idemVal).toMatch(/^[A-Za-z0-9_.:-]{16,128}$/)
      // 页面上任何 <a> 超链接仍严禁指向 /_api/*
      for (const anchor of [...doc.querySelectorAll('a[href]')]) {
        expect(anchor.getAttribute('href')).not.toMatch(/^\/_api\//i)
      }
    }
  })
})

describe('BUYER-DSAR-IMPRINT · DSAR 三类型（access / correct / erase）专属表单字段与 receipt 脱敏回执态', () => {
  const verifiedContractSource = `
    export async function handleApiRequest(ctx) {
      if (pathname === '/_api/dsar') {
        if (method !== 'POST') return jsonResponse(405, {});
        return handleDsarRequest(request);
      }
    }
  `

  it('已接通契约态下 access / correct / erase 分别渲染各自专属的语义化字段且互不串场，所有控件具备显式 label[for] 与 aria-invalid="false"', () => {
    const accessOut = renderBuyerDsarPage({
      ...BASE_DSAR_FIXTURE,
      state: 'access',
      dsarEndpointEnabled: true,
      workerRouteSource: verifiedContractSource,
    })
    const correctOut = renderBuyerDsarPage({
      ...BASE_DSAR_FIXTURE,
      state: 'correct',
      dsarEndpointEnabled: true,
      workerRouteSource: verifiedContractSource,
    })
    const eraseOut = renderBuyerDsarPage({
      ...BASE_DSAR_FIXTURE,
      state: 'erase',
      dsarEndpointEnabled: true,
      workerRouteSource: verifiedContractSource,
    })

    // 1. access：数据查阅与可携带范围选择、身份核验邮箱、订单/询盘关联号
    const accessDoc = mountHtmlInDom(accessOut.html)
    expect(accessDoc.querySelector('input[name="requestType"]')?.getAttribute('value')).toBe('ACCESS')
    expect(accessDoc.querySelector('fieldset[data-dsar-access-scope="true"] legend')).not.toBeNull()
    expect(accessDoc.querySelectorAll('input[name="accessScopes"][type="checkbox"]').length).toBeGreaterThanOrEqual(2)
    expect(accessDoc.querySelector('input[name="requesterEmail"][type="email"][required]')).not.toBeNull()
    expect(accessDoc.querySelector('input[name="orderOrInquiryRef"]')).not.toBeNull()
    expect(accessDoc.querySelector('input[name="fieldToCorrect"]')).toBeNull()
    expect(accessDoc.querySelector('[data-dsar-retention-exception="true"]')).toBeNull()

    // 2. correct：待更正字段名、原记录值、更正目标值与说明
    const correctDoc = mountHtmlInDom(correctOut.html)
    expect(correctDoc.querySelector('input[name="requestType"]')?.getAttribute('value')).toBe('RECTIFICATION')
    expect(correctDoc.querySelector('input[name="requesterEmail"][type="email"][required]')).not.toBeNull()
    expect(correctDoc.querySelector('input[name="fieldToCorrect"][required]')).not.toBeNull()
    expect(correctDoc.querySelector('input[name="recordedCurrentValue"][required]')).not.toBeNull()
    expect(correctDoc.querySelector('input[name="correctedTargetValue"][required]')).not.toBeNull()
    expect(correctDoc.querySelector('textarea[name="details"][required]')).not.toBeNull()
    expect(correctDoc.querySelector('fieldset[data-dsar-access-scope="true"]')).toBeNull()
    expect(correctDoc.querySelector('[data-dsar-retention-exception="true"]')).toBeNull()

    // 3. erase：删除范围确认、法定财务留存例外知情提示与确认勾选
    const eraseDoc = mountHtmlInDom(eraseOut.html)
    expect(eraseDoc.querySelector('input[name="requestType"]')?.getAttribute('value')).toBe('ERASURE')
    expect(eraseDoc.querySelector('input[name="requesterEmail"][type="email"][required]')).not.toBeNull()
    expect(eraseDoc.querySelector('fieldset[data-dsar-erase-scope="true"] legend')).not.toBeNull()
    expect(eraseDoc.querySelector('[data-dsar-retention-exception="true"]')).not.toBeNull()
    expect(eraseDoc.querySelector('input[name="retentionExceptionAck"][type="checkbox"][required]')).not.toBeNull()
    expect(eraseDoc.querySelector('input[name="fieldToCorrect"]')).toBeNull()
    expect(eraseDoc.querySelector('fieldset[data-dsar-access-scope="true"]')).toBeNull()

    // 校验所有可见表单控件均有对应 <label for="id"> 且初始 aria-invalid="false"
    for (const [kind, doc] of [
      ['access', accessDoc],
      ['correct', correctDoc],
      ['erase', eraseDoc],
    ] as const) {
      const controls = [...doc.querySelectorAll('form input:not([type="hidden"]), form select, form textarea')]
      expect(controls.length, `${kind} should render visible form controls`).toBeGreaterThan(0)
      for (const ctrl of controls) {
        const id = ctrl.getAttribute('id')
        expect(id, `${kind} control missing id`).toBeTruthy()
        expect(doc.querySelector(`label[for="${id}"]`), `${kind} control #${id} missing explicit label[for]`).not.toBeNull()
        expect(ctrl.getAttribute('aria-invalid')).toBe('false')
      }
    }
  })

  it('receipt 回执态强制输出 noindex, nofollow，展示 36 位 UUID 确定性脱敏回执号、请求类型、提交时间与法定处理时限（role="status"）', () => {
    const rawUuid = '550e8400-e29b-41d4-a716-446655440000'
    const maskedA = maskDsarReceiptId(rawUuid)
    const maskedB = maskDsarReceiptId(rawUuid.toUpperCase())
    expect(maskedA).toBe('DSR-550E-****-0000')
    expect(maskedB).toBe(maskedA)
    expect(maskedA).not.toContain(rawUuid)

    // 拦截卡号 PAN 与脚本注入
    expect(maskDsarReceiptId('4532756291024481')).toBe('DSR-0000-ACK')
    expect(maskDsarReceiptId('<script>alert(1)</script>')).toBe('DSR-0000-ACK')

    const receiptOut = renderBuyerDsarPage({
      ...BASE_DSAR_FIXTURE,
      locale: 'zh-CN',
      state: 'receipt',
      submittedRequestType: 'erase',
      receiptId: rawUuid,
      submittedAtLabel: '2026-12-17 14:20 UTC',
      slaDays: 30,
      dsarEndpointEnabled: true,
      workerRouteSource: verifiedContractSource,
    })

    expect(receiptOut.html).toContain('<meta name="robots" content="noindex, nofollow">')
    expect(receiptOut.html).not.toContain(rawUuid)
    expect(receiptOut.html).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
    expect(receiptOut.html).not.toContain('action="/_api/dsar"')

    const doc = mountHtmlInDom(receiptOut.html)
    const statusBox = doc.querySelector('[data-dsar-receipt-card="true"]')
    expect(statusBox).not.toBeNull()
    expect(statusBox?.getAttribute('role')).toBe('status')
    expect(statusBox?.getAttribute('aria-live')).toBe('polite')
    expect(doc.querySelector('[data-dsar-receipt-id="true"]')?.textContent?.trim()).toBe('DSR-550E-****-0000')
    expect(doc.querySelector('[data-dsar-submitted-type="true"]')?.textContent).toContain('删除')
    expect(doc.querySelector('[data-dsar-submitted-at="true"]')?.textContent).toContain('2026-12-17 14:20 UTC')
    expect(doc.querySelector('[data-dsar-statutory-sla="true"]')?.textContent).toContain('30')
  })
})

describe('BUYER-DSAR-IMPRINT · /legal 站点政策汇总页与 /imprint 法定披露页缺字段返回 null 红线', () => {
  it('/imprint 当必填法定三要素（法定名称、注册地址、注册号）齐备时输出完整页面，任一缺失或为空白时严格返回 null', () => {
    expect(
      isConfirmedImprintProfileComplete({
        legalEntityName: 'Shenzhen LumenPro Optoelectronics Co., Ltd.',
        registeredAddress: 'No. 88 Industrial Rd, Shenzhen',
        registrationNumber: '91440300MA5DR8892X',
      }),
    ).toBe(true)

    for (const incompletePatch of [
      { legalEntityName: '' },
      { legalEntityName: '   \t\n ' },
      { legalEntityName: undefined },
      { registeredAddress: '' },
      { registeredAddress: '   ' },
      { registeredAddress: undefined },
      { registrationNumber: '' },
      { registrationNumber: ' \n ' },
      { registrationNumber: undefined },
    ] as const) {
      const candidate = { ...BASE_IMPRINT_FIXTURE, ...incompletePatch }
      expect(isConfirmedImprintProfileComplete(candidate)).toBe(false)
      expect(renderBuyerImprintPage(candidate)).toBeNull()
    }

    const validImprint = renderBuyerImprintPage({
      ...BASE_IMPRINT_FIXTURE,
      // 选填字段置空时应直接省略该行，不得输出空占位或 undefined
      vatOrTaxId: '   ',
      authorizedRepresentative: undefined,
    })
    expect(validImprint).not.toBeNull()
    if (!validImprint) return

    expect(validImprint.html).not.toContain('undefined')
    expect(validImprint.html).not.toMatch(/(?:href|action)\s*=\s*["']\/_api\//i)

    const doc = mountHtmlInDom(validImprint.html)
    expect(doc.querySelector('[data-imprint-field="legalEntityName"]')?.textContent?.trim()).toBe('Shenzhen LumenPro Optoelectronics Co., Ltd.')
    expect(doc.querySelector('[data-imprint-field="registeredAddress"]')?.textContent).toContain('No. 88 Industrial Rd')
    expect(doc.querySelector('[data-imprint-field="registrationNumber"]')?.textContent?.trim()).toBe('91440300MA5DR8892X')
    expect(doc.querySelector('[data-imprint-field="contactChannels"]')?.textContent).toContain('compliance@lumenpro.example.com')
    expect(doc.querySelector('[data-imprint-field="vatOrTaxId"]')).toBeNull()
    expect(doc.querySelector('[data-imprint-field="authorizedRepresentative"]')).toBeNull()
  })

  it('/legal 政策汇总页输出隐私政策、服务条款、Cookie 政策摘要与更新时间，且仅在 Imprint 三要素齐备时展示 Imprint 导航入口', () => {
    const completeLegal = renderBuyerLegalHubPage(BASE_LEGAL_FIXTURE)
    const completeDoc = mountHtmlInDom(completeLegal.html)

    expect(completeDoc.querySelector('[data-legal-policy-card="privacy"]')).not.toBeNull()
    expect(completeDoc.querySelector('[data-legal-policy-card="terms"]')).not.toBeNull()
    expect(completeDoc.querySelector('[data-legal-policy-card="cookies"]')).not.toBeNull()
    expect(completeDoc.querySelector('[data-legal-policy-card="imprint"]')).not.toBeNull()
    expect(completeDoc.querySelector('[data-legal-policy-card="privacy"]')?.textContent).toContain('2026-12-10')
    expect(completeDoc.querySelector('[data-legal-policy-card="terms"]')?.textContent).toContain('2026-12-08')
    expect(completeDoc.querySelector('[data-legal-policy-card="imprint"] a')?.getAttribute('href')).toBe('/imprint')
    expect(completeDoc.querySelector('[data-legal-template-disclaimer="true"]')).not.toBeNull()

    // 当商户尚未填齐注册号时，/legal 不得渲染指向不存在 /imprint 的死入口
    const incompleteLegal = renderBuyerLegalHubPage({
      ...BASE_LEGAL_FIXTURE,
      imprintProfile: {
        legalEntityName: 'Shenzhen LumenPro Optoelectronics Co., Ltd.',
        registeredAddress: 'No. 88 Industrial Rd, Shenzhen',
        registrationNumber: '   ',
      },
    })
    const incompleteDoc = mountHtmlInDom(incompleteLegal.html)
    expect(incompleteDoc.querySelector('[data-legal-policy-card="privacy"]')).not.toBeNull()
    expect(incompleteDoc.querySelector('[data-legal-policy-card="terms"]')).not.toBeNull()
    expect(incompleteDoc.querySelector('[data-legal-policy-card="cookies"]')).not.toBeNull()
    expect(incompleteDoc.querySelector('[data-legal-policy-card="imprint"]')).toBeNull()
    expect(incompleteLegal.html).not.toContain('href="/imprint"')
  })
})

describe('BUYER-DSAR-IMPRINT · 三语对称（en / zh-CN / zh-TW + ar RTL）、零内部编号、响应式 >=44px、Tokens v2 与 auditBuyerTemplateHtml 零违规', () => {
  it('全部页面与状态在 en / zh-CN / zh-TW / ar 下 100% 通过 auditBuyerTemplateHtml，zh-TW 零简体残留、en 零中文残留、零硬编码十六进制色值且可见文案零内部编号', () => {
    const buildPageVariants = (locale: 'en' | 'zh-CN' | 'zh-TW' | 'ar') => {
      const isTw = locale === 'zh-TW'
      const isEn = locale === 'en'
      const localizedBrand = isTw ? '明光光電' : isEn ? 'LUMENPRO LIGHTING' : '明光光电'
      const localizedEntity = isTw ? '明光光電股份有限公司' : isEn ? 'Shenzhen LumenPro Optoelectronics Co., Ltd.' : '深圳明光光电有限公司'
      const localizedAddr = isTw
        ? '台灣台北市內湖區瑞光路 88 號'
        : isEn
          ? 'No. 88 Industrial Rd, Nanshan District, Shenzhen, China'
          : '广东省深圳市南山区工业路 88 号'
      const localizedJurisdiction = isTw ? '經濟部商業發展署' : isEn ? 'Commercial Registry Authority' : '深圳市市场监督管理局'
      const localizedRep = isTw ? '林偉' : isEn ? 'Lin Wei' : '林伟'

      const artifacts = [
        ...BUYER_DSAR_STATES.map((state) =>
          renderBuyerDsarPage({
            ...BASE_DSAR_FIXTURE,
            locale,
            brandName: localizedBrand,
            legalEntityName: localizedEntity,
            companyAddress: localizedAddr,
            controllerName: localizedEntity,
            state,
          }),
        ),
        renderBuyerDsarPage({
          ...BASE_DSAR_FIXTURE,
          locale,
          brandName: localizedBrand,
          legalEntityName: localizedEntity,
          companyAddress: localizedAddr,
          controllerName: localizedEntity,
          state: 'erase',
          dsarEndpointEnabled: true,
        }),
        renderBuyerLegalHubPage({
          ...BASE_LEGAL_FIXTURE,
          locale,
          brandName: localizedBrand,
          legalEntityName: localizedEntity,
          companyAddress: localizedAddr,
          imprintProfile: {
            legalEntityName: localizedEntity,
            registeredAddress: localizedAddr,
            registrationNumber: '91440300MA5DR8892X',
          },
        }),
        renderBuyerImprintPage({
          ...BASE_IMPRINT_FIXTURE,
          locale,
          brandName: localizedBrand,
          legalEntityName: localizedEntity,
          registeredAddress: localizedAddr,
          jurisdictionLabel: localizedJurisdiction,
          authorizedRepresentative: localizedRep,
        }),
      ]

      return artifacts
    }

    const enArtifacts = buildPageVariants('en')
    const cnArtifacts = buildPageVariants('zh-CN')
    const twArtifacts = buildPageVariants('zh-TW')
    const arArtifacts = buildPageVariants('ar')

    for (let i = 0; i < enArtifacts.length; i++) {
      const en = enArtifacts[i]
      const cn = cnArtifacts[i]
      const tw = twArtifacts[i]
      const ar = arArtifacts[i]
      expect(en).not.toBeNull()
      expect(cn).not.toBeNull()
      expect(tw).not.toBeNull()
      expect(ar).not.toBeNull()
      if (!en || !cn || !tw || !ar) continue

      expect(en.html).toContain('<html lang="en" dir="ltr"')
      expect(cn.html).toContain('<html lang="zh-CN" dir="ltr"')
      expect(tw.html).toContain('<html lang="zh-TW" dir="ltr"')
      expect(ar.html).toContain('<html lang="ar" dir="rtl"')

      for (const [tag, artifact] of [
        ['en', en],
        ['zh-CN', cn],
        ['zh-TW', tw],
        ['ar', ar],
      ] as const) {
        const audit = auditBuyerTemplateHtml(artifact.html)
        expect(audit.passed, `locale=${tag} idx=${i} failed audit: ${audit.violations.join('; ')}`).toBe(true)
        expect(audit.thirdPartyScriptCount).toBe(0)
        expect(audit.externalResourceCount).toBe(0)

        expect(artifact.html).toContain('--bt-container-max: 1280px')
        expect(artifact.html).toContain('--bt-target-min: 44px')
        expect(artifact.html).not.toContain('100vw')

        const scopedCssMatch = /\/\* buyer-dsar-imprint-css-start \*\/([\s\S]*?)\/\* buyer-dsar-imprint-css-end \*\//.exec(artifact.html)
        expect(scopedCssMatch, `locale=${tag} idx=${i} missing scoped CSS`).not.toBeNull()
        expect(scopedCssMatch?.[1] ?? '').not.toMatch(/#[0-9a-fA-F]{3,8}\b/)

        const visible = extractVisibleText(artifact.html)
        for (const token of FORBIDDEN_INTERNAL_SPEC_TOKENS) {
          expect(visible, `locale=${tag} idx=${i} leaked internal spec token: ${token}`).not.toContain(token)
        }
      }

      // en 可见文案零中文字符残留
      const visibleEn = extractVisibleText(en.html)
      expect(visibleEn).not.toMatch(/[\u4e00-\u9fff]/)

      // zh-TW 可见文案零简体字词残留
      const visibleTw = stripNonVisibleCopy(tw.html)
      for (const bad of SIMPLIFIED_RESIDUE_IN_ZHTW) {
        expect(visibleTw, `zh-TW idx=${i} has Simplified residue: ${bad}`).not.toContain(bad)
      }

      // H1 三语差异化验证
      const enH1 = mountHtmlInDom(en.html).querySelector('main h1')?.textContent
      const cnH1 = mountHtmlInDom(cn.html).querySelector('main h1')?.textContent
      const twH1 = mountHtmlInDom(tw.html).querySelector('main h1')?.textContent
      expect(enH1).toBeTruthy()
      expect(enH1).not.toBe(cnH1)
      expect(twH1).not.toBe(enH1)
      expect(twH1).not.toBe(cnH1)
    }
  })
})
