// ADM-UI 验收（docs/engineering/adm-ui-spec.md A2–A4、C2、D2）：cn、Button、Sheet、DropdownMenu、NumberTicker。
// 环境是 node，没有 DOM：组件一律用 react-dom/server 静态渲染 + React.createElement；Radix 的交互（开合、焦点陷阱）在这里测不了，
// 只断言触发器的可访问属性。被测模块一律动态导入，实现缺失时各用例单独失败，不拖垮整个文件。
import { createElement as h, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

const render = (el: ReactElement): string => renderToStaticMarkup(el)
const classOf = (html: string): string => /class="([^"]*)"/.exec(html)?.[1] ?? ''

describe('ADM-UI A2 cn()', () => {
  it('ADM-UI cn 合并多个类名，忽略 false / null / undefined / 空串', async () => {
    const { cn } = await import('@/lib/utils')
    expect(cn('a', 'b')).toBe('a b')
    expect(cn('a', false, null, undefined, '', 'b')).toBe('a b')
    expect(cn('a', { b: true, c: false })).toBe('a b')
    expect(cn(['a', ['b']])).toBe('a b')
  })

  it('ADM-UI cn 对 tailwind 冲突类去重，后者覆盖前者', async () => {
    const { cn } = await import('@/lib/utils')
    expect(cn('px-2 px-4')).toBe('px-4')
    expect(cn('px-2', 'px-4')).toBe('px-4')
    expect(cn('text-sm', 'text-lg')).toBe('text-lg')
    // 不冲突的类都保留
    expect(cn('px-2', 'py-4').split(' ').sort()).toEqual(['px-2', 'py-4'])
  })
})

describe('ADM-UI A3 Button', () => {
  it('ADM-UI Button 默认渲染原生 <button>，文字与传入的属性保留', async () => {
    const { Button } = await import('@/components/ui/button')
    const html = render(h(Button, { type: 'submit', 'aria-label': '退出登录' }, '退出'))
    expect(html.startsWith('<button')).toBe(true)
    expect(html).toContain('type="submit"')
    expect(html).toContain('aria-label="退出登录"')
    expect(html).toContain('>退出</button>')
  })

  it('ADM-UI Button 的 variant 产生不同的 class（default / secondary / ghost / outline 两两不同）', async () => {
    const { Button } = await import('@/components/ui/button')
    const variants = ['default', 'secondary', 'ghost', 'outline'] as const
    const classes = variants.map((variant) => classOf(render(h(Button, { variant }, 'x'))))
    for (const c of classes) expect(c.trim().length).toBeGreaterThan(0)
    expect(new Set(classes).size).toBe(variants.length)
    // 不传 variant 等同 default
    expect(classOf(render(h(Button, null, 'x')))).toBe(classes[0])
  })

  it('ADM-UI Button 的 size 产生不同的 class（sm / default / icon 两两不同）', async () => {
    const { Button } = await import('@/components/ui/button')
    const sizes = ['sm', 'default', 'icon'] as const
    const classes = sizes.map((size) => classOf(render(h(Button, { size }, 'x'))))
    expect(new Set(classes).size).toBe(sizes.length)
    expect(classOf(render(h(Button, null, 'x')))).toBe(classes[1])
  })

  it('ADM-UI Button 合并调用方的 className（冲突类以调用方为准）', async () => {
    const { Button } = await import('@/components/ui/button')
    const html = render(h(Button, { className: 'adm-ui-custom-class' }, 'x'))
    expect(classOf(html).split(/\s+/)).toContain('adm-ui-custom-class')
  })

  it('ADM-UI Button asChild 时渲染子元素（<a href>）而不是 <button>，并带上按钮样式', async () => {
    const { Button } = await import('@/components/ui/button')
    const html = render(h(Button, { asChild: true, variant: 'outline' }, h('a', { href: '/inquiries' }, '询盘')))
    expect(html.startsWith('<a')).toBe(true)
    expect(html).toContain('href="/inquiries"')
    expect(html).toContain('询盘')
    expect(html).not.toContain('<button')
    expect(classOf(html)).toBe(classOf(render(h(Button, { variant: 'outline' }, 'x'))))
  })

  it('ADM-UI 导出 buttonVariants（cva），可在非按钮元素上复用同一套样式', async () => {
    const mod = await import('@/components/ui/button')
    expect(typeof mod.buttonVariants).toBe('function')
    expect(mod.buttonVariants({ variant: 'ghost' })).not.toBe(mod.buttonVariants({ variant: 'default' }))
  })
})

describe('ADM-UI A3 Sheet（Radix Dialog）', () => {
  it('ADM-UI sheet.tsx 导出 Sheet / SheetTrigger / SheetContent / SheetTitle / SheetClose', async () => {
    const mod = (await import('@/components/ui/sheet')) as Record<string, unknown>
    for (const name of ['Sheet', 'SheetTrigger', 'SheetContent', 'SheetTitle', 'SheetClose']) {
      expect(mod[name], name).toBeTruthy()
    }
  })

  it('ADM-UI SheetTrigger 静态渲染为带可读名称的按钮，aria-haspopup="dialog"、aria-expanded="false"', async () => {
    const { Sheet, SheetTrigger } = await import('@/components/ui/sheet')
    const html = render(h(Sheet, null, h(SheetTrigger, { 'aria-label': '更多' }, '更多')))
    expect(html).toMatch(/^<button/)
    expect(html).toContain('aria-label="更多"')
    expect(html).toContain('aria-haspopup="dialog"')
    expect(html).toContain('aria-expanded="false"')
  })
})

describe('ADM-UI A3 DropdownMenu（Radix DropdownMenu）', () => {
  it('ADM-UI dropdown-menu.tsx 导出 DropdownMenu / Trigger / Content / Item', async () => {
    const mod = (await import('@/components/ui/dropdown-menu')) as Record<string, unknown>
    for (const name of ['DropdownMenu', 'DropdownMenuTrigger', 'DropdownMenuContent', 'DropdownMenuItem']) {
      expect(mod[name], name).toBeTruthy()
    }
  })

  it('ADM-UI DropdownMenuTrigger 静态渲染为带可读名称的按钮，aria-haspopup="menu"、aria-expanded="false"', async () => {
    const { DropdownMenu, DropdownMenuTrigger } = await import('@/components/ui/dropdown-menu')
    const html = render(h(DropdownMenu, null, h(DropdownMenuTrigger, { 'aria-label': 'Language' }, 'EN')))
    expect(html).toMatch(/^<button/)
    expect(html).toContain('aria-label="Language"')
    expect(html).toContain('aria-haspopup="menu"')
    expect(html).toContain('aria-expanded="false"')
  })
})

describe('ADM-UI A4 / C2 NumberTicker', () => {
  it('ADM-UI NumberTicker 静态渲染（服务端，无动画）直接输出终值', async () => {
    const { NumberTicker } = await import('@/components/magicui/number-ticker')
    const html = render(h(NumberTicker, { value: 1234 }))
    expect(html.replace(/<[^>]*>/g, '')).toMatch(/1,?234/)
  })

  it('ADM-UI NumberTicker 在 MotionConfig reducedMotion="always"（减少动效）下渲染终值，不从 0 起跳', async () => {
    const { NumberTicker } = await import('@/components/magicui/number-ticker')
    const { MotionConfig } = await import('motion/react')
    const html = render(h(MotionConfig, { reducedMotion: 'always' }, h(NumberTicker, { value: 87 })))
    const text = html.replace(/<[^>]*>/g, '').trim()
    expect(text).toMatch(/87/)
    expect(text).not.toMatch(/^0$/)
  })

  it('ADM-UI NumberTicker 终值为 0 时也输出 0（不是空白）', async () => {
    const { NumberTicker } = await import('@/components/magicui/number-ticker')
    const html = render(h(NumberTicker, { value: 0 }))
    expect(html.replace(/<[^>]*>/g, '').trim()).toBe('0')
  })
})
