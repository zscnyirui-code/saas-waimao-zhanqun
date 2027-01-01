// @vitest-environment happy-dom
// Two things the editor says about a demo's sample sections. The panel's line on what is replaced must be true: what decides is
// whether the words and pictures were changed, a section of which only the look was changed goes as well. And the pictures on
// the sample product cards have a field of their own, there only while the section draws samples.
import type { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, describe, expect, it } from 'vitest'
import { FULL_BLOCK_REGISTRY } from '../../renderer/src/extended-blocks.ts'
import { STARTER_CC0_MEDIA } from '../../renderer/src/starter-cc0-media.ts'
import { type BuiltinDemo, flat, loadDemos, looksOf, type Section } from '../../renderer/tests/w2-demos-rules.ts'
import startEn from '../src/app/editor/template-start/en.json'
import startZh from '../src/app/editor/template-start/zh-CN.json'
import { buildPuckConfig, fieldsForBlock } from '../src/editor/puck-config.ts'
import { buildTemplateLocalePageData } from '../src/server/site-template-switch.ts'

const HOME = { kind: 'home', route: '/', pageType: 'HOME', titleEn: 'Home', titleZh: '首页', requiresInquiryForm: true } as const

describe('the line about the sections that are replaced', () => {
  let demos: readonly BuiltinDemo[]
  beforeAll(async () => {
    ;({ demos } = await loadDemos())
  })
  const take = (id: string, content: readonly Section[] | undefined) => {
    const demo = demos.find((d) => d.id === id) as BuiltinDemo
    return buildTemplateLocalePageData({
      industry: demo.industry,
      demo,
      pageMeta: HOME,
      templateBlocks: [],
      existingPage: content && { root: { props: { title: 'Mine' } }, content: [...content] },
      locale: 'en',
      rearrangeBlocks: true,
    }).content
  }
  /** Every section of demo2 in another look than the demo's, with no word or picture changed */
  const restyled = () =>
    take('demo2', undefined).map((block) => {
      const { key, looks } = looksOf(FULL_BLOCK_REGISTRY.get(block.type) as never)
      const other = looks.find((look) => look !== (block.props as Record<string, unknown>)[key] && look !== looks[0])
      return other ? ({ ...block, props: { ...block.props, [key]: other } } as Section) : block
    })

  it('what happens: a sample of which only the look was changed is replaced, one with a word changed stays (guard)', () => {
    const before = restyled()
    const changed = before.filter((b, n) => JSON.stringify(b) !== JSON.stringify(take('demo2', undefined)[n]))
    expect(changed.length).toBeGreaterThanOrEqual(5)
    expect(take('demo9', before)).toEqual(take('demo9', undefined))

    const stats = before.find((b) => b.type === 'FactoryStats') as Section
    Object.assign(stats.props, { title: 'Our works in Penang' })
    const after = flat(take('demo9', before)).filter((b) => JSON.stringify(b).includes('Our works in Penang'))
    expect(after).toHaveLength(1)
  })

  it.each([
    ['en', startEn.replace, [/\b(?:words?|texts?|wording)\b/i, /\b(?:pictures?|photos?|images?)\b/i, /\b(?:looks?|styles?)\b/i]],
    ['zh-CN', startZh.replace, [/文字|文案/, /图片|照片/, /样式|外观/]],
  ] as const)('%s: names words and pictures as what counts, and the look as what does not', (locale, line, rules) => {
    for (const rule of rules) expect(line, `${locale}: ${rule}`).toMatch(rule)
    expect(line.match(/\{n\}/g), 'the number of sections, once').toHaveLength(1)
    expect(line).toMatch(locale === 'en' ? /\b(?:sample|example)/i : /示例/)
    // a sentence or two in a list, not a manual
    expect(line.length).toBeLessThanOrEqual(locale === 'en' ? 200 : 80)
    if (locale === 'en') expect(line).not.toMatch(/\p{Script=Han}/u)
  })
})

describe.each(['ProductGrid', 'RelatedProducts', 'Catalog'])('the pictures of the sample products of %s', (type) => {
  const def = FULL_BLOCK_REGISTRY.get(type)
  if (!def) throw new Error(`no ${type}`)
  const LABEL = { en: 'Pictures of the sample products', 'zh-CN': '示例产品的图片' } as const
  const pictures = STARTER_CC0_MEDIA.slice(0, 4).map((item, n) => ({ assetId: item.assetId, alt: `What picture ${n + 1} shows` }))
  type AnyField = { label?: string; visible?: boolean; render?: (props: object) => ReturnType<typeof h> }
  type Component = { resolveFields: (data: { props: object }, at: { fields: object }) => Record<string, AnyField> }

  /** Whether the inspector shows the field for a section with these settings */
  const shown = (props: Record<string, unknown>): boolean => {
    const config = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: 'en', contentLocale: 'en' })
    const component = (config.components as unknown as Record<string, Component>)[type] as Component
    const all = { id: 'mine', _v: def.version, ...structuredClone(def.defaults), ...props }
    const field = component.resolveFields({ props: all }, { fields: fieldsForBlock(def, 'en') }).examplePictures
    expect(field, 'the field is there to show or to hide').toBeDefined()
    return field?.visible !== false
  }
  const drawn = (value: readonly object[]) => {
    const field = fieldsForBlock(def, 'en').examplePictures as AnyField
    const box = document.createElement('div')
    box.innerHTML = renderToStaticMarkup(field.render?.({ name: 'examplePictures', id: 'f', value, onChange: () => {}, readOnly: false, field }) as never)
    return box
  }

  it('is called that, in both languages', () => {
    for (const locale of ['en', 'zh-CN'] as const) expect((fieldsForBlock(def, locale).examplePictures as AnyField).label).toBe(LABEL[locale])
  })

  it('takes four pictures at most', () => {
    const four = { ...structuredClone(def.defaults), examples: true, examplePictures: pictures }
    expect(def.props.safeParse(four).success).toBe(true)
    expect(def.props.safeParse({ ...four, examplePictures: [...pictures, pictures[0]] }).success).toBe(false)
    expect(drawn(pictures).textContent).toContain('max 4')
    const open = (n: number) => drawn(pictures.slice(0, n)).querySelectorAll('[data-list-action="add"]:not([disabled])').length
    expect(open(3), 'a fourth can be added').toBe(1)
    expect(open(4), 'a fifth cannot').toBe(0)
  })

  it('has a description to fill in for each picture', () => {
    const values = [...drawn(pictures).querySelectorAll<HTMLInputElement>('input, textarea')].map((el) => el.getAttribute('value') ?? el.textContent)
    for (const { alt } of pictures) expect(values.filter((v) => v === alt)).toHaveLength(1)
  })

  it('shows only while the section draws samples', () => {
    expect(shown({ examples: true })).toBe(true)
    expect(shown({ examples: true, examplePictures: pictures })).toBe(true)
    // pictures left from a demo say nothing once the samples have ended
    for (const examples of [false, undefined]) expect(shown({ examples, examplePictures: pictures }), String(examples)).toBe(false)
    const product = '00000000-0000-4000-8000-00000000abcd'
    const own = {
      ProductGrid: { source: { kind: 'manual', productIds: [product] } },
      RelatedProducts: { productIds: [product] },
      Catalog: { items: [{ name: 'My lamp', productId: product }] },
    }[type]
    expect(shown({ examples: true, examplePictures: pictures, ...own }), 'with products of its own').toBe(false)
  })
})
