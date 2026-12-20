// @vitest-environment happy-dom
// ADM-SETTINGS-MEMBERS-AUDIT 独立验收测试（J2-03 TDD 先红后锁）：
// 1. 独占路径 apps/admin/src/app/settings/members-audit/** 完备性、纯同构模型零 'use client'、Tokens v2 零硬编码色值/零 100vw、
//    中英双语键结构 100% 递归对称与零内部规格或画框代号泄露；
// 2. 成员与权限管理闭环：展示列表（姓名、脱敏邮箱/标识、角色、最近活跃、状态）、邀请新成员校验、变更角色、
//    移除成员原生 <dialog>（showModal + aria-labelledby + 零冗余 role/aria-modal）+ 6 位二次验证动态码，
//    严禁移除当前登录操作者本人且严禁移除工作区最后一位所有者（按钮禁用、清晰原因、后端调用 0 次）；
// 3. 企业验证（KYB）四态展示、三步分步提交、已驳回状态展示驳回原因并修改重新提交、防连点互斥锁；
// 4. 审计日志时间范围/操作类型/操作者筛选分页（390px 卡片化、1440px 语义化表格）与受控四步导出闭环（含 0 条阻断与脱敏单号回执）；
// 5. 403 只读权限视图、500/网络异常保留草稿可重试、404/501/503 诚实降级不伪造数据、36 位 UUID 全量脱敏与 min-h-11 触控高度。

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
const ROUTE_DIR = resolve(HERE, '../src/app/settings/members-audit')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const TENANT_UUID = '11111111-2222-4333-8444-555555555500'
const OWNER_SELF_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee01'
const SECOND_OWNER_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee02'
const ADMIN_UUID = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffff03'
const MEMBER_UUID = 'cccccccc-dddd-4eee-8fff-111111111104'
const VIEWER_UUID = 'dddddddd-eeee-4fff-8111-222222222205'
const AUDIT_1_UUID = '90000001-aaaa-4bbb-8ccc-dddddddddd11'
const AUDIT_2_UUID = '90000002-aaaa-4bbb-8ccc-dddddddddd12'
const AUDIT_3_UUID = '90000003-aaaa-4bbb-8ccc-dddddddddd13'
const AUDIT_4_UUID = '90000004-aaaa-4bbb-8ccc-dddddddddd14'
const EXPORT_JOB_UUID = 'e0000099-1111-4222-8333-444444444499'
const KYB_RECEIPT_UUID = 'f0000088-5555-4666-8777-888888888888'
const FIXED_NOW_ISO = '2026-12-17T12:00:00.000Z'
const FIXED_NOW_MS = Date.parse(FIXED_NOW_ISO)

type MemberRole = 'owner' | 'admin' | 'member' | 'viewer'
type KybStatus = 'unsubmitted' | 'pending_review' | 'approved' | 'rejected'
type AuditTimeRange = '24h' | '7d' | '30d' | '90d'
type AuditActionCategory = 'all' | 'member_access' | 'role_permission' | 'kyb_verification' | 'security_export'

interface WorkspaceContextSummary {
  readonly workspaceRef: string
  readonly operatorRef: string
}

interface MemberInput {
  readonly id: string
  readonly name: string
  readonly email: string
  readonly role: MemberRole | string
  readonly status?: 'active' | 'invited' | 'suspended' | string
  readonly lastActiveAtIso?: string | null
  readonly isCurrentUser?: boolean
}

interface KybInput {
  readonly status: KybStatus | string
  readonly entityName?: string
  readonly registrationNumber?: string
  readonly documentNumber?: string
  readonly contactName?: string
  readonly contactEmail?: string
  readonly rejectionReason?: string | null
  readonly submissionReceiptRef?: string | null
  readonly submittedAtIso?: string | null
}

interface AuditEntryInput {
  readonly id: string
  readonly category: Exclude<AuditActionCategory, 'all'> | string
  readonly actionLabel: string
  readonly actorName: string
  readonly actorEmail?: string
  readonly targetSummary: string
  readonly occurredAtIso: string
}

interface MembersAuditSnapshotInput {
  readonly actorRole?: MemberRole | string
  readonly currentOperatorId?: string | null
  readonly members?: readonly MemberInput[]
  readonly kyb?: KybInput | null
  readonly auditEvents?: readonly AuditEntryInput[]
}

interface NormalizedWorkspaceMember {
  readonly id: string
  readonly shortRef: string
  readonly name: string
  readonly maskedEmail: string
  readonly emailFingerprint: string
  readonly role: MemberRole
  readonly status: 'active' | 'invited' | 'suspended'
  readonly lastActiveAtIso: string | null
  readonly isCurrentUser: boolean
}

interface NormalizedAuditLogEntry {
  readonly id: string
  readonly shortRef: string
  readonly category: Exclude<AuditActionCategory, 'all'>
  readonly actionLabel: string
  readonly actorName: string
  readonly maskedActorEmail: string
  readonly targetSummary: string
  readonly occurredAtIso: string
}

interface KybDraftInput {
  readonly entityName: string
  readonly registrationNumber: string
  readonly documentNumber: string
  readonly contactName: string
  readonly contactEmail: string
}

interface MembersAuditModelModule {
  readonly MEMBER_ROLES: readonly MemberRole[]
  readonly INVITABLE_ROLES: readonly ('admin' | 'member' | 'viewer')[]
  readonly KYB_STATUSES: readonly KybStatus[]
  readonly AUDIT_TIME_RANGES: readonly AuditTimeRange[]
  readonly AUDIT_ACTION_CATEGORIES: readonly AuditActionCategory[]
  readonly redactUuidRef: (raw: string | null | undefined, prefix?: string) => string
  readonly sanitizeTextNoUuid: (raw: string | null | undefined, prefix?: string) => string
  readonly maskEmailAddress: (email: string | null | undefined) => string
  readonly buildWorkspaceContextSummary: (input: { rawTenantId?: string | null; rawUserId?: string | null }) => WorkspaceContextSummary
  readonly isValidStepUpCode: (code: string) => boolean
  readonly evaluateActorPermissions: (
    actorRole: MemberRole,
    forcedReadOnly?: boolean,
  ) => {
    readonly isReadOnly: boolean
    readonly canInvite: boolean
    readonly canChangeRole: boolean
    readonly canRemoveMember: boolean
    readonly canSubmitKyb: boolean
    readonly canExportAudit: boolean
  }
  readonly countActiveOwners: (members: readonly NormalizedWorkspaceMember[]) => number
  readonly evaluateMemberRemovalGuard: (params: {
    readonly actorRole: MemberRole
    readonly forcedReadOnly?: boolean
    readonly target: NormalizedWorkspaceMember
    readonly activeOwnerCount: number
  }) => {
    readonly allowed: boolean
    readonly reason: 'ALLOWED' | 'READONLY_ACTOR' | 'CANNOT_REMOVE_SELF' | 'LAST_OWNER_PROTECTED' | 'ADMIN_CANNOT_REMOVE_OWNER'
  }
  readonly evaluateRoleChangeGuard: (params: {
    readonly actorRole: MemberRole
    readonly forcedReadOnly?: boolean
    readonly target: NormalizedWorkspaceMember
    readonly nextRole: MemberRole
    readonly activeOwnerCount: number
  }) => {
    readonly allowed: boolean
    readonly reason: 'ALLOWED' | 'READONLY_ACTOR' | 'LAST_OWNER_PROTECTED' | 'ADMIN_CANNOT_MUTATE_OWNER' | 'ADMIN_CANNOT_GRANT_OWNER' | 'NO_OP_SAME_ROLE'
  }
  readonly validateMemberInviteInput: (params: {
    readonly email: string
    readonly role: string
    readonly existingMembers: readonly NormalizedWorkspaceMember[]
    readonly actorRole: MemberRole
    readonly forcedReadOnly?: boolean
  }) =>
    | { readonly ok: true; readonly normalizedEmail: string; readonly role: MemberRole }
    | { readonly ok: false; readonly code: 'READONLY_ACTOR' | 'EMAIL_REQUIRED' | 'INVALID_EMAIL' | 'ALREADY_MEMBER' | 'INVALID_ROLE' }
  readonly validateKybStep: (
    step: 1 | 2 | 3,
    draft: KybDraftInput,
  ) => {
    readonly ok: boolean
    readonly errors: Partial<Record<keyof KybDraftInput, string>>
  }
  readonly validateFullKybDraft: (draft: KybDraftInput) => {
    readonly ok: boolean
    readonly firstInvalidStep: 1 | 2 | 3 | null
    readonly errors: Partial<Record<keyof KybDraftInput, string>>
  }
  readonly filterAndPaginateAuditLogs: (
    events: readonly NormalizedAuditLogEntry[],
    filter: {
      readonly timeRange: AuditTimeRange
      readonly actionType: AuditActionCategory
      readonly actorQuery: string
      readonly page: number
      readonly pageSize: number
    },
    nowMs?: number,
  ) => {
    readonly matchedEvents: readonly NormalizedAuditLogEntry[]
    readonly pageItems: readonly NormalizedAuditLogEntry[]
    readonly totalMatched: number
    readonly totalPages: number
    readonly currentPage: number
  }
  readonly normalizeMembersAuditSnapshot: (
    payload: unknown,
    fallbackContext?: WorkspaceContextSummary,
  ) => {
    readonly actorRole: MemberRole
    readonly members: readonly NormalizedWorkspaceMember[]
    readonly auditEvents: readonly NormalizedAuditLogEntry[]
  }
}

interface MembersAuditWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly workspaceContext?: WorkspaceContextSummary
  readonly initialSnapshot?: MembersAuditSnapshotInput
  readonly autoFetch?: boolean
  readonly fetchImpl?: typeof fetch
  readonly nowIso?: string
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly auditPageSize?: number
}

interface MembersAuditWorkbenchModule {
  readonly MembersAuditWorkbench: ComponentType<MembersAuditWorkbenchProps>
}

interface RoutePageModule {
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

function collectSourceFiles(dir: string): string[] {
  const out: string[] = []
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectSourceFiles(abs))
    else if (entry.isFile()) out.push(abs)
  }
  return out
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

function setNativeControlValue(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value')
  if (descriptor?.set) {
    descriptor.set.call(el, value)
  } else {
    el.value = value
  }
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function makeSampleSnapshot(overrides: Partial<MembersAuditSnapshotInput> = {}): MembersAuditSnapshotInput {
  return {
    actorRole: 'owner',
    currentOperatorId: OWNER_SELF_UUID,
    members: [
      {
        id: OWNER_SELF_UUID,
        name: 'Lin Mei',
        email: 'lin.mei@harbor-export.example',
        role: 'owner',
        status: 'active',
        lastActiveAtIso: '2026-12-17T10:30:00.000Z',
        isCurrentUser: true,
      },
      {
        id: ADMIN_UUID,
        name: 'Carlos Vega',
        email: 'carlos.vega@harbor-export.example',
        role: 'admin',
        status: 'active',
        lastActiveAtIso: '2026-12-17T08:15:00.000Z',
        isCurrentUser: false,
      },
      {
        id: MEMBER_UUID,
        name: 'Nadia Chen',
        email: 'nadia.chen@harbor-export.example',
        role: 'member',
        status: 'active',
        lastActiveAtIso: '2026-12-16T18:40:00.000Z',
        isCurrentUser: false,
      },
      {
        id: VIEWER_UUID,
        name: 'Owen Park',
        email: 'owen.park@harbor-export.example',
        role: 'viewer',
        status: 'active',
        lastActiveAtIso: '2026-12-15T14:20:00.000Z',
        isCurrentUser: false,
      },
    ],
    kyb: {
      status: 'unsubmitted',
      entityName: '',
      registrationNumber: '',
      documentNumber: '',
      contactName: '',
      contactEmail: '',
    },
    auditEvents: [
      {
        id: AUDIT_1_UUID,
        category: 'member_access',
        actionLabel: 'Invited workspace member',
        actorName: 'Lin Mei',
        actorEmail: 'lin.mei@harbor-export.example',
        targetSummary: `Member record ${VIEWER_UUID}`,
        occurredAtIso: '2026-12-17T09:00:00.000Z',
      },
      {
        id: AUDIT_2_UUID,
        category: 'role_permission',
        actionLabel: 'Updated member role to admin',
        actorName: 'Lin Mei',
        actorEmail: 'lin.mei@harbor-export.example',
        targetSummary: `Role assignment ${ADMIN_UUID}`,
        occurredAtIso: '2026-12-14T11:00:00.000Z',
      },
      {
        id: AUDIT_3_UUID,
        category: 'kyb_verification',
        actionLabel: 'Submitted enterprise verification dossier',
        actorName: 'Carlos Vega',
        actorEmail: 'carlos.vega@harbor-export.example',
        targetSummary: 'Harbor Industrial Co., Ltd.',
        occurredAtIso: '2026-11-28T15:30:00.000Z',
      },
      {
        id: AUDIT_4_UUID,
        category: 'security_export',
        actionLabel: 'Exported compliance audit archive',
        actorName: 'Carlos Vega',
        actorEmail: 'carlos.vega@harbor-export.example',
        targetSummary: `Archive job ${EXPORT_JOB_UUID}`,
        occurredAtIso: '2026-10-10T07:45:00.000Z',
      },
    ],
    ...overrides,
  }
}

describe('ADM-SETTINGS-MEMBERS-AUDIT · 成员与权限管理、企业验证提交与审计日志导出专页', () => {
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
    vi.unstubAllGlobals()
  })

  async function mountWithIntl(locale: EnabledAdminLocale, node: ReactNode) {
    activeLocale = locale
    const providerProps = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: node }
    await act(async () => root.render(h(NextIntlClientProvider, providerProps)))
  }

  it('1. 独占目录文件完备、同构模型零 use client、Tokens v2 零硬编码色值、双语键结构 100% 对称且零内部代号泄露', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'members-audit-model.ts',
      'members-audit-dialogs.tsx',
      'members-audit-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const rel of requiredFiles) {
      expect(existsSync(resolve(ROUTE_DIR, rel)), `缺少必需文件 ${rel}`).toBe(true)
    }

    const modelSrc = readFileSync(resolve(ROUTE_DIR, 'members-audit-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)
    expect(modelSrc).not.toMatch(/from\s+['"]react['"]/)

    const errorSrc = readFileSync(resolve(ROUTE_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const allFiles = collectSourceFiles(ROUTE_DIR)
    const forbiddenCodeRegex =
      /\b(?:UI-DK-\d+|OX\d+|KYB-\d+|C9(?:-\d+)?|D48|A3-\d+|B2-\d+|L09|L12|R3|I1|O11)\b|不展示写死假数|绝不展示虚构成功率|本地预览模拟|原型演示/i

    for (const abs of allFiles) {
      const content = readFileSync(abs, 'utf8')
      if (abs.endsWith('.ts') || abs.endsWith('.tsx')) {
        expect(content, `${abs} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
        expect(content, `${abs} 禁止 rgb/hsl 硬编码颜色函数`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
        expect(content, `${abs} 禁止 100vw 溢出写法`).not.toContain('100vw')
        expect(content, `${abs} 禁止任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      }
      expect(content, `${abs} 禁止出现内部规格或画框代号`).not.toMatch(forbiddenCodeRegex)
    }

    const zhRaw = JSON.parse(readFileSync(resolve(ROUTE_DIR, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enRaw = JSON.parse(readFileSync(resolve(ROUTE_DIR, 'messages.en.json'), 'utf8')) as unknown
    const zhFlat = flattenStrings(zhRaw)
    const enFlat = flattenStrings(enRaw)

    expect(Object.keys(zhFlat).length).toBeGreaterThan(40)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en#${key} 不得为空`).not.toBe('')
      expect(val, `en#${key} 英文不得残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
    }
    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN#${key} 不得为空`).not.toBe('')
      expect(val, `zh-CN#${key} 不得含调试词“模拟”`).not.toContain('模拟')
    }
  })

  it('2. 模型层 UUID/邮箱脱敏、移除本人与最后所有者双重保护、KYB 分步校验与审计筛选分页纯函数精准闭环', async () => {
    const model = await importRouteModule<MembersAuditModelModule>('members-audit-model.ts')

    const redactedRef = model.redactUuidRef(TENANT_UUID, 'WS')
    expect(redactedRef).not.toMatch(RAW_UUID_RE)
    expect(redactedRef.startsWith('WS-')).toBe(true)

    const cleanedText = model.sanitizeTextNoUuid(`Target ${OWNER_SELF_UUID} and ${EXPORT_JOB_UUID}`, 'REF')
    expect(cleanedText).not.toMatch(RAW_UUID_RE)

    const maskedEmail = model.maskEmailAddress('lin.mei@harbor-export.example')
    expect(maskedEmail).toContain('@harbor-export.example')
    expect(maskedEmail).toContain('***')
    expect(maskedEmail).not.toBe('lin.mei@harbor-export.example')

    const ctx = model.buildWorkspaceContextSummary({ rawTenantId: TENANT_UUID, rawUserId: OWNER_SELF_UUID })
    expect(ctx.workspaceRef).not.toMatch(RAW_UUID_RE)
    expect(ctx.operatorRef).not.toMatch(RAW_UUID_RE)

    expect(model.isValidStepUpCode('123456')).toBe(true)
    expect(model.isValidStepUpCode('12345')).toBe(false)
    expect(model.isValidStepUpCode('12ab56')).toBe(false)

    const normalized = model.normalizeMembersAuditSnapshot(makeSampleSnapshot(), ctx)
    expect(model.countActiveOwners(normalized.members)).toBe(1)

    const selfOwner = normalized.members.find((m) => m.id === OWNER_SELF_UUID)
    const adminMember = normalized.members.find((m) => m.id === ADMIN_UUID)
    expect(selfOwner).toBeDefined()
    expect(adminMember).toBeDefined()

    if (selfOwner && adminMember) {
      // 本人保护优先命中 CANNOT_REMOVE_SELF
      expect(
        model.evaluateMemberRemovalGuard({
          actorRole: 'owner',
          target: selfOwner,
          activeOwnerCount: 2,
        }),
      ).toEqual({ allowed: false, reason: 'CANNOT_REMOVE_SELF' })

      // 非本人但为唯一活跃所有者 -> LAST_OWNER_PROTECTED
      const nonSelfSoleOwner: NormalizedWorkspaceMember = { ...selfOwner, id: SECOND_OWNER_UUID, isCurrentUser: false }
      expect(
        model.evaluateMemberRemovalGuard({
          actorRole: 'owner',
          target: nonSelfSoleOwner,
          activeOwnerCount: 1,
        }),
      ).toEqual({ allowed: false, reason: 'LAST_OWNER_PROTECTED' })

      // 唯一活跃所有者降权 -> LAST_OWNER_PROTECTED
      expect(
        model.evaluateRoleChangeGuard({
          actorRole: 'owner',
          target: selfOwner,
          nextRole: 'admin',
          activeOwnerCount: 1,
        }),
      ).toEqual({ allowed: false, reason: 'LAST_OWNER_PROTECTED' })

      // 普通管理员成员可被所有者移除
      expect(
        model.evaluateMemberRemovalGuard({
          actorRole: 'owner',
          target: adminMember,
          activeOwnerCount: 1,
        }),
      ).toEqual({ allowed: true, reason: 'ALLOWED' })
    }

    // 邀请输入校验
    expect(
      model.validateMemberInviteInput({
        email: 'bad-email',
        role: 'member',
        existingMembers: normalized.members,
        actorRole: 'owner',
      }),
    ).toEqual({ ok: false, code: 'INVALID_EMAIL' })

    expect(
      model.validateMemberInviteInput({
        email: 'CARLOS.VEGA@harbor-export.example',
        role: 'member',
        existingMembers: normalized.members,
        actorRole: 'owner',
      }),
    ).toEqual({ ok: false, code: 'ALREADY_MEMBER' })

    // KYB 三步校验
    const emptyKyb: KybDraftInput = { entityName: '', registrationNumber: '', documentNumber: '', contactName: '', contactEmail: '' }
    expect(model.validateKybStep(1, emptyKyb).ok).toBe(false)
    expect(model.validateKybStep(2, { ...emptyKyb, entityName: 'Harbor Co.', registrationNumber: 'REG-998877' }).ok).toBe(false)
    expect(
      model.validateFullKybDraft({
        entityName: 'Harbor Co.',
        registrationNumber: 'REG-998877',
        documentNumber: 'CERT-2026-88',
        contactName: 'Lin Mei',
        contactEmail: 'compliance@harbor-export.example',
      }).ok,
    ).toBe(true)

    // 审计日志时间窗口与分页筛选
    const page24h = model.filterAndPaginateAuditLogs(
      normalized.auditEvents,
      { timeRange: '24h', actionType: 'all', actorQuery: '', page: 1, pageSize: 2 },
      FIXED_NOW_MS,
    )
    expect(page24h.totalMatched).toBe(1)

    const page90d = model.filterAndPaginateAuditLogs(
      normalized.auditEvents,
      { timeRange: '90d', actionType: 'all', actorQuery: 'Carlos', page: 1, pageSize: 1 },
      FIXED_NOW_MS,
    )
    expect(page90d.totalMatched).toBe(2)
    expect(page90d.totalPages).toBe(2)
    expect(page90d.pageItems.length).toBe(1)
  })

  it('3. 成员列表脱敏展示与邀请新成员：邮箱/角色校验阻断无效提交，合法提交具备防连点互斥锁并更新列表', async () => {
    const { MembersAuditWorkbench } = await importRouteModule<MembersAuditWorkbenchModule>('members-audit-workbench.tsx')
    const fetchMock = vi.fn()

    await mountWithIntl(
      'zh-CN',
      h(MembersAuditWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: makeSampleSnapshot(),
        autoFetch: false,
        fetchImpl: fetchMock,
        nowIso: FIXED_NOW_ISO,
      }),
    )

    // 成员列表展示姓名、脱敏邮箱与脱敏短标识，绝不出现明文完整邮箱或 36 位 UUID
    const fullText = host.textContent ?? ''
    expect(fullText).toContain('Lin Mei')
    expect(fullText).toContain('Carlos Vega')
    expect(fullText).not.toContain('lin.mei@harbor-export.example')
    expect(fullText).not.toMatch(RAW_UUID_RE)
    expect(host.querySelectorAll('[data-slot="member-masked-email"]').length).toBe(4)

    const emailInput = host.querySelector<HTMLInputElement>('input[name="inviteEmail"]')
    const roleSelect = host.querySelector<HTMLSelectElement>('select[name="inviteRole"]')
    const submitInviteBtn = host.querySelector<HTMLButtonElement>('button[data-action="submit-invite"]')
    expect(emailInput).not.toBeNull()
    expect(roleSelect).not.toBeNull()
    expect(submitInviteBtn).not.toBeNull()

    // 非法邮箱格式 -> 前端阻断且 0 次网络请求
    await act(async () => {
      if (emailInput) setNativeControlValue(emailInput, 'not-an-email')
    })
    await act(async () => submitInviteBtn?.click())
    expect(fetchMock).not.toHaveBeenCalled()
    expect(emailInput?.getAttribute('aria-invalid')).toBe('true')
    expect(host.querySelector('[data-slot="invite-error"]')).not.toBeNull()

    // 已存在成员邮箱 -> 前端阻断且 0 次网络请求
    await act(async () => {
      if (emailInput) setNativeControlValue(emailInput, 'carlos.vega@harbor-export.example')
    })
    await act(async () => submitInviteBtn?.click())
    expect(fetchMock).not.toHaveBeenCalled()

    // 合法邮箱 + 变更邀请角色 + 并发连点两次仅触发 1 次 POST
    let resolveInvite: ((res: Response) => void) | null = null
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolvePromise) => {
          resolveInvite = resolvePromise
        }),
    )

    await act(async () => {
      if (emailInput) setNativeControlValue(emailInput, 'sophia.liu@harbor-export.example')
      if (roleSelect) setNativeControlValue(roleSelect, 'admin')
    })

    await act(async () => {
      submitInviteBtn?.click()
      submitInviteBtn?.click()
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(submitInviteBtn?.getAttribute('aria-busy')).toBe('true')

    await act(async () => {
      resolveInvite?.(
        jsonResponse(201, {
          member: {
            id: 'eeeeeeee-ffff-4111-8222-333333333306',
            name: 'Sophia Liu',
            email: 'sophia.liu@harbor-export.example',
            role: 'admin',
            status: 'invited',
            lastActiveAtIso: null,
          },
        }),
      )
    })

    expect(host.querySelectorAll('[data-member-row]').length).toBe(5)
    expect(host.textContent).toContain('Sophia Liu')
    expect(host.textContent).not.toContain('sophia.liu@harbor-export.example')
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(emailInput?.value).toBe('')
  })

  it('4. 变更成员角色与最后一位所有者防降权保护：唯一 owner 禁用改角色，新增第二位 owner 后自动解除锁定', async () => {
    const { MembersAuditWorkbench } = await importRouteModule<MembersAuditWorkbenchModule>('members-audit-workbench.tsx')
    const model = await importRouteModule<MembersAuditModelModule>('members-audit-model.ts')
    const ownerShortRef = model.redactUuidRef(OWNER_SELF_UUID, 'MBR')
    const adminShortRef = model.redactUuidRef(ADMIN_UUID, 'MBR')
    const memberShortRef = model.redactUuidRef(MEMBER_UUID, 'MBR')

    const fetchMock = vi.fn()

    await mountWithIntl(
      'zh-CN',
      h(MembersAuditWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: makeSampleSnapshot(),
        autoFetch: false,
        fetchImpl: fetchMock,
        nowIso: FIXED_NOW_ISO,
      }),
    )

    // 唯一活跃 owner 的角色选择器禁用，强行触发 change 绝不发请求
    const soleOwnerRoleSelect = host.querySelector<HTMLSelectElement>(`select[data-member-role-select="${ownerShortRef}"]`)
    expect(soleOwnerRoleSelect?.disabled).toBe(true)
    await act(async () => {
      if (soleOwnerRoleSelect) setNativeControlValue(soleOwnerRoleSelect, 'admin')
    })
    expect(fetchMock).not.toHaveBeenCalled()

    // 将普通成员 Nadia 从 member 变更为 viewer
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        member: {
          id: MEMBER_UUID,
          name: 'Nadia Chen',
          email: 'nadia.chen@harbor-export.example',
          role: 'viewer',
          status: 'active',
        },
      }),
    )
    const nadiaSelect = host.querySelector<HTMLSelectElement>(`select[data-member-role-select="${memberShortRef}"]`)
    expect(nadiaSelect?.disabled).toBe(false)
    await act(async () => {
      if (nadiaSelect) setNativeControlValue(nadiaSelect, 'viewer')
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [patchUrl, patchInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(patchUrl).toBe(`/api/settings/members-audit/members/${MEMBER_UUID}`)
    expect(patchInit.method).toBe('PATCH')
    expect(JSON.parse(String(patchInit.body))).toEqual({ role: 'viewer' })
    expect(nadiaSelect?.value).toBe('viewer')

    // 将 Carlos 从 admin 提升为第二位 owner 后，原 owner 角色下拉框解除锁定（但移除本人按钮依然禁用！）
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        member: {
          id: ADMIN_UUID,
          name: 'Carlos Vega',
          email: 'carlos.vega@harbor-export.example',
          role: 'owner',
          status: 'active',
        },
      }),
    )
    const carlosSelect = host.querySelector<HTMLSelectElement>(`select[data-member-role-select="${adminShortRef}"]`)
    await act(async () => {
      if (carlosSelect) setNativeControlValue(carlosSelect, 'owner')
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(soleOwnerRoleSelect?.disabled).toBe(false)

    const selfRemoveBtn = host.querySelector<HTMLButtonElement>(`button[data-action="open-remove-member"][data-member-ref="${ownerShortRef}"]`)
    expect(selfRemoveBtn?.disabled).toBe(true)
  })

  it('5. 移除成员安全红线：严禁移除本人与最后一位 owner（禁用+原因+0 请求），普通成员经原生 <dialog> + 6 位动态码确认后移除', async () => {
    const { MembersAuditWorkbench } = await importRouteModule<MembersAuditWorkbenchModule>('members-audit-workbench.tsx')
    const model = await importRouteModule<MembersAuditModelModule>('members-audit-model.ts')

    // 构造“当前操作者是 admin，另一位独立成员是唯一 owner，还有一位 viewer”以分别独立验证“严禁移除本人”与“严禁移除最后一位 owner”
    const snapshotWithSeparateSoleOwner = makeSampleSnapshot({
      actorRole: 'owner',
      currentOperatorId: OWNER_SELF_UUID,
      members: [
        {
          id: OWNER_SELF_UUID,
          name: 'Current Operator Owner',
          email: 'self.owner@harbor-export.example',
          role: 'admin',
          status: 'active',
          isCurrentUser: true,
        },
        {
          id: SECOND_OWNER_UUID,
          name: 'Sole Workspace Owner',
          email: 'sole.owner@harbor-export.example',
          role: 'owner',
          status: 'active',
          isCurrentUser: false,
        },
        {
          id: VIEWER_UUID,
          name: 'Owen Park',
          email: 'owen.park@harbor-export.example',
          role: 'viewer',
          status: 'active',
          isCurrentUser: false,
        },
      ],
    })

    const selfRef = model.redactUuidRef(OWNER_SELF_UUID, 'MBR')
    const soleOwnerRef = model.redactUuidRef(SECOND_OWNER_UUID, 'MBR')
    const viewerRef = model.redactUuidRef(VIEWER_UUID, 'MBR')
    const fetchMock = vi.fn()

    await mountWithIntl(
      'zh-CN',
      h(MembersAuditWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: snapshotWithSeparateSoleOwner,
        autoFetch: false,
        fetchImpl: fetchMock,
        nowIso: FIXED_NOW_ISO,
      }),
    )

    const selfRow = host.querySelector(`[data-member-row="${selfRef}"]`)
    const soleOwnerRow = host.querySelector(`[data-member-row="${soleOwnerRef}"]`)
    const selfRemoveBtn = host.querySelector<HTMLButtonElement>(`button[data-action="open-remove-member"][data-member-ref="${selfRef}"]`)
    const soleOwnerRemoveBtn = host.querySelector<HTMLButtonElement>(`button[data-action="open-remove-member"][data-member-ref="${soleOwnerRef}"]`)

    expect(selfRemoveBtn?.disabled).toBe(true)
    expect(soleOwnerRemoveBtn?.disabled).toBe(true)
    expect(selfRow?.querySelector('[data-slot="remove-disabled-reason"]')?.textContent?.trim()).toBeTruthy()
    expect(soleOwnerRow?.querySelector('[data-slot="remove-disabled-reason"]')?.textContent?.trim()).toBeTruthy()

    await act(async () => {
      selfRemoveBtn?.click()
      soleOwnerRemoveBtn?.click()
    })
    expect(fetchMock).not.toHaveBeenCalled()

    // 点击移除可移除成员 Owen Park -> 弹出原生 <dialog> 二次确认（无冗余 role/aria-modal）
    const viewerRemoveBtn = host.querySelector<HTMLButtonElement>(`button[data-action="open-remove-member"][data-member-ref="${viewerRef}"]`)
    expect(viewerRemoveBtn?.disabled).toBe(false)
    await act(async () => viewerRemoveBtn?.click())
    expect(fetchMock).not.toHaveBeenCalled()

    const removeDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog="remove-member-confirm"]')
    expect(removeDialog).not.toBeNull()
    expect(removeDialog?.open).toBe(true)
    expect(removeDialog?.getAttribute('role')).toBeNull()
    expect(removeDialog?.getAttribute('aria-modal')).toBeNull()
    const labelledBy = removeDialog?.getAttribute('aria-labelledby')
    expect(labelledBy).toBeTruthy()
    expect(labelledBy ? host.querySelector(`#${CSS.escape(labelledBy)}`)?.textContent?.trim() : '').toBeTruthy()

    // 输入不足 6 位验证码 -> 阻断请求并展示错误
    const stepUpInput = removeDialog?.querySelector<HTMLInputElement>('input[name="removeStepUpCode"]')
    const confirmRemoveBtn = removeDialog?.querySelector<HTMLButtonElement>('button[data-action="confirm-remove-member"]')
    await act(async () => {
      if (stepUpInput) setNativeControlValue(stepUpInput, '12345')
    })
    await act(async () => confirmRemoveBtn?.click())
    expect(fetchMock).not.toHaveBeenCalled()
    expect(removeDialog?.open).toBe(true)
    expect(removeDialog?.querySelector('[data-slot="remove-dialog-error"]')?.getAttribute('role')).toBe('alert')

    // 输入合法 6 位动态码并确认 -> 发送 1 次 DELETE 请求（防连点保护）并移除成员
    let resolveDelete: ((res: Response) => void) | null = null
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolvePromise) => {
          resolveDelete = resolvePromise
        }),
    )

    await act(async () => {
      if (stepUpInput) setNativeControlValue(stepUpInput, '826409')
    })
    await act(async () => {
      confirmRemoveBtn?.click()
      confirmRemoveBtn?.click()
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [delUrl, delInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(delUrl).toBe(`/api/settings/members-audit/members/${VIEWER_UUID}`)
    expect(delInit.method).toBe('DELETE')
    expect(JSON.parse(String(delInit.body))).toEqual({ stepUpCode: '826409' })

    await act(async () => {
      resolveDelete?.(jsonResponse(200, { removedMemberId: VIEWER_UUID }))
    })
    expect(removeDialog?.open).toBe(false)
    expect(host.querySelector(`[data-member-row="${viewerRef}"]`)).toBeNull()
  })

  it('6. 企业验证（KYB）分步填写校验、防连点提交与状态流转（未提交 -> 审核中回执 / 已通过展示）', async () => {
    const { MembersAuditWorkbench } = await importRouteModule<MembersAuditWorkbenchModule>('members-audit-workbench.tsx')
    const fetchMock = vi.fn()

    await mountWithIntl(
      'zh-CN',
      h(MembersAuditWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: makeSampleSnapshot(),
        autoFetch: false,
        fetchImpl: fetchMock,
        nowIso: FIXED_NOW_ISO,
      }),
    )

    expect(host.querySelector('[data-slot="kyb-status-badge"]')?.getAttribute('data-kyb-status')).toBe('unsubmitted')
    expect(host.querySelector('[data-slot="kyb-step-form"]')?.getAttribute('data-kyb-step')).toBe('1')

    // 第 1 步空值点击下一步 -> 停留在第 1 步并标记错误
    const nextBtn = () => host.querySelector<HTMLButtonElement>('button[data-action="kyb-next-step"]')
    await act(async () => nextBtn()?.click())
    expect(host.querySelector('[data-slot="kyb-step-form"]')?.getAttribute('data-kyb-step')).toBe('1')

    // 填写第 1 步：企业主体名称 + 注册号/税号 -> 进入第 2 步
    const entityInput = host.querySelector<HTMLInputElement>('input[name="entityName"]')
    const regInput = host.querySelector<HTMLInputElement>('input[name="registrationNumber"]')
    await act(async () => {
      if (entityInput) setNativeControlValue(entityInput, '宁波海港精密制造有限公司')
      if (regInput) setNativeControlValue(regInput, '91330200MA28HARBOR')
    })
    await act(async () => nextBtn()?.click())
    expect(host.querySelector('[data-slot="kyb-step-form"]')?.getAttribute('data-kyb-step')).toBe('2')

    // 填写第 2 步：证明材料编号 -> 进入第 3 步
    const docInput = host.querySelector<HTMLInputElement>('input[name="documentNumber"]')
    await act(async () => {
      if (docInput) setNativeControlValue(docInput, 'LIC-2026-889922')
    })
    await act(async () => nextBtn()?.click())
    expect(host.querySelector('[data-slot="kyb-step-form"]')?.getAttribute('data-kyb-step')).toBe('3')

    // 填写第 3 步：联系人与邮箱，并发双击提交 -> 防连点仅触发 1 次 POST
    let resolveKyb: ((res: Response) => void) | null = null
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolvePromise) => {
          resolveKyb = resolvePromise
        }),
    )

    const contactNameInput = host.querySelector<HTMLInputElement>('input[name="contactName"]')
    const contactEmailInput = host.querySelector<HTMLInputElement>('input[name="contactEmail"]')
    const submitKybBtn = host.querySelector<HTMLButtonElement>('button[data-action="submit-kyb"]')
    await act(async () => {
      if (contactNameInput) setNativeControlValue(contactNameInput, '林梅')
      if (contactEmailInput) setNativeControlValue(contactEmailInput, 'compliance@harbor-export.example')
    })

    await act(async () => {
      submitKybBtn?.click()
      submitKybBtn?.click()
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(submitKybBtn?.getAttribute('aria-busy')).toBe('true')

    await act(async () => {
      resolveKyb?.(
        jsonResponse(200, {
          kyb: {
            status: 'pending_review',
            entityName: '宁波海港精密制造有限公司',
            registrationNumber: '91330200MA28HARBOR',
            documentNumber: 'LIC-2026-889922',
            contactName: '林梅',
            contactEmail: 'compliance@harbor-export.example',
            submissionReceiptRef: KYB_RECEIPT_UUID,
            submittedAtIso: FIXED_NOW_ISO,
          },
        }),
      )
    })

    expect(host.querySelector('[data-slot="kyb-status-badge"]')?.getAttribute('data-kyb-status')).toBe('pending_review')
    const receipt = host.querySelector('[data-slot="kyb-submission-receipt"]')
    expect(receipt).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)

    // 验证已通过（approved）状态展示
    await mountWithIntl(
      'zh-CN',
      h(MembersAuditWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: makeSampleSnapshot({
          kyb: {
            status: 'approved',
            entityName: '宁波海港精密制造有限公司',
            registrationNumber: '91330200MA28HARBOR',
            documentNumber: 'LIC-2026-889922',
            contactName: '林梅',
            contactEmail: 'compliance@harbor-export.example',
            submissionReceiptRef: KYB_RECEIPT_UUID,
          },
        }),
        autoFetch: false,
        fetchImpl: fetchMock,
        nowIso: FIXED_NOW_ISO,
      }),
    )
    expect(host.querySelector('[data-slot="kyb-status-badge"]')?.getAttribute('data-kyb-status')).toBe('approved')
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
  })

  it('7. 企业验证（KYB）已驳回状态：清晰展示脱敏后驳回原因，支持修改分步资料并重新提交转为审核中', async () => {
    const { MembersAuditWorkbench } = await importRouteModule<MembersAuditWorkbenchModule>('members-audit-workbench.tsx')
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse(200, {
        kyb: {
          status: 'pending_review',
          entityName: '宁波海港精密制造有限公司',
          registrationNumber: '91330200MA28UPDATED',
          documentNumber: 'LIC-2026-RENEWED',
          contactName: '林梅',
          contactEmail: 'compliance@harbor-export.example',
          submissionReceiptRef: KYB_RECEIPT_UUID,
          submittedAtIso: FIXED_NOW_ISO,
        },
      }),
    )

    await mountWithIntl(
      'zh-CN',
      h(MembersAuditWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: makeSampleSnapshot({
          kyb: {
            status: 'rejected',
            entityName: '宁波海港精密制造有限公司',
            registrationNumber: '91330200MA28OLD',
            documentNumber: 'LIC-2024-EXPIRED',
            contactName: '林梅',
            contactEmail: 'compliance@harbor-export.example',
            rejectionReason: `营业执照副本编号已过期，请上传最新年检证照（档案流水 ${KYB_RECEIPT_UUID}）`,
          },
        }),
        autoFetch: false,
        fetchImpl: fetchMock,
        nowIso: FIXED_NOW_ISO,
      }),
    )

    expect(host.querySelector('[data-slot="kyb-status-badge"]')?.getAttribute('data-kyb-status')).toBe('rejected')
    const rejectionEl = host.querySelector('[data-slot="kyb-rejection-reason"]')
    expect(rejectionEl).not.toBeNull()
    expect(rejectionEl?.textContent).toContain('营业执照副本编号已过期')
    expect(rejectionEl?.textContent ?? '').not.toMatch(RAW_UUID_RE)

    // 修改第 1 步注册号 -> 下一步修改第 2 步证明材料编号 -> 下一步提交重审
    const regInput = host.querySelector<HTMLInputElement>('input[name="registrationNumber"]')
    expect(regInput?.value).toBe('91330200MA28OLD')
    await act(async () => {
      if (regInput) setNativeControlValue(regInput, '91330200MA28UPDATED')
    })
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="kyb-next-step"]')?.click())

    const docInput = host.querySelector<HTMLInputElement>('input[name="documentNumber"]')
    expect(docInput?.value).toBe('LIC-2024-EXPIRED')
    await act(async () => {
      if (docInput) setNativeControlValue(docInput, 'LIC-2026-RENEWED')
    })
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="kyb-next-step"]')?.click())

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="submit-kyb"]')?.click())
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/settings/members-audit/kyb')
    expect(JSON.parse(String(init.body))).toMatchObject({
      registrationNumber: '91330200MA28UPDATED',
      documentNumber: 'LIC-2026-RENEWED',
      isResubmission: true,
    })

    expect(host.querySelector('[data-slot="kyb-status-badge"]')?.getAttribute('data-kyb-status')).toBe('pending_review')
    expect(host.querySelector('[data-slot="kyb-rejection-reason"]')).toBeNull()
    expect(host.querySelector('[data-slot="kyb-submission-receipt"]')).not.toBeNull()
  })

  it('8. 审计日志时间范围/操作类型/操作者筛选与分页浏览，支持 1440px 语义化表格与 390px 自动卡片化', async () => {
    const { MembersAuditWorkbench } = await importRouteModule<MembersAuditWorkbenchModule>('members-audit-workbench.tsx')

    // 1440px 桌面视口：渲染语义化 table（含 caption、thead th[scope="col"]、tbody th[scope="row"]），每页 2 条支持翻页
    await mountWithIntl(
      'zh-CN',
      h(MembersAuditWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: makeSampleSnapshot(),
        autoFetch: false,
        nowIso: FIXED_NOW_ISO,
        viewportMode: 'desktop',
        auditPageSize: 2,
      }),
    )

    const desktopTable = host.querySelector<HTMLTableElement>('table[data-slot="audit-desktop-table"]')
    expect(desktopTable).not.toBeNull()
    expect(desktopTable?.querySelector('caption')).not.toBeNull()
    expect(desktopTable?.querySelectorAll('thead th[scope="col"]').length).toBeGreaterThanOrEqual(4)
    expect(desktopTable?.querySelectorAll('tbody tr[data-audit-row]').length).toBe(2)

    // 默认 30d 包含 3 条事件（12-17、12-14、11-28），第 1 页显示 2 条，翻到第 2 页显示 1 条
    const nextPageBtn = host.querySelector<HTMLButtonElement>('button[data-action="audit-next-page"]')
    expect(nextPageBtn?.disabled).toBe(false)
    await act(async () => nextPageBtn?.click())
    expect(host.querySelectorAll('tbody tr[data-audit-row]').length).toBe(1)

    // 切换时间范围到 90d 并按操作者 "Carlos" 筛选 -> 命中 2 条（11-28 KYB 与 10-10 导出）
    const rangeSelect = host.querySelector<HTMLSelectElement>('select[name="auditTimeRange"]')
    const actorInput = host.querySelector<HTMLInputElement>('input[name="auditActorQuery"]')
    await act(async () => {
      if (rangeSelect) setNativeControlValue(rangeSelect, '90d')
      if (actorInput) setNativeControlValue(actorInput, 'Carlos')
    })
    expect(host.querySelectorAll('tbody tr[data-audit-row]').length).toBe(2)

    // 再按操作类型 kyb_verification 筛选 -> 精准收敛为 1 条
    const categorySelect = host.querySelector<HTMLSelectElement>('select[name="auditActionType"]')
    await act(async () => {
      if (categorySelect) setNativeControlValue(categorySelect, 'kyb_verification')
    })
    expect(host.querySelectorAll('tbody tr[data-audit-row]').length).toBe(1)

    // 390px 窄屏视口：自动切换为卡片化列表展示，零横向溢出且零 36 位 UUID
    await mountWithIntl(
      'zh-CN',
      h(MembersAuditWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: makeSampleSnapshot(),
        autoFetch: false,
        nowIso: FIXED_NOW_ISO,
        viewportMode: 'mobile',
        auditPageSize: 2,
      }),
    )
    const mobileCards = host.querySelector('[data-slot="audit-mobile-cards"]')
    expect(mobileCards).not.toBeNull()
    expect(mobileCards?.querySelectorAll('[data-audit-card]').length).toBe(2)
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
  })

  it('9. 审计日志受控四步导出闭环：时间范围 -> 数量预览（0 条阻断导出） -> 6 位二次验证 -> 生成中 -> 下载回执（脱敏单号）', async () => {
    const { MembersAuditWorkbench } = await importRouteModule<MembersAuditWorkbenchModule>('members-audit-workbench.tsx')
    const fetchMock = vi.fn()

    // 先传入仅含 60 天前日志的快照：选择 24h 预览时为 0 条，必须阻断进入二次验证且 0 次导出请求
    const oldOnlySnapshot = makeSampleSnapshot({
      auditEvents: [
        {
          id: AUDIT_4_UUID,
          category: 'security_export',
          actionLabel: 'Archived historical audit log',
          actorName: 'Carlos Vega',
          actorEmail: 'carlos.vega@harbor-export.example',
          targetSummary: 'Archive snapshot',
          occurredAtIso: '2026-10-10T07:45:00.000Z',
        },
      ],
    })

    await mountWithIntl(
      'zh-CN',
      h(MembersAuditWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: oldOnlySnapshot,
        autoFetch: false,
        fetchImpl: fetchMock,
        nowIso: FIXED_NOW_ISO,
      }),
    )

    const exportPanel = () => host.querySelector('[data-slot="audit-export-panel"]')
    expect(exportPanel()?.getAttribute('data-export-phase')).toBe('select_range')

    const exportRangeSelect = host.querySelector<HTMLSelectElement>('select[name="exportTimeRange"]')
    const previewBtn = host.querySelector<HTMLButtonElement>('button[data-action="preview-audit-export"]')
    await act(async () => {
      if (exportRangeSelect) setNativeControlValue(exportRangeSelect, '24h')
    })
    await act(async () => previewBtn?.click())

    expect(exportPanel()?.getAttribute('data-export-phase')).toBe('preview_ready')
    expect(host.querySelector('[data-slot="export-zero-blocked"]')).not.toBeNull()
    const openStepUpBtn = () => host.querySelector<HTMLButtonElement>('button[data-action="open-export-stepup"]')
    expect(openStepUpBtn()?.disabled).toBe(true)
    await act(async () => openStepUpBtn()?.click())
    expect(fetchMock).not.toHaveBeenCalled()

    // 切换时间范围为 90d 并重新预览 -> 命中 1 条，允许进入 6 位二次验证
    await act(async () => {
      if (exportRangeSelect) setNativeControlValue(exportRangeSelect, '90d')
    })
    await act(async () => previewBtn?.click())
    expect(host.querySelector('[data-slot="export-zero-blocked"]')).toBeNull()
    expect(openStepUpBtn()?.disabled).toBe(false)

    // 点击进入步骤 3：弹出原生 <dialog> 二次验证
    await act(async () => openStepUpBtn()?.click())
    expect(exportPanel()?.getAttribute('data-export-phase')).toBe('step_up_verify')
    const exportDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog="audit-export-stepup"]')
    expect(exportDialog?.open).toBe(true)
    expect(exportDialog?.getAttribute('role')).toBeNull()
    expect(exportDialog?.getAttribute('aria-modal')).toBeNull()
    expect(exportDialog?.getAttribute('aria-labelledby')).toBeTruthy()

    const codeInput = exportDialog?.querySelector<HTMLInputElement>('input[name="exportStepUpCode"]')
    const confirmExportBtn = exportDialog?.querySelector<HTMLButtonElement>('button[data-action="confirm-export-stepup"]')

    // 非法动态码 -> 拦截且 0 请求
    await act(async () => {
      if (codeInput) setNativeControlValue(codeInput, '99')
    })
    await act(async () => confirmExportBtn?.click())
    expect(fetchMock).not.toHaveBeenCalled()

    // 合法 6 位动态码 -> 进入 generating 生成中状态 -> 完成后进入 completed 并展示脱敏单号下载回执
    let resolveExport: ((res: Response) => void) | null = null
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolvePromise) => {
          resolveExport = resolvePromise
        }),
    )

    await act(async () => {
      if (codeInput) setNativeControlValue(codeInput, '314159')
    })
    await act(async () => {
      confirmExportBtn?.click()
      confirmExportBtn?.click()
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(exportPanel()?.getAttribute('data-export-phase')).toBe('generating')
    expect(host.querySelector('[data-slot="export-generating-status"]')?.getAttribute('aria-busy')).toBe('true')

    await act(async () => {
      resolveExport?.(
        jsonResponse(200, {
          exportId: EXPORT_JOB_UUID,
          recordCount: 1,
          downloadUrl: '/api/settings/members-audit/audit-exports/download?ref=exp_20261217',
          generatedAtIso: FIXED_NOW_ISO,
        }),
      )
    })

    expect(exportPanel()?.getAttribute('data-export-phase')).toBe('completed')
    const receipt = host.querySelector('[data-slot="export-download-receipt"]')
    expect(receipt).not.toBeNull()
    expect(receipt?.textContent ?? '').toContain('EXP-')
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(host.querySelector('[data-action="download-audit-export"]')).not.toBeNull()
  })

  it('10. 403 只读成员隐藏/禁用写操作、500/网络异常保留表单草稿可重试、404/501/503 诚实降级不伪造数据', async () => {
    const { MembersAuditWorkbench } = await importRouteModule<MembersAuditWorkbenchModule>('members-audit-workbench.tsx')

    // 1) 403 只读响应：展示只读权限说明，禁用/隐藏全部写控件
    const fetch403 = vi.fn().mockResolvedValueOnce(
      jsonResponse(403, {
        actorRole: 'viewer',
        members: makeSampleSnapshot().members,
        kyb: { status: 'unsubmitted' },
        auditEvents: makeSampleSnapshot().auditEvents,
      }),
    )
    await mountWithIntl(
      'zh-CN',
      h(MembersAuditWorkbench, {
        locale: 'zh-CN',
        autoFetch: true,
        fetchImpl: fetch403,
        nowIso: FIXED_NOW_ISO,
      }),
    )
    expect(host.querySelector('[data-slot="readonly-permission-notice"]')).not.toBeNull()
    expect(host.querySelector('button[data-action="submit-invite"]')).toBeNull()
    expect(host.querySelector('button[data-action="submit-kyb"]')).toBeNull()
    expect(host.querySelector('button[data-action="preview-audit-export"]')).toBeNull()

    // 2) 500 服务端异常：邀请表单与 KYB 表单均完整保留草稿，支持原位重试成功且不泄露报错 UUID
    const fetch500Then200 = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(500, { message: `internal failure ${TENANT_UUID}` }))
      .mockResolvedValueOnce(
        jsonResponse(201, {
          member: {
            id: '77777777-8888-4999-8aaa-bbbbbbbbbb77',
            name: 'Retry Member',
            email: 'retry.user@harbor-export.example',
            role: 'member',
            status: 'invited',
          },
        }),
      )
      .mockRejectedValueOnce(new Error(`network reset ${OWNER_SELF_UUID}`))
      .mockResolvedValueOnce(
        jsonResponse(200, {
          kyb: {
            status: 'pending_review',
            entityName: '海港重试进出口有限公司',
            registrationNumber: '91330200RETRY888',
            documentNumber: 'DOC-RETRY-001',
            contactName: '林梅',
            contactEmail: 'retry@harbor-export.example',
            submissionReceiptRef: KYB_RECEIPT_UUID,
          },
        }),
      )

    await mountWithIntl(
      'zh-CN',
      h(MembersAuditWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: makeSampleSnapshot(),
        autoFetch: false,
        fetchImpl: fetch500Then200,
        nowIso: FIXED_NOW_ISO,
      }),
    )

    const emailInput = host.querySelector<HTMLInputElement>('input[name="inviteEmail"]')
    const submitInviteBtn = host.querySelector<HTMLButtonElement>('button[data-action="submit-invite"]')
    await act(async () => {
      if (emailInput) setNativeControlValue(emailInput, 'retry.user@harbor-export.example')
    })
    await act(async () => submitInviteBtn?.click())
    expect(host.querySelector('[data-slot="invite-error"]')?.getAttribute('role')).toBe('alert')
    expect(emailInput?.value).toBe('retry.user@harbor-export.example')
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)

    // 重试邀请 -> 201 成功
    await act(async () => submitInviteBtn?.click())
    expect(host.textContent).toContain('Retry Member')

    // KYB 提交遇网络异常保留全部草稿 -> 再次点击提交成功
    await act(async () => {
      const entity = host.querySelector<HTMLInputElement>('input[name="entityName"]')
      const reg = host.querySelector<HTMLInputElement>('input[name="registrationNumber"]')
      if (entity) setNativeControlValue(entity, '海港重试进出口有限公司')
      if (reg) setNativeControlValue(reg, '91330200RETRY888')
    })
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="kyb-next-step"]')?.click())
    await act(async () => {
      const doc = host.querySelector<HTMLInputElement>('input[name="documentNumber"]')
      if (doc) setNativeControlValue(doc, 'DOC-RETRY-001')
    })
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="kyb-next-step"]')?.click())
    await act(async () => {
      const cname = host.querySelector<HTMLInputElement>('input[name="contactName"]')
      const cemail = host.querySelector<HTMLInputElement>('input[name="contactEmail"]')
      if (cname) setNativeControlValue(cname, '林梅')
      if (cemail) setNativeControlValue(cemail, 'retry@harbor-export.example')
    })
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="submit-kyb"]')?.click())
    expect(host.querySelector('[data-slot="kyb-error"]')?.getAttribute('role')).toBe('alert')
    expect(host.querySelector<HTMLInputElement>('input[name="contactEmail"]')?.value).toBe('retry@harbor-export.example')

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="submit-kyb"]')?.click())
    expect(host.querySelector('[data-slot="kyb-status-badge"]')?.getAttribute('data-kyb-status')).toBe('pending_review')

    // 3) 501 / 503 / 404 未接入或维护态：诚实降级不伪造任何假成员或假日志
    for (const status of [404, 501, 503]) {
      const fetchDegraded = vi.fn().mockResolvedValueOnce(jsonResponse(status, { code: 'UNAVAILABLE' }))
      await mountWithIntl(
        'zh-CN',
        h(MembersAuditWorkbench, {
          locale: 'zh-CN',
          autoFetch: true,
          fetchImpl: fetchDegraded,
          nowIso: FIXED_NOW_ISO,
        }),
      )
      expect(host.querySelector('[data-slot="service-degraded-notice"]')).not.toBeNull()
      expect(host.querySelectorAll('[data-member-row]').length).toBe(0)
      expect(host.querySelectorAll('[data-audit-row]').length).toBe(0)
    }
  })

  it('11. 英文双语零中文残留、全工作台 36 位 UUID 零泄露与全部交互控件 min-h-11（>=44px）触控高度校验', async () => {
    const { MembersAuditWorkbench } = await importRouteModule<MembersAuditWorkbenchModule>('members-audit-workbench.tsx')

    await mountWithIntl(
      'en',
      h(MembersAuditWorkbench, {
        locale: 'en',
        initialSnapshot: makeSampleSnapshot({
          kyb: {
            status: 'rejected',
            entityName: 'Harbor Precision Ltd.',
            registrationNumber: 'REG-2026-EN',
            documentNumber: 'CERT-2026-EN',
            contactName: 'Lin Mei',
            contactEmail: 'compliance@harbor-export.example',
            rejectionReason: `Registration scan unclear for dossier ${KYB_RECEIPT_UUID}`,
          },
        }),
        autoFetch: false,
        nowIso: FIXED_NOW_ISO,
        viewportMode: 'desktop',
      }),
    )

    const renderedText = host.textContent ?? ''
    expect(renderedText).not.toMatch(/[\u4e00-\u9fff]/)
    expect(renderedText).not.toMatch(RAW_UUID_RE)

    const rootEl = host.querySelector<HTMLElement>('[data-workbench="members-audit"]')
    expect(rootEl?.className).toContain('min-w-0')

    const controls = host.querySelectorAll<HTMLElement>('button, select, input')
    expect(controls.length).toBeGreaterThan(10)
    for (const ctrl of controls) {
      expect(ctrl.className, `交互控件 ${ctrl.tagName} 必须包含 min-h-11`).toContain('min-h-11')
    }
  })

  it('12. RSC page.tsx 会话守卫与演示租户提示、loading.tsx 骨架屏及 error.tsx 安全错误边界全闭环', async () => {
    const pageMod = await importRouteModule<RoutePageModule>('page.tsx')
    const loadingMod = await importRouteModule<{ readonly default: ComponentType }>('loading.tsx')
    const errorMod = await importRouteModule<{ readonly default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')

    // 1) 未开通本地演示会话 -> 渲染 LocalDemoNotice
    requireSessionMock.mockResolvedValueOnce({ tenantId: TENANT_UUID, userId: OWNER_SELF_UUID })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoTree = await pageMod.default()
    await mountWithIntl('zh-CN', demoTree)
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)

    // 2) 正常已登录会话 -> 渲染工作台且不向 DOM 透传原始 36 位会话 UUID
    const fetchReady = vi.fn().mockResolvedValueOnce(jsonResponse(200, makeSampleSnapshot()))
    vi.stubGlobal('fetch', fetchReady)
    requireSessionMock.mockResolvedValueOnce({ tenantId: TENANT_UUID, userId: OWNER_SELF_UUID })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(false)
    const liveTree = await pageMod.default()
    await mountWithIntl('en', liveTree)
    expect(host.querySelector('[data-workbench="members-audit"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)

    // 3) loading.tsx -> aria-busy + motion-reduce:animate-none 且不重复渲染 <main>
    await mountWithIntl('zh-CN', h(loadingMod.default))
    const loadingRegion = host.querySelector('[data-route-state="loading"]')
    expect(loadingRegion?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    // 4) error.tsx -> role="alert" + min-h-11 重试调用 reset() 且不泄露原始敏感堆栈信息
    const resetFn = vi.fn()
    const internalErr = Object.assign(new Error(`FATAL internal database node timeout ${TENANT_UUID}`), {
      digest: 'ERR_MA_2026',
    })
    await mountWithIntl('zh-CN', h(errorMod.default, { error: internalErr, reset: resetFn }))
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toContain('FATAL internal database')
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(resetFn).toHaveBeenCalledTimes(1)
  })
})
