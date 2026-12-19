// @vitest-environment happy-dom
// ADM-MEMBER-OFFBOARD-UI（J2-03 测试先行与一次性锁定 · UI-DX-12 / P1）：
// 1. 独占目录 apps/admin/src/app/team/member-offboard/** 完备性、纯同构模型零 'use client'、Tokens v2 零硬编码色值/零 100vw、
//    原生 <dialog> + showModal() + aria-labelledby 零冗余 role="dialog"/aria-modal、中英双语键集 100% 递归对称与零内部规格编号泄露；
// 2. 待离任成员未完询盘与跟进事项核对（GET /api/members 与 GET /api/members/:id/open-work），显式展示并承诺
//    「移交接手人后严格保留原首次响应截止时间，不重新起算」，移交请求载荷与完成回执 1:1 严格保留原首次响应截止时刻；
// 3. 合格接手人严格筛选：仅列出同工作区在职（active）、非待离任本人、且具备询盘跟进处理权限的成员
//    （viewer 只读、已离任成员、无询盘权限角色及待离任本人一律排除在下拉选项之外）；
// 4. 提交 POST /api/members/:id/offboard（携带 expectedVersion 乐观锁与接手人标识）前强制经原生 <dialog> 二次确认与 6 位动态码验证
//    （取消或未填/填错动态码时 0 写请求发出），成功后立即吊销全部活跃会话并展示正式交接回执；
// 5. 状态矩阵全闭环：start -> check_open_work -> completed_receipt、stale_conflict（409 提示「待移交事项已发生变化，请重新核对最新清单后再提交」并拉取最新快照）、
//    cancelled_kept（取消后在职资格不变且 0 离任请求）、forbidden_deny（非 owner 或 403 无权提示且严格 0 提交按钮）、
//    already_offboarded_readonly（已离任历史成员只读归档）及 501/500 诚实降级重试态；
// 6. RSC page.tsx / loading.tsx / error.tsx 边界、min-h-11（>=44px）触控高度、1440 桌面表格 + 390 移动卡片零横向溢出与 36 位 UUID 全量脱敏。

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
const ROUTE_DIR = resolve(HERE, '../src/app/team/member-offboard')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

type OffboardMemberRole = 'owner' | 'admin' | 'sales' | 'member' | 'editor' | 'finance' | 'viewer'
type OffboardMemberStatus = 'active' | 'offboarded'
type OpenWorkKind = 'inquiry' | 'followup'
type OffboardWorkflowState =
  | 'start'
  | 'check_open_work'
  | 'completed_receipt'
  | 'stale_conflict'
  | 'cancelled_kept'
  | 'forbidden_deny'
  | 'already_offboarded_readonly'
  | 'degraded_501'
  | 'error_500'

interface OffboardMemberInput {
  readonly id: string
  readonly displayName?: string | null
  readonly name?: string | null
  readonly email: string
  readonly role: OffboardMemberRole | string
  readonly status?: OffboardMemberStatus | string | null
  readonly version?: number | null
  readonly workspaceId?: string | null
  readonly canHandleInquiries?: boolean | null
  readonly permissions?: readonly string[] | null
  readonly openInquiryCount?: number | null
  readonly isCurrentUser?: boolean | null
  readonly offboardedAtIso?: string | null
  readonly handoffAssigneeName?: string | null
  readonly handoffAssigneeEmail?: string | null
  readonly archivedTransferredCount?: number | null
  readonly sessionsRevoked?: boolean | null
}

interface NormalizedOffboardMember {
  readonly id: string
  readonly shortRef: string
  readonly displayName: string
  readonly email: string
  readonly role: OffboardMemberRole
  readonly status: OffboardMemberStatus
  readonly version: number
  readonly workspaceId: string | null
  readonly canHandleInquiries: boolean
  readonly openInquiryCount: number | null
  readonly isCurrentUser: boolean
  readonly offboardedAtIso: string | null
  readonly handoffAssigneeName: string | null
  readonly handoffAssigneeEmail: string | null
  readonly archivedTransferredCount: number
  readonly sessionsRevoked: boolean
}

interface OpenWorkItemInput {
  readonly id: string
  readonly kind?: OpenWorkKind | string | null
  readonly buyerName: string
  readonly buyerCompany?: string | null
  readonly subject: string
  readonly firstResponseDeadlineIso: string
}

interface NormalizedOpenWorkItem {
  readonly id: string
  readonly shortRef: string
  readonly kind: OpenWorkKind
  readonly buyerName: string
  readonly buyerCompany: string | null
  readonly subject: string
  readonly firstResponseDeadlineIso: string
}

interface OpenWorkSnapshotInput {
  readonly memberId?: string | null
  readonly expectedVersion?: number | null
  readonly items?: readonly OpenWorkItemInput[] | null
}

interface OffboardWorkspaceSnapshotInput {
  readonly actorRole?: OffboardMemberRole | string | null
  readonly actorMemberId?: string | null
  readonly workspaceId?: string | null
  readonly members?: readonly OffboardMemberInput[] | null
}

interface NormalizedOffboardWorkspaceSnapshot {
  readonly actorRole: OffboardMemberRole
  readonly actorMemberShortRef: string | null
  readonly workspaceId: string | null
  readonly canOffboardMembers: boolean
  readonly members: readonly NormalizedOffboardMember[]
}

interface PreservedDeadlineEntry {
  readonly workItemId: string
  readonly firstResponseDeadlineIso: string
}

interface OffboardSubmissionPayload {
  readonly assigneeMemberId: string
  readonly expectedVersion: number
  readonly verificationCode: string
  readonly preserveFirstResponseDeadline: true
  readonly preservedDeadlines: readonly PreservedDeadlineEntry[]
}

interface VerifiedTransferredDeadlineItem {
  readonly shortRef: string
  readonly kind: OpenWorkKind
  readonly buyerName: string
  readonly subject: string
  readonly originalFirstResponseDeadlineIso: string
  readonly transferredFirstResponseDeadlineIso: string
  readonly deadlinePreservedExact: boolean
}

interface NormalizedOffboardReceipt {
  readonly receiptShortRef: string
  readonly departingMemberShortRef: string
  readonly departingMemberName: string
  readonly departingMemberEmail: string
  readonly assigneeShortRef: string
  readonly assigneeName: string
  readonly assigneeEmail: string
  readonly offboardedAtIso: string
  readonly sessionsRevoked: boolean
  readonly revokedSessionCount: number
  readonly allDeadlinesPreserved: boolean
  readonly transferredItems: readonly VerifiedTransferredDeadlineItem[]
}

interface MemberOffboardModelModule {
  readonly OFFBOARD_WORKFLOW_STATES: readonly OffboardWorkflowState[]
  readonly MEMBER_OFFBOARD_ENDPOINTS: {
    readonly members: string
    readonly openWork: (memberId: string) => string
    readonly offboard: (memberId: string) => string
  }
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: 'MBR' | 'INQ' | 'FLW' | 'RCP' | 'WSP' | 'REF') => string
  readonly toShortOffboardRef: (rawId: string, prefix?: 'MBR' | 'INQ' | 'FLW' | 'RCP' | 'WSP' | 'REF') => string
  readonly buildOffboardScopeKey: (tenantId: string, userId: string, locale: string) => string
  readonly normalizeOffboardRole: (raw: string | null | undefined) => OffboardMemberRole
  readonly normalizeMemberStatus: (raw: string | null | undefined) => OffboardMemberStatus
  readonly canActorOffboardMembers: (actorRole: string | null | undefined, forbidden403?: boolean) => boolean
  readonly hasInquiryFollowupPermission: (input: {
    readonly role: OffboardMemberRole
    readonly canHandleInquiries?: boolean | null
    readonly permissions?: readonly string[] | null
  }) => boolean
  readonly normalizeOffboardWorkspaceSnapshot: (input: OffboardWorkspaceSnapshotInput) => NormalizedOffboardWorkspaceSnapshot
  readonly normalizeOpenWorkSnapshot: (input: OpenWorkSnapshotInput) => {
    readonly memberShortRef: string | null
    readonly expectedVersion: number | null
    readonly items: readonly NormalizedOpenWorkItem[]
  }
  readonly filterEligibleAssignees: (params: {
    readonly members: readonly NormalizedOffboardMember[]
    readonly departingMemberId: string
    readonly workspaceId?: string | null
  }) => readonly NormalizedOffboardMember[]
  readonly validateSixDigitDynamicCode: (rawCode: string) => boolean
  readonly buildOffboardSubmissionPayload: (params: {
    readonly assigneeMemberId: string
    readonly expectedVersion: number
    readonly verificationCode: string
    readonly openWorkItems: readonly NormalizedOpenWorkItem[]
  }) => OffboardSubmissionPayload
  readonly normalizeOffboardReceipt: (params: {
    readonly response: Record<string, unknown> | null
    readonly departingMember: NormalizedOffboardMember
    readonly assignee: NormalizedOffboardMember
    readonly originalOpenWorkItems: readonly NormalizedOpenWorkItem[]
    readonly nowIso?: string
  }) => NormalizedOffboardReceipt
}

interface MemberOffboardWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialSnapshot?: OffboardWorkspaceSnapshotInput | null
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly nowMs?: number
}

interface MemberOffboardWorkbenchModule {
  readonly MemberOffboardWorkbench: ComponentType<MemberOffboardWorkbenchProps>
}

interface MemberOffboardPageModule {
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

const FIXED_NOW_MS = Date.parse('2026-12-17T15:00:00.000Z')
const WORKSPACE_A_ID = 'aaaaaaaa-1111-4222-8333-444444444400'
const OTHER_WORKSPACE_ID = 'bbbbbbbb-1111-4222-8333-444444444499'
const OWNER_ID = '11111111-2222-4333-8444-555555555511'
const ADMIN_ID = '22222222-3333-4444-8555-666666666622'
const DEPARTING_SALES_ID = '33333333-4444-4555-8666-777777777733'
const PEER_SALES_ID = '44444444-5555-4666-8777-888888888844'
const VIEWER_ID = '55555555-6666-4777-8888-999999999955'
const FINANCE_NO_INQ_ID = '66666666-7777-4888-8999-aaaaaaaaaa66'
const OLD_OFFBOARDED_ID = '77777777-8888-4999-8aaa-bbbbbbbbbb77'
const CROSS_WORKSPACE_SALES_ID = '88888888-9999-4aaa-8bbb-cccccccccc88'

const INQUIRY_1_ID = '99999999-aaaa-4bbb-8ccc-dddddddddd01'
const FOLLOWUP_2_ID = '99999999-aaaa-4bbb-8ccc-dddddddddd02'
const INQUIRY_3_ID = '99999999-aaaa-4bbb-8ccc-dddddddddd03'
const RECEIPT_ID = 'cccccccc-dddd-4eee-8fff-111111111199'

const DEADLINE_1_ISO = '2026-12-18T02:30:00.000Z'
const DEADLINE_2_ISO = '2026-12-18T06:45:00.000Z'
const DEADLINE_3_ISO = '2026-12-18T09:15:00.000Z'

function makeWorkspaceSnapshot(overrides?: Partial<OffboardWorkspaceSnapshotInput>): OffboardWorkspaceSnapshotInput {
  return {
    actorRole: 'owner',
    actorMemberId: OWNER_ID,
    workspaceId: WORKSPACE_A_ID,
    members: [
      {
        id: OWNER_ID,
        displayName: 'Lin Wei',
        email: 'lin.wei@harbor-export.example',
        role: 'owner',
        status: 'active',
        version: 2,
        workspaceId: WORKSPACE_A_ID,
        isCurrentUser: true,
        openInquiryCount: 1,
      },
      {
        id: ADMIN_ID,
        displayName: 'Sarah Chen',
        email: 'sarah.chen@harbor-export.example',
        role: 'admin',
        status: 'active',
        version: 3,
        workspaceId: WORKSPACE_A_ID,
        openInquiryCount: 3,
      },
      {
        id: DEPARTING_SALES_ID,
        displayName: 'Marco Silva',
        email: 'marco.silva@harbor-export.example',
        role: 'sales',
        status: 'active',
        version: 4,
        workspaceId: WORKSPACE_A_ID,
        openInquiryCount: 2,
      },
      {
        id: PEER_SALES_ID,
        displayName: 'Nadia Haddad',
        email: 'nadia.haddad@harbor-export.example',
        role: 'sales',
        status: 'active',
        version: 1,
        workspaceId: WORKSPACE_A_ID,
        openInquiryCount: 0,
      },
      {
        id: VIEWER_ID,
        displayName: 'Elena Rossi',
        email: 'elena.rossi@harbor-export.example',
        role: 'viewer',
        status: 'active',
        version: 1,
        workspaceId: WORKSPACE_A_ID,
        openInquiryCount: 0,
      },
      {
        id: FINANCE_NO_INQ_ID,
        displayName: 'Kenji Sato',
        email: 'kenji.sato@harbor-export.example',
        role: 'finance',
        status: 'active',
        version: 1,
        workspaceId: WORKSPACE_A_ID,
        canHandleInquiries: false,
        openInquiryCount: 0,
      },
      {
        id: OLD_OFFBOARDED_ID,
        displayName: 'David Park',
        email: 'david.park@harbor-export.example',
        role: 'sales',
        status: 'offboarded',
        version: 5,
        workspaceId: WORKSPACE_A_ID,
        offboardedAtIso: '2026-11-20T08:00:00.000Z',
        handoffAssigneeName: 'Sarah Chen',
        handoffAssigneeEmail: 'sarah.chen@harbor-export.example',
        archivedTransferredCount: 4,
        sessionsRevoked: true,
      },
      {
        id: CROSS_WORKSPACE_SALES_ID,
        displayName: 'External Rep',
        email: 'external.rep@other-tenant.example',
        role: 'sales',
        status: 'active',
        version: 1,
        workspaceId: OTHER_WORKSPACE_ID,
      },
    ],
    ...overrides,
  }
}

function makeOpenWorkSnapshot(overrides?: Partial<OpenWorkSnapshotInput>): OpenWorkSnapshotInput {
  return {
    memberId: DEPARTING_SALES_ID,
    expectedVersion: 4,
    items: [
      {
        id: INQUIRY_1_ID,
        kind: 'inquiry',
        buyerName: 'Nordic Hardware GmbH',
        buyerCompany: 'Nordic Hardware GmbH',
        subject: '304 Stainless Fastener Annual RFQ',
        firstResponseDeadlineIso: DEADLINE_1_ISO,
      },
      {
        id: FOLLOWUP_2_ID,
        kind: 'followup',
        buyerName: 'BrightHome Supply Ltd',
        buyerCompany: 'BrightHome Supply Ltd',
        subject: 'Custom Packaging MOQ & Sample Confirmation',
        firstResponseDeadlineIso: DEADLINE_2_ISO,
      },
    ],
    ...overrides,
  }
}

describe('ADM-MEMBER-OFFBOARD-UI · 成员离任交接、原首响截止时间保留与即时会话吊销工作台', () => {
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

  it('1. 独占目录契约、Tokens v2 零硬编码色值、原生 <dialog> 无冗余 ARIA、双语 100% 递归对称与零内部规格代号泄露', () => {
    const expectedFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'member-offboard-model.ts',
      'member-offboard-confirm-dialog.tsx',
      'member-offboard-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const rel of expectedFiles) {
      expect(existsSync(join(ROUTE_DIR, rel)), `缺少必需文件 ${rel}`).toBe(true)
    }

    const modelSrc = readFileSync(join(ROUTE_DIR, 'member-offboard-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    for (const clientFile of ['error.tsx', 'member-offboard-confirm-dialog.tsx', 'member-offboard-workbench.tsx']) {
      const src = readFileSync(join(ROUTE_DIR, clientFile), 'utf8').trimStart()
      expect(src, `${clientFile} 必须声明 'use client'`).toMatch(/^['"]use client['"]/)
    }

    const dialogSrc = readFileSync(join(ROUTE_DIR, 'member-offboard-confirm-dialog.tsx'), 'utf8')
    expect(dialogSrc).toContain('<dialog')
    expect(dialogSrc).toContain('showModal')
    expect(dialogSrc).toContain('aria-labelledby')
    expect(dialogSrc).toContain('one-time-code')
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
    expect(Object.keys(zhFlat).length).toBeGreaterThan(45)

    // 显式核验中文红线承诺文案与 409 冲突文案存在于消息字典
    const allZhText = Object.values(zhFlat).join('\n')
    expect(allZhText).toContain('移交接手人后严格保留原首次响应截止时间，不重新起算')
    expect(allZhText).toContain('待移交事项已发生变化，请重新核对最新清单后再提交')

    const forbiddenLeakRe =
      /\b(?:UI-DX-\d+[a-z]?|UI-DK-\d+[a-z]?|UI-AU-\d+|ADM-[A-Z0-9-]+|A[1-6]-\d+|B\d?-\d+|C9-\d+|D18|OX01|F01|L09|L12|O11|I1|I3|R[123])\b|不展示写死假数|本地预览模拟|就绪（模拟）|本地接管演练|本地草稿演练|绝不展示虚构成功率|原型演示|模拟/
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `en:${k} 不可为空`).not.toBe('')
      expect(v, `en:${k} 不可残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `en:${k} 不可泄露内部规格或画框编号`).not.toMatch(forbiddenLeakRe)
    }
    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `zh-CN:${k} 不可为空`).not.toBe('')
      expect(v, `zh-CN:${k} 不可泄露内部规格或画框编号`).not.toMatch(forbiddenLeakRe)
    }
  })

  it('2. 纯领域模型：合格接手人严格筛选、所有者权限守卫、6 位动态码校验、原首响截止时间保留载荷/回执对比与 36 位 UUID 脱敏', async () => {
    const model = await importRouteModule<MemberOffboardModelModule>('member-offboard-model.ts')

    expect(model.MEMBER_OFFBOARD_ENDPOINTS.members).toBe('/api/members')
    expect(model.MEMBER_OFFBOARD_ENDPOINTS.openWork(DEPARTING_SALES_ID)).toBe(`/api/members/${DEPARTING_SALES_ID}/open-work`)
    expect(model.MEMBER_OFFBOARD_ENDPOINTS.offboard(DEPARTING_SALES_ID)).toBe(`/api/members/${DEPARTING_SALES_ID}/offboard`)

    // 仅工作区 owner 允许执行离任交接
    expect(model.canActorOffboardMembers('owner', false)).toBe(true)
    expect(model.canActorOffboardMembers('OWNER', false)).toBe(true)
    expect(model.canActorOffboardMembers('owner', true)).toBe(false)
    for (const nonOwner of ['admin', 'sales', 'member', 'editor', 'finance', 'viewer']) {
      expect(model.canActorOffboardMembers(nonOwner, false)).toBe(false)
    }

    // 合格接手人严格筛选：仅同工作区 + active + 非本人 + 具备询盘处理权限（排除 viewer、已离任、无询盘权限 finance、跨工作区及待离任本人）
    const snapshot = model.normalizeOffboardWorkspaceSnapshot(makeWorkspaceSnapshot())
    const eligible = model.filterEligibleAssignees({
      members: snapshot.members,
      departingMemberId: DEPARTING_SALES_ID,
      workspaceId: snapshot.workspaceId,
    })
    expect(eligible.map((m) => m.id)).toEqual([OWNER_ID, ADMIN_ID, PEER_SALES_ID])
    expect(eligible.some((m) => m.role === 'viewer')).toBe(false)
    expect(eligible.some((m) => m.status !== 'active')).toBe(false)
    expect(eligible.some((m) => m.id === DEPARTING_SALES_ID)).toBe(false)
    expect(eligible.some((m) => m.id === FINANCE_NO_INQ_ID)).toBe(false)
    expect(eligible.some((m) => m.id === CROSS_WORKSPACE_SALES_ID)).toBe(false)

    // 即使后端误传 viewer 的 canHandleInquiries=true，模型层也强制拦截 viewer
    expect(model.hasInquiryFollowupPermission({ role: 'viewer', canHandleInquiries: true, permissions: ['inquiry.reply'] })).toBe(false)
    expect(model.hasInquiryFollowupPermission({ role: 'finance', permissions: ['inquiry.reply'] })).toBe(true)

    // 6 位动态码校验（保留前导 0，拒绝非 6 位纯数字）
    expect(model.validateSixDigitDynamicCode('042819')).toBe(true)
    expect(model.validateSixDigitDynamicCode(' 908172 ')).toBe(true)
    expect(model.validateSixDigitDynamicCode('')).toBe(false)
    expect(model.validateSixDigitDynamicCode('12345')).toBe(false)
    expect(model.validateSixDigitDynamicCode('1234567')).toBe(false)
    expect(model.validateSixDigitDynamicCode('12ab56')).toBe(false)

    // 载荷构建与回执原首次响应截止时间 1:1 严格一致性校验
    const openWork = model.normalizeOpenWorkSnapshot(makeOpenWorkSnapshot())
    const payload = model.buildOffboardSubmissionPayload({
      assigneeMemberId: PEER_SALES_ID,
      expectedVersion: 4,
      verificationCode: '042819',
      openWorkItems: openWork.items,
    })
    expect(payload).toEqual({
      assigneeMemberId: PEER_SALES_ID,
      expectedVersion: 4,
      verificationCode: '042819',
      preserveFirstResponseDeadline: true,
      preservedDeadlines: [
        { workItemId: INQUIRY_1_ID, firstResponseDeadlineIso: DEADLINE_1_ISO },
        { workItemId: FOLLOWUP_2_ID, firstResponseDeadlineIso: DEADLINE_2_ISO },
      ],
    })

    const departingMember = snapshot.members.find((m) => m.id === DEPARTING_SALES_ID)
    const assigneeMember = snapshot.members.find((m) => m.id === PEER_SALES_ID)
    if (!departingMember || !assigneeMember) throw new Error('missing fixture members')
    const receipt = model.normalizeOffboardReceipt({
      response: {
        receiptId: RECEIPT_ID,
        offboardedAtIso: '2026-12-17T15:02:00.000Z',
        sessionsRevoked: true,
        revokedSessionCount: 3,
        transferredItems: [
          { id: INQUIRY_1_ID, firstResponseDeadlineIso: DEADLINE_1_ISO },
          { id: FOLLOWUP_2_ID, firstResponseDeadlineIso: DEADLINE_2_ISO },
        ],
      },
      departingMember,
      assignee: assigneeMember,
      originalOpenWorkItems: openWork.items,
    })
    expect(receipt.sessionsRevoked).toBe(true)
    expect(receipt.revokedSessionCount).toBe(3)
    expect(receipt.allDeadlinesPreserved).toBe(true)
    expect(receipt.transferredItems.map((i) => i.originalFirstResponseDeadlineIso)).toEqual([DEADLINE_1_ISO, DEADLINE_2_ISO])
    expect(receipt.transferredItems.map((i) => i.transferredFirstResponseDeadlineIso)).toEqual([DEADLINE_1_ISO, DEADLINE_2_ISO])
    expect(model.containsRawUuid(JSON.stringify(receipt))).toBe(false)
  })

  it('3. RSC page.tsx、loading.tsx 与 error.tsx 路由边界守卫（requireSession、LocalDemoNotice、aria-busy、reset 重试与零敏感堆栈泄露）', async () => {
    const pageMod = await importRouteModule<MemberOffboardPageModule>('page.tsx')
    const loadingMod = await importRouteModule<{ default: () => Promise<ReactElement> }>('loading.tsx')
    const errorMod = await importRouteModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')

    // 1) loading.tsx
    const loadingEl = await loadingMod.default()
    await mountWithIntl('zh-CN', loadingEl)
    const loadingRegion = host.querySelector('[data-route-state="loading"]')
    expect(loadingRegion).not.toBeNull()
    expect(loadingRegion?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    // 2) error.tsx（绝不泄露数据库凭据、堆栈与 36 位 UUID）
    const resetFn = vi.fn()
    const leakyErr = Object.assign(new Error(`FATAL postgres://admin:secret@db.internal/app member=${OWNER_ID}`), {
      digest: OWNER_ID,
      stack: 'Error: secret-stack\n    at /srv/internal/offboard.ts:88:12',
    })
    await mountWithIntl('en', h(errorMod.default, { error: leakyErr, reset: resetFn }))
    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('main')).toBeNull()
    const errText = host.textContent ?? ''
    expect(errText).not.toContain('postgres://')
    expect(errText).not.toContain('secret-stack')
    expect(errText).not.toMatch(RAW_UUID_RE)
    expect(errText).not.toMatch(/[\u4e00-\u9fff]/)

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(resetFn).toHaveBeenCalledTimes(1)
    expect(host.querySelector('a[data-route-action="home"]')?.getAttribute('href')).toBe('/settings')

    // 3) page.tsx（未开通本地演示租户返回 LocalDemoNotice；正常租户包裹 AppShell）
    requireSessionMock.mockResolvedValue({ tenantId: WORKSPACE_A_ID, userId: OWNER_ID })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoTree = await pageMod.default()
    await mountWithIntl('zh-CN', demoTree)
    expect(requireSessionMock).toHaveBeenCalled()
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
  })

  it('4. 主链路闭环：start -> check_open_work（原首响截止时间防重置展示 + 合格接手人严格筛选）-> 原生 <dialog> 6 位动态码验证 -> completed_receipt（即时会话吊销 + 截止时间 1:1 一致）', async () => {
    const { MemberOffboardWorkbench } = await importRouteModule<MemberOffboardWorkbenchModule>('member-offboard-workbench.tsx')
    const model = await importRouteModule<MemberOffboardModelModule>('member-offboard-model.ts')

    const departingShortRef = model.toShortOffboardRef(DEPARTING_SALES_ID, 'MBR')
    const peerSalesShortRef = model.toShortOffboardRef(PEER_SALES_ID, 'MBR')
    const ownerShortRef = model.toShortOffboardRef(OWNER_ID, 'MBR')
    const adminShortRef = model.toShortOffboardRef(ADMIN_ID, 'MBR')
    const viewerShortRef = model.toShortOffboardRef(VIEWER_ID, 'MBR')
    const financeShortRef = model.toShortOffboardRef(FINANCE_NO_INQ_ID, 'MBR')
    const oldOffboardedShortRef = model.toShortOffboardRef(OLD_OFFBOARDED_ID, 'MBR')

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (method === 'GET' && url === '/api/members') {
        return jsonResponse(200, makeWorkspaceSnapshot())
      }
      if (method === 'GET' && url === `/api/members/${DEPARTING_SALES_ID}/open-work`) {
        return jsonResponse(200, makeOpenWorkSnapshot())
      }
      if (method === 'POST' && url === `/api/members/${DEPARTING_SALES_ID}/offboard`) {
        return jsonResponse(200, {
          receiptId: RECEIPT_ID,
          memberId: DEPARTING_SALES_ID,
          assigneeMemberId: PEER_SALES_ID,
          offboardedAtIso: '2026-12-17T15:05:00.000Z',
          sessionsRevoked: true,
          revokedSessionCount: 2,
          newVersion: 5,
          transferredItems: [
            {
              id: INQUIRY_1_ID,
              kind: 'inquiry',
              buyerName: 'Nordic Hardware GmbH',
              subject: '304 Stainless Fastener Annual RFQ',
              firstResponseDeadlineIso: DEADLINE_1_ISO,
            },
            {
              id: FOLLOWUP_2_ID,
              kind: 'followup',
              buyerName: 'BrightHome Supply Ltd',
              subject: 'Custom Packaging MOQ & Sample Confirmation',
              firstResponseDeadlineIso: DEADLINE_2_ISO,
            },
          ],
        })
      }
      return jsonResponse(404, { code: 'NOT_FOUND' })
    })
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl('zh-CN', h(MemberOffboardWorkbench, { locale: 'zh-CN', autoFetch: true, viewportMode: 'desktop', nowMs: FIXED_NOW_MS }))

    // 初始 start 态已读取 GET /api/members，全页零原始 UUID
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe('/api/members')
    expect(host.querySelector('[data-offboard-state="start"]')).not.toBeNull()
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // 选择待离任成员 Marco Silva -> 拉取 GET /api/members/:id/open-work 进入 check_open_work
    const selectBtn = host.querySelector<HTMLButtonElement>(`button[data-select-departing="${departingShortRef}"]`)
    expect(selectBtn).not.toBeNull()
    await act(async () => selectBtn?.click())

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect((fetchMock.mock.calls[1] as [string])[0]).toBe(`/api/members/${DEPARTING_SALES_ID}/open-work`)
    expect(host.querySelector('[data-offboard-state="check_open_work"]')).not.toBeNull()

    // 显式展示原首次响应截止时间不重置红线承诺与 2 条未完事项原截止时间
    const slaBanner = host.querySelector('[data-sla-preservation-banner="true"]')
    expect(slaBanner?.textContent).toContain('移交接手人后严格保留原首次响应截止时间，不重新起算')
    const workItems = host.querySelectorAll('[data-open-work-item]')
    expect(workItems.length).toBeGreaterThanOrEqual(2)
    const renderedDeadlines = Array.from(host.querySelectorAll('[data-original-deadline]')).map((el) => el.getAttribute('data-original-deadline'))
    expect(renderedDeadlines).toContain(DEADLINE_1_ISO)
    expect(renderedDeadlines).toContain(DEADLINE_2_ISO)

    // 接手人下拉选择器严格只包含合格成员（owner、admin、peer sales），严格排除本人、viewer、无询盘权限 finance、已离任成员与跨工作区成员
    const assigneeSelect = host.querySelector<HTMLSelectElement>('select[data-assignee-select="true"]')
    expect(assigneeSelect).not.toBeNull()
    const optionValues = Array.from(assigneeSelect?.options ?? [])
      .map((o) => o.value)
      .filter((v) => v !== '')
    expect(optionValues).toEqual([ownerShortRef, adminShortRef, peerSalesShortRef])
    expect(optionValues).not.toContain(departingShortRef)
    expect(optionValues).not.toContain(viewerShortRef)
    expect(optionValues).not.toContain(financeShortRef)
    expect(optionValues).not.toContain(oldOffboardedShortRef)

    // 未选接手人直接点击提交 -> 行内无障碍报错（aria-invalid="true" + role="alert"），弹窗不打开，0 写请求
    const openDialogSubmitBtn = host.querySelector<HTMLButtonElement>('button[data-offboard-submit="true"]')
    expect(assigneeSelect?.getAttribute('aria-invalid')).toBe('false')
    await act(async () => openDialogSubmitBtn?.click())
    expect(assigneeSelect?.getAttribute('aria-invalid')).toBe('true')
    expect(host.querySelector('[data-assignee-error="true"]')?.getAttribute('role')).toBe('alert')
    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="confirm-member-offboard"]')
    expect(dialog?.open).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // 选择合格接手人 Nadia Haddad 并点击提交 -> 打开原生 <dialog> 二次确认 + 6 位动态码验证
    await act(async () => {
      if (assigneeSelect) setNativeInputValue(assigneeSelect, peerSalesShortRef)
    })
    expect(assigneeSelect?.getAttribute('aria-invalid')).toBe('false')
    await act(async () => openDialogSubmitBtn?.click())

    expect(dialog?.open).toBe(true)
    expect(dialog?.getAttribute('role')).toBeNull()
    expect(dialog?.getAttribute('aria-modal')).toBeNull()
    const titleId = dialog?.getAttribute('aria-labelledby')
    expect(titleId).toBeTruthy()
    expect(titleId ? host.querySelector(`#${CSS.escape(titleId)}`)?.textContent : '').toBeTruthy()

    // 弹窗内未填动态码或填错（5 位数字）点击确认 -> 拦截且 0 写请求发出
    const codeInput = dialog?.querySelector<HTMLInputElement>('input[data-stepup-code-input="true"]')
    const dialogConfirmBtn = dialog?.querySelector<HTMLButtonElement>('button[data-dialog-confirm="true"]')
    expect(codeInput?.getAttribute('aria-invalid')).toBe('false')

    await act(async () => dialogConfirmBtn?.click())
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(codeInput?.getAttribute('aria-invalid')).toBe('true')
    expect(dialog?.querySelector('[data-stepup-code-error="true"]')?.getAttribute('role')).toBe('alert')

    await act(async () => {
      if (codeInput) setNativeInputValue(codeInput, '12345')
    })
    await act(async () => dialogConfirmBtn?.click())
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(codeInput?.getAttribute('aria-invalid')).toBe('true')

    // 输入有效 6 位动态码（含前导 0）并确认 -> POST /api/members/:id/offboard
    await act(async () => {
      if (codeInput) setNativeInputValue(codeInput, '042819')
    })
    expect(codeInput?.getAttribute('aria-invalid')).toBe('false')
    await act(async () => dialogConfirmBtn?.click())

    expect(fetchMock).toHaveBeenCalledTimes(3)
    const [postUrl, postInit] = fetchMock.mock.calls[2] as [string, RequestInit]
    expect(postUrl).toBe(`/api/members/${DEPARTING_SALES_ID}/offboard`)
    expect(postInit.method).toBe('POST')
    const parsedBody = JSON.parse(String(postInit.body)) as OffboardSubmissionPayload
    expect(parsedBody).toEqual({
      assigneeMemberId: PEER_SALES_ID,
      expectedVersion: 4,
      verificationCode: '042819',
      preserveFirstResponseDeadline: true,
      preservedDeadlines: [
        { workItemId: INQUIRY_1_ID, firstResponseDeadlineIso: DEADLINE_1_ISO },
        { workItemId: FOLLOWUP_2_ID, firstResponseDeadlineIso: DEADLINE_2_ISO },
      ],
    })

    // 进入 completed_receipt 回执态：活跃会话立即吊销 + 移交前后原首次响应截止时间 1:1 完全一致 + 零原始 UUID 泄露
    expect(dialog?.open).toBe(false)
    const receiptCard = host.querySelector('[data-completed-receipt-card="true"]')
    expect(receiptCard).not.toBeNull()
    expect(host.querySelector('[data-offboard-state="completed_receipt"]')).not.toBeNull()
    expect(host.querySelector('[data-sessions-revoked="true"]')).not.toBeNull()

    const receiptRows = host.querySelectorAll('[data-receipt-item]')
    expect(receiptRows.length).toBe(2)
    for (const row of receiptRows) {
      const orig = row.getAttribute('data-receipt-original-deadline')
      const transferred = row.getAttribute('data-receipt-transferred-deadline')
      expect(orig).toBeTruthy()
      expect(transferred).toBe(orig)
      expect(row.getAttribute('data-deadline-preserved')).toBe('true')
    }
    expect([DEADLINE_1_ISO, DEADLINE_2_ISO]).toEqual(Array.from(receiptRows).map((r) => r.getAttribute('data-receipt-transferred-deadline')))
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('5. cancelled_kept 状态闭环：无论是弹窗内取消还是核对页取消，均发出 0 离任写请求且成员在职资格保持 active 不变', async () => {
    const { MemberOffboardWorkbench } = await importRouteModule<MemberOffboardWorkbenchModule>('member-offboard-workbench.tsx')
    const model = await importRouteModule<MemberOffboardModelModule>('member-offboard-model.ts')
    const departingShortRef = model.toShortOffboardRef(DEPARTING_SALES_ID, 'MBR')
    const adminShortRef = model.toShortOffboardRef(ADMIN_ID, 'MBR')

    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input)
      if (url === `/api/members/${DEPARTING_SALES_ID}/open-work`) {
        return jsonResponse(200, makeOpenWorkSnapshot())
      }
      return jsonResponse(500, {})
    })
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(MemberOffboardWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: makeWorkspaceSnapshot(),
        autoFetch: false,
        viewportMode: 'desktop',
        nowMs: FIXED_NOW_MS,
      }),
    )

    await act(async () => {
      host.querySelector<HTMLButtonElement>(`button[data-select-departing="${departingShortRef}"]`)?.click()
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const assigneeSelect = host.querySelector<HTMLSelectElement>('select[data-assignee-select="true"]')
    await act(async () => {
      if (assigneeSelect) setNativeInputValue(assigneeSelect, adminShortRef)
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-offboard-submit="true"]')?.click()
    })

    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="confirm-member-offboard"]')
    expect(dialog?.open).toBe(true)

    // 1) 在二次验证弹窗中点击取消 -> 关闭弹窗，进入 cancelled_kept，0 POST 请求，成员仍为 active
    const dialogCancelBtn = dialog?.querySelector<HTMLButtonElement>('button[data-dialog-cancel="true"]')
    await act(async () => dialogCancelBtn?.click())

    expect(dialog?.open).toBe(false)
    expect(host.querySelector('[data-offboard-state="cancelled_kept"]')).not.toBeNull()
    expect(host.querySelector('[data-cancelled-kept-card="true"]')).not.toBeNull()
    expect(host.querySelector(`[data-member-status="${departingShortRef}"]`)?.getAttribute('data-status-value')).toBe('active')
    expect(fetchMock).toHaveBeenCalledTimes(1) // 仅 1 次 GET open-work，0 次 POST offboard

    // 2) 重新打开核对页并直接点击表单取消按钮 -> 同样回到 cancelled_kept 且 0 POST 请求
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="reopen-check"]')?.click()
    })
    expect(host.querySelector('[data-offboard-state="check_open_work"]')).not.toBeNull()

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="cancel-offboard"]')?.click()
    })
    expect(host.querySelector('[data-offboard-state="cancelled_kept"]')).not.toBeNull()
    expect(fetchMock.mock.calls.some((call) => ((call[1] as RequestInit | undefined)?.method ?? 'GET') === 'POST')).toBe(false)
  })

  it('6. stale_conflict（409）并发冲突闭环：提示重新核对最新清单、自动拉取最新 open-work 快照并以新版本号完成重提', async () => {
    const { MemberOffboardWorkbench } = await importRouteModule<MemberOffboardWorkbenchModule>('member-offboard-workbench.tsx')
    const model = await importRouteModule<MemberOffboardModelModule>('member-offboard-model.ts')
    const departingShortRef = model.toShortOffboardRef(DEPARTING_SALES_ID, 'MBR')
    const adminShortRef = model.toShortOffboardRef(ADMIN_ID, 'MBR')

    let openWorkCalls = 0
    let offboardCalls = 0
    const updatedOpenWork = makeOpenWorkSnapshot({
      expectedVersion: 7,
      items: [
        ...(makeOpenWorkSnapshot().items ?? []),
        {
          id: INQUIRY_3_ID,
          kind: 'inquiry',
          buyerName: 'Alpine Solar AG',
          subject: 'PV Mounting Rail Urgent Quote',
          firstResponseDeadlineIso: DEADLINE_3_ISO,
        },
      ],
    })

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (method === 'GET' && url === `/api/members/${DEPARTING_SALES_ID}/open-work`) {
        openWorkCalls += 1
        return jsonResponse(200, openWorkCalls === 1 ? makeOpenWorkSnapshot() : updatedOpenWork)
      }
      if (method === 'POST' && url === `/api/members/${DEPARTING_SALES_ID}/offboard`) {
        offboardCalls += 1
        if (offboardCalls === 1) {
          return jsonResponse(409, { code: 'STALE_OPEN_WORK', currentVersion: 7 })
        }
        return jsonResponse(200, {
          receiptId: RECEIPT_ID,
          sessionsRevoked: true,
          revokedSessionCount: 1,
          offboardedAtIso: '2026-12-17T15:10:00.000Z',
          transferredItems: updatedOpenWork.items?.map((i) => ({
            id: i.id,
            kind: i.kind,
            buyerName: i.buyerName,
            subject: i.subject,
            firstResponseDeadlineIso: i.firstResponseDeadlineIso,
          })),
        })
      }
      if (method === 'GET' && url === '/api/members') {
        return jsonResponse(200, makeWorkspaceSnapshot())
      }
      return jsonResponse(404, {})
    })
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(MemberOffboardWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: makeWorkspaceSnapshot(),
        autoFetch: false,
        viewportMode: 'desktop',
        nowMs: FIXED_NOW_MS,
      }),
    )

    await act(async () => {
      host.querySelector<HTMLButtonElement>(`button[data-select-departing="${departingShortRef}"]`)?.click()
    })
    const assigneeSelect = host.querySelector<HTMLSelectElement>('select[data-assignee-select="true"]')
    await act(async () => {
      if (assigneeSelect) setNativeInputValue(assigneeSelect, adminShortRef)
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-offboard-submit="true"]')?.click()
    })

    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="confirm-member-offboard"]')
    const codeInput = dialog?.querySelector<HTMLInputElement>('input[data-stepup-code-input="true"]')
    await act(async () => {
      if (codeInput) setNativeInputValue(codeInput, '654321')
    })
    await act(async () => {
      dialog?.querySelector<HTMLButtonElement>('button[data-dialog-confirm="true"]')?.click()
    })

    // 首次提交返回 409 -> 进入 stale_conflict 态，显示规范提示并自动拉取最新 open-work 快照（含新增第 3 条询盘与 version=7）
    expect(host.querySelector('[data-offboard-state="stale_conflict"]')).not.toBeNull()
    const staleAlert = host.querySelector('[data-stale-conflict-alert="true"]')
    expect(staleAlert?.getAttribute('role')).toBe('alert')
    expect(staleAlert?.textContent).toContain('待移交事项已发生变化，请重新核对最新清单后再提交')
    expect(openWorkCalls).toBe(2)
    expect(host.textContent).toContain('Alpine Solar AG')

    // 重新核对后再次打开确认弹窗并输入动态码重提 -> 携带最新 expectedVersion: 7 与全部 3 条原截止时间成功合入
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-offboard-submit="true"]')?.click()
    })
    const retryCodeInput = host.querySelector<HTMLInputElement>('dialog[data-dialog-kind="confirm-member-offboard"] input[data-stepup-code-input="true"]')
    await act(async () => {
      if (retryCodeInput) setNativeInputValue(retryCodeInput, '889900')
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('dialog[data-dialog-kind="confirm-member-offboard"] button[data-dialog-confirm="true"]')?.click()
    })

    expect(offboardCalls).toBe(2)
    const secondPostCall = fetchMock.mock.calls.filter((c) => ((c[1] as RequestInit | undefined)?.method ?? 'GET') === 'POST')[1] as [string, RequestInit]
    const secondPayload = JSON.parse(String(secondPostCall[1].body)) as OffboardSubmissionPayload
    expect(secondPayload.expectedVersion).toBe(7)
    expect(secondPayload.preservedDeadlines.map((d) => d.firstResponseDeadlineIso)).toEqual([DEADLINE_1_ISO, DEADLINE_2_ISO, DEADLINE_3_ISO])
    expect(host.querySelector('[data-offboard-state="completed_receipt"]')).not.toBeNull()
  })

  it.each(['admin', 'sales', 'member', 'viewer'] as const)(
    '7. forbidden_deny 无权闭环：非工作区 owner 角色（%s）访问及服务端 403 响应均渲染无权提示且严格 0 提交按钮',
    async (nonOwnerRole) => {
      const { MemberOffboardWorkbench } = await importRouteModule<MemberOffboardWorkbenchModule>('member-offboard-workbench.tsx')
      const fetchMock = vi.fn()
      vi.stubGlobal('fetch', fetchMock)

      await mountWithIntl(
        'zh-CN',
        h(MemberOffboardWorkbench, {
          locale: 'zh-CN',
          initialSnapshot: makeWorkspaceSnapshot({ actorRole: nonOwnerRole }),
          autoFetch: false,
          nowMs: FIXED_NOW_MS,
        }),
      )

      expect(host.querySelector('[data-offboard-state="forbidden_deny"]')).not.toBeNull()
      expect(host.querySelector('[data-forbidden-deny-card="true"]')).not.toBeNull()
      // 核心红线：严格 0 提交按钮与 0 发起离任入口
      expect(host.querySelectorAll('button[type="submit"]').length).toBe(0)
      expect(host.querySelector('[data-offboard-submit]')).toBeNull()
      expect(host.querySelector('[data-select-departing]')).toBeNull()
      expect(host.querySelector('dialog[data-dialog-kind="confirm-member-offboard"]')).toBeNull()
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it('8. 服务端 403 降级为 forbidden_deny（0 提交按钮）与 already_offboarded_readonly 历史已离任成员只读归档记录', async () => {
    const { MemberOffboardWorkbench } = await importRouteModule<MemberOffboardWorkbenchModule>('member-offboard-workbench.tsx')
    const model = await importRouteModule<MemberOffboardModelModule>('member-offboard-model.ts')
    const oldShortRef = model.toShortOffboardRef(OLD_OFFBOARDED_ID, 'MBR')

    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    // 1) 点击已离任历史成员 David Park -> 进入 already_offboarded_readonly 只读归档，0 提交按钮，0 网络请求
    await mountWithIntl(
      'zh-CN',
      h(MemberOffboardWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: makeWorkspaceSnapshot(),
        autoFetch: false,
        viewportMode: 'desktop',
        nowMs: FIXED_NOW_MS,
      }),
    )

    const viewArchiveBtn = host.querySelector<HTMLButtonElement>(`button[data-view-archived="${oldShortRef}"]`)
    expect(viewArchiveBtn).not.toBeNull()
    await act(async () => viewArchiveBtn?.click())

    expect(host.querySelector('[data-offboard-state="already_offboarded_readonly"]')).not.toBeNull()
    const archiveCard = host.querySelector('[data-already-offboarded-card="true"]')
    expect(archiveCard).not.toBeNull()
    expect(archiveCard?.textContent).toContain('David Park')
    expect(archiveCard?.textContent).toContain('Sarah Chen')
    expect(host.querySelectorAll('button[type="submit"]').length).toBe(0)
    expect(host.querySelector('[data-offboard-submit]')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()

    // 2) autoFetch GET /api/members 返回 403 -> 自动切换 forbidden_deny 且严格 0 提交按钮
    fetchMock.mockResolvedValueOnce(jsonResponse(403, { code: 'FORBIDDEN_NOT_OWNER' }))
    await mountWithIntl('en', h(MemberOffboardWorkbench, { locale: 'en', autoFetch: true, nowMs: FIXED_NOW_MS }))
    expect(host.querySelector('[data-offboard-state="forbidden_deny"]')).not.toBeNull()
    expect(host.querySelectorAll('button[type="submit"]').length).toBe(0)
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('9. 501 未接入诚实降级与 500 失败保留输入重试态、英文零中文残留、min-h-11 触控高度与 1440/390 双视口零横向溢出', async () => {
    const { MemberOffboardWorkbench } = await importRouteModule<MemberOffboardWorkbenchModule>('member-offboard-workbench.tsx')
    const model = await importRouteModule<MemberOffboardModelModule>('member-offboard-model.ts')
    const departingShortRef = model.toShortOffboardRef(DEPARTING_SALES_ID, 'MBR')
    const peerSalesShortRef = model.toShortOffboardRef(PEER_SALES_ID, 'MBR')

    // 1) 初始加载 loading -> 500 报错 -> 重试 -> 501 未接入诚实态（不伪造名录与回执）
    let resolveInitial!: (res: Response) => void
    const fetchMock = vi.fn().mockImplementationOnce(
      () =>
        new Promise<Response>((resolvePromise) => {
          resolveInitial = resolvePromise
        }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl('en', h(MemberOffboardWorkbench, { locale: 'en', autoFetch: true, viewportMode: 'mobile', nowMs: FIXED_NOW_MS }))
    expect(host.querySelector('[data-workbench-state="loading"]')?.getAttribute('aria-busy')).toBe('true')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    await act(async () => {
      resolveInitial(jsonResponse(500, { error: `db failure ${OWNER_ID}` }))
    })
    expect(host.querySelector('[data-workbench-state="error"]')).not.toBeNull()
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    fetchMock.mockResolvedValueOnce(jsonResponse(501, { code: 'NOT_IMPLEMENTED' }))
    const retryLoadBtn = host.querySelector<HTMLButtonElement>('button[data-workbench-action="retry-load"]')
    expect(retryLoadBtn?.className).toContain('min-h-11')
    await act(async () => retryLoadBtn?.click())
    expect(host.querySelector('[data-workbench-state="unconnected"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    // 2) 390px 移动视口卡片渲染 + POST 501 诚实降级 + POST 500 保留草稿一键重试恢复 + 全部交互控件 min-h-11
    fetchMock.mockReset()
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, makeOpenWorkSnapshot()))
      .mockResolvedValueOnce(jsonResponse(501, { code: 'OFFBOARD_NOT_WIRED' }))
      .mockResolvedValueOnce(jsonResponse(500, { message: `transient timeout ${DEPARTING_SALES_ID}` }))
      .mockResolvedValueOnce(
        jsonResponse(200, {
          receiptId: RECEIPT_ID,
          sessionsRevoked: true,
          revokedSessionCount: 1,
          offboardedAtIso: '2026-12-17T15:20:00.000Z',
        }),
      )

    await mountWithIntl(
      'en',
      h(MemberOffboardWorkbench, {
        locale: 'en',
        initialSnapshot: makeWorkspaceSnapshot(),
        autoFetch: false,
        viewportMode: 'mobile',
        nowMs: FIXED_NOW_MS,
      }),
    )

    expect(host.querySelector('[data-viewport-mode="mobile"]')).not.toBeNull()
    expect(host.querySelector('[data-members-mobile-cards="true"]')).not.toBeNull()
    expect(host.querySelector('[data-members-desktop-table="true"]')).toBeNull()

    await act(async () => {
      host.querySelector<HTMLButtonElement>(`button[data-select-departing="${departingShortRef}"]`)?.click()
    })
    expect(host.querySelector('[data-open-work-mobile-cards="true"]')).not.toBeNull()
    expect(host.querySelector('[data-open-work-desktop-table="true"]')).toBeNull()

    // 检查 390 窄屏下全部交互控件具备 min-h-11 且零中文残留、零 UUID 泄露
    const controls = host.querySelectorAll<HTMLElement>('button, select, input:not([type="radio"]):not([type="checkbox"])')
    expect(controls.length).toBeGreaterThan(6)
    for (const ctrl of controls) {
      expect(ctrl.className, `控件 ${ctrl.tagName} 必须具备 min-h-11`).toContain('min-h-11')
    }
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // 选择接手人 -> 提交遇 501 诚实降级（绝不伪造已离任回执）
    const assigneeSelect = host.querySelector<HTMLSelectElement>('select[data-assignee-select="true"]')
    await act(async () => {
      if (assigneeSelect) setNativeInputValue(assigneeSelect, peerSalesShortRef)
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-offboard-submit="true"]')?.click()
    })
    const codeInput = host.querySelector<HTMLInputElement>('dialog[data-dialog-kind="confirm-member-offboard"] input[data-stepup-code-input="true"]')
    await act(async () => {
      if (codeInput) setNativeInputValue(codeInput, '112233')
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('dialog[data-dialog-kind="confirm-member-offboard"] button[data-dialog-confirm="true"]')?.click()
    })
    expect(host.querySelector('[data-offboard-state="degraded_501"]')).not.toBeNull()
    expect(host.querySelector('[data-degraded-501-notice="true"]')).not.toBeNull()
    expect(host.querySelector('[data-completed-receipt-card="true"]')).toBeNull()
    expect(assigneeSelect?.value).toBe(peerSalesShortRef)

    // 点击重试遇 500 报错 -> 保留接手人草稿并显示重试按钮 -> 再次重试 200 成功达成 completed_receipt
    const retryBtn1 = host.querySelector<HTMLButtonElement>('button[data-action="retry-offboard"]')
    expect(retryBtn1?.className).toContain('min-h-11')
    await act(async () => retryBtn1?.click())
    expect(host.querySelector('[data-offboard-state="error_500"]')).not.toBeNull()
    expect(host.querySelector('[data-error-500-alert="true"]')?.getAttribute('role')).toBe('alert')
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    const retryBtn2 = host.querySelector<HTMLButtonElement>('button[data-action="retry-offboard"]')
    await act(async () => retryBtn2?.click())
    expect(host.querySelector('[data-offboard-state="completed_receipt"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
  })
})
