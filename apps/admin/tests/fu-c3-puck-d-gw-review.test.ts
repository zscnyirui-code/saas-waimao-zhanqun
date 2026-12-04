// FU-C3-PUCK-D-GW 安全审查回归（审查发现 C1a）：页面里多行文字（含 \n、\t、\r）中的个人信息也要判为 PERSONAL。
// 由非实现方编写并锁定，实现者不得修改。页面用 coreRegistry 的合法区块（Hero、CtaBanner）及其默认值构造。
//
// 假设：classifyAiEditDataLevel 只返回 'INTERNAL' 或 'PERSONAL'；coreRegistry 默认值里不含个人信息（有自检用例）。

import { coreRegistry, type PageData } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'

async function classify(input: { page: PageData; instruction: string }): Promise<string> {
  const m = (await import('../src/editor/ai-data-level.ts')) as unknown as { classifyAiEditDataLevel?: (i: { page: PageData; instruction: string }) => string }
  if (typeof m.classifyAiEditDataLevel !== 'function') throw new Error('ai-data-level.ts 没有导出 classifyAiEditDataLevel')
  return m.classifyAiEditDataLevel(input)
}

const defaults = (type: string): Record<string, unknown> => {
  const def = coreRegistry.get(type)
  if (!def) throw new Error(`coreRegistry 没有区块 ${type}`)
  return structuredClone(def.defaults as Record<string, unknown>)
}
const block = (type: string, id: string, extra: Record<string, unknown> = {}) => ({ type, props: { ...defaults(type), ...extra, id } })

function page(heroExtra: Record<string, unknown> = {}): PageData {
  return {
    root: { props: { title: 'Home', description: 'Factory direct LED lamps' } },
    content: [block('Hero', 'hero-1', heroExtra), block('CtaBanner', 'cta-1')],
  } as unknown as PageData
}

const PERSONAL_TEXTS: [string, string][] = [
  ['中文 + \\n + 国内手机号', '联系我们\n13800138000'],
  ['Call + \\n + 国际号码', 'Call\n+1 415 555 0100'],
  ['tel: + \\n + 区号座机', 'tel:\n0755-12345678'],
  ['姓名： + \\n + 中文姓名', '姓名：\n张三'],
  ['WeChat: + \\n + 微信号', 'WeChat:\nabc_123'],
  ['Phone: + \\t + 国际号码', 'Phone:\t+1 415 555 0100'],
  ['中文 + \\r + 国内手机号', '手机\r13800138000'],
  ['中文 + \\r\\n + 国内手机号', '热线\r\n13912345678'],
]

describe('C1a classifyAiEditDataLevel：多行文字里的个人信息', () => {
  it('自检：coreRegistry 默认值构成的页面、普通指令：INTERNAL', async () => {
    expect(await classify({ page: page(), instruction: 'make the headline bolder' })).toBe('INTERNAL')
  })

  for (const [name, text] of PERSONAL_TEXTS) {
    it(`Hero 标题为 ${name}：PERSONAL`, async () => {
      expect(await classify({ page: page({ headline: text }), instruction: 'make it shorter' })).toBe('PERSONAL')
    })
  }

  it('个人信息在嵌套的插槽子区块里（Section.children 的 CtaBanner）：PERSONAL', async () => {
    const p = {
      root: { props: { title: 'Home' } },
      content: [block('Hero', 'hero-1'), block('Section', 'sec-1', { children: [block('CtaBanner', 'cta-2', { headline: '联系我们\n13800138000' })] })],
    } as unknown as PageData
    expect(await classify({ page: p, instruction: 'translate it' })).toBe('PERSONAL')
  })

  it('个人信息在 root.props 的多行文字里：PERSONAL', async () => {
    const p = page()
    ;(p.root as unknown as { props: Record<string, unknown> }).props.description = 'Contact\n+1 415 555 0100'
    expect(await classify({ page: p, instruction: 'translate it' })).toBe('PERSONAL')
  })

  for (const [name, text] of [
    ['中英文多行介绍', '优质灯具\nQuality lamps\tsince 2001\r\nCE / RoHS'],
    ['多行型号与参数', 'Model VALVE-304\n220V 50Hz\nSKU13800138000'],
    ['字母紧跟号码', 'abc13800138000\nabcn13800138000'],
  ] as const) {
    it(`不含个人信息的多行文字（${name}）：INTERNAL`, async () => {
      expect(await classify({ page: page({ headline: text, subheadline: text }), instruction: 'make it shorter' })).toBe('INTERNAL')
    })
  }

  it('判级不改入参', async () => {
    const p = page({ headline: '联系我们\n13800138000' })
    const before = structuredClone(p)
    expect(await classify({ page: p, instruction: 'x' })).toBe('PERSONAL')
    expect(p).toEqual(before)
  })
})
