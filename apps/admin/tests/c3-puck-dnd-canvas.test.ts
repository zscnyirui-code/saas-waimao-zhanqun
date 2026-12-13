// C3-PUCK-DND-CANVAS 独立验收测试：
// 覆盖真区块所见即所得画布渲染、Site Theme CSS 变量实时挂载、Section/Columns/Grid 嵌套插槽防线（≤4 层 / ≤500 块）、
// 可视化 _variant 样式卡片选择器、交互式图片/链接/列表属性编辑器及只读事实字段约束。

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type BlockDefinition, type BlockRegistry, coreRegistry, defineBlock, factOnly, type PageData, textOrFact } from '@platform/sitespec'
import { createElement as h, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { buildCanvasStylesheet, buildCanvasThemeVars, renderBlockPreview } from '../src/editor/block-preview.tsx'
import {
  columnsActiveSlots,
  columnsGridTemplate,
  disallowForSlotDepth,
  MAX_NESTING_DEPTH,
  MAX_TOTAL_BLOCKS,
  measurePageTree,
  validateCanvasTransition,
} from '../src/editor/dnd-guards.ts'
import { createEditorOverrides } from '../src/editor/editor-overrides.tsx'
import { addListItem, makeFactField, moveListItem, removeListItem, updateListItem, validateLinkDraft } from '../src/editor/fields.tsx'
import { buildPuckConfig, fieldsForBlock } from '../src/editor/puck-config.ts'
import { VariantPicker, variantDisplayMeta } from '../src/editor/variant-picker.tsx'

const ADMIN_ROOT = resolve(import.meta.dirname, '..')
const FACT_A = '11111111-1111-4111-8111-111111111111'
const ASSET_A = '33333333-3333-4333-8333-333333333333'
const PAGE_A = '44444444-4444-4444-8444-444444444444'

type CustomFieldLike = {
  type: string
  platformKind?: string
  editorKind?: string
  render: (args: { field: CustomFieldLike; name: string; id: string; value: unknown; onChange: (next: unknown) => void }) => ReactElement
}

function requireDef(registry: BlockRegistry, type: string): BlockDefinition {
  const found = registry.get(type)
  if (!found) throw new Error(`missing block ${type}`)
  return found
}

const defaults = (type: string): Record<string, unknown> => structuredClone(requireDef(coreRegistry, type).defaults as Record<string, unknown>)
const block = (type: string, id: string, extra: Record<string, unknown> = {}) => ({ type, props: { ...defaults(type), ...extra, id } })

const FactLine = defineBlock({
  type: 'FactLine',
  version: 1,
  group: 'trust',
  label: { 'zh-CN': '事实行', en: 'Fact line' },
  props: z.strictObject({ value: factOnly, note: textOrFact(100) }),
  defaults: { value: { $fact: FACT_A }, note: { $fact: FACT_A } },
}) as unknown as BlockDefinition

const capturedDisallows: string[][] = []

function RecordingSlot(props: { disallow?: string[] }): ReactElement {
  capturedDisallows.push(props.disallow ?? [])
  return h('div', { 'data-fake-slot': 'true' }, 'slot-body')
}

describe('A. 真区块所见即所得渲染与 Site Theme CSS 变量', () => {
  it('buildCanvasThemeVars 挂载完整 Site Theme CSS 变量并实时反映覆盖项（不改入参）', () => {
    const firstTheme = BUILTIN_THEMES[0]
    expect(firstTheme).toBeDefined()
    if (!firstTheme) return
    const base = firstTheme.tokens
    const snapshot = structuredClone(base)
    const vars = buildCanvasThemeVars(base, { color: { primary: '#4f46e5', background: '#f8fafc' }, font: { heading: 'manrope' } })
    expect(base).toEqual(snapshot)
    expect(vars['--color-primary']).toBe('#4f46e5')
    expect(vars['--color-bg']).toBe('#f8fafc')
    expect(vars['--color-surface']).toBe(base.color.surface)
    expect(vars['--color-text']).toBe(base.color.text)
    expect(vars['--color-border']).toBe(base.color.border)
    expect(vars['--font-heading']).toContain('Manrope')
    expect(vars['--radius-md']).toBe(`${base.radius.md}px`)
    expect(vars['--motion-hover']).toBe('120ms')
  })

  it('buildCanvasStylesheet 包含容器查询响应式规则、变体样式与减少动效降级，且无外链脚本或远程样式', () => {
    const css = buildCanvasStylesheet()
    expect(css).toContain('container-type: inline-size')
    expect(css).toContain('@container')
    expect(css).toContain('hero-split')
    expect(css).toContain('hero-full-bleed')
    expect(css).toContain('hero-boxed')
    expect(css).toContain('product-grid-side-by-side')
    expect(css).toContain('prefers-reduced-motion')
    expect(css).not.toMatch(/<script/i)
    expect(css).not.toMatch(/https?:\/\//i)
  })

  it('Hero / ProductGrid / FeatureStrip / InquiryForm / FactoryStats 在画布中渲染真实买家站预览而非纯占位框', () => {
    const cfg = buildPuckConfig(coreRegistry, {
      locale: 'zh-CN',
      requiredBlockIds: ['inq-1'],
      factValues: { [FACT_A]: 'ISO 9001:2015' },
      themeOverrides: { color: { primary: '#0b4f8a' } },
    })

    const heroComp = cfg.components.Hero
    expect(heroComp).toBeDefined()
    const heroHtml = renderToStaticMarkup(
      heroComp
        ? heroComp.render({
            ...defaults('Hero'),
            id: 'hero-1',
            _variant: 'split',
            eyebrow: 'OEM / ODM',
            headline: 'LED Lighting Factory',
            subheadline: 'Direct manufacturer since 2008',
            primaryAction: { label: 'Get Quote', link: { kind: 'inquiry' } },
            media: { kind: 'video', video: { provider: 'youtube', videoId: 'dQw4w9WgXcQ' }, poster: { assetId: ASSET_A, alt: 'Factory tour' } },
          } as never)
        : h('div'),
    )
    expect(heroHtml).toContain('data-block-type="Hero"')
    expect(heroHtml).toContain('data-variant="split"')
    expect(heroHtml).toContain('LED Lighting Factory')
    expect(heroHtml).toContain('Get Quote')
    expect(heroHtml).toContain('youtube')
    expect(heroHtml).not.toContain('<iframe')
    expect(heroHtml).not.toContain('<script')

    const pgComp = cfg.components.ProductGrid
    expect(pgComp).toBeDefined()
    const pgHtml = renderToStaticMarkup(
      pgComp
        ? pgComp.render({
            ...defaults('ProductGrid'),
            id: 'pg-1',
            _variant: 'side-by-side',
            title: 'Featured Downlights',
            columns: 3,
            showInquiryButton: true,
          } as never)
        : h('div'),
    )
    expect(pgHtml).toContain('data-block-type="ProductGrid"')
    expect(pgHtml).toContain('data-variant="side-by-side"')
    expect(pgHtml).toContain('Featured Downlights')

    const stripComp = cfg.components.FeatureStrip
    expect(stripComp).toBeDefined()
    const stripHtml = renderToStaticMarkup(
      stripComp
        ? stripComp.render({
            id: 'strip-1',
            items: [
              { icon: 'factory', title: 'Quality', text: { $fact: FACT_A } },
              { icon: 'truck', title: 'Fast Delivery', text: '7 days' },
            ],
          } as never)
        : h('div'),
    )
    expect(stripHtml).toContain('ISO 9001:2015')
    expect(stripHtml).toContain('Fast Delivery')

    const statsComp = cfg.components.FactoryStats
    expect(statsComp).toBeDefined()
    const statsHtml = renderToStaticMarkup(
      statsComp
        ? statsComp.render({
            id: 'stats-1',
            title: 'Factory Stats',
            items: [{ label: 'Cert', value: { $fact: FACT_A }, icon: 'award' }],
          } as never)
        : h('div'),
    )
    expect(statsHtml).toContain('ISO 9001:2015')

    const formComp = cfg.components.InquiryForm
    expect(formComp).toBeDefined()
    const formHtml = renderToStaticMarkup(
      formComp
        ? formComp.render({
            ...defaults('InquiryForm'),
            id: 'inq-1',
          } as never)
        : h('div'),
    )
    expect(formHtml).toContain('data-block-type="InquiryForm"')
    expect(formHtml).toContain('data-required-block="true"')
    expect(formHtml).toContain('Send inquiry')
  })

  it('RootRender 挂载 Site Theme CSS 变量与容器查询根元素', () => {
    const cfg = buildPuckConfig(coreRegistry, {
      locale: 'en',
      themeOverrides: { color: { primary: '#1e3a8a', accent: '#b91c1c' } },
    })
    const rootRender = cfg.root?.render
    expect(typeof rootRender).toBe('function')
    const rootHtml = renderToStaticMarkup(rootRender ? rootRender({ children: h('div', null, 'inner') } as never) : h('div'))
    expect(rootHtml).toContain('data-editor-canvas="true"')
    expect(rootHtml).toContain('--color-primary:#1e3a8a')
    expect(rootHtml).toContain('--color-accent:#b91c1c')
    expect(rootHtml).toContain('inner')
  })

  it('畸形属性不会导致画布崩溃，安全回退到兜底视图', () => {
    const html = renderToStaticMarkup(
      renderBlockPreview({
        def: requireDef(coreRegistry, 'FeatureStrip'),
        props: { id: 'broken-1', items: 'not-an-array' },
        locale: 'zh-CN',
        factValues: {},
        required: false,
        depth: 1,
        containerTypes: ['Section', 'Columns', 'Grid'],
      }),
    )
    expect(html).toContain('卖点条')
  })
})

describe('B. 组件化嵌套拖拽排版（Section / Columns / Grid）与结构守卫', () => {
  it('columnsGridTemplate 与 columnsActiveSlots 精确支持 4 种列宽比例且不丢失第三栏已有内容', () => {
    expect(columnsGridTemplate('1:1')).toBe('minmax(0, 1fr) minmax(0, 1fr)')
    expect(columnsGridTemplate('1:2')).toBe('minmax(0, 1fr) minmax(0, 2fr)')
    expect(columnsGridTemplate('2:1')).toBe('minmax(0, 2fr) minmax(0, 1fr)')
    expect(columnsGridTemplate('1:1:1')).toBe('minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr)')
    expect(columnsActiveSlots('1:2', { first: [], second: [], third: [] })).toEqual(['first', 'second'])
    expect(columnsActiveSlots('1:1:1', { first: [], second: [], third: [] })).toEqual(['first', 'second', 'third'])
    expect(columnsActiveSlots('1:2', { first: [], second: [], third: [block('Spacer', 'sp-3')] })).toEqual(['first', 'second', 'third'])
  })

  it('Section / Columns / Grid 渲染真实插槽并在第 3 层主动禁止再拖入容器块（防止第 5 层）', () => {
    expect(disallowForSlotDepth(1, ['Section', 'Columns', 'Grid'])).toEqual([])
    expect(disallowForSlotDepth(2, ['Section', 'Columns', 'Grid'])).toEqual([])
    expect(disallowForSlotDepth(3, ['Section', 'Columns', 'Grid'])).toEqual(['Section', 'Columns', 'Grid'])
    expect(disallowForSlotDepth(4, ['Section', 'Columns', 'Grid'])).toEqual(['Section', 'Columns', 'Grid'])

    capturedDisallows.length = 0
    const secHtml = renderToStaticMarkup(
      renderBlockPreview({
        def: requireDef(coreRegistry, 'Section'),
        props: { ...defaults('Section'), id: 'sec-deep', background: 'surface', padding: 'spacious', children: RecordingSlot },
        locale: 'zh-CN',
        factValues: {},
        required: false,
        depth: 3,
        containerTypes: ['Section', 'Columns', 'Grid'],
      }),
    )
    expect(secHtml).toContain('data-block-type="Section"')
    expect(secHtml).toContain('slot-body')
    expect(capturedDisallows[0]).toEqual(['Section', 'Columns', 'Grid'])

    const colHtml = renderToStaticMarkup(
      renderBlockPreview({
        def: requireDef(coreRegistry, 'Columns'),
        props: { ...defaults('Columns'), id: 'col-1', ratio: '2:1', first: RecordingSlot, second: RecordingSlot, third: RecordingSlot },
        locale: 'zh-CN',
        factValues: {},
        required: false,
        depth: 1,
        containerTypes: ['Section', 'Columns', 'Grid'],
      }),
    )
    expect(colHtml).toContain('data-ratio="2:1"')
    expect(colHtml).toContain('data-slot-key="first"')
    expect(colHtml).toContain('data-slot-key="second"')

    const gridDef = requireDef(FULL_BLOCK_REGISTRY, 'Grid')
    const gridHtml = renderToStaticMarkup(
      renderBlockPreview({
        def: gridDef,
        props: { ...structuredClone(gridDef.defaults), id: 'grid-1', title: 'Gallery Grid', columns: 4, gap: 'lg', items: RecordingSlot },
        locale: 'en',
        factValues: {},
        required: false,
        depth: 1,
        containerTypes: ['Section', 'Columns', 'Grid'],
      }),
    )
    expect(gridHtml).toContain('data-block-type="Grid"')
    expect(gridHtml).toContain('Gallery Grid')
    expect(gridHtml).toContain('slot-body')
  })

  it('measurePageTree 准确统计嵌套深度、总数与大纲顺序，且迭代式遍历不栈溢出', () => {
    const page: PageData = {
      root: { props: { title: 'Home' } },
      content: [
        block('Hero', 'hero-1', { _variant: 'boxed' }),
        block('Section', 'sec-1', {
          children: [
            block('Columns', 'col-1', {
              ratio: '1:2',
              first: [block('Spacer', 'sp-1')],
              second: [block('InquiryForm', 'inq-1')],
            }),
          ],
        }),
      ],
    } as PageData
    const m = measurePageTree(page, { requiredBlockIds: ['inq-1'] })
    expect(m.totalBlocks).toBe(5)
    expect(m.maxDepth).toBe(3)
    expect(m.depthByBlockId.get('hero-1')).toBe(1)
    expect(m.depthByBlockId.get('sec-1')).toBe(1)
    expect(m.depthByBlockId.get('col-1')).toBe(2)
    expect(m.depthByBlockId.get('inq-1')).toBe(3)
    expect(m.outline.map((o) => `${o.id}@${o.depth}`)).toEqual(['hero-1@1', 'sec-1@1', 'col-1@2', 'sp-1@3', 'inq-1@3'])
    expect(m.outline.find((o) => o.id === 'inq-1')?.required).toBe(true)
    expect(m.outline.find((o) => o.id === 'hero-1')?.variant).toBe('boxed')

    // 深度 2000 迭代安全不抛 RangeError
    let deep: Record<string, unknown> = block('Spacer', 'leaf')
    for (let i = 0; i < 2000; i++) deep = block('Section', `s-${i}`, { children: [deep] })
    const deepMetrics = measurePageTree({ root: { props: { title: 'Deep' } }, content: [deep] })
    expect(deepMetrics.maxDepth).toBe(2001)
    expect(deepMetrics.totalBlocks).toBe(2001)
  })

  it('validateCanvasTransition 拦截 >4 层嵌套、>500 区块、删除或隐藏必需区块', () => {
    expect(MAX_NESTING_DEPTH).toBe(4)
    expect(MAX_TOTAL_BLOCKS).toBe(500)
    const before: PageData = {
      root: { props: { title: 'Home' } },
      content: [block('Hero', 'hero-1'), block('InquiryForm', 'inq-1')],
    } as PageData

    // 4 层合法
    const depth4 = block('Section', 'd1', {
      children: [block('Section', 'd2', { children: [block('Section', 'd3', { children: [block('Spacer', 'd4')] })] })],
    })
    expect(
      validateCanvasTransition(before, { root: before.root, content: [depth4, block('InquiryForm', 'inq-1')] }, coreRegistry, { requiredBlockIds: ['inq-1'] })
        .ok,
    ).toBe(true)

    // 5 层拒绝
    const depth5 = block('Section', 'd0', { children: [depth4] })
    const r5 = validateCanvasTransition(before, { root: before.root, content: [depth5, block('InquiryForm', 'inq-1')] }, coreRegistry, {
      requiredBlockIds: ['inq-1'],
    })
    expect(r5.ok).toBe(false)
    if (!r5.ok) expect(r5.reason).toBe('max_depth')

    // 删必需区块拒绝
    const rReq = validateCanvasTransition(before, { root: before.root, content: [block('Hero', 'hero-1')] }, coreRegistry, { requiredBlockIds: ['inq-1'] })
    expect(rReq.ok).toBe(false)
    if (!rReq.ok) expect(rReq.reason).toBe('required_block')

    // 501 块拒绝
    const content501: unknown[] = [block('InquiryForm', 'inq-1')]
    for (let c = 0; c < 3; c++) {
      const slotItems = (p: string) => Array.from({ length: 56 }, (_, i) => block('Spacer', `sp-${c}-${p}-${i}`))
      content501.push(block('Columns', `col-${c}`, { ratio: '1:1:1', first: slotItems('a'), second: slotItems('b'), third: slotItems('c') }))
    }
    const r501 = validateCanvasTransition(before, { root: before.root, content: content501 }, coreRegistry, { requiredBlockIds: ['inq-1'] })
    expect(r501.ok).toBe(false)
    if (!r501.ok) expect(r501.reason).toBe('max_blocks')
  })
})

describe('C. 可视化样式选择器与交互式复杂属性面板', () => {
  it('variantDisplayMeta 为已知变体返回中英文标签和布局类型，VariantPicker 渲染带缩略图的可访问按钮网格', () => {
    expect(variantDisplayMeta('Hero', 'split', 'zh-CN').label).toMatch(/分栏|Split/)
    expect(variantDisplayMeta('Hero', 'full-bleed', 'en').label).toContain('Full-bleed')
    expect(variantDisplayMeta('ProductGrid', 'overlay', 'zh-CN').previewKind).toBe('grid-overlay')

    const html = renderToStaticMarkup(
      h(VariantPicker, {
        blockType: 'Hero',
        locale: 'zh-CN',
        value: 'split',
        options: [
          { label: 'full-bleed', value: 'full-bleed' },
          { label: 'split', value: 'split' },
          { label: 'boxed', value: 'boxed' },
        ],
        onChange: () => {},
      }),
    )
    expect(html).toContain('data-variant-picker="true"')
    expect(html).toContain('aria-pressed="true"')
    expect(html).toContain('<svg')
    expect(html).toContain('#4f46e5')
  })

  it('createEditorOverrides 仅对 _variant 使用可视化卡片选择器，普通 select 原样透传', () => {
    const overrides = createEditorOverrides({ locale: 'zh-CN', requiredBlockIds: ['inq-1'], registry: coreRegistry })
    const SelectOverride = overrides.fieldTypes?.select
    expect(SelectOverride).toBeDefined()
    if (!SelectOverride) return
    const variantHtml = renderToStaticMarkup(
      h(
        SelectOverride as never,
        {
          name: '_variant',
          value: 'boxed',
          onChange: () => {},
          field: {
            type: 'select',
            options: [
              { label: 'full-bleed', value: 'full-bleed' },
              { label: 'boxed', value: 'boxed' },
            ],
            metadata: { blockType: 'Hero', variantPicker: true },
          },
        } as never,
        h('select', { 'data-native-select': 'true' }),
      ),
    )
    expect(variantHtml).toContain('data-variant-picker="true"')
    expect(variantHtml).not.toContain('data-native-select="true"')

    const normalHtml = renderToStaticMarkup(
      h(
        SelectOverride as never,
        {
          name: 'align',
          value: 'start',
          onChange: () => {},
          field: {
            type: 'select',
            options: [
              { label: 'start', value: 'start' },
              { label: 'center', value: 'center' },
            ],
          },
        } as never,
        h('select', { 'data-native-select': 'true' }),
      ),
    )
    expect(normalHtml).toContain('data-native-select="true"')
    expect(normalHtml).not.toContain('data-variant-picker="true"')
  })

  it('列表纯函数（增/删/上下排序/修改）不可变且遵守边界与上下限', () => {
    const base = [{ title: 'A' }, { title: 'B' }, { title: 'C' }]
    const snap = structuredClone(base)
    expect(moveListItem(base, 0, 'up')).toEqual(base)
    expect(moveListItem(base, 2, 'down')).toEqual(base)
    expect(moveListItem(base, 1, 'up').map((x) => x.title)).toEqual(['B', 'A', 'C'])
    expect(moveListItem(base, 1, 'down').map((x) => x.title)).toEqual(['A', 'C', 'B'])
    expect(addListItem(base, { title: 'D' }, 3)).toHaveLength(3)
    expect(addListItem(base, { title: 'D' }, 4).map((x) => x.title)).toEqual(['A', 'B', 'C', 'D'])
    expect(removeListItem(base, 0, 3)).toHaveLength(3)
    expect(removeListItem(base, 1, 1).map((x) => x.title)).toEqual(['A', 'C'])
    expect(updateListItem(base, 1, { title: 'B2' }).map((x) => x.title)).toEqual(['A', 'B2', 'C'])
    expect(base).toEqual(snap)
  })

  it('validateLinkDraft 严格拦截危险协议（javascript: / http:）并放行 https/mailto/tel/inquiry/page', () => {
    expect(validateLinkDraft({ kind: 'inquiry' }).ok).toBe(true)
    expect(validateLinkDraft({ kind: 'url', href: 'https://example.com/catalog', newTab: true }).ok).toBe(true)
    expect(validateLinkDraft({ kind: 'url', href: 'mailto:sales@example.com' }).ok).toBe(true)
    expect(validateLinkDraft({ kind: 'url', href: 'javascript:alert(1)' }).ok).toBe(false)
    expect(validateLinkDraft({ kind: 'url', href: 'http://insecure.example.com' }).ok).toBe(false)
    expect(validateLinkDraft({ kind: 'page', pageId: PAGE_A }).ok).toBe(true)
    expect(validateLinkDraft({ kind: 'page', pageId: 'not-a-uuid' }).ok).toBe(false)
  })

  it('fieldsForBlock 升级图片/链接/列表字段为交互式编辑器，同时保持事实字段绝对只读且兼容 platformKind', () => {
    const imgFields = fieldsForBlock(requireDef(coreRegistry, 'Image'), 'zh-CN') as unknown as Record<string, CustomFieldLike>
    const imageField = imgFields.image
    const linkField = imgFields.link
    expect(imageField?.platformKind).toBe('readonly-json')
    expect(imageField?.editorKind).toBe('image')
    const imgEditorHtml = renderToStaticMarkup(
      imageField
        ? imageField.render({
            field: imageField,
            name: 'image',
            id: 'f-img',
            value: { assetId: ASSET_A, alt: 'Factory floor' },
            onChange: () => {},
          })
        : h('div'),
    )
    expect(imgEditorHtml).toContain('data-editor-kind="image"')
    expect(imgEditorHtml).toContain(ASSET_A)
    expect(imgEditorHtml).toContain('Factory floor')
    expect(imgEditorHtml).toContain('<input')

    expect(linkField?.editorKind).toBe('link')
    const linkEditorHtml = renderToStaticMarkup(
      linkField
        ? linkField.render({
            field: linkField,
            name: 'link',
            id: 'f-link',
            value: { kind: 'url', href: 'https://example.com', newTab: true },
            onChange: () => {},
          })
        : h('div'),
    )
    expect(linkEditorHtml).toContain('data-editor-kind="link"')
    expect(linkEditorHtml).toContain('https://example.com')

    const stripFields = fieldsForBlock(requireDef(coreRegistry, 'FeatureStrip'), 'zh-CN', { [FACT_A]: 'CE Certified' }) as unknown as Record<
      string,
      CustomFieldLike
    >
    const itemsField = stripFields.items
    expect(itemsField?.editorKind).toBe('list')
    const listHtml = renderToStaticMarkup(
      itemsField
        ? itemsField.render({
            field: itemsField,
            name: 'items',
            id: 'f-items',
            value: [
              { icon: 'factory', title: 'Direct Factory', text: { $fact: FACT_A } },
              { icon: 'truck', title: 'Fast Shipping', text: '7 days' },
            ],
            onChange: () => {},
          })
        : h('div'),
    )
    expect(listHtml).toContain('data-editor-kind="list"')
    expect(listHtml).toContain('CE Certified')
    expect(listHtml).toContain(`/facts?focus=${FACT_A}`)
    expect(listHtml).toContain('data-list-action="move-up"')
    expect(listHtml).toContain('data-list-action="move-down"')
    expect(listHtml).toContain('data-list-action="add"')

    // 事实字段绝对只读：不渲染任何可编辑输入控件
    const factField = makeFactField('zh-CN', { [FACT_A]: '12,000 m²' })
    const factHtml = renderToStaticMarkup(factField.render({ field: factField, name: 'area', id: 'f-area', value: { $fact: FACT_A }, onChange: () => {} }))
    expect(factHtml).toContain('12,000 m²')
    expect(factHtml).toContain(`/facts?focus=${FACT_A}`)
    expect(factHtml).not.toContain('<input')
    expect(factHtml).not.toContain('<textarea')
    expect(factHtml).not.toContain('<select')

    // FactLine 兼容性回归
    const factLineFields = fieldsForBlock(FactLine, 'zh-CN', { [FACT_A]: 'ISO 9001' }) as unknown as Record<string, CustomFieldLike>
    expect(factLineFields.value?.platformKind).toBe('fact')
    expect(factLineFields.note?.platformKind).toBe('fact')
  })
})

describe('D. 源码与边界核验', () => {
  it('puck-config.ts 使用真实区块预览渲染，editor-client.tsx 接入主题变量、覆盖与结构守卫', () => {
    const cfgSrc = readFileSync(resolve(ADMIN_ROOT, 'src/editor/puck-config.ts'), 'utf8')
    const clientSrc = readFileSync(resolve(ADMIN_ROOT, 'src/app/editor/editor-client.tsx'), 'utf8')
    expect(cfgSrc).toContain('renderBlockPreview')
    expect(clientSrc).toContain('createEditorOverrides')
    expect(clientSrc).toContain('themeOverrides')
    expect(clientSrc).toContain('validateCanvasTransition')
    expect(cfgSrc).not.toMatch(/<script\s+src=/i)
    expect(clientSrc).not.toMatch(/<script\s+src=/i)
  })
})
