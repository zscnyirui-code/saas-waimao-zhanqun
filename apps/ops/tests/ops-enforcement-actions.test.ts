// @vitest-environment happy-dom
// OPS-ENFORCEMENT-ACTIONS 独立验收锁测（J2-03 TDD 先行并一次性锁定 · P1）：
// 1. 独占路径边界、纯 RSC 领域模型与会话守卫零 'use client'、Tokens v2（零硬编码 hex/rgb/hsl、零原始 Tailwind 色板、零 100vw）、
//    原生 <dialog>（showModal、aria-labelledby、零冗余 role="dialog"/aria-modal、Escape 关闭与焦点回退）及 zh-CN/en 100% 递归对称无内部代号泄漏；
// 2. 举报人敏感信息全量脱敏（零泄露举报人姓名/邮箱/电话与 36 位原始 UUID）、马来西亚时区（Asia/Kuala_Lumpur UTC+8）时间格式化；
// 3. /enforcement 专页路由 2FA 会话强制守卫（未登录 fail-closed 重定向 /login?next=%2Fenforcement）、OpsShell 挂载、generateMetadata 与 loading/error 边界；
// 4. 四态与只读权限守卫：loading 骨架屏、200 真实空态、500 错误按原筛选条件重试态、404/501 未接入诚实态、REVIEWER/OPS_READONLY/403 只读无权态；
// 5. 入站举报分拣绑定目标租户（已绑定租户不可篡改）与四级合规处置（WARNING / PAGE_TAKEDOWN / SITE_FREEZE / SERVICE_TERMINATION）：
//    policy_code 必选、发给商户的处置说明（merchantNotice）<10 个有效字符严格拦截拒绝且 0 写请求、内部审计原因 4–2000 字必填；
// 6. 高危处置（SITE_FREEZE / SERVICE_TERMINATION）自动进入双人复核 / 延时生效闸门（PENDING_DUAL_REVIEW / DELAYED），未经复核绝不直接标为 ACTIVE，
//    覆盖发起人自审拦截（self_review_forbidden）与第二人原生 <dialog> 6 位数字 TOTP 门禁（校验失败严格 0 写请求）；
// 7. 举报结案强制同时关联有效已生效 enforcementAction 与原举报队列条目（缺失任一关联或跨租户错配严格 0 写请求），处置与结案回执均清晰告知商户可发起一次申诉；
// 8. 1440 桌面语义表格 + 390 移动卡片零横向溢出、全交互控件 min-h-11（>=44px）、英文界面零中文残留与全 DOM 零 36 位原始 UUID 泄漏。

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
const ENFORCEMENT_APP_DIR = join(HERE, '../src/app/enforcement')

const STAFF_INITIATOR_UUID = 'a1000000-0000-4000-8000-000000000101'
const STAFF_REVIEWER_UUID = 'a1000000-0000-4000-8000-000000000202'
const TENANT_ALPHA_UUID = 'b2000000-0000-4000-8000-000000000301'
const TENANT_BETA_UUID = 'b2000000-0000-4000-8000-000000000302'
const QUEUE_UNBOUND_UUID = 'c3000000-0000-4000-8000-000000000401'
const QUEUE_BOUND_UUID = 'c3000000-0000-4000-8000-000000000402'
const REPORT_UNBOUND_UUID = 'd4000000-0000-4000-8000-000000000501'
const REPORT_BOUND_UUID = 'd4000000-0000-4000-8000-000000000502'
const ACTION_EXISTING_BETA_UUID = 'e5000000-0000-4000-8000-000000000601'
const FIXED_NOW_MS = Date.parse('2026-12-16T08:15:30.000Z') // 2026-12-16 16:15:30 UTC+8

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const CJK_RE = /[\u4e00-\u9fff]/
const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/
const RGB_HSL_RE = /\b(?:rgba?|hsla?)\s*\(/i
const RAW_TAILWIND_PALETTE_RE =
  /\b(?:bg|text|border|ring|from|to|via|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)\b/
const FORBIDDEN_VISIBLE_CODE_RE =
  /\b(?:UI-OP-\d+[a-z]?|O03|O16(?:\.\d+)?|O21(?:\.\d+)?|O26(?:\.\d+)?|A6|I1|I2(?:-\d+)?|R3|OPS-ENFORCEMENT-ACTIONS)\b|[（(]O\d+(?:\.\d+)?[）)]|[（(]I\d+[）)]|模拟|联调原型|假数据|不展示写死假数|本地预览模拟|就绪（模拟）|本地接管演练|本地草稿演练|绝不展示虚构成功率/i

async function createSignedOpsToken(overrides?: Partial<OpsStaffSession>): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000)
  const session: OpsStaffSession = {
    staffId: STAFF_INITIATOR_UUID,
    email: 'trust.safety@platform.local',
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
        tenantId: TENANT_ALPHA_UUID,
        tenantName: 'Klang Valley Precision Tools Sdn Bhd',
        primaryDomain: 'klang-tools.example.com',
        siteStatus: 'ONLINE',
      },
      {
        tenantId: TENANT_BETA_UUID,
        tenantName: 'Johor Industrial Illumination Mfg',
        primaryDomain: 'johor-lighting.example.com',
        siteStatus: 'ONLINE',
      },
    ],
    queueItems: [
      {
        queueItemId: QUEUE_UNBOUND_UUID,
        reportId: REPORT_UNBOUND_UUID,
        source: 'EMAIL',
        category: 'TRADEMARK',
        tenantId: null,
        targetUrl: 'https://klang-tools.example.com/products/rotary-laser-kit?reporter_token=secret123',
        description: 'Suspected unauthorized trademark emblem on product spec banner; contact informant whistle.secret@gmail.com or +60-12-3456789',
        reporterName: 'Alice Secret Informant',
        reporterEmail: 'whistle.secret@gmail.com',
        status: 'NEW',
        linkedEnforcementId: null,
        receivedAt: '2026-12-16T03:20:00.000Z',
      },
      {
        queueItemId: QUEUE_BOUND_UUID,
        reportId: REPORT_BOUND_UUID,
        source: 'SITE_FOOTER',
        category: 'COUNTERFEIT',
        tenantId: TENANT_ALPHA_UUID,
        targetUrl: 'https://klang-tools.example.com/catalog/oem-bearing-series',
        description: 'Footer abuse report alleging counterfeit certificate serial marks on bearing series catalog page',
        reporterName: 'Bob Private Reporter',
        reporterEmail: 'bob.private@proton.me',
        status: 'TRIAGED',
        linkedEnforcementId: null,
        receivedAt: '2026-12-16T05:10:00.000Z',
      },
    ],
    activeActions: [
      {
        actionId: ACTION_EXISTING_BETA_UUID,
        auditRef: 'AUD-20261215-0201',
        tenantId: TENANT_BETA_UUID,
        tenantName: 'Johor Industrial Illumination Mfg',
        linkedQueueItemId: null,
        kind: 'WARNING',
        policyCode: 'COPYRIGHT',
        targetPagePath: '/media/brochure-2026',
        merchantNotice: 'Please replace third-party stock diagram on brochure page within 72 hours.',
        internalReason: 'Routine copyright image citation mismatch verified against catalog archive',
        status: 'ACTIVE',
        initiatorStaffId: STAFF_INITIATOR_UUID,
        reviewerStaffId: null,
        effectiveAt: '2026-12-15T06:00:00.000Z',
      },
    ],
    pendingReviews: [],
  }
}

describe('OPS-ENFORCEMENT-ACTIONS · 静态边界、Tokens v2、原生 <dialog> 与中英双语 100% 递归对称门禁', () => {
  it('① 独占目录文件完备、RSC 纯模型无 use client、零硬编码色值/100vw/冗余 dialog ARIA，且双语 JSON 100% 对称无内部编号泄漏', () => {
    expect(existsSync(ENFORCEMENT_APP_DIR)).toBe(true)

    const expectedFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'ops-route-session.ts',
      'enforcement-model.ts',
      'enforcement-dialog.tsx',
      'enforcement-triage-panel.tsx',
      'enforcement-closure-panel.tsx',
      'enforcement-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    const actualFiles = readdirSync(ENFORCEMENT_APP_DIR)
    for (const fileName of expectedFiles) {
      expect(actualFiles, `缺少文件 ${fileName}`).toContain(fileName)
    }

    for (const serverFile of ['ops-route-session.ts', 'enforcement-model.ts', 'page.tsx', 'loading.tsx']) {
      const src = readFileSync(join(ENFORCEMENT_APP_DIR, serverFile), 'utf8').trimStart()
      expect(src.startsWith("'use client'") || src.startsWith('"use client"'), `${serverFile} 禁止声明 use client`).toBe(false)
    }

    const dialogSrc = readFileSync(join(ENFORCEMENT_APP_DIR, 'enforcement-dialog.tsx'), 'utf8')
    expect(dialogSrc).toContain('<dialog')
    expect(dialogSrc).toContain('showModal')
    expect(dialogSrc).toContain('aria-labelledby')
    expect(dialogSrc).not.toContain('role="dialog"')
    expect(dialogSrc).not.toContain('aria-modal')

    for (const fileName of actualFiles) {
      const absPath = join(ENFORCEMENT_APP_DIR, fileName)
      const content = readFileSync(absPath, 'utf8')
      expect(content, `${fileName} 禁止硬编码 hex 色值`).not.toMatch(HEX_COLOR_RE)
      expect(content, `${fileName} 禁止硬编码 rgb()/hsl() 色值`).not.toMatch(RGB_HSL_RE)
      expect(content, `${fileName} 禁止原始 Tailwind 色板类`).not.toMatch(RAW_TAILWIND_PALETTE_RE)
      expect(content, `${fileName} 禁止使用易导致横向溢出的 100vw 或 w-screen`).not.toMatch(/\b(?:100vw|w-screen)\b/)
    }

    const zhRaw = JSON.parse(readFileSync(join(ENFORCEMENT_APP_DIR, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enRaw = JSON.parse(readFileSync(join(ENFORCEMENT_APP_DIR, 'messages.en.json'), 'utf8')) as unknown
    const flatZh = flattenMessages(zhRaw)
    const flatEn = flattenMessages(enRaw)

    expect(Object.keys(flatZh).length).toBeGreaterThan(45)
    expect(Object.keys(flatZh).sort()).toEqual(Object.keys(flatEn).sort())

    for (const [k, v] of Object.entries(flatZh)) {
      expect(v.trim(), `zh-CN 空文案: ${k}`).not.toBe('')
      expect(v, `zh-CN 泄漏内部代号: ${k}`).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)
    }
    for (const [k, v] of Object.entries(flatEn)) {
      expect(v.trim(), `en 空文案: ${k}`).not.toBe('')
      expect(v, `en 残留中文字符: ${k}`).not.toMatch(CJK_RE)
      expect(v, `en 泄漏内部代号: ${k}`).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)
    }
  })
})

describe('OPS-ENFORCEMENT-ACTIONS · 纯领域模型：举报人敏感脱敏、分拣防篡改、四级处置校验、双人复核与结案关联不变量', () => {
  it('② 举报人明文零泄露、merchantNotice >=10 字硬校验、高危处置强制进闸门（自审拦截+延时未来时刻校验）与结案双关联不变量', async () => {
    const model = await import('@/app/enforcement/enforcement-model')

    expect(model.ENFORCEMENT_ACTION_KINDS).toEqual(['WARNING', 'PAGE_TAKEDOWN', 'SITE_FREEZE', 'SERVICE_TERMINATION'])
    expect(model.ENFORCEMENT_POLICY_CODES).toEqual([
      'COUNTERFEIT',
      'PROHIBITED_GOODS',
      'EXPORT_CONTROLLED',
      'FRAUD',
      'COPYRIGHT',
      'TRADEMARK',
      'IMPERSONATION',
      'OTHER',
    ])
    expect(model.MIN_MERCHANT_NOTICE_LENGTH).toBe(10)
    expect(model.formatMalaysiaDateTime(FIXED_NOW_MS)).toBe('2026-12-16 16:15:30 UTC+8')

    // 1. 举报人敏感明文与原始 36 位 UUID 全量脱敏
    const parsed = model.parseEnforcementSnapshotPayload(buildSampleApiPayload())
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) throw new Error('expected valid snapshot')

    const serializedSnapshot = JSON.stringify(parsed.snapshot)
    expect(serializedSnapshot).not.toContain('Alice Secret Informant')
    expect(serializedSnapshot).not.toContain('whistle.secret@gmail.com')
    expect(serializedSnapshot).not.toContain('Bob Private Reporter')
    expect(serializedSnapshot).not.toContain('bob.private@proton.me')
    expect(serializedSnapshot).not.toContain('+60-12-3456789')
    expect(serializedSnapshot).not.toContain('reporter_token=secret123')
    expect(parsed.snapshot.queueItems[0]?.shortRef).toMatch(/^QUE-[A-Z0-9]{6}$/)
    expect(parsed.snapshot.tenants[0]?.shortRef).toMatch(/^TNT-[A-Z0-9]{6}$/)

    // 2. 分拣绑定目标租户：未绑定条目可绑定至 Alpha，已绑定至 Alpha 的条目禁止改绑至 Beta
    const unboundQueue = mustDefined(parsed.snapshot.queueItems[0], 'unboundQueue')
    const boundQueue = mustDefined(parsed.snapshot.queueItems[1], 'boundQueue')
    const alphaTenant = mustDefined(parsed.snapshot.tenants[0], 'alphaTenant')
    const betaTenant = mustDefined(parsed.snapshot.tenants[1], 'betaTenant')

    const immutableAttempt = model.triageReportQueueItemToTenant({
      snapshot: parsed.snapshot,
      actorRole: 'OPS_RISK',
      queueItemSafeKey: boundQueue.safeKey,
      tenantSafeKey: betaTenant.safeKey,
      nowMs: FIXED_NOW_MS,
    })
    expect(immutableAttempt).toEqual({
      ok: false,
      errorCode: 'REPORT_TENANT_IMMUTABLE',
      field: 'tenant',
    })

    const triageOk = model.triageReportQueueItemToTenant({
      snapshot: parsed.snapshot,
      actorRole: 'OPS_RISK',
      queueItemSafeKey: unboundQueue.safeKey,
      tenantSafeKey: alphaTenant.safeKey,
      nowMs: FIXED_NOW_MS,
    })
    expect(triageOk.ok).toBe(true)
    if (!triageOk.ok) throw new Error('expected triage success')
    expect(triageOk.updatedItem.boundTenantSafeKey).toBe(alphaTenant.safeKey)
    expect(triageOk.updatedItem.status).toBe('TRIAGED')

    // 3. policy_code 必选 + merchantNotice <10 个有效字符（含首尾空格填充）严格拒绝
    const missingPolicy = model.validateAndSubmitEnforcementAction({
      snapshot: triageOk.nextSnapshot,
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_RISK',
      tenantSafeKey: alphaTenant.safeKey,
      kind: 'WARNING',
      policyCode: '',
      merchantNotice: '请于 48 小时内移除未授权商标横幅并提交整改说明',
      internalReason: '核实商标权利人投诉与页面快照一致',
      nowMs: FIXED_NOW_MS,
    })
    expect(missingPolicy).toEqual({
      ok: false,
      errorCode: 'POLICY_CODE_REQUIRED',
      field: 'policyCode',
    })

    const shortNotice = model.validateAndSubmitEnforcementAction({
      snapshot: triageOk.nextSnapshot,
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_RISK',
      tenantSafeKey: alphaTenant.safeKey,
      kind: 'WARNING',
      policyCode: 'TRADEMARK',
      merchantNotice: '   不足十个有效字符   ', // trim 后仅 8 字 < 10
      internalReason: '核实商标权利人投诉与页面快照一致',
      nowMs: FIXED_NOW_MS,
    })
    expect(shortNotice).toEqual({
      ok: false,
      errorCode: 'MERCHANT_NOTICE_TOO_SHORT',
      field: 'merchantNotice',
    })

    // 4. SITE_FREEZE / SERVICE_TERMINATION 高危处置绝不直接 ACTIVE，且 DELAYED 模式拒绝 <= now 的生效时刻
    const invalidDelayed = model.validateAndSubmitEnforcementAction({
      snapshot: triageOk.nextSnapshot,
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_RISK',
      tenantSafeKey: alphaTenant.safeKey,
      linkedQueueSafeKey: unboundQueue.safeKey,
      kind: 'SERVICE_TERMINATION',
      policyCode: 'FRAUD',
      merchantNotice: '因核实存在严重欺诈收款行为，平台将终止站点服务并保留一次申诉权利。',
      internalReason: '多起核实欺诈投诉触发服务终止流程',
      reviewMode: 'DELAYED',
      scheduledEffectiveAtMs: FIXED_NOW_MS,
      nowMs: FIXED_NOW_MS,
    })
    expect(invalidDelayed).toEqual({
      ok: false,
      errorCode: 'EFFECTIVE_TIME_MUST_BE_FUTURE',
      field: 'scheduledEffectiveAt',
    })

    const freezePending = model.validateAndSubmitEnforcementAction({
      snapshot: triageOk.nextSnapshot,
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_RISK',
      tenantSafeKey: alphaTenant.safeKey,
      linkedQueueSafeKey: unboundQueue.safeKey,
      kind: 'SITE_FREEZE',
      policyCode: 'COUNTERFEIT',
      merchantNotice: '因商品目录存在仿冒认证编号，站点将进入冻结状态，整改后可提交一次申诉。',
      internalReason: '页脚举报核实仿冒证书编号，申请冻结站点',
      reviewMode: 'SECOND_PERSON',
      nowMs: FIXED_NOW_MS,
    })
    expect(freezePending.ok).toBe(true)
    if (!freezePending.ok) throw new Error('expected pending review')
    expect(freezePending.requiresReviewGate).toBe(true)
    expect(freezePending.lifecycleStatus).toBe('PENDING_DUAL_REVIEW')
    expect(freezePending.activeRecord).toBeNull()
    expect(freezePending.nextSnapshot.activeActions.length).toBe(1) // 未新增任何 ACTIVE 处置
    const pendingReviewItem = mustDefined(freezePending.pendingReview, 'pendingReviewItem')

    // 未生效的高危处置尝试用于结案 -> 严格拒绝 ENFORCEMENT_NOT_ACTIVE
    const prematureClosure = model.validateAndCloseAbuseReportCase({
      snapshot: freezePending.nextSnapshot,
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_RISK',
      queueItemSafeKey: unboundQueue.safeKey,
      enforcementActionSafeKey: pendingReviewItem.proposedEnforcementSafeKey,
      resolutionNote: '尝试在双人复核通过前提前结案',
      nowMs: FIXED_NOW_MS,
    })
    expect(prematureClosure).toEqual({
      ok: false,
      errorCode: 'ENFORCEMENT_NOT_ACTIVE',
      field: 'enforcementAction',
    })

    // 发起人自审 -> 返回 SELF_REVIEW_FORBIDDEN / self_review_forbidden
    const selfReview = model.approveHighRiskEnforcementReview({
      snapshot: freezePending.nextSnapshot,
      reviewId: pendingReviewItem.reviewId,
      reviewerStaffId: STAFF_INITIATOR_UUID,
      reviewerRole: 'OPS_SUPER_ADMIN',
      totpCode: '135790',
      expectedTotpCode: '135790',
      reviewReason: '尝试自行批准本人发起的冻结处置',
      nowMs: FIXED_NOW_MS + 30_000,
    })
    expect(selfReview).toEqual({
      ok: false,
      errorCode: 'SELF_REVIEW_FORBIDDEN',
      code: 'self_review_forbidden',
      field: 'role',
    })
  })
})

describe('OPS-ENFORCEMENT-ACTIONS · /enforcement 专页路由 2FA 鉴权、OpsShell 挂载与 loading/error 边界', () => {
  beforeEach(() => {
    redirectMock.mockClear()
    localeRef.value = 'zh-CN'
    cookieTokenRef.value = undefined
  })

  it('③ 未登录 fail-closed 跳转 /login?next=%2Fenforcement；有效 2FA 会话挂载 OpsShell + 双语标题且 SSR 零原始 UUID 泄漏', async () => {
    const pageMod = await import('@/app/enforcement/page')
    const loadingMod = await import('@/app/enforcement/loading')
    const errorMod = await import('@/app/enforcement/error')

    await expect(pageMod.default({})).rejects.toThrow('NEXT_REDIRECT:/login?next=%2Fenforcement')
    expect(redirectMock).toHaveBeenCalledWith('/login?next=%2Fenforcement')

    cookieTokenRef.value = await createSignedOpsToken()

    localeRef.value = 'zh-CN'
    const metaZh = await pageMod.generateMetadata()
    expect(typeof metaZh.title === 'string' && metaZh.title.trim().length > 0).toBe(true)
    const htmlZh = renderToStaticMarkup(await pageMod.default({}))
    expect(htmlZh).toContain('data-enforcement-triage-panel=""')
    expect(htmlZh).toContain('data-enforcement-closure-panel=""')
    expect(htmlZh).toContain('trust.safety@platform.local · OPS_RISK')
    expect(htmlZh).not.toMatch(RAW_UUID_RE)
    expect(htmlZh).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)

    localeRef.value = 'en'
    const metaEn = await pageMod.generateMetadata()
    expect(typeof metaEn.title === 'string' && metaEn.title.trim().length > 0).toBe(true)
    expect(String(metaEn.title)).not.toMatch(CJK_RE)
    expect(metaEn.title).not.toBe(metaZh.title)

    const htmlEn = renderToStaticMarkup(await pageMod.default({}))
    expect(htmlEn).toContain('data-enforcement-triage-panel=""')
    expect(htmlEn).toContain('data-enforcement-closure-panel=""')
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
        errRoot.render(h(errorMod.default, { error: new Error('upstream timeout'), reset: resetSpy }))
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

describe('OPS-ENFORCEMENT-ACTIONS · 四态守卫、举报分拣、四级处置校验、双人复核 TOTP 门禁与强制关联结案闭环', () => {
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

  it('④ 严格区分 loading 骨架态、200 empty 空态、404/501 未接入诚实态、500 按原筛选条件重试态与 REVIEWER/403 只读无权态', async () => {
    const { EnforcementWorkbench } = await import('@/app/enforcement/enforcement-workbench')

    // 1. Pending Promise -> loading 骨架屏
    let resolveInitial: ((resp: Response) => void) | undefined
    const fetchMock = vi.fn().mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveInitial = resolve
        }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await renderNode(
      h(EnforcementWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        autoFetchOnMount: true,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )
    expect(host.querySelector('[data-enforcement-state="loading"]')).not.toBeNull()
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull()

    // 返回真实 200 空数据 -> empty 态
    await act(async () => {
      resolveInitial?.(
        new Response(
          JSON.stringify({
            canWrite: true,
            tenants: [],
            queueItems: [],
            activeActions: [],
            pendingReviews: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
    })
    await flushUi()
    expect(host.querySelector('[data-enforcement-state="empty"]')).not.toBeNull()

    // 2. 404 / 501 -> not_connected 诚实未接入态（绝不伪装成 empty）
    for (const status of [404, 501]) {
      fetchMock.mockReset()
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ code: 'not_connected' }), { status }))
      await renderNode(
        h(EnforcementWorkbench, {
          key: `nc-${status}`,
          locale: 'zh-CN',
          currentStaffId: STAFF_INITIATOR_UUID,
          currentStaffRole: 'OPS_RISK',
          autoFetchOnMount: true,
          nowProvider: () => FIXED_NOW_MS,
        }),
      )
      expect(host.querySelector('[data-enforcement-state="not_connected"]')).not.toBeNull()
      expect(host.querySelector('[data-enforcement-state="empty"]')).toBeNull()
    }

    // 3. 500 错误 -> 按原筛选参数（category + keyword）重试并恢复正常
    fetchMock.mockReset()
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'upstream_failure' }), { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(buildSampleApiPayload()), { status: 200 }))

    await renderNode(
      h(EnforcementWorkbench, {
        key: 'err-retry',
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialFilters: { category: 'COUNTERFEIT', keyword: 'Klang' },
        autoFetchOnMount: true,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )
    expect(host.querySelector('[data-enforcement-state="error"]')).not.toBeNull()
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('category=COUNTERFEIT')
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('keyword=Klang')

    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-enforcement-action="retry"]')
    await act(async () => {
      retryBtn.click()
    })
    await flushUi()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('category=COUNTERFEIT')
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('keyword=Klang')
    expect(host.querySelector('[data-enforcement-triage-panel]')).not.toBeNull()

    // 4. HTTP 403 -> forbidden 无权态；以及 REVIEWER 只读角色查看快照时渲染只读横幅并隐藏所有写表单
    fetchMock.mockReset()
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ code: 'forbidden' }), { status: 403 }))
    await renderNode(
      h(EnforcementWorkbench, {
        key: 'http-403',
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        autoFetchOnMount: true,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )
    expect(host.querySelector('[data-enforcement-state="forbidden"]')).not.toBeNull()

    const model = await import('@/app/enforcement/enforcement-model')
    const parsedRo = model.parseEnforcementSnapshotPayload(buildSampleApiPayload(), { currentRole: 'REVIEWER' })
    if (!parsedRo.ok) throw new Error('expected ok')
    fetchMock.mockReset()
    await renderNode(
      h(EnforcementWorkbench, {
        key: 'reviewer-ro',
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'REVIEWER',
        initialSnapshot: parsedRo.snapshot,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )
    expect(host.querySelector('[data-readonly-guard="true"]')).not.toBeNull()
    expect(host.querySelector('form[data-report-triage-form]')).toBeNull()
    expect(host.querySelector('form[data-enforcement-action-form]')).toBeNull()
    expect(host.querySelector('form[data-enforcement-closure-form]')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('⑤ 举报分拣绑定目标租户（零泄露举报人明文）+ 四级处置硬校验：policy_code 必选、merchantNotice <10 字与原因 <4 字严格 0 写请求，WARNING/PAGE_TAKEDOWN 产出可申诉一次回执', async () => {
    const model = await import('@/app/enforcement/enforcement-model')
    const { EnforcementWorkbench } = await import('@/app/enforcement/enforcement-workbench')
    const parsed = model.parseEnforcementSnapshotPayload(buildSampleApiPayload())
    if (!parsed.ok) throw new Error('expected ok')

    const writeFetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      return new Response(JSON.stringify({ ok: true, echoed: JSON.parse(String(init?.body ?? '{}')) }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', writeFetchMock)

    await renderNode(
      h(EnforcementWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialSnapshot: parsed.snapshot,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    // 验证全页面零泄露举报人姓名、邮箱、电话与 URL 查询令牌
    const fullText = host.textContent ?? ''
    expect(fullText).not.toContain('Alice Secret Informant')
    expect(fullText).not.toContain('whistle.secret@gmail.com')
    expect(fullText).not.toContain('bob.private@proton.me')
    expect(fullText).not.toContain('+60-12-3456789')
    expect(host.innerHTML).not.toContain('reporter_token=secret123')
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // 1. 将未绑定租户的邮件举报队列条目分拣绑定至 Alpha 租户
    const triageForm = mustQuery<HTMLFormElement>(host, 'form[data-report-triage-form]')
    const triageQueueSelect = mustQuery<HTMLSelectElement>(triageForm, 'select[name="triageQueueSafeKey"]')
    const triageTenantSelect = mustQuery<HTMLSelectElement>(triageForm, 'select[name="triageTenantSafeKey"]')
    const unboundSafeKey = mustDefined(parsed.snapshot.queueItems[0], 'unboundQueue').safeKey
    const alphaSafeKey = mustDefined(parsed.snapshot.tenants[0], 'alphaTenant').safeKey

    await act(async () => {
      setControlValue(triageQueueSelect, unboundSafeKey)
      setControlValue(triageTenantSelect, alphaSafeKey)
      submitForm(triageForm)
    })
    await flushUi()

    expect(writeFetchMock).toHaveBeenCalledTimes(1)
    expect(String(writeFetchMock.mock.calls[0]?.[0])).toBe('/api/ops/enforcement/triage')
    expect(host.querySelector(`[data-queue-item="${unboundSafeKey}"][data-queue-status="TRIAGED"]`)).not.toBeNull()

    writeFetchMock.mockClear()

    // 2. 四级处置表单硬校验：未选 policyCode -> POLICY_CODE_REQUIRED 且 0 写请求
    const actionForm = mustQuery<HTMLFormElement>(host, 'form[data-enforcement-action-form]')
    const policySelect = mustQuery<HTMLSelectElement>(actionForm, 'select[name="policyCode"]')
    const noticeInput = mustQuery<HTMLTextAreaElement>(actionForm, 'textarea[name="merchantNotice"]')
    const reasonInput = mustQuery<HTMLTextAreaElement>(actionForm, 'textarea[name="internalReason"]')

    await act(async () => {
      setControlValue(policySelect, '')
      setControlValue(noticeInput, '请于 48 小时内下架涉事未授权商标展示横幅并完成核查。')
      setControlValue(reasonInput, '核实邮件举报商标权属证明无误')
      submitForm(actionForm)
    })
    expect(host.querySelector('[data-enforcement-error="POLICY_CODE_REQUIRED"]')).not.toBeNull()
    expect(policySelect.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(policySelect)
    expect(writeFetchMock).not.toHaveBeenCalled()

    // 3. 选择 policyCode，但发给商户的处置说明 <10 个有效字符（9 字）-> MERCHANT_NOTICE_TOO_SHORT 严格拦截且 0 写请求
    await act(async () => {
      setControlValue(policySelect, 'TRADEMARK')
      setControlValue(noticeInput, '九个字说明不够十个') // 9 字符 < 10
      submitForm(actionForm)
    })
    expect(host.querySelector('[data-enforcement-error="MERCHANT_NOTICE_TOO_SHORT"]')).not.toBeNull()
    expect(noticeInput.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(noticeInput)
    expect(writeFetchMock).not.toHaveBeenCalled()

    // 4. 商户说明 >=10 字，但内部审计原因 <4 字 -> REASON_TOO_SHORT 严格拦截且 0 写请求
    await act(async () => {
      setControlValue(noticeInput, '请于 48 小时内下架涉事未授权商标展示横幅并完成整改说明。')
      setControlValue(reasonInput, '违规') // 2 字 < 4
      submitForm(actionForm)
    })
    expect(host.querySelector('[data-enforcement-error="REASON_TOO_SHORT"]')).not.toBeNull()
    expect(reasonInput.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(reasonInput)
    expect(writeFetchMock).not.toHaveBeenCalled()

    // 5. 选择 PAGE_TAKEDOWN 下线页面但清空页面路径 -> TARGET_PAGE_REQUIRED 拦截且 0 写请求；填入路径后提交生效并展示单次申诉权利回执
    const takedownRadio = mustQuery<HTMLInputElement>(actionForm, 'input[name="kind"][value="PAGE_TAKEDOWN"]')
    await act(async () => {
      takedownRadio.click()
    })
    const targetPageInput = mustQuery<HTMLInputElement>(actionForm, 'input[name="targetPagePath"]')
    await act(async () => {
      setControlValue(targetPageInput, '')
      setControlValue(reasonInput, '核实邮件举报商标权属证明无误，先行下线涉事商品页')
      submitForm(actionForm)
    })
    expect(host.querySelector('[data-enforcement-error="TARGET_PAGE_REQUIRED"]')).not.toBeNull()
    expect(writeFetchMock).not.toHaveBeenCalled()

    await act(async () => {
      setControlValue(targetPageInput, '/products/rotary-laser-kit')
      submitForm(actionForm)
    })
    await flushUi()

    expect(writeFetchMock).toHaveBeenCalledTimes(1)
    expect(String(writeFetchMock.mock.calls[0]?.[0])).toBe('/api/ops/enforcement/actions')
    const receipt = mustQuery<HTMLElement>(host, '[data-enforcement-execution-receipt]')
    expect(receipt.textContent ?? '').toContain('商户可针对本次处置发起一次申诉')
    expect(receipt.textContent ?? '').toContain('2026-12-16 16:15:30 UTC+8')
    expect(receipt.textContent ?? '').toMatch(/AUD-\d{8}-\d{4}/)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('⑥ 高危处置（SITE_FREEZE / SERVICE_TERMINATION）自动进入 ReviewGate：未经复核绝不生效、发起人自审拦截、第二人原生 <dialog> 6 位 TOTP 门禁批准生效', async () => {
    const model = await import('@/app/enforcement/enforcement-model')
    const { EnforcementWorkbench } = await import('@/app/enforcement/enforcement-workbench')
    const parsed = model.parseEnforcementSnapshotPayload(buildSampleApiPayload())
    if (!parsed.ok) throw new Error('expected ok')

    const writeFetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      return new Response(JSON.stringify({ ok: true, echoed: JSON.parse(String(init?.body ?? '{}')) }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', writeFetchMock)

    let latestSnapshot = parsed.snapshot

    await renderNode(
      h(EnforcementWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialSnapshot: latestSnapshot,
        expectedTotpCode: '246810',
        nowProvider: () => FIXED_NOW_MS,
        onSnapshotUpdate: (next) => {
          latestSnapshot = next
        },
      }),
    )

    // 1. 提交高危 SITE_FREEZE 冻结站点 -> 自动进入 PENDING_DUAL_REVIEW 待双人复核队列，绝不直接发出 ACTIVE 处置写请求，站点仍保持 ONLINE
    const actionForm = mustQuery<HTMLFormElement>(host, 'form[data-enforcement-action-form]')
    const freezeRadio = mustQuery<HTMLInputElement>(actionForm, 'input[name="kind"][value="SITE_FREEZE"]')
    await act(async () => {
      freezeRadio.click()
    })

    await act(async () => {
      setControlValue(mustQuery<HTMLSelectElement>(actionForm, 'select[name="policyCode"]'), 'COUNTERFEIT')
      setControlValue(
        mustQuery<HTMLTextAreaElement>(actionForm, 'textarea[name="merchantNotice"]'),
        '因核实商品目录存在多项仿冒认证标识，平台将冻结站点访问；您可针对本次处置发起一次申诉。',
      )
      setControlValue(mustQuery<HTMLTextAreaElement>(actionForm, 'textarea[name="internalReason"]'), '核实多页仿冒认证编号，提交冻结站点高危处置进入双人复核')
      submitForm(actionForm)
    })
    await flushUi()

    expect(latestSnapshot.pendingReviews.length).toBe(1)
    expect(latestSnapshot.pendingReviews[0]?.status).toBe('PENDING_DUAL_REVIEW')
    // Alpha 租户未经第二人复核绝不直接变为 FROZEN，activeActions 亦未增加
    expect(latestSnapshot.tenants[0]?.siteStatus).toBe('ONLINE')
    expect(latestSnapshot.activeActions.length).toBe(1)
    expect(writeFetchMock).not.toHaveBeenCalled()

    // 发起人视角展示自审拦截提示，隐藏复核批准按钮
    expect(host.querySelector('[data-pending-enforcement-review]')).not.toBeNull()
    expect(host.querySelector('[data-self-review-blocked="true"]')).not.toBeNull()
    expect(host.querySelector('button[data-enforcement-review-action="open-totp-approve"]')).toBeNull()

    // 2. 同时验证 SERVICE_TERMINATION 选择 DELAYED 延时生效模式：延时 <=0 分钟拦截，合法未来分钟数进入 DELAYED（同样未直接 ACTIVE）
    const terminateRadio = mustQuery<HTMLInputElement>(actionForm, 'input[name="kind"][value="SERVICE_TERMINATION"]')
    await act(async () => {
      terminateRadio.click()
    })
    const delayedModeRadio = mustQuery<HTMLInputElement>(actionForm, 'input[name="reviewMode"][value="DELAYED"]')
    await act(async () => {
      delayedModeRadio.click()
    })
    const delayInput = mustQuery<HTMLInputElement>(actionForm, 'input[name="delayMinutes"]')
    await act(async () => {
      setControlValue(delayInput, '0')
      setControlValue(mustQuery<HTMLSelectElement>(actionForm, 'select[name="policyCode"]'), 'FRAUD')
      setControlValue(
        mustQuery<HTMLTextAreaElement>(actionForm, 'textarea[name="merchantNotice"]'),
        '因严重欺诈违规记录核实成立，平台排程终止服务；您可针对本次处置发起一次申诉。',
      )
      setControlValue(mustQuery<HTMLTextAreaElement>(actionForm, 'textarea[name="internalReason"]'), '单人值守排程延时终止高风险欺诈站点')
      submitForm(actionForm)
    })
    expect(host.querySelector('[data-enforcement-error="EFFECTIVE_TIME_MUST_BE_FUTURE"]')).not.toBeNull()
    expect(latestSnapshot.pendingReviews.length).toBe(1)

    await act(async () => {
      setControlValue(delayInput, '30')
      submitForm(actionForm)
    })
    await flushUi()
    expect(latestSnapshot.pendingReviews.length).toBe(2)
    expect(latestSnapshot.pendingReviews[1]?.status).toBe('DELAYED')
    expect(latestSnapshot.activeActions.length).toBe(1)
    expect(writeFetchMock).not.toHaveBeenCalled()

    // 3. 切换为第二位独立复核员（STAFF_REVIEWER_UUID）：打开原生 <dialog> 进行 6 位 TOTP 复核批准 SITE_FREEZE
    await renderNode(
      h(EnforcementWorkbench, {
        key: 'second-reviewer',
        locale: 'zh-CN',
        currentStaffId: STAFF_REVIEWER_UUID,
        currentStaffRole: 'OPS_SUPER_ADMIN',
        initialSnapshot: latestSnapshot,
        expectedTotpCode: '246810',
        nowProvider: () => FIXED_NOW_MS + 60_000,
        onSnapshotUpdate: (next) => {
          latestSnapshot = next
        },
      }),
    )

    const approveTriggerBtn = mustQuery<HTMLButtonElement>(host, 'button[data-enforcement-review-action="open-totp-approve"]')
    approveTriggerBtn.focus()
    await act(async () => {
      approveTriggerBtn.click()
    })
    await flushUi()

    const totpDialog = mustQuery<HTMLDialogElement>(host, 'dialog#enforcement-totp-review-dialog')
    expect(totpDialog.open).toBe(true)
    expect(totpDialog.getAttribute('role')).toBeNull()
    expect(totpDialog.getAttribute('aria-modal')).toBeNull()
    expect(totpDialog.getAttribute('aria-labelledby')).toBeTruthy()

    // Escape 取消关闭并将焦点精准归还给触发按钮，0 写请求
    await act(async () => {
      const cancelEv = new Event('cancel', { cancelable: true })
      if (totpDialog.dispatchEvent(cancelEv) && totpDialog.open) {
        totpDialog.close()
      }
    })
    await flushUi()
    expect(totpDialog.open).toBe(false)
    expect(document.activeElement).toBe(approveTriggerBtn)
    expect(writeFetchMock).not.toHaveBeenCalled()

    // 重新打开弹窗：输入错误 6 位 TOTP -> 拦截且 0 写请求
    await act(async () => {
      approveTriggerBtn.click()
    })
    await flushUi()
    const totpForm = mustQuery<HTMLFormElement>(totpDialog, 'form')
    const totpInput = mustQuery<HTMLInputElement>(totpForm, 'input[name="totpCode"]')
    const reviewReasonInput = mustQuery<HTMLTextAreaElement>(totpForm, 'textarea[name="reviewReason"]')
    expect(totpInput.getAttribute('inputmode')).toBe('numeric')
    expect(totpInput.getAttribute('autocomplete')).toBe('one-time-code')

    await act(async () => {
      setControlValue(totpInput, '999999')
      setControlValue(reviewReasonInput, '第二复核人核对仿冒证书编号证据链属实，准予冻结')
      submitForm(totpForm)
    })
    expect(totpDialog.querySelector('[data-totp-error="TOTP_MISMATCH"]')).not.toBeNull()
    expect(totpInput.getAttribute('aria-invalid')).toBe('true')
    expect(writeFetchMock).not.toHaveBeenCalled()

    // 输入正确 6 位 TOTP -> 发出复核批准写请求，SITE_FREEZE 正式变为 ACTIVE，租户变为 FROZEN，回执含单次申诉权利与脱敏审计编号
    await act(async () => {
      setControlValue(totpInput, '246810')
      submitForm(totpForm)
    })
    await flushUi()

    expect(writeFetchMock).toHaveBeenCalledTimes(1)
    expect(String(writeFetchMock.mock.calls[0]?.[0])).toBe('/api/ops/enforcement/reviews')
    expect(latestSnapshot.tenants[0]?.siteStatus).toBe('FROZEN')
    expect(latestSnapshot.activeActions.some((a) => a.kind === 'SITE_FREEZE' && a.status === 'ACTIVE')).toBe(true)

    const receipt = mustQuery<HTMLElement>(host, '[data-enforcement-execution-receipt]')
    expect(receipt.textContent ?? '').toContain('商户可针对本次处置发起一次申诉')
    expect(receipt.textContent ?? '').toContain('2026-12-16 16:16:30 UTC+8')
    expect(receipt.textContent ?? '').toMatch(/AUD-\d{8}-\d{4}/)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('⑦ 举报结案强制同时关联有效 enforcementAction 与原举报队列条目（缺失或跨租户错配严格 0 写请求），结案回执明确单次申诉权利', async () => {
    const model = await import('@/app/enforcement/enforcement-model')
    const { EnforcementWorkbench } = await import('@/app/enforcement/enforcement-workbench')
    const parsed = model.parseEnforcementSnapshotPayload(buildSampleApiPayload())
    if (!parsed.ok) throw new Error('expected ok')

    // 先为 Alpha 租户生成一条已生效的 WARNING 处置，以便同时测试跨租户错配（Beta 既有处置）与同租户合法关联结案
    const alphaTenant = mustDefined(parsed.snapshot.tenants[0], 'alphaTenant')
    const boundAlphaQueue = mustDefined(parsed.snapshot.queueItems[1], 'boundAlphaQueue')
    const existingBetaAction = mustDefined(parsed.snapshot.activeActions[0], 'existingBetaAction')

    const warningCreated = model.validateAndSubmitEnforcementAction({
      snapshot: parsed.snapshot,
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_RISK',
      tenantSafeKey: alphaTenant.safeKey,
      linkedQueueSafeKey: boundAlphaQueue.safeKey,
      kind: 'WARNING',
      policyCode: 'COUNTERFEIT',
      merchantNotice: '请立即核查并撤换轴承目录页中未经证实的第三方证书编号说明。',
      internalReason: '核实页脚举报，先下发正式合规警告',
      nowMs: FIXED_NOW_MS,
    })
    if (!warningCreated.ok || !warningCreated.activeRecord) throw new Error('expected active warning')
    const activeWarningRecord = warningCreated.activeRecord

    const writeFetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', writeFetchMock)

    await renderNode(
      h(EnforcementWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialSnapshot: warningCreated.nextSnapshot,
        nowProvider: () => FIXED_NOW_MS + 120_000,
      }),
    )

    const closureForm = mustQuery<HTMLFormElement>(host, 'form[data-enforcement-closure-form]')
    const queueSelect = mustQuery<HTMLSelectElement>(closureForm, 'select[name="closureQueueSafeKey"]')
    const actionSelect = mustQuery<HTMLSelectElement>(closureForm, 'select[name="closureEnforcementSafeKey"]')
    const noteInput = mustQuery<HTMLTextAreaElement>(closureForm, 'textarea[name="resolutionNote"]')

    // 1. 未关联原举报队列条目 -> QUEUE_ITEM_REQUIRED 拦截且 0 写请求
    await act(async () => {
      setControlValue(queueSelect, '')
      setControlValue(actionSelect, activeWarningRecord.safeKey)
      setControlValue(noteInput, '处置已送达商户站内信，核验无误予以结案')
      submitForm(closureForm)
    })
    expect(host.querySelector('[data-closure-error="QUEUE_ITEM_REQUIRED"]')).not.toBeNull()
    expect(queueSelect.getAttribute('aria-invalid')).toBe('true')
    expect(writeFetchMock).not.toHaveBeenCalled()

    // 2. 选了队列条目但未关联 enforcementAction -> ENFORCEMENT_ACTION_REQUIRED 拦截且 0 写请求
    await act(async () => {
      setControlValue(queueSelect, boundAlphaQueue.safeKey)
      setControlValue(actionSelect, '')
      submitForm(closureForm)
    })
    expect(host.querySelector('[data-closure-error="ENFORCEMENT_ACTION_REQUIRED"]')).not.toBeNull()
    expect(actionSelect.getAttribute('aria-invalid')).toBe('true')
    expect(writeFetchMock).not.toHaveBeenCalled()

    // 3. 关联了另一租户（Beta）的处置记录 -> CLOSURE_TENANT_MISMATCH 拦截且 0 写请求
    await act(async () => {
      setControlValue(actionSelect, existingBetaAction.safeKey)
      submitForm(closureForm)
    })
    expect(host.querySelector('[data-closure-error="CLOSURE_TENANT_MISMATCH"]')).not.toBeNull()
    expect(writeFetchMock).not.toHaveBeenCalled()

    // 4. 同时关联同租户有效 enforcementAction 与原举报队列条目 -> 发出 1 次结案写请求并产出含单次申诉告知的结案回执
    await act(async () => {
      setControlValue(actionSelect, activeWarningRecord.safeKey)
      submitForm(closureForm)
    })
    await flushUi()

    expect(writeFetchMock).toHaveBeenCalledTimes(1)
    expect(String(writeFetchMock.mock.calls[0]?.[0])).toBe('/api/ops/enforcement/closures')

    const closureReceipt = mustQuery<HTMLElement>(host, '[data-enforcement-closure-receipt]')
    expect(closureReceipt.textContent ?? '').toContain(boundAlphaQueue.shortRef)
    expect(closureReceipt.textContent ?? '').toContain(activeWarningRecord.shortRef)
    expect(closureReceipt.textContent ?? '').toContain('商户可针对本次处置发起一次申诉')
    expect(closureReceipt.textContent ?? '').toMatch(/CLS-\d{8}-\d{4}/)
    expect(closureReceipt.textContent ?? '').toMatch(/AUD-\d{8}-\d{4}/)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('⑧ 1440 桌面语义表格 + 390 移动卡片两档零横向溢出、全交互控件 min-h-11（>=44px）、英文 en 全链路（含回执 Eligible for a single appeal）零中文残留与零 UUID', async () => {
    const model = await import('@/app/enforcement/enforcement-model')
    const { EnforcementWorkbench } = await import('@/app/enforcement/enforcement-workbench')
    const parsed = model.parseEnforcementSnapshotPayload(buildSampleApiPayload())
    if (!parsed.ok) throw new Error('expected ok')

    const writeFetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', writeFetchMock)

    for (const viewportMode of ['desktop', 'mobile'] as const) {
      await renderNode(
        h(EnforcementWorkbench, {
          key: `en-${viewportMode}`,
          locale: 'en',
          currentStaffId: STAFF_INITIATOR_UUID,
          currentStaffRole: 'OPS_RISK',
          initialSnapshot: parsed.snapshot,
          viewportMode,
          nowProvider: () => FIXED_NOW_MS,
        }),
      )

      // 在英文模式下提交一条 WARNING 处置以同时验证英文回执文案
      const actionForm = mustQuery<HTMLFormElement>(host, 'form[data-enforcement-action-form]')
      await act(async () => {
        setControlValue(mustQuery<HTMLSelectElement>(actionForm, 'select[name="policyCode"]'), 'COUNTERFEIT')
        setControlValue(
          mustQuery<HTMLTextAreaElement>(actionForm, 'textarea[name="merchantNotice"]'),
          'Please remove unverified certification claims from your product catalog within 48 hours.',
        )
        setControlValue(
          mustQuery<HTMLTextAreaElement>(actionForm, 'textarea[name="internalReason"]'),
          'Verified footer report evidence against tenant catalog listing',
        )
        submitForm(actionForm)
      })
      await flushUi()

      expect(host.textContent ?? '').toContain('Eligible for a single appeal')
      expect(host.textContent ?? '').not.toMatch(CJK_RE)
      expect(host.textContent ?? '').not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)
      expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

      if (viewportMode === 'desktop') {
        expect(host.querySelectorAll('table caption').length).toBeGreaterThanOrEqual(2)
        expect(host.querySelectorAll('table th[scope="col"]').length).toBeGreaterThanOrEqual(8)
      } else {
        expect(host.querySelectorAll('[data-mobile-card]').length).toBeGreaterThanOrEqual(2)
      }

      const controls = Array.from(host.querySelectorAll<HTMLElement>('button, select, textarea, input:not([type="radio"]):not([type="checkbox"]), a[href]'))
      expect(controls.length).toBeGreaterThanOrEqual(10)
      for (const ctrl of controls) {
        expect(ctrl.className, `${viewportMode} 交互控件 <${ctrl.tagName.toLowerCase()}> 缺少 min-h-11`).toContain('min-h-11')
      }
    }
  })
})
