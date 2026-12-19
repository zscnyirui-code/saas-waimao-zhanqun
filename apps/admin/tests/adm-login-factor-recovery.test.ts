// @vitest-environment happy-dom
// ADM-LOGIN-FACTOR-RECOVERY（P0）独立验收锁测（J2-03 TDD 测试先行）：
// 1. /login/recover 公开路由（未完成完整会话可访问，<main id="main" className="... bg-canvas ...">）、loading/error 边界与 URL next 开放重定向白名单净化；
// 2. 6 位动态码（TOTP）核验：仅过邮箱码未过第二因素绝不标记会话完成，inputMode="numeric" + autocomplete="one-time-code"，核验通过后安全跳回净化后的站内路径；
// 3. 一次性恢复码（xxxx-xxxx）核验：同页一键切换、严格格式校验、单次消耗+剩余可用数量提示+低余量重新生成告警、重复使用已消耗恢复码明确错误拦截；
// 4. 无恢复码 72 小时安全冷静期人工申诉：四字段必填与格式校验、POST /api/account/recovery/appeals 后展示 72h 倒计时+通知工作区全部管理员+邮件未接通站内信诚实说明+脱敏工单号；
// 5. 防账号/邮箱枚举铁律：存在与不存在邮箱提交申诉均返回统一中性回执结构与文案，零账号存在性泄露；
// 6. 四态诚实守卫（连错限次锁定 limited、404/501 未接入 not_connected、500 可重试 server_error）、36 位 UUID 全量脱敏、Tokens v2、min-h-11 与 zh-CN/en 双语 100% 递归对称。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { currentSessionMock, getLocaleMock, nav } = vi.hoisted(() => {
  class RedirectSignal extends Error {
    readonly url: string
    readonly digest: string
    constructor(url: string) {
      super(`NEXT_REDIRECT ${url}`)
      this.url = url
      this.digest = `NEXT_REDIRECT;replace;${url};307;`
    }
  }
  return {
    currentSessionMock: vi.fn<() => Promise<{ tenantId: string; userId: string } | null>>(async () => null),
    getLocaleMock: vi.fn<() => Promise<string>>(async () => 'zh-CN'),
    nav: {
      RedirectSignal,
      redirect: vi.fn((url: string) => {
        throw new RedirectSignal(url)
      }),
    },
  }
})

vi.mock('@/server/session', () => ({
  currentSession: currentSessionMock,
  requireSession: vi.fn(async () => {
    throw new Error('FORBIDDEN_REQUIRE_SESSION_ON_PUBLIC_RECOVER_ROUTE')
  }),
}))

vi.mock('next-intl/server', () => ({
  getLocale: getLocaleMock,
  getRequestConfig: (cb: unknown) => cb,
}))

vi.mock('next/navigation', () => ({
  redirect: nav.redirect,
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const ADMIN_SRC = resolve(HERE, '../src')
const RECOVER_DIR = resolve(ADMIN_SRC, 'app/login/recover')

const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const FORBIDDEN_INTERNAL_TOKENS = [
  /\bL07\b/i,
  /\bUI-AU-03\b/i,
  /\bUI-AU-02\b/i,
  /\bUI-AU-01\b/i,
  /\bA1-08\b/i,
  /\bA1-06\b/i,
  /\bB-008\b/i,
  /\bF01\b/i,
  /\brecoverhold\b/i,
  /\bL09\b/i,
  /\bL12\b/i,
  /模拟/,
  /原型演示/,
  /不展示写死假数/,
]

type FactorRecoveryMode = 'totp' | 'recovery_code' | 'appeal'

interface FactorRecoveryWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly nextPath?: string | null
  readonly challengeId?: string | null
  readonly initialMode?: FactorRecoveryMode
  readonly emailVerifiedPendingFactor?: boolean
  readonly onNavigate?: (safeInternalPath: string) => void
}

interface FactorRecoveryWorkbenchMod {
  readonly FactorRecoveryWorkbench: ComponentType<FactorRecoveryWorkbenchProps>
}

interface FactorRecoveryModelMod {
  readonly sanitizeRecoveryNextPath: (raw: unknown, fallback?: string) => string
}

async function loadRecoverModule<T>(relFromRecover: string): Promise<T> {
  const abs = resolve(RECOVER_DIR, relFromRecover)
  return (await import(/* @vite-ignore */ abs)) as T
}

function requireEl<T extends Element>(container: ParentNode, selector: string): T {
  const found = container.querySelector<T>(selector)
  if (!found) {
    throw new Error(`Expected DOM element matching selector: ${selector}`)
  }
  return found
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

function collectFiles(dir: string): string[] {
  const out: string[] = []
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectFiles(abs))
    else if (entry.isFile()) out.push(abs)
  }
  return out.sort()
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (setter) setter.call(input, value)
  else input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('ADM-LOGIN-FACTOR-RECOVERY · 公开第二因素核验、一次性恢复码与 72 小时恢复申诉工作台', () => {
  let host: HTMLDivElement
  let root: Root
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    currentSessionMock.mockReset()
    currentSessionMock.mockResolvedValue(null)
    getLocaleMock.mockReset()
    getLocaleMock.mockResolvedValue('zh-CN')
    nav.redirect.mockClear()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  async function mount(node: ReactNode) {
    await act(async () => root.render(node))
  }

  async function mountWithIntl(locale: 'zh-CN' | 'en', node: ReactNode) {
    const providerProps = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: node }
    await act(async () => root.render(h(NextIntlClientProvider, providerProps)))
  }

  it('公开路由 /login/recover、loading/error 边界、Tokens v2 与中英双语 100% 递归对称且无内部代号泄露', async () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'factor-recovery-model.ts',
      'factor-recovery-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const name of requiredFiles) {
      expect(existsSync(join(RECOVER_DIR, name)), `缺少 login/recover/${name}`).toBe(true)
    }

    const allFiles = collectFiles(RECOVER_DIR)
    for (const file of allFiles) {
      const rel = file.slice(REPO_ROOT.length + 1)
      const content = readFileSync(file, 'utf8')
      if (file.endsWith('.ts') || file.endsWith('.tsx')) {
        expect(content, `${rel} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
        expect(content, `${rel} 禁止 rgb/hsl 硬编码色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
        expect(content, `${rel} 禁止任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      }
      if (file.endsWith('.json') || file.endsWith('.tsx')) {
        for (const pattern of FORBIDDEN_INTERNAL_TOKENS) {
          expect(content, `${rel} 不得包含内部代号或调试词 ${pattern}`).not.toMatch(pattern)
        }
      }
    }

    const errorSrc = readFileSync(join(RECOVER_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(RECOVER_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(RECOVER_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en:${key} 不能为空`).not.toBe('')
      expect(val, `en:${key} 禁止残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
    }

    // 校验 loading.tsx 与 error.tsx 符合统一路由状态边界规范
    const loadingMod = await loadRecoverModule<{ default: ComponentType }>('loading.tsx')
    await mountWithIntl('zh-CN', h(loadingMod.default))
    expect(host.querySelector('[data-route-state="loading"]')?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()

    const errorMod = await loadRecoverModule<{
      default: ComponentType<{ error: Error & { digest?: string }; reset: () => void }>
    }>('error.tsx')
    const resetSpy = vi.fn()
    await mountWithIntl('en', h(errorMod.default, { error: new Error('postgres://secret@db/app'), reset: resetSpy }))
    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent).not.toContain('postgres://')
    const retryBtn = requireEl<HTMLButtonElement>(host, 'button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)

    // 校验公开路由 page.tsx 在未完成完整会话时直接渲染 <main id="main" className="... bg-canvas ..."> 且对 next=//evil 安全净化
    const pageMod = await loadRecoverModule<{
      default: (props?: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) => Promise<ReactNode>
    }>('page.tsx')
    const pageTree = await pageMod.default({
      searchParams: Promise.resolve({
        next: '//evil.attacker.example/steal',
        challenge: '550e8400-e29b-41d4-a716-446655440000',
      }),
    })
    await mount(pageTree)
    const mainEl = requireEl<HTMLElement>(host, 'main#main')
    expect(mainEl.className).toContain('bg-canvas')
    expect(host.querySelector('[data-workbench="login-factor-recovery"]')?.getAttribute('data-session-completed')).toBe('false')
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
    expect(nav.redirect).not.toHaveBeenCalled()

    // 若已完成完整会话，访问 /login/recover?next=//evil 也必须被净化为跳回 '/' 而绝不跳去 //evil
    currentSessionMock.mockResolvedValueOnce({ tenantId: 't-1', userId: 'u-1' })
    await expect(
      pageMod.default({
        searchParams: Promise.resolve({ next: '//evil.attacker.example' }),
      }),
    ).rejects.toMatchObject({ url: '/' })
  })

  it('6 位动态码（TOTP）核验：未过第二因素前会话绝不标记完成，校验 inputMode/autocomplete 并拦截 next=//evil 开放重定向', async () => {
    const { FactorRecoveryWorkbench } = await loadRecoverModule<FactorRecoveryWorkbenchMod>('factor-recovery-workbench.tsx')
    const { sanitizeRecoveryNextPath } = await loadRecoverModule<FactorRecoveryModelMod>('factor-recovery-model.ts')

    expect(sanitizeRecoveryNextPath('//evil')).toBe('/')
    expect(sanitizeRecoveryNextPath('//evil.com/path')).toBe('/')
    expect(sanitizeRecoveryNextPath('https://evil.com/path')).toBe('/')
    expect(sanitizeRecoveryNextPath('javascript:alert(1)')).toBe('/')
    expect(sanitizeRecoveryNextPath('/\\evil.com')).toBe('/')
    expect(sanitizeRecoveryNextPath('/login/recover')).toBe('/')
    expect(sanitizeRecoveryNextPath('/inquiries?tab=assigned')).toBe('/inquiries?tab=assigned')

    const onNavigate = vi.fn()
    await mount(
      h(FactorRecoveryWorkbench, {
        locale: 'zh-CN',
        nextPath: '//evil.example/open-redirect',
        challengeId: 'chl_pending_2fa_01',
        emailVerifiedPendingFactor: true,
        onNavigate,
      }),
    )

    const workbench = requireEl<HTMLElement>(host, '[data-workbench="login-factor-recovery"]')
    expect(workbench.getAttribute('data-session-completed')).toBe('false')
    expect(host.querySelector('[data-slot="pending-factor-banner"]')).not.toBeNull()

    const totpInput = requireEl<HTMLInputElement>(host, 'input[name="totpCode"]')
    expect(totpInput.getAttribute('inputmode')).toBe('numeric')
    expect(totpInput.getAttribute('autocomplete')).toBe('one-time-code')
    expect(totpInput.className).toContain('min-h-11')

    const submitBtn = requireEl<HTMLButtonElement>(host, 'button[data-action="submit-totp"]')
    expect(submitBtn.className).toContain('min-h-11')

    // 非法动态码格式：客户端直接拦截，0 网络请求，会话仍未完成
    await act(async () => {
      setInputValue(totpInput, '12ab5')
    })
    await act(async () => {
      submitBtn.click()
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(totpInput.getAttribute('aria-invalid')).toBe('true')
    expect(workbench.getAttribute('data-session-completed')).toBe('false')
    expect(onNavigate).not.toHaveBeenCalled()

    // 合法 6 位动态码核验成功，且即使服务端试图返回 redirectTo: '//evil.server' 也被净化回 '/'
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { ok: true, verified: true, redirectTo: '//evil.server/hijack' }))
    await act(async () => {
      setInputValue(totpInput, '482910')
    })
    await act(async () => {
      submitBtn.click()
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [reqUrl, reqInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(reqUrl).toBe('/api/account/2fa/verify')
    expect(JSON.parse(String(reqInit.body))).toMatchObject({
      method: 'totp',
      code: '482910',
      challengeId: 'chl_pending_2fa_01',
      next: '/',
    })
    expect(workbench.getAttribute('data-session-completed')).toBe('true')
    expect(onNavigate).toHaveBeenCalledWith('/')

    // 验证合法站内 nextPath 在 TOTP 通过后安全跳回对应站内路径
    const onNavigateSafe = vi.fn()
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { ok: true, verified: true }))
    await mount(
      h(FactorRecoveryWorkbench, {
        locale: 'en',
        nextPath: '/quotes?status=pending',
        challengeId: 'chl_pending_2fa_02',
        onNavigate: onNavigateSafe,
      }),
    )
    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    const enTotpInput = requireEl<HTMLInputElement>(host, 'input[name="totpCode"]')
    const enSubmitBtn = requireEl<HTMLButtonElement>(host, 'button[data-action="submit-totp"]')
    await act(async () => {
      setInputValue(enTotpInput, '903417')
    })
    await act(async () => {
      enSubmitBtn.click()
    })
    expect(onNavigateSafe).toHaveBeenCalledWith('/quotes?status=pending')
  })

  it('一次性恢复码（xxxx-xxxx）核验：同页切换、格式校验、剩余数量与低余量重新生成提示、重复使用明确拦截', async () => {
    const { FactorRecoveryWorkbench } = await loadRecoverModule<FactorRecoveryWorkbenchMod>('factor-recovery-workbench.tsx')

    // 模拟服务端单次哈希恢复码账本（初始仅剩 2 个有效恢复码）
    const activeCodes = new Set(['A7F2-9K3M', 'Q4W8-2P6R'])
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string; code?: string }
      if (body.method !== 'recovery_code' || typeof body.code !== 'string') {
        return jsonResponse(400, { code: 'invalid_input' })
      }
      if (!activeCodes.has(body.code)) {
        return jsonResponse(409, { code: 'recovery_code_consumed' })
      }
      activeCodes.delete(body.code)
      return jsonResponse(200, {
        ok: true,
        verified: true,
        remainingCodes: activeCodes.size,
      })
    })

    await mount(
      h(FactorRecoveryWorkbench, {
        locale: 'zh-CN',
        nextPath: '/settings',
        challengeId: 'chl_rec_test',
      }),
    )

    // 同页一键切换至“使用恢复码”模式
    const switchBtn = requireEl<HTMLButtonElement>(host, 'button[data-action="switch-to-recovery-code"]')
    expect(switchBtn.className).toContain('min-h-11')
    await act(async () => switchBtn.click())

    const codeInput = requireEl<HTMLInputElement>(host, 'input[name="recoveryCode"]')
    const verifyBtn = requireEl<HTMLButtonElement>(host, 'button[data-action="submit-recovery-code"]')
    expect(verifyBtn.className).toContain('min-h-11')

    // 非 xxxx-xxxx 格式直接拦截，0 网络请求
    for (const bad of ['12345678', '123-4567', '12345-6789', 'ABCD_EFGH']) {
      await act(async () => {
        setInputValue(codeInput, bad)
      })
      await act(async () => verifyBtn.click())
      expect(fetchMock).not.toHaveBeenCalled()
      expect(codeInput.getAttribute('aria-invalid')).toBe('true')
    }

    // 第一次使用合法恢复码 a7f2-9k3m -> 规范化为 A7F2-9K3M 核验通过，提示剩余 1 个并触发低余量重新生成告警
    await act(async () => {
      setInputValue(codeInput, 'a7f2-9k3m')
    })
    await act(async () => verifyBtn.click())

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-recovery-stage="verified_recovery_code"]')).not.toBeNull()
    expect(host.querySelector('[data-workbench="login-factor-recovery"]')?.getAttribute('data-session-completed')).toBe('true')
    const remainingEl = requireEl<HTMLElement>(host, '[data-slot="remaining-recovery-codes"]')
    expect(remainingEl.getAttribute('data-remaining-codes')).toBe('1')
    expect(remainingEl.textContent).toContain('1')
    expect(host.querySelector('[data-slot="low-recovery-codes-warning"]')).not.toBeNull()
    expect(host.querySelector<HTMLAnchorElement>('a[data-action="continue-to-next"]')?.getAttribute('href')).toBe('/settings')

    // 第二次重复使用已消耗的同一恢复码 A7F2-9K3M -> 明确返回错误拦截，绝不标记会话完成
    await mount(
      h(FactorRecoveryWorkbench, {
        locale: 'zh-CN',
        nextPath: '/settings',
        initialMode: 'recovery_code',
        challengeId: 'chl_rec_replay',
      }),
    )
    const replayInput = requireEl<HTMLInputElement>(host, 'input[name="recoveryCode"]')
    const replayBtn = requireEl<HTMLButtonElement>(host, 'button[data-action="submit-recovery-code"]')
    await act(async () => {
      setInputValue(replayInput, 'A7F2-9K3M')
    })
    await act(async () => replayBtn.click())

    expect(host.querySelector('[data-workbench="login-factor-recovery"]')?.getAttribute('data-session-completed')).toBe('false')
    const consumedAlert = requireEl<HTMLElement>(host, '[data-slot="recovery-code-consumed-error"]')
    expect(consumedAlert.getAttribute('role')).toBe('alert')
  })

  it('无恢复码 72 小时人工申诉：客户端必填与格式校验、72h 倒计时+通知全部管理员+站内信诚实说明+脱敏工单号，且存在/不存在邮箱统一防枚举回执', async () => {
    const { FactorRecoveryWorkbench } = await loadRecoverModule<FactorRecoveryWorkbenchMod>('factor-recovery-workbench.tsx')

    await mount(
      h(FactorRecoveryWorkbench, {
        locale: 'zh-CN',
        initialMode: 'totp',
      }),
    )

    // 从核验页切换至账号恢复申诉表单
    const toAppealBtn = requireEl<HTMLButtonElement>(host, 'button[data-action="switch-to-appeal"]')
    expect(toAppealBtn.className).toContain('min-h-11')
    await act(async () => toAppealBtn.click())

    const wsInput = requireEl<HTMLInputElement>(host, 'input[name="workspaceIdentifier"]')
    const emailInput = requireEl<HTMLInputElement>(host, 'input[name="accountEmail"]')
    const docInput = requireEl<HTMLInputElement>(host, 'input[name="businessDocumentNumber"]')
    const contactInput = requireEl<HTMLInputElement>(host, 'input[name="alternateContact"]')
    const submitAppealBtn = requireEl<HTMLButtonElement>(host, 'button[data-action="submit-appeal"]')

    expect(submitAppealBtn.className).toContain('min-h-11')

    // 空表单提交 -> 4 个字段全部报错拦截，0 网络请求
    await act(async () => submitAppealBtn.click())
    expect(fetchMock).not.toHaveBeenCalled()
    expect(wsInput.getAttribute('aria-invalid')).toBe('true')
    expect(emailInput.getAttribute('aria-invalid')).toBe('true')
    expect(docInput.getAttribute('aria-invalid')).toBe('true')
    expect(contactInput.getAttribute('aria-invalid')).toBe('true')

    // 格式错误提交 -> 仍 0 网络请求
    await act(async () => {
      setInputValue(wsInput, '!')
      setInputValue(emailInput, 'not-an-email')
      setInputValue(docInput, '12')
      setInputValue(contactInput, 'bad')
    })
    await act(async () => submitAppealBtn.click())
    expect(fetchMock).not.toHaveBeenCalled()
    expect(emailInput.getAttribute('aria-invalid')).toBe('true')
    expect(contactInput.getAttribute('aria-invalid')).toBe('true')

    // 提交场景 A：系统内【存在】的注册邮箱（后端甚至带了 accountExists: true 与原始 UUID 工单号、mailSent: false）
    fetchMock.mockResolvedValueOnce(
      jsonResponse(201, {
        ok: true,
        accountExists: true,
        message: '已找到该账号',
        caseId: 'rec2fa-11111111-2222-4333-8444-555555555555',
        mailSent: false,
      }),
    )

    await act(async () => {
      setInputValue(wsInput, 'acme-hardware')
      setInputValue(emailInput, 'owner@acme-hardware.com')
      setInputValue(docInput, '91440300MA5F8K2X9L')
      setInputValue(contactInput, '+86 13800138000')
    })
    await act(async () => submitAppealBtn.click())

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [appealUrl, appealInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(appealUrl).toBe('/api/account/recovery/appeals')
    expect(JSON.parse(String(appealInit.body))).toEqual({
      workspaceIdentifier: 'acme-hardware',
      accountEmail: 'owner@acme-hardware.com',
      businessDocumentNumber: '91440300MA5F8K2X9L',
      alternateContact: '+86 13800138000',
    })

    // 72 小时冷静期回执核验（冷静期内会话绝不提前完成）
    expect(host.querySelector('[data-recovery-stage="cooldown_hold"]')).not.toBeNull()
    expect(host.querySelector('[data-workbench="login-factor-recovery"]')?.getAttribute('data-session-completed')).toBe('false')
    const countdownA = requireEl<HTMLElement>(host, '[data-slot="cooldown-countdown"]')
    expect(countdownA.getAttribute('aria-live')).toBe('polite')
    expect(countdownA.textContent).toContain('72:00:00')

    const adminNoticeA = requireEl<HTMLElement>(host, '[data-slot="admin-notify-notice"]')
    expect(adminNoticeA.getAttribute('data-notification-channel')).toBe('in_app_only')
    expect(adminNoticeA.textContent).toContain('管理员')
    expect(host.querySelector('[data-slot="notification-channel-disclosure"]')?.textContent).toContain('站内')

    const ticketCodeA = requireEl<HTMLElement>(host, '[data-slot="appeal-ticket-code"]').textContent?.trim() ?? ''
    expect(ticketCodeA).toMatch(/^APL-[A-Z0-9]{6}$/)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // 提取回执文本（去除具体脱敏工单号后用于防枚举 1:1 比对）
    const normalizedTextA = (host.textContent ?? '').replace(ticketCodeA, 'APL-TICKET')

    // 提交场景 B：系统内【不存在】的注册邮箱（后端带了 accountExists: false 与 message: '该邮箱不存在'）
    fetchMock.mockResolvedValueOnce(
      jsonResponse(201, {
        ok: true,
        accountExists: false,
        userFound: false,
        message: '该邮箱不存在',
        caseId: 'rec2fa-99999999-8888-4777-8666-444444444444',
        mailSent: false,
      }),
    )

    await mount(
      h(FactorRecoveryWorkbench, {
        locale: 'zh-CN',
        initialMode: 'appeal',
      }),
    )
    const wsInputB = requireEl<HTMLInputElement>(host, 'input[name="workspaceIdentifier"]')
    const emailInputB = requireEl<HTMLInputElement>(host, 'input[name="accountEmail"]')
    const docInputB = requireEl<HTMLInputElement>(host, 'input[name="businessDocumentNumber"]')
    const contactInputB = requireEl<HTMLInputElement>(host, 'input[name="alternateContact"]')
    const submitAppealBtnB = requireEl<HTMLButtonElement>(host, 'button[data-action="submit-appeal"]')

    await act(async () => {
      setInputValue(wsInputB, 'ghost-workspace')
      setInputValue(emailInputB, 'nonexistent@nowhere.example')
      setInputValue(docInputB, 'BR-2026-889900')
      setInputValue(contactInputB, 'backup@nowhere.example')
    })
    await act(async () => submitAppealBtnB.click())

    const ticketCodeB = requireEl<HTMLElement>(host, '[data-slot="appeal-ticket-code"]').textContent?.trim() ?? ''
    expect(ticketCodeB).toMatch(/^APL-[A-Z0-9]{6}$/)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    const fullTextB = host.textContent ?? ''
    const normalizedTextB = fullTextB.replace(ticketCodeB, 'APL-TICKET')

    // 防邮箱枚举铁律：存在邮箱与不存在邮箱回执文案与结构 100% 一致，且严禁出现任何存在性泄露词
    expect(normalizedTextB).toBe(normalizedTextA)
    for (const leakyPhrase of ['该邮箱不存在', '已找到该账号', '账号不存在', '未注册', 'does not exist', 'account found', 'email not found']) {
      expect(fullTextB).not.toContain(leakyPhrase)
    }
  })

  it('四态诚实守卫：连错 5 次后第 6 次进入 limited 锁定态、404/501 未接入诚实态与 500 保留输入可重试态', async () => {
    const { FactorRecoveryWorkbench } = await loadRecoverModule<FactorRecoveryWorkbenchMod>('factor-recovery-workbench.tsx')

    // 1) 连错 5 次保持行内报错，第 6 次进入 limited 限次锁定倒计时态且禁用核验提交
    await mount(
      h(FactorRecoveryWorkbench, {
        locale: 'zh-CN',
        challengeId: 'chl_limit_guard',
      }),
    )
    const totpInput = requireEl<HTMLInputElement>(host, 'input[name="totpCode"]')
    const submitBtn = requireEl<HTMLButtonElement>(host, 'button[data-action="submit-totp"]')

    for (let attempt = 1; attempt <= 5; attempt++) {
      fetchMock.mockResolvedValueOnce(jsonResponse(401, { code: 'invalid_code' }))
      await act(async () => setInputValue(totpInput, `10000${attempt}`))
      await act(async () => submitBtn.click())
      expect(host.querySelector('[data-recovery-stage="limited"]')).toBeNull()
      expect(totpInput.getAttribute('aria-invalid')).toBe('true')
    }

    fetchMock.mockResolvedValueOnce(jsonResponse(401, { code: 'invalid_code' }))
    await act(async () => setInputValue(totpInput, '100006'))
    await act(async () => submitBtn.click())

    const limitedSection = requireEl<HTMLElement>(host, '[data-recovery-stage="limited"]')
    expect(limitedSection).toBeTruthy()
    expect(host.querySelector('[data-slot="limited-countdown"]')?.getAttribute('aria-live')).toBe('polite')
    const disabledBtn = requireEl<HTMLButtonElement>(host, 'button[data-action="limited-submit-disabled"]')
    expect(disabledBtn.disabled).toBe(true)
    expect(disabledBtn.className).toContain('min-h-11')

    // 2) 404 / 501 后端接口未接入诚实态（不伪造已核验或假工单）
    fetchMock.mockResolvedValueOnce(jsonResponse(501, { code: 'not_implemented' }))
    await mount(
      h(FactorRecoveryWorkbench, {
        locale: 'en',
        initialMode: 'recovery_code',
      }),
    )
    const notConnInput = requireEl<HTMLInputElement>(host, 'input[name="recoveryCode"]')
    const notConnBtn = requireEl<HTMLButtonElement>(host, 'button[data-action="submit-recovery-code"]')
    await act(async () => {
      setInputValue(notConnInput, 'K9M2-7P4X')
    })
    await act(async () => notConnBtn.click())

    expect(host.querySelector('[data-recovery-stage="not_connected"]')).not.toBeNull()
    expect(host.querySelector('[data-workbench="login-factor-recovery"]')?.getAttribute('data-session-completed')).toBe('false')
    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)

    // 3) 500 服务端暂时异常：进入可重试态并保留原请求数据，点击 retry-request 恢复成功且脱敏错误中的任何 UUID
    fetchMock
      .mockResolvedValueOnce(jsonResponse(500, { error: 'upstream timeout 550e8400-e29b-41d4-a716-446655440000' }))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true, verified: true, remainingCodes: 6 }))

    await mount(
      h(FactorRecoveryWorkbench, {
        locale: 'zh-CN',
        initialMode: 'recovery_code',
        nextPath: '/inquiries',
      }),
    )
    const errInput = requireEl<HTMLInputElement>(host, 'input[name="recoveryCode"]')
    const errBtn = requireEl<HTMLButtonElement>(host, 'button[data-action="submit-recovery-code"]')
    await act(async () => {
      setInputValue(errInput, 'W3N8-5R2T')
    })
    await act(async () => errBtn.click())

    expect(host.querySelector('[data-recovery-stage="server_error"]')).not.toBeNull()
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    const retryReqBtn = requireEl<HTMLButtonElement>(host, 'button[data-action="retry-request"]')
    expect(retryReqBtn.className).toContain('min-h-11')
    await act(async () => retryReqBtn.click())

    expect(host.querySelector('[data-recovery-stage="verified_recovery_code"]')).not.toBeNull()
    expect(host.querySelector('[data-slot="remaining-recovery-codes"]')?.getAttribute('data-remaining-codes')).toBe('6')
    expect(host.querySelector('[data-slot="low-recovery-codes-warning"]')).toBeNull()
  })
})
