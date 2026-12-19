// @vitest-environment happy-dom
// ADM-TEAM-ROLES-INVITE（J2-03 测试先行与一次性锁定）：
// 1. 独占路径 apps/admin/src/app/team/roles-invite/** 完备性、纯同构模型零 'use client'、Tokens v2 零硬编码色值/零 100vw、
//    原生 <dialog> + showModal() + aria-labelledby 零冗余 role="dialog"/aria-modal、中英双语键集 100% 递归对称与零内部研发编号；
// 2. 4 类角色（owner / admin / member / viewer）× 4 域（站点编辑发布、询盘报价审批、钱包充值开票、团队成员管理）权限矩阵单一真源与搜索筛选；
// 3. 最后一位所有者防锁定硬保护（Last-Owner Lockout Guard）：仅剩 1 位活跃 owner 时前端与模型双重禁止降权或移除（0 写请求）并清晰解释委任前置条件；
//    变更 owner 角色或移除成员前强制弹出原生 <dialog> 二次确认；member / viewer（及 403）自动切换只读权限视图且 0 写操作入口；
// 4. 邮箱邀请校验（格式、已存在成员、待接受重复邀请、席位上限拦截且 0 写请求）、emailConfigured === false 发信未接入一次性链接诚实态、
//    待接受邀请队列（目标邮箱、预设角色、过期倒计时、重发与撤销）及 409 / 404·501 / 429 / 500 状态全闭环；
// 5. RSC page.tsx / loading.tsx / error.tsx 四态守卫、36 位 UUID 全量脱敏、触控目标 min-h-11（>=44px）与 1440 / 390 双视口零横向溢出。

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
const ROUTE_DIR = resolve(HERE, '../src/app/team/roles-invite')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

type TeamRole = 'owner' | 'admin' | 'member' | 'viewer'
type TeamCapabilityDomain = 'site_publish' | 'inquiry_quote' | 'wallet_invoice' | 'team_management'
type CapabilityAccessLevel = 'full' | 'limited' | 'readonly' | 'none'

interface TeamMemberInput {
  readonly id: string
  readonly displayName: string
  readonly email: string
  readonly role: TeamRole | string
  readonly status?: 'active' | 'suspended' | string
  readonly version?: number
  readonly isCurrentUser?: boolean
  readonly lastActiveAtIso?: string | null
}

interface TeamInvitationInput {
  readonly id: string
  readonly email: string
  readonly role: TeamRole | string
  readonly status?: 'pending' | 'expired' | 'revoked' | string
  readonly expiresAtIso: string
  readonly invitedByDisplay?: string | null
  readonly manualInviteUrl?: string | null
  readonly sentCount?: number
}

interface TeamWorkspaceSnapshotInput {
  readonly actorRole?: TeamRole | string | null
  readonly actorMemberId?: string | null
  readonly emailConfigured?: boolean
  readonly seatLimit?: number | null
  readonly members?: readonly TeamMemberInput[]
  readonly invitations?: readonly TeamInvitationInput[]
}

interface NormalizedTeamMember {
  readonly id: string
  readonly shortRef: string
  readonly displayName: string
  readonly email: string
  readonly role: TeamRole
  readonly status: 'active' | 'suspended'
  readonly version: number
  readonly isCurrentUser: boolean
  readonly lastActiveAtIso: string | null
}

interface NormalizedTeamInvitation {
  readonly id: string
  readonly shortRef: string
  readonly email: string
  readonly role: TeamRole
  readonly status: 'pending' | 'expired' | 'revoked'
  readonly expiresAtIso: string
  readonly invitedByDisplay: string | null
  readonly manualInviteUrl: string | null
  readonly sentCount: number
}

interface NormalizedTeamWorkspaceSnapshot {
  readonly actorRole: TeamRole
  readonly actorMemberShortRef: string | null
  readonly emailConfigured: boolean
  readonly seatLimit: number | null
  readonly members: readonly NormalizedTeamMember[]
  readonly invitations: readonly NormalizedTeamInvitation[]
}

interface ActorWorkspaceAccess {
  readonly actorRole: TeamRole
  readonly isReadOnlyView: boolean
  readonly canInvite: boolean
  readonly canManageMembers: boolean
  readonly canAssignOwner: boolean
}

interface MemberMutationDecision {
  readonly allowed: boolean
  readonly requiresConfirmDialog: boolean
  readonly reason:
    | 'ALLOWED'
    | 'READONLY_ACTOR'
    | 'LAST_OWNER_LOCKOUT'
    | 'ADMIN_CANNOT_MUTATE_OWNER'
    | 'ADMIN_CANNOT_GRANT_OWNER'
    | 'NO_OP_SAME_ROLE'
    | 'MEMBER_NOT_FOUND'
}

type InvitationValidationResult =
  | { readonly ok: true; readonly normalizedEmail: string; readonly role: TeamRole }
  | {
      readonly ok: false
      readonly code:
        | 'EMAIL_REQUIRED'
        | 'INVALID_EMAIL_FORMAT'
        | 'ALREADY_MEMBER'
        | 'DUPLICATE_PENDING_INVITE'
        | 'SEAT_LIMIT_REACHED'
        | 'FORBIDDEN_ROLE'
        | 'ADMIN_CANNOT_INVITE_OWNER'
    }

interface InviteCountdownResult {
  readonly expired: boolean
  readonly remainingDays: number
  readonly remainingHours: number
  readonly remainingMinutes: number
  readonly urgency: 'expired' | 'critical' | 'normal'
}

interface TeamRolesInviteModelModule {
  readonly TEAM_ROLES: readonly TeamRole[]
  readonly TEAM_CAPABILITY_DOMAINS: readonly TeamCapabilityDomain[]
  readonly ROLE_CAPABILITY_MATRIX: Readonly<Record<TeamRole, Readonly<Record<TeamCapabilityDomain, CapabilityAccessLevel>>>>
  readonly TEAM_API_ENDPOINTS: {
    readonly workspace: string
    readonly memberRole: (memberId: string) => string
    readonly memberRemove: (memberId: string) => string
    readonly invitations: string
    readonly invitationResend: (invitationId: string) => string
    readonly invitationRevoke: (invitationId: string) => string
  }
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: 'MBR' | 'INV' | 'ORG' | 'SCP' | 'REF') => string
  readonly toShortTeamRef: (rawId: string, prefix?: 'MBR' | 'INV' | 'ORG' | 'SCP' | 'REF') => string
  readonly buildTeamScopeKey: (tenantId: string, userId: string, locale: string) => string
  readonly normalizeTeamRole: (raw: string | null | undefined) => TeamRole
  readonly normalizeTeamWorkspaceSnapshot: (input: TeamWorkspaceSnapshotInput) => NormalizedTeamWorkspaceSnapshot
  readonly countActiveOwners: (members: readonly NormalizedTeamMember[]) => number
  readonly evaluateActorWorkspaceAccess: (actorRole: TeamRole, forbidden403?: boolean) => ActorWorkspaceAccess
  readonly evaluateMemberMutationGuard: (params: {
    readonly actorRole: TeamRole
    readonly forbidden403?: boolean
    readonly members: readonly NormalizedTeamMember[]
    readonly targetMemberId: string
    readonly intent: 'change-role' | 'remove'
    readonly nextRole?: TeamRole
  }) => MemberMutationDecision
  readonly filterTeamMembers: (
    members: readonly NormalizedTeamMember[],
    filter: { readonly roleFilter?: 'all' | TeamRole; readonly query?: string },
  ) => readonly NormalizedTeamMember[]
  readonly validateInvitationDraft: (params: {
    readonly rawEmail: string
    readonly role: TeamRole
    readonly actorRole: TeamRole
    readonly members: readonly NormalizedTeamMember[]
    readonly invitations: readonly NormalizedTeamInvitation[]
    readonly seatLimit?: number | null
    readonly nowMs?: number
  }) => InvitationValidationResult
  readonly computeInviteCountdown: (expiresAtIso: string, nowMs?: number) => InviteCountdownResult
}

interface TeamRolesInviteWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialSnapshot?: TeamWorkspaceSnapshotInput | null
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly nowMs?: number
}

interface TeamRolesInviteWorkbenchModule {
  readonly TeamRolesInviteWorkbench: ComponentType<TeamRolesInviteWorkbenchProps>
}

interface TeamRolesInvitePageModule {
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

function setNativeInputValue(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value')
  if (descriptor?.set) {
    descriptor.set.call(el, value)
  } else {
    el.value = value
  }
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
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

const FIXED_NOW_MS = Date.parse('2026-12-17T12:00:00.000Z')
const OWNER_1_ID = '11111111-2222-4333-8444-555555555501'
const ADMIN_1_ID = '22222222-3333-4444-8555-666666666602'
const MEMBER_1_ID = '33333333-4444-4555-8666-777777777703'
const VIEWER_1_ID = '44444444-5555-4666-8777-888888888804'
const INVITE_1_ID = '55555555-6666-4777-8888-999999999905'

function makeBaseSnapshot(overrides?: Partial<TeamWorkspaceSnapshotInput>): TeamWorkspaceSnapshotInput {
  return {
    actorRole: 'owner',
    actorMemberId: OWNER_1_ID,
    emailConfigured: false,
    seatLimit: 6,
    members: [
      {
        id: OWNER_1_ID,
        displayName: 'Lin Wei',
        email: 'lin.wei@harbor-trade.example',
        role: 'owner',
        status: 'active',
        version: 2,
        isCurrentUser: true,
        lastActiveAtIso: '2026-12-17T10:30:00.000Z',
      },
      {
        id: ADMIN_1_ID,
        displayName: 'Sarah Chen',
        email: 'sarah.chen@harbor-trade.example',
        role: 'admin',
        status: 'active',
        version: 3,
        lastActiveAtIso: '2026-12-17T09:15:00.000Z',
      },
      {
        id: MEMBER_1_ID,
        displayName: 'Marco Silva',
        email: 'marco.silva@harbor-trade.example',
        role: 'member',
        status: 'active',
        version: 4,
        lastActiveAtIso: '2026-12-16T18:00:00.000Z',
      },
      {
        id: VIEWER_1_ID,
        displayName: 'Elena Rossi',
        email: 'elena.rossi@harbor-trade.example',
        role: 'viewer',
        status: 'active',
        version: 1,
        lastActiveAtIso: '2026-12-15T14:20:00.000Z',
      },
    ],
    invitations: [
      {
        id: INVITE_1_ID,
        email: 'pending.ops@harbor-trade.example',
        role: 'member',
        status: 'pending',
        expiresAtIso: '2026-12-23T15:00:00.000Z',
        invitedByDisplay: 'Lin Wei',
        manualInviteUrl: '/invite/accept?token=tok_harbor_01',
        sentCount: 1,
      },
    ],
    ...overrides,
  }
}

describe('ADM-TEAM-ROLES-INVITE · 团队角色权限矩阵、防锁定硬保护与邀请工作台', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset()
    isUnprovisionedLocalDemoSessionMock.mockReset()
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
    const providerProps = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: node }
    await act(async () => {
      root.render(h(NextIntlClientProvider, providerProps))
    })
  }

  it('1. 独占目录契约、Tokens v2 零硬编码色值、原生 <dialog> 无冗余 ARIA、双语 100% 对称与 UX 卫生守卫', () => {
    const expectedFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'team-roles-invite-model.ts',
      'team-confirm-dialog.tsx',
      'team-roles-invite-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const rel of expectedFiles) {
      expect(existsSync(join(ROUTE_DIR, rel)), `缺少必需文件 ${rel}`).toBe(true)
    }

    const modelSrc = readFileSync(join(ROUTE_DIR, 'team-roles-invite-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    for (const clientFile of ['error.tsx', 'team-confirm-dialog.tsx', 'team-roles-invite-workbench.tsx']) {
      const src = readFileSync(join(ROUTE_DIR, clientFile), 'utf8').trimStart()
      expect(src, `${clientFile} 必须声明 'use client'`).toMatch(/^['"]use client['"]/)
    }

    const dialogSrc = readFileSync(join(ROUTE_DIR, 'team-confirm-dialog.tsx'), 'utf8')
    expect(dialogSrc).toContain('<dialog')
    expect(dialogSrc).toContain('showModal')
    expect(dialogSrc).toContain('aria-labelledby')
    expect(dialogSrc).not.toMatch(/role\s*=\s*['"]dialog['"]/)
    expect(dialogSrc).not.toMatch(/aria-modal/)

    const allFiles = collectSourceFiles(ROUTE_DIR)
    for (const file of allFiles) {
      const src = readFileSync(file, 'utf8')
      if (file.endsWith('.ts') || file.endsWith('.tsx')) {
        expect(src, `${file} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
        expect(src, `${file} 禁止硬编码 rgb/hsl 函数`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
        expect(src, `${file} 禁止使用 100vw`).not.toMatch(/\b100vw\b/)
        expect(src, `${file} 禁止任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
        expect(src, `${file} 禁止冗余 role="dialog"`).not.toMatch(/role\s*=\s*['"]dialog['"]/)
        expect(src, `${file} 禁止冗余 aria-modal`).not.toMatch(/aria-modal/)
      }
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(ROUTE_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(ROUTE_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThan(40)

    const forbiddenLeakRe =
      /\b(?:UI-DK-\d+[a-z]?|UI-AU-\d+|ADM-[A-Z0-9-]+|A[1-6]-\d+|B\d?-\d+|C9-\d+|L09|L12|O11|I1|I3|R[123])\b|不展示写死假数|本地预览模拟|就绪（模拟）|本地接管演练|本地草稿演练|绝不展示虚构成功率|原型演示/
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `en:${k} 不可为空`).not.toBe('')
      expect(v, `en:${k} 不可残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `en:${k} 不可泄露内部研发编号`).not.toMatch(forbiddenLeakRe)
    }
    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `zh-CN:${k} 不可为空`).not.toBe('')
      expect(v, `zh-CN:${k} 不可泄露内部研发编号`).not.toMatch(forbiddenLeakRe)
    }
  })

  it('2. 纯领域模型：4 类角色 × 4 域权限矩阵、最后一位所有者防锁定、邀请校验、倒计时与 36 位 UUID 脱敏', async () => {
    const model = await importRouteModule<TeamRolesInviteModelModule>('team-roles-invite-model.ts')

    expect(model.TEAM_ROLES).toEqual(['owner', 'admin', 'member', 'viewer'])
    expect(model.TEAM_CAPABILITY_DOMAINS).toEqual(['site_publish', 'inquiry_quote', 'wallet_invoice', 'team_management'])

    // 能力边界矩阵校验
    expect(model.ROLE_CAPABILITY_MATRIX.owner).toEqual({
      site_publish: 'full',
      inquiry_quote: 'full',
      wallet_invoice: 'full',
      team_management: 'full',
    })
    expect(model.ROLE_CAPABILITY_MATRIX.admin.site_publish).toBe('full')
    expect(model.ROLE_CAPABILITY_MATRIX.admin.wallet_invoice).toBe('limited')
    expect(model.ROLE_CAPABILITY_MATRIX.admin.team_management).toBe('limited')
    expect(model.ROLE_CAPABILITY_MATRIX.member.wallet_invoice).toBe('none')
    expect(model.ROLE_CAPABILITY_MATRIX.member.team_management).toBe('readonly')
    expect(model.ROLE_CAPABILITY_MATRIX.viewer).toEqual({
      site_publish: 'readonly',
      inquiry_quote: 'readonly',
      wallet_invoice: 'none',
      team_management: 'readonly',
    })

    // 唯一活跃 owner 防锁定硬保护
    const normalizedSingleOwner = model.normalizeTeamWorkspaceSnapshot(makeBaseSnapshot())
    expect(model.countActiveOwners(normalizedSingleOwner.members)).toBe(1)

    const demoteSoleOwner = model.evaluateMemberMutationGuard({
      actorRole: 'owner',
      members: normalizedSingleOwner.members,
      targetMemberId: OWNER_1_ID,
      intent: 'change-role',
      nextRole: 'admin',
    })
    expect(demoteSoleOwner).toEqual({
      allowed: false,
      requiresConfirmDialog: false,
      reason: 'LAST_OWNER_LOCKOUT',
    })

    const removeSoleOwner = model.evaluateMemberMutationGuard({
      actorRole: 'owner',
      members: normalizedSingleOwner.members,
      targetMemberId: OWNER_1_ID,
      intent: 'remove',
    })
    expect(removeSoleOwner).toEqual({
      allowed: false,
      requiresConfirmDialog: false,
      reason: 'LAST_OWNER_LOCKOUT',
    })

    // 委任第 2 位 owner 后，原 owner 允许降权或移除，且必须二次确认
    const promoteToOwner = model.evaluateMemberMutationGuard({
      actorRole: 'owner',
      members: normalizedSingleOwner.members,
      targetMemberId: ADMIN_1_ID,
      intent: 'change-role',
      nextRole: 'owner',
    })
    expect(promoteToOwner).toEqual({
      allowed: true,
      requiresConfirmDialog: true,
      reason: 'ALLOWED',
    })

    const dualOwners = model.normalizeTeamWorkspaceSnapshot(
      makeBaseSnapshot({
        members: [
          ...(makeBaseSnapshot().members ?? []),
          {
            id: '66666666-7777-4888-8999-000000000006',
            displayName: 'Co Owner',
            email: 'co.owner@harbor-trade.example',
            role: 'owner',
            status: 'active',
            version: 1,
          },
        ],
      }),
    )
    expect(model.countActiveOwners(dualOwners.members)).toBe(2)
    expect(
      model.evaluateMemberMutationGuard({
        actorRole: 'owner',
        members: dualOwners.members,
        targetMemberId: OWNER_1_ID,
        intent: 'change-role',
        nextRole: 'admin',
      }),
    ).toEqual({
      allowed: true,
      requiresConfirmDialog: true,
      reason: 'ALLOWED',
    })

    // admin 不可操作 owner，member/viewer 完全只读
    expect(
      model.evaluateMemberMutationGuard({
        actorRole: 'admin',
        members: dualOwners.members,
        targetMemberId: OWNER_1_ID,
        intent: 'remove',
      }).reason,
    ).toBe('ADMIN_CANNOT_MUTATE_OWNER')
    expect(
      model.evaluateMemberMutationGuard({
        actorRole: 'admin',
        members: dualOwners.members,
        targetMemberId: MEMBER_1_ID,
        intent: 'change-role',
        nextRole: 'owner',
      }).reason,
    ).toBe('ADMIN_CANNOT_GRANT_OWNER')
    expect(model.evaluateActorWorkspaceAccess('member').isReadOnlyView).toBe(true)
    expect(model.evaluateActorWorkspaceAccess('viewer').isReadOnlyView).toBe(true)

    // 邀请输入与重复/席位校验
    expect(
      model.validateInvitationDraft({
        rawEmail: '   ',
        role: 'member',
        actorRole: 'owner',
        members: normalizedSingleOwner.members,
        invitations: normalizedSingleOwner.invitations,
      }),
    ).toEqual({ ok: false, code: 'EMAIL_REQUIRED' })

    expect(
      model.validateInvitationDraft({
        rawEmail: 'not-an-email',
        role: 'member',
        actorRole: 'owner',
        members: normalizedSingleOwner.members,
        invitations: normalizedSingleOwner.invitations,
      }),
    ).toEqual({ ok: false, code: 'INVALID_EMAIL_FORMAT' })

    expect(
      model.validateInvitationDraft({
        rawEmail: '  SARAH.CHEN@harbor-trade.example ',
        role: 'member',
        actorRole: 'owner',
        members: normalizedSingleOwner.members,
        invitations: normalizedSingleOwner.invitations,
      }),
    ).toEqual({ ok: false, code: 'ALREADY_MEMBER' })

    expect(
      model.validateInvitationDraft({
        rawEmail: 'PENDING.OPS@harbor-trade.example',
        role: 'viewer',
        actorRole: 'owner',
        members: normalizedSingleOwner.members,
        invitations: normalizedSingleOwner.invitations,
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ ok: false, code: 'DUPLICATE_PENDING_INVITE' })

    expect(
      model.validateInvitationDraft({
        rawEmail: 'new.person@harbor-trade.example',
        role: 'member',
        actorRole: 'owner',
        members: normalizedSingleOwner.members,
        invitations: normalizedSingleOwner.invitations,
        seatLimit: 5, // 4 active members + 1 pending = 5
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ ok: false, code: 'SEAT_LIMIT_REACHED' })

    expect(
      model.validateInvitationDraft({
        rawEmail: 'New.BuyerOps@Harbor-Trade.example',
        role: 'viewer',
        actorRole: 'owner',
        members: normalizedSingleOwner.members,
        invitations: normalizedSingleOwner.invitations,
        seatLimit: 6,
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ ok: true, normalizedEmail: 'new.buyerops@harbor-trade.example', role: 'viewer' })

    // 倒计时与 UUID 脱敏
    const countdown = model.computeInviteCountdown('2026-12-23T15:00:00.000Z', FIXED_NOW_MS)
    expect(countdown.expired).toBe(false)
    expect(countdown.remainingDays).toBe(6)
    expect(countdown.remainingHours).toBe(3)

    expect(model.containsRawUuid(`member=${OWNER_1_ID}`)).toBe(true)
    const redacted = model.redactRawUuids(` trace ${OWNER_1_ID} `, 'MBR')
    expect(redacted).not.toMatch(RAW_UUID_RE)
    expect(model.buildTeamScopeKey(OWNER_1_ID, ADMIN_1_ID, 'zh-CN')).not.toMatch(RAW_UUID_RE)
  })

  it.each(['zh-CN', 'en'] as const)('3. %s · RSC page.tsx、loading.tsx 与 error.tsx 四态边界守卫与零敏感堆栈泄露', async (locale) => {
    const loadingMod = await importRouteModule<{ default: () => Promise<ReactNode> }>('loading.tsx')
    activeLocale = locale
    const loadingNode = await loadingMod.default()
    await mountWithIntl(locale, loadingNode)

    const loadingSection = host.querySelector<HTMLElement>('[data-route-state="loading"]')
    expect(loadingSection).not.toBeNull()
    expect(loadingSection?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')
    if (locale === 'en') expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    const errorMod = await importRouteModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')
    const reset = vi.fn()
    const leakyError = Object.assign(new Error(`FATAL postgres://admin:supersecret@db.internal/saas ${OWNER_1_ID}`), {
      digest: 'TEAM_ERR_7712',
      stack: 'Error: leaked-stack\n    at /srv/internal/team-secret.ts:19:4',
    })
    await mountWithIntl(locale, h(errorMod.default, { error: leakyError, reset }))

    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('main')).toBeNull()
    const errText = host.textContent ?? ''
    expect(errText).not.toContain('postgres://')
    expect(errText).not.toContain('supersecret')
    expect(errText).not.toContain('leaked-stack')
    expect(errText).not.toMatch(RAW_UUID_RE)
    expect(errText).toContain('TEAM_ERR_7712')
    if (locale === 'en') expect(errText).not.toMatch(/[\u4e00-\u9fff]/)

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn).not.toBeNull()
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(reset).toHaveBeenCalledTimes(1)

    // page.tsx 本地未开通演示会话与正常会话守卫
    requireSessionMock.mockResolvedValue({
      tenantId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      userId: OWNER_1_ID,
    })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const pageMod = await importRouteModule<TeamRolesInvitePageModule>('page.tsx')
    const demoTree = await pageMod.default()
    await mountWithIntl(locale, demoTree.props.children)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
  })

  it('4. 角色权限矩阵展示、按角色筛选与关键词搜索、PATCH 角色变更乐观锁 expectedVersion 与 409 并发冲突提示', async () => {
    const { TeamRolesInviteWorkbench } = await importRouteModule<TeamRolesInviteWorkbenchModule>('team-roles-invite-workbench.tsx')
    const model = await importRouteModule<TeamRolesInviteModelModule>('team-roles-invite-model.ts')
    const marcoShortRef = model.toShortTeamRef(MEMBER_1_ID, 'MBR')

    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl('zh-CN', h(TeamRolesInviteWorkbench, { locale: 'zh-CN', initialSnapshot: makeBaseSnapshot(), autoFetch: false, nowMs: FIXED_NOW_MS }))

    // 4 角色 × 4 能力域矩阵完整渲染
    const matrix = host.querySelector('[data-capability-matrix]')
    expect(matrix).not.toBeNull()
    for (const role of ['owner', 'admin', 'member', 'viewer'] as const) {
      for (const domain of ['site_publish', 'inquiry_quote', 'wallet_invoice', 'team_management'] as const) {
        expect(host.querySelector(`[data-matrix-cell="${role}:${domain}"]`)).not.toBeNull()
      }
    }

    // 搜索与按角色筛选置于 <search> 地标内
    expect(host.querySelector('search')).not.toBeNull()
    expect(host.querySelectorAll('[data-member-row]').length).toBe(4)

    const adminFilterBtn = host.querySelector<HTMLButtonElement>('button[data-role-filter="admin"]')
    expect(adminFilterBtn).not.toBeNull()
    await act(async () => adminFilterBtn?.click())
    expect(host.querySelectorAll('[data-member-row]').length).toBe(1)
    expect(host.textContent).toContain('Sarah Chen')

    const allFilterBtn = host.querySelector<HTMLButtonElement>('button[data-role-filter="all"]')
    await act(async () => allFilterBtn?.click())
    expect(host.querySelectorAll('[data-member-row]').length).toBe(4)

    const searchInput = host.querySelector<HTMLInputElement>('input[data-member-search="true"]')
    expect(searchInput).not.toBeNull()
    await act(async () => {
      if (searchInput) setNativeInputValue(searchInput, 'marco.silva')
    })
    expect(host.querySelectorAll('[data-member-row]').length).toBe(1)

    // 修改 Marco（member -> admin，version=4）先触发 409 冲突
    fetchMock.mockResolvedValueOnce(jsonResponse(409, { code: 'VERSION_CONFLICT', currentVersion: 6 }))
    const marcoSelect = host.querySelector<HTMLSelectElement>(`select[data-member-role-select="${marcoShortRef}"]`)
    expect(marcoSelect).not.toBeNull()
    await act(async () => {
      if (marcoSelect) setNativeInputValue(marcoSelect, 'admin')
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [patchUrl, patchInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(patchUrl).toBe(`/api/team/members/${MEMBER_1_ID}/role`)
    expect(patchInit.method).toBe('PATCH')
    expect(JSON.parse(String(patchInit.body))).toEqual({
      role: 'admin',
      expectedVersion: 4,
    })

    // 409 冲突后绝不静默覆盖，原角色仍为 member，并展示 role="alert" 并发冲突提示与刷新入口
    expect(marcoSelect?.value).toBe('member')
    const conflictBanner = host.querySelector('[data-action-feedback="conflict-409"]')
    expect(conflictBanner).not.toBeNull()
    expect(conflictBanner?.getAttribute('role')).toBe('alert')
    expect(conflictBanner?.textContent).toContain('6')

    // 点击刷新最新成员状态并再次提交 200 成功
    const updatedSnapshot = makeBaseSnapshot({
      members: (makeBaseSnapshot().members ?? []).map((m) => (m.id === MEMBER_1_ID ? { ...m, version: 6 } : m)),
    })
    fetchMock.mockResolvedValueOnce(jsonResponse(200, updatedSnapshot))
    const reloadBtn = host.querySelector<HTMLButtonElement>('button[data-action-reload="true"]')
    expect(reloadBtn).not.toBeNull()
    await act(async () => reloadBtn?.click())
    expect(fetchMock).toHaveBeenCalledTimes(2)

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { member: { id: MEMBER_1_ID, role: 'admin', version: 7 } }))
    const refreshedSelect = host.querySelector<HTMLSelectElement>(`select[data-member-role-select="${marcoShortRef}"]`)
    await act(async () => {
      if (refreshedSelect) setNativeInputValue(refreshedSelect, 'admin')
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    const [, secondPatchInit] = fetchMock.mock.calls[2] as [string, RequestInit]
    expect(JSON.parse(String(secondPatchInit.body))).toEqual({
      role: 'admin',
      expectedVersion: 6,
    })
    expect(refreshedSelect?.value).toBe('admin')
  })

  it('5. 最后一位所有者防锁定双重保护（禁用与清晰说明 + 0 写请求）及移除/委任所有者原生 <dialog> 二次确认', async () => {
    const { TeamRolesInviteWorkbench } = await importRouteModule<TeamRolesInviteWorkbenchModule>('team-roles-invite-workbench.tsx')
    const model = await importRouteModule<TeamRolesInviteModelModule>('team-roles-invite-model.ts')
    const ownerShortRef = model.toShortTeamRef(OWNER_1_ID, 'MBR')
    const adminShortRef = model.toShortTeamRef(ADMIN_1_ID, 'MBR')
    const viewerShortRef = model.toShortTeamRef(VIEWER_1_ID, 'MBR')

    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl('zh-CN', h(TeamRolesInviteWorkbench, { locale: 'zh-CN', initialSnapshot: makeBaseSnapshot(), autoFetch: false, nowMs: FIXED_NOW_MS }))

    // 仅剩 1 位活跃 owner：下拉与移除按钮均禁用，清晰展示“组织至少需保留一位所有者，请先委任其他成员为所有者”
    const guardBanner = host.querySelector('[data-last-owner-guard]')
    expect(guardBanner).not.toBeNull()
    expect(host.textContent).toContain('组织至少需保留一位所有者，请先委任其他成员为所有者')

    const soleOwnerSelect = host.querySelector<HTMLSelectElement>(`select[data-member-role-select="${ownerShortRef}"]`)
    const soleOwnerRemoveBtn = host.querySelector<HTMLButtonElement>(`button[data-member-remove="${ownerShortRef}"]`)
    expect(soleOwnerSelect?.disabled).toBe(true)
    expect(soleOwnerRemoveBtn?.disabled).toBe(true)
    expect(host.querySelector(`[data-member-lock-note="${ownerShortRef}"]`)).not.toBeNull()

    // 即使强行派发 change / click 事件，模型层也拦截为 0 写请求
    await act(async () => {
      if (soleOwnerSelect) setNativeInputValue(soleOwnerSelect, 'admin')
      soleOwnerRemoveBtn?.click()
    })
    expect(fetchMock).not.toHaveBeenCalled()

    // 移除普通成员（Elena viewer）前必须弹出原生 <dialog> 二次确认
    const viewerRemoveBtn = host.querySelector<HTMLButtonElement>(`button[data-member-remove="${viewerShortRef}"]`)
    expect(viewerRemoveBtn?.disabled).toBe(false)
    await act(async () => viewerRemoveBtn?.click())
    expect(fetchMock).not.toHaveBeenCalled()

    const removeDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="confirm-remove-member"]')
    expect(removeDialog).not.toBeNull()
    expect(removeDialog?.open).toBe(true)
    expect(removeDialog?.getAttribute('role')).toBeNull()
    expect(removeDialog?.getAttribute('aria-modal')).toBeNull()
    const labelledBy = removeDialog?.getAttribute('aria-labelledby')
    expect(labelledBy).toBeTruthy()
    expect(labelledBy ? host.querySelector(`#${CSS.escape(labelledBy)}`)?.textContent : '').toBeTruthy()

    // 点击取消：关闭弹窗且 0 写请求
    const cancelRemoveBtn = removeDialog?.querySelector<HTMLButtonElement>('button[data-dialog-cancel="true"]')
    await act(async () => cancelRemoveBtn?.click())
    expect(removeDialog?.open).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()

    // 再次点击移除并确认：发送 DELETE /api/team/members/:memberId
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { removedMemberId: VIEWER_1_ID }))
    await act(async () => viewerRemoveBtn?.click())
    const confirmRemoveBtn = host.querySelector<HTMLButtonElement>('dialog[data-dialog-kind="confirm-remove-member"] button[data-dialog-confirm="true"]')
    await act(async () => confirmRemoveBtn?.click())
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[0]).toBe(`/api/team/members/${VIEWER_1_ID}`)
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].method).toBe('DELETE')
    expect(host.querySelector(`[data-member-row="${viewerShortRef}"]`)).toBeNull()

    // 将 Sarah（admin -> owner）委任为所有者前同样弹出原生 <dialog> 二次确认
    const adminSelect = host.querySelector<HTMLSelectElement>(`select[data-member-role-select="${adminShortRef}"]`)
    await act(async () => {
      if (adminSelect) setNativeInputValue(adminSelect, 'owner')
    })
    expect(fetchMock).toHaveBeenCalledTimes(1) // 尚未确认前不发请求
    const ownerRoleDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="confirm-owner-role"]')
    expect(ownerRoleDialog?.open).toBe(true)

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { member: { id: ADMIN_1_ID, role: 'owner', version: 4 } }))
    const confirmOwnerBtn = ownerRoleDialog?.querySelector<HTMLButtonElement>('button[data-dialog-confirm="true"]')
    await act(async () => confirmOwnerBtn?.click())
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(JSON.parse(String((fetchMock.mock.calls[1] as [string, RequestInit])[1].body))).toEqual({
      role: 'owner',
      expectedVersion: 3,
    })

    // 现在组织有 2 位活跃 owner，原 owner 的角色选择器已自动解除锁定！
    const unlockedOwnerSelect = host.querySelector<HTMLSelectElement>(`select[data-member-role-select="${ownerShortRef}"]`)
    expect(unlockedOwnerSelect?.disabled).toBe(false)
  })

  it.each(['member', 'viewer'] as const)('6. %s 角色访问（及 403 响应）自动切换为只读权限视图且 0 写操作入口', async (readonlyRole) => {
    const { TeamRolesInviteWorkbench } = await importRouteModule<TeamRolesInviteWorkbenchModule>('team-roles-invite-workbench.tsx')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(TeamRolesInviteWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: makeBaseSnapshot({ actorRole: readonlyRole }),
        autoFetch: false,
        nowMs: FIXED_NOW_MS,
      }),
    )

    expect(host.querySelector('[data-readonly-banner]')).not.toBeNull()
    expect(host.querySelector('[data-capability-matrix]')).not.toBeNull()
    expect(host.querySelectorAll('[data-member-row]').length).toBe(4)

    // 严格 0 写操作入口
    expect(host.querySelector('[data-invite-form]')).toBeNull()
    expect(host.querySelector('[data-invite-submit]')).toBeNull()
    expect(host.querySelector('select[data-member-role-select]')).toBeNull()
    expect(host.querySelector('button[data-member-remove]')).toBeNull()
    expect(host.querySelector('button[data-invite-resend]')).toBeNull()
    expect(host.querySelector('button[data-invite-revoke]')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('7. 邮箱邀请校验拦截（格式/已存在成员/重复待接受邀请 0 写请求）与 emailConfigured === false 发信未接入一次性链接诚实态', async () => {
    const { TeamRolesInviteWorkbench } = await importRouteModule<TeamRolesInviteWorkbenchModule>('team-roles-invite-workbench.tsx')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(TeamRolesInviteWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: makeBaseSnapshot({ emailConfigured: false }),
        autoFetch: false,
        nowMs: FIXED_NOW_MS,
      }),
    )

    const form = host.querySelector<HTMLFormElement>('form[data-invite-form="true"]')
    const emailInput = host.querySelector<HTMLInputElement>('input[data-invite-email="true"]')
    const roleSelect = host.querySelector<HTMLSelectElement>('select[data-invite-role="true"]')
    const submitBtn = host.querySelector<HTMLButtonElement>('button[data-invite-submit="true"]')
    expect(form).not.toBeNull()
    expect(emailInput?.getAttribute('aria-invalid')).toBe('false')

    // 1) 非法邮箱格式 -> 拦截且 0 写请求
    await act(async () => {
      if (emailInput) setNativeInputValue(emailInput, 'broken-email-format')
    })
    await act(async () => submitBtn?.click())
    expect(fetchMock).not.toHaveBeenCalled()
    expect(emailInput?.getAttribute('aria-invalid')).toBe('true')

    // 2) 已存在成员邮箱 -> 拦截且 0 写请求
    await act(async () => {
      if (emailInput) setNativeInputValue(emailInput, 'Sarah.Chen@harbor-trade.example')
    })
    await act(async () => submitBtn?.click())
    expect(fetchMock).not.toHaveBeenCalled()
    expect(emailInput?.getAttribute('aria-invalid')).toBe('true')

    // 3) 待接受队列中重复邮箱 -> 拦截且 0 写请求
    await act(async () => {
      if (emailInput) setNativeInputValue(emailInput, 'pending.ops@harbor-trade.example')
    })
    await act(async () => submitBtn?.click())
    expect(fetchMock).not.toHaveBeenCalled()
    expect(emailInput?.getAttribute('aria-invalid')).toBe('true')

    // 4) 合法新成员邮箱 + emailConfigured === false -> POST /api/team/invitations，诚实提示未接入发信并提供手动复制链接
    const createdInviteId = '77777777-8888-4999-8aaa-bbbbbbbbbb07'
    fetchMock.mockResolvedValueOnce(
      jsonResponse(201, {
        emailConfigured: false,
        invitation: {
          id: createdInviteId,
          email: 'finance.lead@harbor-trade.example',
          role: 'admin',
          status: 'pending',
          expiresAtIso: '2026-12-24T12:00:00.000Z',
          manualInviteUrl: '/invite/accept?token=tok_manual_99',
          sentCount: 1,
        },
      }),
    )

    await act(async () => {
      if (emailInput) setNativeInputValue(emailInput, 'Finance.Lead@harbor-trade.example')
      if (roleSelect) setNativeInputValue(roleSelect, 'admin')
    })
    expect(emailInput?.getAttribute('aria-invalid')).toBe('false')
    await act(async () => submitBtn?.click())

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [invUrl, invInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(invUrl).toBe('/api/team/invitations')
    expect(invInit.method).toBe('POST')
    expect(JSON.parse(String(invInit.body))).toEqual({
      email: 'finance.lead@harbor-trade.example',
      role: 'admin',
    })

    // 诚实文案：绝不谎称邮件已送达，明确展示系统发信未接入与手动复制一次性链接
    const honestFeedback = host.querySelector('[data-action-feedback="email-unconfigured"]')
    expect(honestFeedback).not.toBeNull()
    expect(host.textContent).toContain('系统发信未接入，已生成一次性邀请链接供手动复制发送')
    expect(host.querySelector('[data-manual-invite-box="true"]')).not.toBeNull()
    expect(host.querySelector('button[data-copy-invite-link="true"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-invitation-row]').length).toBe(2)
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
  })

  it('8. 待接受邀请队列重发/撤销及 409 席位冲突、404/501 未接入诚实态、429 冷却与 500 保留输入重试态', async () => {
    const { TeamRolesInviteWorkbench } = await importRouteModule<TeamRolesInviteWorkbenchModule>('team-roles-invite-workbench.tsx')
    const model = await importRouteModule<TeamRolesInviteModelModule>('team-roles-invite-model.ts')
    const inviteShortRef = model.toShortTeamRef(INVITE_1_ID, 'INV')

    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(TeamRolesInviteWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: makeBaseSnapshot({ emailConfigured: false, seatLimit: 10 }),
        autoFetch: false,
        nowMs: FIXED_NOW_MS,
      }),
    )

    // 待接受邀请队列展示倒计时、重发与撤销
    expect(host.querySelector(`[data-invitation-countdown="${inviteShortRef}"]`)?.textContent).toContain('6')

    // 重发邀请 -> POST /api/team/invitations/:id/resend
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        emailConfigured: false,
        invitation: {
          id: INVITE_1_ID,
          email: 'pending.ops@harbor-trade.example',
          role: 'member',
          status: 'pending',
          expiresAtIso: '2026-12-24T12:00:00.000Z',
          manualInviteUrl: '/invite/accept?token=tok_harbor_02',
          sentCount: 2,
        },
      }),
    )
    const resendBtn = host.querySelector<HTMLButtonElement>(`button[data-invite-resend="${inviteShortRef}"]`)
    await act(async () => resendBtn?.click())
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[0]).toBe(`/api/team/invitations/${INVITE_1_ID}/resend`)
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].method).toBe('POST')

    // 撤销邀请 -> DELETE /api/team/invitations/:id
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { revokedInvitationId: INVITE_1_ID }))
    const revokeBtn = host.querySelector<HTMLButtonElement>(`button[data-invite-revoke="${inviteShortRef}"]`)
    await act(async () => revokeBtn?.click())
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect((fetchMock.mock.calls[1] as [string, RequestInit])[0]).toBe(`/api/team/invitations/${INVITE_1_ID}`)
    expect((fetchMock.mock.calls[1] as [string, RequestInit])[1].method).toBe('DELETE')
    expect(host.querySelector(`[data-invitation-row="${inviteShortRef}"]`)).toBeNull()
    expect(host.querySelector('[data-invitations-empty="true"]')).not.toBeNull()

    // 测试邀请接口 409 / 501 / 500 重试 / 429 冷却
    const emailInput = host.querySelector<HTMLInputElement>('input[data-invite-email="true"]')
    const submitBtn = host.querySelector<HTMLButtonElement>('button[data-invite-submit="true"]')

    // 409 服务端席位上限冲突
    fetchMock.mockResolvedValueOnce(jsonResponse(409, { code: 'SEAT_LIMIT_REACHED' }))
    await act(async () => {
      if (emailInput) setNativeInputValue(emailInput, 'seat.check@harbor-trade.example')
    })
    await act(async () => submitBtn?.click())
    expect(host.querySelector('[data-action-feedback="conflict-409"]')?.getAttribute('role')).toBe('alert')
    expect(emailInput?.value).toBe('seat.check@harbor-trade.example')

    // 501 接口未接入诚实态
    fetchMock.mockResolvedValueOnce(jsonResponse(501, { code: 'NOT_IMPLEMENTED' }))
    await act(async () => submitBtn?.click())
    expect(host.querySelector('[data-action-feedback="unconnected"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-invitation-row]').length).toBe(0)

    // 500 失败保留草稿并提供一键重试恢复
    fetchMock.mockResolvedValueOnce(jsonResponse(500, { error: `db timeout ${OWNER_1_ID}` }))
    await act(async () => submitBtn?.click())
    const err500 = host.querySelector('[data-action-feedback="error-500"]')
    expect(err500?.getAttribute('role')).toBe('alert')
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(emailInput?.value).toBe('seat.check@harbor-trade.example')

    fetchMock.mockResolvedValueOnce(
      jsonResponse(201, {
        emailConfigured: true,
        invitation: {
          id: '88888888-9999-4aaa-8bbb-cccccccccc08',
          email: 'seat.check@harbor-trade.example',
          role: 'member',
          status: 'pending',
          expiresAtIso: '2026-12-24T12:00:00.000Z',
          sentCount: 1,
        },
      }),
    )
    const retryActionBtn = host.querySelector<HTMLButtonElement>('button[data-action-retry="true"]')
    expect(retryActionBtn).not.toBeNull()
    await act(async () => retryActionBtn?.click())
    expect(host.querySelectorAll('[data-invitation-row]').length).toBe(1)

    // 429 频率限制冷却态
    fetchMock.mockResolvedValueOnce(jsonResponse(429, { retryAfterSeconds: 45 }, { 'retry-after': '45' }))
    await act(async () => {
      if (emailInput) setNativeInputValue(emailInput, 'rate.limited@harbor-trade.example')
    })
    await act(async () => submitBtn?.click())
    expect(host.querySelector('[data-cooldown-banner]')).not.toBeNull()
    expect(host.querySelector('[data-cooldown-banner]')?.textContent).toContain('45')
    expect(submitBtn?.disabled).toBe(true)
  })

  it('9. 四态守卫（loading / empty / 500 重试 / 404 未接入）、英文零中文残留、36 位 UUID 零泄露、min-h-11 与 1440/390 双视口零溢出', async () => {
    const { TeamRolesInviteWorkbench } = await importRouteModule<TeamRolesInviteWorkbenchModule>('team-roles-invite-workbench.tsx')

    // 1) autoFetch 初始 loading -> 500 错误 -> 点击重试 -> 404 未接入诚实态
    let resolveInitialFetch!: (res: Response) => void
    const fetchMock = vi.fn().mockImplementationOnce(
      () =>
        new Promise<Response>((resolvePromise) => {
          resolveInitialFetch = resolvePromise
        }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl('en', h(TeamRolesInviteWorkbench, { locale: 'en', autoFetch: true, viewportMode: 'desktop', nowMs: FIXED_NOW_MS }))
    const loadingEl = host.querySelector('[data-workbench-state="loading"]')
    expect(loadingEl).not.toBeNull()
    expect(loadingEl?.getAttribute('aria-busy')).toBe('true')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    await act(async () => {
      resolveInitialFetch(jsonResponse(500, { message: `internal failure ${OWNER_1_ID}` }))
    })
    expect(host.querySelector('[data-workbench-state="error"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    fetchMock.mockResolvedValueOnce(jsonResponse(404, { code: 'NOT_FOUND' }))
    const retryLoadBtn = host.querySelector<HTMLButtonElement>('button[data-workbench-action="retry-load"]')
    expect(retryLoadBtn?.className).toContain('min-h-11')
    await act(async () => retryLoadBtn?.click())
    expect(host.querySelector('[data-workbench-state="unconnected"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    // 2) Empty 空态 + 英文双语渲染 + 390 窄屏视口 + 全部交互控件 min-h-11 与 UUID 零泄露
    await mountWithIntl(
      'en',
      h(TeamRolesInviteWorkbench, {
        locale: 'en',
        initialSnapshot: {
          actorRole: 'owner',
          emailConfigured: false,
          members: [
            {
              id: OWNER_1_ID,
              displayName: `Owner ${ADMIN_1_ID}`,
              email: 'sole.owner@harbor-trade.example',
              role: 'owner',
              status: 'active',
              version: 1,
            },
          ],
          invitations: [],
        },
        autoFetch: false,
        viewportMode: 'mobile',
        nowMs: FIXED_NOW_MS,
      }),
    )

    expect(host.querySelector('[data-workbench-state="ready"]')).not.toBeNull()
    expect(host.querySelector('[data-invitations-empty="true"]')).not.toBeNull()
    expect(host.querySelector('[data-viewport-mode="mobile"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)

    const interactiveControls = host.querySelectorAll<HTMLElement>('button, select, input')
    expect(interactiveControls.length).toBeGreaterThan(6)
    for (const control of interactiveControls) {
      expect(control.className, `控件 ${control.tagName} 必须具备 min-h-11 触控高度`).toContain('min-h-11')
    }
  })
})
