// @vitest-environment happy-dom
// OPS-AUTOMATION-PAUSE-RESUME 独立验收锁测（J2-03 TDD 先红后锁再绿 · P1）：
// 1. 独占物理路径边界（apps/ops/src/app/automation-control/**）、纯同构 RSC 模型与会话守卫零 'use client'、
//    Tokens v2（零硬编码 hex/rgb/hsl、零原始 Tailwind 色板、零 100vw/w-screen）、原生 <dialog>（showModal、aria-labelledby、
//    零冗余 role="dialog"/aria-modal、Escape 关闭与焦点归还）及 zh-CN/en 100% 递归对称零内部规格/画框编号泄漏；
// 2. /automation-control 专页 2FA 会话守卫（未登录 fail-closed 重定向 /login?next=%2Fautomation-control）、OpsShell 挂载、generateMetadata 与 loading/error 边界；
// 3. 五态与权限守卫：loading 骨架态、200 empty 空态、403 forbidden 无权限态、REVIEWER/OPS_READONLY 只读横幅与 0 写入口、500 error 与 501 not_connected 按原筛选参数原路重试态；
// 4. 三层作用范围紧急暂停（PLATFORM 全平台 / INDUSTRY 指定行业 / TENANT 指定租户）：
//    POST /api/ops/automation/pause 强制校验原因 >= 10 个有效字符、幂等键与目标标识（缺失或不足时前端硬拦截且 0 请求发出），
//    暂停成功后展示正式审计回执（含脱敏动作单号、影响剩余待发排期数量，并明确标注「恢复前必须通过授权范围复核」）；
// 5. 恢复前授权核对、不合格租户硬拦截与已撤单排期防复活硬守卫：
//    区分合格可恢复租户与不可恢复租户（冻结 / 授权已撤销 / 违规处置中：展示「此租户当前不得恢复自动化」并强制从恢复提交集合中剔除，请求载荷绝对不含不合格租户）；
//    仅针对商户未撤单的剩余有效排期余量（remainingActiveSlots）计算与提交恢复，商户已撤单（cancelledByMerchantSlots）与历史旧回执排期绝不计入恢复数、绝不复活；
// 6. 延时生效（DELAYED）恢复三阶段状态机闭环：
//    POST /api/ops/automation/resume 强制校验 effectiveAt > now（effectiveAt <= now 双重拒绝且 0 请求发出）；
//    覆盖 delayed_pending（支持填写原因调用 POST /api/ops/automation/resume/:actionId/cancel 取消排程变为 cancelled 且到期绝不执行恢复）
//    -> executed_pending_post_review（到期仅解除合格租户排期余量并进入待事后复查队列）
//    -> post_reviewed（非发起人调用 POST /api/ops/automation/resume/:actionId/post-review 完成事后复查闭环，发起人自审硬拦截）；
// 7. 1440 桌面语义表格 + 390 移动卡片零横向溢出、全交互控件 min-h-11（>=44px）、英文 en 全链路零中文残留与全 DOM 零 36 位原始 UUID 泄漏。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, type ReactNode, StrictMode } from 'react'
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
const AUTOMATION_APP_DIR = join(HERE, '../src/app/automation-control')

const STAFF_INITIATOR_UUID = 'a1000000-0000-4000-8000-000000000901'
const STAFF_REVIEWER_UUID = 'a1000000-0000-4000-8000-000000000902'
const TENANT_ELIGIBLE_A_UUID = 'b2000000-0000-4000-8000-000000000701'
const TENANT_ELIGIBLE_B_UUID = 'b2000000-0000-4000-8000-000000000702'
const TENANT_FROZEN_C_UUID = 'b2000000-0000-4000-8000-000000000703'
const TENANT_REVOKED_D_UUID = 'b2000000-0000-4000-8000-000000000704'
const TENANT_ENFORCED_E_UUID = 'b2000000-0000-4000-8000-000000000705'
const EXISTING_PAUSE_ACTION_UUID = 'c3000000-0000-4000-8000-000000000801'

const FIXED_NOW_MS = Date.parse('2026-12-17T08:00:00.000Z') // 2026-12-17 16:00:00 UTC+8

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const CJK_RE = /[\u4e00-\u9fff]/
const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/
const RGB_HSL_RE = /\b(?:rgba?|hsla?)\s*\(/i
const RAW_TAILWIND_PALETTE_RE =
  /\b(?:bg|text|border|ring|from|to|via|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)\b/
const FORBIDDEN_VISIBLE_CODE_RE =
  /\b(?:UI-OP-\d+[a-z]?|O28(?:\.\d+)?|O34(?:\.\d+)?|F3|I1(?:-\d+)?|R3|OPS-AUTOMATION-PAUSE-RESUME)\b|[（(]O\d+(?:\.\d+)?[）)]|[（(]I\d+[）)]|模拟|联调原型|假数据|不展示写死假数|本地预览模拟|就绪（模拟）|本地接管演练|本地草稿演练|绝不展示虚构成功率/i

async function createSignedOpsToken(overrides?: Partial<OpsStaffSession>): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000)
  const session: OpsStaffSession = {
    staffId: STAFF_INITIATOR_UUID,
    email: 'ops.automation@platform.local',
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

function buildSampleApiPayload() {
  return {
    canWrite: true,
    tenants: [
      {
        tenantId: TENANT_ELIGIBLE_A_UUID,
        tenantName: 'Penang Architectural Luminaire Sdn Bhd',
        primaryDomain: 'penang-luminaire.example.com',
        industryCode: 'lighting',
        automationPaused: true,
        eligible: true,
        siteStatus: 'ONLINE',
        authRevoked: false,
        enforcementActive: false,
        originalReceiptSlots: 6,
        cancelledByMerchantSlots: 2,
        historicalConsumedSlots: 1,
        remainingActiveSlots: 3,
      },
      {
        tenantId: TENANT_ELIGIBLE_B_UUID,
        tenantName: 'Selangor Smart Kitchen Appliances Mfg',
        primaryDomain: 'selangor-appliances.example.com',
        industryCode: 'appliances',
        automationPaused: true,
        eligible: true,
        siteStatus: 'ONLINE',
        authRevoked: false,
        enforcementActive: false,
        originalReceiptSlots: 5,
        cancelledByMerchantSlots: 1,
        historicalConsumedSlots: 0,
        remainingActiveSlots: 4,
      },
      {
        tenantId: TENANT_FROZEN_C_UUID,
        tenantName: 'Johor Heavy Lighting Exports',
        primaryDomain: 'johor-heavy-light.example.com',
        industryCode: 'lighting',
        automationPaused: true,
        eligible: false,
        siteStatus: 'FROZEN',
        blockReasonCode: 'SITE_FROZEN',
        originalReceiptSlots: 8,
        cancelledByMerchantSlots: 3,
        historicalConsumedSlots: 0,
        remainingActiveSlots: 5,
      },
      {
        tenantId: TENANT_REVOKED_D_UUID,
        tenantName: 'Melaka Precision Hardware Co',
        primaryDomain: 'melaka-hardware.example.com',
        industryCode: 'hardware',
        automationPaused: true,
        eligible: false,
        authRevoked: true,
        blockReasonCode: 'AUTH_REVOKED',
        originalReceiptSlots: 4,
        cancelledByMerchantSlots: 0,
        historicalConsumedSlots: 1,
        remainingActiveSlots: 3,
      },
      {
        tenantId: TENANT_ENFORCED_E_UUID,
        tenantName: 'Ipoh Industrial Machinery Works',
        primaryDomain: 'ipoh-machinery.example.com',
        industryCode: 'machinery',
        automationPaused: true,
        eligible: false,
        enforcementActive: true,
        blockReasonCode: 'ENFORCEMENT_ACTIVE',
        originalReceiptSlots: 7,
        cancelledByMerchantSlots: 2,
        historicalConsumedSlots: 1,
        remainingActiveSlots: 4,
      },
    ],
    pauseReceipts: [
      {
        actionId: EXISTING_PAUSE_ACTION_UUID,
        auditRef: 'AUD-20261217-0101',
        idempotencyKey: 'idem-seed-pause-01',
        scope: 'PLATFORM',
        targetIdentifier: 'PLATFORM_ALL',
        affectedTenantCount: 5,
        pausedRemainingSlots: 19,
        excludedCancelledSlots: 8,
        initiatorStaffId: STAFF_INITIATOR_UUID,
        pausedAt: '2026-12-17T07:30:00.000Z',
      },
    ],
    delayedResumes: [],
  }
}

describe('OPS-AUTOMATION-PAUSE-RESUME · 静态边界、Tokens v2、原生 <dialog> 与中英双语 100% 递归对称门禁', () => {
  it('① 独占目录文件完备、RSC 纯模型与路由无 use client、零硬编码色值/100vw/冗余 dialog ARIA，双语 JSON 100% 对称且零内部规格编号泄漏', () => {
    expect(existsSync(AUTOMATION_APP_DIR)).toBe(true)

    const expectedFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'ops-route-session.ts',
      'automation-control-model.ts',
      'automation-confirm-dialog.tsx',
      'automation-pause-panel.tsx',
      'automation-resume-panel.tsx',
      'automation-control-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    const actualFiles = readdirSync(AUTOMATION_APP_DIR)
    for (const fileName of expectedFiles) {
      expect(actualFiles, `缺少文件 ${fileName}`).toContain(fileName)
    }

    for (const serverFile of ['ops-route-session.ts', 'automation-control-model.ts', 'page.tsx', 'loading.tsx']) {
      const src = readFileSync(join(AUTOMATION_APP_DIR, serverFile), 'utf8').trimStart()
      expect(src.startsWith("'use client'") || src.startsWith('"use client"'), `${serverFile} 禁止声明 use client`).toBe(false)
    }

    const dialogSrc = readFileSync(join(AUTOMATION_APP_DIR, 'automation-confirm-dialog.tsx'), 'utf8')
    expect(dialogSrc).toContain('<dialog')
    expect(dialogSrc).toContain('showModal')
    expect(dialogSrc).toContain('aria-labelledby')
    expect(dialogSrc).not.toContain('role="dialog"')
    expect(dialogSrc).not.toContain('aria-modal')

    for (const fileName of actualFiles) {
      const absPath = join(AUTOMATION_APP_DIR, fileName)
      const content = readFileSync(absPath, 'utf8')
      expect(content, `${fileName} 禁止硬编码 hex 色值`).not.toMatch(HEX_COLOR_RE)
      expect(content, `${fileName} 禁止硬编码 rgb()/hsl() 色值`).not.toMatch(RGB_HSL_RE)
      expect(content, `${fileName} 禁止原始 Tailwind 色板类`).not.toMatch(RAW_TAILWIND_PALETTE_RE)
      expect(content, `${fileName} 禁止使用易导致横向溢出的 100vw 或 w-screen`).not.toMatch(/\b(?:100vw|w-screen)\b/)
    }

    const zhRaw = JSON.parse(readFileSync(join(AUTOMATION_APP_DIR, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enRaw = JSON.parse(readFileSync(join(AUTOMATION_APP_DIR, 'messages.en.json'), 'utf8')) as unknown
    const flatZh = flattenMessages(zhRaw)
    const flatEn = flattenMessages(enRaw)

    expect(Object.keys(flatZh).length).toBeGreaterThan(50)
    expect(Object.keys(flatZh).sort()).toEqual(Object.keys(flatEn).sort())

    for (const [k, v] of Object.entries(flatZh)) {
      expect(v.trim(), `zh-CN 空文案: ${k}`).not.toBe('')
      expect(v, `zh-CN 泄漏内部规格编号: ${k}`).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)
    }
    for (const [k, v] of Object.entries(flatEn)) {
      expect(v.trim(), `en 空文案: ${k}`).not.toBe('')
      expect(v, `en 残留中文字符: ${k}`).not.toMatch(CJK_RE)
      expect(v, `en 泄漏内部规格编号: ${k}`).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)
    }
  })
})

describe('OPS-AUTOMATION-PAUSE-RESUME · 纯同构领域模型：三范围紧急暂停、不合格租户剔除、已撤单排期防复活与 DELAYED 三阶段状态机', () => {
  it('② 验证三范围暂停原因 >=10 字与幂等守卫、不合格租户强制剔除、已撤单排期绝不复活、effectiveAt <= now 拦截、延时取消不执行及事后复查自审拦截', async () => {
    const model = await import('@/app/automation-control/automation-control-model')

    expect(model.AUTOMATION_SCOPES).toEqual(['PLATFORM', 'INDUSTRY', 'TENANT'])
    expect(model.DELAYED_RESUME_STATUSES).toEqual(['delayed_pending', 'cancelled', 'executed_pending_post_review', 'post_reviewed'])
    expect(model.MIN_PAUSE_REASON_LENGTH).toBe(10)
    expect(model.formatMalaysiaDateTime(FIXED_NOW_MS)).toBe('2026-12-17 16:00:00 UTC+8')

    // 1. 解析快照并验证 36 位原始 UUID 全量脱敏 + 防复活余量钳制不变量
    const payloadWithInflatedSlots = buildSampleApiPayload()
    // 故意在第一家合格租户传入试图包含已撤单数的 remainingActiveSlots=6（原回执 6 - 已撤 2 - 历史已耗 1 = 最大有效余量 3）
    payloadWithInflatedSlots.tenants[0] = {
      ...mustDefined(payloadWithInflatedSlots.tenants[0], 'seedTenantA'),
      originalReceiptSlots: 6,
      cancelledByMerchantSlots: 2,
      historicalConsumedSlots: 1,
      remainingActiveSlots: 6,
    }

    const parsed = model.parseAutomationControlSnapshotPayload(payloadWithInflatedSlots)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) throw new Error('expected valid snapshot')

    expect(JSON.stringify(parsed.snapshot)).not.toMatch(RAW_UUID_RE)
    const tenantA = mustDefined(parsed.snapshot.tenants[0], 'tenantA')
    const tenantB = mustDefined(parsed.snapshot.tenants[1], 'tenantB')
    const frozenC = mustDefined(parsed.snapshot.tenants[2], 'frozenC')
    const revokedD = mustDefined(parsed.snapshot.tenants[3], 'revokedD')
    const enforcedE = mustDefined(parsed.snapshot.tenants[4], 'enforcedE')

    // 防复活数学钳制：6 - 2 - 1 = 3，已撤单 2 条与历史旧回执 1 条绝不被计入 remainingActiveSlots
    expect(tenantA.remainingActiveSlots).toBe(3)
    expect(tenantA.cancelledByMerchantSlots).toBe(2)
    expect(tenantA.eligibility).toBe('ELIGIBLE')
    expect(frozenC.eligibility).toBe('INELIGIBLE')
    expect(frozenC.blockReasonCode).toBe('SITE_FROZEN')
    expect(revokedD.eligibility).toBe('INELIGIBLE')
    expect(revokedD.blockReasonCode).toBe('AUTH_REVOKED')
    expect(enforcedE.eligibility).toBe('INELIGIBLE')
    expect(enforcedE.blockReasonCode).toBe('ENFORCEMENT_ACTIVE')

    // 2. 三层作用范围紧急暂停校验：原因 < 10 字、INDUSTRY/TENANT 缺失目标均严格拦截
    expect(
      model.validateAndExecuteAutomationPause({
        snapshot: parsed.snapshot,
        actorStaffId: STAFF_INITIATOR_UUID,
        actorRole: 'OPS_RISK',
        scope: 'PLATFORM',
        reason: '   九个字原因不足十个   ', // trim 后 9 字 < 10
        idempotencyKey: 'idem-pause-short',
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({
      ok: false,
      errorCode: 'PAUSE_REASON_TOO_SHORT',
      field: 'reason',
    })

    expect(
      model.validateAndExecuteAutomationPause({
        snapshot: parsed.snapshot,
        actorStaffId: STAFF_INITIATOR_UUID,
        actorRole: 'OPS_RISK',
        scope: 'INDUSTRY',
        targetKey: '',
        reason: '社媒上游渠道波动触发指定行业自动化排期紧急暂停',
        idempotencyKey: 'idem-pause-no-ind',
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({
      ok: false,
      errorCode: 'TARGET_REQUIRED',
      field: 'target',
    })

    expect(
      model.validateAndExecuteAutomationPause({
        snapshot: parsed.snapshot,
        actorStaffId: STAFF_INITIATOR_UUID,
        actorRole: 'OPS_RISK',
        scope: 'TENANT',
        targetKey: '',
        reason: '单个租户渠道令牌异常触发自动化外发紧急暂停保护',
        idempotencyKey: 'idem-pause-no-tnt',
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({
      ok: false,
      errorCode: 'TARGET_REQUIRED',
      field: 'target',
    })

    // 合法暂停 TENANT A：仅统计未撤单余量 3（排除已撤单 2），并标注 mandatoryPreResumeReview: true，相同幂等键重放不重复计入
    const pauseTenantOk = model.validateAndExecuteAutomationPause({
      snapshot: parsed.snapshot,
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_RISK',
      scope: 'TENANT',
      targetKey: tenantA.safeKey,
      reason: '核实租户社媒发布配额异常，紧急暂停剩余有效排期并待授权复核',
      idempotencyKey: 'idem-pause-tnt-a-01',
      nowMs: FIXED_NOW_MS,
    })
    expect(pauseTenantOk.ok).toBe(true)
    if (!pauseTenantOk.ok) throw new Error('expected pause tenant ok')
    expect(pauseTenantOk.idempotentReplay).toBe(false)
    expect(pauseTenantOk.receipt.pausedRemainingSlots).toBe(3)
    expect(pauseTenantOk.receipt.excludedCancelledSlots).toBe(2)
    expect(pauseTenantOk.receipt.mandatoryPreResumeReview).toBe(true)
    expect(pauseTenantOk.receipt.actionRef).toMatch(/^PAU-[A-Z0-9]{6}$/)
    expect(pauseTenantOk.requestPayload.pausedRemainingSlots).toBe(3)

    const pauseReplay = model.validateAndExecuteAutomationPause({
      snapshot: pauseTenantOk.nextSnapshot,
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_RISK',
      scope: 'TENANT',
      targetKey: tenantA.safeKey,
      reason: '核实租户社媒发布配额异常，紧急暂停剩余有效排期并待授权复核',
      idempotencyKey: 'idem-pause-tnt-a-01',
      nowMs: FIXED_NOW_MS + 5000,
    })
    expect(pauseReplay.ok).toBe(true)
    if (!pauseReplay.ok) throw new Error('expected replay ok')
    expect(pauseReplay.idempotentReplay).toBe(true)
    expect(pauseReplay.nextSnapshot.pauseReceipts.length).toBe(pauseTenantOk.nextSnapshot.pauseReceipts.length)

    // 3. 恢复前资格核对与不合格租户硬剔除 + effectiveAt <= now 双重拦截
    const equalNowAttempt = model.validateAndScheduleDelayedResume({
      snapshot: pauseTenantOk.nextSnapshot,
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_RISK',
      scope: 'PLATFORM',
      selectedTenantSafeKeys: [tenantA.safeKey, tenantB.safeKey, frozenC.safeKey],
      effectiveAtInput: FIXED_NOW_MS,
      reason: '上游恢复稳定后申请延时解除合格租户自动化暂停',
      idempotencyKey: 'idem-resume-now',
      nowMs: FIXED_NOW_MS,
    })
    expect(equalNowAttempt).toEqual({
      ok: false,
      errorCode: 'EFFECTIVE_AT_MUST_BE_FUTURE',
      field: 'effectiveAt',
    })

    const pastAttempt = model.validateAndScheduleDelayedResume({
      snapshot: pauseTenantOk.nextSnapshot,
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_RISK',
      scope: 'PLATFORM',
      selectedTenantSafeKeys: [tenantA.safeKey],
      effectiveAtInput: FIXED_NOW_MS - 60_000,
      reason: '上游恢复稳定后申请延时解除合格租户自动化暂停',
      idempotencyKey: 'idem-resume-past',
      nowMs: FIXED_NOW_MS,
    })
    expect(pastAttempt).toEqual({
      ok: false,
      errorCode: 'EFFECTIVE_AT_MUST_BE_FUTURE',
      field: 'effectiveAt',
    })

    // 若仅选择了不合格租户（如冻结租户 C），剔除后无合格租户 -> NO_ELIGIBLE_TENANTS 硬拦截
    const onlyBlockedAttempt = model.validateAndScheduleDelayedResume({
      snapshot: pauseTenantOk.nextSnapshot,
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_RISK',
      scope: 'TENANT',
      targetKey: frozenC.safeKey,
      selectedTenantSafeKeys: [frozenC.safeKey],
      effectiveAtInput: FIXED_NOW_MS + 20 * 60_000,
      reason: '尝试单独恢复处于冻结状态的租户',
      idempotencyKey: 'idem-resume-blocked-only',
      nowMs: FIXED_NOW_MS,
    })
    expect(onlyBlockedAttempt).toEqual({
      ok: false,
      errorCode: 'NO_ELIGIBLE_TENANTS',
      field: 'tenants',
    })

    // 混合传入 2 家合格 + 3 家不合格租户：模型强制剔除 3 家不合格租户，请求载荷仅含 A(3) + B(4) = 7 条剩余排期余量！
    const futureMs = FIXED_NOW_MS + 30 * 60_000
    const scheduled = model.validateAndScheduleDelayedResume({
      snapshot: pauseTenantOk.nextSnapshot,
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_RISK',
      scope: 'PLATFORM',
      selectedTenantSafeKeys: [tenantA.safeKey, tenantB.safeKey, frozenC.safeKey, revokedD.safeKey, enforcedE.safeKey],
      effectiveAtInput: new Date(futureMs).toISOString(),
      reason: '完成全量授权复核，排程 30 分钟后延时恢复合格租户有效排期余量',
      idempotencyKey: 'idem-resume-platform-01',
      nowMs: FIXED_NOW_MS,
    })
    expect(scheduled.ok).toBe(true)
    if (!scheduled.ok) throw new Error('expected schedule ok')
    expect(scheduled.record.status).toBe('delayed_pending')
    expect(scheduled.requestPayload.reviewMode).toBe('DELAYED')
    expect(scheduled.requestPayload.eligibleTenantRefs).toEqual([tenantA.shortRef, tenantB.shortRef])
    expect(scheduled.requestPayload.eligibleTenantRefs).not.toContain(frozenC.shortRef)
    expect(scheduled.requestPayload.eligibleTenantRefs).not.toContain(revokedD.shortRef)
    expect(scheduled.requestPayload.eligibleTenantRefs).not.toContain(enforcedE.shortRef)
    expect(scheduled.excludedBlockedTenantRefs).toEqual([frozenC.shortRef, revokedD.shortRef, enforcedE.shortRef])
    expect(scheduled.requestPayload.totalRemainingActiveSlots).toBe(7) // 3 + 4 = 7（绝不含 A 已撤 2 与 B 已撤 1）

    // 4. 分支 A：在 delayed_pending 阶段取消排程 -> 状态变为 cancelled，到期后尝试执行严格拒绝且绝不恢复任何租户
    const cancelledBranch = model.cancelDelayedResumeSchedule({
      snapshot: scheduled.nextSnapshot,
      actionRef: scheduled.record.actionRef,
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_RISK',
      cancelReason: '监测到上游接口二次抖动，紧急取消本次延时恢复排程',
      nowMs: FIXED_NOW_MS + 5 * 60_000,
    })
    expect(cancelledBranch.ok).toBe(true)
    if (!cancelledBranch.ok) throw new Error('expected cancel ok')
    expect(cancelledBranch.record.status).toBe('cancelled')

    const matureAfterCancel = model.matureDelayedResumeById({
      snapshot: cancelledBranch.nextSnapshot,
      actionRef: scheduled.record.actionRef,
      nowMs: futureMs + 60_000,
    })
    expect(matureAfterCancel).toEqual({
      ok: false,
      errorCode: 'RESUME_ALREADY_CANCELLED',
    })
    // 确认取消后所有租户仍保持暂停态
    expect(cancelledBranch.nextSnapshot.tenants.every((t) => t.automationPaused)).toBe(true)

    // 5. 分支 B：未取消的排程到期执行 -> 转入 executed_pending_post_review，仅合格租户 A/B 解除暂停且已撤单排期 0 复活
    expect(
      model.matureDelayedResumeById({
        snapshot: scheduled.nextSnapshot,
        actionRef: scheduled.record.actionRef,
        nowMs: futureMs - 1000,
      }),
    ).toEqual({
      ok: false,
      errorCode: 'EFFECTIVE_TIME_NOT_REACHED',
    })

    const matured = model.matureDelayedResumeById({
      snapshot: scheduled.nextSnapshot,
      actionRef: scheduled.record.actionRef,
      nowMs: futureMs,
    })
    expect(matured.ok).toBe(true)
    if (!matured.ok) throw new Error('expected mature ok')
    expect(matured.record.status).toBe('executed_pending_post_review')
    expect(matured.record.resumedActiveSlots).toBe(7)
    expect(matured.record.resurrectedCancelledSlots).toBe(0)

    const afterMatureTenants = matured.nextSnapshot.tenants
    expect(afterMatureTenants.find((t) => t.safeKey === tenantA.safeKey)?.automationPaused).toBe(false)
    expect(afterMatureTenants.find((t) => t.safeKey === tenantA.safeKey)?.cancelledByMerchantSlots).toBe(2)
    expect(afterMatureTenants.find((t) => t.safeKey === tenantA.safeKey)?.remainingActiveSlots).toBe(3)
    expect(afterMatureTenants.find((t) => t.safeKey === tenantB.safeKey)?.automationPaused).toBe(false)
    // 不合格租户 C/D/E 绝对未被恢复
    expect(afterMatureTenants.find((t) => t.safeKey === frozenC.safeKey)?.automationPaused).toBe(true)
    expect(afterMatureTenants.find((t) => t.safeKey === revokedD.safeKey)?.automationPaused).toBe(true)
    expect(afterMatureTenants.find((t) => t.safeKey === enforcedE.safeKey)?.automationPaused).toBe(true)

    // 6. 事后复查：发起人自审硬拦截（SELF_REVIEW_FORBIDDEN / self_review_forbidden），非发起人复查闭环为 post_reviewed
    const selfPostReview = model.completeDelayedResumePostReview({
      snapshot: matured.nextSnapshot,
      actionRef: matured.record.actionRef,
      reviewerStaffId: STAFF_INITIATOR_UUID,
      reviewerRole: 'OPS_SUPER_ADMIN',
      reviewNote: '发起人尝试自行核销本人提交的延时恢复记录',
      nowMs: futureMs + 60_000,
    })
    expect(selfPostReview).toEqual({
      ok: false,
      errorCode: 'SELF_REVIEW_FORBIDDEN',
      code: 'self_review_forbidden',
      field: 'role',
    })

    const postReviewed = model.completeDelayedResumePostReview({
      snapshot: matured.nextSnapshot,
      actionRef: matured.record.actionRef,
      reviewerStaffId: STAFF_REVIEWER_UUID,
      reviewerRole: 'OPS_SUPER_ADMIN',
      reviewNote: '第二位值班主管核验恢复范围仅含合格租户且已撤排期未复活，复查闭环通过',
      nowMs: futureMs + 120_000,
    })
    expect(postReviewed.ok).toBe(true)
    if (!postReviewed.ok) throw new Error('expected post review ok')
    expect(postReviewed.record.status).toBe('post_reviewed')
    expect(postReviewed.record.postReviewedAtUtc8).toBe('2026-12-17 16:32:00 UTC+8')
  })
})

describe('OPS-AUTOMATION-PAUSE-RESUME · /automation-control 专页 2FA 会话守卫、OpsShell 挂载与 loading/error 边界', () => {
  beforeEach(() => {
    redirectMock.mockClear()
    localeRef.value = 'zh-CN'
    cookieTokenRef.value = undefined
  })

  it('③ 未登录 fail-closed 重定向 /login?next=%2Fautomation-control；有效 2FA 会话挂载 OpsShell + 双语标题且 SSR 零原始 UUID 泄漏', async () => {
    const pageMod = await import('@/app/automation-control/page')
    const loadingMod = await import('@/app/automation-control/loading')
    const errorMod = await import('@/app/automation-control/error')

    await expect(pageMod.default({})).rejects.toThrow('NEXT_REDIRECT:/login?next=%2Fautomation-control')
    expect(redirectMock).toHaveBeenCalledWith('/login?next=%2Fautomation-control')

    cookieTokenRef.value = await createSignedOpsToken()

    localeRef.value = 'zh-CN'
    const metaZh = await pageMod.generateMetadata()
    expect(typeof metaZh.title === 'string' && metaZh.title.trim().length > 0).toBe(true)
    const htmlZh = renderToStaticMarkup(await pageMod.default({}))
    expect(htmlZh).toContain('data-automation-pause-panel=""')
    expect(htmlZh).toContain('data-automation-resume-panel=""')
    expect(htmlZh).toContain('ops.automation@platform.local · OPS_RISK')
    expect(htmlZh).not.toMatch(RAW_UUID_RE)
    expect(htmlZh).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)

    localeRef.value = 'en'
    const metaEn = await pageMod.generateMetadata()
    expect(typeof metaEn.title === 'string' && metaEn.title.trim().length > 0).toBe(true)
    expect(String(metaEn.title)).not.toMatch(CJK_RE)
    expect(metaEn.title).not.toBe(metaZh.title)

    const htmlEn = renderToStaticMarkup(await pageMod.default({}))
    expect(htmlEn).toContain('data-automation-pause-panel=""')
    expect(htmlEn).toContain('data-automation-resume-panel=""')
    expect(htmlEn).not.toMatch(CJK_RE)
    expect(htmlEn).not.toMatch(RAW_UUID_RE)
    expect(htmlEn).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)

    const loadingHtml = renderToStaticMarkup(h(loadingMod.default))
    expect(loadingHtml).toContain('aria-busy="true"')
    expect(loadingHtml).toContain('<progress')

    const resetSpy = vi.fn()
    const host = document.createElement('div')
    document.body.append(host)
    const errRoot = createRoot(host)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    try {
      await act(async () => {
        errRoot.render(h(errorMod.default, { error: new Error('gateway error'), reset: resetSpy }))
      })
      expect(host.querySelector('[role="alert"]')).not.toBeNull()
      const retryBtn = mustQuery<HTMLButtonElement>(host, 'button')
      expect(retryBtn.className).toContain('min-h-11')
      await act(async () => {
        retryBtn.click()
      })
      expect(resetSpy).toHaveBeenCalledTimes(1)
    } finally {
      await act(async () => errRoot.unmount())
      host.remove()
      vi.unstubAllGlobals()
    }
  })
})

describe('OPS-AUTOMATION-PAUSE-RESUME · UI 交互全链路：五态守卫、三层紧急暂停、不合格租户硬剔除、防复活余量与 DELAYED 生命周期', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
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

  async function renderNode(node: ReactNode): Promise<void> {
    await act(async () => {
      root.render(h(StrictMode, null, node))
    })
    await flushUi()
  }

  it('④ 完整覆盖 loading 骨架态、200 empty 空态、403 无权限态、REVIEWER 只读态以及 500/501 保留原筛选参数原路重试态', async () => {
    const { AutomationControlWorkbench } = await import('@/app/automation-control/automation-control-workbench')

    // 1. Pending Promise -> loading 骨架态，随后 200 空载荷 -> empty 态
    let resolveInitial: ((resp: Response) => void) | undefined
    const fetchMock = vi.fn().mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveInitial = resolve
        }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await renderNode(
      h(AutomationControlWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        autoFetchOnMount: true,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )
    expect(host.querySelector('[data-automation-state="loading"]')).not.toBeNull()
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull()

    await act(async () => {
      resolveInitial?.(
        new Response(JSON.stringify({ canWrite: true, tenants: [], pauseReceipts: [], delayedResumes: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
    })
    await flushUi()
    expect(host.querySelector('[data-automation-state="empty"]')).not.toBeNull()

    // 2. HTTP 403 -> forbidden 无权限态
    fetchMock.mockReset()
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ code: 'forbidden' }), { status: 403 }))
    await renderNode(
      h(AutomationControlWorkbench, {
        key: 'forbidden-403',
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        autoFetchOnMount: true,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )
    expect(host.querySelector('[data-automation-state="forbidden"]')).not.toBeNull()

    // 3. HTTP 500 error 与 HTTP 501 not_connected 均支持按原筛选条件原路重试恢复至 ready
    for (const [status, expectedState] of [
      [500, 'error'],
      [501, 'not_connected'],
    ] as const) {
      fetchMock.mockReset()
      fetchMock
        .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'upstream_unavailable' }), { status }))
        .mockResolvedValueOnce(new Response(JSON.stringify(buildSampleApiPayload()), { status: 200 }))

      await renderNode(
        h(AutomationControlWorkbench, {
          key: `retry-${status}`,
          locale: 'zh-CN',
          currentStaffId: STAFF_INITIATOR_UUID,
          currentStaffRole: 'OPS_RISK',
          initialFilters: { industry: 'lighting', keyword: 'Penang' },
          autoFetchOnMount: true,
          nowProvider: () => FIXED_NOW_MS,
        }),
      )
      expect(host.querySelector(`[data-automation-state="${expectedState}"]`)).not.toBeNull()
      expect(host.querySelector('[data-automation-state="empty"]')).toBeNull()
      expect(String(fetchMock.mock.calls[0]?.[0])).toContain('industry=lighting')
      expect(String(fetchMock.mock.calls[0]?.[0])).toContain('keyword=Penang')

      const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-automation-action="retry"]')
      await act(async () => {
        retryBtn.click()
      })
      await flushUi()
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(String(fetchMock.mock.calls[1]?.[0])).toContain('industry=lighting')
      expect(String(fetchMock.mock.calls[1]?.[0])).toContain('keyword=Penang')
      expect(host.querySelector('[data-automation-state="ready"]')).not.toBeNull()
    }

    // 4. REVIEWER 只读角色渲染只读横幅并隐藏所有暂停与恢复写表单（0 写操作入口）
    const model = await import('@/app/automation-control/automation-control-model')
    const parsedRo = model.parseAutomationControlSnapshotPayload(buildSampleApiPayload(), { currentRole: 'REVIEWER' })
    if (!parsedRo.ok) throw new Error('expected ok')
    fetchMock.mockReset()
    await renderNode(
      h(AutomationControlWorkbench, {
        key: 'reviewer-readonly',
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'REVIEWER',
        initialSnapshot: parsedRo.snapshot,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )
    expect(host.querySelector('[data-readonly-guard="true"]')).not.toBeNull()
    expect(host.querySelector('form[data-automation-pause-form]')).toBeNull()
    expect(host.querySelector('form[data-automation-resume-form]')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('⑤ 三层作用范围（PLATFORM / INDUSTRY / TENANT）紧急暂停：拦截 <10 字原因与缺失目标（0 请求），原生 <dialog> 二次确认后提交 POST /api/ops/automation/pause 并展示含「恢复前必须通过授权范围复核」审计回执', async () => {
    const model = await import('@/app/automation-control/automation-control-model')
    const { AutomationControlWorkbench } = await import('@/app/automation-control/automation-control-workbench')
    const parsed = model.parseAutomationControlSnapshotPayload(buildSampleApiPayload())
    if (!parsed.ok) throw new Error('expected ok')

    const writeFetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      return new Response(JSON.stringify({ ok: true, echoed: JSON.parse(String(init?.body ?? '{}')) }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', writeFetchMock)

    await renderNode(
      h(AutomationControlWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialSnapshot: parsed.snapshot,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    const pauseForm = mustQuery<HTMLFormElement>(host, 'form[data-automation-pause-form]')
    const pauseReasonInput = mustQuery<HTMLTextAreaElement>(pauseForm, 'textarea[name="pauseReason"]')

    // 1. PLATFORM 范围但原因 < 10 字 -> 拦截且 0 请求、不打开确认弹窗
    await act(async () => {
      setControlValue(pauseReasonInput, '原因仅八个字不够') // 8 字 < 10
      submitForm(pauseForm)
    })
    expect(host.querySelector('[data-pause-error="PAUSE_REASON_TOO_SHORT"]')).not.toBeNull()
    expect(pauseReasonInput.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(pauseReasonInput)
    expect(writeFetchMock).not.toHaveBeenCalled()

    // 2. 切换为 INDUSTRY 范围但未选行业目标 -> TARGET_REQUIRED 拦截且 0 请求
    await act(async () => {
      mustQuery<HTMLInputElement>(pauseForm, 'input[name="pauseScope"][value="INDUSTRY"]').click()
    })
    const industryTargetSelect = mustQuery<HTMLSelectElement>(pauseForm, 'select[name="pauseTargetKey"]')
    await act(async () => {
      setControlValue(industryTargetSelect, '')
      setControlValue(pauseReasonInput, '照明行业上游分发令牌异常触发行业级紧急暂停保护')
      submitForm(pauseForm)
    })
    expect(host.querySelector('[data-pause-error="TARGET_REQUIRED"]')).not.toBeNull()
    expect(industryTargetSelect.getAttribute('aria-invalid')).toBe('true')
    expect(writeFetchMock).not.toHaveBeenCalled()

    // 选择 lighting 行业目标 -> 打开原生 <dialog> -> Escape 取消归还焦点且 0 请求 -> 再次确认发送 POST /api/ops/automation/pause
    const pauseSubmitBtn = mustQuery<HTMLButtonElement>(pauseForm, 'button[type="submit"]')
    pauseSubmitBtn.focus()
    await act(async () => {
      setControlValue(industryTargetSelect, 'lighting')
      submitForm(pauseForm)
    })
    await flushUi()

    const pauseDialog = mustQuery<HTMLDialogElement>(host, 'dialog#automation-pause-confirm-dialog')
    expect(pauseDialog.open).toBe(true)
    expect(pauseDialog.getAttribute('role')).toBeNull()
    expect(pauseDialog.getAttribute('aria-modal')).toBeNull()
    expect(pauseDialog.getAttribute('aria-labelledby')).toBeTruthy()

    await act(async () => {
      const cancelEv = new Event('cancel', { cancelable: true })
      if (pauseDialog.dispatchEvent(cancelEv) && pauseDialog.open) {
        pauseDialog.close()
      }
    })
    await flushUi()
    expect(pauseDialog.open).toBe(false)
    expect(document.activeElement).toBe(pauseSubmitBtn)
    expect(writeFetchMock).not.toHaveBeenCalled()

    // 再次提交并在弹窗中点击确认：lighting 行业含租户 A（余量 3）+ 租户 C（余量 5）= 8 条剩余待发排期（排除已撤单 2+3=5 条）
    await act(async () => {
      submitForm(pauseForm)
    })
    await flushUi()
    await act(async () => {
      mustQuery<HTMLButtonElement>(pauseDialog, 'button[data-dialog-confirm="pause"]').click()
    })
    await flushUi()

    expect(writeFetchMock).toHaveBeenCalledTimes(1)
    expect(String(writeFetchMock.mock.calls[0]?.[0])).toBe('/api/ops/automation/pause')
    const industryPauseBody = JSON.parse(String(writeFetchMock.mock.calls[0]?.[1]?.body ?? '{}')) as Record<string, unknown>
    expect(industryPauseBody.scope).toBe('INDUSTRY')
    expect(industryPauseBody.targetIdentifier).toBe('lighting')
    expect(industryPauseBody.pausedRemainingSlots).toBe(8)
    expect(typeof industryPauseBody.idempotencyKey === 'string' && industryPauseBody.idempotencyKey.length > 0).toBe(true)

    const receipt = mustQuery<HTMLElement>(host, '[data-automation-pause-receipt]')
    expect(receipt.textContent ?? '').toContain('恢复前必须通过授权范围复核')
    expect(receipt.textContent ?? '').toMatch(/PAU-[A-Z0-9]{6}/)
    expect(receipt.textContent ?? '').toMatch(/AUD-\d{8}-\d{4}/)
    expect(receipt.textContent ?? '').toContain('8')

    // 3. 切换为 TENANT 指定租户（未选租户先拦截，选定租户 B 后暂停余量 4）与 PLATFORM 全平台暂停（总有效余量 3+4+5+3+4 = 19）
    writeFetchMock.mockClear()
    await act(async () => {
      mustQuery<HTMLInputElement>(pauseForm, 'input[name="pauseScope"][value="TENANT"]').click()
    })
    const tenantTargetSelect = mustQuery<HTMLSelectElement>(pauseForm, 'select[name="pauseTargetKey"]')
    await act(async () => {
      setControlValue(tenantTargetSelect, '')
      setControlValue(pauseReasonInput, '指定租户发布队列异常重试激增，执行单租户自动化紧急暂停')
      submitForm(pauseForm)
    })
    expect(host.querySelector('[data-pause-error="TARGET_REQUIRED"]')).not.toBeNull()
    expect(writeFetchMock).not.toHaveBeenCalled()

    const tenantB = mustDefined(parsed.snapshot.tenants[1], 'tenantB')
    await act(async () => {
      setControlValue(tenantTargetSelect, tenantB.safeKey)
      submitForm(pauseForm)
    })
    await flushUi()
    await act(async () => {
      mustQuery<HTMLButtonElement>(pauseDialog, 'button[data-dialog-confirm="pause"]').click()
    })
    await flushUi()
    expect(writeFetchMock).toHaveBeenCalledTimes(1)
    const tenantPauseBody = JSON.parse(String(writeFetchMock.mock.calls[0]?.[1]?.body ?? '{}')) as Record<string, unknown>
    expect(tenantPauseBody.scope).toBe('TENANT')
    expect(tenantPauseBody.targetIdentifier).toBe(tenantB.shortRef)
    expect(tenantPauseBody.pausedRemainingSlots).toBe(4)

    writeFetchMock.mockClear()
    await act(async () => {
      mustQuery<HTMLInputElement>(pauseForm, 'input[name="pauseScope"][value="PLATFORM"]').click()
    })
    await act(async () => {
      setControlValue(pauseReasonInput, '全平台外部渠道网关维护窗口开启，执行全平台自动化排期紧急暂停')
      submitForm(pauseForm)
    })
    await flushUi()
    await act(async () => {
      mustQuery<HTMLButtonElement>(pauseDialog, 'button[data-dialog-confirm="pause"]').click()
    })
    await flushUi()
    expect(writeFetchMock).toHaveBeenCalledTimes(1)
    const platformPauseBody = JSON.parse(String(writeFetchMock.mock.calls[0]?.[1]?.body ?? '{}')) as Record<string, unknown>
    expect(platformPauseBody.scope).toBe('PLATFORM')
    expect(platformPauseBody.targetIdentifier).toBe('PLATFORM_ALL')
    expect(platformPauseBody.pausedRemainingSlots).toBe(19)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('⑥ 恢复前授权核对、不合格租户硬剔除、防复活余量守卫与 DELAYED 恢复生命周期（effectiveAt <= now 拦截、取消排程不执行、到期待事后复查与自审拦截）', async () => {
    const model = await import('@/app/automation-control/automation-control-model')
    const { AutomationControlWorkbench } = await import('@/app/automation-control/automation-control-workbench')
    const parsed = model.parseAutomationControlSnapshotPayload(buildSampleApiPayload())
    if (!parsed.ok) throw new Error('expected ok')

    const writeFetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      return new Response(JSON.stringify({ ok: true, echoed: init?.body ? JSON.parse(String(init.body)) : {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', writeFetchMock)

    let currentNowMs = FIXED_NOW_MS
    let latestSnapshot = parsed.snapshot

    await renderNode(
      h(AutomationControlWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialSnapshot: latestSnapshot,
        nowProvider: () => currentNowMs,
        onSnapshotUpdate: (next) => {
          latestSnapshot = next
        },
      }),
    )

    const tenantA = mustDefined(parsed.snapshot.tenants[0], 'tenantA')
    const tenantB = mustDefined(parsed.snapshot.tenants[1], 'tenantB')
    const frozenC = mustDefined(parsed.snapshot.tenants[2], 'frozenC')
    const revokedD = mustDefined(parsed.snapshot.tenants[3], 'revokedD')
    const enforcedE = mustDefined(parsed.snapshot.tenants[4], 'enforcedE')

    // 1. 检查恢复前受影响租户资格清单：不合格租户（冻结/授权撤销/违规处置中）明确显示「此租户当前不得恢复自动化」且复选框被硬禁用未勾选
    const roster = mustQuery<HTMLElement>(host, '[data-resume-eligibility-roster]')
    for (const blocked of [frozenC, revokedD, enforcedE]) {
      const blockedRow = mustQuery<HTMLElement>(roster, `[data-resume-tenant="${blocked.safeKey}"][data-tenant-eligibility="INELIGIBLE"]`)
      expect(blockedRow.textContent ?? '').toContain('此租户当前不得恢复自动化')
      const blockedCheckbox = mustQuery<HTMLInputElement>(blockedRow, `input[data-blocked-tenant-checkbox="${blocked.safeKey}"]`)
      expect(blockedCheckbox.disabled).toBe(true)
      expect(blockedCheckbox.checked).toBe(false)
    }

    // 2. DELAYED 恢复表单校验：effectiveAt <= now（等于当前时间或早于当前时间）严格拒绝且 0 请求发出
    const resumeForm = mustQuery<HTMLFormElement>(host, 'form[data-automation-resume-form]')
    const effectiveAtInput = mustQuery<HTMLInputElement>(resumeForm, 'input[name="effectiveAt"]')
    const resumeReasonInput = mustQuery<HTMLTextAreaElement>(resumeForm, 'textarea[name="resumeReason"]')

    await act(async () => {
      setControlValue(effectiveAtInput, '2026-12-17 16:00:00') // 恰好等于 FIXED_NOW_MS (16:00:00 UTC+8)
      setControlValue(resumeReasonInput, '已完成全部授权核对，申请按延时流程恢复合格租户排期余量')
      submitForm(resumeForm)
    })
    expect(host.querySelector('[data-resume-error="EFFECTIVE_AT_MUST_BE_FUTURE"]')).not.toBeNull()
    expect(effectiveAtInput.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(effectiveAtInput)
    expect(writeFetchMock).not.toHaveBeenCalled()

    // 3. 设定合法未来时刻（+20 分钟：16:20:00 UTC+8）提交第一笔排程 -> 确认 POST /api/ops/automation/resume 载荷绝不含不合格租户且只含余量 3+4=7
    await act(async () => {
      setControlValue(effectiveAtInput, '2026-12-17 16:20:00')
      submitForm(resumeForm)
    })
    await flushUi()

    const resumeDialog = mustQuery<HTMLDialogElement>(host, 'dialog#automation-resume-confirm-dialog')
    expect(resumeDialog.open).toBe(true)
    expect(resumeDialog.textContent ?? '').not.toContain(frozenC.shortRef)
    expect(resumeDialog.textContent ?? '').not.toContain(revokedD.shortRef)
    expect(resumeDialog.textContent ?? '').not.toContain(enforcedE.shortRef)

    await act(async () => {
      mustQuery<HTMLButtonElement>(resumeDialog, 'button[data-dialog-confirm="resume"]').click()
    })
    await flushUi()

    expect(writeFetchMock).toHaveBeenCalledTimes(1)
    expect(String(writeFetchMock.mock.calls[0]?.[0])).toBe('/api/ops/automation/resume')
    const resumeReqBody = JSON.parse(String(writeFetchMock.mock.calls[0]?.[1]?.body ?? '{}')) as {
      reviewMode: string
      eligibleTenantRefs: string[]
      tenantSlotAllocations: Array<{ tenantRef: string; remainingActiveSlots: number }>
      totalRemainingActiveSlots: number
    }
    expect(resumeReqBody.reviewMode).toBe('DELAYED')
    expect(resumeReqBody.eligibleTenantRefs).toEqual([tenantA.shortRef, tenantB.shortRef])
    expect(resumeReqBody.tenantSlotAllocations).toEqual([
      { tenantRef: tenantA.shortRef, remainingActiveSlots: 3 },
      { tenantRef: tenantB.shortRef, remainingActiveSlots: 4 },
    ])
    expect(resumeReqBody.totalRemainingActiveSlots).toBe(7)

    const firstActionRef = mustDefined(latestSnapshot.delayedResumes[0], 'firstDelayedResume').actionRef
    expect(host.querySelector(`[data-delayed-resume-item="${firstActionRef}"][data-resume-status="delayed_pending"]`)).not.toBeNull()

    // 4. 在 delayed_pending 倒计时阶段点击取消排程 -> 填写取消原因调用 POST /api/ops/automation/resume/:actionId/cancel -> 状态变为 cancelled，时间推进后绝不执行
    writeFetchMock.mockClear()
    const firstItemEl = mustQuery<HTMLElement>(host, `[data-delayed-resume-item="${firstActionRef}"]`)
    await act(async () => {
      mustQuery<HTMLButtonElement>(firstItemEl, 'button[data-resume-action="open-cancel-dialog"]').click()
    })
    await flushUi()

    const cancelDialog = mustQuery<HTMLDialogElement>(host, 'dialog#automation-cancel-resume-dialog')
    expect(cancelDialog.open).toBe(true)
    const cancelReasonInput = mustQuery<HTMLTextAreaElement>(cancelDialog, 'textarea[name="cancelReason"]')
    await act(async () => {
      setControlValue(cancelReasonInput, '上游限流阈值尚未稳定，取消本次延时恢复排程')
      mustQuery<HTMLButtonElement>(cancelDialog, 'button[data-dialog-confirm="cancel-resume"]').click()
    })
    await flushUi()

    expect(writeFetchMock).toHaveBeenCalledTimes(1)
    expect(String(writeFetchMock.mock.calls[0]?.[0])).toBe(`/api/ops/automation/resume/${firstActionRef}/cancel`)
    expect(host.querySelector(`[data-delayed-resume-item="${firstActionRef}"][data-resume-status="cancelled"]`)).not.toBeNull()
    expect(latestSnapshot.tenants.every((t) => t.automationPaused)).toBe(true)

    // 5. 再创建第二笔合法延时恢复排程（仅针对 lighting 行业：自动剔除冻结租户 C，仅提交合格租户 A 余量 3）并推进时间到期 -> executed_pending_post_review -> 非发起人完成 post_reviewed
    writeFetchMock.mockClear()
    await act(async () => {
      mustQuery<HTMLInputElement>(resumeForm, 'input[name="resumeScope"][value="INDUSTRY"]').click()
    })
    await act(async () => {
      setControlValue(mustQuery<HTMLSelectElement>(resumeForm, 'select[name="resumeTargetKey"]'), 'lighting')
      setControlValue(effectiveAtInput, '2026-12-17 16:30:00')
      setControlValue(resumeReasonInput, '照明行业网关稳定，恢复照明行业内合格租户剩余有效排期')
      submitForm(resumeForm)
    })
    await flushUi()
    await act(async () => {
      mustQuery<HTMLButtonElement>(resumeDialog, 'button[data-dialog-confirm="resume"]').click()
    })
    await flushUi()

    expect(writeFetchMock).toHaveBeenCalledTimes(1)
    const secondReqBody = JSON.parse(String(writeFetchMock.mock.calls[0]?.[1]?.body ?? '{}')) as {
      eligibleTenantRefs: string[]
      totalRemainingActiveSlots: number
    }
    expect(secondReqBody.eligibleTenantRefs).toEqual([tenantA.shortRef])
    expect(secondReqBody.eligibleTenantRefs).not.toContain(frozenC.shortRef)
    expect(secondReqBody.totalRemainingActiveSlots).toBe(3)

    const secondRecord = mustDefined(
      latestSnapshot.delayedResumes.find((r) => r.status === 'delayed_pending'),
      'secondRecord',
    )

    // 推进时钟至 16:31:00 UTC+8（超过第二笔生效时间 16:30:00，且超过第一笔原计划 16:20:00），触发到期核验：
    // 第一笔已 cancelled 绝不执行；第二笔转入 executed_pending_post_review，仅租户 A 恢复余量 3（已撤 2 不复活，冻结租户 C 仍暂停）
    currentNowMs = Date.parse('2026-12-17T08:31:00.000Z')
    const secondItemPendingEl = mustQuery<HTMLElement>(host, `[data-delayed-resume-item="${secondRecord.actionRef}"]`)
    await act(async () => {
      mustQuery<HTMLButtonElement>(secondItemPendingEl, 'button[data-resume-action="evaluate-due"]').click()
    })
    await flushUi()

    expect(host.querySelector(`[data-delayed-resume-item="${firstActionRef}"][data-resume-status="cancelled"]`)).not.toBeNull()
    expect(host.querySelector(`[data-delayed-resume-item="${secondRecord.actionRef}"][data-resume-status="executed_pending_post_review"]`)).not.toBeNull()
    expect(latestSnapshot.tenants.find((t) => t.safeKey === tenantA.safeKey)?.automationPaused).toBe(false)
    expect(latestSnapshot.tenants.find((t) => t.safeKey === tenantA.safeKey)?.cancelledByMerchantSlots).toBe(2)
    expect(latestSnapshot.tenants.find((t) => t.safeKey === frozenC.safeKey)?.automationPaused).toBe(true)
    expect(latestSnapshot.tenants.find((t) => t.safeKey === tenantB.safeKey)?.automationPaused).toBe(true) // 第一笔已取消，故 B 未恢复！

    // 发起人本人视角：展示自审拦截提示且隐藏事后复查按钮
    const executedItemInitiatorEl = mustQuery<HTMLElement>(host, `[data-delayed-resume-item="${secondRecord.actionRef}"]`)
    expect(executedItemInitiatorEl.querySelector('[data-self-review-blocked="true"]')).not.toBeNull()
    expect(executedItemInitiatorEl.querySelector('button[data-resume-action="open-post-review-dialog"]')).toBeNull()

    // 切换为非发起人（STAFF_REVIEWER_UUID）：打开事后复查原生 <dialog> 完成闭环 -> post_reviewed
    writeFetchMock.mockClear()
    await renderNode(
      h(AutomationControlWorkbench, {
        key: 'post-reviewer-session',
        locale: 'zh-CN',
        currentStaffId: STAFF_REVIEWER_UUID,
        currentStaffRole: 'OPS_SUPER_ADMIN',
        initialSnapshot: latestSnapshot,
        nowProvider: () => currentNowMs + 60_000,
        onSnapshotUpdate: (next) => {
          latestSnapshot = next
        },
      }),
    )

    const executedItemReviewerEl = mustQuery<HTMLElement>(host, `[data-delayed-resume-item="${secondRecord.actionRef}"]`)
    await act(async () => {
      mustQuery<HTMLButtonElement>(executedItemReviewerEl, 'button[data-resume-action="open-post-review-dialog"]').click()
    })
    await flushUi()

    const postReviewDialog = mustQuery<HTMLDialogElement>(host, 'dialog#automation-post-review-dialog')
    expect(postReviewDialog.open).toBe(true)
    await act(async () => {
      setControlValue(
        mustQuery<HTMLTextAreaElement>(postReviewDialog, 'textarea[name="postReviewNote"]'),
        '独立复查确认照明行业仅合格租户恢复余量，冻结租户与已撤排期均未恢复，予以闭环',
      )
      mustQuery<HTMLButtonElement>(postReviewDialog, 'button[data-dialog-confirm="post-review"]').click()
    })
    await flushUi()

    expect(writeFetchMock).toHaveBeenCalledTimes(1)
    expect(String(writeFetchMock.mock.calls[0]?.[0])).toBe(`/api/ops/automation/resume/${secondRecord.actionRef}/post-review`)
    expect(host.querySelector(`[data-delayed-resume-item="${secondRecord.actionRef}"][data-resume-status="post_reviewed"]`)).not.toBeNull()
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('⑦ 1440 桌面语义表格 + 390 移动卡片零横向溢出、全交互控件 min-h-11（>=44px）、英文 en 全链路零中文残留与零 UUID 泄漏', async () => {
    const model = await import('@/app/automation-control/automation-control-model')
    const { AutomationControlWorkbench } = await import('@/app/automation-control/automation-control-workbench')
    const parsed = model.parseAutomationControlSnapshotPayload(buildSampleApiPayload())
    if (!parsed.ok) throw new Error('expected ok')

    const writeFetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', writeFetchMock)

    for (const viewportMode of ['desktop', 'mobile'] as const) {
      await renderNode(
        h(AutomationControlWorkbench, {
          key: `en-${viewportMode}`,
          locale: 'en',
          currentStaffId: STAFF_INITIATOR_UUID,
          currentStaffRole: 'OPS_RISK',
          initialSnapshot: parsed.snapshot,
          viewportMode,
          nowProvider: () => FIXED_NOW_MS,
        }),
      )

      // 在英文界面触发一次全平台暂停回执，验证英文回执与阻断提示零中文残留
      const pauseForm = mustQuery<HTMLFormElement>(host, 'form[data-automation-pause-form]')
      await act(async () => {
        setControlValue(
          mustQuery<HTMLTextAreaElement>(pauseForm, 'textarea[name="pauseReason"]'),
          'Emergency platform-wide automation pause during upstream channel token rotation window.',
        )
        submitForm(pauseForm)
      })
      await flushUi()
      const pauseDialog = mustQuery<HTMLDialogElement>(host, 'dialog#automation-pause-confirm-dialog')
      await act(async () => {
        mustQuery<HTMLButtonElement>(pauseDialog, 'button[data-dialog-confirm="pause"]').click()
      })
      await flushUi()

      expect(host.textContent ?? '').toContain('Scope and authorization review is mandatory before resuming automation')
      expect(host.textContent ?? '').toContain('This tenant cannot resume automation at this time')
      expect(host.textContent ?? '').not.toMatch(CJK_RE)
      expect(host.textContent ?? '').not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)
      expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

      if (viewportMode === 'desktop') {
        expect(host.querySelectorAll('table caption').length).toBeGreaterThanOrEqual(1)
        expect(host.querySelectorAll('table th[scope="col"]').length).toBeGreaterThanOrEqual(6)
      } else {
        expect(host.querySelectorAll('[data-mobile-card]').length).toBeGreaterThanOrEqual(3)
      }

      const controls = Array.from(host.querySelectorAll<HTMLElement>('button, select, textarea, input:not([type="radio"]):not([type="checkbox"]), a[href]'))
      expect(controls.length).toBeGreaterThanOrEqual(8)
      for (const ctrl of controls) {
        expect(ctrl.className, `${viewportMode} 交互控件 <${ctrl.tagName.toLowerCase()}> 缺少 min-h-11`).toContain('min-h-11')
      }
    }
  })
})
