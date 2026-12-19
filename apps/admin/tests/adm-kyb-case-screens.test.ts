// @vitest-environment happy-dom
// ADM-KYB-CASE-SCREENS 独立验收锁测（J2-03 TDD 先行 · UI-AU-11 / P1）：
// 1. 独占路径与架构边界：apps/admin/src/app/settings/verification/** 齐全（page.tsx、loading.tsx、'use client' error.tsx、无 'use client' 纯 RSC 模型 verification-model.ts、verification-workbench.tsx、verification-tiers-table.tsx、verification-submission-panel.tsx、messages.zh-CN.json、messages.en.json）；
// 2. Tokens v2、MWG 无障碍结构与双语卫生：零硬编码 hex/rgb/hsl 色值、零原始 Tailwind 色板类、零 <ul> 包裹 checkbox/radio、zh-CN/en 键集 100% 对称、英文零中文残留、零内部代号（B-011 / UI-AU-11 等）泄漏；
// 3. 路由加载与错误边界：loading.tsx 渲染 aria-busy 骨架屏与 motion-reduce，error.tsx 渲染 role="alert" + min-h-11 重试按钮且零敏感堆栈泄漏；
// 4. 纯领域模型：36 位 UUID 全量脱敏、UBO 基点整数（10000 = 100.00%，零 IEEE-754 浮点误差）精确解析与求和、多阶段状态机归一化及 matUnknown 材料状态零前端推断；
// 5. 页面会话与本地演示守卫：page.tsx 调用 requireSession() + isUnprovisionedLocalDemoSession() -> LocalDemoNotice，正式态接入 AppShell current="/settings/verification"，全 DOM 零 36 位 UUID 泄漏、零 100vw；
// 6. GET /api/merchant/kyb/status（cache: 'no-store'）加载态与 401/403/503/畸形回包诚实 role="alert" 告警与一键重试恢复；
// 7. 全阶段状态分支（kybwait 缺项逐条列出并阻断提审、kybpending 轮次与 nextReviewAt、kybmore 补件要求逐条列出、kybdeny 拒绝原因类别、appealed 申诉待人工复核、recheck 定期复核提醒、trust 已通过与 case:null 无案件诚实提示）及 matUnknown 零推断核验；
// 8. kybdeny 申诉门控与 POST /api/merchant/kyb/appeals：appealUsed=true 严禁开放申诉表单；appealUsed=false 开放申诉，校验拦截、404/501 诚实降级、201 流转 appealed 并脱敏回执；
// 9. T0 / T1 / T2 能力分级对照表（Access/tiers）：自定义域名绑定、自动化社媒发帖、在线收款、单笔限额四维对照，桌面语义化 <table> + 390px 卡片化无溢出；
// 10. UBO 受益人持股基点精确求和（!== 10000 实时 role="alert" 差额提示并严格 disabled 提交按钮）与 POST /api/merchant/kyb/submissions（B-011 明确标注“已进入人工审核队列”，404/501 诚实提示未就绪）及英文全流程零中文残留、全交互控件 min-h-11。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '@/components/app-shell'

const { requireSessionMock, demoGuardMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  demoGuardMock: vi.fn(),
}))

vi.mock('@/server/session', () => ({
  requireSession: requireSessionMock,
}))
vi.mock('@/server/demo-workspace-guard', () => ({
  isUnprovisionedLocalDemoSession: demoGuardMock,
}))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))

let activeLocale: EnabledAdminLocale = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => activeLocale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: activeLocale, messages: MESSAGES[activeLocale], namespace }),
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const VERIFICATION_DIR = resolve(HERE, '../src/app/settings/verification')

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const CJK_RE = /[\u4e00-\u9fff]/

const FIXED_NOW_MS = Date.parse('2026-12-16T12:00:00.000Z')
const RAW_TENANT_UUID = '11111111-2222-4333-8444-555555555555'
const RAW_OWNER_UUID = '22222222-3333-4444-8555-666666666666'
const RAW_CASE_UUID = '33333333-4444-4555-8666-777777777777'
const RAW_SUBMISSION_UUID = '44444444-5555-4666-8777-888888888888'
const RAW_APPEAL_UUID = '55555555-6666-4777-8888-999999999999'

type VerificationScreenBranch = 'kyb' | 'kybwait' | 'kybpending' | 'kybmore' | 'kybdeny' | 'appealed' | 'recheck' | 'trust'
type VerificationTrustTier = 'T0' | 'T1' | 'T2'
type VerificationMaterialSlot = 'REGISTRATION_CERT' | 'LEGAL_REP_ID' | 'UBO_DECLARATION' | 'CONTROL_PROOF'
type VerificationMaterialStatus = 'UNKNOWN' | 'PENDING' | 'ACCEPTED' | 'REJECTED'

interface VerificationWorkspaceContext {
  readonly workspaceRef: string
  readonly accountRef: string
}

interface UboShareholderInput {
  readonly id: string
  readonly fullName: string
  readonly nationality: string
  readonly residenceCountry: string
  readonly sharePct: string
  readonly isController: boolean
}

interface UboSummationSummary {
  readonly totalBasisPoints: number
  readonly deltaBasisPoints: number
  readonly isExactHundredPercent: boolean
  readonly hasInvalidRowPct: boolean
  readonly status: 'EXACT_100' | 'UNDER_100' | 'OVER_100' | 'INVALID_ROW'
  readonly formattedTotal: string
  readonly formattedAbsDelta: string
  readonly rowBasisPoints: Readonly<Record<string, number | null>>
}

interface ResolvedVerificationCase {
  readonly hasCaseRecord: boolean
  readonly caseRef: string | null
  readonly rawStatus: string | null
  readonly branch: VerificationScreenBranch
  readonly trustTier: VerificationTrustTier
  readonly reviewRound: number | null
  readonly appealUsed: boolean
  readonly canSubmitAppeal: boolean
  readonly nextReviewAt: string | null
  readonly recheckOverdue: boolean
  readonly missingPrerequisites: readonly { readonly code: string; readonly customNote: string | null }[]
  readonly supplementItems: readonly string[]
  readonly supplementNote: string | null
  readonly rejectionCategory: string
  readonly rejectionNote: string | null
  readonly materials: Readonly<Record<VerificationMaterialSlot, VerificationMaterialStatus>>
}

interface VerificationModelModule {
  readonly TOTAL_UBO_BASIS_POINTS: number
  readonly RECHECK_REMINDER_WINDOW_MS: number
  readonly KYB_MAX_LICENSE_FILE_BYTES: number
  readonly VERIFICATION_SCREEN_BRANCHES: readonly VerificationScreenBranch[]
  readonly VERIFICATION_TRUST_TIERS: readonly VerificationTrustTier[]
  readonly VERIFICATION_MATERIAL_SLOTS: readonly VerificationMaterialSlot[]
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuid: (value: string, fallbackPrefix?: string) => string
  readonly buildDefaultVerificationContext: (input?: { rawTenantId?: string; rawUserId?: string }) => VerificationWorkspaceContext
  readonly parsePercentageToBasisPoints: (
    raw: string,
  ) => { ok: true; basisPoints: number } | { ok: false; errorCode: 'EMPTY' | 'INVALID_FORMAT' | 'OUT_OF_RANGE' }
  readonly formatBasisPointsToPercentage: (basisPoints: number) => string
  readonly summarizeUboShareholdings: (rows: readonly UboShareholderInput[]) => UboSummationSummary
  readonly parseVerificationStatusPayload: (payload: unknown, nowMs?: number) => { ok: true; value: ResolvedVerificationCase } | { ok: false }
}

interface VerificationWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialContext?: VerificationWorkspaceContext
  readonly nowMs?: number
}

interface VerificationWorkbenchModule {
  readonly VerificationWorkbench: ComponentType<VerificationWorkbenchProps>
}

interface VerificationPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function loadVerificationModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(VERIFICATION_DIR, fileName))) as T
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') {
      out[key] = v
    } else if (Array.isArray(v)) {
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

function mustQuery<E extends Element>(container: ParentNode, selector: string): E {
  const found = container.querySelector<E>(selector)
  if (!found) throw new Error(`Expected element matching selector: ${selector}`)
  return found
}

function withIntl(locale: EnabledAdminLocale, children: ReactNode) {
  return h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
  })
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function pathnameOf(input: Parameters<typeof fetch>[0]): string {
  const raw = input instanceof Request ? input.url : String(input)
  return new URL(raw, 'https://admin.neutral-host.test').pathname
}

function methodOf(input: Parameters<typeof fetch>[0], init?: RequestInit): string {
  if (init?.method) return init.method.toUpperCase()
  if (input instanceof Request) return input.method.toUpperCase()
  return 'GET'
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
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

function setCheckbox(el: HTMLInputElement, checked: boolean): void {
  if (el.checked !== checked) {
    el.click()
  }
}

function selectFileOnInput(el: HTMLInputElement, file: File): void {
  Object.defineProperty(el, 'files', {
    value: [file],
    configurable: true,
  })
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('ADM-KYB-CASE-SCREENS · 企业验证 KYB 专页五阶段状态与 T0/T1/T2 能力对照工作台（UI-AU-11）', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    activeLocale = 'zh-CN'
    localStorage.clear()
    sessionStorage.clear()
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: RAW_TENANT_UUID,
      userId: RAW_OWNER_UUID,
    })
    demoGuardMock.mockReset().mockResolvedValue(false)
    fetchMock.mockReset().mockRejectedValue(new Error('Unexpected unmocked fetch request'))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ''
    localStorage.clear()
    sessionStorage.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountWorkbench(props: VerificationWorkbenchProps): Promise<void> {
    activeLocale = props.locale
    const { VerificationWorkbench } = await loadVerificationModule<VerificationWorkbenchModule>('verification-workbench.tsx')
    await act(async () => {
      root.render(withIntl(props.locale, h(VerificationWorkbench, { nowMs: FIXED_NOW_MS, ...props })))
    })
    await flushUi()
  }

  async function mountFullPage(locale: EnabledAdminLocale): Promise<HTMLElement> {
    activeLocale = locale
    const pageMod = await loadVerificationModule<VerificationPageModule>('page.tsx')
    const pageEl = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(pageEl.type).toBe(AppShell)
    expect(pageEl.props.current).toBe('/settings/verification')
    const shell = await AppShell(pageEl.props)
    await act(async () => {
      root.render(withIntl(locale, shell))
    })
    await flushUi()
    return mustQuery<HTMLElement>(host, 'main#main')
  }

  it('① 独占目录文件完整性、纯 RSC 模型边界、Tokens v2 零硬编码色值、MWG 结构与双语字典 100% 对称', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'verification-model.ts',
      'verification-workbench.tsx',
      'verification-tiers-table.tsx',
      'verification-submission-panel.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(VERIFICATION_DIR, file)), `缺少 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(VERIFICATION_DIR, 'verification-model.ts'), 'utf8')
    expect(modelSrc).not.toContain("'use client'")
    expect(modelSrc).not.toContain('"use client"')

    const errorSrc = readFileSync(join(VERIFICATION_DIR, 'error.tsx'), 'utf8')
    expect(errorSrc.trimStart().startsWith("'use client'") || errorSrc.trimStart().startsWith('"use client"')).toBe(true)

    const entries = readdirSync(VERIFICATION_DIR).filter((name) => /\.(ts|tsx|json)$/.test(name))
    for (const fileName of entries) {
      const raw = readFileSync(join(VERIFICATION_DIR, fileName), 'utf8')
      const code = fileName.endsWith('.json') ? raw : stripComments(raw)
      expect(code, `${fileName} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      if (fileName.endsWith('.ts') || fileName.endsWith('.tsx')) {
        expect(code, `${fileName} 禁止硬编码 rgb/hsl 或非语义色板`).not.toMatch(
          /\b(?:rgb|rgba|hsl|hsla)\s*\(|\b(?:bg-black|text-white|slate-\d+|gray-\d+|zinc-\d+|red-\d+|amber-\d+|yellow-\d+|green-\d+|emerald-\d+|blue-\d+|indigo-\d+)\b/,
        )
        expect(code, `${fileName} 禁止使用 100vw`).not.toMatch(/\b100vw\b/)
        expect(code, `${fileName} 禁止用 <ul>/<li> 包裹 checkbox 或 radio`).not.toMatch(/<li[^>]*>[\s\S]{0,180}type=["'](?:checkbox|radio)["']/)
      }
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(VERIFICATION_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(VERIFICATION_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    const leakedInternalRe =
      /\b(?:B-011|B-007|B-008|UI-AU-11|ADM-KYB-CASE-SCREENS|A4-\d+|matUnknown|kybwait|kybpending|kybmore|kybdeny)\b|本地草稿演练|本地模拟/
    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `messages.zh-CN.json:${k}`).not.toBe('')
      expect(v, `messages.zh-CN.json:${k} 不得泄漏内部编号`).not.toMatch(leakedInternalRe)
    }
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `messages.en.json:${k}`).not.toBe('')
      expect(v, `messages.en.json:${k} 不得残留中文`).not.toMatch(CJK_RE)
      expect(v, `messages.en.json:${k} 不得泄漏内部编号`).not.toMatch(leakedInternalRe)
    }
  })

  it('② loading.tsx 与 error.tsx 路由边界满足无障碍骨架屏、motion-reduce 与零敏感错误堆栈泄漏', async () => {
    const loadingMod = await loadVerificationModule<{ default: ComponentType }>('loading.tsx')
    await act(async () => {
      root.render(withIntl('zh-CN', h(loadingMod.default)))
    })
    await flushUi()
    const loadingSection = mustQuery<HTMLElement>(host, '[data-route-state="loading"]')
    expect(loadingSection.getAttribute('aria-busy')).toBe('true')
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    const resetSpy = vi.fn()
    const errorMod = await loadVerificationModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')
    const boom = Object.assign(new Error(`SENSITIVE_DB_URL postgres://secret ${RAW_TENANT_UUID}`), { digest: 'KYB_ERR_01' })
    await act(async () => {
      root.render(withIntl('zh-CN', h(errorMod.default, { error: boom, reset: resetSpy })))
    })
    await flushUi()

    const alertBox = mustQuery<HTMLElement>(host, '[role="alert"]')
    expect(alertBox.textContent).not.toContain('SENSITIVE_DB_URL')
    expect(alertBox.textContent).not.toContain('postgres://secret')
    expect(alertBox.textContent).not.toMatch(UUID_RE)
    const retryBtn = mustQuery<HTMLButtonElement>(alertBox, 'button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })

  it('③ 纯领域模型：UUID 脱敏、基点整数（10000 = 100.00%）零浮点误差校验、全状态分支解析与 matUnknown 零推断', async () => {
    const model = await loadVerificationModule<VerificationModelModule>('verification-model.ts')
    expect(model.TOTAL_UBO_BASIS_POINTS).toBe(10_000)

    // 1. UUID 脱敏
    expect(model.containsRawUuid(RAW_CASE_UUID)).toBe(true)
    const redactedCase = model.redactRawUuid(`案件 ${RAW_CASE_UUID} 需复核`, 'KYB')
    expect(redactedCase).not.toMatch(UUID_RE)
    expect(redactedCase).toMatch(/KYB-[A-Z0-9]{6}/)
    const ctx = model.buildDefaultVerificationContext({ rawTenantId: RAW_TENANT_UUID, rawUserId: RAW_OWNER_UUID })
    expect(ctx.workspaceRef).not.toMatch(UUID_RE)
    expect(ctx.accountRef).not.toMatch(UUID_RE)

    // 2. 基点整数解析与经典浮点陷阱求和（33.33 + 33.33 + 33.34 === 100.00%，19.99 + 30.01 + 50 === 100.00%）
    expect(model.parsePercentageToBasisPoints('19.99')).toEqual({ ok: true, basisPoints: 1999 })
    expect(model.parsePercentageToBasisPoints('100')).toEqual({ ok: true, basisPoints: 10_000 })
    expect(model.parsePercentageToBasisPoints('33.335').ok).toBe(false)
    expect(model.parsePercentageToBasisPoints('0').ok).toBe(false)
    expect(model.parsePercentageToBasisPoints('-10').ok).toBe(false)
    expect(model.parsePercentageToBasisPoints('100.01').ok).toBe(false)
    expect(model.formatBasisPointsToPercentage(1450)).toBe('14.50%')
    expect(model.formatBasisPointsToPercentage(10_000)).toBe('100.00%')

    const exactSum = model.summarizeUboShareholdings([
      { id: 'u1', fullName: 'Alice Chen', nationality: 'CN', residenceCountry: 'CN', sharePct: '33.33', isController: true },
      { id: 'u2', fullName: 'Bob Lim', nationality: 'SG', residenceCountry: 'SG', sharePct: '33.33', isController: false },
      { id: 'u3', fullName: 'Carol Wu', nationality: 'HK', residenceCountry: 'HK', sharePct: '33.34', isController: false },
    ])
    expect(exactSum.totalBasisPoints).toBe(10_000)
    expect(exactSum.deltaBasisPoints).toBe(0)
    expect(exactSum.isExactHundredPercent).toBe(true)
    expect(exactSum.status).toBe('EXACT_100')

    const underSum = model.summarizeUboShareholdings([
      { id: 'u1', fullName: 'Alice Chen', nationality: 'CN', residenceCountry: 'CN', sharePct: '85.5', isController: true },
    ])
    expect(underSum.totalBasisPoints).toBe(8550)
    expect(underSum.deltaBasisPoints).toBe(1450)
    expect(underSum.isExactHundredPercent).toBe(false)
    expect(underSum.status).toBe('UNDER_100')
    expect(underSum.formattedAbsDelta).toBe('14.50%')

    const overSum = model.summarizeUboShareholdings([
      { id: 'u1', fullName: 'Alice Chen', nationality: 'CN', residenceCountry: 'CN', sharePct: '60.00', isController: true },
      { id: 'u2', fullName: 'Bob Lim', nationality: 'SG', residenceCountry: 'SG', sharePct: '45.25', isController: false },
    ])
    expect(overSum.totalBasisPoints).toBe(10_525)
    expect(overSum.deltaBasisPoints).toBe(-525)
    expect(overSum.isExactHundredPercent).toBe(false)
    expect(overSum.status).toBe('OVER_100')
    expect(overSum.formattedAbsDelta).toBe('5.25%')

    // 3. 状态分支归一化与 matUnknown 原则
    const waitRes = model.parseVerificationStatusPayload(
      { case: null, prerequisitesMet: false, missingPrerequisites: ['FIRST_TOPUP_REQUIRED', 'LEGAL_TERMS_REQUIRED'] },
      FIXED_NOW_MS,
    )
    expect(waitRes.ok).toBe(true)
    if (waitRes.ok) {
      expect(waitRes.value.branch).toBe('kybwait')
      expect(waitRes.value.missingPrerequisites).toHaveLength(2)
    }

    const pendingRes = model.parseVerificationStatusPayload(
      { case: { status: 'IN_REVIEW', reviewRound: 2, appealUsed: false, nextReviewAt: '2026-12-18T10:00:00.000Z' } },
      FIXED_NOW_MS,
    )
    expect(pendingRes.ok && pendingRes.value.branch).toBe('kybpending')

    const appealedFromDbRes = model.parseVerificationStatusPayload(
      { case: { status: 'IN_REVIEW', reviewRound: 1, appealUsed: true, nextReviewAt: '2026-12-19T08:00:00.000Z' } },
      FIXED_NOW_MS,
    )
    expect(appealedFromDbRes.ok && appealedFromDbRes.value.branch).toBe('appealed')

    const denyOpenAppeal = model.parseVerificationStatusPayload(
      { case: { status: 'REJECTED', reviewRound: 1, appealUsed: false, nextReviewAt: null, rejectionCategory: 'ENTITY_MISMATCH' } },
      FIXED_NOW_MS,
    )
    expect(denyOpenAppeal.ok && denyOpenAppeal.value.branch).toBe('kybdeny')
    expect(denyOpenAppeal.ok && denyOpenAppeal.value.canSubmitAppeal).toBe(true)

    const denyClosedAppeal = model.parseVerificationStatusPayload(
      { case: { status: 'REJECTED', reviewRound: 1, appealUsed: true, nextReviewAt: null } },
      FIXED_NOW_MS,
    )
    expect(denyClosedAppeal.ok && denyClosedAppeal.value.canSubmitAppeal).toBe(false)

    const recheckDueRes = model.parseVerificationStatusPayload(
      { case: { status: 'APPROVED', reviewRound: 1, appealUsed: false, nextReviewAt: '2026-12-28T00:00:00.000Z' } },
      FIXED_NOW_MS,
    )
    expect(recheckDueRes.ok && recheckDueRes.value.branch).toBe('recheck')
    expect(recheckDueRes.ok && recheckDueRes.value.trustTier).toBe('T1')

    const trustFarFutureRes = model.parseVerificationStatusPayload(
      { case: { id: RAW_CASE_UUID, status: 'APPROVED', reviewRound: 1, appealUsed: false, nextReviewAt: '2027-11-01T00:00:00.000Z' } },
      FIXED_NOW_MS,
    )
    expect(trustFarFutureRes.ok).toBe(true)
    if (trustFarFutureRes.ok) {
      expect(trustFarFutureRes.value.branch).toBe('trust')
      expect(trustFarFutureRes.value.caseRef).not.toMatch(UUID_RE)
      // matUnknown 铁律：即便 APPROVED，未显式返回材料分项时全部为 UNKNOWN
      for (const slot of model.VERIFICATION_MATERIAL_SLOTS) {
        expect(trustFarFutureRes.value.materials[slot]).toBe('UNKNOWN')
      }
    }
  })

  it('④ page.tsx 会话守卫、未开通本地演示拦截与正式态 AppShell 零 UUID 透传', async () => {
    demoGuardMock.mockResolvedValueOnce(true)
    const demoPageMod = await loadVerificationModule<VerificationPageModule>('page.tsx')
    const demoEl = await demoPageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    const demoShell = await AppShell(demoEl.props)
    await act(async () => {
      root.render(withIntl('zh-CN', demoShell))
    })
    await flushUi()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(host.textContent).not.toMatch(UUID_RE)

    requireSessionMock.mockClear()
    demoGuardMock.mockResolvedValue(false)
    fetchMock.mockImplementation(async (input) => {
      const path = pathnameOf(input)
      if (path === '/api/merchant/kyb/status') {
        return jsonResponse({
          case: {
            id: RAW_CASE_UUID,
            status: 'IN_REVIEW',
            reviewRound: 2,
            appealUsed: false,
            nextReviewAt: '2026-12-18T10:30:00.000Z',
          },
        })
      }
      return jsonResponse({ items: [] })
    })

    const mainEl = await mountFullPage('zh-CN')
    expect(mainEl.querySelectorAll('h1')).toHaveLength(1)
    expect(mainEl.textContent).not.toMatch(UUID_RE)
    expect(mustQuery(mainEl, '[data-slot="verification-branch-panel"]').getAttribute('data-branch')).toBe('kybpending')
  })

  it('⑤ GET /api/merchant/kyb/status（no-store）401 / 403 / 503 诚实告警与一键重试恢复', async () => {
    let attempt = 0
    fetchMock.mockImplementation(async (input, init) => {
      expect(pathnameOf(input)).toBe('/api/merchant/kyb/status')
      expect(methodOf(input, init)).toBe('GET')
      expect(init?.cache ?? (input instanceof Request ? input.cache : undefined)).toBe('no-store')
      attempt += 1
      if (attempt === 1) return jsonResponse({ error: 'forbidden' }, 403)
      if (attempt === 2) return jsonResponse({ error: 'external_unavailable' }, 503)
      return jsonResponse({ case: { status: 'NOT_SUBMITTED', reviewRound: 1, appealUsed: false, nextReviewAt: null } })
    })

    await mountWorkbench({ locale: 'zh-CN' })
    const forbiddenAlert = mustQuery<HTMLElement>(host, '[role="alert"]')
    expect(forbiddenAlert.textContent).toMatch(/无权|所有者/)
    expect(host.querySelector('form[data-slot="kyb-submission-form"]')).toBeNull()

    // 切换到 503 验证重试恢复
    await act(async () => root.unmount())
    root = createRoot(host)
    await mountWorkbench({ locale: 'zh-CN' })
    const unavailableAlert = mustQuery<HTMLElement>(host, '[role="alert"]')
    expect(unavailableAlert.textContent).toMatch(/暂时无法|重试/)
    const retryBtn = mustQuery<HTMLButtonElement>(unavailableAlert, 'button[data-slot="kyb-retry-btn"]')
    expect(retryBtn.className).toContain('min-h-11')

    await act(async () => retryBtn.click())
    await flushUi()
    expect(mustQuery(host, '[data-slot="verification-branch-panel"]').getAttribute('data-branch')).toBe('kyb')
  })

  it('⑥ 多阶段状态分支（kybwait / kybpending / kybmore / appealed / recheck / case:null）与 matUnknown 零推断核验', async () => {
    const scenarios: ReadonlyArray<{
      readonly label: string
      readonly payload: unknown
      readonly expectedBranch: VerificationScreenBranch
      readonly assertDom: (panel: HTMLElement) => void
    }> = [
      {
        label: 'kybwait 前置条件未满足逐条列出缺项并锁止提审',
        payload: {
          case: null,
          prerequisitesMet: false,
          missingPrerequisites: ['FIRST_TOPUP_REQUIRED', 'LEGAL_TERMS_REQUIRED'],
        },
        expectedBranch: 'kybwait',
        assertDom: (panel) => {
          const items = panel.querySelectorAll('[data-slot="prerequisite-item"]')
          expect(items).toHaveLength(2)
          expect(panel.textContent).toMatch(/首次充值|协议/)
          expect(host.querySelector('form[data-slot="kyb-submission-form"]')).toBeNull()
        },
      },
      {
        label: 'kybpending 展示审核轮次与预计复核时间 nextReviewAt',
        payload: {
          case: {
            status: 'IN_REVIEW',
            reviewRound: 3,
            appealUsed: false,
            nextReviewAt: '2026-12-20T14:30:00.000Z',
          },
        },
        expectedBranch: 'kybpending',
        assertDom: (panel) => {
          expect(panel.textContent).toContain('3')
          expect(panel.textContent).toContain('2026-12-20 14:30 UTC')
          expect(host.querySelector('form[data-slot="kyb-submission-form"]')).toBeNull()
        },
      },
      {
        label: 'kybmore 逐条列出补件要求并开放补件表单',
        payload: {
          case: {
            status: 'NEEDS_INFO',
            reviewRound: 2,
            appealUsed: false,
            nextReviewAt: null,
            requiredItems: ['请重新上传加盖公章的最新营业执照彩色原件', `请补充关联单据 ${RAW_CASE_UUID} 的受益人常住地证明`],
            supplementNote: '证照登记地址与填报信息不一致',
          },
        },
        expectedBranch: 'kybmore',
        assertDom: (panel) => {
          const items = panel.querySelectorAll('[data-slot="supplement-item"]')
          expect(items).toHaveLength(2)
          expect(panel.textContent).toContain('加盖公章的最新营业执照')
          expect(panel.textContent).toContain('证照登记地址与填报信息不一致')
          expect(panel.textContent).not.toMatch(UUID_RE)
          expect(host.querySelector('form[data-slot="kyb-submission-form"]')).not.toBeNull()
        },
      },
      {
        label: 'appealed 申诉已提交等待人工合规复核',
        payload: {
          case: {
            status: 'IN_REVIEW',
            reviewRound: 1,
            appealUsed: true,
            nextReviewAt: '2026-12-21T09:00:00.000Z',
          },
        },
        expectedBranch: 'appealed',
        assertDom: (panel) => {
          expect(panel.textContent).toMatch(/申诉|人工/)
          expect(panel.textContent).toContain('2026-12-21 09:00 UTC')
          expect(host.querySelector('form[data-slot="kyb-appeal-form"]')).toBeNull()
        },
      },
      {
        label: 'recheck 定期复核提醒并支持展开复核资料更新',
        payload: {
          case: {
            status: 'APPROVED',
            reviewRound: 1,
            appealUsed: false,
            nextReviewAt: '2026-12-25T00:00:00.000Z',
          },
        },
        expectedBranch: 'recheck',
        assertDom: (panel) => {
          expect(panel.textContent).toMatch(/定期复核|年度复核|复核/)
          expect(panel.textContent).toContain('2026-12-25 00:00 UTC')
        },
      },
      {
        label: 'case:null 明示尚无案件记录而不谎称材料已提交',
        payload: { case: null },
        expectedBranch: 'kyb',
        assertDom: (panel) => {
          expect(panel.textContent).toMatch(/尚无|未创建|暂无/)
        },
      },
    ]

    for (const scenario of scenarios) {
      fetchMock.mockReset().mockResolvedValue(jsonResponse(scenario.payload))
      await act(async () => root.unmount())
      root = createRoot(host)
      await mountWorkbench({ locale: 'zh-CN' })

      const branchPanel = mustQuery<HTMLElement>(host, '[data-slot="verification-branch-panel"]')
      expect(branchPanel.getAttribute('data-branch'), scenario.label).toBe(scenario.expectedBranch)
      scenario.assertDom(branchPanel)

      // matUnknown 核验：服务端未返回单项材料结论时，4 项材料卡片全部必须为 UNKNOWN 且不出现“已提交/已通过/已拒绝”推断词
      const matItems = host.querySelectorAll<HTMLElement>('[data-slot="material-item"]')
      expect(matItems).toHaveLength(4)
      for (const item of matItems) {
        expect(item.getAttribute('data-material-status'), scenario.label).toBe('UNKNOWN')
        expect(item.textContent).toContain('未提供单项进度')
        expect(item.textContent).not.toMatch(/已提交|已通过|已拒绝|已核验/)
      }
    }
  })

  it('⑦ kybdeny 拒绝原因类别展示与申诉门控（appealUsed=true 严禁申诉；appealUsed=false 支持校验、501 诚实降级与 201 流转 appealed）', async () => {
    // 1. appealUsed === true：严禁渲染申诉表单
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        case: {
          status: 'REJECTED',
          reviewRound: 1,
          appealUsed: true,
          nextReviewAt: null,
          rejectionCategory: 'ENTITY_MISMATCH',
        },
      }),
    )
    await mountWorkbench({ locale: 'zh-CN' })
    const closedDenyPanel = mustQuery<HTMLElement>(host, '[data-slot="verification-branch-panel"][data-branch="kybdeny"]')
    expect(closedDenyPanel.textContent).toMatch(/主体信息不一致|登记信息/)
    expect(closedDenyPanel.textContent).toMatch(/已用尽|已使用|一次/)
    expect(host.querySelector('form[data-slot="kyb-appeal-form"]')).toBeNull()

    // 2. appealUsed === false：渲染申诉表单，拦截空提交 -> 501 诚实降级 -> 201 成功流转 appealed
    let appealHttpStatus = 501
    fetchMock.mockReset().mockImplementation(async (input, init) => {
      const path = pathnameOf(input)
      if (path === '/api/merchant/kyb/status') {
        return jsonResponse({
          case: {
            status: 'REJECTED',
            reviewRound: 1,
            appealUsed: false,
            nextReviewAt: null,
            rejectionCategory: 'UBO_INCOMPLETE',
          },
        })
      }
      if (path === '/api/merchant/kyb/appeals' && methodOf(input, init) === 'POST') {
        if (appealHttpStatus === 501) {
          return jsonResponse({ error: 'not_implemented' }, 501)
        }
        return jsonResponse(
          {
            appealId: RAW_APPEAL_UUID,
            submittedAt: '2026-12-16T12:15:00.000Z',
            status: 'IN_REVIEW',
          },
          201,
        )
      }
      throw new Error(`Unexpected request: ${path}`)
    })

    await act(async () => root.unmount())
    root = createRoot(host)
    await mountWorkbench({ locale: 'zh-CN' })

    const appealForm = mustQuery<HTMLFormElement>(host, 'form[data-slot="kyb-appeal-form"]')
    const reasonInput = mustQuery<HTMLTextAreaElement>(appealForm, 'textarea[name="appealReason"]')
    const evidenceInput = mustQuery<HTMLInputElement>(appealForm, 'input[name="evidenceSummary"]')
    const truthCheck = mustQuery<HTMLInputElement>(appealForm, 'input[name="truthfulnessConfirmed"]')
    expect(reasonInput.getAttribute('aria-invalid')).toBe('false')

    // 空提交零 POST 请求
    await act(async () => {
      appealForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(reasonInput.getAttribute('aria-invalid')).toBe('true')

    // 填写有效申诉内容，先触发 501 诚实降级
    await act(async () => {
      setInputValue(reasonInput, '已向商事登记机关调取最新股东名册与实际控制人公证文件，股权结构清晰完整。')
      setInputValue(evidenceInput, '最新章程与股东名册公证件（编号 HK-2026-9981）')
      setCheckbox(truthCheck, true)
    })
    await act(async () => {
      appealForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(mustQuery(host, '[data-slot="verification-branch-panel"]').getAttribute('data-branch')).toBe('kybdeny')
    const unreadyAlert = mustQuery<HTMLElement>(host, '[data-slot="appeal-endpoint-unready"][role="alert"]')
    expect(unreadyAlert.textContent).toMatch(/未就绪|未接入|暂未开通/)

    // 后端接通返回 201：流转到 appealed 且脱敏 appealId
    appealHttpStatus = 201
    await act(async () => {
      appealForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    const appealedPanel = mustQuery<HTMLElement>(host, '[data-slot="verification-branch-panel"][data-branch="appealed"]')
    expect(appealedPanel.textContent).toMatch(/申诉已提交|人工/)
    expect(appealedPanel.textContent).not.toMatch(UUID_RE)
    expect(appealedPanel.textContent).toMatch(/APL-[A-Z0-9]{6}/)
    expect(host.querySelector('form[data-slot="kyb-appeal-form"]')).toBeNull()
  })

  it('⑧ T0 / T1 / T2 能力分级对照表（Access/tiers）覆盖四维能力差异、桌面语义化表格与 390px 卡片化', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        case: {
          status: 'APPROVED',
          reviewRound: 1,
          appealUsed: false,
          nextReviewAt: '2027-10-01T00:00:00.000Z',
        },
      }),
    )

    await mountWorkbench({ locale: 'zh-CN' })

    const table = mustQuery<HTMLTableElement>(host, 'table[data-slot="tiers-comparison-table"]')
    expect(table.querySelector('caption')?.textContent?.trim().length).toBeGreaterThan(0)
    const colHeaders = Array.from(table.querySelectorAll('thead th[scope="col"]')).map((el) => el.textContent ?? '')
    expect(colHeaders.some((t) => t.includes('T0'))).toBe(true)
    expect(colHeaders.some((t) => t.includes('T1'))).toBe(true)
    expect(colHeaders.some((t) => t.includes('T2'))).toBe(true)

    const rowHeaders = Array.from(table.querySelectorAll('tbody th[scope="row"]')).map((el) => el.textContent ?? '')
    expect(rowHeaders).toHaveLength(4)
    expect(rowHeaders.join(' | ')).toMatch(/域名/)
    expect(rowHeaders.join(' | ')).toMatch(/社媒|发帖/)
    expect(rowHeaders.join(' | ')).toMatch(/收款/)
    expect(rowHeaders.join(' | ')).toMatch(/单笔限额|限额/)

    const mobileCards = host.querySelectorAll<HTMLElement>('[data-slot="tier-mobile-card"]')
    expect(mobileCards).toHaveLength(3)
    const t1Card = mustQuery<HTMLElement>(host, '[data-slot="tier-mobile-card"][data-tier="T1"]')
    expect(t1Card.getAttribute('data-tier-active')).toBe('true')
  })

  it('⑨ UBO 受益人持股基点精确求和（!== 10000 实时 role="alert" 差额提示并禁用提交）与 B-011 人工审核队列诚实回执', async () => {
    let submissionHttpStatus = 501
    const capturedBodies: unknown[] = []

    fetchMock.mockImplementation(async (input, init) => {
      const path = pathnameOf(input)
      if (path === '/api/merchant/kyb/status') {
        return jsonResponse({
          case: {
            status: 'NOT_SUBMITTED',
            reviewRound: 1,
            appealUsed: false,
            nextReviewAt: null,
          },
        })
      }
      if (path === '/api/merchant/kyb/submissions' && methodOf(input, init) === 'POST') {
        capturedBodies.push(JSON.parse(String(init?.body ?? '{}')))
        if (submissionHttpStatus === 501) {
          return jsonResponse({ error: 'not_implemented' }, 501)
        }
        return jsonResponse(
          {
            submissionId: RAW_SUBMISSION_UUID,
            submittedAt: '2026-12-16T12:30:00.000Z',
            reviewMode: 'MANUAL_QUEUE',
          },
          201,
        )
      }
      throw new Error(`Unexpected fetch path: ${path}`)
    })

    await mountWorkbench({ locale: 'zh-CN' })

    const form = mustQuery<HTMLFormElement>(host, 'form[data-slot="kyb-submission-form"]')
    const submitBtn = mustQuery<HTMLButtonElement>(form, 'button[data-slot="kyb-submit-btn"]')

    // 默认 1 行尚未满足 100.00%，按钮必须严格 disabled 且显示 role="alert" 差额提示
    const firstUboPct = mustQuery<HTMLInputElement>(form, 'input[data-ubo-field="sharePct"]')
    await act(async () => {
      setInputValue(firstUboPct, '65.25')
    })
    await flushUi()

    expect(submitBtn.disabled).toBe(true)
    const underAlert = mustQuery<HTMLElement>(form, '[data-slot="ubo-sum-alert"][role="alert"]')
    expect(underAlert.textContent).toContain('34.75%')

    // 新增第 2、第 3 位受益人：先测试超出 100.00%（65.25 + 40.00 = 105.25%，超出 5.25%）
    const addUboBtn = mustQuery<HTMLButtonElement>(form, 'button[data-slot="ubo-add-btn"]')
    await act(async () => addUboBtn.click())
    await flushUi()

    let uboRows = Array.from(form.querySelectorAll<HTMLElement>('[data-slot="ubo-row"]'))
    expect(uboRows).toHaveLength(2)
    const secondRow = uboRows[1]
    if (!secondRow) throw new Error('Expected second UBO row')
    await act(async () => {
      setInputValue(mustQuery<HTMLInputElement>(secondRow, 'input[data-ubo-field="sharePct"]'), '40.00')
    })
    await flushUi()

    expect(submitBtn.disabled).toBe(true)
    const overAlert = mustQuery<HTMLElement>(form, '[data-slot="ubo-sum-alert"][role="alert"]')
    expect(overAlert.textContent).toContain('5.25%')

    // 尝试强行触发 submit 事件，必须被基点守卫拦截（0 次 POST）
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(capturedBodies).toHaveLength(0)

    // 新增第 3 位受益人并输入经典十进制三分股权：33.33% + 33.33% + 33.34% = 10000 bps (100.00%)
    await act(async () => addUboBtn.click())
    await flushUi()
    uboRows = Array.from(form.querySelectorAll<HTMLElement>('[data-slot="ubo-row"]'))
    expect(uboRows).toHaveLength(3)

    const pctTuple = ['33.33', '33.33', '33.34'] as const
    const nameTuple = ['陈明远', '林志豪', '吴雅琪'] as const
    await act(async () => {
      uboRows.forEach((row, idx) => {
        setInputValue(mustQuery<HTMLInputElement>(row, 'input[data-ubo-field="fullName"]'), nameTuple[idx] ?? '')
        setSelectValue(mustQuery<HTMLSelectElement>(row, 'select[data-ubo-field="nationality"]'), 'CN')
        setSelectValue(mustQuery<HTMLSelectElement>(row, 'select[data-ubo-field="residenceCountry"]'), 'CN')
        setInputValue(mustQuery<HTMLInputElement>(row, 'input[data-ubo-field="sharePct"]'), pctTuple[idx] ?? '')
      })
    })
    await flushUi()

    expect(form.querySelector('[data-slot="ubo-sum-alert"]')).toBeNull()
    expect(mustQuery(form, '[data-slot="ubo-sum-summary"]').textContent).toContain('100.00%')
    expect(submitBtn.disabled).toBe(false)

    // 填写其余企业主体字段与有效证照文件
    await act(async () => {
      setInputValue(mustQuery<HTMLInputElement>(form, 'input[name="legalName"]'), '深圳市远航精密制造有限公司')
      setSelectValue(mustQuery<HTMLSelectElement>(form, 'select[name="countryRegion"]'), 'CN')
      setInputValue(mustQuery<HTMLInputElement>(form, 'input[name="registrationNumber"]'), '91440300MA5FX8892K')
      setInputValue(mustQuery<HTMLInputElement>(form, 'input[name="legalRepresentative"]'), '陈明远')
      setInputValue(mustQuery<HTMLTextAreaElement>(form, 'textarea[name="registeredAddress"]'), '广东省深圳市南山区粤海街道高新南一道 18 号')
      selectFileOnInput(
        mustQuery<HTMLInputElement>(form, 'input[name="licenseFile"]'),
        new File([new Uint8Array(2048)], 'business-license.pdf', { type: 'application/pdf' }),
      )
      setCheckbox(mustQuery<HTMLInputElement>(form, 'input[name="uboDeclaration"]'), true)
    })
    await flushUi()

    // 第一次提交：501 接口未就绪 -> 诚实提示，绝不伪造自动通过
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(capturedBodies).toHaveLength(1)
    expect((capturedBodies[0] as { totalBasisPoints: number }).totalBasisPoints).toBe(10_000)

    const unreadyBox = mustQuery<HTMLElement>(host, '[data-slot="kyb-endpoint-unready"][role="alert"]')
    expect(unreadyBox.textContent).toMatch(/未就绪|未接入|暂未开通/)
    expect(host.textContent).not.toContain('已解锁 T1')

    // 第二次提交：201 返回回执 -> 明确标注“已进入人工审核队列”且脱敏 UUID，绝不伪造自动通过
    submissionHttpStatus = 201
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(capturedBodies).toHaveLength(2)
    const manualReceipt = mustQuery<HTMLElement>(host, '[data-slot="kyb-manual-queue-receipt"][role="status"]')
    expect(manualReceipt.textContent).toContain('已进入人工审核队列')
    expect(manualReceipt.textContent).not.toMatch(UUID_RE)
    expect(manualReceipt.textContent).toMatch(/SUB-[A-Z0-9]{6}/)
  })

  it('⑩ 英文（en）全流程零中文残留与全交互控件 min-h-11（>=44px）核验', async () => {
    fetchMock.mockImplementation(async (input, init) => {
      const path = pathnameOf(input)
      if (path === '/api/merchant/kyb/status') {
        return jsonResponse({
          case: {
            status: 'NEEDS_INFO',
            reviewRound: 2,
            appealUsed: false,
            nextReviewAt: '2026-12-19T16:00:00.000Z',
            requiredItems: ['Upload a high-resolution color scan of the stamped certificate'],
          },
        })
      }
      if (path === '/api/merchant/kyb/submissions' && methodOf(input, init) === 'POST') {
        return jsonResponse({ submissionId: RAW_SUBMISSION_UUID, submittedAt: '2026-12-16T12:45:00.000Z' }, 201)
      }
      throw new Error(`Unexpected path: ${path}`)
    })

    await mountWorkbench({ locale: 'en' })
    expect(host.textContent).not.toMatch(CJK_RE)
    expect(host.textContent).not.toMatch(UUID_RE)

    // 校验所有按钮、链接、下拉框和文本输入框均具备 min-h-11 触控高度
    const controls = host.querySelectorAll<HTMLElement>(
      'button, a[href], select, textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="file"])',
    )
    expect(controls.length).toBeGreaterThan(8)
    for (const el of controls) {
      expect(el.className, `控件缺少 min-h-11: ${el.tagName} ${el.getAttribute('name') ?? el.textContent}`).toContain('min-h-11')
    }
  })
})
