// @vitest-environment happy-dom
// ADM-EDITOR-SITE-BASE-THEME（C3）：
// 隔离验收持久页面编辑画布的初始只读基础主题：
//   1) 由授权页面读取结果提供所属 siteId，在可信会话与明确站点作用域下读取已保存基础主题并传入画布（同租户两站不同主题互不串站，忽略客户端伪造 siteId，不预注入覆盖项）；
//   2) 未知主题与无配置时不回退首站，使用明确中性缺省且不暗示已保存状态；
//   3) 站点不可读、关联站点作用域异常及离线默认画布均安全回退中性缺省；保持未登录守卫、只读查询与既有锁/覆盖项不变。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import EditorPage from '@/app/editor/page'
import { AppShell } from '@/components/app-shell'

const { readSession, getDb, listSitePages, acquireLock, renewLock, releaseLock, lockStatus, listPages, versionHistory } = vi.hoisted(() => ({
  readSession: vi.fn(),
  getDb: vi.fn(),
  listSitePages: vi.fn(),
  acquireLock: vi.fn(),
  renewLock: vi.fn(),
  releaseLock: vi.fn(),
  lockStatus: vi.fn(),
  listPages: vi.fn(),
  versionHistory: vi.fn(),
}))

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('@/server/auth', () => ({ readSession, SESSION_COOKIE: 'admin_session' }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/editor-lifecycle', () => ({ listSitePages }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: acquireLock,
  renewLockAction: renewLock,
  releaseLockAction: releaseLock,
  lockStatusAction: lockStatus,
  listPagesAction: listPages,
  versionHistoryAction: versionHistory,
  versionDiffAction: vi.fn(),
  restoreVersionAction: vi.fn(),
  createPageAction: vi.fn(),
  duplicatePageAction: vi.fn(),
  renamePageRouteAction: vi.fn(),
  deletePageAction: vi.fn(),
}))
vi.mock('@puckeditor/core', () => ({
  Puck: (props: { config?: { root?: { render?: (p: { children: ReactNode }) => ReactNode } } }) =>
    h('div', { 'data-puck-stub': 'true' }, props.config?.root?.render?.({ children: h('div', { 'data-puck-slot': 'true' }) }) ?? null),
}))

let activeLocale: EnabledAdminLocale = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => activeLocale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: activeLocale, messages: MESSAGES[activeLocale], namespace }),
}))

const TENANT_A = 'c3b10000-0000-4000-8000-000000000001'
const USER_A = 'c3b10000-0000-4000-8000-000000000011'
const MEMBER_A = { tenantId: TENANT_A, userId: USER_A }

const SITE_FIRST = 'c3b10000-0000-4000-8000-000000000101'
const SITE_SECOND = 'c3b10000-0000-4000-8000-000000000102'
const SITE_UNKNOWN_THEME = 'c3b10000-0000-4000-8000-000000000103'
const SITE_NO_SETTINGS = 'c3b10000-0000-4000-8000-000000000104'
const SITE_UNREADABLE = 'c3b10000-0000-4000-8000-000000000105'

const PAGE_HOME_FIRST = 'c3b10000-0000-4000-8000-000000000201'
const PAGE_CUSTOM_SECOND = 'c3b10000-0000-4000-8000-000000000202'
const PAGE_CUSTOM_UNKNOWN = 'c3b10000-0000-4000-8000-000000000203'
const PAGE_CUSTOM_NO_SETTINGS = 'c3b10000-0000-4000-8000-000000000204'
const PAGE_CUSTOM_UNREADABLE = 'c3b10000-0000-4000-8000-000000000205'
const PAGE_BROKEN_SITE_REF = 'c3b10000-0000-4000-8000-000000000206'

// 预置主题基线色（来自 @platform/renderer/builtin-themes）：
//   默认中性缺省 lighting-studio: --color-primary = #0b4f8a, --color-bg = #ffffff
//   首站主题 machinery-midnight:  --color-primary = #38bdf8, --color-bg = #0b1120
//   二站主题 appliance-warmhome:  --color-primary = #9a3412, --color-bg = #fffdf9
const NEUTRAL_DEFAULT_PRIMARY = '#0b4f8a'
const NEUTRAL_DEFAULT_BG = '#ffffff'
const FIRST_SITE_BASE_PRIMARY = '#38bdf8'
const FIRST_SITE_BASE_BG = '#0b1120'
const FIRST_SITE_SAVED_OVERRIDE_PRIMARY = '#1e3a8a'
const SECOND_SITE_BASE_PRIMARY = '#9a3412'
const SECOND_SITE_BASE_BG = '#fffdf9'

function buildFixturePage(title: string): PageData {
  const formDef = coreRegistry.get('InquiryForm')
  if (!formDef) throw new Error('Missing InquiryForm block definition')
  return {
    root: { props: { title } },
    content: [{ type: 'InquiryForm', props: { ...structuredClone(formDef.defaults), id: 'form-1' } }],
  }
}

function buildSiteSettings(themeId: string, overrides?: Record<string, unknown>) {
  const base = structuredClone(buildDemoCompileInput().site.settings)
  return {
    ...base,
    theme: {
      id: themeId,
      ...(overrides ? { overrides } : {}),
    },
  }
}

type SyntheticSite = { id: string; tenant_id: string; settings: unknown; readable: boolean }
type SyntheticPage = {
  id: string
  tenant_id: string
  site_id: string
  route: string
  page_type: 'HOME' | 'CUSTOM'
  draft_version: number
  draft_data: { schemaVersion: number; locales: Record<string, PageData> }
}

describe('ADM-EDITOR-SITE-BASE-THEME — 编辑画布按页面所属站点只读接入已保存基础主题', () => {
  let host: HTMLDivElement
  let root: Root
  const network = vi.fn<typeof fetch>()
  const recordedSql: { sql: string; args: readonly unknown[]; ctx: unknown }[] = []

  const sites: SyntheticSite[] = [
    {
      id: SITE_FIRST,
      tenant_id: TENANT_A,
      // 即使首站存有 overrides，初始画布只接入已校验基础主题 ID，不篡改覆盖项状态
      settings: buildSiteSettings('machinery-midnight', { color: { primary: FIRST_SITE_SAVED_OVERRIDE_PRIMARY } }),
      readable: true,
    },
    {
      id: SITE_SECOND,
      tenant_id: TENANT_A,
      settings: buildSiteSettings('appliance-warmhome'),
      readable: true,
    },
    {
      id: SITE_UNKNOWN_THEME,
      tenant_id: TENANT_A,
      settings: buildSiteSettings('future-unregistered-theme'),
      readable: true,
    },
    {
      id: SITE_NO_SETTINGS,
      tenant_id: TENANT_A,
      settings: null,
      readable: true,
    },
    {
      id: SITE_UNREADABLE,
      tenant_id: TENANT_A,
      settings: buildSiteSettings('appliance-warmhome'),
      readable: false,
    },
  ]

  const makeDoc = (label: string) => ({
    schemaVersion: 1,
    locales: {
      'zh-CN': buildFixturePage(`${label}（中文）`),
      en: buildFixturePage(`${label} (EN)`),
    },
  })

  const pages: SyntheticPage[] = [
    { id: PAGE_HOME_FIRST, tenant_id: TENANT_A, site_id: SITE_FIRST, route: '/', page_type: 'HOME', draft_version: 3, draft_data: makeDoc('首站首页') },
    {
      id: PAGE_CUSTOM_SECOND,
      tenant_id: TENANT_A,
      site_id: SITE_SECOND,
      route: '/brand-b',
      page_type: 'CUSTOM',
      draft_version: 5,
      draft_data: makeDoc('二站页面'),
    },
    {
      id: PAGE_CUSTOM_UNKNOWN,
      tenant_id: TENANT_A,
      site_id: SITE_UNKNOWN_THEME,
      route: '/unknown-theme',
      page_type: 'CUSTOM',
      draft_version: 2,
      draft_data: makeDoc('未知主题页'),
    },
    {
      id: PAGE_CUSTOM_NO_SETTINGS,
      tenant_id: TENANT_A,
      site_id: SITE_NO_SETTINGS,
      route: '/no-settings',
      page_type: 'CUSTOM',
      draft_version: 1,
      draft_data: makeDoc('无主题配置页'),
    },
    {
      id: PAGE_CUSTOM_UNREADABLE,
      tenant_id: TENANT_A,
      site_id: SITE_UNREADABLE,
      route: '/unreadable-site',
      page_type: 'CUSTOM',
      draft_version: 4,
      draft_data: makeDoc('站点不可读页'),
    },
    {
      id: PAGE_BROKEN_SITE_REF,
      tenant_id: TENANT_A,
      site_id: 'not-a-valid-site-uuid',
      route: '/broken-scope',
      page_type: 'CUSTOM',
      draft_version: 1,
      draft_data: makeDoc('作用域异常页'),
    },
  ]

  function buildIsolatedDb() {
    return {
      asTenant: async (
        ctx: { tenantId: string; userId: string; actor: string },
        run: (tx: { query: (sql: string, args?: readonly unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<unknown>,
      ) =>
        run({
          query: async (sql: string, args: readonly unknown[] = []) => {
            recordedSql.push({ sql, args, ctx })
            const normalized = sql.replace(/\s+/g, ' ').trim()

            if (/\bfrom\s+page\b/i.test(normalized) && /\bpage_type\s*=\s*'HOME'/i.test(normalized)) {
              const [tenantId, siteId] = args
              const found = pages.find((p) => p.tenant_id === tenantId && p.site_id === siteId && p.page_type === 'HOME')
              return { rows: found ? [found] : [] }
            }

            if (/\bfrom\s+page\b/i.test(normalized)) {
              const [pageId, tenantId] = args
              const found = pages.find((p) => p.id === pageId && p.tenant_id === tenantId)
              if (!found) return { rows: [] }
              if (/\bfrom\s+site\b/i.test(normalized)) {
                const owningSite = sites.find((s) => s.id === found.site_id && s.tenant_id === tenantId && s.readable)
                return { rows: [{ ...found, site_settings: owningSite ? owningSite.settings : null }] }
              }
              return { rows: [found] }
            }

            if (/\bfrom\s+site\b/i.test(normalized)) {
              if (/\border\s+by\s+created_at\b/i.test(normalized)) {
                const [tenantId] = args
                const first = sites.find((s) => s.tenant_id === tenantId && s.readable)
                return { rows: first ? [{ id: first.id, settings: first.settings, revision: '2026-12-14T00:00:00.000000Z', writable: true }] : [] }
              }
              const [siteId, tenantId] = args
              const explicit = sites.find((s) => s.id === siteId && s.tenant_id === tenantId && s.readable)
              return { rows: explicit ? [{ id: explicit.id, settings: explicit.settings, revision: '2026-12-14T00:00:00.000000Z', writable: true }] : [] }
            }

            return { rows: [] }
          },
        }),
    }
  }

  beforeEach(() => {
    vi.resetAllMocks()
    recordedSql.length = 0
    activeLocale = 'zh-CN'
    const win = window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }
    win.happyDOM.setViewport({ width: 1280, height: 900 })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', network.mockRejectedValue(new Error('Unexpected network request')))

    readSession.mockResolvedValue(MEMBER_A)
    getDb.mockResolvedValue(buildIsolatedDb())
    listSitePages.mockResolvedValue([])
    acquireLock.mockResolvedValue({ ok: true, acquired: true, holderUserId: USER_A, holderName: 'Editor A', expiresAt: '2026-12-14T08:00:00.000Z' })
    renewLock.mockResolvedValue({ ok: true, renewed: true, expiresAt: '2026-12-14T08:02:00.000Z' })
    releaseLock.mockResolvedValue({ ok: true, released: true })
    lockStatus.mockResolvedValue({ ok: true, status: { locked: false } })
    listPages.mockResolvedValue({ ok: true, pages: [] })
    versionHistory.mockResolvedValue({ ok: true, currentDraftVersion: 1, versions: [], nextBefore: null })

    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
    expect(network).not.toHaveBeenCalled()
    for (const entry of recordedSql) {
      expect(entry.sql.trim()).toMatch(/^select\b/i)
      expect(entry.ctx).toMatchObject({ tenantId: TENANT_A, userId: USER_A, actor: 'MEMBER' })
    }
  })

  async function renderEditor(searchParams?: Record<string, string | string[] | undefined>, locale: EnabledAdminLocale = 'zh-CN') {
    activeLocale = locale
    const element = await EditorPage(searchParams ? { searchParams: Promise.resolve(searchParams as { pageId?: string | string[] }) } : undefined)
    expect(element.type).toBe(AppShell)
    const children = await AppShell(element.props)
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children }))
    })
    const main = host.querySelector<HTMLElement>('main#main')
    if (!main) throw new Error('Missing editor main#main')
    const canvasRoot = main.querySelector<HTMLElement>('[data-editor-canvas="true"]')
    if (!canvasRoot) throw new Error('Missing [data-editor-canvas="true"] canvas root')
    return {
      main,
      canvasRoot,
      primary: canvasRoot.style.getPropertyValue('--color-primary').trim().toLowerCase(),
      bg: canvasRoot.style.getPropertyValue('--color-bg').trim().toLowerCase(),
    }
  }

  it('1. 同租户两站不同主题：分别按页面所属站点加载对应基础主题，忽略客户端传入的 siteId，且不把已存覆盖项混入初始基础主题', async () => {
    // 1) 默认首页（无 pageId，即便客户端伪造 searchParams.siteId 指向二站也必须忽略）：使用首站基础主题 machinery-midnight
    const firstHome = await renderEditor({ siteId: SITE_SECOND })
    expect(firstHome.primary).toBe(FIRST_SITE_BASE_PRIMARY)
    expect(firstHome.primary).not.toBe(FIRST_SITE_SAVED_OVERRIDE_PRIMARY)
    expect(firstHome.bg).toBe(FIRST_SITE_BASE_BG)

    // 2) 打开二站页面（即便客户端伪造 searchParams.siteId 指向首站也必须按授权页面结果所属 SITE_SECOND 读取）：使用二站基础主题 appliance-warmhome
    const secondPage = await renderEditor({ pageId: PAGE_CUSTOM_SECOND, siteId: SITE_FIRST }, 'en')
    expect(secondPage.primary).toBe(SECOND_SITE_BASE_PRIMARY)
    expect(secondPage.bg).toBe(SECOND_SITE_BASE_BG)

    // 3) 显式按 pageId 打开首站页面（客户端伪造 siteId 指向二站）：仍准确加载首站基础主题
    const firstById = await renderEditor({ pageId: PAGE_HOME_FIRST, siteId: SITE_SECOND })
    expect(firstById.primary).toBe(FIRST_SITE_BASE_PRIMARY)
    expect(firstById.bg).toBe(FIRST_SITE_BASE_BG)
  })

  it('2. 未知主题与无主题配置：绝不回退到同租户首站主题，统一使用明确中性缺省且不暗示样式已保存状态', async () => {
    // 同租户首站确已生效 machinery-midnight，证明后续中性缺省并非首站本身就是缺省
    const activeFirst = await renderEditor({ pageId: PAGE_HOME_FIRST })
    expect(activeFirst.primary).toBe(FIRST_SITE_BASE_PRIMARY)

    const unknownThemeView = await renderEditor({ pageId: PAGE_CUSTOM_UNKNOWN }, 'zh-CN')
    expect(unknownThemeView.primary).toBe(NEUTRAL_DEFAULT_PRIMARY)
    expect(unknownThemeView.bg).toBe(NEUTRAL_DEFAULT_BG)
    expect(unknownThemeView.primary).not.toBe(FIRST_SITE_BASE_PRIMARY)
    expect(unknownThemeView.main.textContent).not.toContain(MESSAGES['zh-CN'].editor.themeSaved)

    const noSettingsView = await renderEditor({ pageId: PAGE_CUSTOM_NO_SETTINGS }, 'en')
    expect(noSettingsView.primary).toBe(NEUTRAL_DEFAULT_PRIMARY)
    expect(noSettingsView.bg).toBe(NEUTRAL_DEFAULT_BG)
    expect(noSettingsView.primary).not.toBe(FIRST_SITE_BASE_PRIMARY)
    expect(noSettingsView.main.textContent).not.toContain(MESSAGES.en.editor.themeSaved)
  })

  it('3. 站点不可读、页面站点作用域不可确认、离线默认画布及未登录守卫：均不回退首站，安全呈现中性缺省并保持权限边界', async () => {
    const activeSecond = await renderEditor({ pageId: PAGE_CUSTOM_SECOND })
    expect(activeSecond.primary).toBe(SECOND_SITE_BASE_PRIMARY)

    // 所属站点不可读（SITE_UNREADABLE）：页面草稿照常打开，画布使用中性缺省，绝不回退到 SITE_FIRST
    const unreadableView = await renderEditor({ pageId: PAGE_CUSTOM_UNREADABLE })
    expect(unreadableView.primary).toBe(NEUTRAL_DEFAULT_PRIMARY)
    expect(unreadableView.primary).not.toBe(FIRST_SITE_BASE_PRIMARY)

    // 页面记录的 site_id 非合法 UUID（无法确认所属站点）：绝不回退首站
    const brokenScopeView = await renderEditor({ pageId: PAGE_BROKEN_SITE_REF })
    expect(brokenScopeView.primary).toBe(NEUTRAL_DEFAULT_PRIMARY)
    expect(brokenScopeView.primary).not.toBe(FIRST_SITE_BASE_PRIMARY)

    // 数据库不可用 -> 默认离线演示画布：使用中性缺省与未连接提示
    getDb.mockRejectedValueOnce(new Error('db-offline'))
    const offlineView = await renderEditor({ pageId: PAGE_CUSTOM_SECOND }, 'zh-CN')
    expect(offlineView.primary).toBe(NEUTRAL_DEFAULT_PRIMARY)
    expect(offlineView.main.textContent).toContain(MESSAGES['zh-CN'].editor.notConnected)
    expect(offlineView.main.textContent).not.toContain(MESSAGES['zh-CN'].editor.themeSaved)

    // 未登录守卫保持不变：不触碰数据库
    const sqlCountBeforeUnauth = recordedSql.length
    readSession.mockResolvedValueOnce(null)
    await expect(renderEditor({ pageId: PAGE_CUSTOM_SECOND })).rejects.toMatchObject({
      digest: expect.stringContaining(';/login;'),
    })
    expect(recordedSql).toHaveLength(sqlCountBeforeUnauth)
  })
})
