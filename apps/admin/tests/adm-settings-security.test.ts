// @vitest-environment happy-dom
// ADM-SETTINGS-SECURITY 独立验收锁测（J2-03 TDD 先红后锁 · P1）：
// 1. 独占路径与架构边界：apps/admin/src/app/settings/security-diagnostics/** 文件齐备，RSC 模型无 'use client'，page.tsx 接入 requireSession + LocalDemoNotice + AppShell；
// 2. Tokens v2 与双语卫生：零硬编码 hex/rgb/hsl 色值、零原始 Tailwind 色板类、zh-CN/en 100% 递归对称、英文零中文残留、零内部代号与调试字样；
// 3. 路由状态边界：loading.tsx（aria-busy + motion-reduce）与 'use client' error.tsx（role="alert" + min-h-11 重试 + 零堆栈凭据泄露）；
// 4. 纯领域模型：36 位 UUID 全量脱敏、诊断文本敏感凭据/Cookie/Token/宿主机路径清洗、通行密钥名称与工单严重度校验、当前会话禁直接静默踢除守卫；
// 5. 登录设备会话管理：展示全部会话详情、单设备与其余全部设备经原生 <dialog>（showModal + aria-labelledby，无冗余 role/aria-modal）确认踢下线；
// 6. 当前设备保护安全红线：禁止无提示踢掉当前正在使用的设备，点击当前设备退出触发原生 <dialog> 明确提示将立即退出并跳回登录页；
// 7. 通行密钥（WebAuthn）：支持态名称校验、注册闭环与 <dialog> 删除确认；不支持态隐藏注册操作区并诚实展示环境不支持说明；
// 8. 一键自助诊断与技术支持工单：收集脱敏快照（零 UUID/Cookie/Token/宿主机路径），附带快照提交工单返回脱敏工单号 TKT-XXXXXX；
// 9. 403 只读禁用敏感操作、500/网络异常保留工单草稿可重试、404/501/503 诚实降级不伪造数据、防连点并发锁、全控件 min-h-11 与双视口防溢出。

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
const ROUTE_DIR = resolve(HERE, '../src/app/settings/security-diagnostics')

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const RAW_TENANT_UUID = '11111111-2222-4333-8444-555555555555'
const RAW_USER_UUID = '22222222-3333-4444-8555-666666666666'
const SESSION_CURRENT_UUID = 'aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb'
const SESSION_REMOTE_1_UUID = 'cccccccc-2222-4333-8444-dddddddddddd'
const SESSION_REMOTE_2_UUID = 'eeeeeeee-3333-4444-8555-ffffffffffff'
const RAW_TICKET_UUID = '99999999-4444-4555-8666-777777777777'
const RAW_RELEASE_UUID = '88888888-5555-4666-8777-121212121212'
const ZERO_AAGUID = '00000000-0000-0000-0000-000000000000'
const ICLOUD_AAGUID = 'fbfc3007-154e-4ecc-8c0b-6e020557d7bd'

type WebAuthnCapabilityState = 'checking' | 'supported' | 'unsupported'
type DiagnosticProbeStatus = 'ready' | 'degraded' | 'unconfigured' | 'forbidden' | 'unreachable'

interface SecuritySessionRecord {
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

interface SecurityPasskeyRecord {
  readonly code: string
  readonly credentialId: string
  readonly nickname: string
  readonly providerName: string
  readonly registeredAt: string
  readonly lastUsedAt: string | null
  readonly transports: readonly string[]
}

interface DiagnosticSnapshot {
  readonly snapshotCode: string
  readonly capturedAt: string
  readonly accountRef: string
  readonly workspaceRef: string
  readonly activeSessionCount: number
  readonly readOnlyRole: boolean
  readonly webauthnCapability: WebAuthnCapabilityState
  readonly healthStatus: DiagnosticProbeStatus
  readonly healthLatencyMs: number | null
  readonly domainsStatus: DiagnosticProbeStatus
  readonly boundDomainCount: number | null
  readonly releasesStatus: DiagnosticProbeStatus
  readonly latestReleaseCode: string | null
  readonly browserSummary: string
  readonly osSummary: string
  readonly locale: EnabledAdminLocale
  readonly online: boolean
  readonly summaryText: string
}

interface SecurityWorkspaceSnapshot {
  readonly accountRef: string
  readonly workspaceRef: string
  readonly readOnly: boolean
  readonly sessionsBackendConnected: boolean
  readonly sessions: readonly SecuritySessionRecord[]
  readonly webauthnBackendConnected: boolean
  readonly rpId: string | null
  readonly webauthnUserId: string | null
  readonly registeredKeys: readonly SecurityPasskeyRecord[]
}

interface SecurityDiagnosticsModelModule {
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuid: (value: string, fallbackPrefix?: string) => string
  readonly makeShortRefCode: (seed: string, prefix: string) => string
  readonly sanitizeDiagnosticText: (raw: string) => string
  readonly isValidBase64Url: (value: unknown) => value is string
  readonly validatePasskeyNickname: (
    input: string,
  ) => { valid: true; trimmed: string } | { valid: false; reason: 'empty' | 'too_short' | 'too_long' | 'invalid_format' }
  readonly validateTicketDraft: (draft: { subject: string; description: string; severity: string; category: string }) => {
    valid: boolean
    subjectValid: boolean
    descriptionValid: boolean
    severityValid: boolean
    categoryValid: boolean
  }
  readonly canDirectlyRevokeSession: (session: Pick<SecuritySessionRecord, 'isCurrent'>) => boolean
  readonly revokeSingleSessionFromList: (sessions: readonly SecuritySessionRecord[], targetCode: string) => readonly SecuritySessionRecord[]
  readonly revokeAllOtherSessionsFromList: (sessions: readonly SecuritySessionRecord[]) => readonly SecuritySessionRecord[]
  readonly resolvePasskeyProviderLabel: (aaguid: string | null | undefined, fallbackLabel: string) => string
  readonly buildDefaultSecurityWorkspaceSnapshot: (input?: {
    rawTenantId?: string
    rawUserId?: string
    nowIso?: string
    userAgent?: string
    readOnly?: boolean
  }) => SecurityWorkspaceSnapshot
  readonly composeTicketSubmissionBody: (description: string, snapshot: DiagnosticSnapshot | null, attachSnapshot: boolean) => string
}

interface WorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialSnapshot?: SecurityWorkspaceSnapshot
  readonly autoFetch?: boolean
  readonly webauthnCapabilityOverride?: WebAuthnCapabilityState
  readonly onCurrentSessionSignOutRedirect?: () => void
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface PageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

async function loadRouteModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(ROUTE_DIR, fileName))) as T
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

function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, nextValue: string): void {
  const proto =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : element instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value')
  if (descriptor?.set) {
    descriptor.set.call(element, nextValue)
  } else {
    element.value = nextValue
  }
  element.dispatchEvent(new Event('input', { bubbles: true }))
  element.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('ADM-SETTINGS-SECURITY · /settings/security-diagnostics 登录会话、通行密钥与自助诊断工单专页', () => {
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

  it('1. 独占路径文件齐全、RSC 纯模型无 use client、Tokens v2 零硬编码色值且双语字典 100% 递归对称零内部编号', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'security-diagnostics-model.ts',
      'security-diagnostics-workbench.tsx',
      'sessions-passkeys-section.tsx',
      'diagnostics-ticket-section.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const rel of requiredFiles) {
      expect(existsSync(join(ROUTE_DIR, rel)), `缺少必需文件 ${rel}`).toBe(true)
    }

    const modelSrc = readFileSync(join(ROUTE_DIR, 'security-diagnostics-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const pageSrc = readFileSync(join(ROUTE_DIR, 'page.tsx'), 'utf8')
    expect(pageSrc).toContain('requireSession')
    expect(pageSrc).toContain('isUnprovisionedLocalDemoSession')
    expect(pageSrc).toContain('LocalDemoNotice')
    expect(pageSrc).toContain('AppShell')

    const errorSrc = readFileSync(join(ROUTE_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const nonTokenPalettePattern =
      /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+\b/

    for (const entry of readdirSync(ROUTE_DIR)) {
      if (!/\.(?:ts|tsx|json)$/.test(entry)) continue
      const rawContent = readFileSync(join(ROUTE_DIR, entry), 'utf8')
      const codeOnly = entry.endsWith('.json') ? rawContent : stripComments(rawContent)
      expect(codeOnly, `${entry} 禁止硬编码十六进制色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(codeOnly, `${entry} 禁止硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(codeOnly, `${entry} 禁止非 Tokens v2 原始 Tailwind 色板类`).not.toMatch(nonTokenPalettePattern)
      expect(codeOnly, `${entry} 禁止任意像素字号类`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(ROUTE_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(ROUTE_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThanOrEqual(65)

    const forbiddenCodeLeak =
      /\b(?:UI-DK-\d+|D\d{2}|OX\d{2}|L\d{2}|M\d{2}|A\d-\d{2}|B\d-\d{2}|C\d-\d{2}|O\d{2}|ADM-SETTINGS-SECURITY|R3|I1|I3)\b|原型演示|本地预览模拟|就绪（模拟）|不展示写死假数|绝不展示虚构成功率/i

    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN#${key} 不可为空`).not.toBe('')
      expect(val, `zh-CN#${key} 严禁泄露内部规格或画框代号`).not.toMatch(forbiddenCodeLeak)
    }
    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en#${key} 不可为空`).not.toBe('')
      expect(val, `en#${key} 英文文案不可残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(val, `en#${key} 严禁泄露内部规格或画框代号`).not.toMatch(forbiddenCodeLeak)
    }
  })

  it.each(['zh-CN', 'en'] as const)('2. %s · loading.tsx 与 error.tsx 满足无障碍骨架屏、重试恢复与零敏感错误泄露', async (locale) => {
    const loadingMod = await loadRouteModule<{ default: ComponentType }>('loading.tsx')
    await mountWithProviders(locale, h(loadingMod.default))

    const loadingRegion = host.querySelector<HTMLElement>('[data-route-state="loading"]')
    expect(loadingRegion).not.toBeNull()
    expect(loadingRegion?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    const errorMod = await loadRouteModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')
    const reset = vi.fn()
    const leakyErr = Object.assign(new Error('FATAL postgres://admin:test_secret_pwd@db.internal/auth Cookie: session=abc'), {
      digest: 'DIGEST_SEC_500',
      stack: 'Error: crash\n    at /srv/app/security/handler.ts:44:7',
    })
    await mountWithProviders(locale, h(errorMod.default, { error: leakyErr, reset }))

    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('main')).toBeNull()
    const text = host.textContent ?? ''
    expect(text).not.toContain('postgres://')
    expect(text).not.toContain('Cookie:')
    expect(text).not.toContain('/srv/app/security')
    if (locale === 'en') {
      expect(text).not.toMatch(/[\u4e00-\u9fff]/)
    }

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn).not.toBeNull()
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(reset).toHaveBeenCalledTimes(1)
  })

  it('3. 纯领域模型严格执行 36 位 UUID 脱敏、诊断快照敏感词/路径清洗、通行密钥名称/工单严重度校验与当前会话保护', async () => {
    const model = await loadRouteModule<SecurityDiagnosticsModelModule>('security-diagnostics-model.ts')

    expect(model.containsRawUuid(`id:${SESSION_CURRENT_UUID}`)).toBe(true)
    const redactedSes = model.redactRawUuid(`session ${SESSION_REMOTE_1_UUID}`, 'SES')
    expect(model.containsRawUuid(redactedSes)).toBe(false)
    expect(redactedSes).toMatch(/SES-[A-Z0-9]{6}/)

    const dirtyDiagnostic = [
      `tenant=${RAW_TENANT_UUID}`,
      'Authorization: Bearer test_bearer_token_987654321',
      'Cookie: __Host-admin_session=test_cookie_val_12345; theme=light',
      'path=/working_dir/c_4b0dbda4d5ea3cbe/worktrees/w101/apps/admin/.env',
      'serverPath=/srv/platform/secrets/key.pem',
      'winPath=C:\\Users\\admin\\AppData\\Local\\token.txt',
      'contact=ops-lead@example.com',
    ].join(' | ')

    const cleaned = model.sanitizeDiagnosticText(dirtyDiagnostic)
    expect(cleaned).not.toMatch(UUID_RE)
    expect(cleaned).not.toContain('test_bearer_token_987654321')
    expect(cleaned).not.toContain('test_cookie_val_12345')
    expect(cleaned).not.toContain('/working_dir/')
    expect(cleaned).not.toContain('/srv/platform')
    expect(cleaned).not.toContain('C:\\Users\\admin')
    expect(cleaned).not.toContain('ops-lead@example.com')

    expect(model.validatePasskeyNickname('  ').valid).toBe(false)
    expect(model.validatePasskeyNickname('A').valid).toBe(false)
    expect(model.validatePasskeyNickname(`Key ${RAW_USER_UUID}`).valid).toBe(false)
    const validNick = model.validatePasskeyNickname('  MacBook Pro 指纹密钥  ')
    expect(validNick).toEqual({ valid: true, trimmed: 'MacBook Pro 指纹密钥' })

    expect(
      model.validateTicketDraft({
        subject: '无法绑定通行密钥',
        description: '在企业办公网络下点击添加通行密钥后提示连接超时，请协助排查。',
        severity: 'HIGH',
        category: 'GENERAL',
      }).valid,
    ).toBe(true)
    expect(
      model.validateTicketDraft({
        subject: '',
        description: '太短',
        severity: 'CRITICAL_INVALID',
        category: 'GENERAL',
      }),
    ).toEqual({
      valid: false,
      subjectValid: false,
      descriptionValid: false,
      severityValid: false,
      categoryValid: true,
    })

    expect(model.canDirectlyRevokeSession({ isCurrent: true })).toBe(false)
    expect(model.canDirectlyRevokeSession({ isCurrent: false })).toBe(true)
    expect(model.resolvePasskeyProviderLabel(ZERO_AAGUID, '平台认证器')).toBe('平台认证器')
    expect(model.resolvePasskeyProviderLabel(ICLOUD_AAGUID, '平台认证器')).toContain('iCloud')
  })

  it('4. page.tsx 服务端鉴权、未开通本地演示租户拦截与正式态零 36 位 UUID 渲染', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 404 })),
    )
    const pageMod = await loadRouteModule<PageModule>('page.tsx')

    demoGuardMock.mockResolvedValueOnce(true)
    const demoElement = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(demoElement.type).toBe(AppShell)
    expect(demoElement.props.current).toBe('/settings/security-diagnostics')
    const demoShell = await AppShell(demoElement.props)
    await mountWithProviders('zh-CN', demoShell)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(host.querySelector('[data-workbench="security-diagnostics"]')).toBeNull()

    demoGuardMock.mockResolvedValueOnce(false)
    const liveElement = await pageMod.default()
    const liveShell = await AppShell(liveElement.props)
    await mountWithProviders('zh-CN', liveShell)

    const main = host.querySelector('main#main')
    expect(main).not.toBeNull()
    expect(main?.querySelector('[data-workbench="security-diagnostics"]')).not.toBeNull()
    expect(main?.querySelector('a[href="/settings"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('5. 登录设备会话管理：展示会话归属地与活跃时间，逐条踢下线与退出其余全部设备均经原生 <dialog> 确认', async () => {
    const deleteUrls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'GET' && url === '/api/auth/sessions') {
          return jsonResponse({
            sessions: [
              {
                id: SESSION_CURRENT_UUID,
                isCurrent: true,
                deviceLabel: 'Workstation MacBook Pro',
                browser: 'Chrome 134',
                os: 'macOS 15.2',
                region: 'Hangzhou, CN',
                lastActiveAt: '2026-12-17T08:30:00.000Z',
              },
              {
                id: SESSION_REMOTE_1_UUID,
                isCurrent: false,
                deviceLabel: `Warehouse Windows PC ${SESSION_REMOTE_1_UUID}`,
                browser: 'Edge 134',
                os: 'Windows 11',
                region: 'Ningbo, CN',
                lastActiveAt: '2026-12-17T06:15:00.000Z',
              },
              {
                id: SESSION_REMOTE_2_UUID,
                isCurrent: false,
                deviceLabel: 'Sales iPhone 16',
                browser: 'Safari 18',
                os: 'iOS 18.2',
                region: 'Shenzhen, CN',
                lastActiveAt: '2026-12-16T21:40:00.000Z',
              },
            ],
          })
        }
        if (method === 'GET' && url === '/api/auth/passkeys') {
          return new Response(null, { status: 404 })
        }
        if (method === 'DELETE' && url.startsWith('/api/auth/sessions')) {
          deleteUrls.push(url)
          return new Response(null, { status: 204 })
        }
        return new Response(null, { status: 404 })
      }),
    )

    const { SecurityDiagnosticsWorkbench } = await loadRouteModule<{
      SecurityDiagnosticsWorkbench: ComponentType<WorkbenchProps>
    }>('security-diagnostics-workbench.tsx')

    await mountWithProviders(
      'zh-CN',
      h(SecurityDiagnosticsWorkbench, {
        locale: 'zh-CN',
        autoFetch: true,
        webauthnCapabilityOverride: 'supported',
      }),
    )

    const rows = host.querySelectorAll('[data-slot="device-session-item"]')
    expect(rows).toHaveLength(3)
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)

    const sessionsPanelText = host.querySelector('[data-slot="sessions-panel"]')?.textContent ?? ''
    expect(sessionsPanelText).toContain('Workstation MacBook Pro')
    expect(sessionsPanelText).toContain('Hangzhou, CN')
    expect(sessionsPanelText).toContain('Ningbo, CN')
    expect(sessionsPanelText).toContain('Shenzhen, CN')

    // 仅 2 台非当前设备暴露直接踢下线按钮
    const revokeBtns = host.querySelectorAll<HTMLButtonElement>('button[data-action="revoke-session"]')
    expect(revokeBtns).toHaveLength(2)

    // 点击踢下线 -> 弹出原生 <dialog>（具备 aria-labelledby，不叠冗余 role="dialog" / aria-modal），未确认前零请求
    await act(async () => revokeBtns[0]?.click())
    const dlg1 = host.querySelector<HTMLDialogElement>('dialog[open]')
    expect(dlg1).not.toBeNull()
    expect(dlg1?.getAttribute('aria-labelledby')).toBeTruthy()
    expect(dlg1?.hasAttribute('role')).toBe(false)
    expect(dlg1?.hasAttribute('aria-modal')).toBe(false)
    expect(deleteUrls).toHaveLength(0)

    // 先取消 -> 零请求
    await act(async () => dlg1?.querySelector<HTMLButtonElement>('button[data-action="cancel"]')?.click())
    await flushUi()
    expect(deleteUrls).toHaveLength(0)
    expect(host.querySelectorAll('[data-slot="device-session-item"]')).toHaveLength(3)

    // 再次点击并确认踢掉单台设备
    await act(async () => revokeBtns[0]?.click())
    const dlg2 = host.querySelector<HTMLDialogElement>('dialog[open]')
    await act(async () => dlg2?.querySelector<HTMLButtonElement>('button[data-action="confirm"]')?.click())
    await flushUi()

    expect(deleteUrls).toEqual([`/api/auth/sessions/${encodeURIComponent(SESSION_REMOTE_1_UUID)}`])
    expect(host.querySelectorAll('[data-slot="device-session-item"]')).toHaveLength(2)
    expect(host.querySelector('[data-slot="sessions-receipt"]')).not.toBeNull()

    // 点击“退出其余全部设备” -> 原生 <dialog> 确认 -> 仅剩当前设备
    const revokeOthersBtn = host.querySelector<HTMLButtonElement>('button[data-action="revoke-other-sessions"]')
    expect(revokeOthersBtn?.disabled).toBe(false)
    await act(async () => revokeOthersBtn?.click())
    const dlgAll = host.querySelector<HTMLDialogElement>('dialog[open]')
    expect(dlgAll).not.toBeNull()
    await act(async () => dlgAll?.querySelector<HTMLButtonElement>('button[data-action="confirm"]')?.click())
    await flushUi()

    expect(deleteUrls).toEqual([`/api/auth/sessions/${encodeURIComponent(SESSION_REMOTE_1_UUID)}`, '/api/auth/sessions?scope=others'])
    const remaining = host.querySelectorAll('[data-slot="device-session-item"]')
    expect(remaining).toHaveLength(1)
    expect(remaining[0]?.getAttribute('data-current-session')).toBe('true')
    expect(host.querySelector<HTMLButtonElement>('button[data-action="revoke-other-sessions"]')?.disabled).toBe(true)
  })

  it('6. 当前设备保护红线：禁止无提示踢掉当前会话，点击当前设备吊销必须经原生 <dialog> 提示立即退出并跳回登录页', async () => {
    const deleteUrls: string[] = []
    const onSignOutRedirect = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'GET' && url === '/api/auth/sessions') {
          return jsonResponse({
            sessions: [
              {
                id: SESSION_CURRENT_UUID,
                isCurrent: true,
                deviceLabel: 'Current Admin MacBook',
                browser: 'Chrome 134',
                os: 'macOS 15.2',
                region: 'Hangzhou, CN',
                lastActiveAt: '2026-12-17T09:00:00.000Z',
              },
            ],
          })
        }
        if (method === 'DELETE' && url === '/api/auth/sessions/current') {
          deleteUrls.push(url)
          return new Response(null, { status: 204 })
        }
        return new Response(null, { status: 404 })
      }),
    )

    const { SecurityDiagnosticsWorkbench } = await loadRouteModule<{
      SecurityDiagnosticsWorkbench: ComponentType<WorkbenchProps>
    }>('security-diagnostics-workbench.tsx')

    await mountWithProviders(
      'zh-CN',
      h(SecurityDiagnosticsWorkbench, {
        locale: 'zh-CN',
        autoFetch: true,
        webauthnCapabilityOverride: 'supported',
        onCurrentSessionSignOutRedirect: onSignOutRedirect,
      }),
    )

    const currentItem = host.querySelector('[data-slot="device-session-item"][data-current-session="true"]')
    expect(currentItem).not.toBeNull()
    expect(currentItem?.querySelector('[data-slot="current-session-badge"]')).not.toBeNull()
    expect(currentItem?.querySelector('button[data-action="revoke-session"]')).toBeNull()

    const currentGuardBtn = currentItem?.querySelector<HTMLButtonElement>('button[data-action="revoke-current-session"]')
    expect(currentGuardBtn).not.toBeNull()

    // 点击当前设备退出 -> 绝不直接发 DELETE，必须先弹原生 <dialog> 警告将立即退出并跳回登录页
    await act(async () => currentGuardBtn?.click())
    expect(deleteUrls).toHaveLength(0)
    expect(onSignOutRedirect).not.toHaveBeenCalled()

    const guardDialog = host.querySelector<HTMLDialogElement>('dialog[open]')
    expect(guardDialog).not.toBeNull()
    expect(guardDialog?.hasAttribute('role')).toBe(false)
    expect(guardDialog?.hasAttribute('aria-modal')).toBe(false)
    expect(guardDialog?.textContent ?? '').toContain('登录')

    // 取消 -> 保持在当前页面，零退出请求
    await act(async () => guardDialog?.querySelector<HTMLButtonElement>('button[data-action="cancel"]')?.click())
    await flushUi()
    expect(deleteUrls).toHaveLength(0)
    expect(onSignOutRedirect).not.toHaveBeenCalled()

    // 再次点击并确认安全退出当前设备 -> 调用退出并触发跳回登录页引导回调
    await act(async () => currentGuardBtn?.click())
    const guardDialog2 = host.querySelector<HTMLDialogElement>('dialog[open]')
    await act(async () => guardDialog2?.querySelector<HTMLButtonElement>('button[data-action="confirm"]')?.click())
    await flushUi()

    expect(deleteUrls).toEqual(['/api/auth/sessions/current'])
    expect(onSignOutRedirect).toHaveBeenCalledTimes(1)
  })

  it('7. 通行密钥（WebAuthn）支持态：名称校验、浏览器凭据创建注册闭环与原生 <dialog> 删除确认', async () => {
    const createCredMock = vi.fn().mockResolvedValue({
      id: 'test_cred_new_02',
      type: 'public-key',
      response: {
        clientDataJSON: new Uint8Array([1, 2, 3, 4]).buffer,
        attestationObject: new Uint8Array([5, 6, 7, 8]).buffer,
        getTransports: () => ['internal', 'hybrid'],
      },
    })

    vi.stubGlobal('PublicKeyCredential', {
      isUserVerifyingPlatformAuthenticatorAvailable: vi.fn().mockResolvedValue(true),
    })
    Object.defineProperty(window.navigator, 'credentials', {
      configurable: true,
      value: { create: createCredMock },
    })

    const apiLog: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        apiLog.push(`${method} ${url}`)

        if (method === 'GET' && url === '/api/auth/sessions') {
          return new Response(null, { status: 404 })
        }
        if (method === 'GET' && url === '/api/auth/passkeys') {
          return jsonResponse({
            rpId: 'admin.example.com',
            userId: 'test_user_id_01',
            passkeys: [
              {
                id: 'test_cred_existing_01',
                nickname: 'Office YubiKey',
                aaguid: ZERO_AAGUID,
                registeredAt: '2026-12-10T10:00:00.000Z',
                lastUsedAt: '2026-12-16T11:30:00.000Z',
                transports: ['usb'],
              },
            ],
          })
        }
        if (method === 'POST' && url === '/api/auth/passkeys/register/options') {
          return jsonResponse({
            challenge: 'test_challenge_0123456',
            rp: { id: 'admin.example.com', name: 'Merchant Admin' },
            user: { id: 'test_user_id_01', name: 'merchant', displayName: 'Merchant' },
          })
        }
        if (method === 'POST' && url === '/api/auth/passkeys/register/verify') {
          const body = JSON.parse(String(init?.body ?? '{}')) as { nickname?: string }
          return jsonResponse(
            {
              passkey: {
                id: 'test_cred_new_02',
                nickname: body.nickname ?? 'New Passkey',
                aaguid: ICLOUD_AAGUID,
                registeredAt: '2026-12-17T10:00:00.000Z',
                lastUsedAt: null,
                transports: ['internal'],
              },
            },
            201,
          )
        }
        if (method === 'DELETE' && url.startsWith('/api/auth/passkeys/')) {
          return new Response(null, { status: 204 })
        }
        return new Response(null, { status: 404 })
      }),
    )

    const { SecurityDiagnosticsWorkbench } = await loadRouteModule<{
      SecurityDiagnosticsWorkbench: ComponentType<WorkbenchProps>
    }>('security-diagnostics-workbench.tsx')

    await mountWithProviders('zh-CN', h(SecurityDiagnosticsWorkbench, { locale: 'zh-CN', autoFetch: true }))

    expect(host.querySelectorAll('[data-slot="passkey-item"]')).toHaveLength(1)
    const nickInput = host.querySelector<HTMLInputElement>('input[data-field="passkey-nickname"]')
    const regBtn = host.querySelector<HTMLButtonElement>('button[data-action="register-passkey"]')
    expect(nickInput).not.toBeNull()
    expect(regBtn).not.toBeNull()

    // 空名称直接点击注册 -> 本地校验拦截，aria-invalid="true"，不调接口与 WebAuthn
    await act(async () => regBtn?.click())
    await flushUi()
    expect(nickInput?.getAttribute('aria-invalid')).toBe('true')
    expect(host.querySelector('[data-slot="passkey-nickname-error"]')).not.toBeNull()
    expect(createCredMock).not.toHaveBeenCalled()
    expect(apiLog.filter((item) => item.includes('/register/'))).toHaveLength(0)

    // 输入合法名称后提交 -> options -> navigator.credentials.create -> verify -> 新增密钥并展示回执
    await act(async () => {
      if (nickInput) setNativeValue(nickInput, 'MacBook Touch ID')
    })
    await act(async () => regBtn?.click())
    await flushUi()

    expect(createCredMock).toHaveBeenCalledTimes(1)
    expect(host.querySelectorAll('[data-slot="passkey-item"]')).toHaveLength(2)
    expect(host.querySelector('[data-slot="passkeys-receipt"]')).not.toBeNull()
    expect(host.textContent ?? '').toContain('MacBook Touch ID')
    expect(host.textContent ?? '').toContain('iCloud Keychain')
    expect(host.textContent ?? '').not.toMatch(UUID_RE)

    // 删除已有通行密钥 -> 原生 <dialog> 确认后删除
    const delBtns = host.querySelectorAll<HTMLButtonElement>('button[data-action="delete-passkey"]')
    expect(delBtns).toHaveLength(2)
    await act(async () => delBtns[0]?.click())
    const delDlg = host.querySelector<HTMLDialogElement>('dialog[open]')
    expect(delDlg).not.toBeNull()
    await act(async () => delDlg?.querySelector<HTMLButtonElement>('button[data-action="confirm"]')?.click())
    await flushUi()

    expect(apiLog).toContain('DELETE /api/auth/passkeys/test_cred_existing_01')
    expect(host.querySelectorAll('[data-slot="passkey-item"]')).toHaveLength(1)
  })

  it('8. 通行密钥（WebAuthn）能力降级红线：PublicKeyCredential 不可用时隐藏注册操作区并诚实展示不支持说明', async () => {
    vi.stubGlobal('PublicKeyCredential', undefined)
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 404 })),
    )

    const { SecurityDiagnosticsWorkbench } = await loadRouteModule<{
      SecurityDiagnosticsWorkbench: ComponentType<WorkbenchProps>
    }>('security-diagnostics-workbench.tsx')

    await mountWithProviders('zh-CN', h(SecurityDiagnosticsWorkbench, { locale: 'zh-CN', autoFetch: true }))

    expect(host.querySelector('[data-slot="passkey-register-form"]')).toBeNull()
    expect(host.querySelector('button[data-action="register-passkey"]')).toBeNull()
    expect(host.querySelector('input[data-field="passkey-nickname"]')).toBeNull()

    const unsupportedNotice = host.querySelector('[data-slot="passkey-unsupported-notice"]')
    expect(unsupportedNotice).not.toBeNull()
    expect(unsupportedNotice?.textContent ?? '').toContain('当前浏览器不支持通行密钥')
    expect(host.querySelectorAll('[data-slot="passkey-item"]')).toHaveLength(0)
  })

  it('9. 一键自助诊断生成全脱敏快照（零 UUID/Cookie/Token/宿主机路径）并支持附带快照提交技术支持工单返回脱敏回执', async () => {
    const submittedBox: { payload: Record<string, unknown> | null } = { payload: null }

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()

        if (method === 'GET' && url === '/api/health') {
          return jsonResponse({
            ok: true,
            db: 'ok',
            note: 'token=test_secret_token_998877 Cookie: session=test_cookie_raw123 path=/working_dir/c_4b0dbda4d5ea3cbe/secret',
          })
        }
        if (method === 'GET' && url === '/api/site/domains') {
          return jsonResponse({
            domains: [{ id: RAW_TENANT_UUID, hostname: 'shop.example.com', status: 'ACTIVE' }],
          })
        }
        if (method === 'GET' && url === '/api/site/releases') {
          return jsonResponse({
            releases: [{ id: RAW_RELEASE_UUID, status: 'PUBLISHED', path: '/srv/releases/build-01' }],
          })
        }
        if (method === 'POST' && url === '/api/support/tickets') {
          submittedBox.payload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
          return jsonResponse({ id: RAW_TICKET_UUID, status: 'OPEN' }, 201)
        }
        return new Response(null, { status: 404 })
      }),
    )

    const { SecurityDiagnosticsWorkbench } = await loadRouteModule<{
      SecurityDiagnosticsWorkbench: ComponentType<WorkbenchProps>
    }>('security-diagnostics-workbench.tsx')

    await mountWithProviders(
      'zh-CN',
      h(SecurityDiagnosticsWorkbench, {
        locale: 'zh-CN',
        autoFetch: false,
        webauthnCapabilityOverride: 'supported',
      }),
    )

    // 运行一键自助诊断
    const runDiagBtn = host.querySelector<HTMLButtonElement>('button[data-action="run-diagnostics"]')
    expect(runDiagBtn).not.toBeNull()
    await act(async () => runDiagBtn?.click())
    await flushUi()

    expect(host.querySelector('[data-diagnostic-card="session"]')).not.toBeNull()
    expect(host.querySelector('[data-diagnostic-card="network"]')).not.toBeNull()
    expect(host.querySelector('[data-diagnostic-card="domain-release"]')).not.toBeNull()
    expect(host.querySelector('[data-diagnostic-card="environment"]')).not.toBeNull()

    const preview = host.querySelector('[data-slot="diagnostic-snapshot-preview"]')
    expect(preview).not.toBeNull()
    expect(preview?.textContent ?? '').toMatch(/DIAG-[A-Z0-9]{6}/)
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)
    expect(host.textContent ?? '').not.toContain('test_secret_token_998877')
    expect(host.textContent ?? '').not.toContain('test_cookie_raw123')
    expect(host.textContent ?? '').not.toContain('/working_dir/')
    expect(host.textContent ?? '').not.toContain('/srv/releases')

    // 工单表单空校验拦截
    const submitBtn = host.querySelector<HTMLButtonElement>('button[data-action="submit-ticket"]')
    await act(async () => submitBtn?.click())
    await flushUi()
    expect(submittedBox.payload).toBeNull()
    expect(host.querySelector('[data-slot="ticket-subject-error"]')).not.toBeNull()
    expect(host.querySelector('[data-slot="ticket-description-error"]')).not.toBeNull()

    // 填写主题、严重度、问题描述并附带诊断快照提交（含用户输入中的敏感路径与 Token 自动脱敏）
    const subjectInput = host.querySelector<HTMLInputElement>('input[data-field="ticket-subject"]')
    const severitySelect = host.querySelector<HTMLSelectElement>('select[data-field="ticket-severity"]')
    const categorySelect = host.querySelector<HTMLSelectElement>('select[data-field="ticket-category"]')
    const descTextarea = host.querySelector<HTMLTextAreaElement>('textarea[data-field="ticket-description"]')
    const attachCheckbox = host.querySelector<HTMLInputElement>('input[data-field="ticket-attach-snapshot"]')

    expect(attachCheckbox?.checked).toBe(true)

    await act(async () => {
      if (subjectInput) setNativeValue(subjectInput, '自定义域名证书签发超时')
      if (severitySelect) setNativeValue(severitySelect, 'HIGH')
      if (categorySelect) setNativeValue(categorySelect, 'SITE')
      if (descTextarea) {
        setNativeValue(descTextarea, '绑定域名超过 30 分钟仍未生效，本地路径 /Users/alice/keys/cert.pem 与 Bearer test_bearer_ticket_998877 请协助核查。')
      }
    })

    await act(async () => submitBtn?.click())
    await flushUi()

    const captured = submittedBox.payload
    expect(captured).not.toBeNull()
    expect(Object.keys(captured ?? {}).sort()).toEqual(['body', 'category', 'idempotencyKey', 'priority', 'subject'])
    expect(captured?.category).toBe('SITE')
    expect(captured?.priority).toBe('HIGH')
    const sentBody = String(captured?.body ?? '')
    expect(sentBody).toMatch(/DIAG-[A-Z0-9]{6}/)
    expect(sentBody).not.toMatch(UUID_RE)
    expect(sentBody).not.toContain('/Users/alice')
    expect(sentBody).not.toContain('test_bearer_ticket_998877')

    // 回执必须展示脱敏后的短工单号 TKT-XXXXXX，严禁暴露服务端返回的 36 位 UUID
    const receipt = host.querySelector('[data-slot="ticket-receipt"]')
    expect(receipt).not.toBeNull()
    expect(receipt?.textContent ?? '').toMatch(/TKT-[A-Z0-9]{6}/)
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('10. 权限与异常恢复：500 保留工单草稿可重试、403 只读角色禁用敏感操作、501 诚实降级不伪造数据', async () => {
    const { SecurityDiagnosticsWorkbench } = await loadRouteModule<{
      SecurityDiagnosticsWorkbench: ComponentType<WorkbenchProps>
    }>('security-diagnostics-workbench.tsx')

    // 场景 A：工单提交首次 500 失败 -> 草稿与幂等键完整保留 -> 点击重试 201 成功
    const idempotencyKeys: string[] = []
    let ticketAttempt = 0
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'POST' && url === '/api/support/tickets') {
          ticketAttempt += 1
          const parsed = JSON.parse(String(init?.body ?? '{}')) as { idempotencyKey: string }
          idempotencyKeys.push(parsed.idempotencyKey)
          if (ticketAttempt === 1) {
            return jsonResponse({ code: 'external_unavailable' }, 500)
          }
          return jsonResponse({ id: RAW_TICKET_UUID, status: 'OPEN' }, 201)
        }
        return new Response(null, { status: 501 })
      }),
    )

    await mountWithProviders(
      'zh-CN',
      h(SecurityDiagnosticsWorkbench, {
        locale: 'zh-CN',
        autoFetch: true,
        webauthnCapabilityOverride: 'supported',
      }),
    )

    // 501 降级态：零虚构额外设备与通行密钥
    expect(host.querySelectorAll('[data-slot="device-session-item"]')).toHaveLength(1)
    expect(host.querySelectorAll('[data-slot="passkey-item"]')).toHaveLength(0)

    const subjectInput = host.querySelector<HTMLInputElement>('input[data-field="ticket-subject"]')
    const descTextarea = host.querySelector<HTMLTextAreaElement>('textarea[data-field="ticket-description"]')
    await act(async () => {
      if (subjectInput) setNativeValue(subjectInput, '登录偶发多重跳转需要排查')
      if (descTextarea) setNativeValue(descTextarea, '切换企业工作区后页面偶发返回登录页，重试后恢复正常，请协助排查原因。')
    })

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="submit-ticket"]')?.click())
    await flushUi()

    // 500 后草稿原样保留，错误告警可见
    expect(host.querySelector('[data-slot="ticket-submit-error"]')).not.toBeNull()
    expect(subjectInput?.value).toBe('登录偶发多重跳转需要排查')
    expect(descTextarea?.value).toContain('切换企业工作区后页面偶发返回登录页')
    expect(host.querySelector('[data-slot="ticket-receipt"]')).toBeNull()

    // 点击重试按钮 -> 复用同一草稿与幂等键成功拿回执
    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-action="retry-ticket"]')
    expect(retryBtn).not.toBeNull()
    await act(async () => retryBtn?.click())
    await flushUi()

    expect(idempotencyKeys).toHaveLength(2)
    expect(idempotencyKeys[0]).toBe(idempotencyKeys[1])
    expect(host.querySelector('[data-slot="ticket-receipt"]')?.textContent ?? '').toMatch(/TKT-[A-Z0-9]{6}/)

    // 场景 B：403 只读角色 -> 展示只读说明并禁用踢会话、注册/删除通行密钥与提交工单等敏感操作
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () => jsonResponse({ code: 'forbidden' }, 403)),
    )

    const model = await loadRouteModule<SecurityDiagnosticsModelModule>('security-diagnostics-model.ts')
    const baseSnap = model.buildDefaultSecurityWorkspaceSnapshot({
      rawTenantId: RAW_TENANT_UUID,
      rawUserId: RAW_USER_UUID,
      readOnly: false,
    })
    const multiSessionSnap: SecurityWorkspaceSnapshot = {
      ...baseSnap,
      sessionsBackendConnected: true,
      sessions: [
        ...baseSnap.sessions,
        {
          code: 'SES-REMOTE1',
          targetId: 'remote-1',
          isCurrent: false,
          formFactor: 'DESKTOP',
          deviceLabel: 'Remote Laptop',
          browser: 'Edge 134',
          os: 'Windows 11',
          region: 'Shanghai, CN',
          lastActiveAt: '2026-12-17T07:00:00.000Z',
        },
      ],
      webauthnBackendConnected: true,
      registeredKeys: [
        {
          code: 'PK-KEY001',
          credentialId: 'test_cred_team_03',
          nickname: 'Team Key',
          providerName: 'Windows Hello',
          registeredAt: '2026-12-12T08:00:00.000Z',
          lastUsedAt: null,
          transports: ['internal'],
        },
      ],
    }

    await mountWithProviders(
      'zh-CN',
      h(SecurityDiagnosticsWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: multiSessionSnap,
        autoFetch: true,
        webauthnCapabilityOverride: 'supported',
      }),
    )

    expect(host.querySelector('[data-slot="readonly-role-notice"]')).not.toBeNull()
    expect(host.querySelector<HTMLButtonElement>('button[data-action="revoke-session"]')?.disabled).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('button[data-action="revoke-other-sessions"]')?.disabled).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('button[data-action="register-passkey"]')?.disabled).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('button[data-action="delete-passkey"]')?.disabled).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('button[data-action="submit-ticket"]')?.disabled).toBe(true)
  })

  it('11. 防连点并发门闩：自助诊断与工单提交在请求未完成前严禁重复触发', async () => {
    let resolveHealth!: (res: Response) => void
    let resolveTicket!: (res: Response) => void
    let healthCalls = 0
    let ticketCalls = 0

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation((input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'GET' && url === '/api/health') {
          healthCalls += 1
          return new Promise<Response>((resolve) => {
            resolveHealth = resolve
          })
        }
        if (method === 'POST' && url === '/api/support/tickets') {
          ticketCalls += 1
          return new Promise<Response>((resolve) => {
            resolveTicket = resolve
          })
        }
        return Promise.resolve(new Response(null, { status: 404 }))
      }),
    )

    const { SecurityDiagnosticsWorkbench } = await loadRouteModule<{
      SecurityDiagnosticsWorkbench: ComponentType<WorkbenchProps>
    }>('security-diagnostics-workbench.tsx')

    await mountWithProviders(
      'zh-CN',
      h(SecurityDiagnosticsWorkbench, {
        locale: 'zh-CN',
        autoFetch: false,
        webauthnCapabilityOverride: 'supported',
      }),
    )

    const diagBtn = host.querySelector<HTMLButtonElement>('button[data-action="run-diagnostics"]')
    await act(async () => {
      diagBtn?.click()
      diagBtn?.click()
    })
    expect(healthCalls).toBe(1)
    expect(diagBtn?.disabled).toBe(true)

    await act(async () => {
      resolveHealth(jsonResponse({ ok: true, db: 'ok' }))
    })
    await flushUi()
    expect(diagBtn?.disabled).toBe(false)

    const subjectInput = host.querySelector<HTMLInputElement>('input[data-field="ticket-subject"]')
    const descTextarea = host.querySelector<HTMLTextAreaElement>('textarea[data-field="ticket-description"]')
    await act(async () => {
      if (subjectInput) setNativeValue(subjectInput, '防连点并发提交验证工单')
      if (descTextarea) setNativeValue(descTextarea, '连续快速点击提交按钮时应仅发送单次工单创建请求。')
    })

    const submitBtn = host.querySelector<HTMLButtonElement>('button[data-action="submit-ticket"]')
    await act(async () => {
      submitBtn?.click()
      submitBtn?.click()
    })
    expect(ticketCalls).toBe(1)
    expect(submitBtn?.disabled).toBe(true)

    await act(async () => {
      resolveTicket(jsonResponse({ id: RAW_TICKET_UUID, status: 'OPEN' }, 201))
    })
    await flushUi()
    expect(host.querySelector('[data-slot="ticket-receipt"]')).not.toBeNull()
  })

  it('12. 英文（en）全量零中文残留、全部交互控件满足 min-h-11（>=44px）且 1440/390 双视口零硬编码溢出宽度', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        if (url === '/api/auth/sessions') {
          return jsonResponse({
            sessions: [
              {
                id: SESSION_CURRENT_UUID,
                isCurrent: true,
                deviceLabel: 'Primary Studio Display Mac',
                browser: 'Chrome 134',
                os: 'macOS 15.2',
                region: 'Boston, US',
                lastActiveAt: '2026-12-17T10:00:00.000Z',
              },
              {
                id: SESSION_REMOTE_1_UUID,
                isCurrent: false,
                deviceLabel: 'Travel iPad Pro',
                browser: 'Safari 18',
                os: 'iPadOS 18.2',
                region: 'New York, US',
                lastActiveAt: '2026-12-16T18:00:00.000Z',
              },
            ],
          })
        }
        if (url === '/api/auth/passkeys') {
          return jsonResponse({
            rpId: 'admin.example.com',
            userId: 'test_user_id_01',
            passkeys: [
              {
                id: 'test_cred_en_04',
                nickname: 'Boston MacBook Passkey',
                aaguid: ICLOUD_AAGUID,
                registeredAt: '2026-12-15T10:00:00.000Z',
                lastUsedAt: null,
                transports: ['internal'],
              },
            ],
          })
        }
        if (url === '/api/health') return jsonResponse({ ok: true, db: 'ok' })
        if (url === '/api/site/domains') return jsonResponse({ domains: [] })
        if (url === '/api/site/releases') return jsonResponse({ releases: [] })
        return new Response(null, { status: 404 })
      }),
    )

    const { SecurityDiagnosticsWorkbench } = await loadRouteModule<{
      SecurityDiagnosticsWorkbench: ComponentType<WorkbenchProps>
    }>('security-diagnostics-workbench.tsx')

    await mountWithProviders(
      'en',
      h(SecurityDiagnosticsWorkbench, {
        locale: 'en',
        autoFetch: true,
        webauthnCapabilityOverride: 'supported',
      }),
    )

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="run-diagnostics"]')?.click())
    await flushUi()

    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(UUID_RE)

    const controls = host.querySelectorAll<HTMLElement>('button, a, input:not([type="checkbox"]), select, textarea')
    expect(controls.length).toBeGreaterThanOrEqual(8)
    for (const ctrl of controls) {
      expect(ctrl.className, `控件 ${ctrl.tagName}[${ctrl.getAttribute('data-action') ?? ctrl.getAttribute('data-field') ?? ''}] 缺少 min-h-11`).toContain(
        'min-h-11',
      )
    }

    const checkboxLabel = host.querySelector<HTMLElement>('[data-slot="ticket-attach-snapshot-label"]')
    expect(checkboxLabel?.className).toContain('min-h-11')

    // 校验 390px 窄屏零硬编码超宽类，容器具备 min-w-0 防横向溢出
    const workbenchEl = host.querySelector<HTMLElement>('[data-workbench="security-diagnostics"]')
    expect(workbenchEl?.className).toContain('min-w-0')
    expect(host.innerHTML).not.toMatch(/\b(?:min-w|w)-\[(?:3[5-9]\d|[4-9]\d\d|\d{4,})px\]/)
  })
})
