// C3-PUCK 验收（规格 docs/engineering/c3-puck-spec.md 第 E 节）：手机简易模式的纯函数。
// 由非实现方编写并锁定，实现者不得修改。
//
// 假设：
// - 规格写的 listBlocks(page, registry, locale) 返回 required 字段，但未写来源；
//   这里按第四个参数 requiredBlockIds（可选，缺省视为空）传入，与 toggleHidden 一致。
// - 这些函数只对 content 顶层区块操作：插槽里的子区块不列出，按 id 找子区块视为找不到（not_found）。
// - 必需区块“不能隐藏”只禁止从显示变为隐藏；已经隐藏的必需区块可以恢复显示。

import { AppError } from '@platform/core'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { listBlocks, moveBlock, toggleHidden } from '../src/editor/mobile-simple.ts'

const defaults = (type: string): Record<string, unknown> => structuredClone(coreRegistry.get(type)!.defaults as Record<string, unknown>)
const block = (type: string, id: string, extra: Record<string, unknown> = {}) => ({ type, props: { ...defaults(type), ...extra, id } })

function samplePage(): PageData {
  return {
    root: { props: { title: 'Home' } },
    content: [
      block('Hero', 'hero-1'),
      block('Section', 'sec-1', { hidden: true, children: [block('CtaBanner', 'cta-1')] }),
      block('Spacer', 'sp-1', { hidden: false }),
      block('InquiryForm', 'form-1'),
    ],
  } as PageData
}

const ids = (p: PageData) => (p.content as unknown as { props: { id: string } }[]).map((b) => b.props.id)
const propsOf = (p: PageData, id: string) => (p.content as unknown as { props: Record<string, unknown> }[]).find((b) => b.props.id === id)?.props

function expectAppError(fn: () => unknown, code: string): void {
  let caught: unknown
  try {
    fn()
  } catch (e) {
    caught = e
  }
  expect(caught, `expected AppError(${code})`).toBeInstanceOf(AppError)
  expect((caught as AppError).code).toBe(code)
}

describe('E.1 listBlocks', () => {
  it('按顺序列出顶层区块：id、type、label、hidden、required', () => {
    const list = listBlocks(samplePage(), coreRegistry, 'zh-CN', ['form-1'])
    expect(list).toEqual([
      { id: 'hero-1', type: 'Hero', label: '主视觉', hidden: false, required: false },
      { id: 'sec-1', type: 'Section', label: '区段', hidden: true, required: false },
      { id: 'sp-1', type: 'Spacer', label: '间距', hidden: false, required: false },
      { id: 'form-1', type: 'InquiryForm', label: '询价表单', hidden: false, required: true },
    ])
  })

  it('label 跟随 locale', () => {
    const list = listBlocks(samplePage(), coreRegistry, 'en', [])
    expect(list.map((b) => b.label)).toEqual(['Hero', 'Section', 'Spacer', 'Inquiry form'])
  })

  it('hidden 只认 props.hidden === true', () => {
    const page = samplePage() as any
    page.content[0].props.hidden = 'true'
    page.content[2].props.hidden = 1
    const list = listBlocks(page, coreRegistry, 'zh-CN', [])
    expect(list.map((b) => b.hidden)).toEqual([false, true, false, false])
  })

  it('不列出插槽里的子区块', () => {
    const list = listBlocks(samplePage(), coreRegistry, 'zh-CN', ['cta-1'])
    expect(list.map((b) => b.id)).not.toContain('cta-1')
    expect(list).toHaveLength(4)
  })

  it('不改入参', () => {
    const page = samplePage()
    const snap = structuredClone(page)
    listBlocks(page, coreRegistry, 'zh-CN', ['form-1'])
    expect(page).toEqual(snap)
  })
})

describe('E.2 moveBlock', () => {
  it('上移与下移交换相邻位置', () => {
    const page = samplePage()
    expect(ids(moveBlock(page, 'sp-1', 'up'))).toEqual(['hero-1', 'sp-1', 'sec-1', 'form-1'])
    expect(ids(moveBlock(page, 'sp-1', 'down'))).toEqual(['hero-1', 'sec-1', 'form-1', 'sp-1'])
  })

  it('返回新对象，不改入参，区块内容原样保留', () => {
    const page = samplePage()
    const snap = structuredClone(page)
    const next = moveBlock(page, 'sec-1', 'down')
    expect(next).not.toBe(page)
    expect(page).toEqual(snap)
    expect(propsOf(next, 'sec-1')).toEqual(propsOf(snap, 'sec-1'))
    expect(next.root).toEqual(snap.root)
  })

  it('第一个再上移、最后一个再下移时原样返回，不抛错', () => {
    const page = samplePage()
    const snap = structuredClone(page)
    let up: PageData | undefined
    let down: PageData | undefined
    expect(() => {
      up = moveBlock(page, 'hero-1', 'up')
    }).not.toThrow()
    expect(() => {
      down = moveBlock(page, 'form-1', 'down')
    }).not.toThrow()
    expect(up).toEqual(snap)
    expect(down).toEqual(snap)
    expect(page).toEqual(snap)
  })

  it('连续移动多步结果正确', () => {
    let p = samplePage()
    p = moveBlock(p, 'form-1', 'up')
    p = moveBlock(p, 'form-1', 'up')
    p = moveBlock(p, 'form-1', 'up')
    p = moveBlock(p, 'form-1', 'up') // 已到头
    expect(ids(p)).toEqual(['form-1', 'hero-1', 'sec-1', 'sp-1'])
  })

  it('找不到区块抛 not_found（插槽里的子区块不在顶层，也算找不到）', () => {
    expectAppError(() => moveBlock(samplePage(), 'nope', 'up'), 'not_found')
    expectAppError(() => moveBlock(samplePage(), 'cta-1', 'down'), 'not_found')
  })
})

describe('E.3 toggleHidden', () => {
  it('显示的区块切成隐藏，隐藏的切回显示', () => {
    const page = samplePage()
    const a = toggleHidden(page, 'hero-1', [])
    expect(propsOf(a, 'hero-1')?.hidden).toBe(true)
    const b = toggleHidden(a, 'hero-1', [])
    expect(propsOf(b, 'hero-1')?.hidden).not.toBe(true)
    const c = toggleHidden(page, 'sec-1', [])
    expect(propsOf(c, 'sec-1')?.hidden).not.toBe(true)
    expect(listBlocks(c, coreRegistry, 'zh-CN', []).find((x) => x.id === 'sec-1')?.hidden).toBe(false)
  })

  it('hidden:false 的区块切成隐藏', () => {
    expect(propsOf(toggleHidden(samplePage(), 'sp-1', []), 'sp-1')?.hidden).toBe(true)
  })

  it('返回新对象，不改入参，只动 hidden', () => {
    const page = samplePage()
    const snap = structuredClone(page)
    const next = toggleHidden(page, 'hero-1', ['form-1'])
    expect(next).not.toBe(page)
    expect(page).toEqual(snap)
    const { hidden, ...rest } = propsOf(next, 'hero-1')!
    expect(hidden).toBe(true)
    expect(rest).toEqual(propsOf(snap, 'hero-1'))
    expect(ids(next)).toEqual(ids(snap))
  })

  it('必需区块不能隐藏：抛 validation_failed，入参不变', () => {
    const page = samplePage()
    const snap = structuredClone(page)
    expectAppError(() => toggleHidden(page, 'form-1', ['form-1']), 'validation_failed')
    expectAppError(() => toggleHidden(page, 'hero-1', ['hero-1', 'form-1']), 'validation_failed')
    expect(page).toEqual(snap)
  })

  it('已经隐藏的必需区块可以恢复显示', () => {
    const next = toggleHidden(samplePage(), 'sec-1', ['sec-1'])
    expect(propsOf(next, 'sec-1')?.hidden).not.toBe(true)
  })

  it('找不到区块抛 not_found（插槽里的子区块也算找不到）', () => {
    expectAppError(() => toggleHidden(samplePage(), 'nope', []), 'not_found')
    expectAppError(() => toggleHidden(samplePage(), 'cta-1', []), 'not_found')
  })
})
