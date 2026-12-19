// @vitest-environment happy-dom
// ADM-SELF-DIAGNOSTICS-UI 独立验收锁测（J2-03 TDD 先行 · UI-AU-13）：
// 1. 独占路径与路由边界：apps/admin/src/app/help/diagnostics/**（page.tsx requireSession + isUnprovisionedLocalDemoSession -> LocalDemoNotice + AppShell、loading.tsx、'use client' error.tsx、无 'use client' 纯领域模型 self-diagnostics-model.ts），Tokens v2 零硬编码色值，零触碰 /help/page.tsx 等兄弟路径；
// 2. 双语对称与文案卫生：messages.zh-CN.json 与 messages.en.json 100% 键集对齐、英文零中文残留、零内部研发代号（UI-AU-13 / B-006 / B-007 / D48 等）与调试口吻；
// 3. 纯领域模型：目标域名校验、GET /api/health + GET /api/site/domains + GET /api/site/releases + 外部渠道探针四项 PASS / WARN / FAIL / UNAVAILABLE 分级、邮箱/令牌/Bearer 头/手机号/36 位 UUID 自动脱敏与 POST /api/support/tickets 严格五键载荷构造；
// 4. 一键自助诊断运行器（UI-AU-13）：并发直连 3 个真实只读接口（cache: 'no-store'），请求飞行中禁用复查按钮，单接口 503/403 独立降级重试，外部边缘 DNS/支付渠道探针诚实提示未连接，提供 /site/domains、/site/releases、/help 修复深链；
// 5. 诊断报告自动脱敏预览、一键复制与带参提交支持工单闭环：直连 POST /api/support/tickets（精确五键 strictObject，零查询串），503 失败重试复用同一 idempotencyKey，201 成功后展示短参考号并轮换幂等键，全程 DOM textContent 与 innerHTML 零原始 36 位 UUID 泄漏，全交互控件满足 min-h-11（>=44px）。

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
const DIAGNOSTICS_DIR = resolve(ADMIN_SRC, 'app/help/diagnostics')

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const FORBIDDEN_INTERNAL_CODES_RE =
  /\b(?:UI-AU-13|UI-AU-12|UI-DK-21|ADM-SELF-DIAGNOSTICS-UI|B-006|B-007|B-008|D48|A3-11|A7-02|R2|R3)\b|不展示写死假数|本地预览模拟|就绪（模拟）|本地草稿演练/

const TENANT_UUID = '10101010-2020-4030-8040-505050505050'
const USER_UUID = '20202020-3030-4040-8050-606060606060'
const SITE_UUID = '30303030-4040-4050-8060-707070707070'
const DOMAIN_ACTIVE_UUID = '40404040-5050-4060-8070-808080808001'
const DOMAIN_FAILED_UUID = '40404040-5050-4060-8070-808080808002'
const CHECK_RECORD_UUID = '50505050-6060-4070-8080-909090909099'
const RELEASE_LIVE_UUID = '60606060-7070-4080-8090-aaaaaaaaaa02'
const RELEASE_DRAFT_UUID = '60606060-7070-4080-8090-aaaaaaaaaa03'
const QA_REPORT_UUID = '70707070-8080-4090-80a0-bbbbbbbbbb02'
const CREATED_TICKET_UUID = '80808080-9090-40a0-80b0-cccccccccc77'
const PASTED_NOTE_UUID = '99999999-aaaa-4bbb-8ccc-1234567890ab'

type DiagnosticStatus = 'PASS' | 'WARN' | 'FAIL' | 'UNAVAILABLE'
type DiagnosticCheckId = 'API_HEALTH' | 'DOMAIN_TLS' | 'SITE_RELEASE' | 'EXTERNAL_PROBES'

interface RouteErrorBoundaryProps {
  error: Error & { digest?: string }
  reset: () => void
}

interface WorkbenchProps {
  readonly locale: EnabledAdminLocale
}

interface SelfDiagnosticsModelModule {
  readonly validateTargetHostname: (raw: string) => {
    readonly valid: boolean
    readonly normalized: string | null
  }
  readonly scrubDiagnosticUuids: (
    text: string,
    replacement?: string,
  ) => {
    readonly text: string
    readonly uuidCount: number
  }
  readonly redactDiagnosticText: (raw: string) => {
    readonly redactedText: string
    readonly totalRedacted: number
    readonly counts: {
      readonly email: number
      readonly bearer: number
      readonly token: number
      readonly phone: number
      readonly uuid: number
    }
  }
  readonly evaluateHealthProbe: (input: { readonly okHttp: boolean; readonly status: number; readonly payload: unknown } | { readonly networkError: true }) => {
    readonly checkId: 'API_HEALTH'
    readonly status: DiagnosticStatus
    readonly dbState: 'ok' | 'down' | 'degraded' | 'unknown'
    readonly fixHref: '/help'
  }
  readonly evaluateDomainsProbe: (
    input: { readonly okHttp: boolean; readonly status: number; readonly payload: unknown } | { readonly networkError: true },
    targetHostname?: string | null,
  ) => {
    readonly checkId: 'DOMAIN_TLS'
    readonly status: DiagnosticStatus
    readonly boundCount: number
    readonly activeTlsCount: number
    readonly primaryHostname: string | null
    readonly failureReason: string | null
    readonly externalDnsProbeNotice: boolean
    readonly fixHref: '/site/domains'
  }
  readonly evaluateReleasesProbe: (
    input: { readonly okHttp: boolean; readonly status: number; readonly payload: unknown } | { readonly networkError: true },
  ) => {
    readonly checkId: 'SITE_RELEASE'
    readonly status: DiagnosticStatus
    readonly hasSite: boolean
    readonly liveVersion: number | null
    readonly blockingCount: number
    readonly warningCount: number
    readonly pendingDraftCount: number
    readonly fixHref: '/site/releases'
  }
  readonly evaluateExternalChannelProbes: () => {
    readonly checkId: 'EXTERNAL_PROBES'
    readonly status: 'UNAVAILABLE'
    readonly fixHref: '/help'
  }
  readonly buildRedactedDiagnosticBundle: (input: {
    readonly locale: EnabledAdminLocale
    readonly checkedAtIso: string | null
    readonly targetHostname: string | null
    readonly checks: readonly {
      readonly checkId: DiagnosticCheckId
      readonly label: string
      readonly status: DiagnosticStatus
      readonly summary: string
      readonly fixHref: '/site/domains' | '/site/releases' | '/help'
    }[]
    readonly merchantNote: string
    readonly preScrubbedUuidCount?: number
  }) => {
    readonly redactedText: string
    readonly totalRedacted: number
    readonly counts: {
      readonly email: number
      readonly bearer: number
      readonly token: number
      readonly phone: number
      readonly uuid: number
    }
  }
  readonly buildDiagnosticTicketPayload: (input: {
    readonly category: 'SITE' | 'GENERAL'
    readonly priority: 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT'
    readonly subject: string
    readonly bundleBody: string
    readonly idempotencyKey: string
  }) =>
    | {
        readonly ok: true
        readonly payload: {
          readonly category: 'SITE' | 'GENERAL'
          readonly priority: 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT'
          readonly subject: string
          readonly body: string
          readonly idempotencyKey: string
        }
      }
    | {
        readonly ok: false
        readonly error: 'subject_required' | 'subject_too_long' | 'body_required' | 'invalid_category' | 'invalid_priority' | 'invalid_idempotency_key'
      }
  readonly formatDiagnosticTicketRef: (ticketId: string) => string
  readonly createDiagnosticIdempotencyKey: () => string
}

async function loadDiagnosticsModule<T>(fileName: string): Promise<T> {
  const abs = resolve(DIAGNOSTICS_DIR, fileName)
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

function setControlValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

async function flushAsync(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

const HEALTH_OK_FIXTURE = {
  ok: true,
  db: 'ok',
  login: 'ops_probe@internal.example.com',
  role: 'app_auth',
  roles: ['app_auth', 'app_user'],
  profile: 'local',
}

const DOMAINS_PASS_FIXTURE = {
  siteId: SITE_UUID,
  domains: [
    {
      id: DOMAIN_ACTIVE_UUID,
      tenantId: TENANT_UUID,
      siteId: SITE_UUID,
      hostname: 'www.precision-valves.example',
      isPrimary: true,
      status: 'ACTIVE',
      sslStatus: 'ACTIVE',
      failureReason: null,
      verification: {
        txtRecordName: '_cf-custom-hostname.precision-valves.example',
        txtRecordValue: 'cf-verify-secret-token-99887766',
        cnameTarget: 'sites.platform.example',
      },
      ownershipVerifiedAt: '2026-12-15T08:00:00Z',
      activatedAt: '2026-12-15T08:05:00Z',
      removedAt: null,
      createdAt: '2026-12-15T07:50:00Z',
      updatedAt: '2026-12-15T08:05:00Z',
      latestTxtCheck: null,
      latestCnameCheck: null,
    },
  ],
  recentChecks: [
    {
      id: CHECK_RECORD_UUID,
      tenantId: TENANT_UUID,
      domainId: DOMAIN_ACTIVE_UUID,
      kind: 'OWNERSHIP_TXT',
      result: 'PASS',
      failureReason: null,
      observed: null,
      checkedAt: '2026-12-15T08:00:00Z',
    },
  ],
}

const DOMAINS_FAIL_FIXTURE = {
  siteId: SITE_UUID,
  domains: [
    {
      id: DOMAIN_FAILED_UUID,
      tenantId: TENANT_UUID,
      siteId: SITE_UUID,
      hostname: 'trade.acme-machinery.com',
      isPrimary: true,
      status: 'FAILED',
      sslStatus: 'FAILED',
      failureReason: 'CAA_RESTRICTED',
      verification: {
        txtRecordName: '_cf-custom-hostname.trade.acme-machinery.com',
        txtRecordValue: 'cf-verify-secret-token-11223344',
        cnameTarget: 'sites.platform.example',
      },
      ownershipVerifiedAt: null,
      activatedAt: null,
      removedAt: null,
      createdAt: '2026-12-15T09:00:00Z',
      updatedAt: '2026-12-15T09:10:00Z',
      latestTxtCheck: null,
      latestCnameCheck: null,
    },
  ],
  recentChecks: [],
}

const RELEASES_DRAFT_SAMPLE = {
  id: RELEASE_DRAFT_UUID,
  version: 3,
  status: 'DRAFT',
  storagePrefix: `tenants/${TENANT_UUID}/releases/${RELEASE_DRAFT_UUID}`,
  qaReportId: QA_REPORT_UUID,
  qaStatus: 'WARNINGS',
  blockingCount: 0,
  warningCount: 2,
  rollbackOfId: null,
  rollbackOfVersion: null,
  publishedAt: null,
  createdAt: '2026-12-16T02:00:00Z',
}

const RELEASES_LIVE_SAMPLE = {
  id: RELEASE_LIVE_UUID,
  version: 2,
  status: 'PUBLISHED',
  storagePrefix: `tenants/${TENANT_UUID}/releases/${RELEASE_LIVE_UUID}`,
  qaReportId: QA_REPORT_UUID,
  qaStatus: 'PASSED',
  blockingCount: 0,
  warningCount: 0,
  rollbackOfId: null,
  rollbackOfVersion: null,
  publishedAt: '2026-12-15T10:30:00Z',
  createdAt: '2026-12-15T10:25:00Z',
}

const RELEASES_WARN_FIXTURE = {
  site: {
    id: SITE_UUID,
    defaultLocale: 'en',
    locales: ['en', 'zh-CN'],
    currentReleaseId: RELEASE_LIVE_UUID,
  },
  releases: [RELEASES_DRAFT_SAMPLE, RELEASES_LIVE_SAMPLE],
}

const RELEASES_PASS_FIXTURE = {
  site: {
    id: SITE_UUID,
    defaultLocale: 'en',
    locales: ['en'],
    currentReleaseId: RELEASE_LIVE_UUID,
  },
  releases: [RELEASES_LIVE_SAMPLE],
}

describe('ADM-SELF-DIAGNOSTICS-UI · /help/diagnostics 一键自助诊断与脱敏工单升级工作台', () => {
  let host: HTMLDivElement
  let root: Root
  let fetchMock: ReturnType<typeof vi.fn>
  let writeTextMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset()
    demoGuardMock.mockReset()
    requireSessionMock.mockResolvedValue({ tenantId: TENANT_UUID, userId: USER_UUID })
    demoGuardMock.mockResolvedValue(false)

    fetchMock = vi.fn()
    writeTextMock = vi.fn().mockResolvedValue(undefined)

    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', fetchMock)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    })

    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  async function mountWithIntl(locale: EnabledAdminLocale, node: ReactNode): Promise<void> {
    activeLocale = locale
    await act(async () => {
      root.render(
        h(
          NextIntlClientProvider,
          {
            locale,
            messages: MESSAGES[locale],
            timeZone: 'UTC',
          },
          node,
        ),
      )
    })
  }

  it('1. 独占目录文件齐全、纯领域模型无 use client、Tokens v2 零硬编码色值且双语文案 100% 对齐零内部代号', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'self-diagnostics-model.ts',
      'self-diagnostics-workbench.tsx',
      'diagnostics-checks-section.tsx',
      'diagnostics-bundle-ticket-section.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(resolve(DIAGNOSTICS_DIR, file)), `缺少 ${file}`).toBe(true)
    }

    const errorSrc = readFileSync(resolve(DIAGNOSTICS_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const modelSrc = stripComments(readFileSync(resolve(DIAGNOSTICS_DIR, 'self-diagnostics-model.ts'), 'utf8'))
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    for (const entry of readdirSync(DIAGNOSTICS_DIR)) {
      if (!entry.endsWith('.ts') && !entry.endsWith('.tsx')) continue
      const code = stripComments(readFileSync(join(DIAGNOSTICS_DIR, entry), 'utf8'))
      expect(code, `${entry} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(code, `${entry} 禁止硬编码 rgb/hsl 函数`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(code, `${entry} 禁止任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(resolve(DIAGNOSTICS_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(resolve(DIAGNOSTICS_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThan(25)

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en#${key} 不能为空`).not.toBe('')
      expect(val, `en#${key} 不得残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(val, `en#${key} 不得泄露内部编号`).not.toMatch(FORBIDDEN_INTERNAL_CODES_RE)
    }
    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN#${key} 不能为空`).not.toBe('')
      expect(val, `zh-CN#${key} 不得泄露内部编号`).not.toMatch(FORBIDDEN_INTERNAL_CODES_RE)
    }
  })

  it('2. page.tsx 接入 requireSession + LocalDemoNotice + AppShell，loading.tsx 与 error.tsx 满足无障碍与防泄露契约', async () => {
    const loadingMod = await loadDiagnosticsModule<{ default: ComponentType }>('loading.tsx')
    await mountWithIntl('zh-CN', h(loadingMod.default))
    const loadingEl = host.querySelector('[data-route-state="loading"]')
    expect(loadingEl).not.toBeNull()
    expect(loadingEl?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    const errorMod = await loadDiagnosticsModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')
    const resetFn = vi.fn()
    const leakyErr = Object.assign(new Error('FATAL postgres://admin:topsecret@10.0.0.9/prod SELECT * FROM ticket'), {
      digest: 'DIGEST_DIAG_500',
      stack: 'Error: secret-frame\n    at /srv/admin/diagnostics.ts:12:4',
    })
    await mountWithIntl('en', h(errorMod.default, { error: leakyErr, reset: resetFn }))
    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toContain('postgres://')
    expect(host.textContent ?? '').not.toContain('topsecret')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(resetFn).toHaveBeenCalledTimes(1)

    // 未开通本地演示租户 -> LocalDemoNotice（不触发诊断接口请求）
    demoGuardMock.mockResolvedValueOnce(true)
    const pageMod = await loadDiagnosticsModule<{ default: () => Promise<ReactElement> }>('page.tsx')
    activeLocale = 'en'
    const demoTree = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(demoGuardMock).toHaveBeenCalledWith({ tenantId: TENANT_UUID, userId: USER_UUID })
    await mountWithIntl('en', demoTree)
    expect(AppShell).toBeDefined()
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('3. 纯领域模型：四项诊断 PASS/WARN/FAIL/UNAVAILABLE 精确分级、敏感信息全量脱敏与工单五键严格载荷', async () => {
    const model = await loadDiagnosticsModule<SelfDiagnosticsModelModule>('self-diagnostics-model.ts')

    expect(model.validateTargetHostname('  ')).toEqual({ valid: true, normalized: null })
    expect(model.validateTargetHostname('Shop.Precision-Valves.Example.')).toEqual({
      valid: true,
      normalized: 'shop.precision-valves.example',
    })
    expect(model.validateTargetHostname('bad..domain.com').valid).toBe(false)
    expect(model.validateTargetHostname('[127.0.0.1]').valid).toBe(false)
    expect(model.validateTargetHostname('https://shop.example.com/path').valid).toBe(false)

    // Health 分级
    expect(model.evaluateHealthProbe({ okHttp: true, status: 200, payload: HEALTH_OK_FIXTURE })).toMatchObject({
      checkId: 'API_HEALTH',
      status: 'PASS',
      dbState: 'ok',
      fixHref: '/help',
    })
    expect(model.evaluateHealthProbe({ okHttp: false, status: 503, payload: { ok: false, db: 'down' } })).toMatchObject({
      checkId: 'API_HEALTH',
      status: 'FAIL',
      dbState: 'down',
      fixHref: '/help',
    })
    expect(model.evaluateHealthProbe({ networkError: true })).toMatchObject({
      checkId: 'API_HEALTH',
      status: 'UNAVAILABLE',
      fixHref: '/help',
    })

    // Domains 分级
    expect(model.evaluateDomainsProbe({ okHttp: true, status: 200, payload: DOMAINS_PASS_FIXTURE })).toMatchObject({
      checkId: 'DOMAIN_TLS',
      status: 'PASS',
      boundCount: 1,
      activeTlsCount: 1,
      primaryHostname: 'www.precision-valves.example',
      fixHref: '/site/domains',
    })
    expect(model.evaluateDomainsProbe({ okHttp: true, status: 200, payload: { siteId: SITE_UUID, domains: [], recentChecks: [] } })).toMatchObject({
      checkId: 'DOMAIN_TLS',
      status: 'WARN',
      boundCount: 0,
      externalDnsProbeNotice: true,
      fixHref: '/site/domains',
    })
    expect(model.evaluateDomainsProbe({ okHttp: true, status: 200, payload: DOMAINS_FAIL_FIXTURE })).toMatchObject({
      checkId: 'DOMAIN_TLS',
      status: 'FAIL',
      failureReason: 'CAA_RESTRICTED',
      fixHref: '/site/domains',
    })
    expect(model.evaluateDomainsProbe({ okHttp: true, status: 200, payload: DOMAINS_PASS_FIXTURE }, 'missing.example.com')).toMatchObject({
      checkId: 'DOMAIN_TLS',
      status: 'FAIL',
      fixHref: '/site/domains',
    })
    expect(model.evaluateDomainsProbe({ okHttp: false, status: 503, payload: { code: 'external_unavailable' } })).toMatchObject({
      checkId: 'DOMAIN_TLS',
      status: 'UNAVAILABLE',
      fixHref: '/site/domains',
    })

    // Releases 分级
    expect(model.evaluateReleasesProbe({ okHttp: true, status: 200, payload: RELEASES_PASS_FIXTURE })).toMatchObject({
      checkId: 'SITE_RELEASE',
      status: 'PASS',
      liveVersion: 2,
      fixHref: '/site/releases',
    })
    expect(model.evaluateReleasesProbe({ okHttp: true, status: 200, payload: RELEASES_WARN_FIXTURE })).toMatchObject({
      checkId: 'SITE_RELEASE',
      status: 'WARN',
      liveVersion: 2,
      pendingDraftCount: 1,
      fixHref: '/site/releases',
    })
    expect(
      model.evaluateReleasesProbe({
        okHttp: true,
        status: 200,
        payload: {
          site: { id: SITE_UUID, defaultLocale: 'en', locales: ['en'], currentReleaseId: null },
          releases: [{ ...RELEASES_DRAFT_SAMPLE, status: 'FAILED', qaStatus: 'FAILED', blockingCount: 3 }],
        },
      }),
    ).toMatchObject({
      checkId: 'SITE_RELEASE',
      status: 'FAIL',
      fixHref: '/site/releases',
    })
    expect(model.evaluateReleasesProbe({ okHttp: false, status: 403, payload: { code: 'forbidden' } })).toMatchObject({
      checkId: 'SITE_RELEASE',
      status: 'UNAVAILABLE',
      fixHref: '/site/releases',
    })

    // 外部支付与社媒探针诚实 UNAVAILABLE
    expect(model.evaluateExternalChannelProbes()).toEqual({
      checkId: 'EXTERNAL_PROBES',
      status: 'UNAVAILABLE',
      fixHref: '/help',
    })

    // 脱敏引擎覆盖邮箱、Bearer 头、令牌、手机号与 36 位 UUID
    const dirtyLog = [
      `Merchant contact: buyer.ops@acme-valves.io, tel: +86 138 0013 8000`,
      `Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.supersecretpayload.signature999`,
      `api_key=sk_test_sample_token_9876 tenant=${TENANT_UUID} release=${RELEASE_LIVE_UUID}`,
    ].join('\n')
    const redacted = model.redactDiagnosticText(dirtyLog)
    expect(redacted.redactedText).not.toContain('buyer.ops@acme-valves.io')
    expect(redacted.redactedText).not.toContain('supersecretpayload')
    expect(redacted.redactedText).not.toContain('sk_test_sample_token_9876')
    expect(redacted.redactedText).not.toContain('138 0013 8000')
    expect(redacted.redactedText).not.toMatch(UUID_RE)
    expect(redacted.counts.email).toBeGreaterThanOrEqual(1)
    expect(redacted.counts.bearer).toBeGreaterThanOrEqual(1)
    expect(redacted.counts.token).toBeGreaterThanOrEqual(1)
    expect(redacted.counts.uuid).toBe(2)

    // 严格五键 POST /api/support/tickets 载荷
    const key = model.createDiagnosticIdempotencyKey()
    expect(key.length).toBeGreaterThanOrEqual(12)
    expect(key.length).toBeLessThanOrEqual(128)
    expect(key).not.toMatch(UUID_RE)

    const built = model.buildDiagnosticTicketPayload({
      category: 'SITE',
      priority: 'HIGH',
      subject: `Domain issue for ops@acme.io (${TENANT_UUID})`,
      bundleBody: dirtyLog,
      idempotencyKey: key,
    })
    expect(built.ok).toBe(true)
    if (built.ok) {
      expect(Object.keys(built.payload).sort()).toEqual(['body', 'category', 'idempotencyKey', 'priority', 'subject'])
      expect(built.payload.subject).not.toContain('ops@acme.io')
      expect(built.payload.subject).not.toMatch(UUID_RE)
      expect(built.payload.body).not.toContain('buyer.ops@acme-valves.io')
      expect(built.payload.body).not.toContain('supersecretpayload')
      expect(built.payload.body).not.toMatch(UUID_RE)
    }

    const shortRef = model.formatDiagnosticTicketRef(CREATED_TICKET_UUID)
    expect(shortRef).not.toMatch(UUID_RE)
    expect(shortRef).toContain('CCCC77')
  })

  it('4. 一键诊断运行器：并发 no-store 巡检、请求中禁用复查、主机名过滤校验、单接口 503 隔离重试与修复深链', async () => {
    let releaseHealth!: (res: Response) => void
    const pendingHealth = new Promise<Response>((res) => {
      releaseHealth = res
    })

    let domainsAttempt = 0
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      expect(init?.cache).toBe('no-store')
      if (url === '/api/health') {
        return pendingHealth
      }
      if (url === '/api/site/domains') {
        domainsAttempt += 1
        if (domainsAttempt === 1) {
          return Promise.resolve(jsonResponse({ code: 'external_unavailable' }, 503))
        }
        return Promise.resolve(jsonResponse(DOMAINS_FAIL_FIXTURE, 200))
      }
      if (url === '/api/site/releases') {
        return Promise.resolve(jsonResponse(RELEASES_WARN_FIXTURE, 200))
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    })

    const wbMod = await loadDiagnosticsModule<{ SelfDiagnosticsWorkbench: ComponentType<WorkbenchProps> }>('self-diagnostics-workbench.tsx')
    await mountWithIntl('zh-CN', h(wbMod.SelfDiagnosticsWorkbench, { locale: 'zh-CN' }))
    await flushAsync(2)

    // 请求尚未全部返回时，一键复查按钮必须处于 disabled 态（UI-AU-13）
    const runAllBtn = host.querySelector<HTMLButtonElement>('button[data-diagnostics-action="run-all"]')
    expect(runAllBtn).not.toBeNull()
    expect(runAllBtn?.disabled).toBe(true)

    releaseHealth(jsonResponse(HEALTH_OK_FIXTURE, 200))
    await flushAsync(6)

    expect(runAllBtn?.disabled).toBe(false)

    // 校验四张卡片独立状态：API_HEALTH=PASS，DOMAIN_TLS=UNAVAILABLE（首次 503），SITE_RELEASE=WARN，EXTERNAL_PROBES=UNAVAILABLE
    const healthCard = host.querySelector<HTMLElement>('[data-diagnostics-check="API_HEALTH"]')
    const domainCard = host.querySelector<HTMLElement>('[data-diagnostics-check="DOMAIN_TLS"]')
    const releaseCard = host.querySelector<HTMLElement>('[data-diagnostics-check="SITE_RELEASE"]')
    const externalCard = host.querySelector<HTMLElement>('[data-diagnostics-check="EXTERNAL_PROBES"]')

    expect(healthCard?.getAttribute('data-check-status')).toBe('PASS')
    expect(domainCard?.getAttribute('data-check-status')).toBe('UNAVAILABLE')
    expect(releaseCard?.getAttribute('data-check-status')).toBe('WARN')
    expect(externalCard?.getAttribute('data-check-status')).toBe('UNAVAILABLE')

    // 必须包含三条修复深链 /site/domains、/site/releases、/help
    expect(host.querySelector('a[href="/site/domains"]')).not.toBeNull()
    expect(host.querySelector('a[href="/site/releases"]')).not.toBeNull()
    expect(host.querySelector('a[href="/help"]')).not.toBeNull()

    // 单卡重试：仅重试 /api/site/domains，从 503 UNAVAILABLE 转为 FAIL（CAA_RESTRICTED）
    const retryDomainsBtn = domainCard?.querySelector<HTMLButtonElement>('button[data-diagnostics-retry="DOMAIN_TLS"]')
    expect(retryDomainsBtn).not.toBeNull()
    await act(async () => retryDomainsBtn?.click())
    await flushAsync(5)
    expect(domainCard?.getAttribute('data-check-status')).toBe('FAIL')
    expect(domainCard?.textContent).toContain('trade.acme-machinery.com')

    // 非法域名输入拦截：零额外网络请求、aria-invalid="true"、role="alert" 并聚焦输入框
    const callsBeforeInvalidHost = fetchMock.mock.calls.length
    const hostInput = host.querySelector<HTMLInputElement>('input[data-diagnostics-input="hostname"]')
    expect(hostInput).not.toBeNull()
    if (!hostInput) throw new Error('missing hostname input')
    await act(async () => {
      setControlValue(hostInput, 'https://bad..host/path')
    })
    await act(async () => runAllBtn?.click())
    await flushAsync(3)
    expect(fetchMock.mock.calls.length).toBe(callsBeforeInvalidHost)
    expect(hostInput.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(hostInput)
    expect(host.querySelector('[role="alert"]')).not.toBeNull()

    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('5. 诊断摘要自动脱敏复制与一键提交支持工单（POST /api/support/tickets）：503 重试幂等复用、201 短单号回执与英文零中文及全控件 >=44px', async () => {
    const ticketPosts: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = []
    let ticketPostAttempt = 0

    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === '/api/health') return Promise.resolve(jsonResponse(HEALTH_OK_FIXTURE, 200))
      if (url === '/api/site/domains') return Promise.resolve(jsonResponse(DOMAINS_PASS_FIXTURE, 200))
      if (url === '/api/site/releases') return Promise.resolve(jsonResponse(RELEASES_PASS_FIXTURE, 200))
      if (url.startsWith('/api/support/tickets')) {
        ticketPostAttempt += 1
        const parsedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        ticketPosts.push({
          url,
          headers: new Headers(init?.headers),
          body: parsedBody,
        })
        if (ticketPostAttempt === 1) {
          return Promise.resolve(jsonResponse({ code: 'external_unavailable' }, 503))
        }
        return Promise.resolve(jsonResponse({ id: CREATED_TICKET_UUID, status: 'OPEN' }, 201))
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    })

    const wbMod = await loadDiagnosticsModule<{ SelfDiagnosticsWorkbench: ComponentType<WorkbenchProps> }>('self-diagnostics-workbench.tsx')
    await mountWithIntl('en', h(wbMod.SelfDiagnosticsWorkbench, { locale: 'en' }))
    await flushAsync(6)

    // 英文模式下零中文字符，且全交互控件具备 min-h-11（>=44px）
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(FORBIDDEN_INTERNAL_CODES_RE)

    const interactiveEls = host.querySelectorAll<HTMLElement>(
      'button, input:not([type="radio"]):not([type="checkbox"]), select, textarea, a[data-diagnostics-fix-link]',
    )
    expect(interactiveEls.length).toBeGreaterThanOrEqual(8)
    for (const el of interactiveEls) {
      expect(el.className, `${el.tagName} 缺少 min-h-11`).toContain('min-h-11')
    }

    // 粘贴含邮箱、Bearer 头、密钥令牌和 36 位 UUID 的原始排障备注
    const noteTextarea = host.querySelector<HTMLTextAreaElement>('textarea[data-diagnostics-input="note"]')
    expect(noteTextarea).not.toBeNull()
    if (!noteTextarea) throw new Error('missing note textarea')
    await act(async () => {
      setControlValue(
        noteTextarea,
        `Contact devops@precision-valves.example; Authorization: Bearer secret_jwt_token_value_123456; token=test_api_token_sample_9876; trace=${PASTED_NOTE_UUID}`,
      )
    })
    await flushAsync(3)

    const previewEl = host.querySelector<HTMLElement>('[data-diagnostics-bundle="preview"]')
    expect(previewEl).not.toBeNull()
    const previewText = previewEl?.textContent ?? ''
    expect(previewText).toContain('www.precision-valves.example')
    expect(previewText).not.toContain('devops@precision-valves.example')
    expect(previewText).not.toContain('secret_jwt_token_value_123456')
    expect(previewText).not.toContain('test_api_token_sample_9876')
    expect(previewText).not.toMatch(UUID_RE)

    // DOM 全局（含输入控件 value、textContent 与 innerHTML）零 36 位 UUID 泄漏
    expect(noteTextarea.value).not.toMatch(UUID_RE)
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)

    // 一键复制脱敏摘要
    const copyBtn = host.querySelector<HTMLButtonElement>('button[data-diagnostics-action="copy-bundle"]')
    expect(copyBtn).not.toBeNull()
    await act(async () => copyBtn?.click())
    await flushAsync(2)
    expect(writeTextMock).toHaveBeenCalledTimes(1)
    const copiedArg = String(writeTextMock.mock.calls[0]?.[0] ?? '')
    expect(copiedArg).not.toContain('devops@precision-valves.example')
    expect(copiedArg).not.toContain('secret_jwt_token_value_123456')
    expect(copiedArg).not.toMatch(UUID_RE)

    // 清空标题时前端拦截，不发 POST
    const subjectInput = host.querySelector<HTMLInputElement>('input[data-diagnostics-input="subject"]')
    const submitBtn = host.querySelector<HTMLButtonElement>('button[data-diagnostics-action="submit-ticket"]')
    expect(subjectInput).not.toBeNull()
    expect(submitBtn).not.toBeNull()
    if (!subjectInput) throw new Error('missing subject input')

    await act(async () => {
      setControlValue(subjectInput, '   ')
    })
    await act(async () => submitBtn?.click())
    await flushAsync(2)
    expect(ticketPosts.length).toBe(0)
    expect(subjectInput.getAttribute('aria-invalid')).toBe('true')

    // 填写含敏感片段的标题并提交：首次返回 503，随后原样重试必须复用同一 idempotencyKey，第二次返回 201
    await act(async () => {
      setControlValue(subjectInput, `TLS check escalation from admin@precision-valves.example ${PASTED_NOTE_UUID}`)
    })
    await flushAsync(2)
    expect(subjectInput.value).not.toMatch(UUID_RE)

    await act(async () => submitBtn?.click())
    await flushAsync(4)
    expect(ticketPosts.length).toBe(1)
    expect(host.querySelector('[role="alert"]')).not.toBeNull()

    await act(async () => submitBtn?.click())
    await flushAsync(4)
    expect(ticketPosts.length).toBe(2)

    const firstReq = ticketPosts[0]
    const secondReq = ticketPosts[1]
    if (!firstReq || !secondReq) throw new Error('missing captured ticket POST requests')
    expect(firstReq.url).toBe('/api/support/tickets')
    expect(firstReq.headers.get('content-type')).toContain('application/json')
    expect(Object.keys(firstReq.body).sort()).toEqual(['body', 'category', 'idempotencyKey', 'priority', 'subject'])
    expect(firstReq.body.idempotencyKey).toBe(secondReq.body.idempotencyKey)
    expect(String(firstReq.body.subject)).not.toContain('admin@precision-valves.example')
    expect(String(firstReq.body.subject)).not.toMatch(UUID_RE)
    expect(String(firstReq.body.body)).not.toContain('devops@precision-valves.example')
    expect(String(firstReq.body.body)).not.toContain('secret_jwt_token_value_123456')
    expect(String(firstReq.body.body)).not.toMatch(UUID_RE)

    // 201 成功后显示短工单参考号，绝不泄露 36 位 ticket UUID，且英文模式下仍无中文
    const receiptEl = host.querySelector<HTMLElement>('[data-diagnostics-ticket-receipt]')
    expect(receiptEl).not.toBeNull()
    expect(receiptEl?.textContent ?? '').toContain('CCCC77')
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
  })
})
