// 验收测试：单种语言的页面数据的校验。
// 规格出处：C1-01（页面保存各语言的 Puck 数据）、C1-02（AI 输出校验、发布校验都由同一份结构生成）、C1-03（事实引用）、
//           C1-06（询盘入口）、C1-07（不允许自定义代码）、C1-08（组件版本）、C2-03（模型输出“区块类型加属性”的 JSON，由校验器把关）、
//           C6-04（质检的每一项给出位置、原因）、共用规范 §1 第 2 条（模型提方案，程序做决定）。
// 问题代码（unknown_block 等）是被测接口的一部分，用它来区分校验器报的是哪一类问题。

import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { type BlockDefinition, coreRegistry, createRegistry, defineBlock, type Issue, MAX_BLOCK_DEPTH, MAX_BLOCKS_PER_PAGE, type PageValidation, plainText, slot, validatePageData } from '../src/index.ts'
import { byZh, deepFreeze, makeBlock, makePage, parentResolves, richText, type TestBlock, uuid } from './helpers.ts'

const errorsOf = (r: PageValidation, code?: string): Issue[] => r.issues.filter((i) => i.level === 'error' && (code === undefined || i.code === code))

/** 每一项问题都要给出位置和原因（C6-04），位置要能在输入里找到 */
function expectWellFormedIssues(input: unknown, r: PageValidation): void {
  for (const issue of r.issues) {
    expect(['error', 'warning']).toContain(issue.level)
    expect(issue.code).toMatch(/^[a-z][a-z0-9_]*$/)
    expect(issue.message.trim()).not.toBe('')
    expect(issue.pointer === '' || issue.pointer.startsWith('/')).toBe(true)
    expect({ pointer: issue.pointer, parentExists: parentResolves(input, issue.pointer) }).toEqual({ pointer: issue.pointer, parentExists: true })
  }
}

function expectRejected(input: unknown, r: PageValidation): void {
  expect(r.ok).toBe(false)
  expect(r.data).toBeNull()
  expect(errorsOf(r).length).toBeGreaterThan(0)
  expectWellFormedIssues(input, r)
}

describe('合法的页面', () => {
  it('没有任何区块的页面在结构上是合法的', () => {
    const input = makePage([])
    const r = validatePageData(input, coreRegistry)
    expect(r.issues).toEqual([])
    expect(r.ok).toBe(true)
    expect(r.blockCount).toBe(0)
    expect(r.blockTypes).toEqual([])
    expect(r.inquiryEntries).toBe(0)
    expect(r.factRefs).toEqual([])
    expect(r.data).toEqual(input)
  })

  it('返回区块数、类型清单、询盘入口数、事实引用位置（含插槽里的）', () => {
    const input = makePage([
      makeBlock('主视觉', 'hero1'),
      makeBlock('区段', 'sec1', {
        children: [
          makeBlock('分栏', 'col1', {
            first: [makeBlock('富文本', 'rt1', { content: richText({ text: 'Rated power: ' }, { $fact: uuid(1) }) })],
            second: [
              makeBlock('工厂数字', 'fs1', {
                items: [
                  { label: 'Production lines', value: { $fact: uuid(2) } },
                  { label: 'Workers', value: { $fact: uuid(3) } },
                ],
              }),
            ],
          }),
        ],
      }),
      makeBlock('规格表', 'st1', { source: { kind: 'rows', rows: [{ label: 'Input voltage', value: { $fact: uuid(4) } }] } }),
      makeBlock('富文本', 'rt2'),
      makeBlock('询价表单', 'form1'),
      makeBlock('底部询盘条', 'bar1'),
    ])
    const r = validatePageData(input, coreRegistry)
    expect(r.issues).toEqual([])
    expect(r.ok).toBe(true)
    expect(r.data).toEqual(input)
    // hero1、sec1、col1、rt1、fs1、st1、rt2、form1、bar1
    expect(r.blockCount).toBe(9)
    const expectedTypes = ['主视觉', '区段', '分栏', '富文本', '工厂数字', '规格表', '询价表单', '底部询盘条'].map((zh) => byZh(zh).type).sort()
    expect([...r.blockTypes].sort()).toEqual(expectedTypes)
    expect(r.inquiryEntries).toBe(2)
    const refs = [...r.factRefs].sort((a, b) => a.pointer.localeCompare(b.pointer))
    expect(refs).toEqual(
      [
        { pointer: '/content/1/props/children/0/props/first/0/props/content/blocks/0/children/1', factId: uuid(1) },
        { pointer: '/content/1/props/children/0/props/second/0/props/items/0/value', factId: uuid(2) },
        { pointer: '/content/1/props/children/0/props/second/0/props/items/1/value', factId: uuid(3) },
        { pointer: '/content/2/props/source/rows/0/value', factId: uuid(4) },
      ].sort((a, b) => a.pointer.localeCompare(b.pointer)),
    )
  })

  it('同一条事实被引用两次，报两个位置', () => {
    const input = makePage([
      makeBlock('规格表', 'st1', {
        source: {
          kind: 'rows',
          rows: [
            { label: 'Rated power', value: { $fact: uuid(1) } },
            { label: 'Max power', value: { $fact: uuid(1) } },
          ],
        },
      }),
    ])
    const r = validatePageData(input, coreRegistry)
    expect(r.ok).toBe(true)
    expect(r.factRefs.map((f) => f.factId)).toEqual([uuid(1), uuid(1)])
    expect(new Set(r.factRefs.map((f) => f.pointer)).size).toBe(2)
  })

  it('插槽里的询盘入口也算数', () => {
    const input = makePage([makeBlock('区段', 'sec1', { children: [makeBlock('询价表单', 'form1')] })])
    const r = validatePageData(input, coreRegistry)
    expect(r.ok).toBe(true)
    expect(r.blockCount).toBe(2)
    expect(r.inquiryEntries).toBe(1)
  })

  it('没有询盘类区块的页面，询盘入口数是 0', () => {
    const r = validatePageData(makePage([makeBlock('主视觉', 'hero1'), makeBlock('富文本', 'rt1')]), coreRegistry)
    expect(r.ok).toBe(true)
    expect(r.inquiryEntries).toBe(0)
  })

  it('不改传入的数据', () => {
    const input = makePage([makeBlock('区段', 'sec1', { children: [makeBlock('富文本', 'rt1')] }), makeBlock('询价表单', 'form1')])
    const snapshot = structuredClone(input)
    deepFreeze(input)
    const r = validatePageData(input, coreRegistry)
    expect(r.ok).toBe(true)
    expect(input).toEqual(snapshot)
  })

  it('页面标题之外，描述、不收录标记、分享图是可选的页面属性', () => {
    const input = makePage([])
    input.root.props = { title: 'LED panel lights', description: 'Panel lights for offices.', noindex: true, ogImage: { assetId: uuid(9), alt: '' } }
    const r = validatePageData(input, coreRegistry)
    expect(r.issues).toEqual([])
    expect(r.ok).toBe(true)
  })
})

describe('不是页面的东西：报错而不是抛异常', () => {
  it.each([
    ['空值', null],
    ['未定义', undefined],
    ['数字', 42],
    ['HTML 字符串', '<html><body>hi</body></html>'],
    ['数组', []],
    ['空对象', {}],
    ['缺 content', { root: { props: { title: 'T' } } }],
    ['缺 root', { content: [] }],
    ['content 不是数组', { root: { props: { title: 'T' } }, content: 'none' }],
    ['root 是空值', { root: null, content: [] }],
    ['缺页面标题', { root: { props: {} }, content: [] }],
    ['页面标题是空的', { root: { props: { title: '' } }, content: [] }],
    ['页面标题带 HTML', { root: { props: { title: '<script>alert(1)</script>' } }, content: [] }],
    ['页面标题是事实引用（标题是文案，不是参数）', { root: { props: { title: { $fact: uuid(1) } } }, content: [] }],
  ])('%s', (_name, input) => {
    const r = validatePageData(input, coreRegistry)
    expect(r.ok).toBe(false)
    expect(r.data).toBeNull()
    expect(errorsOf(r).length).toBeGreaterThan(0)
  })
})

describe('恶意构造的 JSON', () => {
  // 页面数据来自模型输出、导入器和编辑器的保存请求，都是 JSON.parse 的结果；JSON 里的 "__proto__" 是一个普通的键
  const heroWithProto = (): unknown => {
    const hero = makeBlock('主视觉', 'hero1')
    const text = JSON.stringify(makePage([hero])).replace(
      '"id":"hero1"',
      '"id":"hero1","__proto__":{"primaryAction":{"label":"Go","link":{"kind":"url","href":"javascript:alert(1)"}}}',
    )
    return JSON.parse(text)
  }

  it('造出来的输入确实带着一个名叫 __proto__ 的键', () => {
    const input = heroWithProto() as { content: { props: object }[] }
    expect(Object.hasOwn(input.content[0]?.props ?? {}, '__proto__')).toBe(true)
  })

  it('顶层区块的属性里夹带 __proto__ 键：按多余属性拒绝', () => {
    const r = validatePageData(heroWithProto(), coreRegistry)
    expect(r.ok).toBe(false)
    expect(errorsOf(r).length).toBeGreaterThan(0)
  })

  it('插槽里的区块属性里夹带 __proto__ 键：按多余属性拒绝', () => {
    const text = JSON.stringify(makePage([makeBlock('区段', 'sec1', { children: [makeBlock('间距', 'sp1')] })])).replace('"id":"sp1"', '"id":"sp1","__proto__":{"html":"<script>alert(1)</script>"}')
    const r = validatePageData(JSON.parse(text), coreRegistry)
    expect(r.ok).toBe(false)
    expect(errorsOf(r).length).toBeGreaterThan(0)
  })

  it('页面属性里夹带 __proto__ 键：按多余属性拒绝', () => {
    const r = validatePageData(JSON.parse('{"root":{"props":{"title":"T","__proto__":{"noindex":true}}},"content":[]}'), coreRegistry)
    expect(r.ok).toBe(false)
    expect(errorsOf(r).length).toBeGreaterThan(0)
  })

  it('zones 里拿 __proto__ 当区域名夹带区块：zones 不是空的，拒绝', () => {
    const r = validatePageData(JSON.parse('{"root":{"props":{"title":"T"}},"content":[],"zones":{"__proto__":[{"type":"RawHtml","props":{"id":"x","html":"<script>alert(1)</script>"}}]}}'), coreRegistry)
    expect(r.ok).toBe(false)
    expect(errorsOf(r).length).toBeGreaterThan(0)
  })

  it('无论拒绝还是放行，校验结果里都不能带着偷渡进来的属性', () => {
    const r = validatePageData(heroWithProto(), coreRegistry)
    const props = r.data?.content[0]?.props as Record<string, unknown> | undefined
    expect(props?.primaryAction).toBeUndefined()
    expect(props === undefined ? Object.prototype : Object.getPrototypeOf(props)).toBe(Object.prototype)
    expect(JSON.stringify(r.data)).not.toContain('javascript:')
    expect(({} as Record<string, unknown>).primaryAction).toBeUndefined()
  })

  it('插槽里塞了嵌套几千层的垃圾（只有几 KB）：给出校验结果，而不是抛异常', () => {
    const depth = 5000
    const text = JSON.stringify(makePage([makeBlock('区段', 'sec1', { children: ['@@DEEP@@'] })])).replace('"@@DEEP@@"', '['.repeat(depth) + ']'.repeat(depth))
    expect(text.length).toBeLessThan(20_000)
    const input: unknown = JSON.parse(text)
    let r: PageValidation | undefined
    expect(() => {
      r = validatePageData(input, coreRegistry)
    }).not.toThrow()
    expect(r?.ok).toBe(false)
    expect(r?.data).toBeNull()
  })

  it('模样合法的区块一层套一层套了两万层：同样给出校验结果，不会把调用栈撑爆', () => {
    const depth = 20_000
    const section = byZh('区段')
    const slotName = (section.slots ?? [])[0] ?? ''
    const open = `{"type":${JSON.stringify(section.type)},"props":{"id":"s",${JSON.stringify(slotName)}:[`
    const text = `{"root":{"props":{"title":"T"}},"content":[${open.repeat(depth)}${']}}'.repeat(depth)}]}`
    const input: unknown = JSON.parse(text)
    let r: PageValidation | undefined
    expect(() => {
      r = validatePageData(input, coreRegistry)
    }).not.toThrow()
    expect(r?.ok).toBe(false)
    expect(r?.data).toBeNull()
    expect((r?.issues ?? []).length).toBeGreaterThan(0)
  })
})

describe('未知区块', () => {
  it('注册表里没有的类型被拒绝，问题里带区块编号和类型', () => {
    const input = makePage([{ type: 'Mystery', props: { id: 'm1' } }])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
    const found = errorsOf(r, 'unknown_block')
    expect(found).toHaveLength(1)
    expect(found[0]?.blockId).toBe('m1')
    expect(found[0]?.blockType).toBe('Mystery')
    expect(found[0]?.pointer.startsWith('/content/0')).toBe(true)
  })

  it('插槽里的未知区块同样被拒绝', () => {
    const input = makePage([makeBlock('区段', 'sec1', { children: [makeBlock('富文本', 'rt1'), { type: 'Mystery', props: { id: 'm1' } }] })])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
    const found = errorsOf(r, 'unknown_block')
    expect(found).toHaveLength(1)
    expect(found[0]?.blockId).toBe('m1')
    expect(found[0]?.pointer.startsWith('/content/0/props/children/1')).toBe(true)
  })

  it('类型名区分大小写', () => {
    const hero = makeBlock('主视觉', 'hero1')
    const input = makePage([{ ...hero, type: hero.type.toLowerCase() }])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
    expect(errorsOf(r, 'unknown_block')).toHaveLength(1)
  })

  it.each([['constructor'], ['__proto__'], ['toString'], ['hasOwnProperty']])('对象原型上的名字 %s 当作未知区块，不会让校验器出错', (type) => {
    const input = makePage([{ type, props: { id: 'x1' } }])
    const r = validatePageData(input, coreRegistry)
    expect(r.ok).toBe(false)
    expect(errorsOf(r, 'unknown_block')).toHaveLength(1)
  })

  it('原始 HTML 之类的“自定义代码区块”不存在（C1-07）', () => {
    for (const type of ['Html', 'RawHtml', 'CustomCode', 'Script', 'Embed', 'Iframe']) {
      const input = makePage([{ type, props: { id: 'x1', html: '<script>alert(1)</script>' } }])
      const r = validatePageData(input, coreRegistry)
      expect({ type, ok: r.ok }).toEqual({ type, ok: false })
    }
  })
})

describe('属性不合结构', () => {
  it.each([
    ['缺必填属性', { headline: undefined }],
    ['类型不对', { headline: 42 }],
    ['文案带 HTML', { headline: '<b>Best</b> LED lights' }],
    ['文案带控制字符', { headline: 'Best\u0000LED' }],
    ['文案超长（C2-08：长度受组件限制）', { headline: 'x'.repeat(5000) }],
    ['枚举值不在可选范围内', { align: 'diagonal' }],
    ['按钮链接是 javascript:', { primaryAction: { label: 'Go', link: { kind: 'url', href: 'javascript:alert(1)' } } }],
    ['图片用外部地址', { media: { kind: 'image', image: { src: 'https://evil.example/a.png', alt: '' } } }],
  ])('主视觉：%s', (_name, overrides) => {
    const block = makeBlock('主视觉', 'hero1', overrides)
    for (const [k, v] of Object.entries(overrides)) if (v === undefined) delete block.props[k]
    const input = makePage([block])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
    const found = errorsOf(r, 'invalid_props')
    expect(found.length).toBeGreaterThan(0)
    for (const issue of found) {
      expect(issue.pointer.startsWith('/content/0/props')).toBe(true)
      expect(issue.blockId).toBe('hero1')
      expect(issue.blockType).toBe(block.type)
    }
  })

  it('问题的位置指到出错的那个属性上', () => {
    const input = makePage([makeBlock('主视觉', 'hero1', { headline: 42 })])
    const r = validatePageData(input, coreRegistry)
    expect(errorsOf(r, 'invalid_props').map((i) => i.pointer)).toEqual(['/content/0/props/headline'])
  })

  it('插槽里的区块属性不对，位置指到插槽里的那个区块', () => {
    const input = makePage([makeBlock('区段', 'sec1', { children: [makeBlock('富文本', 'rt1'), makeBlock('主视觉', 'hero1', { headline: 42 })] })])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
    const found = errorsOf(r, 'invalid_props')
    expect(found.map((i) => i.pointer)).toEqual(['/content/0/props/children/1/props/headline'])
    expect(found[0]?.blockId).toBe('hero1')
  })

  it('一个区块出错不影响别的区块被检查：两处错误都报出来', () => {
    const input = makePage([makeBlock('主视觉', 'hero1', { headline: 42 }), makeBlock('富文本', 'rt1'), makeBlock('底部询盘条', 'bar1', { text: '<i>Need a quote?</i>' })])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
    expect(new Set(errorsOf(r, 'invalid_props').map((i) => i.blockId))).toEqual(new Set(['hero1', 'bar1']))
  })

  it('插槽属性不是数组', () => {
    const input = makePage([makeBlock('区段', 'sec1', { children: 'nothing' })])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
  })
})

describe('多余属性（C1-07：没有塞自定义代码的口子）', () => {
  it('区块属性里多了结构之外的键', () => {
    const input = makePage([makeBlock('主视觉', 'hero1', { onclick: 'alert(1)' })])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
    const found = errorsOf(r, 'invalid_props')
    expect(found.length).toBeGreaterThan(0)
    expect(found[0]?.blockId).toBe('hero1')
  })

  it('区块属性深处多了键', () => {
    const input = makePage([makeBlock('底部询盘条', 'bar1'), makeBlock('常见问题', 'faq1', { items: [{ question: 'MOQ?', answer: richText({ text: 'Ask us.' }), html: '<b>x</b>' }] })])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
    expect(errorsOf(r).every((i) => i.pointer.startsWith('/content/1/props/items/0'))).toBe(true)
  })

  it.each([
    ['区块这一层', (p: ReturnType<typeof makePage>) => Object.assign(p.content[0] as object, { html: '<div>x</div>' })],
    ['页面这一层', (p: ReturnType<typeof makePage>) => Object.assign(p, { scripts: ['https://evil.example/x.js'] })],
    ['root 这一层', (p: ReturnType<typeof makePage>) => Object.assign(p.root, { head: '<script>alert(1)</script>' })],
    ['页面属性里', (p: ReturnType<typeof makePage>) => Object.assign(p.root.props, { customCss: 'body{display:none}' })],
  ])('%s多了键', (_name, tamper) => {
    const input = makePage([makeBlock('富文本', 'rt1')])
    tamper(input)
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
  })
})

describe('区块编号', () => {
  it('同一页里编号重复被拒绝', () => {
    const input = makePage([makeBlock('富文本', 'same'), makeBlock('主视觉', 'other'), makeBlock('富文本', 'same')])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
    const found = errorsOf(r, 'duplicate_id')
    expect(found).toHaveLength(1)
    expect(found[0]?.blockId).toBe('same')
    expect(found[0]?.pointer.startsWith('/content/2')).toBe(true)
  })

  it('顶层区块和插槽里的区块编号重复，同样被拒绝', () => {
    const input = makePage([makeBlock('富文本', 'same'), makeBlock('区段', 'sec1', { children: [makeBlock('分栏', 'col1', { second: [makeBlock('主视觉', 'same')] })] })])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
    const found = errorsOf(r, 'duplicate_id')
    expect(found).toHaveLength(1)
    expect(found[0]?.pointer.startsWith('/content/1/props/children/0/props/second/0')).toBe(true)
  })

  it('编号各不相同就没有重复的问题', () => {
    const r = validatePageData(makePage([makeBlock('富文本', 'a'), makeBlock('富文本', 'b'), makeBlock('区段', 'c', { children: [makeBlock('富文本', 'd')] })]), coreRegistry)
    expect(r.ok).toBe(true)
    expect(errorsOf(r, 'duplicate_id')).toEqual([])
  })

  it.each([
    ['没有编号', undefined],
    ['编号是空的', ''],
    ['编号不是字符串', 7],
    ['编号里有空格', 'my block'],
    ['编号里有标签', '<script>'],
    ['编号里有斜杠（会搅乱指针）', 'a/b'],
  ])('%s的区块被拒绝', (_name, id) => {
    const block: { type: string; props: Record<string, unknown> } = makeBlock('富文本', 'tmp')
    if (id === undefined) delete block.props.id
    else block.props.id = id
    const input = makePage([block])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
  })

  it('插槽里的区块没有编号，同样被拒绝', () => {
    const child: { type: string; props: Record<string, unknown> } = makeBlock('富文本', 'tmp')
    delete child.props.id
    const input = makePage([makeBlock('区段', 'sec1', { children: [child] })])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
    expect(errorsOf(r).some((i) => i.pointer.startsWith('/content/0/props/children/0'))).toBe(true)
  })
})

describe('嵌套深度', () => {
  /** 一条链：最里面的富文本在第 deepest 层（顶层是第 0 层），外面一层层套区段 */
  const chain = (deepest: number): TestBlock => {
    let node = makeBlock('富文本', 'leaf')
    for (let d = deepest - 1; d >= 0; d--) node = makeBlock('区段', `s${d}`, { children: [node] })
    return node
  }

  it('常见的三层版式（区段 › 分栏 › 富文本）是合法的', () => {
    const input = makePage([makeBlock('区段', 'sec1', { children: [makeBlock('分栏', 'col1', { first: [makeBlock('富文本', 'rt1')], second: [makeBlock('图片', 'img1')] })] })])
    const r = validatePageData(input, coreRegistry)
    expect(r.issues).toEqual([])
    expect(r.ok).toBe(true)
  })

  it('套了三十层的页面被拒绝', () => {
    const input = makePage([chain(30)])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
    expect(errorsOf(r, 'too_deep').length).toBeGreaterThan(0)
  })

  it('上限允许常见版式，又不是无限深', () => {
    expect(MAX_BLOCK_DEPTH).toBeGreaterThanOrEqual(2)
    expect(MAX_BLOCK_DEPTH).toBeLessThanOrEqual(8)
  })

  it('刚好到上限的嵌套合法', () => {
    const r = validatePageData(makePage([chain(MAX_BLOCK_DEPTH)]), coreRegistry)
    expect(r.issues).toEqual([])
    expect(r.ok).toBe(true)
    expect(r.blockCount).toBe(MAX_BLOCK_DEPTH + 1)
  })

  it('比上限多一层就被拒绝，问题指到过深的那个区块', () => {
    const input = makePage([chain(MAX_BLOCK_DEPTH + 1)])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
    const found = errorsOf(r, 'too_deep')
    expect(found).toHaveLength(1)
    expect(found[0]?.blockId).toBe('leaf')
  })
})

describe('区块总数', () => {
  /** 造一页，恰好 total 个区块：若干区段，每个区段里最多 19 个富文本 */
  const pageWith = (total: number) => {
    const sections: TestBlock[] = []
    let made = 0
    let s = 0
    while (made < total) {
      const room = Math.min(19, total - made - 1)
      const children = Array.from({ length: room }, (_, i) => makeBlock('富文本', `s${s}c${i}`))
      sections.push(makeBlock('区段', `s${s}`, { children }))
      made += 1 + room
      s++
    }
    return makePage(sections)
  }

  it('刚好到上限的页面合法', () => {
    const r = validatePageData(pageWith(MAX_BLOCKS_PER_PAGE), coreRegistry)
    expect(r.issues).toEqual([])
    expect(r.blockCount).toBe(MAX_BLOCKS_PER_PAGE)
  })

  it('超过上限一个就被拒绝', () => {
    const input = pageWith(MAX_BLOCKS_PER_PAGE + 1)
    const r = validatePageData(input, coreRegistry)
    expect(r.blockCount).toBe(MAX_BLOCKS_PER_PAGE + 1)
    expectRejected(input, r)
    expect(errorsOf(r, 'too_many_blocks')).toHaveLength(1)
  })
})

describe('插槽里放了不是区块的东西', () => {
  it.each([
    ['一段文字', 'just some text'],
    ['HTML 字符串', '<div>hello</div>'],
    ['数字', 42],
    ['空值', null],
    ['数组', []],
    ['空对象', {}],
    ['只有类型没有属性', { type: 'RichText' }],
    ['只有属性没有类型', { props: { id: 'x1' } }],
    ['属性不是对象', { type: 'RichText', props: 'x1' }],
    ['类型不是字符串', { type: 7, props: { id: 'x1' } }],
    ['富文本的段落（不是区块）', { type: 'p', children: [{ text: 'hello' }] }],
  ])('%s', (_name, thing) => {
    const input = makePage([makeBlock('区段', 'sec1', { children: [thing] })])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
    expect(errorsOf(r).some((i) => i.pointer.startsWith('/content/0/props/children/0'))).toBe(true)
  })

  it('合法区块旁边混了一个不是区块的东西，也被拒绝', () => {
    const input = makePage([makeBlock('区段', 'sec1', { children: [makeBlock('富文本', 'rt1'), 'stray text', makeBlock('富文本', 'rt2')] })])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
    expect(errorsOf(r).some((i) => i.pointer.startsWith('/content/0/props/children/1'))).toBe(true)
  })

  it('第二层插槽里的也查得到', () => {
    const input = makePage([makeBlock('区段', 'sec1', { children: [makeBlock('分栏', 'col1', { third: [{ html: '<b>x</b>' }] })] })])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
    expect(errorsOf(r).some((i) => i.pointer.startsWith('/content/0/props/children/0/props/third/0'))).toBe(true)
  })

  it('顶层 content 里放了不是区块的东西', () => {
    const input = makePage([makeBlock('富文本', 'rt1'), 'stray text'])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
    expect(errorsOf(r).some((i) => i.pointer.startsWith('/content/1'))).toBe(true)
  })

  it('区块这一层夹带多余的键（例如把子区块放在属性之外）', () => {
    const input = makePage([makeBlock('区段', 'sec1', { children: [{ ...makeBlock('富文本', 'rt1'), children: [makeBlock('富文本', 'rt2')] }] })])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
  })
})

describe('区块版本（C1-08）', () => {
  // 一个改过两次属性的区块：第 1 版叫 title，第 2 版改名 heading，第 3 版加了 body
  const Card = defineBlock({
    type: 'Card',
    version: 3,
    group: 'content',
    label: { 'zh-CN': '卡片', en: 'Card' },
    props: z.strictObject({ heading: plainText(80, 1), body: plainText(200) }),
    defaults: { heading: 'Heading', body: '' },
    migrations: {
      1: ({ title, ...rest }) => ({ ...rest, heading: title }),
      2: (p) => ({ ...p, body: '' }),
    },
  }) as unknown as BlockDefinition
  const Box = defineBlock({
    type: 'Box',
    version: 1,
    group: 'layout',
    label: { 'zh-CN': '盒子', en: 'Box' },
    props: z.strictObject({ children: slot() }),
    defaults: { children: [] },
    slots: ['children'],
  }) as unknown as BlockDefinition
  const registry = createRegistry([Card, Box])
  const current = (id: string) => ({ type: 'Card', props: { id, _v: 3, heading: 'Hello', body: 'World' } })

  it('当前版本的数据合法', () => {
    const r = validatePageData(makePage([current('c1')]), registry)
    expect(r.issues).toEqual([])
    expect(r.ok).toBe(true)
  })

  it('版本过旧被拒绝，提示要先迁移', () => {
    const input = makePage([{ type: 'Card', props: { id: 'c1', _v: 2, heading: 'Hello' } }])
    const r = validatePageData(input, registry)
    expectRejected(input, r)
    const found = errorsOf(r, 'outdated_block')
    expect(found).toHaveLength(1)
    expect(found[0]?.blockId).toBe('c1')
    expect(found[0]?.blockType).toBe('Card')
    expect(errorsOf(r, 'future_block_version')).toEqual([])
  })

  it('没写版本号按第 1 版算：对改过属性的区块来说就是过旧', () => {
    const input = makePage([{ type: 'Card', props: { id: 'c1', title: 'Hello' } }])
    const r = validatePageData(input, registry)
    expectRejected(input, r)
    expect(errorsOf(r, 'outdated_block')).toHaveLength(1)
  })

  it('旧版本号配上新属性也不放行：版本号不对就得先迁移', () => {
    const input = makePage([{ type: 'Card', props: { id: 'c1', _v: 1, heading: 'Hello', body: 'World' } }])
    const r = validatePageData(input, registry)
    expectRejected(input, r)
    expect(errorsOf(r, 'outdated_block')).toHaveLength(1)
  })

  it('版本比注册表里的还新被拒绝', () => {
    const input = makePage([{ type: 'Card', props: { id: 'c1', _v: 4, heading: 'Hello', body: 'World' } }])
    const r = validatePageData(input, registry)
    expectRejected(input, r)
    const found = errorsOf(r, 'future_block_version')
    expect(found).toHaveLength(1)
    expect(found[0]?.blockId).toBe('c1')
    expect(errorsOf(r, 'outdated_block')).toEqual([])
  })

  it('插槽里的旧版区块也查得到', () => {
    const input = makePage([{ type: 'Box', props: { id: 'b1', _v: 1, children: [current('c1'), { type: 'Card', props: { id: 'c2', _v: 1, title: 'Old' } }] } }])
    const r = validatePageData(input, registry)
    expectRejected(input, r)
    const found = errorsOf(r, 'outdated_block')
    expect(found).toHaveLength(1)
    expect(found[0]?.blockId).toBe('c2')
  })

  it('没改过属性的区块（第 1 版）：不写版本号、写 1 都合法，写 2 就是过新', () => {
    const noVersion: { type: string; props: Record<string, unknown> } = makeBlock('富文本', 'rt1')
    delete noVersion.props._v
    expect(validatePageData(makePage([noVersion]), coreRegistry).ok).toBe(true)
    expect(validatePageData(makePage([makeBlock('富文本', 'rt1', {})]), coreRegistry).ok).toBe(true)
    const future = makeBlock('富文本', 'rt1')
    future.props._v = byZh('富文本').version + 1
    const r = validatePageData(makePage([future]), coreRegistry)
    expect(r.ok).toBe(false)
    expect(errorsOf(r, 'future_block_version')).toHaveLength(1)
  })

  it.each([
    ['零', 0],
    ['负数', -1],
    ['小数', 1.5],
    ['字符串', '1'],
    ['空值', null],
  ])('版本号是%s被拒绝', (_name, v) => {
    const block = makeBlock('富文本', 'rt1')
    block.props._v = v
    const input = makePage([block])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
  })
})

describe('畸形的事实引用（C1-03：引用只能是 {"$fact": "<事实编号>"}）', () => {
  it.each([
    ['编号不是 UUID', { $fact: 'rated-power' }],
    ['编号是空的', { $fact: '' }],
    ['编号是数字', { $fact: 50 }],
    ['引用里夹带字面量', { $fact: uuid(1), value: '50 W' }],
    ['引用里夹带显示文字', { $fact: uuid(1), text: '50 W' }],
    ['编号是空值', { $fact: null }],
  ])('只能绑定事实的字段里：%s', (_name, bad) => {
    const input = makePage([makeBlock('工厂数字', 'fs1', { items: [{ label: 'Workers', value: bad }] })])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
    const found = errorsOf(r, 'malformed_fact_ref')
    expect(found.map((i) => i.pointer)).toEqual(['/content/0/props/items/0/value'])
    expect(r.factRefs).toEqual([])
  })

  it('可手写可绑定的字段里出现畸形引用，同样被拒绝', () => {
    const input = makePage([
      makeBlock('卖点条', 'fs1', {
        items: [
          { icon: 'factory', title: 'Capacity', text: { $fact: 'monthly-capacity' } },
          { icon: 'truck', title: 'Delivery', text: 'Worldwide' },
        ],
      }),
    ])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
    expect(errorsOf(r, 'malformed_fact_ref').map((i) => i.pointer)).toEqual(['/content/0/props/items/0/text'])
  })

  it('富文本行内的畸形引用被拒绝', () => {
    const input = makePage([makeBlock('富文本', 'rt1', { content: richText({ text: 'Power: ' }, { $fact: uuid(1), fallback: '50 W' }) })])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
    expect(errorsOf(r, 'malformed_fact_ref').map((i) => i.pointer)).toEqual(['/content/0/props/content/blocks/0/children/1'])
  })

  it('插槽深处的畸形引用被拒绝，合法的引用照常报位置', () => {
    const input = makePage([
      makeBlock('区段', 'sec1', {
        children: [
          makeBlock('工厂数字', 'fs1', {
            items: [
              { label: 'Workers', value: { $fact: uuid(2) } },
              { label: 'Lines', value: { $fact: 'lines' } },
            ],
          }),
        ],
      }),
    ])
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
    expect(errorsOf(r, 'malformed_fact_ref').map((i) => i.pointer)).toEqual(['/content/0/props/children/0/props/items/1/value'])
  })

  it('可手写可绑定的字段：文字和合法引用都通过，引用被报出来', () => {
    const input = makePage([
      makeBlock('卖点条', 'fs1', {
        items: [
          { icon: 'factory', title: 'Capacity', text: { $fact: uuid(8) } },
          { icon: 'truck', title: 'Delivery', text: 'Worldwide' },
        ],
      }),
    ])
    const r = validatePageData(input, coreRegistry)
    expect(r.issues).toEqual([])
    expect(r.factRefs).toEqual([{ pointer: '/content/0/props/items/0/text', factId: uuid(8) }])
  })
})

describe('zones 必须是空的（子区块只放在插槽里）', () => {
  it('不带 zones、zones 为空对象、zones 里的区域是空数组，都合法', () => {
    expect(validatePageData(makePage([makeBlock('富文本', 'rt1')]), coreRegistry).ok).toBe(true)
    expect(validatePageData({ ...makePage([makeBlock('富文本', 'rt1')]), zones: {} }, coreRegistry).ok).toBe(true)
    expect(validatePageData({ ...makePage([makeBlock('区段', 'sec1')]), zones: { 'sec1:children': [] } }, coreRegistry).ok).toBe(true)
  })

  it('zones 里放了区块被拒绝：否则这些区块会绕过校验', () => {
    const input = { ...makePage([makeBlock('区段', 'sec1')]), zones: { 'sec1:children': [makeBlock('富文本', 'rt1')] } }
    const r = validatePageData(input, coreRegistry)
    expectRejected(input, r)
    expect(errorsOf(r).some((i) => i.pointer.startsWith('/zones'))).toBe(true)
  })

  it('zones 里放了未知区块或原始 HTML 同样被拒绝', () => {
    const input = { ...makePage([makeBlock('区段', 'sec1')]), zones: { 'sec1:children': [{ type: 'RawHtml', props: { id: 'x', html: '<script>alert(1)</script>' } }] } }
    expectRejected(input, validatePageData(input, coreRegistry))
  })

  it('zones 不是对象被拒绝', () => {
    const input = { ...makePage([]), zones: [makeBlock('富文本', 'rt1')] }
    expectRejected(input, validatePageData(input, coreRegistry))
  })
})
