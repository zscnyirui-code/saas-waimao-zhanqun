// @vitest-environment happy-dom
// ADM-SITE-MAINTENANCE-CONSOLE-UI 独立验收锁测（J2-03 TDD 先行 · UI-DK-07）：
// 1. 独占路径与路由边界：apps/admin/src/app/site/maintenance/**（page.tsx requireSession + AppShell + LocalDemoNotice、loading.tsx、'use client' error.tsx、无 'use client' 纯领域模型），Tokens v2 零硬编码色值，零触碰 /site/pages/** 等兄弟路径；
// 2. 双语对称与文案卫生：messages.zh-CN.json 与 messages.en.json 100% 键集对齐、英文零中文残留、零内部代号与调试自证口吻；
// 3. 纯领域模型：UUID 严格校验与全局脱敏、短页面参考码、精确匹配后端路由契约的 URL 生成器（saved-versions 零参或单参 ?before=、compare 严格双参 ?from=&to=）与响应解析；
// 4. 站点维护总览（UI-DK-07 newNav & stat）：直连 GET /api/site/releases 与 GET /api/site/domains（cache: 'no-store'），展示线上版本、待发布/质检健康度、域名校验与 TLS 状态、只读统计与同意横幅联动状态（stat）及 /editor、/site/domains、/site/releases、/seo 深链，全控件 min-h-11，DOM 零原始 36 位 UUID 泄漏；
// 5. 总览卡片独立故障隔离：单接口 403 / 503 仅对应卡片进入错误与独立重试态，绝不拖垮兄弟卡片；
// 6. 页面语种覆盖检视器（UI-DK-07）：前端先行校验 UUID（非法输入零请求、aria-invalid、role="alert"、聚焦输入框），合法请求直连 GET /api/merchant/pages/[pageId]/locale-coverage，展示 en / zh-CN / zh-TW 翻译完整度徽标与 /editor 深链，DOM textContent 与 innerHTML 零原始 UUID 泄漏；
// 7. 已保存页面版本与版本差异对比（UI-DK-07）：直连 GET /api/merchant/pages/[pageId]/saved-versions（含 ?before= 游标续查）与 GET /api/merchant/pages/[pageId]/saved-versions/compare?from=&to= 并排差异视图；
// 8. 页面级子面板独立故障隔离与跨页清理：locale-coverage、saved-versions、compare 各自 403 / 404 / 503 独立降级重试，切换至 403 / 404 页面立即清空旧页数据。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '@/components/app-shell'

const { requireSessionMock, demoGuardMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  demoGuardMock: vi.fn(),
}))

let activeLocale: EnabledAdminLocale = 'zh-CN'

vi.mock('@/server/session', () => ({ requireSession: requireSessionMock }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: demoGuardMock }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => activeLocale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: activeLocale, messages: MESSAGES[activeLocale], namespace }),
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = resolve(HERE, '../src')
const MAINTENANCE_DIR = resolve(ADMIN_SRC, 'app/site/maintenance')

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const TENANT_UUID = '10101010-2020-4030-8040-505050505050'
const USER_UUID = '20202020-3030-4040-8050-606060606060'
const SITE_UUID = '11111111-2222-4333-8444-555555555555'
const REL_V3_UUID = 'aaaaaaaa-1111-4222-8333-444444444403'
const REL_V2_UUID = 'bbbbbbbb-1111-4222-8333-444444444402'
const REL_V1_UUID = 'cccccccc-1111-4222-8333-444444444401'
const QA_REPORT_UUID = 'dddddddd-1111-4222-8333-777777777703'
const DOMAIN_PRIMARY_UUID = 'eeeeeeee-1111-4222-8333-888888888801'
const DOMAIN_SECOND_UUID = 'eeeeeeee-1111-4222-8333-888888888802'
const CHECK_UUID = 'ffffffff-1111-4222-8333-888888888899'
const PAGE_PRIMARY_UUID = '99999999-aaaa-4bbb-8ccc-1234567890ab'
const PAGE_FORBIDDEN_UUID = '77777777-bbbb-4ccc-8ddd-abcdef123456'
const PAGE_MISSING_UUID = '66666666-cccc-4ddd-8eee-fedcba654321'

interface RouteErrorBoundaryProps {
  error: Error & { digest?: string }
  reset: () => void
}

interface WorkbenchProps {
  readonly locale: EnabledAdminLocale
}

interface MaintenanceModelModule {
  readonly isValidPageUuid: (value: string) => boolean
  readonly scrubUuidText: (text: string) => string
  readonly formatPageRefCode: (pageId: string) => string
  readonly formatUtcTimestamp: (iso: string | null | undefined) => string | null
  readonly buildLocaleCoverageUrl: (pageId: string) => string | null
  readonly buildSavedVersionsUrl: (pageId: string, before?: number | null) => string | null
  readonly buildCompareVersionsUrl: (pageId: string, fromVersion: number, toVersion: number) => string | null
  readonly parseSiteReleasesOverview: (payload: unknown) => {
    readonly hasSite: boolean
    readonly defaultLocale: string | null
    readonly configuredLocales: readonly string[]
    readonly liveRelease: { readonly version: number; readonly qaStatus: string | null } | null
    readonly totalReleases: number
    readonly pendingDraftReleaseCount: number
    readonly failedOrBlockedCount: number
    readonly analyticsStat: {
      readonly firstPartyStatus: 'ACTIVE' | 'AWAITING_RELEASE'
      readonly thirdPartyIdStatus: 'NOT_CONFIGURED'
      readonly consentBannerStatus: 'STANDBY_NO_THIRD_PARTY'
    }
  } | null
  readonly parseSiteDomainsOverview: (payload: unknown) => {
    readonly boundCount: number
    readonly activeCount: number
    readonly tlsActiveCount: number
    readonly primaryDomain: { readonly hostname: string; readonly status: string; readonly sslStatus: string | null } | null
  } | null
  readonly parseLocaleCoveragePayload: (payload: unknown) =>
    | readonly {
        readonly locale: 'en' | 'zh-CN' | 'zh-TW'
        readonly enabled: boolean
        readonly hasDraft: boolean
        readonly status: 'UP_TO_DATE' | 'STALE' | 'MANUAL_LOCKED' | null
        readonly completenessState: string
      }[]
    | null
  readonly parseSavedVersionsPayload: (
    payload: unknown,
    beforeCursor?: number | null,
  ) => {
    readonly currentDraftVersion: number
    readonly versions: readonly { readonly version: number; readonly authorType: 'USER' | 'AI' | 'SYSTEM'; readonly createdAtUtc: string | null }[]
    readonly nextBefore: number | null
  } | null
  readonly parseVersionComparePayload: (payload: unknown) => {
    readonly fromVersion: number
    readonly toVersion: number
    readonly locales: readonly {
      readonly locale: 'en' | 'zh-CN' | 'zh-TW'
      readonly change: 'ADDED' | 'REMOVED' | 'CHANGED' | 'UNCHANGED' | 'ABSENT_BOTH' | 'UNAVAILABLE'
    }[]
  } | null
}

async function loadMaintenanceModule<T>(fileName: string): Promise<T> {
  const abs = resolve(MAINTENANCE_DIR, fileName)
  return (await import(/* @vite-ignore */ abs)) as T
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

function setInputValue(el: HTMLInputElement | HTMLSelectElement, value: string): void {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
  })
}

async function flushAsync(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await new Promise((r) => setTimeout(r, 0))
  })
}

function buildSiteReleasesFixture() {
  return {
    site: {
      id: SITE_UUID,
      defaultLocale: 'en',
      locales: ['en', 'zh-CN'],
      currentReleaseId: REL_V3_UUID,
    },
    releases: [
      {
        id: REL_V3_UUID,
        version: 3,
        status: 'LIVE',
        storagePrefix: `sites/${SITE_UUID}/releases/${REL_V3_UUID}`,
        qaReportId: QA_REPORT_UUID,
        qaStatus: 'PASSED',
        blockingCount: 0,
        warningCount: 1,
        rollbackOfId: REL_V1_UUID,
        rollbackOfVersion: 1,
        publishedAt: '2026-12-15T10:30:00.000Z',
        createdAt: '2026-12-15T10:28:00.000Z',
      },
      {
        id: REL_V2_UUID,
        version: 2,
        status: 'DRAFT',
        storagePrefix: null,
        qaReportId: null,
        qaStatus: 'PENDING',
        blockingCount: 0,
        warningCount: 0,
        rollbackOfId: null,
        rollbackOfVersion: null,
        publishedAt: null,
        createdAt: '2026-12-15T11:00:00.000Z',
      },
      {
        id: REL_V1_UUID,
        version: 1,
        status: 'FAILED',
        storagePrefix: null,
        qaReportId: null,
        qaStatus: 'FAILED',
        blockingCount: 2,
        warningCount: 0,
        rollbackOfId: null,
        rollbackOfVersion: null,
        publishedAt: null,
        createdAt: '2026-12-14T09:00:00.000Z',
      },
    ],
  }
}

function buildSiteDomainsFixture() {
  return {
    siteId: SITE_UUID,
    domains: [
      {
        id: DOMAIN_PRIMARY_UUID,
        tenantId: TENANT_UUID,
        siteId: SITE_UUID,
        hostname: 'www.acme-lighting.example',
        isPrimary: true,
        status: 'ACTIVE',
        sslStatus: 'ACTIVE',
        failureReason: null,
        verification: {
          txtRecordName: '_verify.www.acme-lighting.example',
          txtRecordValue: `verify-token-${DOMAIN_PRIMARY_UUID}`,
          cnameTarget: 'sites.platform.example',
        },
        ownershipVerifiedAt: '2026-12-14T12:00:00.000Z',
        activatedAt: '2026-12-14T12:05:00.000Z',
        removedAt: null,
        createdAt: '2026-12-14T11:50:00.000Z',
        updatedAt: '2026-12-15T08:00:00.000Z',
        latestTxtCheck: null,
        latestCnameCheck: null,
      },
      {
        id: DOMAIN_SECOND_UUID,
        tenantId: TENANT_UUID,
        siteId: SITE_UUID,
        hostname: 'lighting-eu.acme.example',
        isPrimary: false,
        status: 'PENDING_DNS',
        sslStatus: 'PENDING',
        failureReason: null,
        verification: {
          txtRecordName: '_verify.lighting-eu.acme.example',
          txtRecordValue: `verify-token-${DOMAIN_SECOND_UUID}`,
          cnameTarget: 'sites.platform.example',
        },
        ownershipVerifiedAt: null,
        activatedAt: null,
        removedAt: null,
        createdAt: '2026-12-15T07:00:00.000Z',
        updatedAt: '2026-12-15T07:30:00.000Z',
        latestTxtCheck: null,
        latestCnameCheck: null,
      },
    ],
    recentChecks: [
      {
        id: CHECK_UUID,
        tenantId: TENANT_UUID,
        domainId: DOMAIN_PRIMARY_UUID,
        kind: 'CERTIFICATE',
        result: 'PASS',
        failureReason: null,
        observed: null,
        checkedAt: '2026-12-15T08:00:00.000Z',
      },
    ],
  }
}

function buildLocaleCoverageFixture() {
  return {
    locales: [
      { locale: 'en', enabled: true, hasDraft: true, status: 'UP_TO_DATE', sourceLocale: null },
      { locale: 'zh-CN', enabled: true, hasDraft: true, status: 'STALE', sourceLocale: 'en' },
      { locale: 'zh-TW', enabled: false, hasDraft: false, status: null, sourceLocale: null },
    ],
  }
}

function buildSavedVersionsPage1Fixture() {
  return {
    currentDraftVersion: 4,
    versions: [
      { version: 3, authorType: 'USER', createdAt: '2026-12-15T10:00:00.000Z' },
      { version: 2, authorType: 'AI', createdAt: '2026-12-14T15:30:00.000Z' },
    ],
    nextBefore: 2,
  }
}

function buildSavedVersionsPage2Fixture() {
  return {
    currentDraftVersion: 4,
    versions: [{ version: 1, authorType: 'SYSTEM', createdAt: '2026-12-13T09:15:00.000Z' }],
    nextBefore: null,
  }
}

function buildCompareVersionsFixture(fromVersion = 1, toVersion = 3) {
  return {
    fromVersion,
    toVersion,
    locales: [
      { locale: 'en', change: 'CHANGED' },
      { locale: 'zh-CN', change: 'ADDED' },
      { locale: 'zh-TW', change: 'ABSENT_BOTH' },
    ],
  }
}

function assertNoUuidLeak(container: Element): void {
  expect(container.textContent ?? '').not.toMatch(UUID_RE)
  expect(container.innerHTML).not.toMatch(UUID_RE)
}

function assertMinHeightControls(container: Element): void {
  const controls = Array.from(container.querySelectorAll<HTMLElement>('button, a[href], input, select'))
  expect(controls.length).toBeGreaterThan(0)
  for (const el of controls) {
    expect(el.className, `控件缺少 min-h-11: <${el.tagName.toLowerCase()}> ${el.textContent?.trim() ?? ''}`).toMatch(/\b(min-h-11|size-11)\b/)
  }
}

describe('ADM-SITE-MAINTENANCE-CONSOLE-UI · 站点维护台架构、API 实接与故障隔离锁测', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({ tenantId: TENANT_UUID, userId: USER_UUID })
    demoGuardMock.mockReset().mockResolvedValue(false)
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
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

  async function mountWithIntl(locale: EnabledAdminLocale, node: ReactNode): Promise<void> {
    activeLocale = locale
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' }, node))
    })
    await flushAsync()
  }

  async function renderFullMaintenancePage(locale: EnabledAdminLocale): Promise<HTMLElement> {
    activeLocale = locale
    const mod = await loadMaintenanceModule<{ default: () => Promise<ReactElement<{ current: string; title: string; children: ReactNode }>> }>('page.tsx')
    const callsBefore = requireSessionMock.mock.calls.length
    const shellElement = await mod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(callsBefore + 1)
    expect(shellElement.type).toBe(AppShell)
    expect(shellElement.props.current).toBe('/site/maintenance')
    const renderedShell = await AppShell(shellElement.props)
    await mountWithIntl(locale, renderedShell)
    const main = host.querySelector<HTMLElement>('main#main')
    if (!main) throw new Error('缺少 AppShell main#main 地标')
    return main
  }

  it('1. 独占路径结构、Tokens v2 零硬编码色值、纯 RSC 领域模型与 loading/error 状态边界完备', async () => {
    expect(existsSync(MAINTENANCE_DIR), '缺少 apps/admin/src/app/site/maintenance 目录').toBe(true)

    for (const required of [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'maintenance-console-model.ts',
      'site-maintenance-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]) {
      expect(existsSync(join(MAINTENANCE_DIR, required)), `缺少 ${required}`).toBe(true)
    }

    const pageSrc = readFileSync(join(MAINTENANCE_DIR, 'page.tsx'), 'utf8')
    expect(pageSrc).toContain('requireSession')
    expect(pageSrc).toContain('AppShell')
    expect(pageSrc).toContain('isUnprovisionedLocalDemoSession')
    expect(pageSrc).toContain('LocalDemoNotice')

    const errorSrc = readFileSync(join(MAINTENANCE_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const modelSrc = stripComments(readFileSync(join(MAINTENANCE_DIR, 'maintenance-console-model.ts'), 'utf8'))
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    // 扫描目录下所有源码文件：零硬编码 hex / rgb / hsl 色值与零任意像素字号
    for (const entry of readdirSync(MAINTENANCE_DIR)) {
      if (!entry.endsWith('.ts') && !entry.endsWith('.tsx')) continue
      const clean = stripComments(readFileSync(join(MAINTENANCE_DIR, entry), 'utf8'))
      expect(clean, `${entry} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(clean, `${entry} 禁止硬编码 rgb/hsl 函数`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla|oklch)\s*\(/)
      expect(clean, `${entry} 禁止硬编码任意字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
    }

    // 验证 loading.tsx 与 error.tsx 在双语下的无障碍语义与零异常凭据泄露
    const loadingMod = await loadMaintenanceModule<{ default: ComponentType }>('loading.tsx')
    const errorMod = await loadMaintenanceModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')

    for (const locale of ['zh-CN', 'en'] as const) {
      await mountWithIntl(locale, h(loadingMod.default))
      const loadingRegion = host.querySelector('[data-route-state="loading"]')
      expect(loadingRegion).not.toBeNull()
      expect(loadingRegion?.getAttribute('aria-busy')).toBe('true')
      expect(host.querySelector('main')).toBeNull()
      expect(host.innerHTML).toContain('motion-reduce:animate-none')
      if (locale === 'en') expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

      const reset = vi.fn()
      const leakyError = Object.assign(new Error(`FATAL postgres://admin:secret@db.internal/app tenant=${TENANT_UUID}`), {
        digest: 'MAINT_ERR_01',
        stack: 'Error: secret-frame\n    at /srv/internal/maintenance.ts:19:4',
      })
      await mountWithIntl(locale, h(errorMod.default, { error: leakyError, reset }))
      expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
      expect(host.querySelector('[role="alert"]')).not.toBeNull()
      expect(host.querySelector('main')).toBeNull()
      expect(host.textContent ?? '').not.toContain('postgres://')
      expect(host.textContent ?? '').not.toContain('secret-frame')
      assertNoUuidLeak(host)

      const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
      expect(retryBtn?.className).toContain('min-h-11')
      await act(async () => retryBtn?.click())
      expect(reset).toHaveBeenCalledTimes(1)
      expect(host.querySelector('a[data-route-action="home"]')?.getAttribute('href')).toBe('/')
      if (locale === 'en') expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    }
  })

  it('2. 双语文案文件 100% 键集对称、英文零中文残留、零内部规范编号与调试自证口吻', () => {
    const zhRaw = JSON.parse(readFileSync(join(MAINTENANCE_DIR, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enRaw = JSON.parse(readFileSync(join(MAINTENANCE_DIR, 'messages.en.json'), 'utf8')) as unknown
    const zhFlat = flattenStrings(zhRaw)
    const enFlat = flattenStrings(enRaw)

    expect(Object.keys(zhFlat).length).toBeGreaterThan(25)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en 空文案: ${key}`).not.toBe('')
      expect(val, `en 残留中文字符: ${key}`).not.toMatch(/[\u4e00-\u9fff]/)
    }

    for (const [key, val] of Object.entries({ ...zhFlat, ...enFlat })) {
      expect(val, `文案泄露内部代号或调试口吻: ${key}`).not.toMatch(
        /\b(?:UI-DK-07|D05|D06|A3-15|A3-06|A3-04|B2-07|B2-05|B2-06|C9-04|C9-05|L09|L12|R3|I1)\b|模拟|原型演示|不展示写死假数|绝不展示虚构成功率/,
      )
      expect(val, `文案禁止包含原始 UUID: ${key}`).not.toMatch(UUID_RE)
    }
  })

  it('3. 纯领域模型精确对齐 5 个后端接口契约并彻底剥离 36 位原始 UUID', async () => {
    const model = await loadMaintenanceModule<MaintenanceModelModule>('maintenance-console-model.ts')

    expect(model.isValidPageUuid(PAGE_PRIMARY_UUID)).toBe(true)
    expect(model.isValidPageUuid(`  ${PAGE_PRIMARY_UUID.toUpperCase()}  `)).toBe(true)
    expect(model.isValidPageUuid('not-a-uuid')).toBe(false)
    expect(model.isValidPageUuid('')).toBe(false)

    const scrubbed = model.scrubUuidText(`Page ${PAGE_PRIMARY_UUID} on site ${SITE_UUID}`)
    expect(scrubbed).not.toMatch(UUID_RE)
    expect(model.formatPageRefCode(PAGE_PRIMARY_UUID)).toBe('PG-999999')
    expect(model.formatPageRefCode(PAGE_PRIMARY_UUID)).not.toMatch(UUID_RE)
    expect(model.formatUtcTimestamp('2026-12-15T10:30:00.000Z')).toBe('2026-12-15 10:30 UTC')

    // URL 生成器必须严格遵守 saved-versions/route.ts (query.size 0 或 1) 与 compare/route.ts (query.size === 2)
    expect(model.buildLocaleCoverageUrl(PAGE_PRIMARY_UUID)).toBe(`/api/merchant/pages/${PAGE_PRIMARY_UUID}/locale-coverage`)
    expect(model.buildLocaleCoverageUrl('bad-id')).toBeNull()

    expect(model.buildSavedVersionsUrl(PAGE_PRIMARY_UUID, null)).toBe(`/api/merchant/pages/${PAGE_PRIMARY_UUID}/saved-versions`)
    expect(model.buildSavedVersionsUrl(PAGE_PRIMARY_UUID, 12)).toBe(`/api/merchant/pages/${PAGE_PRIMARY_UUID}/saved-versions?before=12`)
    expect(model.buildSavedVersionsUrl(PAGE_PRIMARY_UUID, 0)).toBeNull()

    expect(model.buildCompareVersionsUrl(PAGE_PRIMARY_UUID, 1, 3)).toBe(`/api/merchant/pages/${PAGE_PRIMARY_UUID}/saved-versions/compare?from=1&to=3`)
    expect(model.buildCompareVersionsUrl(PAGE_PRIMARY_UUID, 0, 3)).toBeNull()

    const releasesOverview = model.parseSiteReleasesOverview(buildSiteReleasesFixture())
    expect(releasesOverview).not.toBeNull()
    expect(releasesOverview?.liveRelease?.version).toBe(3)
    expect(releasesOverview?.pendingDraftReleaseCount).toBe(1)
    expect(releasesOverview?.failedOrBlockedCount).toBe(1)
    expect(releasesOverview?.analyticsStat).toEqual({
      firstPartyStatus: 'ACTIVE',
      thirdPartyIdStatus: 'NOT_CONFIGURED',
      consentBannerStatus: 'STANDBY_NO_THIRD_PARTY',
    })
    expect(JSON.stringify(releasesOverview)).not.toMatch(UUID_RE)

    const domainsOverview = model.parseSiteDomainsOverview(buildSiteDomainsFixture())
    expect(domainsOverview).not.toBeNull()
    expect(domainsOverview?.boundCount).toBe(2)
    expect(domainsOverview?.activeCount).toBe(1)
    expect(domainsOverview?.tlsActiveCount).toBe(1)
    expect(domainsOverview?.primaryDomain?.hostname).toBe('www.acme-lighting.example')
    expect(JSON.stringify(domainsOverview)).not.toMatch(UUID_RE)

    const coverage = model.parseLocaleCoveragePayload(buildLocaleCoverageFixture())
    expect(coverage?.map((item) => item.locale)).toEqual(['en', 'zh-CN', 'zh-TW'])

    const versions = model.parseSavedVersionsPayload(buildSavedVersionsPage1Fixture(), null)
    expect(versions?.currentDraftVersion).toBe(4)
    expect(versions?.nextBefore).toBe(2)

    const compared = model.parseVersionComparePayload(buildCompareVersionsFixture(1, 3))
    expect(compared?.fromVersion).toBe(1)
    expect(compared?.toVersion).toBe(3)
    expect(compared?.locales).toHaveLength(3)
  })

  it.each(['zh-CN', 'en'] as const)(
    '4. [%s] 站点维护总览直连 GET /api/site/releases 与 GET /api/site/domains（no-store），汇总线上版本/草稿健康/域名 TLS/只读统计联动及核心深链',
    async (locale) => {
      fetchMock.mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        expect(init?.cache).toBe('no-store')
        if (url === '/api/site/releases') return jsonResponse(buildSiteReleasesFixture())
        if (url === '/api/site/domains') return jsonResponse(buildSiteDomainsFixture())
        return jsonResponse({ error: 'not_found' }, 404)
      })

      const main = await renderFullMaintenancePage(locale)

      expect(fetchMock).toHaveBeenCalledWith('/api/site/releases', expect.objectContaining({ cache: 'no-store' }))
      expect(fetchMock).toHaveBeenCalledWith('/api/site/domains', expect.objectContaining({ cache: 'no-store' }))

      const releasesCard = main.querySelector('[data-maintenance-card="releases"]')
      const domainsCard = main.querySelector('[data-maintenance-card="domains"]')
      const statCard = main.querySelector('[data-maintenance-card="analytics-stat"]')

      expect(releasesCard?.getAttribute('data-card-state')).toBe('ready')
      expect(domainsCard?.getAttribute('data-card-state')).toBe('ready')
      expect(statCard).not.toBeNull()

      expect(releasesCard?.textContent).toContain('v3')
      expect(domainsCard?.textContent).toContain('www.acme-lighting.example')

      for (const href of ['/editor', '/site/domains', '/site/releases', '/seo']) {
        expect(main.querySelector(`a[href="${href}"]`), `缺少深链 ${href}`).not.toBeNull()
      }

      assertNoUuidLeak(main)
      assertMinHeightControls(main)
      if (locale === 'en') expect(main.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    },
  )

  it('5. 会话守卫拦截未登录访问、未开通演示会话渲染温和提示，且总览双卡片在 403 / 503 下独立故障隔离与重试恢复', async () => {
    const authError = new Error('UNAUTHENTICATED')
    requireSessionMock.mockRejectedValueOnce(authError)
    const pageMod = await loadMaintenanceModule<{ default: () => Promise<unknown> }>('page.tsx')
    await expect(pageMod.default()).rejects.toBe(authError)

    // 未开通本地演示工作区：仅渲染 LocalDemoNotice，不发起业务 API 请求
    demoGuardMock.mockResolvedValueOnce(true)
    const demoMain = await renderFullMaintenancePage('zh-CN')
    expect(demoMain.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()

    // 故障隔离：/api/site/domains 返回 503 时，/api/site/releases 正常展示 v3；点击重试域名卡后独立恢复
    let failDomains = true
    fetchMock.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === '/api/site/releases') return jsonResponse(buildSiteReleasesFixture())
      if (url === '/api/site/domains') {
        if (failDomains) return jsonResponse({ error: 'external_unavailable', detail: `db-${SITE_UUID}` }, 503)
        return jsonResponse(buildSiteDomainsFixture())
      }
      return jsonResponse({ error: 'not_found' }, 404)
    })

    const workbenchMod = await loadMaintenanceModule<{ SiteMaintenanceWorkbench: ComponentType<WorkbenchProps> }>('site-maintenance-workbench.tsx')
    await mountWithIntl('zh-CN', h(workbenchMod.SiteMaintenanceWorkbench, { locale: 'zh-CN' }))

    expect(host.querySelector('[data-maintenance-card="releases"]')?.getAttribute('data-card-state')).toBe('ready')
    expect(host.querySelector('[data-maintenance-card="releases"]')?.textContent).toContain('v3')
    expect(host.querySelector('[data-maintenance-card="domains"]')?.getAttribute('data-card-state')).toBe('error')
    assertNoUuidLeak(host)

    failDomains = false
    const retryDomainsBtn = host.querySelector<HTMLButtonElement>('button[data-maintenance-action="retry-domains"]')
    expect(retryDomainsBtn).not.toBeNull()
    await act(async () => retryDomainsBtn?.click())
    await flushAsync()

    expect(host.querySelector('[data-maintenance-card="domains"]')?.getAttribute('data-card-state')).toBe('ready')
    expect(host.querySelector('[data-maintenance-card="domains"]')?.textContent).toContain('www.acme-lighting.example')

    // 反向故障隔离：/api/site/releases 返回 403 时，/api/site/domains 依然正常展示
    fetchMock.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === '/api/site/releases') return jsonResponse({ error: 'forbidden', detail: TENANT_UUID }, 403)
      if (url === '/api/site/domains') return jsonResponse(buildSiteDomainsFixture())
      return jsonResponse({ error: 'not_found' }, 404)
    })

    await mountWithIntl('en', h(workbenchMod.SiteMaintenanceWorkbench, { locale: 'en' }))
    expect(host.querySelector('[data-maintenance-card="releases"]')?.getAttribute('data-card-state')).toBe('error')
    expect(host.querySelector('[data-maintenance-card="domains"]')?.getAttribute('data-card-state')).toBe('ready')
    expect(host.querySelector('[data-maintenance-card="domains"]')?.textContent).toContain('www.acme-lighting.example')
    assertNoUuidLeak(host)
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
  })

  it.each(['zh-CN', 'en'] as const)(
    '6. [%s] 页面语种覆盖检视器拦截非法 UUID 输入（零请求），合法 UUID 直连 locale-coverage 并脱敏渲染三语种状态与 /editor 深链',
    async (locale) => {
      const requestedUrls: string[] = []
      fetchMock.mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        requestedUrls.push(url)
        expect(init?.cache).toBe('no-store')
        if (url === '/api/site/releases') return jsonResponse(buildSiteReleasesFixture())
        if (url === '/api/site/domains') return jsonResponse(buildSiteDomainsFixture())
        if (url === `/api/merchant/pages/${PAGE_PRIMARY_UUID}/locale-coverage`) return jsonResponse(buildLocaleCoverageFixture())
        if (url === `/api/merchant/pages/${PAGE_PRIMARY_UUID}/saved-versions`) return jsonResponse(buildSavedVersionsPage1Fixture())
        return jsonResponse({ error: 'not_found' }, 404)
      })

      const workbenchMod = await loadMaintenanceModule<{ SiteMaintenanceWorkbench: ComponentType<WorkbenchProps> }>('site-maintenance-workbench.tsx')
      await mountWithIntl(locale, h(workbenchMod.SiteMaintenanceWorkbench, { locale }))

      const pageInput = host.querySelector<HTMLInputElement>('input[data-maintenance-input="page-id"]')
      const inspectBtn = host.querySelector<HTMLButtonElement>('button[data-maintenance-action="inspect-page"]')
      expect(pageInput).not.toBeNull()
      expect(inspectBtn).not.toBeNull()

      // 非法输入：前端直接拦截，绝不调用 /api/merchant/pages/*
      const beforeCount = requestedUrls.length
      if (!pageInput || !inspectBtn) throw new Error('缺少页面检视输入控件')
      setInputValue(pageInput, 'invalid-page-slug')
      await act(async () => inspectBtn.click())
      await flushAsync()

      expect(requestedUrls.length).toBe(beforeCount)
      expect(pageInput.getAttribute('aria-invalid')).toBe('true')
      expect(document.activeElement).toBe(pageInput)

      // 重新输入时清除 aria-invalid，提交合法 UUID 后触发真实请求并立即脱敏清空输入框
      setInputValue(pageInput, PAGE_PRIMARY_UUID)
      expect(pageInput.getAttribute('aria-invalid')).not.toBe('true')
      await act(async () => inspectBtn.click())
      await flushAsync()

      expect(requestedUrls).toContain(`/api/merchant/pages/${PAGE_PRIMARY_UUID}/locale-coverage`)
      expect(pageInput.value).toBe('')
      expect(host.querySelector('[data-maintenance-active-page]')?.textContent).toContain('PG-999999')

      const coverageSection = host.querySelector('[data-maintenance-section="locale-coverage"]')
      expect(coverageSection?.getAttribute('data-panel-state')).toBe('ready')
      expect(coverageSection?.querySelector('tr[data-locale-row="en"]')?.getAttribute('data-completeness-state')).toBe('READY')
      expect(coverageSection?.querySelector('tr[data-locale-row="zh-CN"]')?.getAttribute('data-completeness-state')).toBe('STALE')
      expect(coverageSection?.querySelector('tr[data-locale-row="zh-TW"]')?.getAttribute('data-completeness-state')).toBe('DISABLED')
      expect(coverageSection?.querySelector('a[href="/editor"]')).not.toBeNull()

      assertNoUuidLeak(host)
      assertMinHeightControls(host)
      if (locale === 'en') expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    },
  )

  it.each(['zh-CN', 'en'] as const)(
    '7. [%s] 已保存页面版本支持精确 ?before= 游标分页，版本差异对比严格携带 ?from=&to= 双参数并展示并排语种变更',
    async (locale) => {
      const requestedUrls: string[] = []
      fetchMock.mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        requestedUrls.push(url)
        expect(init?.cache).toBe('no-store')
        if (url === '/api/site/releases') return jsonResponse(buildSiteReleasesFixture())
        if (url === '/api/site/domains') return jsonResponse(buildSiteDomainsFixture())
        if (url === `/api/merchant/pages/${PAGE_PRIMARY_UUID}/locale-coverage`) return jsonResponse(buildLocaleCoverageFixture())
        if (url === `/api/merchant/pages/${PAGE_PRIMARY_UUID}/saved-versions`) return jsonResponse(buildSavedVersionsPage1Fixture())
        if (url === `/api/merchant/pages/${PAGE_PRIMARY_UUID}/saved-versions?before=2`) return jsonResponse(buildSavedVersionsPage2Fixture())
        if (url === `/api/merchant/pages/${PAGE_PRIMARY_UUID}/saved-versions/compare?from=1&to=3`) {
          return jsonResponse(buildCompareVersionsFixture(1, 3))
        }
        return jsonResponse({ error: 'not_found' }, 404)
      })

      const workbenchMod = await loadMaintenanceModule<{ SiteMaintenanceWorkbench: ComponentType<WorkbenchProps> }>('site-maintenance-workbench.tsx')
      await mountWithIntl(locale, h(workbenchMod.SiteMaintenanceWorkbench, { locale }))

      const pageInput = host.querySelector<HTMLInputElement>('input[data-maintenance-input="page-id"]')
      const inspectBtn = host.querySelector<HTMLButtonElement>('button[data-maintenance-action="inspect-page"]')
      if (!pageInput || !inspectBtn) throw new Error('缺少页面检视输入控件')

      setInputValue(pageInput, PAGE_PRIMARY_UUID)
      await act(async () => inspectBtn.click())
      await flushAsync()

      const versionsSection = host.querySelector('[data-maintenance-section="saved-versions"]')
      expect(versionsSection?.getAttribute('data-panel-state')).toBe('ready')
      expect(versionsSection?.querySelector('[data-draft-version]')?.textContent).toContain('4')
      expect(versionsSection?.querySelector('[data-saved-version="3"]')).not.toBeNull()
      expect(versionsSection?.querySelector('[data-saved-version="2"]')).not.toBeNull()
      expect(versionsSection?.querySelector('[data-saved-version="1"]')).toBeNull()

      // 点击加载更早版本：严格携带唯一查询参数 ?before=2
      const loadOlderBtn = host.querySelector<HTMLButtonElement>('button[data-maintenance-action="load-older-versions"]')
      expect(loadOlderBtn).not.toBeNull()
      await act(async () => loadOlderBtn?.click())
      await flushAsync()

      expect(requestedUrls).toContain(`/api/merchant/pages/${PAGE_PRIMARY_UUID}/saved-versions?before=2`)
      expect(versionsSection?.querySelector('[data-saved-version="1"]')).not.toBeNull()
      expect(host.querySelector('button[data-maintenance-action="load-older-versions"]')).toBeNull()

      // 选择 v1 与 v3 执行版本对比：严格携带 ?from=1&to=3 双查询参数
      const fromSelect = host.querySelector<HTMLSelectElement>('select[data-maintenance-input="compare-from"]')
      const toSelect = host.querySelector<HTMLSelectElement>('select[data-maintenance-input="compare-to"]')
      const compareBtn = host.querySelector<HTMLButtonElement>('button[data-maintenance-action="compare-versions"]')
      if (!fromSelect || !toSelect || !compareBtn) throw new Error('缺少版本对比选择控件')

      setInputValue(fromSelect, '1')
      setInputValue(toSelect, '3')
      await act(async () => compareBtn.click())
      await flushAsync()

      expect(requestedUrls).toContain(`/api/merchant/pages/${PAGE_PRIMARY_UUID}/saved-versions/compare?from=1&to=3`)
      const compareBox = host.querySelector('[data-maintenance-subsection="version-compare"]')
      expect(compareBox?.getAttribute('data-compare-state')).toBe('ready')
      expect(compareBox?.querySelector('tr[data-diff-locale="en"]')?.getAttribute('data-diff-change')).toBe('CHANGED')
      expect(compareBox?.querySelector('tr[data-diff-locale="zh-CN"]')?.getAttribute('data-diff-change')).toBe('ADDED')
      expect(compareBox?.querySelector('tr[data-diff-locale="zh-TW"]')?.getAttribute('data-diff-change')).toBe('ABSENT_BOTH')

      assertNoUuidLeak(host)
      assertMinHeightControls(host)
      if (locale === 'en') expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    },
  )

  it('8. 页面级子面板（语种覆盖 / 版本列表 / 版本对比）在 403 / 404 / 503 下独立降级重试且跨页切换绝不残留旧页数据', async () => {
    let failCoverage = true
    let failCompare = true

    fetchMock.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === '/api/site/releases') return jsonResponse(buildSiteReleasesFixture())
      if (url === '/api/site/domains') return jsonResponse(buildSiteDomainsFixture())
      if (url === `/api/merchant/pages/${PAGE_PRIMARY_UUID}/locale-coverage`) {
        return failCoverage ? jsonResponse({ error: 'external_unavailable' }, 503) : jsonResponse(buildLocaleCoverageFixture())
      }
      if (url === `/api/merchant/pages/${PAGE_PRIMARY_UUID}/saved-versions`) {
        return jsonResponse(buildSavedVersionsPage1Fixture())
      }
      if (url === `/api/merchant/pages/${PAGE_PRIMARY_UUID}/saved-versions/compare?from=2&to=3`) {
        return failCompare ? jsonResponse({ error: 'external_unavailable' }, 503) : jsonResponse(buildCompareVersionsFixture(2, 3))
      }
      if (url.startsWith(`/api/merchant/pages/${PAGE_FORBIDDEN_UUID}/`)) {
        return jsonResponse({ error: 'forbidden', pageId: PAGE_FORBIDDEN_UUID }, 403)
      }
      if (url.startsWith(`/api/merchant/pages/${PAGE_MISSING_UUID}/`)) {
        return jsonResponse({ error: 'not_found', pageId: PAGE_MISSING_UUID }, 404)
      }
      return jsonResponse({ error: 'not_found' }, 404)
    })

    const workbenchMod = await loadMaintenanceModule<{ SiteMaintenanceWorkbench: ComponentType<WorkbenchProps> }>('site-maintenance-workbench.tsx')
    await mountWithIntl('zh-CN', h(workbenchMod.SiteMaintenanceWorkbench, { locale: 'zh-CN' }))

    const pageInput = host.querySelector<HTMLInputElement>('input[data-maintenance-input="page-id"]')
    const inspectBtn = host.querySelector<HTMLButtonElement>('button[data-maintenance-action="inspect-page"]')
    if (!pageInput || !inspectBtn) throw new Error('缺少页面检视输入控件')

    // 1) locale-coverage 503 不影响 saved-versions 正常渲染
    setInputValue(pageInput, PAGE_PRIMARY_UUID)
    await act(async () => inspectBtn.click())
    await flushAsync()

    expect(host.querySelector('[data-maintenance-section="locale-coverage"]')?.getAttribute('data-panel-state')).toBe('error')
    expect(host.querySelector('[data-maintenance-section="saved-versions"]')?.getAttribute('data-panel-state')).toBe('ready')
    expect(host.querySelector('[data-saved-version="3"]')).not.toBeNull()

    // 点击重试语种覆盖：独立恢复为 ready
    failCoverage = false
    const retryCoverageBtn = host.querySelector<HTMLButtonElement>('button[data-maintenance-action="retry-locale-coverage"]')
    expect(retryCoverageBtn).not.toBeNull()
    await act(async () => retryCoverageBtn?.click())
    await flushAsync()
    expect(host.querySelector('[data-maintenance-section="locale-coverage"]')?.getAttribute('data-panel-state')).toBe('ready')

    // 2) compare 503 不清空已加载的 saved-versions 列表，点击 retry-compare 恢复
    const compareBtn = host.querySelector<HTMLButtonElement>('button[data-maintenance-action="compare-versions"]')
    await act(async () => compareBtn?.click())
    await flushAsync()

    expect(host.querySelector('[data-maintenance-subsection="version-compare"]')?.getAttribute('data-compare-state')).toBe('error')
    expect(host.querySelector('[data-saved-version="3"]')).not.toBeNull()

    failCompare = false
    const retryCompareBtn = host.querySelector<HTMLButtonElement>('button[data-maintenance-action="retry-compare"]')
    expect(retryCompareBtn).not.toBeNull()
    await act(async () => retryCompareBtn?.click())
    await flushAsync()
    expect(host.querySelector('[data-maintenance-subsection="version-compare"]')?.getAttribute('data-compare-state')).toBe('ready')

    // 3) 切换至 403 / 404 页面时，立即清空上一页的语种行、版本列表与对比表
    for (const restrictedId of [PAGE_FORBIDDEN_UUID, PAGE_MISSING_UUID]) {
      setInputValue(pageInput, restrictedId)
      await act(async () => inspectBtn.click())
      await flushAsync()

      expect(host.querySelector('[data-maintenance-section="locale-coverage"]')?.getAttribute('data-panel-state')).toBe('error')
      expect(host.querySelector('[data-maintenance-section="saved-versions"]')?.getAttribute('data-panel-state')).toBe('error')
      expect(host.querySelector('tr[data-locale-row]')).toBeNull()
      expect(host.querySelector('[data-saved-version]')).toBeNull()
      expect(host.querySelector('tr[data-diff-locale]')).toBeNull()
      assertNoUuidLeak(host)
    }
  })
})
