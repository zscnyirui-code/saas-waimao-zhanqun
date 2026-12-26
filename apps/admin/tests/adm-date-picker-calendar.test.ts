// @vitest-environment happy-dom
// DatePicker 内部为 react-day-picker：语言随页面、键盘选日、可选范围、日期值不受时区影响。
import { Dialog } from 'radix-ui'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DatePicker, type DatePickerProps } from '@/components/ui/date-picker'

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  document.documentElement.lang = ''
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function open(lang: string, props: DatePickerProps) {
  document.documentElement.lang = lang
  await act(async () => root.render(h(DatePicker, props)))
  await act(async () => host.querySelector<HTMLButtonElement>('button')?.click())
  const calendar = document.querySelector<HTMLElement>('[data-slot="date-picker-calendar"]')
  if (!calendar) throw new Error('calendar did not open')
  return calendar
}
const day = (iso: string) => document.querySelector<HTMLButtonElement>(`button[data-date="${iso}"]`)
async function press(key: string) {
  await act(async () => {
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
}

describe('DatePicker 日历', () => {
  it.each([
    ['zh-CN', '2026年12月', '一', '上个月'],
    ['en', 'December 2026', 'Su', 'Go to the Previous Month'],
  ])('页面语言 %s：标题、首列星期与翻页名称随页面', async (lang, title, firstWeekday, previous) => {
    const calendar = await open(lang, { value: '2026-12-18' })
    expect(calendar.textContent).toContain(title)
    expect(calendar.querySelector('thead th')?.textContent).toBe(firstWeekday)
    const label = calendar.querySelector('button')?.getAttribute('aria-label') ?? ''
    expect(label).toContain(previous)
  })

  it('打开后焦点在已选日，方向键移动、跨月，点击提交纯日历串', async () => {
    const onChange = vi.fn()
    await open('en', { value: '2026-12-31', onChange })
    expect(document.activeElement).toBe(day('2026-12-31'))
    await press('ArrowRight')
    expect(document.activeElement).toBe(day('2027-01-01'))
    await press('ArrowDown')
    expect(document.activeElement).toBe(day('2027-01-08'))
    await act(async () => (document.activeElement as HTMLButtonElement).click())
    expect(onChange).toHaveBeenCalledWith('2027-01-08')
  })

  it('放在模态抽屉里打开时，焦点同样落在已选日，方向键可移动', async () => {
    const drawer = h(
      Dialog.Root,
      { defaultOpen: true },
      h(Dialog.Portal, null, h(Dialog.Content, { 'aria-describedby': undefined }, h(Dialog.Title, null, 'Quote'), h(DatePicker, { value: '2026-12-18' }))),
    )
    await act(async () => root.render(drawer))
    const trigger = document.querySelector<HTMLButtonElement>('[data-slot="date-picker-trigger"]')
    trigger?.focus()
    await act(async () => trigger?.click())
    expect(document.activeElement).toBe(day('2026-12-18'))
    await press('ArrowRight')
    expect(document.activeElement).toBe(day('2026-12-19'))
  })

  it('min / max 之外的日期与月份不可选', async () => {
    const onChange = vi.fn()
    const calendar = await open('en', { value: '2026-12-18', min: '2026-12-10', max: '2026-12-20', onChange })
    expect(day('2026-12-09')?.disabled).toBe(true)
    expect(day('2026-12-10')?.disabled).toBe(false)
    expect(day('2026-12-21')?.disabled).toBe(true)
    await act(async () => day('2026-12-21')?.click())
    expect(onChange).not.toHaveBeenCalled()
    for (const nav of Array.from(calendar.querySelectorAll('button[aria-label*="Month"]'))) {
      expect(nav.getAttribute('aria-disabled')).toBe('true')
    }
  })

  it.each(['Pacific/Kiritimati', 'America/Los_Angeles'])('%s 时区下所选日期原样返回', async (zone) => {
    vi.stubEnv('TZ', zone)
    const onChange = vi.fn()
    await open('zh-CN', { value: '2026-03-08', onChange })
    expect(day('2026-03-08')?.getAttribute('data-selected')).toBe('true')
    await act(async () => day('2026-03-08')?.click())
    expect(onChange).toHaveBeenCalledWith('2026-03-08')
  })
})
