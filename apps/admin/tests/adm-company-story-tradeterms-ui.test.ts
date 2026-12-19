// @vitest-environment happy-dom
// ADM-COMPANY-STORY-TRADETERMS-UI (UI-DK-19 / P1) 独立验收测试（J2-03 先红后锁再绿）：
// 覆盖：
//   1. 纯领域模型 company-story-tradeterms-model.ts 严守 RSC 边界（无 'use client'、零硬编码色值），
//      品牌故事脏态检测、三键严格确认载荷、409 冲突合并基线与贸易条款/收款方式校验
//   2. 6 条核心接口真实接线：GET story/edit-baseline、POST story/confirm、GET trade-terms、
//      PUT trade-terms/payment-methods、GET numeric-facts、GET pending-sync-pages（含 ?after= 游标翻页）
//   3. 品牌故事乐观基线编辑、确认保存闭环及 409 基线冲突“合并我的修改到最新基线 / 重新载入最新基线”双路径恢复
//   4. 贸易条款（Incoterms 2020、起订量 MOQ、交期天数）与收款方式（预设 + 自定义增删）交互校验、保存与 409 冲突重读
//   5. 单接口 503 独立降级重试 + 路由级 loading.tsx / error.tsx 边界 + 未登录守卫拦截
//   6. 中英双语（zh-CN / en）100% 键对齐、英文零中文残留、Tokens v2 零硬编码色值、全交互控件 min-h-11（>=44px）及零内部 UUID 泄露

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { requireSessionMock, localeRef } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(async () => ({
    tenantId: '00000000-0000-4000-8000-00000000a901',
    userId: '00000000-0000-4000-8000-00000000b902',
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
const COMPANY_DIR = resolve(HERE, '../src/app/content/company')

const REV_V1 = '11111111-2222-4333-8444-555555555501'
const REV_V2 = '11111111-2222-4333-8444-555555555502'
const REV_V3 = '11111111-2222-4333-8444-555555555503'
const INCOTERMS_REV_1 = 'a1b2c3d4'.repeat(8)
const INCOTERMS_REV_2 = 'e5f60718'.repeat(8)
const PAGE_ID_1 = '50000000-0000-4000-8000-000000000101'
const PAGE_ID_2 = '50000000-0000-4000-8000-000000000102'
const SITE_ID_1 = '66000000-0000-4000-8000-000000000201'
const CURSOR_1 = '50000000-0000-4000-8000-000000000150'

interface CompanyModelModule {
  isStoryDraftDirty(expectedStory: Record<string, string>, draftStory: Record<string, string>): boolean
  validateAndBuildStoryConfirmPayload(input: { expectedStory: Record<string, string>; draftStory: Record<string, string>; expectedRevision: string }):
    | {
        readonly ok: true
        readonly payload: {
          readonly expectedStory: Record<string, string>
          readonly story: Record<string, string>
          readonly expectedRevision: string
        }
      }
    | { readonly ok: false; readonly errorCode: string }
  mergeStoryDraftOntoLatestBaseline(input: {
    previousExpectedStory: Record<string, string>
    currentDraftStory: Record<string, string>
    latestExpectedStory: Record<string, string>
    latestRevision: string
  }): {
    readonly expectedStory: Record<string, string>
    readonly expectedRevision: string
    readonly draftStory: Record<string, string>
    readonly conflictingLocales: readonly string[]
  }
  validateTradeTermsForm(input: {
    incoterms: readonly string[]
    moqText: string
    moqUnit: string
    leadTimeDaysText: string
    paymentMethods: readonly string[]
  }): {
    readonly valid: boolean
    readonly errors: Partial<Record<'incoterms' | 'moq' | 'moqUnit' | 'leadTimeDays' | 'paymentMethods', string>>
  }
  buildPaymentMethodsPutPayload(input: { expectedPaymentMethods: readonly string[] | null; paymentMethods: readonly string[] | null }): {
    readonly expectedPaymentMethods: string[] | null
    readonly paymentMethods: string[] | null
  }
}

async function loadCompanyModule<T>(relFile: string): Promise<T> {
  const abs = resolve(COMPANY_DIR, relFile)
  if (!existsSync(abs)) {
    throw new Error(`Missing required module: apps/admin/src/app/content/company/${relFile}`)
  }
  return (await import(/* @vite-ignore */ abs)) as T
}

function collectFiles(dir: string): string[] {
  const results: string[] = []
  if (!existsSync(dir)) return results
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) results.push(...collectFiles(abs))
    else if (entry.isFile()) results.push(abs)
  }
  return results
}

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

async function flushAsync(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
  })
}

interface MockCompanyApiOptions {
  storyBaselineResponse?: () => Response | Promise<Response>
  storyConfirmResponse?: (body: unknown, init?: RequestInit) => Response | Promise<Response>
  tradeTermsResponse?: () => Response | Promise<Response>
  paymentMethodsPutResponse?: (body: unknown, init?: RequestInit) => Response | Promise<Response>
  incotermsGetResponse?: () => Response | Promise<Response>
  incotermsPutResponse?: (body: unknown, init?: RequestInit) => Response | Promise<Response>
  numericFactsResponse?: () => Response | Promise<Response>
  companyFactsResponse?: () => Response | Promise<Response>
  pendingSyncResponse?: (after: string | null) => Response | Promise<Response>
}

function createCompanyFetchMock(opts: MockCompanyApiOptions = {}) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const parsedUrl = new URL(rawUrl, 'http://localhost')
    const pathname = parsedUrl.pathname
    const method = (init?.method ?? 'GET').toUpperCase()

    if (pathname === '/api/company/story/edit-baseline' && method === 'GET') {
      if (opts.storyBaselineResponse) return opts.storyBaselineResponse()
      return jsonResponse({
        expectedStory: {
          'zh-CN': '深耕商用照明二十年，具备自主模具与光学实验室。',
          en: 'Twenty years in commercial lighting with in-house tooling and photometry labs.',
        },
        expectedRevision: REV_V1,
      })
    }

    if (pathname === '/api/company/story/confirm' && method === 'POST') {
      const parsedBody: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null
      if (opts.storyConfirmResponse) return opts.storyConfirmResponse(parsedBody, init)
      return jsonResponse({ changed: true, revision: REV_V2 })
    }

    if (pathname === '/api/company/trade-terms' && method === 'GET') {
      if (opts.tradeTermsResponse) return opts.tradeTermsResponse()
      return jsonResponse({
        tradeTerms: {
          incoterms: ['FOB', 'CIF'],
          ports: ['Ningbo', 'Shanghai'],
          payment_methods: ['T/T', 'L/C'],
          sample_policy: 'Standard samples ship within 5 working days.',
          warranty: '5-year structural and driver warranty.',
          after_sales: 'Replacement parts dispatched within 72 hours.',
        },
      })
    }

    if (pathname === '/api/company/trade-terms/payment-methods' && method === 'PUT') {
      const parsedBody: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null
      if (opts.paymentMethodsPutResponse) return opts.paymentMethodsPutResponse(parsedBody, init)
      const methods = (parsedBody as { paymentMethods?: string[] | null } | null)?.paymentMethods ?? null
      return jsonResponse({ paymentMethods: methods, changed: true })
    }

    if (pathname === '/api/merchant/company/trade-terms/incoterms' && method === 'GET') {
      if (opts.incotermsGetResponse) return opts.incotermsGetResponse()
      return jsonResponse({ incoterms: ['FOB', 'CIF'], revision: INCOTERMS_REV_1 })
    }

    if (pathname === '/api/merchant/company/trade-terms/incoterms' && method === 'PUT') {
      const parsedBody: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null
      if (opts.incotermsPutResponse) return opts.incotermsPutResponse(parsedBody, init)
      const list = (parsedBody as { incoterms?: string[] } | null)?.incoterms ?? []
      return jsonResponse({ incoterms: list, revision: INCOTERMS_REV_2 })
    }

    if (pathname === '/api/company/numeric-facts' && method === 'GET') {
      if (opts.numericFactsResponse) return opts.numericFactsResponse()
      return jsonResponse({
        numericFacts: {
          founded_year: { t: 'number', n: 2008 },
          factory_area_sqm: { t: 'number', n: 18500, unit: 'sqm' },
          annual_capacity: { t: 'number', n: 1200000, unit: 'pcs' },
        },
      })
    }

    if (pathname === '/api/merchant/facts' && method === 'GET') {
      if (opts.companyFactsResponse) return opts.companyFactsResponse()
      return jsonResponse({
        utcToday: '2026-12-15',
        counts: { pending: 0, confirmed: 2, expired: 0, rejected: 0 },
        items: [
          {
            id: '70000000-0000-4000-8000-000000000301',
            subjectType: 'COMPANY',
            subjectId: null,
            subjectLabel: null,
            attributeKey: 'certification_iso9001',
            valueDisplay: 'ISO 9001:2015',
            riskLevel: 'HIGH',
            status: 'CONFIRMED',
            effectiveStatus: 'confirmed',
            effectiveExpired: false,
            validUntil: '2028-06-30',
            updatedAtIso: '2026-12-01T00:00:00.000Z',
          },
          {
            id: '70000000-0000-4000-8000-000000000302',
            subjectType: 'COMPANY',
            subjectId: null,
            subjectLabel: null,
            attributeKey: 'certification_ce_rohs',
            valueDisplay: 'CE & RoHS',
            riskLevel: 'HIGH',
            status: 'CONFIRMED',
            effectiveStatus: 'confirmed',
            effectiveExpired: false,
            validUntil: null,
            updatedAtIso: '2026-12-02T00:00:00.000Z',
          },
        ],
      })
    }

    if (pathname === '/api/company/pending-sync-pages' && method === 'GET') {
      const after = parsedUrl.searchParams.get('after')
      if (opts.pendingSyncResponse) return opts.pendingSyncResponse(after)
      return jsonResponse({
        pages: [{ pageId: PAGE_ID_1, siteId: SITE_ID_1, route: '/about', draftVersion: 4 }],
        nextCursor: null,
      })
    }

    return jsonResponse({ code: 'not_found', detail: 'private-server-detail' }, 404)
  })
}

describe('ADM-COMPANY-STORY-TRADETERMS-UI · 纯逻辑模型与 RSC 边界', () => {
  it('company-story-tradeterms-model.ts 不含 use client 与硬编码色值，精确校验故事基线三键载荷、409 合并基线与贸易条款契约', async () => {
    const modelPath = join(COMPANY_DIR, 'company-story-tradeterms-model.ts')
    expect(existsSync(modelPath), '缺少 company-story-tradeterms-model.ts').toBe(true)
    const modelSrc = readFileSync(modelPath, 'utf8')
    expect(modelSrc).not.toMatch(/^['"]use client['"]/m)
    expect(modelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)

    const model = await loadCompanyModule<CompanyModelModule>('company-story-tradeterms-model.ts')

    const baselineStory = { 'zh-CN': '原中文故事', en: 'Original English story' }
    expect(model.isStoryDraftDirty(baselineStory, { 'zh-CN': '原中文故事', en: 'Original English story' })).toBe(false)
    expect(model.isStoryDraftDirty(baselineStory, { 'zh-CN': '修订后中文故事', en: 'Original English story' })).toBe(true)

    const validConfirm = model.validateAndBuildStoryConfirmPayload({
      expectedStory: baselineStory,
      draftStory: { 'zh-CN': '修订后中文故事', en: 'Original English story' },
      expectedRevision: REV_V1,
    })
    expect(validConfirm.ok).toBe(true)
    if (validConfirm.ok) {
      expect(Object.keys(validConfirm.payload).sort()).toEqual(['expectedRevision', 'expectedStory', 'story'])
      expect(validConfirm.payload.story).toEqual({
        'zh-CN': '修订后中文故事',
        en: 'Original English story',
      })
    }

    const droppedLocale = model.validateAndBuildStoryConfirmPayload({
      expectedStory: baselineStory,
      draftStory: { 'zh-CN': '修订后中文故事', en: '   ' },
      expectedRevision: REV_V1,
    })
    expect(droppedLocale.ok).toBe(false)

    const merged = model.mergeStoryDraftOntoLatestBaseline({
      previousExpectedStory: { 'zh-CN': '旧中文', en: 'Old EN' },
      currentDraftStory: { 'zh-CN': '我改的中文', en: 'Old EN' },
      latestExpectedStory: { 'zh-CN': '旧中文', en: 'Server Updated EN', 'zh-TW': '伺服器繁體' },
      latestRevision: REV_V2,
    })
    expect(merged.expectedRevision).toBe(REV_V2)
    expect(merged.draftStory).toEqual({
      'zh-CN': '我改的中文',
      en: 'Server Updated EN',
      'zh-TW': '伺服器繁體',
    })
    expect(merged.conflictingLocales).toEqual([])

    const badTrade = model.validateTradeTermsForm({
      incoterms: [],
      moqText: '0',
      moqUnit: 'pcs',
      leadTimeDaysText: '500',
      paymentMethods: [],
    })
    expect(badTrade.valid).toBe(false)
    expect(badTrade.errors.incoterms).toBeDefined()
    expect(badTrade.errors.moq).toBeDefined()
    expect(badTrade.errors.leadTimeDays).toBeDefined()
    expect(badTrade.errors.paymentMethods).toBeDefined()

    const goodTrade = model.validateTradeTermsForm({
      incoterms: ['FOB', 'DDP'],
      moqText: '200',
      moqUnit: 'pcs',
      leadTimeDaysText: '25',
      paymentMethods: ['T/T', 'L/C'],
    })
    expect(goodTrade.valid).toBe(true)

    const pmPayload = model.buildPaymentMethodsPutPayload({
      expectedPaymentMethods: ['T/T'],
      paymentMethods: ['T/T', 'L/C'],
    })
    expect(Object.keys(pmPayload)).toEqual(['expectedPaymentMethods', 'paymentMethods'])
  })
})

describe('ADM-COMPANY-STORY-TRADETERMS-UI · /content/company 工作台真实接口与交互闭环', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    localeRef.value = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: '00000000-0000-4000-8000-00000000a901',
      userId: '00000000-0000-4000-8000-00000000b902',
    })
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

  async function renderWithIntl(locale: 'zh-CN' | 'en', node: ReactNode): Promise<void> {
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' }, node))
    })
    await flushAsync()
  }

  async function mountPage(locale: 'zh-CN' | 'en' = 'zh-CN'): Promise<void> {
    localeRef.value = locale
    const mod = await loadCompanyModule<{ default: () => Promise<ReactElement> }>('page.tsx')
    const tree = await mod.default()
    await renderWithIntl(locale, tree)
  }

  it('未登录会话在服务端被 requireSession 拦截，不发起任何客户端请求', async () => {
    const fetchMock = createCompanyFetchMock()
    vi.stubGlobal('fetch', fetchMock)
    requireSessionMock.mockRejectedValueOnce(new Error('NEXT_REDIRECT;/login;'))

    const mod = await loadCompanyModule<{ default: () => Promise<ReactElement> }>('page.tsx')
    await expect(mod.default()).rejects.toThrow('NEXT_REDIRECT;/login;')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('挂载并发拉取基线故事、贸易条款、数字事实/资质与待同步页面（含 ?after= 游标翻页），且零内部 UUID 泄露', async () => {
    const fetchMock = createCompanyFetchMock({
      pendingSyncResponse: (after) => {
        if (!after) {
          return jsonResponse({
            pages: [{ pageId: PAGE_ID_1, siteId: SITE_ID_1, route: '/about', draftVersion: 4 }],
            nextCursor: CURSOR_1,
          })
        }
        expect(after).toBe(CURSOR_1)
        return jsonResponse({
          pages: [{ pageId: PAGE_ID_2, siteId: SITE_ID_1, route: '/products/industrial-highbay', draftVersion: 9 }],
          nextCursor: null,
        })
      },
    })
    vi.stubGlobal('fetch', fetchMock)

    await mountPage('zh-CN')

    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-mock-shell="/content"]')).not.toBeNull()
    expect(host.querySelector('[data-company-story-tradeterms-workbench]')).not.toBeNull()

    const calledPaths = fetchMock.mock.calls.map(([input, init]) => {
      const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url, 'http://localhost')
      expect(init?.cache).toBe('no-store')
      return u.pathname
    })
    expect(calledPaths).toContain('/api/company/story/edit-baseline')
    expect(calledPaths).toContain('/api/company/trade-terms')
    expect(calledPaths).toContain('/api/company/numeric-facts')
    expect(calledPaths).toContain('/api/company/pending-sync-pages')

    const storyTextarea = host.querySelector<HTMLTextAreaElement>('textarea[name="companyStory"]')
    expect(storyTextarea?.value).toContain('深耕商用照明二十年')
    expect(host.querySelector('[data-story-dirty="false"]')).not.toBeNull()

    expect(host.querySelector('[data-confirmed-fact="founded_year"]')?.textContent).toBe('2008')
    expect(host.querySelector('[data-confirmed-fact="factory_area_sqm"]')?.textContent).toContain('18,500')
    expect(host.querySelector('[data-confirmed-fact="annual_capacity"]')?.textContent).toContain('1,200,000')
    expect(host.querySelector('[data-unconfirmed-fact="employee_count"]')?.textContent?.trim()).toBe('—')
    expect(host.querySelector('[data-company-certifications]')?.textContent).toContain('ISO 9001:2015')
    expect(host.querySelector('[data-company-certifications]')?.textContent).toContain('CE & RoHS')

    expect(host.querySelector('[data-pending-sync-route="/about"]')?.textContent).toContain('/about')
    expect(host.querySelector('[data-pending-sync-route="/about"]')?.textContent).toContain('4')
    const moreBtn = host.querySelector<HTMLButtonElement>('button[data-action="pending-sync-more"]')
    expect(moreBtn).not.toBeNull()
    await act(async () => {
      moreBtn?.click()
    })
    await flushAsync()
    expect(host.querySelector('[data-pending-sync-route="/products/industrial-highbay"]')?.textContent).toContain('9')
    expect(host.querySelector('button[data-action="pending-sync-more"]')).toBeNull()

    const text = host.textContent ?? ''
    for (const secretId of [
      REV_V1,
      INCOTERMS_REV_1,
      PAGE_ID_1,
      PAGE_ID_2,
      SITE_ID_1,
      CURSOR_1,
      '00000000-0000-4000-8000-00000000a901',
      '00000000-0000-4000-8000-00000000b902',
      '70000000-0000-4000-8000-000000000301',
    ]) {
      expect(text).not.toContain(secretId)
    }
  })

  it('品牌故事支持乐观基线脏态追踪、重置、POST story/confirm 确认保存及 409 冲突合并/重载双路径恢复', async () => {
    let baselinePhase: 'v1' | 'v2' | 'v3' = 'v1'
    const confirmCalls: Array<{ expectedStory: Record<string, string>; story: Record<string, string>; expectedRevision: string }> = []
    let nextConfirmResult: 'conflict' | 'ok_v3' = 'conflict'

    const fetchMock = createCompanyFetchMock({
      storyBaselineResponse: () => {
        if (baselinePhase === 'v1') {
          return jsonResponse({
            expectedStory: { 'zh-CN': '初代中文简介', en: 'Initial English bio' },
            expectedRevision: REV_V1,
          })
        }
        if (baselinePhase === 'v2') {
          return jsonResponse({
            expectedStory: { 'zh-CN': '初代中文简介', en: 'Teammate updated English bio v2' },
            expectedRevision: REV_V2,
          })
        }
        return jsonResponse({
          expectedStory: { 'zh-CN': '服务端第三版中文简介', en: 'Server v3 English bio' },
          expectedRevision: REV_V3,
        })
      },
      storyConfirmResponse: (body) => {
        confirmCalls.push(body as { expectedStory: Record<string, string>; story: Record<string, string>; expectedRevision: string })
        if (nextConfirmResult === 'conflict') {
          return jsonResponse({ code: 'conflict' }, 409)
        }
        return jsonResponse({ changed: true, revision: REV_V3 })
      },
    })
    vi.stubGlobal('fetch', fetchMock)

    await mountPage('zh-CN')

    const textarea = host.querySelector<HTMLTextAreaElement>('textarea[name="companyStory"]')
    expect(textarea).not.toBeNull()
    if (!textarea) return

    await act(async () => {
      setTextControlValue(textarea, '临时草稿')
    })
    expect(host.querySelector('[data-story-dirty="true"]')).not.toBeNull()

    const resetBtn = host.querySelector<HTMLButtonElement>('button[data-action="story-reset"]')
    await act(async () => {
      resetBtn?.click()
    })
    expect(textarea.value).toBe('初代中文简介')
    expect(host.querySelector('[data-story-dirty="false"]')).not.toBeNull()

    await act(async () => {
      setTextControlValue(textarea, '我审定后的新版中文品牌故事')
    })
    const confirmBtn = host.querySelector<HTMLButtonElement>('button[data-action="story-confirm"]')
    await act(async () => {
      confirmBtn?.click()
    })
    await flushAsync()

    expect(confirmCalls).toHaveLength(1)
    expect(confirmCalls[0]).toEqual({
      expectedStory: { 'zh-CN': '初代中文简介', en: 'Initial English bio' },
      story: { 'zh-CN': '我审定后的新版中文品牌故事', en: 'Initial English bio' },
      expectedRevision: REV_V1,
    })

    const conflictAlert = host.querySelector('[data-story-status="conflict"]')
    expect(conflictAlert).not.toBeNull()
    expect(conflictAlert?.getAttribute('role')).toBe('alert')
    expect(textarea.value).toBe('我审定后的新版中文品牌故事')

    baselinePhase = 'v2'
    nextConfirmResult = 'ok_v3'
    const mergeBtn = host.querySelector<HTMLButtonElement>('button[data-action="story-conflict-merge"]')
    expect(mergeBtn).not.toBeNull()
    await act(async () => {
      mergeBtn?.click()
    })
    await flushAsync()

    expect(textarea.value).toBe('我审定后的新版中文品牌故事')
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="story-confirm"]')?.click()
    })
    await flushAsync()

    expect(confirmCalls).toHaveLength(2)
    expect(confirmCalls[1]).toEqual({
      expectedStory: { 'zh-CN': '初代中文简介', en: 'Teammate updated English bio v2' },
      story: { 'zh-CN': '我审定后的新版中文品牌故事', en: 'Teammate updated English bio v2' },
      expectedRevision: REV_V2,
    })
    expect(host.querySelector('[data-story-status="confirmed"]')).not.toBeNull()
    expect(host.querySelector('[data-story-dirty="false"]')).not.toBeNull()

    nextConfirmResult = 'conflict'
    baselinePhase = 'v3'
    await act(async () => {
      setTextControlValue(textarea, '准备放弃的本地草稿')
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="story-confirm"]')?.click()
    })
    await flushAsync()
    expect(host.querySelector('[data-story-status="conflict"]')).not.toBeNull()

    const reloadBtn = host.querySelector<HTMLButtonElement>('button[data-action="story-conflict-reload"]')
    expect(reloadBtn).not.toBeNull()
    await act(async () => {
      reloadBtn?.click()
    })
    await flushAsync()

    expect(textarea.value).toBe('服务端第三版中文简介')
    expect(host.querySelector('[data-story-status="conflict"]')).toBeNull()
    expect(host.querySelector('[data-story-dirty="false"]')).not.toBeNull()
  })

  it('贸易条款与收款方式支持字段校验拦截、自定义收款方式增删、PUT payment-methods 保存及 409 冲突重读', async () => {
    const paymentPutPayloads: unknown[] = []
    const incotermsPutPayloads: unknown[] = []
    let putShouldConflict = false

    const fetchMock = createCompanyFetchMock({
      paymentMethodsPutResponse: (body) => {
        paymentPutPayloads.push(body)
        if (putShouldConflict) return jsonResponse({ code: 'conflict' }, 409)
        const pm = (body as { paymentMethods: string[] | null }).paymentMethods
        return jsonResponse({ paymentMethods: pm, changed: true })
      },
      incotermsPutResponse: (body) => {
        incotermsPutPayloads.push(body)
        const list = (body as { incoterms: string[] }).incoterms
        return jsonResponse({ incoterms: list, revision: INCOTERMS_REV_2 })
      },
    })
    vi.stubGlobal('fetch', fetchMock)

    await mountPage('en')

    const fobCheckbox = host.querySelector<HTMLInputElement>('input[data-incoterm-checkbox="FOB"]')
    const cifCheckbox = host.querySelector<HTMLInputElement>('input[data-incoterm-checkbox="CIF"]')
    expect(fobCheckbox?.checked).toBe(true)
    expect(cifCheckbox?.checked).toBe(true)

    await act(async () => {
      fobCheckbox?.click()
      cifCheckbox?.click()
    })

    const moqInput = host.querySelector<HTMLInputElement>('input[name="moq"]')
    const leadInput = host.querySelector<HTMLInputElement>('input[name="leadTimeDays"]')
    expect(moqInput).not.toBeNull()
    expect(leadInput).not.toBeNull()
    if (!moqInput || !leadInput) return

    await act(async () => {
      setTextControlValue(moqInput, '0')
      setTextControlValue(leadInput, '999')
    })

    const saveBtn = host.querySelector<HTMLButtonElement>('button[data-action="save-trade-terms"]')
    await act(async () => {
      saveBtn?.click()
    })
    await flushAsync()

    expect(paymentPutPayloads).toHaveLength(0)
    expect(host.querySelector('[data-field-error="incoterms"]')).not.toBeNull()
    expect(host.querySelector('[data-field-error="moq"]')).not.toBeNull()
    expect(host.querySelector('[data-field-error="leadTimeDays"]')).not.toBeNull()
    expect(moqInput.getAttribute('aria-invalid')).toBe('true')
    expect(leadInput.getAttribute('aria-invalid')).toBe('true')

    await act(async () => {
      host.querySelector<HTMLInputElement>('input[data-incoterm-checkbox="EXW"]')?.click()
      host.querySelector<HTMLInputElement>('input[data-incoterm-checkbox="DDP"]')?.click()
      setTextControlValue(moqInput, '500')
      setTextControlValue(leadInput, '20')
    })

    const customInput = host.querySelector<HTMLInputElement>('input[name="customPaymentMethod"]')
    const addMethodBtn = host.querySelector<HTMLButtonElement>('button[data-action="add-payment-method"]')
    expect(customInput).not.toBeNull()
    if (!customInput) return

    await act(async () => {
      setTextControlValue(customInput, 'Bank Avalized Draft')
    })
    await act(async () => {
      addMethodBtn?.click()
    })

    expect(host.querySelector('button[data-remove-payment="Bank Avalized Draft"]')).not.toBeNull()

    await act(async () => {
      saveBtn?.click()
    })
    await flushAsync()

    expect(paymentPutPayloads).toHaveLength(1)
    expect(paymentPutPayloads[0]).toEqual({
      expectedPaymentMethods: ['T/T', 'L/C'],
      paymentMethods: ['T/T', 'L/C', 'Bank Avalized Draft'],
    })
    expect(incotermsPutPayloads).toHaveLength(1)
    expect(incotermsPutPayloads[0]).toEqual({
      expectedRevision: INCOTERMS_REV_1,
      incoterms: ['EXW', 'DDP'],
    })
    expect(host.querySelector('[data-trade-terms-status="saved"]')).not.toBeNull()

    putShouldConflict = true
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-remove-payment="Bank Avalized Draft"]')?.click()
    })
    await act(async () => {
      saveBtn?.click()
    })
    await flushAsync()

    expect(host.querySelector('[data-trade-terms-status="conflict"]')).not.toBeNull()
    const reloadTradeBtn = host.querySelector<HTMLButtonElement>('button[data-action="trade-terms-reload"]')
    expect(reloadTradeBtn).not.toBeNull()
    await act(async () => {
      reloadTradeBtn?.click()
    })
    await flushAsync()
    expect(host.querySelector('[data-trade-terms-status="conflict"]')).toBeNull()
  })

  it('单接口 503 独立降级并支持按区块重试，互不拖垮其他区块；loading.tsx 与 error.tsx 符合路由状态边界规范', async () => {
    let storyFails = true
    let factsFails = true
    const fetchMock = createCompanyFetchMock({
      storyBaselineResponse: () =>
        storyFails
          ? jsonResponse({ code: 'external_unavailable', detail: 'secret-pg-timeout' }, 503)
          : jsonResponse({ expectedStory: { en: 'Recovered story baseline' }, expectedRevision: REV_V1 }),
      numericFactsResponse: () =>
        factsFails
          ? jsonResponse({ code: 'external_unavailable', detail: 'secret-fact-sql' }, 503)
          : jsonResponse({ numericFacts: { founded_year: { t: 'number', n: 2012 } } }),
    })
    vi.stubGlobal('fetch', fetchMock)

    await mountPage('en')

    expect(host.textContent).not.toContain('secret-pg-timeout')
    expect(host.textContent).not.toContain('secret-fact-sql')
    expect(host.querySelector('[data-pending-sync-route="/about"]')).not.toBeNull()

    const retryStory = host.querySelector<HTMLButtonElement>('button[data-retry-source="storyBaseline"]')
    const retryFacts = host.querySelector<HTMLButtonElement>('button[data-retry-source="numericFacts"]')
    expect(retryStory).not.toBeNull()
    expect(retryFacts).not.toBeNull()

    storyFails = false
    factsFails = false
    await act(async () => {
      retryStory?.click()
      retryFacts?.click()
    })
    await flushAsync()

    expect(host.querySelector<HTMLTextAreaElement>('textarea[name="companyStory"]')?.value).toBe('Recovered story baseline')
    expect(host.querySelector('[data-confirmed-fact="founded_year"]')?.textContent).toBe('2012')

    const loadingMod = await loadCompanyModule<{ default: ComponentType }>('loading.tsx')
    await renderWithIntl('en', h(loadingMod.default))
    expect(host.querySelector('[data-route-state="loading"]')?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()

    const errorSrc = readFileSync(join(COMPANY_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)
    const errorMod = await loadCompanyModule<{
      default: ComponentType<{ error: Error & { digest?: string }; reset: () => void }>
    }>('error.tsx')
    const resetFn = vi.fn()
    await renderWithIntl('en', h(errorMod.default, { error: new Error('postgres://private-dsn'), reset: resetFn }))
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent).not.toContain('postgres://private-dsn')
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')?.click()
    })
    expect(resetFn).toHaveBeenCalledTimes(1)
  })

  it('双语 zh-CN/en 键集 100% 对齐、英文零中文残留、Tokens v2 零硬编码色值、全交互控件 min-h-11 且表单控件均具备无障碍标签', async () => {
    const zhPath = join(COMPANY_DIR, 'messages.zh-CN.json')
    const enPath = join(COMPANY_DIR, 'messages.en.json')
    expect(existsSync(zhPath), '缺少 messages.zh-CN.json').toBe(true)
    expect(existsSync(enPath), '缺少 messages.en.json').toBe(true)

    const zhFlat = flattenStrings(JSON.parse(readFileSync(zhPath, 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(enPath, 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en 空文案: ${key}`).not.toBe('')
      expect(val, `en 残留中文: ${key}`).not.toMatch(/[\u4e00-\u9fff]/)
    }
    for (const [key, val] of Object.entries({ ...zhFlat, ...enFlat })) {
      expect(val, `禁止泄露内部编号或原型词: ${key}`).not.toMatch(/\b(?:UI-DK-19|B3-01|B3-02|B3-07|D27|D28|D43|R3)\b|模拟|原型|假数/i)
    }

    const allSourceFiles = collectFiles(COMPANY_DIR).filter((f) => /\.(ts|tsx|json)$/.test(f))
    expect(allSourceFiles.length).toBeGreaterThanOrEqual(6)
    for (const file of allSourceFiles) {
      const content = readFileSync(file, 'utf8')
      expect(content, `${file} 含硬编码 hex`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${file} 含硬编码 rgb/hsl`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(content, `${file} 含任意字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
    }

    const fetchMock = createCompanyFetchMock({
      storyBaselineResponse: () =>
        jsonResponse({
          expectedStory: { en: 'Precision luminaire manufacturer serving global distributors.' },
          expectedRevision: REV_V1,
        }),
    })
    vi.stubGlobal('fetch', fetchMock)
    await mountPage('en')

    const workbench = host.querySelector<HTMLElement>('[data-company-story-tradeterms-workbench]')
    expect(workbench).not.toBeNull()
    if (!workbench) return

    expect(workbench.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    const interactiveEls = workbench.querySelectorAll<HTMLElement>('button, a, select, textarea, input:not([type="checkbox"]):not([type="radio"])')
    expect(interactiveEls.length).toBeGreaterThan(8)
    for (const el of interactiveEls) {
      expect(el.className, `控件缺少 min-h-11: ${el.tagName} ${el.textContent?.trim() ?? ''}`).toContain('min-h-11')
    }

    for (const checkOrRadio of workbench.querySelectorAll<HTMLInputElement>('input[type="checkbox"], input[type="radio"]')) {
      const wrapperLabel = checkOrRadio.closest('label')
      expect(wrapperLabel?.className ?? '', `复选框触控容器缺少 min-h-11: ${checkOrRadio.id}`).toContain('min-h-11')
    }

    for (const field of workbench.querySelectorAll<HTMLElement>('input, textarea, select')) {
      const id = field.getAttribute('id')
      const hasForLabel = Boolean(id && workbench.querySelector(`label[for="${CSS.escape(id)}"]`))
      const hasWrapLabel = Boolean(field.closest('label'))
      const hasAria = Boolean(field.getAttribute('aria-label') || field.getAttribute('aria-labelledby'))
      expect(hasForLabel || hasWrapLabel || hasAria, `表单控件缺少无障碍标签: ${field.outerHTML}`).toBe(true)
    }
  })
})
