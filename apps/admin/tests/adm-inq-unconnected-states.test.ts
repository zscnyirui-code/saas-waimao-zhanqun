// @vitest-environment happy-dom
// D02：empty 是原有三态布局，不代表全量列表已查空。只挂载真实桌面组件和说明抽屉。
// 记录为本地标记，所有联系及正文栏为空；本人列表与原文回调仅作未调用断言。
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SalesInquiriesDesktop, type SalesInquiriesDesktopProps } from '@/components/desktop/sales-inquiries'
import { getSalesDesktopCopy } from '@/components/desktop/sales-messages'
import type { DesktopInquiryRow } from '@/components/desktop/sales-view-state'

let root: Root
let host: HTMLDivElement
const network = vi.fn<typeof fetch>()
const assigned = vi.fn<NonNullable<SalesInquiriesDesktopProps['readAssignedAction']>>()
const message = vi.fn<NonNullable<SalesInquiriesDesktopProps['readMessageAction']>>()
const labels = ['all', 'new', 'processing', 'quoted', 'negotiating', 'won', 'spam'] as const
const sample: DesktopInquiryRow = {
  id: 'fixture-a',
  buyerName: 'Row A',
  company: '',
  country: '',
  summary: '',
  status: 'new',
  mine: true,
  receivedLabel: '',
  channel: '',
  email: '',
  phone: '',
  source: '',
  history: '',
  owner: '',
}
const items: DesktopInquiryRow[] = [sample, { ...sample, id: 'fixture-b', buyerName: 'Row B', mine: false, status: 'quoted' }]
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', network.mockReset().mockRejectedValue(new Error('Unexpected request')))
  assigned.mockReset()
  message.mockReset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
  expect(assigned).not.toHaveBeenCalled()
  expect(message).not.toHaveBeenCalled()
})
function get<T extends HTMLElement = HTMLElement>(selector: string, parent: ParentNode = host): T {
  const el = parent.querySelector<T>(selector)
  if (!el) throw Error('Missing ' + selector)
  return el
}
function filters() {
  const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-slot=segmented-control-item]'))
  expect(buttons).toHaveLength(7)
  return buttons
}
async function filter(index: number) {
  const button = filters()[index]
  if (!button) throw Error('Missing filter')
  await act(async () => button.click())
  expect(button.dataset.state).toBe('on')
}
for (const locale of ['zh-CN', 'en'] as const) {
  const t = getSalesDesktopCopy(locale).inquiries
  const unknown =
    locale === 'en'
      ? /not (?:yet )?(?:been )?(?:connected|loaded|read|queried|retrieved|fetched|available|linked|integrated)|unknown|unavailable|pending (?:connection|integration)|(?:isn.t|hasn.t|haven.t|aren.t) (?:been )?(?:connected|loaded|queried|read|retrieved|fetched)/i
      : /未(?:接入|连接|读取|加载|获取|查询|统计)|未知|尚未|待接入|不可用|无法(?:读取|确认|获取)/
  async function mount(props: Partial<SalesInquiriesDesktopProps> = {}) {
    await act(async () =>
      root.render(
        h(SalesInquiriesDesktop, {
          locale,
          initialState: 'empty',
          escalationHref: '/inquiries/escalation',
          escalationLabel: locale === 'en' ? 'Escalation' : '询盘提醒与升级',
          readAssignedAction: assigned,
          readMessageAction: message,
          ...props,
        }),
      ),
    )
    expect(host.querySelector('a[href="/inquiries/escalation"]')).not.toBeNull()
    expect(host.querySelector('form,input,textarea,select,[download],button[aria-expanded]')).toBeNull()
  }
  function counts() {
    return filters().map((btn, i) => {
      const label = t.filters[labels[i] ?? 'all']
      expect(btn.textContent).toContain(label)
      return (btn.textContent ?? '').replace(label, '').trim()
    })
  }
  function inbox() {
    const view = get('[data-desktop-view-state=empty]')
    const heading = Array.from(view.querySelectorAll('h2')).find((el) => el.textContent === t.panes.inboxTitle)
    const header = heading?.parentElement
    if (!header?.parentElement) throw Error('Missing inbox heading')
    return { count: (header.textContent ?? '').replace(t.panes.inboxTitle, '').trim(), pane: header.parentElement }
  }
  function unmeasured() {
    const values = counts()
    expect(values).not.toContain('0')
    for (const value of values) expect(value === '' || /^[—–-]$/.test(value) || unknown.test(value)).toBe(true)
  }
  function unread() {
    const { count, pane } = inbox()
    expect(count).not.toMatch(/\d/)
    expect(pane.textContent).toMatch(unknown)
    expect(pane.textContent).not.toContain(t.panes.emptyTitle)
    expect(pane.textContent).not.toContain(t.panes.emptyBody)
    const link = get<HTMLAnchorElement>('a[href="/site"]', pane)
    expect(link.textContent?.trim()).toBeTruthy()
    expect(link.textContent).not.toMatch(/发布|publish/i)
    expect(pane.querySelector('li')).toBeNull()
  }
  it(locale + '：全量列表未提供，七个状态及切换后都不能凭空统计', async () => {
    await mount()
    unmeasured()
    await filter(3)
    unmeasured()
    expect(get('button[role=checkbox]').getAttribute('aria-checked')).toBe('false')
  })
  it(locale + '：默认左栏不宣称零封、暂无来信或网站未发布，保留网站入口', async () => {
    await mount()
    unread()
    await filter(1)
    unread()
  })
  it(locale + '：导出按钮仅打开说明，不把未读数据说成没有记录', async () => {
    await mount()
    const trigger = Array.from(host.querySelectorAll<HTMLButtonElement>('header button')).find((btn) => btn.textContent === t.actions.exportCsv)
    if (!trigger) throw Error('Missing export information')
    expect(trigger.disabled).toBe(false)
    await act(async () => trigger.click())
    const sheet = get('[role=dialog][data-slot=sheet-content]', document)
    expect(sheet.textContent).toContain(t.infoSheet.exportTitle)
    expect(sheet.querySelector('a,form,[download]')).toBeNull()
    expect(sheet.textContent).not.toContain(t.infoSheet.exportBody)
    expect(sheet.textContent).toMatch(unknown)
  })
  it(locale + '：显式提供空集才呈现原零值与空态', async () => {
    await mount({ items: [] })
    expect(counts()).toEqual(labels.map(() => '0'))
    expect(inbox().count).toBe('0')
    expect(inbox().pane.textContent).toContain(t.panes.emptyTitle)
    expect(inbox().pane.querySelector('a[href="/site"]')).not.toBeNull()
  })
  it(locale + '：已给定的合成行按实际数量、状态、原顺序呈现，筛选只改变命中数', async () => {
    await mount({ items })
    const actual = ['2', '1', '0', '1', '0', '0', '0']
    expect(counts()).toEqual(actual)
    expect(inbox().count).toBe('2')
    expect(inbox().pane.textContent).toMatch(/Row A.*Row B/)
    await filter(3)
    expect(counts()).toEqual(actual)
    expect(inbox().count).toBe('1')
    expect(inbox().pane.textContent).toContain('Row B')
    expect(inbox().pane.textContent).not.toContain('Row A')
    await filter(6)
    expect(inbox().count).toBe('0')
    expect(inbox().pane.textContent).toContain(t.panes.emptyTitle)
  })
  it(locale + '：加载与失败仍交给既有三态，重试回到未接入视图而非已查空', async () => {
    await mount({ initialState: 'loading' })
    expect(get('[data-desktop-view-state=loading]').getAttribute('aria-busy')).toBe('true')
    await mount({ initialState: 'error' })
    expect(get('[data-desktop-view-state=error] [role=alert]')).toBeTruthy()
    await act(async () => get<HTMLButtonElement>('button[data-action=desktop-retry]').click())
    unread()
    unmeasured()
  })
  it(locale + '：同一工作台从已提供到不再提供时，清除旧行而不替换成确定的空集', async () => {
    await mount({ items })
    expect(inbox().count).toBe('2')
    await mount()
    expect(host.textContent).not.toMatch(/Row A|Row B/)
    unread()
    await mount({ items: [] })
    expect(inbox().count).toBe('0')
  })
}
