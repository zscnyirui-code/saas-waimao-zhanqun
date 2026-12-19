// @vitest-environment happy-dom
// ADM-DEVICES-PASSKEYS-UI 独立验收锁测（J2-03 TDD 先行 · UI-DK-20 / P1）：
// 1. 独占路径与架构边界：apps/admin/src/app/settings/devices/** 齐全（page.tsx、loading.tsx、'use client' error.tsx、无 'use client' 纯 RSC 模型 devices-passkeys-model.ts、devices-passkeys-workbench.tsx、active-sessions-panel.tsx、passkeys-panel.tsx、messages.zh-CN.json、messages.en.json）；
// 2. Tokens v2、双语对称与文案卫生：零硬编码 hex/rgb/hsl 色值、零原始 Tailwind 色板类、zh-CN/en 键集 100% 对称、英文零中文残留、零内部研发编号与模拟调试口吻；
// 3. 路由加载与错误边界：loading.tsx 渲染 aria-busy 骨架屏且支持 motion-reduce，error.tsx 渲染 role="alert" + min-h-11 重试按钮调用 reset() 且零堆栈/凭据泄露；
// 4. 纯领域模型：36 位 UUID 严密脱敏（SES-XXXXXX / PK-XXXXXX）、无填充 Base64URL 校验、User-Agent 解析、AAGUID 提供方解析（含全零 AAGUID 回退）、当前会话禁退守卫；
// 5. 页面会话与本地未开通演示守卫：page.tsx 调用 requireSession() + isUnprovisionedLocalDemoSession() -> LocalDemoNotice，正式态接入 AppShell 且全 DOM（textContent / innerHTML）零 36 位 UUID 泄漏；
// 6. 活跃设备会话（UI-DK-20）：展示当前设备徽标且严格禁止退出当前会话；其他设备展示浏览器/OS/地区/最近活跃时间；退出单台设备与“退出其他全部设备”均须经原生 <dialog> 二次确认后才发 DELETE 请求；
// 7. 通行密钥（WebAuthn）管理面板：展示登记前置核对清单、浏览器 PublicKeyCredential 能力诚实检测（不支持时隐藏登记触发按钮并说明原因）、后端未接入诚实降级提示（绝不伪造已登记通行密钥）、已接入时 Signal API 被动同步与删除 <dialog> 确认，以及返回 /settings 入口；
// 8. 英文双语渲染、503 故障隔离一键重试恢复与全交互控件 min-h-11（>=44px）触控目标核验。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '@/components/app-shell'
import { ToastProvider } from '@/components/ui/toast-viewport'

const { requireSessionMock, demoGuardMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  demoGuardMock: vi.fn(),
}))

vi.mock('@/server/session', () => ({
  requireSession: requireSessionMock,
}))
vi.mock('@/server/demo-workspace-guard', () => ({
  isUnprovisionedLocalDemoSession: demoGuardMock,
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
const DEVICES_DIR = resolve(HERE, '../src/app/settings/devices')

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const RAW_TENANT_UUID = '11111111-2222-4333-8444-555555555555'
const RAW_USER_UUID = '22222222-3333-4444-8555-666666666666'
const SESSION_CURRENT_UUID = 'aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb'
const SESSION_OTHER_1_UUID = 'cccccccc-2222-4333-8444-dddddddddddd'
const SESSION_OTHER_2_UUID = 'eeeeeeee-3333-4444-8555-ffffffffffff'
const ZERO_AAGUID = '00000000-0000-0000-0000-000000000000'
const ICLOUD_AAGUID = 'fbfc3007-154e-4ecc-8c0b-6e020557d7bd'

type PasskeyCapabilityState = 'checking' | 'supported' | 'unsupported'

interface DeviceSessionRecord {
  readonly code: string
  readonly targetId: string
  readonly isCurrent: boolean
  readonly formFactor: 'DESKTOP' | 'MOBILE' | 'TABLET'
  readonly deviceLabel: string
  readonly browser: string
  readonly os: string
  readonly region: string
  readonly lastActiveAt: string
}

interface PasskeyCredentialRecord {
  readonly code: string
  readonly credentialId: string
  readonly nickname: string
  readonly providerName: string
  readonly registeredAt: string
  readonly lastUsedAt: string | null
  readonly transports: readonly string[]
}

interface DevicesPasskeysSnapshot {
  readonly accountRef: string
  readonly workspaceRef: string
  readonly sessionsBackendConnected: boolean
  readonly sessions: readonly DeviceSessionRecord[]
  readonly passkeysBackendConnected: boolean
  readonly rpId: string | null
  readonly passkeyUserId: string | null
  readonly passkeys: readonly PasskeyCredentialRecord[]
}

interface DevicesModelModule {
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuid: (value: string, fallbackPrefix?: string) => string
  readonly isValidBase64Url: (value: unknown) => value is string
  readonly parseUserAgentSummary: (ua: string | null | undefined) => {
    browser: string
    os: string
    formFactor: 'DESKTOP' | 'MOBILE' | 'TABLET'
  }
  readonly resolvePasskeyProviderLabel: (aaguid: string | null | undefined, fallbackLabel: string) => string
  readonly canRevokeDeviceSession: (session: Pick<DeviceSessionRecord, 'isCurrent'>) => boolean
  readonly buildDefaultDevicesSnapshot: (input?: { rawTenantId?: string; rawUserId?: string; nowIso?: string; userAgent?: string }) => DevicesPasskeysSnapshot
  readonly normalizeSessionsPayload: (
    raw: unknown,
    fallbackCurrent?: DeviceSessionRecord,
  ) => { ok: true; sessions: readonly DeviceSessionRecord[] } | { ok: false }
  readonly normalizePasskeysPayload: (
    raw: unknown,
    fallbackProviderLabel: string,
  ) =>
    | {
        ok: true
        rpId: string | null
        passkeyUserId: string | null
        passkeys: readonly PasskeyCredentialRecord[]
      }
    | { ok: false }
  readonly revokeSingleSessionFromList: (sessions: readonly DeviceSessionRecord[], targetCode: string) => readonly DeviceSessionRecord[]
  readonly revokeAllOtherSessionsFromList: (sessions: readonly DeviceSessionRecord[]) => readonly DeviceSessionRecord[]
  readonly formatSessionTimestamp: (iso: string | null | undefined, locale: EnabledAdminLocale, fallback: string) => string
}

interface WorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialSnapshot?: DevicesPasskeysSnapshot
  readonly autoFetch?: boolean
  readonly passkeyCapabilityOverride?: PasskeyCapabilityState
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface DevicesPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

async function loadDevicesModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(DEVICES_DIR, fileName))) as T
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
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
  })
}

async function flushUi(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

describe('ADM-DEVICES-PASSKEYS-UI · /settings/devices 设备会话与通行密钥管理工作台（UI-DK-20）', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: RAW_TENANT_UUID,
      userId: RAW_USER_UUID,
    })
    demoGuardMock.mockReset().mockResolvedValue(false)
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

  async function mountWithProviders(locale: EnabledAdminLocale, node: ReactNode) {
    const toastProps = { locale, children: node }
    const intlProps = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: h(ToastProvider, toastProps) }
    await act(async () => root.render(h(NextIntlClientProvider, intlProps)))
    await flushUi()
  }

  it('1. 独占路径文件完备、RSC 纯模型无 use client、Tokens v2 零硬编码色值且双语字典 100% 对称', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'devices-passkeys-model.ts',
      'devices-passkeys-workbench.tsx',
      'active-sessions-panel.tsx',
      'passkeys-panel.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const rel of requiredFiles) {
      expect(existsSync(join(DEVICES_DIR, rel)), `缺少文件 ${rel}`).toBe(true)
    }

    const modelSrc = readFileSync(join(DEVICES_DIR, 'devices-passkeys-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const pageSrc = readFileSync(join(DEVICES_DIR, 'page.tsx'), 'utf8')
    expect(pageSrc).toContain('requireSession')
    expect(pageSrc).toContain('isUnprovisionedLocalDemoSession')
    expect(pageSrc).toContain('LocalDemoNotice')
    expect(pageSrc).toContain('AppShell')

    const errorSrc = readFileSync(join(DEVICES_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const nonTokenPalettePattern =
      /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+\b/
    for (const entry of readdirSync(DEVICES_DIR)) {
      if (!/\.(?:ts|tsx|json)$/.test(entry)) continue
      const rawContent = readFileSync(join(DEVICES_DIR, entry), 'utf8')
      const codeOnly = entry.endsWith('.json') ? rawContent : stripComments(rawContent)
      expect(codeOnly, `${entry} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(codeOnly, `${entry} 禁止 rgb/hsl 硬编码色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(codeOnly, `${entry} 禁止非 Tokens v2 原始色板类`).not.toMatch(nonTokenPalettePattern)
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(DEVICES_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(DEVICES_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThanOrEqual(45)

    const forbiddenLeak = /\b(?:UI-DK-20|D48|ADM-DEVICES-PASSKEYS-UI|A3-15|R3|L09|L12)\b|原型|模拟|不展示写死假数|prototype/i
    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN#${key} 不可为空`).not.toBe('')
      expect(val, `zh-CN#${key} 禁止泄露内部代号或调试字样`).not.toMatch(forbiddenLeak)
    }
    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en#${key} 不可为空`).not.toBe('')
      expect(val, `en#${key} 英文文案不可残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(val, `en#${key} 禁止泄露内部代号或调试字样`).not.toMatch(forbiddenLeak)
    }
  })

  it.each(['zh-CN', 'en'] as const)('2. %s · loading.tsx 与 error.tsx 路由边界满足无障碍、重试闭环与零敏感堆栈泄露', async (locale) => {
    const loadingMod = await loadDevicesModule<{ default: ComponentType }>('loading.tsx')
    await mountWithProviders(locale, h(loadingMod.default))

    const loadingEl = host.querySelector<HTMLElement>('[data-route-state="loading"]')
    expect(loadingEl).not.toBeNull()
    expect(loadingEl?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    const errorMod = await loadDevicesModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')
    const reset = vi.fn()
    const leakyErr = Object.assign(new Error('FATAL postgres://admin:secret@db.internal/sessions SELECT * FROM passkeys'), {
      digest: 'DIGEST_DEVICES_500',
      stack: 'Error: internal-frame\n    at /srv/app/auth/sessions.ts:88:3',
    })
    await mountWithProviders(locale, h(errorMod.default, { error: leakyErr, reset }))

    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('main')).toBeNull()
    const errText = host.textContent ?? ''
    expect(errText).not.toContain('postgres://')
    expect(errText).not.toContain('SELECT * FROM passkeys')
    expect(errText).not.toContain('/srv/app/auth')
    if (locale === 'en') {
      expect(errText).not.toMatch(/[\u4e00-\u9fff]/)
    }

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn).not.toBeNull()
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(reset).toHaveBeenCalledTimes(1)
  })

  it('3. devices-passkeys-model 纯函数严格执行 UUID 脱敏、Base64URL 校验、UA/AAGUID 解析与当前会话禁退保护', async () => {
    const model = await loadDevicesModule<DevicesModelModule>('devices-passkeys-model.ts')

    expect(model.containsRawUuid(`session-${SESSION_CURRENT_UUID}`)).toBe(true)
    const redacted = model.redactRawUuid(`Device ${SESSION_OTHER_1_UUID}`, 'SES')
    expect(model.containsRawUuid(redacted)).toBe(false)
    expect(redacted).toMatch(/SES-[A-Z0-9]{6}/)

    expect(model.isValidBase64Url('dGVzdC1jcmVkLTE')).toBe(true)
    expect(model.isValidBase64Url('dGVzdC11c2VyLTAx')).toBe(true)
    expect(model.isValidBase64Url('')).toBe(false)
    expect(model.isValidBase64Url('a')).toBe(false) // length % 4 === 1 非法
    expect(model.isValidBase64Url('bad=padding')).toBe(false)
    expect(model.isValidBase64Url('cred:invalid/char+')).toBe(false)

    const macChrome = model.parseUserAgentSummary(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
    )
    expect(macChrome.browser).toContain('Chrome')
    expect(macChrome.os).toContain('macOS')
    expect(macChrome.formFactor).toBe('DESKTOP')

    const iphoneSafari = model.parseUserAgentSummary(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1',
    )
    expect(iphoneSafari.formFactor).toBe('MOBILE')
    expect(iphoneSafari.os).toContain('iOS')

    expect(model.resolvePasskeyProviderLabel(ZERO_AAGUID, '平台通行密钥')).toBe('平台通行密钥')
    expect(model.resolvePasskeyProviderLabel(ICLOUD_AAGUID, '平台通行密钥')).toContain('iCloud')

    expect(model.canRevokeDeviceSession({ isCurrent: true })).toBe(false)
    expect(model.canRevokeDeviceSession({ isCurrent: false })).toBe(true)

    const snap = model.buildDefaultDevicesSnapshot({
      rawTenantId: RAW_TENANT_UUID,
      rawUserId: RAW_USER_UUID,
      nowIso: '2026-12-16T08:00:00.000Z',
    })
    expect(snap.sessionsBackendConnected).toBe(false)
    expect(snap.passkeysBackendConnected).toBe(false)
    expect(snap.passkeys).toEqual([])
    expect(snap.sessions).toHaveLength(1)
    expect(snap.sessions[0]?.isCurrent).toBe(true)
    expect(UUID_RE.test(JSON.stringify(snap))).toBe(false)

    const normalizedSessions = model.normalizeSessionsPayload({
      sessions: [
        {
          id: SESSION_OTHER_1_UUID,
          isCurrent: false,
          deviceLabel: `Office PC ${SESSION_OTHER_1_UUID}`,
          browser: 'Edge 134',
          os: 'Windows 11',
          region: 'Shanghai, CN',
          lastActiveAt: '2026-12-16T06:15:00.000Z',
        },
        {
          id: SESSION_CURRENT_UUID,
          isCurrent: true,
          deviceLabel: 'MacBook Pro',
          browser: 'Chrome 134',
          os: 'macOS 15',
          region: 'Hangzhou, CN',
          lastActiveAt: '2026-12-16T08:00:00.000Z',
        },
      ],
    })
    expect(normalizedSessions.ok).toBe(true)
    if (normalizedSessions.ok) {
      expect(normalizedSessions.sessions[0]?.isCurrent).toBe(true)
      expect(normalizedSessions.sessions).toHaveLength(2)
      for (const s of normalizedSessions.sessions) {
        expect(UUID_RE.test(s.code)).toBe(false)
        expect(UUID_RE.test(s.deviceLabel)).toBe(false)
      }

      const currentCode = normalizedSessions.sessions[0]?.code ?? ''
      const otherCode = normalizedSessions.sessions[1]?.code ?? ''
      // 尝试移除当前会话必须被拒绝
      expect(model.revokeSingleSessionFromList(normalizedSessions.sessions, currentCode)).toHaveLength(2)
      // 移除非当前会话正常生效
      expect(model.revokeSingleSessionFromList(normalizedSessions.sessions, otherCode)).toHaveLength(1)
      // 移除全部其他会话仅保留当前会话
      const onlyCurrent = model.revokeAllOtherSessionsFromList(normalizedSessions.sessions)
      expect(onlyCurrent).toHaveLength(1)
      expect(onlyCurrent[0]?.isCurrent).toBe(true)
    }
  })

  it('4. page.tsx 严格执行 requireSession、LocalDemoNotice 未开通守卫与正式态零 UUID 渲染', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 404 }))
    vi.stubGlobal('fetch', fetchMock)

    const pageMod = await loadDevicesModule<DevicesPageModule>('page.tsx')

    // 未开通本地演示会话 -> LocalDemoNotice（无 role="alert"，指向 /onboarding）
    demoGuardMock.mockResolvedValueOnce(true)
    const demoPage = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(demoPage.type).toBe(AppShell)
    expect(demoPage.props.current).toBe('/settings/devices')
    const demoShell = await AppShell(demoPage.props)
    await mountWithProviders('zh-CN', demoShell)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(host.querySelector('[data-workbench="devices-passkeys"]')).toBeNull()

    // 正式已开通会话 -> 渲染工作台与返回 /settings 链接，且全 DOM 零原始 36 位 UUID 泄漏
    demoGuardMock.mockResolvedValueOnce(false)
    const livePage = await pageMod.default()
    const liveShell = await AppShell(livePage.props)
    await mountWithProviders('zh-CN', liveShell)

    const main = host.querySelector('main#main')
    expect(main).not.toBeNull()
    expect(main?.querySelector('[data-workbench="devices-passkeys"]')).not.toBeNull()
    expect(main?.querySelector('a[href="/settings"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('5. 后端待接入默认诚实态（404）：仅展示当前会话（禁退自身）、展示通行密钥核对清单与待接入提示且零虚构通行密钥', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 404 }))
    vi.stubGlobal('fetch', fetchMock)

    const { DevicesPasskeysWorkbench } = await loadDevicesModule<{ DevicesPasskeysWorkbench: ComponentType<WorkbenchProps> }>('devices-passkeys-workbench.tsx')

    await mountWithProviders(
      'zh-CN',
      h(DevicesPasskeysWorkbench, {
        locale: 'zh-CN',
        autoFetch: true,
        passkeyCapabilityOverride: 'supported',
      }),
    )

    expect(host.querySelector('[data-slot="sessions-backend-pending"]')).not.toBeNull()
    const sessionItems = host.querySelectorAll('[data-slot="device-session-item"]')
    expect(sessionItems).toHaveLength(1)
    expect(sessionItems[0]?.getAttribute('data-current-session')).toBe('true')
    expect(sessionItems[0]?.querySelector('[data-slot="current-session-badge"]')).not.toBeNull()

    // 当前会话无可执行退出按钮（防误退保护按钮处于 disabled）
    const selfGuardBtn = sessionItems[0]?.querySelector<HTMLButtonElement>('button[data-action="current-session-protected"]')
    expect(selfGuardBtn).not.toBeNull()
    expect(selfGuardBtn?.disabled).toBe(true)
    expect(host.querySelectorAll('button[data-action="revoke-session"]')).toHaveLength(0)

    const revokeAllBtn = host.querySelector<HTMLButtonElement>('button[data-action="revoke-all-others"]')
    expect(revokeAllBtn).not.toBeNull()
    expect(revokeAllBtn?.disabled).toBe(true)

    // 通行密钥面板：核对清单齐备、后端未接入诚实提示、零伪造已登记通行密钥、登记按钮禁用并附带返回 /settings 链接
    const checklistItems = host.querySelectorAll('[data-slot="passkey-checklist"] [data-checklist-item]')
    expect(checklistItems.length).toBeGreaterThanOrEqual(4)
    expect(host.querySelector('[data-slot="passkey-backend-pending"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-slot="passkey-item"]')).toHaveLength(0)

    const registerBtn = host.querySelector<HTMLButtonElement>('button[data-action="register-passkey"]')
    expect(registerBtn).not.toBeNull()
    expect(registerBtn?.disabled).toBe(true)
    expect(host.querySelector('a[href="/settings"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('6. 活跃设备会话流：展示浏览器/OS/地区/最近活跃时间，单设备下线与全端下线均经原生 <dialog> 确认且零 UUID 泄漏', async () => {
    const deleteCalls: string[] = []
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (method === 'GET' && url === '/api/auth/sessions') {
        return jsonResponse({
          sessions: [
            {
              id: SESSION_CURRENT_UUID,
              isCurrent: true,
              deviceLabel: 'MacBook Pro 16',
              browser: 'Chrome 134',
              os: 'macOS 15.2',
              region: 'Hangzhou, CN',
              lastActiveAt: '2026-12-16T08:10:00.000Z',
            },
            {
              id: SESSION_OTHER_1_UUID,
              isCurrent: false,
              deviceLabel: `Sales ThinkPad ${SESSION_OTHER_1_UUID}`,
              browser: 'Edge 134',
              os: 'Windows 11',
              region: 'Shanghai, CN',
              lastActiveAt: '2026-12-16T05:40:00.000Z',
            },
            {
              id: SESSION_OTHER_2_UUID,
              isCurrent: false,
              deviceLabel: 'Export iPhone 16',
              browser: 'Safari 18',
              os: 'iOS 18.2',
              region: 'Shenzhen, CN',
              lastActiveAt: '2026-12-15T22:15:00.000Z',
            },
          ],
        })
      }
      if (method === 'GET' && url === '/api/auth/passkeys') {
        return new Response(null, { status: 404 })
      }
      if (method === 'DELETE' && url.startsWith('/api/auth/sessions')) {
        deleteCalls.push(url)
        return new Response(null, { status: 204 })
      }
      return new Response(null, { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const { DevicesPasskeysWorkbench } = await loadDevicesModule<{ DevicesPasskeysWorkbench: ComponentType<WorkbenchProps> }>('devices-passkeys-workbench.tsx')

    await mountWithProviders(
      'zh-CN',
      h(DevicesPasskeysWorkbench, {
        locale: 'zh-CN',
        autoFetch: true,
        passkeyCapabilityOverride: 'supported',
      }),
    )

    // 渲染 3 台设备，全 DOM 零原始 36 位 UUID 泄漏
    expect(host.querySelectorAll('[data-slot="device-session-item"]')).toHaveLength(3)
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)

    // 校验浏览器/OS/地区/活跃时间展示
    const panelText = host.querySelector('[data-slot="active-sessions-panel"]')?.textContent ?? ''
    expect(panelText).toContain('Chrome 134')
    expect(panelText).toContain('macOS 15.2')
    expect(panelText).toContain('Edge 134')
    expect(panelText).toContain('Windows 11')
    expect(panelText).toContain('Shanghai, CN')
    expect(panelText).toContain('Safari 18')
    expect(panelText).toContain('Shenzhen, CN')

    // 当前设备禁止下线，仅 2 台其他设备暴露 revoke-session 按钮
    const revokeBtns = host.querySelectorAll<HTMLButtonElement>('button[data-action="revoke-session"]')
    expect(revokeBtns).toHaveLength(2)

    // 点击第一台其他设备的“退出此设备” -> 仅弹出原生 <dialog>，尚未发 DELETE
    await act(async () => revokeBtns[0]?.click())
    const singleDlg = host.querySelector<HTMLDialogElement>('dialog[open]')
    expect(singleDlg).not.toBeNull()
    expect(deleteCalls).toHaveLength(0)

    // 先点取消 -> 零 DELETE，仍保留 3 台设备
    const cancelSingleBtn = singleDlg?.querySelector<HTMLButtonElement>('button[data-action="cancel"]')
    expect(cancelSingleBtn).not.toBeNull()
    await act(async () => cancelSingleBtn?.click())
    await flushUi()
    expect(deleteCalls).toHaveLength(0)
    expect(host.querySelectorAll('[data-slot="device-session-item"]')).toHaveLength(3)

    // 再次点击并确认单设备下线 -> 发送 DELETE /api/auth/sessions/<encodedId>，列表缩减为 2 台（保留当前 + 另一台）
    await act(async () => revokeBtns[0]?.click())
    const singleDlg2 = host.querySelector<HTMLDialogElement>('dialog[open]')
    const confirmSingleBtn = singleDlg2?.querySelector<HTMLButtonElement>('button[data-action="confirm"]')
    expect(confirmSingleBtn).not.toBeNull()
    await act(async () => confirmSingleBtn?.click())
    await flushUi()

    expect(deleteCalls).toEqual([`/api/auth/sessions/${encodeURIComponent(SESSION_OTHER_1_UUID)}`])
    expect(host.querySelectorAll('[data-slot="device-session-item"]')).toHaveLength(2)
    expect(host.querySelector('[data-slot="sessions-receipt"]')).not.toBeNull()

    // 点击“退出其他全部设备” -> 弹出原生 <dialog> 二次确认 -> 确认后发 DELETE /api/auth/sessions?scope=others，仅剩当前设备
    const revokeAllBtn = host.querySelector<HTMLButtonElement>('button[data-action="revoke-all-others"]')
    expect(revokeAllBtn).not.toBeNull()
    expect(revokeAllBtn?.disabled).toBe(false)
    await act(async () => revokeAllBtn?.click())

    const allDlg = host.querySelector<HTMLDialogElement>('dialog[open]')
    expect(allDlg).not.toBeNull()
    expect(deleteCalls).toHaveLength(1)

    const confirmAllBtn = allDlg?.querySelector<HTMLButtonElement>('button[data-action="confirm"]')
    expect(confirmAllBtn).not.toBeNull()
    await act(async () => confirmAllBtn?.click())
    await flushUi()

    expect(deleteCalls).toEqual([`/api/auth/sessions/${encodeURIComponent(SESSION_OTHER_1_UUID)}`, '/api/auth/sessions?scope=others'])
    const remainingItems = host.querySelectorAll('[data-slot="device-session-item"]')
    expect(remainingItems).toHaveLength(1)
    expect(remainingItems[0]?.getAttribute('data-current-session')).toBe('true')
    expect(host.querySelector<HTMLButtonElement>('button[data-action="revoke-all-others"]')?.disabled).toBe(true)
  })

  it('7. 通行密钥（WebAuthn）：浏览器不支持时隐藏登记按钮并说明原因；后端已接入时支持 Signal API 同步与删除 <dialog> 确认', async () => {
    const { DevicesPasskeysWorkbench } = await loadDevicesModule<{ DevicesPasskeysWorkbench: ComponentType<WorkbenchProps> }>('devices-passkeys-workbench.tsx')

    // 场景 A：浏览器不支持 PublicKeyCredential -> 隐藏登记按钮、展示原因提示与 /settings 两步验证跳转
    vi.stubGlobal('PublicKeyCredential', undefined)
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 404 })),
    )

    await mountWithProviders('zh-CN', h(DevicesPasskeysWorkbench, { locale: 'zh-CN', autoFetch: true }))

    expect(host.querySelector('button[data-action="register-passkey"]')).toBeNull()
    expect(host.querySelector('[data-slot="passkey-unsupported-notice"]')).not.toBeNull()
    expect(host.querySelector('a[href="/settings"]')).not.toBeNull()

    // 场景 B：浏览器支持 PublicKeyCredential + Signal API，且后端 /api/auth/passkeys 返回真实 Base64URL 凭据
    const signalSpy = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('PublicKeyCredential', {
      getClientCapabilities: vi.fn().mockResolvedValue({ passkeyPlatformAuthenticator: true }),
      signalAllAcceptedCredentials: signalSpy,
    })

    const deletedPasskeyUrls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'GET' && url === '/api/auth/passkeys') {
          return jsonResponse({
            rpId: 'merchant.example.com',
            userId: 'dGVzdC11c2VyLTAx',
            credentials: [
              {
                id: 'dGVzdC1jcmVkLTE',
                name: `Owner MacBook ${RAW_USER_UUID}`,
                aaguid: ICLOUD_AAGUID,
                registeredAt: '2026-11-20T10:00:00.000Z',
                lastUsedAt: '2026-12-16T07:45:00.000Z',
                transports: ['internal', 'hybrid'],
              },
            ],
          })
        }
        if (method === 'DELETE' && url.startsWith('/api/auth/passkeys/')) {
          deletedPasskeyUrls.push(url)
          return new Response(null, { status: 204 })
        }
        return new Response(null, { status: 404 })
      }),
    )

    await mountWithProviders('zh-CN', h(DevicesPasskeysWorkbench, { locale: 'zh-CN', autoFetch: true }))

    expect(host.querySelector('button[data-action="register-passkey"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-slot="passkey-item"]')).toHaveLength(1)
    expect(host.querySelector('[data-slot="passkeys-panel"]')?.textContent ?? '').toContain('iCloud')
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)

    expect(signalSpy).toHaveBeenCalledWith({
      rpId: 'merchant.example.com',
      userId: 'dGVzdC11c2VyLTAx',
      allAcceptedCredentialIds: ['dGVzdC1jcmVkLTE'],
    })

    // 删除已登记通行密钥同样须经原生 <dialog> 确认
    const delBtn = host.querySelector<HTMLButtonElement>('button[data-action="delete-passkey"]')
    expect(delBtn).not.toBeNull()
    await act(async () => delBtn?.click())

    const delDlg = host.querySelector<HTMLDialogElement>('dialog[open]')
    expect(delDlg).not.toBeNull()
    expect(deletedPasskeyUrls).toHaveLength(0)

    const confirmDelBtn = delDlg?.querySelector<HTMLButtonElement>('button[data-action="confirm"]')
    await act(async () => confirmDelBtn?.click())
    await flushUi()

    expect(deletedPasskeyUrls).toEqual(['/api/auth/passkeys/dGVzdC1jcmVkLTE'])
    expect(host.querySelectorAll('[data-slot="passkey-item"]')).toHaveLength(0)
  })

  it('8. 英文（en）零中文残留、503 故障隔离一键重试恢复与全工作台控件 min-h-11（>=44px）核验', async () => {
    let sessionsAttempt = 0
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
      if (url === '/api/auth/sessions') {
        sessionsAttempt += 1
        if (sessionsAttempt === 1) {
          return jsonResponse({ error: 'service unavailable' }, 503)
        }
        return jsonResponse({
          sessions: [
            {
              id: SESSION_CURRENT_UUID,
              isCurrent: true,
              deviceLabel: 'Studio Workstation',
              browser: 'Chrome 134',
              os: 'macOS 15',
              region: 'Boston, US',
              lastActiveAt: '2026-12-16T08:30:00.000Z',
            },
          ],
        })
      }
      return new Response(null, { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const { DevicesPasskeysWorkbench } = await loadDevicesModule<{ DevicesPasskeysWorkbench: ComponentType<WorkbenchProps> }>('devices-passkeys-workbench.tsx')

    await mountWithProviders(
      'en',
      h(DevicesPasskeysWorkbench, {
        locale: 'en',
        autoFetch: true,
        passkeyCapabilityOverride: 'supported',
      }),
    )

    // 首次 503 -> 渲染故障隔离 role="alert" 与重试按钮，英文下零中文残留
    const errAlert = host.querySelector<HTMLElement>('[data-slot="sessions-load-error"][role="alert"]')
    expect(errAlert).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-action="retry-sessions"]')
    expect(retryBtn).not.toBeNull()
    expect(retryBtn?.className).toContain('min-h-11')

    await act(async () => retryBtn?.click())
    await flushUi()

    expect(sessionsAttempt).toBe(2)
    expect(host.querySelector('[data-slot="sessions-load-error"]')).toBeNull()
    expect(host.textContent ?? '').toContain('Studio Workstation')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(UUID_RE)

    const workbench = host.querySelector<HTMLElement>('[data-workbench="devices-passkeys"]')
    expect(workbench).not.toBeNull()
    const buttons = Array.from(workbench?.querySelectorAll<HTMLButtonElement>('button') ?? [])
    expect(buttons.length).toBeGreaterThan(0)
    for (const btn of buttons) {
      expect(btn.className, `按钮缺少 min-h-11：${btn.textContent}`).toContain('min-h-11')
    }
    const actionLinks = Array.from(workbench?.querySelectorAll<HTMLAnchorElement>('a[href]') ?? [])
    expect(actionLinks.length).toBeGreaterThan(0)
    for (const link of actionLinks) {
      expect(link.className, `链接按钮缺少 min-h-11：${link.textContent}`).toContain('min-h-11')
    }
  })
})
