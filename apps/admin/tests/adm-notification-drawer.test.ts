// @vitest-environment happy-dom
// ADM-NOTIFICATION-DRAWER 独立验收测试（J2-03 测试先行 · UI-OV-03 / OG01）：
// 覆盖：
// 1. 未读角标 0 / 1..99 / >99 -> 99+ 与未连接/未读取态不伪造 0、铃铛 aria-label 含准确未读数；
// 2. 打开右侧原生 <dialog> 抽屉请求 /api/notifications 的加载（aria-busy）/ 空态 / 出错重试（role="alert"）三态，
//    分类 role="tablist" 过滤与键盘左右方向键/Home/End 切换，点击来源链接直达业务页并关闭抽屉；
// 3. 单条/全部标记已读：服务端确认后扣减未读计数并重新读取 /api/notifications 保持一致，404/405 未接入或 500 失败时不伪造已读；
// 4. AppShell 顶栏无损挂载 NotificationDrawer（未点击零网络请求、零本地存储）、ESC 关闭归焦顶栏铃铛、Tokens v2 与中英双语零混排。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactNode, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { setLocaleMock, signOutMock } = vi.hoisted(() => ({
  setLocaleMock: vi.fn(),
  signOutMock: vi.fn(),
}))
let serverLocale: EnabledAdminLocale = 'zh-CN'
vi.mock('@/app/actions', () => ({ setLocale: setLocaleMock }))
vi.mock('@/app/login/actions', () => ({ signOut: signOutMock }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => serverLocale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: serverLocale, messages: MESSAGES[serverLocale], namespace }),
}))

const IntlProvider = NextIntlClientProvider as ComponentType<{
  locale: string
  messages: (typeof MESSAGES)[EnabledAdminLocale]
  timeZone: string
  children?: ReactNode
}>

const here = dirname(fileURLToPath(import.meta.url))
const srcDir = join(here, '../src')
const uiDir = join(srcDir, 'components/ui')

type NotificationCategory = 'all' | 'inquiries' | 'site' | 'system'

interface RawNotificationItem {
  id: string
  eventType: string | null
  createdAt: string
  readAt: string | null
}

interface NotificationViewItem {
  id: string
  category: Exclude<NotificationCategory, 'all'>
  title: string
  createdAt: string
  formattedTime: string
  read: boolean
  readAt: string | null
  targetHref: string
  destinationLabel: string
}

interface NotificationDrawerMessages {
  bellAriaUnloaded: string
  bellAriaWithUnread: string
  drawerTitle: string
  closeLabel: string
  tabs: Record<NotificationCategory, string>
  destinations: Record<string, string>
  events: Record<string, string>
  [key: string]: unknown
}

type MarkReadServerOutcome =
  | { status: 'confirmed'; ids: readonly string[]; readAt: string }
  | { status: 'unconnected' }
  | { status: 'unauthenticated' }
  | { status: 'forbidden' }
  | { status: 'failed' }

interface NotificationModelModule {
  NOTIFICATION_CATEGORIES: readonly NotificationCategory[]
  formatUnreadBadge: (unreadCount: number | null | undefined) => string | null
  buildBellAriaLabel: (unreadCount: number | null | undefined, copy: Pick<NotificationDrawerMessages, 'bellAriaUnloaded' | 'bellAriaWithUnread'>) => string
  resolveEventRouteAndCategory: (eventType: string | null) => {
    category: Exclude<NotificationCategory, 'all'>
    targetHref: string
  }
  parseNotificationsPayload: (payload: unknown) => { items: RawNotificationItem[]; serverUnreadCount: number | null } | null
  toNotificationViewItems: (rawItems: readonly RawNotificationItem[], copy: NotificationDrawerMessages) => NotificationViewItem[]
  countUnreadNotifications: (items: readonly Pick<NotificationViewItem, 'read'>[]) => number
  filterNotificationsByCategory: (items: readonly NotificationViewItem[], category: NotificationCategory) => NotificationViewItem[]
  classifyMarkReadResponse: (httpStatus: number, targetIds: readonly string[], body: unknown, fallbackNowIso: string) => MarkReadServerOutcome
  reconcileMarkReadOutcome: (
    items: readonly NotificationViewItem[],
    outcome: MarkReadServerOutcome,
    previousUnreadCount?: number | null,
  ) => { items: NotificationViewItem[]; unreadCount: number; changed: boolean }
}

interface NotificationDrawerModule {
  NotificationDrawer: ComponentType<{
    locale?: string
    initialUnreadCount?: number | null
    onNavigate?: (href: string) => void
  }>
}

async function loadUiModule<T>(filename: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(uiDir, filename))) as T
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (v && typeof v === 'object' && !Array.isArray(v)) Object.assign(out, flattenStrings(v, key))
  }
  return out
}

const uuid = (n: number) => `a6010001-0000-4000-8000-${String(n).padStart(12, '0')}`

const SAMPLE_ITEMS: RawNotificationItem[] = [
  { id: uuid(1), eventType: 'inquiry.received', createdAt: '2026-12-15T08:30:00.000Z', readAt: null },
  { id: uuid(2), eventType: 'site.published', createdAt: '2026-12-15T07:20:00.000Z', readAt: null },
  { id: uuid(3), eventType: 'security.alert', createdAt: '2026-12-15T06:10:00.000Z', readAt: null },
  { id: uuid(4), eventType: 'quote.accepted', createdAt: '2026-12-14T19:00:00.000Z', readAt: '2026-12-14T20:00:00.000Z' },
]

describe('ADM-NOTIFICATION-DRAWER · 源码隔离、Tokens v2 与双语字典卫生', () => {
  it('纯函数模型无 use client，双语字典键集合完全对称、英文零中文残留、无硬编码色值与内部代号', () => {
    for (const rel of [
      'notification-drawer.tsx',
      'notification-drawer-model.ts',
      'notification-drawer-messages.zh-CN.json',
      'notification-drawer-messages.en.json',
    ]) {
      expect(existsSync(join(uiDir, rel)), `缺少 ${rel}`).toBe(true)
    }

    const modelSrc = readFileSync(join(uiDir, 'notification-drawer-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)
    expect(modelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)

    const drawerSrc = readFileSync(join(uiDir, 'notification-drawer.tsx'), 'utf8')
    expect(drawerSrc).toContain("'use client'")
    expect(drawerSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)

    const zhRaw = JSON.parse(readFileSync(join(uiDir, 'notification-drawer-messages.zh-CN.json'), 'utf8')) as unknown
    const enRaw = JSON.parse(readFileSync(join(uiDir, 'notification-drawer-messages.en.json'), 'utf8')) as unknown
    const zhFlat = flattenStrings(zhRaw)
    const enFlat = flattenStrings(enRaw)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `zh:${k}`).not.toBe('')
      expect(v, `zh:${k}`).not.toMatch(/\b(?:OG01|UI-OV-03|A6-01|R3)\b|原型|模拟|写死假数/i)
    }
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `en:${k}`).not.toBe('')
      expect(v, `en:${k} 英文不得含中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `en:${k}`).not.toMatch(/\b(?:OG01|UI-OV-03|A6-01|R3)\b|prototype/i)
    }
  })
})

describe('ADM-NOTIFICATION-DRAWER · 纯函数模型（未读角标、aria-label、分类过滤与已读对账）', () => {
  it('formatUnreadBadge 与 buildBellAriaLabel 严格区分未读取 null、0、1..99 与 >99（99+），绝不伪造 0', async () => {
    const model = await loadUiModule<NotificationModelModule>('notification-drawer-model.ts')
    const zhCopy = JSON.parse(readFileSync(join(uiDir, 'notification-drawer-messages.zh-CN.json'), 'utf8')) as NotificationDrawerMessages
    const enCopy = JSON.parse(readFileSync(join(uiDir, 'notification-drawer-messages.en.json'), 'utf8')) as NotificationDrawerMessages

    // 未读取 / 未连接态：不显示角标，aria-label 不伪造 0
    expect(model.formatUnreadBadge(null)).toBeNull()
    expect(model.formatUnreadBadge(undefined)).toBeNull()
    expect(model.formatUnreadBadge(Number.NaN)).toBeNull()
    expect(model.buildBellAriaLabel(null, zhCopy)).toBe('通知中心')
    expect(model.buildBellAriaLabel(undefined, enCopy)).toBe('Notifications')
    expect(model.buildBellAriaLabel(null, zhCopy)).not.toContain('0')
    expect(model.buildBellAriaLabel(undefined, enCopy)).not.toContain('0')

    // 0 条已确认：不显示角标，aria-label 诚实表达 0 条未读
    expect(model.formatUnreadBadge(0)).toBeNull()
    expect(model.buildBellAriaLabel(0, zhCopy)).toContain('0')
    expect(model.buildBellAriaLabel(0, enCopy)).toContain('0')

    // 1..99：显示精确数字
    expect(model.formatUnreadBadge(1)).toBe('1')
    expect(model.formatUnreadBadge(3)).toBe('3')
    expect(model.formatUnreadBadge(99)).toBe('99')
    expect(model.buildBellAriaLabel(3, zhCopy)).toBe('通知中心（3 条未读）')
    expect(model.buildBellAriaLabel(3, enCopy)).toBe('Notifications (3 unread)')

    // >99：收敛为 99+
    expect(model.formatUnreadBadge(100)).toBe('99+')
    expect(model.formatUnreadBadge(256)).toBe('99+')
    expect(model.buildBellAriaLabel(128, zhCopy)).toBe('通知中心（99+ 条未读）')
    expect(model.buildBellAriaLabel(128, enCopy)).toBe('Notifications (99+ unread)')
  })

  it('分类映射、过滤与已读状态对账：仅服务端确认（200/204）才扣减未读数，404/405/500 绝不伪造已读', async () => {
    const model = await loadUiModule<NotificationModelModule>('notification-drawer-model.ts')
    const zhCopy = JSON.parse(readFileSync(join(uiDir, 'notification-drawer-messages.zh-CN.json'), 'utf8')) as NotificationDrawerMessages

    const viewItems = model.toNotificationViewItems(SAMPLE_ITEMS, zhCopy)
    expect(model.countUnreadNotifications(viewItems)).toBe(3)

    expect(model.filterNotificationsByCategory(viewItems, 'all')).toHaveLength(4)
    expect(model.filterNotificationsByCategory(viewItems, 'inquiries').map((i) => i.targetHref)).toEqual(['/inquiries', '/quotes'])
    expect(model.filterNotificationsByCategory(viewItems, 'site').map((i) => i.targetHref)).toEqual(['/site/releases'])
    expect(model.filterNotificationsByCategory(viewItems, 'system').map((i) => i.targetHref)).toEqual(['/settings'])
    expect(model.resolveEventRouteAndCategory('fact.pending')).toEqual({ category: 'site', targetHref: '/facts' })

    // 404/405 未接入与 500 失败：绝不伪造已读
    const unconnected = model.classifyMarkReadResponse(404, [uuid(1)], null, '2026-12-15T09:00:00.000Z')
    expect(unconnected.status).toBe('unconnected')
    const afterUnconnected = model.reconcileMarkReadOutcome(viewItems, unconnected, 3)
    expect(afterUnconnected.changed).toBe(false)
    expect(afterUnconnected.unreadCount).toBe(3)
    expect(afterUnconnected.items[0]?.read).toBe(false)

    const failed = model.classifyMarkReadResponse(500, [uuid(1)], null, '2026-12-15T09:00:00.000Z')
    expect(failed.status).toBe('failed')
    expect(model.reconcileMarkReadOutcome(viewItems, failed, 3).unreadCount).toBe(3)

    // 200 服务端确认：精准扣减未读数
    const confirmed = model.classifyMarkReadResponse(200, [uuid(1)], { readAt: '2026-12-15T09:00:00.000Z' }, '2026-12-15T09:00:00.000Z')
    const afterConfirmed = model.reconcileMarkReadOutcome(viewItems, confirmed, 3)
    expect(afterConfirmed.changed).toBe(true)
    expect(afterConfirmed.unreadCount).toBe(2)
    expect(afterConfirmed.items[0]?.read).toBe(true)
  })
})

describe('ADM-NOTIFICATION-DRAWER · 抽屉交互、三态、Tab 键盘切换、标记已读重读与 AppShell 挂载', () => {
  const network = vi.fn<typeof fetch>()
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    serverLocale = 'zh-CN'
    network.mockReset().mockRejectedValue(new Error('Unexpected network request'))
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', network)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    expect(localStorage.length + sessionStorage.length).toBe(0)
  })

  it('铃铛在未读取、0、3、120 四种初始计数下正确渲染角标与 aria-label，且挂载阶段零网络请求', async () => {
    const { NotificationDrawer } = await loadUiModule<NotificationDrawerModule>('notification-drawer.tsx')

    // 1) 默认未读取态：无角标、无假 0、零请求
    await act(async () => {
      root.render(h(IntlProvider, { locale: 'zh-CN', messages: MESSAGES['zh-CN'], timeZone: 'UTC' }, h(NotificationDrawer, { locale: 'zh-CN' })))
    })
    let bell = host.querySelector<HTMLButtonElement>('button[aria-controls="adm-notification-drawer"]')
    expect(bell).not.toBeNull()
    expect(bell?.className).toContain('min-h-11')
    expect(bell?.getAttribute('aria-label')).toBe('通知中心')
    expect(host.querySelector('[data-slot="notification-unread-badge"]')).toBeNull()

    // 2) 0 条：无角标，aria-label 含 0
    await act(async () => {
      root.render(
        h(IntlProvider, { locale: 'zh-CN', messages: MESSAGES['zh-CN'], timeZone: 'UTC' }, h(NotificationDrawer, { locale: 'zh-CN', initialUnreadCount: 0 })),
      )
    })
    bell = host.querySelector<HTMLButtonElement>('button[aria-controls="adm-notification-drawer"]')
    expect(host.querySelector('[data-slot="notification-unread-badge"]')).toBeNull()
    expect(bell?.getAttribute('aria-label')).toBe('通知中心（0 条未读）')

    // 3) 120 条：显示 99+
    await act(async () => {
      root.render(h(IntlProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' }, h(NotificationDrawer, { locale: 'en', initialUnreadCount: 120 })))
    })
    bell = host.querySelector<HTMLButtonElement>('button[aria-controls="adm-notification-drawer"]')
    expect(host.querySelector('[data-slot="notification-unread-badge"]')?.textContent).toBe('99+')
    expect(bell?.getAttribute('aria-label')).toBe('Notifications (99+ unread)')
    expect(network).not.toHaveBeenCalled()
  })

  it.each(['zh-CN', 'en'] as const)(
    'NotificationDrawer (%s)：打开加载骨架(aria-busy) -> 出错 role="alert" 重试 -> 空态引导',
    async (locale: EnabledAdminLocale) => {
      const { NotificationDrawer } = await loadUiModule<NotificationDrawerModule>('notification-drawer.tsx')

      let resolveFirst!: (res: Response) => void
      network.mockReturnValueOnce(
        new Promise<Response>((resolve) => {
          resolveFirst = resolve
        }),
      )

      await act(async () => {
        root.render(h(StrictMode, null, h(IntlProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' }, h(NotificationDrawer, { locale }))))
      })

      const bell = host.querySelector<HTMLButtonElement>('button[aria-controls="adm-notification-drawer"]')
      const dialog = host.querySelector<HTMLDialogElement>('dialog#adm-notification-drawer')
      expect(bell).not.toBeNull()
      expect(dialog).not.toBeNull()
      if (!bell || !dialog) return

      // 原生 <dialog> 不加冗余 role="dialog" / aria-modal
      expect(dialog.getAttribute('role')).toBeNull()
      expect(dialog.getAttribute('aria-modal')).toBeNull()

      bell.focus()
      await act(async () => bell.click())
      expect(dialog.open).toBe(true)
      expect(bell.getAttribute('aria-expanded')).toBe('true')

      const panel = dialog.querySelector<HTMLElement>('[role="tabpanel"]')
      expect(panel?.getAttribute('aria-busy')).toBe('true')

      // 1) 返回 503 -> role="alert" + 重试按钮（非空态，且不伪造未读数 0）
      await act(async () => {
        resolveFirst(Response.json({ code: 'external_unavailable' }, { status: 503 }))
      })
      expect(panel?.getAttribute('aria-busy')).toBe('false')
      expect(dialog.querySelector('[role="alert"]')).not.toBeNull()
      expect(dialog.querySelector('[data-slot="notification-empty"]')).toBeNull()
      expect(bell.getAttribute('aria-label')).not.toContain('0')

      // 2) 点击重试 -> 返回空列表 -> 显示空态引导且无 role="alert"，未读数同步为 0
      const retryBtn = dialog.querySelector<HTMLButtonElement>('button[data-action="retry-notifications"]')
      expect(retryBtn).not.toBeNull()
      expect(retryBtn?.className).toContain('min-h-11')
      network.mockResolvedValueOnce(Response.json({ items: [] }))
      await act(async () => retryBtn?.click())

      expect(dialog.querySelector('[role="alert"]')).toBeNull()
      expect(dialog.querySelector('[data-slot="notification-empty"]')).not.toBeNull()
      expect(host.querySelector('[data-slot="notification-unread-badge"]')).toBeNull()
      expect(bell.getAttribute('aria-label')).toContain('0')

      if (locale === 'en') {
        expect(dialog.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }

      // 3) ESC 关闭后焦点归还顶栏铃铛按钮
      await act(async () => {
        dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(dialog.open).toBe(false)
      expect(bell.getAttribute('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(bell)
    },
  )

  it('分类 Tab 过滤、左右方向键切换、单条/全部已读（含 404 未接入诚实提示与 200 确认后回读一致）及来源跳转关闭', async () => {
    const { NotificationDrawer } = await loadUiModule<NotificationDrawerModule>('notification-drawer.tsx')
    const onNavigate = vi.fn()

    network.mockResolvedValueOnce(Response.json({ items: SAMPLE_ITEMS }))

    await act(async () => {
      root.render(h(IntlProvider, { locale: 'zh-CN', messages: MESSAGES['zh-CN'], timeZone: 'UTC' }, h(NotificationDrawer, { locale: 'zh-CN', onNavigate })))
    })

    const bell = host.querySelector<HTMLButtonElement>('button[aria-controls="adm-notification-drawer"]')
    const dialog = host.querySelector<HTMLDialogElement>('dialog#adm-notification-drawer')
    if (!bell || !dialog) throw new Error('Missing bell or dialog')

    await act(async () => bell.click())
    expect(dialog.open).toBe(true)
    expect(host.querySelector('[data-slot="notification-unread-badge"]')?.textContent).toBe('3')
    expect(bell.getAttribute('aria-label')).toBe('通知中心（3 条未读）')
    expect(dialog.querySelectorAll('ul li')).toHaveLength(4)

    // 不泄露原始 UUID 或原始 eventType 代码
    expect(dialog.innerHTML).not.toMatch(/a6010001-|inquiry\.received|site\.published|security\.alert/)

    // Tab 键盘方向键切换：All -> ArrowRight -> Inquiries & Quotes (2 条) -> ArrowRight -> Site (1 条) -> Home -> All (4 条)
    const tabs = dialog.querySelectorAll<HTMLButtonElement>('[role="tablist"] [role="tab"]')
    expect(tabs).toHaveLength(4)
    tabs[0]?.focus()
    await act(async () => {
      tabs[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(tabs[1])
    expect(dialog.querySelectorAll('ul li')).toHaveLength(2)

    await act(async () => {
      tabs[1]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(tabs[2]?.getAttribute('aria-selected')).toBe('true')
    expect(dialog.querySelectorAll('ul li')).toHaveLength(1)

    await act(async () => {
      tabs[2]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))
    })
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true')
    expect(dialog.querySelectorAll('ul li')).toHaveLength(4)

    // 1) 单条标记已读遇到 404 未接入：诚实提示，不伪造已读，未读计数保持 3
    const firstMarkBtn = dialog.querySelector<HTMLButtonElement>('button[data-action="mark-one-read"]')
    expect(firstMarkBtn).not.toBeNull()
    expect(firstMarkBtn?.className).toContain('min-h-11')
    network.mockResolvedValueOnce(Response.json({ code: 'not_found' }, { status: 404 }))
    await act(async () => firstMarkBtn?.click())

    expect(host.querySelector('[data-slot="notification-unread-badge"]')?.textContent).toBe('3')
    expect(bell.getAttribute('aria-label')).toBe('通知中心（3 条未读）')
    expect(dialog.querySelector('[data-slot="notification-feedback"]')?.textContent).toContain('未接入')

    // 2) 单条标记已读返回 200 + 自动回读 GET /api/notifications：未读计数减为 2 且与重读结果一致
    const afterOneRead = SAMPLE_ITEMS.map((item, idx) => (idx === 0 ? { ...item, readAt: '2026-12-15T09:05:00.000Z' } : item))
    network
      .mockResolvedValueOnce(Response.json({ ok: true, readAt: '2026-12-15T09:05:00.000Z' }, { status: 200 }))
      .mockResolvedValueOnce(Response.json({ items: afterOneRead }))
    await act(async () => firstMarkBtn?.click())

    expect(host.querySelector('[data-slot="notification-unread-badge"]')?.textContent).toBe('2')
    expect(bell.getAttribute('aria-label')).toBe('通知中心（2 条未读）')

    // 3) 全部已读返回 200 + 自动回读 GET /api/notifications：未读计数归 0、角标消失、重读一致
    const markAllBtn = dialog.querySelector<HTMLButtonElement>('button[data-action="mark-all-read"]')
    expect(markAllBtn).not.toBeNull()
    expect(markAllBtn?.className).toContain('min-h-11')
    const afterAllRead = afterOneRead.map((item) => ({ ...item, readAt: item.readAt ?? '2026-12-15T09:06:00.000Z' }))
    network
      .mockResolvedValueOnce(Response.json({ ok: true, readAt: '2026-12-15T09:06:00.000Z' }, { status: 200 }))
      .mockResolvedValueOnce(Response.json({ items: afterAllRead }))
    await act(async () => markAllBtn?.click())

    expect(host.querySelector('[data-slot="notification-unread-badge"]')).toBeNull()
    expect(bell.getAttribute('aria-label')).toBe('通知中心（0 条未读）')
    expect(dialog.querySelectorAll('button[data-action="mark-one-read"]')).toHaveLength(0)

    // 4) 点击通知来源链接 -> 跳转到对应业务页（/inquiries）并关闭抽屉
    const sourceLink = dialog.querySelector<HTMLAnchorElement>('a[data-action="open-source"]')
    expect(sourceLink?.getAttribute('href')).toBe('/inquiries')
    expect(sourceLink?.className).toContain('min-h-11')
    await act(async () => sourceLink?.click())
    expect(onNavigate).toHaveBeenCalledWith('/inquiries')
    expect(dialog.open).toBe(false)
  })

  it('AppShell 顶栏无损挂载 NotificationDrawer，服务端与客户端首屏渲染零网络副作用且保留无障碍基线', async () => {
    const shellSrc = readFileSync(join(srcDir, 'components/app-shell.tsx'), 'utf8')
    expect(shellSrc).toContain('NotificationDrawer')
    expect(shellSrc).toContain('CommandPalette')
    expect(shellSrc).toContain('QuickShareDialog')
    expect(shellSrc).toContain('href="#main"')
    expect(shellSrc).toContain('id="main"')
    expect(shellSrc).toContain('min-h-10')

    const { AppShell } = await import('@/components/app-shell')
    serverLocale = 'en'
    const tree = await AppShell({ current: '/inquiries', title: 'Inquiries', children: h('h1', null, 'Inquiries') })
    await act(async () => {
      root.render(h(IntlProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' }, tree))
    })

    const bell = host.querySelector<HTMLButtonElement>('header button[aria-controls="adm-notification-drawer"]')
    expect(bell).not.toBeNull()
    expect(bell?.getAttribute('aria-label')).toBe('Notifications')
    expect(host.querySelectorAll('h1')).toHaveLength(1)
    expect(network).not.toHaveBeenCalled()
  })
})
