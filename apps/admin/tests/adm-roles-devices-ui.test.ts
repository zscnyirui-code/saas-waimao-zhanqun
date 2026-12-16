// @vitest-environment happy-dom
// ADM-ROLES-DEVICES-UI 独立验收锁测（J2-03 TDD 先行 · UI-AU-08 / P1）：
// 1. 独占路径与架构卫生：apps/admin/src/app/settings/security/** 文件齐备，纯 RSC 模型 roles-devices-model.ts 无 'use client'，Tokens v2 零硬编码 hex/rgb/hsl 与零原始 Tailwind 色板类，zh-CN/en 双语字典 100% 键集对称且英文零中文残留、零内部研发代号泄露；
// 2. 路由边界 loading.tsx 与 error.tsx：aria-busy 骨架屏 + motion-reduce:animate-none，error.tsx role="alert" + min-h-11 重试按钮触发 reset() 且零敏感堆栈/连接串泄露；
// 3. 纯领域模型核验：36 位 UUID 全量脱敏（MBR-XXXXXX / SES-XXXXXX / EVT-XXXXXX）、IPv4/IPv6 严密脱敏、@platform/core 22×6 权威静态权限矩阵与可单独授权项（G）、无权审批人目标推导（OWNER_ONLY vs OWNER_OR_ADMIN）、移除成员角色守卫、本人会话禁退当前与严禁退出他人会话守卫、登录事件严格截断至最近 20 条；
// 4. 可复用无权说明组件 ForbiddenStateCard（Access/forbidden）：支持页面级与动作级复用，清晰说明缺失的具体权限、当前角色、应联系的管理员类型与安全返回入口（拦截外部开放重定向）；
// 5. /settings/security page.tsx 会话守卫与 404 默认诚实态：requireSession() + isUnprovisionedLocalDemoSession() -> LocalDemoNotice，404 时权限矩阵诚实回退 @platform/core 静态基线并标注来源，零虚构成员/他人设备/登录事件，全 DOM 零 36 位 UUID 泄漏；
// 6. 权限矩阵（Access/roles）与审批人配置占位：优先读取 GET /api/permissions/matrix 标注服务端来源，390px 卡片化零横向固定最小宽溢出，审批人配置严格展示“R2 开放 / Available in R2”只读占位且绝不提供假保存控件；
// 7. 移除成员与会话吊销（Access/manage & removed）：非所有者/管理员或 403 隐藏移除按钮并渲染 ForbiddenStateCard；所有者与当前本人行受保护不可移除；移除经原生 <dialog> 二次确认并明确警告“立即吊销该成员全部活动会话”，失败绝不伪造已移除，DELETE /api/members/[id] 成功后展示诚实 removed 回执；
// 8. 本人设备会话退出与最近 20 条登录事件（Access/devices & deviceout）：读取 GET /api/account/sessions 过滤他人会话、标记并保护当前设备，支持单台与全部其他设备经原生 <dialog> 确认调用 DELETE /api/account/sessions/[id] 退出并展示 deviceout 回执，最近登录事件最多展示 20 条（含时间、设备、脱敏 IP、结果）；
// 9. 英文（en）全量渲染零中文混排、503 局部故障隔离一键重试恢复与全交互控件 min-h-11（>=44px）触控目标核验。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Condition, Permission, Role } from '@platform/core'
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
const SECURITY_DIR = resolve(HERE, '../src/app/settings/security')

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const RAW_TENANT_UUID = '11111111-2222-4333-8444-555555555555'
const RAW_ADMIN_UUID = '22222222-3333-4444-8555-666666666666'
const RAW_OWNER_UUID = '33333333-4444-4555-8666-777777777777'
const RAW_SALES_UUID = '44444444-5555-4666-8777-888888888888'
const RAW_EDITOR_UUID = '55555555-6666-4777-8888-999999999999'
const SESSION_CURRENT_UUID = 'aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb'
const SESSION_OTHER_1_UUID = 'cccccccc-2222-4333-8444-dddddddddddd'
const SESSION_OTHER_2_UUID = 'eeeeeeee-3333-4444-8555-ffffffffffff'
const SESSION_FOREIGN_UUID = '99999999-8888-4777-8666-121212121212'

type MatrixMark = 'W' | 'R' | 'G' | '-'
type MatrixSource = 'server' | 'core_static'
type LoginEventOutcome = 'SUCCESS' | 'FAILURE'

interface PermissionMatrixRow {
  readonly permission: string
  readonly marks: Readonly<Record<Role, MatrixMark>>
  readonly conditions: Readonly<Partial<Record<Role, readonly Condition[]>>>
  readonly serverLabel?: string
}

interface RemovableMemberRecord {
  readonly code: string
  readonly targetId: string
  readonly name: string
  readonly email: string
  readonly role: Role
  readonly status: 'ACTIVE' | 'SUSPENDED'
  readonly lastLoginAt: string | null
  readonly isCurrentUser: boolean
}

interface RemovedMemberReceipt {
  readonly memberCode: string
  readonly memberName: string
  readonly memberEmail: string
  readonly previousRole: Role
  readonly revokedSessionsCount: number | null
  readonly removedAt: string
}

interface AccountSessionRecord {
  readonly code: string
  readonly targetId: string
  readonly isCurrent: boolean
  readonly isSelfOwned: boolean
  readonly formFactor: 'DESKTOP' | 'MOBILE' | 'TABLET'
  readonly deviceLabel: string
  readonly browser: string
  readonly os: string
  readonly region: string
  readonly maskedIp: string
  readonly loginMethod: string
  readonly lastActiveAt: string
}

interface AccountLoginEventRecord {
  readonly code: string
  readonly eventType: string
  readonly method: string
  readonly outcome: LoginEventOutcome
  readonly failureReason: string | null
  readonly deviceSummary: string
  readonly maskedIp: string
  readonly region: string
  readonly occurredAt: string
}

interface SecurityWorkbenchSnapshot {
  readonly workspaceRef: string
  readonly accountRef: string
  readonly matrixSource: MatrixSource
  readonly matrixRows: readonly PermissionMatrixRow[]
  readonly membersBackendConnected: boolean
  readonly membersPermissionDenied: boolean
  readonly actorRole: Role | null
  readonly members: readonly RemovableMemberRecord[]
  readonly sessionsBackendConnected: boolean
  readonly sessions: readonly AccountSessionRecord[]
  readonly loginEvents: readonly AccountLoginEventRecord[]
}

interface RolesDevicesModelModule {
  readonly MAX_RECENT_LOGIN_EVENTS: number
  readonly ALL_ROLES: readonly Role[]
  readonly ALL_PERMISSIONS: readonly Permission[]
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuid: (value: string, fallbackPrefix?: string) => string
  readonly maskIpAddress: (rawIp: string | null | undefined, fallback?: string) => string
  readonly sanitizeInternalBackHref: (href: string | null | undefined, fallback?: string) => string
  readonly buildStaticPermissionMatrixRows: () => readonly PermissionMatrixRow[]
  readonly listGrantableRolePairs: () => readonly { readonly role: Role; readonly permissions: readonly Permission[] }[]
  readonly normalizePermissionMatrixPayload: (
    raw: unknown,
  ) => { ok: true; source: 'server'; rows: readonly PermissionMatrixRow[]; actorRole: Role | null } | { ok: false }
  readonly resolveRequiredApproverTarget: (permission: string | null | undefined) => 'OWNER_ONLY' | 'OWNER_OR_ADMIN'
  readonly isPermissionGrantableForRole: (permission: string | null | undefined, actorRole: Role | null | undefined) => boolean
  readonly canActorManageMembers: (actorRole: Role | null | undefined, permissionDenied?: boolean) => boolean
  readonly canActorRemoveTargetMember: (
    actorRole: Role | null | undefined,
    target: Pick<RemovableMemberRecord, 'role' | 'isCurrentUser'>,
    permissionDenied?: boolean,
  ) => { readonly allowed: boolean; readonly reason: 'ok' | 'no_permission' | 'cannot_remove_self' | 'cannot_remove_owner' }
  readonly normalizeSecurityMembersPayload: (raw: unknown) => { ok: true; actorRole: Role | null; members: readonly RemovableMemberRecord[] } | { ok: false }
  readonly buildRemovedMemberReceipt: (raw: unknown, member: RemovableMemberRecord, nowIso?: string) => RemovedMemberReceipt
  readonly canRevokeAccountSession: (session: Pick<AccountSessionRecord, 'isCurrent' | 'isSelfOwned'>) => boolean
  readonly normalizeAccountSessionsPayload: (
    raw: unknown,
    options?: { actorUserId?: string | null; fallbackCurrent?: AccountSessionRecord },
  ) => { ok: true; sessions: readonly AccountSessionRecord[]; loginEvents: readonly AccountLoginEventRecord[] } | { ok: false }
  readonly revokeSingleAccountSession: (sessions: readonly AccountSessionRecord[], targetCode: string) => readonly AccountSessionRecord[]
  readonly revokeAccountSessionsByCodes: (sessions: readonly AccountSessionRecord[], revokedCodes: ReadonlySet<string>) => readonly AccountSessionRecord[]
  readonly buildDefaultSecurityWorkbenchSnapshot: (input?: {
    rawTenantId?: string
    rawUserId?: string
    nowIso?: string
    userAgent?: string
  }) => SecurityWorkbenchSnapshot
}

interface ForbiddenStateCardProps {
  readonly locale: EnabledAdminLocale
  readonly missingPermission: Permission | string
  readonly missingPermissionLabel?: string
  readonly actorRole?: Role | null
  readonly scope?: 'page' | 'action'
  readonly backHref?: string
  readonly backLabel?: string
  readonly onRetry?: () => void
  readonly className?: string
}

interface RolesDevicesWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialSnapshot?: SecurityWorkbenchSnapshot
  readonly autoFetch?: boolean
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface SecurityPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

async function loadSecurityModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(SECURITY_DIR, fileName))) as T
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

describe('ADM-ROLES-DEVICES-UI · 角色权限矩阵、全局无权说明与移除成员会话吊销工作台（UI-AU-08）', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: RAW_TENANT_UUID,
      userId: RAW_ADMIN_UUID,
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

  it('1. 独占路径文件完备、纯 RSC 模型无 use client、Tokens v2 零硬编码色值且中英字典 100% 对称', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'roles-devices-model.ts',
      'forbidden-state.tsx',
      'permissions-matrix-panel.tsx',
      'member-revocation-panel.tsx',
      'account-sessions-events-panel.tsx',
      'roles-devices-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const rel of requiredFiles) {
      expect(existsSync(join(SECURITY_DIR, rel)), `settings/security 缺少文件 ${rel}`).toBe(true)
    }

    const modelSrc = readFileSync(join(SECURITY_DIR, 'roles-devices-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const pageSrc = readFileSync(join(SECURITY_DIR, 'page.tsx'), 'utf8')
    expect(pageSrc).toContain('requireSession')
    expect(pageSrc).toContain('isUnprovisionedLocalDemoSession')
    expect(pageSrc).toContain('LocalDemoNotice')
    expect(pageSrc).toContain('AppShell')

    const errorSrc = readFileSync(join(SECURITY_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const nonTokenPalettePattern =
      /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+\b/

    for (const entry of readdirSync(SECURITY_DIR)) {
      if (!/\.(?:ts|tsx|json)$/.test(entry)) continue
      const rawContent = readFileSync(join(SECURITY_DIR, entry), 'utf8')
      const codeOnly = entry.endsWith('.json') ? rawContent : stripComments(rawContent)
      expect(codeOnly, `${entry} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(codeOnly, `${entry} 禁止 rgb/hsl 硬编码色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(codeOnly, `${entry} 禁止非 Tokens v2 原始色板类`).not.toMatch(nonTokenPalettePattern)
    }

    const zhRaw = readFileSync(join(SECURITY_DIR, 'messages.zh-CN.json'), 'utf8')
    const enRaw = readFileSync(join(SECURITY_DIR, 'messages.en.json'), 'utf8')
    const zhFlat = flattenStrings(JSON.parse(zhRaw))
    const enFlat = flattenStrings(JSON.parse(enRaw))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThanOrEqual(65)

    // 审批人配置明确包含 R2 开放 / Available in R2 占位文案
    expect(zhRaw).toContain('R2 开放')
    expect(enRaw).toMatch(/R2/)

    const forbiddenLeak =
      /\b(?:UI-AU-08|ADM-ROLES-DEVICES-UI|A2-02|A2-07|A1-13|deviceout|237:64816|237:64888|237:64966|237:65012|237:65158|237:65204)\b|原型|模拟|假数据|prototype/i

    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN#${key} 不可为空`).not.toBe('')
      expect(val, `zh-CN#${key} 禁止泄露内部代号`).not.toMatch(forbiddenLeak)
    }
    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en#${key} 不可为空`).not.toBe('')
      expect(val, `en#${key} 英文文案不可残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(val, `en#${key} 禁止泄露内部代号`).not.toMatch(forbiddenLeak)
    }
  })

  it.each(['zh-CN', 'en'] as const)('2. %s · loading.tsx 与 error.tsx 路由边界满足无障碍骨架、reset 重试闭环与零敏感堆栈泄露', async (locale) => {
    const loadingMod = await loadSecurityModule<{ default: ComponentType }>('loading.tsx')
    await mountWithProviders(locale, h(loadingMod.default))

    const loadingEl = host.querySelector<HTMLElement>('[data-route-state="loading"]')
    expect(loadingEl).not.toBeNull()
    expect(loadingEl?.getAttribute('aria-busy')).toBe('true')
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    const errorMod = await loadSecurityModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')
    const reset = vi.fn()
    const leakyErr = Object.assign(new Error('FATAL postgres://sec_admin:topsecret@db.internal/auth SELECT * FROM login_event'), {
      digest: 'DIGEST_SECURITY_500',
      stack: 'Error: internal\n    at /srv/app/security/sessions.ts:77:5',
    })
    await mountWithProviders(locale, h(errorMod.default, { error: leakyErr, reset }))

    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    const errText = host.textContent ?? ''
    expect(errText).not.toContain('postgres://')
    expect(errText).not.toContain('SELECT * FROM login_event')
    expect(errText).not.toContain('/srv/app/security')
    if (locale === 'en') {
      expect(errText).not.toMatch(/[\u4e00-\u9fff]/)
    }

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn).not.toBeNull()
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(reset).toHaveBeenCalledTimes(1)
  })

  it('3. 纯领域模型严格执行 UUID 与 IP 脱敏、@platform/core 矩阵对齐、移除成员守卫、禁退他人会话与 20 条登录事件上限', async () => {
    const model = await loadSecurityModule<RolesDevicesModelModule>('roles-devices-model.ts')

    expect(model.MAX_RECENT_LOGIN_EVENTS).toBe(20)
    expect(model.ALL_ROLES).toEqual(['OWNER', 'ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER'])
    expect(model.ALL_PERMISSIONS.length).toBe(22)

    expect(model.containsRawUuid(`session-${SESSION_CURRENT_UUID}`)).toBe(true)
    const redacted = model.redactRawUuid(`Member ${RAW_SALES_UUID}`, 'MBR')
    expect(model.containsRawUuid(redacted)).toBe(false)
    expect(redacted).toMatch(/MBR-[A-Z0-9]{6}/)

    // IPv4 / IPv6 / UUID 注入脱敏
    expect(model.maskIpAddress('203.0.113.42')).toBe('203.0.113.*')
    expect(model.maskIpAddress('198.51.100.88:54321')).toBe('198.51.100.*')
    expect(model.maskIpAddress('2001:0db8:85a3:0000:0000:8a2e:0370:7334')).toBe('2001:0db8:85a3::*')
    expect(model.maskIpAddress('::1')).toBe('::*')
    expect(model.maskIpAddress('', '—')).toBe('—')
    expect(model.containsRawUuid(model.maskIpAddress(RAW_ADMIN_UUID, '—'))).toBe(false)

    // 返回链接防开放重定向
    expect(model.sanitizeInternalBackHref('/settings/members')).toBe('/settings/members')
    expect(model.sanitizeInternalBackHref('//evil.example.com')).toBe('/settings')
    expect(model.sanitizeInternalBackHref('https://evil.example.com')).toBe('/settings')
    expect(model.sanitizeInternalBackHref('javascript:alert(1)')).toBe('/settings')

    // 静态权威权限矩阵 22 行 × 6 角色 + 可单独授权对
    const staticRows = model.buildStaticPermissionMatrixRows()
    expect(staticRows).toHaveLength(22)
    const publishRow = staticRows.find((r) => r.permission === 'site.publish')
    expect(publishRow?.marks).toEqual({ OWNER: 'W', ADMIN: 'W', EDITOR: 'G', SALES: '-', FINANCE: '-', VIEWER: '-' })
    const grantablePairs = model.listGrantableRolePairs()
    expect(grantablePairs).toEqual([
      { role: 'EDITOR', permissions: ['site.publish'] },
      { role: 'SALES', permissions: ['quote.send'] },
    ])

    // 审批管理员目标判定
    expect(model.resolveRequiredApproverTarget('member.manage')).toBe('OWNER_OR_ADMIN')
    expect(model.resolveRequiredApproverTarget('kyb.manage')).toBe('OWNER_ONLY')
    expect(model.resolveRequiredApproverTarget('tenant.delete_export')).toBe('OWNER_ONLY')
    expect(model.isPermissionGrantableForRole('site.publish', 'EDITOR')).toBe(true)
    expect(model.isPermissionGrantableForRole('site.publish', 'VIEWER')).toBe(false)

    // 移除成员守卫
    expect(model.canActorRemoveTargetMember('ADMIN', { role: 'SALES', isCurrentUser: false })).toEqual({ allowed: true, reason: 'ok' })
    expect(model.canActorRemoveTargetMember('OWNER', { role: 'ADMIN', isCurrentUser: false })).toEqual({ allowed: true, reason: 'ok' })
    expect(model.canActorRemoveTargetMember('ADMIN', { role: 'OWNER', isCurrentUser: false })).toEqual({
      allowed: false,
      reason: 'cannot_remove_owner',
    })
    expect(model.canActorRemoveTargetMember('OWNER', { role: 'OWNER', isCurrentUser: true })).toEqual({
      allowed: false,
      reason: 'cannot_remove_self',
    })
    expect(model.canActorRemoveTargetMember('VIEWER', { role: 'SALES', isCurrentUser: false })).toEqual({
      allowed: false,
      reason: 'no_permission',
    })

    // 本人会话禁退当前与严禁退出他人会话，且登录事件严格限制最多 20 条
    expect(model.canRevokeAccountSession({ isCurrent: true, isSelfOwned: true })).toBe(false)
    expect(model.canRevokeAccountSession({ isCurrent: false, isSelfOwned: false })).toBe(false)
    expect(model.canRevokeAccountSession({ isCurrent: false, isSelfOwned: true })).toBe(true)

    const manyEvents = Array.from({ length: 25 }, (_, idx) => ({
      id: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
      event: idx % 4 === 0 ? 'LOGIN_FAILED' : 'LOGIN',
      method: 'EMAIL_CODE',
      failureReason: idx % 4 === 0 ? 'wrong_code' : null,
      ip: `198.51.100.${idx + 10}`,
      country: 'CN',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/134.0.0.0 Safari/537.36',
      createdAt: new Date(Date.UTC(2026, 11, 16, 0, idx, 0)).toISOString(),
    }))

    const normalizedSessions = model.normalizeAccountSessionsPayload(
      {
        sessions: [
          {
            id: SESSION_CURRENT_UUID,
            userId: RAW_ADMIN_UUID,
            isCurrent: true,
            deviceLabel: 'Admin MacBook',
            ip: '203.0.113.5',
            country: 'CN',
            lastSeenAt: '2026-12-16T09:00:00.000Z',
          },
          {
            id: SESSION_OTHER_1_UUID,
            userId: RAW_ADMIN_UUID,
            isCurrent: false,
            deviceLabel: `Admin iPad ${SESSION_OTHER_1_UUID}`,
            ip: '203.0.113.9',
            country: 'SG',
            lastSeenAt: '2026-12-16T08:00:00.000Z',
          },
          {
            id: SESSION_FOREIGN_UUID,
            userId: RAW_SALES_UUID,
            isCurrent: false,
            deviceLabel: 'Colleague Foreign Laptop',
            ip: '192.0.2.77',
            country: 'US',
            lastSeenAt: '2026-12-16T08:30:00.000Z',
          },
        ],
        loginEvents: manyEvents,
      },
      { actorUserId: RAW_ADMIN_UUID },
    )

    expect(normalizedSessions.ok).toBe(true)
    if (normalizedSessions.ok) {
      // 他人会话被严密过滤，仅保留本人 2 台设备
      expect(normalizedSessions.sessions).toHaveLength(2)
      expect(normalizedSessions.sessions.some((s) => s.deviceLabel.includes('Foreign'))).toBe(false)
      expect(normalizedSessions.loginEvents).toHaveLength(20)
      // 最新事件（idx=24，00:24:00Z）排在第一条，且 IP 尾段已脱敏为 *
      expect(normalizedSessions.loginEvents[0]?.occurredAt).toBe('2026-12-16T00:24:00.000Z')
      expect(normalizedSessions.loginEvents[0]?.maskedIp).toBe('198.51.100.*')
      expect(UUID_RE.test(JSON.stringify(normalizedSessions.loginEvents))).toBe(false)
    }
  })

  it('4. ForbiddenStateCard 可复用无权说明组件（Access/forbidden）：准确呈现缺失权限、当前角色、申请对象与安全返回链接', async () => {
    const { ForbiddenStateCard } = await loadSecurityModule<{ ForbiddenStateCard: ComponentType<ForbiddenStateCardProps> }>('forbidden-state.tsx')

    const onRetry = vi.fn()
    await mountWithProviders(
      'zh-CN',
      h(ForbiddenStateCard, {
        locale: 'zh-CN',
        scope: 'page',
        missingPermission: 'kyb.manage',
        actorRole: 'ADMIN',
        backHref: '//evil.attacker.example/phish',
        onRetry,
      }),
    )

    const card = host.querySelector<HTMLElement>('[data-slot="forbidden-state-card"]')
    expect(card).not.toBeNull()
    expect(card?.getAttribute('data-forbidden-scope')).toBe('page')
    expect(host.querySelector('[data-slot="forbidden-missing-permission"]')?.textContent ?? '').toContain('kyb.manage')
    expect(host.querySelector('[data-slot="forbidden-actor-role"]')?.textContent ?? '').toContain('管理员')
    // kyb.manage 仅 OWNER 拥有 W 权限，故明确指引联系工作区所有者
    expect(host.querySelector('[data-slot="forbidden-contact-admin"]')?.textContent ?? '').toContain('所有者')

    const safeBack = host.querySelector<HTMLAnchorElement>('a[data-slot="forbidden-safe-back"]')
    expect(safeBack).not.toBeNull()
    expect(safeBack?.getAttribute('href')).toBe('/settings')
    expect(safeBack?.className).toContain('min-h-11')

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-action="forbidden-retry"]')
    expect(retryBtn).not.toBeNull()
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(onRetry).toHaveBeenCalledTimes(1)

    // 英文与可单独授权（G：EDITOR 缺 site.publish）动作级渲染
    await mountWithProviders(
      'en',
      h(ForbiddenStateCard, {
        locale: 'en',
        scope: 'action',
        missingPermission: 'site.publish',
        actorRole: 'EDITOR',
        backHref: '/settings/members',
      }),
    )

    expect(host.querySelector('[data-slot="forbidden-state-card"]')?.getAttribute('data-forbidden-scope')).toBe('action')
    expect(host.textContent ?? '').toContain('site.publish')
    expect(host.textContent ?? '').toContain('Editor')
    expect(host.textContent ?? '').toMatch(/Owner|Admin/)
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.querySelector<HTMLAnchorElement>('a[data-slot="forbidden-safe-back"]')?.getAttribute('href')).toBe('/settings/members')
  })

  it('5. /settings/security page.tsx 执行 requireSession、未开通演示守卫与 404 默认诚实回退态（零虚构数据、零 UUID 泄漏）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 404 })),
    )

    const pageMod = await loadSecurityModule<SecurityPageModule>('page.tsx')

    demoGuardMock.mockResolvedValueOnce(true)
    const demoPage = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(demoPage.type).toBe(AppShell)
    expect(demoPage.props.current).toBe('/settings/security')
    const demoShell = await AppShell(demoPage.props)
    await mountWithProviders('zh-CN', demoShell)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(host.querySelector('[data-workbench="roles-devices-security"]')).toBeNull()

    demoGuardMock.mockResolvedValueOnce(false)
    const livePage = await pageMod.default()
    const liveShell = await AppShell(livePage.props)
    await mountWithProviders('zh-CN', liveShell)

    const main = host.querySelector('main#main')
    expect(main).not.toBeNull()
    expect(main?.querySelector('[data-workbench="roles-devices-security"]')).not.toBeNull()

    // 404 时权限矩阵诚实回退至 @platform/core 静态基线并标注 core_static
    const sourceBadge = main?.querySelector('[data-slot="matrix-source-badge"]')
    expect(sourceBadge).not.toBeNull()
    expect(sourceBadge?.getAttribute('data-matrix-source')).toBe('core_static')
    expect(main?.querySelectorAll('[data-slot="permission-matrix-row"]')).toHaveLength(22)

    // 成员与账户会话均为诚实待接入态：零虚构成员、仅 1 台受保护当前会话、零虚构登录事件
    expect(main?.querySelector('[data-slot="members-manage-backend-pending"]')).not.toBeNull()
    expect(main?.querySelectorAll('[data-slot="removable-member-row"]')).toHaveLength(0)
    expect(main?.querySelector('[data-slot="account-sessions-backend-pending"]')).not.toBeNull()
    expect(main?.querySelectorAll('[data-slot="account-session-item"]')).toHaveLength(1)
    expect(main?.querySelectorAll('[data-slot="login-event-row"]')).toHaveLength(0)
    expect(main?.querySelector('a[href="/settings"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('6. 权限矩阵（Access/roles）与审批人配置占位：优先展示 GET /api/permissions/matrix 服务端矩阵，390px 无固定最小宽溢出，审批人配置严格展示 R2 开放且无假保存', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        if (url === '/api/permissions/matrix') {
          return jsonResponse({
            actorRole: 'OWNER',
            rows: [
              {
                permission: 'member.manage',
                marks: { OWNER: 'W', ADMIN: 'W', EDITOR: '-', SALES: '-', FINANCE: '-', VIEWER: '-' },
              },
              {
                permission: 'site.publish',
                marks: { OWNER: 'W', ADMIN: 'W', EDITOR: 'G', SALES: '-', FINANCE: '-', VIEWER: '-' },
              },
              {
                permission: 'inquiry.view',
                marks: { OWNER: 'W', ADMIN: 'W', EDITOR: '-', SALES: 'W', FINANCE: 'R', VIEWER: 'R' },
                conditions: { SALES: ['own_only_if_configured'], VIEWER: ['redact_contact'] },
              },
            ],
          })
        }
        return new Response(null, { status: 404 })
      }),
    )

    const { RolesDevicesWorkbench } = await loadSecurityModule<{ RolesDevicesWorkbench: ComponentType<RolesDevicesWorkbenchProps> }>(
      'roles-devices-workbench.tsx',
    )
    await mountWithProviders('zh-CN', h(RolesDevicesWorkbench, { locale: 'zh-CN', autoFetch: true }))

    const matrixPanel = host.querySelector<HTMLElement>('[data-slot="permissions-matrix-panel"]')
    expect(matrixPanel).not.toBeNull()
    expect(matrixPanel?.innerHTML ?? '').not.toContain('min-w-[')

    const sourceBadge = matrixPanel?.querySelector('[data-slot="matrix-source-badge"]')
    expect(sourceBadge?.getAttribute('data-matrix-source')).toBe('server')
    expect(matrixPanel?.querySelectorAll('[data-slot="permission-matrix-row"]')).toHaveLength(3)

    const r2Box = matrixPanel?.querySelector<HTMLElement>('[data-slot="approver-config-r2"]')
    expect(r2Box).not.toBeNull()
    expect(r2Box?.querySelector('[data-slot="r2-open-badge"]')?.textContent ?? '').toContain('R2 开放')
    // 绝不提供假保存按钮或假开关输入
    expect(r2Box?.querySelector('button')).toBeNull()
    expect(r2Box?.querySelector('input')).toBeNull()
    expect(r2Box?.querySelector('select')).toBeNull()
  })

  it('7. 移除成员与会话吊销（Access/manage & removed）：非管理员展示 ForbiddenStateCard，管理员经原生 <dialog> 确认调用 DELETE /api/members/[id] 后进入诚实 removed 回执', async () => {
    const { RolesDevicesWorkbench } = await loadSecurityModule<{ RolesDevicesWorkbench: ComponentType<RolesDevicesWorkbenchProps> }>(
      'roles-devices-workbench.tsx',
    )

    // 场景 A：非所有者/管理员（VIEWER） -> 隐藏移除按钮并展示动作级 ForbiddenStateCard
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        if (url === '/api/members') {
          return jsonResponse({
            actorRole: 'VIEWER',
            members: [
              { id: RAW_OWNER_UUID, name: 'Owner Lin', email: 'owner@factory.com', role: 'OWNER', status: 'ACTIVE', isCurrentUser: false },
              { id: RAW_SALES_UUID, name: 'Viewer Self', email: 'viewer@factory.com', role: 'VIEWER', status: 'ACTIVE', isCurrentUser: true },
            ],
          })
        }
        return new Response(null, { status: 404 })
      }),
    )

    await mountWithProviders('zh-CN', h(RolesDevicesWorkbench, { locale: 'zh-CN', autoFetch: true }))

    const managePanelViewer = host.querySelector('[data-slot="member-revocation-panel"]')
    expect(managePanelViewer?.querySelector('[data-slot="forbidden-state-card"][data-forbidden-scope="action"]')).not.toBeNull()
    expect(managePanelViewer?.querySelectorAll('button[data-action="remove-member"]')).toHaveLength(0)

    // 场景 B：管理员（ADMIN） -> 所有者与本人受保护，可移除其他成员；先模拟 500 验证绝不伪造已移除，再验证 200 进入 removed 诚实回执
    const deleteCalls: string[] = []
    let shouldFailDelete = true

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'GET' && url === '/api/members') {
          return jsonResponse({
            actorRole: 'ADMIN',
            members: [
              { id: RAW_OWNER_UUID, name: 'Owner Lin', email: 'owner@factory.com', role: 'OWNER', status: 'ACTIVE', isCurrentUser: false },
              { id: RAW_ADMIN_UUID, name: 'Admin Self', email: 'admin@factory.com', role: 'ADMIN', status: 'ACTIVE', isCurrentUser: true },
              {
                id: RAW_SALES_UUID,
                name: `Sales Grace ${RAW_SALES_UUID}`,
                email: 'grace@factory.com',
                role: 'SALES',
                status: 'ACTIVE',
                isCurrentUser: false,
              },
              {
                id: RAW_EDITOR_UUID,
                name: 'Editor Chen',
                email: 'chen@factory.com',
                role: 'EDITOR',
                status: 'ACTIVE',
                isCurrentUser: false,
              },
            ],
          })
        }
        if (method === 'DELETE' && url === `/api/members/${encodeURIComponent(RAW_SALES_UUID)}`) {
          deleteCalls.push(url)
          if (shouldFailDelete) {
            return jsonResponse({ error: 'temporary_conflict' }, 503)
          }
          return jsonResponse({ removed: true, revokedSessionsCount: 3 }, 200)
        }
        return new Response(null, { status: 404 })
      }),
    )

    await mountWithProviders('zh-CN', h(RolesDevicesWorkbench, { locale: 'zh-CN', autoFetch: true }))

    const managePanel = host.querySelector<HTMLElement>('[data-slot="member-revocation-panel"]')
    expect(managePanel).not.toBeNull()
    expect(managePanel?.innerHTML ?? '').not.toContain('min-w-[')
    expect(managePanel?.querySelectorAll('[data-slot="removable-member-row"]')).toHaveLength(4)
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)

    // OWNER 与当前 ADMIN 均为 disabled 保护态，仅 SALES 与 EDITOR 暴露 remove-member 按钮
    const protectedBtns = managePanel?.querySelectorAll<HTMLButtonElement>('button[data-action="member-remove-protected"]') ?? []
    expect(protectedBtns).toHaveLength(2)
    for (const pBtn of protectedBtns) {
      expect(pBtn.disabled).toBe(true)
    }
    const removeBtns = managePanel?.querySelectorAll<HTMLButtonElement>('button[data-action="remove-member"]') ?? []
    expect(removeBtns).toHaveLength(2)

    // 点击移除 Sales Grace -> 弹出原生 <dialog>（无冗余 role="dialog"/aria-modal）且明确警告立即吊销全部活动会话
    await act(async () => removeBtns[0]?.click())
    const dlg1 = host.querySelector<HTMLDialogElement>('dialog[open]')
    expect(dlg1).not.toBeNull()
    expect(dlg1?.getAttribute('role')).toBeNull()
    expect(dlg1?.getAttribute('aria-modal')).toBeNull()
    expect(dlg1?.textContent ?? '').toContain('吊销')
    expect(dlg1?.textContent ?? '').toContain('会话')
    expect(deleteCalls).toHaveLength(0)

    // 点击取消 -> 零 DELETE 请求
    await act(async () => dlg1?.querySelector<HTMLButtonElement>('button[data-action="cancel"]')?.click())
    await flushUi()
    expect(deleteCalls).toHaveLength(0)
    expect(managePanel?.querySelectorAll('[data-slot="removable-member-row"]')).toHaveLength(4)

    // 首次确认遇到 503 -> 绝不伪造已移除，成员仍在列表且无 removed 回执
    await act(async () => removeBtns[0]?.click())
    const dlg2 = host.querySelector<HTMLDialogElement>('dialog[open]')
    await act(async () => dlg2?.querySelector<HTMLButtonElement>('button[data-action="confirm"]')?.click())
    await flushUi()
    expect(deleteCalls).toHaveLength(1)
    expect(managePanel?.querySelectorAll('[data-slot="removable-member-row"]')).toHaveLength(4)
    expect(managePanel?.querySelector('[data-slot="member-removed-receipt"]')).toBeNull()

    // 后端恢复 200 后确认移除 -> 成员列表缩减为 3 人并展示诚实 removed 回执（含吊销会话数 3）
    shouldFailDelete = false
    if (host.querySelector('dialog[open]')) {
      await act(async () => host.querySelector<HTMLButtonElement>('dialog[open] button[data-action="confirm"]')?.click())
    } else {
      const freshRemoveBtns = managePanel?.querySelectorAll<HTMLButtonElement>('button[data-action="remove-member"]') ?? []
      await act(async () => freshRemoveBtns[0]?.click())
      await act(async () => host.querySelector<HTMLButtonElement>('dialog[open] button[data-action="confirm"]')?.click())
    }
    await flushUi()

    expect(deleteCalls).toHaveLength(2)
    expect(managePanel?.querySelectorAll('[data-slot="removable-member-row"]')).toHaveLength(3)
    const removedReceipt = managePanel?.querySelector('[data-slot="member-removed-receipt"]')
    expect(removedReceipt).not.toBeNull()
    expect(removedReceipt?.textContent ?? '').toContain('Sales Grace')
    expect(removedReceipt?.textContent ?? '').toContain('3')
  })

  it('8. 本人设备会话与最近 20 条登录事件（Access/devices & deviceout）：过滤他人会话、保护当前设备、单台与全退均调 DELETE /api/account/sessions/[id] 出回执、事件脱敏截断 20 条', async () => {
    const sessionDeletes: string[] = []

    const rawEvents = Array.from({ length: 24 }, (_, idx) => ({
      id: `bbbbbbbb-1111-4222-8333-${String(idx + 1).padStart(12, '0')}`,
      event: idx === 23 ? 'LOGIN_FAILED' : 'LOGIN',
      method: idx % 2 === 0 ? 'PASSKEY' : 'EMAIL_CODE',
      failureReason: idx === 23 ? 'wrong_code' : null,
      ip: idx === 22 ? '2001:0db8:85a3:0000:0000:8a2e:0370:7334' : `203.0.113.${40 + idx}`,
      country: idx % 2 === 0 ? 'CN' : 'SG',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/134.0.0.0',
      createdAt: new Date(Date.UTC(2026, 11, 16, 1, idx, 0)).toISOString(),
    }))

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'GET' && url === '/api/account/sessions') {
          return jsonResponse({
            sessions: [
              {
                id: SESSION_CURRENT_UUID,
                isCurrent: true,
                deviceLabel: 'Hangzhou Studio Mac',
                browser: 'Chrome 134',
                os: 'macOS 15',
                country: 'CN',
                ip: '203.0.113.11',
                lastSeenAt: '2026-12-16T09:20:00.000Z',
              },
              {
                id: SESSION_OTHER_1_UUID,
                isCurrent: false,
                deviceLabel: `Ningbo Warehouse PC ${SESSION_OTHER_1_UUID}`,
                browser: 'Edge 134',
                os: 'Windows 11',
                country: 'CN',
                ip: '198.51.100.25',
                lastSeenAt: '2026-12-16T07:10:00.000Z',
              },
              {
                id: SESSION_OTHER_2_UUID,
                isCurrent: false,
                deviceLabel: 'Trade Fair iPhone',
                browser: 'Safari 18',
                os: 'iOS 18.2',
                country: 'DE',
                ip: '192.0.2.99',
                lastSeenAt: '2026-12-15T19:45:00.000Z',
              },
              {
                id: SESSION_FOREIGN_UUID,
                isOwn: false,
                isCurrent: false,
                deviceLabel: 'Another Member Session',
                browser: 'Firefox 135',
                os: 'Linux',
                country: 'US',
                ip: '198.51.100.200',
                lastSeenAt: '2026-12-16T08:00:00.000Z',
              },
            ],
            loginEvents: rawEvents,
          })
        }
        if (method === 'DELETE' && url.startsWith('/api/account/sessions/')) {
          sessionDeletes.push(url)
          return new Response(null, { status: 204 })
        }
        return new Response(null, { status: 404 })
      }),
    )

    const { RolesDevicesWorkbench } = await loadSecurityModule<{ RolesDevicesWorkbench: ComponentType<RolesDevicesWorkbenchProps> }>(
      'roles-devices-workbench.tsx',
    )
    await mountWithProviders('zh-CN', h(RolesDevicesWorkbench, { locale: 'zh-CN', autoFetch: true }))

    const sessionsPanel = host.querySelector<HTMLElement>('[data-slot="account-sessions-panel"]')
    expect(sessionsPanel).not.toBeNull()
    expect(sessionsPanel?.innerHTML ?? '').not.toContain('min-w-[')

    // 严禁展示/退出他人会话：仅渲染本人 3 台活动设备，且全 DOM 零原始 UUID 与零未脱敏完整 IP
    const sessionItems = sessionsPanel?.querySelectorAll('[data-slot="account-session-item"]') ?? []
    expect(sessionItems).toHaveLength(3)
    expect(sessionsPanel?.textContent ?? '').not.toContain('Another Member Session')
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)
    expect(host.textContent ?? '').not.toContain('203.0.113.63')
    expect(host.textContent ?? '').not.toContain('0370:7334')

    // 最近登录事件严格截断至 20 条，且展示脱敏 IPv4/IPv6 与成功/失败结果
    const eventRows = sessionsPanel?.querySelectorAll('[data-slot="login-event-row"]') ?? []
    expect(eventRows).toHaveLength(20)
    const eventsText = sessionsPanel?.querySelector('[data-slot="login-events-section"]')?.textContent ?? ''
    expect(eventsText).toContain('203.0.113.*')
    expect(eventsText).toContain('2001:0db8:85a3::*')
    expect(eventsText).toContain('wrong_code')

    // 当前设备标记与禁退保护
    expect(sessionItems[0]?.getAttribute('data-current-session')).toBe('true')
    expect(sessionItems[0]?.querySelector('[data-slot="current-session-badge"]')).not.toBeNull()
    expect(sessionItems[0]?.querySelector<HTMLButtonElement>('button[data-action="current-session-protected"]')?.disabled).toBe(true)

    const revokeSessionBtns = sessionsPanel?.querySelectorAll<HTMLButtonElement>('button[data-action="revoke-account-session"]') ?? []
    expect(revokeSessionBtns).toHaveLength(2)

    // 单设备退出：弹出原生 <dialog> -> 取消不发 DELETE -> 确认后发 DELETE /api/account/sessions/<id> 并展示 deviceout 回执
    await act(async () => revokeSessionBtns[0]?.click())
    const singleDlg = host.querySelector<HTMLDialogElement>('dialog[open]')
    expect(singleDlg).not.toBeNull()
    expect(sessionDeletes).toHaveLength(0)

    await act(async () => singleDlg?.querySelector<HTMLButtonElement>('button[data-action="cancel"]')?.click())
    await flushUi()
    expect(sessionDeletes).toHaveLength(0)

    await act(async () => revokeSessionBtns[0]?.click())
    await act(async () => host.querySelector<HTMLButtonElement>('dialog[open] button[data-action="confirm"]')?.click())
    await flushUi()

    expect(sessionDeletes).toEqual([`/api/account/sessions/${encodeURIComponent(SESSION_OTHER_1_UUID)}`])
    expect(sessionsPanel?.querySelectorAll('[data-slot="account-session-item"]')).toHaveLength(2)
    expect(sessionsPanel?.querySelector('[data-slot="deviceout-receipt"]')).not.toBeNull()

    // 退出全部其他设备：经原生 <dialog> 二次确认后调用剩余本人非当前会话的 DELETE /api/account/sessions/[id]
    const revokeAllBtn = sessionsPanel?.querySelector<HTMLButtonElement>('button[data-action="revoke-all-other-sessions"]')
    expect(revokeAllBtn).not.toBeNull()
    expect(revokeAllBtn?.disabled).toBe(false)
    await act(async () => revokeAllBtn?.click())
    await act(async () => host.querySelector<HTMLButtonElement>('dialog[open] button[data-action="confirm"]')?.click())
    await flushUi()

    expect(sessionDeletes).toEqual([
      `/api/account/sessions/${encodeURIComponent(SESSION_OTHER_1_UUID)}`,
      `/api/account/sessions/${encodeURIComponent(SESSION_OTHER_2_UUID)}`,
    ])
    const remaining = sessionsPanel?.querySelectorAll('[data-slot="account-session-item"]') ?? []
    expect(remaining).toHaveLength(1)
    expect(remaining[0]?.getAttribute('data-current-session')).toBe('true')
    expect(sessionsPanel?.querySelector('[data-slot="deviceout-receipt"]')).not.toBeNull()
  })

  it('9. 英文（en）零中文混排、503 局部故障隔离一键重试恢复与全交互控件 min-h-11（>=44px）核验', async () => {
    let sessionsCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        if (url === '/api/permissions/matrix') {
          return new Response(null, { status: 404 })
        }
        if (url === '/api/members') {
          return jsonResponse({
            actorRole: 'OWNER',
            members: [
              { id: RAW_OWNER_UUID, name: 'Owner Alex', email: 'alex@acme-export.com', role: 'OWNER', status: 'ACTIVE', isCurrentUser: true },
              { id: RAW_SALES_UUID, name: 'Jordan Lee', email: 'jordan@acme-export.com', role: 'SALES', status: 'ACTIVE', isCurrentUser: false },
            ],
          })
        }
        if (url === '/api/account/sessions') {
          sessionsCalls += 1
          if (sessionsCalls === 1) {
            return jsonResponse({ error: 'service_unavailable' }, 503)
          }
          return jsonResponse({
            sessions: [
              {
                id: SESSION_CURRENT_UUID,
                isCurrent: true,
                deviceLabel: 'Boston MacBook Pro',
                browser: 'Chrome 134',
                os: 'macOS 15',
                country: 'US',
                ip: '198.51.100.12',
                lastSeenAt: '2026-12-16T09:30:00.000Z',
              },
            ],
            loginEvents: [
              {
                id: 'dddddddd-1111-4222-8333-eeeeeeeeeeee',
                event: 'LOGIN',
                method: 'PASSKEY',
                ip: '198.51.100.12',
                country: 'US',
                userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/134.0.0.0',
                createdAt: '2026-12-16T09:30:00.000Z',
              },
            ],
          })
        }
        return new Response(null, { status: 404 })
      }),
    )

    const { RolesDevicesWorkbench } = await loadSecurityModule<{ RolesDevicesWorkbench: ComponentType<RolesDevicesWorkbenchProps> }>(
      'roles-devices-workbench.tsx',
    )
    await mountWithProviders('en', h(RolesDevicesWorkbench, { locale: 'en', autoFetch: true }))

    // 首次 /api/account/sessions 503 -> 局部错误隔离，权限矩阵与成员面板正常渲染，且英文零中文混排
    expect(host.querySelector('[data-slot="account-sessions-load-error"][role="alert"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-slot="removable-member-row"]')).toHaveLength(2)
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-action="retry-account-sessions"]')
    expect(retryBtn).not.toBeNull()
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    await flushUi()

    expect(sessionsCalls).toBe(2)
    expect(host.querySelector('[data-slot="account-sessions-load-error"]')).toBeNull()
    expect(host.textContent ?? '').toContain('Boston MacBook Pro')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(UUID_RE)

    const workbench = host.querySelector<HTMLElement>('[data-workbench="roles-devices-security"]')
    expect(workbench).not.toBeNull()
    const buttons = Array.from(workbench?.querySelectorAll<HTMLButtonElement>('button') ?? [])
    expect(buttons.length).toBeGreaterThan(0)
    for (const btn of buttons) {
      expect(btn.className, `按钮缺少 min-h-11：${btn.textContent}`).toContain('min-h-11')
    }
    const links = Array.from(workbench?.querySelectorAll<HTMLAnchorElement>('a[href]') ?? [])
    for (const link of links) {
      expect(link.className, `链接缺少 min-h-11：${link.textContent}`).toContain('min-h-11')
    }
  })
})
