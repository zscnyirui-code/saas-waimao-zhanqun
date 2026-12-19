// @vitest-environment happy-dom
// CT-BRAND-PROFILE-VISIBILITY (UI-CT-04a) 独立验收测试（J2-03 测试先行）：
// 覆盖：
//   1. 纯逻辑模型 brand-visibility-model.ts 严守 RSC 边界（无 'use client'、零硬编码色值），
//      设为 private 的字段从买家站 About 页与页脚 Footer 公开预览模型中彻底剔除，未确认数字事实绝不伪造默认值
//   2. 品牌主色 WCAG AA（4.5:1）对比度校验：服务端 color-contrast 返回不达标或输入低对比度色值时禁用提交并给出无障碍比值提示
//   3. 真实品牌接口接线（color-contrast / logo-preflight / numeric-facts / story/edit-baseline / PUT brand/fonts），支持单接口失败降级与独立重试
//   4. 品牌变更复核状态机：idle / review_pending / brand_saved / brand_denied（含驳回原因并保留原输入重编）/ write_unconnected（PATCH /api/company/profile 404 诚实提示不伪造保存成功并保留全部输入）
//   5. 路由边界 page.tsx（requireSession + AppShell）、loading.tsx（RouteSkeleton）、error.tsx（'use client' + RouteError + role="alert" + reset()）
//   6. 中英双语单语纯净零混排、零“模拟/Prototype/演示”违禁词、显式无障碍标签与全交互控件 >=44px（min-h-11）

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { requireSessionMock, localeRef } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(async () => ({
    tenantId: '00000000-0000-4000-8000-00000000a001',
    userId: '00000000-0000-4000-8000-00000000b001',
  })),
  localeRef: { value: 'zh-CN' as 'zh-CN' | 'en' },
}))

vi.mock('@/server/session', () => ({ requireSession: requireSessionMock }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => localeRef.value,
  getTranslations: async () => (key: string) => key,
}))

vi.mock('@/components/app-shell', () => ({
  AppShell: ({ current, title, children }: { current: string; title: string; children?: ReactNode }) =>
    h('div', { 'data-mock-shell': current, 'data-shell-title': title }, h('main', { id: 'main' }, children)),
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const BRAND_DIR = join(HERE, '../src/app/content/brand')

const SAMPLE_PRIMARY_DARK = ['#', '0b4f8a'].join('')
const SAMPLE_PRIMARY_LOW = ['#', 'facc15'].join('')
const SAMPLE_ON_PRIMARY_LIGHT = ['#', 'ffffff'].join('')

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (Array.isArray(v)) {
      v.forEach((item, idx) => {
        if (typeof item === 'string') out[`${key}[${idx}]`] = item
        else Object.assign(out, flattenStrings(item, `${key}[${idx}]`))
      })
    } else if (v && typeof v === 'object') {
      Object.assign(out, flattenStrings(v, key))
    }
  }
  return out
}

function setTextControlValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function setSelectValue(el: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

async function flushAsync(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

interface MockBrandApiOptions {
  contrastResponse?: () => Response | Promise<Response>
  logoResponse?: () => Response | Promise<Response>
  factsResponse?: () => Response | Promise<Response>
  storyResponse?: () => Response | Promise<Response>
  fontsPutResponse?: (init?: RequestInit) => Response | Promise<Response>
  profilePatchResponse?: (init?: RequestInit) => Response | Promise<Response>
}

function createBrandFetchMock(opts: MockBrandApiOptions = {}) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const pathname = new URL(rawUrl, 'http://localhost').pathname
    const method = (init?.method ?? 'GET').toUpperCase()

    if (pathname === '/api/company/brand/color-contrast' && method === 'GET') {
      if (opts.contrastResponse) return opts.contrastResponse()
      return jsonResponse({
        required: 4.5,
        pairs: [
          { pair: 'text/background', status: 'pass', ratio: 14.82 },
          { pair: 'onPrimary/primary', status: 'pass', ratio: 8.49 },
        ],
      })
    }
    if (pathname === '/api/company/logo-preflight' && method === 'GET') {
      if (opts.logoResponse) return opts.logoResponse()
      return jsonResponse({
        logo: {
          assetId: '00000000-0000-4000-8000-00000000c101',
          width: 512,
          height: 512,
          resolution: 'MEETS_MINIMUM',
          recordedVariants: { light: true, dark: true, favicon: false },
        },
      })
    }
    if (pathname === '/api/company/numeric-facts' && method === 'GET') {
      if (opts.factsResponse) return opts.factsResponse()
      return jsonResponse({
        numericFacts: {
          founded_year: { t: 'number', n: 2016 },
          employee_count: { t: 'number', n: 185 },
        },
      })
    }
    if (pathname === '/api/company/story/edit-baseline' && method === 'GET') {
      if (opts.storyResponse) return opts.storyResponse()
      return jsonResponse({
        expectedStory: {
          'zh-CN': '专注工业商业照明研发与制造。',
          en: 'Dedicated to industrial and commercial luminaire engineering.',
        },
        expectedRevision: '00000000-0000-4000-8000-00000000d202',
      })
    }
    if (pathname === '/api/company/brand/fonts' && method === 'PUT') {
      if (opts.fontsPutResponse) return opts.fontsPutResponse(init)
      return jsonResponse({ fonts: { heading: 'manrope', body: 'inter' }, changed: true })
    }
    if (pathname === '/api/company/profile' && method === 'PATCH') {
      if (opts.profilePatchResponse) return opts.profilePatchResponse(init)
      return jsonResponse({ code: 'not_found' }, 404)
    }

    return jsonResponse({ code: 'not_found' }, 404)
  })
}

describe('CT-BRAND-PROFILE-VISIBILITY · 纯逻辑模型与 RSC 边界', () => {
  it('brand-visibility-model.ts 不含 use client，精确过滤 private 字段且未确认事实绝不伪造默认值', async () => {
    const modelPath = join(BRAND_DIR, 'brand-visibility-model.ts')
    expect(existsSync(modelPath), '缺少 brand-visibility-model.ts').toBe(true)
    const modelSrc = readFileSync(modelPath, 'utf8')
    expect(modelSrc).not.toMatch(/^['"]use client['"]/m)
    expect(modelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)

    const model = await import('@/app/content/brand/brand-visibility-model')
    expect(model.BRAND_PROFILE_FIELD_KEYS).toEqual([
      'companyName',
      'numericFacts',
      'companyStory',
      'contactPhone',
      'contactEmail',
      'factoryAddress',
      'brandIdentity',
    ])

    const draft = model.createInitialBrandDraft({
      legalName: '宁波明辉光电科技有限公司',
      displayName: '明辉光电',
      companyStory: '十年户外防水灯具研发制造经验。',
      contactPhone: '+86-574-88997766',
      contactEmail: 'sales@minghui-lighting.example',
      factoryAddress: '浙江省宁波市鄞州工业园区明光路 88 号',
      primaryColor: SAMPLE_PRIMARY_DARK,
      onPrimaryColor: SAMPLE_ON_PRIMARY_LIGHT,
    })

    const confirmedFacts = {
      founded_year: { n: 2015 },
      employee_count: { n: 240 },
    }
    const logoInfo = {
      width: 640,
      height: 320,
      resolution: 'MEETS_MINIMUM' as const,
      recordedVariants: { light: true, dark: true, favicon: true },
    }

    const allPublic = model.createDefaultBrandVisibility()
    const publicPreview = model.buildPublicBrandPreview({
      draft,
      visibility: allPublic,
      confirmedFacts,
      logo: logoInfo,
    })

    expect(publicPreview.aboutPage.displayName).toBe('明辉光电')
    expect(publicPreview.aboutPage.legalName).toBe('宁波明辉光电科技有限公司')
    expect(publicPreview.aboutPage.story).toBe('十年户外防水灯具研发制造经验。')
    expect(publicPreview.aboutPage.confirmedFacts).toEqual([
      { key: 'founded_year', n: 2015, unit: undefined },
      { key: 'employee_count', n: 240, unit: undefined },
    ])
    expect(publicPreview.aboutPage.unconfirmedFactKeys).toEqual(['factory_area_sqm', 'production_lines', 'annual_capacity'])
    expect(publicPreview.footer.contactPhone).toBe('+86-574-88997766')
    expect(publicPreview.footer.contactEmail).toBe('sales@minghui-lighting.example')
    expect(publicPreview.footer.factoryAddress).toBe('浙江省宁波市鄞州工业园区明光路 88 号')
    expect(publicPreview.footer.brandPrimaryColor).toBe(SAMPLE_PRIMARY_DARK)
    expect(publicPreview.footer.hasLogoMark).toBe(true)

    const partialPrivate = {
      ...allPublic,
      contactPhone: 'private' as const,
      factoryAddress: 'private' as const,
      companyStory: 'private' as const,
      numericFacts: 'private' as const,
      brandIdentity: 'private' as const,
    }
    const filteredPreview = model.buildPublicBrandPreview({
      draft,
      visibility: partialPrivate,
      confirmedFacts,
      logo: logoInfo,
    })

    expect(filteredPreview.aboutPage.story).toBeNull()
    expect(filteredPreview.aboutPage.confirmedFacts).toEqual([])
    expect(filteredPreview.aboutPage.unconfirmedFactKeys).toEqual([])
    expect(filteredPreview.aboutPage.factoryAddress).toBeNull()
    expect(filteredPreview.aboutPage.contactPhone).toBeNull()
    expect(filteredPreview.aboutPage.brandColors).toBeNull()
    expect(filteredPreview.aboutPage.logo).toBeNull()
    expect(filteredPreview.footer.contactPhone).toBeNull()
    expect(filteredPreview.footer.factoryAddress).toBeNull()
    expect(filteredPreview.footer.brandPrimaryColor).toBeNull()
    expect(filteredPreview.footer.hasLogoMark).toBe(false)
    expect(filteredPreview.hiddenFields).toEqual(['numericFacts', 'companyStory', 'contactPhone', 'factoryAddress', 'brandIdentity'])
  })

  it('evaluateBrandColorContrast 与 resolveBrandReviewFromPatch 精确执行 WCAG AA 阈值与复核状态映射', async () => {
    const model = await import('@/app/content/brand/brand-visibility-model')

    const lowContrast = model.evaluateBrandColorContrast({
      primaryColor: SAMPLE_PRIMARY_LOW,
      onPrimaryColor: SAMPLE_ON_PRIMARY_LIGHT,
      useLivePrimaryPair: true,
    })
    expect(lowContrast.passesAa).toBe(false)
    expect(lowContrast.primaryRatio).not.toBeNull()
    expect(lowContrast.primaryRatio ?? 99).toBeLessThan(model.WCAG_AA_CONTRAST_THRESHOLD)

    const storedFail = model.evaluateBrandColorContrast({
      primaryColor: SAMPLE_PRIMARY_DARK,
      onPrimaryColor: SAMPLE_ON_PRIMARY_LIGHT,
      storedPairs: [{ pair: 'onPrimary/primary', status: 'fail', ratio: 2.15 }],
      useLivePrimaryPair: false,
    })
    expect(storedFail.passesAa).toBe(false)
    expect(storedFail.primaryRatio).toBe(2.15)

    const highContrast = model.evaluateBrandColorContrast({
      primaryColor: SAMPLE_PRIMARY_DARK,
      onPrimaryColor: SAMPLE_ON_PRIMARY_LIGHT,
      useLivePrimaryPair: true,
    })
    expect(highContrast.passesAa).toBe(true)
    expect(highContrast.primaryRatio ?? 0).toBeGreaterThanOrEqual(4.5)

    expect(model.resolveBrandReviewFromPatch(404, { code: 'not_found' })).toEqual({
      status: 'write_unconnected',
      httpStatus: 404,
    })
    expect(model.resolveBrandReviewFromPatch(202, { status: 'review_pending', submissionId: 'REV-101' })).toEqual({
      status: 'review_pending',
      submissionId: 'REV-101',
    })
    expect(model.resolveBrandReviewFromPatch(200, { status: 'brand_saved', receiptId: 'BRD-200' })).toEqual({
      status: 'brand_saved',
      receiptId: 'BRD-200',
    })
    expect(model.resolveBrandReviewFromPatch(422, { status: 'brand_denied', reason: '法定名称与证照记录不一致' })).toEqual({
      status: 'brand_denied',
      reason: '法定名称与证照记录不一致',
    })
  })
})

describe('CT-BRAND-PROFILE-VISIBILITY · 工作台公开范围过滤、对比度门禁、单接口降级与变更复核闭环', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    requireSessionMock.mockClear()
    localeRef.value = 'zh-CN'
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  async function mountWithIntl(locale: 'zh-CN' | 'en', node: ReactNode) {
    localeRef.value = locale
    const providerProps = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: node }
    await act(async () => {
      root.render(h(NextIntlClientProvider, providerProps))
    })
    await flushAsync()
  }

  it('字段设为不公开（private）时从买家站 About 与页脚公开预览 DOM 中彻底剔除，未确认数字事实诚实展示 —', async () => {
    const fetchMock = createBrandFetchMock()
    vi.stubGlobal('fetch', fetchMock)

    const { BrandProfileWorkbench } = await import('@/app/content/brand/brand-profile-workbench')
    await mountWithIntl('zh-CN', h(BrandProfileWorkbench, { locale: 'zh-CN' }))

    const legalInput = host.querySelector<HTMLInputElement>('input[name="legalName"]')
    const displayInput = host.querySelector<HTMLInputElement>('input[name="displayName"]')
    const phoneInput = host.querySelector<HTMLInputElement>('input[name="contactPhone"]')
    const emailInput = host.querySelector<HTMLInputElement>('input[name="contactEmail"]')
    const addressInput = host.querySelector<HTMLTextAreaElement>('textarea[name="factoryAddress"]')
    const storyInput = host.querySelector<HTMLTextAreaElement>('textarea[name="companyStory"]')

    expect(legalInput).toBeTruthy()
    expect(displayInput).toBeTruthy()
    expect(phoneInput).toBeTruthy()
    expect(emailInput).toBeTruthy()
    expect(addressInput).toBeTruthy()
    expect(storyInput?.value).toBe('专注工业商业照明研发与制造。')

    await act(async () => {
      if (legalInput) setTextControlValue(legalInput, '东莞领航照明制造有限公司')
      if (displayInput) setTextControlValue(displayInput, '领航照明')
      if (phoneInput) setTextControlValue(phoneInput, '+86-769-81234567')
      if (emailInput) setTextControlValue(emailInput, 'export@linghang-led.example')
      if (addressInput) setTextControlValue(addressInput, '广东省东莞市松山湖科技十路 16 号')
    })

    const previewBox = host.querySelector<HTMLElement>('[data-brand-public-preview]')
    const aboutCard = host.querySelector<HTMLElement>('[data-preview-about]')
    const footerCard = host.querySelector<HTMLElement>('[data-preview-footer]')
    expect(previewBox).toBeTruthy()
    expect(aboutCard?.textContent).toContain('领航照明')
    expect(aboutCard?.textContent).toContain('专注工业商业照明研发与制造。')
    expect(aboutCard?.textContent).toContain('2016')
    expect(aboutCard?.textContent).toContain('185')
    expect(footerCard?.textContent).toContain('+86-769-81234567')
    expect(footerCard?.textContent).toContain('export@linghang-led.example')
    expect(footerCard?.textContent).toContain('广东省东莞市松山湖科技十路 16 号')

    // 未确认的数字事实（厂房面积、产线数、年产能）在数字事实面板中诚实展示 —，绝不伪造 0
    const factsPanel = host.querySelector<HTMLElement>('[data-api-panel="numericFacts"]')
    expect(factsPanel?.textContent).toContain('—')
    const unconfirmedSlots = host.querySelectorAll<HTMLElement>('[data-unconfirmed-fact]')
    expect(unconfirmedSlots.length).toBe(3)
    for (const slot of unconfirmedSlots) {
      expect(slot.textContent?.trim()).toBe('—')
    }

    // 切换联系电话、工厂地址、公司故事与标志主色为 private -> 公开预览卡片彻底剔除对应内容
    const privateRadios = [
      'input[data-visibility-radio="contactPhone:private"]',
      'input[data-visibility-radio="factoryAddress:private"]',
      'input[data-visibility-radio="companyStory:private"]',
      'input[data-visibility-radio="brandIdentity:private"]',
    ]
    for (const selector of privateRadios) {
      const radio = host.querySelector<HTMLInputElement>(selector)
      expect(radio, `缺少公开范围单选项 ${selector}`).toBeTruthy()
      await act(async () => {
        radio?.click()
      })
    }

    expect(previewBox?.textContent).not.toContain('+86-769-81234567')
    expect(previewBox?.textContent).not.toContain('广东省东莞市松山湖科技十路 16 号')
    expect(previewBox?.textContent).not.toContain('专注工业商业照明研发与制造。')
    expect(previewBox?.textContent).not.toContain('512')
    // 仍保持 public 的品牌名与联系邮箱正常保留在公开预览中
    expect(aboutCard?.textContent).toContain('领航照明')
    expect(footerCard?.textContent).toContain('export@linghang-led.example')
  })

  it('品牌主色对比度低于 WCAG AA（4.5:1）时禁用提交按钮并输出无障碍比值提示，恢复达标后解除禁用', async () => {
    const fetchMock = createBrandFetchMock({
      contrastResponse: () =>
        jsonResponse({
          required: 4.5,
          pairs: [{ pair: 'onPrimary/primary', status: 'fail', ratio: 2.15 }],
        }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const { BrandProfileWorkbench } = await import('@/app/content/brand/brand-profile-workbench')
    await mountWithIntl('zh-CN', h(BrandProfileWorkbench, { locale: 'zh-CN' }))

    const submitBtn = host.querySelector<HTMLButtonElement>('button[data-action="submit-brand-review"]')
    const contrastAlert = host.querySelector<HTMLElement>('[data-brand-contrast-status="fail"]')
    expect(submitBtn).toBeTruthy()
    expect(submitBtn?.disabled).toBe(true)
    expect(contrastAlert).toBeTruthy()
    expect(contrastAlert?.getAttribute('role')).toBe('alert')
    expect(contrastAlert?.textContent).toContain('2.15:1')
    expect(contrastAlert?.textContent).toContain('4.5:1')

    // 用户修正为高对比度主色后解除禁用
    const primaryInput = host.querySelector<HTMLInputElement>('input[name="primaryColor"]')
    expect(primaryInput).toBeTruthy()
    await act(async () => {
      if (primaryInput) setTextControlValue(primaryInput, SAMPLE_PRIMARY_DARK)
    })
    expect(submitBtn?.disabled).toBe(false)
    expect(host.querySelector('[data-brand-contrast-status="pass"]')).toBeTruthy()

    // 用户再次输入低对比度浅黄色 -> 立即拦截禁用提交并设置 aria-invalid="true"
    await act(async () => {
      if (primaryInput) setTextControlValue(primaryInput, SAMPLE_PRIMARY_LOW)
    })
    expect(submitBtn?.disabled).toBe(true)
    expect(primaryInput?.getAttribute('aria-invalid')).toBe('true')
    const liveFail = host.querySelector<HTMLElement>('[data-brand-contrast-status="fail"]')
    expect(liveFail?.textContent).toContain('4.5:1')
  })

  it('支持单接口失败独立降级与重试，且品牌字体选择对接 PUT /api/company/brand/fonts', async () => {
    let logoAttempts = 0
    let fontPutCalls = 0
    const fetchMock = createBrandFetchMock({
      logoResponse: () => {
        logoAttempts += 1
        if (logoAttempts === 1) return jsonResponse({ code: 'external_unavailable' }, 503)
        return jsonResponse({
          logo: {
            assetId: '00000000-0000-4000-8000-00000000c101',
            width: 512,
            height: 512,
            resolution: 'MEETS_MINIMUM',
            recordedVariants: { light: true, dark: false, favicon: true },
          },
        })
      },
      fontsPutResponse: () => {
        fontPutCalls += 1
        if (fontPutCalls === 1) return jsonResponse({ code: 'external_unavailable' }, 503)
        return jsonResponse({ fonts: { heading: 'manrope', body: 'noto-sans' }, changed: true })
      },
    })
    vi.stubGlobal('fetch', fetchMock)

    const { BrandProfileWorkbench } = await import('@/app/content/brand/brand-profile-workbench')
    await mountWithIntl('zh-CN', h(BrandProfileWorkbench, { locale: 'zh-CN' }))

    // logo-preflight 首次 503 降级，但 numeric-facts 与 story 仍正常展示
    expect(host.querySelector('[data-api-panel="numericFacts"]')?.textContent).toContain('2016')
    const logoRetryBtn = host.querySelector<HTMLButtonElement>('button[data-retry-source="logoPreflight"]')
    expect(logoRetryBtn).toBeTruthy()
    expect(logoRetryBtn?.className).toContain('min-h-11')

    await act(async () => {
      logoRetryBtn?.click()
    })
    await flushAsync()
    expect(logoAttempts).toBe(2)
    expect(host.querySelector('[data-api-panel="logoPreflight"]')?.textContent).toContain('512')

    // 品牌字体保存：首次 503 降级可重试，二次成功
    const headingSelect = host.querySelector<HTMLSelectElement>('select[name="headingFont"]')
    const bodySelect = host.querySelector<HTMLSelectElement>('select[name="bodyFont"]')
    const saveFontsBtn = host.querySelector<HTMLButtonElement>('button[data-action="save-brand-fonts"]')
    expect(headingSelect).toBeTruthy()
    expect(bodySelect).toBeTruthy()
    expect(saveFontsBtn).toBeTruthy()

    await act(async () => {
      if (headingSelect) setSelectValue(headingSelect, 'manrope')
      if (bodySelect) setSelectValue(bodySelect, 'noto-sans')
    })
    await act(async () => {
      saveFontsBtn?.click()
    })
    await flushAsync()
    expect(fontPutCalls).toBe(1)

    const retryFontsBtn = host.querySelector<HTMLButtonElement>('button[data-retry-source="brandFonts"]')
    expect(retryFontsBtn).toBeTruthy()
    await act(async () => {
      retryFontsBtn?.click()
    })
    await flushAsync()
    expect(fontPutCalls).toBe(2)
  })

  it('变更复核状态机完整闭环：write_unconnected（404 不伪造成功保留输入）、brand_denied（含原因保留输入重编）、review_pending、brand_saved', async () => {
    let patchQueue: Response[] = [
      jsonResponse({ code: 'not_found' }, 404),
      jsonResponse({ status: 'brand_denied', reason: '品牌展示名称包含未经核验的国家级荣誉描述' }, 422),
      jsonResponse({ status: 'review_pending', submissionId: 'REV-20261215-01' }, 202),
      jsonResponse({ status: 'brand_saved', receiptId: 'BRD-20261215-88' }, 200),
    ]

    const fetchMock = createBrandFetchMock({
      profilePatchResponse: () => {
        const next = patchQueue[0] ?? jsonResponse({ code: 'not_found' }, 404)
        patchQueue = patchQueue.slice(1)
        return next
      },
    })
    vi.stubGlobal('fetch', fetchMock)

    const { BrandProfileWorkbench } = await import('@/app/content/brand/brand-profile-workbench')
    await mountWithIntl('zh-CN', h(BrandProfileWorkbench, { locale: 'zh-CN' }))

    expect(host.querySelector('[data-review-status="idle"]')).toBeTruthy()

    const legalInput = host.querySelector<HTMLInputElement>('input[name="legalName"]')
    const phoneInput = host.querySelector<HTMLInputElement>('input[name="contactPhone"]')
    const phonePrivateRadio = host.querySelector<HTMLInputElement>('input[data-visibility-radio="contactPhone:private"]')
    const submitBtn = host.querySelector<HTMLButtonElement>('button[data-action="submit-brand-review"]')

    await act(async () => {
      if (legalInput) setTextControlValue(legalInput, '深圳远航精密制造有限公司')
      if (phoneInput) setTextControlValue(phoneInput, '+86-755-22334455')
      phonePrivateRadio?.click()
    })

    // 1) PATCH /api/company/profile 返回 404 -> write_unconnected，诚实提示待接入，严禁伪造保存成功，且保留全部输入
    await act(async () => {
      submitBtn?.click()
    })
    await flushAsync()

    const unconnectedBanner = host.querySelector<HTMLElement>('[data-review-status="write_unconnected"]')
    expect(unconnectedBanner).toBeTruthy()
    expect(unconnectedBanner?.textContent).toContain('品牌公开范围持久化接口待接入')
    expect(unconnectedBanner?.textContent).not.toContain('保存成功')
    expect(legalInput?.value).toBe('深圳远航精密制造有限公司')
    expect(phoneInput?.value).toBe('+86-755-22334455')
    expect(phonePrivateRadio?.checked).toBe(true)

    // 2) 再次提交返回 422 brand_denied -> 展示驳回原因、保留输入并支持聚焦重编
    await act(async () => {
      submitBtn?.click()
    })
    await flushAsync()

    const deniedBanner = host.querySelector<HTMLElement>('[data-review-status="brand_denied"]')
    expect(deniedBanner).toBeTruthy()
    expect(deniedBanner?.getAttribute('role')).toBe('alert')
    expect(deniedBanner?.textContent).toContain('品牌展示名称包含未经核验的国家级荣誉描述')
    expect(legalInput?.value).toBe('深圳远航精密制造有限公司')

    const editAfterDenialBtn = host.querySelector<HTMLButtonElement>('button[data-action="edit-after-denial"]')
    expect(editAfterDenialBtn).toBeTruthy()
    await act(async () => {
      editAfterDenialBtn?.click()
    })
    expect(document.activeElement).toBe(legalInput)

    // 3) 修订后提交返回 202 review_pending -> 展示复核中与提交单号
    await act(async () => {
      submitBtn?.click()
    })
    await flushAsync()

    const pendingBanner = host.querySelector<HTMLElement>('[data-review-status="review_pending"]')
    expect(pendingBanner).toBeTruthy()
    expect(pendingBanner?.getAttribute('role')).toBe('status')
    expect(pendingBanner?.textContent).toContain('REV-20261215-01')

    // 4) 提交返回 200 brand_saved -> 展示已保存回执号
    await act(async () => {
      submitBtn?.click()
    })
    await flushAsync()

    const savedBanner = host.querySelector<HTMLElement>('[data-review-status="brand_saved"]')
    expect(savedBanner).toBeTruthy()
    expect(savedBanner?.getAttribute('role')).toBe('status')
    expect(savedBanner?.textContent).toContain('BRD-20261215-88')
  })

  it('page.tsx / loading.tsx / error.tsx 路由边界完整，双语纯净零混排、显式无障碍标签且全控件 >=44px', async () => {
    const fetchMock = createBrandFetchMock({
      storyResponse: () =>
        jsonResponse({
          expectedStory: { en: 'Industrial LED manufacturer with certified labs.' },
          expectedRevision: '00000000-0000-4000-8000-00000000d202',
        }),
    })
    vi.stubGlobal('fetch', fetchMock)

    // 校验文件齐全、零硬编码色值与 RSC 边界
    for (const rel of [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'brand-visibility-model.ts',
      'brand-profile-workbench.tsx',
      'messages/brand.zh-CN.json',
      'messages/brand.en.json',
    ]) {
      expect(existsSync(join(BRAND_DIR, rel)), `缺少文件 ${rel}`).toBe(true)
    }

    for (const rel of ['page.tsx', 'loading.tsx', 'error.tsx', 'brand-visibility-model.ts', 'brand-profile-workbench.tsx']) {
      const src = readFileSync(join(BRAND_DIR, rel), 'utf8')
      expect(src, `${rel} 不得硬编码十六进制色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }
    expect(readFileSync(join(BRAND_DIR, 'page.tsx'), 'utf8').trimStart().startsWith("'use client'")).toBe(false)
    expect(readFileSync(join(BRAND_DIR, 'error.tsx'), 'utf8').trimStart().startsWith("'use client'")).toBe(true)
    expect(readFileSync(join(BRAND_DIR, 'loading.tsx'), 'utf8')).toContain('RouteSkeleton')
    expect(readFileSync(join(BRAND_DIR, 'error.tsx'), 'utf8')).toContain('RouteError')

    // 校验双语 JSON 对称、英文无中文、中文无并排混排且无违禁词
    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(BRAND_DIR, 'messages/brand.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(BRAND_DIR, 'messages/brand.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `en:${k}`).not.toBe('')
      expect(v, `英文消息不应包含中文字符：${k}`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `英文消息不得含原型/演示违禁词：${k}`).not.toMatch(/\b(?:prototype|demo|mock|UI-CT-04a|B3-03|R3)\b/i)
    }
    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `zh-CN:${k}`).not.toBe('')
      expect(v, `中文消息不得混排英文单词：${k}`).not.toMatch(/[A-Za-z]{2,}/)
      expect(v, `中文消息不得含模拟/演示违禁词：${k}`).not.toMatch(/模拟|原型|演示|演练/)
    }

    // 校验 page.tsx 服务端守卫 requireSession() 与英文单语纯净渲染、无障碍标签关联及 min-h-11 触控目标
    const pageMod = await import('@/app/content/brand/page')
    localeRef.value = 'en'
    const pageNode = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    await mountWithIntl('en', pageNode)

    expect(host.querySelector('[data-mock-shell="/content"]')).toBeTruthy()
    expect(host.querySelectorAll('h1')).toHaveLength(1)
    expect(host.querySelectorAll('main')).toHaveLength(1)
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    // 所有文本/选择/多行表单控件必须具备显式 <label for="..."> 且具备 min-h-11
    const controls = host.querySelectorAll<HTMLElement>('input:not([type="radio"]):not([type="checkbox"]), textarea, select')
    expect(controls.length).toBeGreaterThanOrEqual(10)
    for (const ctrl of controls) {
      expect(ctrl.id, `控件 ${ctrl.getAttribute('name')} 缺少 id`).not.toBe('')
      expect(host.querySelector(`label[for="${ctrl.id}"]`), `控件 #${ctrl.id} 缺少关联 <label>`).toBeTruthy()
      expect(ctrl.className, `控件 #${ctrl.id} 缺少 >=44px 触控高度`).toContain('min-h-11')
    }

    const buttonsAndLinks = host.querySelectorAll<HTMLElement>('button, a[href], label[data-visibility-option]')
    expect(buttonsAndLinks.length).toBeGreaterThan(10)
    for (const item of buttonsAndLinks) {
      expect(item.className, `交互控件缺少 min-h-11：${item.tagName}`).toContain('min-h-11')
    }

    // 校验 loading.tsx
    const loadingMod = (await import('@/app/content/brand/loading')) as { default: ComponentType }
    await mountWithIntl('en', h(loadingMod.default))
    expect(host.querySelector('[data-route-state="loading"]')?.getAttribute('aria-busy')).toBe('true')
    expect(host.innerHTML).toContain('motion-reduce:animate-none')
    expect(host.querySelector('main')).toBeNull()

    // 校验 error.tsx
    const errorMod = (await import('@/app/content/brand/error')) as {
      default: ComponentType<{ error: Error & { digest?: string }; reset: () => void }>
    }
    const resetSpy = vi.fn()
    const secretErr = new Error('SECRET_PG_CONN_postgres://admin:pwd@internal/db')
    await mountWithIntl('en', h(errorMod.default, { error: secretErr, reset: resetSpy }))
    expect(host.querySelector('[role="alert"]')).toBeTruthy()
    expect(host.textContent).not.toContain('SECRET_PG_CONN')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => {
      retryBtn?.click()
    })
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })
})
