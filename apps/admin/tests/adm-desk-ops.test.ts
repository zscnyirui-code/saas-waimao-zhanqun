// @vitest-environment happy-dom
// ADM-DESK-OPS 独立验收测试：覆盖商户后台桌面端第 3 组
// /marketing（D12–D15 及子路由）、/wallet（D17/D30）、/settings（D18–D20/D27/D28）
// 严守 Figma [2:2]、Tokens v2、7 档字号、Radix 共用原语复用、空库诚实空态与既有设置页锁测契约。

import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '@/components/app-shell'

const { readSession } = vi.hoisted(() => ({ readSession: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('@/server/auth', () => ({ readSession, SESSION_COOKIE: 'admin_session' }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))

let locale: EnabledAdminLocale = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) => createTranslator({ locale, messages: MESSAGES[locale], namespace }),
}))

const network = vi.fn<typeof fetch>()
const session = { tenantId: 'fixture-ops-tenant', userId: 'fixture-ops-user' }
const here = dirname(fileURLToPath(import.meta.url))
const adminRoot = resolve(here, '..')

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  locale = 'zh-CN'
  readSession.mockReset().mockResolvedValue(session)
  network.mockReset().mockImplementation(async (input) => {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
    if (url.includes('/api/changelog')) return Response.json({ locale, items: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  })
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

async function renderShellPage(
  pagePromise: Promise<ReactElement<Parameters<typeof AppShell>[0]>>,
  expectedCurrent: string,
  lang: EnabledAdminLocale = 'zh-CN',
) {
  locale = lang
  const page = await pagePromise
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe(expectedCurrent)
  const children = await AppShell(page.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale: lang, messages: MESSAGES[lang], timeZone: 'UTC', children })))
  const main = host.querySelector('main#main')
  if (!main) throw new Error('Missing main#main landmark')
  return main
}

function findButton(container: Element, pattern: RegExp): HTMLButtonElement {
  const match = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((btn) => pattern.test(btn.textContent?.trim() ?? ''))
  if (!match) throw new Error(`Missing button matching ${pattern}`)
  return match
}

async function clickButton(container: Element, pattern: RegExp) {
  const btn = findButton(container, pattern)
  await act(async () => {
    btn.click()
  })
  return btn
}

describe('ADM-DESK-OPS 纯逻辑模型与 RSC 安全边界', () => {
  it('ops-model.ts 不含 use client 指令并导出纯视图解析与排序函数', async () => {
    const modelPath = resolve(adminRoot, 'src/components/desktop/ops-model.ts')
    expect(existsSync(modelPath)).toBe(true)
    const src = readFileSync(modelPath, 'utf8')
    expect(src.trimStart().startsWith("'use client'")).toBe(false)
    expect(src.trimStart().startsWith('"use client"')).toBe(false)

    const model = await import('@/components/desktop/ops-model')
    expect(model.resolveMarketingTab('plans')).toBe('plans')
    expect(model.resolveMarketingTab('unknown')).toBe('accounts')
    expect(model.resolveWalletTab('billing')).toBe('billing')
    expect(model.resolveWalletTab('other')).toBe('overview')
    expect(model.resolveSettingsSection('audit')).toBe('audit')
    expect(model.resolveSettingsSection('other')).toBe('company')

    expect(model.formatCnyAmount(0)).toBe('¥ 0.00')
    expect(model.formatCnyAmount(12.5)).toBe('¥ 12.50')

    const s1 = model.nextSortState({ key: null, direction: 'none' }, 'date')
    expect(s1).toEqual({ key: 'date', direction: 'asc' })
    const s2 = model.nextSortState(s1, 'date')
    expect(s2).toEqual({ key: 'date', direction: 'desc' })
    const s3 = model.nextSortState(s2, 'amount')
    expect(s3).toEqual({ key: 'amount', direction: 'asc' })

    expect(model.MARKETING_PLATFORMS).toHaveLength(6)
    expect(model.AUTONOMY_LEVELS.map((l) => l.code)).toEqual(['L0', 'L1', 'L2', 'L3'])
    expect(model.WALLET_USAGE_CATEGORIES).toHaveLength(5)
    expect(model.WALLET_BILLING_PRINCIPLES).toHaveLength(3)
    expect(model.SETTINGS_NAV_SECTIONS).toHaveLength(8)
    expect(model.RBAC_ROLES).toHaveLength(6)
    expect(model.RBAC_MATRIX).toHaveLength(8)
    expect(model.VERIFICATION_STEPS).toHaveLength(4)
    expect(model.NOTIFICATION_EVENTS).toHaveLength(9)
  })
})

describe('ADM-DESK-OPS /marketing 桌面工作台（D12–D15 与子路由）', () => {
  it('未登录访问 /marketing 与子路由均跳转 /login', async () => {
    readSession.mockResolvedValue(null)
    const { default: MarketingPage } = await import('@/app/marketing/page')
    const { default: AccountsPage } = await import('@/app/marketing/accounts/page')
    const { default: PlansPage } = await import('@/app/marketing/plans/page')
    const { default: PostsPage } = await import('@/app/marketing/posts/page')
    const { default: GrantsPage } = await import('@/app/marketing/grants/page')

    for (const fn of [MarketingPage, AccountsPage, PlansPage, PostsPage, GrantsPage]) {
      await expect(fn()).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
    }
  })

  it('主路由 /marketing 渲染 D12 社媒账号并经 SegmentedControl 切换 D13/D14/D15，零假数据', async () => {
    const { default: MarketingPage } = await import('@/app/marketing/page')
    const main = await renderShellPage(MarketingPage(), '/marketing', 'zh-CN')

    expect(main.querySelector('h1')?.className).toContain('type-h1')
    expect(main.querySelector('[data-slot="segmented-control"]')).not.toBeNull()
    expect(main.querySelector('[data-slot="breadcrumb"]')).not.toBeNull()

    // D12 社媒账号默认视图：6 大平台卡，诚实未连接空态，无虚构句柄/粉丝数
    for (const platform of ['TikTok', 'Facebook', 'Instagram', 'LinkedIn', 'YouTube', 'WhatsApp Business']) {
      expect(main.textContent).toContain(platform)
    }
    expect(main.textContent).toContain('未连接')
    expect(main.textContent).not.toMatch(/acmelighting|12\.4k|3\.1k|860/)

    // 切换到 D13 内容计划：含 DatePicker、7 列周历与诚实空态
    await clickButton(main, /^内容计划$/)
    expect(main.querySelector('[data-slot="date-picker-trigger"]')).not.toBeNull()
    expect(main.textContent).toContain('14 天内不重复')
    expect(main.textContent).toContain('周一')
    expect(main.textContent).toContain('周日')
    expect(main.textContent).not.toMatch(/DL-12|T3 台灯|空气炸锅/)

    // 切换到 D14 帖子：5 态 Tab 全为 0，含检查闸门说明
    await clickButton(main, /^帖子$/)
    expect(main.textContent).toContain('待确认')
    expect(main.textContent).toContain('已排期')
    expect(main.textContent).toContain('已发布')
    expect(main.textContent).toContain('被拦截')
    expect(main.textContent).toContain('失败')
    expect(main.textContent).not.toMatch(/已发布 46|待确认 3|已排期 8/)

    // 切换到 D15 自动化授权：Stepper + L0-L3 + 6 列 SortableHeader 表 + 排序交互
    await clickButton(main, /^自动化授权$/)
    expect(main.querySelector('[data-slot="stepper"]')).not.toBeNull()
    expect(main.textContent).toContain('L0 仅限人工')
    expect(main.textContent).toContain('L1 人确认')
    expect(main.textContent).toContain('L2 授权内自动')
    expect(main.textContent).toContain('L3 本期不提供')
    const sortHeaders = main.querySelectorAll('th[data-slot="sortable-header"]')
    expect(sortHeaders.length).toBeGreaterThanOrEqual(6)
    const firstSortBtn = sortHeaders[0]?.querySelector('button')
    expect(firstSortBtn).not.toBeNull()
    await act(async () => firstSortBtn?.click())
    expect(sortHeaders[0]?.getAttribute('aria-sort')).toBe('ascending')
    expect(main.querySelectorAll('th[aria-sort]').length).toBe(1)
    expect(main.textContent).not.toMatch(/G-03|王经理|李管理员/)
  })

  it('营销子路由直达对应分栏并支持英文零中文泄漏', async () => {
    const { default: PlansPage } = await import('@/app/marketing/plans/page')
    const mainPlans = await renderShellPage(PlansPage(), '/marketing/plans', 'en')
    expect(mainPlans.querySelector('[data-slot="date-picker-trigger"]')).not.toBeNull()
    expect(mainPlans.textContent).not.toMatch(/[\u4e00-\u9fff]/)

    const { default: PostsPage } = await import('@/app/marketing/posts/page')
    const mainPosts = await renderShellPage(PostsPage(), '/marketing/posts', 'en')
    expect(mainPosts.textContent).toContain('Posts')
    expect(mainPosts.textContent).not.toMatch(/[\u4e00-\u9fff]/)

    const { default: GrantsPage } = await import('@/app/marketing/grants/page')
    const mainGrants = await renderShellPage(GrantsPage(), '/marketing/grants', 'en')
    expect(mainGrants.querySelector('[data-slot="stepper"]')).not.toBeNull()
    expect(mainGrants.textContent).not.toMatch(/[\u4e00-\u9fff]/)
  })
})

describe('ADM-DESK-OPS /wallet 桌面工作台（D17 + D30）', () => {
  it('未登录访问 /wallet 跳转 /login', async () => {
    readSession.mockResolvedValueOnce(null)
    const { default: WalletPage } = await import('@/app/wallet/page')
    await expect(WalletPage()).rejects.toMatchObject({ digest: expect.stringContaining(';/login;') })
  })

  it('渲染 D17 概览与流水并经 SegmentedControl 切换 D30 账单与发票，零虚构余额', async () => {
    const { default: WalletPage } = await import('@/app/wallet/page')
    const main = await renderShellPage(WalletPage(), '/wallet', 'zh-CN')

    expect(main.querySelector('h1')?.className).toContain('type-h1')
    expect(main.querySelector('[data-slot="segmented-control"]')).not.toBeNull()

    // D17 4 张 KPI 诚实零值与 5 项 DataRow 用量构成
    expect(main.textContent).toContain('当前余额')
    expect(main.textContent).toContain('本月已用')
    expect(main.textContent).toContain('自动充值')
    expect(main.textContent).toContain('本月发票')
    expect(main.textContent).toContain('¥ 0.00')
    expect(main.textContent).toContain('未开启')
    expect(main.textContent).toContain('0 张')
    expect(main.textContent).not.toMatch(/1,286\.40|713\.60|286\.20|168\.40|500\.00/)

    const dataRows = main.querySelectorAll('[data-slot="data-row"]')
    expect(dataRows.length).toBeGreaterThanOrEqual(5)

    // 流水 5 列 SortableHeader 表
    const ledgerHeaders = main.querySelectorAll('th[data-slot="sortable-header"]')
    expect(ledgerHeaders.length).toBeGreaterThanOrEqual(5)
    await act(async () => ledgerHeaders[0]?.querySelector('button')?.click())
    expect(ledgerHeaders[0]?.getAttribute('aria-sort')).toBe('ascending')

    // 切换到 D30 账单与发票：Breadcrumb + 3 张计费原则卡 + 5 列账单表 + 涨价 30 天提示
    await clickButton(main, /^账单与发票$/)
    expect(main.querySelector('[data-slot="breadcrumb"]')).not.toBeNull()
    expect(main.textContent).toContain('免费使用')
    expect(main.textContent).toContain('按实耗结算')
    expect(main.textContent).toContain('按次列支')
    expect(main.textContent).toContain('30 天')
    expect(main.textContent).not.toMatch(/DEMO-BILL-0601|CNY 36\.00|599\.00/)
    expect(main.querySelectorAll('th[data-slot="sortable-header"]').length).toBeGreaterThanOrEqual(5)
  })

  it('英文模式 /wallet 完整呈现且无中文泄漏', async () => {
    const { default: WalletPage } = await import('@/app/wallet/page')
    const main = await renderShellPage(WalletPage(), '/wallet', 'en')
    expect(main.textContent).toContain('¥ 0.00')
    expect(main.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    await clickButton(main, /^Billing & Invoices$/i)
    expect(main.textContent).toContain('30 days')
    expect(main.textContent).not.toMatch(/[\u4e00-\u9fff]/)
  })
})

describe('ADM-DESK-OPS /settings 桌面工作台（D18–D20 / D27 / D28 + 既有组件保留）', () => {
  it('默认进入公司资料 D27 并完整保留 Changelog、InquiryPreferences 与 LogoPreflight，无额外请求', async () => {
    const { default: SettingsPage } = await import('@/app/settings/page')
    const main = await renderShellPage(SettingsPage(), '/settings', 'zh-CN')

    expect(main.querySelector('h1')?.textContent).toBe(MESSAGES['zh-CN'].nav.settings)
    expect(main.querySelector('[data-slot="breadcrumb"]')).not.toBeNull()
    // 8 项左侧设置导航
    for (const item of ['公司资料', '品牌', '成员与权限', '企业验证', '通知', '审计日志', '数据导出', '安全（两步验证）']) {
      expect(main.textContent).toContain(item)
    }
    // D27 基本信息使用 DataRow，诚实空态，无假公司名
    expect(main.querySelectorAll('[data-slot="data-row"]').length).toBeGreaterThanOrEqual(8)
    expect(main.textContent).not.toMatch(/宁波艾克米|acme-lighting|91330200/)
    // 原样挂载 LogoPreflight 与 Changelog（内含 InquiryPreferences）
    expect(findButton(main, /^品牌标志预检$/)).toBeTruthy()
    expect(findButton(main, /^询盘通知偏好$/)).toBeTruthy()
    expect(main.textContent).toContain('更新日志')
    // 仅发过 1 次 /api/changelog，无其他隐式请求
    expect(network).toHaveBeenCalledTimes(1)

    // 切换 D18 成员与权限：成员 SortableHeader 表 + 6 角色矩阵 + Accordion
    await clickButton(main, /^成员与权限$/)
    expect(main.querySelectorAll('th[data-slot="sortable-header"]').length).toBeGreaterThanOrEqual(5)
    expect(main.textContent).toContain('角色权限一览')
    expect(main.textContent).toContain('所有者')
    expect(main.textContent).toContain('只读')
    expect(main.querySelector('[data-slot="accordion"]')).not.toBeNull()
    expect(main.textContent).not.toMatch(/王经理|李管理员|陈编辑/)

    // 切换 D19 企业验证：Stepper 4 步 + T1/T2 提示
    await clickButton(main, /^企业验证$/)
    expect(main.querySelector('[data-slot="stepper"]')).not.toBeNull()
    expect(main.querySelectorAll('[data-slot="stepper-item"]')).toHaveLength(4)
    expect(main.textContent).toContain('待提交')
    expect(main.textContent).toContain('T1')
    expect(main.textContent).toContain('T2')

    // 切换 D28 通知：9 类事件矩阵 + 免打扰说明
    await clickButton(main, /^通知$/)
    expect(main.textContent).toContain('事件与渠道')
    expect(main.textContent).toContain('免打扰')
    expect(main.textContent).toContain('余额不足')

    // 切换 D20 审计日志：24 个月留存 + DatePicker + 5 列 SortableHeader
    await clickButton(main, /^审计日志$/)
    expect(main.textContent).toContain('24 个月')
    expect(main.querySelector('[data-slot="date-picker-trigger"]')).not.toBeNull()
    expect(main.querySelectorAll('th[data-slot="sortable-header"]').length).toBeGreaterThanOrEqual(5)
    expect(main.textContent).not.toMatch(/36\.24\.x\.x|113\.88\.x\.x/)
  })
})

describe('ADM-DESK-OPS 源码静态合规（Tokens v2 / 零硬编码色值 / 零假数据）', () => {
  it('全部新增与修改的前端源码无硬编码色值与虚构演示数据，且充分复用 ui 原语', () => {
    const files = [
      'src/components/desktop/ops-model.ts',
      'src/components/desktop/ops-marketing-workbench.tsx',
      'src/components/desktop/ops-wallet-workbench.tsx',
      'src/components/desktop/ops-settings-workbench.tsx',
      'src/app/marketing/page.tsx',
      'src/app/marketing/accounts/page.tsx',
      'src/app/marketing/plans/page.tsx',
      'src/app/marketing/posts/page.tsx',
      'src/app/marketing/grants/page.tsx',
      'src/app/wallet/page.tsx',
      'src/app/settings/page.tsx',
    ]

    let combined = ''
    for (const rel of files) {
      const full = resolve(adminRoot, rel)
      expect(existsSync(full), `Missing file ${rel}`).toBe(true)
      const content = readFileSync(full, 'utf8')
      combined += `\n${content}`

      // 零硬编码色值
      expect(content, `${rel} contains hardcoded hex color`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${rel} contains hardcoded rgb/hsl color`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      // 零假演示数据
      expect(content, `${rel} contains fake fixture data`).not.toMatch(
        /acmelighting|acme-lighting|1,286\.40|713\.60|DEMO-BILL-0601|91330200MA2|36\.24\.x\.x|宁波艾克米/,
      )
    }

    // 确认复用已合入的共用 Radix 原语
    for (const primitive of [
      'SegmentedControl',
      'SortableHeader',
      'DataRow',
      'Stepper',
      'Accordion',
      'InfoPopover',
      'DatePicker',
      'Breadcrumb',
      'Sheet',
      'Button',
    ]) {
      expect(combined, `Expected reuse of UI primitive ${primitive}`).toContain(primitive)
    }
  })
})
