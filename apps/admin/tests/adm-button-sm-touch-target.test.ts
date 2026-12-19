// @vitest-environment happy-dom
// Wave 4 Track-2 P1 ADM-BUTTON-SM-TOUCH-TARGET 独立验收测试（J2-03）：
// 核验 apps/admin/src/components/ui/** 全部按钮与交互触控原语满足 Tokens v2 / MWG form-factor-adaptation >= 44px（min-h-11 / size-11）触控目标。

import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Button, buttonVariants } from '@/components/ui/button'
import { DatePicker } from '@/components/ui/date-picker'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { MultiSelect } from '@/components/ui/multi-select'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control'
import { SortableHeader } from '@/components/ui/sortable-header'
import { InfoPopover } from '@/components/ui/tooltip'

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

async function mount(node: ReactNode): Promise<void> {
  await act(async () => root.render(node))
}

function classTokensOf(el: Element | null | undefined): Set<string> {
  const raw = (el?.getAttribute('class') ?? '').trim()
  return new Set(raw ? raw.split(/\s+/) : [])
}

describe('ADM-BUTTON-SM-TOUCH-TARGET · 商户后台交互原语 >= 44px（min-h-11 / size-11）触控目标验收', () => {
  it('1. Button（sm / default / icon）均具备 >= 44px 最小触控尺寸（min-h-11 / size-11 / min-w-11）', async () => {
    const smTokens = new Set(buttonVariants({ size: 'sm' }).split(/\s+/))
    const defaultTokens = new Set(buttonVariants({ size: 'default' }).split(/\s+/))
    const iconTokens = new Set(buttonVariants({ size: 'icon' }).split(/\s+/))

    expect(smTokens.has('min-h-11')).toBe(true)
    expect(defaultTokens.has('min-h-11')).toBe(true)
    expect(iconTokens.has('size-11')).toBe(true)
    expect(iconTokens.has('min-h-11')).toBe(true)
    expect(iconTokens.has('min-w-11')).toBe(true)

    await mount(h('div', null, h(Button, { size: 'sm' }, '紧凑操作'), h(Button, { size: 'icon', 'aria-label': '设置' }, '⚙')))
    const rendered = Array.from(container.querySelectorAll('[data-slot="button"]'))
    expect(classTokensOf(rendered[0]).has('min-h-11')).toBe(true)
    expect(classTokensOf(rendered[1]).has('min-h-11')).toBe(true)
    expect(classTokensOf(rendered[1]).has('min-w-11')).toBe(true)
  })

  it('2. SegmentedControlItem 具备 min-h-11，消除旧版 < 44px 的 min-h-8', async () => {
    await mount(
      h(
        SegmentedControl,
        { value: 'day', 'aria-label': '时间范围' },
        h(SegmentedControlItem, { value: 'day' }, '按日'),
        h(SegmentedControlItem, { value: 'week' }, '按周'),
      ),
    )
    const items = Array.from(container.querySelectorAll('[data-slot="segmented-control-item"]'))
    expect(items).toHaveLength(2)
    for (const item of items) {
      const tokens = classTokensOf(item)
      expect(tokens.has('min-h-11')).toBe(true)
      expect(tokens.has('min-h-8')).toBe(false)
    }
  })

  it('3. DropdownMenuItem 与 DropdownMenuRadioItem 具备 min-h-11 触控行高', async () => {
    await mount(
      h(
        DropdownMenu,
        { open: true },
        h(DropdownMenuTrigger, { asChild: true }, h(Button, { size: 'sm' }, '菜单')),
        h(
          DropdownMenuContent,
          null,
          h(DropdownMenuItem, null, '编辑草稿'),
          h(DropdownMenuRadioGroup, { value: 'latest' }, h(DropdownMenuRadioItem, { value: 'latest' }, '最新优先')),
        ),
      ),
    )
    const menuItem = document.body.querySelector('[data-slot="dropdown-menu-item"]')
    const radioItem = document.body.querySelector('[data-slot="dropdown-menu-radio-item"]')
    expect(menuItem).toBeTruthy()
    expect(radioItem).toBeTruthy()
    expect(classTokensOf(menuItem).has('min-h-11')).toBe(true)
    expect(classTokensOf(radioItem).has('min-h-11')).toBe(true)
  })

  it('4. SortableHeader 排序触发按钮具备 min-h-11，消除旧版 min-h-[38px]', async () => {
    await mount(h('table', null, h('thead', null, h('tr', null, h(SortableHeader, { sort: 'asc', onSort: () => {} }, '最近更新')))))
    const sortBtn = container.querySelector('[data-slot="sortable-header"] button[type="button"]')
    expect(sortBtn).toBeTruthy()
    const tokens = classTokensOf(sortBtn)
    expect(tokens.has('min-h-11')).toBe(true)
    expect(tokens.has('min-h-[38px]')).toBe(false)
  })

  it('5. DatePicker 触发器、上/下月翻页按钮与日期单元格按钮均满足 >= 44px（min-h-11 / size-11）', async () => {
    await mount(
      h(DatePicker, {
        value: '2026-12-19',
        prevMonthLabel: '上个月',
        nextMonthLabel: '下个月',
      }),
    )
    const trigger = container.querySelector<HTMLButtonElement>('[data-slot="date-picker-trigger"]')
    expect(trigger).toBeTruthy()
    const triggerTokens = classTokensOf(trigger)
    expect(triggerTokens.has('min-h-11')).toBe(true)
    expect(triggerTokens.has('h-9')).toBe(false)

    await act(async () => {
      trigger?.click()
    })

    const prevBtn = document.body.querySelector('button[aria-label="上个月"]')
    const nextBtn = document.body.querySelector('button[aria-label="下个月"]')
    const dayBtns = Array.from(document.body.querySelectorAll('button[data-date]'))
    expect(prevBtn).toBeTruthy()
    expect(nextBtn).toBeTruthy()
    expect(dayBtns.length).toBeGreaterThan(20)

    for (const navBtn of [prevBtn, nextBtn]) {
      const tokens = classTokensOf(navBtn)
      expect(tokens.has('size-11')).toBe(true)
      expect(tokens.has('min-h-11')).toBe(true)
      expect(tokens.has('size-7')).toBe(false)
    }

    for (const dayBtn of dayBtns) {
      const tokens = classTokensOf(dayBtn)
      expect(tokens.has('size-11')).toBe(true)
      expect(tokens.has('min-h-11')).toBe(true)
      expect(tokens.has('size-8')).toBe(false)
    }
  })

  it('6. MultiSelect 容器、触发器、下拉选项与标签移除按钮全部满足 >= 44px 触控区域', async () => {
    await mount(
      h(MultiSelect, {
        options: [
          { value: 'en', label: '英语' },
          { value: 'de', label: '德语' },
        ],
        value: ['en'],
        onChange: () => {},
        placeholder: '添加语种…',
        removeLabel: (label) => `移除 ${label}`,
      }),
    )

    const box = container.querySelector('[data-slot="multi-select"]')
    const trigger = container.querySelector<HTMLButtonElement>('[data-slot="multi-select-trigger"]')
    const removeBtn = container.querySelector<HTMLButtonElement>('button[aria-label="移除 英语"]')
    expect(box).toBeTruthy()
    expect(trigger).toBeTruthy()
    expect(removeBtn).toBeTruthy()

    expect(classTokensOf(box).has('min-h-11')).toBe(true)
    expect(classTokensOf(trigger).has('min-h-11')).toBe(true)

    const removeClass = removeBtn?.getAttribute('class') ?? ''
    const removeTokens = classTokensOf(removeBtn)
    const hasExpandedHitTarget = removeTokens.has('min-h-11') || /\bafter:-inset-/.test(removeClass)
    expect(hasExpandedHitTarget).toBe(true)

    await act(async () => {
      trigger?.click()
    })

    const options = Array.from(document.body.querySelectorAll('button[role="option"]'))
    expect(options).toHaveLength(2)
    for (const opt of options) {
      const tokens = classTokensOf(opt)
      expect(tokens.has('min-h-11')).toBe(true)
      expect(tokens.has('h-9')).toBe(false)
    }
  })

  it('7. InfoPopover 触发按钮具备 min-h-11 与 min-w-11', async () => {
    await mount(
      h(InfoPopover, {
        triggerLabel: '字段来源说明',
        title: '取值来源',
        body: '来自已确认企业事实账本。',
      }),
    )
    const infoBtn = container.querySelector('[data-slot="info-popover-trigger"]')
    expect(infoBtn).toBeTruthy()
    const tokens = classTokensOf(infoBtn)
    expect(tokens.has('min-h-11')).toBe(true)
    expect(tokens.has('min-w-11')).toBe(true)
  })
})
