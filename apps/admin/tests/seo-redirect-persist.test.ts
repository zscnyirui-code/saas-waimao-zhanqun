// @vitest-environment happy-dom
// SEO-REDIRECT-PERSIST 独立验收测试（J2-03 TDD 先红后锁 · P1）：
// 1. 独占目录架构与 Tokens v2 卫生：apps/admin/src/app/seo/redirect-persist/** 齐全，零硬编码色值、零 100vw、交互控件统一 min-h-11；
// 2. 双语文案 100% 递归对称、英文零中文残留、全目录零内部规格/画框代号泄露；
// 3. 路由加载与错误边界：loading.tsx (aria-busy + motion-reduce) 与 'use client' error.tsx (role="alert" + min-h-11 重试 + 零敏感堆栈泄露)；
// 4. 纯函数 compileRedirectMap / resolveRedirect301 编译命中 301 Location（含多跳拍平与查询串保留）及 36 位 UUID 全量脱敏；
// 5. 服务端 GET /api/merchant/sites/[siteId]/redirects 读取与新增、编辑、原生 <dialog> showModal() 确认删除的 PUT 持久化闭环及权威保存回执；
// 6. 自跳与三跳成环规则在前端预检和服务端 422 (redirect_loop_detected) 拒绝时双向硬阻断且绝不污染原生效列表；
// 7. 保存失败（500 / 网络超时）时 100% 保留用户正在新增或编辑的源路径与目标路径输入并支持一键重试成功；
// 8. GET 404 / 501 / 503 诚实降级与重试恢复（绝不伪造假规则）；
// 9. 结构化数据（JSON-LD）规则表语义化 <table>（含 <caption> 与 <th scope="col">）、明确标注只读系统规则、0 可编辑输入控件、含“价格不公开时自动省略 offers 字段”；
// 10. 403 只读角色门禁隐藏增删改写按钮、page.tsx 会话与未开通演示守卫、1440 桌面表格 + 390 移动卡片零横向溢出及英文全链路渲染。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppShell } from '@/components/app-shell'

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
const PERSIST_DIR = resolve(HERE, '../src/app/seo/redirect-persist')

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const CJK_RE = /[\u4e00-\u9fff]/
const FORBIDDEN_INTERNAL_CODE_RE =
  /\b(?:UI-SEO-\d+|UI-DK-\d+|F11|R-0[1-9]|S0[1-9]|C9-0[1-9]|A3-\d+|B2-\d+|L09|L12|O11|I1)\b|·\s*R3\b|[（(]R3[）)]|R3\s*接入|不展示写死假数|本地预览模拟|就绪（模拟）|本地接管演练|本地草稿演练|绝不展示虚构成功率/

const RAW_TENANT_UUID = '11111111-2222-4333-8444-555555555555'
const RAW_USER_UUID = '22222222-3333-4444-8555-666666666666'
const RAW_SITE_UUID = '33333333-4444-4555-8666-777777777777'
const RAW_RULE_UUID_1 = '44444444-5555-4666-8777-888888888888'
const RAW_RULE_UUID_2 = '55555555-6666-4777-8888-999999999999'
const RAW_RULE_UUID_3 = '66666666-7777-4888-8999-aaaaaaaaaaaa'

type RedirectPersistValidationErrorCode =
  | 'EMPTY_SOURCE'
  | 'EMPTY_TARGET'
  | 'INVALID_SOURCE_PATH'
  | 'INVALID_TARGET_PATH'
  | 'ILLEGAL_PROTOCOL'
  | 'OPEN_REDIRECT'
  | 'SELF_REDIRECT'
  | 'DUPLICATE_SOURCE'
  | 'CYCLE_DETECTED'

interface RedirectPersistContext {
  readonly workspaceRef: string
  readonly accountRef: string
  readonly siteRef: string
  readonly apiSiteSegment: string
}

interface PersistedRedirectRule {
  readonly apiId: string
  readonly safeKey: string
  readonly shortRef: string
  readonly from: string
  readonly to: string
  readonly statusCode: 301
  readonly updatedAt: string | null
}

interface AnalyzedPersistedRedirectRule extends PersistedRedirectRule {
  readonly finalTarget: string
  readonly hops: number
  readonly chain: readonly string[]
  readonly isMultiHop: boolean
  readonly loopDetected: boolean
}

interface CompiledRedirectEntry {
  readonly from: string
  readonly directTo: string
  readonly location: string
  readonly status: 301
  readonly hops: number
}

type CompiledRedirectMap = ReadonlyMap<string, CompiledRedirectEntry>

type Redirect301Resolution =
  | {
      readonly matched: true
      readonly status: 301
      readonly location: string
      readonly sourcePath: string
      readonly hops: number
    }
  | {
      readonly matched: false
      readonly status: null
      readonly location: null
      readonly sourcePath: string
      readonly hops: 0
    }

interface StructuredDataRuleItem {
  readonly id: string
  readonly schemaType: string
  readonly offersOmittedOnPrivatePrice: boolean
}

interface RedirectPersistModelModule {
  readonly DEFAULT_SITE_API_SEGMENT: string
  readonly MAX_REDIRECT_HOPS: number
  readonly STRUCTURED_DATA_RULES: readonly StructuredDataRuleItem[]
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuid: (value: string, fallbackPrefix?: string) => string
  readonly toShortReferenceCode: (rawId: string | undefined, prefix: string, seqFallback?: number) => string
  readonly buildDefaultRedirectPersistContext: (input?: { rawTenantId?: string; rawUserId?: string; rawSiteId?: string }) => RedirectPersistContext
  readonly buildMerchantSiteRedirectsUrl: (siteId?: string) => string
  readonly normalizeSourcePath: (
    raw: string,
  ) => { ok: true; path: string } | { ok: false; errorCode: 'EMPTY_SOURCE' | 'ILLEGAL_PROTOCOL' | 'OPEN_REDIRECT' | 'INVALID_SOURCE_PATH' }
  readonly normalizeTargetPath: (
    raw: string,
    options?: { allowedHosts?: readonly string[] },
  ) =>
    | { ok: true; target: string; internalPath: string | null }
    | { ok: false; errorCode: 'EMPTY_TARGET' | 'ILLEGAL_PROTOCOL' | 'OPEN_REDIRECT' | 'INVALID_TARGET_PATH' }
  readonly validateRedirectPersistCandidate: (
    input: { from: string; to: string; editingSafeKey?: string | null },
    existingRules: readonly PersistedRedirectRule[],
    options?: { allowedHosts?: readonly string[] },
  ) =>
    | { ok: true; from: string; to: string; statusCode: 301 }
    | { ok: false; field: 'from' | 'to'; errorCode: RedirectPersistValidationErrorCode; cyclePath?: readonly string[] }
  readonly analyzePersistedRedirectGraph: (
    rules: readonly PersistedRedirectRule[],
    options?: { allowedHosts?: readonly string[] },
  ) => {
    readonly rules: readonly AnalyzedPersistedRedirectRule[]
    readonly totalCount: number
    readonly multiHopCount: number
  }
  readonly compileRedirectMap: (
    rules: readonly { readonly from: string; readonly to: string; readonly statusCode?: number }[],
    options?: { allowedHosts?: readonly string[] },
  ) => CompiledRedirectMap
  readonly resolveRedirect301: (redirectMap: CompiledRedirectMap, requestPathOrUrl: string) => Redirect301Resolution
  readonly parsePersistedRedirectsPayload: (
    payload: unknown,
  ) => { ok: true; rules: PersistedRedirectRule[]; updatedAt: string | null; allowedHosts: string[] } | { ok: false }
  readonly parseServerLoopRejection: (
    status: number,
    payload: unknown,
  ) => { isLoopError: true; cyclePath: readonly string[] | null; serverCode: string } | { isLoopError: false }
  readonly buildPutRedirectsPayload: (rules: readonly Pick<PersistedRedirectRule, 'apiId' | 'from' | 'to'>[]) => {
    rules: { id?: string; from: string; to: string; statusCode: 301 }[]
  }
}

interface RedirectPersistWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialContext?: RedirectPersistContext
  readonly siteId?: string
}

interface RedirectPersistWorkbenchModule {
  readonly RedirectPersistWorkbench: ComponentType<RedirectPersistWorkbenchProps>
}

interface RedirectPersistPageModule {
  readonly default: (props?: { searchParams?: Promise<{ siteId?: string | string[] }> }) => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function loadPersistModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(PERSIST_DIR, fileName))) as T
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function collectRecursiveShape(value: unknown, prefix = ''): string[] {
  if (typeof value === 'string') return [`${prefix}:string`]
  if (Array.isArray(value)) {
    return [`${prefix}:array[${value.length}]`, ...value.flatMap((item, idx) => collectRecursiveShape(item, `${prefix}[${idx}]`))]
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).sort()
    return [
      `${prefix}:object{${keys.join(',')}}`,
      ...keys.flatMap((k) => collectRecursiveShape((value as Record<string, unknown>)[k], prefix ? `${prefix}.${k}` : k)),
    ]
  }
  return [`${prefix}:${typeof value}`]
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

function setInputValue(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('SEO-REDIRECT-PERSIST · 站点 301 重定向服务端读写持久化、成环双向阻断、失败保稿重试与只读结构化数据规则专页', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: RAW_TENANT_UUID,
      userId: RAW_USER_UUID,
    })
    demoGuardMock.mockReset().mockResolvedValue(false)
    fetchMock.mockReset()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', fetchMock)

    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  async function mountWorkbench(props: RedirectPersistWorkbenchProps): Promise<void> {
    const mod = await loadPersistModule<RedirectPersistWorkbenchModule>('redirect-persist-workbench.tsx')
    await act(async () => {
      root.render(withIntl(props.locale, h(mod.RedirectPersistWorkbench, props)))
    })
    await flushUi()
  }

  it('① 独占目录文件边界与 Tokens v2 视觉规范：零硬编码 hex/rgb/hsl 色值、零原始色板类、零 100vw', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'redirect-persist-model.ts',
      'redirect-delete-dialog.tsx',
      'redirect-persist-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(PERSIST_DIR, file)), `缺少必需文件 ${file}`).toBe(true)
    }

    const errorSrc = readFileSync(join(PERSIST_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const modelSrc = stripComments(readFileSync(join(PERSIST_DIR, 'redirect-persist-model.ts'), 'utf8'))
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const codeFiles = readdirSync(PERSIST_DIR).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
    for (const file of codeFiles) {
      const code = stripComments(readFileSync(join(PERSIST_DIR, file), 'utf8'))
      expect(code, `${file} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(code, `${file} 禁止硬编码 rgb/hsl 函数`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(code, `${file} 禁止任意像素字号类`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(code, `${file} 禁止 100vw 横向溢出`).not.toContain('100vw')
      expect(code, `${file} 禁止原始 Tailwind 色板类`).not.toMatch(
        /\b(?:bg|text|border|ring)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/,
      )
    }
  })

  it('② 双语消息文件 zh-CN / en 键结构 100% 递归对称、英文零中文残留、全目录零内部规格或画框代号泄露', () => {
    const zhRaw = JSON.parse(readFileSync(join(PERSIST_DIR, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enRaw = JSON.parse(readFileSync(join(PERSIST_DIR, 'messages.en.json'), 'utf8')) as unknown

    expect(collectRecursiveShape(zhRaw)).toEqual(collectRecursiveShape(enRaw))

    const zhFlat = flattenStrings(zhRaw)
    const enFlat = flattenStrings(enRaw)
    expect(Object.keys(zhFlat).length).toBeGreaterThan(40)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN 空文案: ${key}`).not.toBe('')
      expect(val, `zh-CN 泄露内部代号: ${key}`).not.toMatch(FORBIDDEN_INTERNAL_CODE_RE)
    }
    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en 空文案: ${key}`).not.toBe('')
      expect(val, `en 残留中文: ${key}`).not.toMatch(CJK_RE)
      expect(val, `en 泄露内部代号: ${key}`).not.toMatch(FORBIDDEN_INTERNAL_CODE_RE)
    }

    for (const file of readdirSync(PERSIST_DIR)) {
      const content = readFileSync(join(PERSIST_DIR, file), 'utf8')
      expect(content, `${file} 禁止出现内部规格或画框代号`).not.toMatch(FORBIDDEN_INTERNAL_CODE_RE)
    }
  })

  it('③ 路由加载与错误恢复边界：loading.tsx (aria-busy) 与 error.tsx (role="alert" + min-h-11 重试 + 零敏感泄露)', async () => {
    const loadingMod = await loadPersistModule<{ default: ComponentType }>('loading.tsx')
    const errorMod = await loadPersistModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')

    for (const locale of ['zh-CN', 'en'] as const) {
      await act(async () => {
        root.render(withIntl(locale, h(loadingMod.default)))
      })
      const loadingEl = mustQuery<HTMLElement>(host, '[data-route-state="loading"]')
      expect(loadingEl.getAttribute('aria-busy')).toBe('true')
      expect(host.querySelector('main')).toBeNull()
      expect(host.innerHTML).toContain('motion-reduce:animate-none')
      if (locale === 'en') expect(host.textContent ?? '').not.toMatch(CJK_RE)

      const reset = vi.fn()
      const internalErr = Object.assign(new Error(`FATAL postgres://db.internal/redirects site=${RAW_SITE_UUID}`), {
        digest: 'ERR_REDIRECT_91',
        stack: 'Error: secret-frame\n    at /srv/internal/redirects.ts:19:4',
      })
      await act(async () => {
        root.render(withIntl(locale, h(errorMod.default, { error: internalErr, reset })))
      })
      mustQuery<HTMLElement>(host, '[data-route-state="error"]')
      mustQuery<HTMLElement>(host, '[role="alert"]')
      expect(host.querySelector('main')).toBeNull()
      expect(host.innerHTML).not.toMatch(UUID_RE)
      expect(host.textContent).not.toContain('postgres://')
      expect(host.textContent).not.toContain('secret-frame')

      const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-route-action="retry"]')
      expect(retryBtn.className).toContain('min-h-11')
      await act(async () => retryBtn.click())
      expect(reset).toHaveBeenCalledTimes(1)

      const homeLink = mustQuery<HTMLAnchorElement>(host, 'a[data-route-action="home"]')
      expect(homeLink.getAttribute('href')).toBe('/seo')
    }
  })

  it('④ 纯函数 compileRedirectMap / resolveRedirect301 编译命中 301 跳转目标与 36 位 UUID 脱敏', async () => {
    const model = await loadPersistModule<RedirectPersistModelModule>('redirect-persist-model.ts')

    expect(model.buildMerchantSiteRedirectsUrl(RAW_SITE_UUID)).toBe(`/api/merchant/sites/${RAW_SITE_UUID}/redirects`)
    expect(model.containsRawUuid(RAW_SITE_UUID)).toBe(true)
    expect(model.redactRawUuid(`site=${RAW_SITE_UUID}`, 'SIT')).not.toMatch(UUID_RE)

    const ctx = model.buildDefaultRedirectPersistContext({
      rawTenantId: RAW_TENANT_UUID,
      rawUserId: RAW_USER_UUID,
      rawSiteId: RAW_SITE_UUID,
    })
    expect(ctx.workspaceRef).not.toMatch(UUID_RE)
    expect(ctx.accountRef).not.toMatch(UUID_RE)
    expect(ctx.siteRef).toBe('SIT-777777')

    const compiled = model.compileRedirectMap([
      { from: '/old-series/pump-v1/', to: '/old-series/pump-v2', statusCode: 301 },
      { from: '/old-series/pump-v2', to: '/products/industrial-pump', statusCode: 301 },
      { from: '/brochure-2025', to: '/downloads/catalog?edition=2026', statusCode: 301 },
      // 成环与自跳脏输入在编译器中安全剔除
      { from: '/self-bad', to: '/self-bad', statusCode: 301 },
      { from: '/loop-1', to: '/loop-2', statusCode: 301 },
      { from: '/loop-2', to: '/loop-1', statusCode: 301 },
    ])

    expect(compiled.size).toBe(3)
    expect(compiled.has('/self-bad')).toBe(false)
    expect(compiled.has('/loop-1')).toBe(false)

    // 多跳规则编译后直接命中 301 最终目标 Location 并保留查询串
    const hitMulti = model.resolveRedirect301(compiled, '/old-series/pump-v1/?utm_source=linkedin')
    expect(hitMulti).toEqual({
      matched: true,
      status: 301,
      location: '/products/industrial-pump?utm_source=linkedin',
      sourcePath: '/old-series/pump-v1',
      hops: 2,
    })

    // 完整买家站 URL 命中已有查询参数的目标路径并合并查询参数
    const hitFullUrl = model.resolveRedirect301(compiled, 'https://buyer.example.com/brochure-2025?from=qr')
    expect(hitFullUrl).toEqual({
      matched: true,
      status: 301,
      location: '/downloads/catalog?edition=2026&from=qr',
      sourcePath: '/brochure-2025',
      hops: 1,
    })

    const miss = model.resolveRedirect301(compiled, '/products/industrial-pump')
    expect(miss.matched).toBe(false)
    expect(miss.status).toBeNull()
    expect(miss.location).toBeNull()
  })

  it('⑤ 服务端 GET 读取 301 规则 + 新增、编辑、原生 <dialog> showModal() 确认删除的 PUT 保存回执全闭环', async () => {
    let serverRules = [{ id: RAW_RULE_UUID_1, from: '/legacy/cnc-lathe', to: '/products/cnc-lathe', statusCode: 301 as const }]
    let serverUpdatedAt = '2026-12-17T09:00:00Z'
    const putBodies: unknown[] = []

    fetchMock.mockImplementation(async (input, init) => {
      const method = methodOf(input, init)
      const path = pathnameOf(input)
      expect(path).toBe(`/api/merchant/sites/${RAW_SITE_UUID}/redirects`)

      if (method === 'GET') {
        return jsonResponse({ rules: serverRules, updatedAt: serverUpdatedAt })
      }
      if (method === 'PUT') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          rules: { id?: string; from: string; to: string; statusCode: 301 }[]
        }
        putBodies.push(body)
        serverUpdatedAt = '2026-12-17T10:30:00Z'
        serverRules = body.rules.map((r, idx) => ({
          id: r.id ?? (idx === 0 ? RAW_RULE_UUID_1 : RAW_RULE_UUID_2),
          from: r.from,
          to: r.to,
          statusCode: 301 as const,
        }))
        return jsonResponse({ rules: serverRules, updatedAt: serverUpdatedAt }, 200)
      }
      return jsonResponse({ error: 'method_not_allowed' }, 405)
    })

    await mountWorkbench({ locale: 'zh-CN', siteId: RAW_SITE_UUID })
    expect(mustQuery<HTMLElement>(host, '[data-redirect-persist-workbench]').getAttribute('data-persistence-mode')).toBe('connected')
    expect(host.querySelectorAll('tr[data-slot="redirect-row"]')).toHaveLength(1)
    expect(host.textContent).toContain('/legacy/cnc-lathe')
    expect(host.innerHTML).not.toMatch(UUID_RE)

    // 1) 新增规则 /legacy/laser -> /products/fiber-laser -> PUT 落库并展示权威回执
    const fromInput = mustQuery<HTMLInputElement>(host, 'input[data-persist-field="from"]')
    const toInput = mustQuery<HTMLInputElement>(host, 'input[data-persist-field="to"]')
    const submitBtn = mustQuery<HTMLButtonElement>(host, 'button[data-persist-action="submit-rule"]')

    await act(async () => {
      setInputValue(fromInput, ' /legacy/laser/ ')
      setInputValue(toInput, ' /products/fiber-laser/ ')
    })
    await act(async () => submitBtn.click())
    await flushUi()

    expect(putBodies).toHaveLength(1)
    expect(host.querySelectorAll('tr[data-slot="redirect-row"]')).toHaveLength(2)
    const createReceipt = mustQuery<HTMLElement>(host, '[data-persist-receipt="saved"][role="status"]')
    expect(createReceipt.textContent).toContain('2')
    expect(createReceipt.textContent).toContain('2026-12-17')
    expect(createReceipt.textContent).toContain('站点发布后旧路径即返回 301 跳转')
    expect(fromInput.value).toBe('')
    expect(toInput.value).toBe('')

    // 2) 编辑刚新增的规则目标为 /products/fiber-laser-pro -> PUT 落库
    const rowsAfterCreate = Array.from(host.querySelectorAll<HTMLElement>('tr[data-slot="redirect-row"]'))
    const laserRow = rowsAfterCreate.find((r) => r.textContent?.includes('/legacy/laser'))
    if (!laserRow) throw new Error('Expected /legacy/laser row')

    await act(async () => {
      mustQuery<HTMLButtonElement>(laserRow, 'button[data-persist-action="edit-rule"]').click()
    })
    await flushUi()
    expect(fromInput.value).toBe('/legacy/laser')
    expect(toInput.value).toBe('/products/fiber-laser')

    await act(async () => {
      setInputValue(toInput, '/products/fiber-laser-pro')
    })
    await act(async () => submitBtn.click())
    await flushUi()

    expect(putBodies).toHaveLength(2)
    expect(host.textContent).toContain('/products/fiber-laser-pro')
    const updateReceipt = mustQuery<HTMLElement>(host, '[data-persist-receipt="saved"][role="status"]')
    expect(updateReceipt.textContent).toContain('站点发布后旧路径即返回 301 跳转')

    // 3) 原生 <dialog> showModal() 二次确认删除（严禁冗余 role="dialog" 或 aria-modal）
    const firstRow = mustQuery<HTMLElement>(host, 'tr[data-slot="redirect-row"]')
    const deleteBtn = mustQuery<HTMLButtonElement>(firstRow, 'button[data-persist-action="delete-rule"]')

    await act(async () => deleteBtn.click())
    await flushUi()

    const dialogEl = mustQuery<HTMLDialogElement>(host, 'dialog#seo-redirect-persist-delete-dialog')
    expect(dialogEl.open).toBe(true)
    expect(dialogEl.hasAttribute('role')).toBe(false)
    expect(dialogEl.hasAttribute('aria-modal')).toBe(false)
    const titleId = dialogEl.getAttribute('aria-labelledby') ?? ''
    expect(titleId).not.toBe('')
    expect(dialogEl.querySelector(`#${CSS.escape(titleId)}`)).not.toBeNull()
    expect(putBodies).toHaveLength(2)

    // 点击取消 -> 不触发 PUT
    await act(async () => {
      mustQuery<HTMLButtonElement>(dialogEl, 'button[data-persist-action="cancel-delete"]').click()
    })
    await flushUi()
    expect(dialogEl.open).toBe(false)
    expect(putBodies).toHaveLength(2)

    // 再次点击删除并确认 -> 调用 PUT 落库剩余 1 条规则并展示保存回执
    await act(async () => deleteBtn.click())
    await flushUi()
    expect(dialogEl.open).toBe(true)
    await act(async () => {
      mustQuery<HTMLButtonElement>(dialogEl, 'button[data-persist-action="confirm-delete"]').click()
    })
    await flushUi()

    expect(dialogEl.open).toBe(false)
    expect(putBodies).toHaveLength(3)
    expect(host.querySelectorAll('tr[data-slot="redirect-row"]')).toHaveLength(1)
    const deleteReceipt = mustQuery<HTMLElement>(host, '[data-persist-receipt="saved"][role="status"]')
    expect(deleteReceipt.textContent).toContain('1')
    expect(deleteReceipt.textContent).toContain('站点发布后旧路径即返回 301 跳转')
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('⑥ 成环规则双重防线：自跳与三跳闭环在前端即时拦截（0 PUT 请求），服务端 422 redirect_loop_detected 精确展示环路且不覆盖原生效列表', async () => {
    fetchMock.mockImplementation(async (input, init) => {
      const method = methodOf(input, init)
      if (method === 'GET') {
        return jsonResponse({
          rules: [
            { id: RAW_RULE_UUID_1, from: '/a', to: '/b', statusCode: 301 },
            { id: RAW_RULE_UUID_2, from: '/b', to: '/c', statusCode: 301 },
          ],
          updatedAt: '2026-12-17T08:00:00Z',
        })
      }
      if (method === 'PUT') {
        return jsonResponse(
          {
            error: 'redirect_loop_detected',
            cycle: ['/x', '/y', '/z', '/x'],
            ruleId: RAW_RULE_UUID_3,
          },
          422,
        )
      }
      return jsonResponse({ error: 'unsupported' }, 405)
    })

    await mountWorkbench({ locale: 'zh-CN', siteId: RAW_SITE_UUID })
    expect(host.querySelectorAll('tr[data-slot="redirect-row"]')).toHaveLength(2)
    fetchMock.mockClear()

    const fromInput = mustQuery<HTMLInputElement>(host, 'input[data-persist-field="from"]')
    const toInput = mustQuery<HTMLInputElement>(host, 'input[data-persist-field="to"]')
    const submitBtn = mustQuery<HTMLButtonElement>(host, 'button[data-persist-action="submit-rule"]')

    // 1) 直接自跳 /self-path/ -> /self-path：前端即时阻断，0 次网络请求
    await act(async () => {
      setInputValue(fromInput, '/self-path/')
      setInputValue(toInput, '/self-path')
    })
    await act(async () => submitBtn.click())
    await flushUi()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(toInput.getAttribute('aria-invalid')).toBe('true')
    const selfErr = mustQuery<HTMLElement>(host, '[data-persist-error="editor"][role="alert"]')
    expect(selfErr.textContent).toMatch(/自跳|同一|自重定向/)
    expect(host.querySelectorAll('tr[data-slot="redirect-row"]')).toHaveLength(2)

    // 2) 三跳闭环 /c -> /a（与现有 /a -> /b、/b -> /c 构成闭环）：前端即时阻断，0 次网络请求
    await act(async () => {
      setInputValue(fromInput, '/c')
      setInputValue(toInput, '/a')
    })
    await act(async () => submitBtn.click())
    await flushUi()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(toInput.getAttribute('aria-invalid')).toBe('true')
    const cycleErr = mustQuery<HTMLElement>(host, '[data-persist-error="editor"][role="alert"]')
    expect(cycleErr.textContent).toContain('/c → /a → /b → /c')
    expect(host.querySelectorAll('tr[data-slot="redirect-row"]')).toHaveLength(2)

    // 3) 本地无冲突的 /x -> /y 提交到服务端，但服务端因并发规则返回 422 redirect_loop_detected：展示服务端环路且绝不污染原 2 条生效规则
    await act(async () => {
      setInputValue(fromInput, '/x')
      setInputValue(toInput, '/y')
    })
    await act(async () => submitBtn.click())
    await flushUi()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const serverCycleErr = mustQuery<HTMLElement>(host, '[data-persist-error="editor"][role="alert"]')
    expect(serverCycleErr.textContent).toContain('/x → /y → /z → /x')
    expect(serverCycleErr.innerHTML).not.toMatch(UUID_RE)
    // 原生效列表保持 2 条不变，且输入框保留草稿
    expect(host.querySelectorAll('tr[data-slot="redirect-row"]')).toHaveLength(2)
    expect(host.querySelector('tr[data-rule-from="/x"]')).toBeNull()
    expect(fromInput.value).toBe('/x')
    expect(toInput.value).toBe('/y')
  })

  it('⑦ 保存失败保稿可重试：PUT 返回 500 或网络超时时 100% 保留新增/编辑输入内容，点击一键重试恢复落库', async () => {
    let serverRules = [{ id: RAW_RULE_UUID_1, from: '/old-gear', to: '/products/gear', statusCode: 301 as const }]
    let putAttempt = 0

    fetchMock.mockImplementation(async (input, init) => {
      const method = methodOf(input, init)
      if (method === 'GET') {
        return jsonResponse({ rules: serverRules, updatedAt: '2026-12-17T08:00:00Z' })
      }
      if (method === 'PUT') {
        putAttempt += 1
        if (putAttempt === 1) {
          return jsonResponse({ error: `storage_write_failed ${RAW_SITE_UUID}` }, 500)
        }
        if (putAttempt === 2) {
          throw new Error('network_timeout')
        }
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          rules: { id?: string; from: string; to: string; statusCode: 301 }[]
        }
        serverRules = body.rules.map((r, idx) => ({
          id: r.id ?? (idx === 0 ? RAW_RULE_UUID_1 : RAW_RULE_UUID_2),
          from: r.from,
          to: r.to,
          statusCode: 301 as const,
        }))
        return jsonResponse({ rules: serverRules, updatedAt: '2026-12-17T11:15:00Z' }, 200)
      }
      return jsonResponse({ error: 'unsupported' }, 405)
    })

    await mountWorkbench({ locale: 'zh-CN', siteId: RAW_SITE_UUID })
    const fromInput = mustQuery<HTMLInputElement>(host, 'input[data-persist-field="from"]')
    const toInput = mustQuery<HTMLInputElement>(host, 'input[data-persist-field="to"]')
    const submitBtn = mustQuery<HTMLButtonElement>(host, 'button[data-persist-action="submit-rule"]')

    const rawDraftFrom = ' /old-servo-drive/ '
    const rawDraftTo = ' /products/servo-drive-v3 '

    await act(async () => {
      setInputValue(fromInput, rawDraftFrom)
      setInputValue(toInput, rawDraftTo)
    })

    // 第 1 次提交 -> 500 失败，必须 100% 保留用户输入且列表仍为 1 条
    await act(async () => submitBtn.click())
    await flushUi()

    const errAlert1 = mustQuery<HTMLElement>(host, '[data-persist-error="editor"][role="alert"]')
    expect(errAlert1.innerHTML).not.toMatch(UUID_RE)
    expect(fromInput.value).toBe(rawDraftFrom)
    expect(toInput.value).toBe(rawDraftTo)
    expect(host.querySelectorAll('tr[data-slot="redirect-row"]')).toHaveLength(1)

    // 第 2 次点击一键重试按钮 -> 网络超时，依旧 100% 保留原始输入
    const retrySaveBtn = mustQuery<HTMLButtonElement>(host, 'button[data-persist-action="retry-save"]')
    expect(retrySaveBtn.className).toContain('min-h-11')
    await act(async () => retrySaveBtn.click())
    await flushUi()

    expect(fromInput.value).toBe(rawDraftFrom)
    expect(toInput.value).toBe(rawDraftTo)
    expect(host.querySelectorAll('tr[data-slot="redirect-row"]')).toHaveLength(1)

    // 第 3 次再次点击一键重试 -> 服务端恢复返回 200，落库成功并清空表单展示回执
    const retrySaveBtnAgain = mustQuery<HTMLButtonElement>(host, 'button[data-persist-action="retry-save"]')
    await act(async () => retrySaveBtnAgain.click())
    await flushUi()

    expect(host.querySelector('[data-persist-error="editor"]')).toBeNull()
    expect(host.querySelectorAll('tr[data-slot="redirect-row"]')).toHaveLength(2)
    expect(host.textContent).toContain('/old-servo-drive')
    expect(host.textContent).toContain('/products/servo-drive-v3')
    expect(fromInput.value).toBe('')
    expect(toInput.value).toBe('')
    expect(mustQuery<HTMLElement>(host, '[data-persist-receipt="saved"][role="status"]').textContent).toContain('站点发布后旧路径即返回 301 跳转')
  })

  it('⑧ GET 404 / 501 / 503 诚实降级与重试恢复：绝不伪造假规则', async () => {
    for (const status of [404, 501] as const) {
      fetchMock.mockReset().mockResolvedValueOnce(jsonResponse({ error: 'not_found' }, status))
      await mountWorkbench({ locale: 'zh-CN', siteId: RAW_SITE_UUID })
      expect(mustQuery<HTMLElement>(host, '[data-redirect-persist-workbench]').getAttribute('data-persistence-mode')).toBe('degraded')
      expect(host.querySelector('[data-persist-banner="degraded"]')).not.toBeNull()
      expect(host.querySelectorAll('tr[data-slot="redirect-row"]')).toHaveLength(0)
      expect(host.querySelector('form[data-persist-form="rule-editor"]')).toBeNull()
    }

    // 503 暂不可用 -> 0 假规则 + role="alert" -> 点击重试恢复 connected
    let loadCalls = 0
    fetchMock.mockReset().mockImplementation(async () => {
      loadCalls += 1
      if (loadCalls === 1) return jsonResponse({ error: 'service_unavailable' }, 503)
      return jsonResponse({
        rules: [{ id: RAW_RULE_UUID_1, from: '/recovered-old', to: '/products/recovered', statusCode: 301 }],
        updatedAt: '2026-12-17T12:00:00Z',
      })
    })

    await mountWorkbench({ locale: 'zh-CN', siteId: RAW_SITE_UUID })
    expect(mustQuery<HTMLElement>(host, '[data-redirect-persist-workbench]').getAttribute('data-persistence-mode')).toBe('error')
    expect(host.querySelector('[data-persist-banner="load-error"][role="alert"]')).not.toBeNull()
    expect(host.querySelectorAll('tr[data-slot="redirect-row"]')).toHaveLength(0)

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-persist-action="retry-load"]').click()
    })
    await flushUi()
    expect(mustQuery<HTMLElement>(host, '[data-redirect-persist-workbench]').getAttribute('data-persistence-mode')).toBe('connected')
    expect(host.textContent).toContain('/recovered-old')
  })

  it('⑨ 结构化数据（JSON-LD）生成规则核对表严格只读：语义化 <table> + <caption> + <th scope="col">、0 可编辑输入控件、含价格不公开省略 offers 说明', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        rules: [{ id: RAW_RULE_UUID_1, from: '/old-about', to: '/about', statusCode: 301 }],
        updatedAt: '2026-12-17T08:00:00Z',
      }),
    )

    await mountWorkbench({ locale: 'zh-CN', siteId: RAW_SITE_UUID })

    const section = mustQuery<HTMLElement>(host, 'section[data-structured-data-section]')
    const badge = mustQuery<HTMLElement>(section, '[data-structured-readonly-badge]')
    expect(badge.textContent).toContain('只读系统规则')

    const table = mustQuery<HTMLTableElement>(section, 'table[data-structured-data-table]')
    const caption = mustQuery<HTMLTableCaptionElement>(table, 'caption')
    expect((caption.textContent ?? '').trim().length).toBeGreaterThan(4)

    const colHeaders = table.querySelectorAll('th[scope="col"]')
    expect(colHeaders.length).toBeGreaterThanOrEqual(4)

    // 严格 0 个可编辑或写操作控件
    const editableControls = section.querySelectorAll('input, textarea, select, button, [contenteditable]')
    expect(editableControls).toHaveLength(0)

    // 明确包含“价格不公开时自动省略 offers 字段”规则说明
    expect(section.textContent).toContain('价格不公开时自动省略 offers 字段')
    expect(section.textContent).toContain('Product')
    expect(section.textContent).toContain('Organization')
  })

  it('⑩ 403 只读角色门禁隐藏全部增删改写按钮，且 page.tsx 完整接入 requireSession 与未开通演示守卫', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: 'forbidden' }, 403))
    await mountWorkbench({ locale: 'zh-CN', siteId: RAW_SITE_UUID })

    const wb = mustQuery<HTMLElement>(host, '[data-redirect-persist-workbench]')
    expect(wb.getAttribute('data-persistence-mode')).toBe('forbidden')
    expect(host.querySelector('[data-persist-banner="forbidden"]')).not.toBeNull()
    expect(host.querySelector('form[data-persist-form="rule-editor"]')).toBeNull()
    expect(host.querySelector('button[data-persist-action="submit-rule"]')).toBeNull()
    expect(host.querySelector('button[data-persist-action="edit-rule"]')).toBeNull()
    expect(host.querySelector('button[data-persist-action="delete-rule"]')).toBeNull()
    // 只读结构化数据规则表依然正常展示供核对
    expect(host.querySelector('section[data-structured-data-section]')).not.toBeNull()

    // page.tsx：未开通本地演示会话 -> LocalDemoNotice（无 role="alert"）
    const pageMod = await loadPersistModule<RedirectPersistPageModule>('page.tsx')
    demoGuardMock.mockResolvedValueOnce(true)
    const demoTree = await pageMod.default({ searchParams: Promise.resolve({ siteId: RAW_SITE_UUID }) })
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    await act(async () => {
      root.render(withIntl('zh-CN', h('main', { 'data-test-main': 'demo' }, demoTree.props.children)))
    })
    await flushUi()
    const demoMain = mustQuery<HTMLElement>(host, 'main[data-test-main="demo"]')
    expect(demoMain.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(demoMain.querySelector('[role="alert"]')).toBeNull()
    expect(demoMain.innerHTML).not.toMatch(UUID_RE)

    // page.tsx：正式企业会话 -> 挂载工作台且零 UUID 泄露
    demoGuardMock.mockResolvedValueOnce(false)
    fetchMock.mockReset().mockResolvedValue(
      jsonResponse({
        rules: [{ id: RAW_RULE_UUID_1, from: '/old-valve', to: '/products/valve', statusCode: 301 }],
        updatedAt: '2026-12-17T08:30:00Z',
      }),
    )
    const liveTree = await pageMod.default({ searchParams: Promise.resolve({ siteId: RAW_SITE_UUID }) })
    await act(async () => {
      root.render(withIntl('zh-CN', h('main', { 'data-test-main': 'live' }, liveTree.props.children)))
    })
    await flushUi()
    const liveMain = mustQuery<HTMLElement>(host, 'main[data-test-main="live"]')
    expect(liveMain.innerHTML).not.toMatch(UUID_RE)
    expect(liveMain.textContent).toContain('SIT-777777')
    expect(liveMain.textContent).toContain('/old-valve')
  })

  it('⑪ 英文（en）全链路零中文残留、1440 桌面表格 + 390 移动卡片并存防溢出、全交互控件 min-h-11（>=44px）', async () => {
    activeLocale = 'en'
    fetchMock.mockResolvedValue(
      jsonResponse({
        rules: [
          {
            id: RAW_RULE_UUID_1,
            from: '/legacy/very-long-industrial-equipment-category-segment-2025',
            to: '/products/very-long-industrial-equipment-category-segment-2026',
            statusCode: 301,
          },
        ],
        updatedAt: '2026-12-17T09:45:00Z',
      }),
    )

    await mountWorkbench({ locale: 'en', siteId: RAW_SITE_UUID })

    expect(host.textContent ?? '').not.toMatch(CJK_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toContain('100vw')

    // 1440 桌面语义化表格与 390 移动卡片同时具备响应式断点容器与防撑爆折行
    const desktopTable = mustQuery<HTMLTableElement>(host, 'table[data-persist-table="redirects"]')
    expect(mustQuery<HTMLTableCaptionElement>(desktopTable, 'caption').textContent?.trim()).not.toBe('')
    expect(desktopTable.querySelectorAll('th[scope="col"]').length).toBeGreaterThanOrEqual(4)

    const mobileCards = mustQuery<HTMLElement>(host, 'ul[data-persist-cards="redirects"]')
    expect(mobileCards.querySelectorAll('li[data-slot="redirect-card"]')).toHaveLength(1)
    expect(host.innerHTML).toContain('overflow-wrap:anywhere')

    // 英文结构化数据规则表同样包含 offers 省略说明且 0 可编辑控件
    const structuredSection = mustQuery<HTMLElement>(host, 'section[data-structured-data-section]')
    expect(structuredSection.textContent?.toLowerCase()).toContain('offers')
    expect(structuredSection.querySelectorAll('input, textarea, select, button, [contenteditable]')).toHaveLength(0)

    // 全部交互按钮与文本输入框均具备 min-h-11（>=44px）触控高度
    const controls = host.querySelectorAll<HTMLElement>('button, input[type="text"], input[type="search"]')
    expect(controls.length).toBeGreaterThan(4)
    for (const el of Array.from(controls)) {
      expect(el.className, `控件缺少 min-h-11: ${el.outerHTML.slice(0, 120)}`).toContain('min-h-11')
    }
  })
})
