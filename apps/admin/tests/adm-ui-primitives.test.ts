// @vitest-environment happy-dom
// ADM-UI-PRIMITIVES 验收（独立测试，J2-03）：
// 严格对齐 Figma 7mr9fvY1SlHWP3QUu2ndvK 页 0:1 区块 2286:261（13 个表单与结构共用原语）与 2274:16431（DataRow 312:169829），
// 以及 DESIGN-COMPLETENESS-AUDIT-2026-12-12.md §4.4（优先基于依赖里的 radix-ui，不自造轮子）。
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const UI_DIR = resolve(HERE, '../src/components/ui')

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

describe('ADM-UI-PRIMITIVES · 依赖与 Radix 规范检查（审计 §4.4）', () => {
  it('交互原语（Accordion / SegmentedControl / DatePicker / Tooltip / MultiSelect）基于 radix-ui 实现', () => {
    for (const file of ['accordion.tsx', 'segmented-control.tsx', 'date-picker.tsx', 'tooltip.tsx', 'multi-select.tsx']) {
      const src = readFileSync(resolve(UI_DIR, file), 'utf8')
      expect(src, `${file} 必须引用 radix-ui`).toMatch(/from\s+['"]radix-ui['"]/)
    }
  })

  it('共用原语全部使用 Tokens v2 变量类，不硬编码十六进制色值', () => {
    const files = [
      'textarea.tsx',
      'breadcrumb.tsx',
      'stepper.tsx',
      'accordion.tsx',
      'segmented-control.tsx',
      'sortable-header.tsx',
      'upload-dropzone.tsx',
      'date-picker.tsx',
      'tooltip.tsx',
      'multi-select.tsx',
      'skeleton.tsx',
      'data-row.tsx',
    ]
    for (const file of files) {
      const src = readFileSync(resolve(UI_DIR, file), 'utf8')
      expect(src, `${file} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }
  })
})

describe('ADM-UI-PRIMITIVES · 表单与导航原语', () => {
  it('Textarea（2286:304）：关联 label/hint/error、显示字数统计并支持 disabled 与 aria-invalid', async () => {
    const { Textarea } = await import('@/components/ui/textarea')
    const html = renderToStaticMarkup(
      h(Textarea, {
        id: 'req-note',
        label: '需求说明',
        hint: '可选',
        error: '请至少写 10 个字',
        maxLength: 500,
        value: '工业水泵',
        onChange: () => {},
      }),
    )
    expect(html).toContain('<label for="req-note"')
    expect(html).toContain('aria-invalid="true"')
    expect(html).toContain('role="alert"')
    expect(html).toContain('请至少写 10 个字')
    expect(html).toContain('4 / 500')
  })

  it('Breadcrumb（2286:321）：语义 nav + ol，当前页标 aria-current="page"', async () => {
    const { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } = await import('@/components/ui/breadcrumb')
    const html = renderToStaticMarkup(
      h(
        Breadcrumb,
        { 'aria-label': '面包屑' },
        h(
          BreadcrumbList,
          null,
          h(BreadcrumbItem, null, h(BreadcrumbLink, { href: '/sites' }, '网站')),
          h(BreadcrumbSeparator, null),
          h(BreadcrumbItem, null, h(BreadcrumbPage, null, '首页')),
        ),
      ),
    )
    expect(html).toContain('<nav')
    expect(html).toContain('<ol')
    expect(html).toContain('href="/sites"')
    expect(html).toContain('aria-current="page"')
  })

  it('Stepper & StepperItem（2286:344 / 2286:345）：支持 done / current / upcoming / error 四态与 aria-current="step"', async () => {
    const { Stepper, StepperItem } = await import('@/components/ui/stepper')
    const html = renderToStaticMarkup(
      h(
        Stepper,
        { 'aria-label': '建站进度' },
        h(StepperItem, { step: 1, label: '上传资料', state: 'done' }),
        h(StepperItem, { step: 2, label: '核对事实', state: 'current' }),
        h(StepperItem, { step: 3, label: '生成网站', state: 'upcoming' }),
        h(StepperItem, { step: 4, label: '核对失败', state: 'error' }),
      ),
    )
    expect(html).toContain('aria-current="step"')
    expect(html).toContain('data-state="done"')
    expect(html).toContain('data-state="current"')
    expect(html).toContain('data-state="upcoming"')
    expect(html).toContain('data-state="error"')
  })
})

describe('ADM-UI-PRIMITIVES · Radix 交互原语', () => {
  it('Accordion（2286:381）：点击触发器可展开与折叠内容', async () => {
    const { Accordion, AccordionContent, AccordionItem, AccordionTrigger } = await import('@/components/ui/accordion')
    await mount(
      h(
        Accordion,
        { type: 'single', collapsible: true },
        h(AccordionItem, { value: 'adv' }, h(AccordionTrigger, null, '高级设置'), h(AccordionContent, null, '这里放次要选项')),
      ),
    )
    const trigger = container.querySelector<HTMLButtonElement>('button')
    expect(trigger).toBeTruthy()
    expect(trigger?.getAttribute('aria-expanded')).toBe('false')
    await act(async () => {
      trigger?.click()
    })
    expect(trigger?.getAttribute('aria-expanded')).toBe('true')
    expect(container.textContent).toContain('这里放次要选项')
  })

  it('SegmentedControl（2286:407）：单选切换触发 onValueChange 并同步 data-state', async () => {
    const { SegmentedControl, SegmentedControlItem } = await import('@/components/ui/segmented-control')
    const onValueChange = vi.fn()
    await mount(
      h(
        SegmentedControl,
        { value: 'day', onValueChange, 'aria-label': '统计周期' },
        h(SegmentedControlItem, { value: 'day' }, '按日'),
        h(SegmentedControlItem, { value: 'week' }, '按周'),
        h(SegmentedControlItem, { value: 'month' }, '按月'),
      ),
    )
    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
    expect(buttons).toHaveLength(3)
    expect(buttons[0]?.getAttribute('data-state')).toBe('on')
    await act(async () => {
      buttons[1]?.click()
    })
    expect(onValueChange).toHaveBeenCalledWith('week')
  })

  it('SortableHeader（2286:424）：仅排序列设置 aria-sort（不写 aria-sort="none"），按钮在 th 内触发 onSort', async () => {
    const { SortableHeader } = await import('@/components/ui/sortable-header')
    const onSort = vi.fn()
    await mount(
      h(
        'table',
        null,
        h(
          'thead',
          null,
          h(
            'tr',
            null,
            h(SortableHeader, { sort: 'none', onSort }, '最近更新'),
            h(SortableHeader, { sort: 'asc', onSort }, '询盘数'),
            h(SortableHeader, { sort: 'desc', onSort }, '金额'),
          ),
        ),
      ),
    )
    const ths = Array.from(container.querySelectorAll('th'))
    expect(ths[0]?.getAttribute('aria-sort')).toBeNull()
    expect(ths[1]?.getAttribute('aria-sort')).toBe('ascending')
    expect(ths[2]?.getAttribute('aria-sort')).toBe('descending')
    const btn = ths[0]?.querySelector<HTMLButtonElement>('button[type="button"]')
    expect(btn).toBeTruthy()
    await act(async () => {
      btn?.click()
    })
    expect(onSort).toHaveBeenCalledTimes(1)
  })

  it('UploadDropzone（2287:316）：支持 default/dragover/uploading/error/done 五态与原生文件输入', async () => {
    const { UploadDropzone } = await import('@/components/ui/upload-dropzone')
    const uploading = renderToStaticMarkup(
      h(UploadDropzone, {
        state: 'uploading',
        title: '正在上传 规格书.pdf',
        hint: '已传 62%，可以继续操作别的',
        progress: 62,
      }),
    )
    expect(uploading).toContain('role="progressbar"')
    expect(uploading).toContain('aria-valuenow="62"')
    expect(uploading).toContain('type="file"')

    const errored = renderToStaticMarkup(
      h(UploadDropzone, {
        state: 'error',
        title: '规格书.pdf 没有上传成功',
        hint: '文件超过 50 MB，压缩后再试',
      }),
    )
    expect(errored).toContain('role="alert"')
    expect(errored).toContain('data-state="error"')

    const done = renderToStaticMarkup(
      h(UploadDropzone, {
        state: 'done',
        title: '规格书.pdf 已上传',
        hint: '已开始解析，完成后通知你',
      }),
    )
    expect(done).toContain('role="status"')
    expect(done).toContain('data-state="done"')
  })

  it('DatePicker（2287:423）：点击展开日历并选择 YYYY-MM-DD 日期', async () => {
    const { DatePicker } = await import('@/components/ui/date-picker')
    const onChange = vi.fn()
    await mount(
      h(DatePicker, {
        value: '2026-12-18',
        onChange,
        placeholder: '选择日期',
        prevMonthLabel: '上个月',
        nextMonthLabel: '下个月',
      }),
    )
    const trigger = container.querySelector<HTMLButtonElement>('button')
    expect(trigger?.textContent).toContain('2026-12-18')
    await act(async () => {
      trigger?.click()
    })
    const dayBtn = document.body.querySelector<HTMLButtonElement>('button[data-date="2026-12-20"]')
    expect(dayBtn).toBeTruthy()
    await act(async () => {
      dayBtn?.click()
    })
    expect(onChange).toHaveBeenCalledWith('2026-12-20')
  })

  it('Tooltip & InfoPopover（2287:433）：导出 Radix Tooltip 与带标题/正文的 InfoPopover', async () => {
    const { InfoPopover, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } = await import('@/components/ui/tooltip')
    const tipHtml = renderToStaticMarkup(
      h(TooltipProvider, null, h(Tooltip, null, h(TooltipTrigger, { type: 'button' }, '提示'), h(TooltipContent, null, '简短说明'))),
    )
    expect(tipHtml).toContain('提示')

    await mount(
      h(InfoPopover, {
        triggerLabel: '查看原因',
        title: '为什么是“待核对”？',
        body: '这个数字来自上传的规格书第 3 页，还没有人确认。',
      }),
    )
    const btn = container.querySelector<HTMLButtonElement>('button')
    expect(btn?.getAttribute('aria-label')).toBe('查看原因')
    await act(async () => {
      btn?.click()
    })
    expect(document.body.textContent).toContain('为什么是“待核对”？')
  })

  it('MultiSelect（2287:476 Combobox）：展示已选标签、支持点击移除与展开勾选新选项', async () => {
    const { MultiSelect } = await import('@/components/ui/multi-select')
    const onChange = vi.fn()
    const options = [
      { value: 'en', label: '英语' },
      { value: 'de', label: '德语' },
      { value: 'es', label: '西班牙语' },
    ]
    await mount(
      h(MultiSelect, {
        options,
        value: ['en', 'de'],
        onChange,
        placeholder: '添加语言…',
        removeLabel: (label: string) => `移除 ${label}`,
      }),
    )
    expect(container.textContent).toContain('英语')
    expect(container.textContent).toContain('德语')
    const removeBtn = container.querySelector<HTMLButtonElement>('button[aria-label="移除 德语"]')
    expect(removeBtn).toBeTruthy()
    await act(async () => {
      removeBtn?.click()
    })
    expect(onChange).toHaveBeenCalledWith(['en'])

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"], button[aria-expanded]')
    await act(async () => {
      trigger?.click()
    })
    const esOption = document.body.querySelector<HTMLButtonElement>('button[data-option-value="es"]')
    expect(esOption).toBeTruthy()
    await act(async () => {
      esOption?.click()
    })
    expect(onChange).toHaveBeenCalledWith(['en', 'de', 'es'])
  })
})

describe('ADM-UI-PRIMITIVES · 骨架屏与数据展示（2287:483 / 2287:515 / 312:169829）', () => {
  it('SkeletonCard 与 SkeletonTable 渲染无障碍加载状态且动画挂在 motion-safe 下', async () => {
    const { SkeletonCard, SkeletonTable } = await import('@/components/ui/skeleton')
    const cardHtml = renderToStaticMarkup(h(SkeletonCard, { label: '正在加载卡片' }))
    expect(cardHtml).toContain('role="status"')
    expect(cardHtml).toContain('正在加载卡片')
    expect(cardHtml).toContain('motion-safe:animate-pulse')

    const tableHtml = renderToStaticMarkup(h(SkeletonTable, { rows: 4, columns: 3, label: '正在加载表格' }))
    expect(tableHtml).toContain('role="status"')
    expect(tableHtml).toContain('正在加载表格')
    expect(tableHtml).toContain('data-slot="skeleton-table"')
  })

  it('DataRow（312:169829）：自适应高度键值行渲染标签与值', async () => {
    const { DataRow } = await import('@/components/ui/data-row')
    const html = renderToStaticMarkup(h(DataRow, { label: '公司名称', value: '华东精密泵业有限公司' }))
    expect(html).toContain('data-slot="data-row"')
    expect(html).toContain('公司名称')
    expect(html).toContain('华东精密泵业有限公司')
  })
})
