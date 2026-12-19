// @vitest-environment happy-dom
// ADM-AUTOMATION-APPROVALS-UI 独立验收锁测（J2-03 TDD 先行 · UI-DK-15 / P1）：
// 1. 独占路径与路由边界：apps/admin/src/app/automation/approvals/**（page.tsx requireSession + AppShell + LocalDemoNotice、loading.tsx、'use client' error.tsx、无 'use client' 纯 RSC 领域模型），零触碰 /automation/page.tsx 等兄弟路径；
// 2. Tokens v2、原生 <dialog> 与无障碍卫生：零硬编码 hex/rgb/hsl/oklch 色值与任意像素字号，原生 <dialog> 严禁冗余 role="dialog" / aria-modal，全交互控件满足 min-h-11（>=44px）；
// 3. 双语对称与文案卫生：messages.zh-CN.json 与 messages.en.json 100% 键集对齐、英文零中文残留、零内部规范代号与调试自证口吻、零原始 UUID；
// 4. 纯领域模型：UUID 全局脱敏与短业务参考码（APV-XXXXXX / WFL-XXXXXX / GRT-XXXXXX）、到期倒计时分级（NORMAL / URGENT / EXPIRED / UNSCHEDULED）、风险等级（HIGH / MEDIUM / LOW）× 四类动作（SITE_PATCH / QUOTE_FOLLOW_UP / SOCIAL_DRAFT / INQUIRY_ESCALATION）筛选、审批校验（驳回原因 >= 4 字符、高风险批准显式勾选影响范围确认）；
// 5. 页面实接与汇总展示：直连 GET /api/merchant/workflows/runs 与 GET /api/merchant/automation/grants（cache: 'no-store'），展示 L0–L3 自动执行级别与升级依据指标、常设授权与首封撤销窗口摘要、运行中工作流、待审队列（拟执行动作预览、影响范围、倒计时）及指向 /automation 一键急停的诚实跳转链接，全 DOM（textContent 与 innerHTML）零 36 位原始 UUID 泄漏；
// 6. 会话/演示守卫与异常降级：未登录拦截、未开通本地演示工作区渲染 LocalDemoNotice（零业务请求）、队列真实空态、404 待接入兜底态与 503 错误就地重试恢复；
// 7. 原生 <dialog> 批准/驳回二次确认闭环：驳回原因 < 4 字符阻断提交（零 POST、aria-invalid="true"、role="alert"、聚焦输入框），高风险批准未勾选范围确认阻断提交（零 POST、aria-invalid="true"、role="alert"、聚焦复选框），低/中风险直接确认，取消关闭精准归焦触发按钮，POST 503 失败保留输入并支持重试。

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

let activeLocale: EnabledAdminLocale = 'zh-CN'

vi.mock('@/server/session', () => ({ requireSession: requireSessionMock }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: demoGuardMock }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => activeLocale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: activeLocale, messages: MESSAGES[activeLocale], namespace }),
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = resolve(HERE, '../src')
const APPROVALS_DIR = resolve(ADMIN_SRC, 'app/automation/approvals')

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const TENANT_UUID = '10101010-2020-4030-8040-505050505050'
const USER_UUID = '20202020-3030-4040-8050-606060606060'
const APPROVAL_HIGH_SITE_UUID = 'a1b2c3d4-1111-4222-8333-444444444401'
const APPROVAL_HIGH_QUOTE_UUID = 'b2c3d4e5-2222-4333-8444-555555555502'
const APPROVAL_MEDIUM_SOCIAL_UUID = 'c3d4e5f6-3333-4444-8555-666666666603'
const APPROVAL_LOW_INQUIRY_UUID = 'd4e5f6a7-4444-4555-8666-777777777704'
const WORKFLOW_RUN_1_UUID = 'e5f6a7b8-5555-4666-8777-888888888805'
const WORKFLOW_RUN_2_UUID = 'f6a7b8c9-6666-4777-8888-999999999906'
const GRANT_1_UUID = '71727374-7777-4888-8999-aaaaaaaaaa07'
const GRANT_2_UUID = '81828384-8888-4999-8aaa-bbbbbbbbbb08'
const REFERENCE_NOW_ISO = '2026-12-16T08:00:00.000Z'

type ApprovalRiskTier = 'HIGH' | 'MEDIUM' | 'LOW'
type ApprovalCategory = 'SITE_PATCH' | 'QUOTE_FOLLOW_UP' | 'SOCIAL_DRAFT' | 'INQUIRY_ESCALATION'
type AutonomyLevel = 'L0' | 'L1' | 'L2' | 'L3'

interface RouteErrorBoundaryProps {
  error: Error & { digest?: string }
  reset: () => void
}

interface WorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly referenceNowIso?: string
  readonly initialSnapshot?: unknown
}

interface ApprovalQueueItem {
  readonly refCode: string
  readonly title: string
  readonly category: ApprovalCategory
  readonly riskTier: ApprovalRiskTier
  readonly proposedAction: string
  readonly impactScope: string
  readonly affectedTargetSummary: string
  readonly expiresAtIso: string | null
  readonly createdAtUtc: string | null
  readonly requestedByLabel: string
  readonly status: 'PENDING' | 'APPROVED' | 'REJECTED'
}

interface ApprovalsModelModule {
  readonly APPROVAL_RISK_TIERS: readonly ApprovalRiskTier[]
  readonly APPROVAL_CATEGORIES: readonly ApprovalCategory[]
  readonly AUTONOMY_LEVELS: readonly AutonomyLevel[]
  readonly MIN_REJECTION_REASON_LENGTH: number
  readonly scrubUuidText: (text: string) => string
  readonly formatShortRefCode: (rawId: string, prefix?: string) => string
  readonly formatUtcTimestamp: (iso: string | null | undefined) => string | null
  readonly computeExpiryCountdown: (
    expiresAtIso: string | null | undefined,
    referenceNowMs: number,
  ) => {
    readonly state: 'EXPIRED' | 'URGENT' | 'NORMAL' | 'UNSCHEDULED'
    readonly remainingMinutes: number | null
    readonly hoursPart: number
    readonly minutesPart: number
  }
  readonly filterPendingApprovals: (
    items: readonly ApprovalQueueItem[],
    filters: {
      readonly risk: 'ALL' | ApprovalRiskTier
      readonly category: 'ALL' | ApprovalCategory
    },
  ) => readonly ApprovalQueueItem[]
  readonly validateApprovalDecision: (input: {
    readonly decision: 'APPROVE' | 'REJECT'
    readonly riskTier: ApprovalRiskTier
    readonly reason: string
    readonly scopeAcknowledged: boolean
  }) => { readonly ok: true } | { readonly ok: false; readonly errorCode: 'REASON_TOO_SHORT' | 'HIGH_RISK_ACK_REQUIRED' }
  readonly buildApprovalDecisionUrl: (rawTargetId: string) => string | null
  readonly parseApprovalsWorkspacePayload: (input: { readonly workflowsPayload: unknown; readonly grantsPayload: unknown }) => {
    readonly snapshot: {
      readonly approvals: readonly ApprovalQueueItem[]
      readonly runs: readonly {
        readonly refCode: string
        readonly title: string
        readonly category: ApprovalCategory
        readonly currentStep: string
        readonly status: 'AWAITING_APPROVAL' | 'RUNNING' | 'PAUSED' | 'COMPLETED'
        readonly updatedAtUtc: string | null
      }[]
      readonly grants: readonly {
        readonly refCode: string
        readonly scopeTitle: string
        readonly capSummary: string
        readonly validUntilUtc: string | null
        readonly signerLabel: string
        readonly status: 'ACTIVE' | 'EXPIRING_SOON' | 'PAUSED'
      }[]
      readonly autonomy: {
        readonly currentLevel: AutonomyLevel
        readonly recommendedLevel: AutonomyLevel | null
        readonly firstReplyUndoWindowMinutes: number
        readonly metrics: {
          readonly consecutivePassCount: number
          readonly zeroBlockDays: number
          readonly avgReviewMinutes: number
        }
      }
    }
    readonly targetIdByRef: Readonly<Record<string, string>>
  }
  readonly buildStandbyApprovalsWorkspace: (locale: EnabledAdminLocale) => {
    readonly snapshot: {
      readonly approvals: readonly ApprovalQueueItem[]
    }
    readonly targetIdByRef: Readonly<Record<string, string>>
  }
}

async function loadApprovalsModule<T>(fileName: string): Promise<T> {
  const abs = resolve(APPROVALS_DIR, fileName)
  return (await import(/* @vite-ignore */ abs)) as T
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

function setTextControlValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
  })
}

async function flushAsync(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await new Promise((r) => setTimeout(r, 0))
  })
}

function buildWorkflowsFixture(locale: EnabledAdminLocale = 'zh-CN') {
  const isEn = locale === 'en'
  return {
    approvals: [
      {
        id: APPROVAL_HIGH_SITE_UUID,
        title: isEn ? 'Update homepage hero MOQ & lead-time facts' : '更新首页首屏起订量与交期事实参数',
        category: 'SITE_PATCH',
        riskTier: 'HIGH',
        proposedAction: isEn
          ? 'Stage draft patch on /en and /de landing hero blocks with verified MOQ 200 pcs'
          : '在英文与德文落地页首屏区块写入经核实的 MOQ 200 件草稿补丁',
        impactScope: isEn ? 'Affects 2 public locale landing pages upon next release' : '下次发布时影响 2 个公开语种落地页区块',
        affectedTargetSummary: isEn ? '2 locale pages (/en, /de) · Node ' + TENANT_UUID : '2 个语种页面（/en, /de）· 节点 ' + TENANT_UUID,
        expiresAt: '2026-12-16T09:15:00.000Z',
        createdAt: '2026-12-16T07:20:00.000Z',
        requestedBy: isEn ? `Catalog Sync Bot (${USER_UUID})` : `目录同步助手 (${USER_UUID})`,
        status: 'PENDING',
      },
      {
        id: APPROVAL_HIGH_QUOTE_UUID,
        title: isEn ? 'Send FOB Ningbo validity reminder for Q-2026-0142' : '发送报价单 Q-2026-0142 到期前跟进邮件',
        category: 'QUOTE_FOLLOW_UP',
        riskTier: 'HIGH',
        proposedAction: isEn
          ? 'Dispatch external email reminder 48h before quote expiry without altering unit price'
          : '在报价有效期截止前 48 小时向买家发送外部提醒邮件（不改动单价）',
        impactScope: isEn ? 'External email to 1 buyer procurement contact (USD 18,400.00)' : '对外发送至 1 位买家采购联系人（涉及报价 USD 18,400.00）',
        affectedTargetSummary: isEn ? 'Quote Q-2026-0142 · 1 external recipient' : '报价单 Q-2026-0142 · 1 位外部收件人',
        expiresAt: '2026-12-16T08:45:00.000Z',
        createdAt: '2026-12-16T07:10:00.000Z',
        requestedBy: isEn ? 'Quote Follow-up Workflow' : '报价跟进工作流',
        status: 'PENDING',
      },
      {
        id: APPROVAL_MEDIUM_SOCIAL_UUID,
        title: isEn ? 'Queue LinkedIn product spotlight draft for LED High-Bay' : '排期 LinkedIn 工矿灯新品图文草稿',
        category: 'SOCIAL_DRAFT',
        riskTier: 'MEDIUM',
        proposedAction: isEn
          ? 'Queue Tuesday 14:00 UTC LinkedIn post using verified IP65 datasheet facts'
          : '按已核实 IP65 规格书事实排期周二 14:00 UTC LinkedIn 帖子',
        impactScope: isEn ? '1 brand social channel · reversible before scheduled slot' : '1 个品牌社媒账号 · 排期发帖前可随时撤回',
        affectedTargetSummary: isEn ? 'LinkedIn Corporate Page · 1 scheduled draft' : 'LinkedIn 企业主页 · 1 条排期草稿',
        expiresAt: '2026-12-16T14:30:00.000Z',
        createdAt: '2026-12-16T06:50:00.000Z',
        requestedBy: isEn ? 'Social Planner' : '社媒排期助手',
        status: 'PENDING',
      },
      {
        id: APPROVAL_LOW_INQUIRY_UUID,
        title: isEn ? 'Escalate unanswered German OEM inquiry to backup sales lead' : '将超时未回复的德国 OEM 询盘升级提醒至备选主管',
        category: 'INQUIRY_ESCALATION',
        riskTier: 'LOW',
        proposedAction: isEn
          ? 'Notify internal backup sales lead via workspace inbox and assign follow-up tag'
          : '向内部备选销售主管发送工作台提醒并标记优先跟进',
        impactScope: isEn ? 'Internal team notification only · zero external buyer message' : '仅内部团队通知 · 不向买家外发任何消息',
        affectedTargetSummary: isEn ? 'Inquiry INQ-2026-0189 · 1 internal assignee' : '询盘 INQ-2026-0189 · 1 位内部接手人',
        expiresAt: '2026-12-16T18:00:00.000Z',
        createdAt: '2026-12-16T07:40:00.000Z',
        requestedBy: isEn ? 'SLA Escalation Rule' : '超时升级规则',
        status: 'PENDING',
      },
    ],
    runs: [
      {
        id: WORKFLOW_RUN_1_UUID,
        title: isEn ? 'Site Datasheet Patch Pipeline' : '站点规格参数同步流水线',
        category: 'SITE_PATCH',
        currentStep: isEn ? `Awaiting owner approval (${APPROVAL_HIGH_SITE_UUID})` : `等待人工审批 (${APPROVAL_HIGH_SITE_UUID})`,
        status: 'AWAITING_APPROVAL',
        updatedAt: '2026-12-16T07:20:00.000Z',
      },
      {
        id: WORKFLOW_RUN_2_UUID,
        title: isEn ? 'SLA 4h Unanswered Inquiry Watcher' : '新询盘 4 小时超时巡检工作流',
        category: 'INQUIRY_ESCALATION',
        currentStep: isEn ? 'Scanning SLA window and queuing escalation alert' : '扫描响应时限并生成内部升级提醒',
        status: 'RUNNING',
        updatedAt: '2026-12-16T07:45:00.000Z',
      },
    ],
  }
}

function buildGrantsFixture(locale: EnabledAdminLocale = 'zh-CN') {
  const isEn = locale === 'en'
  return {
    autonomy: {
      currentLevel: 'L1',
      recommendedLevel: 'L2',
      firstReplyUndoWindowMinutes: 15,
      metrics: {
        consecutivePassCount: 28,
        zeroBlockDays: 14,
        avgReviewMinutes: 6,
      },
    },
    grants: [
      {
        id: GRANT_1_UUID,
        scopeTitle: isEn ? 'Internal Inquiry SLA Escalation' : '询盘超时内部升级提醒',
        capSummary: isEn ? 'Up to 20 internal alerts / day' : '每日上限 20 次内部升级通知',
        validUntil: '2027-03-31T00:00:00.000Z',
        signer: isEn ? `Workspace Owner (${USER_UUID})` : `店铺所有者 (${USER_UUID})`,
        status: 'ACTIVE',
      },
      {
        id: GRANT_2_UUID,
        scopeTitle: isEn ? 'Social Scheduled Draft Pre-check' : '社媒排期草稿合规预检',
        capSummary: isEn ? 'Up to 5 scheduled posts / week' : '每周上限 5 条受控排期帖子',
        validUntil: '2026-12-28T00:00:00.000Z',
        signer: isEn ? 'Marketing Lead' : '营销负责人',
        status: 'EXPIRING_SOON',
      },
    ],
  }
}

function assertNoUuidLeak(container: Element): void {
  expect(container.textContent ?? '').not.toMatch(UUID_RE)
  expect(container.innerHTML).not.toMatch(UUID_RE)
}

function assertTouchTargetControls(container: Element): void {
  const controls = Array.from(container.querySelectorAll<HTMLElement>('button, a[href], select, textarea, input:not([type="checkbox"]):not([type="radio"])'))
  expect(controls.length).toBeGreaterThan(0)
  for (const el of controls) {
    expect(el.className, `控件缺少 min-h-11: <${el.tagName.toLowerCase()}> ${el.textContent?.trim() ?? ''}`).toMatch(/\b(min-h-11|size-11)\b/)
  }
  const checkboxes = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
  for (const cb of checkboxes) {
    expect(cb.id, 'checkbox 必须有显式 id 以绑定 label').not.toBe('')
    const linkedLabel = container.querySelector<HTMLLabelElement>(`label[for="${cb.id}"]`)
    expect(linkedLabel, `checkbox #${cb.id} 缺少关联 label`).not.toBeNull()
    expect(linkedLabel?.className ?? '', `checkbox label #${cb.id} 缺少 min-h-11`).toMatch(/\bmin-h-11\b/)
  }
}

describe('ADM-AUTOMATION-APPROVALS-UI · 商户后台 /automation/approvals 自动化授权与审批中心（UI-DK-15）', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({ tenantId: TENANT_UUID, userId: USER_UUID })
    demoGuardMock.mockReset().mockResolvedValue(false)
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ''
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountWithIntl(locale: EnabledAdminLocale, node: ReactNode): Promise<void> {
    activeLocale = locale
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' }, node))
    })
    await flushAsync()
  }

  async function renderFullApprovalsPage(locale: EnabledAdminLocale): Promise<HTMLElement> {
    activeLocale = locale
    const mod = await loadApprovalsModule<{ default: () => Promise<ReactElement<{ current: string; title: string; children: ReactNode }>> }>('page.tsx')
    const callsBefore = requireSessionMock.mock.calls.length
    const shellElement = await mod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(callsBefore + 1)
    expect(shellElement.type).toBe(AppShell)
    expect(shellElement.props.current).toBe('/automation/approvals')
    const renderedShell = await AppShell(shellElement.props)
    await mountWithIntl(locale, renderedShell)
    const main = host.querySelector<HTMLElement>('main#main')
    if (!main) throw new Error('缺少 AppShell main#main 地标')
    return main
  }

  it('1. 独占路径结构、纯 RSC 领域模型、原生 <dialog> 零冗余 ARIA、Tokens v2 零硬编码色值与 loading/error 边界完备', async () => {
    expect(existsSync(APPROVALS_DIR), '缺少 apps/admin/src/app/automation/approvals 目录').toBe(true)

    for (const required of [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'automation-approvals-model.ts',
      'autonomy-grants-summary-section.tsx',
      'approval-queue-section.tsx',
      'approval-decision-dialog.tsx',
      'automation-approvals-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]) {
      expect(existsSync(join(APPROVALS_DIR, required)), `缺少 ${required}`).toBe(true)
    }

    const pageSrc = readFileSync(join(APPROVALS_DIR, 'page.tsx'), 'utf8')
    expect(pageSrc).toContain('requireSession')
    expect(pageSrc).toContain('AppShell')
    expect(pageSrc).toContain('isUnprovisionedLocalDemoSession')
    expect(pageSrc).toContain('LocalDemoNotice')
    expect(pageSrc).toContain('/automation')

    const errorSrc = readFileSync(join(APPROVALS_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const modelSrc = stripComments(readFileSync(join(APPROVALS_DIR, 'automation-approvals-model.ts'), 'utf8'))
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const dialogSrc = stripComments(readFileSync(join(APPROVALS_DIR, 'approval-decision-dialog.tsx'), 'utf8'))
    expect(dialogSrc).toContain('<dialog')
    expect(dialogSrc).not.toMatch(/role\s*=\s*["']dialog["']/)
    expect(dialogSrc).not.toMatch(/aria-modal/)

    for (const entry of readdirSync(APPROVALS_DIR)) {
      if (!entry.endsWith('.ts') && !entry.endsWith('.tsx')) continue
      const clean = stripComments(readFileSync(join(APPROVALS_DIR, entry), 'utf8'))
      expect(clean, `${entry} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(clean, `${entry} 禁止硬编码 rgb/hsl/oklch 函数`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla|oklch)\s*\(/)
      expect(clean, `${entry} 禁止硬编码任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
    }

    const loadingMod = await loadApprovalsModule<{ default: ComponentType }>('loading.tsx')
    const errorMod = await loadApprovalsModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')

    for (const locale of ['zh-CN', 'en'] as const) {
      await mountWithIntl(locale, h(loadingMod.default))
      const loadingRegion = host.querySelector('[data-route-state="loading"]')
      expect(loadingRegion).not.toBeNull()
      expect(loadingRegion?.getAttribute('aria-busy')).toBe('true')
      expect(host.querySelector('main')).toBeNull()
      expect(host.innerHTML).toContain('motion-reduce:animate-none')
      if (locale === 'en') expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

      const reset = vi.fn()
      const leakyError = Object.assign(new Error(`FATAL postgres://admin:secret@db.internal/app approval=${APPROVAL_HIGH_SITE_UUID}`), {
        digest: 'APPR_ERR_01',
        stack: 'Error: secret-stack-trace\n    at /srv/internal/approvals.ts:44:9',
      })
      await mountWithIntl(locale, h(errorMod.default, { error: leakyError, reset }))
      expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
      expect(host.querySelector('[role="alert"]')).not.toBeNull()
      expect(host.querySelector('main')).toBeNull()
      expect(host.textContent ?? '').not.toContain('postgres://')
      expect(host.textContent ?? '').not.toContain('secret-stack-trace')
      assertNoUuidLeak(host)

      const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
      expect(retryBtn?.className).toContain('min-h-11')
      await act(async () => retryBtn?.click())
      expect(reset).toHaveBeenCalledTimes(1)
      expect(host.querySelector('a[data-route-action="home"]')?.getAttribute('href')).toBe('/')
      if (locale === 'en') expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    }
  })

  it('2. 双语文案文件 100% 键集对齐、英文零中文残留、零内部规范代号与调试口吻', () => {
    const zhRaw = JSON.parse(readFileSync(join(APPROVALS_DIR, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enRaw = JSON.parse(readFileSync(join(APPROVALS_DIR, 'messages.en.json'), 'utf8')) as unknown
    const zhFlat = flattenStrings(zhRaw)
    const enFlat = flattenStrings(enRaw)

    expect(Object.keys(zhFlat).length).toBeGreaterThan(40)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en 空文案: ${key}`).not.toBe('')
      expect(val, `en 残留中文字符: ${key}`).not.toMatch(/[\u4e00-\u9fff]/)
    }

    for (const [key, val] of Object.entries({ ...zhFlat, ...enFlat })) {
      expect(val, `文案泄露内部代号或调试口吻: ${key}`).not.toMatch(
        /\b(?:UI-DK-15|UI-DK-00|D05|D12|D15|D17|D18|D34|D41|FRZ09|OX01|A3-15|A3-06|A3-04|B2-07|B2-05|B2-06|C9-04|C9-05|L09|L12|R3|I1|I3)\b|模拟|原型演示|不展示写死假数|绝不展示虚构成功率/,
      )
      expect(val, `文案禁止包含原始 UUID: ${key}`).not.toMatch(UUID_RE)
    }
  })

  it('3. 纯领域模型精确完成 UUID 全局脱敏、倒计时分级、风险×类别筛选与批准/驳回校验规则', async () => {
    const model = await loadApprovalsModule<ApprovalsModelModule>('automation-approvals-model.ts')

    expect(model.APPROVAL_RISK_TIERS).toEqual(['HIGH', 'MEDIUM', 'LOW'])
    expect(model.APPROVAL_CATEGORIES).toEqual(['SITE_PATCH', 'QUOTE_FOLLOW_UP', 'SOCIAL_DRAFT', 'INQUIRY_ESCALATION'])
    expect(model.AUTONOMY_LEVELS).toEqual(['L0', 'L1', 'L2', 'L3'])
    expect(model.MIN_REJECTION_REASON_LENGTH).toBe(4)

    const scrubbed = model.scrubUuidText(`Approval ${APPROVAL_HIGH_SITE_UUID} requested by ${USER_UUID}`)
    expect(scrubbed).not.toMatch(UUID_RE)
    expect(model.formatShortRefCode(APPROVAL_HIGH_SITE_UUID, 'APV')).toBe('APV-A1B2C3')
    expect(model.formatShortRefCode(APPROVAL_HIGH_SITE_UUID, 'APV')).not.toMatch(UUID_RE)
    expect(model.formatUtcTimestamp('2026-12-16T07:20:00.000Z')).toBe('2026-12-16 07:20 UTC')

    const refNowMs = Date.parse(REFERENCE_NOW_ISO)
    expect(model.computeExpiryCountdown('2026-12-16T09:15:00.000Z', refNowMs)).toEqual({
      state: 'URGENT',
      remainingMinutes: 75,
      hoursPart: 1,
      minutesPart: 15,
    })
    expect(model.computeExpiryCountdown('2026-12-16T14:30:00.000Z', refNowMs)).toEqual({
      state: 'NORMAL',
      remainingMinutes: 390,
      hoursPart: 6,
      minutesPart: 30,
    })
    expect(model.computeExpiryCountdown('2026-12-16T07:50:00.000Z', refNowMs)).toEqual({
      state: 'EXPIRED',
      remainingMinutes: 0,
      hoursPart: 0,
      minutesPart: 0,
    })
    expect(model.computeExpiryCountdown(null, refNowMs).state).toBe('UNSCHEDULED')

    // 驳回原因 >= 4 个非空字符；高风险批准必须 scopeAcknowledged === true
    expect(model.validateApprovalDecision({ decision: 'REJECT', riskTier: 'LOW', reason: '   ', scopeAcknowledged: false })).toEqual({
      ok: false,
      errorCode: 'REASON_TOO_SHORT',
    })
    expect(model.validateApprovalDecision({ decision: 'REJECT', riskTier: 'HIGH', reason: 'abc', scopeAcknowledged: false })).toEqual({
      ok: false,
      errorCode: 'REASON_TOO_SHORT',
    })
    expect(model.validateApprovalDecision({ decision: 'REJECT', riskTier: 'HIGH', reason: 'MOQ 需核对', scopeAcknowledged: false })).toEqual({
      ok: true,
    })
    expect(model.validateApprovalDecision({ decision: 'APPROVE', riskTier: 'HIGH', reason: '', scopeAcknowledged: false })).toEqual({
      ok: false,
      errorCode: 'HIGH_RISK_ACK_REQUIRED',
    })
    expect(model.validateApprovalDecision({ decision: 'APPROVE', riskTier: 'HIGH', reason: '', scopeAcknowledged: true })).toEqual({
      ok: true,
    })
    expect(model.validateApprovalDecision({ decision: 'APPROVE', riskTier: 'MEDIUM', reason: '', scopeAcknowledged: false })).toEqual({
      ok: true,
    })

    expect(model.buildApprovalDecisionUrl(APPROVAL_HIGH_SITE_UUID)).toBe(`/api/merchant/workflows/approvals/${APPROVAL_HIGH_SITE_UUID}`)
    expect(model.buildApprovalDecisionUrl('   ')).toBeNull()
    expect(model.buildApprovalDecisionUrl('../escape')).toBeNull()

    const parsed = model.parseApprovalsWorkspacePayload({
      workflowsPayload: buildWorkflowsFixture('zh-CN'),
      grantsPayload: buildGrantsFixture('zh-CN'),
    })
    expect(JSON.stringify(parsed.snapshot)).not.toMatch(UUID_RE)
    expect(parsed.snapshot.approvals).toHaveLength(4)
    expect(parsed.targetIdByRef['APV-A1B2C3']).toBe(APPROVAL_HIGH_SITE_UUID)
    expect(parsed.targetIdByRef['APV-D4E5F6']).toBe(APPROVAL_LOW_INQUIRY_UUID)

    const highOnly = model.filterPendingApprovals(parsed.snapshot.approvals, { risk: 'HIGH', category: 'ALL' })
    expect(highOnly.map((i) => i.refCode)).toEqual(['APV-B2C3D4', 'APV-A1B2C3'])

    const socialOnly = model.filterPendingApprovals(parsed.snapshot.approvals, { risk: 'ALL', category: 'SOCIAL_DRAFT' })
    expect(socialOnly.map((i) => i.refCode)).toEqual(['APV-C3D4E5'])

    const standby = model.buildStandbyApprovalsWorkspace('en')
    expect(JSON.stringify(standby.snapshot)).not.toMatch(UUID_RE)
    expect(standby.snapshot.approvals.length).toBeGreaterThanOrEqual(4)
  })

  it.each(['zh-CN', 'en'] as const)(
    '4. [%s] 完整页面直连 workflows/runs 与 automation/grants（no-store），渲染 L0–L3 自主度、常设授权、/automation 急停入口并支持风险×类别筛选',
    async (locale) => {
      fetchMock.mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        expect(init?.cache).toBe('no-store')
        if (url === '/api/merchant/workflows/runs') return jsonResponse(buildWorkflowsFixture(locale))
        if (url === '/api/merchant/automation/grants') return jsonResponse(buildGrantsFixture(locale))
        return jsonResponse({ error: 'not_found' }, 404)
      })

      const main = await renderFullApprovalsPage(locale)

      expect(fetchMock).toHaveBeenCalledWith('/api/merchant/workflows/runs', expect.objectContaining({ cache: 'no-store' }))
      expect(fetchMock).toHaveBeenCalledWith('/api/merchant/automation/grants', expect.objectContaining({ cache: 'no-store' }))

      // 自主度 L0–L3 与常设授权摘要
      const autonomySection = main.querySelector('[data-approvals-section="autonomy-summary"]')
      expect(autonomySection).not.toBeNull()
      expect(autonomySection?.querySelector('[data-current-autonomy="L1"]')).not.toBeNull()
      for (const level of ['L0', 'L1', 'L2', 'L3']) {
        expect(autonomySection?.querySelector(`[data-autonomy-tier="${level}"]`)).not.toBeNull()
      }
      expect(autonomySection?.querySelector('[data-autonomy-recommendation]')?.textContent).toContain('28')

      const grantsSection = main.querySelector('[data-approvals-section="standing-grants"]')
      expect(grantsSection?.querySelector('[data-grant-ref="GRT-717273"]')).not.toBeNull()
      expect(grantsSection?.querySelector('[data-grant-ref="GRT-818283"]')).not.toBeNull()
      expect(grantsSection?.querySelector('[data-first-reply-undo-minutes="15"]')).not.toBeNull()

      // 诚实链接指向 /automation 一键急停与 /marketing/grants
      expect(main.querySelector('a[href="/automation"][data-approvals-link="killswitch"]')).not.toBeNull()
      expect(main.querySelector('a[href="/automation"][data-approvals-action="goto-killswitch"]')).not.toBeNull()
      expect(main.querySelector('a[href="/marketing/grants"]')).not.toBeNull()

      // 待审队列默认展示全部 4 条，且包含拟执行动作预览、影响范围与倒计时状态
      const queueSection = main.querySelector('[data-approvals-section="pending-queue"]')
      expect(queueSection?.getAttribute('data-queue-state')).toBe('ready')
      expect(queueSection?.querySelectorAll('article[data-approval-card]').length).toBe(4)
      const highSiteCard = queueSection?.querySelector('article[data-approval-card="APV-A1B2C3"]')
      expect(highSiteCard?.getAttribute('data-risk-tier')).toBe('HIGH')
      expect(highSiteCard?.getAttribute('data-category')).toBe('SITE_PATCH')
      expect(highSiteCard?.querySelector('[data-approval-preview]')?.textContent).toContain('MOQ 200')
      expect(highSiteCard?.querySelector('[data-approval-impact]')).not.toBeNull()

      // 运行中工作流展示
      const runsSection = main.querySelector('[data-approvals-section="workflow-runs"]')
      expect(runsSection?.querySelector('[data-workflow-run="WFL-E5F6A7"]')).not.toBeNull()
      expect(runsSection?.querySelector('[data-workflow-run="WFL-F6A7B8"]')).not.toBeNull()

      // 按风险等级 HIGH 筛选 -> 剩余 2 条
      const highFilterBtn = main.querySelector<HTMLButtonElement>('button[data-filter-risk="HIGH"]')
      expect(highFilterBtn).not.toBeNull()
      await act(async () => highFilterBtn?.click())
      expect(highFilterBtn?.getAttribute('aria-pressed')).toBe('true')
      expect(queueSection?.querySelectorAll('article[data-approval-card]').length).toBe(2)

      // 叠加按类别 SOCIAL_DRAFT 筛选（无高风险社媒草稿）-> 进入 filtered-empty 并可一键重置筛选
      const socialFilterBtn = main.querySelector<HTMLButtonElement>('button[data-filter-category="SOCIAL_DRAFT"]')
      await act(async () => socialFilterBtn?.click())
      expect(queueSection?.getAttribute('data-queue-state')).toBe('filtered-empty')

      const resetFiltersBtn = main.querySelector<HTMLButtonElement>('button[data-approvals-action="reset-filters"]')
      expect(resetFiltersBtn).not.toBeNull()
      await act(async () => resetFiltersBtn?.click())
      expect(queueSection?.getAttribute('data-queue-state')).toBe('ready')
      expect(queueSection?.querySelectorAll('article[data-approval-card]').length).toBe(4)

      assertNoUuidLeak(main)
      assertTouchTargetControls(main)
      if (locale === 'en') expect(main.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    },
  )

  it('5. 会话守卫拦截未登录、演示会话渲染 LocalDemoNotice（零请求），且诚实处理空队列、404 待接入兜底与 503 重试恢复', async () => {
    const authError = new Error('UNAUTHENTICATED')
    requireSessionMock.mockRejectedValueOnce(authError)
    const pageMod = await loadApprovalsModule<{ default: () => Promise<unknown> }>('page.tsx')
    await expect(pageMod.default()).rejects.toBe(authError)

    // 未开通演示会话：仅渲染 LocalDemoNotice，零业务请求
    demoGuardMock.mockResolvedValueOnce(true)
    const demoMain = await renderFullApprovalsPage('zh-CN')
    expect(demoMain.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(demoMain.querySelector('[role="alert"]')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()

    const workbenchMod = await loadApprovalsModule<{ AutomationApprovalsWorkbench: ComponentType<WorkbenchProps> }>('automation-approvals-workbench.tsx')

    // 真实空队列：approvals 为 [] 时渲染诚实空态
    fetchMock.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === '/api/merchant/workflows/runs') return jsonResponse({ approvals: [], runs: [] })
      if (url === '/api/merchant/automation/grants') return jsonResponse(buildGrantsFixture('zh-CN'))
      return jsonResponse({ error: 'not_found' }, 404)
    })
    await mountWithIntl('zh-CN', h(workbenchMod.AutomationApprovalsWorkbench, { locale: 'zh-CN', referenceNowIso: REFERENCE_NOW_ISO }))
    expect(host.querySelector('[data-approvals-section="pending-queue"]')?.getAttribute('data-queue-state')).toBe('empty')
    assertNoUuidLeak(host)

    // 后端尚未挂载（404）：展示诚实待接入横幅（data-backend-connection="standby"）与队列预览，零红字报错崩溃
    fetchMock.mockImplementation(async () => jsonResponse({ error: 'not_found' }, 404))
    await mountWithIntl('en', h(workbenchMod.AutomationApprovalsWorkbench, { locale: 'en', referenceNowIso: REFERENCE_NOW_ISO }))
    expect(host.querySelector('[data-backend-connection="standby"]')).not.toBeNull()
    expect(host.querySelector('[data-approvals-section="pending-queue"]')?.getAttribute('data-queue-state')).toBe('ready')
    assertNoUuidLeak(host)
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    // 后端 503 故障：进入 error 态且零内部凭据/UUID 泄露，点击重试后恢复 ready
    let failWorkflows = true
    fetchMock.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === '/api/merchant/workflows/runs') {
        if (failWorkflows) return jsonResponse({ error: 'service_unavailable', detail: `pg-${TENANT_UUID}` }, 503)
        return jsonResponse(buildWorkflowsFixture('zh-CN'))
      }
      if (url === '/api/merchant/automation/grants') return jsonResponse(buildGrantsFixture('zh-CN'))
      return jsonResponse({ error: 'not_found' }, 404)
    })

    await mountWithIntl('zh-CN', h(workbenchMod.AutomationApprovalsWorkbench, { locale: 'zh-CN', referenceNowIso: REFERENCE_NOW_ISO }))
    const queueSection = host.querySelector('[data-approvals-section="pending-queue"]')
    expect(queueSection?.getAttribute('data-queue-state')).toBe('error')
    expect(queueSection?.querySelector('[role="alert"]')).not.toBeNull()
    assertNoUuidLeak(host)

    failWorkflows = false
    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-approvals-action="retry-load"]')
    expect(retryBtn).not.toBeNull()
    await act(async () => retryBtn?.click())
    await flushAsync()

    expect(host.querySelector('[data-approvals-section="pending-queue"]')?.getAttribute('data-queue-state')).toBe('ready')
    expect(host.querySelectorAll('article[data-approval-card]').length).toBe(4)
  })

  it.each(['zh-CN', 'en'] as const)(
    '6. [%s] 原生 <dialog> 驳回二次确认强制要求 >= 4 字符驳回原因（不足时零 POST、aria-invalid 与聚焦提示），提交成功后移出待审并生成回执',
    async (locale) => {
      const postCalls: { url: string; body: unknown }[] = []
      fetchMock.mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (init?.method === 'POST') {
          postCalls.push({ url, body: JSON.parse(String(init.body ?? '{}')) })
          return jsonResponse({ ok: true, id: APPROVAL_MEDIUM_SOCIAL_UUID, status: 'REJECTED' })
        }
        if (url === '/api/merchant/workflows/runs') return jsonResponse(buildWorkflowsFixture(locale))
        if (url === '/api/merchant/automation/grants') return jsonResponse(buildGrantsFixture(locale))
        return jsonResponse({ error: 'not_found' }, 404)
      })

      const workbenchMod = await loadApprovalsModule<{ AutomationApprovalsWorkbench: ComponentType<WorkbenchProps> }>('automation-approvals-workbench.tsx')
      await mountWithIntl(locale, h(workbenchMod.AutomationApprovalsWorkbench, { locale, referenceNowIso: REFERENCE_NOW_ISO }))

      const openRejectBtn = host.querySelector<HTMLButtonElement>('button[data-approval-action="open-reject"][data-target-ref="APV-C3D4E5"]')
      expect(openRejectBtn).not.toBeNull()
      await act(async () => {
        openRejectBtn?.focus()
        openRejectBtn?.click()
      })
      await flushAsync()

      const dialog = host.querySelector<HTMLDialogElement>('dialog[data-approval-dialog]')
      expect(dialog?.hasAttribute('open')).toBe(true)
      expect(dialog?.getAttribute('data-dialog-mode')).toBe('REJECT')

      const reasonTextarea = dialog?.querySelector<HTMLTextAreaElement>('textarea[data-approval-input="reject-reason"]')
      const confirmBtn = dialog?.querySelector<HTMLButtonElement>('button[data-approval-dialog-action="confirm"]')
      if (!reasonTextarea || !confirmBtn) throw new Error('缺少驳回原因输入框或确认按钮')

      // 仅 3 个有效字符（含首尾空格）：严格拦截，零 POST，设置 aria-invalid 并聚焦输入框
      await act(async () => {
        setTextControlValue(reasonTextarea, '  abc  ')
      })
      await act(async () => confirmBtn.click())
      await flushAsync()

      expect(postCalls).toHaveLength(0)
      expect(reasonTextarea.getAttribute('aria-invalid')).toBe('true')
      expect(dialog?.querySelector('[role="alert"][data-approval-validation-error="reason-length"]')).not.toBeNull()
      expect(document.activeElement).toBe(reasonTextarea)

      // 输入 >= 4 字符合法原因后立即清除 aria-invalid，并触发真实 POST 请求
      const validReason = locale === 'en' ? 'Datasheet lumen chart needs revision first' : '光通量曲线需补充最新实验室报告后再排期'
      await act(async () => {
        setTextControlValue(reasonTextarea, validReason)
      })
      expect(reasonTextarea.getAttribute('aria-invalid')).not.toBe('true')

      await act(async () => confirmBtn.click())
      await flushAsync()

      expect(postCalls).toEqual([
        {
          url: `/api/merchant/workflows/approvals/${APPROVAL_MEDIUM_SOCIAL_UUID}`,
          body: { decision: 'REJECT', reason: validReason },
        },
      ])
      expect(dialog?.hasAttribute('open')).toBe(false)
      expect(host.querySelector('article[data-approval-card="APV-C3D4E5"]')).toBeNull()

      const receipts = host.querySelector('[data-approvals-section="decision-receipts"]')
      expect(receipts?.querySelector('[data-receipt-ref="APV-C3D4E5"]')?.getAttribute('data-receipt-decision')).toBe('REJECTED')
      expect(receipts?.textContent).toContain(validReason)

      assertNoUuidLeak(host)
      assertTouchTargetControls(host)
      if (locale === 'en') expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    },
  )

  it('7. 高风险批准强制要求勾选影响范围确认（取消精准归焦、503 失败保留现场可重试），低风险批准可直接二次确认执行', async () => {
    let failFirstPost = true
    const postCalls: { url: string; body: unknown }[] = []

    fetchMock.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (init?.method === 'POST') {
        const parsedBody = JSON.parse(String(init.body ?? '{}')) as unknown
        postCalls.push({ url, body: parsedBody })
        if (failFirstPost) {
          failFirstPost = false
          return jsonResponse({ error: 'upstream_busy', trace: APPROVAL_HIGH_SITE_UUID }, 503)
        }
        return jsonResponse({ ok: true, status: 'APPROVED' })
      }
      if (url === '/api/merchant/workflows/runs') return jsonResponse(buildWorkflowsFixture('zh-CN'))
      if (url === '/api/merchant/automation/grants') return jsonResponse(buildGrantsFixture('zh-CN'))
      return jsonResponse({ error: 'not_found' }, 404)
    })

    const workbenchMod = await loadApprovalsModule<{ AutomationApprovalsWorkbench: ComponentType<WorkbenchProps> }>('automation-approvals-workbench.tsx')
    await mountWithIntl('zh-CN', h(workbenchMod.AutomationApprovalsWorkbench, { locale: 'zh-CN', referenceNowIso: REFERENCE_NOW_ISO }))

    // 1) 打开高风险项 APV-A1B2C3 批准对话框 -> 点击取消 -> 零 POST 且焦点精准回到触发按钮
    const highApproveBtn = host.querySelector<HTMLButtonElement>('button[data-approval-action="open-approve"][data-target-ref="APV-A1B2C3"]')
    if (!highApproveBtn) throw new Error('缺少高风险批准按钮')

    await act(async () => {
      highApproveBtn.focus()
      highApproveBtn.click()
    })
    await flushAsync()

    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-approval-dialog]')
    expect(dialog?.hasAttribute('open')).toBe(true)
    expect(dialog?.getAttribute('data-dialog-mode')).toBe('APPROVE')

    const cancelBtn = dialog?.querySelector<HTMLButtonElement>('button[data-approval-dialog-action="cancel"]')
    await act(async () => cancelBtn?.click())
    await flushAsync()

    expect(dialog?.hasAttribute('open')).toBe(false)
    expect(document.activeElement).toBe(highApproveBtn)
    expect(postCalls).toHaveLength(0)

    // 2) 再次打开高风险批准：未勾选确认框直接提交 -> 阻断请求、aria-invalid="true"、role="alert"、聚焦复选框
    await act(async () => highApproveBtn.click())
    await flushAsync()

    const ackCheckbox = dialog?.querySelector<HTMLInputElement>('input[type="checkbox"][data-approval-input="ack-high-risk"]')
    const confirmBtn = dialog?.querySelector<HTMLButtonElement>('button[data-approval-dialog-action="confirm"]')
    if (!ackCheckbox || !confirmBtn) throw new Error('高风险批准对话框缺少影响范围确认复选框')

    expect(ackCheckbox.checked).toBe(false)
    await act(async () => confirmBtn.click())
    await flushAsync()

    expect(postCalls).toHaveLength(0)
    expect(ackCheckbox.getAttribute('aria-invalid')).toBe('true')
    expect(dialog?.querySelector('[role="alert"][data-approval-validation-error="high-risk-ack"]')).not.toBeNull()
    expect(document.activeElement).toBe(ackCheckbox)

    // 3) 勾选影响范围确认后提交：首次 503 保持对话框打开并提示错误（零 UUID 泄漏），再次点击重试成功通过
    await act(async () => ackCheckbox.click())
    expect(ackCheckbox.checked).toBe(true)
    expect(ackCheckbox.getAttribute('aria-invalid')).not.toBe('true')

    await act(async () => confirmBtn.click())
    await flushAsync()

    expect(postCalls).toHaveLength(1)
    expect(dialog?.hasAttribute('open')).toBe(true)
    expect(dialog?.querySelector('[role="alert"][data-approval-submit-error]')).not.toBeNull()
    assertNoUuidLeak(host)

    await act(async () => confirmBtn.click())
    await flushAsync()

    expect(postCalls).toHaveLength(2)
    expect(postCalls[1]).toEqual({
      url: `/api/merchant/workflows/approvals/${APPROVAL_HIGH_SITE_UUID}`,
      body: { decision: 'APPROVE', scopeAcknowledged: true },
    })
    expect(dialog?.hasAttribute('open')).toBe(false)
    expect(host.querySelector('article[data-approval-card="APV-A1B2C3"]')).toBeNull()
    expect(host.querySelector('[data-receipt-ref="APV-A1B2C3"]')?.getAttribute('data-receipt-decision')).toBe('APPROVED')

    // 4) 打开低风险项 APV-D4E5F6 批准对话框：无需高风险复选框，直接确认即可执行
    const lowApproveBtn = host.querySelector<HTMLButtonElement>('button[data-approval-action="open-approve"][data-target-ref="APV-D4E5F6"]')
    expect(lowApproveBtn).not.toBeNull()
    await act(async () => lowApproveBtn?.click())
    await flushAsync()

    expect(dialog?.hasAttribute('open')).toBe(true)
    expect(dialog?.querySelector('input[data-approval-input="ack-high-risk"]')).toBeNull()

    const lowConfirmBtn = dialog?.querySelector<HTMLButtonElement>('button[data-approval-dialog-action="confirm"]')
    await act(async () => lowConfirmBtn?.click())
    await flushAsync()

    expect(postCalls[2]).toEqual({
      url: `/api/merchant/workflows/approvals/${APPROVAL_LOW_INQUIRY_UUID}`,
      body: { decision: 'APPROVE', scopeAcknowledged: false },
    })
    expect(host.querySelector('article[data-approval-card="APV-D4E5F6"]')).toBeNull()
    assertNoUuidLeak(host)
  })
})
