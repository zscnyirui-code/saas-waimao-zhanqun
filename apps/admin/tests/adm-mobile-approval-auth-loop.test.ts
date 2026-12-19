// @vitest-environment happy-dom
// ADM-MOBILE-APPROVAL-AUTH-LOOP（UI-MB-03..05 / P0）独立验收测试（J2-03 测试先行）：
// 覆盖：
// 1. 移动端待审批列表（报价审批 + 发布事实审批）：真实接口拉取、待审事实依据展示、明细行核对与空价阻断、快捷确认/退回调整、同步锁幂等防连点、零虚构审批记录；
// 2. 移动端站点状态卡片与快捷动作：线上版本状态、触发数据库质检预检、受控发布（含 422 阻断保留线上版本）与暂停自动化安全确认回执；
// 3. 移动端未登录重定向（带 next 与 returnTo 安全回跳参数跳 /login，防开放重定向）与 401 会话过期双语诚实重登提示条/弹层（保留现场不吞错）；
// 4. 390x844 移动外壳规范（AppShell M03 顶栏与底部五栏导航兼容、MoreGroupedCards 入口、零横向溢出、全部交互控件 min-h-11 >=44px、Tokens v2 与中英双语零混排）。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentProps, type ComponentType, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '@/components/app-shell'
import { MoreGroupedCards } from '@/components/mobile/more-grouped-cards'

const { readSessionMock } = vi.hoisted(() => ({ readSessionMock: vi.fn() }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => new Headers(),
}))
vi.mock('@/server/auth', () => ({
  readSession: readSessionMock,
  SESSION_COOKIE: 'admin_session',
  LOCAL_DEV_TENANT_ID: '00000000-0000-4000-8000-000000000001',
}))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))

let mockLocale: EnabledAdminLocale = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => mockLocale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: mockLocale, messages: MESSAGES[mockLocale], namespace }),
}))

const here = dirname(fileURLToPath(import.meta.url))
const srcDir = join(here, '../src')
const mobileCompDir = join(srcDir, 'components/mobile')
const mobileAppDir = join(srcDir, 'app/mobile')

type ApprovalTabKey = 'all' | 'quotes' | 'facts' | 'site'

interface MobileAuthGuardModule {
  sanitizeMobileReturnPath: (nextPath?: string | null, fallback?: string) => string
  buildMobileLoginRedirectUrl: (returnPath?: string | null) => string
  requireMobileSession: (returnPath?: string) => Promise<{ tenantId: string; userId: string }>
}

interface MobileApprovalWorkbenchProps {
  readonly locale: string
  readonly currentPath?: string
  readonly initialTab?: ApprovalTabKey
  readonly autoLoad?: boolean
}

interface MobileApprovalWorkbenchModule {
  MobileApprovalWorkbench: ComponentType<MobileApprovalWorkbenchProps>
}

interface MobileApprovalsPageModule {
  default: (props: { searchParams: Promise<{ tab?: string | string[] }> }) => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface MobileHubPageModule {
  default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

async function loadAuthGuard(): Promise<MobileAuthGuardModule> {
  return (await import(/* @vite-ignore */ join(mobileCompDir, 'mobile-auth-guard.ts'))) as MobileAuthGuardModule
}

async function loadWorkbench(): Promise<MobileApprovalWorkbenchModule> {
  return (await import(/* @vite-ignore */ join(mobileCompDir, 'mobile-approval-workbench.tsx'))) as MobileApprovalWorkbenchModule
}

async function loadApprovalsPage(): Promise<MobileApprovalsPageModule> {
  return (await import(/* @vite-ignore */ join(mobileAppDir, 'approvals/page.tsx'))) as MobileApprovalsPageModule
}

async function loadMobileHubPage(): Promise<MobileHubPageModule> {
  return (await import(/* @vite-ignore */ join(mobileAppDir, 'page.tsx'))) as MobileHubPageModule
}

const QUOTE_PRICED_ID = '11111111-1111-4111-8111-111111111201'
const QUOTE_UNPRICED_ID = '11111111-1111-4111-8111-111111111202'
const QUOTE_SENT_ID = '11111111-1111-4111-8111-111111111203'
const FACT_OK_ID = '22222222-2222-4222-8222-222222222301'
const FACT_HIGH_ID = '22222222-2222-4222-8222-222222222302'
const REL_LIVE_ID = '33333333-3333-4333-8333-333333333404'
const REL_NEXT_ID = '33333333-3333-4333-8333-333333333405'

function makeQuotesPayload() {
  return {
    quotes: [
      {
        id: QUOTE_PRICED_ID,
        kind: 'QUOTE',
        status: 'DRAFT',
        number: null,
        currency: 'USD',
        totalMinor: '128000',
        incoterm: 'FOB',
        incotermPlace: 'Ningbo',
        paymentTerms: '30% T/T deposit, 70% before shipment',
        leadTime: '15 days',
        validUntilIso: '2026-12-31T00:00:00.000Z',
        lineCount: 2,
        hasIssuedVersion: false,
      },
      {
        id: QUOTE_UNPRICED_ID,
        kind: 'PROFORMA',
        status: 'DRAFT',
        number: null,
        currency: 'EUR',
        totalMinor: '0',
        incoterm: 'CIF',
        incotermPlace: 'Hamburg',
        paymentTerms: '100% T/T',
        leadTime: '20 days',
        validUntilIso: null,
        lineCount: 1,
        hasIssuedVersion: false,
      },
      {
        id: QUOTE_SENT_ID,
        kind: 'QUOTE',
        status: 'SENT',
        number: 'Q-2026-0099',
        currency: 'USD',
        totalMinor: '54000',
        incoterm: 'EXW',
        incotermPlace: 'Shenzhen',
        paymentTerms: 'T/T',
        leadTime: '7 days',
        validUntilIso: '2026-12-28T00:00:00.000Z',
        lineCount: 1,
        hasIssuedVersion: true,
      },
    ],
    paymentRequests: [],
    channels: { pspConnections: [], payoutAccounts: [], paymentLinks: [], enabledLinkDomains: [] },
  }
}

function makeFactsPayload() {
  return {
    utcToday: '2026-12-15',
    counts: { pending: 2, confirmed: 4, expired: 0, rejected: 0 },
    items: [
      {
        id: FACT_OK_ID,
        subjectType: 'PRODUCT',
        subjectId: '44444444-4444-4444-8444-444444444401',
        subjectLabel: '150W Industrial High Bay',
        attributeKey: 'luminous_efficacy',
        valueDisplay: '160 lm/W',
        riskLevel: 'MEDIUM',
        status: 'DRAFT',
        effectiveStatus: 'pending',
        effectiveExpired: false,
        validUntil: '2027-06-30',
        updatedAtIso: '2026-12-14T10:00:00.000Z',
      },
      {
        id: FACT_HIGH_ID,
        subjectType: 'COMPANY',
        subjectId: null,
        subjectLabel: null,
        attributeKey: 'ce_certificate_no',
        valueDisplay: 'CE-LVD-2026-8821',
        riskLevel: 'HIGH',
        status: 'DRAFT',
        effectiveStatus: 'pending',
        effectiveExpired: false,
        validUntil: '2027-12-31',
        updatedAtIso: '2026-12-14T11:00:00.000Z',
      },
    ],
  }
}

function makeReleasesPayload() {
  return {
    site: {
      id: '55555555-5555-4555-8555-555555555501',
      defaultLocale: 'en',
      locales: ['en', 'zh-CN'],
      currentReleaseId: REL_LIVE_ID,
      draftPageCount: 3,
    },
    releases: [
      {
        id: REL_LIVE_ID,
        version: 4,
        status: 'LIVE',
        qaStatus: 'PASSED',
        blockingCount: 0,
        warningCount: 1,
        rollbackOfId: null,
        rollbackOfVersion: null,
        publishedAt: '2026-12-12T08:00:00.000Z',
        createdAt: '2026-12-12T07:58:00.000Z',
      },
    ],
  }
}

function flattenMessages(obj: Record<string, unknown>, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (v && typeof v === 'object' && !Array.isArray(v)) {
      Object.assign(out, flattenMessages(v as Record<string, unknown>, key))
    }
  }
  return out
}

async function flushUi() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

function setTextFieldValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (!setter) throw new Error('Missing native value setter')
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('ADM-MOBILE-APPROVAL-AUTH-LOOP · 文件边界、Tokens v2 与双语字典卫生', () => {
  it('独占移动端目录文件完备、零硬编码 hex 色值、双语键集严格对称且不破坏 mobile-home-worklist.tsx', () => {
    const requiredFiles = [
      join(mobileCompDir, 'mobile-auth-guard.ts'),
      join(mobileCompDir, 'mobile-auth-loop.tsx'),
      join(mobileCompDir, 'mobile-approval-workbench.tsx'),
      join(mobileCompDir, 'messages/approval-auth.zh-CN.json'),
      join(mobileCompDir, 'messages/approval-auth.en.json'),
      join(mobileAppDir, 'approvals/page.tsx'),
      join(mobileAppDir, 'page.tsx'),
    ]
    for (const file of requiredFiles) {
      expect(existsSync(file), `缺少文件 ${file}`).toBe(true)
    }

    for (const codeFile of [
      join(mobileCompDir, 'mobile-auth-guard.ts'),
      join(mobileCompDir, 'mobile-auth-loop.tsx'),
      join(mobileCompDir, 'mobile-approval-workbench.tsx'),
      join(mobileAppDir, 'approvals/page.tsx'),
      join(mobileAppDir, 'page.tsx'),
    ]) {
      const src = readFileSync(codeFile, 'utf8')
      expect(src, `${codeFile} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }

    const zh = flattenMessages(JSON.parse(readFileSync(join(mobileCompDir, 'messages/approval-auth.zh-CN.json'), 'utf8')) as Record<string, unknown>)
    const en = flattenMessages(JSON.parse(readFileSync(join(mobileCompDir, 'messages/approval-auth.en.json'), 'utf8')) as Record<string, unknown>)
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
    for (const [k, v] of Object.entries(zh)) {
      expect(v.trim(), `zh:${k}`).not.toBe('')
      expect(v, `zh:${k} 不得泄漏内部编号或调试字样`).not.toMatch(/UI-MB|M01|M03|M09|R3|原型|模拟|不展示写死假数/i)
    }
    for (const [k, v] of Object.entries(en)) {
      expect(v.trim(), `en:${k}`).not.toBe('')
      expect(v, `en:${k} 不得残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `en:${k} 不得泄漏内部编号`).not.toMatch(/UI-MB|M01|M03|M09|R3|prototype/i)
    }

    const worklistSrc = readFileSync(join(mobileCompDir, 'mobile-home-worklist.tsx'), 'utf8')
    expect(worklistSrc).toContain('export function MobileHomeWorklist')
  })
})

describe('ADM-MOBILE-APPROVAL-AUTH-LOOP · 移动端未登录重定向与防开放重定向守卫', () => {
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    mockLocale = 'zh-CN'
    readSessionMock.mockReset()
    fetchMock.mockReset().mockRejectedValue(new Error('unexpected network call'))
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('buildMobileLoginRedirectUrl 同时携带安全编码的 next 与 returnTo 参数，并拦截一切外部/循环重定向', async () => {
    const { sanitizeMobileReturnPath, buildMobileLoginRedirectUrl } = await loadAuthGuard()

    expect(sanitizeMobileReturnPath('/mobile/approvals?tab=quotes')).toBe('/mobile/approvals?tab=quotes')
    expect(sanitizeMobileReturnPath('/mobile')).toBe('/mobile')

    for (const malicious of ['https://evil.example/phish', '//evil.example/path', '/\\evil.example', '/login?next=/mobile', 'javascript:alert(1)', '', null]) {
      expect(sanitizeMobileReturnPath(malicious)).toBe('/mobile/approvals')
    }

    const loginUrl = buildMobileLoginRedirectUrl('/mobile/approvals?tab=quotes')
    const parsed = new URL(loginUrl, 'https://admin.local')
    expect(parsed.pathname).toBe('/login')
    expect(parsed.searchParams.get('next')).toBe('/mobile/approvals?tab=quotes')
    expect(parsed.searchParams.get('returnTo')).toBe('/mobile/approvals?tab=quotes')
  })

  it('未登录访问 /mobile/approvals 与 /mobile 时带 next 与 returnTo 回跳参数重定向至 /login，零数据请求', async () => {
    readSessionMock.mockResolvedValue(null)
    const { default: MobileApprovalsPage } = await loadApprovalsPage()
    const { default: MobileHubPage } = await loadMobileHubPage()

    await expect(MobileApprovalsPage({ searchParams: Promise.resolve({ tab: 'quotes' }) })).rejects.toMatchObject({
      digest: expect.stringContaining('/login?next=%2Fmobile%2Fapprovals%3Ftab%3Dquotes&returnTo=%2Fmobile%2Fapprovals%3Ftab%3Dquotes'),
    })

    await expect(MobileHubPage()).rejects.toMatchObject({
      digest: expect.stringContaining('/login?next=%2Fmobile&returnTo=%2Fmobile'),
    })

    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('ADM-MOBILE-APPROVAL-AUTH-LOOP · 待审批流、站点快捷动作、401 会话过期保留现场与 390x844 外壳', () => {
  const fetchMock = vi.fn<typeof fetch>()
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    mockLocale = 'zh-CN'
    const view = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
    view.happyDOM.setViewport({ width: 390, height: 844 })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    fetchMock.mockReset().mockRejectedValue(new Error('unexpected fetch'))
    vi.stubGlobal('fetch', fetchMock)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  function get<T extends HTMLElement>(selector: string): T {
    const el = host.querySelector<T>(selector)
    if (!el) throw new Error(`Missing element: ${selector}`)
    return el
  }

  it('待审报价与待审事实：展示真实事实依据、空价行阻断、快捷确认与退回调整均幂等防连点，零假审批记录', async () => {
    const { MobileApprovalWorkbench } = await loadWorkbench()

    await act(async () => {
      root.render(h(MobileApprovalWorkbench, { locale: 'zh-CN', currentPath: '/mobile/approvals' }))
    })

    // 首屏 autoLoad=false 不发静默请求、绝不编造假单号
    expect(fetchMock).not.toHaveBeenCalled()
    expect(host.textContent).not.toContain('PI-2026-0043')
    expect(host.textContent).not.toContain('28,400')

    fetchMock.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()

      if (method === 'GET' && url.endsWith('/api/merchant/quotes')) {
        return Response.json(makeQuotesPayload())
      }
      if (method === 'GET' && url.endsWith('/api/merchant/facts')) {
        return Response.json(makeFactsPayload())
      }
      if (method === 'GET' && url.endsWith('/api/releases')) {
        return Response.json(makeReleasesPayload())
      }
      if (method === 'GET' && url.includes(`/api/merchant/quotes/${QUOTE_UNPRICED_ID}`)) {
        return Response.json({
          quote: makeQuotesPayload().quotes[1],
          lines: [
            {
              id: 'l-unpriced',
              position: 0,
              kind: 'ITEM',
              productId: null,
              description: 'Custom OEM Fixture',
              quantity: '100',
              unit: 'pcs',
              unitPriceMinor: null,
              amountMinor: null,
            },
          ],
        })
      }
      if (method === 'GET' && url.includes(`/api/merchant/quotes/${QUOTE_PRICED_ID}`)) {
        return Response.json({
          quote: makeQuotesPayload().quotes[0],
          lines: [
            {
              id: 'l-priced',
              position: 0,
              kind: 'ITEM',
              productId: null,
              description: '150W High Bay LED',
              quantity: '100',
              unit: 'pcs',
              unitPriceMinor: '1280',
              amountMinor: '128000',
            },
          ],
        })
      }
      return Response.json({ code: 'not_found' }, { status: 404 })
    })

    await act(async () => get<HTMLButtonElement>('button[data-approval-action="refresh"]').click())
    await flushUi()

    // 只展示 2 张 DRAFT 待审报价卡（已 SENT 的 Q-2026-0099 不得混入待审队列）
    expect(host.querySelectorAll('[data-quote-approval-card]').length).toBe(2)
    expect(host.textContent).not.toContain('Q-2026-0099')

    const pricedCard = get(`[data-quote-approval-card="${QUOTE_PRICED_ID}"]`)
    expect(pricedCard.textContent).toContain('USD 1,280.00')
    expect(pricedCard.textContent).toContain('FOB')
    expect(pricedCard.textContent).toContain('Ningbo')
    expect(pricedCard.textContent).toContain('30% T/T deposit')

    // 核对未定价报价明细：unitPriceMinor=null 时必须阻断批准发送
    await act(async () => get<HTMLButtonElement>(`button[data-quote-action="inspect"][data-quote-id="${QUOTE_UNPRICED_ID}"]`).click())
    await flushUi()
    expect(get(`[data-quote-lines="${QUOTE_UNPRICED_ID}"]`).textContent).toContain('Custom OEM Fixture')
    expect(get<HTMLButtonElement>(`button[data-quote-action="approve"][data-quote-id="${QUOTE_UNPRICED_ID}"]`).disabled).toBe(true)

    // 已定价报价快捷批准：连续同步双击防连点，仅发出 1 次 POST /send
    const approveControl: { resolve: ((res: Response) => void) | null } = { resolve: null }
    let sendCalls = 0
    fetchMock.mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (method === 'POST' && url.includes(`/api/merchant/quotes/${QUOTE_PRICED_ID}/send`)) {
        sendCalls += 1
        return new Promise<Response>((resolve) => {
          approveControl.resolve = resolve
        })
      }
      return Promise.resolve(Response.json({}, { status: 404 }))
    })

    const approveBtn = get<HTMLButtonElement>(`button[data-quote-action="approve"][data-quote-id="${QUOTE_PRICED_ID}"]`)
    await act(async () => {
      approveBtn.click()
      approveBtn.click()
    })
    expect(sendCalls).toBe(1)

    approveControl.resolve?.(
      Response.json({
        quote: {
          ...makeQuotesPayload().quotes[0],
          status: 'SENT',
          number: 'Q-2026-0108',
          hasIssuedVersion: true,
        },
      }),
    )
    await flushUi()

    expect(host.querySelector(`[data-quote-approval-card="${QUOTE_PRICED_ID}"]`)).toBeNull()
    const quoteReceipt = get('[data-approval-receipt="quote-approved"]')
    expect(quoteReceipt.getAttribute('role')).toBe('status')
    expect(quoteReceipt.textContent).toContain('Q-2026-0108')

    // 退回调整（PATCH /api/merchant/quotes/[id]）：必须选原因后可提交，且防连点
    let patchCalls = 0
    const patchCapture: { body: Record<string, unknown> | null } = { body: null }
    fetchMock.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (method === 'PATCH' && url.includes(`/api/merchant/quotes/${QUOTE_UNPRICED_ID}`)) {
        patchCalls += 1
        patchCapture.body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        return Response.json({ quote: makeQuotesPayload().quotes[1] })
      }
      return Response.json({}, { status: 404 })
    })

    await act(async () => get<HTMLButtonElement>(`button[data-quote-action="reject"][data-quote-id="${QUOTE_UNPRICED_ID}"]`).click())
    const rejectSubmit = get<HTMLButtonElement>('button[data-quote-reject-submit]')
    expect(rejectSubmit.disabled).toBe(true)

    await act(async () => get<HTMLButtonElement>('button[data-quote-reject-reason="payment_terms"]').click())
    await act(async () => {
      setTextFieldValue(get<HTMLTextAreaElement>('textarea[data-quote-reject-note]'), '补齐 CIF Hamburg 运费单价后再提审')
    })
    expect(rejectSubmit.disabled).toBe(false)

    await act(async () => {
      rejectSubmit.click()
      rejectSubmit.click()
    })
    await flushUi()

    expect(patchCalls).toBe(1)
    expect(String(patchCapture.body?.notes ?? '')).toContain('补齐 CIF Hamburg 运费单价后再提审')
    expect(get('[data-approval-receipt="quote-rejected"]').getAttribute('role')).toBe('status')

    // 待审发布事实：快捷确认幂等防连点 + 409 高风险缺证据诚实阻断不吞错
    let confirmCalls = 0
    fetchMock.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (method === 'POST' && url.includes(`/api/merchant/facts/${FACT_OK_ID}/confirm`)) {
        confirmCalls += 1
        return Response.json({ fact: { ...makeFactsPayload().items[0], status: 'CONFIRMED', effectiveStatus: 'confirmed' } })
      }
      if (method === 'POST' && url.includes(`/api/merchant/facts/${FACT_HIGH_ID}/confirm`)) {
        return Response.json({ code: 'conflict', error: 'conflict' }, { status: 409 })
      }
      return Response.json({}, { status: 404 })
    })

    const confirmFactBtn = get<HTMLButtonElement>(`button[data-fact-action="confirm"][data-fact-id="${FACT_OK_ID}"]`)
    await act(async () => {
      confirmFactBtn.click()
      confirmFactBtn.click()
    })
    await flushUi()

    expect(confirmCalls).toBe(1)
    expect(host.querySelector(`[data-fact-approval-card="${FACT_OK_ID}"]`)).toBeNull()
    expect(get('[data-approval-receipt="fact-confirmed"]').getAttribute('role')).toBe('status')

    await act(async () => get<HTMLButtonElement>(`button[data-fact-action="confirm"][data-fact-id="${FACT_HIGH_ID}"]`).click())
    await flushUi()
    expect(host.querySelector(`[data-fact-approval-card="${FACT_HIGH_ID}"]`)).not.toBeNull()
    expect(get(`[data-fact-error="${FACT_HIGH_ID}"]`).getAttribute('role')).toBe('alert')

    // 事实驳回登记：选择原因后标记本地复核提示，诚实告知不伪造库内删除
    await act(async () => get<HTMLButtonElement>(`button[data-fact-action="reject"][data-fact-id="${FACT_HIGH_ID}"]`).click())
    expect(get<HTMLButtonElement>('button[data-fact-reject-submit]').disabled).toBe(true)
    await act(async () => get<HTMLButtonElement>('button[data-fact-reject-reason="unverified_source"]').click())
    await act(async () => get<HTMLButtonElement>('button[data-fact-reject-submit]').click())
    await flushUi()
    expect(get(`[data-fact-approval-card="${FACT_HIGH_ID}"]`).getAttribute('data-fact-flagged')).toBe('true')
    expect(get('[data-approval-receipt="fact-rejected"]').getAttribute('role')).toBe('status')
  })

  it('站点状态卡片与快捷动作：线上版本展示、触发质检预检、受控发布（422 阻断与 200 晋升）及暂停自动化安全确认', async () => {
    const { MobileApprovalWorkbench } = await loadWorkbench()

    fetchMock.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
      if (url.endsWith('/api/merchant/quotes')) {
        return Response.json({
          quotes: [],
          paymentRequests: [],
          channels: { pspConnections: [], payoutAccounts: [], paymentLinks: [], enabledLinkDomains: [] },
        })
      }
      if (url.endsWith('/api/merchant/facts')) {
        return Response.json({ utcToday: '2026-12-15', counts: { pending: 0, confirmed: 2, expired: 0, rejected: 0 }, items: [] })
      }
      if (url.endsWith('/api/releases')) return Response.json(makeReleasesPayload())
      if (url.includes(`/api/releases/${REL_LIVE_ID}/qa-report`)) {
        return Response.json({
          releaseId: REL_LIVE_ID,
          report: {
            id: 'qa-4',
            source: 'BOUND',
            status: 'PASSED',
            blockingCount: 0,
            warningCount: 1,
            findings: [
              {
                id: 'f-warn-1',
                severity: 'WARNING',
                code: 'ALT_RECOMMENDED',
                locale: 'en',
                pointer: '/hero',
                message: 'Hero banner alt could be more specific.',
              },
            ],
          },
        })
      }
      return Response.json({}, { status: 404 })
    })

    await act(async () => {
      root.render(h(MobileApprovalWorkbench, { locale: 'zh-CN', currentPath: '/mobile/approvals', initialTab: 'site', autoLoad: true }))
    })
    await flushUi()

    expect(get('[data-site-live-version]').textContent).toContain('v4')
    expect(get('[data-site-draft-count]').textContent).toContain('3')

    // 1) 触发质检预检
    await act(async () => get<HTMLButtonElement>('button[data-site-action="preflight"]').click())
    await flushUi()
    const preflightReceipt = get('[data-site-receipt="preflight"]')
    expect(preflightReceipt.getAttribute('role')).toBe('status')
    expect(preflightReceipt.textContent).toContain('PASSED')
    expect(preflightReceipt.textContent).toContain('Hero banner alt could be more specific.')

    // 2) 受控发布遭遇 422 质检阻断：保持线上 v4 不变并展示阻断明细与 /facts 入口
    fetchMock.mockImplementationOnce(async () =>
      Response.json(
        {
          ok: false,
          code: 'validation_failed',
          releaseId: REL_NEXT_ID,
          qaReportId: 'qa-blocked',
          findings: [{ id: 'blk-1', severity: 'BLOCKER', code: 'UNCONFIRMED_FACT', message: 'Pending CE certificate fact blocks release.', fixUrl: '/facts' }],
        },
        { status: 422 },
      ),
    )

    await act(async () => get<HTMLButtonElement>('button[data-site-action="open-publish"]').click())
    await act(async () => get<HTMLButtonElement>('button[data-site-action="confirm-publish"]').click())
    await flushUi()

    expect(get('[data-site-live-version]').textContent).toContain('v4')
    const qaBlocked = get('[data-site-qa-blocked]')
    expect(qaBlocked.getAttribute('role')).toBe('alert')
    expect(qaBlocked.textContent).toContain('Pending CE certificate fact blocks release.')
    expect(qaBlocked.querySelector('a[href="/facts"]')).not.toBeNull()

    // 3) 事实解决后再次受控发布 200 成功：晋升至 v5
    fetchMock.mockImplementationOnce(async () =>
      Response.json({
        ok: true,
        release: {
          id: REL_NEXT_ID,
          version: 5,
          status: 'LIVE',
          qaStatus: 'PASSED',
          blockingCount: 0,
          warningCount: 0,
          rollbackOfId: null,
          rollbackOfVersion: null,
          publishedAt: '2026-12-15T09:30:00.000Z',
          createdAt: '2026-12-15T09:29:50.000Z',
        },
      }),
    )

    await act(async () => get<HTMLButtonElement>('button[data-site-action="open-publish"]').click())
    await act(async () => get<HTMLButtonElement>('button[data-site-action="confirm-publish"]').click())
    await flushUi()

    expect(get('[data-site-live-version]').textContent).toContain('v5')
    expect(get('[data-site-receipt="publish"]').getAttribute('role')).toBe('status')

    // 4) 暂停自动化快捷动作：二次确认后进入 paused_preview 诚实回执并可恢复
    const siteSection = get('[data-approval-section="site"]')
    expect(siteSection.getAttribute('data-site-automation-state')).toBe('running')
    await act(async () => get<HTMLButtonElement>('button[data-site-action="pause-automation"]').click())
    await act(async () => get<HTMLButtonElement>('button[data-automation-action="confirm-pause"]').click())
    expect(siteSection.getAttribute('data-site-automation-state')).toBe('paused_preview')
    expect(get('[data-site-receipt="automation"]').getAttribute('role')).toBe('status')

    await act(async () => get<HTMLButtonElement>('button[data-site-action="resume-automation"]').click())
    expect(siteSection.getAttribute('data-site-automation-state')).toBe('running')
  })

  it.each(['zh-CN', 'en'] as const)('401 会话过期 (%s)：保留在途审批列表与已填退回备注现场，展示双语诚实重登提示条与弹层', async (locale) => {
    const { MobileApprovalWorkbench } = await loadWorkbench()

    fetchMock.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (method === 'GET' && url.endsWith('/api/merchant/quotes')) return Response.json(makeQuotesPayload())
      if (method === 'GET' && url.endsWith('/api/merchant/facts')) return Response.json(makeFactsPayload())
      if (method === 'GET' && url.endsWith('/api/releases')) return Response.json(makeReleasesPayload())
      if (method === 'PATCH' && url.includes(`/api/merchant/quotes/${QUOTE_PRICED_ID}`)) {
        return Response.json({ code: 'unauthenticated', error: 'unauthenticated' }, { status: 401 })
      }
      return Response.json({}, { status: 404 })
    })

    await act(async () => {
      root.render(h(MobileApprovalWorkbench, { locale, currentPath: '/mobile/approvals?tab=quotes', initialTab: 'quotes', autoLoad: true }))
    })
    await flushUi()

    if (locale === 'en') {
      expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    }

    // 打开退回弹层并填写现场备注，提交时收到 401
    await act(async () => get<HTMLButtonElement>(`button[data-quote-action="reject"][data-quote-id="${QUOTE_PRICED_ID}"]`).click())
    await act(async () => get<HTMLButtonElement>('button[data-quote-reject-reason="price_margin"]').click())
    const noteInput = get<HTMLTextAreaElement>('textarea[data-quote-reject-note]')
    await act(async () => {
      setTextFieldValue(noteInput, 'Hold quote: confirm tier discount with director')
    })
    await act(async () => get<HTMLButtonElement>('button[data-quote-reject-submit]').click())
    await flushUi()

    // 1) 绝不静默吞错或清空现场：原本加载出的 2 张待审报价卡与用户填写的退回说明均完整保留
    expect(host.querySelectorAll('[data-quote-approval-card]').length).toBe(2)
    expect(get<HTMLTextAreaElement>('textarea[data-quote-reject-note]').value).toBe('Hold quote: confirm tier discount with director')

    // 2) 展示 role="alert" + aria-live="assertive" 重登提示条与底部弹层，且带 next 与 returnTo 回跳参数
    const banner = get('[data-mobile-auth-banner="session-expired"]')
    expect(banner.getAttribute('role')).toBe('alert')
    expect(banner.getAttribute('aria-live')).toBe('assertive')

    const expectedLoginHref = '/login?next=%2Fmobile%2Fapprovals%3Ftab%3Dquotes&returnTo=%2Fmobile%2Fapprovals%3Ftab%3Dquotes'
    const bannerRelogin = get<HTMLAnchorElement>('a[data-mobile-auth-action="relogin"]')
    expect(bannerRelogin.getAttribute('href')).toBe(expectedLoginHref)
    expect(bannerRelogin.className).toContain('min-h-11')

    const sheetRelogin = get<HTMLAnchorElement>('a[data-mobile-auth-sheet-action="relogin"]')
    expect(sheetRelogin.getAttribute('href')).toBe(expectedLoginHref)
    expect(sheetRelogin.className).toContain('min-h-11')

    if (locale === 'en') {
      expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    }
  })

  it('390x844 AppShell 外壳集成：M03 顶栏标题、五栏底部导航、MoreGroupedCards 审批入口、零横向溢出且全交互 >=44px', async () => {
    readSessionMock.mockResolvedValue({ tenantId: 'tenant-1', userId: 'user-1' })
    fetchMock.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
      if (url.endsWith('/api/merchant/quotes')) return Response.json(makeQuotesPayload())
      if (url.endsWith('/api/merchant/facts')) return Response.json(makeFactsPayload())
      if (url.endsWith('/api/releases')) return Response.json(makeReleasesPayload())
      return Response.json({}, { status: 404 })
    })

    const { default: MobileApprovalsPage } = await loadApprovalsPage()
    const pageElement = await MobileApprovalsPage({ searchParams: Promise.resolve({}) })
    expect(pageElement.type).toBe(AppShell)
    const shellTree = await AppShell(pageElement.props)

    await act(async () => {
      const intlProps: ComponentProps<typeof NextIntlClientProvider> = { locale: 'zh-CN', messages: MESSAGES['zh-CN'], timeZone: 'UTC', children: shellTree }
      root.render(h(NextIntlClientProvider, intlProps))
    })
    await flushUi()

    // M03 顶栏 + main#main + 五栏底部导航均正常渲染
    expect(host.querySelector('header')).not.toBeNull()
    expect(host.querySelector('main#main')).not.toBeNull()
    const bottomNavItems = host.querySelectorAll('nav ul.grid-cols-5 > li')
    expect(bottomNavItems.length).toBe(5)

    // 工作台内所有可交互元素均满足 >=44px (min-h-11)，且容器具备 min-w-0 防横向撑破
    const workbench = get('[data-mobile-approval-workbench]')
    expect(workbench.className).toContain('min-w-0')
    expect(workbench.innerHTML).not.toMatch(/\bw-\[(?:[4-9]\d{2}|\d{4,})px\]/)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390)

    const controls = workbench.querySelectorAll<HTMLElement>('button, a, input, textarea, [role="tab"], [role="radio"]')
    expect(controls.length).toBeGreaterThan(6)
    for (const ctrl of controls) {
      expect(ctrl.className, `控件缺少 min-h-11: ${ctrl.tagName} ${ctrl.textContent?.trim() ?? ''}`).toContain('min-h-11')
    }

    // M06 更多分组卡包含 /mobile/approvals 快捷入口且不破坏既有入口
    await act(async () => {
      root.render(h(MoreGroupedCards, { locale: 'zh-CN', current: '/more', signOutAction: vi.fn() }))
    })
    expect(host.querySelector('a[href="/mobile/approvals"]')).not.toBeNull()
  })
})
