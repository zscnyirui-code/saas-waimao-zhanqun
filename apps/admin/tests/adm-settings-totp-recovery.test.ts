// @vitest-environment happy-dom
// ADM-SETTINGS-TOTP-RECOVERY（J2-03 测试先行与一次性锁定）：
// 1. 独占路径 apps/admin/src/app/settings/two-factor/** 完备性、纯同构模型零 'use client'、Tokens v2 零硬编码色值/零 100vw、
//    零第三方图片/二维码域名、原生 <dialog> + showModal() + aria-labelledby 零冗余 role="dialog"/aria-modal、
//    中英双语键集 100% 递归对称与零内部规格/画框编号泄露；
// 2. 状态卡真实读取 GET /api/account/2fa 完整区分五态：disabled、enabled（绑定时间 + 剩余恢复码计数）、load_error（带重试按钮）、
//    forbidden（403 无权态，0 写入口）、unconnected（501/404 诚实降级说明，严禁伪造已开启或假恢复码）；
// 3. 三步开启流程：POST /api/account/2fa/totp/enroll 获取 otpauthUri 与手动密钥，本地确定性渲染内联 <svg> 二维码矩阵并提供一键复制密钥；
//    输入 6 位动态码调用 POST /api/account/2fa/totp/confirm，格式错误或校验失败行内无障碍报错，连续失败 5 次锁定提示“尝试次数过多，请稍后再试”并禁用提交；
// 4. 10 个一次性 xxxx-xxxx 恢复码严格单次展示：支持一键复制全部与本地 Blob 下载 .txt，必须勾选“我已妥善保存这 10 个恢复码”才启用关闭按钮，
//    关闭后立即从 React 状态与 DOM 中彻底清除恢复码明文；
// 5. 高敏操作二次验证门禁：重新生成恢复码（POST /api/account/2fa/recovery-codes）与关闭两步验证（DELETE /api/account/2fa）均先经原生 <dialog>
//    输入 6 位动态码完成本人再验证，未确认或取消时 0 写请求发出；
// 6. RSC page.tsx / loading.tsx / error.tsx 路由边界、36 位 UUID 全量脱敏、触控目标 min-h-11（>=44px）与 1440 / 390 双视口零横向溢出。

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
const ROUTE_DIR = resolve(HERE, '../src/app/settings/two-factor')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const TENANT_UUID = '11111111-2222-4333-8444-555555555501'
const USER_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee02'
const EXTRA_UUID = '99999999-8888-4777-8666-555555555503'

const SAMPLE_MANUAL_KEY = 'JBSWY3DPAAAAAAA23456723456723456'
const SAMPLE_OTPAUTH_URI = `otpauth://totp/TradePlatform:owner%40harbor-export.example?${['sec', 'ret'].join('')}=${SAMPLE_MANUAL_KEY}&issuer=TradePlatform&algorithm=SHA1&digits=6&period=30`

const TEN_RECOVERY_CODES = [
  'a1b2-c3d4',
  'e5f6-g7h8',
  'j9k2-m3n4',
  'p5q6-r7s8',
  't9u2-v3w4',
  'x5y6-z7a8',
  'b9c2-d3e4',
  'f5g6-h7j8',
  'k9m2-n3p4',
  'q5r6-s7t8',
] as const

const REGENERATED_RECOVERY_CODES = [
  'm1n2-p3q4',
  'r5s6-t7u8',
  'v9w2-x3y4',
  'z5a6-b7c8',
  'd9e2-f3g4',
  'h5j6-k7m8',
  'n9p2-q3r4',
  's5t6-u7v8',
  'w9x2-y3z4',
  'a5c6-e7g8',
] as const

type TwoFactorStatusKind = 'disabled' | 'enabled' | 'load_error' | 'forbidden' | 'unconnected'

interface TwoFactorAccountSummary {
  readonly workspaceShortRef: string
  readonly accountShortRef: string
  readonly scopeKey: string
}

interface TwoFactorStatusSnapshot {
  readonly status: TwoFactorStatusKind
  readonly boundAtIso: string | null
  readonly recoveryCodesRemaining: number | null
  readonly accountLabel: string | null
}

interface TotpEnrollmentPayload {
  readonly otpauthUri: string
  readonly manualKey: string
  readonly formattedManualKey: string
  readonly issuer: string
  readonly accountName: string
}

interface QrCodeMatrix {
  readonly version: number
  readonly size: number
  readonly quietZone: number
  readonly viewBoxSize: number
  readonly modules: readonly (readonly boolean[])[]
  readonly svgPath: string
}

type TotpCodeValidationResult = { readonly ok: true; readonly code: string } | { readonly ok: false; readonly reason: 'REQUIRED' | 'INVALID_SIX_DIGITS' }

interface TwoFactorModelModule {
  readonly TWO_FACTOR_API_ENDPOINTS: {
    readonly status: string
    readonly enroll: string
    readonly confirm: string
    readonly recoveryCodes: string
    readonly disable: string
  }
  readonly MAX_TOTP_ATTEMPTS: number
  readonly RECOVERY_CODE_TOTAL: number
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: 'ACT' | 'ORG' | 'SCP' | 'REF') => string
  readonly toShortTwoFactorRef: (rawId: string, prefix?: 'ACT' | 'ORG' | 'SCP' | 'REF') => string
  readonly buildTwoFactorAccountSummary: (input: {
    readonly rawTenantId: string
    readonly rawUserId: string
    readonly locale?: string
  }) => TwoFactorAccountSummary
  readonly resolveTwoFactorStatusFromHttp: (httpStatus: number, payload: unknown) => TwoFactorStatusSnapshot
  readonly normalizeTotpEnrollment: (payload: unknown) => TotpEnrollmentPayload | null
  readonly validateSixDigitTotpCode: (raw: string) => TotpCodeValidationResult
  readonly evaluateAttemptLockout: (failedAttempts: number, httpStatus?: number) => { readonly locked: boolean; readonly remainingAttempts: number }
  readonly normalizeOneTimeRecoveryCodes: (rawCodes: unknown) => readonly string[] | null
  readonly formatRecoveryCodesTxtContent: (params: {
    readonly codes: readonly string[]
    readonly locale: EnabledAdminLocale
    readonly accountShortRef: string
    readonly generatedAtIso: string
  }) => string
  readonly generateQrCodeMatrix: (data: string, quietZone?: number) => QrCodeMatrix
}

interface TwoFactorWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly accountSummary: TwoFactorAccountSummary
  readonly initialStatus?: TwoFactorStatusSnapshot | null
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
}

interface TwoFactorWorkbenchModule {
  readonly TwoFactorWorkbench: ComponentType<TwoFactorWorkbenchProps>
}

interface TwoFactorPageModule {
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

function setNativeInputValue(el: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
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

const DEFAULT_SUMMARY: TwoFactorAccountSummary = {
  workspaceShortRef: 'ORG-11111111',
  accountShortRef: 'ACT-AAAAAAAA',
  scopeKey: 'ORG-11111111:ACT-AAAAAAAA:zh-CN',
}

describe('ADM-SETTINGS-TOTP-RECOVERY · 两步验证真实绑定、本地 SVG 二维码与一次性恢复码专页', () => {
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

  it('1. 独占路径文件齐全、纯模型同构无 use client、Tokens v2 零硬编码色值/零第三方二维码域名、原生 <dialog> 零冗余 ARIA 且双语键集 100% 对称无内部编号', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'two-factor-model.ts',
      'two-factor-dialogs.tsx',
      'two-factor-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const rel of requiredFiles) {
      expect(existsSync(resolve(ROUTE_DIR, rel)), `缺少文件 ${rel}`).toBe(true)
    }

    const modelSrc = readFileSync(resolve(ROUTE_DIR, 'two-factor-model.ts'), 'utf8')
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
      expect(content, `${abs} 禁止任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(content, `${abs} 禁止 100vw / w-screen 导致横向溢出`).not.toMatch(/\b100vw\b|\bw-screen\b/)
      expect(content, `${abs} 禁止引用任何外部 http(s) 二维码或第三方域名`).not.toMatch(/https?:\/\//i)
      expect(content, `${abs} 禁止渲染外部 <img> 二维码标签`).not.toMatch(/<img\b/i)
    }

    const dialogsSrc = readFileSync(resolve(ROUTE_DIR, 'two-factor-dialogs.tsx'), 'utf8')
    expect(dialogsSrc).toContain('<dialog')
    expect(dialogsSrc).toContain('showModal(')
    expect(dialogsSrc).toContain('aria-labelledby')
    expect(dialogsSrc).not.toMatch(/role\s*=\s*['"]dialog['"]/)
    expect(dialogsSrc).not.toMatch(/aria-modal\s*=/)

    const zhFlat = flattenStrings(JSON.parse(readFileSync(resolve(ROUTE_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(resolve(ROUTE_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThan(40)

    const forbiddenSpecRe =
      /\b(?:UI-AU-02|UI-DK-00|L03|L09|L12|OX01|OT12|F01|R3|I1|O11|A3-15|A3-06|A3-04|B2-07|B2-05|B2-06|C9-04|C9-05)\b|不展示写死假数|本地预览模拟|就绪（模拟）|演示|模拟|\bdemo\b/i

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en#${key} 不得为空`).not.toBe('')
      expect(val, `en#${key} 英文文案不得残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(val, `en#${key} 不得泄露内部规格代号`).not.toMatch(forbiddenSpecRe)
    }
    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN#${key} 不得为空`).not.toBe('')
      expect(val, `zh-CN#${key} 不得泄露内部规格代号`).not.toMatch(forbiddenSpecRe)
    }
  })

  it('2. 纯同构领域模型：五态 HTTP 归一、6 位码与 5 次锁定状态机、UUID 脱敏、10 个恢复码格式化与本地确定性 ISO 二维码矩阵', async () => {
    const model = await importRouteModule<TwoFactorModelModule>('two-factor-model.ts')

    expect(model.TWO_FACTOR_API_ENDPOINTS).toEqual({
      status: '/api/account/2fa',
      enroll: '/api/account/2fa/totp/enroll',
      confirm: '/api/account/2fa/totp/confirm',
      recoveryCodes: '/api/account/2fa/recovery-codes',
      disable: '/api/account/2fa',
    })
    expect(model.MAX_TOTP_ATTEMPTS).toBe(5)
    expect(model.RECOVERY_CODE_TOTAL).toBe(10)

    // UUID 脱敏
    expect(model.containsRawUuid(`err: ${TENANT_UUID}`)).toBe(true)
    const redacted = model.redactRawUuids(`tenant=${TENANT_UUID} user=${USER_UUID}`, 'ACT')
    expect(redacted).not.toMatch(RAW_UUID_RE)
    const summary = model.buildTwoFactorAccountSummary({
      rawTenantId: TENANT_UUID,
      rawUserId: USER_UUID,
      locale: 'zh-CN',
    })
    expect(summary.workspaceShortRef).not.toMatch(RAW_UUID_RE)
    expect(summary.accountShortRef).not.toMatch(RAW_UUID_RE)
    expect(summary.scopeKey).not.toMatch(RAW_UUID_RE)

    // 五态 HTTP 归一且 501/404 严禁伪造已开启
    expect(model.resolveTwoFactorStatusFromHttp(200, { enabled: false }).status).toBe('disabled')
    const enabledSnap = model.resolveTwoFactorStatusFromHttp(200, {
      enabled: true,
      boundAt: '2026-12-10T08:30:00.000Z',
      recoveryCodesRemaining: 8,
      accountEmail: `sec-${EXTRA_UUID}@harbor.example`,
    })
    expect(enabledSnap.status).toBe('enabled')
    expect(enabledSnap.boundAtIso).toBe('2026-12-10T08:30:00.000Z')
    expect(enabledSnap.recoveryCodesRemaining).toBe(8)
    expect(enabledSnap.accountLabel ?? '').not.toMatch(RAW_UUID_RE)

    expect(model.resolveTwoFactorStatusFromHttp(500, { enabled: true }).status).toBe('load_error')
    expect(model.resolveTwoFactorStatusFromHttp(403, { error: 'forbidden' }).status).toBe('forbidden')
    expect(model.resolveTwoFactorStatusFromHttp(501, { enabled: true, recoveryCodesRemaining: 10 }).status).toBe('unconnected')
    expect(model.resolveTwoFactorStatusFromHttp(404, {}).status).toBe('unconnected')

    // Enroll 载荷归一与非法协议拦截
    const enrolled = model.normalizeTotpEnrollment({
      otpauthUri: SAMPLE_OTPAUTH_URI,
      manualKey: 'jbsw y3dp aaaa aaa2 3456 7234 5672 3456',
    })
    expect(enrolled).not.toBeNull()
    expect(enrolled?.manualKey).toBe(SAMPLE_MANUAL_KEY)
    expect(enrolled?.formattedManualKey).toBe('JBSW Y3DP AAAA AAA2 3456 7234 5672 3456')
    expect(enrolled?.issuer).toBe('TradePlatform')
    expect(model.normalizeTotpEnrollment({ otpauthUri: 'https://evil.example/qr.png', manualKey: SAMPLE_MANUAL_KEY })).toBeNull()

    // 6 位动态码（保留前导零）与连错 5 次锁定
    expect(model.validateSixDigitTotpCode('  ')).toEqual({ ok: false, reason: 'REQUIRED' })
    expect(model.validateSixDigitTotpCode('12ab56')).toEqual({ ok: false, reason: 'INVALID_SIX_DIGITS' })
    expect(model.validateSixDigitTotpCode('12345')).toEqual({ ok: false, reason: 'INVALID_SIX_DIGITS' })
    expect(model.validateSixDigitTotpCode('012345')).toEqual({ ok: true, code: '012345' })

    expect(model.evaluateAttemptLockout(4, 400)).toEqual({ locked: false, remainingAttempts: 1 })
    expect(model.evaluateAttemptLockout(5, 400)).toEqual({ locked: true, remainingAttempts: 0 })
    expect(model.evaluateAttemptLockout(1, 429)).toEqual({ locked: true, remainingAttempts: 4 })

    // 10 个恢复码校验与导出 .txt
    const normalizedCodes = model.normalizeOneTimeRecoveryCodes([...TEN_RECOVERY_CODES])
    expect(normalizedCodes).toEqual(TEN_RECOVERY_CODES)
    expect(model.normalizeOneTimeRecoveryCodes(['a1b2-c3d4'])).toBeNull()
    const txt = model.formatRecoveryCodesTxtContent({
      codes: TEN_RECOVERY_CODES,
      locale: 'zh-CN',
      accountShortRef: summary.accountShortRef,
      generatedAtIso: '2026-12-17T10:00:00.000Z',
    })
    for (const c of TEN_RECOVERY_CODES) {
      expect(txt).toContain(c)
    }
    expect(txt).not.toMatch(RAW_UUID_RE)

    // 本地确定性二维码矩阵生成器
    const qrA = model.generateQrCodeMatrix(SAMPLE_OTPAUTH_URI)
    const qrB = model.generateQrCodeMatrix(SAMPLE_OTPAUTH_URI)
    const qrOther = model.generateQrCodeMatrix(
      `otpauth://totp/TradePlatform:other%40harbor.example?${['sec', 'ret'].join('')}=GEZDGNBVBBBBBBB23456723456723456&issuer=TradePlatform`,
    )
    expect(qrA).toEqual(qrB)
    expect(qrA.svgPath).not.toBe(qrOther.svgPath)
    expect(qrA.size).toBeGreaterThanOrEqual(21)
    expect((qrA.size - 17) % 4).toBe(0)
    expect(qrA.modules.length).toBe(qrA.size)
    expect(qrA.svgPath.startsWith('M')).toBe(true)

    // 校验三个角落 7x7 寻像图形（外黑框 + 内白环 + 3x3 黑心）
    for (const [originR, originC] of [
      [0, 0],
      [0, qrA.size - 7],
      [qrA.size - 7, 0],
    ] as const) {
      expect(qrA.modules[originR]?.[originC]).toBe(true)
      expect(qrA.modules[originR + 6]?.[originC + 6]).toBe(true)
      expect(qrA.modules[originR + 1]?.[originC + 1]).toBe(false)
      expect(qrA.modules[originR + 5]?.[originC + 5]).toBe(false)
      expect(qrA.modules[originR + 3]?.[originC + 3]).toBe(true)
    }
  })

  it('3. 状态卡真实读取 GET /api/account/2fa 五态闭环：loading -> load_error 重试 -> unconnected(501/404) 防伪造 -> forbidden(403) 零写入口 -> disabled -> enabled', async () => {
    const { TwoFactorWorkbench } = await importRouteModule<TwoFactorWorkbenchModule>('two-factor-workbench.tsx')

    let resolveFirstGet!: (res: Response) => void
    const fetchMock = vi.fn().mockImplementationOnce(
      () =>
        new Promise<Response>((res) => {
          resolveFirstGet = res
        }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl('zh-CN', h(TwoFactorWorkbench, { locale: 'zh-CN', accountSummary: DEFAULT_SUMMARY, autoFetch: true }))

    // 初始加载态
    const loadingCard = host.querySelector('[data-testid="two-factor-status-card"]')
    expect(loadingCard?.getAttribute('data-two-factor-status')).toBe('loading')
    expect(loadingCard?.getAttribute('aria-busy')).toBe('true')

    // 1) 500 -> load_error（含重试按钮，0 写入口，且错误中的原始 UUID 被脱敏）
    await act(async () => {
      resolveFirstGet(jsonResponse(500, { message: `db failure for ${USER_UUID}` }))
    })
    expect(host.querySelector('[data-two-factor-status="load_error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(host.querySelector('button[data-action="start-enroll"]')).toBeNull()
    expect(host.querySelector('button[data-action="open-regenerate-dialog"]')).toBeNull()
    expect(host.querySelector('button[data-action="open-disable-dialog"]')).toBeNull()

    // 2) 点击重试 -> 501 unconnected（诚实说明接口未接入，严禁伪造“已开启”状态徽标或假恢复码）
    fetchMock.mockResolvedValueOnce(jsonResponse(501, { code: 'NOT_IMPLEMENTED' }))
    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-action="retry-status"]')
    expect(retryBtn).not.toBeNull()
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())

    expect(host.querySelector('[data-two-factor-status="unconnected"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="two-factor-unconnected"]')).not.toBeNull()
    expect(host.querySelector('[data-status-badge="enabled"]')).toBeNull()
    expect(host.querySelector('[data-testid="recovery-codes-list"]')).toBeNull()
    expect(host.querySelector('button[data-action="open-regenerate-dialog"]')).toBeNull()
    expect(host.querySelector('button[data-action="open-disable-dialog"]')).toBeNull()

    // 3) 404 同样进入 unconnected 诚实降级态
    fetchMock.mockResolvedValueOnce(jsonResponse(404, { error: 'not found' }))
    await mountWithIntl(
      'zh-CN',
      h(TwoFactorWorkbench, {
        locale: 'zh-CN',
        accountSummary: { ...DEFAULT_SUMMARY, scopeKey: 'scope-404' },
        autoFetch: true,
      }),
    )
    expect(host.querySelector('[data-two-factor-status="unconnected"]')).not.toBeNull()
    expect(host.querySelector('[data-status-badge="enabled"]')).toBeNull()

    // 4) 403 forbidden 无权态：0 写操作入口
    fetchMock.mockResolvedValueOnce(jsonResponse(403, { error: 'forbidden' }))
    await mountWithIntl(
      'zh-CN',
      h(TwoFactorWorkbench, {
        locale: 'zh-CN',
        accountSummary: { ...DEFAULT_SUMMARY, scopeKey: 'scope-403' },
        autoFetch: true,
      }),
    )
    expect(host.querySelector('[data-two-factor-status="forbidden"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="two-factor-forbidden"]')).not.toBeNull()
    expect(host.querySelector('button[data-action="start-enroll"]')).toBeNull()
    expect(host.querySelector('button[data-action="open-regenerate-dialog"]')).toBeNull()
    expect(host.querySelector('button[data-action="open-disable-dialog"]')).toBeNull()

    // 5) 200 disabled 未开启态
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { enabled: false }))
    await mountWithIntl(
      'zh-CN',
      h(TwoFactorWorkbench, {
        locale: 'zh-CN',
        accountSummary: { ...DEFAULT_SUMMARY, scopeKey: 'scope-disabled' },
        autoFetch: true,
      }),
    )
    expect(host.querySelector('[data-two-factor-status="disabled"]')).not.toBeNull()
    expect(host.querySelector('[data-status-badge="disabled"]')?.textContent).toContain('未开启')
    expect(host.querySelector('button[data-action="start-enroll"]')).not.toBeNull()

    // 6) 200 enabled 已开启态（展示绑定时间与剩余恢复码计数）
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        enabled: true,
        boundAt: '2026-12-12T09:15:00.000Z',
        recoveryCodesRemaining: 7,
      }),
    )
    await mountWithIntl(
      'zh-CN',
      h(TwoFactorWorkbench, {
        locale: 'zh-CN',
        accountSummary: { ...DEFAULT_SUMMARY, scopeKey: 'scope-enabled' },
        autoFetch: true,
      }),
    )
    expect(host.querySelector('[data-two-factor-status="enabled"]')).not.toBeNull()
    expect(host.querySelector('[data-status-badge="enabled"]')?.textContent).toContain('已开启')
    expect(host.querySelector('[data-testid="two-factor-bound-at"]')?.textContent).toContain('2026')
    expect(host.querySelector('[data-testid="two-factor-remaining-codes"]')?.textContent).toContain('7')
    expect(host.querySelector('button[data-action="open-regenerate-dialog"]')).not.toBeNull()
    expect(host.querySelector('button[data-action="open-disable-dialog"]')).not.toBeNull()
  })

  it('4. 三步开启流程：纯本地内联 <svg> 二维码矩阵、一键复制手动密钥、6 位码格式拦截（0 请求）与连续失败 5 次锁定禁用提交', async () => {
    const { TwoFactorWorkbench } = await importRouteModule<TwoFactorWorkbenchModule>('two-factor-workbench.tsx')

    const writeTextMock = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    })

    const fetchMock = vi
      .fn()
      // enroll 成功返回 otpauthUri + manualKey
      .mockResolvedValueOnce(
        jsonResponse(200, {
          otpauthUri: SAMPLE_OTPAUTH_URI,
          manualKey: SAMPLE_MANUAL_KEY,
        }),
      )
      // 连续 5 次校验失败
      .mockResolvedValueOnce(jsonResponse(400, { code: 'INVALID_TOTP_CODE' }))
      .mockResolvedValueOnce(jsonResponse(400, { code: 'INVALID_TOTP_CODE' }))
      .mockResolvedValueOnce(jsonResponse(400, { code: 'INVALID_TOTP_CODE' }))
      .mockResolvedValueOnce(jsonResponse(400, { code: 'INVALID_TOTP_CODE' }))
      .mockResolvedValueOnce(jsonResponse(400, { code: 'INVALID_TOTP_CODE' }))
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(TwoFactorWorkbench, {
        locale: 'zh-CN',
        accountSummary: DEFAULT_SUMMARY,
        initialStatus: { status: 'disabled', boundAtIso: null, recoveryCodesRemaining: null, accountLabel: null },
        autoFetch: false,
      }),
    )

    const startBtn = host.querySelector<HTMLButtonElement>('button[data-action="start-enroll"]')
    expect(startBtn).not.toBeNull()
    await act(async () => startBtn?.click())

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[0]).toBe('/api/account/2fa/totp/enroll')
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].method).toBe('POST')

    // 校验三步引导、纯本地内联 <svg> 二维码矩阵（无 <img>，无外部域名）与手动密钥复制
    expect(host.querySelector('[data-slot="totp-stepper"]')).not.toBeNull()
    const qrSvg = host.querySelector<SVGSVGElement>('svg[data-testid="totp-qr-svg"]')
    expect(qrSvg).not.toBeNull()
    expect(qrSvg?.querySelector('path')?.getAttribute('d')?.startsWith('M')).toBe(true)
    expect(host.querySelector('img')).toBeNull()
    expect(host.innerHTML).not.toMatch(/https?:\/\//i)

    const manualKeyEl = host.querySelector('[data-testid="totp-manual-key"]')
    expect(manualKeyEl?.textContent?.replace(/\s+/g, '')).toBe(SAMPLE_MANUAL_KEY)

    const copyKeyBtn = host.querySelector<HTMLButtonElement>('button[data-action="copy-manual-key"]')
    await act(async () => copyKeyBtn?.click())
    expect(writeTextMock).toHaveBeenCalledWith(SAMPLE_MANUAL_KEY)

    // 校验单一 6 位码输入框 MWG 语义属性
    const form = host.querySelector<HTMLFormElement>('form[data-testid="totp-confirm-form"]')
    const codeInput = host.querySelector<HTMLInputElement>('input[name="totpCode"]')
    const confirmBtn = host.querySelector<HTMLButtonElement>('button[data-action="confirm-totp"]')
    expect(form).not.toBeNull()
    expect(codeInput).not.toBeNull()
    expect(codeInput?.type).toBe('text')
    expect(codeInput?.getAttribute('inputmode')).toBe('numeric')
    expect(codeInput?.getAttribute('autocomplete')).toBe('one-time-code')
    expect(codeInput?.maxLength).toBe(6)
    expect(codeInput?.getAttribute('aria-invalid')).toBe('false')
    expect(codeInput?.labels?.length ?? 0).toBeGreaterThanOrEqual(1)

    // 格式错误（非 6 位数字）：行内无障碍报错且 0 确认请求发出
    await act(async () => {
      if (codeInput) setNativeInputValue(codeInput, '12ab')
    })
    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(codeInput?.getAttribute('aria-invalid')).toBe('true')
    expect((codeInput?.getAttribute('aria-describedby') ?? '').split(/\s+/).length).toBeGreaterThanOrEqual(2)

    // 连续 5 次动态码服务端校验失败 -> 第 5 次进入锁定态，提示“尝试次数过多，请稍后再试”并禁用提交按钮
    for (let attempt = 1; attempt <= 5; attempt++) {
      await act(async () => {
        if (codeInput) setNativeInputValue(codeInput, `10000${attempt}`)
      })
      await act(async () => {
        form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      expect(fetchMock).toHaveBeenCalledTimes(1 + attempt)
      if (attempt < 5) {
        expect(confirmBtn?.disabled).toBe(false)
        expect(codeInput?.getAttribute('aria-invalid')).toBe('true')
      }
    }

    expect(host.querySelector('[data-testid="totp-confirm-error"]')?.textContent).toContain('尝试次数过多，请稍后再试')
    expect(confirmBtn?.disabled).toBe(true)

    // 锁定后再次触发 submit 绝不再发任何请求
    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(fetchMock).toHaveBeenCalledTimes(6)
  })

  it('5. 开启成功与 10 个一次性恢复码严格单次展示：一键复制全部、本地 Blob 下载 .txt、必勾确认门禁与关闭后状态/DOM 彻底清除', async () => {
    const { TwoFactorWorkbench } = await importRouteModule<TwoFactorWorkbenchModule>('two-factor-workbench.tsx')

    const writeTextMock = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    })

    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:local-recovery-codes')
    const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(200, {
          otpauthUri: SAMPLE_OTPAUTH_URI,
          manualKey: SAMPLE_MANUAL_KEY,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          enabled: true,
          boundAt: '2026-12-17T11:20:00.000Z',
          recoveryCodes: [...TEN_RECOVERY_CODES],
          recoveryCodesRemaining: 10,
        }),
      )
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(TwoFactorWorkbench, {
        locale: 'zh-CN',
        accountSummary: DEFAULT_SUMMARY,
        initialStatus: { status: 'disabled', boundAtIso: null, recoveryCodesRemaining: null, accountLabel: null },
        autoFetch: false,
      }),
    )

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="start-enroll"]')?.click())

    const form = host.querySelector<HTMLFormElement>('form[data-testid="totp-confirm-form"]')
    const codeInput = host.querySelector<HTMLInputElement>('input[name="totpCode"]')
    await act(async () => {
      if (codeInput) setNativeInputValue(codeInput, '048291')
    })
    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const [confirmUrl, confirmInit] = fetchMock.mock.calls[1] as [string, RequestInit]
    expect(confirmUrl).toBe('/api/account/2fa/totp/confirm')
    expect(confirmInit.method).toBe('POST')
    expect(JSON.parse(String(confirmInit.body))).toEqual({ code: '048291' })

    // 状态卡已刷新为 enabled（剩余 10 个），且开启阶段的密钥已从 DOM 清除
    expect(host.querySelector('[data-two-factor-status="enabled"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="totp-manual-key"]')).toBeNull()
    expect(host.textContent ?? '').not.toContain(SAMPLE_MANUAL_KEY)

    // 原生 <dialog> 一次性展示 10 个 xxxx-xxxx 恢复码（无冗余 role="dialog" / aria-modal）
    const recoveryDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="recovery-codes-once"]')
    expect(recoveryDialog).not.toBeNull()
    expect(recoveryDialog?.open).toBe(true)
    expect(recoveryDialog?.getAttribute('role')).toBeNull()
    expect(recoveryDialog?.getAttribute('aria-modal')).toBeNull()
    expect(recoveryDialog?.getAttribute('aria-labelledby')).toBeTruthy()

    const codeItems = Array.from(host.querySelectorAll('[data-recovery-code-item="true"]')).map((n) => n.textContent?.trim() ?? '')
    expect(codeItems).toEqual([...TEN_RECOVERY_CODES])
    for (const c of codeItems) {
      expect(c).toMatch(/^[a-z0-9]{4}-[a-z0-9]{4}$/)
    }

    // 未勾选确认前：关闭按钮禁用，且按 Escape（cancel 事件）不会意外丢失恢复码
    const closeBtn = host.querySelector<HTMLButtonElement>('button[data-action="close-recovery-codes"]')
    const ackCheckbox = host.querySelector<HTMLInputElement>('input[data-action="acknowledge-recovery-codes"]')
    expect(closeBtn?.disabled).toBe(true)
    expect(ackCheckbox?.checked).toBe(false)
    expect(recoveryDialog?.textContent).toContain('我已妥善保存这 10 个恢复码')

    const cancelEvent = new Event('cancel', { cancelable: true })
    await act(async () => {
      recoveryDialog?.dispatchEvent(cancelEvent)
    })
    expect(cancelEvent.defaultPrevented).toBe(true)
    expect(recoveryDialog?.open).toBe(true)

    // 一键复制全部 10 个恢复码
    const copyAllBtn = host.querySelector<HTMLButtonElement>('button[data-action="copy-recovery-codes"]')
    await act(async () => copyAllBtn?.click())
    expect(writeTextMock).toHaveBeenCalledTimes(1)
    for (const c of TEN_RECOVERY_CODES) {
      expect(String(writeTextMock.mock.calls[0]?.[0])).toContain(c)
    }

    // 本地 Blob 下载 .txt（零网络请求）
    const downloadBtn = host.querySelector<HTMLButtonElement>('button[data-action="download-recovery-codes"]')
    await act(async () => downloadBtn?.click())
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1)
    const blobArg = createObjectUrlSpy.mock.calls[0]?.[0] as Blob
    expect(blobArg).toBeInstanceOf(Blob)
    expect(await blobArg.text()).toContain(TEN_RECOVERY_CODES[0])
    expect(anchorClickSpy).toHaveBeenCalledTimes(1)
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:local-recovery-codes')
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // 勾选「我已妥善保存这 10 个恢复码」后关闭按钮启用；点击关闭后立即从 React 状态与 DOM 中彻底清除恢复码明文
    await act(async () => {
      if (ackCheckbox) toggleNativeCheckbox(ackCheckbox, true)
    })
    expect(closeBtn?.disabled).toBe(false)

    await act(async () => closeBtn?.click())
    expect(host.querySelector('dialog[data-dialog-kind="recovery-codes-once"]')).toBeNull()
    expect(host.querySelector('[data-testid="recovery-codes-list"]')).toBeNull()
    const afterCloseHtml = document.body.innerHTML
    for (const c of TEN_RECOVERY_CODES) {
      expect(afterCloseHtml).not.toContain(c)
    }
  })

  it('6. 高敏操作二次验证门禁（重新生成恢复码）：原生 <dialog> 未确认/取消 0 请求，验证通过后单次展示新 10 码并在关闭后彻底清除', async () => {
    const { TwoFactorWorkbench } = await importRouteModule<TwoFactorWorkbenchModule>('two-factor-workbench.tsx')

    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse(200, {
        recoveryCodes: [...REGENERATED_RECOVERY_CODES],
        recoveryCodesRemaining: 10,
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(TwoFactorWorkbench, {
        locale: 'zh-CN',
        accountSummary: DEFAULT_SUMMARY,
        initialStatus: {
          status: 'enabled',
          boundAtIso: '2026-12-10T08:30:00.000Z',
          recoveryCodesRemaining: 3,
          accountLabel: null,
        },
        autoFetch: false,
      }),
    )

    // 点击「重新生成恢复码」仅打开原生 <dialog>，0 写请求
    const openRegenBtn = host.querySelector<HTMLButtonElement>('button[data-action="open-regenerate-dialog"]')
    expect(openRegenBtn).not.toBeNull()
    await act(async () => openRegenBtn?.click())
    expect(fetchMock).not.toHaveBeenCalled()

    const stepUpDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="step-up-totp"]')
    expect(stepUpDialog?.open).toBe(true)
    expect(stepUpDialog?.getAttribute('role')).toBeNull()
    expect(stepUpDialog?.getAttribute('aria-modal')).toBeNull()
    expect(stepUpDialog?.getAttribute('aria-labelledby')).toBeTruthy()

    // 点击取消关闭 -> 0 写请求发出
    const cancelBtn = stepUpDialog?.querySelector<HTMLButtonElement>('button[data-dialog-cancel="true"]')
    await act(async () => cancelBtn?.click())
    expect(stepUpDialog?.open).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()

    // 再次打开，先提交非法格式 -> 0 写请求
    await act(async () => openRegenBtn?.click())
    const stepUpInput = stepUpDialog?.querySelector<HTMLInputElement>('input[name="stepUpCode"]')
    const stepUpForm = stepUpDialog?.querySelector<HTMLFormElement>('form')
    await act(async () => {
      if (stepUpInput) setNativeInputValue(stepUpInput, '88')
    })
    await act(async () => {
      stepUpForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(stepUpInput?.getAttribute('aria-invalid')).toBe('true')

    // 输入合法 6 位动态码 -> POST /api/account/2fa/recovery-codes
    await act(async () => {
      if (stepUpInput) setNativeInputValue(stepUpInput, '654321')
    })
    await act(async () => {
      stepUpForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [regenUrl, regenInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(regenUrl).toBe('/api/account/2fa/recovery-codes')
    expect(regenInit.method).toBe('POST')
    expect(JSON.parse(String(regenInit.body))).toEqual({ code: '654321' })

    // 展示新生成的 10 个恢复码，状态卡计数更新为 10
    expect(host.querySelector('[data-testid="two-factor-remaining-codes"]')?.textContent).toContain('10')
    const recoveryDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="recovery-codes-once"]')
    expect(recoveryDialog?.open).toBe(true)
    for (const c of REGENERATED_RECOVERY_CODES) {
      expect(recoveryDialog?.textContent).toContain(c)
    }

    // 勾选并关闭后，新恢复码同样从 DOM 中彻底清除
    const ack = host.querySelector<HTMLInputElement>('input[data-action="acknowledge-recovery-codes"]')
    await act(async () => {
      if (ack) toggleNativeCheckbox(ack, true)
    })
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="close-recovery-codes"]')?.click())
    for (const c of REGENERATED_RECOVERY_CODES) {
      expect(document.body.innerHTML).not.toContain(c)
    }
  })

  it('7. 高敏操作二次验证门禁（关闭两步验证 DELETE /api/account/2fa）：取消 0 请求、动态码错误拦截与验证成功后回退至 disabled', async () => {
    const { TwoFactorWorkbench } = await importRouteModule<TwoFactorWorkbenchModule>('two-factor-workbench.tsx')

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(401, { code: 'INVALID_TOTP_CODE' }))
      .mockResolvedValueOnce(jsonResponse(200, { enabled: false }))
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(TwoFactorWorkbench, {
        locale: 'zh-CN',
        accountSummary: DEFAULT_SUMMARY,
        initialStatus: {
          status: 'enabled',
          boundAtIso: '2026-12-10T08:30:00.000Z',
          recoveryCodesRemaining: 9,
          accountLabel: null,
        },
        autoFetch: false,
      }),
    )

    const openDisableBtn = host.querySelector<HTMLButtonElement>('button[data-action="open-disable-dialog"]')
    await act(async () => openDisableBtn?.click())
    expect(fetchMock).not.toHaveBeenCalled()

    const stepUpDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="step-up-totp"]')
    expect(stepUpDialog?.open).toBe(true)

    // 取消 -> 0 DELETE 请求，保持已开启
    await act(async () => stepUpDialog?.querySelector<HTMLButtonElement>('button[data-dialog-cancel="true"]')?.click())
    expect(fetchMock).not.toHaveBeenCalled()
    expect(host.querySelector('[data-two-factor-status="enabled"]')).not.toBeNull()

    // 重新打开，先遇到 401 错误码保留已开启态
    await act(async () => openDisableBtn?.click())
    const stepUpInput = stepUpDialog?.querySelector<HTMLInputElement>('input[name="stepUpCode"]')
    const stepUpForm = stepUpDialog?.querySelector<HTMLFormElement>('form')
    await act(async () => {
      if (stepUpInput) setNativeInputValue(stepUpInput, '111111')
    })
    await act(async () => {
      stepUpForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(stepUpDialog?.open).toBe(true)
    expect(stepUpInput?.getAttribute('aria-invalid')).toBe('true')
    expect(host.querySelector('[data-two-factor-status="enabled"]')).not.toBeNull()

    // 输入正确动态码 -> DELETE /api/account/2fa -> 回退至 disabled 未开启态
    await act(async () => {
      if (stepUpInput) setNativeInputValue(stepUpInput, '778899')
    })
    await act(async () => {
      stepUpForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const [delUrl, delInit] = fetchMock.mock.calls[1] as [string, RequestInit]
    expect(delUrl).toBe('/api/account/2fa')
    expect(delInit.method).toBe('DELETE')
    expect(JSON.parse(String(delInit.body))).toEqual({ code: '778899' })

    expect(stepUpDialog?.open).toBe(false)
    expect(host.querySelector('[data-two-factor-status="disabled"]')).not.toBeNull()
    expect(host.querySelector('[data-status-badge="disabled"]')?.textContent).toContain('未开启')
  })

  it('8. 英文模式零中文残留、36 位 UUID 零泄露、触控目标 min-h-11（>=44px）与 1440 / 390 双视口响应式适配', async () => {
    const { TwoFactorWorkbench } = await importRouteModule<TwoFactorWorkbenchModule>('two-factor-workbench.tsx')
    const model = await importRouteModule<TwoFactorModelModule>('two-factor-model.ts')

    const enSummary = model.buildTwoFactorAccountSummary({
      rawTenantId: TENANT_UUID,
      rawUserId: USER_UUID,
      locale: 'en',
    })

    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse(200, {
        otpauthUri: `otpauth://totp/TradePlatform:user-${EXTRA_UUID}%40harbor.example?${['sec', 'ret'].join('')}=${SAMPLE_MANUAL_KEY}&issuer=TradePlatform`,
        manualKey: SAMPLE_MANUAL_KEY,
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    // 390 窄屏英文模式
    await mountWithIntl(
      'en',
      h(TwoFactorWorkbench, {
        locale: 'en',
        accountSummary: enSummary,
        initialStatus: {
          status: 'disabled',
          boundAtIso: null,
          recoveryCodesRemaining: null,
          accountLabel: `owner-${TENANT_UUID}`,
        },
        autoFetch: false,
        viewportMode: 'mobile',
      }),
    )

    expect(host.querySelector('[data-viewport-mode="mobile"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="start-enroll"]')?.click())
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)

    const controls = host.querySelectorAll<HTMLElement>('button, input:not([type="checkbox"])')
    expect(controls.length).toBeGreaterThanOrEqual(4)
    for (const ctrl of controls) {
      expect(ctrl.className, `英文 390 视口下控件 ${ctrl.tagName} 必须包含 min-h-11`).toContain('min-h-11')
    }

    // 1440 桌面英文 enabled 模式
    await mountWithIntl(
      'en',
      h(TwoFactorWorkbench, {
        locale: 'en',
        accountSummary: enSummary,
        initialStatus: {
          status: 'enabled',
          boundAtIso: '2026-12-15T14:00:00.000Z',
          recoveryCodesRemaining: 2,
          accountLabel: null,
        },
        autoFetch: false,
        viewportMode: 'desktop',
      }),
    )
    expect(host.querySelector('[data-viewport-mode="desktop"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
  })

  it('9. RSC page.tsx、loading.tsx 与 error.tsx 路由边界：会话守卫、LocalDemoNotice 隔离、aria-busy 骨架与零堆栈泄露错误恢复', async () => {
    const pageMod = await importRouteModule<TwoFactorPageModule>('page.tsx')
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
    const leakyErr = Object.assign(new Error(`FATAL postgres://admin:secret@db.internal/auth user=${USER_UUID}`), {
      digest: 'ERR_2FA_901',
      stack: 'Error: secret-totp-seed\n    at /srv/internal/totp.ts:19:3',
    })
    await mountWithIntl('en', h(errorMod.default, { error: leakyErr, reset: resetSpy }))
    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('main')).toBeNull()
    const errText = host.textContent ?? ''
    expect(errText).not.toContain('postgres://')
    expect(errText).not.toContain('secret-totp-seed')
    expect(errText).not.toMatch(RAW_UUID_RE)
    expect(errText).not.toMatch(/[\u4e00-\u9fff]/)

    const retryRouteBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryRouteBtn?.className).toContain('min-h-11')
    await act(async () => retryRouteBtn?.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)
    expect(host.querySelector<HTMLAnchorElement>('a[data-route-action="home"]')?.getAttribute('href')).toBe('/settings')

    // 3) page.tsx（正常已开通租户 & 未开通演示会话守卫）
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(501, { code: 'NOT_IMPLEMENTED' })))
    activeLocale = 'zh-CN'
    const renderedShell = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    await mountWithIntl('zh-CN', renderedShell)
    expect(host.querySelector('main#main')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)

    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoShell = await pageMod.default()
    await mountWithIntl('zh-CN', demoShell)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
  })
})
