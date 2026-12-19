// @vitest-environment happy-dom
// ADM-HELP-DRAWER-TICKETS 独立验收测试（J2-03 测试先行 · UI-AU-12）：
// 覆盖：
// 1. 源码文件完整性、Tokens v2 零硬编码色值、双语字典键集对称与单语纯净零混排/零违禁词；
// 2. HelpDrawer 右侧帮助中心抽屉（原生 <dialog>）：随当前路由 currentPath 切换请求真实 GET /api/help/guides、关键词搜索过滤、加载/空/出错重试三态、ESC 关闭并归焦触发按钮及直达 /settings/tickets 链接；
// 3. 指南回答下方“哪里不合适？”折叠反馈表单：请求中幂等防重锁、相同草稿重试复用同一 idempotencyKey、POST /api/help/feedback 返回 404 未接入时诚实提示并保留草稿；
// 4. D48 提交前敏感片段自动脱敏纯函数模块（help-redaction.ts，无 'use client'）：准确识别并结构化高亮邮箱、电话与凭据片段，不误伤工单 UUID / ISO 日期 / 产品型号；
// 5. /settings/tickets 本人工单专页（page.tsx / loading.tsx / error.tsx / tickets-tracker.tsx）：真实 PGlite + POST /api/support/tickets（内置 D48 脱敏预览确认）+ GET /api/support/tickets/[ticketId]/status 手动刷新进度时间线、批量列表未接入诚实提示、换成员与 403/404 权限隔离绝不泄露他人内容。
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as getHelpGuides } from '../src/app/api/help/guides/route'
import { GET as getSupportTicketStatus } from '../src/app/api/support/tickets/[ticketId]/status/route'
import { POST as createSupportTicketPost } from '../src/app/api/support/tickets/route'
import { LOCALE_COOKIE } from '../src/i18n/request'
import type { AdminSession } from '../src/server/session'

const { sessionRef, getDbMock, cookiesMock, headersMock } = vi.hoisted(() => ({
  sessionRef: { current: null as AdminSession | null },
  getDbMock: vi.fn(),
  cookiesMock: vi.fn(),
  headersMock: vi.fn(),
}))

let activeLocale: EnabledAdminLocale = 'zh-CN'

vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('@/server/session', () => ({
  currentSession: async () => sessionRef.current,
  requireSession: async () => {
    if (!sessionRef.current) throw new Error('NEXT_REDIRECT;/login')
    return sessionRef.current
  },
}))
vi.mock('next/headers', () => ({
  cookies: cookiesMock,
  headers: headersMock,
}))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('next-intl/server', () => ({
  getRequestConfig: (callback: unknown) => callback,
  getLocale: async () => activeLocale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: activeLocale, messages: MESSAGES[activeLocale], namespace }),
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = resolve(HERE, '../src')

const TENANT_A = 'a7120000-0000-4000-8000-000000000001'
const OWNER_A = 'a7120000-0000-4000-8000-000000000010'
const COLLEAGUE_B = 'a7120000-0000-4000-8000-000000000020'
const SUSPENDED_C = 'a7120000-0000-4000-8000-000000000030'

type RedactionKind = 'email' | 'phone' | 'credential'

interface RedactionMatch {
  readonly kind: RedactionKind
  readonly start: number
  readonly end: number
  readonly original: string
  readonly replacement: string
}

interface RedactionSegment {
  readonly text: string
  readonly redacted: boolean
  readonly kind?: RedactionKind
  readonly replacement?: string
}

interface RedactionPreview {
  readonly originalText: string
  readonly redactedText: string
  readonly hasRedactions: boolean
  readonly counts: Readonly<Record<RedactionKind, number>>
  readonly matches: readonly RedactionMatch[]
  readonly segments: readonly RedactionSegment[]
}

interface HelpRedactionModule {
  REDACTION_TOKENS: Readonly<Record<RedactionKind, string>>
  HELP_CONTEXT_KEY_RE: RegExp
  analyzeHelpRedaction: (text: string) => RedactionPreview
  resolveHelpContextKey: (currentPath: string, explicitContext?: string) => string
}

interface HelpDrawerProps {
  currentPath: string
  contextKey?: string
  locale?: EnabledAdminLocale
  defaultOpen?: boolean
  ticketsHref?: string
}

interface HelpDrawerModule {
  HelpDrawer: ComponentType<HelpDrawerProps>
  resolveHelpContextKey: (currentPath: string, explicitContext?: string) => string
}

interface TicketsPageModule {
  default: () => Promise<ReactNode>
}

interface RouteLoadingModule {
  default: ComponentType
}

interface RouteErrorModule {
  default: ComponentType<{ error: Error & { digest?: string }; reset: () => void }>
}

async function loadAdminModule<T>(relFromSrc: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(ADMIN_SRC, relFromSrc))) as T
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

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (!setter) throw new Error('Missing native value setter')
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function buildSameOriginRequest(url: URL, rawBody: string | undefined, init?: RequestInit): Request {
  const baseHeaders = new Headers(init?.headers)
  const contentType = baseHeaders.get('content-type')
  const method = init?.method ?? 'GET'
  const req = new Request(url.href, {
    method,
    headers: contentType ? { 'content-type': contentType } : undefined,
    body: method === 'GET' ? undefined : rawBody,
    signal: init?.signal ?? undefined,
  })
  Object.defineProperty(req, 'headers', {
    value: {
      get: (name: string) => {
        const lower = name.toLowerCase()
        if (lower === 'origin') return url.origin
        if (lower === 'content-type') return contentType
        if (lower === 'accept-language') return activeLocale
        return baseHeaders.get(name)
      },
    },
  })
  return req
}

function deferred<T>() {
  let resolvePromise!: (value: T) => void
  let rejectPromise!: (reason: Error) => void
  const promise = new Promise<T>((ok, fail) => {
    resolvePromise = ok
    rejectPromise = fail
  })
  return {
    promise,
    send: (value: T) => act(async () => resolvePromise(value)),
    fail: (reason = new Error('network-failure')) => act(async () => rejectPromise(reason)),
  }
}

async function flushAsync() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 25))
  })
}

describe('ADM-HELP-DRAWER-TICKETS · 源码边界、Tokens v2 与双语字典卫生', () => {
  it('全部增量源码与双语 JSON 齐全，help-redaction.ts 为纯函数模块（无 use client），零硬编码色值与违禁词', () => {
    const requiredFiles = [
      'components/ui/help-drawer.tsx',
      'components/ui/help-redaction.ts',
      'components/ui/help-drawer-messages.zh-CN.json',
      'components/ui/help-drawer-messages.en.json',
      'app/settings/tickets/page.tsx',
      'app/settings/tickets/loading.tsx',
      'app/settings/tickets/error.tsx',
      'app/settings/tickets/tickets-tracker.tsx',
      'app/settings/tickets/messages/tickets.zh-CN.json',
      'app/settings/tickets/messages/tickets.en.json',
    ]
    for (const rel of requiredFiles) {
      const abs = join(ADMIN_SRC, rel)
      expect(existsSync(abs), `缺少文件 ${rel}`).toBe(true)
    }

    const redactionSrc = readFileSync(join(ADMIN_SRC, 'components/ui/help-redaction.ts'), 'utf8')
    expect(redactionSrc).not.toMatch(/['"]use client['"]/)

    const pageSrc = readFileSync(join(ADMIN_SRC, 'app/settings/tickets/page.tsx'), 'utf8')
    expect(pageSrc).toContain('requireSession')
    expect(pageSrc).toContain('AppShell')

    const errorSrc = readFileSync(join(ADMIN_SRC, 'app/settings/tickets/error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    for (const codeRel of [
      'components/ui/help-drawer.tsx',
      'components/ui/help-redaction.ts',
      'app/settings/tickets/page.tsx',
      'app/settings/tickets/loading.tsx',
      'app/settings/tickets/error.tsx',
      'app/settings/tickets/tickets-tracker.tsx',
    ]) {
      const src = readFileSync(join(ADMIN_SRC, codeRel), 'utf8')
      expect(src, `${codeRel} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, `${codeRel} 禁止硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(src, `${codeRel} 禁止任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
    }

    const dictionaryPairs: readonly [string, string][] = [
      ['components/ui/help-drawer-messages.zh-CN.json', 'components/ui/help-drawer-messages.en.json'],
      ['app/settings/tickets/messages/tickets.zh-CN.json', 'app/settings/tickets/messages/tickets.en.json'],
    ]

    const forbiddenCopyRe = /\b(?:UI-AU-12|OG03|D48|A7-01|A7-02|L09|L12|R3|I1|O11|prototype|mock)\b|模拟|原型|演示|演练|写死假数|虚构成功率/i

    for (const [zhRel, enRel] of dictionaryPairs) {
      const zhFlat = flattenStrings(JSON.parse(readFileSync(join(ADMIN_SRC, zhRel), 'utf8')))
      const enFlat = flattenStrings(JSON.parse(readFileSync(join(ADMIN_SRC, enRel), 'utf8')))
      expect(Object.keys(zhFlat).sort(), zhRel).toEqual(Object.keys(enFlat).sort())

      for (const [k, v] of Object.entries(zhFlat)) {
        expect(v.trim(), `${zhRel}#${k}`).not.toBe('')
        expect(v, `${zhRel}#${k}`).not.toMatch(forbiddenCopyRe)
      }
      for (const [k, v] of Object.entries(enFlat)) {
        expect(v.trim(), `${enRel}#${k}`).not.toBe('')
        expect(v, `${enRel}#${k} 英文不得含中文`).not.toMatch(/[\u4e00-\u9fff]/)
        expect(v, `${enRel}#${k}`).not.toMatch(forbiddenCopyRe)
      }
    }
  })
})

describe('ADM-HELP-DRAWER-TICKETS · D48 敏感片段自动脱敏检测与结构化预览（help-redaction.ts）', () => {
  it('准确识别并高亮打码邮箱、电话号码与 Bearer/API 凭据片段，且不误伤工单 UUID、日期与产品型号', async () => {
    const { analyzeHelpRedaction, REDACTION_TOKENS, resolveHelpContextKey, HELP_CONTEXT_KEY_RE } =
      await loadAdminModule<HelpRedactionModule>('components/ui/help-redaction.ts')

    for (const pathSample of ['/editor', '/inquiries', '/products', '/site/domains', '/facts', '/settings/tickets']) {
      const ctxKey = resolveHelpContextKey(pathSample)
      expect(ctxKey, pathSample).toMatch(HELP_CONTEXT_KEY_RE)
    }
    expect(resolveHelpContextKey('/site/domains')).toBe('task:bind_domain')
    expect(resolveHelpContextKey('/editor')).not.toBe(resolveHelpContextKey('/inquiries'))

    const sampleTicketId = 'a7030000-0000-4000-8000-000000000001'
    const raw = [
      `Order model VALVE-304 on 2026-12-15 (ticket ${sampleTicketId}).`,
      'Buyer contact: buyer.ops+quote@acme-trade.example, mobile +86 138 0013 8000, landline 0755-88886666.',
      'Auth header Authorization: Bearer test-bearer-token-placeholder and api_key=test_api_token_sample_01 plus sk_test_sample_token_0009.',
    ].join('\n')

    const preview = analyzeHelpRedaction(raw)
    expect(preview.hasRedactions).toBe(true)
    expect(preview.counts.email).toBe(1)
    expect(preview.counts.phone).toBe(2)
    expect(preview.counts.credential).toBe(3)

    // 脱敏后预览文本不残留任何原始敏感值，且保留非敏感业务上下文
    expect(preview.redactedText).not.toContain('buyer.ops+quote@acme-trade.example')
    expect(preview.redactedText).not.toContain('138 0013 8000')
    expect(preview.redactedText).not.toContain('0755-88886666')
    expect(preview.redactedText).not.toContain('test-bearer-token-placeholder')
    expect(preview.redactedText).not.toContain('test_api_token_sample_01')
    expect(preview.redactedText).not.toContain('sk_test_sample_token_0009')

    expect(preview.redactedText).toContain(REDACTION_TOKENS.email)
    expect(preview.redactedText).toContain(REDACTION_TOKENS.phone)
    expect(preview.redactedText).toContain(REDACTION_TOKENS.credential)
    expect(preview.redactedText).toContain('VALVE-304')
    expect(preview.redactedText).toContain('2026-12-15')
    expect(preview.redactedText).toContain(sampleTicketId)

    // 结构化 segments 无缝拼接还原原文与脱敏文
    expect(preview.segments.map((s) => s.text).join('')).toBe(raw)
    expect(preview.segments.map((s) => (s.redacted ? (s.replacement ?? '') : s.text)).join('')).toBe(preview.redactedText)
    expect(preview.segments.filter((s) => s.redacted).map((s) => s.kind)).toEqual(['email', 'phone', 'phone', 'credential', 'credential', 'credential'])

    // 纯普通业务文本零误报
    const clean = analyzeHelpRedaction(`Domain SSL pending on 2026-12-15 for SKU LED-240W-PRO (${sampleTicketId}).`)
    expect(clean.hasRedactions).toBe(false)
    expect(clean.matches).toHaveLength(0)
    expect(clean.redactedText).toBe(clean.originalText)
  })
})

describe('ADM-HELP-DRAWER-TICKETS · HelpDrawer 路由上下文指南、回答反馈与 /settings/tickets 真库闭环', () => {
  let fixture: TestDb
  let db: Db
  let host: HTMLDivElement
  let root: Root
  const network = vi.fn<typeof fetch>()

  beforeAll(async () => {
    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    db = createEntryDb(fixture.appDriver, 'admin')
    getDbMock.mockResolvedValue(db)

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1::uuid, 'help-tickets-alpha', 'Help Tickets Alpha Ltd', '帮助工单测试厂', 'CN', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name) VALUES
         ($1::uuid, 'owner@help-tickets.test', 'Alpha Owner'),
         ($2::uuid, 'sales@help-tickets.test', 'Alpha Sales'),
         ($3::uuid, 'former@help-tickets.test', 'Former Editor')`,
        [OWNER_A, COLLEAGUE_B, SUSPENDED_C],
      )
      await tx.query(
        `INSERT INTO membership (id, tenant_id, user_id, role, status, suspended_at) VALUES
         ($1::uuid, $4::uuid, $5::uuid, 'OWNER', 'ACTIVE', NULL),
         ($2::uuid, $4::uuid, $6::uuid, 'SALES', 'ACTIVE', NULL),
         ($3::uuid, $4::uuid, $7::uuid, 'EDITOR', 'SUSPENDED', now())`,
        [randomUUID(), randomUUID(), randomUUID(), TENANT_A, OWNER_A, COLLEAGUE_B, SUSPENDED_C],
      )
      await tx.query(
        `INSERT INTO help_article (slug, locale, title, body_md, context_keys, kind, status, published_at) VALUES
         ('bind-domain-dns', 'zh-CN', '自定义域名 TXT 验证步骤', '在域名解析商添加 TXT 记录并等待生效。', '{task:bind_domain}', 'GUIDE', 'PUBLISHED', '2026-11-01T00:00:00Z'),
         ('domain-ssl-check', 'zh-CN', 'HTTPS 证书签发排查', '确认 CAA 记录未拦截证书签发机构。', '{task:bind_domain}', 'GUIDE', 'PUBLISHED', '2026-10-15T00:00:00Z'),
         ('bind-domain-dns', 'en', 'Custom domain TXT verification', 'Add the TXT record at your DNS provider and wait for propagation.', '{task:bind_domain}', 'GUIDE', 'PUBLISHED', '2026-11-01T00:00:00Z'),
         ('editor-fact-bind', 'zh-CN', '可视化编辑器事实绑定指南', '客观数值必须绑定已确认事实条目后再发布。', '{task:edit_site}', 'GUIDE', 'PUBLISHED', '2026-11-10T00:00:00Z'),
         ('editor-fact-bind', 'en', 'Visual editor fact binding guide', 'Bind objective numbers to confirmed facts before publishing.', '{task:edit_site}', 'GUIDE', 'PUBLISHED', '2026-11-10T00:00:00Z'),
         ('inquiry-sla-reply', 'zh-CN', '询盘响应与分配操作说明', '收到买家询盘后可生成回复草稿或转交同事跟进。', '{task:manage_inquiries}', 'GUIDE', 'PUBLISHED', '2026-11-12T00:00:00Z'),
         ('inquiry-sla-reply', 'en', 'Inquiry response and assignment guide', 'Draft replies or assign buyer inquiries to teammates.', '{task:manage_inquiries}', 'GUIDE', 'PUBLISHED', '2026-11-12T00:00:00Z')`,
      )
    })
  }, 120_000)

  afterAll(async () => {
    await fixture?.close()
  })

  beforeEach(() => {
    activeLocale = 'zh-CN'
    sessionRef.current = { tenantId: TENANT_A, userId: OWNER_A }
    getDbMock.mockResolvedValue(db)
    cookiesMock.mockImplementation(async () => ({
      get: (name: string) => (name === LOCALE_COOKIE ? { name, value: activeLocale } : undefined),
    }))
    network.mockReset()
    vi.stubGlobal('fetch', network)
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

  it.each(['zh-CN', 'en'] as const)(
    '① HelpDrawer (%s)：随 currentPath 切换请求真实 GET /api/help/guides、搜索过滤、空/错重试、ESC 关闭归焦及直达 /settings/tickets',
    async (locale) => {
      const { HelpDrawer } = await loadAdminModule<HelpDrawerModule>('components/ui/help-drawer.tsx')
      let failNextGuides = false
      const guideRequests: string[] = []

      network.mockImplementation(async (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost')
        if (url.pathname === '/api/help/guides') {
          guideRequests.push(url.searchParams.get('context') ?? '')
          if (failNextGuides) {
            failNextGuides = false
            return Response.json({ code: 'external_unavailable' }, { status: 503 })
          }
          const req = buildSameOriginRequest(url, undefined, init)
          headersMock.mockResolvedValue(req.headers)
          return getHelpGuides(req)
        }
        return Response.json({ code: 'not_found' }, { status: 404 })
      })

      await mountWithIntl(locale, h(HelpDrawer, { currentPath: '/site/domains', locale }))

      const trigger = host.querySelector<HTMLButtonElement>('button[data-help-drawer-trigger]')
      const dialog = host.querySelector<HTMLDialogElement>('dialog#adm-help-drawer')
      expect(trigger).not.toBeNull()
      expect(dialog).not.toBeNull()
      if (!trigger || !dialog) return

      // 未打开前零请求；原生 <dialog> 无冗余 role/aria-modal；按钮 >= 44px
      expect(guideRequests).toHaveLength(0)
      expect(dialog.open).toBe(false)
      expect(dialog.getAttribute('role')).toBeNull()
      expect(dialog.getAttribute('aria-modal')).toBeNull()
      expect(dialog.getAttribute('aria-labelledby')).toBe('adm-help-drawer-title')
      expect(trigger.className).toContain('min-h-11')
      expect(trigger.getAttribute('aria-expanded')).toBe('false')

      // 打开抽屉 -> 自动按 /site/domains 加载 task:bind_domain 指南
      trigger.focus()
      await act(async () => trigger.click())
      await flushAsync()

      expect(dialog.open).toBe(true)
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      expect(guideRequests).toEqual(['task:bind_domain'])
      expect(dialog.querySelector('article[data-guide-slug="bind-domain-dns"]')).not.toBeNull()
      expect(dialog.querySelector('a[href="/settings/tickets"]')?.className).toContain('min-h-11')

      if (locale === 'en') {
        expect(dialog.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }

      // 关键词搜索过滤（仅中文含 2 篇域名指南，测试过滤与无匹配空态）
      const searchInput = dialog.querySelector<HTMLInputElement>('search input[type="search"]')
      expect(searchInput).not.toBeNull()
      if (!searchInput) return
      await act(async () => setInputValue(searchInput, 'TXT'))
      expect(dialog.querySelector('article[data-guide-slug="bind-domain-dns"]')).not.toBeNull()
      expect(dialog.querySelector('article[data-guide-slug="domain-ssl-check"]')).toBeNull()

      await act(async () => setInputValue(searchInput, 'zzz-unmatched-keyword-999'))
      expect(dialog.querySelectorAll('article[data-guide-slug]')).toHaveLength(0)

      // 路由切换 /site/domains -> /editor：清空旧指南并加载 task:edit_site 对应指南
      await act(async () => setInputValue(searchInput, ''))
      await mountWithIntl(locale, h(HelpDrawer, { currentPath: '/editor', locale }))
      await flushAsync()

      expect(guideRequests).toContain('task:edit_site')
      expect(dialog.querySelector('article[data-guide-slug="editor-fact-bind"]')).not.toBeNull()
      expect(dialog.querySelector('article[data-guide-slug="bind-domain-dns"]')).toBeNull()

      // 路由切换至暂未发布指南的 /products：诚实展示空态，之后测试 503 出错 + 重试恢复至 /inquiries
      await mountWithIntl(locale, h(HelpDrawer, { currentPath: '/products', locale }))
      await flushAsync()
      expect(dialog.querySelectorAll('article[data-guide-slug]')).toHaveLength(0)

      failNextGuides = true
      await mountWithIntl(locale, h(HelpDrawer, { currentPath: '/inquiries', locale }))
      await flushAsync()
      expect(dialog.querySelector('[role="alert"]')).not.toBeNull()
      const retryBtn = dialog.querySelector<HTMLButtonElement>('button[data-help-guides-retry]')
      expect(retryBtn?.className).toContain('min-h-11')
      await act(async () => retryBtn?.click())
      await flushAsync()
      expect(dialog.querySelector('article[data-guide-slug="inquiry-sla-reply"]')).not.toBeNull()

      // ESC 关闭抽屉并归焦触发按钮
      await act(async () => {
        dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(dialog.open).toBe(false)
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(trigger)
    },
  )

  it('② 指南回答反馈：幂等提交锁拦截并发连点、404 未接入诚实提示并保留草稿、重试复用同一 idempotencyKey', async () => {
    const { HelpDrawer } = await loadAdminModule<HelpDrawerModule>('components/ui/help-drawer.tsx')
    const feedbackPayloads: Array<Record<string, unknown>> = []
    let pendingFeedback = deferred<Response>()
    let feedbackMode: 'deferred-404' | '201' = 'deferred-404'

    network.mockImplementation(async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost')
      if (url.pathname === '/api/help/guides') {
        const req = buildSameOriginRequest(url, undefined, init)
        headersMock.mockResolvedValue(req.headers)
        return getHelpGuides(req)
      }
      if (url.pathname === '/api/help/feedback' && init?.method === 'POST') {
        feedbackPayloads.push(JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>)
        if (feedbackMode === 'deferred-404') return pendingFeedback.promise
        return Response.json({ ok: true }, { status: 201 })
      }
      return Response.json({ code: 'not_found' }, { status: 404 })
    })

    await mountWithIntl('zh-CN', h(HelpDrawer, { currentPath: '/editor', locale: 'zh-CN', defaultOpen: true }))
    await flushAsync()

    const dialog = host.querySelector<HTMLDialogElement>('dialog#adm-help-drawer')
    const toggleBtn = dialog?.querySelector<HTMLButtonElement>('button[data-feedback-toggle="editor-fact-bind"]')
    expect(toggleBtn).not.toBeNull()
    expect(toggleBtn?.getAttribute('aria-expanded')).toBe('false')

    await act(async () => toggleBtn?.click())
    expect(toggleBtn?.getAttribute('aria-expanded')).toBe('true')

    const form = dialog?.querySelector<HTMLFormElement>('form[data-feedback-form="editor-fact-bind"]')
    const textarea = form?.querySelector<HTMLTextAreaElement>('textarea[name="comment"]')
    const submitBtn = form?.querySelector<HTMLButtonElement>('button[type="submit"]')
    expect(form).not.toBeNull()
    expect(textarea).not.toBeNull()
    expect(submitBtn).not.toBeNull()
    if (!form || !textarea || !submitBtn) return

    const draftNote = '步骤二里的事实绑定入口在移动端位置与截图不一致'
    await act(async () => setInputValue(textarea, draftNote))

    // 连续两次触发提交，请求中幂等锁确保仅发出 1 次 POST
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(feedbackPayloads).toHaveLength(1)
    expect(submitBtn.disabled).toBe(true)
    const firstKey = feedbackPayloads[0]?.idempotencyKey
    expect(typeof firstKey).toBe('string')
    expect(String(firstKey).length).toBeGreaterThan(8)

    // 返回 404 未接入：诚实提示接口待接入、绝不伪造已保存，且草稿原样保留
    await pendingFeedback.send(Response.json({ code: 'not_found' }, { status: 404 }))
    await flushAsync()

    const statusBox = dialog?.querySelector<HTMLElement>('[data-feedback-status="editor-fact-bind"]')
    expect(statusBox?.getAttribute('data-feedback-phase')).toBe('unwired')
    expect(textarea.value).toBe(draftNote)

    // 接口接通后原草稿重试：复用同一 idempotencyKey 并进入真实已提交回执态
    feedbackMode = '201'
    pendingFeedback = deferred<Response>()
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushAsync()

    expect(feedbackPayloads).toHaveLength(2)
    expect(feedbackPayloads[1]?.idempotencyKey).toBe(firstKey)
    expect(dialog?.querySelector('[data-feedback-status="editor-fact-bind"]')?.getAttribute('data-feedback-phase')).toBe('submitted')
  })

  it.each(['zh-CN', 'en'] as const)('④ /settings/tickets (%s)：未接入列表诚实提示、D48 脱敏创建真工单、手动刷新时间线及换成员/403 权限隔离', async (locale) => {
    const { TicketsPage, TicketsLoading, TicketsError } = await (async () => {
      const [p, l, e] = await Promise.all([
        loadAdminModule<TicketsPageModule>('app/settings/tickets/page.tsx'),
        loadAdminModule<RouteLoadingModule>('app/settings/tickets/loading.tsx'),
        loadAdminModule<RouteErrorModule>('app/settings/tickets/error.tsx'),
      ])
      return { TicketsPage: p.default, TicketsLoading: l.default, TicketsError: e.default }
    })()

    // 先核验 loading.tsx 与 error.tsx 路由状态边界无障碍契约
    await mountWithIntl(locale, h(TicketsLoading))
    expect(host.querySelector('[data-route-state="loading"]')?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    const resetSpy = vi.fn()
    await mountWithIntl(locale, h(TicketsError, { error: new Error('INTERNAL_SQL_LEAK_CHECK'), reset: resetSpy }))
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toContain('INTERNAL_SQL_LEAK_CHECK')
    const errRetry = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(errRetry?.className).toContain('min-h-11')
    await act(async () => errRetry?.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)

    // 挂载完整 /settings/tickets 页面（含 AppShell + TicketsTracker），对接真实 PGlite 路由
    const postedBodies: Array<Record<string, unknown>> = []
    network.mockImplementation(async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost')
      const method = init?.method ?? 'GET'
      if (url.pathname === '/api/support/tickets' && method === 'GET') {
        return Response.json({ code: 'method_not_allowed' }, { status: 405 })
      }
      if (url.pathname === '/api/support/tickets' && method === 'POST') {
        const rawBody = typeof init?.body === 'string' ? init.body : ''
        postedBodies.push(JSON.parse(rawBody) as Record<string, unknown>)
        const req = buildSameOriginRequest(url, rawBody, init)
        return createSupportTicketPost(req)
      }
      const statusMatch = /^\/api\/support\/tickets\/([^/]+)\/status$/.exec(url.pathname)
      if (statusMatch && method === 'GET') {
        const ticketId = statusMatch[1] ?? ''
        const req = buildSameOriginRequest(url, undefined, init)
        return getSupportTicketStatus(req, { params: Promise.resolve({ ticketId }) })
      }
      return Response.json({ code: 'not_found' }, { status: 404 })
    })

    activeLocale = locale
    const pageElement = await TicketsPage()
    await mountWithIntl(locale, pageElement)
    await flushAsync()

    // 1) GET /api/support/tickets 返回 405 未接入时诚实提示历史列表待接入
    expect(host.querySelector('[data-tickets-list-banner]')?.getAttribute('data-list-state')).toBe('unwired')
    if (locale === 'en') {
      expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    }

    // 2) 输入含敏感片段的工单草稿 -> 实时展示 D48 脱敏高亮与对照预览 -> 默认脱敏落库
    const createForm = host.querySelector<HTMLFormElement>('form[data-ticket-create-form]')
    const subjectInput = createForm?.querySelector<HTMLInputElement>('input[name="subject"]')
    const bodyInput = createForm?.querySelector<HTMLTextAreaElement>('textarea[name="body"]')
    expect(createForm).not.toBeNull()
    expect(subjectInput).not.toBeNull()
    expect(bodyInput).not.toBeNull()
    if (!createForm || !subjectInput || !bodyInput) return

    const privateSubject = `Private SSL issue (${locale})`
    const sensitiveBody = 'Contact ops.owner@alpha-export.example or +86 139 1234 5678 with Bearer test-ticket-token-0001 for DNS check.'
    await act(async () => {
      setInputValue(subjectInput, privateSubject)
      setInputValue(bodyInput, sensitiveBody)
    })

    const previewBox = host.querySelector<HTMLElement>('[data-redaction-preview]')
    expect(previewBox).not.toBeNull()
    expect(previewBox?.querySelector('mark[data-redaction-kind="email"]')?.textContent).toBe('ops.owner@alpha-export.example')
    expect(previewBox?.querySelector('mark[data-redaction-kind="phone"]')?.textContent).toContain('139 1234 5678')
    expect(previewBox?.querySelector('mark[data-redaction-kind="credential"]')?.textContent).toContain('test-ticket-token-0001')

    await act(async () => {
      createForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushAsync()

    expect(postedBodies).toHaveLength(1)
    const sentBody = String(postedBodies[0]?.body ?? '')
    expect(sentBody).not.toContain('ops.owner@alpha-export.example')
    expect(sentBody).not.toContain('139 1234 5678')
    expect(sentBody).not.toContain('test-ticket-token-0001')
    expect(sentBody).toContain('[REDACTED_EMAIL]')
    expect(sentBody).toContain('[REDACTED_PHONE]')
    expect(sentBody).toContain('[REDACTED_CREDENTIAL]')

    const trackedCard = host.querySelector<HTMLElement>('article[data-tracked-ticket]')
    expect(trackedCard).not.toBeNull()
    const createdTicketId = trackedCard?.getAttribute('data-tracked-ticket') ?? ''
    expect(createdTicketId).toMatch(/^[a-f0-9-]{36}$/i)
    expect(trackedCard?.getAttribute('data-ticket-status')).toBe('OPEN')
    const timeline = host.querySelector<HTMLElement>(`ol[data-ticket-timeline="${createdTicketId}"]`)
    expect(timeline).not.toBeNull()
    expect(timeline?.querySelectorAll('time')).toHaveLength(0)

    // 3) 服务端更新工单状态与首响时间后，点击手动刷新更新进度时间线与 <time> 里程碑
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `UPDATE ticket
           SET status = 'WAITING_CUSTOMER',
               first_response_due_at = '2026-12-16T08:00:00Z'::timestamptz,
               first_responded_at = '2026-12-15T14:30:00Z'::timestamptz
           WHERE id = $1::uuid`,
        [createdTicketId],
      )
    })

    const refreshBtn = host.querySelector<HTMLButtonElement>(`button[data-action="refresh-ticket"][data-ticket-id="${createdTicketId}"]`)
    expect(refreshBtn?.className).toContain('min-h-11')
    await act(async () => refreshBtn?.click())
    await flushAsync()

    expect(host.querySelector(`article[data-tracked-ticket="${createdTicketId}"]`)?.getAttribute('data-ticket-status')).toBe('WAITING_CUSTOMER')
    const updatedTimeline = host.querySelector<HTMLElement>(`ol[data-ticket-timeline="${createdTicketId}"]`)
    expect(updatedTimeline?.querySelectorAll('time').length).toBe(2)

    // 4) 权限隔离 A：切换为同租户另一成员 COLLEAGUE_B 刷新/按编号查询 -> 真实接口返回 404，立即清除原工单内容绝不泄露
    sessionRef.current = { tenantId: TENANT_A, userId: COLLEAGUE_B }
    await act(async () => refreshBtn?.click())
    await flushAsync()

    expect(host.querySelector(`article[data-tracked-ticket="${createdTicketId}"]`)).toBeNull()
    expect(host.textContent ?? '').not.toContain(privateSubject)
    const notFoundAlert = host.querySelector<HTMLElement>('[data-ticket-isolation-alert]')
    expect(notFoundAlert?.getAttribute('role')).toBe('alert')
    expect(notFoundAlert?.getAttribute('data-error-kind')).toBe('not_found')

    // 5) 权限隔离 B：切换为已停权成员 SUSPENDED_C 按工单号精确查询 -> 真实接口返回 403，展示权限隔离告警且不暴露内容
    sessionRef.current = { tenantId: TENANT_A, userId: SUSPENDED_C }
    const lookupForm = host.querySelector<HTMLFormElement>('form[data-ticket-lookup-form]')
    const lookupInput = lookupForm?.querySelector<HTMLInputElement>('input[name="ticketId"]')
    expect(lookupForm).not.toBeNull()
    expect(lookupInput).not.toBeNull()
    if (!lookupForm || !lookupInput) return

    await act(async () => setInputValue(lookupInput, createdTicketId))
    await act(async () => {
      lookupForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushAsync()

    expect(host.querySelector(`article[data-tracked-ticket="${createdTicketId}"]`)).toBeNull()
    expect(host.textContent ?? '').not.toContain(privateSubject)
    const forbiddenAlert = host.querySelector<HTMLElement>('[data-ticket-isolation-alert]')
    expect(forbiddenAlert?.getAttribute('data-error-kind')).toBe('forbidden')
    if (locale === 'en') {
      expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    }
  })
})
