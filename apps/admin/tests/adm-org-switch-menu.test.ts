// @vitest-environment happy-dom
// ADM-ORG-SWITCH-MENU 独立验收锁测（J2-03 TDD 先行 · UI-AU-09 / P1）：
// 1. 独占路径边界与规范门禁：仅新增 apps/admin/src/app/settings/switch-org/**，纯模型无 'use client'，
//    Tokens v2 零硬编码色值/零非语义色板/零 100vw 横向溢出隐患，中英双语 JSON 100% 递归对称且零内部编号泄露；
// 2. 路由状态边界：loading.tsx 具备 aria-busy="true" 与 motion-reduce:animate-none；error.tsx 具备 'use client'、role="alert"、min-h-11 重试且零堆栈/凭据泄露；
// 3. 单组织诚实隐藏切换列表：仅隶属 1 个工作区时不渲染组织切换列表与切换按钮，仅展示当前工作区、角色徽标与账号安全快捷入口（安全设置、退出登录），同时覆盖 404/501 未接入诚实态；
// 4. 多组织切换与跨租户残留清零（Zero Cross-Tenant Leakage）：隶属 >=2 个工作区时渲染切换列表（名称、脱敏短码、角色、站点状态、aria-current="true"），
//    调用 POST /api/auth/switch-org（仅传脱敏短码），换签成功后强制清零旧租户 localStorage/sessionStorage 缓存键、未读通知计数、站点头像、草稿与临时筛选态，
//    并立即以新租户角色重载权限摘要（如 owner -> viewer 立即收回全部管理写操作徽标与入口）；
// 5. 未保存草稿原生 <dialog> 二次确认与失败防污染：存在未保存草稿时先弹出原生 <dialog>（showModal、aria-labelledby，无冗余 role="dialog"/aria-modal），
//    Escape 或取消关闭零请求且保留草稿；403/423/500 切换失败保留原活跃租户与原缓存绝不半切换污染；覆盖加载骨架屏、500 可重试态、英文零中文残留与全交互控件 min-h-11（>=44px）。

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
const SWITCH_ORG_DIR = resolve(HERE, '../src/app/settings/switch-org')

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const RAW_USER_UUID = '99999999-aaaa-4bbb-8ccc-dddddddddddd'
const RAW_ORG_OWNER_UUID = '11111111-2222-4333-8444-555555555555'
const RAW_ORG_VIEWER_UUID = '22222222-3333-4444-8555-666666666666'
const RAW_ORG_FROZEN_UUID = '33333333-4444-4555-8666-777777777777'

type OrgRole = 'owner' | 'admin' | 'member' | 'viewer'
type OrgSiteStatus = 'live' | 'draft' | 'frozen'
type SwitchOrgFailureReason = 'member_removed_403' | 'tenant_frozen_423' | 'unconnected_501' | 'network_or_server_500'

interface RoleCapabilities {
  readonly canManageMembers: boolean
  readonly canManageWorkspaceSettings: boolean
  readonly canEditSiteAndCatalog: boolean
  readonly isReadOnlyViewer: boolean
}

interface WorkspaceOrgRecord {
  readonly orgCode: string
  readonly name: string
  readonly slug: string
  readonly role: OrgRole
  readonly siteStatus: OrgSiteStatus
  readonly isCurrent: boolean
}

interface TenantResidualState {
  readonly unreadNotificationsCount: number | null
  readonly selectedSiteAvatar: string | null
  readonly hasUnsavedDraft: boolean
  readonly unsavedDraftLabel: string | null
  readonly activeTempFilter: string | null
  readonly cachedInquiryCodes: readonly string[]
}

interface CrossTenantPurgeResult {
  readonly removedLocalStorageKeys: readonly string[]
  readonly removedSessionStorageKeys: readonly string[]
  readonly nextResidualState: TenantResidualState
  readonly purgedAtIso: string
}

interface OrgSwitchSnapshot {
  readonly accountRef: string
  readonly accountName: string
  readonly accountEmail: string
  readonly backendConnected: boolean
  readonly activeOrgCode: string
  readonly organizations: readonly WorkspaceOrgRecord[]
}

interface OrgSwitchModelModule {
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuid: (value: string, fallbackPrefix?: string) => string
  readonly toOrgShortCode: (rawIdOrCode: string) => string
  readonly deriveRoleCapabilities: (role: OrgRole) => RoleCapabilities
  readonly shouldRenderOrgSwitchList: (organizations: readonly WorkspaceOrgRecord[]) => boolean
  readonly classifySwitchOrgError: (status: number) => SwitchOrgFailureReason
  readonly isCrossTenantResidualKey: (storageKey: string) => boolean
  readonly createCleanTenantResidualState: (overrides?: Partial<TenantResidualState>) => TenantResidualState
  readonly executeCrossTenantResidualPurge: (options?: {
    localStorage?: Storage | null
    sessionStorage?: Storage | null
    nextUnreadCount?: number | null
    nextSiteAvatar?: string | null
    nextInquiryCodes?: readonly string[]
    nowIso?: string
  }) => CrossTenantPurgeResult
  readonly buildDefaultOrgSwitchSnapshot: (input?: {
    rawTenantId?: string
    rawUserId?: string
    accountName?: string
    accountEmail?: string
    currentWorkspaceName?: string
    currentRole?: OrgRole
  }) => OrgSwitchSnapshot
  readonly normalizeOrgsListPayload: (
    raw: unknown,
    fallback?: OrgSwitchSnapshot,
  ) => { ok: true; snapshot: OrgSwitchSnapshot; residualPatch?: Partial<TenantResidualState> } | { ok: false }
  readonly applyOrgSwitchSuccess: (prev: OrgSwitchSnapshot, targetOrgCode: string, responsePayload?: unknown) => OrgSwitchSnapshot
}

interface OrgSwitchWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialSnapshot?: OrgSwitchSnapshot
  readonly initialResidualState?: Partial<TenantResidualState>
  readonly autoFetch?: boolean
  readonly signOutAction?: () => void | Promise<void>
  readonly onSwitchCompleted?: (result: {
    readonly snapshot: OrgSwitchSnapshot
    readonly capabilities: RoleCapabilities
    readonly purgeResult: CrossTenantPurgeResult
  }) => void
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface SwitchOrgPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

async function loadSwitchOrgModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(SWITCH_ORG_DIR, fileName))) as T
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

describe('ADM-ORG-SWITCH-MENU · /settings/switch-org 多租户工作区切换与账号安全菜单专页（UI-AU-09）', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    window.localStorage.clear()
    window.sessionStorage.clear()
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: RAW_ORG_OWNER_UUID,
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
    window.localStorage.clear()
    window.sessionStorage.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountWithProviders(locale: EnabledAdminLocale, node: ReactNode) {
    const toastProps = { locale, children: node }
    const intlProps = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: h(ToastProvider, toastProps) }
    await act(async () => root.render(h(NextIntlClientProvider, intlProps)))
    await flushUi()
  }

  it('1. 独占路径文件完备、纯模型无 use client、Tokens v2 零硬编码色值、零 100vw 溢出隐患且中英双语 100% 递归对称', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'org-switch-model.ts',
      'draft-guard-dialog.tsx',
      'org-switch-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const rel of requiredFiles) {
      expect(existsSync(join(SWITCH_ORG_DIR, rel)), `缺少文件 ${rel}`).toBe(true)
    }

    const modelSrc = readFileSync(join(SWITCH_ORG_DIR, 'org-switch-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const pageSrc = readFileSync(join(SWITCH_ORG_DIR, 'page.tsx'), 'utf8')
    expect(pageSrc).toContain('requireSession')
    expect(pageSrc).toContain('isUnprovisionedLocalDemoSession')
    expect(pageSrc).toContain('LocalDemoNotice')
    expect(pageSrc).toContain('AppShell')

    const errorSrc = readFileSync(join(SWITCH_ORG_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const dialogSrc = stripComments(readFileSync(join(SWITCH_ORG_DIR, 'draft-guard-dialog.tsx'), 'utf8'))
    expect(dialogSrc).toContain('showModal')
    expect(dialogSrc).toContain('aria-labelledby')
    expect(dialogSrc).not.toContain('role="dialog"')
    expect(dialogSrc).not.toContain('aria-modal')

    const nonTokenPalettePattern =
      /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+\b/
    for (const entry of readdirSync(SWITCH_ORG_DIR)) {
      if (!/\.(?:ts|tsx|json)$/.test(entry)) continue
      const rawContent = readFileSync(join(SWITCH_ORG_DIR, entry), 'utf8')
      const codeOnly = entry.endsWith('.json') ? rawContent : stripComments(rawContent)
      expect(codeOnly, `${entry} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(codeOnly, `${entry} 禁止 rgb/hsl 硬编码色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(codeOnly, `${entry} 禁止非 Tokens v2 原始色板类`).not.toMatch(nonTokenPalettePattern)
      expect(codeOnly, `${entry} 禁止使用易导致 1440/390 横向溢出的 100vw`).not.toMatch(/\b100vw\b/)
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(SWITCH_ORG_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(SWITCH_ORG_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThanOrEqual(45)

    const forbiddenLeak =
      /\b(?:UI-AU-09|ADM-ORG-SWITCH-MENU|OG04|L15|L09|L12|A1-06|A1-13|A2-02|M-A1|A3-15|R1|R2|R3|D48)\b|模拟|原型|演练|不展示写死假数|prototype/i
    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN#${key} 不可为空`).not.toBe('')
      expect(val, `zh-CN#${key} 禁止泄露内部研发编号或调试字样`).not.toMatch(forbiddenLeak)
    }
    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en#${key} 不可为空`).not.toBe('')
      expect(val, `en#${key} 英文文案不可残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(val, `en#${key} 禁止泄露内部研发编号或调试字样`).not.toMatch(forbiddenLeak)
    }
  })

  it.each(['zh-CN', 'en'] as const)('2. %s · loading.tsx 与 error.tsx 满足无障碍骨架屏、min-h-11 重试与零敏感堆栈泄露', async (locale) => {
    const loadingMod = await loadSwitchOrgModule<{ default: ComponentType }>('loading.tsx')
    await mountWithProviders(locale, h(loadingMod.default))

    const loadingEl = host.querySelector<HTMLElement>('[data-route-state="loading"]')
    expect(loadingEl).not.toBeNull()
    expect(loadingEl?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    const errorMod = await loadSwitchOrgModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')
    const reset = vi.fn()
    const leakyErr = Object.assign(new Error('FATAL postgres://admin:secret@db.internal/tenants SELECT * FROM memberships'), {
      digest: 'DIGEST_SWITCH_ORG_500',
      stack: 'Error: secret-stack\n    at /srv/app/auth/switch-org.ts:44:9',
    })
    await mountWithProviders(locale, h(errorMod.default, { error: leakyErr, reset }))

    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('main')).toBeNull()
    const text = host.textContent ?? ''
    expect(text).not.toContain('postgres://')
    expect(text).not.toContain('SELECT * FROM memberships')
    expect(text).not.toContain('/srv/app/auth')
    if (locale === 'en') {
      expect(text).not.toMatch(/[\u4e00-\u9fff]/)
    }

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn).not.toBeNull()
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(reset).toHaveBeenCalledTimes(1)
  })

  it('3. org-switch-model 纯函数严格执行 UUID 脱敏、单/多组织显隐规则、角色权限矩阵与跨租户存储残留清零', async () => {
    const model = await loadSwitchOrgModule<OrgSwitchModelModule>('org-switch-model.ts')

    expect(model.containsRawUuid(`tenant-${RAW_ORG_OWNER_UUID}`)).toBe(true)
    const shortOrg = model.toOrgShortCode(RAW_ORG_OWNER_UUID)
    expect(shortOrg).toMatch(/^ORG-[A-Z0-9]{6}$/)
    expect(model.containsRawUuid(shortOrg)).toBe(false)
    expect(model.toOrgShortCode(shortOrg)).toBe(shortOrg)

    const redactedName = model.redactRawUuid(`Workspace ${RAW_ORG_VIEWER_UUID}`, 'ORG')
    expect(model.containsRawUuid(redactedName)).toBe(false)

    // 单组织 vs 多组织显隐规则
    const defaultSnap = model.buildDefaultOrgSwitchSnapshot({
      rawTenantId: RAW_ORG_OWNER_UUID,
      rawUserId: RAW_USER_UUID,
    })
    expect(defaultSnap.organizations).toHaveLength(1)
    expect(model.shouldRenderOrgSwitchList(defaultSnap.organizations)).toBe(false)
    expect(UUID_RE.test(JSON.stringify(defaultSnap))).toBe(false)

    // 角色权限矩阵：owner/admin 具备管理写权限，viewer 纯只读
    const ownerCaps = model.deriveRoleCapabilities('owner')
    expect(ownerCaps.canManageMembers).toBe(true)
    expect(ownerCaps.canManageWorkspaceSettings).toBe(true)
    expect(ownerCaps.canEditSiteAndCatalog).toBe(true)
    expect(ownerCaps.isReadOnlyViewer).toBe(false)

    const viewerCaps = model.deriveRoleCapabilities('viewer')
    expect(viewerCaps.canManageMembers).toBe(false)
    expect(viewerCaps.canManageWorkspaceSettings).toBe(false)
    expect(viewerCaps.canEditSiteAndCatalog).toBe(false)
    expect(viewerCaps.isReadOnlyViewer).toBe(true)

    // 换签错误码分类
    expect(model.classifySwitchOrgError(403)).toBe('member_removed_403')
    expect(model.classifySwitchOrgError(423)).toBe('tenant_frozen_423')
    expect(model.classifySwitchOrgError(404)).toBe('unconnected_501')
    expect(model.classifySwitchOrgError(501)).toBe('unconnected_501')
    expect(model.classifySwitchOrgError(500)).toBe('network_or_server_500')

    // 跨租户本地存储残留清零：清除租户缓存/未读/站点头像/草稿/筛选键，保留全局语言偏好键
    window.localStorage.setItem('adm:cache:inquiries', '["inq-1","inq-2"]')
    window.localStorage.setItem('adm:unread:notifications', '9')
    window.localStorage.setItem('adm:avatar:selected-site', 'site-alpha')
    window.localStorage.setItem('kyb:draft:workspace', '{"legalName":"Alpha"}')
    window.localStorage.setItem('admin_locale', 'zh-CN')
    window.sessionStorage.setItem('adm:filter:quotes', '{"status":"draft"}')
    window.sessionStorage.setItem('workspace:selected-tab', 'sales')

    const purge = model.executeCrossTenantResidualPurge({
      localStorage: window.localStorage,
      sessionStorage: window.sessionStorage,
      nowIso: '2026-12-17T08:00:00.000Z',
    })

    expect(purge.removedLocalStorageKeys).toEqual(
      expect.arrayContaining(['adm:cache:inquiries', 'adm:unread:notifications', 'adm:avatar:selected-site', 'kyb:draft:workspace']),
    )
    expect(purge.removedSessionStorageKeys).toEqual(expect.arrayContaining(['adm:filter:quotes', 'workspace:selected-tab']))
    expect(window.localStorage.getItem('adm:cache:inquiries')).toBeNull()
    expect(window.localStorage.getItem('kyb:draft:workspace')).toBeNull()
    expect(window.sessionStorage.getItem('adm:filter:quotes')).toBeNull()
    expect(window.localStorage.getItem('admin_locale')).toBe('zh-CN')
    expect(purge.nextResidualState.hasUnsavedDraft).toBe(false)
    expect(purge.nextResidualState.unreadNotificationsCount).toBe(0)
    expect(purge.nextResidualState.selectedSiteAvatar).toBeNull()
    expect(purge.nextResidualState.activeTempFilter).toBeNull()
    expect(purge.nextResidualState.cachedInquiryCodes).toEqual([])
  })

  it('4. page.tsx 会话守卫、404/501 未接入诚实态与真实单组织态：仅 1 个组织时绝不渲染切换列表与切换按钮，仅展示工作区摘要与账号安全菜单', async () => {
    const pageMod = await loadSwitchOrgModule<SwitchOrgPageModule>('page.tsx')

    // 场景 A：本地未开通演示租户 -> LocalDemoNotice
    demoGuardMock.mockResolvedValueOnce(true)
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 404 })),
    )
    const demoPage = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(demoPage.type).toBe(AppShell)
    expect(demoPage.props.current).toBe('/settings/switch-org')
    await mountWithProviders('zh-CN', await AppShell(demoPage.props))
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(host.querySelector('[data-workbench="org-switch"]')).toBeNull()

    // 场景 B：接口返回 501 未接入 -> 展示未接入诚实态，单组织不渲染切换列表与切换按钮，零原始 UUID
    demoGuardMock.mockResolvedValueOnce(false)
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 501 })),
    )
    const pendingPage = await pageMod.default()
    await mountWithProviders('zh-CN', await AppShell(pendingPage.props))

    const main = host.querySelector('main#main')
    expect(main).not.toBeNull()
    expect(main?.querySelector('[data-slot="orgs-backend-pending"]')).not.toBeNull()
    expect(main?.querySelector('[data-slot="org-switch-list"]')).toBeNull()
    expect(main?.querySelectorAll('button[data-action="switch-org"]')).toHaveLength(0)
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)

    // 场景 C：接口已接通且当前账号仅隶属 1 个组织工作区 -> 不渲染切换列表与切换按钮，清晰展示当前工作区名称、角色徽标、个人安全设置与退出登录入口
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () =>
        jsonResponse({
          accountName: 'Lin Wei',
          accountEmail: 'lin.wei@ningbo-valve.example',
          organizations: [
            {
              id: RAW_ORG_OWNER_UUID,
              name: '宁波精工阀门国际站',
              slug: 'ningbo-valve-global',
              role: 'owner',
              siteStatus: 'live',
              isCurrent: true,
            },
          ],
        }),
      ),
    )

    const { OrgSwitchWorkbench } = await loadSwitchOrgModule<{ OrgSwitchWorkbench: ComponentType<OrgSwitchWorkbenchProps> }>('org-switch-workbench.tsx')
    const signOutSpy = vi.fn()
    await mountWithProviders('zh-CN', h(OrgSwitchWorkbench, { locale: 'zh-CN', autoFetch: true, signOutAction: signOutSpy }))

    expect(host.querySelector('[data-slot="orgs-backend-pending"]')).toBeNull()
    expect(host.querySelector('[data-slot="org-switch-list"]')).toBeNull()
    expect(host.querySelectorAll('button[data-action="switch-org"]')).toHaveLength(0)
    expect(host.querySelector('[data-slot="single-org-notice"]')).not.toBeNull()
    expect(host.querySelector('[data-slot="active-workspace-name"]')?.textContent).toContain('宁波精工阀门国际站')
    expect(host.querySelector('[data-slot="active-role-badge"]')?.getAttribute('data-active-role')).toBe('owner')
    expect(host.querySelector('a[href="/settings/security"]')).not.toBeNull()
    expect(host.querySelector('a[href="/settings/devices"]')).not.toBeNull()
    expect(host.querySelector('[data-action="sign-out"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('5. 多组织切换主链路：加载骨架屏 -> 渲染切换清单 -> POST /api/auth/switch-org -> 强制清零跨租户残留并立即重载新租户角色权限（owner -> viewer 收回写入口）', async () => {
    const model = await loadSwitchOrgModule<OrgSwitchModelModule>('org-switch-model.ts')
    const ownerCode = model.toOrgShortCode(RAW_ORG_OWNER_UUID)
    const viewerCode = model.toOrgShortCode(RAW_ORG_VIEWER_UUID)

    // 预置旧租户前端残留（缓存、未读计数、站点头像、筛选条件）
    window.localStorage.setItem('adm:cache:inquiries', '["INQ-OLD-901","INQ-OLD-902"]')
    window.localStorage.setItem('adm:unread:badge', '6')
    window.localStorage.setItem('adm:site-avatar:active', 'NingboValve-Logo-V1')
    window.localStorage.setItem('admin_locale', 'zh-CN')
    window.sessionStorage.setItem('adm:filter:inquiries', 'region=EU&priority=high')

    let resolveInitialOrgs: ((res: Response) => void) | undefined
    const switchPayloads: unknown[] = []

    const fetchMock = vi.fn<typeof fetch>().mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
      const method = (init?.method ?? 'GET').toUpperCase()

      if (method === 'GET' && url === '/api/auth/orgs') {
        return new Promise<Response>((resolve) => {
          resolveInitialOrgs = resolve
        })
      }

      if (method === 'POST' && url === '/api/auth/switch-org') {
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null
        switchPayloads.push(body)
        return Promise.resolve(
          jsonResponse({
            ok: true,
            activeOrgCode: viewerCode,
            role: 'viewer',
            siteStatus: 'draft',
          }),
        )
      }

      return Promise.resolve(new Response(null, { status: 404 }))
    })
    vi.stubGlobal('fetch', fetchMock)

    const { OrgSwitchWorkbench } = await loadSwitchOrgModule<{ OrgSwitchWorkbench: ComponentType<OrgSwitchWorkbenchProps> }>('org-switch-workbench.tsx')
    const completedEvents: Array<{
      readonly snapshot: OrgSwitchSnapshot
      readonly capabilities: RoleCapabilities
      readonly purgeResult: CrossTenantPurgeResult
    }> = []

    await mountWithProviders(
      'zh-CN',
      h(OrgSwitchWorkbench, {
        locale: 'zh-CN',
        autoFetch: true,
        initialResidualState: {
          unreadNotificationsCount: 6,
          selectedSiteAvatar: 'NingboValve-Logo-V1',
          hasUnsavedDraft: false,
          unsavedDraftLabel: null,
          activeTempFilter: 'region=EU',
          cachedInquiryCodes: ['INQ-OLD901'],
        },
        onSwitchCompleted: (evt) => completedEvents.push(evt),
      }),
    )

    // 断言初始请求未返回前展示无障碍加载骨架屏
    const loadingSkeleton = host.querySelector('[data-slot="org-switch-loading"]')
    expect(loadingSkeleton).not.toBeNull()
    expect(loadingSkeleton?.getAttribute('aria-busy')).toBe('true')

    // 返回多租户列表（含原始 36 位 UUID，模型必须全量脱敏）
    await act(async () => {
      resolveInitialOrgs?.(
        jsonResponse({
          accountName: 'Lin Wei',
          accountEmail: 'lin.wei@export-group.example',
          organizations: [
            {
              id: RAW_ORG_OWNER_UUID,
              name: '宁波精工阀门主站',
              slug: 'ningbo-valve',
              role: 'owner',
              siteStatus: 'live',
              isCurrent: true,
            },
            {
              id: RAW_ORG_VIEWER_UUID,
              name: `欧洲分销只读工作区 ${RAW_ORG_VIEWER_UUID}`,
              slug: 'eu-distributor-portal',
              role: 'viewer',
              siteStatus: 'draft',
              isCurrent: false,
            },
          ],
        }),
      )
    })
    await flushUi()

    expect(host.querySelector('[data-slot="org-switch-loading"]')).toBeNull()
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)

    // 校验多组织切换列表渲染与 aria-current="true"
    const orgItems = host.querySelectorAll<HTMLElement>('[data-slot="org-switch-item"]')
    expect(orgItems).toHaveLength(2)
    expect(orgItems[0]?.getAttribute('data-org-code')).toBe(ownerCode)
    expect(orgItems[0]?.getAttribute('aria-current')).toBe('true')
    expect(orgItems[1]?.getAttribute('data-org-code')).toBe(viewerCode)
    expect(orgItems[1]?.getAttribute('aria-current')).toBeNull()

    // 切换前：当前为 owner 角色，管理写操作徽标与成员/所有权/编辑器入口可见，且展示当前工作区上下文数据
    expect(host.querySelector('[data-slot="workspace-write-badge"]')).not.toBeNull()
    expect(host.querySelector('[data-slot="workspace-readonly-badge"]')).toBeNull()
    expect(host.querySelector('a[href="/settings/members"]')).not.toBeNull()
    expect(host.querySelector('a[href="/settings/ownership"]')).not.toBeNull()
    expect(host.querySelector('a[href="/editor"]')).not.toBeNull()
    expect(host.textContent ?? '').toContain('NingboValve-Logo-V1')
    expect(host.textContent ?? '').toContain('INQ-OLD901')

    // 点击切换到 viewer 工作区（无未保存草稿，直接调用 POST /api/auth/switch-org）
    const switchBtn = host.querySelector<HTMLButtonElement>(`button[data-action="switch-org"][data-target-org="${viewerCode}"]`)
    expect(switchBtn).not.toBeNull()
    await act(async () => switchBtn?.click())
    await flushUi()

    expect(switchPayloads).toHaveLength(1)
    expect(switchPayloads[0]).toEqual({ targetOrgCode: viewerCode })
    expect(UUID_RE.test(JSON.stringify(switchPayloads))).toBe(false)

    // 换签成功后：
    // 1) localStorage 与 sessionStorage 旧租户缓存、未读计数、头像、临时筛选全部清零，仅保留 admin_locale
    expect(window.localStorage.getItem('adm:cache:inquiries')).toBeNull()
    expect(window.localStorage.getItem('adm:unread:badge')).toBeNull()
    expect(window.localStorage.getItem('adm:site-avatar:active')).toBeNull()
    expect(window.sessionStorage.getItem('adm:filter:inquiries')).toBeNull()
    expect(window.localStorage.getItem('admin_locale')).toBe('zh-CN')

    // 2) DOM 内零旧租户残留（旧站点头像、旧询盘短码、旧筛选词全部消失）
    expect(host.textContent ?? '').not.toContain('NingboValve-Logo-V1')
    expect(host.textContent ?? '').not.toContain('INQ-OLD901')
    expect(host.textContent ?? '').not.toContain('region=EU')

    // 3) 新组织成为 aria-current="true"，且角色权限立即重载为 viewer：管理写操作徽标与写入口全部收回！
    const updatedItems = host.querySelectorAll<HTMLElement>('[data-slot="org-switch-item"]')
    const activeAfterSwitch = Array.from(updatedItems).find((el) => el.getAttribute('aria-current') === 'true')
    expect(activeAfterSwitch?.getAttribute('data-org-code')).toBe(viewerCode)
    expect(host.querySelector('[data-slot="active-role-badge"]')?.getAttribute('data-active-role')).toBe('viewer')
    expect(host.querySelector('[data-slot="workspace-write-badge"]')).toBeNull()
    expect(host.querySelector('[data-slot="workspace-readonly-badge"]')).not.toBeNull()
    expect(host.querySelector('a[href="/settings/members"]')).toBeNull()
    expect(host.querySelector('a[href="/settings/ownership"]')).toBeNull()
    expect(host.querySelector('a[href="/editor"]')).toBeNull()
    expect(host.querySelector('[data-slot="switch-success-receipt"]')).not.toBeNull()
    expect(completedEvents).toHaveLength(1)
    expect(completedEvents[0]?.capabilities.isReadOnlyViewer).toBe(true)
  })

  it('6. 未保存草稿拦截：存在本地未保存草稿时先弹原生 <dialog> 二次确认，Escape 与取消均零请求且保留草稿，确认后清草稿并完成换签', async () => {
    const model = await loadSwitchOrgModule<OrgSwitchModelModule>('org-switch-model.ts')
    const ownerCode = model.toOrgShortCode(RAW_ORG_OWNER_UUID)
    const targetCode = model.toOrgShortCode(RAW_ORG_VIEWER_UUID)

    window.localStorage.setItem('adm:draft:quote-editor', JSON.stringify({ quoteNo: 'Q-2026-88', dirty: true }))

    let switchPostCount = 0
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'GET' && url === '/api/auth/orgs') {
          return jsonResponse({
            organizations: [
              { id: RAW_ORG_OWNER_UUID, name: '主营照明制造站', slug: 'lighting-hq', role: 'owner', siteStatus: 'live', isCurrent: true },
              { id: RAW_ORG_VIEWER_UUID, name: '北美配件子站', slug: 'na-parts', role: 'admin', siteStatus: 'live', isCurrent: false },
            ],
          })
        }
        if (method === 'POST' && url === '/api/auth/switch-org') {
          switchPostCount += 1
          return jsonResponse({ ok: true, activeOrgCode: targetCode, role: 'admin', siteStatus: 'live' })
        }
        return new Response(null, { status: 404 })
      }),
    )

    const { OrgSwitchWorkbench } = await loadSwitchOrgModule<{ OrgSwitchWorkbench: ComponentType<OrgSwitchWorkbenchProps> }>('org-switch-workbench.tsx')
    await mountWithProviders('zh-CN', h(OrgSwitchWorkbench, { locale: 'zh-CN', autoFetch: true }))

    const triggerBtn = host.querySelector<HTMLButtonElement>(`button[data-action="switch-org"][data-target-org="${targetCode}"]`)
    expect(triggerBtn).not.toBeNull()
    triggerBtn?.focus()
    expect(document.activeElement).toBe(triggerBtn)

    // 第一次点击切换 -> 检测到 localStorage 未保存草稿，弹出原生 <dialog>，不发送 POST 请求
    await act(async () => triggerBtn?.click())
    await flushUi()

    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-slot="unsaved-draft-switch-dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.open).toBe(true)
    expect(dialog?.getAttribute('role')).toBeNull()
    expect(dialog?.getAttribute('aria-modal')).toBeNull()
    const labelledById = dialog?.getAttribute('aria-labelledby') ?? ''
    expect(labelledById).not.toBe('')
    expect(dialog?.querySelector(`#${CSS.escape(labelledById)}`)).not.toBeNull()
    expect(switchPostCount).toBe(0)

    // 按下 Escape（触发原生 cancel + close） -> 关闭弹窗、焦点归还触发按钮、零请求、保留活跃工作区与草稿
    await act(async () => {
      const cancelEv = new Event('cancel', { cancelable: true })
      const notPrevented = dialog?.dispatchEvent(cancelEv)
      if (notPrevented && dialog?.open) {
        dialog.close()
      }
    })
    await flushUi()

    expect(dialog?.open).toBe(false)
    expect(document.activeElement).toBe(triggerBtn)
    expect(switchPostCount).toBe(0)
    expect(window.localStorage.getItem('adm:draft:quote-editor')).not.toBeNull()
    expect(host.querySelector(`[data-slot="org-switch-item"][data-org-code="${ownerCode}"]`)?.getAttribute('aria-current')).toBe('true')

    // 第二次点击切换并点“取消”按钮 -> 同样零请求并保留草稿
    await act(async () => triggerBtn?.click())
    await flushUi()
    expect(dialog?.open).toBe(true)
    const cancelBtn = dialog?.querySelector<HTMLButtonElement>('button[data-action="cancel-switch-dialog"]')
    expect(cancelBtn).not.toBeNull()
    await act(async () => cancelBtn?.click())
    await flushUi()
    expect(dialog?.open).toBe(false)
    expect(switchPostCount).toBe(0)
    expect(window.localStorage.getItem('adm:draft:quote-editor')).not.toBeNull()

    // 第三次点击切换并点“丢弃草稿并切换”确认按钮 -> 调用 POST /api/auth/switch-org，清空草稿并切换至目标工作区
    await act(async () => triggerBtn?.click())
    await flushUi()
    const confirmBtn = dialog?.querySelector<HTMLButtonElement>('button[data-action="confirm-discard-and-switch"]')
    expect(confirmBtn).not.toBeNull()
    await act(async () => confirmBtn?.click())
    await flushUi()

    expect(dialog?.open).toBe(false)
    expect(switchPostCount).toBe(1)
    expect(window.localStorage.getItem('adm:draft:quote-editor')).toBeNull()
    expect(host.querySelector(`[data-slot="org-switch-item"][data-org-code="${targetCode}"]`)?.getAttribute('aria-current')).toBe('true')
  })

  it('7. 403/423/500 切换失败防半切换污染、列表 500 重试恢复、英文零中文残留与全交互控件 min-h-11（>=44px）核验', async () => {
    const model = await loadSwitchOrgModule<OrgSwitchModelModule>('org-switch-model.ts')
    const ownerCode = model.toOrgShortCode(RAW_ORG_OWNER_UUID)
    const viewerCode = model.toOrgShortCode(RAW_ORG_VIEWER_UUID)
    const frozenCode = model.toOrgShortCode(RAW_ORG_FROZEN_UUID)

    window.localStorage.setItem('adm:cache:active-quotes', '["Q-KEEP-1"]')

    let listShouldFail = true
    let nextSwitchStatus = 403

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'GET' && url === '/api/auth/orgs') {
          if (listShouldFail) {
            return jsonResponse({ error: 'upstream_timeout' }, 500)
          }
          return jsonResponse({
            accountName: 'Elena Vance',
            accountEmail: 'elena@precision-machinery.example',
            organizations: [
              { id: RAW_ORG_OWNER_UUID, name: 'Precision HQ Workspace', slug: 'precision-hq', role: 'owner', siteStatus: 'live', isCurrent: true },
              { id: RAW_ORG_VIEWER_UUID, name: 'Partner Audit Workspace', slug: 'partner-audit', role: 'viewer', siteStatus: 'live', isCurrent: false },
              { id: RAW_ORG_FROZEN_UUID, name: 'Archived Compliance Org', slug: 'archived-org', role: 'member', siteStatus: 'frozen', isCurrent: false },
            ],
          })
        }
        if (method === 'POST' && url === '/api/auth/switch-org') {
          return jsonResponse({ error: 'switch_denied' }, nextSwitchStatus)
        }
        return new Response(null, { status: 404 })
      }),
    )

    const { OrgSwitchWorkbench } = await loadSwitchOrgModule<{ OrgSwitchWorkbench: ComponentType<OrgSwitchWorkbenchProps> }>('org-switch-workbench.tsx')
    await mountWithProviders('en', h(OrgSwitchWorkbench, { locale: 'en', autoFetch: true, signOutAction: vi.fn() }))

    // 初始 GET 500 -> 展示 role="alert" 可重试错误态
    const loadErr = host.querySelector('[data-slot="orgs-load-error"]')
    expect(loadErr).not.toBeNull()
    expect(loadErr?.getAttribute('role')).toBe('alert')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    // 点击重试恢复 -> 加载 3 个组织工作区
    listShouldFail = false
    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-action="retry-load-orgs"]')
    expect(retryBtn).not.toBeNull()
    await act(async () => retryBtn?.click())
    await flushUi()

    expect(host.querySelector('[data-slot="orgs-load-error"]')).toBeNull()
    expect(host.querySelectorAll('[data-slot="org-switch-item"]')).toHaveLength(3)

    // 依次验证 403（成员已被移除）、423（目标工作区已冻结）、500（网络/服务故障）：均保持原活跃工作区与缓存不变
    for (const [status, target, expectedReason] of [
      [403, viewerCode, 'member_removed_403'],
      [423, frozenCode, 'tenant_frozen_423'],
      [500, viewerCode, 'network_or_server_500'],
    ] as const) {
      nextSwitchStatus = status
      const btn = host.querySelector<HTMLButtonElement>(`button[data-action="switch-org"][data-target-org="${target}"]`)
      expect(btn).not.toBeNull()
      await act(async () => btn?.click())
      await flushUi()

      const errAlert = host.querySelector<HTMLElement>('[data-slot="switch-error-alert"]')
      expect(errAlert).not.toBeNull()
      expect(errAlert?.getAttribute('role')).toBe('alert')
      expect(errAlert?.getAttribute('data-failure-reason')).toBe(expectedReason)

      // 原活跃工作区、owner 写权限徽标与本地缓存毫发无损，绝无半切换污染
      expect(host.querySelector(`[data-slot="org-switch-item"][data-org-code="${ownerCode}"]`)?.getAttribute('aria-current')).toBe('true')
      expect(host.querySelector('[data-slot="active-role-badge"]')?.getAttribute('data-active-role')).toBe('owner')
      expect(host.querySelector('[data-slot="workspace-write-badge"]')).not.toBeNull()
      expect(window.localStorage.getItem('adm:cache:active-quotes')).toBe('["Q-KEEP-1"]')
    }

    // 英文界面全 DOM 零中文残留、零 36 位 UUID 泄漏，且所有按钮与操作链接满足 min-h-11（>=44px）
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)

    const interactiveEls = host.querySelectorAll<HTMLElement>('[data-workbench="org-switch"] button, [data-workbench="org-switch"] a[href]')
    expect(interactiveEls.length).toBeGreaterThanOrEqual(6)
    for (const el of interactiveEls) {
      expect(el.className, `交互控件缺少 min-h-11: ${el.outerHTML}`).toContain('min-h-11')
    }
  })
})
