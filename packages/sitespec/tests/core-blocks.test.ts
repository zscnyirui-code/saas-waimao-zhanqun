// 验收测试：首批区块的结构定义。
// 规格出处：C1“补充说明”（首批组件清单与分组）、C1“验收”（每个组件有结构定义、默认值）、
//           C1-03 / C2-03（规格表、证书墙、工厂数字绑定事实；事实只能以引用形式出现）、C1-06（至少一个询盘入口）、
//           C1-07（不允许自定义代码）、C2-06 / C2-07（无素材不造假）、共用规范 §1（事实账本先于一切生成）。

import { scanFactRefs } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { BLOCK_GROUPS, type BlockDefinition, type BlockGroup, CORE_BLOCKS, coreRegistry, instantiateBlock, validatePageData } from '../src/index.ts'

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
const HTML = '<img src=x onerror=alert(1)>'

/** 按规格里的中文名找区块：规格的组件清单是用中文名列的 */
const byZh = (zh: string): BlockDefinition => {
  const def = CORE_BLOCKS.find((d) => d.label['zh-CN'] === zh)
  if (!def) throw new Error(`规格清单里的组件“${zh}”没有结构定义`)
  return def
}

const page = (content: unknown[]) => ({ root: { props: { title: 'Test page' } }, content })

/** 找出一份 JSON 里所有的字符串叶子及其路径 */
function stringLeaves(node: unknown, path: (string | number)[] = []): { path: (string | number)[]; value: string }[] {
  if (typeof node === 'string') return [{ path, value: node }]
  if (Array.isArray(node)) return node.flatMap((n, i) => stringLeaves(n, [...path, i]))
  if (node !== null && typeof node === 'object') return Object.entries(node).flatMap(([k, v]) => stringLeaves(v, [...path, k]))
  return []
}

/** 复制一份并把指定路径上的值换掉 */
function withValueAt(root: unknown, path: readonly (string | number)[], value: unknown): unknown {
  const copy = structuredClone(root) as Record<string | number, unknown>
  let node = copy
  for (const key of path.slice(0, -1)) node = node[key] as Record<string | number, unknown>
  node[path[path.length - 1] as string | number] = value
  return copy
}

// 规格 C1“补充说明”的组件清单（中文名 → 分组）。分组的英文代号按字面对应：
// 布局 layout、导航 navigation、首屏 hero、产品 product、信任 trust、转化 conversion、内容 content、公司 company、合规 compliance。
const SPEC_COMPONENTS: readonly (readonly [string, BlockGroup])[] = [
  ['区段', 'layout'],
  ['分栏', 'layout'],
  ['网格', 'layout'],
  ['间距', 'layout'],
  ['分隔线', 'layout'],
  ['页头', 'navigation'],
  ['页脚', 'navigation'],
  ['面包屑', 'navigation'],
  ['主视觉', 'hero'],
  ['卖点条', 'hero'],
  ['产品网格', 'product'],
  ['分类网格', 'product'],
  ['产品图集', 'product'],
  ['规格表', 'product'],
  ['变体选择', 'product'],
  ['下载列表', 'product'],
  ['相关产品', 'product'],
  ['对比表', 'product'],
  ['证书墙', 'trust'],
  ['工厂数字', 'trust'],
  ['工厂图集', 'trust'],
  ['发展历程', 'trust'],
  ['客户标志', 'trust'],
  ['客户评价', 'trust'],
  ['展会列表', 'trust'],
  ['询价表单', 'conversion'],
  ['联系表单', 'conversion'],
  ['底部询盘条', 'conversion'],
  ['WhatsApp 按钮', 'conversion'],
  ['询盘车', 'conversion'],
  ['行动号召条', 'conversion'],
  ['富文本', 'content'],
  ['图片', 'content'],
  ['视频', 'content'],
  ['常见问题', 'content'],
  ['表格', 'content'],
  ['折叠面板', 'content'],
  ['选项卡', 'content'],
  ['文章列表', 'content'],
  ['文章正文', 'content'],
  ['关于我们', 'company'],
  ['团队', 'company'],
  ['地图', 'company'],
  ['贴牌流程', 'company'],
  ['Cookie 提示', 'compliance'],
  ['AI 内容标注', 'compliance'],
  ['法律页面', 'compliance'],
]

describe('首批区块的清单', () => {
  it('有区块，类型名与中英文名称都互不重复，并且全部进了注册表', () => {
    expect(CORE_BLOCKS.length).toBeGreaterThan(0)
    expect(new Set(CORE_BLOCKS.map((d) => d.type)).size).toBe(CORE_BLOCKS.length)
    expect(new Set(CORE_BLOCKS.map((d) => d.label['zh-CN'])).size).toBe(CORE_BLOCKS.length)
    expect(new Set(CORE_BLOCKS.map((d) => d.label.en)).size).toBe(CORE_BLOCKS.length)
    expect(coreRegistry.size).toBe(CORE_BLOCKS.length)
    for (const d of CORE_BLOCKS) expect(coreRegistry.get(d.type)?.type).toBe(d.type)
  })

  it.each(['区段', '分栏', '主视觉', '规格表', '证书墙', '工厂数字', '询价表单', '底部询盘条', '富文本', '图片', '视频'])('规格清单里的“%s”有结构定义', (zh) => {
    expect(byZh(zh).label['zh-CN']).toBe(zh)
  })

  it('已定义的区块都出自规格的组件清单：中文名和清单里的叫法一致', () => {
    const listed = new Set(SPEC_COMPONENTS.map(([zh]) => zh))
    expect(CORE_BLOCKS.map((d) => d.label['zh-CN']).filter((zh) => !listed.has(zh))).toEqual([])
  })

  it('已定义的区块，分组与规格的组件清单一致', () => {
    const checked: string[] = []
    for (const [zh, group] of SPEC_COMPONENTS) {
      const def = CORE_BLOCKS.find((d) => d.label['zh-CN'] === zh)
      if (!def) continue
      expect({ zh, group: def.group }).toEqual({ zh, group })
      checked.push(zh)
    }
    expect(checked.length).toBeGreaterThanOrEqual(11)
  })
})

describe.each(CORE_BLOCKS.map((def) => ({ type: def.type, def })))('首批区块 $type', ({ def }) => {
  it('默认值能通过自己的结构校验', () => {
    const parsed = def.props.safeParse(def.defaults)
    expect(parsed.success ? [] : parsed.error.issues).toEqual([])
  })

  it('中英文名称齐全', () => {
    expect(def.label['zh-CN'].trim()).not.toBe('')
    expect(def.label.en.trim()).not.toBe('')
    expect(def.label['zh-CN']).toMatch(/[一-鿿]/)
    expect(def.label.en).toMatch(/[A-Za-z]/)
    expect(def.label.en).not.toMatch(/[一-鿿]/)
  })

  it('分组是九个分组之一，版本是正整数，版本大于 1 时迁移齐全', () => {
    expect(BLOCK_GROUPS).toContain(def.group)
    expect(Number.isInteger(def.version) && def.version >= 1).toBe(true)
    for (let v = 1; v < def.version; v++) expect(typeof def.migrations?.[v]).toBe('function')
  })

  it('用默认值新建的实例带当前版本号，放进页面能通过校验', () => {
    const block = instantiateBlock(coreRegistry, def.type, 'b1')
    expect(block.type).toBe(def.type)
    expect(block.props.id).toBe('b1')
    expect(block.props._v).toBe(def.version)
    const result = validatePageData(page([block]), coreRegistry)
    expect(result.issues).toEqual([])
    expect(result.ok).toBe(true)
  })

  it('默认值里没有写死的编号，也没有事实引用（事实、素材、产品、页面都是租户自己的）', () => {
    const scan = scanFactRefs(def.defaults)
    expect(scan.refs).toEqual([])
    expect(scan.malformed).toEqual([])
    const ids = stringLeaves(def.defaults).filter((s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s.value))
    expect(ids).toEqual([])
  })

  it('默认文案里没有数字加单位的字面量（C2-03、C2-06）', () => {
    const literals = stringLeaves(def.defaults).filter((s) => /\d+(?:[.,]\d+)?\s*(?:%|[A-Za-z一-鿿])/.test(s.value))
    expect(literals).toEqual([])
  })

  it('不接受结构之外的属性（C1-07：没有自定义代码的口子）', () => {
    expect(def.props.safeParse({ ...structuredClone(def.defaults), customHtml: '<div>x</div>' }).success).toBe(false)
    expect(def.props.safeParse({ ...structuredClone(def.defaults), script: 'alert(1)' }).success).toBe(false)
  })

  it('任何一个顶层属性都塞不进 HTML 字符串', () => {
    const keys = Object.keys(def.props.shape)
    expect(keys.length).toBeGreaterThan(0)
    const leaked = keys.filter((key) => def.props.safeParse({ ...structuredClone(def.defaults), [key]: HTML }).success)
    expect(leaked).toEqual([])
  })

  it('默认值里的每一段文字换成 HTML 都通不过', () => {
    const leaked = stringLeaves(def.defaults)
      .filter((leaf) => def.props.safeParse(withValueAt(def.defaults, leaf.path, HTML)).success)
      .map((leaf) => leaf.path.join('.'))
    expect(leaked).toEqual([])
  })
})

describe('绑定事实的区块：值只能是事实引用（C1-03、C2-03）', () => {
  const ref = { $fact: uuid(1) }
  const LITERALS: readonly (readonly [string, unknown])[] = [
    ['数字加单位的字面量', '50 W'],
    ['纯数字', 50],
    ['数字字符串', '12000'],
    ['带加号的数字', '200+'],
    ['普通文字', 'ISO 9001'],
    ['引用里夹带字面量', { $fact: uuid(1), text: '50 W' }],
    ['编号不是 UUID 的引用', { $fact: 'rated-power' }],
    ['自造的值对象', { value: 50, unit: 'W' }],
    ['空值', null],
  ]

  describe('规格表', () => {
    const def = byZh('规格表')
    const withRows = (rows: unknown[]) => ({ ...structuredClone(def.defaults), source: { kind: 'rows', rows } })

    it('名称手写、值绑定事实的行被接受', () => {
      const parsed = def.props.safeParse(withRows([{ label: 'Rated power', value: ref }, { label: 'Input voltage', value: { $fact: uuid(2) } }]))
      expect(parsed.success ? [] : parsed.error.issues).toEqual([])
    })

    it.each(LITERALS)('值写成%s被拒绝', (_name, value) => {
      expect(def.props.safeParse(withRows([{ label: 'Rated power', value }])).success).toBe(false)
    })

    it('只有名称、没有绑定事实的行被拒绝', () => {
      expect(def.props.safeParse(withRows([{ label: 'Rated power: 50 W' }])).success).toBe(false)
    })

    it('一行合规、一行写字面量，整体仍被拒绝', () => {
      expect(def.props.safeParse(withRows([{ label: 'Rated power', value: ref }, { label: 'Lumen', value: '5000 lm' }])).success).toBe(false)
    })

    it('放进页面后，校验器把字面量指出来，并且不把它算作事实引用', () => {
      const block = instantiateBlock(coreRegistry, def.type, 'spec1', { source: { kind: 'rows', rows: [{ label: 'Rated power', value: '50 W' }] } })
      const result = validatePageData(page([block]), coreRegistry)
      expect(result.ok).toBe(false)
      expect(result.data).toBeNull()
      const errors = result.issues.filter((i) => i.level === 'error')
      expect(errors.length).toBeGreaterThan(0)
      expect(errors.some((i) => i.pointer.startsWith('/content/0/props/source'))).toBe(true)
      expect(result.factRefs).toEqual([])
    })

    it('放进页面后，绑定了事实的规格表通过校验，引用位置被报出来', () => {
      const block = instantiateBlock(coreRegistry, def.type, 'spec1', { source: { kind: 'rows', rows: [{ label: 'Rated power', value: ref }] } })
      const result = validatePageData(page([block]), coreRegistry)
      expect(result.issues).toEqual([])
      expect(result.factRefs).toEqual([{ pointer: '/content/0/props/source/rows/0/value', factId: uuid(1) }])
    })
  })

  describe('工厂数字', () => {
    const def = byZh('工厂数字')
    const withItems = (items: unknown[]) => ({ ...structuredClone(def.defaults), items })

    it('名称手写、数字绑定事实的条目被接受', () => {
      const parsed = def.props.safeParse(withItems([{ label: 'Production lines', value: ref }, { label: 'Workers', value: { $fact: uuid(2) } }]))
      expect(parsed.success ? [] : parsed.error.issues).toEqual([])
    })

    it.each(LITERALS)('数字写成%s被拒绝', (_name, value) => {
      expect(def.props.safeParse(withItems([{ label: 'Production lines', value }])).success).toBe(false)
    })

    it('只有名称、没有绑定事实的条目被拒绝', () => {
      expect(def.props.safeParse(withItems([{ label: '12 production lines' }])).success).toBe(false)
    })

    it('默认不带任何数字：数字只能来自已确认的事实', () => {
      expect(stringLeaves(def.defaults).filter((s) => /\d/.test(s.value))).toEqual([])
      expect(JSON.stringify(def.defaults)).not.toMatch(/\d/)
    })
  })

  describe('证书墙', () => {
    const def = byZh('证书墙')
    const withSelected = (certificates: unknown[]) => ({ ...structuredClone(def.defaults), source: { kind: 'selected', certificates } })

    it('挑选的证书是事实引用时被接受', () => {
      const parsed = def.props.safeParse(withSelected([ref, { $fact: uuid(2) }]))
      expect(parsed.success ? [] : parsed.error.issues).toEqual([])
    })

    it.each(LITERALS)('证书写成%s被拒绝', (_name, value) => {
      expect(def.props.safeParse(withSelected([value])).success).toBe(false)
    })

    it('手写证书名称和编号的对象被拒绝', () => {
      expect(def.props.safeParse(withSelected([{ name: 'CE', number: 'CE-2024-0001' }])).success).toBe(false)
    })

    it('一张合规、一张手写，整体仍被拒绝', () => {
      expect(def.props.safeParse(withSelected([ref, 'RoHS'])).success).toBe(false)
    })

    it('声明了前置条件：租户要有已确认的证书（C2-06：没有就不放）', () => {
      expect(def.requires ?? []).toContain('certificates')
    })
  })
})

describe('询盘入口（C1-06：站点至少要有一个）', () => {
  it.each(['询价表单', '底部询盘条'])('“%s”算作询盘入口', (zh) => {
    expect(byZh(zh).inquiryEntry).toBe(true)
  })

  it.each(['区段', '分栏', '间距', '主视觉', '卖点条', '规格表', '证书墙', '工厂数字', '富文本', '图片', '视频', '常见问题'])('“%s”不算询盘入口', (zh) => {
    expect(byZh(zh).inquiryEntry ?? false).toBe(false)
  })

  it('算作询盘入口的都是转化分组的区块', () => {
    const entries = CORE_BLOCKS.filter((d) => d.inquiryEntry)
    expect(entries.length).toBeGreaterThanOrEqual(2)
    expect(entries.filter((d) => d.group !== 'conversion').map((d) => d.type)).toEqual([])
  })
})

describe('布局容器', () => {
  it.each(['区段', '分栏'])('“%s”有放子区块的插槽，插槽默认是空的', (zh) => {
    const def = byZh(zh)
    expect((def.slots ?? []).length).toBeGreaterThan(0)
    for (const s of def.slots ?? []) expect((def.defaults as Record<string, unknown>)[s]).toEqual([])
  })

  it.each(['间距', '富文本', '图片', '询价表单'])('“%s”不是容器', (zh) => {
    expect(byZh(zh).slots ?? []).toEqual([])
  })
})

describe('媒体类区块（C1-07、C2-07）', () => {
  const image = { assetId: uuid(10), alt: 'Factory floor' }

  describe('主视觉（图片、视频或轮播）', () => {
    const def = byZh('主视觉')
    const withMedia = (media: unknown) => ({ ...structuredClone(def.defaults), media })

    it.each([
      ['图片', { kind: 'image', image }],
      ['轮播', { kind: 'carousel', images: [image, { assetId: uuid(11), alt: '' }] }],
      ['YouTube 视频', { kind: 'video', video: { provider: 'youtube', videoId: 'dQw4w9WgXcQ' }, poster: image }],
      ['Vimeo 视频', { kind: 'video', video: { provider: 'vimeo', videoId: '76979871' }, poster: image }],
    ])('接受%s', (_name, media) => {
      const parsed = def.props.safeParse(withMedia(media))
      expect(parsed.success ? [] : parsed.error.issues).toEqual([])
    })

    it.each([
      ['白名单之外的视频来源', { kind: 'video', video: { provider: 'bilibili', videoId: 'BV1xx411c7mD' }, poster: image }],
      ['视频填了整条网址', { kind: 'video', video: { provider: 'youtube', videoId: 'https://youtu.be/dQw4w9WgXcQ' }, poster: image }],
      ['直接给视频文件地址', { kind: 'video', src: 'https://evil.example/v.mp4', poster: image }],
      ['图片用外部地址', { kind: 'image', image: { src: 'https://evil.example/a.png', alt: '' } }],
      ['任意嵌入代码', { kind: 'embed', html: '<iframe src="https://evil.example"></iframe>' }],
    ])('拒绝%s', (_name, media) => {
      expect(def.props.safeParse(withMedia(media)).success).toBe(false)
    })

    it('默认不带任何图片或视频：没有素材就留空，不用别的冒充', () => {
      expect(JSON.stringify(def.defaults)).not.toMatch(/assetId|videoId/)
    })
  })

  describe('视频', () => {
    const def = byZh('视频')
    const withVideo = (video: unknown) => ({ ...structuredClone(def.defaults), video })

    it('接受 YouTube 与 Vimeo 的视频编号', () => {
      expect(def.props.safeParse(withVideo({ provider: 'youtube', videoId: 'dQw4w9WgXcQ' })).success).toBe(true)
      expect(def.props.safeParse(withVideo({ provider: 'vimeo', videoId: '76979871' })).success).toBe(true)
    })

    it.each([
      ['白名单之外的来源', { provider: 'tiktok', videoId: '7234567890123456789' }],
      ['整条网址', { provider: 'youtube', videoId: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }],
      ['嵌入代码字符串', '<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>'],
      ['视频文件地址', 'https://evil.example/v.mp4'],
    ])('拒绝%s', (_name, video) => {
      expect(def.props.safeParse(withVideo(video)).success).toBe(false)
    })
  })

  describe('图片', () => {
    const def = byZh('图片')
    const withImage = (img: unknown) => ({ ...structuredClone(def.defaults), image: img })

    it('接受素材库里的素材', () => {
      expect(def.props.safeParse(withImage(image)).success).toBe(true)
    })

    it.each([
      ['外部图片地址', 'https://evil.example/a.png'],
      ['带外部地址的对象', { src: 'https://evil.example/a.png', alt: '' }],
      ['data: 地址', 'data:image/png;base64,iVBORw0KGgo='],
    ])('拒绝%s', (_name, img) => {
      expect(def.props.safeParse(withImage(img)).success).toBe(false)
    })

    it('默认不带图片', () => {
      expect(JSON.stringify(def.defaults)).not.toMatch(/assetId/)
    })
  })
})

describe('富文本区块（C1-07）', () => {
  const def = byZh('富文本')
  const withContent = (content: unknown) => ({ ...structuredClone(def.defaults), content })

  it('接受结构化的富文本，行内可以引用事实', () => {
    const content = { blocks: [{ type: 'p', children: [{ text: 'Rated power: ' }, { $fact: uuid(3) }] }] }
    expect(def.props.safeParse(withContent(content)).success).toBe(true)
  })

  it.each([
    ['HTML 字符串', '<p>Hello</p>'],
    ['Markdown 字符串', '# Hello'],
    ['文字里带标签', { blocks: [{ type: 'p', children: [{ text: '<script>alert(1)</script>' }] }] }],
    ['原始 HTML 块', { blocks: [{ type: 'html', html: '<div>x</div>' }] }],
  ])('拒绝%s', (_name, content) => {
    expect(def.props.safeParse(withContent(content)).success).toBe(false)
  })
})
