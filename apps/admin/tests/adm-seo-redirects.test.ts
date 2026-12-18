// @vitest-environment happy-dom
// ADM-SEO-REDIRECTS 独立验收锁测（J2-03 TDD 先行 · UI-SEO-02 / P1）：
// 1. 独占目录与架构边界：apps/admin/src/app/seo/redirects/** 齐全（page.tsx、loading.tsx、'use client' error.tsx、纯 RSC 模型 redirects-model.ts、redirects-delete-dialog.tsx、redirects-batch-panel.tsx、redirects-simulator-panel.tsx、redirects-workbench.tsx、messages.zh-CN.json、messages.en.json）；
// 2. Tokens v2、MWG 无障碍与双语卫生：零硬编码 hex/rgb/hsl 色值、零原始 Tailwind 色板类、零 100vw、零 <li> 包裹 checkbox/radio、zh-CN/en 键集 100% 对称、英文零中文残留、零内部工程代号泄漏；
// 3. 路由加载与错误边界：loading.tsx 渲染 aria-busy 骨架屏与 motion-reduce，error.tsx 渲染 role="alert" + min-h-11 重试按钮且零敏感堆栈或 UUID 泄漏；
// 4. 纯逻辑模型与图校验器：36 位 UUID 全量脱敏、严格路径规范化、自重定向（/a -> /a）、循环环路（/a -> /b -> /a）、多跳链式重定向告警（/a -> /b -> /c）、重复源冲突、非法协议（javascript:/data:/http:）与开放重定向（//evil / 未授权外域）拦截；
// 5. 纯逻辑批量 CSV/逐行预检与在线路径解析模拟器：准确统计通过条数、拒绝原因（含批内重复与批内成环）与多跳告警，模拟器支持相对路径与完整 URL 解析跳数、最终目标及查询参数保留；
// 6. 页面会话与本地演示守卫：page.tsx 接入 requireSession + isUnprovisionedLocalDemoSession -> LocalDemoNotice，正式态接入 AppShell current="/seo/redirects"；
// 7. GET/POST/DELETE /api/sites/[id]/redirects 持久化与诚实降级：覆盖 503 重试、403 无权守卫、404/501 只读/本地会话草稿诚实降级（绝不伪造已落库）；
// 8. 301/302 规则新增/编辑/一键直连消链/原生 <dialog> 二次确认删除（零冗余 role/aria-modal），保存失败保留输入可重试；
// 9. 前端图校验实时拦截、批量 CSV 导入预检提交与在线路径解析测试模拟器端到端闭环；
// 10. 英文（en）全链路零中文残留、桌面语义化 <table> + 390px 卡片化无溢出、<search> 筛选区、零 36 位 UUID 泄漏与全交互控件 min-h-11（>=44px）。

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
const REDIRECTS_DIR = resolve(HERE, '../src/app/seo/redirects')

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const CJK_RE = /[\u4e00-\u9fff]/

const RAW_TENANT_UUID = '11111111-2222-4333-8444-555555555555'
const RAW_USER_UUID = '22222222-3333-4444-8555-666666666666'
const RAW_SITE_UUID = '33333333-4444-4555-8666-777777777777'
const RAW_RULE_UUID_A = '44444444-5555-4666-8777-888888888888'
const RAW_RULE_UUID_B = '55555555-6666-4777-8888-999999999999'
const RAW_RULE_UUID_C = '66666666-7777-4888-8999-aaaaaaaaaaaa'

type RedirectStatusCode = 301 | 302
type RedirectValidationErrorCode =
  | 'EMPTY_SOURCE'
  | 'EMPTY_TARGET'
  | 'INVALID_SOURCE_PATH'
  | 'INVALID_TARGET_PATH'
  | 'ILLEGAL_PROTOCOL'
  | 'OPEN_REDIRECT'
  | 'INVALID_STATUS_CODE'
  | 'SELF_REDIRECT'
  | 'DUPLICATE_SOURCE'
  | 'CYCLE_DETECTED'
type BatchRejectReasonCode = RedirectValidationErrorCode | 'MALFORMED_LINE'

interface RedirectsWorkspaceContext {
  readonly workspaceRef: string
  readonly accountRef: string
  readonly siteRef: string
  readonly apiSiteSegment: string
}

interface RedirectRuleRecord {
  readonly apiId: string
  readonly safeKey: string
  readonly shortRef: string
  readonly from: string
  readonly to: string
  readonly statusCode: RedirectStatusCode
  readonly updatedAt: string | null
}

interface AnalyzedRedirectRule extends RedirectRuleRecord {
  readonly finalTarget: string
  readonly hops: number
  readonly chain: readonly string[]
  readonly isMultiHop: boolean
  readonly loopDetected: boolean
}

interface RedirectGraphAnalysis {
  readonly rules: readonly AnalyzedRedirectRule[]
  readonly totalCount: number
  readonly permanentCount: number
  readonly temporaryCount: number
  readonly multiHopCount: number
}

interface BatchAcceptedItem {
  readonly lineNumber: number
  readonly rawLine: string
  readonly from: string
  readonly to: string
  readonly statusCode: RedirectStatusCode
  readonly finalTarget: string
  readonly hops: number
  readonly isMultiHop: boolean
}

interface BatchRejectedItem {
  readonly lineNumber: number
  readonly rawLine: string
  readonly fromRaw: string
  readonly toRaw: string
  readonly statusRaw: string
  readonly reasonCode: BatchRejectReasonCode
  readonly cyclePath?: readonly string[]
}

interface BatchPreflightReport {
  readonly totalLines: number
  readonly acceptedCount: number
  readonly rejectedCount: number
  readonly warningCount: number
  readonly accepted: readonly BatchAcceptedItem[]
  readonly rejected: readonly BatchRejectedItem[]
}

interface SimulationHop {
  readonly step: number
  readonly from: string
  readonly to: string
  readonly statusCode: RedirectStatusCode
}

type RedirectSimulationOutcome =
  | {
      readonly ok: true
      readonly matched: boolean
      readonly inputNormalized: string
      readonly preservedQuery: string
      readonly finalTarget: string
      readonly hopCount: number
      readonly hasMultiHopWarning: boolean
      readonly loopDetected: boolean
      readonly steps: readonly SimulationHop[]
    }
  | {
      readonly ok: false
      readonly errorCode: 'EMPTY_INPUT' | 'ILLEGAL_PROTOCOL' | 'INVALID_URL_OR_PATH'
    }

interface RedirectsModelModule {
  readonly REDIRECT_STATUS_CODES: readonly RedirectStatusCode[]
  readonly MAX_REDIRECT_HOPS: number
  readonly DEFAULT_SITE_API_SEGMENT: string
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuid: (value: string, fallbackPrefix?: string) => string
  readonly buildDefaultRedirectsContext: (input?: { rawTenantId?: string; rawUserId?: string; rawSiteId?: string }) => RedirectsWorkspaceContext
  readonly buildSiteRedirectsUrl: (siteId?: string) => string
  readonly normalizeSourcePath: (
    raw: string,
  ) => { ok: true; path: string } | { ok: false; errorCode: 'EMPTY_SOURCE' | 'ILLEGAL_PROTOCOL' | 'OPEN_REDIRECT' | 'INVALID_SOURCE_PATH' }
  readonly normalizeTargetPath: (
    raw: string,
    options?: { allowedHosts?: readonly string[] },
  ) =>
    | { ok: true; target: string; internalPath: string | null }
    | { ok: false; errorCode: 'EMPTY_TARGET' | 'ILLEGAL_PROTOCOL' | 'OPEN_REDIRECT' | 'INVALID_TARGET_PATH' }
  readonly parseStatusCode: (raw: unknown) => { ok: true; statusCode: RedirectStatusCode } | { ok: false; errorCode: 'INVALID_STATUS_CODE' }
  readonly validateRedirectCandidate: (
    input: {
      from: string
      to: string
      statusCode?: unknown
      editingSafeKey?: string | null
    },
    existingRules: readonly RedirectRuleRecord[],
    options?: { allowedHosts?: readonly string[] },
  ) =>
    | {
        ok: true
        from: string
        to: string
        statusCode: RedirectStatusCode
        finalTarget: string
        hops: number
        chain: readonly string[]
        createsMultiHopChain: boolean
      }
    | {
        ok: false
        errorCode: RedirectValidationErrorCode
        field: 'from' | 'to' | 'statusCode'
        cyclePath?: readonly string[]
      }
  readonly analyzeRedirectGraph: (rules: readonly RedirectRuleRecord[], options?: { allowedHosts?: readonly string[] }) => RedirectGraphAnalysis
  readonly preflightBatchRedirects: (
    rawText: string,
    existingRules: readonly RedirectRuleRecord[],
    options?: { allowedHosts?: readonly string[] },
  ) => BatchPreflightReport
  readonly simulateRedirectResolution: (
    rawInput: string,
    rules: readonly RedirectRuleRecord[],
    options?: { allowedHosts?: readonly string[] },
  ) => RedirectSimulationOutcome
  readonly parseRedirectsListPayload: (payload: unknown) => { ok: true; rules: RedirectRuleRecord[]; allowedHosts: string[] } | { ok: false }
}

interface RedirectsWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialContext?: RedirectsWorkspaceContext
  readonly siteId?: string
}

interface RedirectsWorkbenchModule {
  readonly RedirectsWorkbench: ComponentType<RedirectsWorkbenchProps>
}

interface RedirectsPageModule {
  readonly default: (props?: { searchParams?: Promise<{ siteId?: string | string[] }> }) => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function loadRedirectsModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(REDIRECTS_DIR, fileName))) as T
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

function mustQuery<E extends Element>(container: ParentNode, selector: string): E {
  const found = container.querySelector<E>(selector)
  if (!found) throw new Error(`Expected element matching selector: ${selector}`)
  return found
}

function withIntl(locale: EnabledAdminLocale, children: ReactNode) {
  return h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
  })
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function pathnameOf(input: Parameters<typeof fetch>[0]): string {
  const raw = input instanceof Request ? input.url : String(input)
  return new URL(raw, 'https://admin.neutral-host.test').pathname
}

function methodOf(input: Parameters<typeof fetch>[0], init?: RequestInit): string {
  if (init?.method) return init.method.toUpperCase()
  if (input instanceof Request) return input.method.toUpperCase()
  return 'GET'
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('ADM-SEO-REDIRECTS · 301/302 重定向规则配置、图校验、批量预检与解析模拟器工作台（UI-SEO-02）', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    activeLocale = 'zh-CN'
    localStorage.clear()
    sessionStorage.clear()
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: RAW_TENANT_UUID,
      userId: RAW_USER_UUID,
    })
    demoGuardMock.mockReset().mockResolvedValue(false)
    fetchMock.mockReset().mockRejectedValue(new Error('Unexpected unmocked fetch request'))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ''
    localStorage.clear()
    sessionStorage.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountWorkbench(props: RedirectsWorkbenchProps): Promise<void> {
    activeLocale = props.locale
    const { RedirectsWorkbench } = await loadRedirectsModule<RedirectsWorkbenchModule>('redirects-workbench.tsx')
    await act(async () => {
      root.render(withIntl(props.locale, h(RedirectsWorkbench, props)))
    })
    await flushUi()
  }

  async function mountFullPage(locale: EnabledAdminLocale, siteIdParam?: string): Promise<HTMLElement> {
    activeLocale = locale
    const pageMod = await loadRedirectsModule<RedirectsPageModule>('page.tsx')
    const pageEl = await pageMod.default({
      searchParams: Promise.resolve(siteIdParam ? { siteId: siteIdParam } : {}),
    })
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(pageEl.type).toBe(AppShell)
    expect(pageEl.props.current).toBe('/seo/redirects')
    const shell = await AppShell(pageEl.props)
    await act(async () => {
      root.render(withIntl(locale, shell))
    })
    await flushUi()
    return mustQuery<HTMLElement>(host, 'main#main')
  }

  it('① 独占目录文件完整性、纯 RSC 模型无 use client、Tokens v2 零硬编码色值、MWG 结构与双语字典 100% 对称', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'redirects-model.ts',
      'redirects-delete-dialog.tsx',
      'redirects-batch-panel.tsx',
      'redirects-simulator-panel.tsx',
      'redirects-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(REDIRECTS_DIR, file)), `缺少 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(REDIRECTS_DIR, 'redirects-model.ts'), 'utf8')
    expect(modelSrc).not.toContain("'use client'")
    expect(modelSrc).not.toContain('"use client"')

    const errorSrc = readFileSync(join(REDIRECTS_DIR, 'error.tsx'), 'utf8')
    expect(errorSrc.trimStart().startsWith("'use client'") || errorSrc.trimStart().startsWith('"use client"')).toBe(true)

    const entries = readdirSync(REDIRECTS_DIR).filter((name) => /\.(ts|tsx|json)$/.test(name))
    for (const fileName of entries) {
      const raw = readFileSync(join(REDIRECTS_DIR, fileName), 'utf8')
      const code = fileName.endsWith('.json') ? raw : stripComments(raw)
      expect(code, `${fileName} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      if (fileName.endsWith('.ts') || fileName.endsWith('.tsx')) {
        expect(code, `${fileName} 禁止硬编码 rgb/hsl 或非语义色板`).not.toMatch(
          /\b(?:rgb|rgba|hsl|hsla)\s*\(|\b(?:bg-black|text-white|slate-\d+|gray-\d+|zinc-\d+|red-\d+|amber-\d+|yellow-\d+|green-\d+|emerald-\d+|blue-\d+|indigo-\d+)\b/,
        )
        expect(code, `${fileName} 禁止使用 100vw`).not.toMatch(/\b100vw\b/)
        expect(code, `${fileName} 禁止用 <ul>/<li> 包裹 checkbox 或 radio`).not.toMatch(/<li[^>]*>[\s\S]{0,180}type=["'](?:checkbox|radio)["']/)
      }
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(REDIRECTS_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(REDIRECTS_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    const leakedInternalRe = /\b(?:UI-SEO-02|ADM-SEO-REDIRECTS|ADM-SEO-REDIRECT-CHAINS|C9-01|B-006|agy1|agy2)\b|本地模拟|设计演示/
    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `messages.zh-CN.json:${k}`).not.toBe('')
      expect(v, `messages.zh-CN.json:${k} 不得泄漏内部编号`).not.toMatch(leakedInternalRe)
    }
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `messages.en.json:${k}`).not.toBe('')
      expect(v, `messages.en.json:${k} 不得残留中文`).not.toMatch(CJK_RE)
      expect(v, `messages.en.json:${k} 不得泄漏内部编号`).not.toMatch(leakedInternalRe)
    }
  })

  it('② loading.tsx 与 error.tsx 路由边界满足无障碍骨架屏、motion-reduce 与零敏感错误堆栈/UUID 泄漏', async () => {
    const loadingMod = await loadRedirectsModule<{ default: ComponentType }>('loading.tsx')
    await act(async () => {
      root.render(withIntl('zh-CN', h(loadingMod.default)))
    })
    await flushUi()
    const loadingSection = mustQuery<HTMLElement>(host, '[data-route-state="loading"]')
    expect(loadingSection.getAttribute('aria-busy')).toBe('true')
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    const resetSpy = vi.fn()
    const errorMod = await loadRedirectsModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')
    const boom = Object.assign(new Error(`PG_SECRET postgres://admin:pwd@db ${RAW_TENANT_UUID}`), { digest: 'SEO_RDR_ERR_01' })
    await act(async () => {
      root.render(withIntl('zh-CN', h(errorMod.default, { error: boom, reset: resetSpy })))
    })
    await flushUi()
    const alertBox = mustQuery<HTMLElement>(host, '[data-route-state="error"] [role="alert"]')
    expect(alertBox.textContent).toContain('SEO_RDR_ERR_01')
    expect(host.innerHTML).not.toContain('PG_SECRET')
    expect(host.innerHTML).not.toMatch(UUID_RE)

    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })

  it('③ 纯领域模型 redirects-model.ts：UUID 脱敏、路径规范化、自指/环路/多跳链/重复源/非法协议/开放重定向拦截', async () => {
    const model = await loadRedirectsModule<RedirectsModelModule>('redirects-model.ts')

    expect(model.REDIRECT_STATUS_CODES).toEqual([301, 302])
    expect(model.containsRawUuid(RAW_SITE_UUID)).toBe(true)
    expect(model.containsRawUuid('SIT-777777')).toBe(false)

    const redacted = model.redactRawUuid(`site:${RAW_SITE_UUID}`, 'SIT')
    expect(redacted).not.toMatch(UUID_RE)
    expect(redacted).toContain('SIT-777777')

    const ctx = model.buildDefaultRedirectsContext({
      rawTenantId: RAW_TENANT_UUID,
      rawUserId: RAW_USER_UUID,
      rawSiteId: RAW_SITE_UUID,
    })
    expect(JSON.stringify(ctx)).not.toMatch(UUID_RE)
    expect(model.buildSiteRedirectsUrl(RAW_SITE_UUID)).toBe(`/api/sites/${RAW_SITE_UUID}/redirects`)
    expect(model.buildSiteRedirectsUrl()).toBe('/api/sites/current/redirects')

    // 源路径规范化与拦截
    expect(model.normalizeSourcePath('  /old-catalog//led-strip/  ')).toEqual({ ok: true, path: '/old-catalog/led-strip' })
    expect(model.normalizeSourcePath(' / ')).toEqual({ ok: true, path: '/' })
    expect(model.normalizeSourcePath('   ')).toEqual({ ok: false, errorCode: 'EMPTY_SOURCE' })
    expect(model.normalizeSourcePath('old-catalog')).toEqual({ ok: false, errorCode: 'INVALID_SOURCE_PATH' })
    expect(model.normalizeSourcePath('/old/../secret')).toEqual({ ok: false, errorCode: 'INVALID_SOURCE_PATH' })
    expect(model.normalizeSourcePath('//evil.example/phish')).toEqual({ ok: false, errorCode: 'OPEN_REDIRECT' })
    expect(model.normalizeSourcePath('/\\evil.example/phish')).toEqual({ ok: false, errorCode: 'OPEN_REDIRECT' })
    expect(model.normalizeSourcePath('javascript:alert(1)')).toEqual({ ok: false, errorCode: 'ILLEGAL_PROTOCOL' })

    // 目标路径规范化、非法协议与开放重定向拦截
    expect(model.normalizeTargetPath('  /products//high-bay/ ')).toEqual({
      ok: true,
      target: '/products/high-bay',
      internalPath: '/products/high-bay',
    })
    expect(model.normalizeTargetPath('/products/high-bay?cat=industrial')).toEqual({
      ok: true,
      target: '/products/high-bay?cat=industrial',
      internalPath: '/products/high-bay',
    })
    expect(model.normalizeTargetPath('javascript:alert(document.cookie)')).toEqual({ ok: false, errorCode: 'ILLEGAL_PROTOCOL' })
    expect(model.normalizeTargetPath('JaVa\tScRiPt:alert(1)')).toEqual({ ok: false, errorCode: 'ILLEGAL_PROTOCOL' })
    expect(model.normalizeTargetPath('data:text/html,<script>alert(1)</script>')).toEqual({ ok: false, errorCode: 'ILLEGAL_PROTOCOL' })
    expect(model.normalizeTargetPath('vbscript:msgbox(1)')).toEqual({ ok: false, errorCode: 'ILLEGAL_PROTOCOL' })
    expect(model.normalizeTargetPath('http://insecure.example/products')).toEqual({ ok: false, errorCode: 'ILLEGAL_PROTOCOL' })
    expect(model.normalizeTargetPath('//evil.example/login')).toEqual({ ok: false, errorCode: 'OPEN_REDIRECT' })
    expect(model.normalizeTargetPath('/\\evil.example/login')).toEqual({ ok: false, errorCode: 'OPEN_REDIRECT' })
    expect(model.normalizeTargetPath('https://evil.example/phish')).toEqual({ ok: false, errorCode: 'OPEN_REDIRECT' })
    expect(
      model.normalizeTargetPath('https://verified-brand.example@evil.example/phish', {
        allowedHosts: ['verified-brand.example'],
      }),
    ).toEqual({ ok: false, errorCode: 'OPEN_REDIRECT' })
    expect(
      model.normalizeTargetPath('https://verified-brand.example/products/led/', {
        allowedHosts: ['verified-brand.example'],
      }),
    ).toEqual({
      ok: true,
      target: 'https://verified-brand.example/products/led',
      internalPath: '/products/led',
    })

    // 图校验：自重定向、重复源、多跳环路、多跳链式告警
    const parsedInitial = model.parseRedirectsListPayload({
      rules: [
        { id: RAW_RULE_UUID_A, from: '/legacy-a', to: '/mid-b', statusCode: 301 },
        { id: RAW_RULE_UUID_B, from: '/mid-b', to: '/final-c', statusCode: 302 },
      ],
    })
    expect(parsedInitial.ok).toBe(true)
    if (!parsedInitial.ok) return
    expect(JSON.stringify(parsedInitial.rules.map((r) => ({ safeKey: r.safeKey, shortRef: r.shortRef })))).not.toMatch(UUID_RE)

    const selfCheck = model.validateRedirectCandidate({ from: '/same-page/', to: ' /same-page ' }, parsedInitial.rules)
    expect(selfCheck.ok).toBe(false)
    if (!selfCheck.ok) expect(selfCheck.errorCode).toBe('SELF_REDIRECT')

    const selfQueryLoop = model.validateRedirectCandidate({ from: '/same-page', to: '/same-page?utm=1' }, parsedInitial.rules)
    expect(selfQueryLoop.ok).toBe(false)
    if (!selfQueryLoop.ok) expect(selfQueryLoop.errorCode).toBe('SELF_REDIRECT')

    const dupCheck = model.validateRedirectCandidate({ from: ' /legacy-a/ ', to: '/another' }, parsedInitial.rules)
    expect(dupCheck.ok).toBe(false)
    if (!dupCheck.ok) expect(dupCheck.errorCode).toBe('DUPLICATE_SOURCE')

    // 编辑自身时允许保持同一 from 并改向新目标
    const selfEditOk = model.validateRedirectCandidate(
      { from: '/legacy-a', to: '/direct-target', statusCode: 302, editingSafeKey: parsedInitial.rules[0]?.safeKey },
      parsedInitial.rules,
    )
    expect(selfEditOk.ok).toBe(true)

    // 3 跳闭环拦截：/legacy-a -> /mid-b -> /final-c，再加 /final-c -> /legacy-a
    const cycleCheck = model.validateRedirectCandidate({ from: '/final-c', to: '/legacy-a' }, parsedInitial.rules)
    expect(cycleCheck.ok).toBe(false)
    if (!cycleCheck.ok) {
      expect(cycleCheck.errorCode).toBe('CYCLE_DETECTED')
      expect(cycleCheck.cyclePath).toEqual(['/final-c', '/legacy-a', '/mid-b', '/final-c'])
    }

    // 多跳链式重定向允许通过但标记 createsMultiHopChain=true 与准确跳数
    const upstreamChain = model.validateRedirectCandidate({ from: '/entry-zero', to: '/legacy-a', statusCode: 301 }, parsedInitial.rules)
    expect(upstreamChain).toEqual({
      ok: true,
      from: '/entry-zero',
      to: '/legacy-a',
      statusCode: 301,
      finalTarget: '/final-c',
      hops: 3,
      chain: ['/entry-zero', '/legacy-a', '/mid-b', '/final-c'],
      createsMultiHopChain: true,
    })

    const graph = model.analyzeRedirectGraph(parsedInitial.rules)
    expect(graph.totalCount).toBe(2)
    expect(graph.permanentCount).toBe(1)
    expect(graph.temporaryCount).toBe(1)
    expect(graph.multiHopCount).toBe(1)
    expect(graph.rules[0]?.isMultiHop).toBe(true)
    expect(graph.rules[0]?.hops).toBe(2)
    expect(graph.rules[0]?.finalTarget).toBe('/final-c')
    expect(graph.rules[1]?.isMultiHop).toBe(false)
    expect(graph.rules[1]?.hops).toBe(1)
  })

  it('④ 纯领域模型 preflightBatchRedirects 与 simulateRedirectResolution：批量 CSV 预检与在线路径解析模拟', async () => {
    const model = await loadRedirectsModule<RedirectsModelModule>('redirects-model.ts')
    const basePayload = model.parseRedirectsListPayload({
      rules: [{ id: RAW_RULE_UUID_A, from: '/existing-old', to: '/existing-new', statusCode: 301 }],
    })
    expect(basePayload.ok).toBe(true)
    if (!basePayload.ok) return

    const csvText = [
      'from,to,status',
      '# 注释行自动忽略',
      '/batch-step-1,/batch-step-2,301',
      '/batch-step-2,/batch-final,302',
      '/direct-2col,/catalog/led',
      '/self-bad,/self-bad/,301',
      '/existing-old,/conflict-existing,301',
      '/batch-step-1,/conflict-in-batch,301',
      '/batch-final,/batch-step-1,301',
      '/proto-bad,javascript:alert(1),301',
      '/open-bad,https://attacker.example/steal,301',
      '/code-bad,/ok-target,307',
      '/malformed-single-column',
    ].join('\n')

    const report = model.preflightBatchRedirects(csvText, basePayload.rules)
    expect(report.totalLines).toBe(11)
    expect(report.acceptedCount).toBe(3)
    expect(report.rejectedCount).toBe(8)
    expect(report.warningCount).toBe(1)

    expect(report.accepted[0]).toMatchObject({
      from: '/batch-step-1',
      to: '/batch-step-2',
      statusCode: 301,
      finalTarget: '/batch-final',
      hops: 2,
      isMultiHop: true,
    })
    expect(report.accepted[1]).toMatchObject({
      from: '/batch-step-2',
      to: '/batch-final',
      statusCode: 302,
      finalTarget: '/batch-final',
      hops: 1,
      isMultiHop: false,
    })
    expect(report.accepted[2]).toMatchObject({
      from: '/direct-2col',
      to: '/catalog/led',
      statusCode: 301,
      hops: 1,
    })

    expect(report.rejected.map((r) => r.reasonCode)).toEqual([
      'SELF_REDIRECT',
      'DUPLICATE_SOURCE',
      'DUPLICATE_SOURCE',
      'CYCLE_DETECTED',
      'ILLEGAL_PROTOCOL',
      'OPEN_REDIRECT',
      'INVALID_STATUS_CODE',
      'MALFORMED_LINE',
    ])

    // 在线解析模拟器：覆盖多跳查询参数透传、完整 URL 输入、未命中直达与非法协议拒绝
    const combinedPayload = model.parseRedirectsListPayload({
      rules: [
        { id: 'r1', from: '/legacy-entry', to: '/mid-hop', statusCode: 301 },
        { id: 'r2', from: '/mid-hop', to: '/products/high-bay', statusCode: 302 },
      ],
    })
    expect(combinedPayload.ok).toBe(true)
    if (!combinedPayload.ok) return

    const simHit = model.simulateRedirectResolution('https://merchant.example/legacy-entry/?utm_source=newsletter', combinedPayload.rules)
    expect(simHit).toEqual({
      ok: true,
      matched: true,
      inputNormalized: '/legacy-entry',
      preservedQuery: '?utm_source=newsletter',
      finalTarget: '/products/high-bay?utm_source=newsletter',
      hopCount: 2,
      hasMultiHopWarning: true,
      loopDetected: false,
      steps: [
        { step: 1, from: '/legacy-entry', to: '/mid-hop', statusCode: 301 },
        { step: 2, from: '/mid-hop', to: '/products/high-bay', statusCode: 302 },
      ],
    })

    const simMiss = model.simulateRedirectResolution('/about-factory', combinedPayload.rules)
    expect(simMiss).toEqual({
      ok: true,
      matched: false,
      inputNormalized: '/about-factory',
      preservedQuery: '',
      finalTarget: '/about-factory',
      hopCount: 0,
      hasMultiHopWarning: false,
      loopDetected: false,
      steps: [],
    })

    expect(model.simulateRedirectResolution('javascript:alert(1)', combinedPayload.rules)).toEqual({
      ok: false,
      errorCode: 'ILLEGAL_PROTOCOL',
    })
  })

  it('⑤ 页面会话与本地演示守卫：未开通演示态渲染 LocalDemoNotice，正式态接入 AppShell 且零 UUID / 零 100vw 泄漏', async () => {
    demoGuardMock.mockResolvedValueOnce(true)
    const demoMain = await mountFullPage('zh-CN')
    expect(demoMain.textContent).toContain('演示')
    expect(fetchMock).not.toHaveBeenCalled()

    requireSessionMock.mockClear()
    demoGuardMock.mockResolvedValueOnce(false)
    fetchMock.mockImplementation(async (input) => {
      expect(pathnameOf(input)).toBe(`/api/sites/${RAW_SITE_UUID}/redirects`)
      return jsonResponse({
        rules: [{ id: RAW_RULE_UUID_A, from: '/old-brochure', to: '/downloads', statusCode: 301 }],
      })
    })

    const liveMain = await mountFullPage('zh-CN', RAW_SITE_UUID)
    expect(liveMain.innerHTML).not.toMatch(UUID_RE)
    expect(liveMain.innerHTML).not.toContain('100vw')
    expect(liveMain.textContent).toContain('/old-brochure')
    expect(liveMain.textContent).toContain('/downloads')
    expect(liveMain.textContent).toContain('SIT-777777')
    expect(liveMain.textContent).toContain('RDR-888888')
  })

  it('⑥ 持久化加载与诚实降级：覆盖 503 一键重试、403 无权守卫与 404/501 只读/本地草稿降级（绝不伪造已落库）', async () => {
    // 1) 503 失败 -> role="alert" -> 点击重试恢复 connected
    let attempt = 0
    fetchMock.mockImplementation(async () => {
      attempt += 1
      if (attempt === 1) return jsonResponse({ error: `upstream_down ${RAW_SITE_UUID}` }, 503)
      return jsonResponse({
        rules: [{ id: RAW_RULE_UUID_A, from: '/v1/item', to: '/products/item', statusCode: 301 }],
      })
    })

    await mountWorkbench({ locale: 'zh-CN', siteId: RAW_SITE_UUID })
    const errBanner = mustQuery<HTMLElement>(host, '[data-redirects-banner="load-error"][role="alert"]')
    expect(errBanner.innerHTML).not.toMatch(UUID_RE)

    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-redirects-action="retry-load"]')
    await act(async () => retryBtn.click())
    await flushUi()

    const wb = mustQuery<HTMLElement>(host, '[data-seo-redirects-workbench]')
    expect(wb.getAttribute('data-persistence-mode')).toBe('connected')
    expect(host.textContent).toContain('/v1/item')

    // 2) 403 无权态 -> 隐藏/禁用写入提交按钮
    fetchMock.mockReset().mockResolvedValue(jsonResponse({ error: 'forbidden' }, 403))
    await mountWorkbench({ locale: 'zh-CN', siteId: RAW_SITE_UUID })
    expect(mustQuery<HTMLElement>(host, '[data-seo-redirects-workbench]').getAttribute('data-persistence-mode')).toBe('forbidden')
    expect(host.querySelector('[data-redirects-banner="load-error"][role="alert"]')).not.toBeNull()
    expect(host.querySelector('button[data-redirects-action="submit-rule"]')).toBeNull()

    // 3) 404 / 501 后端接口未就绪 -> 诚实展示本地会话草稿降级横幅，本地草稿操作回执明确不伪造已落库
    for (const status of [404, 501] as const) {
      fetchMock.mockReset().mockResolvedValueOnce(jsonResponse({ error: 'not_implemented' }, status))
      await mountWorkbench({ locale: 'zh-CN', siteId: RAW_SITE_UUID })

      const workbench = mustQuery<HTMLElement>(host, '[data-seo-redirects-workbench]')
      expect(workbench.getAttribute('data-persistence-mode')).toBe('local-draft')
      const degradedBanner = mustQuery<HTMLElement>(host, '[data-redirects-banner="degraded-local-draft"]')
      expect(degradedBanner.textContent).toMatch(/本地|草稿/)
      expect(degradedBanner.textContent).toMatch(/未接通|未就绪|尚未接通/)

      await act(async () => {
        setInputValue(mustQuery<HTMLInputElement>(host, '[data-redirects-field="from"]'), '/draft-old')
        setInputValue(mustQuery<HTMLInputElement>(host, '[data-redirects-field="to"]'), '/draft-new')
      })
      await act(async () => {
        mustQuery<HTMLButtonElement>(host, 'button[data-redirects-action="submit-rule"]').click()
      })
      await flushUi()

      // 本地草稿模式下不再请求未实现的 POST 接口，且回执诚实说明仅保存在当前浏览器会话草稿、未写入数据库
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const receipt = mustQuery<HTMLElement>(host, '[data-redirects-receipt="editor"][role="status"]')
      expect(receipt.textContent).toMatch(/本地|会话草稿/)
      expect(receipt.textContent).toMatch(/未写入数据库|未落库|仅当前会话/)
    }
  })

  it('⑦ 301/302 规则新增（含失败保留输入重试）、多跳链告警、编辑/一键直连消链与原生 <dialog> 二次确认删除', async () => {
    let serverRules = [{ id: RAW_RULE_UUID_A, from: '/legacy-alpha', to: '/legacy-beta', statusCode: 301 as RedirectStatusCode }]
    let failNextPost = true

    fetchMock.mockImplementation(async (input, init) => {
      const method = methodOf(input, init)
      const path = pathnameOf(input)
      expect(path).toBe(`/api/sites/${RAW_SITE_UUID}/redirects`)

      if (method === 'GET') {
        return jsonResponse({ rules: serverRules })
      }
      if (method === 'POST') {
        if (failNextPost) {
          failNextPost = false
          return jsonResponse({ error: 'write_timeout' }, 500)
        }
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          mode?: string
          id?: string
          from: string
          to: string
          statusCode: RedirectStatusCode
        }
        if (body.mode === 'update' && body.id) {
          serverRules = serverRules.map((r) => (r.id === body.id ? { ...r, from: body.from, to: body.to, statusCode: body.statusCode } : r))
          return jsonResponse({ rules: serverRules }, 200)
        }
        serverRules = [...serverRules, { id: RAW_RULE_UUID_B, from: body.from, to: body.to, statusCode: body.statusCode }]
        return jsonResponse({ rules: serverRules }, 201)
      }
      if (method === 'DELETE') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { id?: string; from?: string }
        serverRules = serverRules.filter((r) => r.id !== body.id && r.from !== body.from)
        return jsonResponse({ rules: serverRules }, 200)
      }
      return jsonResponse({ error: 'unsupported' }, 405)
    })

    await mountWorkbench({ locale: 'zh-CN', siteId: RAW_SITE_UUID })
    expect(host.querySelectorAll('tr[data-slot="redirect-row"]')).toHaveLength(1)

    // 1) 新增 302 规则 /legacy-beta -> /catalog/gamma：首次 POST 500 失败时必须保留输入供立即重试
    const fromInput = mustQuery<HTMLInputElement>(host, '[data-redirects-field="from"]')
    const toInput = mustQuery<HTMLInputElement>(host, '[data-redirects-field="to"]')
    const radio302 = mustQuery<HTMLInputElement>(host, 'input[type="radio"][data-redirects-radio="302"]')

    await act(async () => {
      setInputValue(fromInput, ' /legacy-beta/ ')
      setInputValue(toInput, ' /catalog/gamma/ ')
      radio302.click()
    })
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-redirects-action="submit-rule"]').click()
    })
    await flushUi()

    expect(host.querySelector('[data-redirects-error="editor"][role="alert"]')).not.toBeNull()
    expect(fromInput.value).toBe(' /legacy-beta/ ')
    expect(toInput.value).toBe(' /catalog/gamma/ ')
    expect(radio302.checked).toBe(true)

    // 2) 直接点击重试提交 -> POST 201 成功，产生 /legacy-alpha -> /legacy-beta -> /catalog/gamma 多跳链告警
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-redirects-action="submit-rule"]').click()
    })
    await flushUi()

    expect(host.querySelector('[data-redirects-error="editor"]')).toBeNull()
    const savedReceipt = mustQuery<HTMLElement>(host, '[data-redirects-receipt="editor"][role="status"]')
    expect(savedReceipt.textContent).toMatch(/下次发布|发布后生效/)
    expect(fromInput.value).toBe('')
    expect(toInput.value).toBe('')

    const chainBanner = mustQuery<HTMLElement>(host, '[data-redirects-banner="multi-hop-warning"][role="status"]')
    expect(chainBanner.textContent).toContain('1')
    const alphaRow = mustQuery<HTMLElement>(host, 'tr[data-slot="redirect-row"][data-multi-hop="true"]')
    expect(alphaRow.textContent).toContain('/legacy-alpha')
    expect(alphaRow.textContent).toContain('/catalog/gamma')
    expect(alphaRow.querySelector('[data-slot="multi-hop-badge"]')).not.toBeNull()

    // 3) 点击“直连最终目标”功能消除多跳链：将 /legacy-alpha 直接指向 /catalog/gamma
    const flattenBtn = mustQuery<HTMLButtonElement>(alphaRow, 'button[data-redirects-action="flatten-rule"]')
    await act(async () => flattenBtn.click())
    await flushUi()

    expect(host.querySelector('[data-redirects-banner="multi-hop-warning"]')).toBeNull()
    expect(host.querySelector('tr[data-slot="redirect-row"][data-multi-hop="true"]')).toBeNull()

    // 4) 编辑第二条规则将 302 改为 301
    const rowsAfterFlatten = Array.from(host.querySelectorAll<HTMLElement>('tr[data-slot="redirect-row"]'))
    const secondRow = rowsAfterFlatten.find((r) => r.textContent?.includes('/legacy-beta'))
    if (!secondRow) throw new Error('Expected /legacy-beta row')
    await act(async () => {
      mustQuery<HTMLButtonElement>(secondRow, 'button[data-redirects-action="edit-rule"]').click()
    })
    await flushUi()

    expect(fromInput.value).toBe('/legacy-beta')
    expect(toInput.value).toBe('/catalog/gamma')
    await act(async () => {
      mustQuery<HTMLInputElement>(host, 'input[type="radio"][data-redirects-radio="301"]').click()
      setInputValue(toInput, '/catalog/gamma-v2')
    })
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-redirects-action="submit-rule"]').click()
    })
    await flushUi()
    expect(host.textContent).toContain('/catalog/gamma-v2')

    // 5) 原生 <dialog> 二次确认删除（零 role="dialog"、零 aria-modal）
    const targetDeleteRow = mustQuery<HTMLElement>(host, 'tr[data-slot="redirect-row"]')
    const deleteBtn = mustQuery<HTMLButtonElement>(targetDeleteRow, 'button[data-redirects-action="delete-rule"]')
    const callsBeforeDialog = fetchMock.mock.calls.length

    await act(async () => deleteBtn.click())
    await flushUi()

    const dialogEl = mustQuery<HTMLDialogElement>(host, 'dialog#seo-redirect-delete-dialog')
    expect(dialogEl.open).toBe(true)
    expect(dialogEl.hasAttribute('role')).toBe(false)
    expect(dialogEl.hasAttribute('aria-modal')).toBe(false)
    const labelledBy = dialogEl.getAttribute('aria-labelledby') ?? ''
    expect(labelledBy).not.toBe('')
    expect(dialogEl.querySelector(`#${CSS.escape(labelledBy)}`)).not.toBeNull()
    expect(fetchMock.mock.calls.length).toBe(callsBeforeDialog)

    // 先点取消 -> 不发 DELETE 请求
    await act(async () => {
      mustQuery<HTMLButtonElement>(dialogEl, 'button[data-redirects-action="cancel-delete"]').click()
    })
    await flushUi()
    expect(dialogEl.open).toBe(false)
    expect(fetchMock.mock.calls.length).toBe(callsBeforeDialog)

    // 再次打开并确认删除 -> 发送 DELETE 请求并移除规则
    await act(async () => deleteBtn.click())
    await flushUi()
    expect(dialogEl.open).toBe(true)
    await act(async () => {
      mustQuery<HTMLButtonElement>(dialogEl, 'button[data-redirects-action="confirm-delete"]').click()
    })
    await flushUi()

    expect(dialogEl.open).toBe(false)
    expect(host.querySelectorAll('tr[data-slot="redirect-row"]')).toHaveLength(1)
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('⑧ 前端图校验与安全护栏实时拦截：自指、环路、重复源、非法协议与开放重定向均零请求阻断并保留输入', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        rules: [
          { id: RAW_RULE_UUID_A, from: '/step-a', to: '/step-b', statusCode: 301 },
          { id: RAW_RULE_UUID_B, from: '/step-b', to: '/step-c', statusCode: 301 },
        ],
      }),
    )

    await mountWorkbench({ locale: 'zh-CN', siteId: RAW_SITE_UUID })
    fetchMock.mockClear()

    const fromInput = mustQuery<HTMLInputElement>(host, '[data-redirects-field="from"]')
    const toInput = mustQuery<HTMLInputElement>(host, '[data-redirects-field="to"]')
    const submitBtn = mustQuery<HTMLButtonElement>(host, 'button[data-redirects-action="submit-rule"]')

    const invalidCases: readonly { from: string; to: string; expectedField: 'from' | 'to' }[] = [
      { from: 'missing-slash', to: '/ok', expectedField: 'from' },
      { from: '/self-item/', to: '/self-item', expectedField: 'to' },
      { from: '/step-a/', to: '/new-dest', expectedField: 'from' },
      { from: '/step-c', to: '/step-a', expectedField: 'to' },
      { from: '/xss-entry', to: 'javascript:alert(1)', expectedField: 'to' },
      { from: '/http-downgrade', to: 'http://merchant.example/page', expectedField: 'to' },
      { from: '/open-proto-rel', to: '//evil.example/phish', expectedField: 'to' },
      { from: '/open-external', to: 'https://evil.example/phish', expectedField: 'to' },
    ]

    for (const item of invalidCases) {
      await act(async () => {
        setInputValue(fromInput, item.from)
        setInputValue(toInput, item.to)
      })
      await act(async () => submitBtn.click())
      await flushUi()

      const errEl = mustQuery<HTMLElement>(host, '[data-redirects-error="editor"][role="alert"]')
      expect(errEl.textContent?.trim().length).toBeGreaterThan(0)
      const offending = item.expectedField === 'from' ? fromInput : toInput
      expect(offending.getAttribute('aria-invalid')).toBe('true')
      expect(fromInput.value).toBe(item.from)
      expect(toInput.value).toBe(item.to)
      expect(fetchMock).not.toHaveBeenCalled()
    }
  })

  it('⑨ 批量 CSV/逐行导入预检（展示通过条数与拒绝原因）及在线路径解析模拟器端到端闭环', async () => {
    let serverRules = [{ id: RAW_RULE_UUID_A, from: '/legacy-home', to: '/home-v2', statusCode: 301 as RedirectStatusCode }]

    fetchMock.mockImplementation(async (input, init) => {
      const method = methodOf(input, init)
      if (method === 'GET') return jsonResponse({ rules: serverRules })
      if (method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          mode?: string
          items?: readonly { from: string; to: string; statusCode: RedirectStatusCode }[]
        }
        expect(body.mode).toBe('batch')
        expect(body.items).toHaveLength(2)
        serverRules = [
          ...serverRules,
          ...(body.items ?? []).map((item, idx) => ({
            id: idx === 0 ? RAW_RULE_UUID_B : RAW_RULE_UUID_C,
            from: item.from,
            to: item.to,
            statusCode: item.statusCode,
          })),
        ]
        return jsonResponse({ rules: serverRules }, 201)
      }
      return jsonResponse({ error: 'unsupported' }, 405)
    })

    await mountWorkbench({ locale: 'zh-CN', siteId: RAW_SITE_UUID })
    fetchMock.mockClear()

    // 1) 粘贴含合法规则、多跳链与多种违规的 CSV 进行预检（不发 POST）
    const batchTextarea = mustQuery<HTMLTextAreaElement>(host, '[data-redirects-field="batch-input"]')
    const csvInput = [
      'from,to,status',
      '/home-v2,/products/featured,302',
      '/old-faq,/faq,301',
      '/self-loop,/self-loop,301',
      '/products/featured,/legacy-home,301',
      '/phish-link,https://evil.example/login,301',
    ].join('\n')

    await act(async () => {
      setInputValue(batchTextarea, csvInput)
    })
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-redirects-action="run-preflight"]').click()
    })
    await flushUi()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(mustQuery<HTMLElement>(host, '[data-batch-metric="accepted"]').textContent).toContain('2')
    expect(mustQuery<HTMLElement>(host, '[data-batch-metric="rejected"]').textContent).toContain('3')
    const rejectedPanel = mustQuery<HTMLElement>(host, '[data-redirects-batch-rejected]')
    expect(rejectedPanel.textContent).toContain('/self-loop')
    expect(rejectedPanel.textContent).toContain('/products/featured')
    expect(rejectedPanel.textContent).toContain('https://evil.example/login')

    // 2) 提交通过预检的 2 条规则
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-redirects-action="commit-batch"]').click()
    })
    await flushUi()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(host.querySelectorAll('tr[data-slot="redirect-row"]')).toHaveLength(3)

    // 3) 在线路径解析测试模拟器：输入带查询参数的源 URL，预览最终目标（/products/featured?utm=ad）与跳数（2）
    const simInput = mustQuery<HTMLInputElement>(host, '[data-redirects-field="simulator-input"]')
    await act(async () => {
      setInputValue(simInput, 'https://merchant.example/legacy-home/?utm=ad')
    })
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-redirects-action="run-simulation"]').click()
    })
    await flushUi()

    const simResult = mustQuery<HTMLElement>(host, '[data-redirects-simulation-result][role="status"]')
    expect(simResult.textContent).toContain('/products/featured?utm=ad')
    expect(simResult.textContent).toContain('2')
    expect(simResult.textContent).toContain('301')
    expect(simResult.textContent).toContain('302')
    expect(simResult.querySelector('a')).toBeNull()
  })

  it('⑩ 英文（en）全链路零中文残留、桌面语义化 <table> + 390px 堆叠卡片、<search> 筛选区与全交互控件 min-h-11', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        rules: [
          { id: RAW_RULE_UUID_A, from: '/en-old-a', to: '/en-mid-b', statusCode: 301 },
          { id: RAW_RULE_UUID_B, from: '/en-mid-b', to: '/en-final-c', statusCode: 302 },
        ],
      }),
    )

    const mainEn = await mountFullPage('en', RAW_SITE_UUID)
    expect(mainEn.textContent).not.toMatch(CJK_RE)
    expect(mainEn.innerHTML).not.toMatch(UUID_RE)
    expect(mainEn.innerHTML).not.toContain('100vw')

    const wb = mustQuery<HTMLElement>(mainEn, '[data-seo-redirects-workbench]')

    // 桌面端语义化表格 + 390px 卡片双形态 + <search> 筛选地标
    const table = mustQuery<HTMLTableElement>(wb, 'table[data-slot="redirects-table"]')
    expect(table.querySelector('caption')).not.toBeNull()
    expect(table.querySelectorAll('thead th[scope="col"]').length).toBeGreaterThanOrEqual(5)
    expect(table.querySelectorAll('tbody th[scope="row"]').length).toBe(2)
    expect(wb.querySelectorAll('[data-slot="redirects-mobile-cards"] [data-slot="redirect-mobile-card"]')).toHaveLength(2)
    expect(wb.querySelector('search')).not.toBeNull()

    // 英文模式下触发批量预检、解析模拟与删除确认 <dialog>，确保所有动态分支零中文残留
    await act(async () => {
      setInputValue(mustQuery<HTMLTextAreaElement>(wb, '[data-redirects-field="batch-input"]'), '/bad-self,/bad-self,301\n/ok-en,/dest-en,301')
    })
    await act(async () => {
      mustQuery<HTMLButtonElement>(wb, 'button[data-redirects-action="run-preflight"]').click()
    })
    await act(async () => {
      setInputValue(mustQuery<HTMLInputElement>(wb, '[data-redirects-field="simulator-input"]'), '/en-old-a')
    })
    await act(async () => {
      mustQuery<HTMLButtonElement>(wb, 'button[data-redirects-action="run-simulation"]').click()
    })
    await act(async () => {
      mustQuery<HTMLButtonElement>(wb, 'tr[data-slot="redirect-row"] button[data-redirects-action="delete-rule"]').click()
    })
    await flushUi()

    const dialogEl = mustQuery<HTMLDialogElement>(wb, 'dialog#seo-redirect-delete-dialog')
    expect(dialogEl.open).toBe(true)
    expect(mainEn.textContent).not.toMatch(CJK_RE)
    expect(mainEn.innerHTML).not.toMatch(UUID_RE)

    const controls = Array.from(wb.querySelectorAll<HTMLElement>('button, select, input:not([type="hidden"]), textarea, a[href]'))
    expect(controls.length).toBeGreaterThanOrEqual(12)
    for (const ctrl of controls) {
      const hasMinH11 = ctrl.className.includes('min-h-11') || Boolean(ctrl.closest('.min-h-11'))
      expect(hasMinH11, `交互控件缺少 min-h-11: ${ctrl.tagName} ${ctrl.getAttribute('name') ?? ctrl.textContent}`).toBe(true)
    }
  })
})
