// @vitest-environment happy-dom
// ADM-AUDIT-LOG-UI 独立验收锁测（J2-03 TDD 先行 · UI-MB-08 / P1）：
// 1. 独占路径与架构边界：apps/admin/src/app/settings/audit/** 齐全（page.tsx、loading.tsx、'use client' error.tsx、无 'use client' 纯 RSC 模型 audit-log-model.ts、audit-log-workbench.tsx、audit-events-view.tsx、messages.zh-CN.json、messages.en.json）；
// 2. Tokens v2、双语对称与文案卫生：零硬编码 hex/rgb/hsl 色值、零原始 Tailwind 色板类、zh-CN/en 键集 100% 对称、英文零中文残留、零内部研发编号与模拟调试字样；
// 3. 路由加载与错误边界：loading.tsx 渲染 aria-busy 骨架屏且支持 motion-reduce，error.tsx 渲染 role="alert" + min-h-11 重试按钮调用 reset() 且零敏感堆栈/凭据泄露；
// 4. 纯领域模型：36 位 UUID 严密脱敏（EVT-XXXXXX / OBJ-XXXXXX / EXP-XXXXXX / WSP-XXXXXX）、动作类别归类、日期范围校验、查询 URL 构建、列表本地过滤与导出回执归一化；
// 5. 页面会话与本地未开通演示守卫：page.tsx 调用 requireSession() + isUnprovisionedLocalDemoSession() -> LocalDemoNotice，正式态接入 AppShell 且全 DOM（textContent / innerHTML）零 36 位 UUID 泄漏；
// 6. 审计事件列表与多维筛选：桌面语义化 <table> + 390px 卡片化防溢出布局（成员、动作、脱敏对象短码、UTC 时间、来源 IP），支持按成员、动作类别、起止日期筛选、倒挂日期拦截、无匹配空态一键清空筛选及手动刷新；
// 7. 完备状态机：403 无权态（明确权限说明与返回设置入口，绝不伪造 0 条空表且不暴露导出入口）、404/501 后端未接通诚实态、503 故障隔离与一键重试恢复；
// 8. OX01 StepUpDialog 二次验证门禁导出：未完成 6 位 TOTP 验证前（打开弹窗、点取消、输错格式）绝不发起 POST /api/audit/exports；验证通过后发起 POST，200/201 展示脱敏导出回执，404/501 展示导出服务尚未接通诚实回执且绝不伪造假 CSV 下载；英文零中文残留且全交互控件满足 min-h-11（>=44px）。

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
const AUDIT_DIR = resolve(HERE, '../src/app/settings/audit')

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const RAW_TENANT_UUID = '11111111-2222-4333-8444-555555555555'
const RAW_USER_UUID = '22222222-3333-4444-8555-666666666666'
const EVENT_1_UUID = 'aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb'
const EVENT_2_UUID = 'cccccccc-2222-4333-8444-dddddddddddd'
const TARGET_RELEASE_UUID = 'eeeeeeee-3333-4444-8555-ffffffffffff'
const TARGET_MEMBER_UUID = '99999999-4444-4555-8666-777777777777'
const EXPORT_JOB_UUID = '88888888-5555-4666-8777-666666666666'

type AuditActionCategory = 'ALL' | 'AUTH' | 'MEMBER' | 'SITE_RELEASE' | 'CATALOG_QUOTE' | 'SETTINGS_SECURITY' | 'EXPORT'
type AuditSpecificCategory = Exclude<AuditActionCategory, 'ALL'>
type AuditViewPhase = 'loading' | 'ready' | 'forbidden' | 'backend_pending' | 'error'

interface AuditFilterState {
  readonly actor: string
  readonly category: AuditActionCategory
  readonly dateFrom: string
  readonly dateTo: string
}

interface AuditEventRecord {
  readonly code: string
  readonly actorName: string
  readonly actorRole: string
  readonly actionKey: string
  readonly actionSummary: string
  readonly category: AuditSpecificCategory
  readonly targetCode: string
  readonly targetType: string
  readonly targetLabel: string
  readonly occurredAt: string
  readonly ipDisplay: string
}

interface AuditExportReceipt {
  readonly exportCode: string
  readonly status: 'READY' | 'QUEUED'
  readonly actorFilter: string
  readonly categoryFilter: AuditActionCategory
  readonly dateFrom: string
  readonly dateTo: string
  readonly requestedAt: string
  readonly recordCount: number | null
}

interface AuditModelModule {
  readonly AUDIT_ACTION_CATEGORIES: readonly AuditActionCategory[]
  readonly DEFAULT_AUDIT_FILTERS: AuditFilterState
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuid: (value: string, fallbackPrefix?: string) => string
  readonly buildWorkspaceRef: (rawTenantId?: string) => string
  readonly formatAuditIpDisplay: (rawIp: string | null | undefined, fallback: string) => string
  readonly classifyAuditActionCategory: (rawAction: string, rawCategory?: unknown) => AuditSpecificCategory
  readonly hasActiveAuditFilters: (filters: AuditFilterState) => boolean
  readonly isAuditDateRangeValid: (filters: Pick<AuditFilterState, 'dateFrom' | 'dateTo'>) => boolean
  readonly buildAuditEventsUrl: (filters: AuditFilterState) => string
  readonly filterAuditEvents: (events: readonly AuditEventRecord[], filters: AuditFilterState) => readonly AuditEventRecord[]
  readonly normalizeAuditEventsPayload: (raw: unknown, fallbackIpLabel: string) => { ok: true; events: readonly AuditEventRecord[] } | { ok: false }
  readonly normalizeAuditExportReceipt: (raw: unknown, filters: AuditFilterState, fallbackNowIso?: string) => AuditExportReceipt
  readonly formatAuditUtcTimestamp: (iso: string | null | undefined, locale: EnabledAdminLocale, fallback: string) => string
}

interface WorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly workspaceRef?: string
  readonly initialEvents?: readonly AuditEventRecord[]
  readonly initialPhase?: AuditViewPhase
  readonly autoFetch?: boolean
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface AuditPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

async function loadAuditModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(AUDIT_DIR, fileName))) as T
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

function setInputValue(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function setSelectValue(el: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

async function flushUi(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

describe('ADM-AUDIT-LOG-UI · /settings/audit 商户审计日志与高敏导出二次验证工作台（UI-MB-08）', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: RAW_TENANT_UUID,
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
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountWithProviders(locale: EnabledAdminLocale, node: ReactNode) {
    const toastProps = { locale, children: node }
    const intlProps = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: h(ToastProvider, toastProps) }
    await act(async () => root.render(h(NextIntlClientProvider, intlProps)))
    await flushUi()
  }

  it('1. 独占路径文件完备、RSC 纯模型无 use client、Tokens v2 零硬编码色值且双语字典 100% 对称', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'audit-log-model.ts',
      'audit-log-workbench.tsx',
      'audit-events-view.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const rel of requiredFiles) {
      expect(existsSync(join(AUDIT_DIR, rel)), `缺少文件 ${rel}`).toBe(true)
    }

    const modelSrc = readFileSync(join(AUDIT_DIR, 'audit-log-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const pageSrc = readFileSync(join(AUDIT_DIR, 'page.tsx'), 'utf8')
    expect(pageSrc).toContain('requireSession')
    expect(pageSrc).toContain('isUnprovisionedLocalDemoSession')
    expect(pageSrc).toContain('LocalDemoNotice')
    expect(pageSrc).toContain('AppShell')

    const errorSrc = readFileSync(join(AUDIT_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const nonTokenPalettePattern =
      /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+\b/
    for (const entry of readdirSync(AUDIT_DIR)) {
      if (!/\.(?:ts|tsx|json)$/.test(entry)) continue
      const rawContent = readFileSync(join(AUDIT_DIR, entry), 'utf8')
      const codeOnly = entry.endsWith('.json') ? rawContent : stripComments(rawContent)
      expect(codeOnly, `${entry} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(codeOnly, `${entry} 禁止 rgb/hsl 硬编码色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(codeOnly, `${entry} 禁止非 Tokens v2 原始色板类`).not.toMatch(nonTokenPalettePattern)
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(AUDIT_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(AUDIT_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThanOrEqual(45)

    const forbiddenLeak = /\b(?:UI-MB-08|M06|OX01|D20|ADM-AUDIT-LOG-UI|A2-08|R1|R2|R3)\b|原型|模拟|假数据|不展示写死假数|prototype|dummy/i
    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN#${key} 不可为空`).not.toBe('')
      expect(val, `zh-CN#${key} 禁止泄露内部代号或调试字样`).not.toMatch(forbiddenLeak)
    }
    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en#${key} 不可为空`).not.toBe('')
      expect(val, `en#${key} 英文文案不可残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(val, `en#${key} 禁止泄露内部代号或调试字样`).not.toMatch(forbiddenLeak)
    }
  })

  it.each(['zh-CN', 'en'] as const)('2. %s · loading.tsx 与 error.tsx 路由边界满足无障碍、重试闭环与零敏感堆栈泄露', async (locale) => {
    const loadingMod = await loadAuditModule<{ default: ComponentType }>('loading.tsx')
    await mountWithProviders(locale, h(loadingMod.default))

    const loadingEl = host.querySelector<HTMLElement>('[data-route-state="loading"]')
    expect(loadingEl).not.toBeNull()
    expect(loadingEl?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    const errorMod = await loadAuditModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')
    const reset = vi.fn()
    const leakyErr = Object.assign(new Error('FATAL postgres://audit_ro:secret@db.internal/audit SELECT * FROM audit_events'), {
      digest: 'DIGEST_AUDIT_500',
      stack: 'Error: internal-frame\n    at /srv/app/audit/query.ts:44:9',
    })
    await mountWithProviders(locale, h(errorMod.default, { error: leakyErr, reset }))

    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('main')).toBeNull()
    const errText = host.textContent ?? ''
    expect(errText).not.toContain('postgres://')
    expect(errText).not.toContain('SELECT * FROM audit_events')
    expect(errText).not.toContain('/srv/app/audit')
    if (locale === 'en') {
      expect(errText).not.toMatch(/[\u4e00-\u9fff]/)
    }

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn).not.toBeNull()
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(reset).toHaveBeenCalledTimes(1)
  })

  it('3. audit-log-model 纯函数严格执行 UUID 脱敏、动作归类、日期范围校验、查询 URL 构建与导出回执归一化', async () => {
    const model = await loadAuditModule<AuditModelModule>('audit-log-model.ts')

    expect(model.containsRawUuid(`target-${TARGET_RELEASE_UUID}`)).toBe(true)
    const redacted = model.redactRawUuid(`Release ${TARGET_RELEASE_UUID}`, 'OBJ')
    expect(model.containsRawUuid(redacted)).toBe(false)
    expect(redacted).toMatch(/OBJ-[A-Z0-9]{6}/)

    const wsRef = model.buildWorkspaceRef(RAW_TENANT_UUID)
    expect(wsRef).toMatch(/^WSP-[A-Z0-9]{6}$/)
    expect(UUID_RE.test(wsRef)).toBe(false)

    expect(model.classifyAuditActionCategory('auth.2fa.enabled')).toBe('AUTH')
    expect(model.classifyAuditActionCategory('member.invited')).toBe('MEMBER')
    expect(model.classifyAuditActionCategory('release.rollback')).toBe('SITE_RELEASE')
    expect(model.classifyAuditActionCategory('quote.sent')).toBe('CATALOG_QUOTE')
    expect(model.classifyAuditActionCategory('audit.exported')).toBe('EXPORT')
    expect(model.classifyAuditActionCategory('kyb.submitted')).toBe('SETTINGS_SECURITY')

    expect(model.hasActiveAuditFilters(model.DEFAULT_AUDIT_FILTERS)).toBe(false)
    expect(model.hasActiveAuditFilters({ ...model.DEFAULT_AUDIT_FILTERS, actor: 'lin@example.com' })).toBe(true)

    expect(model.isAuditDateRangeValid({ dateFrom: '2026-12-01', dateTo: '2026-12-16' })).toBe(true)
    expect(model.isAuditDateRangeValid({ dateFrom: '2026-12-16', dateTo: '2026-12-01' })).toBe(false)

    expect(model.buildAuditEventsUrl(model.DEFAULT_AUDIT_FILTERS)).toBe('/api/audit/events')
    const filteredUrl = model.buildAuditEventsUrl({
      actor: 'lin@example.com',
      category: 'SITE_RELEASE',
      dateFrom: '2026-12-01',
      dateTo: '2026-12-16',
    })
    expect(filteredUrl).toContain('/api/audit/events?')
    expect(filteredUrl).toContain('actor=lin%40example.com')
    expect(filteredUrl).toContain('category=SITE_RELEASE')
    expect(filteredUrl).toContain('from=2026-12-01')
    expect(filteredUrl).toContain('to=2026-12-16')

    const parsed = model.normalizeAuditEventsPayload(
      {
        events: [
          {
            id: EVENT_1_UUID,
            actorName: `Lin Mei (${RAW_USER_UUID})`,
            actorRole: 'owner',
            action: 'release.rollback',
            actionSummary: `Rolled back ${TARGET_RELEASE_UUID}`,
            targetId: TARGET_RELEASE_UUID,
            targetType: 'release',
            targetLabel: `Release ${TARGET_RELEASE_UUID}`,
            occurredAt: '2026-12-16T06:30:00.000Z',
            ipAddress: '203.0.113.42',
          },
          {
            id: EVENT_2_UUID,
            actorName: 'Chen Wei',
            actorRole: 'admin',
            action: 'member.invited',
            targetId: TARGET_MEMBER_UUID,
            targetType: 'member',
            targetLabel: 'sales@acme-export.example',
            occurredAt: '2026-12-10T09:15:00.000Z',
            ipAddress: '',
          },
        ],
      },
      '未记录 IP',
    )
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.events).toHaveLength(2)
      expect(UUID_RE.test(JSON.stringify(parsed.events))).toBe(false)
      expect(parsed.events[0]?.targetCode).toMatch(/^OBJ-[A-Z0-9]{6}$/)
      expect(parsed.events[1]?.ipDisplay).toBe('未记录 IP')

      const byCategory = model.filterAuditEvents(parsed.events, {
        actor: '',
        category: 'SITE_RELEASE',
        dateFrom: '',
        dateTo: '',
      })
      expect(byCategory).toHaveLength(1)
      expect(byCategory[0]?.actionKey).toBe('release.rollback')
    }

    const receipt = model.normalizeAuditExportReceipt(
      {
        exportId: EXPORT_JOB_UUID,
        status: 'READY',
        createdAt: '2026-12-16T07:00:00.000Z',
        recordCount: 18,
      },
      { actor: 'Lin', category: 'SITE_RELEASE', dateFrom: '2026-12-01', dateTo: '2026-12-16' },
    )
    expect(receipt.exportCode).toMatch(/^EXP-[A-Z0-9]{6}$/)
    expect(UUID_RE.test(JSON.stringify(receipt))).toBe(false)
    expect(receipt.recordCount).toBe(18)
  })

  it('4. page.tsx 严格执行 requireSession、LocalDemoNotice 未开通守卫与正式态零 UUID 渲染', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 404 }))
    vi.stubGlobal('fetch', fetchMock)

    const pageMod = await loadAuditModule<AuditPageModule>('page.tsx')

    // 未开通本地演示会话 -> LocalDemoNotice（指向 /onboarding，不渲染工作台）
    demoGuardMock.mockResolvedValueOnce(true)
    const demoPage = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(demoPage.type).toBe(AppShell)
    expect(demoPage.props.current).toBe('/settings/audit')
    const demoShell = await AppShell(demoPage.props)
    await mountWithProviders('zh-CN', demoShell)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(host.querySelector('[data-workbench="audit-log"]')).toBeNull()

    // 正式已开通会话 -> 渲染审计工作台与返回 /settings 链接，且全 DOM 零原始 36 位 UUID 泄漏
    demoGuardMock.mockResolvedValueOnce(false)
    const livePage = await pageMod.default()
    const liveShell = await AppShell(livePage.props)
    await mountWithProviders('zh-CN', liveShell)

    const main = host.querySelector('main#main')
    expect(main).not.toBeNull()
    expect(main?.querySelector('[data-workbench="audit-log"]')).not.toBeNull()
    expect(main?.querySelector('a[href="/settings"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('5. 审计事件列表（语义化表格 + 390px 卡片化）与多维筛选、倒挂日期拦截、无匹配空态一键清空筛选及手动刷新', async () => {
    const requestedUrls: string[] = []
    const sampleEvents = [
      {
        id: EVENT_1_UUID,
        actorName: 'Lin Mei (lin@acme.example)',
        actorRole: 'owner',
        action: 'release.rollback',
        actionSummary: `回滚线上站点发布 ${TARGET_RELEASE_UUID}`,
        targetId: TARGET_RELEASE_UUID,
        targetType: 'release',
        targetLabel: `站点版本 v14 (${TARGET_RELEASE_UUID})`,
        occurredAt: '2026-12-16T06:20:00.000Z',
        ipAddress: '203.0.113.18',
      },
      {
        id: EVENT_2_UUID,
        actorName: 'Chen Wei (chen@acme.example)',
        actorRole: 'admin',
        action: 'member.invited',
        actionSummary: '发送团队成员邀请',
        targetId: TARGET_MEMBER_UUID,
        targetType: 'member',
        targetLabel: 'sales-eu@acme.example',
        occurredAt: '2026-12-12T11:05:00.000Z',
        ipAddress: '198.51.100.*',
      },
    ]

    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
      requestedUrls.push(url)
      if (url.includes('actor=nobody')) {
        return jsonResponse({ events: [] })
      }
      if (url.includes('category=SITE_RELEASE')) {
        return jsonResponse({ events: [sampleEvents[0]] })
      }
      return jsonResponse({ events: sampleEvents })
    })
    vi.stubGlobal('fetch', fetchMock)

    const { AuditLogWorkbench } = await loadAuditModule<{ AuditLogWorkbench: ComponentType<WorkbenchProps> }>('audit-log-workbench.tsx')
    await mountWithProviders('zh-CN', h(AuditLogWorkbench, { locale: 'zh-CN', autoFetch: true }))

    expect(requestedUrls).toEqual(['/api/audit/events'])

    // 验证语义化表格结构 + 移动端响应式卡片类（禁止 min-w-[640px] 等横向强撑死宽）且全 DOM 零 36 位原始 UUID
    const table = host.querySelector<HTMLTableElement>('table[data-slot="audit-events-table"]')
    expect(table).not.toBeNull()
    expect(table?.querySelector('caption')).not.toBeNull()
    expect(table?.querySelectorAll('thead th[scope="col"]').length).toBe(5)
    expect(table?.className).not.toContain('min-w-[')

    const rows = host.querySelectorAll<HTMLTableRowElement>('tr[data-slot="audit-event-row"]')
    expect(rows).toHaveLength(2)
    expect(rows[0]?.querySelector('th[scope="row"][data-col="actor"]')?.textContent).toContain('Lin Mei')
    expect(rows[0]?.querySelector('[data-slot="target-ref-code"]')?.textContent).toMatch(/^OBJ-[A-Z0-9]{6}$/)
    expect(rows[0]?.querySelector('td[data-col="ip"]')?.textContent).toContain('203.0.113.18')
    expect(rows[1]?.querySelector('td[data-col="ip"]')?.textContent).toContain('198.51.100.*')
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)

    const actorInput = host.querySelector<HTMLInputElement>('input[data-field="filter-actor"]')
    const categorySelect = host.querySelector<HTMLSelectElement>('select[data-field="filter-category"]')
    const dateFromInput = host.querySelector<HTMLInputElement>('input[data-field="filter-date-from"]')
    const dateToInput = host.querySelector<HTMLInputElement>('input[data-field="filter-date-to"]')
    const filterForm = host.querySelector<HTMLFormElement>('form[data-slot="audit-filter-form"]')
    expect(actorInput).not.toBeNull()
    expect(categorySelect).not.toBeNull()
    expect(dateFromInput).not.toBeNull()
    expect(dateToInput).not.toBeNull()
    expect(filterForm).not.toBeNull()

    // 起止日期倒挂 -> 显示 role="alert" 拦截，不发无效请求
    await act(async () => {
      if (dateFromInput) setInputValue(dateFromInput, '2026-12-16')
      if (dateToInput) setInputValue(dateToInput, '2026-12-01')
    })
    await act(async () => {
      filterForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(host.querySelector('[data-slot="audit-date-range-error"][role="alert"]')).not.toBeNull()
    expect(requestedUrls).toHaveLength(1)

    // 修正日期并按动作类别 SITE_RELEASE 筛选 -> 携带查询参数请求并渲染 1 条记录
    await act(async () => {
      if (dateFromInput) setInputValue(dateFromInput, '2026-12-01')
      if (dateToInput) setInputValue(dateToInput, '2026-12-16')
      if (categorySelect) setSelectValue(categorySelect, 'SITE_RELEASE')
    })
    await act(async () => {
      filterForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(requestedUrls).toHaveLength(2)
    expect(requestedUrls[1]).toContain('category=SITE_RELEASE')
    expect(requestedUrls[1]).toContain('from=2026-12-01')
    expect(requestedUrls[1]).toContain('to=2026-12-16')
    expect(host.querySelectorAll('tr[data-slot="audit-event-row"]')).toHaveLength(1)

    // 筛选不存在的成员 -> 进入无匹配空态，点击一键清空筛选后恢复全部 2 条记录
    await act(async () => {
      if (actorInput) setInputValue(actorInput, 'nobody')
    })
    await act(async () => {
      filterForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(host.querySelector('[data-slot="audit-empty-filtered"]')).not.toBeNull()
    const clearBtn = host.querySelector<HTMLButtonElement>('button[data-action="clear-filters"]')
    expect(clearBtn).not.toBeNull()
    expect(clearBtn?.className).toContain('min-h-11')

    await act(async () => clearBtn?.click())
    await flushUi()
    expect(requestedUrls[requestedUrls.length - 1]).toBe('/api/audit/events')
    expect(host.querySelectorAll('tr[data-slot="audit-event-row"]')).toHaveLength(2)

    // 点击手动刷新按钮触发最新拉取
    const countBeforeRefresh = requestedUrls.length
    const refreshBtn = host.querySelector<HTMLButtonElement>('button[data-action="refresh-audit"]')
    expect(refreshBtn).not.toBeNull()
    await act(async () => refreshBtn?.click())
    await flushUi()
    expect(requestedUrls.length).toBe(countBeforeRefresh + 1)
  })

  it('6. 完备状态机：403 无权态（绝不伪造 0 条空表且隐藏导出入口）、404 后端未接通诚实态与 503 一键重试恢复', async () => {
    const { AuditLogWorkbench } = await loadAuditModule<{ AuditLogWorkbench: ComponentType<WorkbenchProps> }>('audit-log-workbench.tsx')

    // 场景 A：非所有者 / 管理员访问得 403 -> 渲染明确无权提示与返回 /settings 入口，绝不伪造空表且不暴露导出按钮
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () => jsonResponse({ error: 'FORBIDDEN' }, 403)),
    )
    await mountWithProviders('zh-CN', h(AuditLogWorkbench, { locale: 'zh-CN', autoFetch: true }))

    const forbiddenEl = host.querySelector<HTMLElement>('[data-slot="audit-forbidden-state"][role="alert"]')
    expect(forbiddenEl).not.toBeNull()
    expect(forbiddenEl?.querySelector('a[href="/settings"]')).not.toBeNull()
    expect(host.querySelector('table[data-slot="audit-events-table"]')).toBeNull()
    expect(host.querySelector('[data-slot="audit-empty-initial"]')).toBeNull()
    expect(host.querySelector('[data-slot="audit-empty-filtered"]')).toBeNull()
    expect(host.querySelector('button[data-action="open-export-stepup"]')).toBeNull()

    // 场景 B：后端尚未接通返回 404 -> 渲染诚实未接通提示，绝不伪造空表或假记录
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 404 })),
    )
    await mountWithProviders('zh-CN', h(AuditLogWorkbench, { locale: 'zh-CN', autoFetch: true }))

    expect(host.querySelector('[data-slot="audit-backend-pending"]')).not.toBeNull()
    expect(host.querySelector('table[data-slot="audit-events-table"]')).toBeNull()
    expect(host.querySelector('[data-slot="audit-empty-initial"]')).toBeNull()

    // 场景 C：首次 503 故障 -> 渲染错误提示与重试按钮 -> 点击重试后返回 200 正常恢复
    let attempt = 0
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () => {
        attempt += 1
        if (attempt === 1) {
          return jsonResponse({ error: 'upstream unavailable' }, 503)
        }
        return jsonResponse({
          events: [
            {
              id: EVENT_1_UUID,
              actorName: 'Owner Zhang',
              actorRole: 'owner',
              action: 'auth.2fa.enabled',
              targetId: RAW_USER_UUID,
              targetType: 'account',
              targetLabel: '账号两步验证绑定',
              occurredAt: '2026-12-16T08:00:00.000Z',
              ipAddress: '203.0.113.9',
            },
          ],
        })
      }),
    )
    await mountWithProviders('zh-CN', h(AuditLogWorkbench, { locale: 'zh-CN', autoFetch: true }))

    expect(host.querySelector('[data-slot="audit-load-error"][role="alert"]')).not.toBeNull()
    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-action="retry-events"]')
    expect(retryBtn).not.toBeNull()
    expect(retryBtn?.className).toContain('min-h-11')

    await act(async () => retryBtn?.click())
    await flushUi()
    expect(attempt).toBe(2)
    expect(host.querySelector('[data-slot="audit-load-error"]')).toBeNull()
    expect(host.querySelectorAll('tr[data-slot="audit-event-row"]')).toHaveLength(1)
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
  })

  it('7. OX01 二次验证门禁导出：未通过 6 位 TOTP 验证前绝不发起 POST /api/audit/exports；通过后展示真实脱敏回执，501 诚实告知未接通', async () => {
    const exportCalls: Array<{ url: string; body: unknown; stepUpHeader: string | null }> = []
    let exportStatusMode: 'success' | 'pending' = 'success'

    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (method === 'GET' && url.startsWith('/api/audit/events')) {
        return jsonResponse({
          events: [
            {
              id: EVENT_1_UUID,
              actorName: 'Lin Mei',
              actorRole: 'owner',
              action: 'release.rollback',
              targetId: TARGET_RELEASE_UUID,
              targetType: 'release',
              targetLabel: 'Release v14',
              occurredAt: '2026-12-16T06:20:00.000Z',
              ipAddress: '203.0.113.18',
            },
          ],
        })
      }
      if (method === 'POST' && url === '/api/audit/exports') {
        const headers = new Headers(init?.headers)
        const parsedBody = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null
        exportCalls.push({ url, body: parsedBody, stepUpHeader: headers.get('X-Step-Up-Code') })
        if (exportStatusMode === 'pending') {
          return new Response(null, { status: 501 })
        }
        return jsonResponse(
          {
            exportId: EXPORT_JOB_UUID,
            status: 'READY',
            createdAt: '2026-12-16T07:30:00.000Z',
            recordCount: 1,
          },
          201,
        )
      }
      return new Response(null, { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const { AuditLogWorkbench } = await loadAuditModule<{ AuditLogWorkbench: ComponentType<WorkbenchProps> }>('audit-log-workbench.tsx')
    await mountWithProviders('zh-CN', h(AuditLogWorkbench, { locale: 'zh-CN', autoFetch: true }))

    const exportBtn = host.querySelector<HTMLButtonElement>('button[data-action="open-export-stepup"]')
    expect(exportBtn).not.toBeNull()

    // 第 1 步：点击导出 -> 打开 StepUpDialog 原生 <dialog>，未发任何 POST /api/audit/exports
    await act(async () => exportBtn?.click())
    await flushUi()
    const dlg1 = host.querySelector<HTMLDialogElement>('dialog[open]')
    expect(dlg1).not.toBeNull()
    expect(exportCalls).toHaveLength(0)

    // 第 2 步：点击取消关闭弹窗 -> 依然零 POST
    const cancelBtn = Array.from(dlg1?.querySelectorAll<HTMLButtonElement>('button') ?? []).find((b) => b.type === 'button')
    expect(cancelBtn).not.toBeNull()
    await act(async () => cancelBtn?.click())
    await flushUi()
    expect(exportCalls).toHaveLength(0)

    // 第 3 步：再次打开并提交非法验证码 '12a45' -> 弹窗内 role="alert" 拦截，依然零 POST
    await act(async () => exportBtn?.click())
    await flushUi()
    const dlg2 = host.querySelector<HTMLDialogElement>('dialog[open]')
    const totpInput = dlg2?.querySelector<HTMLInputElement>('input[name="totpCode"]')
    const stepUpForm = dlg2?.querySelector<HTMLFormElement>('form')
    expect(totpInput).not.toBeNull()
    expect(stepUpForm).not.toBeNull()

    await act(async () => {
      if (totpInput) setInputValue(totpInput, '12a45')
      stepUpForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(dlg2?.querySelector('[role="alert"]')).not.toBeNull()
    expect(exportCalls).toHaveLength(0)

    // 第 4 步：输入合法 6 位 TOTP '654321' 提交 -> 发起 POST /api/audit/exports 并展示脱敏导出回执
    await act(async () => {
      if (totpInput) setInputValue(totpInput, '654321')
      stepUpForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(exportCalls).toHaveLength(1)
    expect(exportCalls[0]?.stepUpHeader).toBe('654321')
    const receiptEl = host.querySelector<HTMLElement>('[data-slot="audit-export-receipt"][role="status"]')
    expect(receiptEl).not.toBeNull()
    expect(receiptEl?.textContent).toMatch(/EXP-[A-Z0-9]{6}/)
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)

    // 第 5 步：后端返回 501 未接通 -> 展示“导出服务尚未接通”诚实回执，绝不伪造成功单号或假 CSV 下载
    exportStatusMode = 'pending'
    await act(async () => exportBtn?.click())
    await flushUi()
    const dlg3 = host.querySelector<HTMLDialogElement>('dialog[open]')
    const totpInput3 = dlg3?.querySelector<HTMLInputElement>('input[name="totpCode"]')
    const stepUpForm3 = dlg3?.querySelector<HTMLFormElement>('form')
    await act(async () => {
      if (totpInput3) setInputValue(totpInput3, '888999')
      stepUpForm3?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(exportCalls).toHaveLength(2)
    expect(host.querySelector('[data-slot="audit-export-receipt"]')).toBeNull()
    expect(host.querySelector('[data-slot="audit-export-pending-receipt"][role="status"]')).not.toBeNull()
    expect(host.innerHTML).not.toContain('data:text/csv')
    expect(host.innerHTML).not.toContain('blob:')
  })

  it('8. 英文（en）全链路零中文残留与全工作台交互控件 min-h-11（>=44px）核验', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'POST' && url === '/api/audit/exports') {
          return jsonResponse(
            {
              exportId: EXPORT_JOB_UUID,
              status: 'READY',
              createdAt: '2026-12-16T09:00:00.000Z',
              recordCount: 1,
            },
            201,
          )
        }
        return jsonResponse({
          events: [
            {
              id: EVENT_1_UUID,
              actorName: 'Alex Morgan',
              actorRole: 'owner',
              action: 'quote.sent',
              actionSummary: 'Approved and dispatched quotation',
              targetId: TARGET_RELEASE_UUID,
              targetType: 'quote',
              targetLabel: 'Quotation Q-2026-108',
              occurredAt: '2026-12-16T08:45:00.000Z',
              ipAddress: '198.51.100.24',
            },
          ],
        })
      }),
    )

    const { AuditLogWorkbench } = await loadAuditModule<{ AuditLogWorkbench: ComponentType<WorkbenchProps> }>('audit-log-workbench.tsx')
    await mountWithProviders('en', h(AuditLogWorkbench, { locale: 'en', autoFetch: true }))

    expect(host.textContent ?? '').toContain('Alex Morgan')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(UUID_RE)

    const exportBtn = host.querySelector<HTMLButtonElement>('button[data-action="open-export-stepup"]')
    await act(async () => exportBtn?.click())
    await flushUi()

    const dlg = host.querySelector<HTMLDialogElement>('dialog[open]')
    expect(dlg?.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    const totpInput = dlg?.querySelector<HTMLInputElement>('input[name="totpCode"]')
    const stepUpForm = dlg?.querySelector<HTMLFormElement>('form')
    await act(async () => {
      if (totpInput) setInputValue(totpInput, '123456')
      stepUpForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(host.querySelector('[data-slot="audit-export-receipt"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    const workbench = host.querySelector<HTMLElement>('[data-workbench="audit-log"]')
    expect(workbench).not.toBeNull()
    for (const btn of Array.from(workbench?.querySelectorAll<HTMLButtonElement>('button') ?? [])) {
      expect(btn.className, `按钮缺少 min-h-11：${btn.textContent}`).toContain('min-h-11')
    }
    for (const input of Array.from(workbench?.querySelectorAll<HTMLInputElement>('input') ?? [])) {
      expect(input.className, `输入框缺少 min-h-11：${input.name}`).toContain('min-h-11')
    }
    for (const sel of Array.from(workbench?.querySelectorAll<HTMLSelectElement>('select') ?? [])) {
      expect(sel.className, `下拉框缺少 min-h-11：${sel.name}`).toContain('min-h-11')
    }
    for (const link of Array.from(workbench?.querySelectorAll<HTMLAnchorElement>('a[href]') ?? [])) {
      expect(link.className, `链接按钮缺少 min-h-11：${link.textContent}`).toContain('min-h-11')
    }
  })
})
