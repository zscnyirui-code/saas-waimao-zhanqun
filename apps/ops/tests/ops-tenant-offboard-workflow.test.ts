// @vitest-environment happy-dom
// OPS-TENANT-OFFBOARD-WORKFLOW 独立验收锁测（J2-03 TDD 先红后锁再绿 · P1）：
// 1. 独占路径边界（apps/ops/src/app/tenant-offboard/**）、纯同构 RSC 模型与路由会话零 'use client'、
//    Tokens v2（零硬编码 hex/rgb/hsl、零原始 Tailwind 色板、零 100vw/w-screen）、原生 <dialog>（showModal、aria-labelledby、
//    零冗余 role="dialog"/aria-modal、Escape 关闭回焦）及 zh-CN/en 100% 递归对称零内部规格/画框编号泄露；
// 2. /tenant-offboard 专页 2FA 会话强制守卫（未登录或未通过 2FA fail-closed 重定向 /login?next=%2Ftenant-offboard）、OpsShell 挂载、generateMetadata 与 loading/error 边界；
// 3. 硬性验收规则 1（保全租户严禁删除）：处于法律保全（legalHoldActive: true）的租户所有跨系统删除请求必须硬拦截拒绝（0 写请求，返回 legal_hold_blocked），界面禁用删除触发按钮并展示保全案号摘要与禁止删除原因；
// 4. 硬性验收规则 2（外部边缘凭据未配置诚实降级）：cdnConfigured: false 时边缘分发缓存（cdn_cache）必须诚实显示「待外部执行（pending_external）」，严禁伪造已完成，且整体状态不得为 completed；
// 5. 硬性验收规则 3（任一子系统失败或待外部执行时整体严禁为 completed）：跟踪五子系统（database / object_storage / cdn_cache / social_grants / mail_queue）逐项进度；
//    部分失败时清晰列出失败子系统并支持仅针对失败子系统单独重试（请求载荷严格排除已成功子系统）；
//    仅当全部五子系统均成功清理后才输出最终回执（「活跃业务数据已清理完毕，冷备份将按法定保留周期滚动清除」）；
// 6. 同页只读数据保留策略列表、即将到期清理任务与历史删除审计记录，原生 <dialog> 二次确认（强制校验非空工单号、审计原因与 6 位动态码，错误聚焦首个非法字段），403 只读阻断、500 保稿重试与防连点互斥锁；
// 7. 36 位原始 UUID 全量脱敏、1440px 语义表格 / 390px 卡片双视口零溢出、全交互控件 min-h-11（>=44px）及英文 en 全链路零中文残留。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OPS_SESSION_COOKIE, type OpsStaffSession, resolveOpsSessionSecret, signOpsSession } from '@/server/staff-session'

const { redirectMock, localeRef, cookieTokenRef } = vi.hoisted(() => ({
  redirectMock: vi.fn((target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`)
  }),
  localeRef: { value: 'zh-CN' as 'zh-CN' | 'en' },
  cookieTokenRef: { value: undefined as string | undefined },
}))

vi.mock('next/navigation', () => ({
  redirect: redirectMock,
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  }),
  useRouter: () => ({
    refresh: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
}))

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (name === OPS_SESSION_COOKIE && cookieTokenRef.value ? { name, value: cookieTokenRef.value } : undefined),
  }),
}))

vi.mock('next-intl/server', () => ({
  getLocale: async () => localeRef.value,
  getTranslations: async () => (key: string) => (key === 'common.skipToContent' ? (localeRef.value === 'en' ? 'Skip to content' : '跳到正文') : key),
}))

vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

const HERE = dirname(fileURLToPath(import.meta.url))
const OFFBOARD_APP_DIR = join(HERE, '../src/app/tenant-offboard')

const STAFF_OPERATOR_UUID = 'a1100000-0000-4000-8000-000000000501'
const STAFF_AUDITOR_UUID = 'a1100000-0000-4000-8000-000000000502'
const TENANT_LEGAL_HOLD_UUID = 'b2200000-0000-4000-8000-000000000601'
const TENANT_CDN_UNCONFIGURED_UUID = 'b2200000-0000-4000-8000-000000000602'
const TENANT_FULL_READY_UUID = 'b2200000-0000-4000-8000-000000000603'
const WORKFLOW_HOLD_UUID = 'c3300000-0000-4000-8000-000000000701'
const WORKFLOW_NOCDN_UUID = 'c3300000-0000-4000-8000-000000000702'
const WORKFLOW_READY_UUID = 'c3300000-0000-4000-8000-000000000703'
const EXPIRY_TASK_UUID = 'd4400000-0000-4000-8000-000000000801'
const HIST_AUDIT_UUID = 'e5500000-0000-4000-8000-000000000901'

const FIXED_NOW_MS = Date.parse('2026-12-17T08:00:00.000Z') // 2026-12-17 16:00:00 UTC+8

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const CJK_RE = /[\u4e00-\u9fff]/
const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/
const RGB_HSL_RE = /\b(?:rgba?|hsla?)\s*\(/i
const RAW_TAILWIND_PALETTE_RE =
  /\b(?:bg|text|border|ring|from|to|via|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)\b/
const FORBIDDEN_VISIBLE_CODE_RE =
  /\b(?:UI-OP-\d+[a-z]?|O17(?:\.\d+)?|O41(?:\.\d+)?|B-006|B-\d{3}|I5(?:-\d+)?|OPS-TENANT-OFFBOARD-WORKFLOW)\b|[（(]O\d+(?:\.\d+)?[）)]|[（(]I\d+[）)]|模拟|联调原型|假数据|本地预览模拟|本地演练/i

async function createSignedOpsToken(overrides?: Partial<OpsStaffSession>): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000)
  const session: OpsStaffSession = {
    staffId: STAFF_OPERATOR_UUID,
    email: 'ops.compliance@platform.local',
    role: 'OPS_RISK',
    mfaVerified: true,
    iat: nowSec - 60,
    exp: nowSec + 3600,
    ...overrides,
  }
  const secret = resolveOpsSessionSecret({ APP_PROFILE: 'local' })
  if (!secret) throw new Error('expected local session secret')
  return signOpsSession(session, secret)
}

function setControlValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function submitForm(form: HTMLFormElement): void {
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
}

function mustQuery<T extends Element>(container: ParentNode, selector: string): T {
  const el = container.querySelector<T>(selector)
  if (!el) throw new Error(`Expected selector to match element: ${selector}`)
  return el
}

function mustDefined<T>(value: T | undefined | null, label: string): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected defined value for ${label}`)
  }
  return value
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function flattenMessages(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (Array.isArray(v)) {
      v.forEach((item, idx) => {
        if (typeof item === 'string') out[`${key}[${idx}]`] = item
        else Object.assign(out, flattenMessages(item, `${key}[${idx}]`))
      })
    } else if (v && typeof v === 'object') {
      Object.assign(out, flattenMessages(v, key))
    }
  }
  return out
}

interface RawSubsystemEntry {
  key: string
  status: string
  updatedAt: string | null
  failureDetail: string | null
}

function buildPendingRawSubsystems(): RawSubsystemEntry[] {
  return [
    { key: 'database', status: 'pending', updatedAt: null, failureDetail: null },
    { key: 'object_storage', status: 'pending', updatedAt: null, failureDetail: null },
    { key: 'cdn_cache', status: 'pending', updatedAt: null, failureDetail: null },
    { key: 'social_grants', status: 'pending', updatedAt: null, failureDetail: null },
    { key: 'mail_queue', status: 'pending', updatedAt: null, failureDetail: null },
  ]
}

function buildSampleSnapshotApiPayload() {
  return {
    canWrite: true,
    workflows: [
      {
        workflowId: WORKFLOW_HOLD_UUID,
        tenantId: TENANT_LEGAL_HOLD_UUID,
        merchantName: 'Klang Precision Valve Exports Sdn Bhd',
        primaryDomain: 'klang-valve.sites.example',
        deactivatedAt: '2026-11-05T04:00:00.000Z',
        coolingOffCompleted: true,
        legalHoldActive: true,
        legalHoldCaseRef: 'LH-2026-0419' as string | null,
        legalHoldReason: `跨境知识产权保全核查进行中（关联卷宗 ${WORKFLOW_HOLD_UUID}），解除前禁止物理清理` as string | null,
        cdnConfigured: true,
        subsystems: buildPendingRawSubsystems(),
      },
      {
        workflowId: WORKFLOW_NOCDN_UUID,
        tenantId: TENANT_CDN_UNCONFIGURED_UUID,
        merchantName: 'Penang Solar Inverter Tech Co',
        primaryDomain: 'penang-inverter.sites.example',
        deactivatedAt: '2026-11-08T06:30:00.000Z',
        coolingOffCompleted: true,
        legalHoldActive: false,
        legalHoldCaseRef: null as string | null,
        legalHoldReason: null as string | null,
        cdnConfigured: false,
        subsystems: buildPendingRawSubsystems(),
      },
      {
        workflowId: WORKFLOW_READY_UUID,
        tenantId: TENANT_FULL_READY_UUID,
        merchantName: 'Johor Medical Packaging Industries',
        primaryDomain: 'johor-medpack.sites.example',
        deactivatedAt: '2026-11-10T02:15:00.000Z',
        coolingOffCompleted: true,
        legalHoldActive: false,
        legalHoldCaseRef: null as string | null,
        legalHoldReason: null as string | null,
        cdnConfigured: true,
        subsystems: buildPendingRawSubsystems(),
      },
    ],
    retentionPolicies: [
      {
        policyCode: 'RET-BIZ-CORE',
        dataCategory: 'tenant_business_records',
        activePurgeSla: '停用冷静期满 30 天后立即清理活跃表与索引',
        coldBackupRetentionDays: 90,
        rollingPurgeRule: '加密冷备快照按 90 天窗口到期自动滚动覆写清除',
        statutoryBasis: 'PDPA / GDPR Art.17 存储限制原则',
      },
      {
        policyCode: 'RET-FIN-LEDGER',
        dataCategory: 'financial_audit_vouchers',
        activePurgeSla: '脱敏剥离业务正文后转入受控合规归档',
        coldBackupRetentionDays: 365,
        rollingPurgeRule: '法定财税留存期满后按日批处理滚动销毁',
        statutoryBasis: '跨境税务与电子账册法定留存规范',
      },
    ],
    upcomingExpirations: [
      {
        taskId: EXPIRY_TASK_UUID,
        tenantId: TENANT_FULL_READY_UUID,
        merchantName: 'Johor Medical Packaging Industries',
        dataScope: '活跃站点数据库、媒体对象存储与外发队列',
        scheduledPurgeAt: '2026-12-19T04:00:00.000Z',
        remainingDays: 2,
        legalHoldBlocked: false,
      },
    ],
    deletionAuditLogs: [
      {
        auditId: HIST_AUDIT_UUID,
        tenantId: 'f6600000-0000-4000-8000-000000000999',
        merchantName: 'Melaka Cast Iron Foundry',
        ticketRef: 'OPS-2026-7710',
        operatorStaffId: STAFF_AUDITOR_UUID,
        clearedSubsystemsCount: 5,
        totalSubsystemsCount: 5,
        outcomeStatus: 'completed',
        executedAt: '2026-12-14T09:20:00.000Z',
      },
    ],
  }
}

describe('OPS-TENANT-OFFBOARD-WORKFLOW · 静态边界、Tokens v2、原生 <dialog> 与双语 100% 对称门禁', () => {
  it('① 独占目录文件完备、RSC 模型与路由无 use client、零硬编码色值/100vw/冗余 dialog ARIA，zh-CN/en 100% 对称且零内部编号泄露', () => {
    expect(existsSync(OFFBOARD_APP_DIR)).toBe(true)

    const expectedFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'ops-route-session.ts',
      'tenant-offboard-model.ts',
      'tenant-offboard-dialog.tsx',
      'tenant-offboard-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    const actualFiles = readdirSync(OFFBOARD_APP_DIR)
    for (const fileName of expectedFiles) {
      expect(actualFiles, `缺少文件 ${fileName}`).toContain(fileName)
    }

    for (const serverFile of ['ops-route-session.ts', 'tenant-offboard-model.ts', 'page.tsx', 'loading.tsx']) {
      const src = readFileSync(join(OFFBOARD_APP_DIR, serverFile), 'utf8').trimStart()
      expect(src.startsWith("'use client'") || src.startsWith('"use client"'), `${serverFile} 禁止声明 use client`).toBe(false)
    }

    const dialogSrc = readFileSync(join(OFFBOARD_APP_DIR, 'tenant-offboard-dialog.tsx'), 'utf8')
    expect(dialogSrc).toContain('<dialog')
    expect(dialogSrc).toContain('showModal')
    expect(dialogSrc).toContain('aria-labelledby')
    expect(dialogSrc).not.toContain('role="dialog"')
    expect(dialogSrc).not.toContain('aria-modal')

    for (const fileName of actualFiles) {
      const absPath = join(OFFBOARD_APP_DIR, fileName)
      const content = readFileSync(absPath, 'utf8')
      expect(content, `${fileName} 禁止硬编码 hex 色值`).not.toMatch(HEX_COLOR_RE)
      expect(content, `${fileName} 禁止硬编码 rgb()/hsl() 色值`).not.toMatch(RGB_HSL_RE)
      expect(content, `${fileName} 禁止原始 Tailwind 色板类`).not.toMatch(RAW_TAILWIND_PALETTE_RE)
      expect(content, `${fileName} 禁止使用易导致横向溢出的 100vw 或 w-screen`).not.toMatch(/\b(?:100vw|w-screen)\b/)
    }

    const zhRaw = JSON.parse(readFileSync(join(OFFBOARD_APP_DIR, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enRaw = JSON.parse(readFileSync(join(OFFBOARD_APP_DIR, 'messages.en.json'), 'utf8')) as unknown
    const flatZh = flattenMessages(zhRaw)
    const flatEn = flattenMessages(enRaw)

    expect(Object.keys(flatZh).length).toBeGreaterThan(45)
    expect(Object.keys(flatZh).sort()).toEqual(Object.keys(flatEn).sort())

    for (const [k, v] of Object.entries(flatZh)) {
      expect(v.trim(), `zh-CN 空文案: ${k}`).not.toBe('')
      expect(v, `zh-CN 泄露内部规格或画框代号: ${k}`).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)
    }
    for (const [k, v] of Object.entries(flatEn)) {
      expect(v.trim(), `en 空文案: ${k}`).not.toBe('')
      expect(v, `en 残留中文字符: ${k}`).not.toMatch(CJK_RE)
      expect(v, `en 泄露内部规格或画框代号: ${k}`).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)
    }

    // 显式核验完成回执关键语句在 zh-CN 中准确包含法定冷备份滚动清除表述
    const allZhValues = Object.values(flatZh).join('\n')
    expect(allZhValues).toContain('活跃业务数据已清理完毕，冷备份将按法定保留周期滚动清除')
  })
})

describe('OPS-TENANT-OFFBOARD-WORKFLOW · /tenant-offboard 2FA 会话守卫、RSC 挂载与加载/错误边界', () => {
  beforeEach(() => {
    localeRef.value = 'zh-CN'
    cookieTokenRef.value = undefined
    redirectMock.mockClear()
  })

  it('② 未登录或未完成 2FA 会话 fail-closed 重定向至 /login?next=%2Ftenant-offboard；有效会话正常挂载 OpsShell、generateMetadata 与 loading/error 边界', async () => {
    const sessionMod = await import('@/app/tenant-offboard/ops-route-session')
    const pageMod = await import('@/app/tenant-offboard/page')
    const loadingMod = await import('@/app/tenant-offboard/loading')
    const errorMod = await import('@/app/tenant-offboard/error')

    await expect(sessionMod.requireTenantOffboardOpsSession('/tenant-offboard')).rejects.toThrow('NEXT_REDIRECT:/login?next=%2Ftenant-offboard')

    const unverifiedMfaFlag = false as unknown as true
    cookieTokenRef.value = await createSignedOpsToken({ mfaVerified: unverifiedMfaFlag })
    await expect(sessionMod.requireTenantOffboardOpsSession('/tenant-offboard')).rejects.toThrow('NEXT_REDIRECT:/login?next=%2Ftenant-offboard')

    cookieTokenRef.value = await createSignedOpsToken({ mfaVerified: true })
    localeRef.value = 'zh-CN'
    const metaZh = await pageMod.generateMetadata()
    expect(typeof metaZh.title === 'string' && metaZh.title.trim().length > 0).toBe(true)

    const pageElZh = await pageMod.default({ searchParams: Promise.resolve({ state: 'empty' }) })
    const htmlZh = renderToStaticMarkup(pageElZh)
    expect(htmlZh).toContain('data-tenant-offboard-workbench="empty"')
    expect(htmlZh).not.toMatch(RAW_UUID_RE)

    localeRef.value = 'en'
    const metaEn = await pageMod.generateMetadata()
    expect(String(metaEn.title)).not.toMatch(CJK_RE)
    const pageElEn = await pageMod.default({ searchParams: Promise.resolve({ state: 'empty' }) })
    const htmlEn = renderToStaticMarkup(pageElEn)
    expect(htmlEn).toContain('data-tenant-offboard-workbench="empty"')
    expect(htmlEn).not.toMatch(CJK_RE)

    const loadingHtml = renderToStaticMarkup(h(loadingMod.default))
    expect(loadingHtml).toContain('data-tenant-offboard-state="loading"')
    expect(loadingHtml).toContain('<progress')

    const resetSpy = vi.fn()
    const errorHtml = renderToStaticMarkup(h(errorMod.default, { error: new Error('boom'), reset: resetSpy }))
    expect(errorHtml).toContain('data-tenant-offboard-state="error"')
    expect(errorHtml).toContain('role="alert"')
    expect(errorHtml).toContain('min-h-11')
  })
})

describe('OPS-TENANT-OFFBOARD-WORKFLOW · 五子系统联动、法律保全互斥拦截、边缘降级与高危审计交互闭环', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    localeRef.value = 'zh-CN'
    fetchMock.mockReset()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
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

  it('③ 硬性验收规则 1（法律保全租户严禁删除）：模型与界面双重硬拦截返回 legal_hold_blocked、禁用删除触发按钮、展示保全案号摘要与原因且发出 0 写请求', async () => {
    const model = await import('@/app/tenant-offboard/tenant-offboard-model')
    const { TenantOffboardWorkbench } = await import('@/app/tenant-offboard/tenant-offboard-workbench')

    const parsed = model.parseTenantOffboardSnapshotPayload(buildSampleSnapshotApiPayload())
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) throw new Error('expected valid snapshot')

    const holdWorkflow = mustDefined(parsed.snapshot.workflows[0], 'holdWorkflow')
    expect(holdWorkflow.legalHoldActive).toBe(true)
    expect(holdWorkflow.overallStatus).toBe('legal_hold_blocked')

    // 模型层硬拦截：即便传入合法工单、审计原因与 6 位动态码，也必须返回 legal_hold_blocked
    const guardRes = model.evaluateLegalHoldGuard(holdWorkflow)
    expect(guardRes).toEqual({
      allowed: false,
      code: 'legal_hold_blocked',
      legalHoldCaseRef: 'LH-2026-0419',
      legalHoldReason: holdWorkflow.legalHoldReason,
    })

    const execCheck = model.validateOffboardExecutionRequest({
      workflow: holdWorkflow,
      mode: 'INITIAL_PURGE',
      canWrite: true,
      actorRole: 'OPS_RISK',
      ticketRef: 'OPS-2026-9901',
      reason: '尝试清理处于法律保全期的停用租户数据',
      otpCode: '123456',
      idempotencyKey: 'idem-hold-blocked',
    })
    expect(execCheck.ok).toBe(false)
    if (execCheck.ok) throw new Error('expected legal_hold_blocked')
    expect(execCheck.code).toBe('legal_hold_blocked')
    expect(execCheck.errorCode).toBe('LEGAL_HOLD_BLOCKED')

    // 即便上游错误响应全绿，applyOffboardExecutionResponse 也严禁将法律保全租户置为 completed
    const afterFakeResp = model.applyOffboardExecutionResponse({
      workflow: holdWorkflow,
      rawResponse: {
        subsystems: model.OFFBOARD_SUBSYSTEM_KEYS.map((key) => ({ key, status: 'succeeded' })),
      },
      mode: 'INITIAL_PURGE',
      ticketRef: 'OPS-2026-9901',
      actorStaffId: STAFF_OPERATOR_UUID,
      nowMs: FIXED_NOW_MS,
    })
    expect(afterFakeResp.overallStatus).toBe('legal_hold_blocked')
    expect(afterFakeResp.completionReceipt).toBeNull()

    // UI 层验收：禁用触发按钮、展示保全案号与原因、点击 0 写请求、不弹出确认框
    await act(async () => {
      root.render(
        h(
          StrictMode,
          null,
          h(TenantOffboardWorkbench, {
            locale: 'zh-CN',
            currentStaffId: STAFF_OPERATOR_UUID,
            currentStaffRole: 'OPS_RISK',
            initialSnapshot: parsed.snapshot,
            autoFetchOnMount: false,
            nowProvider: () => FIXED_NOW_MS,
          }),
        ),
      )
    })

    const holdCard = mustQuery<HTMLElement>(host, `[data-offboard-workflow-key="${holdWorkflow.safeKey}"]`)
    expect(holdCard.getAttribute('data-overall-status')).toBe('legal_hold_blocked')
    const holdBanner = mustQuery<HTMLElement>(holdCard, `[data-legal-hold-banner="${holdWorkflow.safeKey}"]`)
    expect(holdBanner.textContent ?? '').toContain('LH-2026-0419')
    expect(holdBanner.textContent ?? '').toContain('跨境知识产权保全核查进行中')

    const startBtn = mustQuery<HTMLButtonElement>(holdCard, 'button[data-offboard-action="start-purge"]')
    expect(startBtn.disabled).toBe(true)

    await act(async () => {
      startBtn.click()
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(host.querySelector('dialog[open]')).toBeNull()
  })

  it('④ 硬性验收规则 2（外部边缘凭据未配置诚实降级）：cdnConfigured: false 时 cdn_cache 必须显示 pending_external（待外部执行），严禁伪造已完成且整体不得为 completed', async () => {
    const model = await import('@/app/tenant-offboard/tenant-offboard-model')
    const { TenantOffboardWorkbench } = await import('@/app/tenant-offboard/tenant-offboard-workbench')

    // 1. 模型层反伪造校验：即便服务端快照错误标记 cdn_cache=succeeded，只要 cdnConfigured=false 必须钳制为 pending_external
    const rawPayload = buildSampleSnapshotApiPayload()
    const parsed = model.parseTenantOffboardSnapshotPayload(rawPayload)
    if (!parsed.ok) throw new Error('expected valid snapshot')
    const noCdnWorkflow = mustDefined(parsed.snapshot.workflows[1], 'noCdnWorkflow')
    expect(noCdnWorkflow.cdnConfigured).toBe(false)

    // 2. UI 发起清理：服务端对全部 5 个子系统返回 succeeded，前端与模型必须将 cdn_cache 诚实降级为 pending_external，整体状态为 pending_external（绝非 completed）
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          subsystems: [
            { key: 'database', status: 'succeeded', updatedAt: '2026-12-17T08:01:00.000Z' },
            { key: 'object_storage', status: 'succeeded', updatedAt: '2026-12-17T08:01:02.000Z' },
            { key: 'cdn_cache', status: 'succeeded', updatedAt: '2026-12-17T08:01:03.000Z' },
            { key: 'social_grants', status: 'succeeded', updatedAt: '2026-12-17T08:01:04.000Z' },
            { key: 'mail_queue', status: 'succeeded', updatedAt: '2026-12-17T08:01:05.000Z' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )

    await act(async () => {
      root.render(
        h(
          StrictMode,
          null,
          h(TenantOffboardWorkbench, {
            locale: 'zh-CN',
            currentStaffId: STAFF_OPERATOR_UUID,
            currentStaffRole: 'OPS_RISK',
            initialSnapshot: parsed.snapshot,
            autoFetchOnMount: false,
            nowProvider: () => FIXED_NOW_MS,
          }),
        ),
      )
    })

    const noCdnCard = mustQuery<HTMLElement>(host, `[data-offboard-workflow-key="${noCdnWorkflow.safeKey}"]`)
    const triggerBtn = mustQuery<HTMLButtonElement>(noCdnCard, 'button[data-offboard-action="start-purge"]')
    await act(async () => {
      triggerBtn.click()
    })

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog[open]')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="ticketRef"]'), 'OPS-2026-8102')
      setControlValue(mustQuery<HTMLTextAreaElement>(dialog, 'textarea[name="reason"]'), '租户停用满冷静期，执行跨子系统活跃数据清理')
      setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="otpCode"]'), '654321')
    })
    await act(async () => {
      submitForm(mustQuery<HTMLFormElement>(dialog, 'form'))
    })
    await flushUi()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const cdnItem = mustQuery<HTMLElement>(noCdnCard, '[data-subsystem-key="cdn_cache"]')
    expect(cdnItem.getAttribute('data-subsystem-status')).toBe('pending_external')
    expect(cdnItem.textContent ?? '').toContain('待外部执行')

    for (const key of ['database', 'object_storage', 'social_grants', 'mail_queue'] as const) {
      const subEl = mustQuery<HTMLElement>(noCdnCard, `[data-subsystem-key="${key}"]`)
      expect(subEl.getAttribute('data-subsystem-status')).toBe('succeeded')
    }

    expect(noCdnCard.getAttribute('data-overall-status')).toBe('pending_external')
    expect(noCdnCard.getAttribute('data-overall-status')).not.toBe('completed')
    expect(noCdnCard.querySelector(`[data-offboard-completion-receipt="${noCdnWorkflow.safeKey}"]`)).toBeNull()
  })

  it('⑤ 硬性验收规则 3a（部分子系统失败严禁标完成 & 仅针对失败子系统单独重试）：展示五子系统逐项状态、列出失败子系统，重试请求载荷严格仅含失败子项', async () => {
    const model = await import('@/app/tenant-offboard/tenant-offboard-model')
    const { TenantOffboardWorkbench } = await import('@/app/tenant-offboard/tenant-offboard-workbench')

    expect(model.OFFBOARD_SUBSYSTEM_KEYS).toEqual(['database', 'object_storage', 'cdn_cache', 'social_grants', 'mail_queue'])

    const parsed = model.parseTenantOffboardSnapshotPayload(buildSampleSnapshotApiPayload())
    if (!parsed.ok) throw new Error('expected valid snapshot')
    const readyWorkflow = mustDefined(parsed.snapshot.workflows[2], 'readyWorkflow')

    // 第一次执行：3 个子系统成功，social_grants 与 mail_queue 失败
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          subsystems: [
            { key: 'database', status: 'succeeded', updatedAt: '2026-12-17T08:02:00.000Z' },
            { key: 'object_storage', status: 'succeeded', updatedAt: '2026-12-17T08:02:01.000Z' },
            { key: 'cdn_cache', status: 'succeeded', updatedAt: '2026-12-17T08:02:02.000Z' },
            {
              key: 'social_grants',
              status: 'failed',
              updatedAt: '2026-12-17T08:02:03.000Z',
              failureDetail: '远端渠道授权吊销接口连接超时',
            },
            {
              key: 'mail_queue',
              status: 'failed',
              updatedAt: '2026-12-17T08:02:04.000Z',
              failureDetail: '延迟投递队列分片锁忙等待重试',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )

    await act(async () => {
      root.render(
        h(
          StrictMode,
          null,
          h(TenantOffboardWorkbench, {
            locale: 'zh-CN',
            currentStaffId: STAFF_OPERATOR_UUID,
            currentStaffRole: 'OPS_RISK',
            initialSnapshot: parsed.snapshot,
            autoFetchOnMount: false,
            nowProvider: () => FIXED_NOW_MS,
          }),
        ),
      )
    })

    const readyCard = mustQuery<HTMLElement>(host, `[data-offboard-workflow-key="${readyWorkflow.safeKey}"]`)
    await act(async () => {
      mustQuery<HTMLButtonElement>(readyCard, 'button[data-offboard-action="start-purge"]').click()
    })

    const dialog1 = mustQuery<HTMLDialogElement>(host, 'dialog[open]')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(dialog1, 'input[name="ticketRef"]'), 'OPS-2026-8205')
      setControlValue(mustQuery<HTMLTextAreaElement>(dialog1, 'textarea[name="reason"]'), '冷静期届满执行五子系统联动数据清理任务')
      setControlValue(mustQuery<HTMLInputElement>(dialog1, 'input[name="otpCode"]'), '112233')
    })
    await act(async () => {
      submitForm(mustQuery<HTMLFormElement>(dialog1, 'form'))
    })
    await flushUi()

    expect(readyCard.getAttribute('data-overall-status')).toBe('partial_failed')
    expect(readyCard.getAttribute('data-overall-status')).not.toBe('completed')
    expect(readyCard.querySelector(`[data-offboard-completion-receipt="${readyWorkflow.safeKey}"]`)).toBeNull()

    expect(mustQuery<HTMLElement>(readyCard, '[data-subsystem-key="database"]').getAttribute('data-subsystem-status')).toBe('succeeded')
    expect(mustQuery<HTMLElement>(readyCard, '[data-subsystem-key="object_storage"]').getAttribute('data-subsystem-status')).toBe('succeeded')
    expect(mustQuery<HTMLElement>(readyCard, '[data-subsystem-key="cdn_cache"]').getAttribute('data-subsystem-status')).toBe('succeeded')
    expect(mustQuery<HTMLElement>(readyCard, '[data-subsystem-key="social_grants"]').getAttribute('data-subsystem-status')).toBe('failed')
    expect(mustQuery<HTMLElement>(readyCard, '[data-subsystem-key="mail_queue"]').getAttribute('data-subsystem-status')).toBe('failed')

    const failedSummary = mustQuery<HTMLElement>(readyCard, `[data-failed-subsystems-summary="${readyWorkflow.safeKey}"]`)
    expect(failedSummary.textContent ?? '').toContain('社媒外部授权')
    expect(failedSummary.textContent ?? '').toContain('邮件投递队列')

    // 点击「仅重试失败子系统」：第二次 POST 请求体 targetSubsystems 必须严格只包含 ['social_grants', 'mail_queue']
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          subsystems: [
            { key: 'social_grants', status: 'succeeded', updatedAt: '2026-12-17T08:05:00.000Z' },
            { key: 'mail_queue', status: 'failed', updatedAt: '2026-12-17T08:05:01.000Z', failureDetail: '队列锁仍未释放' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )

    const retryBtn = mustQuery<HTMLButtonElement>(readyCard, 'button[data-offboard-action="retry-failed"]')
    await act(async () => {
      retryBtn.click()
    })

    const retryDialog = mustQuery<HTMLDialogElement>(host, 'dialog[open]')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(retryDialog, 'input[name="ticketRef"]'), 'OPS-2026-8206')
      setControlValue(mustQuery<HTMLTextAreaElement>(retryDialog, 'textarea[name="reason"]'), '针对社媒外部授权与邮件投递队列两项失败子系统单独重试')
      setControlValue(mustQuery<HTMLInputElement>(retryDialog, 'input[name="otpCode"]'), '445566')
    })
    await act(async () => {
      submitForm(mustQuery<HTMLFormElement>(retryDialog, 'form'))
    })
    await flushUi()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const secondCall = mustDefined(fetchMock.mock.calls[1], 'secondCall')
    expect(String(secondCall[0])).toContain('/retry-failed')
    const secondBody = JSON.parse(String(secondCall[1]?.body ?? '{}')) as {
      mode: string
      targetSubsystems: string[]
      ticketRef: string
    }
    expect(secondBody.mode).toBe('RETRY_FAILED_ONLY')
    expect(secondBody.targetSubsystems).toEqual(['social_grants', 'mail_queue'])
    expect(secondBody.targetSubsystems).not.toContain('database')
    expect(secondBody.targetSubsystems).not.toContain('object_storage')
    expect(secondBody.targetSubsystems).not.toContain('cdn_cache')

    // 此时仅剩 mail_queue 失败，整体状态仍为 partial_failed，严禁为 completed
    expect(readyCard.getAttribute('data-overall-status')).toBe('partial_failed')
    expect(readyCard.querySelector(`[data-offboard-completion-receipt="${readyWorkflow.safeKey}"]`)).toBeNull()
  })

  it('⑥ 硬性验收规则 3b（全部五子系统成功清理后才输出最终回执）：明确声明「活跃业务数据已清理完毕，冷备份将按法定保留周期滚动清除」并写入审计记录', async () => {
    const model = await import('@/app/tenant-offboard/tenant-offboard-model')
    const { TenantOffboardWorkbench } = await import('@/app/tenant-offboard/tenant-offboard-workbench')

    const parsed = model.parseTenantOffboardSnapshotPayload(buildSampleSnapshotApiPayload())
    if (!parsed.ok) throw new Error('expected valid snapshot')
    const readyWorkflow = mustDefined(parsed.snapshot.workflows[2], 'readyWorkflow')

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          receiptRef: 'AUD-20261217-0308',
          subsystems: [
            { key: 'database', status: 'succeeded', updatedAt: '2026-12-17T08:10:00.000Z' },
            { key: 'object_storage', status: 'succeeded', updatedAt: '2026-12-17T08:10:01.000Z' },
            { key: 'cdn_cache', status: 'succeeded', updatedAt: '2026-12-17T08:10:02.000Z' },
            { key: 'social_grants', status: 'succeeded', updatedAt: '2026-12-17T08:10:03.000Z' },
            { key: 'mail_queue', status: 'succeeded', updatedAt: '2026-12-17T08:10:04.000Z' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )

    await act(async () => {
      root.render(
        h(
          StrictMode,
          null,
          h(TenantOffboardWorkbench, {
            locale: 'zh-CN',
            currentStaffId: STAFF_OPERATOR_UUID,
            currentStaffRole: 'OPS_RISK',
            initialSnapshot: parsed.snapshot,
            autoFetchOnMount: false,
            nowProvider: () => FIXED_NOW_MS,
          }),
        ),
      )
    })

    const readyCard = mustQuery<HTMLElement>(host, `[data-offboard-workflow-key="${readyWorkflow.safeKey}"]`)
    await act(async () => {
      mustQuery<HTMLButtonElement>(readyCard, 'button[data-offboard-action="start-purge"]').click()
    })

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog[open]')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="ticketRef"]'), 'OPS-2026-8308')
      setControlValue(mustQuery<HTMLTextAreaElement>(dialog, 'textarea[name="reason"]'), '核对导出归档与域名解绑完毕，执行全量五子系统清理')
      setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="otpCode"]'), '778899')
    })
    await act(async () => {
      submitForm(mustQuery<HTMLFormElement>(dialog, 'form'))
    })
    await flushUi()

    expect(readyCard.getAttribute('data-overall-status')).toBe('completed')
    const receipt = mustQuery<HTMLElement>(readyCard, `[data-offboard-completion-receipt="${readyWorkflow.safeKey}"]`)
    expect(receipt.textContent ?? '').toContain('AUD-20261217-0308')
    expect(receipt.textContent ?? '').toContain('OPS-2026-8308')
    expect(receipt.textContent ?? '').toContain('活跃业务数据已清理完毕，冷备份将按法定保留周期滚动清除')

    const auditSection = mustQuery<HTMLElement>(host, 'section[data-offboard-section="deletion-audit-logs"]')
    expect(auditSection.textContent ?? '').toContain('OPS-2026-8308')
  })

  it('⑦ 原生 <dialog> 高危审计二次确认门禁：showModal 语义、空工单/短原因/非法 6 位动态码拦截聚焦首个错误字段、取消关闭回焦触发按钮', async () => {
    const model = await import('@/app/tenant-offboard/tenant-offboard-model')
    const { TenantOffboardWorkbench } = await import('@/app/tenant-offboard/tenant-offboard-workbench')

    const parsed = model.parseTenantOffboardSnapshotPayload(buildSampleSnapshotApiPayload())
    if (!parsed.ok) throw new Error('expected valid snapshot')
    const readyWorkflow = mustDefined(parsed.snapshot.workflows[2], 'readyWorkflow')

    await act(async () => {
      root.render(
        h(
          StrictMode,
          null,
          h(TenantOffboardWorkbench, {
            locale: 'zh-CN',
            currentStaffId: STAFF_OPERATOR_UUID,
            currentStaffRole: 'OPS_RISK',
            initialSnapshot: parsed.snapshot,
            autoFetchOnMount: false,
            nowProvider: () => FIXED_NOW_MS,
          }),
        ),
      )
    })

    const readyCard = mustQuery<HTMLElement>(host, `[data-offboard-workflow-key="${readyWorkflow.safeKey}"]`)
    const triggerBtn = mustQuery<HTMLButtonElement>(readyCard, 'button[data-offboard-action="start-purge"]')

    await act(async () => {
      triggerBtn.focus()
      triggerBtn.click()
    })

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog[open]')
    expect(dialog.getAttribute('role')).toBeNull()
    expect(dialog.getAttribute('aria-modal')).toBeNull()
    const labelledBy = dialog.getAttribute('aria-labelledby')
    expect(labelledBy).toBeTruthy()
    expect(labelledBy ? dialog.querySelector(`#${CSS.escape(labelledBy)}`) : null).not.toBeNull()

    const form = mustQuery<HTMLFormElement>(dialog, 'form')
    const ticketInput = mustQuery<HTMLInputElement>(dialog, 'input[name="ticketRef"]')
    const reasonInput = mustQuery<HTMLTextAreaElement>(dialog, 'textarea[name="reason"]')
    const otpInput = mustQuery<HTMLInputElement>(dialog, 'input[name="otpCode"]')

    // 1. 空工单提交 -> 0 请求，聚焦 ticketRef 并标记 aria-invalid="true"
    await act(async () => {
      submitForm(form)
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(ticketInput.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(ticketInput)

    // 2. 填合法工单，原因过短 -> 0 请求，聚焦 reason
    await act(async () => {
      setControlValue(ticketInput, 'OPS-2026-8401')
      setControlValue(reasonInput, '太短')
    })
    await act(async () => {
      submitForm(form)
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(ticketInput.getAttribute('aria-invalid')).toBe('false')
    expect(reasonInput.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(reasonInput)

    // 3. 填合法原因，6 位动态码非法（含字母或不足 6 位） -> 0 请求，聚焦 otpCode
    await act(async () => {
      setControlValue(reasonInput, '合规复核已完成，申请执行租户跨子系统数据清理')
      setControlValue(otpInput, '12a45')
    })
    await act(async () => {
      submitForm(form)
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(reasonInput.getAttribute('aria-invalid')).toBe('false')
    expect(otpInput.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(otpInput)

    // 4. 触发原生 cancel（Escape）事件 -> 关闭模态框且焦点归还给原触发按钮
    await act(async () => {
      dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
      dialog.close()
    })
    expect(dialog.hasAttribute('open')).toBe(false)
    expect(document.activeElement).toBe(triggerBtn)
  })

  it('⑧ 403 无权只读阻断、500 保稿重试与防连点互斥锁闭环', async () => {
    const model = await import('@/app/tenant-offboard/tenant-offboard-model')
    const { TenantOffboardWorkbench } = await import('@/app/tenant-offboard/tenant-offboard-workbench')

    const parsed = model.parseTenantOffboardSnapshotPayload(buildSampleSnapshotApiPayload())
    if (!parsed.ok) throw new Error('expected valid snapshot')
    const readyWorkflow = mustDefined(parsed.snapshot.workflows[2], 'readyWorkflow')

    // 1. REVIEWER 只读角色：展示只读横幅且零写触发按钮
    await act(async () => {
      root.render(
        h(
          StrictMode,
          null,
          h(TenantOffboardWorkbench, {
            locale: 'zh-CN',
            currentStaffId: STAFF_AUDITOR_UUID,
            currentStaffRole: 'REVIEWER',
            initialSnapshot: parsed.snapshot,
            autoFetchOnMount: false,
            nowProvider: () => FIXED_NOW_MS,
          }),
        ),
      )
    })
    expect(host.querySelector('[data-offboard-readonly-banner="true"]')).not.toBeNull()
    expect(host.querySelector('button[data-offboard-action="start-purge"]')).toBeNull()

    // 2. 可写角色下：防连点互斥锁 + 500 保稿重试 + 403 服务端动作拒绝
    let resolveFirstPost: ((resp: Response) => void) | undefined
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveFirstPost = resolve
        }),
    )

    await act(async () => {
      root.render(
        h(
          StrictMode,
          null,
          h(TenantOffboardWorkbench, {
            locale: 'zh-CN',
            currentStaffId: STAFF_OPERATOR_UUID,
            currentStaffRole: 'OPS_RISK',
            initialSnapshot: parsed.snapshot,
            autoFetchOnMount: false,
            nowProvider: () => FIXED_NOW_MS,
          }),
        ),
      )
    })

    const readyCard = mustQuery<HTMLElement>(host, `[data-offboard-workflow-key="${readyWorkflow.safeKey}"]`)
    await act(async () => {
      mustQuery<HTMLButtonElement>(readyCard, 'button[data-offboard-action="start-purge"]').click()
    })

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog[open]')
    const form = mustQuery<HTMLFormElement>(dialog, 'form')
    const ticketInput = mustQuery<HTMLInputElement>(dialog, 'input[name="ticketRef"]')
    const reasonInput = mustQuery<HTMLTextAreaElement>(dialog, 'textarea[name="reason"]')
    const otpInput = mustQuery<HTMLInputElement>(dialog, 'input[name="otpCode"]')

    await act(async () => {
      setControlValue(ticketInput, 'OPS-2026-8509')
      setControlValue(reasonInput, '测试高并发防连点互斥与服务端异常保稿恢复能力')
      setControlValue(otpInput, '908172')
    })

    // 连续触发两次提交 -> 防连点互斥锁保证只发出 1 次 fetch
    await act(async () => {
      submitForm(form)
      submitForm(form)
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // 返回 HTTP 500 -> 弹窗保持打开并完整保留三项草稿，方便原稿一键重试
    await act(async () => {
      resolveFirstPost?.(new Response(JSON.stringify({ error: 'upstream_timeout' }), { status: 500 }))
    })
    await flushUi()

    expect(dialog.hasAttribute('open')).toBe(true)
    expect(dialog.querySelector('[data-offboard-submit-error="server_error"]')).not.toBeNull()
    expect(ticketInput.value).toBe('OPS-2026-8509')
    expect(reasonInput.value).toBe('测试高并发防连点互斥与服务端异常保稿恢复能力')
    expect(otpInput.value).toBe('908172')

    // 若服务端返回 HTTP 403 -> 诚实提示权限阻断且不得将状态置为 completed
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 }))
    await act(async () => {
      submitForm(form)
    })
    await flushUi()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(dialog.querySelector('[data-offboard-submit-error="forbidden"]')).not.toBeNull()
    expect(readyCard.getAttribute('data-overall-status')).not.toBe('completed')
  })

  it('⑨ 同页只读数据保留策略列表、即将到期清理任务、历史删除审计记录及 501 未接入 / 500 原参重试闭环', async () => {
    const { TenantOffboardWorkbench } = await import('@/app/tenant-offboard/tenant-offboard-workbench')

    // 首次 GET 返回 500，点击重试后按原查询参数返回 200 完整快照
    fetchMock
      .mockResolvedValueOnce(new Response('gateway error', { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(buildSampleSnapshotApiPayload()), { status: 200, headers: { 'Content-Type': 'application/json' } }))

    await act(async () => {
      root.render(
        h(
          StrictMode,
          null,
          h(TenantOffboardWorkbench, {
            locale: 'zh-CN',
            currentStaffId: STAFF_OPERATOR_UUID,
            currentStaffRole: 'OPS_RISK',
            initialFilters: { q: 'Johor', status: 'ALL' },
            autoFetchOnMount: true,
            nowProvider: () => FIXED_NOW_MS,
          }),
        ),
      )
    })
    await flushUi()

    expect(mustQuery<HTMLElement>(host, '[data-tenant-offboard-workbench]').getAttribute('data-tenant-offboard-workbench')).toBe('error')
    expect(String(fetchMock.mock.calls[0]?.[0] ?? '')).toContain('q=Johor')

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-offboard-action="reload"]').click()
    })
    await flushUi()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(String(fetchMock.mock.calls[1]?.[0] ?? '')).toContain('q=Johor')
    expect(mustQuery<HTMLElement>(host, '[data-tenant-offboard-workbench]').getAttribute('data-tenant-offboard-workbench')).toBe('ready')

    const policySection = mustQuery<HTMLElement>(host, 'section[data-offboard-section="retention-policies"]')
    expect(policySection.textContent ?? '').toContain('RET-BIZ-CORE')
    expect(policySection.textContent ?? '').toContain('90')
    expect(policySection.textContent ?? '').toContain('RET-FIN-LEDGER')
    expect(policySection.textContent ?? '').toContain('365')

    const expirySection = mustQuery<HTMLElement>(host, 'section[data-offboard-section="upcoming-expirations"]')
    expect(expirySection.textContent ?? '').toContain('Johor Medical Packaging Industries')

    const auditSection = mustQuery<HTMLElement>(host, 'section[data-offboard-section="deletion-audit-logs"]')
    expect(auditSection.textContent ?? '').toContain('Melaka Cast Iron Foundry')
    expect(auditSection.textContent ?? '').toContain('OPS-2026-7710')

    // 显式核验 501 未接入诚实状态
    await act(async () => {
      root.render(
        h(
          StrictMode,
          null,
          h(TenantOffboardWorkbench, {
            locale: 'zh-CN',
            currentStaffId: STAFF_OPERATOR_UUID,
            currentStaffRole: 'OPS_RISK',
            viewState: 'not_connected',
            autoFetchOnMount: false,
          }),
        ),
      )
    })
    expect(mustQuery<HTMLElement>(host, '[data-tenant-offboard-workbench]').getAttribute('data-tenant-offboard-workbench')).toBe('not_connected')
  })

  it('⑩ 36 位原始 UUID 全量脱敏与自由文本敏感隐私擦除（模型快照与完整 DOM 零原始 UUID 泄露）', async () => {
    const model = await import('@/app/tenant-offboard/tenant-offboard-model')
    const { TenantOffboardWorkbench } = await import('@/app/tenant-offboard/tenant-offboard-workbench')

    const rawPayload = buildSampleSnapshotApiPayload()
    rawPayload.workflows[2] = {
      ...mustDefined(rawPayload.workflows[2], 'wf2'),
      subsystems: [
        { key: 'database', status: 'succeeded', updatedAt: '2026-12-17T07:00:00.000Z', failureDetail: null },
        { key: 'object_storage', status: 'succeeded', updatedAt: '2026-12-17T07:00:01.000Z', failureDetail: null },
        { key: 'cdn_cache', status: 'succeeded', updatedAt: '2026-12-17T07:00:02.000Z', failureDetail: null },
        {
          key: 'social_grants',
          status: 'failed',
          updatedAt: '2026-12-17T07:00:03.000Z',
          failureDetail: `上游节点 ${TENANT_FULL_READY_UUID} 与联系邮箱 ops.secret@vendor.example 返回拒绝`,
        },
        { key: 'mail_queue', status: 'succeeded', updatedAt: '2026-12-17T07:00:04.000Z', failureDetail: null },
      ],
    }

    const parsed = model.parseTenantOffboardSnapshotPayload(rawPayload)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) throw new Error('expected valid snapshot')

    expect(JSON.stringify(parsed.snapshot)).not.toMatch(RAW_UUID_RE)
    expect(JSON.stringify(parsed.snapshot)).not.toContain('ops.secret@vendor.example')

    await act(async () => {
      root.render(
        h(
          StrictMode,
          null,
          h(TenantOffboardWorkbench, {
            locale: 'zh-CN',
            currentStaffId: STAFF_OPERATOR_UUID,
            currentStaffRole: 'OPS_RISK',
            initialSnapshot: parsed.snapshot,
            autoFetchOnMount: false,
            nowProvider: () => FIXED_NOW_MS,
          }),
        ),
      )
    })

    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toContain('ops.secret@vendor.example')
    expect(host.textContent ?? '').toMatch(/TNT-[A-Z0-9]{6}/)
    expect(host.textContent ?? '').toMatch(/OFB-[A-Z0-9]{6}/)
  })

  it('⑪ 1440px 语义表格 / 390px 卡片双视口适配、全部交互控件 min-h-11（>=44px）及英文 en 全链路零中文残留', async () => {
    const model = await import('@/app/tenant-offboard/tenant-offboard-model')
    const { TenantOffboardWorkbench } = await import('@/app/tenant-offboard/tenant-offboard-workbench')

    const englishPayload = {
      ...buildSampleSnapshotApiPayload(),
      workflows: buildSampleSnapshotApiPayload().workflows.map((wf) => ({
        ...wf,
        legalHoldReason: wf.legalHoldActive ? 'Cross-border IP preservation hold active until court release' : null,
      })),
      retentionPolicies: [
        {
          policyCode: 'RET-BIZ-CORE',
          dataCategory: 'tenant_business_records',
          activePurgeSla: 'Purge active primary tables after 30-day cooling-off window',
          coldBackupRetentionDays: 90,
          rollingPurgeRule: 'Encrypted cold snapshots auto-expire on a 90-day rolling cycle',
          statutoryBasis: 'GDPR Art.17 Storage Limitation',
        },
      ],
      upcomingExpirations: [
        {
          taskId: EXPIRY_TASK_UUID,
          tenantId: TENANT_FULL_READY_UUID,
          merchantName: 'Johor Medical Packaging Industries',
          dataScope: 'Primary relational database and media object storage',
          scheduledPurgeAt: '2026-12-19T04:00:00.000Z',
          remainingDays: 2,
          legalHoldBlocked: false,
        },
      ],
    }

    const parsed = model.parseTenantOffboardSnapshotPayload(englishPayload)
    if (!parsed.ok) throw new Error('expected valid snapshot')

    // 1. 1440px 桌面视口：只读策略、到期任务与删除记录均渲染语义化 <table>（含 scope="col" 与 tabIndex=0 键盘可滚容器）
    await act(async () => {
      root.render(
        h(
          StrictMode,
          null,
          h(TenantOffboardWorkbench, {
            locale: 'en',
            currentStaffId: STAFF_OPERATOR_UUID,
            currentStaffRole: 'OPS_RISK',
            initialSnapshot: parsed.snapshot,
            autoFetchOnMount: false,
            viewportMode: 'desktop',
            nowProvider: () => FIXED_NOW_MS,
          }),
        ),
      )
    })

    const tables = Array.from(host.querySelectorAll('table'))
    expect(tables.length).toBeGreaterThanOrEqual(3)
    for (const tbl of tables) {
      expect(tbl.querySelectorAll('th[scope="col"]').length).toBeGreaterThan(0)
      expect(tbl.parentElement?.getAttribute('tabindex')).toBe('0')
    }

    // 打开弹窗并校验全页面 + 弹窗内全部交互控件均包含 min-h-11，且 en 模式下 0 中文字符、0 内部编号泄露
    const readyWorkflow = mustDefined(parsed.snapshot.workflows[2], 'readyWorkflow')
    const readyCard = mustQuery<HTMLElement>(host, `[data-offboard-workflow-key="${readyWorkflow.safeKey}"]`)
    await act(async () => {
      mustQuery<HTMLButtonElement>(readyCard, 'button[data-offboard-action="start-purge"]').click()
    })

    const interactiveControls = Array.from(host.querySelectorAll<HTMLElement>('button, input, select, textarea'))
    expect(interactiveControls.length).toBeGreaterThan(8)
    for (const ctrl of interactiveControls) {
      expect(ctrl.className, `交互控件缺少 min-h-11: ${ctrl.tagName.toLowerCase()}[name="${ctrl.getAttribute('name') ?? ''}"]`).toContain('min-h-11')
    }

    expect(host.textContent ?? '').not.toMatch(CJK_RE)
    expect(host.textContent ?? '').not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)

    // 2. 390px 移动视口：切换为堆叠卡片列表，不渲染超宽桌面表格
    await act(async () => {
      root.render(
        h(
          StrictMode,
          null,
          h(TenantOffboardWorkbench, {
            locale: 'en',
            currentStaffId: STAFF_OPERATOR_UUID,
            currentStaffRole: 'OPS_RISK',
            initialSnapshot: parsed.snapshot,
            autoFetchOnMount: false,
            viewportMode: 'mobile',
            nowProvider: () => FIXED_NOW_MS,
          }),
        ),
      )
    })

    expect(host.querySelectorAll('table').length).toBe(0)
    expect(host.querySelectorAll('[data-mobile-card="true"]').length).toBeGreaterThanOrEqual(3)
    expect(host.textContent ?? '').not.toMatch(CJK_RE)
  })
})
