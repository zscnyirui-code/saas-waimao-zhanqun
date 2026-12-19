// @vitest-environment happy-dom
// ADM-MEMBERS-INVITE-UI 独立验收锁测（J2-03 TDD 先行 · UI-AU-07 / P1）：
// 1. 独占路径与架构卫生：apps/admin/src/app/settings/members/** 与 apps/admin/src/app/invite/[token]/** 文件齐备，纯 RSC 模型无 'use client'，Tokens v2 零硬编码 hex/rgb/hsl 与零原始 Tailwind 色板类，zh-CN/en 双语字典 100% 键集对称且英文零中文残留、零内部代号泄露；
// 2. 双路由 loading.tsx 与 error.tsx 边界：aria-busy 骨架屏 + motion-reduce:animate-none，error.tsx role="alert" + min-h-11 重试按钮触发 reset() 且绝不向 DOM 泄露堆栈或连接串；
// 3. 纯领域模型核验：36 位 UUID 严密脱敏（MBR-XXXXXX / INV-XXXXXX）、邮箱格式与 254 长度校验、@platform/core 角色授予守卫（非 OWNER 不可授予 OWNER，普通邀请永不暴露 OWNER，VIEWER/SALES/EDITOR/FINANCE 零可授予角色）、席位上限判定与五态邀请归一化；
// 4. /settings/members 页面守卫与默认待接入诚实态：requireSession() + isUnprovisionedLocalDemoSession() -> LocalDemoNotice，404 待接入态零虚构成员/邀请且全 DOM 零 36 位 UUID 泄漏；
// 5. 成员名录表（姓名/邮箱/角色/最近登录/状态）、390px 卡片化响应式布局（零横向固定最小宽溢出）与待接受邀请单独分组（重发 POST /api/members/invites/[id]/resend + 撤回原生 <dialog> 二次确认 DELETE /api/members/invites/[id]）；
// 6. 只读角色（VIEWER / 无 member.manage 写权限 / 接口 403）：隐藏全部邀请写操作按钮（新增邀请/重发/撤回）并展示清晰权限边界说明；
// 7. 免费席位上限（teamcap）与 A2-INVITE-SEAT-RETRY-DOT5：达到席位上限时禁用新增邀请按钮并展示上限原因，同时完整保留原待接受邀请列表不丢失；
// 8. 原生 <dialog> 邀请弹窗（showModal + aria-labelledby，零冗余 role="dialog"/aria-modal）：邮箱校验、可授予角色单选（不含 OWNER）、7 天有效期提示，B-008 未接通或 mailSent: false 时诚实展示“邮件未发送，请复制下方邀请链接手动发送”及无障碍复制按钮（绝不伪造邮件已送达）；
// 9. /invite/[token] 邀请接受五态工作台（valid -> POST /api/invites/[token]/accept -> memberok 回执，expired，email_mismatch，already_member，seat_full）与后端未接通（404）/网络故障（503 重试）安全容错；
// 10. 英文（en）零中文混排与双工作台全交互控件 min-h-11（>=44px）触控尺寸核验。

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

const { requireSessionMock, currentSessionMock, demoGuardMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  currentSessionMock: vi.fn(),
  demoGuardMock: vi.fn(),
}))

vi.mock('@/server/session', () => ({
  requireSession: requireSessionMock,
  currentSession: currentSessionMock,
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
const MEMBERS_DIR = resolve(HERE, '../src/app/settings/members')
const INVITE_DIR = resolve(HERE, '../src/app/invite/[token]')

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const RAW_TENANT_UUID = '11111111-2222-4333-8444-555555555555'
const RAW_OWNER_UUID = '22222222-3333-4444-8555-666666666666'
const RAW_SALES_UUID = '33333333-4444-4555-8666-777777777777'
const RAW_INVITE_1_UUID = 'aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb'
const RAW_INVITE_2_UUID = 'cccccccc-2222-4333-8444-dddddddddddd'
const SAFE_INVITE_TOKEN = 'test_invite_token_7d9f2a4b6c8e1f3a'

type MemberRole = 'OWNER' | 'ADMIN' | 'EDITOR' | 'SALES' | 'FINANCE' | 'VIEWER'
type AssignableInviteRole = 'ADMIN' | 'EDITOR' | 'SALES' | 'FINANCE' | 'VIEWER'
type MemberStatus = 'ACTIVE' | 'SUSPENDED'
type InviteStatus = 'PENDING' | 'EXPIRED'
type InviteAcceptViewState =
  | 'loading'
  | 'valid'
  | 'memberok'
  | 'expired'
  | 'email_mismatch'
  | 'already_member'
  | 'seat_full'
  | 'backend_pending'
  | 'invalid_token'
  | 'load_error'

interface WorkspaceMemberRecord {
  readonly code: string
  readonly targetId: string
  readonly name: string
  readonly email: string
  readonly role: MemberRole
  readonly status: MemberStatus
  readonly lastLoginAt: string | null
  readonly isCurrentUser: boolean
}

interface PendingInviteRecord {
  readonly code: string
  readonly targetId: string
  readonly email: string
  readonly role: AssignableInviteRole
  readonly status: InviteStatus
  readonly createdAt: string
  readonly expiresAt: string
  readonly isExpired: boolean
}

interface MembersDirectorySnapshot {
  readonly workspaceRef: string
  readonly accountRef: string
  readonly backendConnected: boolean
  readonly permissionDenied: boolean
  readonly actorRole: MemberRole | null
  readonly seatLimit: number
  readonly activeSeats: number
  readonly members: readonly WorkspaceMemberRecord[]
  readonly pendingInvites: readonly PendingInviteRecord[]
}

interface MembersModelModule {
  readonly DEFAULT_FREE_SEAT_LIMIT: number
  readonly INVITE_VALIDITY_DAYS: number
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuid: (value: string, fallbackPrefix?: string) => string
  readonly isValidInviteEmail: (value: string) => boolean
  readonly canActorManageMembers: (actorRole: MemberRole | null | undefined, permissionDenied?: boolean) => boolean
  readonly resolveAssignableInviteRoles: (actorRole: MemberRole | null | undefined, serverAssignable?: readonly string[]) => readonly AssignableInviteRole[]
  readonly isSeatCapReached: (activeSeats: number, seatLimit: number) => boolean
  readonly buildInviteAcceptUrl: (tokenOrUrl: string | null | undefined, origin?: string) => string | null
  readonly buildDefaultMembersSnapshot: (input?: { rawTenantId?: string; rawUserId?: string }) => MembersDirectorySnapshot
  readonly normalizeMembersDirectoryPayload: (
    rawMembersPayload: unknown,
    rawInvitesPayload?: unknown,
    nowMs?: number,
  ) =>
    | {
        ok: true
        actorRole: MemberRole | null
        seatLimit: number
        activeSeats: number
        members: readonly WorkspaceMemberRecord[]
        pendingInvites: readonly PendingInviteRecord[]
        serverAssignableRoles?: readonly AssignableInviteRole[]
      }
    | { ok: false }
}

interface InviteAcceptSnapshot {
  readonly viewState: InviteAcceptViewState
  readonly workspaceName: string
  readonly role: AssignableInviteRole | null
  readonly invitedEmail: string
  readonly currentEmail: string | null
  readonly expiresAt: string | null
  readonly authenticated: boolean
}

interface InviteAcceptModelModule {
  readonly isSafeInviteToken: (token: unknown) => token is string
  readonly buildInviteLoginRedirectHref: (token: string) => string
  readonly normalizeInviteInspectionResponse: (httpStatus: number, raw: unknown, opts?: { hasSession?: boolean; nowMs?: number }) => InviteAcceptSnapshot
  readonly classifyInviteAcceptResult: (
    httpStatus: number,
    raw: unknown,
    prev: InviteAcceptSnapshot,
  ) => { nextSnapshot: InviteAcceptSnapshot; transientError: boolean }
}

interface MembersWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialSnapshot?: MembersDirectorySnapshot
  readonly autoFetch?: boolean
  readonly copyText?: (text: string) => Promise<void>
}

interface InviteAcceptWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly token: string
  readonly hasSession?: boolean
  readonly initialSnapshot?: InviteAcceptSnapshot
  readonly autoFetch?: boolean
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface MembersPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface InvitePageModule {
  readonly default: (props: { params: Promise<{ token: string }> }) => Promise<ReactElement>
}

async function loadMembersModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(MEMBERS_DIR, fileName))) as T
}

async function loadInviteModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(INVITE_DIR, fileName))) as T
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

function setNativeInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

async function flushUi(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

describe('ADM-MEMBERS-INVITE-UI · 商户成员名录、角色邀请弹窗与邀请接受五态工作台（UI-AU-07）', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: RAW_TENANT_UUID,
      userId: RAW_OWNER_UUID,
    })
    currentSessionMock.mockReset().mockResolvedValue({
      tenantId: RAW_TENANT_UUID,
      userId: RAW_OWNER_UUID,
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

  it('1. 双路由独占路径文件齐全、纯 RSC 模型无 use client、Tokens v2 零硬编码色值且中英字典 100% 对称', () => {
    const requiredMemberFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'members-invite-model.ts',
      'members-workbench.tsx',
      'members-directory-panel.tsx',
      'pending-invites-panel.tsx',
      'invite-member-dialog.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const rel of requiredMemberFiles) {
      expect(existsSync(join(MEMBERS_DIR, rel)), `settings/members 缺少文件 ${rel}`).toBe(true)
    }

    const requiredInviteFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'invite-accept-model.ts',
      'invite-accept-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const rel of requiredInviteFiles) {
      expect(existsSync(join(INVITE_DIR, rel)), `invite/[token] 缺少文件 ${rel}`).toBe(true)
    }

    expect(readFileSync(join(MEMBERS_DIR, 'members-invite-model.ts'), 'utf8')).not.toMatch(/['"]use client['"]/)
    expect(readFileSync(join(INVITE_DIR, 'invite-accept-model.ts'), 'utf8')).not.toMatch(/['"]use client['"]/)

    const membersPageSrc = readFileSync(join(MEMBERS_DIR, 'page.tsx'), 'utf8')
    expect(membersPageSrc).toContain('requireSession')
    expect(membersPageSrc).toContain('isUnprovisionedLocalDemoSession')
    expect(membersPageSrc).toContain('LocalDemoNotice')
    expect(membersPageSrc).toContain('AppShell')

    expect(readFileSync(join(MEMBERS_DIR, 'error.tsx'), 'utf8').trimStart()).toMatch(/^['"]use client['"]/)
    expect(readFileSync(join(INVITE_DIR, 'error.tsx'), 'utf8').trimStart()).toMatch(/^['"]use client['"]/)

    const nonTokenPalettePattern =
      /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+\b/

    for (const dir of [MEMBERS_DIR, INVITE_DIR]) {
      for (const entry of readdirSync(dir)) {
        if (!/\.(?:ts|tsx|json)$/.test(entry)) continue
        const rawContent = readFileSync(join(dir, entry), 'utf8')
        const codeOnly = entry.endsWith('.json') ? rawContent : stripComments(rawContent)
        expect(codeOnly, `${entry} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
        expect(codeOnly, `${entry} 禁止 rgb/hsl 硬编码色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
        expect(codeOnly, `${entry} 禁止非 Tokens v2 原始色板类`).not.toMatch(nonTokenPalettePattern)
      }
    }

    const forbiddenLeak =
      /\b(?:UI-AU-07|ADM-MEMBERS-INVITE-UI|OT01|A2-03|A2-09|A5-15|B-008|teamcap|memberok|inviteexpired|invitesent)\b|原型|模拟|假数据|prototype/i

    for (const dir of [MEMBERS_DIR, INVITE_DIR]) {
      const zhFlat = flattenStrings(JSON.parse(readFileSync(join(dir, 'messages.zh-CN.json'), 'utf8')))
      const enFlat = flattenStrings(JSON.parse(readFileSync(join(dir, 'messages.en.json'), 'utf8')))
      expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
      expect(Object.keys(zhFlat).length).toBeGreaterThanOrEqual(30)

      for (const [key, val] of Object.entries(zhFlat)) {
        expect(val.trim(), `zh-CN#${key} 不可为空`).not.toBe('')
        expect(val, `zh-CN#${key} 禁止泄露内部代号`).not.toMatch(forbiddenLeak)
      }
      for (const [key, val] of Object.entries(enFlat)) {
        expect(val.trim(), `en#${key} 不可为空`).not.toBe('')
        expect(val, `en#${key} 英文文案不可残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
        expect(val, `en#${key} 禁止泄露内部代号`).not.toMatch(forbiddenLeak)
      }
    }
  })

  it.each(['zh-CN', 'en'] as const)('2. %s · 双路由 loading.tsx 与 error.tsx 满足无障碍骨架、reset 重试闭环与零堆栈泄露', async (locale) => {
    for (const loader of [loadMembersModule, loadInviteModule]) {
      const loadingMod = await loader<{ default: ComponentType }>('loading.tsx')
      await mountWithProviders(locale, h(loadingMod.default))

      const loadingEl = host.querySelector<HTMLElement>('[data-route-state="loading"]')
      expect(loadingEl).not.toBeNull()
      expect(loadingEl?.getAttribute('aria-busy')).toBe('true')
      expect(host.innerHTML).toContain('motion-reduce:animate-none')

      const errorMod = await loader<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')
      const reset = vi.fn()
      const leakyErr = Object.assign(new Error('FATAL postgres://owner:secret@db.internal/members SELECT * FROM member_invite'), {
        digest: 'DIGEST_INVITE_500',
        stack: 'Error: internal\n    at /srv/app/members/invite.ts:42:9',
      })
      await mountWithProviders(locale, h(errorMod.default, { error: leakyErr, reset }))

      expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
      expect(host.querySelector('[role="alert"]')).not.toBeNull()
      const errText = host.textContent ?? ''
      expect(errText).not.toContain('postgres://')
      expect(errText).not.toContain('SELECT * FROM member_invite')
      expect(errText).not.toContain('/srv/app/members')
      if (locale === 'en') {
        expect(errText).not.toMatch(/[\u4e00-\u9fff]/)
      }

      const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
      expect(retryBtn).not.toBeNull()
      expect(retryBtn?.className).toContain('min-h-11')
      await act(async () => retryBtn?.click())
      expect(reset).toHaveBeenCalledTimes(1)
    }
  })

  it('3. 纯领域模型严格执行 UUID 脱敏、邮箱校验、角色授予边界、名额上限保留原邀请与五态接受判定', async () => {
    const membersModel = await loadMembersModule<MembersModelModule>('members-invite-model.ts')
    const inviteModel = await loadInviteModule<InviteAcceptModelModule>('invite-accept-model.ts')

    expect(membersModel.DEFAULT_FREE_SEAT_LIMIT).toBe(10)
    expect(membersModel.INVITE_VALIDITY_DAYS).toBe(7)
    expect(membersModel.containsRawUuid(`member-${RAW_OWNER_UUID}`)).toBe(true)
    const redacted = membersModel.redactRawUuid(`Sales ${RAW_SALES_UUID}`, 'MBR')
    expect(membersModel.containsRawUuid(redacted)).toBe(false)
    expect(redacted).toMatch(/MBR-[A-Z0-9]{6}/)

    expect(membersModel.isValidInviteEmail('sales@acme-export.com')).toBe(true)
    expect(membersModel.isValidInviteEmail('')).toBe(false)
    expect(membersModel.isValidInviteEmail('bad-email')).toBe(false)
    expect(membersModel.isValidInviteEmail(' leading@acme.com')).toBe(false)

    // 角色授予守卫：OWNER 与 ADMIN 可管理成员但均不可经普通邀请授予 OWNER；VIEWER/SALES/EDITOR/FINANCE 无邀请权限
    expect(membersModel.canActorManageMembers('OWNER')).toBe(true)
    expect(membersModel.canActorManageMembers('ADMIN')).toBe(true)
    expect(membersModel.canActorManageMembers('ADMIN', true)).toBe(false)
    expect(membersModel.canActorManageMembers('VIEWER')).toBe(false)
    expect(membersModel.canActorManageMembers('SALES')).toBe(false)
    expect(membersModel.canActorManageMembers('EDITOR')).toBe(false)
    expect(membersModel.canActorManageMembers('FINANCE')).toBe(false)

    const ownerAssignable = membersModel.resolveAssignableInviteRoles('OWNER')
    expect(ownerAssignable).toEqual(['ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER'])
    expect(ownerAssignable).not.toContain('OWNER')

    const adminAssignable = membersModel.resolveAssignableInviteRoles('ADMIN', ['OWNER', 'EDITOR', 'SALES', 'VIEWER'])
    expect(adminAssignable).toEqual(['EDITOR', 'SALES', 'VIEWER'])
    expect(adminAssignable).not.toContain('OWNER')
    expect(membersModel.resolveAssignableInviteRoles('VIEWER')).toEqual([])

    // 名额满时（A2-INVITE-SEAT-RETRY-DOT5）：isSeatCapReached 为 true，但 normalizeMembersDirectoryPayload 完整保留待处理邀请
    expect(membersModel.isSeatCapReached(5, 5)).toBe(true)
    expect(membersModel.isSeatCapReached(4, 5)).toBe(false)

    const normalizedAtCap = membersModel.normalizeMembersDirectoryPayload(
      {
        actorRole: 'OWNER',
        seatLimit: 2,
        members: [
          { id: RAW_OWNER_UUID, name: `Lin ${RAW_OWNER_UUID}`, email: 'owner@factory.com', role: 'OWNER', status: 'ACTIVE' },
          { id: RAW_SALES_UUID, name: 'Chen Export', email: 'sales@factory.com', role: 'SALES', status: 'ACTIVE' },
        ],
        invites: [
          {
            id: RAW_INVITE_1_UUID,
            email: 'pending-finance@factory.com',
            role: 'FINANCE',
            status: 'PENDING',
            createdAt: '2026-12-15T08:00:00.000Z',
            expiresAt: '2026-12-22T08:00:00.000Z',
          },
        ],
      },
      undefined,
      Date.parse('2026-12-16T08:00:00.000Z'),
    )
    expect(normalizedAtCap.ok).toBe(true)
    if (normalizedAtCap.ok) {
      expect(normalizedAtCap.activeSeats).toBe(2)
      expect(normalizedAtCap.seatLimit).toBe(2)
      expect(normalizedAtCap.pendingInvites).toHaveLength(1)
      expect(normalizedAtCap.pendingInvites[0]?.email).toBe('pending-finance@factory.com')
      expect(UUID_RE.test(normalizedAtCap.members[0]?.name ?? '')).toBe(false)
    }

    expect(inviteModel.isSafeInviteToken(SAFE_INVITE_TOKEN)).toBe(true)
    expect(inviteModel.isSafeInviteToken(RAW_INVITE_1_UUID)).toBe(false)
    expect(inviteModel.isSafeInviteToken('../evil')).toBe(false)
    expect(inviteModel.buildInviteLoginRedirectHref(SAFE_INVITE_TOKEN)).toBe(`/login?next=${encodeURIComponent(`/invite/${SAFE_INVITE_TOKEN}`)}`)

    expect(
      inviteModel.normalizeInviteInspectionResponse(200, {
        status: 'valid',
        workspaceName: 'Ningbo Hardware Co.',
        role: 'SALES',
        invitedEmail: 'new-sales@factory.com',
        currentEmail: 'new-sales@factory.com',
        expiresAt: '2026-12-23T08:00:00.000Z',
      }).viewState,
    ).toBe('valid')
    expect(inviteModel.normalizeInviteInspectionResponse(410, { code: 'invite_expired' }).viewState).toBe('expired')
    expect(
      inviteModel.normalizeInviteInspectionResponse(200, {
        status: 'PENDING',
        workspaceName: 'Ningbo Hardware Co.',
        role: 'SALES',
        invitedEmail: 'target@factory.com',
        currentEmail: 'other@factory.com',
      }).viewState,
    ).toBe('email_mismatch')
    expect(inviteModel.normalizeInviteInspectionResponse(409, { code: 'already_member' }).viewState).toBe('already_member')
    expect(inviteModel.normalizeInviteInspectionResponse(412, { code: 'precondition_failed' }).viewState).toBe('seat_full')
  })

  it('4. /settings/members page.tsx 执行 requireSession、未开通演示守卫与后端 404 待接入诚实态（零假数据、零 UUID 泄漏）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 404 })),
    )

    const pageMod = await loadMembersModule<MembersPageModule>('page.tsx')

    demoGuardMock.mockResolvedValueOnce(true)
    const demoPage = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(demoPage.type).toBe(AppShell)
    expect(demoPage.props.current).toBe('/settings/members')
    const demoShell = await AppShell(demoPage.props)
    await mountWithProviders('zh-CN', demoShell)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(host.querySelector('[data-workbench="members-invite"]')).toBeNull()

    demoGuardMock.mockResolvedValueOnce(false)
    const livePage = await pageMod.default()
    const liveShell = await AppShell(livePage.props)
    await mountWithProviders('zh-CN', liveShell)

    const main = host.querySelector('main#main')
    expect(main).not.toBeNull()
    expect(main?.querySelector('[data-workbench="members-invite"]')).not.toBeNull()
    expect(main?.querySelector('[data-slot="members-backend-pending"]')).not.toBeNull()
    expect(main?.querySelectorAll('[data-slot="member-row"]')).toHaveLength(0)
    expect(main?.querySelectorAll('[data-slot="pending-invite-item"]')).toHaveLength(0)
    expect(main?.querySelector('a[href="/settings"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('5. 成员名录表与待接受邀请分组：展示姓名/邮箱/角色/最近登录/状态，支持重发与原生 <dialog> 二次确认撤回，390px 卡片化无溢出', async () => {
    const apiLog: string[] = []
    const copiedTexts: string[] = []

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        apiLog.push(`${method} ${url}`)

        if (method === 'GET' && url === '/api/members') {
          return jsonResponse({
            actorRole: 'ADMIN',
            seatLimit: 10,
            members: [
              {
                id: RAW_OWNER_UUID,
                name: 'Lin Wei',
                email: 'owner@ningbo-tools.com',
                role: 'OWNER',
                status: 'ACTIVE',
                lastLoginAt: '2026-12-16T07:30:00.000Z',
              },
              {
                id: RAW_SALES_UUID,
                name: `Grace Xu ${RAW_SALES_UUID}`,
                email: 'grace@ningbo-tools.com',
                role: 'SALES',
                status: 'ACTIVE',
                lastLoginAt: '2026-12-15T14:20:00.000Z',
                isCurrentUser: false,
              },
            ],
          })
        }
        if (method === 'GET' && url === '/api/members/invites') {
          return jsonResponse({
            invites: [
              {
                id: RAW_INVITE_1_UUID,
                email: 'editor-candidate@ningbo-tools.com',
                role: 'EDITOR',
                status: 'PENDING',
                createdAt: '2026-12-14T09:00:00.000Z',
                expiresAt: '2026-12-21T09:00:00.000Z',
              },
            ],
          })
        }
        if (method === 'POST' && url === `/api/members/invites/${encodeURIComponent(RAW_INVITE_1_UUID)}/resend`) {
          return jsonResponse({
            created: true,
            mailSent: false,
            token: SAFE_INVITE_TOKEN,
            invite: {
              id: RAW_INVITE_1_UUID,
              email: 'editor-candidate@ningbo-tools.com',
              role: 'EDITOR',
              status: 'PENDING',
              createdAt: '2026-12-16T08:00:00.000Z',
              expiresAt: '2026-12-23T08:00:00.000Z',
            },
          })
        }
        if (method === 'DELETE' && url === `/api/members/invites/${encodeURIComponent(RAW_INVITE_1_UUID)}`) {
          return new Response(null, { status: 204 })
        }
        return new Response(null, { status: 404 })
      }),
    )

    const { MembersWorkbench } = await loadMembersModule<{ MembersWorkbench: ComponentType<MembersWorkbenchProps> }>('members-workbench.tsx')

    await mountWithProviders(
      'zh-CN',
      h(MembersWorkbench, {
        locale: 'zh-CN',
        autoFetch: true,
        copyText: async (txt) => {
          copiedTexts.push(txt)
        },
      }),
    )

    // 成员名录表渲染 2 名在任成员，无任何固定横向溢出的 min-w-[640px] 类，全 DOM 零原始 UUID
    const memberRows = host.querySelectorAll('[data-slot="member-row"]')
    expect(memberRows).toHaveLength(2)
    const dirPanel = host.querySelector('[data-slot="members-directory-panel"]')
    expect(dirPanel?.innerHTML ?? '').not.toContain('min-w-[')
    expect(dirPanel?.textContent ?? '').toContain('Lin Wei')
    expect(dirPanel?.textContent ?? '').toContain('owner@ningbo-tools.com')
    expect(dirPanel?.textContent ?? '').toContain('Grace Xu')
    expect(dirPanel?.textContent ?? '').toContain('grace@ningbo-tools.com')
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)

    // 待接受邀请单独分组渲染 1 条记录
    const pendingSection = host.querySelector('[data-slot="pending-invites-section"]')
    expect(pendingSection).not.toBeNull()
    expect(pendingSection?.querySelectorAll('[data-slot="pending-invite-item"]')).toHaveLength(1)
    expect(pendingSection?.textContent ?? '').toContain('editor-candidate@ningbo-tools.com')

    // 重发邀请：POST /api/members/invites/[id]/resend，返回 mailSent: false 时诚实提示邮件未发送并提供复制链接按钮
    const resendBtn = pendingSection?.querySelector<HTMLButtonElement>('button[data-action="resend-invite"]')
    expect(resendBtn).not.toBeNull()
    await act(async () => resendBtn?.click())
    await flushUi()

    expect(apiLog).toContain(`POST /api/members/invites/${encodeURIComponent(RAW_INVITE_1_UUID)}/resend`)
    const manualBanner = host.querySelector('[data-slot="invite-mail-not-sent"]')
    expect(manualBanner).not.toBeNull()
    const copyLinkBtn = manualBanner?.querySelector<HTMLButtonElement>('button[data-action="copy-invite-link"]')
    expect(copyLinkBtn).not.toBeNull()
    await act(async () => copyLinkBtn?.click())
    await flushUi()
    expect(copiedTexts[0]).toContain(`/invite/${SAFE_INVITE_TOKEN}`)

    // 撤回邀请：点击先弹原生 <dialog>，取消不发 DELETE；确认后发 DELETE /api/members/invites/[id] 并移除
    const revokeBtn = pendingSection?.querySelector<HTMLButtonElement>('button[data-action="revoke-invite"]')
    expect(revokeBtn).not.toBeNull()
    await act(async () => revokeBtn?.click())

    const confirmDlg = host.querySelector<HTMLDialogElement>('dialog[open]')
    expect(confirmDlg).not.toBeNull()
    expect(apiLog.filter((entry) => entry.startsWith('DELETE '))).toHaveLength(0)

    const cancelBtn = confirmDlg?.querySelector<HTMLButtonElement>('button[data-action="cancel"]')
    await act(async () => cancelBtn?.click())
    await flushUi()
    expect(apiLog.filter((entry) => entry.startsWith('DELETE '))).toHaveLength(0)
    expect(host.querySelectorAll('[data-slot="pending-invite-item"]')).toHaveLength(1)

    await act(async () => revokeBtn?.click())
    const confirmDlg2 = host.querySelector<HTMLDialogElement>('dialog[open]')
    const confirmBtn = confirmDlg2?.querySelector<HTMLButtonElement>('button[data-action="confirm"]')
    await act(async () => confirmBtn?.click())
    await flushUi()

    expect(apiLog).toContain(`DELETE /api/members/invites/${encodeURIComponent(RAW_INVITE_1_UUID)}`)
    expect(host.querySelectorAll('[data-slot="pending-invite-item"]')).toHaveLength(0)
    expect(host.querySelector('[data-slot="members-receipt"]')).not.toBeNull()
  })

  it('6. 只读角色（VIEWER）与 403 权限边界：隐藏全部邀请写操作按钮并展示清晰只读权限说明', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        if (url === '/api/members') {
          return jsonResponse({
            actorRole: 'VIEWER',
            seatLimit: 10,
            members: [
              {
                id: RAW_OWNER_UUID,
                name: 'Owner Zhang',
                email: 'owner@factory.com',
                role: 'OWNER',
                status: 'ACTIVE',
                lastLoginAt: '2026-12-16T06:00:00.000Z',
              },
            ],
            invites: [
              {
                id: RAW_INVITE_1_UUID,
                email: 'pending@factory.com',
                role: 'SALES',
                status: 'PENDING',
                createdAt: '2026-12-15T06:00:00.000Z',
                expiresAt: '2026-12-22T06:00:00.000Z',
              },
            ],
          })
        }
        if (url === '/api/members/invites') {
          return jsonResponse({ error: 'forbidden' }, 403)
        }
        return new Response(null, { status: 404 })
      }),
    )

    const { MembersWorkbench } = await loadMembersModule<{ MembersWorkbench: ComponentType<MembersWorkbenchProps> }>('members-workbench.tsx')
    await mountWithProviders('zh-CN', h(MembersWorkbench, { locale: 'zh-CN', autoFetch: true }))

    expect(host.querySelector('[data-slot="permission-boundary-banner"]')).not.toBeNull()
    expect(host.querySelector('button[data-action="open-invite-dialog"]')).toBeNull()
    expect(host.querySelector('button[data-action="resend-invite"]')).toBeNull()
    expect(host.querySelector('button[data-action="revoke-invite"]')).toBeNull()
    expect(host.querySelectorAll('[data-slot="member-row"]')).toHaveLength(1)
  })

  it('7. 免费席位上限（teamcap / A2-INVITE-SEAT-RETRY-DOT5）：满额时禁用新增邀请并说明原因，同时保留原待处理邀请不丢失', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        if (url === '/api/members') {
          return jsonResponse({
            actorRole: 'OWNER',
            seatLimit: 2,
            activeSeats: 2,
            members: [
              { id: RAW_OWNER_UUID, name: 'Owner Lin', email: 'owner@factory.com', role: 'OWNER', status: 'ACTIVE' },
              { id: RAW_SALES_UUID, name: 'Sales Wang', email: 'sales@factory.com', role: 'SALES', status: 'ACTIVE' },
            ],
            invites: [
              {
                id: RAW_INVITE_1_UUID,
                email: 'waiting-seat@factory.com',
                role: 'FINANCE',
                status: 'PENDING',
                createdAt: '2026-12-14T10:00:00.000Z',
                expiresAt: '2026-12-21T10:00:00.000Z',
              },
              {
                id: RAW_INVITE_2_UUID,
                email: 'backup-editor@factory.com',
                role: 'EDITOR',
                status: 'PENDING',
                createdAt: '2026-12-15T10:00:00.000Z',
                expiresAt: '2026-12-22T10:00:00.000Z',
              },
            ],
          })
        }
        return new Response(null, { status: 404 })
      }),
    )

    const { MembersWorkbench } = await loadMembersModule<{ MembersWorkbench: ComponentType<MembersWorkbenchProps> }>('members-workbench.tsx')
    await mountWithProviders('zh-CN', h(MembersWorkbench, { locale: 'zh-CN', autoFetch: true }))

    const seatCapBanner = host.querySelector('[data-slot="seat-cap-banner"]')
    expect(seatCapBanner).not.toBeNull()
    expect(seatCapBanner?.textContent ?? '').toContain('2')

    const openInviteBtn = host.querySelector<HTMLButtonElement>('button[data-action="open-invite-dialog"]')
    expect(openInviteBtn).not.toBeNull()
    expect(openInviteBtn?.disabled).toBe(true)

    // 原有 2 张待接受邀请完整保留不丢失
    const pendingItems = host.querySelectorAll('[data-slot="pending-invite-item"]')
    expect(pendingItems).toHaveLength(2)
    const pendingText = host.querySelector('[data-slot="pending-invites-section"]')?.textContent ?? ''
    expect(pendingText).toContain('waiting-seat@factory.com')
    expect(pendingText).toContain('backup-editor@factory.com')
  })

  it('8. 原生 <dialog> 角色邀请弹窗：零冗余 role/aria-modal、角色排除 OWNER、7 天有效期提示与 B-008 mailSent:false 诚实手动复制闭环', async () => {
    const postPayloads: Array<{ email: string; role: string }> = []
    const copiedLinks: string[] = []

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'GET' && url === '/api/members') {
          return jsonResponse({
            actorRole: 'ADMIN',
            seatLimit: 10,
            members: [{ id: RAW_OWNER_UUID, name: 'Admin Liu', email: 'admin@factory.com', role: 'ADMIN', status: 'ACTIVE' }],
            invites: [],
          })
        }
        if (method === 'POST' && url === '/api/members/invites') {
          const body = JSON.parse(String(init?.body ?? '{}')) as { email: string; role: string }
          postPayloads.push(body)
          return jsonResponse(
            {
              created: true,
              mailSent: false,
              token: SAFE_INVITE_TOKEN,
              invite: {
                id: RAW_INVITE_2_UUID,
                email: body.email,
                role: body.role,
                status: 'PENDING',
                createdAt: '2026-12-16T09:00:00.000Z',
                expiresAt: '2026-12-23T09:00:00.000Z',
              },
            },
            201,
          )
        }
        return new Response(null, { status: 404 })
      }),
    )

    const { MembersWorkbench } = await loadMembersModule<{ MembersWorkbench: ComponentType<MembersWorkbenchProps> }>('members-workbench.tsx')
    await mountWithProviders(
      'zh-CN',
      h(MembersWorkbench, {
        locale: 'zh-CN',
        autoFetch: true,
        copyText: async (text) => {
          copiedLinks.push(text)
        },
      }),
    )

    const openBtn = host.querySelector<HTMLButtonElement>('button[data-action="open-invite-dialog"]')
    expect(openBtn).not.toBeNull()
    expect(openBtn?.disabled).toBe(false)
    await act(async () => openBtn?.click())
    await flushUi()

    const dialog = host.querySelector<HTMLDialogElement>('dialog[open]')
    expect(dialog).not.toBeNull()
    expect(dialog?.getAttribute('aria-labelledby')).toBeTruthy()
    // 遵循 MWG dialog：原生 <dialog> 绝不叠加冗余 role="dialog" 或 aria-modal
    expect(dialog?.hasAttribute('role')).toBe(false)
    expect(dialog?.hasAttribute('aria-modal')).toBe(false)

    // 7 天有效期提示可见
    expect(dialog?.querySelector('[data-slot="invite-expiry-notice"]')?.textContent ?? '').toContain('7')

    // 角色选项仅含可授予角色，严禁出现 OWNER 选项，且不使用 <ul> 包裹 radio
    const roleRadios = Array.from(dialog?.querySelectorAll<HTMLInputElement>('input[type="radio"][name="role"]') ?? [])
    expect(roleRadios.length).toBe(5)
    expect(roleRadios.map((r) => r.value)).not.toContain('OWNER')
    expect(roleRadios[0]?.closest('ul')).toBeNull()

    // 先提交非法邮箱 -> 拦截请求并标记 aria-invalid="true"
    const emailInput = dialog?.querySelector<HTMLInputElement>('input[name="email"]')
    expect(emailInput).not.toBeNull()
    if (emailInput) {
      await act(async () => {
        setNativeInputValue(emailInput, 'not-an-email')
      })
    }
    const form = dialog?.querySelector<HTMLFormElement>('form')
    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(postPayloads).toHaveLength(0)
    expect(emailInput?.getAttribute('aria-invalid')).toBe('true')

    // 输入合法受邀邮箱并选择 FINANCE 角色提交
    const financeRadio = roleRadios.find((r) => r.value === 'FINANCE')
    expect(financeRadio).not.toBeNull()
    await act(async () => {
      if (emailInput) setNativeInputValue(emailInput, 'cfo@ningbo-export.com')
      financeRadio?.click()
    })
    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(postPayloads).toEqual([{ email: 'cfo@ningbo-export.com', role: 'FINANCE' }])

    // B-008 未接通 / mailSent: false：诚实显示“邮件未发送”横幅与手动复制链接按钮，绝不出现“邮件已送达”
    const notSentSlot = host.querySelector('[data-slot="invite-mail-not-sent"]')
    expect(notSentSlot).not.toBeNull()
    expect(notSentSlot?.textContent ?? '').toContain('邮件未发送')
    expect(host.querySelector('[data-slot="invite-mail-sent"]')).toBeNull()

    const copyBtn = notSentSlot?.querySelector<HTMLButtonElement>('button[data-action="copy-invite-link"]')
    expect(copyBtn).not.toBeNull()
    expect(copyBtn?.className).toContain('min-h-11')
    // live region role="status" 必须位于按钮外部（遵循 MWG copy-button）
    expect(copyBtn?.querySelector('[role="status"]')).toBeNull()
    const liveStatus = notSentSlot?.querySelector<HTMLElement>('[data-slot="copy-invite-feedback"][role="status"]')
    expect(liveStatus).not.toBeNull()

    await act(async () => copyBtn?.click())
    await flushUi()
    expect(copiedLinks).toHaveLength(1)
    expect(copiedLinks[0]).toContain(`/invite/${SAFE_INVITE_TOKEN}`)
    // 复制反馈期间严禁禁用复制按钮
    expect(copyBtn?.disabled).toBe(false)
    expect(liveStatus?.textContent?.trim()).not.toBe('')

    // 待接受邀请列表已同步新增该条记录且零 UUID 泄露
    expect(host.querySelectorAll('[data-slot="pending-invite-item"]')).toHaveLength(1)
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
  })

  it('9. /invite/[token] 覆盖完整五态（valid -> accept -> memberok、expired、email_mismatch、already_member、seat_full）与 404/503 安全容错', async () => {
    const { InviteAcceptWorkbench } = await loadInviteModule<{ InviteAcceptWorkbench: ComponentType<InviteAcceptWorkbenchProps> }>(
      'invite-accept-workbench.tsx',
    )

    // 态 1：valid -> 点击确认接受 -> POST /api/invites/[token]/accept -> 进入 memberok 回执
    let acceptCalled = 0
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'GET' && url === `/api/invites/${SAFE_INVITE_TOKEN}`) {
          return jsonResponse({
            status: 'valid',
            workspaceName: ' Zhejiang Precision Valve ',
            role: 'SALES',
            invitedEmail: 'joiner@valve.com',
            currentEmail: 'joiner@valve.com',
            expiresAt: '2026-12-23T10:00:00.000Z',
          })
        }
        if (method === 'POST' && url === `/api/invites/${SAFE_INVITE_TOKEN}/accept`) {
          acceptCalled += 1
          return jsonResponse({
            accepted: true,
            workspaceName: 'Zhejiang Precision Valve',
            role: 'SALES',
          })
        }
        return new Response(null, { status: 404 })
      }),
    )

    await mountWithProviders('zh-CN', h(InviteAcceptWorkbench, { locale: 'zh-CN', token: SAFE_INVITE_TOKEN, hasSession: true, autoFetch: true }))
    expect(host.querySelector('[data-invite-state="valid"]')).not.toBeNull()
    expect(host.textContent ?? '').toContain('Zhejiang Precision Valve')
    expect(host.textContent ?? '').toContain('joiner@valve.com')

    const acceptBtn = host.querySelector<HTMLButtonElement>('button[data-action="accept-invite"]')
    expect(acceptBtn).not.toBeNull()
    await act(async () => acceptBtn?.click())
    await flushUi()

    expect(acceptCalled).toBe(1)
    expect(host.querySelector('[data-invite-state="memberok"]')).not.toBeNull()
    expect(host.querySelector('a[href="/"][data-action="enter-workspace"]')).not.toBeNull()

    // 态 2：expired（inviteexpired 邀请已过期，提示联系管理员重发）
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockImplementation(async () => jsonResponse({ status: 'expired', workspaceName: 'Zhejiang Precision Valve', invitedEmail: 'joiner@valve.com' }, 410)),
    )
    await mountWithProviders('zh-CN', h(InviteAcceptWorkbench, { locale: 'zh-CN', token: SAFE_INVITE_TOKEN, hasSession: true, autoFetch: true }))
    expect(host.querySelector('[data-invite-state="expired"]')).not.toBeNull()
    expect(host.querySelector('button[data-action="accept-invite"]')).toBeNull()

    // 态 3：email_mismatch（当前登录邮箱与受邀邮箱不符，提供切换账号登录链接）
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () =>
        jsonResponse({
          status: 'email_mismatch',
          workspaceName: 'Zhejiang Precision Valve',
          role: 'EDITOR',
          invitedEmail: 'invited-editor@valve.com',
          currentEmail: 'personal-account@valve.com',
        }),
      ),
    )
    await mountWithProviders('zh-CN', h(InviteAcceptWorkbench, { locale: 'zh-CN', token: SAFE_INVITE_TOKEN, hasSession: true, autoFetch: true }))
    expect(host.querySelector('[data-invite-state="email_mismatch"]')).not.toBeNull()
    expect(host.textContent ?? '').toContain('invited-editor@valve.com')
    expect(host.textContent ?? '').toContain('personal-account@valve.com')
    expect(host.querySelector('button[data-action="accept-invite"]')).toBeNull()
    expect(host.querySelector<HTMLAnchorElement>('a[data-action="switch-account"]')?.getAttribute('href')).toContain('/login?next=')

    // 态 4：already_member（已是该工作区成员，引导回工作台）
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () =>
        jsonResponse({
          status: 'already_member',
          workspaceName: 'Zhejiang Precision Valve',
          role: 'ADMIN',
          invitedEmail: 'admin@valve.com',
        }),
      ),
    )
    await mountWithProviders('zh-CN', h(InviteAcceptWorkbench, { locale: 'zh-CN', token: SAFE_INVITE_TOKEN, hasSession: true, autoFetch: true }))
    expect(host.querySelector('[data-invite-state="already_member"]')).not.toBeNull()
    expect(host.querySelector('a[href="/"][data-action="enter-workspace"]')).not.toBeNull()

    // 态 5：seat_full（teamcap 工作区席位已满暂无法加入，说明有效期内原邀请保留并支持重试检查）
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () =>
        jsonResponse(
          {
            status: 'seat_full',
            workspaceName: 'Zhejiang Precision Valve',
            role: 'SALES',
            invitedEmail: 'sales2@valve.com',
            expiresAt: '2026-12-23T10:00:00.000Z',
          },
          412,
        ),
      ),
    )
    await mountWithProviders('zh-CN', h(InviteAcceptWorkbench, { locale: 'zh-CN', token: SAFE_INVITE_TOKEN, hasSession: true, autoFetch: true }))
    expect(host.querySelector('[data-invite-state="seat_full"]')).not.toBeNull()
    expect(host.querySelector('button[data-action="accept-invite"]')).toBeNull()
    expect(host.querySelector('button[data-action="retry-invite-check"]')).not.toBeNull()

    // 容错 A：404 后端未接通诚实降级（绝不伪造 memberok）
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 404 })),
    )
    await mountWithProviders('zh-CN', h(InviteAcceptWorkbench, { locale: 'zh-CN', token: SAFE_INVITE_TOKEN, hasSession: true, autoFetch: true }))
    expect(host.querySelector('[data-invite-state="backend_pending"]')).not.toBeNull()
    expect(host.querySelector('[data-invite-state="memberok"]')).toBeNull()

    // 容错 B：page.tsx 服务端路由入口 + 503 网络错误一键重试恢复至 valid
    let inspectAttempts = 0
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () => {
        inspectAttempts += 1
        if (inspectAttempts === 1) {
          return jsonResponse({ error: 'gateway unavailable' }, 503)
        }
        return jsonResponse({
          status: 'valid',
          workspaceName: 'Recovered Workspace',
          role: 'FINANCE',
          invitedEmail: 'finance@valve.com',
          currentEmail: 'finance@valve.com',
          expiresAt: '2026-12-23T10:00:00.000Z',
        })
      }),
    )

    const invitePageMod = await loadInviteModule<InvitePageModule>('page.tsx')
    const pageNode = await invitePageMod.default({ params: Promise.resolve({ token: SAFE_INVITE_TOKEN }) })
    await mountWithProviders('zh-CN', pageNode)

    expect(host.querySelector('[data-invite-state="load_error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-action="retry-invite-check"]')
    expect(retryBtn).not.toBeNull()
    await act(async () => retryBtn?.click())
    await flushUi()
    expect(inspectAttempts).toBe(2)
    expect(host.querySelector('[data-invite-state="valid"]')).not.toBeNull()
    expect(host.textContent ?? '').toContain('Recovered Workspace')
  })

  it('10. 英文（en）零中文残留与双工作台全部可交互控件 min-h-11（>=44px）核验', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        if (url === '/api/members') {
          return jsonResponse({
            actorRole: 'OWNER',
            seatLimit: 10,
            members: [
              {
                id: RAW_OWNER_UUID,
                name: 'Alex Morgan',
                email: 'alex@global-machinery.com',
                role: 'OWNER',
                status: 'ACTIVE',
                lastLoginAt: '2026-12-16T08:00:00.000Z',
              },
            ],
            invites: [
              {
                id: RAW_INVITE_1_UUID,
                email: 'sam@global-machinery.com',
                role: 'SALES',
                status: 'PENDING',
                createdAt: '2026-12-15T08:00:00.000Z',
                expiresAt: '2026-12-22T08:00:00.000Z',
              },
            ],
          })
        }
        if (url === `/api/invites/${SAFE_INVITE_TOKEN}`) {
          return jsonResponse({
            status: 'valid',
            workspaceName: 'Global Machinery Co.',
            role: 'SALES',
            invitedEmail: 'sam@global-machinery.com',
            currentEmail: 'sam@global-machinery.com',
            expiresAt: '2026-12-22T08:00:00.000Z',
          })
        }
        return new Response(null, { status: 404 })
      }),
    )

    const { MembersWorkbench } = await loadMembersModule<{ MembersWorkbench: ComponentType<MembersWorkbenchProps> }>('members-workbench.tsx')
    await mountWithProviders('en', h(MembersWorkbench, { locale: 'en', autoFetch: true }))

    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    const membersWb = host.querySelector<HTMLElement>('[data-workbench="members-invite"]')
    expect(membersWb).not.toBeNull()
    for (const btn of Array.from(membersWb?.querySelectorAll<HTMLButtonElement>('button') ?? [])) {
      expect(btn.className, `MembersWorkbench 按钮缺少 min-h-11：${btn.textContent}`).toContain('min-h-11')
    }
    for (const link of Array.from(membersWb?.querySelectorAll<HTMLAnchorElement>('a[href]') ?? [])) {
      expect(link.className, `MembersWorkbench 链接缺少 min-h-11：${link.textContent}`).toContain('min-h-11')
    }

    const { InviteAcceptWorkbench } = await loadInviteModule<{ InviteAcceptWorkbench: ComponentType<InviteAcceptWorkbenchProps> }>(
      'invite-accept-workbench.tsx',
    )
    await mountWithProviders('en', h(InviteAcceptWorkbench, { locale: 'en', token: SAFE_INVITE_TOKEN, hasSession: true, autoFetch: true }))

    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    const inviteWb = host.querySelector<HTMLElement>('[data-workbench="invite-accept"]')
    expect(inviteWb).not.toBeNull()
    for (const btn of Array.from(inviteWb?.querySelectorAll<HTMLButtonElement>('button') ?? [])) {
      expect(btn.className, `InviteAcceptWorkbench 按钮缺少 min-h-11：${btn.textContent}`).toContain('min-h-11')
    }
    for (const link of Array.from(inviteWb?.querySelectorAll<HTMLAnchorElement>('a[href]') ?? [])) {
      expect(link.className, `InviteAcceptWorkbench 链接缺少 min-h-11：${link.textContent}`).toContain('min-h-11')
    }
  })
})
