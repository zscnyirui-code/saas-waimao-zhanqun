// @vitest-environment happy-dom
// OPS-TENANT-360-READ-PG 独立验收锁测（J2-03 TDD 先行并一次性锁定 · P0）：
// 1. 独占路径边界、纯 RSC 领域模型与会话守卫零 'use client'、Tokens v2（零硬编码 hex/rgb/hsl、零原始 Tailwind 色板、零 100vw/100vh）、
//    原生 <dialog>（showModal、aria-labelledby、零冗余 role="dialog"/aria-modal、Escape 关闭与焦点回退）及 zh-CN/en 100% 递归对称无内部编号泄漏；
// 2. 总览 KPI 诚实指标栏（GET /api/ops/tenants/overview）：真实可算指标（租户总数、待处理队列数、今日失败工作流数）精确展示（含真实 0），
//    任何返回 null / undefined / 未接入指标一律诚实展示「待接入 / Not connected」，严禁伪造为 0；
// 3. 租户目录检索与零 PII 外泄红线（GET /api/ops/tenants?q=...&status=...&tier=...）：支持按商户名称、主域名、脱敏租户短码搜索与状态/信任分级筛选，
//    无损 BigInt 整数分格式化多币种钱包余额（覆盖超 Number.MAX_SAFE_INTEGER 大整数与负数冲正余额），模型层白名单裁剪确保序列化对象与 DOM 零 email/phone 外泄；
// 4. /tenant-directory 专页 2FA 会话强制守卫（未登录 fail-closed 跳转 /login?next=%2Ftenant-directory）、OpsShell 挂载（顶栏员工标签亦脱敏零邮箱/零 UUID）与 loading/error 边界；
// 5. 租户 360 五维只读巡检与必填巡检理由审计留痕：打开前强制弹出原生 <dialog>（默认预设「租户巡检」/「Routine tenant inspection」），
//    严格拦截 reason.trim().length < 4（0 请求发出、aria-invalid="true" 与焦点路由），通过后调用 GET /api/ops/tenants/:tenantId/360?reason=...，
//    记录本次审计回执号，渲染五维只读元数据卡（账户状态、钱包余额、信任等级、模型资格、最近工作流失败）并明示「查看正文或敏感资料需先申请临时只读授权」；
// 6. 完整覆盖 404 未知租户提示、403 无权限态、500/501 保留筛选条件（及巡检理由）原路重试态；
// 7. 1440 桌面语义表格 + 390 移动卡片两档零横向溢出、全交互控件 min-h-11（>=44px）、英文 en 全链路零中文残留与全 DOM 零 36 位原始 UUID 泄漏。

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
const TENANT_DIR_APP_PATH = join(HERE, '../src/app/tenant-directory')

const STAFF_AUDITOR_UUID = 'a1000000-0000-4000-8000-000000000701'
const TENANT_ALPHA_UUID = 'b2000000-0000-4000-8000-000000000801'
const TENANT_BETA_UUID = 'b2000000-0000-4000-8000-000000000802'
const TENANT_UNKNOWN_UUID = 'b2000000-0000-4000-8000-000000009999'
const AUDIT_LOG_RAW_UUID = 'c3000000-0000-4000-8000-000000000901'
const WORKFLOW_FAIL_RAW_UUID = 'd4000000-0000-4000-8000-000000000951'
const FIXED_NOW_MS = Date.parse('2026-12-17T06:30:00.000Z') // 2026-12-17 14:30:00 UTC+8

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const EMAIL_PATTERN_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/
const PHONE_LEAK_SUBSTRINGS = ['+60-12-8899776', '+65-9123-4567', '13800138000', 'owner.alpha@secret-merchant.com', 'billing.beta@private-corp.my'] as const
const CJK_RE = /[\u4e00-\u9fff]/
const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/
const RGB_HSL_RE = /\b(?:rgba?|hsla?)\s*\(/i
const RAW_TAILWIND_PALETTE_RE =
  /\b(?:bg|text|border|ring|from|to|via|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)\b/
const FORBIDDEN_VISIBLE_CODE_RE =
  /\b(?:UI-OP-\d+[a-z]?|O01|O02|O05|O15|O27|O39|I1-09|I1|R3|OPS-TENANT-360-READ-PG)\b|[（(]O\d+(?:\.\d+)?[）)]|[（(]I\d+(?:-\d+)?[）)]|模拟|联调原型|假数据|不展示写死假数|本地预览模拟|就绪（模拟）|本地接管演练|本地草稿演练|绝不展示虚构成功率/i

async function createSignedOpsToken(overrides?: Partial<OpsStaffSession>): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000)
  const session: OpsStaffSession = {
    staffId: STAFF_AUDITOR_UUID,
    email: 'ops.inspector@platform.local',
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

function buildPoisonedDirectoryApiPayload() {
  return {
    tenants: [
      {
        tenantId: TENANT_ALPHA_UUID,
        merchantName: 'Selangor Precision Hydraulics Sdn Bhd',
        primaryDomain: 'selangor-hydraulics.example.com',
        accountStatus: 'ACTIVE',
        siteStatus: 'NORMAL',
        trustTier: 'T2',
        wallets: [
          { currency: 'USD', balanceMinor: '900719925474099389' }, // 超越 Number.MAX_SAFE_INTEGER 的无损 BigInt 整数分
          { currency: 'MYR', balanceMinor: '4582050' },
        ],
        riskFlags: ['NONE'],
        updatedAt: '2026-12-17T04:15:00.000Z',
        // 以下为故意混入的敏感 PII 字段，模型层白名单必须 100% 剥离丢弃
        email: 'owner.alpha@secret-merchant.com',
        ownerEmail: 'owner.alpha@secret-merchant.com',
        phone: '+60-12-8899776',
        contactPhone: '13800138000',
        contactPerson: 'Tan Ah Kow Private Contact',
      },
      {
        tenantId: TENANT_BETA_UUID,
        merchantName: 'Penang Solar Inverters Export Co (contact billing.beta@private-corp.my / +65-9123-4567)',
        primaryDomain: 'penang-solar.example.my',
        accountStatus: 'FROZEN',
        siteStatus: 'FROZEN',
        trustTier: 'T0',
        currency: 'SGD',
        walletBalanceMinor: '-12055',
        riskFlags: ['OPEN_ABUSE_REPORT', 'WORKFLOW_FAILURE_SPIKE'],
        updatedAt: '2026-12-17T05:00:00.000Z',
        email: 'billing.beta@private-corp.my',
        phone: '+65-9123-4567',
      },
    ],
  }
}

function buildPoisonedTenant360ApiPayload() {
  return {
    tenantId: TENANT_ALPHA_UUID,
    auditReceiptRef: AUDIT_LOG_RAW_UUID,
    merchantName: 'Selangor Precision Hydraulics Sdn Bhd',
    primaryDomain: 'selangor-hydraulics.example.com',
    inspectedAt: '2026-12-17T06:30:00.000Z',
    // 故意注入的敏感字段与正文，必须被模型层白名单彻底剥离
    email: 'owner.alpha@secret-merchant.com',
    phone: '+60-12-8899776',
    latestInquiryBody: 'CONFIDENTIAL BUYER RFQ CONTENT SHOULD NEVER LEAK',
    kybDocumentDownloadUrl: 'https://secret-bucket.internal/kyb-passport.pdf?sig=secret999',
    accountStatusCard: {
      accountStatus: 'ACTIVE',
      siteStatus: 'NORMAL',
      countryCode: 'MY',
      riskFlags: ['WORKFLOW_FAILURE_SPIKE'],
      updatedAt: '2026-12-17T04:15:00.000Z',
    },
    walletBalanceCard: {
      walletConnected: true,
      creditHoldActive: false,
      wallets: [
        { currency: 'USD', balanceMinor: '900719925474099389' },
        { currency: 'MYR', balanceMinor: '4582050' },
      ],
    },
    trustTierCard: {
      trustTier: 'T2',
      verificationStatus: 'VERIFIED',
      openAbuseReports: 0,
    },
    modelEligibilityCard: {
      eligibilityStatus: 'ELIGIBLE',
      profileCode: 'B2B_MULTILINGUAL_STANDARD',
      dailyQuotaUsedUnits: '18500',
      dailyQuotaCapUnits: '100000',
    },
    recentWorkflowFailuresCard: {
      failedCount24h: 1,
      recentFailures: [
        {
          workflowRunId: WORKFLOW_FAIL_RAW_UUID,
          workflowCode: 'SITE_TRANSLATION_BATCH',
          failureCode: 'UPSTREAM_MODEL_TIMEOUT',
          failedAt: '2026-12-17T05:45:12.000Z',
          customerEmail: 'owner.alpha@secret-merchant.com',
          customerPhone: '+60-12-8899776',
        },
      ],
    },
  }
}

describe('OPS-TENANT-360-READ-PG · 静态边界、Tokens v2、原生 <dialog> 与中英双语 100% 递归对称门禁', () => {
  it('① 独占目录文件完备、RSC 纯模型与守卫无 use client、零硬编码色值/100vw/冗余 dialog ARIA，且双语 JSON 100% 递归对称零内部编号泄漏', () => {
    expect(existsSync(TENANT_DIR_APP_PATH)).toBe(true)

    const expectedFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'ops-route-session.ts',
      'tenant-directory-model.ts',
      'tenant-directory-dialog.tsx',
      'tenant-360-panel.tsx',
      'tenant-directory-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    const actualFiles = readdirSync(TENANT_DIR_APP_PATH)
    for (const fileName of expectedFiles) {
      expect(actualFiles, `缺少文件 ${fileName}`).toContain(fileName)
    }

    for (const serverFile of ['ops-route-session.ts', 'tenant-directory-model.ts', 'page.tsx', 'loading.tsx']) {
      const src = readFileSync(join(TENANT_DIR_APP_PATH, serverFile), 'utf8').trimStart()
      expect(src.startsWith("'use client'") || src.startsWith('"use client"'), `${serverFile} 禁止声明 use client`).toBe(false)
    }

    const dialogSrc = readFileSync(join(TENANT_DIR_APP_PATH, 'tenant-directory-dialog.tsx'), 'utf8')
    expect(dialogSrc).toContain('<dialog')
    expect(dialogSrc).toContain('showModal')
    expect(dialogSrc).toContain('aria-labelledby')
    expect(dialogSrc).not.toContain('role="dialog"')
    expect(dialogSrc).not.toContain('aria-modal')

    for (const fileName of actualFiles) {
      const absPath = join(TENANT_DIR_APP_PATH, fileName)
      const content = readFileSync(absPath, 'utf8')
      expect(content, `${fileName} 禁止硬编码 hex 色值`).not.toMatch(HEX_COLOR_RE)
      expect(content, `${fileName} 禁止硬编码 rgb()/hsl() 色值`).not.toMatch(RGB_HSL_RE)
      expect(content, `${fileName} 禁止原始 Tailwind 色板类`).not.toMatch(RAW_TAILWIND_PALETTE_RE)
      expect(content, `${fileName} 禁止使用易导致横向溢出的 100vw/w-screen/100vh`).not.toMatch(/\b(?:100vw|w-screen|100vh|h-screen)\b/)
    }

    const zhRaw = JSON.parse(readFileSync(join(TENANT_DIR_APP_PATH, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enRaw = JSON.parse(readFileSync(join(TENANT_DIR_APP_PATH, 'messages.en.json'), 'utf8')) as unknown
    const flatZh = flattenMessages(zhRaw)
    const flatEn = flattenMessages(enRaw)

    expect(Object.keys(flatZh).length).toBeGreaterThan(55)
    expect(Object.keys(flatZh).sort()).toEqual(Object.keys(flatEn).sort())

    for (const [k, v] of Object.entries(flatZh)) {
      expect(v.trim(), `zh-CN 空文案: ${k}`).not.toBe('')
      expect(v, `zh-CN 泄漏内部编号或调试字样: ${k}`).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)
    }
    for (const [k, v] of Object.entries(flatEn)) {
      expect(v.trim(), `en 空文案: ${k}`).not.toBe('')
      expect(v, `en 残留中文字符: ${k}`).not.toMatch(CJK_RE)
      expect(v, `en 泄漏内部编号或调试字样: ${k}`).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)
    }
  })
})

describe('OPS-TENANT-360-READ-PG · 纯领域模型：KPI 诚实未接入态、零 email/phone 白名单剥离、无损 BigInt 多币种余额与 >=4 字巡检理由校验', () => {
  it('② null/未接入 KPI 绝不伪造为 0，大整数分 BigInt 零精度损失，模型序列化结果零 email/phone/正文泄漏，且巡检理由 <4 字严格拒绝', async () => {
    const model = await import('@/app/tenant-directory/tenant-directory-model')

    expect(model.TENANT_OVERVIEW_ENDPOINT).toBe('/api/ops/tenants/overview')
    expect(model.TENANT_DIRECTORY_ENDPOINT).toBe('/api/ops/tenants')
    expect(model.MIN_INSPECTION_REASON_LENGTH).toBe(4)
    expect(model.TENANT_TRUST_TIERS).toEqual(['T0', 'T1', 'T2'])
    expect(model.TENANT_360_DIMENSIONS).toEqual(['account_status', 'wallet_balance', 'trust_tier', 'model_eligibility', 'recent_workflow_failures'])
    expect(model.formatMalaysiaDateTime(FIXED_NOW_MS)).toBe('2026-12-17 14:30:00 UTC+8')

    // 1. 总览 KPI 诚实解析：真实 0 保留为 0，null / undefined / 缺失一律保留为 null（格式化为「待接入 / Not connected」，绝不伪造为 0）
    const kpis = model.parseTenantOverviewPayload({
      totalTenants: 248,
      pendingQueueCount: 0,
      failedWorkflowsToday: null,
      // externalTelemetryRate 未传 -> null
    })
    expect(kpis.totalTenants).toBe(248)
    expect(kpis.pendingQueueCount).toBe(0)
    expect(kpis.failedWorkflowsToday).toBeNull()
    expect(kpis.externalTelemetryRate).toBeNull()

    expect(model.formatKpiMetricValue(kpis.totalTenants, '待接入')).toEqual({ display: '248', connected: true })
    expect(model.formatKpiMetricValue(kpis.pendingQueueCount, '待接入')).toEqual({ display: '0', connected: true })
    expect(model.formatKpiMetricValue(kpis.failedWorkflowsToday, '待接入')).toEqual({ display: '待接入', connected: false })
    expect(model.formatKpiMetricValue(kpis.externalTelemetryRate, 'Not connected')).toEqual({ display: 'Not connected', connected: false })

    // 2. 无损 BigInt 整数分多币种格式化（超过 Number.MAX_SAFE_INTEGER 尾数 .89 零丢失，负数冲正余额精确格式化）
    expect(model.formatWalletMinorBalance(900719925474099389n, 'USD')).toBe('USD 9,007,199,254,740,993.89')
    expect(model.formatWalletMinorBalance(4582050n, 'MYR')).toBe('MYR 45,820.50')
    expect(model.formatWalletMinorBalance(-12055n, 'SGD')).toBe('-SGD 120.55')
    expect(model.formatWalletMinorBalance(0n, 'EUR')).toBe('EUR 0.00')
    expect(model.parseMinorUnitsBigInt(null)).toBeNull()
    expect(model.parseMinorUnitsBigInt(undefined)).toBeNull()
    expect(model.parseMinorUnitsBigInt('900719925474099389')).toBe(900719925474099389n)

    // 3. URL 构造契约：GET /api/ops/tenants?q=...&status=...&tier=... 与 GET /api/ops/tenants/:tenantId/360?reason=...
    expect(model.buildTenantsDirectoryUrl({ q: 'selangor', status: 'ACTIVE', tier: 'T2' })).toBe('/api/ops/tenants?q=selangor&status=ACTIVE&tier=T2')
    expect(model.buildTenantsDirectoryUrl({ q: '   ', status: 'ALL', tier: 'ALL' })).toBe('/api/ops/tenants')
    expect(model.buildTenant360Url(TENANT_ALPHA_UUID, '  租户巡检  ')).toBe(
      `/api/ops/tenants/${encodeURIComponent(TENANT_ALPHA_UUID)}/360?reason=${encodeURIComponent('租户巡检')}`,
    )

    // 4. 目录与 360 模型白名单裁剪：彻底剥离 email / phone / contactPerson / 正文与查询串签名令牌
    const dirParsed = model.parseTenantDirectoryPayload(buildPoisonedDirectoryApiPayload())
    expect(dirParsed.ok).toBe(true)
    if (!dirParsed.ok) throw new Error('expected valid directory payload')

    const serializedDir = JSON.stringify(dirParsed.tenants, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))
    expect(serializedDir).not.toMatch(EMAIL_PATTERN_RE)
    expect(serializedDir.toLowerCase()).not.toContain('"email"')
    expect(serializedDir.toLowerCase()).not.toContain('"phone"')
    for (const secret of PHONE_LEAK_SUBSTRINGS) {
      expect(serializedDir).not.toContain(secret)
    }
    expect(serializedDir).not.toContain('Tan Ah Kow')

    const alphaItem = mustDefined(dirParsed.tenants[0], 'alphaItem')
    const betaItem = mustDefined(dirParsed.tenants[1], 'betaItem')
    expect(alphaItem.shortRef).toMatch(/^TNT-[A-Z0-9]{6}$/)
    expect(alphaItem.wallets[0]?.formatted).toBe('USD 9,007,199,254,740,993.89')
    expect(alphaItem.wallets[1]?.formatted).toBe('MYR 45,820.50')
    expect(betaItem.wallets[0]?.formatted).toBe('-SGD 120.55')

    // 支持按商户名、主域名、脱敏短码检索 + 状态/信任分级过滤
    expect(model.filterTenantDirectoryItems(dirParsed.tenants, { q: 'Hydraulics', status: 'ALL', tier: 'ALL' }).length).toBe(1)
    expect(model.filterTenantDirectoryItems(dirParsed.tenants, { q: 'penang-solar.example.my', status: 'ALL', tier: 'ALL' }).length).toBe(1)
    expect(model.filterTenantDirectoryItems(dirParsed.tenants, { q: alphaItem.shortRef, status: 'ACTIVE', tier: 'T2' }).length).toBe(1)
    expect(model.filterTenantDirectoryItems(dirParsed.tenants, { q: alphaItem.shortRef, status: 'FROZEN', tier: 'T2' }).length).toBe(0)

    const summaryParsed = model.parseTenant360Payload(buildPoisonedTenant360ApiPayload(), {
      fallbackTenant: alphaItem,
      reason: '租户巡检',
      nowMs: FIXED_NOW_MS,
    })
    expect(summaryParsed.ok).toBe(true)
    if (!summaryParsed.ok) throw new Error('expected valid 360 summary')

    const serialized360 = JSON.stringify(summaryParsed.summary, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))
    expect(serialized360).not.toMatch(EMAIL_PATTERN_RE)
    expect(serialized360).not.toMatch(RAW_UUID_RE)
    expect(serialized360).not.toContain('CONFIDENTIAL BUYER RFQ CONTENT')
    expect(serialized360).not.toContain('kyb-passport.pdf')
    for (const secret of PHONE_LEAK_SUBSTRINGS) {
      expect(serialized360).not.toContain(secret)
    }

    // 5. 巡检理由严格校验 reason.trim().length >= 4 且禁止输入原始 UUID
    expect(model.validateInspectionReason('   ')).toEqual({ ok: false, errorCode: 'REASON_TOO_SHORT' })
    expect(model.validateInspectionReason(' 巡检 ')).toEqual({ ok: false, errorCode: 'REASON_TOO_SHORT' })
    expect(model.validateInspectionReason('abc')).toEqual({ ok: false, errorCode: 'REASON_TOO_SHORT' })
    expect(model.validateInspectionReason(`核查 ${TENANT_ALPHA_UUID}`)).toEqual({ ok: false, errorCode: 'RAW_UUID_FORBIDDEN' })
    expect(model.validateInspectionReason('  租户巡检  ')).toEqual({ ok: true, trimmed: '租户巡检' })
    expect(model.validateInspectionReason('Routine tenant inspection')).toEqual({ ok: true, trimmed: 'Routine tenant inspection' })
  })
})

describe('OPS-TENANT-360-READ-PG · /tenant-directory 专页路由 2FA 鉴权、OpsShell 挂载与 loading/error 边界', () => {
  beforeEach(() => {
    redirectMock.mockClear()
    localeRef.value = 'zh-CN'
    cookieTokenRef.value = undefined
  })

  it('③ 未登录 fail-closed 跳转 /login?next=%2Ftenant-directory；有效 2FA 会话挂载 OpsShell + 双语标题且 SSR 零邮箱/零 UUID/零假数字', async () => {
    const pageMod = await import('@/app/tenant-directory/page')
    const loadingMod = await import('@/app/tenant-directory/loading')
    const errorMod = await import('@/app/tenant-directory/error')

    await expect(pageMod.default({})).rejects.toThrow('NEXT_REDIRECT:/login?next=%2Ftenant-directory')
    expect(redirectMock).toHaveBeenCalledWith('/login?next=%2Ftenant-directory')

    cookieTokenRef.value = await createSignedOpsToken()

    localeRef.value = 'zh-CN'
    const metaZh = await pageMod.generateMetadata()
    expect(typeof metaZh.title === 'string' && metaZh.title.trim().length > 0).toBe(true)
    const htmlZh = renderToStaticMarkup(await pageMod.default({}))
    expect(htmlZh).toContain('data-tenant-overview-kpis')
    expect(htmlZh).toContain('待接入')
    expect(htmlZh).not.toMatch(RAW_UUID_RE)
    expect(htmlZh).not.toMatch(EMAIL_PATTERN_RE)
    expect(htmlZh).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)

    localeRef.value = 'en'
    const metaEn = await pageMod.generateMetadata()
    expect(typeof metaEn.title === 'string' && metaEn.title.trim().length > 0).toBe(true)
    expect(String(metaEn.title)).not.toMatch(CJK_RE)
    expect(metaEn.title).not.toBe(metaZh.title)

    const htmlEn = renderToStaticMarkup(await pageMod.default({}))
    expect(htmlEn).toContain('data-tenant-overview-kpis')
    expect(htmlEn).toContain('Not connected')
    expect(htmlEn).not.toMatch(CJK_RE)
    expect(htmlEn).not.toMatch(RAW_UUID_RE)
    expect(htmlEn).not.toMatch(EMAIL_PATTERN_RE)
    expect(htmlEn).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)

    const loadingHtml = renderToStaticMarkup(h(loadingMod.default))
    expect(loadingHtml).toContain('aria-busy="true"')
    expect(loadingHtml).toContain('<progress')

    const resetSpy = vi.fn()
    const errHost = document.createElement('div')
    document.body.append(errHost)
    const errRoot = createRoot(errHost)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    try {
      await act(async () => {
        errRoot.render(h(errorMod.default, { error: new Error('upstream failure'), reset: resetSpy }))
      })
      expect(errHost.querySelector('[role="alert"]')).not.toBeNull()
      const retryBtn = mustQuery<HTMLButtonElement>(errHost, 'button')
      expect(retryBtn.className).toContain('min-h-11')
      await act(async () => {
        retryBtn.click()
      })
      expect(resetSpy).toHaveBeenCalledTimes(1)
    } finally {
      await act(async () => errRoot.unmount())
      errHost.remove()
      vi.unstubAllGlobals()
    }
  })
})

describe('OPS-TENANT-360-READ-PG · KPI 诚实指标栏、目录检索零 PII、原生 <dialog> 理由审计留痕、五维只读卡与 404/403/500·501 重试闭环', () => {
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
  }

  it('④ 总览 KPI 仅展示真实可算指标且 null 一律展示「待接入」绝不伪造为 0；目录搜索筛选命中 GET /api/ops/tenants?q=...&status=...&tier=... 且 DOM 零 email/phone 外泄', async () => {
    const { TenantDirectoryWorkbench } = await import('@/app/tenant-directory/tenant-directory-workbench')

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/ops/tenants/overview') {
        return new Response(
          JSON.stringify({
            totalTenants: 1420,
            pendingQueueCount: 9,
            failedWorkflowsToday: null, // 未接入或暂不可算 -> 必须展示「待接入」，严禁变 0
            externalTelemetryRate: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.startsWith('/api/ops/tenants')) {
        return new Response(JSON.stringify(buildPoisonedDirectoryApiPayload()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    await renderNode(
      h(TenantDirectoryWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_AUDITOR_UUID,
        currentStaffRole: 'OPS_RISK',
        autoFetchOnMount: true,
        viewportMode: 'desktop',
        nowProvider: () => FIXED_NOW_MS,
      }),
    )
    await flushUi()

    expect(fetchMock).toHaveBeenCalledWith('/api/ops/tenants/overview', expect.any(Object))
    expect(fetchMock).toHaveBeenCalledWith('/api/ops/tenants', expect.any(Object))

    const totalKpi = mustQuery<HTMLElement>(host, '[data-kpi-card="totalTenants"]')
    const queueKpi = mustQuery<HTMLElement>(host, '[data-kpi-card="pendingQueueCount"]')
    const failedWfKpi = mustQuery<HTMLElement>(host, '[data-kpi-card="failedWorkflowsToday"]')
    const extKpi = mustQuery<HTMLElement>(host, '[data-kpi-card="externalTelemetryRate"]')

    expect(mustQuery<HTMLElement>(totalKpi, '[data-kpi-value]').textContent).toBe('1,420')
    expect(totalKpi.getAttribute('data-kpi-status')).toBe('connected')
    expect(mustQuery<HTMLElement>(queueKpi, '[data-kpi-value]').textContent).toBe('9')
    expect(queueKpi.getAttribute('data-kpi-status')).toBe('connected')
    expect(mustQuery<HTMLElement>(failedWfKpi, '[data-kpi-value]').textContent).toBe('待接入')
    expect(failedWfKpi.getAttribute('data-kpi-status')).toBe('not_connected')
    expect(mustQuery<HTMLElement>(extKpi, '[data-kpi-value]').textContent).toBe('待接入')
    expect(extKpi.getAttribute('data-kpi-status')).toBe('not_connected')

    // 验证多币种无损 BigInt 余额与风险标记展示，且全 DOM 零 email/phone/原始 UUID 外泄
    expect(host.textContent ?? '').toContain('USD 9,007,199,254,740,993.89')
    expect(host.textContent ?? '').toContain('MYR 45,820.50')
    expect(host.textContent ?? '').toContain('-SGD 120.55')
    expect(host.textContent ?? '').toContain('T2')
    expect(host.textContent ?? '').toContain('T0')
    expect(host.innerHTML).not.toMatch(EMAIL_PATTERN_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
    for (const secret of PHONE_LEAK_SUBSTRINGS) {
      expect(host.innerHTML).not.toContain(secret)
    }

    // 提交搜索与筛选表单 -> 精确请求 GET /api/ops/tenants?q=selangor&status=ACTIVE&tier=T2
    const filterForm = mustQuery<HTMLFormElement>(host, 'form[data-tenant-filter-form]')
    const qInput = mustQuery<HTMLInputElement>(filterForm, 'input[name="q"]')
    const statusSelect = mustQuery<HTMLSelectElement>(filterForm, 'select[name="status"]')
    const tierSelect = mustQuery<HTMLSelectElement>(filterForm, 'select[name="tier"]')

    await act(async () => {
      setControlValue(qInput, '  selangor  ')
      setControlValue(statusSelect, 'ACTIVE')
      setControlValue(tierSelect, 'T2')
      submitForm(filterForm)
    })
    await flushUi()

    expect(fetchMock).toHaveBeenCalledWith('/api/ops/tenants?q=selangor&status=ACTIVE&tier=T2', expect.any(Object))
    expect(host.querySelectorAll('[data-tenant-row]').length).toBe(1)
  })

  it('⑤ 打开租户 360 强制经过原生 <dialog> 校验巡检理由（<4 字拦截且 0 请求发出），确认后请求 GET /api/ops/tenants/:tenantId/360?reason=... 并展示审计回执、五维只读卡与临时只读授权提示', async () => {
    const model = await import('@/app/tenant-directory/tenant-directory-model')
    const { TenantDirectoryWorkbench } = await import('@/app/tenant-directory/tenant-directory-workbench')
    const dirParsed = model.parseTenantDirectoryPayload(buildPoisonedDirectoryApiPayload())
    if (!dirParsed.ok) throw new Error('expected valid directory')
    const alphaItem = mustDefined(dirParsed.tenants[0], 'alphaItem')

    const fetch360Mock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      return new Response(
        JSON.stringify({
          ...buildPoisonedTenant360ApiPayload(),
          requestedUrlEcho: url,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })
    vi.stubGlobal('fetch', fetch360Mock)

    await renderNode(
      h(TenantDirectoryWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_AUDITOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialOverview: {
          totalTenants: 2,
          pendingQueueCount: 1,
          failedWorkflowsToday: 1,
          externalTelemetryRate: null,
        },
        initialTenants: dirParsed.tenants,
        viewportMode: 'desktop',
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    // 点击第一行租户的「巡检租户 360」按钮：仅弹出原生 <dialog>，此时必须 0 次 fetch 请求
    const inspectTriggerBtn = mustQuery<HTMLButtonElement>(host, `button[data-tenant-action="open-360-dialog"][data-tenant-safe-key="${alphaItem.safeKey}"]`)
    inspectTriggerBtn.focus()
    await act(async () => {
      inspectTriggerBtn.click()
    })
    await flushUi()

    expect(fetch360Mock).not.toHaveBeenCalled()

    const reasonDialog = mustQuery<HTMLDialogElement>(host, 'dialog#tenant-360-reason-dialog')
    expect(reasonDialog.open).toBe(true)
    expect(reasonDialog.getAttribute('role')).toBeNull()
    expect(reasonDialog.getAttribute('aria-modal')).toBeNull()
    expect(reasonDialog.getAttribute('aria-labelledby')).toBeTruthy()

    // 验证默认预设为「租户巡检」
    const reasonForm = mustQuery<HTMLFormElement>(reasonDialog, 'form[data-tenant-360-reason-form]')
    const reasonTextarea = mustQuery<HTMLTextAreaElement>(reasonForm, 'textarea[name="inspectionReason"]')
    expect(reasonTextarea.value).toBe('租户巡检')

    // Escape 取消关闭弹窗 -> 焦点精确归还给触发按钮，且依然 0 请求发出
    await act(async () => {
      const cancelEv = new Event('cancel', { cancelable: true })
      if (reasonDialog.dispatchEvent(cancelEv) && reasonDialog.open) {
        reasonDialog.close()
      }
    })
    await flushUi()
    expect(reasonDialog.open).toBe(false)
    expect(document.activeElement).toBe(inspectTriggerBtn)
    expect(fetch360Mock).not.toHaveBeenCalled()

    // 重新打开弹窗并填入不足 4 个有效字符的理由（如 "  巡检  " -> trim 后 2 字 < 4）-> 严格拦截且 0 请求发出
    await act(async () => {
      inspectTriggerBtn.click()
    })
    await flushUi()

    await act(async () => {
      setControlValue(reasonTextarea, '  巡检  ')
      submitForm(reasonForm)
    })
    expect(reasonDialog.open).toBe(true)
    expect(reasonDialog.querySelector('[data-reason-error="REASON_TOO_SHORT"]')).not.toBeNull()
    expect(reasonTextarea.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(reasonTextarea)
    expect(fetch360Mock).not.toHaveBeenCalled()

    // 修改为有效巡检理由（>= 4 字）并确认 -> 发起 GET /api/ops/tenants/:tenantId/360?reason=...
    await act(async () => {
      setControlValue(reasonTextarea, '工单关联核查租户工作流失败元数据')
      submitForm(reasonForm)
    })
    await flushUi()

    expect(fetch360Mock).toHaveBeenCalledTimes(1)
    expect(String(fetch360Mock.mock.calls[0]?.[0])).toBe(
      `/api/ops/tenants/${encodeURIComponent(TENANT_ALPHA_UUID)}/360?reason=${encodeURIComponent('工单关联核查租户工作流失败元数据')}`,
    )
    expect(reasonDialog.open).toBe(false)

    // 校验审计回执、临时只读授权提示与五维只读元数据卡
    const panel360 = mustQuery<HTMLElement>(host, 'section[data-tenant-360-panel]')
    expect(panel360.getAttribute('data-tenant-360-state')).toBe('ready')

    const auditReceipt = mustQuery<HTMLElement>(panel360, '[data-tenant-360-audit-receipt]')
    expect(auditReceipt.textContent ?? '').toMatch(/AUD-[A-Z0-9-]+/)
    expect(auditReceipt.textContent ?? '').toContain(alphaItem.shortRef)
    expect(auditReceipt.textContent ?? '').toContain('工单关联核查租户工作流失败元数据')
    expect(mustQuery<HTMLElement>(auditReceipt, '[data-audit-history-count]').textContent).toBe('1')

    const jitNotice = mustQuery<HTMLElement>(panel360, '[data-jit-readonly-notice]')
    expect(jitNotice.textContent ?? '').toContain('查看正文或敏感资料需先申请临时只读授权')

    for (const dim of ['account_status', 'wallet_balance', 'trust_tier', 'model_eligibility', 'recent_workflow_failures'] as const) {
      const card = mustQuery<HTMLElement>(panel360, `[data-tenant-360-dimension="${dim}"]`)
      expect((card.textContent ?? '').trim().length).toBeGreaterThan(10)
    }
    expect(panel360.textContent ?? '').toContain('USD 9,007,199,254,740,993.89')
    expect(panel360.textContent ?? '').toContain('B2B_MULTILINGUAL_STANDARD')
    expect(panel360.textContent ?? '').toContain('UPSTREAM_MODEL_TIMEOUT')

    // 确认 360 详情 DOM 同样零 email/phone/正文/原始 UUID 泄漏
    expect(host.innerHTML).not.toMatch(EMAIL_PATTERN_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toContain('CONFIDENTIAL BUYER RFQ CONTENT')
    for (const secret of PHONE_LEAK_SUBSTRINGS) {
      expect(host.innerHTML).not.toContain(secret)
    }
  })

  it('⑥ 完整覆盖目录与租户 360 的 404 未知租户提示、403 无权限态，以及 500/501 保留筛选条件（与巡检理由）原路重试恢复闭环', async () => {
    const { TenantDirectoryWorkbench } = await import('@/app/tenant-directory/tenant-directory-workbench')

    let directoryAttempt = 0
    let detailMode: '404' | '403' | '501' | '200' = '404'

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/ops/tenants/overview') {
        return new Response(JSON.stringify({ totalTenants: 12, pendingQueueCount: 2, failedWorkflowsToday: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.startsWith('/api/ops/tenants') && !url.includes('/360')) {
        directoryAttempt += 1
        if (directoryAttempt === 1) {
          return new Response(JSON.stringify({ error: 'service_not_implemented' }), { status: 501 })
        }
        if (directoryAttempt === 2) {
          return new Response(JSON.stringify({ error: 'internal_db_error' }), { status: 500 })
        }
        return new Response(JSON.stringify(buildPoisonedDirectoryApiPayload()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.includes('/360?reason=')) {
        if (detailMode === '404') {
          return new Response(JSON.stringify({ error: 'tenant_not_found' }), { status: 404 })
        }
        if (detailMode === '403') {
          return new Response(JSON.stringify({ error: 'forbidden_role' }), { status: 403 })
        }
        if (detailMode === '501') {
          return new Response(JSON.stringify({ error: 'upstream_360_unavailable' }), { status: 501 })
        }
        return new Response(JSON.stringify(buildPoisonedTenant360ApiPayload()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      throw new Error(`Unexpected URL: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    // 1. 挂载时带初始筛选条件：首次 501 -> 保留筛选条件 q=hydraulics, status=ACTIVE, tier=T2 并展示重试按钮
    await renderNode(
      h(TenantDirectoryWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_AUDITOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialFilters: { q: 'hydraulics', status: 'ACTIVE', tier: 'T2' },
        autoFetchOnMount: true,
        viewportMode: 'desktop',
        nowProvider: () => FIXED_NOW_MS,
      }),
    )
    await flushUi()

    expect(mustQuery<HTMLElement>(host, '[data-tenant-directory-state="error"]').getAttribute('data-http-status')).toBe('501')
    expect(mustQuery<HTMLInputElement>(host, 'input[name="q"]').value).toBe('hydraulics')
    expect(mustQuery<HTMLSelectElement>(host, 'select[name="status"]').value).toBe('ACTIVE')
    expect(mustQuery<HTMLSelectElement>(host, 'select[name="tier"]').value).toBe('T2')

    // 点击第一次重试 -> 遇到 500，依然保留原筛选条件
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-tenant-directory-action="retry"]').click()
    })
    await flushUi()
    expect(mustQuery<HTMLElement>(host, '[data-tenant-directory-state="error"]').getAttribute('data-http-status')).toBe('500')
    expect(mustQuery<HTMLInputElement>(host, 'input[name="q"]').value).toBe('hydraulics')

    // 点击第二次重试 -> 200 恢复就绪，验证三次请求 URL 全部严格携带原筛选参数
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-tenant-directory-action="retry"]').click()
    })
    await flushUi()
    expect(host.querySelector('[data-tenant-directory-state="ready"]')).not.toBeNull()
    const directoryCalls = fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.startsWith('/api/ops/tenants?'))
    expect(directoryCalls).toEqual([
      '/api/ops/tenants?q=hydraulics&status=ACTIVE&tier=T2',
      '/api/ops/tenants?q=hydraulics&status=ACTIVE&tier=T2',
      '/api/ops/tenants?q=hydraulics&status=ACTIVE&tier=T2',
    ])

    // 2. 通过直接编号巡检未知租户 -> 404 未知租户提示（且原目录筛选条件保持不变）
    detailMode = '404'
    const directForm = mustQuery<HTMLFormElement>(host, 'form[data-direct-360-lookup-form]')
    const directInput = mustQuery<HTMLInputElement>(directForm, 'input[name="directTenantId"]')
    await act(async () => {
      setControlValue(directInput, 'TNT-NO9999')
      submitForm(directForm)
    })
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog#tenant-360-reason-dialog')
    expect(dialog.open).toBe(true)
    await act(async () => {
      submitForm(mustQuery<HTMLFormElement>(dialog, 'form[data-tenant-360-reason-form]'))
    })
    await flushUi()
    expect(mustQuery<HTMLElement>(host, 'section[data-tenant-360-panel]').getAttribute('data-tenant-360-state')).toBe('not_found')
    expect(mustQuery<HTMLElement>(host, 'section[data-tenant-360-panel] [role="alert"]').textContent ?? '').toContain('TNT-NO9999')
    expect(mustQuery<HTMLInputElement>(host, 'input[name="q"]').value).toBe('hydraulics')

    // 3. 巡检遇到 403 -> 无权限态
    detailMode = '403'
    const rowInspectBtn = mustQuery<HTMLButtonElement>(host, 'button[data-tenant-action="open-360-dialog"]')
    await act(async () => {
      rowInspectBtn.click()
    })
    await flushUi()
    await act(async () => {
      submitForm(mustQuery<HTMLFormElement>(dialog, 'form[data-tenant-360-reason-form]'))
    })
    await flushUi()
    expect(mustQuery<HTMLElement>(host, 'section[data-tenant-360-panel]').getAttribute('data-tenant-360-state')).toBe('forbidden')

    // 4. 巡检遇到 501 -> 原路重试态（保留巡检理由与目录筛选条件），点击 retry 后 200 恢复五维卡展示
    detailMode = '501'
    await act(async () => {
      rowInspectBtn.click()
    })
    await flushUi()
    const reasonForm = mustQuery<HTMLFormElement>(dialog, 'form[data-tenant-360-reason-form]')
    await act(async () => {
      setControlValue(mustQuery<HTMLTextAreaElement>(reasonForm, 'textarea[name="inspectionReason"]'), '专项巡检重试恢复验证')
      submitForm(reasonForm)
    })
    await flushUi()

    const panel360 = mustQuery<HTMLElement>(host, 'section[data-tenant-360-panel]')
    expect(panel360.getAttribute('data-tenant-360-state')).toBe('error')
    expect(mustQuery<HTMLInputElement>(host, 'input[name="q"]').value).toBe('hydraulics')

    detailMode = '200'
    await act(async () => {
      mustQuery<HTMLButtonElement>(panel360, 'button[data-tenant-360-action="retry"]').click()
    })
    await flushUi()
    expect(panel360.getAttribute('data-tenant-360-state')).toBe('ready')
    expect(panel360.textContent ?? '').toContain('专项巡检重试恢复验证')

    // 5. 目录级 403 无权限态显式验证
    await renderNode(
      h(TenantDirectoryWorkbench, {
        key: 'dir-403',
        locale: 'zh-CN',
        currentStaffId: STAFF_AUDITOR_UUID,
        currentStaffRole: 'OPS_READONLY',
        viewState: 'forbidden',
      }),
    )
    expect(host.querySelector('[data-tenant-directory-state="forbidden"]')).not.toBeNull()
  })

  it('⑦ 1440 桌面语义表格 + 390 移动卡片两档零横向溢出、全交互控件 min-h-11（>=44px）、英文 en 全链路（含默认预设 Routine tenant inspection）零中文残留与零 UUID', async () => {
    const model = await import('@/app/tenant-directory/tenant-directory-model')
    const { TenantDirectoryWorkbench } = await import('@/app/tenant-directory/tenant-directory-workbench')
    const dirParsed = model.parseTenantDirectoryPayload(buildPoisonedDirectoryApiPayload())
    if (!dirParsed.ok) throw new Error('expected ok')

    const fetchMock = vi.fn().mockImplementation(
      async () =>
        new Response(JSON.stringify(buildPoisonedTenant360ApiPayload()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    )
    vi.stubGlobal('fetch', fetchMock)

    for (const viewportMode of ['desktop', 'mobile'] as const) {
      await renderNode(
        h(TenantDirectoryWorkbench, {
          key: `en-${viewportMode}`,
          locale: 'en',
          currentStaffId: STAFF_AUDITOR_UUID,
          currentStaffRole: 'OPS_RISK',
          initialOverview: {
            totalTenants: 128,
            pendingQueueCount: 4,
            failedWorkflowsToday: null,
            externalTelemetryRate: null,
          },
          initialTenants: dirParsed.tenants,
          viewportMode,
          nowProvider: () => FIXED_NOW_MS,
        }),
      )

      const openBtn = mustQuery<HTMLButtonElement>(host, 'button[data-tenant-action="open-360-dialog"]')
      await act(async () => {
        openBtn.click()
      })
      await flushUi()

      const dialog = mustQuery<HTMLDialogElement>(host, 'dialog#tenant-360-reason-dialog')
      const reasonTextarea = mustQuery<HTMLTextAreaElement>(dialog, 'textarea[name="inspectionReason"]')
      expect(reasonTextarea.value).toBe('Routine tenant inspection')

      await act(async () => {
        submitForm(mustQuery<HTMLFormElement>(dialog, 'form[data-tenant-360-reason-form]'))
      })
      await flushUi()

      expect(host.textContent ?? '').toContain('Not connected')
      expect(host.textContent ?? '').toContain('Routine tenant inspection')
      expect((host.textContent ?? '').toLowerCase()).toContain('temporary read-only authorization')
      expect(host.textContent ?? '').not.toMatch(CJK_RE)
      expect(host.textContent ?? '').not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)
      expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
      expect(host.innerHTML).not.toMatch(EMAIL_PATTERN_RE)
      expect(TENANT_UNKNOWN_UUID).toMatch(RAW_UUID_RE) // keep constant referenced while ensuring DOM has 0 raw UUIDs

      if (viewportMode === 'desktop') {
        expect(host.querySelectorAll('table caption').length).toBeGreaterThanOrEqual(1)
        expect(host.querySelectorAll('table th[scope="col"]').length).toBeGreaterThanOrEqual(7)
      } else {
        expect(host.querySelectorAll('[data-mobile-card]').length).toBeGreaterThanOrEqual(2)
      }

      const controls = Array.from(host.querySelectorAll<HTMLElement>('button, select, textarea, input:not([type="radio"]):not([type="checkbox"]), a[href]'))
      expect(controls.length).toBeGreaterThanOrEqual(8)
      for (const ctrl of controls) {
        expect(ctrl.className, `${viewportMode} 交互控件 <${ctrl.tagName.toLowerCase()}> 缺少 min-h-11`).toContain('min-h-11')
      }
    }
  })
})
