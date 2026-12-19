// @vitest-environment happy-dom
// ADM-SIGNUP-VERIFY-TENANT 独立验收锁测（J2-03 TDD 先行 · P0）：
// 1. 独占物理路径、公开路由 currentSession()、Tokens v2 零硬编码色值与 zh-CN/en 双语 100% 递归对称及可见文案卫生；
// 2. loading.tsx 与 error.tsx 边界无障碍语义（aria-busy、motion-reduce:animate-none、role="alert"、min-h-11 重试、零敏感堆栈泄露）；
// 3. 公开开户入口 /signup 与 URL handoff 令牌净化（防 36 位原始 UUID 与 XSS 注入）；
// 4. 发信通道诚实守卫：生产档位未接入时发送验证码按钮严格 disabled 并显示“发信通道未接入”，本机开发档位返回 devCode 时诚实标注开发态验证码；
// 5. 开户邮箱 6 位验证码发送、过期态提示与冷却倒计时结束后重发闭环；
// 6. 工作区名称必填与子域 slug 严格正则校验（^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$、禁保留词 admin/api/www/ops 与连续 --）；
// 7. 必签协议台账逐份勾选硬门禁（正文未定稿诚实显示版本号+待定稿说明，未勾全部必签协议时提交按钮严格 disabled 且 0 写请求）；
// 8. 建租户事务进度（role="status" + aria-live="polite"）、36 位 UUID 全量脱敏与成功后跳转 /onboarding 开通向导；
// 9. 风控拒绝脱敏安全态（仅展示中性原因类别与人工复核通道，零内部规则编号/阈值/指纹分数泄漏）与同设备 24h 第 4 次开户被拒限次拦截；
// 10. 404/501 后端未接入诚实态、500 可重试态、英文零中文混排及 1440/390 单栏响应式 min-h-11 触控目标核验。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { currentSessionMock, requireSessionMock } = vi.hoisted(() => ({
  currentSessionMock: vi.fn(),
  requireSessionMock: vi.fn(),
}))

vi.mock('@/server/session', () => ({
  currentSession: currentSessionMock,
  requireSession: requireSessionMock,
}))

let activeLocale: EnabledAdminLocale = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => activeLocale,
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const SIGNUP_DIR = resolve(HERE, '../src/app/signup')

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_TENANT_UUID = '11111111-2222-4333-8444-555555555555'
const RAW_OWNER_UUID = '22222222-3333-4444-8555-666666666666'
const RAW_CHALLENGE_UUID = '33333333-4444-4555-8666-777777777777'

type SignupMailTransportMode = 'connected' | 'local_dev' | 'production_unconfigured'
type SignupLegalDocKind = 'TERMS' | 'PRIVACY' | 'ACCEPTABLE_USE' | 'DPA'
type SlugValidationErrorKind = 'empty' | 'reserved' | 'double_hyphen' | 'invalid_format'

interface SignupLegalDocVersion {
  readonly kind: SignupLegalDocKind
  readonly version: string
  readonly required: boolean
  readonly finalized: boolean
  readonly documentUrl: string | null
}

interface SignupHandoffContext {
  readonly handoffToken: string | null
  readonly handoffRef: string | null
  readonly inviteCode: string | null
  readonly hadUnsafeParam: boolean
}

type SlugValidationResult = { readonly ok: true; readonly slug: string } | { readonly ok: false; readonly reason: SlugValidationErrorKind }

interface SignupModelModule {
  readonly WORKSPACE_SLUG_RE: RegExp
  readonly RESERVED_WORKSPACE_SLUGS: readonly string[]
  readonly DEFAULT_SIGNUP_LEGAL_LEDGER: readonly SignupLegalDocVersion[]
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuid: (value: string, fallbackPrefix?: string) => string
  readonly isSafeHandoffToken: (candidate: unknown) => candidate is string
  readonly parseSignupHandoffParams: (rawSearchParams: Record<string, string | string[] | undefined> | null | undefined) => SignupHandoffContext
  readonly resolveSignupMailTransportMode: (env?: Readonly<Record<string, string | undefined>>) => SignupMailTransportMode
  readonly isValidSignupEmail: (value: string) => boolean
  readonly isValidEmailVerificationCode: (value: string) => boolean
  readonly isValidWorkspaceName: (value: string) => boolean
  readonly validateWorkspaceSlug: (raw: string) => SlugValidationResult
  readonly areAllRequiredAgreementsAccepted: (ledger: readonly SignupLegalDocVersion[], acceptedKinds: ReadonlySet<SignupLegalDocKind>) => boolean
  readonly sanitizeOnboardingPath: (raw: unknown) => string
}

interface SignupWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly handoff?: SignupHandoffContext
  readonly mailTransportMode?: SignupMailTransportMode
  readonly siteDomain?: string
  readonly hasSession?: boolean
  readonly initialLegalLedger?: readonly SignupLegalDocVersion[]
}

interface SignupPageModule {
  readonly default: (props: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) => Promise<ReactElement>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function loadSignupModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(SIGNUP_DIR, fileName))) as T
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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function setInputValue(input: HTMLInputElement, nextValue: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, nextValue)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function toggleCheckbox(checkbox: HTMLInputElement) {
  checkbox.click()
}

describe('ADM-SIGNUP-VERIFY-TENANT · 公开开户邮箱验证、协议勾选与建租户工作台', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    currentSessionMock.mockReset()
    requireSessionMock.mockReset()
    currentSessionMock.mockResolvedValue(null)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    vi.useRealTimers()
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  async function mountWithIntl(locale: EnabledAdminLocale, node: ReactNode) {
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

  it('1. 独占路径文件齐备、公开路由使用 currentSession()、Tokens v2 零硬编码色值且双语 JSON 100% 递归对称零内部代号', () => {
    const requiredFiles = ['page.tsx', 'loading.tsx', 'error.tsx', 'signup-model.ts', 'signup-workbench.tsx', 'messages.zh-CN.json', 'messages.en.json']
    for (const file of requiredFiles) {
      expect(existsSync(join(SIGNUP_DIR, file)), `缺少文件 apps/admin/src/app/signup/${file}`).toBe(true)
    }

    const pageSrc = readFileSync(join(SIGNUP_DIR, 'page.tsx'), 'utf8')
    expect(pageSrc).toContain('currentSession')
    expect(pageSrc).not.toContain('requireSession')
    expect(pageSrc).toContain('id="main"')
    expect(pageSrc).toContain('bg-canvas')

    const modelSrc = readFileSync(join(SIGNUP_DIR, 'signup-model.ts'), 'utf8').trimStart()
    expect(modelSrc.startsWith("'use client'") || modelSrc.startsWith('"use client"')).toBe(false)

    const errorSrc = readFileSync(join(SIGNUP_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const rawPaletteRe =
      /\b(?:bg|text|border|ring|stroke|fill)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:\d{2,3})\b/
    for (const entry of readdirSync(SIGNUP_DIR)) {
      if (!entry.endsWith('.ts') && !entry.endsWith('.tsx')) continue
      const codeOnly = stripComments(readFileSync(join(SIGNUP_DIR, entry), 'utf8'))
      expect(codeOnly, `${entry} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(codeOnly, `${entry} 禁止硬编码 rgb/hsl 函数`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(codeOnly, `${entry} 禁止原始 Tailwind 色板类`).not.toMatch(rawPaletteRe)
      expect(codeOnly, `${entry} 禁止任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(SIGNUP_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(SIGNUP_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    const forbiddenLeakRe =
      /\b(?:UI-AU-05b?|B-008|B-010|A1-0[1-9]|A1-1[0-9]|F01|badreg|deniedrisk|badinvite|signupcode|L02|L08|L09|L12|R3|I1|O11)\b|不展示写死假数|本地预览模拟|就绪（模拟）|本地接管演练|本地草稿演练|绝不展示虚构成功率|原型演示/i

    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `en:${k} 不得为空`).not.toBe('')
      expect(v, `en:${k} 禁止残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `en:${k} 禁止泄露内部代号`).not.toMatch(forbiddenLeakRe)
    }
    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `zh-CN:${k} 不得为空`).not.toBe('')
      expect(v, `zh-CN:${k} 禁止泄露内部代号`).not.toMatch(forbiddenLeakRe)
    }
  })

  it.each(['zh-CN', 'en'] as const)('2. %s · loading.tsx 与 error.tsx 满足无障碍骨架屏、重试焦点与零错误堆栈泄漏', async (locale) => {
    const loadingMod = await loadSignupModule<{ default: ComponentType }>('loading.tsx')
    await mountWithIntl(locale, h(loadingMod.default))

    const loadingRegion = host.querySelector<HTMLElement>('[data-route-state="loading"]')
    expect(loadingRegion).not.toBeNull()
    expect(loadingRegion?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    const errorMod = await loadSignupModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')
    const reset = vi.fn()
    const secretErr = Object.assign(new Error('FATAL postgres://admin:topsecret@10.0.0.8/platform INSERT INTO tenant'), {
      digest: 'SIGNUP_ERR_771',
      stack: 'Error: internal-signup-frame\n    at /srv/admin/signup.ts:19:4',
    })
    await mountWithIntl(locale, h(errorMod.default, { error: secretErr, reset }))

    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('main')).toBeNull()
    expect(host.textContent).not.toContain('postgres://')
    expect(host.textContent).not.toContain('internal-signup-frame')
    expect(host.textContent).not.toContain('INSERT INTO tenant')

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(reset).toHaveBeenCalledTimes(1)
  })

  it('3. 公开路由 /signup 未登录可访问，且严格净化 URL handoff 参数防原始 36 位 UUID 与 XSS 注入', async () => {
    const model = await loadSignupModule<SignupModelModule>('signup-model.ts')
    const pageMod = await loadSignupModule<SignupPageModule>('page.tsx')

    expect(model.isSafeHandoffToken('ho_valid_token_9f8e7d6c5b4a')).toBe(true)
    expect(model.isSafeHandoffToken(RAW_TENANT_UUID)).toBe(false)
    expect(model.isSafeHandoffToken('<script>alert(1)</script>')).toBe(false)
    expect(model.isSafeHandoffToken('short')).toBe(false)

    const sanitizedUuid = model.parseSignupHandoffParams({ handoff: RAW_TENANT_UUID })
    expect(sanitizedUuid.handoffToken).toBeNull()
    expect(sanitizedUuid.hadUnsafeParam).toBe(true)

    const sanitizedXss = model.parseSignupHandoffParams({ handoff: '"><img src=x onerror=alert(1)>' })
    expect(sanitizedXss.handoffToken).toBeNull()
    expect(sanitizedXss.hadUnsafeParam).toBe(true)

    vi.stubEnv('APP_PROFILE', 'local')
    currentSessionMock.mockResolvedValueOnce(null)

    const unsafePageEl = await pageMod.default({
      searchParams: Promise.resolve({
        handoff: `${RAW_TENANT_UUID}<script>evil()</script>`,
      }),
    })
    await mountWithIntl('zh-CN', unsafePageEl)

    expect(requireSessionMock).not.toHaveBeenCalled()
    expect(currentSessionMock).toHaveBeenCalledTimes(1)
    expect(host.querySelector('main#main')).not.toBeNull()
    expect(host.querySelector('[data-handoff-status="sanitized"]')).not.toBeNull()
    expect(host.innerHTML).not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toContain('<script>')
    expect(host.textContent).not.toContain('evil()')

    const validPageEl = await pageMod.default({
      searchParams: Promise.resolve({
        handoff: 'ho_invite_session_20261216_safe',
        invite: 'INV-2026-ACME',
      }),
    })
    await mountWithIntl('zh-CN', validPageEl)
    expect(host.querySelector('[data-handoff-status="verified"]')).not.toBeNull()
    expect(host.textContent).toContain('HO-')
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('4. 发信通道诚实守卫：生产档位未接入时发送按钮严格 disabled 并显示“发信通道未接入”；本机开发档位返回 devCode 时清晰标注开发态验证码', async () => {
    const model = await loadSignupModule<SignupModelModule>('signup-model.ts')
    const { SignupWorkbench } = await loadSignupModule<{ SignupWorkbench: ComponentType<SignupWorkbenchProps> }>('signup-workbench.tsx')

    expect(model.resolveSignupMailTransportMode({ APP_PROFILE: 'production' })).toBe('production_unconfigured')
    expect(model.resolveSignupMailTransportMode({ APP_PROFILE: 'staging' })).toBe('production_unconfigured')
    expect(model.resolveSignupMailTransportMode({ APP_PROFILE: 'local' })).toBe('local_dev')
    expect(
      model.resolveSignupMailTransportMode({
        APP_PROFILE: 'production',
        AWS_SES_REGION: 'ap-southeast-1',
        AWS_SES_ACCESS_KEY_ID: 'ses_key_configured',
        AWS_SES_SECRET_ACCESS_KEY: 'ses_secret_configured',
      }),
    ).toBe('connected')

    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    // 生产档位且发信未接入 -> 按钮严格 disabled，诚实显示“发信通道未接入”，0 请求
    await mountWithIntl('zh-CN', h(SignupWorkbench, { locale: 'zh-CN', mailTransportMode: 'production_unconfigured' }))
    const unconfiguredBanner = host.querySelector<HTMLElement>('[data-mail-status="unconfigured"]')
    expect(unconfiguredBanner).not.toBeNull()
    expect(unconfiguredBanner?.textContent).toContain('发信通道未接入')

    const sendBtnProd = host.querySelector<HTMLButtonElement>('button[data-action="send-email-code"]')
    expect(sendBtnProd).not.toBeNull()
    expect(sendBtnProd?.disabled).toBe(true)
    await act(async () => sendBtnProd?.click())
    expect(fetchMock).not.toHaveBeenCalled()

    // 本机开发档位且返回 devCode -> 诚实显示开发态验证码，绝不伪造“真实邮件已送达”
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        challengeId: RAW_CHALLENGE_UUID,
        devCode: '638291',
        expiresInSec: 300,
        cooldownSec: 0,
      }),
    )

    await mountWithIntl('zh-CN', h(SignupWorkbench, { locale: 'zh-CN', mailTransportMode: 'local_dev' }))
    const emailInput = host.querySelector<HTMLInputElement>('input[name="email"]')
    expect(emailInput).not.toBeNull()
    await act(async () => setInputValue(emailInput as HTMLInputElement, 'founder@acme-lighting.com'))

    const sendBtnLocal = host.querySelector<HTMLButtonElement>('button[data-action="send-email-code"]')
    expect(sendBtnLocal?.disabled).toBe(false)
    await act(async () => sendBtnLocal?.click())

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/signup/email-code')

    const devCodeBanner = host.querySelector<HTMLElement>('[data-mail-status="local-dev-code"]')
    expect(devCodeBanner).not.toBeNull()
    expect(devCodeBanner?.textContent).toContain('638291')
    expect(host.querySelector('[data-mail-status="sent"]')).toBeNull()
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('5. 开户邮箱 6 位验证码过期态与冷却倒计时结束后重发闭环', async () => {
    vi.useFakeTimers()
    const { SignupWorkbench } = await loadSignupModule<{ SignupWorkbench: ComponentType<SignupWorkbenchProps> }>('signup-workbench.tsx')

    const fetchMock = vi
      .fn()
      // 第一次发送验证码：返回 30s 冷却
      .mockResolvedValueOnce(
        jsonResponse({
          challengeId: 'chg_round_1',
          mailSent: true,
          expiresInSec: 60,
          cooldownSec: 30,
        }),
      )
      // 第一次提交建租户：后端判定验证码已过期 (410 code_expired)
      .mockResolvedValueOnce(jsonResponse({ code: 'code_expired' }, 410))
      // 冷却结束后点击重发验证码
      .mockResolvedValueOnce(
        jsonResponse({
          challengeId: 'chg_round_2',
          devCode: '914027',
          expiresInSec: 300,
          cooldownSec: 60,
        }),
      )
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl('zh-CN', h(SignupWorkbench, { locale: 'zh-CN', mailTransportMode: 'local_dev' }))

    await act(async () => {
      setInputValue(host.querySelector('input[name="email"]') as HTMLInputElement, 'owner@bright-tools.com')
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="send-email-code"]')?.click()
    })

    // 冷却期内重发按钮严格禁用
    const resendDuringCooldown = host.querySelector<HTMLButtonElement>('button[data-action="resend-email-code"]')
    expect(resendDuringCooldown).not.toBeNull()
    expect(resendDuringCooldown?.disabled).toBe(true)

    // 填写其余合法字段并勾选全部协议，触发提交以遇到验证码已过期响应
    await act(async () => {
      setInputValue(host.querySelector('input[name="code"]') as HTMLInputElement, '123456')
      setInputValue(host.querySelector('input[name="workspaceName"]') as HTMLInputElement, 'Bright Tools Ltd.')
      setInputValue(host.querySelector('input[name="workspaceSlug"]') as HTMLInputElement, 'bright-tools')
      for (const box of host.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-legal-checkbox]')) {
        toggleCheckbox(box)
      }
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="complete-signup"]')?.click()
    })

    const expiredNotice = host.querySelector<HTMLElement>('[data-signup-notice="code-expired"]')
    expect(expiredNotice).not.toBeNull()
    expect(expiredNotice?.getAttribute('role')).toBe('alert')

    // 推进 30 秒冷却时间后重发按钮解锁
    await act(async () => {
      vi.advanceTimersByTime(30_000)
    })
    const resendAfterCooldown = host.querySelector<HTMLButtonElement>('button[data-action="resend-email-code"]')
    expect(resendAfterCooldown?.disabled).toBe(false)

    await act(async () => {
      resendAfterCooldown?.click()
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(fetchMock.mock.calls[2]?.[0]).toBe('/api/signup/email-code')
    expect(host.querySelector('[data-signup-notice="code-expired"]')).toBeNull()
    expect(host.querySelector('[data-mail-status="local-dev-code"]')?.textContent).toContain('914027')
  })

  it('6. 工作区名称必填与子域 slug 正则校验（禁保留词 admin/api/www/ops 与连续 --）拦截非法提交', async () => {
    const model = await loadSignupModule<SignupModelModule>('signup-model.ts')
    const { SignupWorkbench } = await loadSignupModule<{ SignupWorkbench: ComponentType<SignupWorkbenchProps> }>('signup-workbench.tsx')

    expect(model.validateWorkspaceSlug('')).toEqual({ ok: false, reason: 'empty' })
    for (const reserved of ['admin', 'api', 'www', 'ops', 'ADMIN', 'WWW']) {
      expect(model.validateWorkspaceSlug(reserved), `保留词 ${reserved} 必须拦截`).toEqual({ ok: false, reason: 'reserved' })
    }
    expect(model.validateWorkspaceSlug('acme--export')).toEqual({ ok: false, reason: 'double_hyphen' })
    for (const malformed of ['ab', '-acme', 'acme-', 'AcmeExport', 'acme_export', 'a'.repeat(33)]) {
      expect(model.validateWorkspaceSlug(malformed), `非法格式 ${malformed} 必须拦截`).toEqual({
        ok: false,
        reason: 'invalid_format',
      })
    }
    expect(model.validateWorkspaceSlug('acme-export-2026')).toEqual({ ok: true, slug: 'acme-export-2026' })

    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        challengeId: 'chg_slug_test',
        devCode: '222333',
        expiresInSec: 300,
        cooldownSec: 0,
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl('zh-CN', h(SignupWorkbench, { locale: 'zh-CN', mailTransportMode: 'local_dev' }))
    await act(async () => {
      setInputValue(host.querySelector('input[name="email"]') as HTMLInputElement, 'ceo@acme.com')
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="send-email-code"]')?.click()
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // 勾选全部协议、填好验证码与工作区名，但填保留词 slug = "admin"
    const slugInput = host.querySelector<HTMLInputElement>('input[name="workspaceSlug"]') as HTMLInputElement
    await act(async () => {
      setInputValue(host.querySelector('input[name="code"]') as HTMLInputElement, '222333')
      setInputValue(host.querySelector('input[name="workspaceName"]') as HTMLInputElement, 'Acme Industrial')
      setInputValue(slugInput, 'admin')
      for (const box of host.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-legal-checkbox]')) {
        toggleCheckbox(box)
      }
    })

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="complete-signup"]')?.click()
    })
    // 严格 0 次 /api/signup/complete 请求发出，且焦点定位至非法 slug 输入框
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(slugInput.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(slugInput)

    // 改为连续连字符 acme--industrial 仍被拦截
    await act(async () => {
      setInputValue(slugInput, 'acme--industrial')
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="complete-signup"]')?.click()
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(slugInput.getAttribute('aria-invalid')).toBe('true')
  })

  it('7. 必签协议逐份勾选硬门禁：正文未定稿诚实显示版本号+待定稿说明，未勾全部必签协议时按钮严格 disabled 且 0 写请求', async () => {
    const { SignupWorkbench } = await loadSignupModule<{ SignupWorkbench: ComponentType<SignupWorkbenchProps> }>('signup-workbench.tsx')

    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        challengeId: 'chg_legal_gate',
        devCode: '778899',
        expiresInSec: 300,
        cooldownSec: 0,
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl('zh-CN', h(SignupWorkbench, { locale: 'zh-CN', mailTransportMode: 'local_dev' }))

    // 发送验证码并填妥全部表单输入
    await act(async () => {
      setInputValue(host.querySelector('input[name="email"]') as HTMLInputElement, 'legal@acme-machinery.com')
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="send-email-code"]')?.click()
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await act(async () => {
      setInputValue(host.querySelector('input[name="code"]') as HTMLInputElement, '778899')
      setInputValue(host.querySelector('input[name="workspaceName"]') as HTMLInputElement, 'Acme Machinery Co.')
      setInputValue(host.querySelector('input[name="workspaceSlug"]') as HTMLInputElement, 'acme-machinery')
    })

    const checkboxes = Array.from(host.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-legal-checkbox]'))
    expect(checkboxes.length).toBeGreaterThanOrEqual(3)

    // 正文未定稿诚实展示版本号与待定稿标签
    const pendingTags = host.querySelectorAll('[data-legal-finalized="false"]')
    expect(pendingTags.length).toBe(checkboxes.length)
    expect(host.textContent).toContain('v2.0')

    const submitBtn = host.querySelector<HTMLButtonElement>('button[data-action="complete-signup"]') as HTMLButtonElement
    const formEl = host.querySelector<HTMLFormElement>('form') as HTMLFormElement

    // 初始 0 项勾选：按钮 disabled，强行触发 submit 事件也 0 次 complete 请求
    expect(submitBtn.disabled).toBe(true)
    await act(async () => {
      submitBtn.click()
      formEl.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // 仅勾选前 N-1 份协议，留最后 1 份未勾：按钮仍然严格 disabled 且提交 0 请求
    for (let i = 0; i < checkboxes.length - 1; i += 1) {
      await act(async () => toggleCheckbox(checkboxes[i] as HTMLInputElement))
      expect(submitBtn.disabled).toBe(true)
    }
    await act(async () => {
      submitBtn.click()
      formEl.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // 勾选最后 1 份必签协议后按钮立即解锁
    await act(async () => toggleCheckbox(checkboxes[checkboxes.length - 1] as HTMLInputElement))
    expect(submitBtn.disabled).toBe(false)
  })

  it('8. 建租户事务进度（role="status" + aria-live="polite"）、36 位 UUID 脱敏与成功后前往 /onboarding 开通向导', async () => {
    const { SignupWorkbench } = await loadSignupModule<{ SignupWorkbench: ComponentType<SignupWorkbenchProps> }>('signup-workbench.tsx')

    let resolveComplete!: (res: Response) => void
    const completePromise = new Promise<Response>((resolve) => {
      resolveComplete = resolve
    })

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          challengeId: RAW_CHALLENGE_UUID,
          devCode: '516273',
          expiresInSec: 300,
          cooldownSec: 0,
        }),
      )
      .mockImplementationOnce(() => completePromise)
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(SignupWorkbench, {
        locale: 'zh-CN',
        mailTransportMode: 'local_dev',
        siteDomain: 'sites.localhost',
        handoff: {
          handoffToken: 'ho_safe_handoff_token_2026',
          handoffRef: 'HO-2026OK',
          inviteCode: 'INV-ACME88',
          hadUnsafeParam: false,
        },
      }),
    )

    await act(async () => {
      setInputValue(host.querySelector('input[name="email"]') as HTMLInputElement, 'founder@zenith-solar.com')
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="send-email-code"]')?.click()
    })

    await act(async () => {
      setInputValue(host.querySelector('input[name="code"]') as HTMLInputElement, '516273')
      setInputValue(host.querySelector('input[name="workspaceName"]') as HTMLInputElement, 'Zenith Solar Tech')
      setInputValue(host.querySelector('input[name="workspaceSlug"]') as HTMLInputElement, 'zenith-solar')
      for (const box of host.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-legal-checkbox]')) {
        toggleCheckbox(box)
      }
    })

    // 触发建租户请求但尚未 resolve -> 断言事务进度条可见且无障碍播报属性完整
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="complete-signup"]')?.click()
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/signup/complete')

    const progressRegion = host.querySelector<HTMLElement>('[data-signup-progress="provisioning"]')
    expect(progressRegion).not.toBeNull()
    expect(progressRegion?.getAttribute('role')).toBe('status')
    expect(progressRegion?.getAttribute('aria-live')).toBe('polite')
    expect((host.querySelector('button[data-action="complete-signup"]') as HTMLButtonElement).disabled).toBe(true)

    // 完成建租户响应（故意在响应体内携带原始 UUID，断言 DOM 100% 脱敏）
    await act(async () => {
      resolveComplete(
        jsonResponse({
          ok: true,
          tenantId: RAW_TENANT_UUID,
          ownerUserId: RAW_OWNER_UUID,
          workspaceName: 'Zenith Solar Tech',
          workspaceSlug: 'zenith-solar',
          onboardingPath: '/onboarding',
        }),
      )
    })

    const completedSection = host.querySelector<HTMLElement>('[data-signup-state="completed"]')
    expect(completedSection).not.toBeNull()
    expect(completedSection?.getAttribute('role')).toBe('status')
    expect(completedSection?.textContent).toContain('Zenith Solar Tech')
    expect(completedSection?.textContent).toContain('zenith-solar.sites.localhost')

    const onboardingLink = host.querySelector<HTMLAnchorElement>('a[data-action="continue-to-onboarding"]')
    expect(onboardingLink).not.toBeNull()
    expect(onboardingLink?.getAttribute('href')).toBe('/onboarding')

    expect(host.innerHTML).not.toMatch(UUID_RE)
    expect(host.textContent).not.toMatch(UUID_RE)
  })

  it('9. 风控拒绝脱敏安全态（零内部规则阈值/指纹分数泄漏）与同设备 24 小时第 4 次开户被拒限次拦截', async () => {
    const { SignupWorkbench } = await loadSignupModule<{ SignupWorkbench: ComponentType<SignupWorkbenchProps> }>('signup-workbench.tsx')

    // 场景 A：风控拒绝响应携带内部规则号、阈值与设备指纹分数 -> DOM 严格零泄漏
    const riskFetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ challengeId: 'chg_risk', devCode: '314159', expiresInSec: 300, cooldownSec: 0 }))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            code: 'risk_rejected',
            reasonCategory: 'verification_anomaly',
            ruleId: 'INTERNAL_RISK_RULE_042',
            threshold: 0.785,
            riskScore: 96.3,
            fingerprintScore: 0.994,
            deviceFingerprint: 'fp_hash_secret_99182',
            internalDetail: 'score 96.3 exceeded threshold 0.785 on INTERNAL_RISK_RULE_042',
          },
          403,
        ),
      )
    vi.stubGlobal('fetch', riskFetchMock)

    await mountWithIntl('zh-CN', h(SignupWorkbench, { locale: 'zh-CN', mailTransportMode: 'local_dev' }))
    await act(async () => {
      setInputValue(host.querySelector('input[name="email"]') as HTMLInputElement, 'review@global-parts.com')
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="send-email-code"]')?.click()
    })
    await act(async () => {
      setInputValue(host.querySelector('input[name="code"]') as HTMLInputElement, '314159')
      setInputValue(host.querySelector('input[name="workspaceName"]') as HTMLInputElement, 'Global Parts Co.')
      setInputValue(host.querySelector('input[name="workspaceSlug"]') as HTMLInputElement, 'global-parts')
      for (const box of host.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-legal-checkbox]')) {
        toggleCheckbox(box)
      }
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="complete-signup"]')?.click()
    })

    const riskSection = host.querySelector<HTMLElement>('[data-signup-state="risk_rejected"]')
    expect(riskSection).not.toBeNull()
    expect(riskSection?.getAttribute('data-risk-category')).toBe('verification_anomaly')
    expect(host.querySelector('[data-slot="manual-review-channel"]')).not.toBeNull()

    const fullDom = `${host.innerHTML}\n${host.textContent ?? ''}`
    expect(fullDom).not.toContain('INTERNAL_RISK_RULE_042')
    expect(fullDom).not.toContain('0.785')
    expect(fullDom).not.toContain('96.3')
    expect(fullDom).not.toContain('0.994')
    expect(fullDom).not.toContain('fp_hash_secret_99182')

    // 场景 B：同一设备 24 小时内第 4 次开户被拒（429 device_limit_exceeded）
    const limitFetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ challengeId: 'chg_limit', devCode: '848484', expiresInSec: 300, cooldownSec: 0 }))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            code: 'device_limit_exceeded',
            attemptCount24h: 4,
            maxAllowed24h: 3,
            retryAfterSec: 86400,
          },
          429,
        ),
      )
    vi.stubGlobal('fetch', limitFetchMock)

    await mountWithIntl('zh-CN', h(SignupWorkbench, { locale: 'zh-CN', mailTransportMode: 'local_dev' }))
    await act(async () => {
      setInputValue(host.querySelector('input[name="email"]') as HTMLInputElement, 'fourth@batch-device.com')
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="send-email-code"]')?.click()
    })
    await act(async () => {
      setInputValue(host.querySelector('input[name="code"]') as HTMLInputElement, '848484')
      setInputValue(host.querySelector('input[name="workspaceName"]') as HTMLInputElement, 'Fourth Workspace')
      setInputValue(host.querySelector('input[name="workspaceSlug"]') as HTMLInputElement, 'fourth-workspace')
      for (const box of host.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-legal-checkbox]')) {
        toggleCheckbox(box)
      }
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="complete-signup"]')?.click()
    })

    const deviceLimitedSection = host.querySelector<HTMLElement>('[data-signup-state="device_limited"]')
    expect(deviceLimitedSection).not.toBeNull()
    expect(deviceLimitedSection?.getAttribute('role')).toBe('alert')
    expect(deviceLimitedSection?.textContent).toContain('24')
  })

  it('10. 404/501 未接入诚实态、500 可重试态、en 英文零中文混排与全控件 min-h-11 响应式核验', async () => {
    const { SignupWorkbench } = await loadSignupModule<{ SignupWorkbench: ComponentType<SignupWorkbenchProps> }>('signup-workbench.tsx')

    // 501 未接入诚实态
    const pendingFetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ code: 'not_implemented' }, 501))
    vi.stubGlobal('fetch', pendingFetchMock)

    await mountWithIntl('en', h(SignupWorkbench, { locale: 'en', mailTransportMode: 'local_dev' }))

    // 校验所有表单输入、按钮与勾选框标签均满足 min-h-11 (>=44px)，且零固定最小宽度造成 390px 横向溢出
    for (const control of host.querySelectorAll<HTMLElement>('input[type="email"], input[type="text"], button, label[data-legal-label]')) {
      expect(control.className, `控件 ${control.tagName} 必须包含 min-h-11`).toContain('min-h-11')
    }
    expect(host.innerHTML).not.toMatch(/\b(?:min-w|w)-\[(?:[4-9]\d{2}|\d{4,})px\]/)
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    await act(async () => {
      setInputValue(host.querySelector('input[name="email"]') as HTMLInputElement, 'en-founder@harbor-trade.com')
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="send-email-code"]')?.click()
    })

    const pendingSection = host.querySelector<HTMLElement>('[data-signup-state="backend_pending"]')
    expect(pendingSection).not.toBeNull()
    expect(pendingSection?.getAttribute('role')).toBe('status')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    // 500 瞬态故障保留输入并支持一键重试成功
    const retryFetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ challengeId: 'chg_en_retry', devCode: '405060', expiresInSec: 300, cooldownSec: 0 }))
      .mockResolvedValueOnce(jsonResponse({ code: 'internal_error' }, 500))
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          tenantId: RAW_TENANT_UUID,
          workspaceName: 'Harbor Trade Inc.',
          workspaceSlug: 'harbor-trade',
          onboardingPath: '/onboarding',
        }),
      )
    vi.stubGlobal('fetch', retryFetchMock)

    await mountWithIntl('en', h(SignupWorkbench, { locale: 'en', mailTransportMode: 'local_dev' }))
    await act(async () => {
      setInputValue(host.querySelector('input[name="email"]') as HTMLInputElement, 'en-founder@harbor-trade.com')
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="send-email-code"]')?.click()
    })
    await act(async () => {
      setInputValue(host.querySelector('input[name="code"]') as HTMLInputElement, '405060')
      setInputValue(host.querySelector('input[name="workspaceName"]') as HTMLInputElement, 'Harbor Trade Inc.')
      setInputValue(host.querySelector('input[name="workspaceSlug"]') as HTMLInputElement, 'harbor-trade')
      for (const box of host.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-legal-checkbox]')) {
        toggleCheckbox(box)
      }
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="complete-signup"]')?.click()
    })

    const transientAlert = host.querySelector<HTMLElement>('[data-signup-notice="transient-error"]')
    expect(transientAlert).not.toBeNull()
    expect(transientAlert?.getAttribute('role')).toBe('alert')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-action="retry-last-request"]')
    expect(retryBtn).not.toBeNull()
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => {
      retryBtn?.click()
    })

    expect(retryFetchMock).toHaveBeenCalledTimes(3)
    expect(host.querySelector('[data-signup-state="completed"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })
})
