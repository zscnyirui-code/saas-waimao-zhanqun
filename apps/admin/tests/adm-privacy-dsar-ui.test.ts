// @vitest-environment happy-dom
// ADM-PRIVACY-DSAR-UI（J2-03 测试先行与一次性锁定）：
// 1. 独占路径 apps/admin/src/app/settings/privacy-dsar/** 完备性、纯同构模型零 'use client'、Tokens v2 零硬编码色值/零 100vw、
//    原生 <dialog> + showModal() + aria-labelledby 零冗余 role="dialog"/aria-modal、中英双语键集 100% 递归对称与零内部编号泄露；
// 2. 四类数据主体请求菜单与发起流程（lookup / portability / rectification / erasure）+「暂不处理」取消返回零请求；
// 3. 所有者专属权限硬门禁：仅 owner 可发起 erasure 删除请求（非 owner 或 403 展示清晰 forbidden 说明且 0 写请求），
//    并显著提示「提交后享有 90 天冷静恢复期，90 天内可撤回恢复」；
// 4. 高敏操作（portability 与 erasure）原生 <dialog> 6 位动态码二次验证门禁：未通过或取消验证严格拦截且 0 次 POST /api/privacy/requests 发出；
// 5. 请求列表与详情五态（pending 倒计时、ready 签名下载与显式过期时间、partial 未含数据类别与原因、legal_hold 禁用擦除并指向 /legal-hold、
//    denied 合规拒绝理由），同时覆盖 501/404 未接入诚实态（绝不写死“历史导出任务 0 条”）与 500 重试态；
// 6. RSC page.tsx / loading.tsx / error.tsx 路由边界、36 位 UUID 全量脱敏、触控目标 min-h-11（>=44px）与 1440 桌面表格 + 390 移动卡片零横向溢出。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppShell } from '@/components/app-shell'

const { requireSessionMock, isUnprovisionedLocalDemoSessionMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  isUnprovisionedLocalDemoSessionMock: vi.fn(),
}))

vi.mock('@/server/session', () => ({
  requireSession: requireSessionMock,
}))
vi.mock('@/server/demo-workspace-guard', () => ({
  isUnprovisionedLocalDemoSession: isUnprovisionedLocalDemoSessionMock,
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
const ROUTE_DIR = resolve(HERE, '../src/app/settings/privacy-dsar')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const TENANT_UUID = '11111111-2222-4333-8444-555555555511'
const USER_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee22'
const REQUEST_UUID_PENDING = '33333333-4444-4555-8666-777777777701'
const REQUEST_UUID_READY = '33333333-4444-4555-8666-777777777702'
const REQUEST_UUID_PARTIAL = '33333333-4444-4555-8666-777777777703'
const REQUEST_UUID_HOLD = '33333333-4444-4555-8666-777777777704'
const REQUEST_UUID_DENIED = '33333333-4444-4555-8666-777777777705'

type DsarRequestKind = 'lookup' | 'portability' | 'rectification' | 'erasure'
type DsarActorRole = 'owner' | 'admin' | 'editor' | 'sales' | 'finance' | 'viewer'
type DsarCollectionStatus = 'ready' | 'unconnected' | 'forbidden' | 'load_error'
type DsarLifecycleStatus = 'pending' | 'ready' | 'partial' | 'legal_hold' | 'denied'
type DsarExportFormat = 'json' | 'csv' | 'zip'

interface DsarAccountSummary {
  readonly workspaceShortRef: string
  readonly accountShortRef: string
  readonly actorRole: DsarActorRole
  readonly scopeKey: string
}

interface DsarExcludedCategory {
  readonly category: string
  readonly reason: string
}

interface DsarRequestRecord {
  readonly requestId: string
  readonly displayRef: string
  readonly kind: DsarRequestKind
  readonly status: DsarLifecycleStatus
  readonly createdAtIso: string | null
  readonly updatedAtIso: string | null
  readonly summaryNote: string | null
  readonly statutoryDays: number
  readonly dueAtIso: string | null
  readonly downloadUrl: string | null
  readonly downloadExpiresAtIso: string | null
  readonly exportFormat: DsarExportFormat | null
  readonly completedCategories: readonly string[]
  readonly excludedCategories: readonly DsarExcludedCategory[]
  readonly legalHoldReason: string | null
  readonly legalHoldHref: '/legal-hold'
  readonly denialReason: string | null
  readonly denialRegulationRef: string | null
  readonly recoveryWindowDays: number
  readonly recoveryDeadlineIso: string | null
}

interface DsarCollectionSnapshot {
  readonly status: DsarCollectionStatus
  readonly actorRole: DsarActorRole
  readonly legalHoldActive: boolean
  readonly items: readonly DsarRequestRecord[]
}

type DsarDetailSnapshot =
  | { readonly status: 'ready'; readonly record: DsarRequestRecord }
  | { readonly status: 'unconnected' | 'forbidden' | 'load_error'; readonly record: null }

type StepUpValidationResult = { readonly ok: true; readonly code: string } | { readonly ok: false; readonly reason: 'REQUIRED' | 'INVALID_SIX_DIGITS' }

type RectificationValidationResult =
  | { readonly ok: true; readonly targetField: string; readonly proposedCorrection: string }
  | { readonly ok: false; readonly field: 'targetField' | 'proposedCorrection' }

interface PrivacyDsarModelModule {
  readonly PRIVACY_DSAR_API_ENDPOINTS: {
    readonly requests: string
    readonly requestDetail: (requestId: string) => string
  }
  readonly DSAR_REQUEST_KINDS: readonly DsarRequestKind[]
  readonly DSAR_LIFECYCLE_STATUSES: readonly DsarLifecycleStatus[]
  readonly ERASURE_RECOVERY_WINDOW_DAYS: number
  readonly DEFAULT_STATUTORY_SLA_DAYS: number
  readonly MAX_STEP_UP_ATTEMPTS: number
  readonly LEGAL_HOLD_ROUTE: '/legal-hold'
  readonly containsRawUuid: (value: string) => boolean
  readonly toShortDsarRef: (rawId: string, prefix?: 'ORG' | 'ACT' | 'DSR' | 'REF') => string
  readonly redactRawUuids: (value: string, prefix?: 'ORG' | 'ACT' | 'DSR' | 'REF') => string
  readonly parseDsarActorRole: (raw: unknown, fallback?: DsarActorRole) => DsarActorRole
  readonly canInitiateErasure: (role: DsarActorRole) => boolean
  readonly requiresStepUpVerification: (kind: DsarRequestKind) => boolean
  readonly buildDsarAccountSummary: (input: {
    readonly rawTenantId: string
    readonly rawUserId: string
    readonly actorRole?: DsarActorRole
    readonly locale?: string
  }) => DsarAccountSummary
  readonly validateSixDigitStepUpCode: (raw: string) => StepUpValidationResult
  readonly evaluateStepUpLockout: (failedAttempts: number, httpStatus?: number) => { readonly locked: boolean; readonly remainingAttempts: number }
  readonly validateRectificationInput: (input: { readonly targetField: string; readonly proposedCorrection: string }) => RectificationValidationResult
  readonly computeRemainingDays: (dueAtIso: string | null, nowMs?: number, fallbackDays?: number) => number
  readonly isDownloadExpired: (expiresAtIso: string | null, nowMs?: number) => boolean
  readonly formatDsarTimestamp: (iso: string | null, locale: EnabledAdminLocale) => string | null
  readonly normalizeDsarRecord: (raw: unknown, indexHint?: number) => DsarRequestRecord | null
  readonly resolveDsarCollectionFromHttp: (httpStatus: number, payload: unknown, fallbackRole?: DsarActorRole) => DsarCollectionSnapshot
  readonly resolveDsarDetailFromHttp: (httpStatus: number, payload: unknown) => DsarDetailSnapshot
}

interface PrivacyDsarWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly accountSummary: DsarAccountSummary
  readonly initialCollection?: DsarCollectionSnapshot | null
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly nowMs?: number
}

interface PrivacyDsarWorkbenchModule {
  readonly PrivacyDsarWorkbench: ComponentType<PrivacyDsarWorkbenchProps>
}

interface PrivacyDsarPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function importRouteModule<T>(relFile: string): Promise<T> {
  const abs = resolve(ROUTE_DIR, relFile)
  return (await import(/* @vite-ignore */ abs)) as T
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

function collectSourceFiles(dir: string): string[] {
  const results: string[] = []
  if (!existsSync(dir)) return results
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) results.push(...collectSourceFiles(abs))
    else if (entry.isFile()) results.push(abs)
  }
  return results
}

function setNativeControlValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value')
  if (descriptor?.set) {
    descriptor.set.call(el, value)
  } else {
    el.value = value
  }
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function toggleNativeCheckbox(el: HTMLInputElement, checked: boolean) {
  if (el.checked !== checked) {
    el.click()
  }
}

function jsonResponse(status: number, body: unknown, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      ...extraHeaders,
    },
  })
}

const OWNER_SUMMARY: DsarAccountSummary = {
  workspaceShortRef: 'ORG-11115511',
  accountShortRef: 'ACT-AAAAEE22',
  actorRole: 'owner',
  scopeKey: 'ORG-11115511:ACT-AAAAEE22:owner:zh-CN',
}

const ADMIN_SUMMARY: DsarAccountSummary = {
  workspaceShortRef: 'ORG-11115511',
  accountShortRef: 'ACT-AAAAEE22',
  actorRole: 'admin',
  scopeKey: 'ORG-11115511:ACT-AAAAEE22:admin:zh-CN',
}

const FIXED_NOW_MS = Date.parse('2026-12-17T12:00:00.000Z')

describe('ADM-PRIVACY-DSAR-UI · 商户后台数据主体请求四类办理、二次验证、法律保留阻断与 90 天恢复期专页', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: TENANT_UUID,
      userId: USER_UUID,
    })
    isUnprovisionedLocalDemoSessionMock.mockReset().mockResolvedValue(false)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountWithIntl(locale: EnabledAdminLocale, node: ReactNode) {
    activeLocale = locale
    await act(async () =>
      root.render(
        h(
          NextIntlClientProvider,
          {
            locale,
            messages: MESSAGES[locale],
            timeZone: 'UTC',
          },
          node,
        ),
      ),
    )
  }

  it('1. 独占路径文件齐全、纯同构模型无 use client、Tokens v2 零硬编码色值/零 100vw、原生 <dialog> 零冗余 ARIA 且双语键集 100% 对称无内部编号', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'privacy-dsar-model.ts',
      'privacy-dsar-dialogs.tsx',
      'privacy-dsar-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const rel of requiredFiles) {
      expect(existsSync(resolve(ROUTE_DIR, rel)), `缺少文件 ${rel}`).toBe(true)
    }

    const modelSrc = readFileSync(resolve(ROUTE_DIR, 'privacy-dsar-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)
    expect(modelSrc).not.toMatch(/from\s+['"]node:/)

    const errorSrc = readFileSync(resolve(ROUTE_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const codeFiles = collectSourceFiles(ROUTE_DIR).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
    expect(codeFiles.length).toBeGreaterThanOrEqual(6)

    for (const abs of codeFiles) {
      const content = readFileSync(abs, 'utf8')
      expect(content, `${abs} 禁止硬编码十六进制色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${abs} 禁止硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(content, `${abs} 禁止任意像素或 rem 字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(content, `${abs} 禁止 100vw / w-screen 导致横向溢出`).not.toMatch(/\b100vw\b|\bw-screen\b/)
      expect(content, `${abs} 禁止硬编码外部 http(s) 域名`).not.toMatch(/https?:\/\//i)
    }

    const dialogsSrc = readFileSync(resolve(ROUTE_DIR, 'privacy-dsar-dialogs.tsx'), 'utf8')
    expect(dialogsSrc).toContain('<dialog')
    expect(dialogsSrc).toContain('showModal(')
    expect(dialogsSrc).toContain('aria-labelledby')
    expect(dialogsSrc).not.toMatch(/role\s*=\s*['"]dialog['"]/)
    expect(dialogsSrc).not.toMatch(/aria-modal\s*=/)

    const zhFlat = flattenStrings(JSON.parse(readFileSync(resolve(ROUTE_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(resolve(ROUTE_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThan(50)

    const forbiddenSpecRe =
      /\b(?:UI-DX-04|UI-DK-00|F08|DSARPEND|DSARDENY|OX01|B-010|D42|L09|L12|R3|I1|O11|A3-15|A3-06|A3-04|B2-07|B2-05|B2-06|C9-04|C9-05)\b|历史导出任务\s*0\s*条|不展示写死假数|本地预览模拟|就绪（模拟）|演示|模拟|\bdemo\b/i

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en#${key} 不得为空`).not.toBe('')
      expect(val, `en#${key} 英文文案不得残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(val, `en#${key} 不得泄露内部规格代号或假数据文案`).not.toMatch(forbiddenSpecRe)
    }
    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN#${key} 不得为空`).not.toBe('')
      expect(val, `zh-CN#${key} 不得泄露内部规格代号或假数据文案`).not.toMatch(forbiddenSpecRe)
    }
  })

  it('2. 纯同构领域模型：四类请求权限与二次验证判定、五态详情归一、90 天恢复期、剩余天数计算与 36 位 UUID 全量脱敏', async () => {
    const model = await importRouteModule<PrivacyDsarModelModule>('privacy-dsar-model.ts')

    expect(model.PRIVACY_DSAR_API_ENDPOINTS.requests).toBe('/api/privacy/requests')
    expect(model.PRIVACY_DSAR_API_ENDPOINTS.requestDetail('req_99')).toBe('/api/privacy/requests/req_99')
    expect(model.DSAR_REQUEST_KINDS).toEqual(['lookup', 'portability', 'rectification', 'erasure'])
    expect(model.DSAR_LIFECYCLE_STATUSES).toEqual(['pending', 'ready', 'partial', 'legal_hold', 'denied'])
    expect(model.ERASURE_RECOVERY_WINDOW_DAYS).toBe(90)
    expect(model.DEFAULT_STATUTORY_SLA_DAYS).toBe(30)
    expect(model.MAX_STEP_UP_ATTEMPTS).toBe(5)
    expect(model.LEGAL_HOLD_ROUTE).toBe('/legal-hold')

    // 二次验证与 owner 权限矩阵
    expect(model.requiresStepUpVerification('lookup')).toBe(false)
    expect(model.requiresStepUpVerification('rectification')).toBe(false)
    expect(model.requiresStepUpVerification('portability')).toBe(true)
    expect(model.requiresStepUpVerification('erasure')).toBe(true)

    expect(model.canInitiateErasure('owner')).toBe(true)
    for (const nonOwner of ['admin', 'editor', 'sales', 'finance', 'viewer'] as const) {
      expect(model.canInitiateErasure(nonOwner)).toBe(false)
    }
    expect(model.parseDsarActorRole('OWNER')).toBe('owner')
    expect(model.parseDsarActorRole('READ_ONLY')).toBe('viewer')

    // UUID 脱敏
    expect(model.containsRawUuid(`req=${REQUEST_UUID_READY}`)).toBe(true)
    const redacted = model.redactRawUuids(`tenant=${TENANT_UUID} user=${USER_UUID} req=${REQUEST_UUID_PENDING}`, 'DSR')
    expect(redacted).not.toMatch(RAW_UUID_RE)

    const summary = model.buildDsarAccountSummary({
      rawTenantId: TENANT_UUID,
      rawUserId: USER_UUID,
      actorRole: 'owner',
      locale: 'zh-CN',
    })
    expect(summary.workspaceShortRef).not.toMatch(RAW_UUID_RE)
    expect(summary.accountShortRef).not.toMatch(RAW_UUID_RE)
    expect(summary.scopeKey).not.toMatch(RAW_UUID_RE)

    // 6 位动态码与更正字段校验
    expect(model.validateSixDigitStepUpCode('')).toEqual({ ok: false, reason: 'REQUIRED' })
    expect(model.validateSixDigitStepUpCode('12a456')).toEqual({ ok: false, reason: 'INVALID_SIX_DIGITS' })
    expect(model.validateSixDigitStepUpCode('007812')).toEqual({ ok: true, code: '007812' })
    expect(model.evaluateStepUpLockout(4, 401)).toEqual({ locked: false, remainingAttempts: 1 })
    expect(model.evaluateStepUpLockout(5, 401)).toEqual({ locked: true, remainingAttempts: 0 })
    expect(model.evaluateStepUpLockout(1, 429)).toEqual({ locked: true, remainingAttempts: 4 })

    expect(model.validateRectificationInput({ targetField: ' ', proposedCorrection: 'New Co.' })).toEqual({
      ok: false,
      field: 'targetField',
    })
    expect(model.validateRectificationInput({ targetField: '企业英文名', proposedCorrection: ' ' })).toEqual({
      ok: false,
      field: 'proposedCorrection',
    })
    expect(model.validateRectificationInput({ targetField: '企业英文名', proposedCorrection: 'Harbor Industrial Ltd.' })).toEqual({
      ok: true,
      targetField: '企业英文名',
      proposedCorrection: 'Harbor Industrial Ltd.',
    })

    // 倒计时与下载过期计算
    expect(model.computeRemainingDays('2026-12-27T12:00:00.000Z', FIXED_NOW_MS)).toBe(10)
    expect(model.computeRemainingDays('2026-12-10T12:00:00.000Z', FIXED_NOW_MS)).toBe(0)
    expect(model.isDownloadExpired('2026-12-24T12:00:00.000Z', FIXED_NOW_MS)).toBe(false)
    expect(model.isDownloadExpired('2026-12-16T12:00:00.000Z', FIXED_NOW_MS)).toBe(true)

    // HTTP 集合与详情五态归一
    expect(model.resolveDsarCollectionFromHttp(403, {}).status).toBe('forbidden')
    expect(model.resolveDsarCollectionFromHttp(501, { items: [{ id: 'fake' }] }).status).toBe('unconnected')
    expect(model.resolveDsarCollectionFromHttp(404, {}).status).toBe('unconnected')
    expect(model.resolveDsarCollectionFromHttp(500, {}).status).toBe('load_error')

    const partialDetail = model.resolveDsarDetailFromHttp(200, {
      id: REQUEST_UUID_PARTIAL,
      kind: 'portability',
      status: 'partial',
      completedCategories: ['企业基础档案', '已确认产品事实'],
      excludedCategories: [{ category: `争议账单流水 ${TENANT_UUID}`, reason: '受财务审计封存限制暂不随包导出' }],
    })
    expect(partialDetail.status).toBe('ready')
    if (partialDetail.status === 'ready') {
      expect(partialDetail.record.displayRef).not.toMatch(RAW_UUID_RE)
      expect(partialDetail.record.status).toBe('partial')
      expect(partialDetail.record.completedCategories).toHaveLength(2)
      expect(partialDetail.record.excludedCategories[0]?.category).not.toMatch(RAW_UUID_RE)
    }
  })

  it('3. 列表读取状态闭环（GET /api/privacy/requests）：loading -> 500 重试态 -> 501/404 未接入诚实降级（禁伪造历史导出任务 0 条）-> 403 无权态 -> 空列表诚实态', async () => {
    const { PrivacyDsarWorkbench } = await importRouteModule<PrivacyDsarWorkbenchModule>('privacy-dsar-workbench.tsx')

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(500, { error: 'INTERNAL_ERROR' }))
      .mockResolvedValueOnce(jsonResponse(501, { error: 'NOT_IMPLEMENTED' }))
      .mockResolvedValueOnce(jsonResponse(403, { error: 'FORBIDDEN' }))
      .mockResolvedValueOnce(jsonResponse(200, { actorRole: 'owner', requests: [] }))
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(PrivacyDsarWorkbench, {
        locale: 'zh-CN',
        accountSummary: OWNER_SUMMARY,
        autoFetch: true,
        nowMs: FIXED_NOW_MS,
      }),
    )

    // 1) 500 -> load_error + 重试按钮
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-collection-status="load_error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-action="retry-requests-list"]')
    expect(retryBtn).not.toBeNull()
    expect(retryBtn?.className).toContain('min-h-11')

    // 2) 点击重试 -> 501 未接入诚实态（严禁写死“历史导出任务 0 条”）
    await act(async () => retryBtn?.click())
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(host.querySelector('[data-collection-status="unconnected"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="dsar-unconnected-notice"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toContain('历史导出任务 0 条')

    // 3) 再次重试/刷新 -> 403 forbidden（零写入口）
    const recheckBtn = host.querySelector<HTMLButtonElement>('button[data-action="retry-requests-list"]')
    await act(async () => recheckBtn?.click())
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(host.querySelector('[data-collection-status="forbidden"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="dsar-forbidden-notice"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="dsar-request-menu"]')).toBeNull()

    // 4) 挂载 200 空列表 -> 诚实空态（同样不出现“历史导出任务 0 条”）
    await mountWithIntl(
      'zh-CN',
      h(PrivacyDsarWorkbench, {
        locale: 'zh-CN',
        accountSummary: { ...OWNER_SUMMARY, scopeKey: 'ORG-11115511:ACT-AAAAEE22:owner:empty' },
        autoFetch: true,
        nowMs: FIXED_NOW_MS,
      }),
    )
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(host.querySelector('[data-collection-status="ready"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="dsar-empty-list"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toContain('历史导出任务 0 条')
  })

  it('4. 四类请求菜单、暂不处理取消返回零请求、lookup 查阅发起与 rectification 更正字段校验闭环', async () => {
    const { PrivacyDsarWorkbench } = await importRouteModule<PrivacyDsarWorkbenchModule>('privacy-dsar-workbench.tsx')

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(201, {
          request: {
            id: REQUEST_UUID_PENDING,
            kind: 'lookup',
            status: 'pending',
            createdAt: '2026-12-17T12:00:00.000Z',
            dueAt: '2027-01-16T12:00:00.000Z',
            statutoryDays: 30,
            note: '查阅企业资料与成员处理记录',
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(201, {
          request: {
            id: 'req_rect_20261217',
            kind: 'rectification',
            status: 'pending',
            createdAt: '2026-12-17T12:05:00.000Z',
            dueAt: '2027-01-16T12:05:00.000Z',
            note: '登记英文商号更正',
          },
        }),
      )
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(PrivacyDsarWorkbench, {
        locale: 'zh-CN',
        accountSummary: OWNER_SUMMARY,
        initialCollection: {
          status: 'ready',
          actorRole: 'owner',
          legalHoldActive: false,
          items: [],
        },
        autoFetch: false,
        nowMs: FIXED_NOW_MS,
      }),
    )

    // 四类请求卡片按钮齐全
    for (const kind of ['lookup', 'portability', 'rectification', 'erasure'] as const) {
      expect(host.querySelector(`button[data-request-kind="${kind}"]`), `缺少请求类型入口 ${kind}`).not.toBeNull()
    }

    // 选择 lookup 后点「暂不处理」返回 -> 收起表单且 0 POST 请求
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-request-kind="lookup"]')?.click())
    expect(host.querySelector('[data-testid="dsar-composer-lookup"]')).not.toBeNull()

    const dismissBtn = host.querySelector<HTMLButtonElement>('button[data-action="dismiss-request-flow"]')
    expect(dismissBtn).not.toBeNull()
    await act(async () => dismissBtn?.click())
    expect(host.querySelector('[data-testid="dsar-composer-lookup"]')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()

    // 重新打开 lookup 并提交 -> POST /api/privacy/requests
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-request-kind="lookup"]')?.click())
    const lookupNoteInput = host.querySelector<HTMLInputElement>('input[name="lookupNote"]')
    await act(async () => {
      if (lookupNoteInput) setNativeControlValue(lookupNoteInput, '查阅企业资料与成员处理记录')
    })
    const lookupForm = host.querySelector<HTMLFormElement>('form[data-testid="dsar-composer-lookup"]')
    await act(async () => {
      lookupForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [lookupUrl, lookupInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(lookupUrl).toBe('/api/privacy/requests')
    expect(lookupInit.method).toBe('POST')
    expect(JSON.parse(String(lookupInit.body))).toMatchObject({
      kind: 'lookup',
      note: '查阅企业资料与成员处理记录',
    })
    expect(host.querySelector('[data-testid="dsar-detail-panel"][data-lifecycle-status="pending"]')).not.toBeNull()
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // 选择 rectification：空值提交被前端拦截且 0 新增请求
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-request-kind="rectification"]')?.click())
    const rectForm = host.querySelector<HTMLFormElement>('form[data-testid="dsar-composer-rectification"]')
    await act(async () => {
      rectForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const targetFieldInput = host.querySelector<HTMLInputElement>('input[name="targetField"]')
    expect(targetFieldInput?.getAttribute('aria-invalid')).toBe('true')

    // 填写完整更正目标字段与新内容 -> POST /api/privacy/requests
    const correctionArea = host.querySelector<HTMLTextAreaElement>('textarea[name="proposedCorrection"]')
    await act(async () => {
      if (targetFieldInput) setNativeControlValue(targetFieldInput, '对外英文登记名称')
      if (correctionArea) setNativeControlValue(correctionArea, 'Harbor Precision Manufacturing Co., Ltd.')
    })
    await act(async () => {
      rectForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const [rectUrl, rectInit] = fetchMock.mock.calls[1] as [string, RequestInit]
    expect(rectUrl).toBe('/api/privacy/requests')
    expect(rectInit.method).toBe('POST')
    expect(JSON.parse(String(rectInit.body))).toMatchObject({
      kind: 'rectification',
      targetField: '对外英文登记名称',
      proposedCorrection: 'Harbor Precision Manufacturing Co., Ltd.',
    })
  })

  it('5. 高敏操作 portability（可携带导出）原生 <dialog> 二次验证门禁：取消/格式错误 0 请求、动态码连错 5 次锁定与核验通过提交', async () => {
    const { PrivacyDsarWorkbench } = await importRouteModule<PrivacyDsarWorkbenchModule>('privacy-dsar-workbench.tsx')

    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse(201, {
        request: {
          id: REQUEST_UUID_READY,
          kind: 'portability',
          status: 'ready',
          exportFormat: 'csv',
          downloadUrl: '/api/privacy/downloads/pkg_20261217_csv?sig=9a8b7c6d',
          downloadExpiresAt: '2026-12-24T12:00:00.000Z',
        },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(PrivacyDsarWorkbench, {
        locale: 'zh-CN',
        accountSummary: OWNER_SUMMARY,
        initialCollection: {
          status: 'ready',
          actorRole: 'owner',
          legalHoldActive: false,
          items: [],
        },
        autoFetch: false,
        nowMs: FIXED_NOW_MS,
      }),
    )

    // 选择 portability，切换导出格式为 csv，点击发起仅打开原生 <dialog>，0 写请求发出
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-request-kind="portability"]')?.click())
    const formatSelect = host.querySelector<HTMLSelectElement>('select[name="exportFormat"]')
    await act(async () => {
      if (formatSelect) setNativeControlValue(formatSelect, 'csv')
    })

    const openStepUpBtn = host.querySelector<HTMLButtonElement>('button[data-action="start-portability-stepup"]')
    expect(openStepUpBtn).not.toBeNull()
    await act(async () => openStepUpBtn?.click())
    expect(fetchMock).not.toHaveBeenCalled()

    const stepUpDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="dsar-step-up"]')
    expect(stepUpDialog?.open).toBe(true)
    expect(stepUpDialog?.getAttribute('data-step-up-intent')).toBe('portability')
    expect(stepUpDialog?.getAttribute('role')).toBeNull()
    expect(stepUpDialog?.getAttribute('aria-modal')).toBeNull()
    expect(stepUpDialog?.getAttribute('aria-labelledby')).toBeTruthy()

    // 取消弹窗 -> 0 次 POST /api/privacy/requests
    await act(async () => stepUpDialog?.querySelector<HTMLButtonElement>('button[data-dialog-cancel="true"]')?.click())
    expect(stepUpDialog?.open).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()

    // 重新打开，输入非法 3 位码 -> 拦截且 0 次 POST /api/privacy/requests
    await act(async () => openStepUpBtn?.click())
    const codeInput = stepUpDialog?.querySelector<HTMLInputElement>('input[name="stepUpCode"]')
    const dialogForm = stepUpDialog?.querySelector<HTMLFormElement>('form')
    await act(async () => {
      if (codeInput) setNativeControlValue(codeInput, '123')
    })
    await act(async () => {
      dialogForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(codeInput?.getAttribute('aria-invalid')).toBe('true')
    expect(stepUpDialog?.querySelector('[data-testid="step-up-error"]')?.getAttribute('role')).toBe('alert')

    // 输入合法 6 位动态码 -> 发出唯一一次 POST /api/privacy/requests
    await act(async () => {
      if (codeInput) setNativeControlValue(codeInput, '048291')
    })
    await act(async () => {
      dialogForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [postUrl, postInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(postUrl).toBe('/api/privacy/requests')
    expect(postInit.method).toBe('POST')
    expect(JSON.parse(String(postInit.body))).toMatchObject({
      kind: 'portability',
      exportFormat: 'csv',
      stepUpCode: '048291',
    })
    expect(stepUpDialog?.open).toBe(false)
    expect(host.querySelector('[data-testid="dsar-ready-download-link"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="dsar-ready-expires-at"]')?.textContent).toContain('2026')

    // 验证连续 5 次 401 动态码错误进入锁定禁用态
    const lockFetchMock = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse(401, { code: 'INVALID_STEP_UP_CODE' })))
    vi.stubGlobal('fetch', lockFetchMock)

    await mountWithIntl(
      'zh-CN',
      h(PrivacyDsarWorkbench, {
        locale: 'zh-CN',
        accountSummary: { ...OWNER_SUMMARY, scopeKey: 'ORG-11115511:ACT-AAAAEE22:owner:lockout' },
        initialCollection: {
          status: 'ready',
          actorRole: 'owner',
          legalHoldActive: false,
          items: [],
        },
        autoFetch: false,
        nowMs: FIXED_NOW_MS,
      }),
    )

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-request-kind="portability"]')?.click())
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="start-portability-stepup"]')?.click())

    const lockDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="dsar-step-up"]')
    const lockInput = lockDialog?.querySelector<HTMLInputElement>('input[name="stepUpCode"]')
    const lockForm = lockDialog?.querySelector<HTMLFormElement>('form')
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        if (lockInput) setNativeControlValue(lockInput, '111111')
      })
      await act(async () => {
        lockForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
    }
    expect(lockFetchMock).toHaveBeenCalledTimes(5)
    expect(lockInput?.disabled).toBe(true)
    expect(lockDialog?.querySelector<HTMLButtonElement>('button[data-dialog-confirm="true"]')?.disabled).toBe(true)
  })

  it('6. 所有者专属 erasure 删除硬门禁：非 owner 与 403 展示清晰 forbidden 且 0 写请求，owner 显著提示 90 天恢复期并经双层原生 <dialog> 验证', async () => {
    const { PrivacyDsarWorkbench } = await importRouteModule<PrivacyDsarWorkbenchModule>('privacy-dsar-workbench.tsx')

    const nonOwnerFetch = vi.fn()
    vi.stubGlobal('fetch', nonOwnerFetch)

    // 1) 非 owner（admin）访问删除操作：展示 forbidden 无权说明，无提交按钮，0 写请求
    await mountWithIntl(
      'zh-CN',
      h(PrivacyDsarWorkbench, {
        locale: 'zh-CN',
        accountSummary: ADMIN_SUMMARY,
        initialCollection: {
          status: 'ready',
          actorRole: 'admin',
          legalHoldActive: false,
          items: [],
        },
        autoFetch: false,
        nowMs: FIXED_NOW_MS,
      }),
    )

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-request-kind="erasure"]')?.click())
    const forbiddenPanel = host.querySelector('[data-testid="erasure-forbidden-panel"]')
    expect(forbiddenPanel).not.toBeNull()
    expect(forbiddenPanel?.getAttribute('data-dsar-state')).toBe('forbidden')
    expect(host.querySelector('button[data-action="open-erasure-confirm"]')).toBeNull()
    expect(nonOwnerFetch).not.toHaveBeenCalled()

    // 2) owner 访问删除操作：显著展示 90 天冷静恢复期 -> 原生确认 <dialog> -> 原生 6 位码 <dialog>
    const ownerFetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(403, { error: 'OWNER_REQUIRED' }))
      .mockResolvedValueOnce(
        jsonResponse(201, {
          request: {
            id: 'req_erasure_90d',
            kind: 'erasure',
            status: 'pending',
            createdAt: '2026-12-17T12:00:00.000Z',
            dueAt: '2027-01-16T12:00:00.000Z',
            recoveryWindowDays: 90,
            recoveryDeadline: '2027-03-17T12:00:00.000Z',
          },
        }),
      )
    vi.stubGlobal('fetch', ownerFetch)

    await mountWithIntl(
      'zh-CN',
      h(PrivacyDsarWorkbench, {
        locale: 'zh-CN',
        accountSummary: OWNER_SUMMARY,
        initialCollection: {
          status: 'ready',
          actorRole: 'owner',
          legalHoldActive: false,
          items: [],
        },
        autoFetch: false,
        nowMs: FIXED_NOW_MS,
      }),
    )

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-request-kind="erasure"]')?.click())
    const recoveryCallout = host.querySelector('[data-testid="erasure-recovery-callout"]')
    expect(recoveryCallout).not.toBeNull()
    expect(recoveryCallout?.textContent).toContain('90')

    const reasonInput = host.querySelector<HTMLInputElement>('input[name="erasureReason"]')
    await act(async () => {
      if (reasonInput) setNativeControlValue(reasonInput, '业务主体合并，申请注销本工作区')
    })

    // 打开删除确认 <dialog>（未勾选 90 天知悉前不可进入二次验证，取消 0 请求）
    const openConfirmBtn = host.querySelector<HTMLButtonElement>('button[data-action="open-erasure-confirm"]')
    expect(openConfirmBtn).not.toBeNull()
    await act(async () => openConfirmBtn?.click())
    expect(ownerFetch).not.toHaveBeenCalled()

    const confirmDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="erasure-confirm"]')
    expect(confirmDialog?.open).toBe(true)
    expect(confirmDialog?.getAttribute('role')).toBeNull()
    expect(confirmDialog?.getAttribute('aria-modal')).toBeNull()
    expect(confirmDialog?.textContent).toContain('90')

    const proceedBtn = confirmDialog?.querySelector<HTMLButtonElement>('button[data-action="proceed-erasure-stepup"]')
    expect(proceedBtn?.disabled).toBe(true)

    await act(async () => confirmDialog?.querySelector<HTMLButtonElement>('button[data-dialog-cancel="true"]')?.click())
    expect(confirmDialog?.open).toBe(false)
    expect(ownerFetch).not.toHaveBeenCalled()

    // 重新打开确认 <dialog>，勾选 90 天恢复期确认 -> 进入 6 位码二次验证 <dialog>，取消仍 0 请求
    await act(async () => openConfirmBtn?.click())
    const ackBox = confirmDialog?.querySelector<HTMLInputElement>('input[data-action="acknowledge-erasure-90d"]')
    await act(async () => {
      if (ackBox) toggleNativeCheckbox(ackBox, true)
    })
    expect(proceedBtn?.disabled).toBe(false)
    await act(async () => proceedBtn?.click())
    expect(ownerFetch).not.toHaveBeenCalled()

    const stepUpDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="dsar-step-up"]')
    expect(stepUpDialog?.open).toBe(true)
    expect(stepUpDialog?.getAttribute('data-step-up-intent')).toBe('erasure')

    await act(async () => stepUpDialog?.querySelector<HTMLButtonElement>('button[data-dialog-cancel="true"]')?.click())
    expect(stepUpDialog?.open).toBe(false)
    expect(ownerFetch).not.toHaveBeenCalled()

    // 若服务端在 POST 时返回 403 -> 立即切换为 forbidden 无权说明态
    await act(async () => openConfirmBtn?.click())
    const ackBox2 = confirmDialog?.querySelector<HTMLInputElement>('input[data-action="acknowledge-erasure-90d"]')
    await act(async () => {
      if (ackBox2) toggleNativeCheckbox(ackBox2, true)
    })
    await act(async () => confirmDialog?.querySelector<HTMLButtonElement>('button[data-action="proceed-erasure-stepup"]')?.click())
    const codeInput1 = stepUpDialog?.querySelector<HTMLInputElement>('input[name="stepUpCode"]')
    const stepUpForm1 = stepUpDialog?.querySelector<HTMLFormElement>('form')
    await act(async () => {
      if (codeInput1) setNativeControlValue(codeInput1, '654321')
    })
    await act(async () => {
      stepUpForm1?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(ownerFetch).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-testid="erasure-forbidden-panel"]')).not.toBeNull()

    // 重新挂载 owner 会话，验证 201 成功提交 erasure 并展示 90 天恢复期详情
    await mountWithIntl(
      'zh-CN',
      h(PrivacyDsarWorkbench, {
        locale: 'zh-CN',
        accountSummary: { ...OWNER_SUMMARY, scopeKey: 'ORG-11115511:ACT-AAAAEE22:owner:ok' },
        initialCollection: {
          status: 'ready',
          actorRole: 'owner',
          legalHoldActive: false,
          items: [],
        },
        autoFetch: false,
        nowMs: FIXED_NOW_MS,
      }),
    )

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-request-kind="erasure"]')?.click())
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="open-erasure-confirm"]')?.click())
    const confirmDialogOk = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="erasure-confirm"]')
    const ackOk = confirmDialogOk?.querySelector<HTMLInputElement>('input[data-action="acknowledge-erasure-90d"]')
    await act(async () => {
      if (ackOk) toggleNativeCheckbox(ackOk, true)
    })
    await act(async () => confirmDialogOk?.querySelector<HTMLButtonElement>('button[data-action="proceed-erasure-stepup"]')?.click())

    const stepUpDialogOk = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="dsar-step-up"]')
    const codeInputOk = stepUpDialogOk?.querySelector<HTMLInputElement>('input[name="stepUpCode"]')
    const stepUpFormOk = stepUpDialogOk?.querySelector<HTMLFormElement>('form')
    await act(async () => {
      if (codeInputOk) setNativeControlValue(codeInputOk, '902158')
    })
    await act(async () => {
      stepUpFormOk?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    expect(ownerFetch).toHaveBeenCalledTimes(2)
    const [eraseUrl, eraseInit] = ownerFetch.mock.calls[1] as [string, RequestInit]
    expect(eraseUrl).toBe('/api/privacy/requests')
    expect(eraseInit.method).toBe('POST')
    expect(JSON.parse(String(eraseInit.body))).toMatchObject({
      kind: 'erasure',
      recoveryWindowDays: 90,
      stepUpCode: '902158',
    })
    expect(host.querySelector('[data-testid="dsar-detail-recovery-notice"]')?.textContent).toContain('90')
  })

  it('7. 请求结果与生命周期五态（GET /api/privacy/requests/:id）：pending 倒计时、ready 过期时间、partial 未含类别原因、legal_hold 指向 /legal-hold、denied 拒绝理由与 500 重试', async () => {
    const { PrivacyDsarWorkbench } = await importRouteModule<PrivacyDsarWorkbenchModule>('privacy-dsar-workbench.tsx')
    const model = await importRouteModule<PrivacyDsarModelModule>('privacy-dsar-model.ts')

    const rawItems = [
      {
        id: REQUEST_UUID_PENDING,
        kind: 'lookup',
        status: 'pending',
        createdAt: '2026-12-15T12:00:00.000Z',
        dueAt: '2027-01-14T12:00:00.000Z',
        statutoryDays: 30,
      },
      {
        id: REQUEST_UUID_READY,
        kind: 'portability',
        status: 'ready',
        createdAt: '2026-12-14T12:00:00.000Z',
        exportFormat: 'zip',
        downloadUrl: '/api/privacy/downloads/archive_20261214.zip?sig=valid8899',
        downloadExpiresAt: '2026-12-21T18:30:00.000Z',
      },
      {
        id: REQUEST_UUID_PARTIAL,
        kind: 'portability',
        status: 'partial',
        createdAt: '2026-12-12T12:00:00.000Z',
        completedCategories: ['公司工商与贸易条款', '询盘联系记录'],
        excludedCategories: [
          { category: '跨境收款结算原始凭证', reason: '依据税务与反洗钱留存义务需单独走财务合规调阅' },
          { category: '他方保密评审备注', reason: '涉及第三方商业秘密，依法予以剥离' },
        ],
      },
      {
        id: REQUEST_UUID_HOLD,
        kind: 'erasure',
        status: 'legal_hold',
        createdAt: '2026-12-11T12:00:00.000Z',
        legalHoldReason: '当前工作区存在未完成签署的重大协议更新或合规保全事项，删除流程已依法暂停。',
      },
      {
        id: REQUEST_UUID_DENIED,
        kind: 'erasure',
        status: 'denied',
        createdAt: '2026-12-10T12:00:00.000Z',
        denialReason: '工作区尚有未结清争议账单与未完结履约订单，法定保存期届满前不可执行擦除。',
      },
    ]

    const initialCollection = model.resolveDsarCollectionFromHttp(200, {
      actorRole: 'owner',
      legalHoldActive: true,
      requests: rawItems,
    })

    const fetchMock = vi
      .fn()
      // 1) pending 详情
      .mockResolvedValueOnce(jsonResponse(200, { request: rawItems[0] }))
      // 2) ready 详情
      .mockResolvedValueOnce(jsonResponse(200, { request: rawItems[1] }))
      // 3) partial 详情
      .mockResolvedValueOnce(jsonResponse(200, { request: rawItems[2] }))
      // 4) legal_hold 详情
      .mockResolvedValueOnce(jsonResponse(200, { request: rawItems[3] }))
      // 5) denied 先模拟一次 500 失败，再重试返回 200
      .mockResolvedValueOnce(jsonResponse(500, { error: 'DETAIL_TIMEOUT' }))
      .mockResolvedValueOnce(jsonResponse(200, { request: rawItems[4] }))
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(PrivacyDsarWorkbench, {
        locale: 'zh-CN',
        accountSummary: OWNER_SUMMARY,
        initialCollection,
        autoFetch: false,
        viewportMode: 'desktop',
        nowMs: FIXED_NOW_MS,
      }),
    )

    // 处于法律保留期间，擦除发起入口也被阻断并指向 /legal-hold
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-request-kind="erasure"]')?.click())
    expect(host.querySelector('[data-testid="erasure-legal-hold-blocked"]')).not.toBeNull()
    expect(host.querySelector<HTMLAnchorElement>('a[data-testid="erasure-legal-hold-link"]')?.getAttribute('href')).toBe('/legal-hold')
    expect(host.querySelector('button[data-action="open-erasure-confirm"]')).toBeNull()

    const refs = initialCollection.items.map((item) => item.displayRef)

    // 1) pending：展示法定处理期限与剩余天数倒计时（28 天）
    await act(async () => host.querySelector<HTMLButtonElement>(`button[data-action="inspect-request"][data-request-ref="${refs[0]}"]`)?.click())
    expect(fetchMock).toHaveBeenLastCalledWith(`/api/privacy/requests/${encodeURIComponent(REQUEST_UUID_PENDING)}`, expect.any(Object))
    expect(host.querySelector('[data-testid="dsar-detail-panel"][data-lifecycle-status="pending"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="dsar-pending-countdown"]')?.textContent).toContain('28')

    // 2) ready：受限签名下载入口 + 必须显式展示下载链接过期时间
    await act(async () => host.querySelector<HTMLButtonElement>(`button[data-action="inspect-request"][data-request-ref="${refs[1]}"]`)?.click())
    expect(host.querySelector('[data-testid="dsar-detail-panel"][data-lifecycle-status="ready"]')).not.toBeNull()
    const dlLink = host.querySelector<HTMLAnchorElement>('a[data-testid="dsar-ready-download-link"]')
    expect(dlLink?.getAttribute('href')).toBe('/api/privacy/downloads/archive_20261214.zip?sig=valid8899')
    const expiresEl = host.querySelector('[data-testid="dsar-ready-expires-at"]')
    expect(expiresEl).not.toBeNull()
    expect(expiresEl?.textContent).toContain('2026')
    expect(expiresEl?.textContent).toContain('12')
    expect(expiresEl?.textContent).toContain('21')

    // 3) partial：已完成范围 + 未包含的数据类别与原因
    await act(async () => host.querySelector<HTMLButtonElement>(`button[data-action="inspect-request"][data-request-ref="${refs[2]}"]`)?.click())
    expect(host.querySelector('[data-testid="dsar-detail-panel"][data-lifecycle-status="partial"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="dsar-partial-completed"]')?.textContent).toContain('公司工商与贸易条款')
    const excludedContainer = host.querySelector('[data-testid="dsar-partial-excluded"]')
    expect(excludedContainer?.querySelectorAll('[data-excluded-item="true"]').length).toBe(2)
    expect(excludedContainer?.textContent).toContain('跨境收款结算原始凭证')
    expect(excludedContainer?.textContent).toContain('反洗钱留存义务')

    // 4) legal_hold：暂停办理说明 + 精准指向 /legal-hold 的核查链接
    await act(async () => host.querySelector<HTMLButtonElement>(`button[data-action="inspect-request"][data-request-ref="${refs[3]}"]`)?.click())
    expect(host.querySelector('[data-testid="dsar-detail-panel"][data-lifecycle-status="legal_hold"]')).not.toBeNull()
    const holdLink = host.querySelector<HTMLAnchorElement>('a[data-testid="dsar-legal-hold-link"]')
    expect(holdLink).not.toBeNull()
    expect(holdLink?.getAttribute('href')).toBe('/legal-hold')

    // 5) denied：先触发 500 详情错误重试，重试后展示拒绝合规理由
    await act(async () => host.querySelector<HTMLButtonElement>(`button[data-action="inspect-request"][data-request-ref="${refs[4]}"]`)?.click())
    const detailErr = host.querySelector('[data-testid="dsar-detail-error"]')
    expect(detailErr).not.toBeNull()
    expect(detailErr?.getAttribute('role')).toBe('alert')

    const retryDetailBtn = host.querySelector<HTMLButtonElement>('button[data-action="retry-request-detail"]')
    expect(retryDetailBtn?.className).toContain('min-h-11')
    await act(async () => retryDetailBtn?.click())

    expect(host.querySelector('[data-testid="dsar-detail-panel"][data-lifecycle-status="denied"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="dsar-denied-reason"]')?.textContent).toContain('未结清争议账单')
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('8. 英文模式零中文残留、36 位 UUID 全量脱敏、触控目标 min-h-11（>=44px）与 1440 桌面表格 + 390 移动卡片响应式零横向溢出', async () => {
    const { PrivacyDsarWorkbench } = await importRouteModule<PrivacyDsarWorkbenchModule>('privacy-dsar-workbench.tsx')
    const model = await importRouteModule<PrivacyDsarModelModule>('privacy-dsar-model.ts')

    const enSummary = model.buildDsarAccountSummary({
      rawTenantId: TENANT_UUID,
      rawUserId: USER_UUID,
      actorRole: 'owner',
      locale: 'en',
    })

    const enCollection = model.resolveDsarCollectionFromHttp(200, {
      actorRole: 'owner',
      legalHoldActive: false,
      requests: [
        {
          id: REQUEST_UUID_READY,
          kind: 'portability',
          status: 'ready',
          createdAt: '2026-12-15T09:00:00.000Z',
          note: `Export requested by ${USER_UUID} in workspace ${TENANT_UUID}`,
          downloadUrl: '/api/privacy/downloads/en_export_01.json?sig=abcd1234',
          downloadExpiresAt: '2026-12-25T09:00:00.000Z',
        },
        {
          id: REQUEST_UUID_HOLD,
          kind: 'erasure',
          status: 'legal_hold',
          createdAt: '2026-12-16T09:00:00.000Z',
          legalHoldReason: `Hold reference ${REQUEST_UUID_HOLD} requires agreement re-acceptance`,
        },
      ],
    })

    // 1440 桌面视口：渲染语义化 <table> 且无中文、无 36 位 UUID
    await mountWithIntl(
      'en',
      h(PrivacyDsarWorkbench, {
        locale: 'en',
        accountSummary: enSummary,
        initialCollection: enCollection,
        autoFetch: false,
        viewportMode: 'desktop',
        nowMs: FIXED_NOW_MS,
      }),
    )

    expect(host.querySelector('[data-viewport-mode="desktop"]')).not.toBeNull()
    expect(host.querySelector('table[data-testid="dsar-desktop-table"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="dsar-mobile-cards"]')).toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // 390 移动视口：切换为堆叠卡片且所有交互控件满足 min-h-11（>=44px）
    await mountWithIntl(
      'en',
      h(PrivacyDsarWorkbench, {
        locale: 'en',
        accountSummary: enSummary,
        initialCollection: enCollection,
        autoFetch: false,
        viewportMode: 'mobile',
        nowMs: FIXED_NOW_MS,
      }),
    )

    expect(host.querySelector('[data-viewport-mode="mobile"]')).not.toBeNull()
    expect(host.querySelector('ul[data-testid="dsar-mobile-cards"]')).not.toBeNull()
    expect(host.querySelector('table[data-testid="dsar-desktop-table"]')).toBeNull()

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-request-kind="erasure"]')?.click())
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    const controls = host.querySelectorAll<HTMLElement>('button, select, textarea, input:not([type="checkbox"])')
    expect(controls.length).toBeGreaterThanOrEqual(6)
    for (const ctrl of controls) {
      expect(ctrl.className, `390 视口下交互控件 ${ctrl.tagName} 必须具备 min-h-11`).toContain('min-h-11')
    }
  })

  it('9. RSC page.tsx、loading.tsx 与 error.tsx 路由边界：会话守卫、LocalDemoNotice 隔离、aria-busy 骨架与零堆栈泄露错误恢复', async () => {
    const pageMod = await importRouteModule<PrivacyDsarPageModule>('page.tsx')
    const loadingMod = await importRouteModule<{ readonly default: ComponentType }>('loading.tsx')
    const errorMod = await importRouteModule<{ readonly default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')

    // 1) loading.tsx
    await mountWithIntl('zh-CN', h(loadingMod.default))
    const loadingEl = host.querySelector('[data-route-state="loading"]')
    expect(loadingEl).not.toBeNull()
    expect(loadingEl?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    // 2) error.tsx（绝不泄露 SQL / 堆栈 / 凭据 / 原始 UUID）
    const resetSpy = vi.fn()
    const leakyErr = Object.assign(new Error(`FATAL postgres://admin:secret@db.internal/privacy tenant=${TENANT_UUID}`), {
      digest: 'ERR_DSAR_502',
      stack: 'Error: secret-dsar-query\n    at /srv/internal/privacy-repo.ts:44:7',
    })
    await mountWithIntl('en', h(errorMod.default, { error: leakyErr, reset: resetSpy }))
    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('main')).toBeNull()
    const errText = host.textContent ?? ''
    expect(errText).not.toContain('postgres://')
    expect(errText).not.toContain('secret-dsar-query')
    expect(errText).not.toMatch(RAW_UUID_RE)
    expect(errText).not.toMatch(/[\u4e00-\u9fff]/)

    const retryRouteBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryRouteBtn?.className).toContain('min-h-11')
    await act(async () => retryRouteBtn?.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)
    expect(host.querySelector<HTMLAnchorElement>('a[data-route-action="home"]')?.getAttribute('href')).toBe('/settings')

    // 3) page.tsx（正常已开通会话 & 未开通本地演示会话隔离）
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(501, { code: 'NOT_IMPLEMENTED' })))
    activeLocale = 'zh-CN'
    const renderedShell = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    await mountWithIntl('zh-CN', renderedShell)
    expect(host.querySelector('main#main')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoShell = await pageMod.default()
    await mountWithIntl('zh-CN', demoShell)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
  })
})
