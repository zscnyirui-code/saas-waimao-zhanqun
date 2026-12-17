// @vitest-environment happy-dom
// ADM-HELP-CHANGELOG-SUPPORT-UI (UI-DK-21 + UI-AU-12 / P1) 独立验收测试（J2-03 先红后锁再绿）：
// 覆盖：
//   1. 纯领域模型 help-changelog-support-model.ts 严守 RSC 边界（无 'use client'、零硬编码色值），
//      覆盖指南分类上下文校验、关键词+分类双重过滤、更新日志版本号/分类元数据提取与严格载荷解析、
//      工单草稿校验/严格五键载荷/脱敏构建、工单状态时间线四阶段演进与内部 UUID 彻底剥离
//   2. 帮助指南搜索与分类筛选（UI-DK-21）：直连 GET /api/help/guides?context=...（cache: 'no-store'），
//      分类切换动态拉取、关键词实时过滤、可展开指南详情卡片（纯文本防 XSS）及“仍未解决？提交工单”联动跳转
//   3. 产品更新日志流（UI-DK-21）：直连 GET /api/changelog（cache: 'no-store'），
//      展示版本号、UTC 时间与分类徽标，支持分类筛选、折叠展开原文及空态/加载态/503 独立降级重试
//   4. 支持工单创建与进度追踪（UI-AU-12）：直连 GET/POST /api/support/tickets 与 GET /api/support/tickets/[ticketId]/status，
//      覆盖表单校验、D48 敏感信息高亮脱敏、请求幂等键复用与轮换、OPEN -> WAITING_CUSTOMER -> RESOLVED -> CLOSED
//      状态时间线刷新、按工单号查询、403/404 跨成员隔离清空以及 DOM 零原始内部 UUID 泄漏
//   5. 路由级 loading.tsx / error.tsx 边界、未登录守卫拦截、中英双语 100% 键集对齐（英文零中文残留）、
//      Tokens v2 零硬编码色值、全交互控件 min-h-11（>=44px）与完整无障碍标签关联

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { requireSessionMock, localeRef } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(async () => ({
    tenantId: '00000000-0000-4000-8000-00000000a801',
    userId: '00000000-0000-4000-8000-00000000b802',
  })),
  localeRef: { value: 'zh-CN' as 'zh-CN' | 'en' },
}))

vi.mock('@/server/session', () => ({ requireSession: requireSessionMock }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => localeRef.value,
  getTranslations: async () => (key: string) => key,
}))

vi.mock('@/components/app-shell', () => ({
  AppShell: ({ current, title, children }: { current: string; title: string; children?: ReactNode }) =>
    h('div', { 'data-mock-shell': current, 'data-shell-title': title }, h('main', { id: 'main' }, children)),
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const HELP_DIR = resolve(HERE, '../src/app/help')

const TENANT_UUID = '00000000-0000-4000-8000-00000000a801'
const USER_UUID = '00000000-0000-4000-8000-00000000b802'
const TICKET_UUID_1 = '11111111-2222-4333-8444-555555550101'
const TICKET_UUID_2 = '22222222-3333-4444-8555-666666660202'
const TICKET_UUID_3 = '33333333-4444-4555-8666-777777770303'
const EMBEDDED_INTERNAL_UUID = '99999999-aaaa-4bbb-8ccc-dddddddd0999'

type HelpLocale = 'zh-CN' | 'en'
type TicketCategory = 'GENERAL' | 'SITE'
type TicketPriority = 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT'
type TicketStatus = 'OPEN' | 'WAITING_CUSTOMER' | 'RESOLVED' | 'CLOSED'
type ChangelogCategory = 'feature' | 'improvement' | 'fix' | 'security' | 'release'

interface HelpGuideEntry {
  readonly slug: string
  readonly title: string
  readonly bodyMd: string
  readonly publishedAt: string
  readonly categoryKey: string
}

interface ChangelogFeedEntry {
  readonly slug: string
  readonly title: string
  readonly cleanTitle: string
  readonly bodyMd: string
  readonly publishedAt: string
  readonly version: string
  readonly category: ChangelogCategory
}

interface TicketTimelineStep {
  readonly key: 'submitted' | 'first_response' | 'waiting_customer' | 'resolved'
  readonly state: 'completed' | 'current' | 'upcoming'
  readonly timestamp: string | null
}

interface HelpModelModule {
  readonly HELP_GUIDE_CATEGORIES: readonly string[]
  readonly CHANGELOG_CATEGORIES: readonly string[]
  readonly TICKET_CATEGORIES: readonly TicketCategory[]
  readonly TICKET_PRIORITIES: readonly TicketPriority[]
  readonly TICKET_STATUSES: readonly TicketStatus[]
  isValidHelpContextKey(value: string): boolean
  stripInternalUuids(text: string, replacement?: string): string
  formatTicketReferenceCode(ticketId: string, ordinal?: number): string
  formatUtcDateTime(iso: string): string
  parseHelpGuidesResponse(
    raw: unknown,
    expectedLocale?: HelpLocale,
    categoryKey?: string,
  ): { readonly ok: true; readonly items: readonly HelpGuideEntry[] } | { readonly ok: false }
  filterHelpGuides(items: readonly HelpGuideEntry[], filter: { readonly query: string; readonly category?: string }): readonly HelpGuideEntry[]
  deriveChangelogMeta(input: { readonly slug: string; readonly title: string; readonly bodyMd: string; readonly publishedAt: string }): {
    readonly version: string
    readonly category: ChangelogCategory
    readonly cleanTitle: string
  }
  parseChangelogResponse(
    raw: unknown,
    expectedLocale?: HelpLocale,
  ): { readonly ok: true; readonly items: readonly ChangelogFeedEntry[] } | { readonly ok: false }
  filterChangelogEntries(items: readonly ChangelogFeedEntry[], category: string): readonly ChangelogFeedEntry[]
  validateSupportTicketDraft(input: { readonly category: string; readonly priority: string; readonly subject: string; readonly body: string }): {
    readonly valid: boolean
    readonly errors: Partial<Record<'category' | 'priority' | 'subject' | 'body', string>>
  }
  buildSupportTicketCreatePayload(input: {
    readonly category: TicketCategory
    readonly priority: TicketPriority
    readonly subject: string
    readonly body: string
    readonly idempotencyKey: string
    readonly redactSensitive?: boolean
  }): {
    readonly category: TicketCategory
    readonly priority: TicketPriority
    readonly subject: string
    readonly body: string
    readonly idempotencyKey: string
  }
  parseSupportTicketReceipt(raw: unknown): { readonly ok: true; readonly id: string; readonly status: TicketStatus } | { readonly ok: false }
  parseSupportTicketListResponse(raw: unknown):
    | {
        readonly ok: true
        readonly items: readonly {
          readonly id: string
          readonly subject?: string
          readonly category?: TicketCategory
          readonly priority?: TicketPriority
          readonly status: TicketStatus
          readonly firstResponseDueAt: string | null
          readonly firstRespondedAt: string | null
        }[]
      }
    | { readonly ok: false }
  parseSupportTicketProgressResponse(raw: unknown):
    | {
        readonly ok: true
        readonly status: TicketStatus
        readonly firstResponseDueAt: string | null
        readonly firstRespondedAt: string | null
      }
    | { readonly ok: false }
  buildTicketTimelineSteps(ticket: {
    readonly status: TicketStatus
    readonly firstResponseDueAt: string | null
    readonly firstRespondedAt: string | null
  }): readonly TicketTimelineStep[]
}

async function loadHelpModule<T>(relFile: string): Promise<T> {
  const abs = resolve(HELP_DIR, relFile)
  if (!existsSync(abs)) {
    throw new Error(`Missing required module: apps/admin/src/app/help/${relFile}`)
  }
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

function setTextControlValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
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

async function flushAsync(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
  })
}

interface MockHelpApiOptions {
  readonly locale?: HelpLocale
  readonly guidesResponse?: (context: string | null, init?: RequestInit) => Response | Promise<Response>
  readonly changelogResponse?: (init?: RequestInit) => Response | Promise<Response>
  readonly ticketsListResponse?: (init?: RequestInit) => Response | Promise<Response>
  readonly ticketCreateResponse?: (body: unknown, init?: RequestInit) => Response | Promise<Response>
  readonly ticketStatusResponse?: (ticketId: string, init?: RequestInit) => Response | Promise<Response>
}

function createHelpFetchMock(opts: MockHelpApiOptions = {}) {
  const activeLang: HelpLocale = opts.locale ?? 'zh-CN'

  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const parsedUrl = new URL(rawUrl, 'http://localhost')
    const pathname = parsedUrl.pathname
    const method = (init?.method ?? 'GET').toUpperCase()

    if (pathname === '/api/help/guides' && method === 'GET') {
      const context = parsedUrl.searchParams.get('context')
      if (opts.guidesResponse) return opts.guidesResponse(context, init)
      if (context === 'task:bind_domain') {
        return jsonResponse({
          locale: activeLang,
          items: [
            {
              slug: 'bind-domain-txt',
              title: activeLang === 'en' ? 'Custom domain DNS TXT verification' : '自定义域名 DNS TXT 解析验证指南',
              bodyMd:
                activeLang === 'en'
                  ? `Add the TXT host record at your registrar (internal node ${EMBEDDED_INTERNAL_UUID}) and wait for propagation.`
                  : `在域名服务商添加 TXT 主机记录（内部节点 ${EMBEDDED_INTERNAL_UUID}），等待解析生效。`,
              publishedAt: '2026-12-10T08:30:00.000Z',
            },
            {
              slug: 'domain-ssl-caa',
              title: activeLang === 'en' ? 'SSL certificate CAA troubleshooting' : 'HTTPS 证书 CAA 拦截排查步骤',
              bodyMd:
                activeLang === 'en'
                  ? 'Verify CAA records allow Let’s Encrypt issuance without <b>unsafe html</b>.'
                  : '确认域名 CAA 记录允许证书机构签发，且正文中 <b>标签仅作纯文本</b> 展示。',
              publishedAt: '2026-12-08T11:00:00.000Z',
            },
          ],
        })
      }
      return jsonResponse({
        locale: activeLang,
        items: [
          {
            slug: 'workspace-roles-guide',
            title: activeLang === 'en' ? 'Team roles and seat permissions' : '团队成员角色与席位权限说明',
            bodyMd:
              activeLang === 'en'
                ? 'Owners and admins can invite teammates, configure domains, and open support tickets.'
                : '企业所有者与管理员可邀请成员、配置站点域名并提交技术支持工单。',
            publishedAt: '2026-12-12T09:15:00.000Z',
          },
          {
            slug: 'account-2fa-recovery',
            title: activeLang === 'en' ? 'Two-factor authentication recovery' : '两步验证登录与备用恢复码指引',
            bodyMd:
              activeLang === 'en'
                ? 'Store backup codes offline before resetting an authenticator device.'
                : '更换验证器设备前请离线保存备用恢复码，必要时联系企业所有者协助核验。',
            publishedAt: '2026-12-05T14:20:00.000Z',
          },
        ],
      })
    }

    if (pathname === '/api/changelog' && method === 'GET') {
      if (opts.changelogResponse) return opts.changelogResponse(init)
      return jsonResponse({
        locale: activeLang,
        items: [
          {
            slug: 'feat-v2-4-0-quote-sync',
            title: activeLang === 'en' ? '[Feature] v2.4.0 Multi-currency quote export' : '[新增] v2.4.0 多币种报价单导出与审批联动',
            bodyMd:
              activeLang === 'en'
                ? `Added FOB/CIF tiered quote sheet export (trace ${EMBEDDED_INTERNAL_UUID}) and instant preview.`
                : `支持 FOB/CIF 阶梯报价表导出（追踪码 ${EMBEDDED_INTERNAL_UUID}）与即时预览。`,
            publishedAt: '2026-12-14T10:00:00.000Z',
          },
          {
            slug: 'fix-v2-3-8-dns-check',
            title: activeLang === 'en' ? '[Fix] v2.3.8 Domain CNAME preflight timeout' : '[修复] v2.3.8 域名 CNAME 预检超时提示优化',
            bodyMd:
              activeLang === 'en'
                ? 'Improved DNS resolver retry handling without rendering <script>alert(1)</script> tags.'
                : '优化全球权威 DNS 递归查询重试提示，原文 <script>alert(1)</script> 按纯文本安全呈现。',
            publishedAt: '2026-12-09T06:45:00.000Z',
          },
        ],
      })
    }

    if (pathname === '/api/support/tickets' && method === 'GET') {
      if (opts.ticketsListResponse) return opts.ticketsListResponse(init)
      return jsonResponse({
        items: [
          {
            id: TICKET_UUID_1,
            subject:
              activeLang === 'en' ? `SSL issuance delayed on main site (${EMBEDDED_INTERNAL_UUID})` : `主站 SSL 证书签发延迟排查（${EMBEDDED_INTERNAL_UUID}）`,
            category: 'SITE',
            priority: 'HIGH',
            status: 'OPEN',
            firstResponseDueAt: null,
            firstRespondedAt: null,
          },
        ],
      })
    }

    if (pathname === '/api/support/tickets' && method === 'POST') {
      const parsedBody: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null
      if (opts.ticketCreateResponse) return opts.ticketCreateResponse(parsedBody, init)
      return jsonResponse({ id: TICKET_UUID_2, status: 'OPEN' }, 201)
    }

    const statusMatch = /^\/api\/support\/tickets\/([^/]+)\/status$/.exec(pathname)
    if (statusMatch?.[1] && method === 'GET') {
      const ticketId = decodeURIComponent(statusMatch[1])
      if (opts.ticketStatusResponse) return opts.ticketStatusResponse(ticketId, init)
      return jsonResponse({
        status: 'WAITING_CUSTOMER',
        firstResponseDueAt: '2026-12-16T08:00:00.000Z',
        firstRespondedAt: '2026-12-15T15:10:00.000Z',
      })
    }

    return jsonResponse({ code: 'not_found' }, 404)
  })
}

describe('ADM-HELP-CHANGELOG-SUPPORT-UI · 纯领域模型、文件边界、Tokens v2 与双语卫生契约', () => {
  it('1. 路由与模块化文件齐全、模型严守 RSC 纯函数边界、零硬编码色值且双语 JSON 100% 键对齐零中文残留', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'help-changelog-support-model.ts',
      'help-workbench.tsx',
      'help-guides-section.tsx',
      'changelog-feed-section.tsx',
      'support-tickets-section.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]

    for (const rel of requiredFiles) {
      const abs = join(HELP_DIR, rel)
      expect(existsSync(abs), `缺少必需文件 apps/admin/src/app/help/${rel}`).toBe(true)
    }

    const modelSrc = readFileSync(join(HELP_DIR, 'help-changelog-support-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const pageSrc = readFileSync(join(HELP_DIR, 'page.tsx'), 'utf8')
    expect(pageSrc).toContain('requireSession')
    expect(pageSrc).toContain('AppShell')

    const errorSrc = readFileSync(join(HELP_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const allFiles = collectFiles(HELP_DIR).filter((f) => /\.(ts|tsx|json)$/.test(f))
    expect(allFiles.length).toBeGreaterThanOrEqual(10)
    for (const file of allFiles) {
      const content = readFileSync(file, 'utf8')
      expect(content, `${file} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${file} 禁止硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(content, `${file} 禁止任意像素/rem 字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      if (/\.(ts|tsx)$/.test(file)) {
        expect(content, `${file} 禁止非 Tokens v2 原生 Tailwind 调色板类`).not.toMatch(
          /\b(?:bg|text|border|ring)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/,
        )
      }
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(HELP_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(HELP_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    const forbiddenCopyRe = /\b(?:UI-DK-21|UI-AU-12|D29|D48|OG03|A7-01|A7-02|L09|L12|R3|I1|O11|prototype|mock)\b|模拟|原型|演示|演练|写死假数|虚构成功率/i

    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `zh-CN 空文案: ${k}`).not.toBe('')
      expect(v, `zh-CN 泄露内部编号或原型口吻: ${k}`).not.toMatch(forbiddenCopyRe)
    }
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `en 空文案: ${k}`).not.toBe('')
      expect(v, `en 残留中文或全角标点: ${k}`).not.toMatch(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/)
      expect(v, `en 泄露内部编号或原型口吻: ${k}`).not.toMatch(forbiddenCopyRe)
    }
  })

  it('2. 领域模型纯函数：指南解析与关键词/分类过滤、更新日志元数据与异常拦截、工单五键严格载荷、时间线四阶段演进及 UUID 脱敏', async () => {
    const model = await loadHelpModule<HelpModelModule>('help-changelog-support-model.ts')

    expect(model.HELP_GUIDE_CATEGORIES.length).toBeGreaterThanOrEqual(6)
    for (const cat of model.HELP_GUIDE_CATEGORIES) {
      expect(model.isValidHelpContextKey(cat), `分类上下文键不合法: ${cat}`).toBe(true)
    }
    expect(model.isValidHelpContextKey('invalid-context')).toBe(false)
    expect(model.isValidHelpContextKey('')).toBe(false)

    // 内部 UUID 剥离与工单短参考号生成
    const stripped = model.stripInternalUuids(`Node ${TICKET_UUID_1} linked to ${EMBEDDED_INTERNAL_UUID}`)
    expect(stripped).not.toContain(TICKET_UUID_1)
    expect(stripped).not.toContain(EMBEDDED_INTERNAL_UUID)

    const refCode = model.formatTicketReferenceCode(TICKET_UUID_1, 1)
    expect(refCode).not.toContain(TICKET_UUID_1)
    expect(refCode).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
    expect(refCode.length).toBeGreaterThanOrEqual(6)

    // 指南解析与关键词 + 分类过滤
    const parsedGuides = model.parseHelpGuidesResponse(
      {
        locale: 'en',
        items: [
          {
            slug: 'dns-txt-setup',
            title: 'Configure DNS TXT Record',
            bodyMd: `Verify ownership for ${EMBEDDED_INTERNAL_UUID}`,
            publishedAt: '2026-12-10T08:00:00.000Z',
          },
          {
            slug: 'ssl-renew-auto',
            title: 'Automatic SSL Certificate Renewal',
            bodyMd: 'Certificates renew 30 days prior to expiration.',
            publishedAt: '2026-12-09T08:00:00.000Z',
          },
        ],
      },
      'en',
      'task:bind_domain',
    )
    expect(parsedGuides.ok).toBe(true)
    if (!parsedGuides.ok) return
    expect(parsedGuides.items[0]?.bodyMd).not.toContain(EMBEDDED_INTERNAL_UUID)

    const mixedGuides: HelpGuideEntry[] = [
      ...parsedGuides.items,
      {
        slug: 'quote-currency',
        title: 'Multi-currency Quote Templates',
        bodyMd: 'Set FOB and CIF pricing tiers.',
        publishedAt: '2026-12-08T08:00:00.000Z',
        categoryKey: 'task:connect_payments',
      },
    ]
    expect(model.filterHelpGuides(mixedGuides, { query: 'dns txt', category: 'ALL' }).map((g) => g.slug)).toEqual(['dns-txt-setup'])
    expect(model.filterHelpGuides(mixedGuides, { query: '', category: 'task:connect_payments' }).map((g) => g.slug)).toEqual(['quote-currency'])
    expect(model.filterHelpGuides(mixedGuides, { query: 'non-existent-xyz', category: 'ALL' })).toHaveLength(0)

    // 语种不匹配或非法日历日期（2023-02-29）必须拒绝
    expect(model.parseHelpGuidesResponse({ locale: 'zh-CN', items: [] }, 'en').ok).toBe(false)
    expect(
      model.parseChangelogResponse(
        {
          locale: 'en',
          items: [{ slug: 'bad-date', title: 'Bad date', bodyMd: 'x', publishedAt: '2023-02-29T05:30:00.000Z' }],
        },
        'en',
      ).ok,
    ).toBe(false)

    // 更新日志版本号与分类提取、筛选及 >50 条拦截
    const parsedChangelog = model.parseChangelogResponse(
      {
        locale: 'en',
        items: [
          {
            slug: 'feat-v2-5-0-inquiry-ai',
            title: '[Feature] v2.5.0 Smart inquiry routing',
            bodyMd: `Routing improvements (${EMBEDDED_INTERNAL_UUID}).`,
            publishedAt: '2026-12-15T01:00:00.000Z',
          },
          {
            slug: 'sec-2026-12-session-hardening',
            title: '[Security] Session cookie rotation hardening',
            bodyMd: 'Strict SameSite attributes.',
            publishedAt: '2026-12-11T04:00:00.000Z',
          },
        ],
      },
      'en',
    )
    expect(parsedChangelog.ok).toBe(true)
    if (!parsedChangelog.ok) return
    expect(parsedChangelog.items[0]?.version).toBe('v2.5.0')
    expect(parsedChangelog.items[0]?.category).toBe('feature')
    expect(parsedChangelog.items[0]?.bodyMd).not.toContain(EMBEDDED_INTERNAL_UUID)
    expect(parsedChangelog.items[1]?.category).toBe('security')
    expect(model.filterChangelogEntries(parsedChangelog.items, 'security').map((i) => i.slug)).toEqual(['sec-2026-12-session-hardening'])

    const oversizedItems = Array.from({ length: 51 }, (_, idx) => ({
      slug: `release-${idx}`,
      title: `Release ${idx}`,
      bodyMd: 'Notes',
      publishedAt: '2026-12-10T00:00:00.000Z',
    }))
    expect(model.parseChangelogResponse({ locale: 'en', items: oversizedItems }, 'en').ok).toBe(false)

    // 工单校验、五键严格载荷与脱敏
    expect(model.validateSupportTicketDraft({ category: 'GENERAL', priority: 'NORMAL', subject: '   ', body: '' }).valid).toBe(false)
    expect(
      model.validateSupportTicketDraft({
        category: 'SITE',
        priority: 'HIGH',
        subject: 'a'.repeat(201),
        body: 'Valid description',
      }).errors.subject,
    ).toBeTruthy()
    expect(
      model.validateSupportTicketDraft({
        category: 'SITE',
        priority: 'NORMAL',
        subject: 'SSL check',
        body: 'Domain SSL pending verification.',
      }).valid,
    ).toBe(true)

    const payload = model.buildSupportTicketCreatePayload({
      category: 'SITE',
      priority: 'HIGH',
      subject: '  Domain SSL pending  ',
      body: '  Reach ops@merchant.example or Bearer secret-token-value-12345  ',
      idempotencyKey: 'idem-key-001',
      redactSensitive: true,
    })
    expect(Object.keys(payload).sort()).toEqual(['body', 'category', 'idempotencyKey', 'priority', 'subject'])
    expect(payload.subject).toBe('Domain SSL pending')
    expect(payload.body).not.toContain('ops@merchant.example')
    expect(payload.body).not.toContain('secret-token-value-12345')
    expect(payload.body).toContain('[REDACTED_EMAIL]')
    expect(payload.body).toContain('[REDACTED_CREDENTIAL]')

    // 工单状态四阶段时间线演进
    const openSteps = model.buildTicketTimelineSteps({ status: 'OPEN', firstResponseDueAt: null, firstRespondedAt: null })
    expect(openSteps.map((s) => s.key)).toEqual(['submitted', 'first_response', 'waiting_customer', 'resolved'])
    expect(openSteps.find((s) => s.key === 'submitted')?.state).toBe('current')
    expect(openSteps.every((s) => s.timestamp === null)).toBe(true)

    const waitingSteps = model.buildTicketTimelineSteps({
      status: 'WAITING_CUSTOMER',
      firstResponseDueAt: '2026-12-16T08:00:00.000Z',
      firstRespondedAt: '2026-12-15T14:00:00.000Z',
    })
    expect(waitingSteps.find((s) => s.key === 'submitted')?.state).toBe('completed')
    expect(waitingSteps.find((s) => s.key === 'first_response')?.state).toBe('completed')
    expect(waitingSteps.find((s) => s.key === 'waiting_customer')?.state).toBe('current')
    expect(waitingSteps.find((s) => s.key === 'resolved')?.state).toBe('upcoming')

    const closedSteps = model.buildTicketTimelineSteps({
      status: 'CLOSED',
      firstResponseDueAt: '2026-12-16T08:00:00.000Z',
      firstRespondedAt: '2026-12-15T14:00:00.000Z',
    })
    expect(closedSteps.every((s) => s.state === 'completed')).toBe(true)
  })
})

describe('ADM-HELP-CHANGELOG-SUPPORT-UI · /help 真实接口闭环、状态演进与 UI/UX 守卫', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    localeRef.value = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: TENANT_UUID,
      userId: USER_UUID,
    })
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

  async function renderWithIntl(locale: HelpLocale, node: ReactNode): Promise<void> {
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' }, node))
    })
  }

  async function mountHelpPage(locale: HelpLocale): Promise<HTMLElement> {
    localeRef.value = locale
    const pageMod = await loadHelpModule<{ default: () => Promise<ReactElement> }>('page.tsx')
    const pageEl = await pageMod.default()
    await renderWithIntl(locale, pageEl)
    await flushAsync()
    const main = host.querySelector<HTMLElement>('main#main')
    if (!main) throw new Error('Expected main#main landmark')
    return main
  }

  it('1. 未登录会话在服务端 page.tsx 先行拦截，不发起任何客户端 API 请求', async () => {
    const fetchMock = createHelpFetchMock()
    vi.stubGlobal('fetch', fetchMock)
    const redirectErr = Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;replace;/login;307;' })
    requireSessionMock.mockRejectedValueOnce(redirectErr)

    const pageMod = await loadHelpModule<{ default: () => Promise<ReactElement> }>('page.tsx')
    await expect(pageMod.default()).rejects.toThrow('NEXT_REDIRECT')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('2. 帮助指南搜索与分类筛选（UI-DK-21）：no-store 拉取、分类切换、关键词搜索空态工单联动、卡片展开纯文本防 XSS', async () => {
    const guideContexts: Array<{ context: string | null; cache: RequestCache | undefined }> = []
    const baseMock = createHelpFetchMock({ locale: 'zh-CN' })
    const fetchMock = createHelpFetchMock({
      locale: 'zh-CN',
      guidesResponse: (context, init) => {
        guideContexts.push({ context, cache: init?.cache })
        return baseMock(new URL(`/api/help/guides?context=${encodeURIComponent(context ?? '')}`, 'http://localhost'), init)
      },
    })
    vi.stubGlobal('fetch', fetchMock)

    const main = await mountHelpPage('zh-CN')

    // 首屏默认请求合法 context 且显式声明 cache: 'no-store'
    expect(guideContexts).toHaveLength(1)
    expect(guideContexts[0]?.context).toBe('task:account_support')
    expect(guideContexts[0]?.cache).toBe('no-store')
    expect(main.querySelector('article[data-guide-card="workspace-roles-guide"]')).not.toBeNull()

    // 切换分类至域名绑定（task:bind_domain）
    const domainCatBtn = main.querySelector<HTMLButtonElement>('button[data-guide-category="task:bind_domain"]')
    expect(domainCatBtn).not.toBeNull()
    expect(domainCatBtn?.getAttribute('aria-pressed')).toBe('false')
    await act(async () => {
      domainCatBtn?.click()
    })
    await flushAsync()

    expect(domainCatBtn?.getAttribute('aria-pressed')).toBe('true')
    expect(guideContexts[1]).toEqual({ context: 'task:bind_domain', cache: 'no-store' })
    expect(main.querySelector('article[data-guide-card="bind-domain-txt"]')).not.toBeNull()
    expect(main.querySelector('article[data-guide-card="domain-ssl-caa"]')).not.toBeNull()

    // 展开指南详情卡片：验证 aria-expanded 切换、纯文本安全渲染（不把 <b> 解析为 HTML 元素）及工单联动按钮
    const sslToggle = main.querySelector<HTMLButtonElement>('button[data-guide-toggle="domain-ssl-caa"]')
    expect(sslToggle?.getAttribute('aria-expanded')).toBe('false')
    await act(async () => {
      sslToggle?.click()
    })
    expect(sslToggle?.getAttribute('aria-expanded')).toBe('true')
    const sslDetail = main.querySelector<HTMLElement>('[data-guide-detail="domain-ssl-caa"]')
    expect(sslDetail).not.toBeNull()
    expect(sslDetail?.textContent).toContain('<b>标签仅作纯文本</b>')
    expect(sslDetail?.querySelector('b')).toBeNull()

    // 搜索关键词过滤 + 无匹配空态提供提交工单直达入口
    const searchInput = main.querySelector<HTMLInputElement>('search input[type="search"][name="guideQuery"]')
    expect(searchInput).not.toBeNull()
    if (!searchInput) return

    await act(async () => {
      setTextControlValue(searchInput, 'TXT')
    })
    expect(main.querySelector('article[data-guide-card="bind-domain-txt"]')).not.toBeNull()
    expect(main.querySelector('article[data-guide-card="domain-ssl-caa"]')).toBeNull()

    await act(async () => {
      setTextControlValue(searchInput, 'unmatched-guide-keyword-999')
    })
    expect(main.querySelectorAll('article[data-guide-card]')).toHaveLength(0)
    const emptyOpenTicketBtn = main.querySelector<HTMLButtonElement>('button[data-action="empty-guides-open-ticket"]')
    expect(emptyOpenTicketBtn).not.toBeNull()
    await act(async () => {
      emptyOpenTicketBtn?.click()
    })
    expect(document.activeElement).toBe(main.querySelector('input[name="subject"]'))
  })

  it('3. 产品更新日志流（UI-DK-21）：版本号/UTC 日期/分类徽标展示、分类筛选、原文安全折叠展开及 503 独立降级重试', async () => {
    let changelogShouldFail = true
    const baseMock = createHelpFetchMock({ locale: 'en' })
    const fetchMock = createHelpFetchMock({
      locale: 'en',
      changelogResponse: (init) => {
        expect(init?.cache).toBe('no-store')
        if (changelogShouldFail) {
          return jsonResponse({ error: 'unavailable', detail: 'private-changelog-db-timeout' }, 503)
        }
        return baseMock(new URL('/api/changelog', 'http://localhost'), init)
      },
    })
    vi.stubGlobal('fetch', fetchMock)

    const main = await mountHelpPage('en')

    // 更新日志 503 独立降级：不泄露内部 detail，且不影响指南与工单区块正常渲染
    expect(main.textContent).not.toContain('private-changelog-db-timeout')
    expect(main.querySelector('article[data-guide-card="workspace-roles-guide"]')).not.toBeNull()
    const retryChangelogBtn = main.querySelector<HTMLButtonElement>('button[data-retry-source="changelog"]')
    expect(retryChangelogBtn).not.toBeNull()

    changelogShouldFail = false
    await act(async () => {
      retryChangelogBtn?.click()
    })
    await flushAsync()

    const featCard = main.querySelector<HTMLElement>('article[data-changelog-slug="feat-v2-4-0-quote-sync"]')
    const fixCard = main.querySelector<HTMLElement>('article[data-changelog-slug="fix-v2-3-8-dns-check"]')
    expect(featCard).not.toBeNull()
    expect(fixCard).not.toBeNull()
    expect(featCard?.querySelector('[data-changelog-version]')?.textContent).toContain('v2.4.0')
    expect(featCard?.querySelector('[data-changelog-category="feature"]')).not.toBeNull()
    expect(featCard?.querySelector('time')?.getAttribute('datetime')).toBe('2026-12-14T10:00:00.000Z')
    expect(featCard?.querySelector('time')?.textContent).toContain('UTC')

    // 展开修复条目原文：验证 <script> 仅作为纯文本展示
    const fixToggle = main.querySelector<HTMLButtonElement>('button[data-changelog-toggle="fix-v2-3-8-dns-check"]')
    expect(fixToggle?.getAttribute('aria-expanded')).toBe('false')
    await act(async () => {
      fixToggle?.click()
    })
    expect(fixToggle?.getAttribute('aria-expanded')).toBe('true')
    const fixBody = main.querySelector<HTMLElement>('[data-changelog-body="fix-v2-3-8-dns-check"]')
    expect(fixBody?.textContent).toContain('<script>alert(1)</script>')
    expect(fixBody?.querySelector('script')).toBeNull()

    // 按分类筛选更新日志
    const featureFilterBtn = main.querySelector<HTMLButtonElement>('button[data-changelog-filter="feature"]')
    await act(async () => {
      featureFilterBtn?.click()
    })
    expect(main.querySelector('article[data-changelog-slug="feat-v2-4-0-quote-sync"]')).not.toBeNull()
    expect(main.querySelector('article[data-changelog-slug="fix-v2-3-8-dns-check"]')).toBeNull()
  })

  it('4. 支持工单创建与状态追踪（UI-AU-12）：表单校验、D48 脱敏与幂等重试、四阶段状态时间线演进、跨成员 404 隔离及零内部 UUID 泄漏', async () => {
    const postedPayloads: Array<Record<string, unknown>> = []
    let postFailOnce = true
    let statusPhase: 'WAITING_CUSTOMER' | 'RESOLVED' | 'CLOSED' | 'NOT_FOUND_404' = 'WAITING_CUSTOMER'

    const fetchMock = createHelpFetchMock({
      locale: 'zh-CN',
      ticketsListResponse: () => jsonResponse({ code: 'method_not_allowed' }, 405),
      ticketCreateResponse: (body) => {
        postedPayloads.push((body ?? {}) as Record<string, unknown>)
        if (postFailOnce) {
          postFailOnce = false
          return jsonResponse({ code: 'external_unavailable', detail: 'private-ticket-pg-err' }, 503)
        }
        return jsonResponse({ id: TICKET_UUID_2, status: 'OPEN' }, 201)
      },
      ticketStatusResponse: (ticketId) => {
        if (statusPhase === 'NOT_FOUND_404') {
          return jsonResponse({ code: 'not_found' }, 404)
        }
        if (ticketId === TICKET_UUID_3) {
          return jsonResponse({
            status: 'CLOSED',
            firstResponseDueAt: '2026-12-15T10:00:00.000Z',
            firstRespondedAt: '2026-12-15T09:20:00.000Z',
          })
        }
        return jsonResponse({
          status: statusPhase,
          firstResponseDueAt: '2026-12-16T08:00:00.000Z',
          firstRespondedAt: '2026-12-15T15:10:00.000Z',
        })
      },
    })
    vi.stubGlobal('fetch', fetchMock)

    const main = await mountHelpPage('zh-CN')

    // GET /api/support/tickets 返回 405 时诚实展示历史列表未接入提示
    expect(main.querySelector('[data-tickets-list-state="unwired"]')).not.toBeNull()

    const createForm = main.querySelector<HTMLFormElement>('form[data-ticket-create-form]')
    const subjectInput = createForm?.querySelector<HTMLInputElement>('input[name="subject"]')
    const bodyTextarea = createForm?.querySelector<HTMLTextAreaElement>('textarea[name="body"]')
    const siteRadio = createForm?.querySelector<HTMLInputElement>('input[type="radio"][name="category"][value="SITE"]')
    expect(createForm).not.toBeNull()
    expect(subjectInput).not.toBeNull()
    expect(bodyTextarea).not.toBeNull()
    expect(siteRadio).not.toBeNull()
    if (!createForm || !subjectInput || !bodyTextarea || !siteRadio) return

    // 空提交拦截：不发 POST，设置 aria-invalid="true" 并聚焦首个非法控件
    await act(async () => {
      createForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(postedPayloads).toHaveLength(0)
    expect(subjectInput.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(subjectInput)

    // 填写含敏感邮箱与凭据的工单正文，核验 D48 实时脱敏预览高亮
    await act(async () => {
      siteRadio.click()
      setTextControlValue(subjectInput, '独立站 SSL 证书验证超时咨询')
      setTextControlValue(bodyTextarea, '请联系管理员 owner@export-factory.example 或核对 Bearer live-secret-token-998877。')
    })
    expect(subjectInput.getAttribute('aria-invalid')).toBe('false')
    const redactionPreview = main.querySelector<HTMLElement>('[data-redaction-preview]')
    expect(redactionPreview).not.toBeNull()
    expect(redactionPreview?.querySelector('mark[data-redaction-kind="email"]')?.textContent).toBe('owner@export-factory.example')
    expect(redactionPreview?.querySelector('mark[data-redaction-kind="credential"]')?.textContent).toContain('live-secret-token-998877')

    // 第一次提交遇 503：保留草稿、不泄露内部错误；原草稿重试必须复用相同 idempotencyKey
    await act(async () => {
      createForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushAsync()

    expect(postedPayloads).toHaveLength(1)
    expect(main.textContent).not.toContain('private-ticket-pg-err')
    expect(subjectInput.value).toBe('独立站 SSL 证书验证超时咨询')

    await act(async () => {
      createForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushAsync()

    expect(postedPayloads).toHaveLength(2)
    expect(postedPayloads[1]?.idempotencyKey).toBe(postedPayloads[0]?.idempotencyKey)
    expect(Object.keys(postedPayloads[1] ?? {}).sort()).toEqual(['body', 'category', 'idempotencyKey', 'priority', 'subject'])
    expect(String(postedPayloads[1]?.body ?? '')).toContain('[REDACTED_EMAIL]')
    expect(String(postedPayloads[1]?.body ?? '')).toContain('[REDACTED_CREDENTIAL]')
    expect(String(postedPayloads[1]?.body ?? '')).not.toContain('owner@export-factory.example')

    // 工单已进入追踪卡片：初始状态 OPEN（双空时钟零 <time>），且 DOM 绝不泄露原始 TICKET_UUID_2
    let trackedCard = main.querySelector<HTMLElement>('article[data-tracked-ticket-card]')
    expect(trackedCard).not.toBeNull()
    expect(trackedCard?.getAttribute('data-ticket-status')).toBe('OPEN')
    expect(trackedCard?.querySelector('ol[data-ticket-timeline]')?.querySelectorAll('time')).toHaveLength(0)
    expect(main.innerHTML).not.toContain(TICKET_UUID_2)

    // 手动刷新状态演进：OPEN -> WAITING_CUSTOMER -> RESOLVED
    const refreshBtn = trackedCard?.querySelector<HTMLButtonElement>('button[data-action="refresh-ticket-status"]')
    expect(refreshBtn).not.toBeNull()
    await act(async () => {
      refreshBtn?.click()
    })
    await flushAsync()

    trackedCard = main.querySelector<HTMLElement>('article[data-tracked-ticket-card]')
    expect(trackedCard?.getAttribute('data-ticket-status')).toBe('WAITING_CUSTOMER')
    expect(trackedCard?.querySelector('ol[data-ticket-timeline]')?.querySelectorAll('time')).toHaveLength(2)

    statusPhase = 'RESOLVED'
    await act(async () => {
      trackedCard?.querySelector<HTMLButtonElement>('button[data-action="refresh-ticket-status"]')?.click()
    })
    await flushAsync()
    expect(main.querySelector('article[data-tracked-ticket-card]')?.getAttribute('data-ticket-status')).toBe('RESOLVED')

    // 按工单号查询 CLOSED 工单：查询成功后清空输入框，确保 DOM 零原始 UUID 残留
    const lookupForm = main.querySelector<HTMLFormElement>('form[data-ticket-lookup-form]')
    const lookupInput = lookupForm?.querySelector<HTMLInputElement>('input[name="ticketId"]')
    expect(lookupForm).not.toBeNull()
    expect(lookupInput).not.toBeNull()
    if (!lookupForm || !lookupInput) return

    await act(async () => {
      setTextControlValue(lookupInput, TICKET_UUID_3)
    })
    await act(async () => {
      lookupForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushAsync()

    expect(lookupInput.value).toBe('')
    expect(main.querySelector('article[data-tracked-ticket-card][data-ticket-status="CLOSED"]')).not.toBeNull()
    expect(main.innerHTML).not.toContain(TICKET_UUID_3)

    // 跨成员 404 权限隔离：刷新返回 404 时立即移除该工单卡片，绝不残留工单主题
    statusPhase = 'NOT_FOUND_404'
    const resolvedCardRefresh = main
      .querySelector('article[data-tracked-ticket-card][data-ticket-status="RESOLVED"]')
      ?.querySelector<HTMLButtonElement>('button[data-action="refresh-ticket-status"]')
    await act(async () => {
      resolvedCardRefresh?.click()
    })
    await flushAsync()

    expect(main.querySelector('article[data-tracked-ticket-card][data-ticket-status="RESOLVED"]')).toBeNull()
    expect(main.textContent).not.toContain('独立站 SSL 证书验证超时咨询')
    expect(main.querySelector('[data-ticket-isolation-alert]')?.getAttribute('data-error-kind')).toBe('not_found')
  })

  it('5. 全页面零内部 UUID 泄漏、唯一 H1、全交互控件 min-h-11、无障碍标签齐全、英文零中文及 loading/error 路由边界合规', async () => {
    const fetchMock = createHelpFetchMock({ locale: 'en' })
    vi.stubGlobal('fetch', fetchMock)

    const main = await mountHelpPage('en')

    // 唯一 H1 与英文零中文残留
    expect(main.querySelectorAll('h1')).toHaveLength(1)
    expect(main.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    // 全 DOM（含 data-* / id / textContent）绝不出现任何原始内部 UUID
    for (const secretUuid of [TENANT_UUID, USER_UUID, TICKET_UUID_1, TICKET_UUID_2, TICKET_UUID_3, EMBEDDED_INTERNAL_UUID]) {
      expect(main.innerHTML).not.toContain(secretUuid)
    }
    expect(main.innerHTML).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)

    // 全部交互控件满足 min-h-11（>=44px）
    const interactiveEls = main.querySelectorAll<HTMLElement>('button, a, select, textarea, input:not([type="checkbox"]):not([type="radio"])')
    expect(interactiveEls.length).toBeGreaterThan(10)
    for (const el of interactiveEls) {
      expect(el.className, `控件缺少 min-h-11: ${el.tagName} ${el.textContent?.trim() ?? ''}`).toContain('min-h-11')
    }

    for (const checkOrRadio of main.querySelectorAll<HTMLInputElement>('input[type="checkbox"], input[type="radio"]')) {
      const wrapperLabel = checkOrRadio.closest('label')
      expect(wrapperLabel?.className ?? '', `单选/复选触控容器缺少 min-h-11: ${checkOrRadio.name}`).toContain('min-h-11')
    }

    for (const field of main.querySelectorAll<HTMLElement>('input, textarea, select')) {
      const id = field.getAttribute('id')
      const hasForLabel = Boolean(id && main.querySelector(`label[for="${CSS.escape(id)}"]`))
      const hasWrapLabel = Boolean(field.closest('label'))
      const hasAria = Boolean(field.getAttribute('aria-label') || field.getAttribute('aria-labelledby'))
      expect(hasForLabel || hasWrapLabel || hasAria, `表单控件缺少无障碍标签: ${field.outerHTML}`).toBe(true)
    }

    // loading.tsx 与 error.tsx 路由边界契约
    const loadingMod = await loadHelpModule<{ default: ComponentType }>('loading.tsx')
    await renderWithIntl('en', h(loadingMod.default))
    expect(host.querySelector('[data-route-state="loading"]')?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    const errorMod = await loadHelpModule<{
      default: ComponentType<{ error: Error & { digest?: string }; reset: () => void }>
    }>('error.tsx')
    const resetSpy = vi.fn()
    await renderWithIntl('en', h(errorMod.default, { error: new Error('postgres://secret-dsn@internal/db'), reset: resetSpy }))
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent).not.toContain('postgres://secret-dsn')
    const retryRouteBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryRouteBtn?.className).toContain('min-h-11')
    await act(async () => {
      retryRouteBtn?.click()
    })
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })
})
