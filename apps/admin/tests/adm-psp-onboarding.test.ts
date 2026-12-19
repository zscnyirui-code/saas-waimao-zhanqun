// @vitest-environment happy-dom
// ADM-PSP-ONBOARDING（UI-DK-06 / D51 / RD45 / RD46 / RD47 / B-007 / OX01 · P1 · J2-03 测试先行与一次锁定）：
// 1. 独占路径 apps/admin/src/app/settings/payments/** 文件完整性、纯 RSC 领域模型无 'use client'、
//    Tokens v2 零硬编码色值/零非语义色板/零 100vw、原生 <dialog> 零冗余 role/aria-modal、loading/error 边界脱敏与双语字典 100% 递归对称；
// 2. 纯领域模型：只写不读密钥掩码摘要（绝不回显或透传原始明文）、HTTPS 白名单回跳 URL 格式与开放重定向拦截、
//    B-007 / RD46 / RD47 沙箱与必选 Webhook 完整性推导、RD45 三项门禁计算、OX01 6 位数字 TOTP 校验与 36 位 UUID 确定性脱敏；
// 3. 路由鉴权（requireSession）、未开通演示会话 LocalDemoNotice 守卫、AppShell 挂载及 GET 500 重试 / 403 无权态；
// 4. 渠道切换（Airwallex / Stripe / PayPal / 线下对公电汇 Wire）与只写掩码凭据配置：密钥输入框严格 type="password" + autocomplete="off"，
//    保存后清空明文输入并仅展示掩码摘要，拒绝 http:// 与开放重定向 URL，且支持后端 404/501 未接入诚实提示与本地草稿校验反馈；
// 5. 沙箱测试与 Webhook 完整性诊断：B-007 无平台沙箱凭据时允许保存草稿且沙箱测试按钮诚实显示“待平台开通”而非伪造通过；
//    RD46 回执不完整清晰列出缺失必选 Webhook 事件清单与修复指引；RD47 沙箱验证通过展示全绿回执与验证时间戳；
// 6. RD45 切换正式三项门禁（KYB T1/T2 达标、RD47 沙箱通过、收款合规条款已签署）：任一项未通过时“切换正式”严格 disabled 并以 aria-describedby 精确指向原因节点；
// 7. OX01 原生 <dialog> 6 位数字 TOTP 二次验证：三项全绿点击仅弹窗不发请求；格式错误/核验拒绝/401 时展示错误并确保失败 0 请求发往 /go-live（或服务端 401 不切正式）；通过后 POST /go-live 并渲染正式环境已启用脱敏回执；
// 8. 原生 <dialog> Escape 关闭与焦点归还、390px 移动底部弹层双形态适配、英文（en）全链路零中文残留、零 36 位原始 UUID 泄漏与 min-h-11（>=44px）触控目标。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '@/components/app-shell'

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
const PSP_ONBOARDING_DIR = resolve(HERE, '../src/app/settings/payments')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

type PspProviderCode = 'AIRWALLEX' | 'STRIPE' | 'PAYPAL' | 'OFFLINE_WIRE'
type KybTrustTier = 'T0' | 'T1' | 'T2'
type PspEnvironmentMode = 'DRAFT' | 'SANDBOX' | 'LIVE'
type SandboxDiagnosticState = 'B007_PENDING_PLATFORM' | 'UNTESTED' | 'RD46_INCOMPLETE' | 'RD47_VERIFIED'
type ReturnUrlValidationErrorCode = 'EMPTY_URL' | 'INSECURE_HTTP' | 'INVALID_PROTOCOL' | 'OPEN_REDIRECT_RISK' | 'INVALID_URL_FORMAT'
type Rd45BlockerCode = 'KYB_TIER_T0_BLOCKED' | 'SANDBOX_NOT_VERIFIED' | 'COMPLIANCE_TERMS_UNSIGNED'

interface PspSandboxInput {
  readonly tested?: boolean
  readonly verifiedWebhooks?: readonly string[]
  readonly missingWebhooks?: readonly string[]
  readonly verifiedAtIso?: string | null
}

interface PspOnboardingSnapshotInput {
  readonly id?: string
  readonly backendConnected?: boolean
  readonly b007SandboxAvailable?: boolean
  readonly provider?: PspProviderCode
  readonly environment?: PspEnvironmentMode
  readonly kybTier?: KybTrustTier
  readonly complianceTermsSigned?: boolean
  readonly publicClientId?: string
  readonly apiSecretMask?: string | null
  readonly webhookSecretMask?: string | null
  readonly returnUrl?: string
  readonly beneficiaryBankName?: string
  readonly accountHolder?: string
  readonly swiftBic?: string
  readonly currency?: string
  readonly wireAccountMask?: string | null
  readonly sandbox?: PspSandboxInput | null
  readonly liveActivatedAtIso?: string | null
}

interface PspOnboardingWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly autoFetch?: boolean
  readonly nowIso?: string
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly initialSnapshot?: PspOnboardingSnapshotInput
  readonly verifyTotpCode?: (totpCode: string) => boolean | Promise<boolean>
}

interface PspOnboardingWorkbenchModule {
  readonly PspOnboardingWorkbench: ComponentType<PspOnboardingWorkbenchProps>
}

interface PspOnboardingPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteBoundaryErrorProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface PspOnboardingModelModule {
  readonly PSP_PROVIDERS: readonly PspProviderCode[]
  readonly REQUIRED_PSP_WEBHOOK_EVENTS: readonly string[]
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: string) => string
  readonly toShortPspRef: (rawId: string, prefix?: 'PSP' | 'CONN' | 'GLV' | 'SBX' | 'SCP' | 'REF') => string
  readonly buildScopeHashKey: (tenantId: string, userId: string, locale: string) => string
  readonly maskWriteOnlySecret: (rawInput: string) => string
  readonly sanitizeStoredSecretMask: (rawFromServer: string | null | undefined) => string | null
  readonly validateWhitelistReturnUrl: (
    rawUrl: string,
  ) => { readonly ok: true; readonly normalizedUrl: string; readonly host: string } | { readonly ok: false; readonly code: ReturnUrlValidationErrorCode }
  readonly evaluateSandboxWebhookDiagnostics: (input: {
    readonly b007SandboxAvailable: boolean
    readonly tested: boolean
    readonly verifiedWebhooks?: readonly string[]
    readonly missingWebhooks?: readonly string[]
    readonly verifiedAtIso?: string | null
  }) => {
    readonly state: SandboxDiagnosticState
    readonly verifiedWebhooks: readonly string[]
    readonly missingWebhooks: readonly string[]
    readonly verifiedAtIso: string | null
  }
  readonly evaluateRd45GoLiveChecklist: (input: {
    readonly kybTier: KybTrustTier
    readonly sandboxState: SandboxDiagnosticState
    readonly complianceTermsSigned: boolean
  }) => {
    readonly kybPassed: boolean
    readonly sandboxPassed: boolean
    readonly termsPassed: boolean
    readonly blockers: readonly Rd45BlockerCode[]
    readonly allPassed: boolean
  }
  readonly validateOx01TotpCode: (
    raw: string,
  ) => { readonly ok: true; readonly code: string } | { readonly ok: false; readonly reason: 'EMPTY' | 'INVALID_FORMAT' }
}

async function loadPspModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(PSP_ONBOARDING_DIR, fileName))) as T
}

function mustQuery<E extends Element>(container: ParentNode, selector: string): E {
  const found = container.querySelector<E>(selector)
  if (!found) throw new Error(`Expected element matching selector: ${selector}`)
  return found
}

function withIntl(locale: EnabledAdminLocale, children: ReactNode) {
  return h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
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

function setCheckboxValue(el: HTMLInputElement, checked: boolean): void {
  if (el.checked !== checked) {
    el.click()
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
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

const FIXED_NOW_ISO = '2026-12-16T22:00:00.000Z'
const CONNECTION_RAW_UUID = '4f9a82c1-7b3d-4e51-9a20-112233445566'

const SANDBOX_READY_SNAPSHOT: PspOnboardingSnapshotInput = {
  id: CONNECTION_RAW_UUID,
  backendConnected: true,
  b007SandboxAvailable: true,
  provider: 'AIRWALLEX',
  environment: 'SANDBOX',
  kybTier: 'T1',
  complianceTermsSigned: false,
  publicClientId: 'awx_client_nordic_01 (ref 8e11d220-3a44-4b55-8c66-77889900aabb)',
  apiSecretMask: '•••• •••• •••• 7F9A',
  webhookSecretMask: '•••• •••• •••• 4C2E',
  returnUrl: 'https://pay.brightexport.example/checkout/return',
  sandbox: {
    tested: false,
    verifiedWebhooks: [],
  },
}

describe('ADM-PSP-ONBOARDING · 收款渠道只写掩码凭据、沙箱 Webhook 诊断、RD45 三项门禁与 OX01 切正式工作台（UI-DK-06）', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: '11111111-2222-4333-8444-555555555555',
      userId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    })
    isUnprovisionedLocalDemoSessionMock.mockReset().mockResolvedValue(false)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ''
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountWorkbench(props: PspOnboardingWorkbenchProps): Promise<void> {
    activeLocale = props.locale
    const { PspOnboardingWorkbench } = await loadPspModule<PspOnboardingWorkbenchModule>('psp-onboarding-workbench.tsx')
    await act(async () => {
      root.render(withIntl(props.locale, h(PspOnboardingWorkbench, props)))
    })
    await flushUi()
  }

  async function mountPaymentsSettingsPage(locale: EnabledAdminLocale): Promise<HTMLElement> {
    activeLocale = locale
    requireSessionMock.mockClear()
    const pageMod = await loadPspModule<PspOnboardingPageModule>('page.tsx')
    const pageEl = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(pageEl.type).toBe(AppShell)
    expect(pageEl.props.current).toBe('/settings/payments')
    const shell = await AppShell(pageEl.props)
    await act(async () => {
      root.render(withIntl(locale, shell))
    })
    await flushUi()
    return mustQuery<HTMLElement>(host, 'main#main')
  }

  it('① 独占路径文件完整性、纯 RSC 模型无 use client、Tokens v2 零硬编码色值/零 100vw、原生 dialog 无冗余 ARIA、双语递归对称与 loading/error 边界', async () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'psp-onboarding-model.ts',
      'psp-onboarding-overlay.tsx',
      'psp-onboarding-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(PSP_ONBOARDING_DIR, file)), `缺少必需文件 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(PSP_ONBOARDING_DIR, 'psp-onboarding-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const errorSrc = readFileSync(join(PSP_ONBOARDING_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc.startsWith("'use client'") || errorSrc.startsWith('"use client"')).toBe(true)

    const overlaySrc = readFileSync(join(PSP_ONBOARDING_DIR, 'psp-onboarding-overlay.tsx'), 'utf8')
    expect(overlaySrc).toContain('<dialog')
    expect(overlaySrc).toContain('showModal')
    expect(overlaySrc).not.toMatch(/role\s*=\s*['"]dialog['"]/)
    expect(overlaySrc).not.toMatch(/aria-modal\s*=/)

    const allSourceFiles = readdirSync(PSP_ONBOARDING_DIR).filter((f) => /\.(ts|tsx|json)$/.test(f))
    const rawTailwindPaletteRe =
      /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|black|white)(?:-\d{2,3})?(?:\/\d{1,3})?\b/

    for (const file of allSourceFiles) {
      const content = readFileSync(join(PSP_ONBOARDING_DIR, file), 'utf8')
      expect(content, `${file} 严禁硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${file} 严禁硬编码 rgb/hsl 函数`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(content, `${file} 严禁使用 100vw 引发滚动条横向溢出`).not.toMatch(/\b100vw\b/)
      if (file.endsWith('.ts') || file.endsWith('.tsx')) {
        expect(content, `${file} 严禁使用非语义 Tailwind 色板类名`).not.toMatch(rawTailwindPaletteRe)
      }
    }

    const zhRaw = JSON.parse(readFileSync(join(PSP_ONBOARDING_DIR, 'messages.zh-CN.json'), 'utf8')) as Record<string, unknown>
    const enRaw = JSON.parse(readFileSync(join(PSP_ONBOARDING_DIR, 'messages.en.json'), 'utf8')) as Record<string, unknown>
    const zhFlat = flattenStrings(zhRaw)
    const enFlat = flattenStrings(enRaw)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim().length, `en 空字符串: ${key}`).toBeGreaterThan(0)
      expect(val, `en 残留中文字符: ${key}`).not.toMatch(/[\u4e00-\u9fff]/)
    }
    for (const [key, val] of Object.entries({ ...zhFlat, ...enFlat })) {
      expect(val, `禁止泄露内部画板编号或调试口吻: ${key}`).not.toMatch(
        /\b(?:UI-DK-06|D51|RD45|RD46|RD47|B-007|OX01|R3)\b|不展示写死假数|本地预览模拟|就绪（模拟）|本地草稿演练|绝不展示虚构成功率/,
      )
    }

    // 验证 loading.tsx 与 error.tsx 脱敏边界
    const loadingMod = await loadPspModule<{ default: ComponentType }>('loading.tsx')
    await act(async () => {
      root.render(withIntl('zh-CN', h(loadingMod.default)))
    })
    await flushUi()
    expect(mustQuery(host, '[data-route-state="loading"]').getAttribute('aria-busy')).toBe('true')

    const errorMod = await loadPspModule<{ default: ComponentType<RouteBoundaryErrorProps> }>('error.tsx')
    const retrySpy = vi.fn()
    const sensitiveErr = Object.assign(new Error('PG_FATAL raw_psp_test_secret=psp_test_secret_leak_99 tenant=4f9a82c1-7b3d-4e51-9a20-112233445566'), {
      digest: 'PSP_ERR_502',
    })
    await act(async () => {
      root.render(withIntl('zh-CN', h(errorMod.default, { error: sensitiveErr, reset: retrySpy })))
    })
    await flushUi()
    expect(host.textContent ?? '').not.toContain('PG_FATAL')
    expect(host.textContent ?? '').not.toContain('psp_test_secret_leak_99')
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    mustQuery<HTMLButtonElement>(host, '[data-route-action="retry"]').click()
    expect(retrySpy).toHaveBeenCalledTimes(1)
  })

  it('② 纯领域模型：只写不读密钥掩码、白名单 HTTPS URL 与开放重定向校验、RD46/RD47/B-007 诊断、RD45 门禁、OX01 TOTP 与 UUID 脱敏', async () => {
    const model = await loadPspModule<PspOnboardingModelModule>('psp-onboarding-model.ts')

    // 1) 渠道覆盖与必选 Webhook 清单
    expect(model.PSP_PROVIDERS).toEqual(['AIRWALLEX', 'STRIPE', 'PAYPAL', 'OFFLINE_WIRE'])
    expect(model.REQUIRED_PSP_WEBHOOK_EVENTS).toContain('payment_intent.succeeded')
    expect(model.REQUIRED_PSP_WEBHOOK_EVENTS).toContain('charge.refunded')
    expect(model.REQUIRED_PSP_WEBHOOK_EVENTS).toContain('charge.dispute.created')

    // 2) 只写不读掩码：绝不保留原始密钥明文，即便后端误传未打码长串也强制掩码化
    const rawSecret = 'test_psp_secret_credential_9X2Q'
    const masked = model.maskWriteOnlySecret(rawSecret)
    expect(masked).toContain('••••')
    expect(masked).toContain('9X2Q')
    expect(masked).not.toContain('test_psp_secret')
    expect(model.sanitizeStoredSecretMask(rawSecret)).toBe(masked)

    // 3) 白名单回跳链接：仅放行合法 HTTPS 域名/路径，拒绝 http://、非安全协议、localhost/IP 与开放重定向参数
    const validHttps = model.validateWhitelistReturnUrl('https://pay.merchant-brand.com/checkout/complete?order_ref=1024')
    expect(validHttps.ok).toBe(true)
    if (validHttps.ok) {
      expect(validHttps.host).toBe('pay.merchant-brand.com')
    }
    expect(model.validateWhitelistReturnUrl('')).toEqual({ ok: false, code: 'EMPTY_URL' })
    expect(model.validateWhitelistReturnUrl('http://pay.merchant-brand.com/return')).toEqual({ ok: false, code: 'INSECURE_HTTP' })
    expect(model.validateWhitelistReturnUrl('javascript:alert(1)')).toEqual({ ok: false, code: 'INVALID_PROTOCOL' })
    expect(model.validateWhitelistReturnUrl('//evil-redirect.example/steal')).toEqual({ ok: false, code: 'OPEN_REDIRECT_RISK' })
    expect(model.validateWhitelistReturnUrl('https://pay.merchant-brand.com/cb?redirect=https://evil.example')).toEqual({
      ok: false,
      code: 'OPEN_REDIRECT_RISK',
    })
    expect(model.validateWhitelistReturnUrl('https://user:token@pay.merchant-brand.com/cb')).toEqual({
      ok: false,
      code: 'OPEN_REDIRECT_RISK',
    })
    expect(model.validateWhitelistReturnUrl('https://localhost:3000/callback')).toEqual({
      ok: false,
      code: 'INVALID_URL_FORMAT',
    })

    // 4) B-007 / RD46 / RD47 沙箱状态与 RD45 三项门禁组合校验
    expect(model.evaluateSandboxWebhookDiagnostics({ b007SandboxAvailable: false, tested: false }).state).toBe('B007_PENDING_PLATFORM')

    const rd46 = model.evaluateSandboxWebhookDiagnostics({
      b007SandboxAvailable: true,
      tested: true,
      missingWebhooks: ['charge.refunded', 'charge.dispute.created'],
    })
    expect(rd46.state).toBe('RD46_INCOMPLETE')
    expect(rd46.missingWebhooks).toEqual(['charge.refunded', 'charge.dispute.created'])

    const rd47 = model.evaluateSandboxWebhookDiagnostics({
      b007SandboxAvailable: true,
      tested: true,
      missingWebhooks: [],
      verifiedAtIso: FIXED_NOW_ISO,
    })
    expect(rd47.state).toBe('RD47_VERIFIED')
    expect(rd47.missingWebhooks).toEqual([])

    const blockedChecklist = model.evaluateRd45GoLiveChecklist({
      kybTier: 'T0',
      sandboxState: 'RD46_INCOMPLETE',
      complianceTermsSigned: false,
    })
    expect(blockedChecklist.allPassed).toBe(false)
    expect(blockedChecklist.blockers).toEqual(['KYB_TIER_T0_BLOCKED', 'SANDBOX_NOT_VERIFIED', 'COMPLIANCE_TERMS_UNSIGNED'])

    const passedChecklist = model.evaluateRd45GoLiveChecklist({
      kybTier: 'T2',
      sandboxState: 'RD47_VERIFIED',
      complianceTermsSigned: true,
    })
    expect(passedChecklist.allPassed).toBe(true)
    expect(passedChecklist.blockers).toEqual([])

    // 5) OX01 6 位数字 TOTP 与 36 位 UUID 脱敏
    expect(model.validateOx01TotpCode('')).toEqual({ ok: false, reason: 'EMPTY' })
    expect(model.validateOx01TotpCode('12ab56')).toEqual({ ok: false, reason: 'INVALID_FORMAT' })
    expect(model.validateOx01TotpCode(' 654321 ')).toEqual({ ok: true, code: '654321' })

    const shortRef = model.toShortPspRef(CONNECTION_RAW_UUID, 'PSP')
    expect(model.containsRawUuid(shortRef)).toBe(false)
    expect(shortRef.startsWith('PSP-')).toBe(true)
    expect(model.containsRawUuid(model.redactRawUuids(`conn=${CONNECTION_RAW_UUID}`, 'PSP'))).toBe(false)
  })

  it('③ 路由鉴权、未开通演示会话 LocalDemoNotice 守卫与 GET /api/merchant/psp/connections 500 重试 / 403 无权态', async () => {
    // 1) 未开通演示工作区 -> 渲染 LocalDemoNotice，0 业务请求
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const fetchDemoSpy = vi.fn()
    vi.stubGlobal('fetch', fetchDemoSpy)
    const demoMain = await mountPaymentsSettingsPage('zh-CN')
    expect(fetchDemoSpy).not.toHaveBeenCalled()
    expect(demoMain.querySelector('[data-slot="psp-credentials-form"]')).toBeNull()

    // 2) 已开通会话：首次 GET 500 -> 显示出错卡片，点击重试后 200 恢复渲染且零 UUID 泄漏
    let getCount = 0
    const fetchRetrySpy = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).startsWith('/api/merchant/psp/connections')) {
        getCount += 1
        if (getCount === 1) {
          return jsonResponse({ error: 'internal_error' }, 500)
        }
        return jsonResponse({ connection: SANDBOX_READY_SNAPSHOT }, 200)
      }
      return jsonResponse({}, 200)
    })
    vi.stubGlobal('fetch', fetchRetrySpy)

    const liveMain = await mountPaymentsSettingsPage('zh-CN')
    expect(liveMain.querySelector('[data-psp-state="error"]')).not.toBeNull()

    await act(async () => {
      mustQuery<HTMLButtonElement>(liveMain, '[data-action="retry-load"]').click()
    })
    await flushUi()

    expect(getCount).toBe(2)
    expect(liveMain.querySelector('[data-psp-state="ready"]')).not.toBeNull()
    expect(liveMain.textContent ?? '').not.toMatch(RAW_UUID_RE)

    // 3) GET 403 -> 诚实展示权限受限态
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: 'forbidden' }, 403)),
    )
    await mountWorkbench({ locale: 'zh-CN', autoFetch: true })
    expect(host.querySelector('[data-psp-state="forbidden"]')).not.toBeNull()
  })

  it('④ 渠道切换与只写掩码凭据配置：type="password" + autocomplete="off" 保存后清空明文不回显、拒绝 http:// 与开放重定向、支持 404/501 未接入草稿校验', async () => {
    const putPayloads: Record<string, unknown>[] = []
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/merchant/psp/connections' && init?.method === 'PUT') {
        const parsed = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>
        putPayloads.push(parsed)
        return jsonResponse(
          {
            connection: {
              id: CONNECTION_RAW_UUID,
              backendConnected: true,
              b007SandboxAvailable: true,
              provider: parsed.provider,
              environment: 'SANDBOX',
              kybTier: 'T1',
              complianceTermsSigned: false,
              publicClientId: parsed.publicClientId,
              // 故意模拟服务端误把提交串返回，验证前端 sanitizeStoredSecretMask 依然只展示掩码绝不回显明文！
              apiSecretMask: parsed.apiSecret,
              webhookSecretMask: parsed.webhookSecret,
              returnUrl: parsed.returnUrl,
            },
          },
          200,
        )
      }
      return jsonResponse({}, 200)
    })
    vi.stubGlobal('fetch', fetchSpy)

    await mountWorkbench({
      locale: 'zh-CN',
      nowIso: FIXED_NOW_ISO,
      initialSnapshot: {
        id: CONNECTION_RAW_UUID,
        backendConnected: true,
        b007SandboxAvailable: true,
        provider: 'STRIPE',
        environment: 'DRAFT',
        kybTier: 'T1',
        complianceTermsSigned: false,
        publicClientId: '',
        apiSecretMask: null,
        webhookSecretMask: null,
        returnUrl: '',
      },
    })

    // 1) 验证 4 个主流跨境渠道单选项齐全（Airwallex / Stripe / PayPal / 线下对公电汇 Wire）
    for (const code of ['AIRWALLEX', 'STRIPE', 'PAYPAL', 'OFFLINE_WIRE']) {
      expect(host.querySelector(`input[type="radio"][name="pspProvider"][value="${code}"]`)).not.toBeNull()
    }

    // 切换到线下对公电汇 Wire 时，收款账号输入框同样严格使用 type="password" + autocomplete="off"
    await act(async () => {
      mustQuery<HTMLInputElement>(host, 'input[type="radio"][name="pspProvider"][value="OFFLINE_WIRE"]').click()
    })
    await flushUi()
    const wireSecretInput = mustQuery<HTMLInputElement>(host, '[data-secret-input="wire-account"]')
    expect(wireSecretInput.getAttribute('type')).toBe('password')
    expect(wireSecretInput.getAttribute('autocomplete')).toBe('off')

    // 切换回 PayPal 在线渠道并检查密钥输入框安全属性
    await act(async () => {
      mustQuery<HTMLInputElement>(host, 'input[type="radio"][name="pspProvider"][value="PAYPAL"]').click()
    })
    await flushUi()

    const clientIdInput = mustQuery<HTMLInputElement>(host, 'input[name="publicClientId"]')
    const apiSecretInput = mustQuery<HTMLInputElement>(host, '[data-secret-input="api-secret"]')
    const webhookSecretInput = mustQuery<HTMLInputElement>(host, '[data-secret-input="webhook-secret"]')
    const returnUrlInput = mustQuery<HTMLInputElement>(host, '[data-input="return-url"]')
    const saveBtn = mustQuery<HTMLButtonElement>(host, '[data-action="save-credentials"]')

    expect(apiSecretInput.getAttribute('type')).toBe('password')
    expect(apiSecretInput.getAttribute('autocomplete')).toBe('off')
    expect(webhookSecretInput.getAttribute('type')).toBe('password')
    expect(webhookSecretInput.getAttribute('autocomplete')).toBe('off')

    // 2) 非安全 http:// 回跳链接 -> 内联报错拦截，0 次 PUT 请求
    const rawApiSecret = 'test_paypal_secret_key_8M4K'
    const rawWebhookSecret = 'test_paypal_webhook_secret_3P7W'
    await act(async () => {
      setControlValue(clientIdInput, 'paypal_merchant_client_id_01')
      setControlValue(apiSecretInput, rawApiSecret)
      setControlValue(webhookSecretInput, rawWebhookSecret)
      setControlValue(returnUrlInput, 'http://insecure.brightexport.example/callback')
    })
    await flushUi()
    await act(async () => {
      saveBtn.click()
    })
    await flushUi()

    expect(returnUrlInput.getAttribute('aria-invalid')).toBe('true')
    expect(host.querySelector('[data-error-for="returnUrl"]')).not.toBeNull()
    expect(putPayloads.length).toBe(0)

    // 3) 开放重定向参数链接 -> 同样拦截，0 次 PUT 请求
    await act(async () => {
      setControlValue(returnUrlInput, 'https://pay.brightexport.example/callback?redirect=https://attacker.example')
    })
    await flushUi()
    await act(async () => {
      saveBtn.click()
    })
    await flushUi()

    expect(returnUrlInput.getAttribute('aria-invalid')).toBe('true')
    expect(host.querySelector('[data-error-for="returnUrl"]')).not.toBeNull()
    expect(putPayloads.length).toBe(0)

    // 4) 修正为合法 HTTPS 白名单回跳链接并保存 -> 发出 PUT，保存后立即清空密码框且绝不回显原始密钥明文！
    await act(async () => {
      setControlValue(returnUrlInput, 'https://pay.brightexport.example/paypal/return')
    })
    await flushUi()
    await act(async () => {
      saveBtn.click()
    })
    await flushUi()

    expect(putPayloads.length).toBe(1)
    expect(putPayloads[0]?.provider).toBe('PAYPAL')
    expect(apiSecretInput.value).toBe('')
    expect(webhookSecretInput.value).toBe('')
    expect(mustQuery(host, '[data-secret-mask="api-secret"]').textContent ?? '').toContain('8M4K')
    expect(mustQuery(host, '[data-secret-mask="webhook-secret"]').textContent ?? '').toContain('3P7W')
    expect(host.innerHTML).not.toContain(rawApiSecret)
    expect(host.innerHTML).not.toContain(rawWebhookSecret)
    expect(host.querySelector('[data-slot="credentials-saved-notice"]')).not.toBeNull()

    // 5) 对接 GET/PUT 404/501 后端未接入态：诚实展示未接入横幅，并支持本地草稿校验、清空明文与掩码反馈
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'PUT') return jsonResponse({ error: 'not_implemented' }, 501)
        return jsonResponse({ error: 'not_found' }, 404)
      }),
    )

    await mountWorkbench({ locale: 'zh-CN', autoFetch: true, nowIso: FIXED_NOW_ISO })
    expect(host.querySelector('[data-backend-status="unconnected"]')).not.toBeNull()

    const draftClientInput = mustQuery<HTMLInputElement>(host, 'input[name="publicClientId"]')
    const draftApiInput = mustQuery<HTMLInputElement>(host, '[data-secret-input="api-secret"]')
    const draftWhInput = mustQuery<HTMLInputElement>(host, '[data-secret-input="webhook-secret"]')
    const draftUrlInput = mustQuery<HTMLInputElement>(host, '[data-input="return-url"]')

    const draftPlainSecret = 'test_draft_only_secret_5Z9L'
    await act(async () => {
      setControlValue(draftClientInput, 'awx_draft_client_09')
      setControlValue(draftApiInput, draftPlainSecret)
      setControlValue(draftWhInput, 'test_draft_wh_secret_2K8R')
      setControlValue(draftUrlInput, 'https://pay.brightexport.example/awx/return')
    })
    await flushUi()
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-action="save-credentials"]').click()
    })
    await flushUi()

    expect(draftApiInput.value).toBe('')
    expect(draftWhInput.value).toBe('')
    expect(host.innerHTML).not.toContain(draftPlainSecret)
    expect(mustQuery(host, '[data-secret-mask="api-secret"]').textContent ?? '').toContain('5Z9L')
    expect(host.querySelector('[data-slot="credentials-draft-notice"]')).not.toBeNull()
  })

  it('⑤ 沙箱测试与 Webhook 完整性诊断（B-007 / RD46 / RD47）：无沙箱凭据诚实显示“待平台开通”，RD46 列出缺失 Webhook 清单，RD47 全绿通过', async () => {
    // 1) B-007 无平台沙箱凭据：凭据表单允许保存为草稿，沙箱测试按钮 disabled 且诚实显示“待平台开通”而非伪造通过
    const b007FetchSpy = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        return jsonResponse(
          {
            connection: {
              ...SANDBOX_READY_SNAPSHOT,
              b007SandboxAvailable: false,
              environment: 'DRAFT',
            },
          },
          200,
        )
      }
      return jsonResponse({}, 200)
    })
    vi.stubGlobal('fetch', b007FetchSpy)

    await mountWorkbench({
      locale: 'zh-CN',
      nowIso: FIXED_NOW_ISO,
      initialSnapshot: {
        ...SANDBOX_READY_SNAPSHOT,
        b007SandboxAvailable: false,
        environment: 'DRAFT',
      },
    })

    const b007Notice = mustQuery<HTMLElement>(host, '[data-b007-state="pending-platform"]')
    const b007SandboxBtn = mustQuery<HTMLButtonElement>(host, '[data-action="run-sandbox-test"]')
    expect(b007SandboxBtn.disabled).toBe(true)
    expect(b007SandboxBtn.textContent ?? '').toContain('待平台开通')
    expect(b007SandboxBtn.getAttribute('aria-describedby')).toBe(b007Notice.id)
    expect(host.querySelector('[data-rd-frame="RD47"]')).toBeNull()

    // 依然允许保存凭据草稿
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-action="save-credentials"]').click()
    })
    await flushUi()
    expect(b007FetchSpy).toHaveBeenCalledTimes(1)

    // 2) 平台沙箱已开通：第 1 次测试返回 RD46 回执不完整（缺失必选 Webhook 事件），第 2 次修复后返回 RD47 全绿通过
    let sandboxAttempt = 0
    const diagFetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === `/api/merchant/psp/connections/${CONNECTION_RAW_UUID}/sandbox-test` && init?.method === 'POST') {
        sandboxAttempt += 1
        if (sandboxAttempt === 1) {
          return jsonResponse(
            {
              status: 'RD46_INCOMPLETE',
              verifiedWebhooks: ['payment_intent.succeeded', 'payment_intent.payment_failed'],
              missingWebhooks: ['charge.refunded', 'charge.dispute.created', 'payout.paid'],
            },
            200,
          )
        }
        return jsonResponse(
          {
            status: 'RD47_VERIFIED',
            verifiedWebhooks: ['payment_intent.succeeded', 'payment_intent.payment_failed', 'charge.refunded', 'charge.dispute.created', 'payout.paid'],
            missingWebhooks: [],
            verifiedAtIso: '2026-12-16T22:05:00.000Z',
          },
          200,
        )
      }
      return jsonResponse({}, 200)
    })
    vi.stubGlobal('fetch', diagFetchSpy)

    await mountWorkbench({
      locale: 'zh-CN',
      nowIso: FIXED_NOW_ISO,
      initialSnapshot: SANDBOX_READY_SNAPSHOT,
    })

    const runSandboxBtn = mustQuery<HTMLButtonElement>(host, '[data-action="run-sandbox-test"]')
    expect(runSandboxBtn.disabled).toBe(false)

    // 第 1 次点击 -> 呈现 RD46 缺失必选 Webhook 事件清单与修复指引
    await act(async () => {
      runSandboxBtn.click()
    })
    await flushUi()

    const rd46Card = mustQuery<HTMLElement>(host, '[data-rd-frame="RD46"]')
    const missingList = mustQuery<HTMLElement>(rd46Card, '[data-slot="missing-webhook-list"]')
    expect(missingList.querySelector('[data-webhook-event="charge.refunded"]')).not.toBeNull()
    expect(missingList.querySelector('[data-webhook-event="charge.dispute.created"]')).not.toBeNull()
    expect(missingList.querySelector('[data-webhook-event="payout.paid"]')).not.toBeNull()
    expect(rd46Card.querySelector('[data-slot="rd46-remediation"]')).not.toBeNull()
    expect(host.querySelector('[data-rd-frame="RD47"]')).toBeNull()

    // 第 2 次重新发起沙箱测试 -> 呈现 RD47 全绿回执与验证时间戳
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-action="run-sandbox-test"]').click()
    })
    await flushUi()

    const rd47Card = mustQuery<HTMLElement>(host, '[data-rd-frame="RD47"]')
    expect(rd47Card.querySelector('[data-slot="rd47-verified-receipt"]')).not.toBeNull()
    expect(mustQuery(rd47Card, '[data-slot="rd47-verified-at"]').textContent?.trim().length).toBeGreaterThan(4)
  })

  it('⑥ RD45 切换正式三项门禁：KYB T0 / 沙箱未通过 / 条款未签署任一未过时 Go Live 严格 disabled 且 aria-describedby 指向具体原因', async () => {
    // 场景 A：KYB 为 T0（即便沙箱 RD47 已过且条款已签） -> Go Live 按钮 disabled 且 aria-describedby 指向 KYB T0 阻断原因
    await mountWorkbench({
      locale: 'zh-CN',
      nowIso: FIXED_NOW_ISO,
      initialSnapshot: {
        ...SANDBOX_READY_SNAPSHOT,
        kybTier: 'T0',
        complianceTermsSigned: true,
        sandbox: {
          tested: true,
          missingWebhooks: [],
          verifiedAtIso: FIXED_NOW_ISO,
        },
      },
    })

    let goLiveBtn = mustQuery<HTMLButtonElement>(host, '[data-action="open-go-live-dialog"]')
    expect(goLiveBtn.disabled).toBe(true)
    const kybReasonId = goLiveBtn.getAttribute('aria-describedby') ?? ''
    expect(kybReasonId.length).toBeGreaterThan(0)
    const kybReasonNode = host.querySelector<HTMLElement>(`#${CSS.escape(kybReasonId)}`)
    expect(kybReasonNode).not.toBeNull()
    expect(kybReasonNode?.getAttribute('data-slot')).toBe('go-live-blocker-reasons')
    expect(kybReasonNode?.textContent ?? '').toContain('T0')
    expect(mustQuery(host, '[data-gate="kyb"]').getAttribute('data-gate-passed')).toBe('false')

    // 场景 B：KYB 为 T1，但沙箱处于 RD46 未通过 -> 依然 disabled，aria-describedby 指向沙箱未通过原因
    await mountWorkbench({
      locale: 'zh-CN',
      nowIso: FIXED_NOW_ISO,
      initialSnapshot: {
        ...SANDBOX_READY_SNAPSHOT,
        kybTier: 'T1',
        complianceTermsSigned: true,
        sandbox: {
          tested: true,
          missingWebhooks: ['payment_intent.succeeded'],
        },
      },
    })

    goLiveBtn = mustQuery<HTMLButtonElement>(host, '[data-action="open-go-live-dialog"]')
    expect(goLiveBtn.disabled).toBe(true)
    const sbxReasonId = goLiveBtn.getAttribute('aria-describedby') ?? ''
    const sbxReasonNode = host.querySelector<HTMLElement>(`#${CSS.escape(sbxReasonId)}`)
    expect(sbxReasonNode).not.toBeNull()
    expect(mustQuery(host, '[data-gate="sandbox"]').getAttribute('data-gate-passed')).toBe('false')

    // 场景 C：KYB T1 + 沙箱 RD47 已过，但合规条款尚未签署 -> disabled + aria-describedby 指向条款未签署原因；勾选签署后三项全绿立即启用！
    await mountWorkbench({
      locale: 'zh-CN',
      nowIso: FIXED_NOW_ISO,
      initialSnapshot: {
        ...SANDBOX_READY_SNAPSHOT,
        kybTier: 'T1',
        complianceTermsSigned: false,
        sandbox: {
          tested: true,
          missingWebhooks: [],
          verifiedAtIso: FIXED_NOW_ISO,
        },
      },
    })

    goLiveBtn = mustQuery<HTMLButtonElement>(host, '[data-action="open-go-live-dialog"]')
    expect(goLiveBtn.disabled).toBe(true)
    const termsReasonId = goLiveBtn.getAttribute('aria-describedby') ?? ''
    expect(host.querySelector(`#${CSS.escape(termsReasonId)}`)).not.toBeNull()
    expect(mustQuery(host, '[data-gate="terms"]').getAttribute('data-gate-passed')).toBe('false')

    // 勾选收款合规条款复选框 -> 三项全绿，按钮解除 disabled
    const termsCheckbox = mustQuery<HTMLInputElement>(host, '[data-control="compliance-terms-checkbox"]')
    await act(async () => {
      setCheckboxValue(termsCheckbox, true)
    })
    await flushUi()

    expect(mustQuery(host, '[data-gate="kyb"]').getAttribute('data-gate-passed')).toBe('true')
    expect(mustQuery(host, '[data-gate="sandbox"]').getAttribute('data-gate-passed')).toBe('true')
    expect(mustQuery(host, '[data-gate="terms"]').getAttribute('data-gate-passed')).toBe('true')
    expect(mustQuery<HTMLButtonElement>(host, '[data-action="open-go-live-dialog"]').disabled).toBe(false)
  })

  it('⑦ OX01 原生 <dialog> TOTP 二次验证切正式：三项全绿点击仅弹窗、验证失败确保 0 请求发往 /go-live、验证通过后 POST /go-live 并展示脱敏回执', async () => {
    let goLiveCalls = 0
    let lastStepUpHeader: string | null = null
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === `/api/merchant/psp/connections/${CONNECTION_RAW_UUID}/go-live` && init?.method === 'POST') {
        goLiveCalls += 1
        const headers = new Headers(init.headers)
        lastStepUpHeader = headers.get('X-Step-Up-Code')
        return jsonResponse(
          {
            receiptId: '9a8b7c6d-5e4f-4321-8765-abcdef012345',
            environment: 'LIVE',
            liveActivatedAtIso: '2026-12-16T22:12:00.000Z',
          },
          200,
        )
      }
      return jsonResponse({}, 200)
    })
    vi.stubGlobal('fetch', fetchSpy)

    await mountWorkbench({
      locale: 'zh-CN',
      nowIso: FIXED_NOW_ISO,
      verifyTotpCode: (code) => code === '318924',
      initialSnapshot: {
        ...SANDBOX_READY_SNAPSHOT,
        kybTier: 'T2',
        complianceTermsSigned: true,
        sandbox: {
          tested: true,
          missingWebhooks: [],
          verifiedAtIso: FIXED_NOW_ISO,
        },
      },
    })

    const goLiveBtn = mustQuery<HTMLButtonElement>(host, '[data-action="open-go-live-dialog"]')
    expect(goLiveBtn.disabled).toBe(false)

    // 1) 点击“切换正式”仅弹出原生 <dialog>，此时发往 /go-live 请求数为 0
    await act(async () => {
      goLiveBtn.click()
    })
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog#psp-go-live-ox01-dialog')
    expect(dialog.open).toBe(true)
    expect(goLiveCalls).toBe(0)

    const totpInput = mustQuery<HTMLInputElement>(dialog, '[data-input="ox01-totp"]')
    const confirmGoLiveBtn = mustQuery<HTMLButtonElement>(dialog, '[data-action="confirm-ox01-go-live"]')

    // 2) 非 6 位数字格式（如 12ab） -> 展示 OX01 失败告警，0 请求发往 /go-live
    await act(async () => {
      setControlValue(totpInput, '12ab')
      confirmGoLiveBtn.click()
    })
    await flushUi()

    expect(dialog.querySelector('[data-ox01-state="failed"]')).not.toBeNull()
    expect(totpInput.getAttribute('aria-invalid')).toBe('true')
    expect(goLiveCalls).toBe(0)

    // 3) 6 位数字但 TOTP 校验未通过（000000 !== 318924） -> 展示 OX01 拒绝告警，依然严格 0 请求发往 /go-live！
    await act(async () => {
      setControlValue(totpInput, '000000')
      confirmGoLiveBtn.click()
    })
    await flushUi()

    expect(dialog.querySelector('[data-ox01-state="failed"]')).not.toBeNull()
    expect(totpInput.getAttribute('aria-invalid')).toBe('true')
    expect(goLiveCalls).toBe(0)
    expect(host.querySelector('[data-slot="go-live-receipt"]')).toBeNull()

    // 4) 输入正确 6 位 TOTP（318924） -> 调用唯一 1 次 POST /go-live，关闭弹窗并展示正式环境已启用脱敏回执
    await act(async () => {
      setControlValue(totpInput, '318924')
      confirmGoLiveBtn.click()
    })
    await flushUi()

    expect(goLiveCalls).toBe(1)
    expect(lastStepUpHeader).toBe('318924')
    expect(dialog.open).toBe(false)

    const liveReceipt = mustQuery<HTMLElement>(host, '[data-slot="go-live-receipt"]')
    expect(liveReceipt.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(liveReceipt.textContent ?? '').toContain('GLV-')
  })

  it('⑧ 原生 <dialog> Escape 关闭与焦点回退、390px 移动底部弹层双形态、英文（en）全链路零中文残留、零 UUID 泄漏与 min-h-11 触控目标', async () => {
    await mountWorkbench({
      locale: 'en',
      nowIso: FIXED_NOW_ISO,
      viewportMode: 'mobile',
      verifyTotpCode: (code) => code === '778899',
      initialSnapshot: {
        ...SANDBOX_READY_SNAPSHOT,
        kybTier: 'T1',
        complianceTermsSigned: true,
        sandbox: {
          tested: true,
          missingWebhooks: [],
          verifiedAtIso: FIXED_NOW_ISO,
        },
      },
    })

    // 英文渲染零中文、零 36 位原始 UUID
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)

    // 全部交互控件满足 min-h-11（>=44px）触控目标
    const controls = host.querySelectorAll<HTMLElement>('button, select, textarea, input:not([type="checkbox"]):not([type="radio"])')
    expect(controls.length).toBeGreaterThan(5)
    for (const ctrl of controls) {
      expect(ctrl.className, `交互控件缺少 min-h-11: ${ctrl.tagName} ${ctrl.getAttribute('name') ?? ctrl.getAttribute('data-action') ?? ''}`).toContain(
        'min-h-11',
      )
    }

    // 聚焦触发按钮并打开原生 <dialog>（390px 移动底部弹层形态）
    const triggerBtn = mustQuery<HTMLButtonElement>(host, '[data-action="open-go-live-dialog"]')
    triggerBtn.focus()
    expect(document.activeElement).toBe(triggerBtn)

    await act(async () => {
      triggerBtn.click()
    })
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog#psp-go-live-ox01-dialog')
    expect(dialog.open).toBe(true)
    expect(dialog.getAttribute('data-overlay-mode')).toBe('mobile')
    expect(dialog.querySelector('[data-bottom-sheet-handle]')).not.toBeNull()
    expect(dialog.className).toContain('safe-area-inset-bottom')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    // 触发 OX01 失败态后再次断言英文零中文
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(dialog, '[data-input="ox01-totp"]'), '111111')
      mustQuery<HTMLButtonElement>(dialog, '[data-action="confirm-ox01-go-live"]').click()
    })
    await flushUi()
    expect(dialog.querySelector('[data-ox01-state="failed"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    // 按 Escape（cancel + close）关闭原生 <dialog> 并把焦点退回触发按钮
    await act(async () => {
      const cancelEv = new Event('cancel', { cancelable: true })
      const notPrevented = dialog.dispatchEvent(cancelEv)
      if (notPrevented && dialog.open) {
        dialog.close()
      }
    })
    await flushUi()

    expect(dialog.open).toBe(false)
    expect(document.activeElement).toBe(triggerBtn)
  })
})
