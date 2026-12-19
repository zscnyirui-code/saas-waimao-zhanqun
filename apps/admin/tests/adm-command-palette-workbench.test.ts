// @vitest-environment happy-dom
// ADM-COMMAND-PALETTE-WORKBENCH 独立验收测试（J2-03 TDD 先红后锁）：
// 覆盖：
// 1. 独占路径文件齐全、同构模型零 use client、Tokens v2 零硬编码色值/零任意字号/零 100vw、原生 <dialog> 零冗余 ARIA；
// 2. 中英双语 JSON 键集 100% 递归对称、英文零中文残留、零内部规格或画框编号泄露；
// 3. 站内路径安全白名单净化（拦截 //evil、javascript:、外部域名与未登记路径，防开放重定向）；
// 4. 五大分组聚合目录、VIEWER 只读角色自动裁剪写操作命令、36 位 UUID 全量脱敏；
// 5. 点击触发按钮与 Meta+K / Ctrl+K 呼出原生 <dialog>（外部输入框与 IME 组合态不劫持）、Esc 与关闭按钮精确归焦；
// 6. ArrowDown / ArrowUp 首尾循环焦点移动与 Enter 安全跳转闭环；
// 7. 远程 GET /api/merchant/search?q=... 检索、脏数据外部链接剥离与 36 位 UUID 脱敏；
// 8. 远程接口 404 / 501 未接通时诚实提示并平滑降级至本地五大分组快捷目录；
// 9. 最近访问记录（空查询展示、最多保留 5 条去重、一键清空）；
// 10. 0 匹配结果空态与一键重置关键词归焦、500 搜索异常 role="alert" 可重试恢复；
// 11. 双语渲染、1440/390 双视口全量交互控件 min-h-11（>=44px）及 RSC page.tsx / loading.tsx / error.tsx 路由边界。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
const ROUTE_DIR = resolve(HERE, '../src/app/search/command-palette')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const TENANT_UUID = '11111111-2222-4333-8444-555555555511'
const USER_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee22'
const ENTITY_UUID_INQUIRY = '550e8400-e29b-41d4-a716-446655440000'
const ENTITY_UUID_QUOTE = '6ba7b810-9dad-41d1-80b4-00c04fd430c8'

type CommandPaletteLocale = 'zh-CN' | 'en'
type CommandGroupId = 'navigation' | 'inquiries_customers' | 'products_models' | 'quotes_payments' | 'settings_compliance'
type MerchantMemberRole = 'OWNER' | 'ADMIN' | 'EDITOR' | 'SALES' | 'VIEWER'

interface CommandCatalogItem {
  readonly id: string
  readonly group: CommandGroupId
  readonly href: string
  readonly displayPath: string
  readonly title: string
  readonly subtitle: string
  readonly keywords: readonly string[]
  readonly requiresWrite: boolean
  readonly source: 'local' | 'remote'
  readonly maskedRef?: string
}

interface SearchWorkspaceSummary {
  readonly scopeKey: string
  readonly workspaceShortRef: string
  readonly memberShortRef: string
  readonly role: MerchantMemberRole
}

interface ResolvedSearchResponse {
  readonly status: 'ready' | 'fallback_local' | 'error'
  readonly items: readonly CommandCatalogItem[]
}

interface CommandPaletteModelModule {
  readonly COMMAND_GROUPS: readonly CommandGroupId[]
  readonly MERCHANT_ROLES: readonly MerchantMemberRole[]
  readonly MAX_RECENT_VISITS: number
  readonly MERCHANT_SEARCH_API_PATH: string
  readonly ALLOWED_INTERNAL_ROUTE_PREFIXES: readonly string[]
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: string) => string
  readonly parseMerchantRole: (raw: unknown) => MerchantMemberRole
  readonly canExecuteWriteCommands: (role: MerchantMemberRole) => boolean
  readonly buildSearchWorkspaceSummary: (input: {
    rawTenantId: string
    rawUserId: string
    role?: MerchantMemberRole
    locale: CommandPaletteLocale
  }) => SearchWorkspaceSummary
  readonly sanitizeInternalHref: (rawHref: unknown) => string | null
  readonly getLocalCommandCatalog: (locale: CommandPaletteLocale) => CommandCatalogItem[]
  readonly filterCommandsByRole: (items: readonly CommandCatalogItem[], role: MerchantMemberRole) => CommandCatalogItem[]
  readonly filterCommandCatalog: (items: readonly CommandCatalogItem[], query: string, groupFilter?: CommandGroupId | 'all') => CommandCatalogItem[]
  readonly groupCommandItems: (
    items: readonly CommandCatalogItem[],
  ) => ReadonlyArray<{ readonly group: CommandGroupId; readonly items: readonly CommandCatalogItem[] }>
  readonly recordRecentVisit: (current: readonly CommandCatalogItem[], visited: CommandCatalogItem, maxItems?: number) => CommandCatalogItem[]
  readonly buildMerchantSearchUrl: (query: string) => string
  readonly resolveRemoteSearchHttp: (
    httpStatus: number,
    payload: unknown,
    options: { locale: CommandPaletteLocale; query: string; role: MerchantMemberRole },
  ) => ResolvedSearchResponse
}

interface CommandPaletteWorkbenchProps {
  readonly locale: CommandPaletteLocale
  readonly workspaceSummary: SearchWorkspaceSummary
  readonly initialRole?: MerchantMemberRole
  readonly initialRecentItems?: readonly CommandCatalogItem[]
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly onNavigate?: (href: string) => void
}

interface CommandPaletteWorkbenchModule {
  readonly CommandPaletteWorkbench: ComponentType<CommandPaletteWorkbenchProps>
}

interface CommandPalettePageModule {
  readonly dynamic: string
  readonly generateMetadata: () => Promise<{ title?: string }>
  readonly default: () => Promise<ReactElement>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function importRouteModule<T>(relFile: string): Promise<T> {
  const abs = resolve(ROUTE_DIR, relFile)
  return (await import(/* @vite-ignore */ abs)) as T
}

function collectFiles(dir: string): string[] {
  const results: string[] = []
  if (!existsSync(dir)) return results
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) results.push(...collectFiles(abs))
    else if (entry.isFile()) results.push(abs)
  }
  return results
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (Array.isArray(v)) {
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

function setNativeInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!setter) throw new Error('Missing HTMLInputElement value setter')
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const DEFAULT_SUMMARY: SearchWorkspaceSummary = {
  scopeKey: 'WS-11115511-MBR-AAAAEE22-ZH',
  workspaceShortRef: 'WS-11115511',
  memberShortRef: 'MBR-AAAAEE22',
  role: 'OWNER',
}

describe('ADM-COMMAND-PALETTE-WORKBENCH · 商户后台全局快捷搜索命令面板、键盘焦点闭环与跨模块直达专页', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: TENANT_UUID,
      userId: USER_UUID,
    })
    isUnprovisionedLocalDemoSessionMock.mockReset().mockResolvedValue(false)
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
    await act(async () =>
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
      ),
    )
  }

  it('1. 独占路径文件齐全、同构模型零 use client、Tokens v2 零硬编码色值/零任意字号/零 100vw 且原生 <dialog> 零冗余 ARIA', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'command-palette-model.ts',
      'command-palette-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const rel of requiredFiles) {
      expect(existsSync(resolve(ROUTE_DIR, rel)), `缺少文件 ${rel}`).toBe(true)
    }

    const modelSrc = readFileSync(resolve(ROUTE_DIR, 'command-palette-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)
    expect(modelSrc).not.toMatch(/from\s+['"]node:/)

    const errorSrc = readFileSync(resolve(ROUTE_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const codeFiles = collectFiles(ROUTE_DIR).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
    expect(codeFiles.length).toBeGreaterThanOrEqual(5)

    for (const abs of codeFiles) {
      const content = readFileSync(abs, 'utf8')
      expect(content, `${abs} 禁止硬编码十六进制色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${abs} 禁止硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(content, `${abs} 禁止任意像素或 rem 字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(content, `${abs} 禁止 100vw / w-screen 引发横向溢出`).not.toMatch(/\b100vw\b|\bw-screen\b/)
    }

    const workbenchSrc = readFileSync(resolve(ROUTE_DIR, 'command-palette-workbench.tsx'), 'utf8')
    expect(workbenchSrc).toContain('<dialog')
    expect(workbenchSrc).toContain('showModal(')
    expect(workbenchSrc).toContain('aria-labelledby')
    expect(workbenchSrc).not.toMatch(/role\s*=\s*['"]dialog['"]/)
    expect(workbenchSrc).not.toMatch(/aria-modal\s*=/)
  })

  it('2. 中英双语 JSON 键集 100% 递归对称、英文零中文残留、全模块零内部规格或画框代号泄露', () => {
    const zhFlat = flattenStrings(JSON.parse(readFileSync(resolve(ROUTE_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(resolve(ROUTE_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThanOrEqual(45)

    const forbiddenSpecRe =
      /\b(?:UI-OV-02|UI-DK-00|UI-DX-04|OG01|OG02|OS01|D0[1-9]|D[1-9]\d|L09|L12|O11|R3|I1|I3|A3-15|A3-06|A3-04|B2-07|B2-05|B2-06|C9-04|C9-05)\b|不展示写死假数|本地预览模拟|就绪（模拟）|本地接管演练|本地草稿演练|原型演示|\bprototype\b/i

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en#${key} 不得为空`).not.toBe('')
      expect(val, `en#${key} 英文文案不得残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(val, `en#${key} 不得泄露内部编号或调试字样`).not.toMatch(forbiddenSpecRe)
    }
    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN#${key} 不得为空`).not.toBe('')
      expect(val, `zh-CN#${key} 不得泄露内部编号或调试字样`).not.toMatch(forbiddenSpecRe)
    }

    for (const abs of collectFiles(ROUTE_DIR)) {
      const content = readFileSync(abs, 'utf8')
      expect(content, `${abs} 源码与注释均不得残留禁用内部代号`).not.toMatch(forbiddenSpecRe)
    }
  })

  it('3. 站内路径安全白名单净化 sanitizeInternalHref：放行合法后台路由，严格拦截 //evil、javascript: 与未知外部注入', async () => {
    const model = await importRouteModule<CommandPaletteModelModule>('command-palette-model.ts')

    expect(model.sanitizeInternalHref('/')).toBe('/')
    expect(model.sanitizeInternalHref('/inquiries')).toBe('/inquiries')
    expect(model.sanitizeInternalHref('/quotes/editor')).toBe('/quotes/editor')
    expect(model.sanitizeInternalHref('/products/new-sku')).toBe('/products/new-sku')
    expect(model.sanitizeInternalHref('/settings/privacy-dsar')).toBe('/settings/privacy-dsar')
    expect(model.sanitizeInternalHref('/legal-hold')).toBe('/legal-hold')
    expect(model.sanitizeInternalHref('/search/command-palette')).toBe('/search/command-palette')

    for (const malicious of [
      '',
      '   ',
      '//evil.example/phish',
      '///evil.example',
      '/\\evil.example',
      'https://evil.example/inquiries',
      'http://localhost:3000/inquiries',
      'javascript:alert(1)',
      'JAVASCRIPT:alert(document.cookie)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      '/inquiries/../../etc/passwd',
      '/unregistered-phishing-target',
      null,
      undefined,
      42,
    ]) {
      expect(model.sanitizeInternalHref(malicious), `应拦截非法目标: ${String(malicious)}`).toBeNull()
    }
  })

  it('4. 五大业务分组目录完整性、VIEWER 只读角色权限裁剪与 36 位 UUID 全量脱敏纯函数验证', async () => {
    const model = await importRouteModule<CommandPaletteModelModule>('command-palette-model.ts')

    expect(model.COMMAND_GROUPS).toEqual(['navigation', 'inquiries_customers', 'products_models', 'quotes_payments', 'settings_compliance'])
    expect(model.MAX_RECENT_VISITS).toBe(5)
    expect(model.MERCHANT_SEARCH_API_PATH).toBe('/api/merchant/search')

    for (const locale of ['zh-CN', 'en'] as const) {
      const catalog = model.getLocalCommandCatalog(locale)
      expect(catalog.length).toBeGreaterThanOrEqual(18)
      const grouped = model.groupCommandItems(catalog)
      expect(grouped.map((g) => g.group)).toEqual([...model.COMMAND_GROUPS])
      expect(catalog.some((item) => item.id === 'publish-site' && item.requiresWrite)).toBe(true)
      expect(catalog.some((item) => item.id === 'create-quote' && item.requiresWrite)).toBe(true)

      const viewerFiltered = model.filterCommandsByRole(catalog, 'VIEWER')
      expect(viewerFiltered.some((item) => item.requiresWrite)).toBe(false)
      expect(viewerFiltered.some((item) => item.id === 'publish-site')).toBe(false)
      expect(viewerFiltered.some((item) => item.id === 'create-quote')).toBe(false)
      expect(model.groupCommandItems(viewerFiltered).map((g) => g.group)).toEqual([...model.COMMAND_GROUPS])
    }

    expect(model.canExecuteWriteCommands('OWNER')).toBe(true)
    expect(model.canExecuteWriteCommands('SALES')).toBe(true)
    expect(model.canExecuteWriteCommands('VIEWER')).toBe(false)
    expect(model.parseMerchantRole('READ_ONLY')).toBe('VIEWER')
    expect(model.parseMerchantRole('unknown-role')).toBe('VIEWER')

    expect(model.containsRawUuid(ENTITY_UUID_INQUIRY)).toBe(true)
    const redacted = model.redactRawUuids(`tenant=${TENANT_UUID} user=${USER_UUID} inquiry=${ENTITY_UUID_INQUIRY}`)
    expect(redacted).not.toMatch(RAW_UUID_RE)

    const summary = model.buildSearchWorkspaceSummary({
      rawTenantId: TENANT_UUID,
      rawUserId: USER_UUID,
      role: 'OWNER',
      locale: 'zh-CN',
    })
    expect(summary.workspaceShortRef).not.toMatch(RAW_UUID_RE)
    expect(summary.memberShortRef).not.toMatch(RAW_UUID_RE)
    expect(summary.scopeKey).not.toMatch(RAW_UUID_RE)
  })

  it('5. 点击触发按钮与 Meta+K / Ctrl+K 打开原生 <dialog>（外部输入框与 IME 不劫持）、Esc 关闭并将焦点精确归还触发按钮', async () => {
    const { CommandPaletteWorkbench } = await importRouteModule<CommandPaletteWorkbenchModule>('command-palette-workbench.tsx')
    vi.stubGlobal('fetch', vi.fn())

    await mountWithIntl(
      'zh-CN',
      h(
        'div',
        null,
        h('input', { id: 'page-other-field', type: 'text', 'aria-label': '其他表单输入框', className: 'min-h-11' }),
        h(CommandPaletteWorkbench, {
          locale: 'zh-CN',
          workspaceSummary: DEFAULT_SUMMARY,
        }),
      ),
    )

    const trigger = host.querySelector<HTMLButtonElement>('[data-testid="command-palette-trigger"]')
    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-testid="workbench-command-dialog"]')
    const otherField = host.querySelector<HTMLInputElement>('#page-other-field')
    expect(trigger).not.toBeNull()
    expect(dialog).not.toBeNull()
    expect(otherField).not.toBeNull()
    if (!trigger || !dialog || !otherField) return

    expect(dialog.getAttribute('role')).toBeNull()
    expect(dialog.getAttribute('aria-modal')).toBeNull()
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy()
    expect(dialog.open).toBe(false)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.className).toContain('min-h-11')

    // 外部输入框聚焦时，Meta+K 与 Ctrl+K 均不劫持
    otherField.focus()
    await act(async () => {
      otherField.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }))
      otherField.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))
    })
    expect(dialog.open).toBe(false)

    // IME 输入法组合态不触发
    trigger.focus()
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, isComposing: true, bubbles: true, cancelable: true }))
    })
    expect(dialog.open).toBe(false)

    // Meta+K 呼出原生 <dialog> 并自动聚焦搜索框
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }))
    })
    expect(dialog.open).toBe(true)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    const searchInput = dialog.querySelector<HTMLInputElement>('[data-testid="command-search-input"]')
    expect(searchInput).not.toBeNull()
    expect(document.activeElement).toBe(searchInput)

    // 按 Esc 关闭面板并将焦点精确归还触发按钮
    await act(async () => {
      searchInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(dialog.open).toBe(false)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger)

    // Ctrl+K 呼出 + 顶部关闭按钮归焦
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))
    })
    expect(dialog.open).toBe(true)
    const closeBtn = dialog.querySelector<HTMLButtonElement>('button[data-command-action="close-dialog"]')
    expect(closeBtn?.className).toContain('min-h-11')
    await act(async () => closeBtn?.click())
    expect(dialog.open).toBe(false)
    expect(document.activeElement).toBe(trigger)
  })

  it('6. ArrowDown / ArrowUp 首尾循环移动高亮候选与 Enter 跳转目标路由闭环', async () => {
    const { CommandPaletteWorkbench } = await importRouteModule<CommandPaletteWorkbenchModule>('command-palette-workbench.tsx')
    const onNavigate = vi.fn()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(404, { code: 'NOT_FOUND' })))

    await mountWithIntl(
      'zh-CN',
      h(CommandPaletteWorkbench, {
        locale: 'zh-CN',
        workspaceSummary: DEFAULT_SUMMARY,
        onNavigate,
      }),
    )

    const trigger = host.querySelector<HTMLButtonElement>('[data-testid="command-palette-trigger"]')
    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-testid="workbench-command-dialog"]')
    await act(async () => trigger?.click())
    expect(dialog?.open).toBe(true)

    const searchInput = dialog?.querySelector<HTMLInputElement>('[data-testid="command-search-input"]')
    expect(searchInput).not.toBeNull()
    if (!dialog || !searchInput) return

    await act(async () => {
      setNativeInputValue(searchInput, 'quotes')
    })

    const options = dialog.querySelectorAll<HTMLButtonElement>('[role="option"]')
    expect(options.length).toBeGreaterThanOrEqual(2)
    expect(options[0]?.getAttribute('aria-selected')).toBe('true')
    expect(searchInput.getAttribute('aria-activedescendant')).toBe(options[0]?.id)

    // 首项按 ArrowUp 循环跳至末项
    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }))
    })
    const lastIdx = options.length - 1
    expect(options[lastIdx]?.getAttribute('aria-selected')).toBe('true')
    expect(searchInput.getAttribute('aria-activedescendant')).toBe(options[lastIdx]?.id)

    // 末项按 ArrowDown 循环回到首项，再按一次到第二项
    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    expect(options[0]?.getAttribute('aria-selected')).toBe('true')

    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    expect(options[1]?.getAttribute('aria-selected')).toBe('true')
    const expectedHref = options[1]?.getAttribute('data-command-href')
    expect(expectedHref).toMatch(/^\//)

    // Enter 执行安全导航并关闭面板
    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(onNavigate).toHaveBeenCalledTimes(1)
    expect(onNavigate).toHaveBeenCalledWith(expectedHref)
    expect(dialog.open).toBe(false)
  })

  it('7. 对接远程 GET /api/merchant/search?q=...：剔除 //evil 与 javascript: 脏链接并对结果中 36 位 UUID 全量脱敏', async () => {
    const { CommandPaletteWorkbench } = await importRouteModule<CommandPaletteWorkbenchModule>('command-palette-workbench.tsx')
    const onNavigate = vi.fn()
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        items: [
          {
            id: ENTITY_UUID_INQUIRY,
            group: 'inquiries_customers',
            title: `德国阀门询盘 ${ENTITY_UUID_INQUIRY}`,
            subtitle: `租户 ${TENANT_UUID} · 买家询价`,
            href: `/inquiries/${ENTITY_UUID_INQUIRY}`,
            requiresWrite: false,
          },
          {
            id: ENTITY_UUID_QUOTE,
            group: 'quotes_payments',
            title: `不锈钢法兰报价单 ${ENTITY_UUID_QUOTE}`,
            subtitle: 'FOB Ningbo USD 18,500',
            href: '/quotes',
            requiresWrite: false,
          },
          {
            id: 'poison-protocol-relative',
            group: 'navigation',
            title: '伪造外部登录页',
            subtitle: '恶意开放重定向',
            href: '//evil.example/steal-token',
            requiresWrite: false,
          },
          {
            id: 'poison-js',
            group: 'navigation',
            title: '脚本注入项',
            subtitle: '恶意脚本',
            href: 'javascript:alert(1)',
            requiresWrite: false,
          },
        ],
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(CommandPaletteWorkbench, {
        locale: 'zh-CN',
        workspaceSummary: DEFAULT_SUMMARY,
        onNavigate,
      }),
    )

    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="command-palette-trigger"]')?.click())
    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-testid="workbench-command-dialog"]')
    const searchInput = dialog?.querySelector<HTMLInputElement>('[data-testid="command-search-input"]')
    if (!dialog || !searchInput) return

    await act(async () => {
      setNativeInputValue(searchInput, '法兰阀门')
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`/api/merchant/search?q=${encodeURIComponent('法兰阀门')}`)

    const options = Array.from(dialog.querySelectorAll<HTMLButtonElement>('[role="option"]'))
    expect(options.length).toBe(2)
    expect(dialog.textContent).toContain('德国阀门询盘')
    expect(dialog.textContent).toContain('不锈钢法兰报价单')
    expect(dialog.textContent).not.toContain('伪造外部登录页')
    expect(dialog.textContent).not.toContain('脚本注入项')

    // 全 DOM 与属性绝不残留任何 36 位原始 UUID
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(onNavigate).toHaveBeenCalledTimes(1)
    const targetHref = String(onNavigate.mock.calls[0]?.[0])
    expect(targetHref.startsWith('/')).toBe(true)
    expect(targetHref.startsWith('//')).toBe(false)
    expect(targetHref).not.toMatch(RAW_UUID_RE)
  })

  it.each([404, 501] as const)(
    '8. 远程搜索接口返回 %i 未接通时：诚实展示本地降级说明（role="status" 非红字报错）并保持五大分组本地检索可用',
    async (httpStatus) => {
      const { CommandPaletteWorkbench } = await importRouteModule<CommandPaletteWorkbenchModule>('command-palette-workbench.tsx')
      const onNavigate = vi.fn()
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(httpStatus, { code: 'UNCONNECTED' })))

      await mountWithIntl(
        'zh-CN',
        h(CommandPaletteWorkbench, {
          locale: 'zh-CN',
          workspaceSummary: DEFAULT_SUMMARY,
          onNavigate,
        }),
      )

      await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="command-palette-trigger"]')?.click())
      const dialog = host.querySelector<HTMLDialogElement>('dialog[data-testid="workbench-command-dialog"]')
      const searchInput = dialog?.querySelector<HTMLInputElement>('[data-testid="command-search-input"]')
      if (!dialog || !searchInput) return

      await act(async () => {
        setNativeInputValue(searchInput, 'wallet')
      })

      const fallbackNotice = dialog.querySelector<HTMLElement>('[data-testid="search-local-fallback-notice"]')
      expect(fallbackNotice).not.toBeNull()
      expect(fallbackNotice?.getAttribute('role')).toBe('status')
      expect(dialog.querySelector('[role="alert"]')).toBeNull()

      const options = dialog.querySelectorAll<HTMLButtonElement>('[role="option"]')
      expect(options.length).toBeGreaterThanOrEqual(1)

      await act(async () => {
        searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      })
      expect(onNavigate).toHaveBeenCalledWith('/wallet')
    },
  )

  it('9. VIEWER 只读角色自动隐藏“发布站点”、“创建报价”等写操作命令（覆盖专页目录、命令面板与远程返回项）', async () => {
    const { CommandPaletteWorkbench } = await importRouteModule<CommandPaletteWorkbenchModule>('command-palette-workbench.tsx')
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse(200, {
          items: [
            {
              id: 'remote-publish-cmd',
              group: 'navigation',
              title: '立即发布站点生产版本',
              subtitle: '高敏写操作',
              href: '/site/releases',
              requiresWrite: true,
            },
            {
              id: 'remote-view-quotes',
              group: 'quotes_payments',
              title: '查阅历史报价归档',
              subtitle: '只读查阅',
              href: '/quotes',
              requiresWrite: false,
            },
          ],
        }),
      ),
    )

    await mountWithIntl(
      'zh-CN',
      h(CommandPaletteWorkbench, {
        locale: 'zh-CN',
        workspaceSummary: DEFAULT_SUMMARY,
        initialRole: 'OWNER',
      }),
    )

    // OWNER 角色可见写操作入口
    expect(host.querySelector('[data-directory-item="publish-site"]')).not.toBeNull()
    expect(host.querySelector('[data-directory-item="create-quote"]')).not.toBeNull()

    // 切换为 VIEWER 只读角色
    const viewerBtn = host.querySelector<HTMLButtonElement>('button[data-role-option="VIEWER"]')
    expect(viewerBtn?.className).toContain('min-h-11')
    await act(async () => viewerBtn?.click())

    expect(host.querySelector('[data-testid="viewer-readonly-notice"]')).not.toBeNull()
    expect(host.querySelector('[data-directory-item="publish-site"]')).toBeNull()
    expect(host.querySelector('[data-directory-item="create-quote"]')).toBeNull()
    expect(host.querySelector('[data-directory-item="create-product"]')).toBeNull()

    // 打开命令面板：空查询与远程查询均自动过滤写操作命令
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="command-palette-trigger"]')?.click())
    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-testid="workbench-command-dialog"]')
    const searchInput = dialog?.querySelector<HTMLInputElement>('[data-testid="command-search-input"]')
    if (!dialog || !searchInput) return

    expect(dialog.querySelector('[data-command-option="publish-site"]')).toBeNull()
    expect(dialog.querySelector('[data-command-option="create-quote"]')).toBeNull()

    await act(async () => {
      setNativeInputValue(searchInput, '报价')
    })
    expect(dialog.querySelector('[data-command-option="remote-publish-cmd"]')).toBeNull()
    expect(dialog.querySelector('[data-command-option="remote-view-quotes"]')).not.toBeNull()
  })

  it('10. 最近访问记忆：空查询展示最近访问与推荐入口、最多保留 5 条去重且支持一键清空', async () => {
    const { CommandPaletteWorkbench } = await importRouteModule<CommandPaletteWorkbenchModule>('command-palette-workbench.tsx')
    const onNavigate = vi.fn()
    vi.stubGlobal('fetch', vi.fn())

    await mountWithIntl(
      'zh-CN',
      h(CommandPaletteWorkbench, {
        locale: 'zh-CN',
        workspaceSummary: DEFAULT_SUMMARY,
        onNavigate,
      }),
    )

    // 依次从专页快捷目录点击 6 个不同入口，外加重复点击 1 次
    const targetIds = ['nav-home', 'inq-list', 'prod-catalog', 'quote-list', 'set-general', 'nav-analytics', 'inq-list']
    for (const itemId of targetIds) {
      const btn = host.querySelector<HTMLButtonElement>(`[data-directory-item="${itemId}"]`)
      expect(btn, `应存在目录项 ${itemId}`).not.toBeNull()
      await act(async () => btn?.click())
    }

    const pageRecentItems = host.querySelectorAll('[data-testid="workbench-recent-section"] [data-recent-item]')
    expect(pageRecentItems.length).toBe(5)
    expect(pageRecentItems[0]?.getAttribute('data-recent-item')).toBe('inq-list')
    expect(pageRecentItems[1]?.getAttribute('data-recent-item')).toBe('nav-analytics')

    // 打开命令面板：空查询同时展示最近访问（5 条）与五大分组推荐入口
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="command-palette-trigger"]')?.click())
    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-testid="workbench-command-dialog"]')
    expect(dialog?.querySelectorAll('[data-testid="dialog-recent-section"] [data-recent-item]').length).toBe(5)
    expect(dialog?.querySelectorAll('[data-dialog-group]').length).toBe(5)

    // 一键清空最近访问
    const clearBtn = dialog?.querySelector<HTMLButtonElement>('button[data-command-action="clear-recent"]')
    expect(clearBtn?.className).toContain('min-h-11')
    await act(async () => clearBtn?.click())

    expect(dialog?.querySelector('[data-testid="dialog-recent-section"]')).toBeNull()
    expect(host.querySelectorAll('[data-testid="workbench-recent-section"] [data-recent-item]').length).toBe(0)
  })

  it('11. 0 匹配结果展示清晰空态与一键重置关键词归焦；500 搜索异常展示 role="alert" 且绝不泄露凭据并支持重试恢复', async () => {
    const { CommandPaletteWorkbench } = await importRouteModule<CommandPaletteWorkbenchModule>('command-palette-workbench.tsx')
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, { items: [] }))
      .mockResolvedValueOnce(
        jsonResponse(500, {
          message: `FATAL postgres://merchant:supersecret@db.internal:5432/search tenant=${TENANT_UUID}`,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          items: [
            {
              id: 'recovered-invoice-hit',
              group: 'quotes_payments',
              title: '年度账单与发票流水',
              subtitle: '钱包与发票中心',
              href: '/wallet',
              requiresWrite: false,
            },
          ],
        }),
      )
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(CommandPaletteWorkbench, {
        locale: 'zh-CN',
        workspaceSummary: DEFAULT_SUMMARY,
      }),
    )

    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="command-palette-trigger"]')?.click())
    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-testid="workbench-command-dialog"]')
    const searchInput = dialog?.querySelector<HTMLInputElement>('[data-testid="command-search-input"]')
    if (!dialog || !searchInput) return

    // 1) 0 匹配结果空态 + 一键重置关键词
    await act(async () => {
      setNativeInputValue(searchInput, 'zzzz-unmatched-keyword-999')
    })
    expect(dialog.querySelectorAll('[role="option"]').length).toBe(0)
    const emptyState = dialog.querySelector<HTMLElement>('[data-testid="search-empty-state"]')
    expect(emptyState).not.toBeNull()
    expect(emptyState?.getAttribute('role')).toBe('status')

    const resetBtn = dialog.querySelector<HTMLButtonElement>('button[data-command-action="reset-query"]')
    expect(resetBtn?.className).toContain('min-h-11')
    await act(async () => resetBtn?.click())
    expect(searchInput.value).toBe('')
    expect(document.activeElement).toBe(searchInput)
    expect(dialog.querySelectorAll('[role="option"]').length).toBeGreaterThanOrEqual(10)

    // 2) 500 搜索异常 role="alert"（零凭据/UUID 泄露）+ 点击重试恢复
    await act(async () => {
      setNativeInputValue(searchInput, '发票流水')
    })
    const alertBox = dialog.querySelector<HTMLElement>('[data-testid="search-error-alert"]')
    expect(alertBox).not.toBeNull()
    expect(alertBox?.getAttribute('role')).toBe('alert')
    expect(dialog.textContent ?? '').not.toContain('postgres://')
    expect(dialog.textContent ?? '').not.toContain('supersecret')
    expect(dialog.textContent ?? '').not.toMatch(RAW_UUID_RE)

    const retryBtn = dialog.querySelector<HTMLButtonElement>('button[data-command-action="retry-search"]')
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())

    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(dialog.querySelector('[data-testid="search-error-alert"]')).toBeNull()
    expect(dialog.textContent).toContain('年度账单与发票流水')
  })

  it('12. 英文模式零中文残留、1440/390 双视口交互控件全量 min-h-11 与 RSC page.tsx / loading.tsx / error.tsx 路由边界', async () => {
    const model = await importRouteModule<CommandPaletteModelModule>('command-palette-model.ts')
    const { CommandPaletteWorkbench } = await importRouteModule<CommandPaletteWorkbenchModule>('command-palette-workbench.tsx')
    const pageMod = await importRouteModule<CommandPalettePageModule>('page.tsx')
    const loadingMod = await importRouteModule<{ readonly default: ComponentType }>('loading.tsx')
    const errorMod = await importRouteModule<{ readonly default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(501, { code: 'NOT_IMPLEMENTED' })))

    const enSummary = model.buildSearchWorkspaceSummary({
      rawTenantId: TENANT_UUID,
      rawUserId: USER_UUID,
      role: 'OWNER',
      locale: 'en',
    })

    for (const mode of ['desktop', 'mobile'] as const) {
      await mountWithIntl(
        'en',
        h(CommandPaletteWorkbench, {
          locale: 'en',
          workspaceSummary: enSummary,
          viewportMode: mode,
        }),
      )
      expect(host.querySelector(`[data-viewport-mode="${mode}"]`)).not.toBeNull()
      await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="command-palette-trigger"]')?.click())
      expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

      const workbenchRoot = host.querySelector<HTMLElement>('[data-testid="command-palette-workbench"]')
      const controls = workbenchRoot?.querySelectorAll<HTMLElement>('button, select, textarea, input:not([type="checkbox"])') ?? []
      expect(controls.length).toBeGreaterThanOrEqual(15)
      for (const ctrl of controls) {
        expect(ctrl.className, `${mode} 视口交互控件 ${ctrl.tagName} 必须包含 min-h-11`).toContain('min-h-11')
      }
    }

    // loading.tsx
    await mountWithIntl('zh-CN', h(loadingMod.default))
    const loadingRegion = host.querySelector('[data-route-state="loading"]')
    expect(loadingRegion).not.toBeNull()
    expect(loadingRegion?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    // error.tsx
    const resetSpy = vi.fn()
    const leakyErr = Object.assign(new Error(`FATAL postgres://user:secret@db/search tenant=${TENANT_UUID}`), {
      digest: 'ERR_SEARCH_503',
      stack: 'Error: internal-search-stack\n    at /srv/app/search.ts:19:3',
    })
    await mountWithIntl('en', h(errorMod.default, { error: leakyErr, reset: resetSpy }))
    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('main')).toBeNull()
    expect(host.textContent ?? '').not.toContain('postgres://')
    expect(host.textContent ?? '').not.toContain('internal-search-stack')
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    const retryRouteBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryRouteBtn?.className).toContain('min-h-11')
    await act(async () => retryRouteBtn?.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)
    expect(host.querySelector<HTMLAnchorElement>('a[data-route-action="home"]')?.getAttribute('href')).toBe('/')

    // page.tsx 已开通租户 & 本地未开通租户演示守卫
    activeLocale = 'zh-CN'
    const meta = await pageMod.generateMetadata()
    expect(meta.title?.trim()).toBeTruthy()

    const renderedPage = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    await mountWithIntl('zh-CN', renderedPage)
    expect(host.querySelector('main#main')).not.toBeNull()
    expect(host.querySelector('[data-testid="command-palette-workbench"]')).not.toBeNull()
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoPage = await pageMod.default()
    await mountWithIntl('zh-CN', demoPage)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
  })
})
