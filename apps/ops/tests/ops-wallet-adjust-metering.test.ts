// @vitest-environment happy-dom
// OPS-WALLET-ADJUST-METERING 独立验收锁测（J2-03 TDD 先行并一次性锁定 · P1）：
// 1. 独占路径边界、纯 RSC 领域模型与会话守卫零 'use client'、Tokens v2（零硬编码 hex/rgb/hsl、零原始 Tailwind 色板、零 100vw）、
//    原生 <dialog>（showModal、aria-labelledby、零冗余 role="dialog"/aria-modal、Escape 关闭与焦点回退）及 zh-CN/en 100% 递归对称；
// 2. 无损 BigInt 整数最小货币单位与配额计算（超大数零浮点误差）、36 位 UUID 全量脱敏、马来西亚时区（Asia/Kuala_Lumpur UTC+8）时间格式化；
// 3. /wallet-metering 专页路由 2FA 会话强制守卫（未登录 fail-closed 重定向 /login?next=%2Fwallet-metering）、OpsShell 挂载、generateMetadata 与 loading/error 边界；
// 4. 四态与只读权限守卫：loading 骨架屏、200 真实空态、500 错误按原筛选条件重试态、404/501 未接入诚实态、REVIEWER/OPS_READONLY/403 只读无权态；
// 5. 13a 钱包人工入账幂等拦截（同一 externalReferenceId 第二次提交立即拒绝并提示已入账记录）、原因 <4 字拦截、双人复核自审拦截与 Step-up 6 位 TOTP 门禁（校验失败严格 0 写请求）及脱敏审计回执；
// 6. 13a 冲正强制关联原流水与可冲正余额上限校验（未关联或超额严格 0 写请求）、补偿额度发放与调整免费额度上限闭环；
// 7. 13b 计量对账 >1%（>100 bps）差异告警、“登记为：有差异，暂不调账”必填核查原因留痕、转入人工调账联动、供应商报告未接入诚实态（绝不伪造 0% 差异）及第三方费用垫付与回收月表；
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
const WALLET_METERING_DIR = join(HERE, '../src/app/wallet-metering')

const STAFF_INITIATOR_UUID = 'b7000000-0000-4000-8000-000000000501'
const STAFF_REVIEWER_UUID = 'b7000000-0000-4000-8000-000000000602'
const TENANT_ALPHA_UUID = 'c8000000-0000-4000-8000-000000000701'
const TENANT_BETA_UUID = 'c8000000-0000-4000-8000-000000000702'
const LEDGER_ENTRY_UUID_1 = 'd9000000-0000-4000-8000-000000000801'
const LEDGER_ENTRY_UUID_2 = 'd9000000-0000-4000-8000-000000000802'
const RECON_ITEM_UUID_ALERT = 'ea000000-0000-4000-8000-000000000901'
const RECON_ITEM_UUID_OK = 'ea000000-0000-4000-8000-000000000902'
const FIXED_NOW_MS = Date.parse('2026-12-16T07:30:45.000Z') // 2026-12-16 15:30:45 UTC+8

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const CJK_RE = /[\u4e00-\u9fff]/
const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/
const RGB_HSL_RE = /\b(?:rgba?|hsla?)\s*\(/i
const RAW_TAILWIND_PALETTE_RE =
  /\b(?:bg|text|border|ring|from|to|via|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)\b/
const FORBIDDEN_VISIBLE_CODE_RE =
  /\b(?:UI-OP-\d+[a-z]?|O13(?:\.\d+)?|O22(?:\.\d+)?|O37(?:\.\d+)?|O38(?:\.[A-Z]+|\.\d+)?|B-005|I4-08|OPS-WALLET-ADJUST-METERING)\b|[（(]O\d+(?:\.\d+)?[）)]|[（(]I1[）)]|模拟|联调原型|假数据|不展示写死假数|本地预览模拟/i

async function createSignedOpsToken(overrides?: Partial<OpsStaffSession>): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000)
  const session: OpsStaffSession = {
    staffId: STAFF_INITIATOR_UUID,
    email: 'finance.ops@platform.local',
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

function buildSampleApiPayload(options?: { providerConnected?: boolean }) {
  const providerConnected = options?.providerConnected ?? true
  return {
    canWrite: true,
    providerConnected,
    tenants: [
      {
        tenantId: TENANT_ALPHA_UUID,
        tenantName: 'Apex Industrial Lighting Sdn Bhd',
        currency: 'USD',
        balanceMinor: '450000',
        compensationBalanceMinor: '25000',
        freeQuotaCapUnits: '120000',
      },
      {
        tenantId: TENANT_BETA_UUID,
        tenantName: 'Selangor Precision Valves Mfg',
        currency: 'MYR',
        balanceMinor: '820050',
        compensationBalanceMinor: '0',
        freeQuotaCapUnits: '80000',
      },
    ],
    ledgerEntries: [
      {
        entryId: LEDGER_ENTRY_UUID_1,
        tenantId: TENANT_ALPHA_UUID,
        tenantName: 'Apex Industrial Lighting Sdn Bhd',
        entryType: 'MANUAL_CREDIT',
        currency: 'USD',
        amountMinor: '300000',
        remainingReversibleMinor: '200000',
        externalReferenceId: 'HSBC-MY-20261215-0019',
        linkedOriginalShortRef: null,
        auditRef: 'AUD-20261215-0101',
        createdAt: '2026-12-15T04:00:00.000Z',
      },
      {
        entryId: LEDGER_ENTRY_UUID_2,
        tenantId: TENANT_ALPHA_UUID,
        tenantName: 'Apex Industrial Lighting Sdn Bhd',
        entryType: 'USAGE_DEBIT',
        currency: 'USD',
        amountMinor: '50000',
        remainingReversibleMinor: '50000',
        externalReferenceId: null,
        linkedOriginalShortRef: null,
        auditRef: 'AUD-20261215-0102',
        createdAt: '2026-12-15T09:15:00.000Z',
      },
    ],
    pendingReviews: [],
    reconciliationItems: [
      {
        id: RECON_ITEM_UUID_ALERT,
        billingDate: '2026-12-15',
        periodMonth: '2026-12',
        tenantId: TENANT_ALPHA_UUID,
        tenantName: 'Apex Industrial Lighting Sdn Bhd',
        providerCode: 'LLM_GATEWAY_PRIMARY',
        currency: 'USD',
        costDailyMinor: '103500',
        providerUsageDailyMinor: providerConnected ? '100000' : null,
        providerConnected,
      },
      {
        id: RECON_ITEM_UUID_OK,
        billingDate: '2026-12-15',
        periodMonth: '2026-12',
        tenantId: TENANT_BETA_UUID,
        tenantName: 'Selangor Precision Valves Mfg',
        providerCode: 'TRANSLATION_ENGINE',
        currency: 'MYR',
        costDailyMinor: '201200',
        providerUsageDailyMinor: providerConnected ? '200000' : null,
        providerConnected,
      },
    ],
    monthlyFeeLedger: [
      {
        periodMonth: '2026-12',
        channelCode: 'AI_MODEL_UPSTREAM',
        currency: 'USD',
        advancedMinor: '1850000',
        recoveredMinor: '1720000',
        rateLimitCalibrationStatus: 'CALIBRATED',
        lastCalibratedAt: '2026-12-16T02:00:00.000Z',
      },
      {
        periodMonth: '2026-11',
        channelCode: 'WHATSAPP_MESSAGING_RELAY',
        currency: 'USD',
        advancedMinor: '940000',
        recoveredMinor: '890000',
        rateLimitCalibrationStatus: 'RECALIBRATION_NEEDED',
        lastCalibratedAt: '2026-11-30T10:30:00.000Z',
      },
    ],
  }
}

describe('OPS-WALLET-ADJUST-METERING · 静态边界、Tokens v2、原生 <dialog> 与中英双语 100% 递归对称门禁', () => {
  it('① 独占目录文件完备、RSC 纯模型无 use client、零硬编码色值/100vw/冗余 dialog ARIA，且双语 JSON 100% 对称无内部编号泄漏', () => {
    expect(existsSync(WALLET_METERING_DIR)).toBe(true)

    const expectedFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'ops-route-session.ts',
      'wallet-metering-model.ts',
      'wallet-metering-dialog.tsx',
      'wallet-adjustment-panel.tsx',
      'metering-reconciliation-panel.tsx',
      'wallet-metering-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    const actualFiles = readdirSync(WALLET_METERING_DIR)
    for (const fileName of expectedFiles) {
      expect(actualFiles, `缺少文件 ${fileName}`).toContain(fileName)
    }

    for (const serverFile of ['ops-route-session.ts', 'wallet-metering-model.ts', 'page.tsx', 'loading.tsx']) {
      const src = readFileSync(join(WALLET_METERING_DIR, serverFile), 'utf8').trimStart()
      expect(src.startsWith("'use client'") || src.startsWith('"use client"'), `${serverFile} 禁止声明 use client`).toBe(false)
    }

    const dialogSrc = readFileSync(join(WALLET_METERING_DIR, 'wallet-metering-dialog.tsx'), 'utf8')
    expect(dialogSrc).toContain('<dialog')
    expect(dialogSrc).toContain('showModal')
    expect(dialogSrc).toContain('aria-labelledby')
    expect(dialogSrc).not.toContain('role="dialog"')
    expect(dialogSrc).not.toContain('aria-modal')

    for (const fileName of actualFiles) {
      const absPath = join(WALLET_METERING_DIR, fileName)
      const content = readFileSync(absPath, 'utf8')
      expect(content, `${fileName} 禁止硬编码 hex 色值`).not.toMatch(HEX_COLOR_RE)
      expect(content, `${fileName} 禁止硬编码 rgb()/hsl() 色值`).not.toMatch(RGB_HSL_RE)
      expect(content, `${fileName} 禁止原始 Tailwind 色板类`).not.toMatch(RAW_TAILWIND_PALETTE_RE)
      expect(content, `${fileName} 禁止使用易导致横向溢出的 100vw 或 w-screen`).not.toMatch(/\b(?:100vw|w-screen)\b/)
    }

    const zhRaw = JSON.parse(readFileSync(join(WALLET_METERING_DIR, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enRaw = JSON.parse(readFileSync(join(WALLET_METERING_DIR, 'messages.en.json'), 'utf8')) as unknown
    const flatZh = flattenMessages(zhRaw)
    const flatEn = flattenMessages(enRaw)

    expect(Object.keys(flatZh).length).toBeGreaterThan(40)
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

describe('OPS-WALLET-ADJUST-METERING · 无损 BigInt 最小货币单位、UUID 脱敏、UTC+8 时区与计量差异纯函数不变量', () => {
  it('② BigInt 金额解析格式化零浮点误差、>1%（>100 bps）差异精确交叉乘法判定、供应商未接入诚实态与月表净额汇总', async () => {
    const model = await import('@/app/wallet-metering/wallet-metering-model')

    // 1. 无损 BigInt 金额解析与格式化（覆盖 19.99 浮点陷阱与超过 Number.MAX_SAFE_INTEGER 的超大整数分）
    expect(model.parseMajorDecimalToMinorBigInt('19.99')).toEqual({ ok: true, minor: 1999n })
    expect(model.parseMajorDecimalToMinorBigInt('1250.5')).toEqual({ ok: true, minor: 125050n })
    expect(model.parseMajorDecimalToMinorBigInt('90071992547409.93')).toEqual({
      ok: true,
      minor: 9007199254740993n,
    })
    expect(model.parseMajorDecimalToMinorBigInt('')).toEqual({ ok: false, errorCode: 'AMOUNT_REQUIRED' })
    expect(model.parseMajorDecimalToMinorBigInt('0')).toEqual({ ok: false, errorCode: 'AMOUNT_MUST_BE_POSITIVE' })
    expect(model.parseMajorDecimalToMinorBigInt('0.00')).toEqual({ ok: false, errorCode: 'AMOUNT_MUST_BE_POSITIVE' })
    expect(model.parseMajorDecimalToMinorBigInt('-12.00')).toEqual({ ok: false, errorCode: 'AMOUNT_INVALID_FORMAT' })
    expect(model.parseMajorDecimalToMinorBigInt('12.345')).toEqual({ ok: false, errorCode: 'AMOUNT_INVALID_FORMAT' })
    expect(model.parseMajorDecimalToMinorBigInt('1e5')).toEqual({ ok: false, errorCode: 'AMOUNT_INVALID_FORMAT' })

    expect(model.formatMinorCurrency(1999n, 'USD')).toBe('USD 19.99')
    expect(model.formatMinorCurrency(9007199254740993n, 'USD')).toBe('USD 90,071,992,547,409.93')
    expect(model.formatMinorCurrency(-125050n, 'MYR')).toBe('-MYR 1,250.50')

    expect(model.parseNonNegativeIntegerBigInt('0')).toEqual({ ok: true, value: 0n })
    expect(model.parseNonNegativeIntegerBigInt('250000')).toEqual({ ok: true, value: 250000n })
    expect(model.parseNonNegativeIntegerBigInt('-1')).toEqual({ ok: false, errorCode: 'QUOTA_INVALID_FORMAT' })
    expect(model.formatIntegerBigInt(1250000n)).toBe('1,250,000')

    // 2. 马来西亚时区（Asia/Kuala_Lumpur UTC+8）与 36 位 UUID 确定性脱敏
    expect(model.formatMalaysiaDateTime(FIXED_NOW_MS)).toBe('2026-12-16 15:30:45 UTC+8')
    expect(model.containsRawUuid(`ref=${TENANT_ALPHA_UUID}`)).toBe(true)
    const scrubbed = model.scrubRawUuids(`tenant=${TENANT_ALPHA_UUID}`)
    expect(model.containsRawUuid(scrubbed)).toBe(false)
    expect(model.toShortEntityRef(TENANT_ALPHA_UUID, 'TNT')).toMatch(/^TNT-[A-Z0-9]{6}$/)

    // 3. 计量对账无损 BigInt 差异判定：严格 >1%（即 |delta| * 100n > baseline）才告警，1.00% 不误报，1.005% 绝不因整数截断漏报
    const exactOnePct = model.computeMeteringVariance({
      costDailyMinor: 101000n,
      providerUsageDailyMinor: 100000n,
      providerConnected: true,
    })
    expect(exactOnePct.isVarianceAlert).toBe(false)
    expect(exactOnePct.varianceBps).toBe(100n)
    expect(exactOnePct.status).toBe('MATCHED')

    const slightlyOverOnePct = model.computeMeteringVariance({
      costDailyMinor: 101005n,
      providerUsageDailyMinor: 100000n,
      providerConnected: true,
    })
    expect(slightlyOverOnePct.isVarianceAlert).toBe(true)
    expect(slightlyOverOnePct.status).toBe('VARIANCE_ALERT')

    const negativeOverOnePct = model.computeMeteringVariance({
      costDailyMinor: 97500n,
      providerUsageDailyMinor: 100000n,
      providerConnected: true,
    })
    expect(negativeOverOnePct.isVarianceAlert).toBe(true)
    expect(negativeOverOnePct.deltaMinor).toBe(-2500n)
    expect(negativeOverOnePct.varianceBps).toBe(-250n)
    expect(model.formatSignedBpsPercentage(-250n)).toBe('-2.50%')

    // 4. 无供应商凭据时诚实返回 PROVIDER_UNCONNECTED，deltaMinor 与 varianceBps 必须为 null（绝不伪造 0n / 0%）
    const unconnected = model.computeMeteringVariance({
      costDailyMinor: 103500n,
      providerUsageDailyMinor: null,
      providerConnected: false,
    })
    expect(unconnected).toEqual({
      providerConnected: false,
      deltaMinor: null,
      varianceBps: null,
      isVarianceAlert: false,
      status: 'PROVIDER_UNCONNECTED',
    })

    // 5. 第三方费用垫付与回收月表无损 BigInt 汇总
    const parsed = model.parseWalletMeteringSnapshotPayload(buildSampleApiPayload())
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) throw new Error('expected valid snapshot payload')
    const feeSummary = model.summarizeMonthlyThirdPartyFees(parsed.snapshot.monthlyFeeLedger)
    expect(feeSummary.totalAdvancedMinor).toBe(2790000n)
    expect(feeSummary.totalRecoveredMinor).toBe(2610000n)
    expect(feeSummary.totalNetPendingMinor).toBe(180000n)
  })
})

describe('OPS-WALLET-ADJUST-METERING · /wallet-metering 专页路由 2FA 鉴权、OpsShell 挂载与 loading/error 边界', () => {
  beforeEach(() => {
    redirectMock.mockClear()
    localeRef.value = 'zh-CN'
    cookieTokenRef.value = undefined
  })

  it('③ 未登录 fail-closed 跳转 /login?next=%2Fwallet-metering；有效 2FA 会话挂载 OpsShell + 双语标题且 SSR 零原始 UUID 泄漏', async () => {
    const pageMod = await import('@/app/wallet-metering/page')
    const loadingMod = await import('@/app/wallet-metering/loading')
    const errorMod = await import('@/app/wallet-metering/error')

    await expect(pageMod.default({})).rejects.toThrow('NEXT_REDIRECT:/login?next=%2Fwallet-metering')
    expect(redirectMock).toHaveBeenCalledWith('/login?next=%2Fwallet-metering')

    cookieTokenRef.value = await createSignedOpsToken()

    localeRef.value = 'zh-CN'
    const metaZh = await pageMod.generateMetadata()
    expect(typeof metaZh.title === 'string' && metaZh.title.trim().length > 0).toBe(true)
    const htmlZh = renderToStaticMarkup(await pageMod.default({}))
    expect(htmlZh).toContain('data-wallet-adjustment-panel=""')
    expect(htmlZh).toContain('data-metering-reconciliation-panel=""')
    expect(htmlZh).toContain('finance.ops@platform.local · OPS_RISK')
    expect(htmlZh).not.toMatch(RAW_UUID_RE)
    expect(htmlZh).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)

    localeRef.value = 'en'
    const metaEn = await pageMod.generateMetadata()
    expect(typeof metaEn.title === 'string' && metaEn.title.trim().length > 0).toBe(true)
    expect(String(metaEn.title)).not.toMatch(CJK_RE)
    expect(metaEn.title).not.toBe(metaZh.title)

    const htmlEn = renderToStaticMarkup(await pageMod.default({}))
    expect(htmlEn).toContain('data-wallet-adjustment-panel=""')
    expect(htmlEn).toContain('data-metering-reconciliation-panel=""')
    expect(htmlEn).not.toMatch(CJK_RE)
    expect(htmlEn).not.toMatch(RAW_UUID_RE)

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
        errRoot.render(h(errorMod.default, { error: new Error('gateway timeout'), reset: resetSpy }))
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

describe('OPS-WALLET-ADJUST-METERING · 四态守卫、只读无权态、人工调账幂等/冲正/TOTP 门禁与计量对账交互', () => {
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
    const { WalletMeteringWorkbench } = await import('@/app/wallet-metering/wallet-metering-workbench')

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
      h(WalletMeteringWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        autoFetchOnMount: true,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )
    expect(host.querySelector('[data-wallet-metering-state="loading"]')).not.toBeNull()
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull()

    // 返回真实 200 空数据 -> empty 态（不伪造 0% 或假数字）
    await act(async () => {
      resolveInitial?.(
        new Response(
          JSON.stringify({
            canWrite: true,
            providerConnected: true,
            tenants: [],
            ledgerEntries: [],
            pendingReviews: [],
            reconciliationItems: [],
            monthlyFeeLedger: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
    })
    await flushUi()
    expect(host.querySelector('[data-wallet-metering-state="empty"]')).not.toBeNull()

    // 2. 404 / 501 -> not_connected 诚实未接入态（绝不伪装成 empty）
    for (const status of [404, 501]) {
      fetchMock.mockReset()
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ code: 'not_found' }), { status }))
      await renderNode(
        h(WalletMeteringWorkbench, {
          key: `nc-${status}`,
          locale: 'zh-CN',
          currentStaffId: STAFF_INITIATOR_UUID,
          currentStaffRole: 'OPS_RISK',
          autoFetchOnMount: true,
          nowProvider: () => FIXED_NOW_MS,
        }),
      )
      expect(host.querySelector('[data-wallet-metering-state="not_connected"]')).not.toBeNull()
      expect(host.querySelector('[data-wallet-metering-state="empty"]')).toBeNull()
    }

    // 3. 500 错误 -> 按原筛选参数（periodMonth + keyword）重试并恢复正常
    fetchMock.mockReset()
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'external_unavailable' }), { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(buildSampleApiPayload()), { status: 200 }))

    await renderNode(
      h(WalletMeteringWorkbench, {
        key: 'err-retry',
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialFilters: { periodMonth: '2026-11', keyword: 'Apex' },
        autoFetchOnMount: true,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )
    expect(host.querySelector('[data-wallet-metering-state="error"]')).not.toBeNull()
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('periodMonth=2026-11')
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('keyword=Apex')

    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-wallet-metering-action="retry"]')
    await act(async () => {
      retryBtn.click()
    })
    await flushUi()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('periodMonth=2026-11')
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('keyword=Apex')
    expect(host.querySelector('[data-wallet-adjustment-panel]')).not.toBeNull()

    // 4. HTTP 403 -> forbidden 无权态；以及 REVIEWER 只读角色查看快照时渲染只读横幅并禁止写提交
    fetchMock.mockReset()
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ code: 'forbidden' }), { status: 403 }))
    await renderNode(
      h(WalletMeteringWorkbench, {
        key: 'http-403',
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        autoFetchOnMount: true,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )
    expect(host.querySelector('[data-wallet-metering-state="forbidden"]')).not.toBeNull()

    const model = await import('@/app/wallet-metering/wallet-metering-model')
    const parsedRo = model.parseWalletMeteringSnapshotPayload(buildSampleApiPayload(), { currentRole: 'REVIEWER' })
    if (!parsedRo.ok) throw new Error('expected ok')
    fetchMock.mockReset()
    await renderNode(
      h(WalletMeteringWorkbench, {
        key: 'reviewer-ro',
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'REVIEWER',
        initialSnapshot: parsedRo.snapshot,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )
    expect(host.querySelector('[data-readonly-guard="true"]')).not.toBeNull()
    expect(host.querySelector('form[data-wallet-adjustment-form]')).toBeNull()
    expect(host.querySelector('button[data-recon-action="open-ack-dialog"]')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('⑤ 13a 人工入账：原因 <4 字、自审、TOTP 错误严格 0 写请求；双人 TOTP 复核通过产出脱敏回执；重复外部流水第二次提交立即拦截', async () => {
    const model = await import('@/app/wallet-metering/wallet-metering-model')
    const { WalletMeteringWorkbench } = await import('@/app/wallet-metering/wallet-metering-workbench')
    const parsed = model.parseWalletMeteringSnapshotPayload(buildSampleApiPayload())
    if (!parsed.ok) throw new Error('expected ok')

    const writeFetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      return new Response(JSON.stringify({ ok: true, echoed: JSON.parse(String(init?.body ?? '{}')) }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', writeFetchMock)

    await renderNode(
      h(WalletMeteringWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialSnapshot: parsed.snapshot,
        expectedTotpCode: '246810',
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    const form = mustQuery<HTMLFormElement>(host, 'form[data-wallet-adjustment-form]')
    const extRefInput = mustQuery<HTMLInputElement>(form, 'input[name="externalReferenceId"]')
    const amountInput = mustQuery<HTMLInputElement>(form, 'input[name="amountMajor"]')
    const reasonInput = mustQuery<HTMLTextAreaElement>(form, 'textarea[name="reason"]')

    // 1. 已存在的外部银行流水号 HSBC-MY-20261215-0019 提交即被幂等拦截，0 写请求
    await act(async () => {
      setControlValue(extRefInput, 'HSBC-MY-20261215-0019')
      setControlValue(amountInput, '500.00')
      setControlValue(reasonInput, '核对线下银行水单申请人工入账')
      submitForm(form)
    })
    const dupAlert = mustQuery<HTMLElement>(host, '[data-wallet-error="DUPLICATE_EXTERNAL_REFERENCE"]')
    expect(dupAlert.textContent ?? '').toContain(parsed.snapshot.ledgerEntries[0]?.shortRef ?? '')
    expect(extRefInput.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(extRefInput)
    expect(writeFetchMock).not.toHaveBeenCalled()

    // 2. 新外部流水号但原因 <4 字 -> 拦截并聚焦原因输入框，0 写请求
    await act(async () => {
      setControlValue(extRefInput, 'MAYBANK-20261216-8801')
      setControlValue(amountInput, '1250.55')
      setControlValue(reasonInput, '补入账')
      submitForm(form)
    })
    expect(host.querySelector('[data-wallet-error="REASON_TOO_SHORT"]')).not.toBeNull()
    expect(reasonInput.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(reasonInput)
    expect(writeFetchMock).not.toHaveBeenCalled()

    // 3. 合法提交进入待第二人复核队列：发起人视角触发自审拦截（隐藏批准按钮并展示提示），0 写请求
    await act(async () => {
      setControlValue(reasonInput, '核对马来亚银行线下电汇水单无误，申请人工入账')
      submitForm(form)
    })
    expect(host.querySelector('[data-pending-wallet-review]')).not.toBeNull()
    expect(host.querySelector('[data-self-review-blocked="true"]')).not.toBeNull()
    expect(host.querySelector('button[data-wallet-review-action="open-totp-approve"]')).toBeNull()
    expect(writeFetchMock).not.toHaveBeenCalled()

    // 4. 切换为第二位独立复核人（STAFF_REVIEWER_UUID）：打开原生 <dialog> Step-up 6 位 TOTP 弹窗
    await renderNode(
      h(WalletMeteringWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_REVIEWER_UUID,
        currentStaffRole: 'OPS_SUPER_ADMIN',
        initialSnapshot: parsed.snapshot,
        expectedTotpCode: '246810',
        nowProvider: () => FIXED_NOW_MS + 60_000,
      }),
    )

    const approveTriggerBtn = mustQuery<HTMLButtonElement>(host, 'button[data-wallet-review-action="open-totp-approve"]')
    approveTriggerBtn.focus()
    await act(async () => {
      approveTriggerBtn.click()
    })
    await flushUi()

    const totpDialog = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-totp-stepup-dialog')
    expect(totpDialog.open).toBe(true)
    expect(totpDialog.getAttribute('role')).toBeNull()
    expect(totpDialog.getAttribute('aria-modal')).toBeNull()
    expect(totpDialog.getAttribute('aria-labelledby')).toBeTruthy()

    // Escape 关闭并归还焦点至触发按钮，0 写请求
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
    const reviewNoteInput = mustQuery<HTMLTextAreaElement>(totpForm, 'textarea[name="reviewReason"]')
    expect(totpInput.getAttribute('inputmode')).toBe('numeric')
    expect(totpInput.getAttribute('autocomplete')).toBe('one-time-code')

    await act(async () => {
      setControlValue(totpInput, '999999')
      setControlValue(reviewNoteInput, '财务复核电汇回单金额与币种一致')
      submitForm(totpForm)
    })
    expect(totpDialog.querySelector('[data-totp-error="TOTP_MISMATCH"]')).not.toBeNull()
    expect(totpInput.getAttribute('aria-invalid')).toBe('true')
    expect(writeFetchMock).not.toHaveBeenCalled()

    // 输入正确 6 位 TOTP -> 发送 1 次写请求（BigInt 精确 125055 分），更新租户余额（450000n + 125055n = 575055n -> USD 5,750.55）并渲染脱敏审计回执
    await act(async () => {
      setControlValue(totpInput, '246810')
      submitForm(totpForm)
    })
    await flushUi()

    expect(writeFetchMock).toHaveBeenCalledTimes(1)
    const sentBody = JSON.parse(String(writeFetchMock.mock.calls[0]?.[1]?.body ?? '{}')) as Record<string, unknown>
    expect(sentBody).toMatchObject({
      actionType: 'MANUAL_CREDIT',
      amountMinor: '125055',
      externalReferenceId: 'MAYBANK-20261216-8801',
    })

    const receipt = mustQuery<HTMLElement>(host, '[data-wallet-execution-receipt]')
    expect(receipt.textContent ?? '').toContain('USD 1,250.55')
    expect(receipt.textContent ?? '').toContain('USD 5,750.55')
    expect(receipt.textContent ?? '').toContain('2026-12-16 15:31:45 UTC+8')
    expect(receipt.textContent ?? '').toMatch(/AUD-\d{8}-\d{4}/)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // 5. 同一新流水号 MAYBANK-20261216-8801 第二次提交人工入账 -> 立即幂等拦截拒绝，写请求计数仍保持为 1
    const formAfter = mustQuery<HTMLFormElement>(host, 'form[data-wallet-adjustment-form]')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(formAfter, 'input[name="externalReferenceId"]'), 'MAYBANK-20261216-8801')
      setControlValue(mustQuery<HTMLInputElement>(formAfter, 'input[name="amountMajor"]'), '1250.55')
      setControlValue(mustQuery<HTMLTextAreaElement>(formAfter, 'textarea[name="reason"]'), '尝试用同一电汇单号二次重复入账')
      submitForm(formAfter)
    })
    expect(host.querySelector('[data-wallet-error="DUPLICATE_EXTERNAL_REFERENCE"]')).not.toBeNull()
    expect(writeFetchMock).toHaveBeenCalledTimes(1)
  })

  it('⑥ 13a 冲正强制关联原流水与可冲正余额上限拦截，以及补偿额度发放与免费额度上限调整闭环', async () => {
    const model = await import('@/app/wallet-metering/wallet-metering-model')
    const { WalletMeteringWorkbench } = await import('@/app/wallet-metering/wallet-metering-workbench')
    const parsed = model.parseWalletMeteringSnapshotPayload(buildSampleApiPayload())
    if (!parsed.ok) throw new Error('expected ok')

    const writeFetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', writeFetchMock)

    await renderNode(
      h(WalletMeteringWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialSnapshot: parsed.snapshot,
        expectedTotpCode: '246810',
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    const form = mustQuery<HTMLFormElement>(host, 'form[data-wallet-adjustment-form]')
    const reversalRadio = mustQuery<HTMLInputElement>(form, 'input[name="actionType"][value="REVERSAL"]')
    await act(async () => {
      reversalRadio.click()
    })

    const origSelect = mustQuery<HTMLSelectElement>(form, 'select[name="originalEntrySafeKey"]')
    const amountInput = mustQuery<HTMLInputElement>(form, 'input[name="amountMajor"]')
    const reasonInput = mustQuery<HTMLTextAreaElement>(form, 'textarea[name="reason"]')

    // 1. 未选择原流水 -> ORIGINAL_ENTRY_REQUIRED 拦截，0 写请求
    await act(async () => {
      setControlValue(origSelect, '')
      setControlValue(amountInput, '100.00')
      setControlValue(reasonInput, '银行退汇冲正先前入账记录')
      submitForm(form)
    })
    expect(host.querySelector('[data-wallet-error="ORIGINAL_ENTRY_REQUIRED"]')).not.toBeNull()
    expect(origSelect.getAttribute('aria-invalid')).toBe('true')
    expect(writeFetchMock).not.toHaveBeenCalled()

    // 2. 选择原流水（可冲正余额 USD 2,000.00 = 200000n），但输入 USD 2,500.00 超额冲正 -> REVERSAL_EXCEEDS_REMAINING 拦截，0 写请求
    const firstOrigSafeKey = parsed.snapshot.ledgerEntries[0]?.safeKey ?? ''
    await act(async () => {
      setControlValue(origSelect, firstOrigSafeKey)
      setControlValue(amountInput, '2500.00')
      submitForm(form)
    })
    expect(host.querySelector('[data-wallet-error="REVERSAL_EXCEEDS_REMAINING"]')).not.toBeNull()
    expect(amountInput.getAttribute('aria-invalid')).toBe('true')
    expect(writeFetchMock).not.toHaveBeenCalled()

    // 3. 输入合法冲正金额 USD 600.00 + 提交补偿额度发放 + 提交调整免费额度上限 -> 切换第二人 TOTP 依次批准生效
    await act(async () => {
      setControlValue(amountInput, '600.00')
      submitForm(form)
    })

    const compRadio = mustQuery<HTMLInputElement>(form, 'input[name="actionType"][value="COMPENSATION_GRANT"]')
    await act(async () => {
      compRadio.click()
    })
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(form, 'input[name="amountMajor"]'), '150.00')
      setControlValue(mustQuery<HTMLTextAreaElement>(form, 'textarea[name="reason"]'), '模型网关晚高峰闪断补偿额度发放')
      submitForm(form)
    })

    const capRadio = mustQuery<HTMLInputElement>(form, 'input[name="actionType"][value="FREE_QUOTA_CAP_ADJUST"]')
    await act(async () => {
      capRadio.click()
    })
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(form, 'input[name="quotaCapUnits"]'), '200000')
      setControlValue(mustQuery<HTMLTextAreaElement>(form, 'textarea[name="reason"]'), '年度展会季临时上调租户免费推理额度上限')
      submitForm(form)
    })

    expect(host.querySelectorAll('[data-pending-wallet-review]').length).toBe(3)
    expect(writeFetchMock).not.toHaveBeenCalled()

    // 切换第二复核人批准全部 3 笔待复核项
    await renderNode(
      h(WalletMeteringWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_REVIEWER_UUID,
        currentStaffRole: 'OPS_SUPER_ADMIN',
        initialSnapshot: parsed.snapshot,
        expectedTotpCode: '246810',
        nowProvider: () => FIXED_NOW_MS + 120_000,
      }),
    )

    for (let i = 0; i < 3; i += 1) {
      const btn = mustQuery<HTMLButtonElement>(host, 'button[data-wallet-review-action="open-totp-approve"]')
      await act(async () => {
        btn.click()
      })
      await flushUi()
      const dialog = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-totp-stepup-dialog')
      const dForm = mustQuery<HTMLFormElement>(dialog, 'form')
      await act(async () => {
        setControlValue(mustQuery<HTMLInputElement>(dForm, 'input[name="totpCode"]'), '246810')
        setControlValue(mustQuery<HTMLTextAreaElement>(dForm, 'textarea[name="reviewReason"]'), '独立核验原始单据与额度审批单无误，准予生效')
        submitForm(dForm)
      })
      await flushUi()
    }

    expect(writeFetchMock).toHaveBeenCalledTimes(3)
    // 冲正 600.00 后主余额 4500.00 - 600.00 = USD 3,900.00；补偿余额 250.00 + 150.00 = USD 400.00；免费上限 200,000
    const summaryText = host.textContent ?? ''
    expect(summaryText).toContain('USD 3,900.00')
    expect(summaryText).toContain('USD 400.00')
    expect(summaryText).toContain('200,000')
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('⑦ 13b 计量对账 >1% 差异告警、“有差异，暂不调账”留痕、转入调账、供应商报告未接入诚实态与第三方费用月表', async () => {
    const model = await import('@/app/wallet-metering/wallet-metering-model')
    const { WalletMeteringWorkbench } = await import('@/app/wallet-metering/wallet-metering-workbench')
    const parsedConnected = model.parseWalletMeteringSnapshotPayload(buildSampleApiPayload({ providerConnected: true }))
    if (!parsedConnected.ok) throw new Error('expected ok')

    const ackFetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', ackFetchMock)

    await renderNode(
      h(WalletMeteringWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialSnapshot: parsedConnected.snapshot,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    const reconPanel = mustQuery<HTMLElement>(host, '[data-metering-reconciliation-panel]')
    // 第一条差异 +3.50% (>1%) 触发告警，第二条差异 +0.60% (<=1%) 为正常匹配
    expect(reconPanel.querySelectorAll('[data-variance-alert="true"]').length).toBeGreaterThanOrEqual(1)
    expect(reconPanel.textContent ?? '').toContain('+3.50%')
    expect(reconPanel.textContent ?? '').toContain('+0.60%')

    // 1. 点击“转入人工调账”自动带入目标租户与差异金额至 13a 调账表单
    const transferBtn = mustQuery<HTMLButtonElement>(reconPanel, 'button[data-recon-action="transfer-to-adjust"]')
    await act(async () => {
      transferBtn.click()
    })
    const adjForm = mustQuery<HTMLFormElement>(host, 'form[data-wallet-adjustment-form]')
    expect(mustQuery<HTMLInputElement>(adjForm, 'input[name="amountMajor"]').value).toBe('35.00')

    // 2. 点击“登记为：有差异，暂不调账”打开原生 <dialog>：原因 <4 字拦截且 0 请求，填有效核查原因后留痕更新状态
    const ackOpenBtn = mustQuery<HTMLButtonElement>(reconPanel, 'button[data-recon-action="open-ack-dialog"]')
    await act(async () => {
      ackOpenBtn.click()
    })
    await flushUi()

    const ackDialog = mustQuery<HTMLDialogElement>(host, 'dialog#recon-ack-variance-dialog')
    expect(ackDialog.open).toBe(true)
    const ackForm = mustQuery<HTMLFormElement>(ackDialog, 'form')
    const ackNoteInput = mustQuery<HTMLTextAreaElement>(ackForm, 'textarea[name="ackNote"]')

    await act(async () => {
      setControlValue(ackNoteInput, '小差')
      submitForm(ackForm)
    })
    expect(ackDialog.querySelector('[data-ack-error="REASON_TOO_SHORT"]')).not.toBeNull()
    expect(ackNoteInput.getAttribute('aria-invalid')).toBe('true')
    expect(ackFetchMock).not.toHaveBeenCalled()

    await act(async () => {
      setControlValue(ackNoteInput, '核实为跨日 UTC 切账窗口时差导致，次日自动冲平，暂不调账')
      submitForm(ackForm)
    })
    await flushUi()

    expect(ackFetchMock).toHaveBeenCalledTimes(1)
    expect(reconPanel.querySelector('[data-recon-status="VARIANCE_ACKNOWLEDGED_NO_ADJUST"]')).not.toBeNull()
    expect(reconPanel.textContent ?? '').toContain('有差异，暂不调账')
    expect(reconPanel.textContent ?? '').toMatch(/ACK-\d{8}-\d{4}/)

    // 3. 第三方费用垫付与回收月表：核验垫付总额、已回收额、待回收净额与限速校准状态
    const monthlyFeeSection = mustQuery<HTMLElement>(reconPanel, '[data-monthly-fee-ledger]')
    expect(monthlyFeeSection.textContent ?? '').toContain('USD 18,500.00')
    expect(monthlyFeeSection.textContent ?? '').toContain('USD 17,200.00')
    expect(monthlyFeeSection.textContent ?? '').toContain('USD 1,300.00')
    expect(monthlyFeeSection.textContent ?? '').toContain('USD 27,900.00')
    expect(monthlyFeeSection.textContent ?? '').toContain('USD 1,800.00')
    expect(monthlyFeeSection.querySelector('[data-calibration-status="CALIBRATED"]')).not.toBeNull()
    expect(monthlyFeeSection.querySelector('[data-calibration-status="RECALIBRATION_NEEDED"]')).not.toBeNull()

    // 4. 供应商报告未接入诚实态：无上游凭据时明确显示“供应商报告未接入”，绝不出现伪造的 0% 或 0.00%
    const parsedDisconnected = model.parseWalletMeteringSnapshotPayload(buildSampleApiPayload({ providerConnected: false }))
    if (!parsedDisconnected.ok) throw new Error('expected ok')

    await renderNode(
      h(WalletMeteringWorkbench, {
        key: 'provider-disconnected-zh',
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialSnapshot: parsedDisconnected.snapshot,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )
    const disconnectedRecon = mustQuery<HTMLElement>(host, '[data-metering-reconciliation-panel]')
    expect(disconnectedRecon.querySelectorAll('[data-provider-status="PROVIDER_UNCONNECTED"]').length).toBeGreaterThanOrEqual(2)
    expect(disconnectedRecon.textContent ?? '').toContain('供应商报告未接入')
    const reconTableOnly = mustQuery<HTMLElement>(disconnectedRecon, '[data-recon-list-region]')
    expect(reconTableOnly.textContent ?? '').not.toMatch(/\b0(?:\.0+)?%/)
  })

  it('⑧ 1440 桌面语义表格 + 390 移动卡片两档零横向溢出、全交互控件 min-h-11（>=44px）、英文 en 全链路零中文残留与零 UUID', async () => {
    const model = await import('@/app/wallet-metering/wallet-metering-model')
    const { WalletMeteringWorkbench } = await import('@/app/wallet-metering/wallet-metering-workbench')
    const parsed = model.parseWalletMeteringSnapshotPayload(buildSampleApiPayload({ providerConnected: false }))
    if (!parsed.ok) throw new Error('expected ok')

    for (const viewportMode of ['desktop', 'mobile'] as const) {
      await renderNode(
        h(WalletMeteringWorkbench, {
          key: `en-${viewportMode}`,
          locale: 'en',
          currentStaffId: STAFF_INITIATOR_UUID,
          currentStaffRole: 'OPS_RISK',
          initialSnapshot: parsed.snapshot,
          viewportMode,
          nowProvider: () => FIXED_NOW_MS,
        }),
      )

      expect(host.textContent ?? '').toContain('Provider report not connected')
      expect(host.textContent ?? '').not.toMatch(CJK_RE)
      expect(host.textContent ?? '').not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)
      expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

      if (viewportMode === 'desktop') {
        expect(host.querySelectorAll('table caption').length).toBeGreaterThanOrEqual(3)
        expect(host.querySelectorAll('table th[scope="col"]').length).toBeGreaterThanOrEqual(12)
      } else {
        expect(host.querySelectorAll('[data-mobile-card]').length).toBeGreaterThanOrEqual(4)
      }

      const controls = Array.from(host.querySelectorAll<HTMLElement>('button, select, textarea, input:not([type="radio"]):not([type="checkbox"]), a[href]'))
      expect(controls.length).toBeGreaterThanOrEqual(10)
      for (const ctrl of controls) {
        expect(ctrl.className, `${viewportMode} 交互控件 <${ctrl.tagName.toLowerCase()}> 缺少 min-h-11`).toContain('min-h-11')
      }
    }
  })
})
