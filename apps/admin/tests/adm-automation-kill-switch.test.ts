// @vitest-environment happy-dom
// ADM-AUTOMATION-KILL-SWITCH（J2-03 TDD 先红后锁）：
// 1. 独占路径 apps/admin/src/app/marketing/kill-switch/** 完备性、纯同构模型无 'use client'、Tokens v2 零硬编码色值/零 100vw、
//    原生 <dialog> + showModal() + aria-labelledby 零冗余 role="dialog"/aria-modal、双语 JSON 键集 100% 递归对称与零内部编号泄露；
// 2. 双范围切换（social_dispatch 仅暂停社媒自动派发 vs all_automation 暂停全部自动化工作流）与确认 <dialog> 动态精确预览待暂停任务数，取消 0 写请求；
// 3. POST /api/automation/pause 携带 scope 与幂等键，成功后仅以服务端回执渲染「自动化已暂停」回执卡与顶栏常驻 KillSwitchStatusBanner；
// 4. 硬性规则 1：当暂停接口返回 HTTP 500/502/503/409 或 paused:false / 部分拦截失败时，绝不显示「已暂停」徽标或顶栏已暂停横幅，显式渲染「本次未暂停」原因与一键重试；
// 5. 硬性规则 2：点击顶栏横幅或主面板「恢复运行」严禁直发 POST /api/automation/resume，必须先弹原生 <dialog> 确认并提示已手工撤回排期不重发，确认后才发请求；
// 6. 恢复失败保留已暂停原状态与顶栏横幅、在途防重连点、403 只读角色门禁、390px/1440px 双视口与 min-h-11 触控目标、36 位 UUID 全量脱敏及路由状态边界。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
const ROUTE_DIR = resolve(HERE, '../src/app/marketing/kill-switch')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const TENANT_UUID = '11111111-2222-4333-8444-555555555511'
const USER_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee22'
const RECEIPT_UUID = '99999999-8888-4777-8666-555555555533'
const QUEUE_NODE_UUID = '77777777-6666-4555-8444-333333333399'

type KillSwitchScope = 'social_dispatch' | 'all_automation'
type KillSwitchActorRole = 'owner' | 'admin' | 'editor' | 'operator' | 'viewer'
type KillSwitchRuntimeStatus = 'ready' | 'unconnected' | 'forbidden' | 'load_error'

interface KillSwitchAccountSummary {
  readonly workspaceShortRef: string
  readonly accountShortRef: string
  readonly actorRole: KillSwitchActorRole
  readonly scopeKey: string
}

interface AutomationQueueCounts {
  readonly socialPendingCount: number
  readonly followUpScheduledCount: number
  readonly weeklyReportScheduledCount: number
  readonly withdrawnDuringPauseCount: number
}

interface PauseImpactPreview {
  readonly scope: KillSwitchScope
  readonly affectedSocialCount: number
  readonly affectedFollowUpCount: number
  readonly affectedWeeklyReportCount: number
  readonly totalAffectedCount: number
  readonly buyerInquiryIntakeActive: true
  readonly internalEscalationKept: boolean
}

interface AuthoritativePauseReceipt {
  readonly receiptRef: string
  readonly pausedAtIso: string
  readonly activeScope: KillSwitchScope
  readonly frozenSocialCount: number
  readonly frozenFollowUpCount: number
  readonly frozenWeeklyReportCount: number
  readonly frozenTotalCount: number
  readonly resumableCount: number
  readonly withdrawnDuringPauseCount: number
}

interface KillSwitchStatusSnapshot {
  readonly status: KillSwitchRuntimeStatus
  readonly actorRole: KillSwitchActorRole
  readonly paused: boolean
  readonly activeScope: KillSwitchScope | null
  readonly queueCounts: AutomationQueueCounts
  readonly activeReceipt: AuthoritativePauseReceipt | null
}

type PauseMutationOutcome =
  | {
      readonly outcome: 'paused'
      readonly receipt: AuthoritativePauseReceipt
      readonly queueCounts: AutomationQueueCounts
    }
  | {
      readonly outcome: 'not_paused'
      readonly httpStatus: number
      readonly reasons: readonly string[]
    }
  | {
      readonly outcome: 'forbidden'
      readonly httpStatus: number
      readonly reasons: readonly string[]
    }

type ResumeMutationOutcome =
  | {
      readonly outcome: 'resumed'
      readonly resumedAtIso: string
      readonly restoredCount: number
      readonly skippedWithdrawnCount: number
      readonly queueCounts: AutomationQueueCounts
    }
  | {
      readonly outcome: 'not_resumed'
      readonly httpStatus: number
      readonly reasons: readonly string[]
    }
  | {
      readonly outcome: 'forbidden'
      readonly httpStatus: number
      readonly reasons: readonly string[]
    }

interface KillSwitchModelModule {
  readonly AUTOMATION_KILL_SWITCH_API_ENDPOINTS: {
    readonly status: string
    readonly pause: string
    readonly resume: string
  }
  readonly KILL_SWITCH_SCOPES: readonly KillSwitchScope[]
  maskKillSwitchIdentifier: (raw: string | null | undefined, prefix?: string) => string
  sanitizeDiagnosticReason: (raw: string | null | undefined) => string | null
  parseKillSwitchActorRole: (raw: unknown) => KillSwitchActorRole
  canManageKillSwitch: (role: KillSwitchActorRole) => boolean
  buildKillSwitchAccountSummary: (input: { rawTenantId: string; rawUserId: string; rawRole?: unknown; locale: EnabledAdminLocale }) => KillSwitchAccountSummary
  computePauseImpactPreview: (counts: AutomationQueueCounts, scope: KillSwitchScope) => PauseImpactPreview
  createKillSwitchIdempotencyKey: (action: 'pause' | 'resume', scope: KillSwitchScope, nonce?: string | number) => string
  parseKillSwitchStatusResponse: (httpStatus: number, payload: unknown, fallbackRole?: KillSwitchActorRole) => KillSwitchStatusSnapshot
  parsePauseMutationResponse: (
    httpStatus: number,
    payload: unknown,
    requestedScope: KillSwitchScope,
    fallbackCounts: AutomationQueueCounts,
  ) => PauseMutationOutcome
  parseResumeMutationResponse: (httpStatus: number, payload: unknown, fallbackCounts: AutomationQueueCounts) => ResumeMutationOutcome
}

interface KillSwitchWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly accountSummary: KillSwitchAccountSummary
  readonly initialSnapshot?: KillSwitchStatusSnapshot
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
}

interface KillSwitchWorkbenchModule {
  readonly KillSwitchWorkbench: ComponentType<KillSwitchWorkbenchProps>
}

interface KillSwitchBannerProps {
  readonly locale: EnabledAdminLocale
  readonly paused: boolean
  readonly activeScope: KillSwitchScope | null
  readonly pausedAtFormatted?: string | null
  readonly frozenTotalCount?: number
  readonly canManage: boolean
  readonly busy?: boolean
  readonly onRequestResume: () => void
}

interface KillSwitchBannerModule {
  readonly KillSwitchStatusBanner: ComponentType<KillSwitchBannerProps>
}

interface RouteErrorBoundaryProps {
  error: Error & { digest?: string }
  reset: () => void
}

async function importRouteModule<T>(relFile: string): Promise<T> {
  const abs = resolve(ROUTE_DIR, relFile)
  return (await import(/* @vite-ignore */ abs)) as T
}

function collectSourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectSourceFiles(abs))
    else if (entry.isFile()) out.push(abs)
  }
  return out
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

function jsonResponse(status: number, body: unknown, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      ...extraHeaders,
    },
  })
}

const ADMIN_SUMMARY: KillSwitchAccountSummary = {
  workspaceShortRef: 'ORG-11115511',
  accountShortRef: 'ACT-AAAAEE22',
  actorRole: 'admin',
  scopeKey: 'ORG-11115511:ACT-AAAAEE22:admin:zh-CN',
}

const VIEWER_SUMMARY: KillSwitchAccountSummary = {
  workspaceShortRef: 'ORG-11115511',
  accountShortRef: 'ACT-AAAAEE22',
  actorRole: 'viewer',
  scopeKey: 'ORG-11115511:ACT-AAAAEE22:viewer:zh-CN',
}

function makeRunningSnapshot(overrides?: Partial<KillSwitchStatusSnapshot>): KillSwitchStatusSnapshot {
  return {
    status: 'ready',
    actorRole: 'admin',
    paused: false,
    activeScope: null,
    queueCounts: {
      socialPendingCount: 14,
      followUpScheduledCount: 9,
      weeklyReportScheduledCount: 3,
      withdrawnDuringPauseCount: 0,
    },
    activeReceipt: null,
    ...overrides,
  }
}

function makePausedSnapshot(scope: KillSwitchScope = 'social_dispatch'): KillSwitchStatusSnapshot {
  return {
    status: 'ready',
    actorRole: 'admin',
    paused: true,
    activeScope: scope,
    queueCounts: {
      socialPendingCount: 11,
      followUpScheduledCount: 6,
      weeklyReportScheduledCount: 2,
      withdrawnDuringPauseCount: 3,
    },
    activeReceipt: {
      receiptRef: 'RCP-99995533',
      pausedAtIso: '2026-12-17T10:30:00.000Z',
      activeScope: scope,
      frozenSocialCount: 11,
      frozenFollowUpCount: scope === 'all_automation' ? 6 : 0,
      frozenWeeklyReportCount: scope === 'all_automation' ? 2 : 0,
      frozenTotalCount: scope === 'all_automation' ? 19 : 11,
      resumableCount: scope === 'all_automation' ? 19 : 11,
      withdrawnDuringPauseCount: 3,
    },
  }
}

describe('ADM-AUTOMATION-KILL-SWITCH · 商户后台一键暂停全部或社媒自动化、失败防误报已暂停与二次确认恢复专页', () => {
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

  it('1. 独占路径文件完备、纯同构模型无 use client、Tokens v2 零硬编码色值、原生 <dialog> 零冗余 ARIA 且双语键集 100% 递归对称零内部编号泄露', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'kill-switch-model.ts',
      'kill-switch-confirm-dialog.tsx',
      'kill-switch-banner.tsx',
      'kill-switch-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const rel of requiredFiles) {
      expect(existsSync(resolve(ROUTE_DIR, rel)), `缺少必需文件 ${rel}`).toBe(true)
    }

    const modelSrc = readFileSync(resolve(ROUTE_DIR, 'kill-switch-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)
    expect(modelSrc).not.toMatch(/from\s+['"]node:/)

    const errorSrc = readFileSync(resolve(ROUTE_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const codeFiles = collectSourceFiles(ROUTE_DIR).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
    expect(codeFiles.length).toBeGreaterThanOrEqual(7)

    for (const abs of codeFiles) {
      const content = readFileSync(abs, 'utf8')
      expect(content, `${abs} 禁止硬编码十六进制色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${abs} 禁止硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(content, `${abs} 禁止任意像素或 rem 字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(content, `${abs} 禁止 100vw / w-screen 横向溢出隐患`).not.toMatch(/\b100vw\b|\bw-screen\b/)
      expect(content, `${abs} 禁止硬编码外部 http(s) 链接`).not.toMatch(/https?:\/\//i)
    }

    const dialogSrc = readFileSync(resolve(ROUTE_DIR, 'kill-switch-confirm-dialog.tsx'), 'utf8')
    expect(dialogSrc).toContain('<dialog')
    expect(dialogSrc).toContain('showModal(')
    expect(dialogSrc).toContain('aria-labelledby')
    expect(dialogSrc).not.toMatch(/role\s*=\s*['"]dialog['"]/)
    expect(dialogSrc).not.toMatch(/aria-modal\s*=/)

    const zhFlat = flattenStrings(JSON.parse(readFileSync(resolve(ROUTE_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(resolve(ROUTE_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThan(45)

    const forbiddenCodeRe =
      /\b(?:UI-MB-07|UI-DX-22|UI-OV-01|UI-DK-00|FRZ09|OY08|MA1|MGALL|MGALLOFF|MGKEEP|GALL|GKEEP|GALLOFF|EAON|L09|L12|R3|I1|O11|A3-15|A3-06|A3-04|B2-07|B2-05|B2-06|C9-04|C9-05)\b|不展示写死假数|本地预览模拟|就绪（模拟）|本地接管演练|本地草稿演练|绝不展示虚构成功率|模拟|原型演示|\bdemo\b/i

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en#${key} 不得为空`).not.toBe('')
      expect(val, `en#${key} 英文文案不得残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(val, `en#${key} 不得泄露内部规格代号`).not.toMatch(forbiddenCodeRe)
    }
    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN#${key} 不得为空`).not.toBe('')
      expect(val, `zh-CN#${key} 不得泄露内部规格代号`).not.toMatch(forbiddenCodeRe)
    }
  })

  it('2. 纯同构领域模型：双范围待暂停计数计算、暂停失败防误报判定、恢复响应归一、权限矩阵与 36 位 UUID 全量脱敏', async () => {
    const model = await importRouteModule<KillSwitchModelModule>('kill-switch-model.ts')

    expect(model.AUTOMATION_KILL_SWITCH_API_ENDPOINTS).toEqual({
      status: '/api/automation/status',
      pause: '/api/automation/pause',
      resume: '/api/automation/resume',
    })
    expect(model.KILL_SWITCH_SCOPES).toEqual(['social_dispatch', 'all_automation'])

    const counts: AutomationQueueCounts = {
      socialPendingCount: 15,
      followUpScheduledCount: 8,
      weeklyReportScheduledCount: 4,
      withdrawnDuringPauseCount: 2,
    }

    const socialImpact = model.computePauseImpactPreview(counts, 'social_dispatch')
    expect(socialImpact).toEqual({
      scope: 'social_dispatch',
      affectedSocialCount: 15,
      affectedFollowUpCount: 0,
      affectedWeeklyReportCount: 0,
      totalAffectedCount: 15,
      buyerInquiryIntakeActive: true,
      internalEscalationKept: true,
    })

    const allImpact = model.computePauseImpactPreview(counts, 'all_automation')
    expect(allImpact).toEqual({
      scope: 'all_automation',
      affectedSocialCount: 15,
      affectedFollowUpCount: 8,
      affectedWeeklyReportCount: 4,
      totalAffectedCount: 27,
      buyerInquiryIntakeActive: true,
      internalEscalationKept: true,
    })

    // 权限判定：viewer 只读，其余运营/管理角色可写
    expect(model.parseKillSwitchActorRole('VIEWER')).toBe('viewer')
    expect(model.parseKillSwitchActorRole('READ_ONLY')).toBe('viewer')
    expect(model.parseKillSwitchActorRole('OWNER')).toBe('owner')
    expect(model.canManageKillSwitch('viewer')).toBe(false)
    expect(model.canManageKillSwitch('admin')).toBe(true)
    expect(model.canManageKillSwitch('owner')).toBe(true)

    // 36 位 UUID 全量脱敏与凭据过滤
    const summary = model.buildKillSwitchAccountSummary({
      rawTenantId: TENANT_UUID,
      rawUserId: USER_UUID,
      locale: 'zh-CN',
    })
    expect(summary.workspaceShortRef).not.toMatch(RAW_UUID_RE)
    expect(summary.accountShortRef).not.toMatch(RAW_UUID_RE)
    expect(model.maskKillSwitchIdentifier(RECEIPT_UUID, 'RCP')).not.toMatch(RAW_UUID_RE)

    const sanitizedReason = model.sanitizeDiagnosticReason(`队列节点 ${QUEUE_NODE_UUID} 锁等待超时`)
    expect(sanitizedReason).toBeTruthy()
    expect(sanitizedReason).not.toMatch(RAW_UUID_RE)
    expect(model.sanitizeDiagnosticReason('FATAL postgres://user:secret@db.internal:5432/prod')).toBeNull()

    // 防误报判定：500 / 409 / paused:false / partialFailure:true 均归为 not_paused
    expect(model.parsePauseMutationResponse(500, { error: '调度器网关超时' }, 'social_dispatch', counts).outcome).toBe('not_paused')
    expect(model.parsePauseMutationResponse(409, { reason: '存在正在提交的批次锁冲突' }, 'all_automation', counts).outcome).toBe('not_paused')
    expect(model.parsePauseMutationResponse(200, { paused: false, reason: '社媒发帖工作流拦截未生效' }, 'social_dispatch', counts)).toEqual({
      outcome: 'not_paused',
      httpStatus: 200,
      reasons: ['社媒发帖工作流拦截未生效'],
    })
    expect(
      model.parsePauseMutationResponse(200, { paused: true, partialFailure: true, failedTargets: ['定时周报队列未响应'] }, 'all_automation', counts),
    ).toEqual({
      outcome: 'not_paused',
      httpStatus: 200,
      reasons: ['定时周报队列未响应'],
    })

    // 仅当 HTTP 2xx 且 paused:true 且无部分失败时返回 paused
    const okPaused = model.parsePauseMutationResponse(
      200,
      {
        paused: true,
        scope: 'all_automation',
        receiptId: RECEIPT_UUID,
        pausedAt: '2026-12-17T11:00:00.000Z',
        frozenSocialCount: 15,
        frozenFollowUpCount: 8,
        frozenWeeklyReportCount: 4,
      },
      'all_automation',
      counts,
    )
    expect(okPaused.outcome).toBe('paused')
    if (okPaused.outcome === 'paused') {
      expect(okPaused.receipt.receiptRef).not.toMatch(RAW_UUID_RE)
      expect(okPaused.receipt.frozenTotalCount).toBe(27)
    }
  })

  it('3. 双范围切换（仅社媒自动派发 vs 全部自动化工作流）与原生 <dialog> 二次确认动态展示待暂停任务数，取消时 0 写请求', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const { KillSwitchWorkbench } = await importRouteModule<KillSwitchWorkbenchModule>('kill-switch-workbench.tsx')
    await mountWithIntl(
      'zh-CN',
      h(KillSwitchWorkbench, {
        locale: 'zh-CN',
        accountSummary: ADMIN_SUMMARY,
        initialSnapshot: makeRunningSnapshot(),
        autoFetch: false,
      }),
    )

    // 默认选中 social_dispatch：仅暂停社媒待发帖 14，自动跟进 0，定时周报 0，合计 14
    expect(host.querySelector('[data-automation-status="running"]')).not.toBeNull()
    expect(host.querySelector('[data-kill-switch-banner]')).toBeNull()
    expect(host.querySelector('[data-impact-metric="social"]')?.textContent).toContain('14')
    expect(host.querySelector('[data-impact-metric="follow-up"]')?.textContent).toContain('0')
    expect(host.querySelector('[data-impact-metric="total"]')?.textContent).toContain('14')

    // 点击暂停打开原生 <dialog>，showModal 生效，弹窗内列出所选范围任务数，取消 0 写请求
    const openPauseBtn = host.querySelector<HTMLButtonElement>('[data-action="open-pause-dialog"]')
    expect(openPauseBtn).not.toBeNull()
    await act(async () => openPauseBtn?.click())

    const pauseDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="pause-confirm"]')
    expect(pauseDialog).not.toBeNull()
    expect(pauseDialog?.open).toBe(true)
    expect(pauseDialog?.getAttribute('role')).toBeNull()
    expect(pauseDialog?.getAttribute('aria-modal')).toBeNull()
    expect(pauseDialog?.getAttribute('aria-labelledby')).toBeTruthy()
    expect(pauseDialog?.querySelector('[data-dialog-metric="social"]')?.textContent).toContain('14')
    expect(pauseDialog?.querySelector('[data-dialog-metric="follow-up"]')?.textContent).toContain('0')
    expect(pauseDialog?.querySelector('[data-dialog-metric="total"]')?.textContent).toContain('14')

    const cancelPauseBtn = pauseDialog?.querySelector<HTMLButtonElement>('[data-action="cancel-pause"]')
    expect(cancelPauseBtn).not.toBeNull()
    await act(async () => cancelPauseBtn?.click())
    expect(pauseDialog?.open).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()

    // 切换至 all_automation：社媒 14 + 自动跟进 9 + 定时周报 3 = 合计 26，且清晰说明买家原始询盘照常入库不丢单
    const allScopeInput = host.querySelector<HTMLInputElement>('[data-scope-option="all_automation"] input[type="radio"]')
    expect(allScopeInput).not.toBeNull()
    await act(async () => allScopeInput?.click())

    expect(host.querySelector('[data-impact-metric="social"]')?.textContent).toContain('14')
    expect(host.querySelector('[data-impact-metric="follow-up"]')?.textContent).toContain('9')
    expect(host.querySelector('[data-impact-metric="weekly-report"]')?.textContent).toContain('3')
    expect(host.querySelector('[data-impact-metric="total"]')?.textContent).toContain('26')
    expect(host.textContent).toContain('询盘')

    await act(async () => openPauseBtn?.click())
    expect(pauseDialog?.open).toBe(true)
    expect(pauseDialog?.querySelector('[data-dialog-metric="social"]')?.textContent).toContain('14')
    expect(pauseDialog?.querySelector('[data-dialog-metric="follow-up"]')?.textContent).toContain('9')
    expect(pauseDialog?.querySelector('[data-dialog-metric="weekly-report"]')?.textContent).toContain('3')
    expect(pauseDialog?.querySelector('[data-dialog-metric="total"]')?.textContent).toContain('26')

    await act(async () => cancelPauseBtn?.click())
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('4. POST /api/automation/pause 权威成功后展示「自动化已暂停」回执卡与顶栏常驻 KillSwitchStatusBanner（含幂等键与 UUID 脱敏）', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse(200, {
        paused: true,
        scope: 'all_automation',
        receiptId: RECEIPT_UUID,
        pausedAt: '2026-12-17T12:15:00.000Z',
        frozenSocialCount: 14,
        frozenFollowUpCount: 9,
        frozenWeeklyReportCount: 3,
        frozenTotalCount: 26,
        resumableCount: 26,
        withdrawnDuringPauseCount: 0,
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const { KillSwitchWorkbench } = await importRouteModule<KillSwitchWorkbenchModule>('kill-switch-workbench.tsx')
    await mountWithIntl(
      'zh-CN',
      h(KillSwitchWorkbench, {
        locale: 'zh-CN',
        accountSummary: ADMIN_SUMMARY,
        initialSnapshot: makeRunningSnapshot(),
        autoFetch: false,
      }),
    )

    const allScopeInput = host.querySelector<HTMLInputElement>('[data-scope-option="all_automation"] input[type="radio"]')
    await act(async () => allScopeInput?.click())

    await act(async () => host.querySelector<HTMLButtonElement>('[data-action="open-pause-dialog"]')?.click())
    const confirmBtn = host.querySelector<HTMLButtonElement>('dialog[data-dialog-kind="pause-confirm"] [data-action="confirm-pause"]')
    expect(confirmBtn).not.toBeNull()
    await act(async () => confirmBtn?.click())

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [calledUrl, calledInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(calledUrl).toBe('/api/automation/pause')
    expect(calledInit.method).toBe('POST')
    const headers = new Headers(calledInit.headers)
    expect(headers.get('Idempotency-Key')).toBeTruthy()
    const parsedBody = JSON.parse(String(calledInit.body)) as { scope: string; idempotencyKey: string }
    expect(parsedBody.scope).toBe('all_automation')
    expect(parsedBody.idempotencyKey).toBe(headers.get('Idempotency-Key'))

    // 权威回执卡与顶栏常驻横幅均渲染，且 36 位 UUID 已被脱敏
    expect(host.querySelector('[data-automation-status="paused"]')).not.toBeNull()
    const banner = host.querySelector<HTMLElement>('[data-kill-switch-banner="active"]')
    expect(banner).not.toBeNull()
    expect(banner?.getAttribute('data-paused-scope')).toBe('all_automation')
    expect(banner?.textContent).toContain('自动化已暂停')

    const receiptCard = host.querySelector<HTMLElement>('[data-pause-receipt="paused"]')
    expect(receiptCard).not.toBeNull()
    expect(receiptCard?.textContent).toContain('自动化已暂停')
    expect(receiptCard?.textContent).toContain('26')
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('5. 硬性规则 1（失败绝不误报已暂停）：HTTP 503 / 409 / paused:false / 部分拦截失败均严禁显示「已暂停」或顶栏横幅，必须展示「本次未暂停」具体原因与一键重试', async () => {
    const failureResponses: Array<{ status: number; body: unknown; expectedReason: string }> = [
      {
        status: 503,
        body: { paused: false, reason: '自动化调度网关暂不可达，排期未被冻结' },
        expectedReason: '自动化调度网关暂不可达，排期未被冻结',
      },
      {
        status: 409,
        body: { paused: false, reasons: ['存在正在派发中的批次锁冲突，请稍后重试'] },
        expectedReason: '存在正在派发中的批次锁冲突，请稍后重试',
      },
      {
        status: 200,
        body: { paused: false, reason: '社媒渠道令牌刷新占用中，本次拦截未生效' },
        expectedReason: '社媒渠道令牌刷新占用中，本次拦截未生效',
      },
      {
        status: 200,
        body: {
          paused: true,
          partialFailure: true,
          failedTargets: ['自动跟进队列消费者未确认暂停信号'],
        },
        expectedReason: '自动跟进队列消费者未确认暂停信号',
      },
    ]

    let callIndex = 0
    const fetchMock = vi.fn(async () => {
      const current = failureResponses[callIndex]
      if (current) {
        callIndex += 1
        return jsonResponse(current.status, current.body)
      }
      return jsonResponse(200, {
        paused: true,
        scope: 'social_dispatch',
        receiptId: RECEIPT_UUID,
        pausedAt: '2026-12-17T12:25:00.000Z',
        frozenSocialCount: 14,
        frozenTotalCount: 14,
        resumableCount: 14,
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const { KillSwitchWorkbench } = await importRouteModule<KillSwitchWorkbenchModule>('kill-switch-workbench.tsx')
    await mountWithIntl(
      'zh-CN',
      h(KillSwitchWorkbench, {
        locale: 'zh-CN',
        accountSummary: ADMIN_SUMMARY,
        initialSnapshot: makeRunningSnapshot(),
        autoFetch: false,
      }),
    )

    // 首次通过确认弹窗提交 -> 命中 503
    await act(async () => host.querySelector<HTMLButtonElement>('[data-action="open-pause-dialog"]')?.click())
    await act(async () => host.querySelector<HTMLButtonElement>('dialog[data-dialog-kind="pause-confirm"] [data-action="confirm-pause"]')?.click())

    for (const expected of failureResponses) {
      // 严禁出现已暂停徽标、顶栏已暂停横幅或已暂停回执卡！
      expect(host.querySelector('[data-automation-status="paused"]')).toBeNull()
      expect(host.querySelector('[data-automation-status="running"]')).not.toBeNull()
      expect(host.querySelector('[data-kill-switch-banner]')).toBeNull()
      expect(host.querySelector('[data-pause-receipt="paused"]')).toBeNull()

      const alertEl = host.querySelector<HTMLElement>('[data-pause-failure-alert]')
      expect(alertEl).not.toBeNull()
      expect(alertEl?.getAttribute('role')).toBe('alert')
      expect(alertEl?.textContent).toContain('本次未暂停')
      expect(alertEl?.textContent).toContain(expected.expectedReason)

      const retryBtn = alertEl?.querySelector<HTMLButtonElement>('[data-action="retry-pause"]')
      expect(retryBtn).not.toBeNull()
      expect(retryBtn?.className).toContain('min-h-11')

      // 点击一键重试进入下一轮校验（最后一轮转为真实成功）
      await act(async () => retryBtn?.click())
    }

    // 第 5 次返回权威 paused:true 且无部分失败后，才真正切换为已暂停态并挂载顶栏横幅
    expect(fetchMock).toHaveBeenCalledTimes(failureResponses.length + 1)
    expect(host.querySelector('[data-pause-failure-alert]')).toBeNull()
    expect(host.querySelector('[data-automation-status="paused"]')).not.toBeNull()
    expect(host.querySelector('[data-kill-switch-banner="active"]')).not.toBeNull()
    expect(host.querySelector('[data-pause-receipt="paused"]')).not.toBeNull()
  })

  it('6. 硬性规则 2（恢复前必须再次经原生 <dialog> 确认）：点击顶栏横幅或主面板恢复按钮严禁直发请求，弹窗展示待恢复数与已撤排期不重发提示，确认后才调 POST /api/automation/resume', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(200, {
        paused: false,
        resumed: true,
        resumedAt: '2026-12-17T13:00:00.000Z',
        restoredCount: 11,
        skippedWithdrawnCount: 3,
        queueCounts: {
          socialPendingCount: 11,
          followUpScheduledCount: 6,
          weeklyReportScheduledCount: 2,
          withdrawnDuringPauseCount: 0,
        },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const { KillSwitchWorkbench } = await importRouteModule<KillSwitchWorkbenchModule>('kill-switch-workbench.tsx')
    await mountWithIntl(
      'zh-CN',
      h(KillSwitchWorkbench, {
        locale: 'zh-CN',
        accountSummary: ADMIN_SUMMARY,
        initialSnapshot: makePausedSnapshot('social_dispatch'),
        autoFetch: false,
      }),
    )

    // 顶栏横幅已常驻显示
    const banner = host.querySelector<HTMLElement>('[data-kill-switch-banner="active"]')
    expect(banner).not.toBeNull()
    expect(banner?.getAttribute('data-paused-scope')).toBe('social_dispatch')

    // 1) 点击顶栏横幅「恢复运行」-> 仅打开原生 <dialog>，0 次网络请求
    const bannerResumeBtn = banner?.querySelector<HTMLButtonElement>('[data-action="open-resume-from-banner"]')
    expect(bannerResumeBtn).not.toBeNull()
    await act(async () => bannerResumeBtn?.click())
    expect(fetchMock).not.toHaveBeenCalled()

    const resumeDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="resume-confirm"]')
    expect(resumeDialog).not.toBeNull()
    expect(resumeDialog?.open).toBe(true)
    expect(resumeDialog?.getAttribute('role')).toBeNull()
    expect(resumeDialog?.getAttribute('aria-modal')).toBeNull()
    expect(resumeDialog?.querySelector('[data-resume-metric="resumable"]')?.textContent).toContain('11')
    expect(resumeDialog?.querySelector('[data-resume-metric="withdrawn"]')?.textContent).toContain('3')
    expect(resumeDialog?.querySelector('[data-resume-withdrawn-guard]')?.textContent).toContain('暂停期间商户已手工撤回的排期不会因恢复而重新发送')

    // 取消恢复 -> 0 次请求，保持已暂停与顶栏横幅
    await act(async () => resumeDialog?.querySelector<HTMLButtonElement>('[data-action="cancel-resume"]')?.click())
    expect(resumeDialog?.open).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(host.querySelector('[data-kill-switch-banner="active"]')).not.toBeNull()

    // 2) 点击主面板「恢复自动化运行」-> 同样先弹原生 <dialog>，不直发请求
    const panelResumeBtn = host.querySelector<HTMLButtonElement>('[data-action="open-resume-from-panel"]')
    expect(panelResumeBtn).not.toBeNull()
    await act(async () => panelResumeBtn?.click())
    expect(fetchMock).not.toHaveBeenCalled()
    expect(resumeDialog?.open).toBe(true)

    // 点击确认恢复后才真正发出 POST /api/automation/resume
    const confirmResumeBtn = resumeDialog?.querySelector<HTMLButtonElement>('[data-action="confirm-resume"]')
    expect(confirmResumeBtn).not.toBeNull()
    await act(async () => confirmResumeBtn?.click())

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [resumeUrl, resumeInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(resumeUrl).toBe('/api/automation/resume')
    expect(resumeInit.method).toBe('POST')
    expect(new Headers(resumeInit.headers).get('Idempotency-Key')).toBeTruthy()

    // 恢复成功后顶栏暂停横幅消失，状态回到 running，展示已恢复回执
    expect(host.querySelector('[data-kill-switch-banner]')).toBeNull()
    expect(host.querySelector('[data-automation-status="running"]')).not.toBeNull()
    expect(host.querySelector('[data-resume-receipt="resumed"]')).not.toBeNull()
  })

  it('7. 恢复接口失败（HTTP 500 或 resumed:false）时严格保留已暂停原状态与顶栏常驻横幅，并展示具体失败原因', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(500, {
        paused: true,
        resumed: false,
        reason: '排期解锁队列连接超时，工作流仍处于暂停保护中',
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const { KillSwitchWorkbench } = await importRouteModule<KillSwitchWorkbenchModule>('kill-switch-workbench.tsx')
    await mountWithIntl(
      'zh-CN',
      h(KillSwitchWorkbench, {
        locale: 'zh-CN',
        accountSummary: ADMIN_SUMMARY,
        initialSnapshot: makePausedSnapshot('all_automation'),
        autoFetch: false,
      }),
    )

    await act(async () => host.querySelector<HTMLButtonElement>('[data-action="open-resume-from-banner"]')?.click())
    await act(async () => host.querySelector<HTMLButtonElement>('dialog[data-dialog-kind="resume-confirm"] [data-action="confirm-resume"]')?.click())

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-automation-status="paused"]')).not.toBeNull()
    expect(host.querySelector('[data-kill-switch-banner="active"]')).not.toBeNull()

    const resumeAlert = host.querySelector<HTMLElement>('[data-resume-failure-alert]')
    expect(resumeAlert).not.toBeNull()
    expect(resumeAlert?.getAttribute('role')).toBe('alert')
    expect(resumeAlert?.textContent).toContain('排期解锁队列连接超时，工作流仍处于暂停保护中')
    expect(resumeAlert?.querySelector('[data-action="retry-resume"]')).not.toBeNull()
  })

  it('8. 在途防重连点保护：暂停确认与恢复确认在请求在途期间禁用提交按钮且同步连点仅发出 1 次 POST 请求', async () => {
    let resolvePause!: (res: Response) => void
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolvePromise) => {
          resolvePause = resolvePromise
        }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const { KillSwitchWorkbench } = await importRouteModule<KillSwitchWorkbenchModule>('kill-switch-workbench.tsx')
    await mountWithIntl(
      'zh-CN',
      h(KillSwitchWorkbench, {
        locale: 'zh-CN',
        accountSummary: ADMIN_SUMMARY,
        initialSnapshot: makeRunningSnapshot(),
        autoFetch: false,
      }),
    )

    await act(async () => host.querySelector<HTMLButtonElement>('[data-action="open-pause-dialog"]')?.click())
    const confirmPauseBtn = host.querySelector<HTMLButtonElement>('dialog[data-dialog-kind="pause-confirm"] [data-action="confirm-pause"]')
    expect(confirmPauseBtn).not.toBeNull()

    // 同一事件循环内连续点击两次，仅允许发出 1 次 POST 请求
    await act(async () => {
      confirmPauseBtn?.click()
      confirmPauseBtn?.click()
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(confirmPauseBtn?.disabled).toBe(true)
    expect(confirmPauseBtn?.getAttribute('aria-busy')).toBe('true')

    await act(async () => {
      resolvePause(
        jsonResponse(200, {
          paused: true,
          scope: 'social_dispatch',
          receiptId: RECEIPT_UUID,
          pausedAt: '2026-12-17T14:00:00.000Z',
          frozenSocialCount: 14,
          frozenTotalCount: 14,
          resumableCount: 14,
        }),
      )
    })

    expect(host.querySelector('[data-automation-status="paused"]')).not.toBeNull()
  })

  it('9. 403 只读角色（viewer 或服务端 403）权限门禁：隐藏全部暂停/恢复写按钮并展示无权操作说明，0 写请求', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(403, { role: 'viewer', paused: true, activeScope: 'social_dispatch' }))
    vi.stubGlobal('fetch', fetchMock)

    const { KillSwitchWorkbench } = await importRouteModule<KillSwitchWorkbenchModule>('kill-switch-workbench.tsx')
    await mountWithIntl(
      'zh-CN',
      h(KillSwitchWorkbench, {
        locale: 'zh-CN',
        accountSummary: VIEWER_SUMMARY,
        initialSnapshot: {
          ...makePausedSnapshot('social_dispatch'),
          actorRole: 'viewer',
        },
        autoFetch: false,
      }),
    )

    expect(host.querySelector('[data-kill-switch-readonly-notice]')).not.toBeNull()
    expect(host.querySelector('[data-action="open-pause-dialog"]')).toBeNull()
    expect(host.querySelector('[data-action="open-resume-from-banner"]')).toBeNull()
    expect(host.querySelector('[data-action="open-resume-from-panel"]')).toBeNull()
    expect(host.querySelector('[data-banner-readonly="true"]')).not.toBeNull()

    // 测试 autoFetch 收到 HTTP 403 时同样进入只读门禁
    await mountWithIntl(
      'zh-CN',
      h(KillSwitchWorkbench, {
        locale: 'zh-CN',
        accountSummary: ADMIN_SUMMARY,
        autoFetch: true,
      }),
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-kill-switch-readonly-notice]')).not.toBeNull()
    expect(host.querySelector('[data-action="open-pause-dialog"]')).toBeNull()
    expect(host.querySelector('[data-action="open-resume-from-panel"]')).toBeNull()
  })

  it('10. 390px 移动工作台与 1440px 桌面英文双视口响应式：英文零中文残留、按钮与单选卡片全量 min-h-11、独立 KillSwitchStatusBanner 可复用', async () => {
    const { KillSwitchWorkbench } = await importRouteModule<KillSwitchWorkbenchModule>('kill-switch-workbench.tsx')
    const { KillSwitchStatusBanner } = await importRouteModule<KillSwitchBannerModule>('kill-switch-banner.tsx')

    // 独立验证可复用顶栏横幅组件未暂停时不渲染，已暂停时英文渲染且零中文残留
    const onRequestResume = vi.fn()
    await mountWithIntl(
      'en',
      h(KillSwitchStatusBanner, {
        locale: 'en',
        paused: false,
        activeScope: null,
        canManage: true,
        onRequestResume,
      }),
    )
    expect(host.querySelector('[data-kill-switch-banner]')).toBeNull()

    await mountWithIntl(
      'en',
      h(KillSwitchStatusBanner, {
        locale: 'en',
        paused: true,
        activeScope: 'all_automation',
        frozenTotalCount: 19,
        canManage: true,
        onRequestResume,
      }),
    )
    expect(host.querySelector('[data-kill-switch-banner="active"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    await act(async () => host.querySelector<HTMLButtonElement>('[data-action="open-resume-from-banner"]')?.click())
    expect(onRequestResume).toHaveBeenCalledTimes(1)

    // 390px 移动视口 + 1440px 桌面英文视口触控尺寸与溢出检查
    for (const mode of ['mobile', 'desktop'] as const) {
      await mountWithIntl(
        'en',
        h(KillSwitchWorkbench, {
          locale: 'en',
          accountSummary: { ...ADMIN_SUMMARY, scopeKey: `ORG-11115511:ACT-AAAAEE22:admin:en:${mode}` },
          initialSnapshot: makeRunningSnapshot(),
          autoFetch: false,
          viewportMode: mode,
        }),
      )

      expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

      const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>('button'))
      expect(buttons.length).toBeGreaterThan(0)
      for (const btn of buttons) {
        expect(btn.className, `按钮缺少 min-h-11: ${btn.textContent}`).toContain('min-h-11')
      }

      for (const scope of ['social_dispatch', 'all_automation'] as const) {
        const optionCard = host.querySelector<HTMLElement>(`[data-scope-option="${scope}"]`)
        expect(optionCard).not.toBeNull()
        expect(optionCard?.className).toContain('min-h-11')
      }
    }
  })

  it('11. RSC page.tsx / loading.tsx / error.tsx 路由边界：鉴权调用、本地演示守卫、UUID 脱敏与错误不泄露凭据', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(200, {
        paused: false,
        role: 'admin',
        queueCounts: {
          socialPendingCount: 5,
          followUpScheduledCount: 3,
          weeklyReportScheduledCount: 1,
          withdrawnDuringPauseCount: 0,
        },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const pageMod = await importRouteModule<{ default: () => Promise<ReactElement> }>('page.tsx')
    const tree = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    await mountWithIntl('zh-CN', tree)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
    expect(host.querySelector('[data-kill-switch-workbench]')).not.toBeNull()

    // 未开通本地演示会话渲染温和提示组件 LocalDemoNotice
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoTree = await pageMod.default()
    await mountWithIntl('zh-CN', demoTree)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()

    // loading.tsx 渲染 aria-busy 骨架屏与 reduced-motion，无重复 <main>
    const loadingMod = await importRouteModule<{ default: ComponentType }>('loading.tsx')
    await mountWithIntl('zh-CN', h(loadingMod.default))
    const loadingEl = host.querySelector('[data-route-state="loading"]')
    expect(loadingEl?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    // error.tsx 渲染 role="alert" 与 min-h-11 重试按钮且绝不泄露 postgres:// 凭据或堆栈
    const errorMod = await importRouteModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')
    const reset = vi.fn()
    const leakyErr = Object.assign(new Error('FATAL postgres://admin:topsecret@db.internal:5432/waimao'), {
      digest: 'KS_ERR_502',
      stack: 'Error: secret-stack\n    at /srv/internal/pause.ts:88:3',
    })
    await mountWithIntl('zh-CN', h(errorMod.default, { error: leakyErr, reset }))
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent).not.toContain('postgres://')
    expect(host.textContent).not.toContain('secret-stack')
    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(reset).toHaveBeenCalledTimes(1)
  })
})
