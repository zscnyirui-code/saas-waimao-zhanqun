// @vitest-environment happy-dom
// ADM-LOGIN-LIMITED-TIMEOUT（UI-AU-01 / P1）J2-03 锁定验收测试：
// 1. 连错 5 次返回 invalidCode，第 6 次进入 limited 锁定态并返回 retryAfterSec > 0（同时覆盖 prev 链式状态与同 challengeId 计数、新发码/成功登录重置）；
// 2. LoginForm 在 limited 态渲染 data-login-limited="true"、aria-live="polite" 实时解锁倒计时、换邮箱入口（重置回邮箱步）与联系支持（/help），主提交按钮 disabled 且绝不混显 invalidCode；
// 3. /login?reason=expired 严格白名单过滤（parseLoginReason）与安全站内回跳路径净化（sanitizeLoginNextPath 拦截 //evil.com、https://、/\、/login 等开放重定向），渲染 role="status" 过期横幅并透传 hidden next 至 verifyCode 跳转（无 next 时保持跳转 '/'）；
// 4. 短信通道 B-008 未接降级态（b008-disabled / SMS_PROVIDER_MODE=disabled）整块展示 smsNoSendNotice 并引导回邮箱，以及已接通态（connected）60 秒 aria-live="polite" 重发倒计时；
// 5. 中英文消息键集 100% 对称、英文零中文残留、零内部代号泄露、Tokens v2 零硬编码 hex 色值与 min-h-11（>=44px）触控目标。
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type CookieOptions = Record<string, unknown>
interface CookieWrite {
  name: string
  value: string
  options: CookieOptions
}

const jar = vi.hoisted(() => {
  const values = new Map<string, string>()
  const writes: CookieWrite[] = []
  const deletes: string[] = []
  const isExpiring = (value: string, options: CookieOptions) => {
    if (value === '') return true
    if (typeof options.maxAge === 'number' && options.maxAge <= 0) return true
    const exp = options.expires
    if (exp instanceof Date && exp.getTime() <= Date.now()) return true
    if (typeof exp === 'number' && exp <= Date.now()) return true
    return false
  }
  const store = {
    get(name: string) {
      const value = values.get(name)
      return value === undefined ? undefined : { name, value }
    },
    getAll() {
      return [...values.entries()].map(([name, value]) => ({ name, value }))
    },
    has(name: string) {
      return values.has(name)
    },
    set(a: string | ({ name: string; value: string } & CookieOptions), b?: string, c?: CookieOptions) {
      let name: string
      let value: string
      let options: CookieOptions
      if (typeof a === 'string') {
        name = a
        value = b ?? ''
        options = { ...(c ?? {}) }
      } else {
        const { name: n, value: v, ...rest } = a
        name = n
        value = v
        options = rest
      }
      writes.push({ name, value, options })
      if (isExpiring(value, options)) values.delete(name)
      else values.set(name, value)
      return store
    },
    delete(a: string | { name: string }) {
      const name = typeof a === 'string' ? a : a.name
      deletes.push(name)
      values.delete(name)
      return store
    },
  }
  const reset = () => {
    values.clear()
    writes.length = 0
    deletes.length = 0
  }
  return { values, writes, deletes, store, reset }
})

const nav = vi.hoisted(() => {
  class RedirectSignal extends Error {
    readonly url: string
    readonly digest: string
    constructor(url: string) {
      super(`NEXT_REDIRECT ${url}`)
      this.url = url
      this.digest = `NEXT_REDIRECT;replace;${url};307;`
    }
  }
  const redirect = vi.fn((url: string) => {
    throw new RedirectSignal(url)
  })
  return { RedirectSignal, redirect }
})

let currentLocale: 'zh-CN' | 'en' = 'zh-CN'

const AUTH_MESSAGES: Record<'zh-CN' | 'en', Record<string, string>> = {
  'zh-CN': {
    title: '登录',
    subtitle: '用工作邮箱收一个验证码登录。',
    email: '工作邮箱',
    emailHint: '验证码会发到这个邮箱。',
    code: '验证码',
    codeHint: '输入 6 位数字验证码，10 分钟内有效。',
    sendCode: '发送验证码',
    signIn: '登录',
    changeEmail: '换一个邮箱',
    codeSentTo: '验证码已发到 {email}。',
    invalidEmail: '邮箱格式不对，请检查后再试。',
    invalidCode: '验证码不对或已过期，请重新输入或重新发送。',
    unavailable: '当前环境还没接入正式登录，暂时不能登录。',
    devCodeNotice: '开发与测试环境不发邮件，验证码是：{code}',
    localOnlyNotice: '这是开发与测试环境的登录，用的是内置实现，不是正式的身份服务。',
    heroTitle: '交资料，得一个事实可追溯的外贸官网。',
    heroPoint1: '上传产品目录，AI 抽取参数，你确认后才上线',
    heroPoint2: '询盘、报价、收款在一个地方处理',
    heroPoint3: '社媒按授权自动发布，随时一键停止',
    legalNotice: '登录即表示同意服务条款和隐私政策。',
    'common.appName': '外贸建站与经营平台',
  },
  en: {
    title: 'Sign in',
    subtitle: 'Receive a verification code at your work email.',
    email: 'Work email',
    emailHint: 'We will send a one-time code to this address.',
    code: 'Verification code',
    codeHint: 'Enter the 6-digit code, valid for 10 minutes.',
    sendCode: 'Send code',
    signIn: 'Sign in',
    changeEmail: 'Use another email',
    codeSentTo: 'Code sent to {email}.',
    invalidEmail: 'Please enter a valid email address.',
    invalidCode: 'Verification code is invalid or expired.',
    unavailable: 'Sign-in is not available in this environment.',
    devCodeNotice: 'Local verification code: {code}',
    localOnlyNotice: 'Local development sign-in mode.',
    heroTitle: 'Turn product materials into a traceable B2B website.',
    heroPoint1: 'Upload catalogs and confirm extracted facts before publishing',
    heroPoint2: 'Manage inquiries, quotes, and payments in one workspace',
    heroPoint3: 'Publish social posts within approved rules',
    legalNotice: 'By signing in, you agree to the Terms and Privacy Policy.',
    'common.appName': 'B2B Commerce Platform',
  },
}

function translateKey(namespace: string | undefined, key: string, values?: Record<string, string | number>): string {
  const dict = AUTH_MESSAGES[currentLocale]
  const normalized = namespace === 'auth' ? key : key.startsWith('auth.') ? key.slice(5) : key
  let tpl = dict[normalized] ?? key
  if (values) {
    for (const [k, v] of Object.entries(values)) {
      tpl = tpl.replaceAll(`{${k}}`, String(v))
    }
  }
  return tpl
}

vi.mock('next/headers', () => ({
  cookies: async () => jar.store,
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({ redirect: nav.redirect, permanentRedirect: nav.redirect }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), refresh: vi.fn(), updateTag: vi.fn() }))
vi.mock('next-intl', () => ({
  useLocale: () => currentLocale,
  useTranslations: (ns?: string) => (key: string, values?: Record<string, string | number>) => translateKey(ns, key, values),
}))
vi.mock('next-intl/server', () => ({
  getTranslations: async (ns?: string) => (key: string, values?: Record<string, string | number>) => translateKey(ns, key, values),
}))
vi.mock('@/components/language-switcher', () => ({
  LanguageSwitcher: () => h('div', { 'data-testid': 'lang-switcher' }, 'Language'),
}))

const here = dirname(fileURLToPath(import.meta.url))
const loginDir = join(here, '../src/app/login')

let seq = 0
const uniqueEmail = (label: string) => `ui-au01-${label}-${Date.now()}-${++seq}@example.com`
const wrongCodeFor = (code: string) => String((Number(code) + 1) % 1000000).padStart(6, '0')

const form = (fields: Record<string, string>) => {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.set(k, v)
  return fd
}

async function expectRedirect(promise: Promise<unknown>, url: string) {
  let caught: unknown
  try {
    await promise
  } catch (e) {
    caught = e
  }
  expect(caught, `Expected redirect('${url}')`).toBeInstanceOf(nav.RedirectSignal)
  expect((caught as InstanceType<typeof nav.RedirectSignal>).url).toBe(url)
}

function setInputValue(input: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function collectSourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectSourceFiles(abs))
    else if (/\.(ts|tsx|json)$/.test(entry.name)) out.push(abs)
  }
  return out
}

describe('ADM-LOGIN-LIMITED-TIMEOUT (UI-AU-01 / P1)', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    jar.reset()
    nav.redirect.mockClear()
    currentLocale = 'zh-CN'
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('SMS_PROVIDER_MODE', '')
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    vi.useRealTimers()
    await act(async () => root.unmount())
    container.remove()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  async function mount(node: ReactNode) {
    await act(async () => root.render(node))
  }

  function get<T extends HTMLElement>(selector: string): T {
    const el = container.querySelector<T>(selector)
    if (!el) throw new Error(`Expected element matching ${selector}`)
    return el
  }

  it('1. 服务端核验：连错 1..5 次均返回 invalidCode，第 6 次返回 limited 且 retryAfterSec > 0（兼容 prev 链式与同 challengeId 重复提交，新发码或成功后重置）', async () => {
    vi.resetModules()
    const actions = await import('../src/app/login/actions.ts')
    const stateMod = await import('../src/app/login/state.ts')
    const guardMod = await import('../src/app/login/login-guard-model.ts')

    expect(stateMod.INITIAL_LOGIN_STATE).toEqual({ step: 'email' })
    expect(guardMod.MAX_INVALID_CODE_ATTEMPTS).toBe(5)

    // 路径 A：useActionState 链式传递 prev 状态
    const stepA = await actions.requestCode(stateMod.INITIAL_LOGIN_STATE, form({ email: uniqueEmail('chain') }))
    expect(stepA.step).toBe('code')
    const badCodeA = wrongCodeFor(stepA.devCode ?? '000000')

    let cur = stepA
    for (let attempt = 1; attempt <= 5; attempt++) {
      cur = await actions.verifyCode(cur, form({ code: badCodeA }))
      expect(cur.error, `attempt #${attempt} must be invalidCode`).toBe('invalidCode')
      expect(cur.failedAttempts).toBe(attempt)
    }

    const sixthA = await actions.verifyCode(cur, form({ code: badCodeA }))
    expect(sixthA.step).toBe('code')
    expect(sixthA.error).toBe('limited')
    expect(sixthA.retryAfterSec).toBeGreaterThan(0)
    expect(sixthA.retryAfterSec).toBeLessThanOrEqual(guardMod.LIMITED_LOCKOUT_SEC)

    // 路径 B：攻击者不回传 prev.failedAttempts，固定用初始 step 对同一 challengeId 连续重放错误码
    const stepB = await actions.requestCode(stateMod.INITIAL_LOGIN_STATE, form({ email: uniqueEmail('same-cid') }))
    const badCodeB = wrongCodeFor(stepB.devCode ?? '000000')
    for (let attempt = 1; attempt <= 5; attempt++) {
      const res = await actions.verifyCode(stepB, form({ code: badCodeB }))
      expect(res.error, `same-cid attempt #${attempt}`).toBe('invalidCode')
    }
    const sixthB = await actions.verifyCode(stepB, form({ code: badCodeB }))
    expect(sixthB.error).toBe('limited')
    expect(sixthB.retryAfterSec).toBeGreaterThan(0)

    // 重新发起 requestCode 获取新 challenge 后，错误计数归零，且连错 4 次后第 5 次输入正确码仍可成功登录
    const stepC = await actions.requestCode(stateMod.INITIAL_LOGIN_STATE, form({ email: uniqueEmail('recover') }))
    const badCodeC = wrongCodeFor(stepC.devCode ?? '000000')
    let curC = stepC
    for (let attempt = 1; attempt <= 4; attempt++) {
      curC = await actions.verifyCode(curC, form({ code: badCodeC }))
      expect(curC.error).toBe('invalidCode')
    }
    await expectRedirect(actions.verifyCode(curC, form({ code: stepC.devCode ?? '' })), '/')
  })

  it('2. LoginForm limited 锁定态 UI：连错 5 次后第 6 次显示 data-login-limited 卡片、aria-live="polite" 倒计时每秒递减、主按钮禁用、换邮箱重置与联系支持 /help，不混显 invalidCode', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    vi.resetModules()
    const { LoginForm } = await import('../src/app/login/login-form.tsx')

    await mount(h(LoginForm, { available: true }))
    const emailInput = get<HTMLInputElement>('input[name="email"]')
    await act(async () => setInputValue(emailInput, uniqueEmail('ui-lock')))
    await act(async () => get<HTMLButtonElement>('button[type="submit"]').click())

    // 已进入邮箱验证码步
    const codeInput = get<HTMLInputElement>('input[name="code"]')
    expect(codeInput).toBeTruthy()

    // 第 1..5 次提交错误码：显示 invalidCode，不显示 limited，提交按钮仍可用
    for (let attempt = 1; attempt <= 5; attempt++) {
      await act(async () => setInputValue(codeInput, '000000'))
      // 确保与真实 6 位 devCode 不撞码：若页面 devCodeNotice 恰好是 000000 则改填 999999
      const devNotice = container.textContent ?? ''
      const fallbackWrong = devNotice.includes('000000') ? '999999' : '000000'
      await act(async () => setInputValue(codeInput, fallbackWrong))
      await act(async () => get<HTMLButtonElement>('button[type="submit"]').click())

      expect(container.querySelector('[data-login-limited="true"]')).toBeNull()
      expect(get<HTMLElement>('#code-error[role="alert"]').textContent).toContain('验证码不对或已过期')
      expect(get<HTMLButtonElement>('button[type="submit"]').disabled).toBe(false)
    }

    // 第 6 次提交错误码：切换为 limited 锁定态，不再渲染 invalidCode 错误文本，主按钮禁用
    const devNotice = container.textContent ?? ''
    const sixthWrong = devNotice.includes('000000') ? '999999' : '000000'
    await act(async () => setInputValue(codeInput, sixthWrong))
    await act(async () => get<HTMLButtonElement>('button[type="submit"]').click())

    const limitedCard = get<HTMLElement>('[data-login-limited="true"]')
    expect(limitedCard).toBeTruthy()
    expect(container.querySelector('#code-error')).toBeNull()
    expect(container.textContent).not.toContain('验证码不对或已过期，请重新输入或重新发送。')

    const submitBtn = get<HTMLButtonElement>('button[type="submit"]')
    expect(submitBtn.disabled).toBe(true)

    const countdown = get<HTMLElement>('[data-limited-countdown]')
    expect(countdown.getAttribute('aria-live')).toBe('polite')
    const initialCountdownText = countdown.textContent ?? ''
    expect(initialCountdownText).toContain('15:00')

    // 推进 3 秒：倒计时实时递减
    await act(async () => {
      vi.advanceTimersByTime(3000)
    })
    expect(countdown.textContent).toContain('14:57')
    expect(submitBtn.disabled).toBe(true)

    // 联系支持入口指向 /help 且满足 44px 触控尺寸
    const supportLink = get<HTMLAnchorElement>('a[data-limited-action="contact-support"]')
    expect(supportLink.getAttribute('href')).toBe('/help')
    expect(supportLink.className).toContain('min-h-11')

    // 点击「换邮箱」入口：重置回干净的邮箱输入步
    const switchEmail = get<HTMLElement>('[data-limited-action="switch-email"]')
    expect(switchEmail.className).toContain('min-h-11')
    await act(async () => switchEmail.click())

    expect(container.querySelector('[data-login-limited="true"]')).toBeNull()
    expect(get<HTMLInputElement>('input[name="email"]')).toBeTruthy()
  })

  it('3. reason 白名单与 next 安全回跳：过滤非法 reason 与开放重定向，渲染 role="status" 会话过期横幅并在登录成功后安全跳回 next（缺省仍跳 "/"）', async () => {
    vi.resetModules()
    const guardMod = await import('../src/app/login/login-guard-model.ts')
    const actions = await import('../src/app/login/actions.ts')
    const stateMod = await import('../src/app/login/state.ts')
    const LoginPageMod = await import('../src/app/login/page.tsx')

    // parseLoginReason 严格白名单
    expect(guardMod.parseLoginReason('expired')).toBe('expired')
    for (const badReason of ['', 'invalid', 'hacked', '<script>alert(1)</script>', 'EXPIRED', ['expired'], undefined, null]) {
      expect(guardMod.parseLoginReason(badReason)).toBeNull()
    }

    // sanitizeLoginNextPath 严格站内相对路径净化
    expect(guardMod.sanitizeLoginNextPath('/inquiries')).toBe('/inquiries')
    expect(guardMod.sanitizeLoginNextPath('/mobile/approvals?tab=quotes')).toBe('/mobile/approvals?tab=quotes')
    for (const unsafeNext of [
      '',
      '//evil.com',
      '///evil.com',
      'https://evil.com/inquiries',
      'http://evil.com',
      '/\\evil.com',
      'javascript:alert(1)',
      '/login',
      '/login?reason=expired',
      '/login/recover',
      '/../secret',
      '/inquiries\r\nSet-Cookie:x=1',
      ['/inquiries'],
      undefined,
      null,
    ]) {
      expect(guardMod.sanitizeLoginNextPath(unsafeNext), `must reject ${String(unsafeNext)}`).toBeNull()
    }

    // LoginPage 携带合法 reason=expired & next=/mobile/approvals?tab=quotes
    const validPageTree = await LoginPageMod.default({
      searchParams: Promise.resolve({ reason: 'expired', next: '/mobile/approvals?tab=quotes' }),
    })
    await mount(validPageTree)

    const expiredBanner = get<HTMLElement>('[data-login-reason="expired"]')
    expect(expiredBanner.getAttribute('role')).toBe('status')
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(expiredBanner.textContent).toContain('登录已过期')

    const hiddenNext = get<HTMLInputElement>('input[type="hidden"][name="next"]')
    expect(hiddenNext.value).toBe('/mobile/approvals?tab=quotes')

    // LoginPage 携带恶意 reason 与开放重定向 next：全部被过滤且不渲染横幅或 hidden next
    const maliciousPageTree = await LoginPageMod.default({
      searchParams: Promise.resolve({ reason: '<img src=x onerror=alert(1)>', next: '//evil.com/phish' }),
    })
    await mount(maliciousPageTree)
    expect(container.querySelector('[data-login-reason]')).toBeNull()
    expect(container.querySelector('input[name="next"]')).toBeNull()

    // verifyCode：合法 next 跳回目标页；非法 next 回退跳 '/'；缺省 next 保持跳 '/'
    const stepSafe = await actions.requestCode(stateMod.INITIAL_LOGIN_STATE, form({ email: uniqueEmail('next-ok') }))
    await expectRedirect(
      actions.verifyCode(stepSafe, form({ code: stepSafe.devCode ?? '', next: '/mobile/approvals?tab=quotes' })),
      '/mobile/approvals?tab=quotes',
    )

    const stepBlocked = await actions.requestCode(stateMod.INITIAL_LOGIN_STATE, form({ email: uniqueEmail('next-evil') }))
    await expectRedirect(actions.verifyCode(stepBlocked, form({ code: stepBlocked.devCode ?? '', next: '//evil.com' })), '/')

    const stepDefault = await actions.requestCode(stateMod.INITIAL_LOGIN_STATE, form({ email: uniqueEmail('next-none') }))
    await expectRedirect(actions.verifyCode(stepDefault, form({ code: stepDefault.devCode ?? '' })), '/')
  })

  it('4. 短信通道 B-008 未接整块降级与已接通 60 秒 aria-live="polite" 重发倒计时', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    vi.resetModules()
    vi.stubEnv('SMS_PROVIDER_MODE', 'disabled')
    const LoginPageMod = await import('../src/app/login/page.tsx')
    const { LoginForm } = await import('../src/app/login/login-form.tsx')

    // (a) B-008 未接通（SMS_PROVIDER_MODE=disabled -> b008-disabled）：切到短信时整块展示 smsNoSendNotice 降级卡并引导回邮箱
    const degradedTree = await LoginPageMod.default({ searchParams: Promise.resolve({}) })
    await mount(degradedTree)
    await act(async () => get<HTMLButtonElement>('button[data-sms-action="open-sms"]').click())

    const degradedCard = get<HTMLElement>('[data-sms-b008-degraded="true"]')
    expect(degradedCard).toBeTruthy()
    expect(container.querySelector('input[name="phone"]')).toBeNull()
    expect(container.querySelector('input[name="smsCode"]')).toBeNull()
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(degradedCard.textContent).toContain('当前环境暂未接入短信通道')

    const backBtn = get<HTMLButtonElement>('button[data-sms-action="back-to-email"]')
    expect(backBtn.className).toContain('min-h-11')
    await act(async () => backBtn.click())
    expect(get<HTMLElement>('[data-login-channel]').dataset.loginChannel).toBe('email')
    expect(get<HTMLInputElement>('input[name="email"]')).toBeTruthy()

    // (b) 短信通道已接通（smsChannelMode="connected"）：验证码步展示 60 秒 aria-live="polite" 重发倒计时，归零后可重发并重置 60 秒
    await mount(h(LoginForm, { available: true, smsChannelMode: 'connected' }))
    await act(async () => get<HTMLButtonElement>('button[data-sms-action="open-sms"]').click())
    await act(async () => {
      setInputValue(get<HTMLSelectElement>('select[name="dialCode"]'), '+86')
      setInputValue(get<HTMLInputElement>('input[name="phone"]'), '138 0000 0000')
    })
    await act(async () => get<HTMLButtonElement>('button[type="submit"]').click())

    expect(get<HTMLElement>('[data-sms-step]').dataset.smsStep).toBe('code')
    const resendCountdown = get<HTMLElement>('[data-sms-resend-countdown]')
    expect(resendCountdown.getAttribute('aria-live')).toBe('polite')
    expect(resendCountdown.textContent).toContain('60')

    const resendBtn = get<HTMLButtonElement>('button[data-sms-action="resend-code"]')
    expect(resendBtn.className).toContain('min-h-11')
    expect(resendBtn.disabled).toBe(true)

    await act(async () => {
      vi.advanceTimersByTime(25_000)
    })
    expect(resendCountdown.textContent).toContain('35')
    expect(resendBtn.disabled).toBe(true)

    await act(async () => {
      vi.advanceTimersByTime(35_000)
    })
    expect(resendBtn.disabled).toBe(false)

    await act(async () => resendBtn.click())
    expect(resendBtn.disabled).toBe(true)
    expect(resendCountdown.textContent).toContain('60')
  })

  it('5. 双语键集 100% 对称、英文全态零中文残留与零内部编号泄露、Tokens v2 零硬编码 hex 色值与 390px 触控规范', async () => {
    const msgDir = join(loginDir, 'messages')
    const zh = JSON.parse(readFileSync(join(msgDir, 'zh-CN.json'), 'utf8')) as Record<string, string>
    const en = JSON.parse(readFileSync(join(msgDir, 'en.json'), 'utf8')) as Record<string, string>

    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
    const forbiddenCodeRe = /\b(?:B-007|B-008|UI-AU-01|ADM-LOGIN-LIMITED-TIMEOUT|R2|R3)\b/
    for (const [k, v] of Object.entries(zh)) {
      expect(v.trim(), `zh-CN:${k}`).not.toBe('')
      expect(v, `zh-CN:${k} internal code leak`).not.toMatch(forbiddenCodeRe)
    }
    for (const [k, v] of Object.entries(en)) {
      expect(v.trim(), `en:${k}`).not.toBe('')
      expect(v, `en:${k} must not contain Chinese`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `en:${k} internal code leak`).not.toMatch(forbiddenCodeRe)
    }

    // apps/admin/src/app/login/** 源码零硬编码 hex 色值，且 page.tsx 不含硬编码 t('auth.subtitle')
    for (const file of collectSourceFiles(loginDir)) {
      const src = stripComments(readFileSync(file, 'utf8'))
      expect(src.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [], `${file} must not hardcode hex colors`).toEqual([])
    }
    expect(readFileSync(join(loginDir, 'page.tsx'), 'utf8')).not.toContain("t('auth.subtitle')")

    // 英文模式下渲染过期横幅 + B-008 降级态 + limited 锁定态 + connected 重发态，断言 DOM 零中文残留
    currentLocale = 'en'
    vi.resetModules()
    const { LoginForm } = await import('../src/app/login/login-form.tsx')

    await mount(
      h(LoginForm, {
        available: true,
        reason: 'expired',
        nextPath: '/inquiries',
        smsChannelMode: 'b008-disabled',
      }),
    )
    expect(get<HTMLElement>('[data-login-reason="expired"]').textContent).not.toMatch(/[\u4e00-\u9fff]/)
    await act(async () => get<HTMLButtonElement>('button[data-sms-action="open-sms"]').click())
    expect(get<HTMLElement>('[data-sms-b008-degraded="true"]').textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/)

    // 英文模式切回邮箱并触发 6 次错误进入 limited 态，确认全屏无中文且无 invalidCode 混显
    await act(async () => get<HTMLButtonElement>('button[data-sms-action="back-to-email"]').click())
    await act(async () => setInputValue(get<HTMLInputElement>('input[name="email"]'), uniqueEmail('en-lock')))
    await act(async () => get<HTMLButtonElement>('button[type="submit"]').click())
    const codeInput = get<HTMLInputElement>('input[name="code"]')
    const wrong = (container.textContent ?? '').includes('000000') ? '999999' : '000000'
    for (let i = 1; i <= 6; i++) {
      await act(async () => setInputValue(codeInput, wrong))
      await act(async () => get<HTMLButtonElement>('button[type="submit"]').click())
    }
    expect(get<HTMLElement>('[data-login-limited="true"]')).toBeTruthy()
    expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(container.textContent).not.toContain(AUTH_MESSAGES.en.invalidCode)
  })
})
