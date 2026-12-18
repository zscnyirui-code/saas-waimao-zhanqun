// @vitest-environment happy-dom
// ADM-SITE-PAGES-LIVE 独立验收锁测（J2-03 TDD 先红后锁再绿 · UI-DK-07）：
// 1. 独占路径边界：仅新增 apps/admin/src/app/site/pages/live/**，零改动既有 apps/admin/src/app/site/pages/page.tsx 与全局 messages/*.json；
//    纯同构模型零 'use client'，Tokens v2 零硬编码十六进制色值/零 rgb()/零 100vw，原生 <dialog> + showModal() + aria-labelledby 零冗余 role="dialog"/aria-modal；
// 2. 双语对称与文案卫生：messages.zh-CN.json 与 messages.en.json 100% 递归键集对称、英文零中文残留、全量零内部研发/画框编号（UI-DK-07/D05/D06/newNav/B-00* 等）；
// 3. 真实页面清单与编辑器深链：读取 GET /api/merchant/pages，页面行数严格等于返回条数，展示标题、路由、多语种覆盖徽标、草稿/已发布状态、最后更新时间，
//    点击「进入编辑器」精准跳转 /editor?page=<encodeURIComponent(pageId)>；空数组展示诚实空态并引导「新建页面」，绝不渲染 6 个写死静态槽位；
// 4. 当前主题摘要与站点维护台总览栏：汇总当前线上版本号、待发布草稿页数、主域名连接状态、最近质检状态（未接入项诚实展示「待接入」，绝不伪造为 0），
//    展示当前启用主题名称与配色摘要，提供「在编辑器中修改样式」深链与切换主题模板入口；
// 5. 页面级 Meta 设置真实保存（原生 <dialog>）：编辑标题、搜索摘要描述、分享图片引用与 noindex 开关，提交 PATCH /api/merchant/pages/:id/meta（携带 expectedVersion），
//    空标题拦截（0 请求发出、aria-invalid="true"、聚焦首个错误字段）、保存成功刷新列表、409 版本冲突提示与刷新最新、403 只读成员 0 写入口、500/501 保留输入草稿可重试；
// 6. 站点统计与买家同意横幅联动状态卡：读取 GET /api/merchant/sites/:siteId/analytics-settings 只读展示第一方匿名统计状态、第三方统计标识（掩码脱敏）及
//    买家 Cookie 同意横幅联动状态（明示“访客拒绝可选追踪时不加载第三方统计脚本”），全控件 min-h-11（>=44px），36 位 UUID 全量脱敏，1440/390 零横向溢出。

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
const ADMIN_SRC = resolve(HERE, '../src')
const ROUTE_DIR = resolve(ADMIN_SRC, 'app/site/pages/live')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const TENANT_UUID = '10101010-2020-4030-8040-505050505050'
const USER_UUID = '20202020-3030-4040-8050-606060606060'
const SITE_UUID = '30303030-4040-4050-8060-707070707070'
const PAGE_HOME_UUID = 'aaaaaaaa-1111-4222-8333-444444444401'
const PAGE_OEM_UUID = 'bbbbbbbb-2222-4333-8444-555555555502'
const PAGE_CASE_ID = 'page_custom_solar_2026'
const ASSET_UUID = 'cccccccc-3333-4444-8555-666666666603'

type SiteShortRefPrefix = 'PG' | 'SITE' | 'THM' | 'TRK' | 'REF'
type PageMetaValidationErrorCode = 'TITLE_REQUIRED' | 'TITLE_TOO_LONG' | 'DESCRIPTION_TOO_LONG' | 'INVALID_OG_IMAGE_REF'

interface ActorPagesAccess {
  readonly actorRole: 'owner' | 'admin' | 'member' | 'viewer'
  readonly isReadOnly: boolean
  readonly canEditPageMeta: boolean
}

interface NormalizedPageLocaleBadge {
  readonly locale: string
  readonly status: 'up_to_date' | 'stale' | 'draft'
}

interface NormalizedPageMeta {
  readonly title: string
  readonly description: string
  readonly ogImageRef: string
  readonly noindex: boolean
}

interface NormalizedSitePageRow {
  readonly id: string
  readonly shortRef: string
  readonly title: string
  readonly route: string
  readonly pageType: string
  readonly publishStatus: 'published' | 'draft' | 'modified'
  readonly version: number
  readonly locales: readonly NormalizedPageLocaleBadge[]
  readonly updatedAtUtc: string | null
  readonly editorHref: string
  readonly meta: NormalizedPageMeta
}

type OverviewMetricValue<T> = { readonly state: 'connected'; readonly value: T } | { readonly state: 'unconnected' }

interface NormalizedThemeSummary {
  readonly state: 'connected' | 'unconnected'
  readonly themeId: string | null
  readonly themeName: string | null
  readonly industryKey: string | null
  readonly modeKey: 'light' | 'dark' | 'editorial' | 'technical'
  readonly layoutKey: string | null
  readonly editorStyleHref: string
  readonly switchThemeHref: string
}

interface NormalizedSiteOverviewBar {
  readonly siteId: string | null
  readonly siteShortRef: string | null
  readonly liveVersion: OverviewMetricValue<number | 'unpublished'>
  readonly pendingDraftPages: OverviewMetricValue<number>
  readonly primaryDomain: OverviewMetricValue<{
    readonly status: 'active' | 'pending' | 'unbound' | 'failed'
    readonly hostname: string | null
  }>
  readonly latestQa: OverviewMetricValue<'passed' | 'blocked' | 'pending' | 'none'>
  readonly theme: NormalizedThemeSummary
}

interface NormalizedPagesWorkspaceSnapshot {
  readonly access: ActorPagesAccess
  readonly pages: readonly NormalizedSitePageRow[]
  readonly overview: NormalizedSiteOverviewBar
}

interface PageMetaDraftInput {
  readonly title: string
  readonly description: string
  readonly ogImageRef: string
  readonly noindex: boolean
}

type PageMetaValidationResult =
  | { readonly ok: true; readonly cleaned: NormalizedPageMeta }
  | {
      readonly ok: false
      readonly fieldErrors: Partial<Record<'title' | 'description' | 'ogImageRef', PageMetaValidationErrorCode>>
      readonly firstInvalidField: 'title' | 'description' | 'ogImageRef'
    }

interface NormalizedAnalyticsConsentSnapshot {
  readonly firstPartyStatus: 'enabled' | 'disabled'
  readonly thirdPartyConfigured: boolean
  readonly thirdPartyProvider: string | null
  readonly thirdPartyMaskedId: string | null
  readonly consentBannerStatus: 'enforced' | 'standby_no_third_party'
  readonly rejectBlocksThirdPartyScripts: true
}

interface SitePagesLiveModelModule {
  readonly SITE_PAGES_LIVE_ENDPOINTS: {
    readonly pagesList: string
    readonly pageMeta: (pageId: string) => string
    readonly siteAnalyticsSettings: (siteId: string) => string
    readonly editorPageDeepLink: (pageId: string) => string
    readonly editorThemeDeepLink: string
    readonly editorCreatePageDeepLink: string
    readonly themeSwitchHref: string
  }
  readonly containsRawUuid: (value: string) => boolean
  readonly toShortSiteRef: (rawId: string, prefix?: SiteShortRefPrefix) => string
  readonly redactRawUuids: (value: string, prefix?: SiteShortRefPrefix) => string
  readonly buildSitePagesScopeKey: (tenantId: string, userId: string, locale: string) => string
  readonly formatUtcTimestamp: (iso: string | null | undefined) => string | null
  readonly maskAnalyticsIdentifier: (rawId: string | null | undefined) => string | null
  readonly evaluatePagesActorAccess: (params: {
    readonly actorRole?: string | null
    readonly canEditPages?: boolean | null
    readonly forbidden403?: boolean
  }) => ActorPagesAccess
  readonly normalizePagesWorkspacePayload: (payload: unknown, uiLocale?: EnabledAdminLocale) => NormalizedPagesWorkspaceSnapshot
  readonly filterSitePages: (
    pages: readonly NormalizedSitePageRow[],
    filter: { readonly status?: 'all' | 'published' | 'draft'; readonly query?: string },
  ) => readonly NormalizedSitePageRow[]
  readonly validatePageMetaDraft: (draft: PageMetaDraftInput) => PageMetaValidationResult
  readonly normalizeAnalyticsSettingsPayload: (payload: unknown) => NormalizedAnalyticsConsentSnapshot | null
}

interface SitePagesLiveWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialSnapshot?: unknown
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
}

interface SitePagesLiveWorkbenchModule {
  readonly SitePagesLiveWorkbench: ComponentType<SitePagesLiveWorkbenchProps>
}

interface SitePagesLivePageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function importRouteModule<T>(relPath: string): Promise<T> {
  const abs = resolve(ROUTE_DIR, relPath)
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

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function jsonResponse(status: number, body: unknown, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'private, no-store',
      ...extraHeaders,
    },
  })
}

function changeFieldValue(el: HTMLInputElement | HTMLTextAreaElement, nextValue: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value')
  descriptor?.set?.call(el, nextValue)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function toggleCheckbox(el: HTMLInputElement, checked: boolean): void {
  if (el.checked !== checked) {
    el.click()
  }
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await new Promise((r) => setTimeout(r, 0))
  })
}

function buildLivePagesPayload(overrides?: Record<string, unknown>) {
  return {
    actorRole: 'owner',
    canEditPages: true,
    site: {
      id: SITE_UUID,
      liveVersion: 5,
      pendingDraftCount: 2,
      primaryDomainStatus: 'active',
      primaryDomainHost: 'www.harbor-lighting.example',
      latestQaStatus: 'passed',
      theme: {
        id: 'lighting-studio',
      },
    },
    pages: [
      {
        id: PAGE_HOME_UUID,
        title: 'Industrial LED Solutions | Harbor Lighting',
        route: '/',
        pageType: 'HOME',
        status: 'PUBLISHED',
        version: 4,
        locales: [
          { locale: 'en', status: 'UP_TO_DATE' },
          { locale: 'zh-CN', status: 'UP_TO_DATE' },
        ],
        updatedAt: '2026-12-16T09:15:00.000Z',
        meta: {
          title: 'Industrial LED Solutions | Harbor Lighting',
          description: 'Direct B2B commercial and high-bay LED fixtures with verified factory specifications.',
          ogImageRef: '/assets/share/home-cover.webp',
          noindex: false,
        },
      },
      {
        id: PAGE_OEM_UUID,
        title: 'OEM Engineering & Custom Fixtures',
        route: '/oem-engineering',
        pageType: 'CUSTOM',
        status: 'DRAFT',
        version: 2,
        locales: [
          { locale: 'en', status: 'UP_TO_DATE' },
          { locale: 'zh-TW', status: 'STALE' },
        ],
        updatedAt: '2026-12-16T14:40:00.000Z',
        meta: {
          title: 'OEM Engineering & Custom Fixtures',
          description: 'Submit photometric requirements and custom housing drawings.',
          ogImageRef: `https://cdn.harbor-lighting.example/og/${ASSET_UUID}.webp`,
          noindex: true,
        },
      },
      {
        id: PAGE_CASE_ID,
        title: 'Warehouse Retrofit Case Study',
        route: '/cases/warehouse-retrofit',
        pageType: 'CUSTOM',
        status: 'HAS_UNPUBLISHED_CHANGES',
        version: 7,
        locales: ['en'],
        updatedAt: '2026-12-17T03:05:00.000Z',
        meta: {
          title: 'Warehouse Retrofit Case Study',
          description: 'Verified lumen maintenance and installation metrics.',
          ogImageRef: '',
          noindex: false,
        },
      },
    ],
    ...overrides,
  }
}

function buildAnalyticsSettingsPayload(overrides?: Record<string, unknown>) {
  return {
    siteId: SITE_UUID,
    firstPartyAnalytics: {
      enabled: true,
      cookieless: true,
    },
    thirdPartyAnalytics: {
      provider: 'GA4',
      measurementId: 'G-8492037165',
    },
    consentBanner: {
      enabled: true,
      enforcePriorConsent: true,
      rejectOptionalBlocksThirdParty: true,
    },
    ...overrides,
  }
}

function assertNoVisibleUuidLeak(container: Element): void {
  expect(container.textContent ?? '').not.toMatch(RAW_UUID_RE)
  // 除精准编辑器深链 href="/editor?page=..." 外，DOM 属性与 HTML 不得包含任何 36 位原始 UUID
  const sanitizedHtml = container.innerHTML.replace(/href="\/editor\?page=[^"]*"/g, 'href="/editor?page=REDACTED"')
  expect(sanitizedHtml).not.toMatch(RAW_UUID_RE)
}

describe('ADM-SITE-PAGES-LIVE · 站点真实页面清单、主题深链、页面 Meta 保存与统计同意联动专页', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchMock = vi.fn()

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({ tenantId: TENANT_UUID, userId: USER_UUID })
    isUnprovisionedLocalDemoSessionMock.mockReset().mockResolvedValue(false)
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

    if (typeof HTMLDialogElement !== 'undefined') {
      if (typeof HTMLDialogElement.prototype.showModal !== 'function') {
        HTMLDialogElement.prototype.showModal = function showModalPolyfill(this: HTMLDialogElement) {
          this.setAttribute('open', '')
        }
      }
      if (typeof HTMLDialogElement.prototype.close !== 'function') {
        HTMLDialogElement.prototype.close = function closePolyfill(this: HTMLDialogElement, returnValue?: string) {
          if (returnValue !== undefined) this.returnValue = returnValue
          this.removeAttribute('open')
          this.dispatchEvent(new Event('close'))
        }
      }
    }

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

  async function mountWithIntl(locale: EnabledAdminLocale, node: ReactNode): Promise<void> {
    const providerProps = {
      locale,
      messages: MESSAGES[locale],
      timeZone: 'UTC',
      children: node,
    }
    await act(async () => {
      root.render(h(NextIntlClientProvider, providerProps))
    })
  }

  it('1. 独占目录文件完备、模型零 use client、Tokens v2 零硬编码色值、原生 <dialog> 零冗余 ARIA，且既有 /site/pages 零受影响', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'site-pages-live-model.ts',
      'page-meta-edit-dialog.tsx',
      'site-pages-live-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(ROUTE_DIR, file)), `缺少文件 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(ROUTE_DIR, 'site-pages-live-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const errorSrc = readFileSync(join(ROUTE_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const pageSrc = readFileSync(join(ROUTE_DIR, 'page.tsx'), 'utf8')
    expect(pageSrc).toContain('requireSession')
    expect(pageSrc).toContain('isUnprovisionedLocalDemoSession')
    expect(pageSrc).toContain('AppShell')
    expect(pageSrc).toContain('LocalDemoNotice')

    const dialogSrc = readFileSync(join(ROUTE_DIR, 'page-meta-edit-dialog.tsx'), 'utf8')
    expect(dialogSrc).toContain('<dialog')
    expect(dialogSrc).toContain('showModal')
    expect(dialogSrc).toContain('aria-labelledby')
    expect(dialogSrc).not.toMatch(/role\s*=\s*['"]dialog['"]/)
    expect(dialogSrc).not.toMatch(/aria-modal/)

    for (const entry of readdirSync(ROUTE_DIR)) {
      if (!entry.endsWith('.ts') && !entry.endsWith('.tsx')) continue
      const code = stripComments(readFileSync(join(ROUTE_DIR, entry), 'utf8'))
      expect(code, `${entry} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(code, `${entry} 禁止硬编码 rgb/hsl 函数`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(code, `${entry} 禁止使用 100vw`).not.toMatch(/\b100vw\b/)
      expect(code, `${entry} 禁止任意字号类`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
    }

    // 确认既有 apps/admin/src/app/site/pages/page.tsx 完好无损
    const legacyPagesSrc = readFileSync(resolve(ADMIN_SRC, 'app/site/pages/page.tsx'), 'utf8')
    expect(legacyPagesSrc).toContain("const PAGE_KEYS = ['home', 'products', 'factory', 'quality', 'about', 'contact'] as const")
  })

  it('2. 中英双语消息 100% 递归键集对称、英文零中文残留、零原始 UUID 与零内部规格/画框编号泄露', () => {
    const zh = flattenStrings(JSON.parse(readFileSync(join(ROUTE_DIR, 'messages.zh-CN.json'), 'utf8')))
    const en = flattenStrings(JSON.parse(readFileSync(join(ROUTE_DIR, 'messages.en.json'), 'utf8')))

    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
    expect(Object.keys(zh).length).toBeGreaterThan(40)

    const forbiddenInternalCodeRe =
      /\b(?:UI-DK-\d+|D05|D06|D07|D08|D32|newNav|B-00\d|A3-\d+|B2-\d+|C9-\d+|L09|L12|R3|I1|I3|O11)\b|不展示写死假数|本地预览模拟|就绪（模拟）|本地接管演练|本地草稿演练|绝不展示虚构成功率|原型演示/i

    for (const [k, v] of Object.entries(en)) {
      expect(v.trim(), `en 空值: ${k}`).not.toBe('')
      expect(v, `en 残留中文: ${k}`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `en 泄露内部编号: ${k}`).not.toMatch(forbiddenInternalCodeRe)
      expect(v, `en 泄露 UUID: ${k}`).not.toMatch(RAW_UUID_RE)
    }

    for (const [k, v] of Object.entries(zh)) {
      expect(v.trim(), `zh-CN 空值: ${k}`).not.toBe('')
      expect(v, `zh-CN 泄露内部编号: ${k}`).not.toMatch(forbiddenInternalCodeRe)
      expect(v, `zh-CN 泄露 UUID: ${k}`).not.toMatch(RAW_UUID_RE)
    }

    // 同意横幅联动红线明示文案核对
    expect(Object.values(zh).some((v) => v.includes('访客拒绝可选追踪时不加载第三方统计脚本'))).toBe(true)
  })

  it('3. 纯同构模型校验：UUID 脱敏、统计标识掩码、未接入项不伪造为 0、编辑器深链编码、角色权限与 Meta 表单校验', async () => {
    const model = await importRouteModule<SitePagesLiveModelModule>('site-pages-live-model.ts')

    expect(model.SITE_PAGES_LIVE_ENDPOINTS.pagesList).toBe('/api/merchant/pages')
    expect(model.SITE_PAGES_LIVE_ENDPOINTS.pageMeta('pg/special id')).toBe('/api/merchant/pages/pg%2Fspecial%20id/meta')
    expect(model.SITE_PAGES_LIVE_ENDPOINTS.siteAnalyticsSettings(SITE_UUID)).toBe(`/api/merchant/sites/${encodeURIComponent(SITE_UUID)}/analytics-settings`)
    expect(model.SITE_PAGES_LIVE_ENDPOINTS.editorPageDeepLink('page/with space')).toBe('/editor?page=page%2Fwith%20space')

    expect(model.containsRawUuid(`err: ${PAGE_HOME_UUID}`)).toBe(true)
    expect(model.redactRawUuids(`page=${PAGE_HOME_UUID} site=${SITE_UUID}`, 'PG')).not.toMatch(RAW_UUID_RE)
    expect(model.buildSitePagesScopeKey(TENANT_UUID, USER_UUID, 'zh-CN')).not.toMatch(RAW_UUID_RE)
    expect(model.formatUtcTimestamp('2026-12-16T09:15:00.000Z')).toBe('2026-12-16 09:15 UTC')

    // 第三方统计 ID 掩码脱敏（既不暴露完整明文，也不泄露 36 位 UUID）
    const maskedGa = model.maskAnalyticsIdentifier('G-8492037165')
    expect(maskedGa).not.toBe('G-8492037165')
    expect(maskedGa).toContain('••••')
    const maskedUuidTracker = model.maskAnalyticsIdentifier(SITE_UUID)
    expect(maskedUuidTracker).not.toMatch(RAW_UUID_RE)
    expect(model.maskAnalyticsIdentifier('   ')).toBeNull()

    // 未接入的总览字段诚实保持 unconnected，绝不伪造为 0
    const sparseSnapshot = model.normalizePagesWorkspacePayload({
      actorRole: 'viewer',
      pages: [],
      site: {
        id: SITE_UUID,
        liveVersion: null,
        pendingDraftCount: null,
        primaryDomainStatus: null,
        latestQaStatus: null,
      },
    })
    expect(sparseSnapshot.access.isReadOnly).toBe(true)
    expect(sparseSnapshot.access.canEditPageMeta).toBe(false)
    expect(sparseSnapshot.overview.liveVersion.state).toBe('unconnected')
    expect(sparseSnapshot.overview.pendingDraftPages.state).toBe('unconnected')
    expect(sparseSnapshot.overview.primaryDomain.state).toBe('unconnected')
    expect(sparseSnapshot.overview.latestQa.state).toBe('unconnected')
    expect(sparseSnapshot.overview.theme.state).toBe('unconnected')

    // Meta 校验：空标题、超长标题/描述、危险协议分享图拦截
    const emptyTitle = model.validatePageMetaDraft({ title: '   ', description: 'ok', ogImageRef: '', noindex: false })
    expect(emptyTitle.ok).toBe(false)
    if (!emptyTitle.ok) {
      expect(emptyTitle.firstInvalidField).toBe('title')
      expect(emptyTitle.fieldErrors.title).toBe('TITLE_REQUIRED')
    }

    const unsafeImage = model.validatePageMetaDraft({
      title: 'Valid Title',
      description: 'Valid description',
      ogImageRef: 'javascript:alert(1)',
      noindex: true,
    })
    expect(unsafeImage.ok).toBe(false)
    if (!unsafeImage.ok) {
      expect(unsafeImage.firstInvalidField).toBe('ogImageRef')
      expect(unsafeImage.fieldErrors.ogImageRef).toBe('INVALID_OG_IMAGE_REF')
    }

    const validMeta = model.validatePageMetaDraft({
      title: '  Industrial LED Catalog  ',
      description: '  Verified photometric data sheets.  ',
      ogImageRef: '/assets/og/catalog.webp',
      noindex: true,
    })
    expect(validMeta).toEqual({
      ok: true,
      cleaned: {
        title: 'Industrial LED Catalog',
        description: 'Verified photometric data sheets.',
        ogImageRef: '/assets/og/catalog.webp',
        noindex: true,
      },
    })
  })

  it.each(['zh-CN', 'en'] as const)('4. %s · RSC page.tsx、loading.tsx 与 error.tsx 路由状态边界与零敏感信息泄露', async (locale) => {
    activeLocale = locale

    const loadingMod = await importRouteModule<{ default: () => Promise<ReactNode> }>('loading.tsx')
    await mountWithIntl(locale, await loadingMod.default())
    const loadingSection = host.querySelector('[data-route-state="loading"]')
    expect(loadingSection).not.toBeNull()
    expect(loadingSection?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')
    if (locale === 'en') expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    const errorMod = await importRouteModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')
    const resetSpy = vi.fn()
    const leakyErr = Object.assign(new Error(`FATAL postgres://admin:secret@db.internal/pages ${TENANT_UUID}`), {
      digest: 'SITE_LIVE_ERR_801',
      stack: 'Error: leaked-internal-frame\n  at /srv/secret.ts:12:4',
    })
    await mountWithIntl(locale, h(errorMod.default, { error: leakyErr, reset: resetSpy }))
    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('main')).toBeNull()
    const errText = host.textContent ?? ''
    expect(errText).not.toContain('postgres://')
    expect(errText).not.toContain('leaked-internal-frame')
    expect(errText).not.toMatch(RAW_UUID_RE)
    expect(errText).toContain('SITE_LIVE_ERR_801')
    if (locale === 'en') expect(errText).not.toMatch(/[\u4e00-\u9fff]/)

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)

    // 未开通本地演示租户守卫渲染 LocalDemoNotice
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const pageMod = await importRouteModule<SitePagesLivePageModule>('page.tsx')
    const demoShell = await pageMod.default()
    await mountWithIntl(locale, demoShell.props.children)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
    assertNoVisibleUuidLeak(host)

    // 会话守卫拒绝时不渲染内容
    const authErr = new Error('UNAUTHENTICATED')
    requireSessionMock.mockRejectedValueOnce(authErr)
    await expect(pageMod.default()).rejects.toBe(authErr)
  })

  it('5. 真实页面清单渲染与编辑器深链：行数严格等于接口返回条数，展示多语种覆盖/状态/时间并精准跳转 /editor?page=<encodeURIComponent(pageId)>', async () => {
    const { SitePagesLiveWorkbench } = await importRouteModule<SitePagesLiveWorkbenchModule>('site-pages-live-workbench.tsx')

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/merchant/pages') return jsonResponse(200, buildLivePagesPayload())
      if (url === `/api/merchant/sites/${encodeURIComponent(SITE_UUID)}/analytics-settings`) {
        return jsonResponse(200, buildAnalyticsSettingsPayload())
      }
      return jsonResponse(404, { error: 'unexpected url' })
    })

    await mountWithIntl('zh-CN', h(SitePagesLiveWorkbench, { locale: 'zh-CN', viewportMode: 'desktop' }))
    await flushUi()

    const tableRows = host.querySelectorAll<HTMLTableRowElement>('table[data-pages-table="desktop"] tbody tr[data-page-row]')
    expect(tableRows.length).toBe(3)

    // 校验每行标题、路由、实际语种覆盖徽标（不伪造固定三语）、状态与精准深链
    const row0 = tableRows[0]
    expect(row0?.textContent).toContain('Industrial LED Solutions | Harbor Lighting')
    expect(row0?.textContent).toContain('/')
    expect(row0?.textContent).toContain('2026-12-16 09:15 UTC')
    expect(row0?.querySelectorAll('[data-locale-badge]').length).toBe(2)
    expect(row0?.querySelector<HTMLAnchorElement>('a[data-page-action="open-editor"]')?.getAttribute('href')).toBe(
      `/editor?page=${encodeURIComponent(PAGE_HOME_UUID)}`,
    )

    const row1 = tableRows[1]
    expect(row1?.textContent).toContain('/oem-engineering')
    expect(row1?.querySelector('[data-noindex-badge="true"]')).not.toBeNull()
    expect(row1?.querySelector<HTMLAnchorElement>('a[data-page-action="open-editor"]')?.getAttribute('href')).toBe(
      `/editor?page=${encodeURIComponent(PAGE_OEM_UUID)}`,
    )

    const row2 = tableRows[2]
    expect(row2?.textContent).toContain('/cases/warehouse-retrofit')
    expect(row2?.querySelectorAll('[data-locale-badge]').length).toBe(1)
    expect(row2?.querySelector<HTMLAnchorElement>('a[data-page-action="open-editor"]')?.getAttribute('href')).toBe(
      `/editor?page=${encodeURIComponent(PAGE_CASE_ID)}`,
    )

    assertNoVisibleUuidLeak(host)
  })

  it('6. 空数组诚实空态：GET /api/merchant/pages 返回 [] 时展示新建页面引导，绝不渲染写死的 6 个假静态槽位', async () => {
    const { SitePagesLiveWorkbench } = await importRouteModule<SitePagesLiveWorkbenchModule>('site-pages-live-workbench.tsx')

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/merchant/pages') {
        return jsonResponse(200, {
          actorRole: 'owner',
          site: {
            id: SITE_UUID,
            liveVersion: 'unpublished',
            pendingDraftCount: 0,
            primaryDomainStatus: 'unbound',
            latestQaStatus: 'none',
          },
          pages: [],
        })
      }
      if (url === `/api/merchant/sites/${encodeURIComponent(SITE_UUID)}/analytics-settings`) {
        return jsonResponse(200, buildAnalyticsSettingsPayload({ thirdPartyAnalytics: null }))
      }
      return jsonResponse(404, {})
    })

    await mountWithIntl('zh-CN', h(SitePagesLiveWorkbench, { locale: 'zh-CN' }))
    await flushUi()

    expect(host.querySelector('[data-pages-empty="true"]')).not.toBeNull()
    expect(host.querySelectorAll('tbody tr').length).toBe(0)
    expect(host.querySelectorAll('[data-page-row]').length).toBe(0)
    expect(host.querySelectorAll('[data-page-card]').length).toBe(0)

    const createLink = host.querySelector<HTMLAnchorElement>('a[data-empty-action="create-page"]')
    expect(createLink).not.toBeNull()
    expect(createLink?.getAttribute('href')).toBe('/editor')
    expect(createLink?.className).toContain('min-h-11')

    // 绝对不出现写死的 6 个静态槽位路径
    const fullText = host.textContent ?? ''
    for (const fakeRoute of ['/products', '/factory', '/quality', '/about', '/contact']) {
      expect(fullText).not.toContain(fakeRoute)
    }
    assertNoVisibleUuidLeak(host)
  })

  it('7. 站点维护台总览栏与当前主题摘要卡：未接入项诚实展示「待接入」绝不伪造为 0，主题深链与模板切换入口可达', async () => {
    const { SitePagesLiveWorkbench } = await importRouteModule<SitePagesLiveWorkbenchModule>('site-pages-live-workbench.tsx')

    // 第一阶段：全部已接入的真实总览与主题 lighting-studio
    fetchMock.mockImplementationOnce(async () => jsonResponse(200, buildLivePagesPayload()))
    fetchMock.mockImplementationOnce(async () => jsonResponse(200, buildAnalyticsSettingsPayload()))

    await mountWithIntl('zh-CN', h(SitePagesLiveWorkbench, { locale: 'zh-CN' }))
    await flushUi()

    const overviewBar = host.querySelector('[data-site-overview-bar="true"]')
    expect(overviewBar).not.toBeNull()
    expect(overviewBar?.querySelector('[data-overview-metric="live-version"]')?.getAttribute('data-metric-state')).toBe('connected')
    expect(overviewBar?.querySelector('[data-overview-metric="live-version"]')?.textContent).toContain('v5')
    expect(overviewBar?.querySelector('[data-overview-metric="pending-drafts"]')?.textContent).toContain('2')
    expect(overviewBar?.querySelector('[data-overview-metric="primary-domain"]')?.textContent).toContain('www.harbor-lighting.example')
    expect(overviewBar?.querySelector('[data-overview-metric="latest-qa"]')?.getAttribute('data-metric-state')).toBe('connected')

    const themeCard = host.querySelector('[data-theme-summary-card="true"]')
    expect(themeCard).not.toBeNull()
    expect(themeCard?.textContent).toContain('照明工作室')
    expect(themeCard?.querySelector<HTMLAnchorElement>('a[data-theme-action="open-editor-style"]')?.getAttribute('href')).toBe('/editor?panel=theme')
    expect(themeCard?.querySelector<HTMLAnchorElement>('a[data-theme-action="switch-theme"]')?.getAttribute('href')).toBe('/site/theme')

    // 第二阶段：部分总览项为 null（未接入），诚实展示「待接入」而非 0
    await mountWithIntl(
      'zh-CN',
      h(SitePagesLiveWorkbench, {
        locale: 'zh-CN',
        autoFetch: false,
        initialSnapshot: {
          actorRole: 'owner',
          site: {
            liveVersion: null,
            pendingDraftCount: null,
            primaryDomainStatus: null,
            latestQaStatus: null,
            theme: null,
          },
          pages: buildLivePagesPayload().pages,
        },
      }),
    )
    await flushUi()

    for (const metric of ['live-version', 'pending-drafts', 'primary-domain', 'latest-qa']) {
      const card = host.querySelector(`[data-overview-metric="${metric}"]`)
      expect(card?.getAttribute('data-metric-state'), `${metric} 应处于 unconnected`).toBe('unconnected')
      expect(card?.textContent, `${metric} 应显示待接入`).toContain('待接入')
      expect(card?.querySelector('[data-metric-value]')?.textContent?.trim()).not.toBe('0')
    }
  })

  it('8. 原生 <dialog> 页面级 Meta 设置真实保存闭环：空标题拦截（0 请求发出）-> 合法提交携带 expectedVersion -> 保存成功刷新列表', async () => {
    const { SitePagesLiveWorkbench } = await importRouteModule<SitePagesLiveWorkbenchModule>('site-pages-live-workbench.tsx')

    let currentPagesPayload = buildLivePagesPayload()
    const patchPayloads: Array<{ url: string; body: Record<string, unknown> }> = []
    let pagesGetCount = 0

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url === '/api/merchant/pages' && method === 'GET') {
        pagesGetCount += 1
        return jsonResponse(200, currentPagesPayload)
      }
      if (url === `/api/merchant/sites/${encodeURIComponent(SITE_UUID)}/analytics-settings` && method === 'GET') {
        return jsonResponse(200, buildAnalyticsSettingsPayload())
      }
      if (url === `/api/merchant/pages/${encodeURIComponent(PAGE_HOME_UUID)}/meta` && method === 'PATCH') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        patchPayloads.push({ url, body })
        currentPagesPayload = buildLivePagesPayload({
          pages: [
            {
              ...currentPagesPayload.pages[0],
              title: String(body.title),
              version: 5,
              meta: {
                title: String(body.title),
                description: String(body.description),
                ogImageRef: String(body.ogImageRef),
                noindex: Boolean(body.noindex),
              },
            },
            ...currentPagesPayload.pages.slice(1),
          ],
        })
        return jsonResponse(200, { ok: true, version: 5 })
      }
      return jsonResponse(404, {})
    })

    const showModalSpy = vi.spyOn(HTMLDialogElement.prototype, 'showModal')

    await mountWithIntl('zh-CN', h(SitePagesLiveWorkbench, { locale: 'zh-CN', viewportMode: 'desktop' }))
    await flushUi()
    expect(pagesGetCount).toBe(1)

    const editButtons = host.querySelectorAll<HTMLButtonElement>('button[data-page-action="edit-meta"]')
    expect(editButtons.length).toBe(3)

    await act(async () => editButtons[0]?.click())
    expect(showModalSpy).toHaveBeenCalledTimes(1)

    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="page-meta-edit"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.hasAttribute('open')).toBe(true)
    expect(dialog?.getAttribute('role')).toBeNull()
    expect(dialog?.getAttribute('aria-modal')).toBeNull()
    expect(dialog?.getAttribute('aria-labelledby')).toBeTruthy()

    const titleInput = dialog?.querySelector<HTMLInputElement>('input[name="title"]')
    const descInput = dialog?.querySelector<HTMLTextAreaElement>('textarea[name="description"]')
    const ogInput = dialog?.querySelector<HTMLInputElement>('input[name="ogImageRef"]')
    const noindexCheckbox = dialog?.querySelector<HTMLInputElement>('input[name="noindex"]')
    const submitBtn = dialog?.querySelector<HTMLButtonElement>('button[type="submit"]')

    expect(titleInput?.getAttribute('aria-invalid')).toBe('false')
    expect(titleInput?.value).toBe('Industrial LED Solutions | Harbor Lighting')

    // 1) 清空标题提交：前端闭环拦截，0 次 PATCH 请求发出，aria-invalid="true" 并聚焦标题框
    await act(async () => {
      if (titleInput) changeFieldValue(titleInput, '   ')
    })
    await act(async () => submitBtn?.click())
    await flushUi()

    expect(patchPayloads.length).toBe(0)
    expect(titleInput?.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(titleInput)

    // 2) 输入合法标题、描述、分享图片引用并开启 noindex 后提交
    await act(async () => {
      if (titleInput) changeFieldValue(titleInput, 'Commercial High-Bay LED Manufacturer | Harbor')
      if (descInput) changeFieldValue(descInput, 'Factory-verified DLC & CE high-bay luminaires for global distributors.')
      if (ogInput) changeFieldValue(ogInput, '/assets/share/highbay-2026.webp')
      if (noindexCheckbox) toggleCheckbox(noindexCheckbox, true)
    })
    expect(titleInput?.getAttribute('aria-invalid')).toBe('false')

    await act(async () => submitBtn?.click())
    await flushUi()

    expect(patchPayloads.length).toBe(1)
    expect(patchPayloads[0]).toEqual({
      url: `/api/merchant/pages/${encodeURIComponent(PAGE_HOME_UUID)}/meta`,
      body: {
        expectedVersion: 4,
        title: 'Commercial High-Bay LED Manufacturer | Harbor',
        description: 'Factory-verified DLC & CE high-bay luminaires for global distributors.',
        ogImageRef: '/assets/share/highbay-2026.webp',
        noindex: true,
      },
    })

    // 保存成功后关闭模态框并刷新页面列表（GET /api/merchant/pages 调用次数递增至 2）
    expect(pagesGetCount).toBe(2)
    expect(dialog?.hasAttribute('open')).toBe(false)
    const refreshedFirstRow = host.querySelector('table[data-pages-table="desktop"] tbody tr[data-page-row]')
    expect(refreshedFirstRow?.textContent).toContain('Commercial High-Bay LED Manufacturer | Harbor')
    expect(refreshedFirstRow?.querySelector('[data-noindex-badge="true"]')).not.toBeNull()
    assertNoVisibleUuidLeak(host)
  })

  it('9. Meta 保存异常闭环：409 版本冲突提示与刷新最新，500/501 保留用户输入草稿并支持原地重试成功', async () => {
    const { SitePagesLiveWorkbench } = await importRouteModule<SitePagesLiveWorkbenchModule>('site-pages-live-workbench.tsx')

    let latestServerVersion = 4
    let patchMode: 'conflict-409' | 'unimplemented-501' | 'error-500' | 'ok-200' = 'conflict-409'
    const receivedVersions: number[] = []

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url === '/api/merchant/pages' && method === 'GET') {
        const base = buildLivePagesPayload()
        return jsonResponse(200, {
          ...base,
          pages: [{ ...base.pages[0], version: latestServerVersion }, ...base.pages.slice(1)],
        })
      }
      if (url === `/api/merchant/sites/${encodeURIComponent(SITE_UUID)}/analytics-settings`) {
        return jsonResponse(200, buildAnalyticsSettingsPayload())
      }
      if (url === `/api/merchant/pages/${encodeURIComponent(PAGE_HOME_UUID)}/meta` && method === 'PATCH') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { expectedVersion: number }
        receivedVersions.push(body.expectedVersion)
        if (patchMode === 'conflict-409') {
          latestServerVersion = 9
          return jsonResponse(409, { code: 'VERSION_CONFLICT', currentVersion: 9, message: `conflict on ${PAGE_HOME_UUID}` })
        }
        if (patchMode === 'unimplemented-501') {
          return jsonResponse(501, { code: 'NOT_IMPLEMENTED', message: `not wired ${TENANT_UUID}` })
        }
        if (patchMode === 'error-500') {
          return jsonResponse(500, { code: 'INTERNAL_ERROR', message: `db timeout ${SITE_UUID}` })
        }
        latestServerVersion += 1
        return jsonResponse(200, { ok: true, version: latestServerVersion })
      }
      return jsonResponse(404, {})
    })

    await mountWithIntl('zh-CN', h(SitePagesLiveWorkbench, { locale: 'zh-CN', viewportMode: 'desktop' }))
    await flushUi()

    const editBtn = host.querySelector<HTMLButtonElement>('button[data-page-action="edit-meta"]')
    await act(async () => editBtn?.click())

    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="page-meta-edit"]')
    const titleInput = dialog?.querySelector<HTMLInputElement>('input[name="title"]')
    const descInput = dialog?.querySelector<HTMLTextAreaElement>('textarea[name="description"]')
    const submitBtn = dialog?.querySelector<HTMLButtonElement>('button[type="submit"]')

    await act(async () => {
      if (titleInput) changeFieldValue(titleInput, 'Draft Title Preserved Across Failures')
      if (descInput) changeFieldValue(descInput, 'Draft Description Preserved Across Failures')
    })

    // 1) 409 版本冲突：弹窗保持打开、展示 role="alert" 冲突提示并提供刷新最新数据入口
    await act(async () => submitBtn?.click())
    await flushUi()
    const conflictAlert = dialog?.querySelector('[data-meta-feedback="conflict-409"]')
    expect(conflictAlert).not.toBeNull()
    expect(conflictAlert?.getAttribute('role')).toBe('alert')
    expect(dialog?.textContent).not.toMatch(RAW_UUID_RE)
    expect(titleInput?.value).toBe('Draft Title Preserved Across Failures')

    const reloadLatestBtn = dialog?.querySelector<HTMLButtonElement>('button[data-meta-action="reload-latest"]')
    expect(reloadLatestBtn).not.toBeNull()
    await act(async () => reloadLatestBtn?.click())
    await flushUi()

    // 刷新最新基准版本至 v9 后，再次编辑草稿测试 501 / 500 保留草稿重试
    await act(async () => {
      if (titleInput) changeFieldValue(titleInput, 'Retained Meta Draft Title v9')
      if (descInput) changeFieldValue(descInput, 'Retained Meta Draft Description v9')
    })

    // 2) 501 保留输入草稿
    patchMode = 'unimplemented-501'
    await act(async () => submitBtn?.click())
    await flushUi()
    expect(dialog?.querySelector('[data-meta-feedback="error-retryable"]')?.getAttribute('role')).toBe('alert')
    expect(titleInput?.value).toBe('Retained Meta Draft Title v9')
    expect(descInput?.value).toBe('Retained Meta Draft Description v9')

    // 3) 500 保留输入草稿
    patchMode = 'error-500'
    await act(async () => submitBtn?.click())
    await flushUi()
    expect(dialog?.querySelector('[data-meta-feedback="error-retryable"]')?.getAttribute('role')).toBe('alert')
    expect(titleInput?.value).toBe('Retained Meta Draft Title v9')
    expect(descInput?.value).toBe('Retained Meta Draft Description v9')
    expect(dialog?.textContent).not.toMatch(RAW_UUID_RE)

    // 4) 点击重试按钮（携带刷新后的 expectedVersion: 9）成功落库关闭弹窗
    patchMode = 'ok-200'
    const retrySaveBtn = dialog?.querySelector<HTMLButtonElement>('button[data-meta-action="retry-save"]')
    expect(retrySaveBtn).not.toBeNull()
    await act(async () => retrySaveBtn?.click())
    await flushUi()

    expect(receivedVersions).toEqual([4, 9, 9, 9])
    expect(dialog?.hasAttribute('open')).toBe(false)
  })

  it('10. 403 只读成员 0 写入口：viewer 只读角色或接口 403 时展示只读提示且 DOM 零页面设置写按钮', async () => {
    const { SitePagesLiveWorkbench } = await importRouteModule<SitePagesLiveWorkbenchModule>('site-pages-live-workbench.tsx')

    // 场景 A：初始只读成员 viewer 访问
    await mountWithIntl(
      'zh-CN',
      h(SitePagesLiveWorkbench, {
        locale: 'zh-CN',
        autoFetch: false,
        initialSnapshot: buildLivePagesPayload({ actorRole: 'viewer', canEditPages: false }),
      }),
    )
    await flushUi()

    expect(host.querySelector('[data-readonly-notice="true"]')).not.toBeNull()
    expect(host.querySelectorAll('button[data-page-action="edit-meta"]').length).toBe(0)
    expect(host.querySelector('dialog[data-dialog-kind="page-meta-edit"]')).toBeNull()
    // 只读成员仍可点击只读查看深链进入编辑器查看
    expect(host.querySelectorAll('a[data-page-action="open-editor"]').length).toBeGreaterThan(0)

    // 场景 B：写操作中途权限被回收返回 403，立即收起弹窗并移除全部写入口
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url === '/api/merchant/pages' && method === 'GET') return jsonResponse(200, buildLivePagesPayload())
      if (url === `/api/merchant/sites/${encodeURIComponent(SITE_UUID)}/analytics-settings`) {
        return jsonResponse(200, buildAnalyticsSettingsPayload())
      }
      if (method === 'PATCH') return jsonResponse(403, { code: 'FORBIDDEN' })
      return jsonResponse(404, {})
    })

    await mountWithIntl('zh-CN', h(SitePagesLiveWorkbench, { locale: 'zh-CN', viewportMode: 'desktop' }))
    await flushUi()

    const firstEditBtn = host.querySelector<HTMLButtonElement>('button[data-page-action="edit-meta"]')
    expect(firstEditBtn).not.toBeNull()
    await act(async () => firstEditBtn?.click())

    const submitBtn = host.querySelector<HTMLButtonElement>('dialog[data-dialog-kind="page-meta-edit"] button[type="submit"]')
    await act(async () => submitBtn?.click())
    await flushUi()

    expect(host.querySelector('[data-readonly-notice="true"]')).not.toBeNull()
    expect(host.querySelectorAll('button[data-page-action="edit-meta"]').length).toBe(0)
  })

  it('11. 站点统计与买家同意横幅联动状态卡、独立故障重试、390 移动卡片视图与全控件 min-h-11 触控红线', async () => {
    const { SitePagesLiveWorkbench } = await importRouteModule<SitePagesLiveWorkbenchModule>('site-pages-live-workbench.tsx')

    let analyticsShouldFail = true
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/merchant/pages') return jsonResponse(200, buildLivePagesPayload())
      if (url === `/api/merchant/sites/${encodeURIComponent(SITE_UUID)}/analytics-settings`) {
        if (analyticsShouldFail) return jsonResponse(503, { error: `analytics down ${SITE_UUID}` })
        return jsonResponse(200, buildAnalyticsSettingsPayload())
      }
      return jsonResponse(404, {})
    })

    // 390 移动卡片模式 + 英文无中文残留 + 统计卡 503 独立故障不拖垮页面清单
    await mountWithIntl('en', h(SitePagesLiveWorkbench, { locale: 'en', viewportMode: 'mobile' }))
    await flushUi()

    const mobileCards = host.querySelectorAll('[data-pages-cards="mobile"] [data-page-card]')
    expect(mobileCards.length).toBe(3)
    expect(host.querySelector('[data-analytics-state="error"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    assertNoVisibleUuidLeak(host)

    // 点击统计卡独立重试恢复为 ready
    analyticsShouldFail = false
    const retryAnalyticsBtn = host.querySelector<HTMLButtonElement>('button[data-analytics-action="retry"]')
    expect(retryAnalyticsBtn?.className).toContain('min-h-11')
    await act(async () => retryAnalyticsBtn?.click())
    await flushUi()

    const analyticsCard = host.querySelector('[data-analytics-consent-card="true"]')
    expect(analyticsCard?.getAttribute('data-analytics-state')).toBe('ready')
    // 第三方统计标识已掩码脱敏（不出现原始 G-8492037165）
    expect(analyticsCard?.textContent).not.toContain('G-8492037165')
    expect(analyticsCard?.textContent).toContain('••••')
    expect(analyticsCard?.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    // 切换 zh-CN 核验同意横幅联动明示红线文案与全交互控件 min-h-11
    await mountWithIntl('zh-CN', h(SitePagesLiveWorkbench, { locale: 'zh-CN', viewportMode: 'mobile' }))
    await flushUi()

    const zhAnalyticsCard = host.querySelector('[data-analytics-consent-card="true"]')
    expect(zhAnalyticsCard?.textContent).toContain('访客拒绝可选追踪时不加载第三方统计脚本')
    assertNoVisibleUuidLeak(host)

    const controls = host.querySelectorAll<HTMLElement>('button, a[href], input:not([type="checkbox"]):not([type="radio"]), select')
    expect(controls.length).toBeGreaterThan(8)
    for (const ctrl of controls) {
      expect(ctrl.className, `控件缺少 min-h-11: ${ctrl.tagName} ${ctrl.textContent?.trim()}`).toContain('min-h-11')
    }
  })
})
