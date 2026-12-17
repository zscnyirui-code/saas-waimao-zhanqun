// @vitest-environment happy-dom
// ADM-AUTOMATION-GRANTS 独立验收锁测（J2-03 TDD 先红后锁再绿）：
// 1. 独占物理路径边界：仅新增 apps/admin/src/app/marketing/grants/workbench/**，零改动既有路由与全局 messages/*.json；
//    纯同构模型零 'use client'，Tokens v2 零硬编码色值/零 100vw，原生 <dialog> showModal() + aria-labelledby 零冗余 role="dialog"/aria-modal；
// 2. 双语 100% 递归键集对称、英文零中文残留、全量零内部规格/画框编号泄露；
// 3. 常设授权管理（GET/POST /api/merchant/automation/grants、到期续签、POST /api/merchant/automation/grants/:id/revoke）
//    全程强制原生 <dialog> + 6 位动态码二次验证（未通过或取消 0 次写请求），成功后展示 36 位 UUID 全量脱敏回执；
// 4. 询盘首封自动回复撤销时间窗核对与待发首封一键撤回；
// 5. 自主度分级（0 级至 3 级）与升级建议卡（连续核准率、零拦截天数、预算余量；未达门槛禁用升级并说明缺失指标）；
// 6. 运行中工作流与人工待审批队列（GET /api/merchant/workflows/runs、POST /api/merchant/workflows/approvals/:id，
//    空队列诚实空态，驳回原因为必填项且空白/不足字数前端硬拦截 0 请求发出）；
// 7. 完整覆盖 403 只读无权态、500/501 诚实重试态与草稿保留、1440 桌面表格 + 390 移动卡片零横向溢出及全控件 min-h-11（>=44px）。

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
const ADMIN_SRC = resolve(HERE, '../src')
const WORKBENCH_DIR = resolve(ADMIN_SRC, 'app/marketing/grants/workbench')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const TENANT_UUID = '11111111-2222-4333-8444-555555555501'
const USER_UUID = '22222222-3333-4444-8555-666666666602'
const SIGNER_UUID = '33333333-4444-4555-8666-777777777703'
const ACTIVE_MANDATE_UUID = '44444444-5555-4666-8777-888888888804'
const EXPIRING_MANDATE_UUID = '55555555-6666-4777-8888-999999999905'
const NEW_MANDATE_UUID = '66666666-7777-4888-8999-aaaaaaaaaa06'
const FIRST_REPLY_BUFFERED_UUID = '77777777-8888-4999-8aaa-bbbbbbbbbb07'
const FIRST_REPLY_EXPIRED_UUID = '88888888-9999-4aaa-8bbb-cccccccccc08'
const WORKFLOW_RUN_1_UUID = '99999999-aaaa-4bbb-8ccc-dddddddddd09'
const WORKFLOW_RUN_2_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee10'
const APPROVAL_1_UUID = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffff11'
const APPROVAL_2_UUID = 'cccccccc-dddd-4eee-8fff-121212121212'
const RECEIPT_UUID = 'dddddddd-eeee-4fff-8111-232323232323'

const FIXED_NOW_MS = Date.parse('2026-12-17T12:00:00.000Z')

type AutomationShortRefPrefix = 'ORG' | 'ACT' | 'MND' | 'WFR' | 'APV' | 'RPL' | 'RCP' | 'REF'
type AutonomyTier = 0 | 1 | 2 | 3
type GrantScopeKey = 'social_publish' | 'inquiry_first_reply' | 'comment_faq' | 'fact_sync'
type AutonomyMissingMetricCode = 'APPROVAL_RATE_LOW' | 'ZERO_INTERCEPTION_DAYS_LOW' | 'BUDGET_HEADROOM_LOW'

interface NormalizedAutonomyUpgradeEvaluation {
  readonly currentTier: AutonomyTier
  readonly recommendedTier: AutonomyTier | null
  readonly recommendedScope: GrantScopeKey
  readonly consecutiveApprovalRatePct: number | null
  readonly zeroInterceptionDays: number | null
  readonly budgetHeadroomPct: number | null
  readonly eligible: boolean
  readonly missingMetrics: readonly AutonomyMissingMetricCode[]
}

interface AutomationGrantsModelModule {
  readonly AUTOMATION_GRANTS_API_ENDPOINTS: {
    readonly grants: string
    readonly revokeGrant: (grantId: string) => string
    readonly withdrawFirstReply: (replyId: string) => string
    readonly workflowRuns: string
    readonly workflowApproval: (approvalId: string) => string
  }
  readonly MIN_REJECTION_REASON_LENGTH: number
  readonly containsRawUuid: (value: string) => boolean
  readonly toShortAutomationRef: (rawId: string, prefix?: AutomationShortRefPrefix) => string
  readonly redactRawUuids: (value: string, prefix?: AutomationShortRefPrefix) => string
  readonly buildAutomationScopeKey: (
    rawTenantId: string,
    rawUserId: string,
    locale?: string,
  ) => {
    readonly workspaceShortRef: string
    readonly accountShortRef: string
    readonly scopeKey: string
  }
  readonly evaluateAutonomyUpgrade: (input: {
    readonly currentTier: unknown
    readonly recommendedScope?: unknown
    readonly consecutiveApprovalRatePct: unknown
    readonly zeroInterceptionDays: unknown
    readonly budgetHeadroomPct: unknown
  }) => NormalizedAutonomyUpgradeEvaluation
  readonly validateSixDigitStepUpCode: (
    raw: string,
  ) => { readonly ok: true; readonly code: string } | { readonly ok: false; readonly code: 'STEP_UP_REQUIRED' | 'STEP_UP_INVALID_SIX_DIGITS' }
  readonly validateApprovalRejectionReason: (
    raw: string,
  ) => { readonly ok: true; readonly cleanedReason: string } | { readonly ok: false; readonly code: 'REASON_REQUIRED' | 'REASON_TOO_SHORT' | 'REASON_TOO_LONG' }
}

interface AutomationGrantsWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly workspaceShortRef: string
  readonly accountShortRef: string
  readonly scopeKey: string
  readonly autoFetch?: boolean
  readonly nowMs?: number
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
}

interface AutomationGrantsWorkbenchModule {
  readonly AutomationGrantsWorkbench: ComponentType<AutomationGrantsWorkbenchProps>
}

interface WorkbenchPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function importWorkbenchModule<T>(relPath: string): Promise<T> {
  const abs = resolve(WORKBENCH_DIR, relPath)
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

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'private, no-store',
    },
  })
}

function changeFieldValue(el: HTMLInputElement | HTMLTextAreaElement, nextValue: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value')
  descriptor?.set?.call(el, nextValue)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function changeSelectValue(el: HTMLSelectElement, nextValue: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')
  descriptor?.set?.call(el, nextValue)
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function toggleCheckbox(el: HTMLInputElement, checked: boolean): void {
  if (el.checked !== checked) {
    el.click()
  }
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await new Promise((r) => setTimeout(r, 0))
  })
}

function buildGrantsPayload(overrides?: Record<string, unknown>) {
  return {
    access: {
      actorRole: 'owner',
      isReadOnly: false,
      canManageGrants: true,
      canApproveWorkflows: true,
    },
    autonomy: {
      currentTier: 1,
      recommendedScope: 'social_publish',
      consecutiveApprovalRatePct: 93.4,
      zeroInterceptionDays: 8,
      budgetHeadroomPct: 18,
    },
    grants: [
      {
        id: ACTIVE_MANDATE_UUID,
        scope: 'social_publish',
        channels: ['linkedin', 'facebook'],
        dailyLimit: 6,
        monthlyBudgetUsd: 400,
        usedBudgetUsd: 120,
        signerName: `Lin Mei (${SIGNER_UUID})`,
        signerId: SIGNER_UUID,
        signedAt: '2026-12-01T08:30:00.000Z',
        expiresAt: '2027-01-20T08:30:00.000Z',
        status: 'active',
      },
      {
        id: EXPIRING_MANDATE_UUID,
        scope: 'inquiry_first_reply',
        channels: ['email_inquiry'],
        dailyLimit: 20,
        monthlyBudgetUsd: 180,
        usedBudgetUsd: 65,
        signerName: 'Chen Wei',
        signerId: SIGNER_UUID,
        signedAt: '2026-11-20T09:00:00.000Z',
        expiresAt: '2026-12-20T12:00:00.000Z',
        status: 'active',
      },
    ],
    firstReplyWindow: {
      enabled: true,
      windowMinutes: 15,
      items: [
        {
          id: FIRST_REPLY_BUFFERED_UUID,
          inquiryId: 'f1f1f1f1-2222-4333-8444-555555555599',
          buyerLabel: 'Nordic Industrial Supply GmbH',
          subjectSummary: 'RFQ for IP66 High-Bay LED Luminaires (500 pcs)',
          remainingSeconds: 540,
          windowMinutes: 15,
          status: 'buffered',
        },
        {
          id: FIRST_REPLY_EXPIRED_UUID,
          inquiryId: 'e2e2e2e2-3333-4444-8555-666666666688',
          buyerLabel: 'Apex Logistics Warehousing Ltd',
          subjectSummary: 'Lead time inquiry for solar street light poles',
          remainingSeconds: 0,
          windowMinutes: 15,
          status: 'dispatched',
        },
      ],
    },
    ...overrides,
  }
}

function buildWorkflowsPayload(overrides?: Record<string, unknown>) {
  return {
    runs: [
      {
        id: WORKFLOW_RUN_1_UUID,
        workflowName: 'LinkedIn Weekly Product Case Dispatch',
        grantId: ACTIVE_MANDATE_UUID,
        status: 'running',
        currentStepLabel: 'Fact citation & licensed asset preflight',
        stepIndex: 2,
        totalSteps: 4,
        updatedAt: '2026-12-17T11:48:00.000Z',
      },
      {
        id: WORKFLOW_RUN_2_UUID,
        workflowName: 'Custom OEM Quote Discount Approval Flow',
        grantId: null,
        status: 'awaiting_approval',
        currentStepLabel: 'Awaiting commercial manager sign-off',
        stepIndex: 3,
        totalSteps: 4,
        updatedAt: '2026-12-17T11:52:00.000Z',
      },
    ],
    approvals: [
      {
        id: APPROVAL_1_UUID,
        workflowRunId: WORKFLOW_RUN_2_UUID,
        actionTitle: 'Send revised FOB Ningbo volume quote (14% discount)',
        triggerReason: 'Discount exceeds 10% tier threshold',
        impactSummary: 'Order subtotal $28,400.00 · Buyer: Rhine Lighting Project AG',
        requestedBy: `Sales Assistant (${USER_UUID})`,
        submittedAt: '2026-12-17T11:52:00.000Z',
      },
      {
        id: APPROVAL_2_UUID,
        workflowRunId: WORKFLOW_RUN_1_UUID,
        actionTitle: 'Publish new distributor spotlight post on Facebook',
        triggerReason: 'First outbound post to newly connected regional page',
        impactSummary: 'Estimated promotion spend $45.00 · Scheduled 16:00 UTC',
        requestedBy: 'Marketing Coordinator',
        submittedAt: '2026-12-17T11:55:00.000Z',
      },
    ],
    ...overrides,
  }
}

const FORBIDDEN_INTERNAL_CODES: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  { label: '内部需求包编号 UI-DK-*', pattern: /\bUI-DK-\d+[a-z]?\b/i },
  { label: '内部画板号 D15/D41/D05/D12', pattern: /\bD(?:05|12|15|17|18|34|41)\b/ },
  { label: '内部交互组件代号 OX01', pattern: /\bOX\d{2}\b/i },
  { label: '内部画框代号 GRANT', pattern: /\bGRANT\b/ },
  { label: '内部模块编号 H6/F3', pattern: /\b(?:H6|F3)(?:-\d{2})?\b/ },
  { label: '内部画板编号 L09/L12', pattern: /\bL(?:09|12)\b/ },
  { label: '内部阶段/阻塞编号 R3/B-00*', pattern: /\bB-0\d{2}\b|·\s*R3\b|[（(]R3[）)]/ },
  { label: '调试自证口吻', pattern: /不展示写死假数|本地预览模拟|就绪（模拟）|本地接管演练|本地草稿演练|绝不展示虚构成功率|原型演示/ },
]

function assertNoUuidLeak(container: Element): void {
  expect(container.textContent ?? '').not.toMatch(RAW_UUID_RE)
  expect(container.innerHTML).not.toMatch(RAW_UUID_RE)
}

describe('ADM-AUTOMATION-GRANTS · 常设授权签署续签撤销、自主度分级与工作流审批专页', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchMock = vi.fn()
  let showModalCalls = 0

  beforeEach(() => {
    activeLocale = 'zh-CN'
    showModalCalls = 0
    requireSessionMock.mockReset().mockResolvedValue({ tenantId: TENANT_UUID, userId: USER_UUID })
    isUnprovisionedLocalDemoSessionMock.mockReset().mockResolvedValue(false)
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

    if (typeof HTMLDialogElement !== 'undefined') {
      HTMLDialogElement.prototype.showModal = function patchedShowModal(this: HTMLDialogElement) {
        showModalCalls += 1
        this.setAttribute('open', '')
      }
      HTMLDialogElement.prototype.close = function patchedClose(this: HTMLDialogElement, returnValue?: string) {
        if (returnValue !== undefined) this.returnValue = returnValue
        this.removeAttribute('open')
        this.dispatchEvent(new Event('close'))
      }
    }

    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  async function mountWithIntl(locale: EnabledAdminLocale, node: ReactNode): Promise<void> {
    const providerProps = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: node }
    await act(async () => root.render(h(NextIntlClientProvider, providerProps)))
    await flushUi()
  }

  function countWriteCalls(): number {
    return fetchMock.mock.calls.filter(([, init]) => {
      const method = String((init as RequestInit | undefined)?.method ?? 'GET').toUpperCase()
      return method !== 'GET'
    }).length
  }

  it('1. 独占目录文件完备、模型纯同构、Tokens v2 零硬编码色值且原生 <dialog> 零冗余 ARIA', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'automation-grants-model.ts',
      'automation-grants-dialogs.tsx',
      'automation-grants-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(WORKBENCH_DIR, file)), `缺少文件 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(WORKBENCH_DIR, 'automation-grants-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)
    expect(modelSrc).not.toMatch(/from\s+['"]node:/)

    for (const clientFile of ['error.tsx', 'automation-grants-dialogs.tsx', 'automation-grants-workbench.tsx']) {
      const src = readFileSync(join(WORKBENCH_DIR, clientFile), 'utf8').trimStart()
      expect(src, `${clientFile} 必须以 'use client' 开头`).toMatch(/^['"]use client['"]/)
    }

    const codeFiles = readdirSync(WORKBENCH_DIR).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
    for (const file of codeFiles) {
      const clean = stripComments(readFileSync(join(WORKBENCH_DIR, file), 'utf8'))
      expect(clean, `${file} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(clean, `${file} 禁止 rgb/hsl 硬编码色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(clean, `${file} 禁止任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(clean, `${file} 禁止 100vw / w-screen`).not.toMatch(/\b(?:100vw|w-screen)\b/)
    }

    const dialogsSrc = stripComments(readFileSync(join(WORKBENCH_DIR, 'automation-grants-dialogs.tsx'), 'utf8'))
    expect(dialogsSrc).toContain('<dialog')
    expect(dialogsSrc).toContain('showModal')
    expect(dialogsSrc).toContain('aria-labelledby')
    expect(dialogsSrc).not.toMatch(/role\s*=\s*['"]dialog['"]/)
    expect(dialogsSrc).not.toMatch(/aria-modal\s*=/)
  })

  it('2. 中英双语 JSON 100% 递归对称、英文零中文残留、全量零内部规格/画框编号泄露', () => {
    const zhRaw = readFileSync(join(WORKBENCH_DIR, 'messages.zh-CN.json'), 'utf8')
    const enRaw = readFileSync(join(WORKBENCH_DIR, 'messages.en.json'), 'utf8')
    const zhFlat = flattenStrings(JSON.parse(zhRaw))
    const enFlat = flattenStrings(JSON.parse(enRaw))

    expect(Object.keys(zhFlat).length).toBeGreaterThan(40)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en 空字符串: ${key}`).not.toBe('')
      expect(val, `en 残留中文: ${key}`).not.toMatch(/[\u4e00-\u9fff]/)
    }

    for (const [localeLabel, map] of [
      ['zh-CN', zhFlat],
      ['en', enFlat],
    ] as const) {
      for (const [key, val] of Object.entries(map)) {
        for (const rule of FORBIDDEN_INTERNAL_CODES) {
          expect(val, `${localeLabel}#${key} 泄露 ${rule.label}`).not.toMatch(rule.pattern)
        }
      }
    }
  })

  it('3. 纯同构模型：UUID 脱敏、自主度晋升指标门槛判定、6 位动态码与驳回原因校验', async () => {
    const model = await importWorkbenchModule<AutomationGrantsModelModule>('automation-grants-model.ts')

    expect(model.containsRawUuid(ACTIVE_MANDATE_UUID)).toBe(true)
    const shortMandate = model.toShortAutomationRef(ACTIVE_MANDATE_UUID, 'MND')
    expect(shortMandate).toMatch(/^MND-[A-Z0-9]{8}$/)
    expect(shortMandate).not.toContain('GRANT')
    expect(model.containsRawUuid(shortMandate)).toBe(false)

    const redacted = model.redactRawUuids(`Signer ${SIGNER_UUID} approved ${APPROVAL_1_UUID}`, 'REF')
    expect(redacted).not.toMatch(RAW_UUID_RE)

    const scopeInfo = model.buildAutomationScopeKey(TENANT_UUID, USER_UUID, 'en')
    expect(scopeInfo.workspaceShortRef).toMatch(/^ORG-/)
    expect(scopeInfo.accountShortRef).toMatch(/^ACT-/)
    expect(scopeInfo.scopeKey).not.toMatch(RAW_UUID_RE)

    const unmet = model.evaluateAutonomyUpgrade({
      currentTier: 1,
      recommendedScope: 'social_publish',
      consecutiveApprovalRatePct: 95.0,
      zeroInterceptionDays: 10,
      budgetHeadroomPct: 20,
    })
    expect(unmet.eligible).toBe(false)
    expect(unmet.missingMetrics).toEqual(['APPROVAL_RATE_LOW', 'ZERO_INTERCEPTION_DAYS_LOW', 'BUDGET_HEADROOM_LOW'])

    const met = model.evaluateAutonomyUpgrade({
      currentTier: 1,
      recommendedScope: 'social_publish',
      consecutiveApprovalRatePct: 99.1,
      zeroInterceptionDays: 18,
      budgetHeadroomPct: 45,
    })
    expect(met.eligible).toBe(true)
    expect(met.recommendedTier).toBe(2)
    expect(met.missingMetrics).toEqual([])

    expect(model.validateSixDigitStepUpCode('   ')).toEqual({ ok: false, code: 'STEP_UP_REQUIRED' })
    expect(model.validateSixDigitStepUpCode('12ab56')).toEqual({ ok: false, code: 'STEP_UP_INVALID_SIX_DIGITS' })
    expect(model.validateSixDigitStepUpCode(' 482910 ')).toEqual({ ok: true, code: '482910' })

    expect(model.validateApprovalRejectionReason('   ')).toEqual({ ok: false, code: 'REASON_REQUIRED' })
    expect(model.validateApprovalRejectionReason('abc')).toEqual({ ok: false, code: 'REASON_TOO_SHORT' })
    const validReason = model.validateApprovalRejectionReason(`Need revised terms for ${APPROVAL_1_UUID}`)
    expect(validReason.ok).toBe(true)
    if (validReason.ok) {
      expect(validReason.cleanedReason).not.toMatch(RAW_UUID_RE)
    }
  })

  it('4. 路由边界：page.tsx 会话脱敏与演示租户守卫、loading.tsx 骨架屏及 error.tsx 安全重试', async () => {
    const pageMod = await importWorkbenchModule<WorkbenchPageModule>('page.tsx')
    const loadingMod = await importWorkbenchModule<{ readonly default: ComponentType }>('loading.tsx')
    const errorMod = await importWorkbenchModule<{ readonly default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')

    // 未开通本地演示租户 -> LocalDemoNotice（无 role="alert"）
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoElement = await pageMod.default()
    await mountWithIntl('zh-CN', demoElement.props.children)
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.querySelector('a[href="/onboarding"]')).toBeTruthy()
    assertNoUuidLeak(host)

    // loading.tsx -> data-route-state="loading" + aria-busy="true" + motion-reduce:animate-none
    await mountWithIntl('zh-CN', h(loadingMod.default))
    const loadingSection = host.querySelector('[data-route-state="loading"]')
    expect(loadingSection).not.toBeNull()
    expect(loadingSection?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    // error.tsx -> role="alert" + reset() + 绝不泄露 SQL/堆栈/UUID
    for (const locale of ['zh-CN', 'en'] as const) {
      const resetFn = vi.fn()
      const leakyError = Object.assign(new Error(`FATAL postgres://admin:secret@db.internal/prod ${TENANT_UUID}`), {
        digest: TENANT_UUID,
        stack: 'Error: internal-stack-trace\n    at /srv/secret/grants.ts:19:4',
      })
      await mountWithIntl(locale, h(errorMod.default, { error: leakyError, reset: resetFn }))
      expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
      expect(host.querySelector('[role="alert"]')).not.toBeNull()
      expect(host.querySelector('main')).toBeNull()
      expect(host.textContent ?? '').not.toContain('postgres://')
      expect(host.textContent ?? '').not.toContain('internal-stack-trace')
      assertNoUuidLeak(host)
      if (locale === 'en') {
        expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }
      const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
      expect(retryBtn?.className).toContain('min-h-11')
      await act(async () => retryBtn?.click())
      expect(resetFn).toHaveBeenCalledTimes(1)
    }
  })

  it.each(['zh-CN', 'en'] as const)('5. %s · 常设授权清单、4 档自主度分级与未达晋升门槛禁用说明（全量脱敏 36 位 UUID）', async (locale) => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/merchant/automation/grants') return jsonResponse(200, buildGrantsPayload())
      if (url === '/api/merchant/workflows/runs') return jsonResponse(200, buildWorkflowsPayload())
      return jsonResponse(404, {})
    })

    const { AutomationGrantsWorkbench } = await importWorkbenchModule<AutomationGrantsWorkbenchModule>('automation-grants-workbench.tsx')
    await mountWithIntl(
      locale,
      h(AutomationGrantsWorkbench, {
        locale,
        workspaceShortRef: 'ORG-11115501',
        accountShortRef: 'ACT-22226602',
        scopeKey: `ORG-11115501:ACT-22226602:${locale}`,
        autoFetch: true,
        nowMs: FIXED_NOW_MS,
        viewportMode: 'desktop',
      }),
    )

    // 4 档自主度完整展示且当前工作区处于 1 级
    const tierCards = host.querySelectorAll('[data-autonomy-tier]')
    expect(tierCards.length).toBe(4)
    const activeTier = host.querySelector('[data-autonomy-tier="1"]')
    expect(activeTier?.getAttribute('data-autonomy-current')).toBe('true')

    // 升级建议卡片附带 3 项真实依据指标，未达标时禁用升级按钮并通过 aria-describedby 指向缺失指标说明
    const upgradeCard = host.querySelector('[data-testid="autonomy-upgrade-card"]')
    expect(upgradeCard).not.toBeNull()
    expect(upgradeCard?.textContent).toContain('93.4%')
    expect(upgradeCard?.textContent).toContain('18%')

    const upgradeBtn = host.querySelector<HTMLButtonElement>('button[data-action="upgrade-autonomy"]')
    expect(upgradeBtn).not.toBeNull()
    expect(upgradeBtn?.disabled).toBe(true)
    const missingId = upgradeBtn?.getAttribute('aria-describedby') ?? ''
    expect(missingId).not.toBe('')
    const missingEl = document.getElementById(missingId)
    expect(missingEl).not.toBeNull()
    expect((missingEl?.textContent ?? '').trim().length).toBeGreaterThan(10)

    // 常设授权列表真实渲染 2 行（含即将到期倒计时提示）
    const grantRows = host.querySelectorAll('[data-grant-row]')
    expect(grantRows.length).toBe(2)

    assertNoUuidLeak(host)
    if (locale === 'en') {
      expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    }
    for (const rule of FORBIDDEN_INTERNAL_CODES) {
      expect(host.textContent ?? '').not.toMatch(rule.pattern)
    }
  })

  it('6. 签署新常设授权：原生 <dialog> 向导 + 6 位动态码二次验证（未通过或取消 0 写请求，成功后展示脱敏签署回执）', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = String(init?.method ?? 'GET').toUpperCase()
      if (url === '/api/merchant/automation/grants' && method === 'GET') {
        return jsonResponse(200, buildGrantsPayload())
      }
      if (url === '/api/merchant/workflows/runs' && method === 'GET') {
        return jsonResponse(200, buildWorkflowsPayload())
      }
      if (url === '/api/merchant/automation/grants' && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        return jsonResponse(201, {
          receiptId: RECEIPT_UUID,
          grant: {
            id: NEW_MANDATE_UUID,
            scope: body.scope,
            channels: body.channels,
            dailyLimit: body.dailyLimit,
            monthlyBudgetUsd: body.monthlyBudgetUsd,
            usedBudgetUsd: 0,
            signerName: `Owner (${USER_UUID})`,
            signerId: USER_UUID,
            signedAt: '2026-12-17T12:05:00.000Z',
            expiresAt: '2027-02-15T12:05:00.000Z',
            status: 'active',
          },
        })
      }
      return jsonResponse(404, {})
    })

    const { AutomationGrantsWorkbench } = await importWorkbenchModule<AutomationGrantsWorkbenchModule>('automation-grants-workbench.tsx')
    await mountWithIntl(
      'zh-CN',
      h(AutomationGrantsWorkbench, {
        locale: 'zh-CN',
        workspaceShortRef: 'ORG-11115501',
        accountShortRef: 'ACT-22226602',
        scopeKey: 'ORG-11115501:ACT-22226602:zh-CN',
        autoFetch: true,
        nowMs: FIXED_NOW_MS,
        viewportMode: 'desktop',
      }),
    )

    const openSignBtn = host.querySelector<HTMLButtonElement>('button[data-action="open-sign-grant"]')
    expect(openSignBtn).not.toBeNull()
    await act(async () => openSignBtn?.click())
    await flushUi()

    expect(showModalCalls).toBeGreaterThanOrEqual(1)
    const signDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="grant-sign-renew"]')
    expect(signDialog?.hasAttribute('open')).toBe(true)

    // 先测试直接提交（未勾选书面确认且无 6 位动态码）-> 0 次写请求
    const signForm = signDialog?.querySelector('form')
    await act(async () => {
      signForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(countWriteCalls()).toBe(0)
    expect(signDialog?.querySelector('[role="alert"]')).not.toBeNull()

    // 点击取消关闭弹窗 -> 仍为 0 次写请求
    const cancelBtn = signDialog?.querySelector<HTMLButtonElement>('button[data-dialog-cancel="true"]')
    await act(async () => cancelBtn?.click())
    await flushUi()
    expect(signDialog?.hasAttribute('open')).toBe(false)
    expect(countWriteCalls()).toBe(0)

    // 重新打开弹窗，勾选条款但填写非法动态码 "12ab" -> 仍拦截且 0 次写请求
    await act(async () => openSignBtn?.click())
    await flushUi()
    const termsCheckbox = signDialog?.querySelector<HTMLInputElement>('input[name="acknowledgedTerms"]')
    const codeInput = signDialog?.querySelector<HTMLInputElement>('input[name="stepUpCode"]')
    const scopeSelect = signDialog?.querySelector<HTMLSelectElement>('select[name="grantScope"]')
    expect(termsCheckbox).not.toBeNull()
    expect(codeInput).not.toBeNull()
    expect(scopeSelect).not.toBeNull()

    await act(async () => {
      if (scopeSelect) changeSelectValue(scopeSelect, 'comment_faq')
      if (termsCheckbox) toggleCheckbox(termsCheckbox, true)
      if (codeInput) changeFieldValue(codeInput, '12ab')
    })
    await act(async () => {
      signForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(countWriteCalls()).toBe(0)
    expect(codeInput?.getAttribute('aria-invalid')).toBe('true')

    // 输入合法 6 位动态码 842916 并提交 -> 发出 1 次 POST /api/merchant/automation/grants，新增授权并渲染脱敏签署回执
    await act(async () => {
      if (codeInput) changeFieldValue(codeInput, '842916')
    })
    await act(async () => {
      signForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(countWriteCalls()).toBe(1)
    const postCall = fetchMock.mock.calls.find(([, init]) => String(init?.method ?? 'GET').toUpperCase() === 'POST')
    expect(String(postCall?.[0])).toBe('/api/merchant/automation/grants')
    const postedBody = JSON.parse(String((postCall?.[1] as RequestInit)?.body ?? '{}'))
    expect(postedBody.intent).toBe('sign')
    expect(postedBody.stepUpCode).toBe('842916')

    expect(host.querySelectorAll('[data-grant-row]').length).toBe(3)
    const receipt = host.querySelector('[data-receipt-kind="signed"]')
    expect(receipt).not.toBeNull()
    expect(receipt?.textContent).toContain('RCP-')
    expect(receipt?.textContent).toContain('MND-')
    assertNoUuidLeak(host)
  })

  it('7. 常设授权到期续签与撤销二次验证：未通过 6 位动态码或取消 0 写请求，成功后更新状态与脱敏回执', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = String(init?.method ?? 'GET').toUpperCase()
      if (url === '/api/merchant/automation/grants' && method === 'GET') {
        return jsonResponse(200, buildGrantsPayload())
      }
      if (url === '/api/merchant/workflows/runs' && method === 'GET') {
        return jsonResponse(200, buildWorkflowsPayload())
      }
      if (url === '/api/merchant/automation/grants' && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        return jsonResponse(200, {
          receiptId: RECEIPT_UUID,
          grant: {
            id: EXPIRING_MANDATE_UUID,
            scope: 'inquiry_first_reply',
            channels: ['email_inquiry'],
            dailyLimit: body.dailyLimit ?? 20,
            monthlyBudgetUsd: body.monthlyBudgetUsd ?? 180,
            usedBudgetUsd: 65,
            signerName: 'Chen Wei',
            signerId: SIGNER_UUID,
            signedAt: '2026-12-17T12:10:00.000Z',
            expiresAt: '2027-03-17T12:10:00.000Z',
            status: 'active',
          },
        })
      }
      if (url === `/api/merchant/automation/grants/${encodeURIComponent(ACTIVE_MANDATE_UUID)}/revoke` && method === 'POST') {
        return jsonResponse(200, {
          receiptId: RECEIPT_UUID,
          revokedAt: '2026-12-17T12:12:00.000Z',
          status: 'revoked',
        })
      }
      return jsonResponse(404, {})
    })

    const { AutomationGrantsWorkbench } = await importWorkbenchModule<AutomationGrantsWorkbenchModule>('automation-grants-workbench.tsx')
    await mountWithIntl(
      'zh-CN',
      h(AutomationGrantsWorkbench, {
        locale: 'zh-CN',
        workspaceShortRef: 'ORG-11115501',
        accountShortRef: 'ACT-22226602',
        scopeKey: 'ORG-11115501:ACT-22226602:zh-CN',
        autoFetch: true,
        nowMs: FIXED_NOW_MS,
        viewportMode: 'desktop',
      }),
    )

    // 1) 到期续签：打开第 2 条（即将到期）续签弹窗，空动态码拦截 -> 0 写请求，填入 6 位动态码后续签成功
    const renewBtns = host.querySelectorAll<HTMLButtonElement>('button[data-action="open-renew-grant"]')
    expect(renewBtns.length).toBeGreaterThanOrEqual(2)
    await act(async () => renewBtns[1]?.click())
    await flushUi()

    const renewDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="grant-sign-renew"]')
    expect(renewDialog?.hasAttribute('open')).toBe(true)
    const renewForm = renewDialog?.querySelector('form')
    await act(async () => {
      renewForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(countWriteCalls()).toBe(0)

    const renewTerms = renewDialog?.querySelector<HTMLInputElement>('input[name="acknowledgedTerms"]')
    const renewOtp = renewDialog?.querySelector<HTMLInputElement>('input[name="stepUpCode"]')
    await act(async () => {
      if (renewTerms) toggleCheckbox(renewTerms, true)
      if (renewOtp) changeFieldValue(renewOtp, '615204')
    })
    await act(async () => {
      renewForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(countWriteCalls()).toBe(1)
    expect(host.querySelector('[data-receipt-kind="renewed"]')).not.toBeNull()

    // 2) 撤销授权：点击第 1 条生效授权的撤销按钮，取消或短码均不发请求，填入 6 位动态码后发出 POST .../revoke
    const revokeBtns = host.querySelectorAll<HTMLButtonElement>('button[data-action="open-revoke-grant"]')
    expect(revokeBtns.length).toBeGreaterThanOrEqual(1)
    await act(async () => revokeBtns[0]?.click())
    await flushUi()

    const revokeDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="grant-revoke-stepup"]')
    expect(revokeDialog?.hasAttribute('open')).toBe(true)
    const revokeOtp = revokeDialog?.querySelector<HTMLInputElement>('input[name="revokeStepUpCode"]')
    const revokeForm = revokeDialog?.querySelector('form')

    // 输入 3 位短码 -> 拦截，不增加写请求（保持为 1）
    await act(async () => {
      if (revokeOtp) changeFieldValue(revokeOtp, '999')
    })
    await act(async () => {
      revokeForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(countWriteCalls()).toBe(1)
    expect(revokeOtp?.getAttribute('aria-invalid')).toBe('true')

    // 点击取消关闭 -> 保持为 1
    const revokeCancel = revokeDialog?.querySelector<HTMLButtonElement>('button[data-dialog-cancel="true"]')
    await act(async () => revokeCancel?.click())
    await flushUi()
    expect(revokeDialog?.hasAttribute('open')).toBe(false)
    expect(countWriteCalls()).toBe(1)

    // 再次打开并输入 6 位动态码 730195 -> POST /api/merchant/automation/grants/:id/revoke
    await act(async () => revokeBtns[0]?.click())
    await flushUi()
    await act(async () => {
      if (revokeOtp) changeFieldValue(revokeOtp, '730195')
    })
    await act(async () => {
      revokeForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(countWriteCalls()).toBe(2)
    const revokeCall = fetchMock.mock.calls.find(([u]) =>
      String(u).includes(`/api/merchant/automation/grants/${encodeURIComponent(ACTIVE_MANDATE_UUID)}/revoke`),
    )
    expect(revokeCall).toBeTruthy()
    expect(JSON.parse(String((revokeCall?.[1] as RequestInit)?.body ?? '{}')).stepUpCode).toBe('730195')
    expect(host.querySelector('[data-receipt-kind="revoked"]')).not.toBeNull()
    expect(host.querySelector('[data-grant-status="revoked"]')).not.toBeNull()
    assertNoUuidLeak(host)
  })

  it('8. 询盘首封自动回复撤销时间窗核对与一键撤回待发首封', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = String(init?.method ?? 'GET').toUpperCase()
      if (url === '/api/merchant/automation/grants' && method === 'GET') {
        return jsonResponse(200, buildGrantsPayload())
      }
      if (url === '/api/merchant/workflows/runs' && method === 'GET') {
        return jsonResponse(200, buildWorkflowsPayload())
      }
      if (url === `/api/merchant/automation/first-replies/${encodeURIComponent(FIRST_REPLY_BUFFERED_UUID)}/withdraw` && method === 'POST') {
        return jsonResponse(200, { receiptId: RECEIPT_UUID, status: 'withdrawn' })
      }
      return jsonResponse(404, {})
    })

    const { AutomationGrantsWorkbench } = await importWorkbenchModule<AutomationGrantsWorkbenchModule>('automation-grants-workbench.tsx')
    await mountWithIntl(
      'zh-CN',
      h(AutomationGrantsWorkbench, {
        locale: 'zh-CN',
        workspaceShortRef: 'ORG-11115501',
        accountShortRef: 'ACT-22226602',
        scopeKey: 'ORG-11115501:ACT-22226602:zh-CN',
        autoFetch: true,
        nowMs: FIXED_NOW_MS,
      }),
    )

    const firstReplySection = host.querySelector('[data-section="first-reply-window"]')
    expect(firstReplySection).not.toBeNull()
    expect(firstReplySection?.textContent).toContain('15')
    expect(firstReplySection?.textContent).toContain('Nordic Industrial Supply GmbH')

    const withdrawBtns = firstReplySection?.querySelectorAll<HTMLButtonElement>('button[data-action="withdraw-first-reply"]') ?? []
    expect(withdrawBtns.length).toBe(2)
    // 第 1 条处于缓冲窗内可撤回；第 2 条已过撤回窗为 disabled
    expect(withdrawBtns[0]?.disabled).toBe(false)
    expect(withdrawBtns[1]?.disabled).toBe(true)

    await act(async () => withdrawBtns[0]?.click())
    await flushUi()

    expect(countWriteCalls()).toBe(1)
    expect(host.querySelector('[data-receipt-kind="first_reply_withdrawn"]')).not.toBeNull()
    expect(host.querySelector('[data-first-reply-status="withdrawn"]')).not.toBeNull()
    assertNoUuidLeak(host)
  })

  it('9. 自主度指标全部达标时启用升级建议按钮，点击后预填推荐范围进入原生签署验证向导', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/merchant/automation/grants') {
        return jsonResponse(
          200,
          buildGrantsPayload({
            autonomy: {
              currentTier: 1,
              recommendedScope: 'fact_sync',
              consecutiveApprovalRatePct: 99.4,
              zeroInterceptionDays: 21,
              budgetHeadroomPct: 62,
            },
          }),
        )
      }
      if (url === '/api/merchant/workflows/runs') return jsonResponse(200, buildWorkflowsPayload())
      return jsonResponse(404, {})
    })

    const { AutomationGrantsWorkbench } = await importWorkbenchModule<AutomationGrantsWorkbenchModule>('automation-grants-workbench.tsx')
    await mountWithIntl(
      'zh-CN',
      h(AutomationGrantsWorkbench, {
        locale: 'zh-CN',
        workspaceShortRef: 'ORG-11115501',
        accountShortRef: 'ACT-22226602',
        scopeKey: 'ORG-11115501:ACT-22226602:zh-CN',
        autoFetch: true,
        nowMs: FIXED_NOW_MS,
      }),
    )

    const upgradeBtn = host.querySelector<HTMLButtonElement>('button[data-action="upgrade-autonomy"]')
    expect(upgradeBtn).not.toBeNull()
    expect(upgradeBtn?.disabled).toBe(false)

    await act(async () => upgradeBtn?.click())
    await flushUi()

    const signDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="grant-sign-renew"]')
    expect(signDialog?.hasAttribute('open')).toBe(true)
    const scopeSelect = signDialog?.querySelector<HTMLSelectElement>('select[name="grantScope"]')
    expect(scopeSelect?.value).toBe('fact_sync')
  })

  it('10. 运行中工作流与人工待审批队列：驳回必填原因硬拦截（空白或不足字数 0 请求）、合规驳回、批准执行与空队列诚实空态', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = String(init?.method ?? 'GET').toUpperCase()
      if (url === '/api/merchant/automation/grants' && method === 'GET') {
        return jsonResponse(200, buildGrantsPayload())
      }
      if (url === '/api/merchant/workflows/runs' && method === 'GET') {
        return jsonResponse(200, buildWorkflowsPayload())
      }
      if (url.startsWith('/api/merchant/workflows/approvals/') && method === 'POST') {
        return jsonResponse(200, { receiptId: RECEIPT_UUID, ok: true })
      }
      return jsonResponse(404, {})
    })

    const { AutomationGrantsWorkbench } = await importWorkbenchModule<AutomationGrantsWorkbenchModule>('automation-grants-workbench.tsx')
    await mountWithIntl(
      'zh-CN',
      h(AutomationGrantsWorkbench, {
        locale: 'zh-CN',
        workspaceShortRef: 'ORG-11115501',
        accountShortRef: 'ACT-22226602',
        scopeKey: 'ORG-11115501:ACT-22226602:zh-CN',
        autoFetch: true,
        nowMs: FIXED_NOW_MS,
        viewportMode: 'desktop',
      }),
    )

    // 运行中工作流展示状态与当前步骤进度
    const runRows = host.querySelectorAll('[data-workflow-run-row]')
    expect(runRows.length).toBe(2)
    expect(host.textContent).toContain('2 / 4')
    expect(host.textContent).toContain('Fact citation & licensed asset preflight')

    // 人工审批队列初始 2 条
    expect(host.querySelectorAll('[data-approval-card]').length).toBe(2)

    // 点击第 1 条的「驳回」打开原生 <dialog>
    const rejectBtns = host.querySelectorAll<HTMLButtonElement>('button[data-action="open-reject-workflow"]')
    await act(async () => rejectBtns[0]?.click())
    await flushUi()

    const rejectDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="workflow-approval-reject"]')
    expect(rejectDialog?.hasAttribute('open')).toBe(true)
    const reasonInput = rejectDialog?.querySelector<HTMLTextAreaElement>('textarea[name="rejectionReason"]')
    const rejectForm = rejectDialog?.querySelector('form')
    expect(reasonInput).not.toBeNull()

    // 1) 空白原因提交 -> 硬拦截，0 请求发出
    await act(async () => {
      if (reasonInput) changeFieldValue(reasonInput, '    ')
    })
    await act(async () => {
      rejectForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(countWriteCalls()).toBe(0)
    expect(reasonInput?.getAttribute('aria-invalid')).toBe('true')
    expect(rejectDialog?.querySelector('[role="alert"]')).not.toBeNull()

    // 2) 不足字数（< 5 字符）提交 -> 硬拦截，0 请求发出
    await act(async () => {
      if (reasonInput) changeFieldValue(reasonInput, '太短')
    })
    await act(async () => {
      rejectForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(countWriteCalls()).toBe(0)
    expect(reasonInput?.getAttribute('aria-invalid')).toBe('true')

    // 3) 输入满足字数的驳回原因 -> POST /api/merchant/workflows/approvals/:id
    const validReasonText = '折扣超出本季度大客户阶梯上限，请改为标准离岸报价条款后重新提交'
    await act(async () => {
      if (reasonInput) changeFieldValue(reasonInput, validReasonText)
    })
    await act(async () => {
      rejectForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(countWriteCalls()).toBe(1)
    const rejectCall = fetchMock.mock.calls.find(([u]) => String(u).includes(`/api/merchant/workflows/approvals/${encodeURIComponent(APPROVAL_1_UUID)}`))
    expect(rejectCall).toBeTruthy()
    expect(JSON.parse(String((rejectCall?.[1] as RequestInit)?.body ?? '{}'))).toEqual({
      decision: 'reject',
      reason: validReasonText,
    })
    expect(host.querySelector('[data-receipt-kind="approval_rejected"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-approval-card]').length).toBe(1)

    // 4) 对剩余第 2 条点击「批准执行」 -> 队列清空，展示诚实空态
    const approveBtn = host.querySelector<HTMLButtonElement>('button[data-action="approve-workflow"]')
    expect(approveBtn).not.toBeNull()
    await act(async () => approveBtn?.click())
    await flushUi()

    expect(countWriteCalls()).toBe(2)
    expect(host.querySelector('[data-receipt-kind="approval_approved"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-approval-card]').length).toBe(0)
    expect(host.querySelector('[data-empty-state="approval-queue"]')).not.toBeNull()
    assertNoUuidLeak(host)
  })

  it('11. 403 只读无权态零写入口、500/501 诚实重试态与提交失败草稿保留重试', async () => {
    const { AutomationGrantsWorkbench } = await importWorkbenchModule<AutomationGrantsWorkbenchModule>('automation-grants-workbench.tsx')

    // 1) 403 只读无权态 -> 0 写按钮
    fetchMock.mockImplementation(async () => jsonResponse(403, { error: 'forbidden' }))
    await mountWithIntl(
      'zh-CN',
      h(AutomationGrantsWorkbench, {
        locale: 'zh-CN',
        workspaceShortRef: 'ORG-11115501',
        accountShortRef: 'ACT-22226602',
        scopeKey: 'ORG-11115501:ACT-22226602:403',
        autoFetch: true,
        nowMs: FIXED_NOW_MS,
      }),
    )
    expect(host.querySelector('[data-workbench-state="forbidden"]')).not.toBeNull()
    expect(host.querySelector('button[data-action="open-sign-grant"]')).toBeNull()
    expect(host.querySelector('button[data-action="open-revoke-grant"]')).toBeNull()
    expect(host.querySelector('button[data-action="approve-workflow"]')).toBeNull()
    expect(host.querySelector('button[data-action="open-reject-workflow"]')).toBeNull()

    // 2) 501 / 500 诚实重试态 -> 点击 retry-load 恢复正常
    let shouldFailGet = true
    let shouldFailRejectPost = true
    fetchMock.mockReset().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = String(init?.method ?? 'GET').toUpperCase()
      if (method === 'GET') {
        if (shouldFailGet) return jsonResponse(501, { error: 'not_implemented' })
        if (url === '/api/merchant/automation/grants') return jsonResponse(200, buildGrantsPayload())
        if (url === '/api/merchant/workflows/runs') return jsonResponse(200, buildWorkflowsPayload())
      }
      if (url.startsWith('/api/merchant/workflows/approvals/') && method === 'POST') {
        if (shouldFailRejectPost) return jsonResponse(500, { error: 'upstream_timeout' })
        return jsonResponse(200, { receiptId: RECEIPT_UUID, ok: true })
      }
      return jsonResponse(404, {})
    })

    await mountWithIntl(
      'zh-CN',
      h(AutomationGrantsWorkbench, {
        locale: 'zh-CN',
        workspaceShortRef: 'ORG-11115501',
        accountShortRef: 'ACT-22226602',
        scopeKey: 'ORG-11115501:ACT-22226602:501',
        autoFetch: true,
        nowMs: FIXED_NOW_MS,
      }),
    )

    expect(host.querySelector('[data-workbench-state="load_error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()

    shouldFailGet = false
    const retryLoadBtn = host.querySelector<HTMLButtonElement>('button[data-action="retry-load"]')
    expect(retryLoadBtn?.className).toContain('min-h-11')
    await act(async () => retryLoadBtn?.click())
    await flushUi()

    expect(host.querySelectorAll('[data-grant-row]').length).toBe(2)

    // 3) 驳回 POST 首次 500 报错时保留已填草稿，再次提交成功
    const rejectBtn = host.querySelector<HTMLButtonElement>('button[data-action="open-reject-workflow"]')
    await act(async () => rejectBtn?.click())
    await flushUi()

    const rejectDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="workflow-approval-reject"]')
    const reasonInput = rejectDialog?.querySelector<HTMLTextAreaElement>('textarea[name="rejectionReason"]')
    const rejectForm = rejectDialog?.querySelector('form')
    const draftReason = '需要补充付款信用证条款与交期承诺后再提交客户'

    await act(async () => {
      if (reasonInput) changeFieldValue(reasonInput, draftReason)
    })
    await act(async () => {
      rejectForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(rejectDialog?.hasAttribute('open')).toBe(true)
    expect(rejectDialog?.querySelector('[role="alert"]')).not.toBeNull()
    expect(reasonInput?.value).toBe(draftReason)

    shouldFailRejectPost = false
    await act(async () => {
      rejectForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(rejectDialog?.hasAttribute('open')).toBe(false)
    expect(host.querySelector('[data-receipt-kind="approval_rejected"]')).not.toBeNull()
  })

  it('12. 1440 桌面语义表格 + 390 移动堆叠卡片零横向溢出，且全量交互控件满足 min-h-11（>=44px）', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/merchant/automation/grants') return jsonResponse(200, buildGrantsPayload())
      if (url === '/api/merchant/workflows/runs') return jsonResponse(200, buildWorkflowsPayload())
      return jsonResponse(404, {})
    })

    const { AutomationGrantsWorkbench } = await importWorkbenchModule<AutomationGrantsWorkbenchModule>('automation-grants-workbench.tsx')

    // 桌面 1440 视图：渲染语义化 <table> + <th scope="col">
    await mountWithIntl(
      'zh-CN',
      h(AutomationGrantsWorkbench, {
        locale: 'zh-CN',
        workspaceShortRef: 'ORG-11115501',
        accountShortRef: 'ACT-22226602',
        scopeKey: 'ORG-11115501:ACT-22226602:desktop',
        autoFetch: true,
        nowMs: FIXED_NOW_MS,
        viewportMode: 'desktop',
      }),
    )
    const tables = host.querySelectorAll('table')
    expect(tables.length).toBeGreaterThanOrEqual(2)
    expect(host.querySelectorAll('th[scope="col"]').length).toBeGreaterThanOrEqual(8)

    // 移动 390 视图：渲染移动卡片，不渲染宽表格，且所有按钮具备 min-h-11
    await mountWithIntl(
      'zh-CN',
      h(AutomationGrantsWorkbench, {
        locale: 'zh-CN',
        workspaceShortRef: 'ORG-11115501',
        accountShortRef: 'ACT-22226602',
        scopeKey: 'ORG-11115501:ACT-22226602:mobile',
        autoFetch: true,
        nowMs: FIXED_NOW_MS,
        viewportMode: 'mobile',
      }),
    )
    expect(host.querySelectorAll('table').length).toBe(0)
    expect(host.querySelectorAll('[data-mobile-grant-card]').length).toBe(2)
    expect(host.querySelectorAll('[data-mobile-workflow-card]').length).toBe(2)

    const buttons = host.querySelectorAll('button')
    expect(buttons.length).toBeGreaterThan(5)
    for (const btn of buttons) {
      expect(btn.className, `按钮缺少 min-h-11: ${btn.textContent ?? ''}`).toContain('min-h-11')
    }
  })
})
