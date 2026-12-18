// @vitest-environment happy-dom
// WWW-SIGNUP-INVITE-WIRE 独立验收锁测（J2-03 TDD 先行 · P0）：
// 1. 独占物理路径 apps/www/src/app/join/invite-wire/**、Tokens v2 零硬编码十六进制色值、en/zh-CN/zh-TW 三语 100% 递归对称、zh-TW 零简体残留、英文零中文残留及可见文案卫生守卫；
// 2. loading.tsx 与 error.tsx 路由边界无障碍语义（aria-busy、progress、role="alert"、min-h-11 重试与返回入口、零敏感堆栈或 UUID 泄露）；
// 3. 邀请码服务端四态真实判定（POST /api/signup/invite/verify）：完整区分 valid / invalid / used / expired 四态，空值或非法字符客户端先行拦截 0 请求并聚焦输入框，严禁前端凭正则或硬编码邀请码清单放行；
// 4. Turnstile 人机验证门禁与未配置降级守卫：已配置但缺失 token 时拦截提交且 0 写请求；生产档位未配置时按钮严格 disabled 并诚实提示“人机验证服务未配置，暂不可提交”；本地开发档位未配置时清晰标注开发态提示并需显式勾选确认后方可提交；
// 5. 一次性开户 Handoff 令牌安全交接至 ADMIN_URL/signup?handoff=<token>：严格校验白名单 ADMIN_URL 源防开放重定向，保留白名单 UTM/ref 归因参数并剥离邮箱/公司/原始邀请码，严禁把原始邀请码明文或 36 位 UUID 暴露在最终交接 URL 或 DOM 展示文本中，编辑输入后立即撤销交接卡；
// 6. 严格区分 404/501 后端未接入诚实态、429 频率限制冷却倒计时禁用态与 500/网络异常保留输入一键重试态；
// 7. 桌面 1440 / 手机 390 两档零横向溢出结构、全部交互控件 min-h-11（>=44px）触控目标、三语实时切换与零 Web Storage 写入。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, type ComponentType, createElement as h, type ReactElement, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const cookieState = vi.hoisted(() => ({ locale: undefined as string | undefined }))
const headerState = vi.hoisted(() => ({ acceptLanguage: undefined as string | undefined }))
const intlState = vi.hoisted(() => ({ locale: 'zh-CN' as string }))

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (name === 'www_locale' && cookieState.locale ? { name, value: cookieState.locale } : undefined),
  }),
  headers: async () => {
    const hMap = new Headers()
    if (headerState.acceptLanguage) hMap.set('accept-language', headerState.acceptLanguage)
    return hMap
  },
}))

vi.mock('next-intl', () => ({
  useLocale: () => intlState.locale,
}))

vi.mock('next-intl/server', () => ({
  getLocale: async () => intlState.locale,
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const INVITE_WIRE_DIR = resolve(HERE, '../src/app/join/invite-wire')

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_INVITE_UUID = '550e8400-e29b-41d4-a716-446655440000'
const RAW_REQUEST_UUID = '7c9e6679-7425-40de-944b-e07fc1f90ae7'

const SIMPLIFIED_ONLY_CHAR_RE =
  /[码验证开户务无过机检网连错试频暂设钥态环调输写发权隐条协议专凭单归参数脱标页栏钮仅从为与个们会体关内创则动区协参双变号启员响图国块处备够头实审对导将层属币师帮应库异弃强当录径总执护报担拟拣拥拦拨择挂挡挤挥损捡换据扫采掷搁搅携摆摇摊撑撤撵攒]/

const SIMPLIFIED_ONLY_WORDS = [
  '邀请码',
  '验证',
  '开户',
  '服务端',
  '服务器',
  '人机',
  '网络',
  '连接',
  '重试',
  '频繁',
  '稍后',
  '未配置',
  '开发',
  '登录',
  '跳转',
  '继续',
  '账号',
  '隐私',
  '条款',
] as const

const FORBIDDEN_VISIBLE_PATTERNS: readonly { label: string; pattern: RegExp }[] = [
  { label: '内部需求编号 UI-AU-05/05a', pattern: /\bUI-AU-\d+[a-z]?\b/i },
  { label: '内部任务编号 WWW-SIGNUP-INVITE-WIRE', pattern: /\bWWW-SIGNUP-INVITE-WIRE\b/i },
  { label: '内部规格组号 F01', pattern: /\bF01\b/ },
  { label: '内部功能点编号 A1-xx/A3-xx/B2-xx/C9-xx', pattern: /\b(?:A1|A3|B2|C9)-\d+\b/ },
  { label: '内部阻塞项编号 B-008', pattern: /\bB-\d{3}\b/ },
  { label: '内部画板编号 L02/L09/L12', pattern: /\bL(?:02|09|12)\b/ },
  { label: '阶段代号 R3 / (O11) / (I1)', pattern: /(?:·\s*R3\b|[（(]R3[）)]|R3\s*接入|[（(]O\d+[）)]|[（(]I1[）)])/ },
  { label: '工程调试自证口吻', pattern: /(?:原型|模拟|prototype|本地接管演练|本地草稿演练|不展示写死假数|绝不展示虚构成功率)/i },
]

type InviteWireLocale = 'en' | 'zh-CN' | 'zh-TW'
type InviteTurnstileMode = 'configured' | 'local_dev_unconfigured' | 'production_unconfigured'

interface InviteTurnstileConfig {
  readonly turnstileConfigured: boolean
  readonly siteKey: string | null
  readonly isProduction: boolean
  readonly mode: InviteTurnstileMode
}

type InviteInputValidationResult = { readonly ok: true; readonly normalizedCode: string } | { readonly ok: false; readonly reason: 'empty' | 'malformed' }

type InviteVerifyOutcome =
  | { readonly kind: 'valid'; readonly handoffToken: string; readonly handoffRef: string; readonly expiresInSec: number }
  | { readonly kind: 'invalid'; readonly refCode: string | null }
  | { readonly kind: 'used'; readonly refCode: string | null }
  | { readonly kind: 'expired'; readonly refCode: string | null }
  | { readonly kind: 'turnstile_failed' }
  | { readonly kind: 'backend_not_connected' }
  | { readonly kind: 'rate_limited'; readonly retryAfterSec: number }
  | { readonly kind: 'transient_error'; readonly refCode: string | null }

interface BuildAdminSignupHandoffUrlOptions {
  readonly handoffToken: string
  readonly searchParams?: unknown
  readonly allowedAdminOrigins?: readonly string[]
}

interface InviteWireModelModule {
  readonly INVITE_WIRE_LOCALES: readonly InviteWireLocale[]
  readonly INVITE_VERIFY_ENDPOINT: string
  readonly SIGNUP_UTM_ALLOWED_PARAMS: readonly string[]
  readonly normalizeInviteWireLocale: (rawLocale?: string | null, acceptLanguage?: string | null) => InviteWireLocale
  readonly containsRawUuid: (value: string) => boolean
  readonly makeShortRef: (seed: string, prefix?: string) => string
  readonly redactRawUuid: (value: string, fallbackPrefix?: string) => string
  readonly isSafeHandoffToken: (candidate: unknown) => candidate is string
  readonly validateInviteCodeEnvelope: (raw: string) => InviteInputValidationResult
  readonly resolveInviteTurnstileConfig: (env?: Readonly<Record<string, string | undefined>>) => InviteTurnstileConfig
  readonly pickInviteAttributionParams: (input: unknown) => Record<string, string>
  readonly parseSafeAdminOrigin: (adminUrl: string, allowedOrigins?: readonly string[]) => string | null
  readonly buildAdminSignupHandoffUrl: (adminUrl: string, options: BuildAdminSignupHandoffUrlOptions) => string | null
  readonly normalizeInviteVerifyResponse: (status: number, body: unknown, retryAfterHeader?: string | null) => InviteVerifyOutcome
}

interface InviteWireWorkbenchProps {
  readonly locale: string
  readonly adminUrl: string
  readonly allowedAdminOrigins?: readonly string[]
  readonly attributionParams?: Readonly<Record<string, string>>
  readonly turnstileConfigured: boolean
  readonly turnstileSiteKey?: string | null
  readonly isProduction?: boolean
  readonly initialTurnstileToken?: string
  readonly initialInviteCode?: string
}

interface InviteWireWorkbenchModule {
  readonly InviteWireWorkbench: ComponentType<InviteWireWorkbenchProps>
}

interface InviteWirePageModule {
  readonly generateMetadata: (props?: {
    searchParams?: Promise<Record<string, string | string[] | undefined>>
  }) => Promise<{ title?: string; description?: string }>
  readonly default: (props?: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) => Promise<ReactElement>
}

async function loadModel(): Promise<InviteWireModelModule> {
  return (await import(/* @vite-ignore */ resolve(INVITE_WIRE_DIR, 'invite-wire-model.ts'))) as unknown as InviteWireModelModule
}

async function loadWorkbench(): Promise<InviteWireWorkbenchModule> {
  return (await import(/* @vite-ignore */ resolve(INVITE_WIRE_DIR, 'invite-wire-workbench.tsx'))) as unknown as InviteWireWorkbenchModule
}

async function loadPage(): Promise<InviteWirePageModule> {
  return (await import(/* @vite-ignore */ resolve(INVITE_WIRE_DIR, 'page.tsx'))) as unknown as InviteWirePageModule
}

async function loadLoading(): Promise<{ default: ComponentType }> {
  return (await import(/* @vite-ignore */ resolve(INVITE_WIRE_DIR, 'loading.tsx'))) as unknown as { default: ComponentType }
}

async function loadError(): Promise<{ default: ComponentType<{ error: Error & { digest?: string }; reset: () => void }> }> {
  return (await import(/* @vite-ignore */ resolve(INVITE_WIRE_DIR, 'error.tsx'))) as unknown as {
    default: ComponentType<{ error: Error & { digest?: string }; reset: () => void }>
  }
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

function jsonResponse(status: number, payload: unknown, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json',
      ...(extraHeaders ?? {}),
    },
  })
}

describe('WWW-SIGNUP-INVITE-WIRE · 物理边界、三语 100% 递归对称、zh-TW 零简体残留、Tokens v2 与路由三态', () => {
  it('独占目录路由文件齐全，源码零硬编码十六进制色值、零横向溢出高危定宽且不含内部代号泄露', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'invite-wire-model.ts',
      'invite-wire-workbench.tsx',
      'messages.en.json',
      'messages.zh-CN.json',
      'messages.zh-TW.json',
    ]
    for (const rel of requiredFiles) {
      expect(existsSync(join(INVITE_WIRE_DIR, rel)), `缺少文件 ${rel}`).toBe(true)
    }

    const entries = readdirSync(INVITE_WIRE_DIR)
    for (const name of entries) {
      if (!/\.(ts|tsx|json)$/.test(name)) continue
      const content = readFileSync(join(INVITE_WIRE_DIR, name), 'utf8')
      expect(content, `${name} 严禁出现硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${name} 严禁出现超过 320px 的高危像素定宽`).not.toMatch(/\b(?:min-w|w)-\[(?:3[3-9]\d|[4-9]\d\d|\d{4,})px\]/)
    }
  })

  it('en / zh-CN / zh-TW 三语 JSON 100% 递归键对称、无空值、英文零中文、zh-TW 零简体残留且通过可见文案卫生守卫', () => {
    const enRaw = JSON.parse(readFileSync(join(INVITE_WIRE_DIR, 'messages.en.json'), 'utf8')) as unknown
    const zhCnRaw = JSON.parse(readFileSync(join(INVITE_WIRE_DIR, 'messages.zh-CN.json'), 'utf8')) as unknown
    const zhTwRaw = JSON.parse(readFileSync(join(INVITE_WIRE_DIR, 'messages.zh-TW.json'), 'utf8')) as unknown

    const enFlat = flattenStrings(enRaw)
    const zhCnFlat = flattenStrings(zhCnRaw)
    const zhTwFlat = flattenStrings(zhTwRaw)

    const enKeys = Object.keys(enFlat).sort()
    const zhCnKeys = Object.keys(zhCnFlat).sort()
    const zhTwKeys = Object.keys(zhTwFlat).sort()

    expect(enKeys.length).toBeGreaterThan(25)
    expect(zhCnKeys).toEqual(enKeys)
    expect(zhTwKeys).toEqual(enKeys)

    for (const [localeLabel, flat] of [
      ['en', enFlat],
      ['zh-CN', zhCnFlat],
      ['zh-TW', zhTwFlat],
    ] as const) {
      for (const [k, v] of Object.entries(flat)) {
        expect(v.trim(), `${localeLabel}#${k} 不得为空`).not.toBe('')
        for (const rule of FORBIDDEN_VISIBLE_PATTERNS) {
          expect(v, `${localeLabel}#${k} 不得泄露 ${rule.label}`).not.toMatch(rule.pattern)
        }
      }
    }

    for (const [k, v] of Object.entries(enFlat)) {
      expect(v, `en#${k} 不得含中文字符`).not.toMatch(/[\u4e00-\u9fff]/)
    }

    for (const [k, v] of Object.entries(zhTwFlat)) {
      for (const badWord of SIMPLIFIED_ONLY_WORDS) {
        expect(v, `zh-TW#${k} 残留简体词 "${badWord}": ${v}`).not.toContain(badWord)
      }
      const leaked = v.match(SIMPLIFIED_ONLY_CHAR_RE)
      expect(leaked, `zh-TW#${k} 残留简体字 "${leaked?.[0] ?? ''}": ${v}`).toBeNull()
    }
  })

  it('loading.tsx 与 error.tsx 满足无障碍边界语义，error.tsx 支持重试且绝不泄露内部错误堆栈或原始 UUID', async () => {
    const loadingMod = await loadLoading()
    const loadingHtml = renderToStaticMarkup(h(loadingMod.default))
    expect(loadingHtml).toContain('aria-busy="true"')
    expect(loadingHtml).toMatch(/<progress|role="progressbar"/)

    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const resetSpy = vi.fn()

    try {
      const errorMod = await loadError()
      for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) {
        intlState.locale = locale
        resetSpy.mockClear()
        await act(async () => {
          root.render(
            h(
              StrictMode,
              null,
              h(errorMod.default, {
                error: new Error(`SECRET_DB_TRACE_${RAW_REQUEST_UUID}`),
                reset: resetSpy,
              }),
            ),
          )
        })

        expect(host.querySelector('[role="alert"]')).not.toBeNull()
        expect(host.textContent ?? '').not.toContain('SECRET_DB_TRACE_')
        expect(host.textContent ?? '').not.toMatch(UUID_RE)
        expect(host.querySelector('a[href="/"]')?.className).toContain('min-h-11')

        if (locale === 'en') {
          expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
        }
        if (locale === 'zh-TW') {
          expect((host.textContent ?? '').match(SIMPLIFIED_ONLY_CHAR_RE)).toBeNull()
        }

        const retryBtn = host.querySelector<HTMLButtonElement>('button[type="button"]')
        expect(retryBtn).not.toBeNull()
        expect(retryBtn?.className).toContain('min-h-11')
        await act(async () => retryBtn?.click())
        expect(resetSpy).toHaveBeenCalledTimes(1)
      }
    } finally {
      await act(async () => root.unmount())
      host.remove()
      vi.unstubAllGlobals()
    }
  })
})

describe('WWW-SIGNUP-INVITE-WIRE · 纯领域模型安全交接 URL、白名单防开放重定向与 36 位 UUID 脱敏', () => {
  it('buildAdminSignupHandoffUrl 固定落点 ADMIN_URL/signup?handoff=<token>，仅保留白名单 UTM/ref 参数并剔除邀请码明文/邮箱/公司', async () => {
    const model = await loadModel()
    expect(model.INVITE_WIRE_LOCALES).toEqual(['en', 'zh-CN', 'zh-TW'])
    expect(model.INVITE_VERIFY_ENDPOINT).toBe('/api/signup/invite/verify')

    const cleanUrl = model.buildAdminSignupHandoffUrl('https://admin.example.invalid/ignored-path?legacy=1#frag', {
      handoffToken: 'test_handoff_token_once_2026',
      allowedAdminOrigins: ['https://admin.example.invalid'],
      searchParams: {
        utm_source: 'google',
        utm_medium: 'cpc',
        utm_campaign: 'winter_launch',
        utm_content: 'cta_top',
        utm_term: 'b2b_export',
        ref: 'partner_tw',
        invite: 'INV-RAW-SECRET-99',
        inviteCode: 'INV-RAW-SECRET-99',
        email: 'owner@factory.invalid',
        company: 'Private Factory Ltd',
        redirect: 'https://evil.invalid/phish',
        next: '//evil.invalid',
      },
    })

    expect(cleanUrl).not.toBeNull()
    const parsed = new URL(cleanUrl ?? '')
    expect(parsed.origin).toBe('https://admin.example.invalid')
    expect(parsed.pathname).toBe('/signup')
    expect(parsed.searchParams.get('handoff')).toBe('test_handoff_token_once_2026')
    expect(parsed.searchParams.get('utm_source')).toBe('google')
    expect(parsed.searchParams.get('utm_medium')).toBe('cpc')
    expect(parsed.searchParams.get('utm_campaign')).toBe('winter_launch')
    expect(parsed.searchParams.get('utm_content')).toBe('cta_top')
    expect(parsed.searchParams.get('utm_term')).toBe('b2b_export')
    expect(parsed.searchParams.get('ref')).toBe('partner_tw')
    expect(parsed.searchParams.has('invite')).toBe(false)
    expect(parsed.searchParams.has('inviteCode')).toBe(false)
    expect(parsed.searchParams.has('email')).toBe(false)
    expect(parsed.searchParams.has('company')).toBe(false)
    expect(parsed.searchParams.has('redirect')).toBe(false)
    expect(parsed.searchParams.has('next')).toBe(false)
    expect(cleanUrl).not.toContain('INV-RAW-SECRET-99')
    expect(cleanUrl).not.toContain('owner@factory.invalid')
  })

  it('严格拦截非白名单源、危险协议、开放重定向以及含 36 位原始 UUID 的 handoffToken', async () => {
    const model = await loadModel()

    for (const unsafeAdminUrl of [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      '//evil.invalid/signup',
      'https://user:pass@admin.example.invalid',
      '/relative/path',
      '',
    ]) {
      expect(
        model.buildAdminSignupHandoffUrl(unsafeAdminUrl, {
          handoffToken: 'test_handoff_token_once_2026',
        }),
        unsafeAdminUrl,
      ).toBeNull()
    }

    // 目标源不在 allowedAdminOrigins 白名单内时必须拒绝
    expect(
      model.buildAdminSignupHandoffUrl('https://attacker.example.invalid', {
        handoffToken: 'test_handoff_token_once_2026',
        allowedAdminOrigins: ['https://admin.example.invalid'],
      }),
    ).toBeNull()

    // handoffToken 含 36 位原始 UUID、过短或含危险字符时必须拒绝
    for (const badToken of [RAW_INVITE_UUID, `ho_${RAW_INVITE_UUID}`, 'short', 'bad<script>token', '']) {
      expect(model.isSafeHandoffToken(badToken), badToken).toBe(false)
      expect(
        model.buildAdminSignupHandoffUrl('https://admin.example.invalid', {
          handoffToken: badToken,
        }),
        badToken,
      ).toBeNull()
    }

    // normalizeInviteVerifyResponse 遇到 valid 但 token 为原始 UUID 或缺失时绝不放行
    expect(model.normalizeInviteVerifyResponse(200, { status: 'valid', handoffToken: RAW_INVITE_UUID }).kind).toBe('transient_error')
    expect(model.normalizeInviteVerifyResponse(200, { status: 'valid' }).kind).toBe('transient_error')

    // redactRawUuid 全量脱敏
    const redacted = model.redactRawUuid(`trace=${RAW_INVITE_UUID} req=${RAW_REQUEST_UUID}`, 'HO')
    expect(redacted).not.toMatch(UUID_RE)
    expect(redacted).toMatch(/HO-[A-Z0-9]{6}/)
  })
})

describe('WWW-SIGNUP-INVITE-WIRE · 服务端四态判定、Turnstile 门禁与异常降级交互闭环', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchMock = vi.fn()

  beforeEach(() => {
    fetchMock.mockReset()
    cookieState.locale = undefined
    headerState.acceptLanguage = undefined
    intlState.locale = 'zh-CN'
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', fetchMock)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    expect(localStorage.length + sessionStorage.length).toBe(0)
  })

  async function mountWorkbench(props: InviteWireWorkbenchProps) {
    const { InviteWireWorkbench } = await loadWorkbench()
    await act(async () => {
      root.render(h(StrictMode, null, h(InviteWireWorkbench, props)))
    })
  }

  async function setInviteInput(value: string) {
    const el = host.querySelector<HTMLInputElement>('#invite-wire-code')
    if (!el) throw new Error('Missing #invite-wire-code')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    if (!setter) throw new Error('Missing HTMLInputElement value setter')
    await act(async () => {
      setter.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  async function clickSubmit() {
    const btn = host.querySelector<HTMLButtonElement>('button[type="submit"]')
    if (!btn) throw new Error('Missing submit button')
    await act(async () => {
      btn.click()
    })
  }

  it('Turnstile 门禁：缺失 token 拦截提交且 0 请求；生产未配置诚实提示并 disabled；本地开发未配置标注开发态且勾选后方可请求', async () => {
    // 1. 生产未配置 Turnstile Site Key -> 诚实提示“人机验证服务未配置，暂不可提交”且按钮 disabled，强制提交也 0 请求
    await mountWorkbench({
      locale: 'zh-CN',
      adminUrl: 'https://admin.example.invalid',
      turnstileConfigured: false,
      isProduction: true,
    })

    const prodNotice = host.querySelector('[data-turnstile-state="production_unconfigured"]')
    expect(prodNotice).not.toBeNull()
    expect(prodNotice?.textContent ?? '').toContain('人机验证服务未配置，暂不可提交')

    const prodSubmitBtn = host.querySelector<HTMLButtonElement>('button[type="submit"]')
    expect(prodSubmitBtn?.disabled).toBe(true)

    await setInviteInput('INV-PROD-2026')
    const formEl = host.querySelector('form')
    await act(async () => {
      formEl?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(fetchMock).not.toHaveBeenCalled()

    // 2. 已配置 Turnstile Site Key 但缺失 token -> 点击提交显示人机验证报错且 0 写请求
    await mountWorkbench({
      locale: 'zh-CN',
      adminUrl: 'https://admin.example.invalid',
      turnstileConfigured: true,
      turnstileSiteKey: '0x4AAAAAAATestTurnstileSiteKey',
      isProduction: true,
    })

    expect(host.querySelector('[data-turnstile-container="true"]')?.getAttribute('data-sitekey')).toBe('0x4AAAAAAATestTurnstileSiteKey')
    await setInviteInput('INV-NEED-TOKEN')
    await clickSubmit()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(host.querySelector('[role="alert"][data-turnstile-error="required"]')).not.toBeNull()
    expect(host.querySelector('[data-signup-handoff-card="true"]')).toBeNull()

    // 3. 本地开发未配置 Turnstile -> 清晰标注开发态提示，未勾选确认前 0 请求，勾选后正常调用服务端接口
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        status: 'valid',
        handoffToken: 'ho_dev_check_token_2026',
        expiresInSec: 900,
      }),
    )

    await mountWorkbench({
      locale: 'zh-CN',
      adminUrl: 'https://admin.example.invalid',
      turnstileConfigured: false,
      isProduction: false,
    })

    const devNotice = host.querySelector('[data-turnstile-state="local_dev_unconfigured"]')
    expect(devNotice).not.toBeNull()
    expect(devNotice?.textContent ?? '').toContain('本地开发')

    await setInviteInput('INV-LOCAL-DEV')
    await clickSubmit()
    expect(fetchMock).not.toHaveBeenCalled()

    const devCheckbox = host.querySelector<HTMLInputElement>('#invite-wire-dev-turnstile')
    expect(devCheckbox).not.toBeNull()
    await act(async () => {
      devCheckbox?.click()
    })
    await clickSubmit()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('服务端四态（valid / invalid / used / expired）完整区分且前端不硬编码放行，有效态安全交接且不暴露邀请码明文与 UUID', async () => {
    await mountWorkbench({
      locale: 'zh-CN',
      adminUrl: 'https://admin.example.invalid',
      allowedAdminOrigins: ['https://admin.example.invalid'],
      attributionParams: { utm_source: 'linkedin', ref: 'chamber_hk' },
      turnstileConfigured: true,
      turnstileSiteKey: '0x4AAAAAAATestTurnstileSiteKey',
      initialTurnstileToken: 'ts_passed_token_001',
    })

    // 空输入与格式非法输入客户端拦截，0 请求并自动聚焦输入框
    const inviteInput = host.querySelector<HTMLInputElement>('#invite-wire-code')
    expect(inviteInput?.getAttribute('aria-invalid')).toBe('false')
    await clickSubmit()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(inviteInput?.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(inviteInput)

    // 即使输入看似合法的邀请码（如 VIP-2026-8888），服务端返回 invalid 时绝不放行
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { status: 'invalid', requestId: RAW_REQUEST_UUID }))
    await setInviteInput('VIP-2026-8888')
    await clickSubmit()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [reqUrl1, reqInit1] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(reqUrl1).toBe('/api/signup/invite/verify')
    expect(reqInit1.method).toBe('POST')
    expect(JSON.parse(String(reqInit1.body))).toEqual({
      inviteCode: 'VIP-2026-8888',
      turnstileToken: 'ts_passed_token_001',
      locale: 'zh-CN',
    })
    const invalidAlert = host.querySelector('[data-invite-state="invalid"]')
    expect(invalidAlert).not.toBeNull()
    const invalidMsg = invalidAlert?.textContent ?? ''
    expect(inviteInput?.getAttribute('aria-invalid')).toBe('true')
    expect(host.querySelector('[data-signup-handoff-card="true"]')).toBeNull()
    expect(host.textContent ?? '').not.toMatch(UUID_RE)

    // 态 2：used（已被使用）
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { status: 'used', inviteId: RAW_INVITE_UUID }))
    await setInviteInput('VIP-USED-0001')
    await clickSubmit()
    const usedAlert = host.querySelector('[data-invite-state="used"]')
    expect(usedAlert).not.toBeNull()
    const usedMsg = usedAlert?.textContent ?? ''
    expect(usedMsg).not.toBe(invalidMsg)
    expect(host.querySelector('[data-signup-handoff-card="true"]')).toBeNull()
    expect(host.textContent ?? '').not.toMatch(UUID_RE)

    // 态 3：expired（已过期）
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { status: 'expired' }))
    await setInviteInput('VIP-EXPIRED-02')
    await clickSubmit()
    const expiredAlert = host.querySelector('[data-invite-state="expired"]')
    expect(expiredAlert).not.toBeNull()
    const expiredMsg = expiredAlert?.textContent ?? ''
    expect(expiredMsg).not.toBe(invalidMsg)
    expect(expiredMsg).not.toBe(usedMsg)
    expect(host.querySelector('[data-signup-handoff-card="true"]')).toBeNull()

    // 态 4：valid（有效）+ 忽略服务端恶意 redirectUrl，仅构造白名单 ADMIN_URL/signup?handoff=<token>
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        status: 'valid',
        handoffToken: 'ho_live_onetime_token_998877',
        expiresInSec: 900,
        inviteId: RAW_INVITE_UUID,
        redirectUrl: 'https://evil.attacker.invalid/steal',
      }),
    )
    await setInviteInput('SECRET-RAW-INVITE-77')
    await clickSubmit()

    const handoffCard = host.querySelector('[data-invite-state="valid"][data-signup-handoff-card="true"]')
    expect(handoffCard).not.toBeNull()
    // 交接展示文本严禁暴露原始邀请码明文或任何 36 位 UUID
    expect(handoffCard?.textContent ?? '').not.toContain('SECRET-RAW-INVITE-77')
    expect(handoffCard?.textContent ?? '').not.toContain('ho_live_onetime_token_998877')
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)

    const ctaLink = handoffCard?.querySelector<HTMLAnchorElement>('a[data-action="continue-to-admin-signup"]')
    expect(ctaLink).not.toBeNull()
    expect(ctaLink?.className).toContain('min-h-11')
    const targetUrl = new URL(ctaLink?.getAttribute('href') ?? '')
    expect(targetUrl.origin).toBe('https://admin.example.invalid')
    expect(targetUrl.pathname).toBe('/signup')
    expect(targetUrl.searchParams.get('handoff')).toBe('ho_live_onetime_token_998877')
    expect(targetUrl.searchParams.get('utm_source')).toBe('linkedin')
    expect(targetUrl.searchParams.get('ref')).toBe('chamber_hk')
    expect(targetUrl.toString()).not.toContain('SECRET-RAW-INVITE-77')
    expect(targetUrl.toString()).not.toContain('evil.attacker.invalid')

    // 编辑邀请码后立即撤销旧交接卡，防止错码复用旧链接
    await setInviteInput('CHANGED-CODE-88')
    expect(host.querySelector('[data-signup-handoff-card="true"]')).toBeNull()
  })

  it('严格区分 404/501 后端未接入诚实态、429 频率限制冷却禁用态与 500 网络故障保留输入可重试态', async () => {
    await mountWorkbench({
      locale: 'zh-CN',
      adminUrl: 'https://admin.example.invalid',
      turnstileConfigured: true,
      turnstileSiteKey: '0x4AAAAAAATestTurnstileSiteKey',
      initialTurnstileToken: 'ts_passed_token_002',
    })

    // 1. 404 与 501 -> backend_not_connected，保留输入且不谎称邀请码无效或有效
    for (const status of [404, 501] as const) {
      fetchMock.mockResolvedValueOnce(jsonResponse(status, { error: 'Not Implemented' }))
      await setInviteInput(`INV-PENDING-${status}`)
      await clickSubmit()
      expect(host.querySelector('[data-invite-state="backend_not_connected"]')).not.toBeNull()
      expect(host.querySelector('[data-signup-handoff-card="true"]')).toBeNull()
      expect(host.querySelector<HTMLInputElement>('#invite-wire-code')?.value).toBe(`INV-PENDING-${status}`)
      expect(host.querySelector<HTMLInputElement>('#invite-wire-code')?.getAttribute('aria-invalid')).toBe('false')
    }

    // 2. 429 -> rate_limited 冷却态，提交按钮禁用，倒计时归零后恢复可提交
    vi.useFakeTimers()
    fetchMock.mockResolvedValueOnce(jsonResponse(429, { retryAfterSec: 2 }, { 'Retry-After': '2' }))
    await setInviteInput('INV-RATE-LIMIT')
    await clickSubmit()

    const rateBox = host.querySelector('[data-invite-state="rate_limited"]')
    expect(rateBox).not.toBeNull()
    expect(rateBox?.getAttribute('data-retry-after-sec')).toBe('2')
    expect(host.querySelector<HTMLInputElement>('#invite-wire-code')?.value).toBe('INV-RATE-LIMIT')
    expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true)

    await act(async () => {
      vi.advanceTimersByTime(2100)
    })
    expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false)
    vi.useRealTimers()

    // 3. 500 故障 -> transient_error，保留输入值，点击一键重试恢复成功后正常出交接卡
    fetchMock.mockResolvedValueOnce(jsonResponse(500, { error: 'Internal Server Error', requestId: RAW_REQUEST_UUID }))
    await setInviteInput('INV-RETRY-KEEP-ME')
    await clickSubmit()

    const errBox = host.querySelector('[data-invite-state="transient_error"]')
    expect(errBox).not.toBeNull()
    expect(host.querySelector<HTMLInputElement>('#invite-wire-code')?.value).toBe('INV-RETRY-KEEP-ME')
    expect(host.textContent ?? '').not.toMatch(UUID_RE)

    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        status: 'valid',
        handoffToken: 'test_handoff_token_recovered_500',
        expiresInSec: 600,
      }),
    )
    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-action="retry-verify"]')
    expect(retryBtn).not.toBeNull()
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => {
      retryBtn?.click()
    })

    expect(host.querySelector('[data-invite-state="valid"][data-signup-handoff-card="true"]')).not.toBeNull()
  })

  it('page.tsx 与三语切换（en / zh-CN / zh-TW）：整页渲染零简体残留/英文零中文，全部链接与按钮具备 min-h-11', async () => {
    const pageMod = await loadPage()

    for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) {
      cookieState.locale = locale
      intlState.locale = locale === 'zh-TW' ? 'zh-CN' : locale

      const meta = await pageMod.generateMetadata({
        searchParams: Promise.resolve({ lang: locale }),
      })
      expect(meta.title?.trim()).toBeTruthy()
      expect(meta.description?.trim()).toBeTruthy()

      const pageElement = await pageMod.default({
        searchParams: Promise.resolve({ lang: locale, utm_source: 'organic' }),
      })
      const html = renderToStaticMarkup(pageElement)
      expect(html).toContain('id="main"')

      if (locale === 'en') {
        expect(meta.title).not.toMatch(/[\u4e00-\u9fff]/)
        expect(html).not.toMatch(/[\u4e00-\u9fff]/)
      }
      if (locale === 'zh-TW') {
        expect(meta.title?.match(SIMPLIFIED_ONLY_CHAR_RE)).toBeNull()
        // 剥离 HTML 标签属性后核验全部可见繁体文案零简体残留
        const visibleText = html.replace(/<[^>]+>/g, ' ')
        for (const badWord of SIMPLIFIED_ONLY_WORDS) {
          expect(visibleText, `page.tsx zh-TW 残留简体词 "${badWord}"`).not.toContain(badWord)
        }
        const leaked = visibleText.match(SIMPLIFIED_ONLY_CHAR_RE)
        expect(leaked, `page.tsx zh-TW 残留简体字 "${leaked?.[0] ?? ''}"`).toBeNull()
      }
    }

    // 客户端内联三语切换与全部交互触控目标 >= 44px（min-h-11）核验
    await mountWorkbench({
      locale: 'en',
      adminUrl: 'https://admin.example.invalid',
      turnstileConfigured: true,
      turnstileSiteKey: '0x4AAAAAAATestTurnstileSiteKey',
    })

    for (const control of host.querySelectorAll('a, button, input[type="text"]')) {
      expect(control.className, `控件缺少 min-h-11: ${control.tagName} ${control.textContent}`).toContain('min-h-11')
    }
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    const twSwitch = host.querySelector<HTMLButtonElement>('button[data-locale-switch="zh-TW"]')
    expect(twSwitch).not.toBeNull()
    await act(async () => {
      twSwitch?.click()
    })
    expect(host.querySelector('[data-invite-wire-root="true"]')?.getAttribute('data-locale')).toBe('zh-TW')
    // 除语种切换按钮自身标注“简体中文”按钮名外，主内容区在 zh-TW 下零简体字残留
    const contentWithoutSwitcher = Array.from(host.querySelectorAll('[data-invite-wire-content="true"]'))
      .map((el) => el.textContent ?? '')
      .join(' ')
    expect(contentWithoutSwitcher.length).toBeGreaterThan(20)
    expect(contentWithoutSwitcher.match(SIMPLIFIED_ONLY_CHAR_RE)).toBeNull()
  })
})
