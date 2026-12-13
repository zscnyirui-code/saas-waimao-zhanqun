// @vitest-environment happy-dom
// ADM-DESK-SALES 独立验收测试（J2-03 测试先行）：
// 严格对齐 Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2]：
// - /inquiries: D02 (6:113) + D33 (46:4288) + 三态 (2288:111476/111736/111985)
// - /customers: D03 (6:329) + D25 (26:2004) + 三态 (2288:112230/112522/112801)
// - /quotes (只读兼容锁测) & /quotes/editor (完整交互): D04 (6:578) + D23 (11:1849) + 三态 (2288:113076/113342/113595)
// 零硬编码色值、零虚构金额或假客户数、复用 13 个 Radix 共用原语、不改既有锁测。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SalesCustomersDesktop } from '@/components/desktop/sales-customers'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { SALES_DESKTOP_MESSAGES } from '@/components/desktop/sales-messages'
import { SalesQuotesDesktop } from '@/components/desktop/sales-quotes'
import { SalesQuotesReadonlyDesktop } from '@/components/desktop/sales-quotes-readonly'
import {
  type DesktopCustomerRow,
  type DesktopInquiryRow,
  type DesktopQuoteRow,
  filterCustomerRows,
  filterInquiryRows,
  nextSortState,
  parseDesktopViewState,
  sortCustomerRows,
  sortQuoteRows,
} from '@/components/desktop/sales-view-state'

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = resolve(HERE, '../src/components/desktop')
const APP_DIR = resolve(HERE, '../src/app')

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

async function mount(node: ReactNode) {
  await act(async () => root.render(node))
}

function get<T extends HTMLElement>(selector: string, scope: ParentNode = container): T {
  const el = scope.querySelector<T>(selector)
  if (!el) throw new Error(`Expected element matching ${selector}`)
  return el
}

const SAMPLE_INQUIRIES: DesktopInquiryRow[] = [
  {
    id: 'inq-test-1',
    buyerName: 'Buyer A',
    company: 'Alpha Lighting',
    country: 'DE',
    summary: 'Need 12W specs',
    status: 'new',
    mine: true,
    receivedLabel: '10:00',
    channel: 'web',
    email: 'a@alpha.example',
    phone: '+49-1',
    source: 'organic',
    history: 'first',
    owner: 'owner-a',
  },
  {
    id: 'inq-test-2',
    buyerName: 'Buyer B',
    company: 'Beta Trade',
    country: 'US',
    summary: 'UL sample check',
    status: 'processing',
    mine: false,
    receivedLabel: '09:00',
    channel: 'email',
    email: 'b@beta.example',
    phone: '+1-2',
    source: 'email',
    history: 'repeat',
    owner: 'owner-b',
  },
]

const SAMPLE_CUSTOMERS: DesktopCustomerRow[] = [
  {
    id: 'cust-test-1',
    company: 'Zeta Corp',
    contact: 'Lin',
    email: 'lin@zeta.example',
    country: 'Germany',
    domain: 'zeta.example',
    inquiriesCount: 2,
    revenueAmount: 1000,
    revenueDisplay: '1,000',
    lastInteraction: '2026-12-01',
    stage: 'active',
    tag: 'active',
    source: 'organic',
    owner: 'sales-a',
  },
  {
    id: 'cust-test-2',
    company: 'Alpha GmbH',
    contact: 'Ana',
    email: 'ana@alpha.example',
    country: 'France',
    domain: 'alpha.example',
    inquiriesCount: 5,
    revenueAmount: 500,
    revenueDisplay: '500',
    lastInteraction: '2026-12-10',
    stage: 'won',
    tag: 'won',
    source: 'referral',
    owner: 'sales-b',
  },
]

const SAMPLE_QUOTES: DesktopQuoteRow[] = [
  {
    id: 'qt-test-1',
    code: 'Q-TEST-002',
    buyer: 'Zeta Corp',
    amountValue: 2000,
    amountDisplay: '2,000.00',
    validUntil: '2026-12-20',
    status: 'draft',
    paymentStatus: 'unpaid',
    tab: 'quotes',
  },
  {
    id: 'qt-test-2',
    code: 'Q-TEST-001',
    buyer: 'Alpha GmbH',
    amountValue: 500,
    amountDisplay: '500.00',
    validUntil: '2026-12-05',
    status: 'sent',
    paymentStatus: 'pending',
    tab: 'quotes',
  },
]

describe('ADM-DESK-SALES · 纯模块规范、Tokens v2 与双语文案零造假', () => {
  it('纯函数与文案模块不含 use client 指令，全部桌面组件零硬编码色值', () => {
    for (const pure of ['sales-view-state.ts', 'sales-messages.ts', 'sales-quotes-readonly.tsx']) {
      const src = readFileSync(resolve(DESKTOP_DIR, pure), 'utf8')
      expect(src, `${pure} 不应声明 'use client'`).not.toMatch(/^['"]use client['"]/m)
    }

    for (const file of [
      'sales-view-state.ts',
      'sales-messages.ts',
      'sales-inquiries.tsx',
      'sales-customers.tsx',
      'sales-quotes-readonly.tsx',
      'sales-quotes.tsx',
    ]) {
      const src = readFileSync(resolve(DESKTOP_DIR, file), 'utf8')
      expect(src, `${file} 不得硬编码十六进制色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }
  })

  it('路由文件齐备且保留移动端壳与既有业务子模块挂载', () => {
    for (const rel of ['inquiries/page.tsx', 'customers/page.tsx', 'quotes/page.tsx', 'quotes/editor/page.tsx']) {
      expect(existsSync(resolve(APP_DIR, rel)), `缺少路由 ${rel}`).toBe(true)
    }
    const inqSrc = readFileSync(resolve(APP_DIR, 'inquiries/page.tsx'), 'utf8')
    expect(inqSrc).toContain('MobileCollectionView')
    expect(inqSrc).toContain('md:hidden')
    expect(inqSrc).toContain('ReplyTemplates')
    expect(inqSrc).toContain('/inquiries/escalation')

    const custSrc = readFileSync(resolve(APP_DIR, 'customers/page.tsx'), 'utf8')
    expect(custSrc).toContain('MobileCollectionView')
    expect(custSrc).toContain('md:hidden')
    expect(custSrc).toContain('/customers/import')
    expect(custSrc).toContain('/customers/follow-ups')

    const quoteSrc = readFileSync(resolve(APP_DIR, 'quotes/page.tsx'), 'utf8')
    expect(quoteSrc).toContain('DisputeEvidence')
  })

  it('双语文案键集合严格对称、英文无中文残留且不含 Figma 虚构数字或示范客户名', () => {
    const flatten = (obj: Record<string, unknown>, prefix = ''): Record<string, string> => {
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(obj)) {
        const key = prefix ? `${prefix}.${k}` : k
        if (typeof v === 'string') out[key] = v
        else if (v && typeof v === 'object') Object.assign(out, flatten(v as Record<string, unknown>, key))
      }
      return out
    }
    const zh = flatten(SALES_DESKTOP_MESSAGES['zh-CN'] as unknown as Record<string, unknown>)
    const en = flatten(SALES_DESKTOP_MESSAGES.en as unknown as Record<string, unknown>)
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())

    const allText = [...Object.values(zh), ...Object.values(en)].join('\n')
    for (const fake of ['Jonas Weber', 'Lichtwerk GmbH', 'BrightHome', 'US$ 21,500', 'US$ 42,800', 'US$ 86,400', 'Q-2026-0142']) {
      expect(allText, `禁止把 Figma 示范数据 ${fake} 写死进文案`).not.toContain(fake)
    }
    for (const [k, v] of Object.entries(en)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `英文文案不应含中文：${k}`).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })

  it('纯状态解析、筛选与排序严格遵循 MWG sortable-table 规则', () => {
    expect(parseDesktopViewState(undefined)).toBe('empty')
    expect(parseDesktopViewState('loading')).toBe('loading')
    expect(parseDesktopViewState(['error', 'loading'])).toBe('error')
    expect(parseDesktopViewState('unknown')).toBe('empty')

    const s1 = nextSortState({ key: 'company' as const, direction: 'none' }, 'company')
    expect(s1).toEqual({ key: 'company', direction: 'asc' })
    const s2 = nextSortState(s1, 'company')
    expect(s2).toEqual({ key: 'company', direction: 'desc' })
    const s3 = nextSortState(s2, 'inquiries')
    expect(s3).toEqual({ key: 'inquiries', direction: 'asc' })

    expect(filterInquiryRows(SAMPLE_INQUIRIES, 'all', false)).toHaveLength(2)
    expect(filterInquiryRows(SAMPLE_INQUIRIES, 'new', false).map((r) => r.id)).toEqual(['inq-test-1'])
    expect(filterInquiryRows(SAMPLE_INQUIRIES, 'all', true).map((r) => r.id)).toEqual(['inq-test-1'])

    expect(filterCustomerRows(SAMPLE_CUSTOMERS, 'won').map((r) => r.id)).toEqual(['cust-test-2'])
    expect(sortCustomerRows(SAMPLE_CUSTOMERS, { key: 'company', direction: 'asc' }).map((r) => r.company)).toEqual(['Alpha GmbH', 'Zeta Corp'])
    expect(sortCustomerRows(SAMPLE_CUSTOMERS, { key: 'inquiries', direction: 'desc' }).map((r) => r.inquiriesCount)).toEqual([5, 2])
    expect(sortQuoteRows(SAMPLE_QUOTES, { key: 'amount', direction: 'asc' }).map((r) => r.code)).toEqual(['Q-TEST-001', 'Q-TEST-002'])
    expect(sortQuoteRows(SAMPLE_QUOTES, { key: 'validUntil', direction: 'desc' }).map((r) => r.validUntil)).toEqual(['2026-12-20', '2026-12-05'])
  })
})

describe('ADM-DESK-SALES · /inquiries 桌面 D02 + D33 工作台', () => {
  it('空态呈现三栏布局、7 态 SegmentedControl、仅看我的勾选按钮及 /site 引导，且严格满足回复模板锁测边界', async () => {
    await mount(
      h(SalesInquiriesDesktop, {
        locale: 'zh-CN',
        initialState: 'empty',
        escalationHref: '/inquiries/escalation',
        escalationLabel: '询盘提醒与升级',
      }),
    )

    const rootEl = get('[data-desktop-section="inquiries"]')
    expect(rootEl.querySelector('h1')?.className).toContain('type-h1')
    expect(rootEl.querySelector('a[href="/inquiries/escalation"]')).toBeTruthy()
    expect(rootEl.querySelector('a[href="/site"]')).toBeTruthy()
    // 与 adm-inq-reply-templates.test.ts 兼容：主区无原生表单元素，且不含禁用按钮词
    expect(rootEl.querySelector('form,input,select,textarea,[contenteditable=true]')).toBeNull()
    expect(rootEl.querySelector('button[aria-expanded]')).toBeNull()
    for (const btn of rootEl.querySelectorAll('button')) {
      expect(btn.textContent).not.toMatch(/发送|套用|起草|使用模板|编辑|send|apply|compose|use template|edit/i)
    }

    const segItems = rootEl.querySelectorAll('[data-slot="segmented-control-item"]')
    expect(segItems).toHaveLength(7)
    expect(segItems[0]?.getAttribute('data-state')).toBe('on')

    await act(async () => (segItems[1] as HTMLButtonElement).click())
    expect(segItems[1]?.getAttribute('data-state')).toBe('on')

    const mineToggle = get<HTMLButtonElement>('button[role="checkbox"]', rootEl)
    expect(mineToggle.getAttribute('aria-checked')).toBe('false')
    await act(async () => mineToggle.click())
    expect(mineToggle.getAttribute('aria-checked')).toBe('true')

    // 右栏买家信息复用了 DataRow 原语
    expect(rootEl.querySelectorAll('[data-slot="data-row"]').length).toBeGreaterThanOrEqual(6)

    // 打开 D33 双语回复工作台抽屉（经 Portal 挂在 document.body）
    const openStudio = get<HTMLButtonElement>('button[data-action="open-inquiry-studio"]', rootEl)
    await act(async () => openStudio.click())
    const sheet = get('[data-slot="sheet-content"]', document.body)
    expect(sheet.querySelector('[data-slot="breadcrumb"]')).toBeTruthy()
    expect(sheet.textContent).toContain('AI 不会自行承诺价格和交期')
    expect(sheet.querySelector('[data-slot="textarea"]')).toBeTruthy()
  })

  it('加载态渲染 SkeletonCard，出错态渲染 role="alert" 且点击重新加载回到空态；英文模式无中文', async () => {
    await mount(
      h(SalesInquiriesDesktop, {
        locale: 'zh-CN',
        initialState: 'loading',
        escalationHref: '/inquiries/escalation',
        escalationLabel: '询盘提醒与升级',
      }),
    )
    const loading = get('[data-desktop-view-state="loading"]')
    expect(loading.getAttribute('aria-busy')).toBe('true')
    expect(loading.querySelectorAll('[data-slot="skeleton-card"]').length).toBeGreaterThanOrEqual(3)

    await mount(
      h(SalesInquiriesDesktop, {
        locale: 'zh-CN',
        initialState: 'error',
        escalationHref: '/inquiries/escalation',
        escalationLabel: '询盘提醒与升级',
      }),
    )
    expect(get('[data-desktop-view-state="error"] [role="alert"]')).toBeTruthy()
    await act(async () => get<HTMLButtonElement>('button[data-action="desktop-retry"]').click())
    expect(get('[data-desktop-view-state="empty"]')).toBeTruthy()

    await mount(
      h(SalesInquiriesDesktop, {
        locale: 'en',
        initialState: 'empty',
        escalationHref: '/inquiries/escalation',
        escalationLabel: 'Inquiry reminders and escalation',
      }),
    )
    expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/)
  })
})

describe('ADM-DESK-SALES · /customers 桌面 D03 + D25 客户表与详情抽屉', () => {
  it('展示 6 态筛选、7 列 SortableHeader 排序、唯一导入/跟进入口与 D25 客户详情抽屉', async () => {
    await mount(
      h(SalesCustomersDesktop, {
        locale: 'zh-CN',
        initialState: 'empty',
        importHref: '/customers/import',
        importLabel: '导入联系人',
        followUpsHref: '/customers/follow-ups',
        followUpsLabel: '到期跟进',
        items: SAMPLE_CUSTOMERS,
      }),
    )

    const section = get('[data-desktop-section="customers"]')
    expect(section.querySelectorAll('a[href="/customers/import"]')).toHaveLength(1)
    expect(section.querySelectorAll('a[href="/customers/follow-ups"]')).toHaveLength(1)
    expect(section.querySelectorAll('[data-slot="segmented-control-item"]')).toHaveLength(6)

    const headers = Array.from(section.querySelectorAll<HTMLTableCellElement>('th[data-slot="sortable-header"]'))
    expect(headers).toHaveLength(6)
    const companyBtn = headers[0]?.querySelector<HTMLButtonElement>('button')
    if (!companyBtn) throw new Error('Missing sortable button')

    await act(async () => companyBtn.click())
    expect(headers[0]?.getAttribute('aria-sort')).toBe('ascending')
    expect(headers.filter((th) => th.hasAttribute('aria-sort'))).toHaveLength(1)
    const firstRowAsc = section.querySelector('tbody tr td, tbody tr th')
    expect(firstRowAsc?.textContent).toContain('Alpha GmbH')

    await act(async () => companyBtn.click())
    expect(headers[0]?.getAttribute('aria-sort')).toBe('descending')
    const firstRowDesc = section.querySelector('tbody tr td, tbody tr th')
    expect(firstRowDesc?.textContent).toContain('Zeta Corp')

    // 点击查看打开 D25 客户详情抽屉
    const detailBtn = get<HTMLButtonElement>('button[data-action="open-customer-detail"]', section)
    await act(async () => detailBtn.click())
    const sheet = get('[data-slot="sheet-content"]', document.body)
    expect(sheet.querySelector('[data-slot="breadcrumb"]')).toBeTruthy()
    expect(sheet.querySelectorAll('[data-kpi-card]')).toHaveLength(4)
    expect(sheet.querySelectorAll('[data-slot="data-row"]').length).toBeGreaterThanOrEqual(4)
    expect(sheet.querySelectorAll('[data-slot="list-item"]').length).toBeGreaterThanOrEqual(1)
  })

  it('空库呈现诚实空态，加载态呈现 SkeletonTable，出错态可重试恢复，英文无中文', async () => {
    await mount(
      h(SalesCustomersDesktop, {
        locale: 'zh-CN',
        initialState: 'empty',
        importHref: '/customers/import',
        importLabel: '导入联系人',
        followUpsHref: '/customers/follow-ups',
        followUpsLabel: '到期跟进',
      }),
    )
    expect(container.textContent).toContain('还没有客户')

    await mount(
      h(SalesCustomersDesktop, {
        locale: 'zh-CN',
        initialState: 'loading',
        importHref: '/customers/import',
        importLabel: '导入联系人',
        followUpsHref: '/customers/follow-ups',
        followUpsLabel: '到期跟进',
      }),
    )
    expect(get('[data-slot="skeleton-table"]')).toBeTruthy()

    await mount(
      h(SalesCustomersDesktop, {
        locale: 'en',
        initialState: 'error',
        importHref: '/customers/import',
        importLabel: 'Import contacts',
        followUpsHref: '/customers/follow-ups',
        followUpsLabel: 'Due follow-ups',
      }),
    )
    expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(get('[role="alert"]')).toBeTruthy()
    await act(async () => get<HTMLButtonElement>('button[data-action="desktop-retry"]').click())
    expect(get('[data-desktop-view-state="empty"]')).toBeTruthy()
  })
})

describe('ADM-DESK-SALES · /quotes 只读 D04 与 /quotes/editor 完整交互 D04/D23', () => {
  it('SalesQuotesReadonlyDesktop 严格零 button/a/form/article，诚实零值呈现 D04 四卡与 D23 details 预览', async () => {
    await mount(h(SalesQuotesReadonlyDesktop, { locale: 'zh-CN' }, h('div', { 'data-slot': 'dispute-slot' }, 'dispute-placeholder')))

    const section = get('[data-desktop-section="quotes-readonly"]')
    expect(section.querySelector('form,input,textarea,select,[download],[contenteditable=true]')).toBeNull()
    expect(section.querySelectorAll('a')).toHaveLength(0)
    expect(section.querySelectorAll('button,[role="button"]')).toHaveLength(0)
    expect(section.querySelectorAll('article')).toHaveLength(0)
    expect(section.querySelectorAll('[data-kpi-card]')).toHaveLength(4)
    expect(section.querySelector('details[data-d23-preview] > summary')).toBeTruthy()
    expect(section.textContent).toContain('平台不经手资金')
    expect(section.textContent).toContain('dispute-placeholder')
    expect(section.textContent).not.toContain('US$ 21,500')
    expect(section.textContent).not.toContain('US$ 42,800')
  })

  it('SalesQuotesDesktop 完整复用 Breadcrumb / SegmentedControl / SortableHeader / DatePicker / InfoPopover / Sheet / Skeleton', async () => {
    await mount(h(SalesQuotesDesktop, { locale: 'zh-CN', initialState: 'empty', items: SAMPLE_QUOTES }))

    const section = get('[data-desktop-section="quotes-editor"]')
    expect(section.querySelector('[data-slot="breadcrumb"]')).toBeTruthy()
    expect(section.querySelectorAll('[data-kpi-card]')).toHaveLength(4)
    expect(section.querySelectorAll('[data-slot="segmented-control-item"]')).toHaveLength(5)
    expect(section.querySelector('[data-slot="date-picker"]')).toBeTruthy()

    const headers = Array.from(section.querySelectorAll<HTMLTableCellElement>('th[data-slot="sortable-header"]'))
    expect(headers).toHaveLength(5)
    const amountBtn = headers[2]?.querySelector<HTMLButtonElement>('button')
    if (!amountBtn) throw new Error('Missing amount sort button')
    await act(async () => amountBtn.click())
    expect(headers[2]?.getAttribute('aria-sort')).toBe('ascending')
    expect(section.querySelector('tbody tr th, tbody tr td')?.textContent).toContain('Q-TEST-001')

    // 打开 D23 报价单编辑抽屉
    await act(async () => get<HTMLButtonElement>('button[data-action="open-quote-editor"]', section).click())
    const sheet = get('[data-slot="sheet-content"]', document.body)
    expect(sheet.querySelector('[data-slot="date-picker"]')).toBeTruthy()
    expect(sheet.querySelector('[data-slot="info-popover-trigger"]')).toBeTruthy()
    expect(sheet.textContent).toContain('资金直达你的账户')

    // 三态覆盖：loading 与 error
    await mount(h(SalesQuotesDesktop, { locale: 'zh-CN', initialState: 'loading' }))
    expect(get('[data-slot="skeleton-table"]')).toBeTruthy()
    expect(container.querySelectorAll('[data-slot="skeleton-card"]').length).toBeGreaterThanOrEqual(4)

    await mount(h(SalesQuotesDesktop, { locale: 'en', initialState: 'error' }))
    expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(get('[role="alert"]')).toBeTruthy()
    await act(async () => get<HTMLButtonElement>('button[data-action="desktop-retry"]').click())
    expect(get('[data-desktop-view-state="empty"]')).toBeTruthy()
  })
})
