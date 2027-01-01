// Puck 配置（C3-01 + C3-PUCK-DND-CANVAS）：
// 组件、分组、字段均由区块注册表（Zod 唯一来源）推出；渲染接入真实买家站预览与 Site Theme CSS 变量。
import { MESSAGES } from '@platform/i18n'
import { shopListingOf } from '@platform/renderer/shop-content'
import { type BlockDefinition, type BlockGroup, type BlockRegistry, blockPropsJsonSchema, type Theme, type ThemeOverrides } from '@platform/sitespec'
import { type Config, createUsePuck, type Field } from '@puckeditor/core'
import { createElement, Fragment, type ReactNode, useState } from 'react'
import { loadCatalogChoicesAction } from '@/app/editor/catalog-choices-action'
import { blockDevicesField, withBlockDevices } from './block-devices-field.tsx'
import { CanvasRootRender, defaultBaseTheme, renderBlockPreview } from './block-preview.tsx'
import { blockStyleField, withBlockStyle } from './block-style-field.tsx'
import { makeColumnsRatioField } from './columns-resize.tsx'
import { containerTypesOf } from './dnd-guards.ts'
import { EXAMPLE_NOTE, exampleMarkOf } from './example-note.ts'
import { type EditorMediaAsset, isFactualPhotoSlot } from './factual-photo-guard.ts'
import {
  type EditorLocale,
  makeArrayField,
  makeButtonField,
  makeCatalogField,
  makeEnumListField,
  makeFactField,
  makeHeroMediaField,
  makeImageField,
  makeLinkField,
  makePlanField,
  makeReadonlyJsonField,
  makeRichTextField,
  makeTableRowsField,
  makeVideoField,
  makeWordsField,
} from './fields.tsx'
import { GridItemFrame } from './grid-resize.tsx'
import { isExampleCategory, sampleProps, startingPictures } from './section-catalog.ts'
import { SectionArrivals } from './section-motion.tsx'
import type { ThumbnailSite } from './section-thumbnail.tsx'
import { ShopListingContext, useShopListing } from './storefront-block.tsx'

export interface PuckConfigOptions {
  locale: EditorLocale
  /** Language of the content being edited, which decides what counts as an unchanged example */
  contentLocale?: EditorLocale
  requiredBlockIds?: readonly string[]
  /** The types of those blocks; absent: any block may be one of them */
  requiredTypes?: ReadonlySet<string>
  factValues?: Readonly<Record<string, string>>
  baseTheme?: Theme
  themeOverrides?: ThemeOverrides
  depthByBlockId?: ReadonlyMap<string, number>
  mediaAssets?: readonly EditorMediaAsset[]
  /** New blocks start with content that publishes as it is (section-catalog.ts), not with the registry's example texts */
  sampleContent?: boolean
}

const GROUP_TITLES: Record<BlockGroup, { 'zh-CN': string; en: string }> = {
  layout: { 'zh-CN': '布局', en: 'Layout' },
  navigation: { 'zh-CN': '导航', en: 'Navigation' },
  hero: { 'zh-CN': '首屏', en: 'Hero' },
  product: { 'zh-CN': '产品', en: 'Products' },
  trust: { 'zh-CN': '信任', en: 'Trust' },
  conversion: { 'zh-CN': '转化', en: 'Conversion' },
  content: { 'zh-CN': '内容', en: 'Content' },
  company: { 'zh-CN': '公司', en: 'Company' },
  compliance: { 'zh-CN': '合规', en: 'Compliance' },
}

interface Json {
  required?: string[]
  type?: string
  format?: string
  const?: unknown
  enum?: unknown[]
  anyOf?: Json[]
  oneOf?: Json[]
  properties?: Record<string, Json>
  items?: Json
  minItems?: number
  maxItems?: number
  maxLength?: number
  minimum?: number
  maximum?: number
}

const isFactRefSchema = (s: Json): boolean => s.type === 'object' && s.properties !== undefined && Object.hasOwn(s.properties, '$fact')
const isFactRefValue = (v: unknown): boolean => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.hasOwn(v, '$fact')

const isImageObjectSchema = (s: Json): boolean =>
  s.type === 'object' && s.properties !== undefined && Object.hasOwn(s.properties, 'assetId') && Object.hasOwn(s.properties, 'alt')

function isImageSchema(s: Json): { match: boolean; nullable: boolean } {
  if (isImageObjectSchema(s)) return { match: true, nullable: false }
  const branches = s.anyOf ?? s.oneOf
  if (Array.isArray(branches) && branches.some(isImageObjectSchema) && branches.some((b) => b.type === 'null')) {
    return { match: true, nullable: true }
  }
  return { match: false, nullable: false }
}

function discriminatedKinds(s: Json): Set<string> | null {
  const branches = s.oneOf ?? s.anyOf
  if (!Array.isArray(branches) || branches.length < 2) return null
  const kinds = new Set<string>()
  for (const branch of branches) {
    const k = branch.properties?.kind
    if (typeof k?.const === 'string') kinds.add(k.const)
    else if (Array.isArray(k?.enum) && k.enum.length === 1 && typeof k.enum[0] === 'string') kinds.add(k.enum[0])
    else return null
  }
  return kinds
}

const isLinkSchema = (s: Json): boolean => {
  const kinds = discriminatedKinds(s)
  return Boolean(kinds?.has('inquiry') && kinds.has('url') && kinds.has('page'))
}

const isHeroMediaSchema = (s: Json): boolean => {
  const kinds = discriminatedKinds(s)
  return Boolean(kinds?.has('none') && kinds.has('image') && kinds.has('carousel') && kinds.has('video'))
}

const isButtonSchema = (s: Json): boolean =>
  s.type === 'object' &&
  s.properties !== undefined &&
  Object.hasOwn(s.properties, 'label') &&
  Object.hasOwn(s.properties, 'link') &&
  isLinkSchema(s.properties.link as Json)

const isRichTextSchema = (s: Json): boolean =>
  s.type === 'object' && s.properties !== undefined && Object.hasOwn(s.properties, 'blocks') && s.properties.blocks?.type === 'array'

/** The places a block can take its products from, when picking one of them needs no fact */
function catalogSourceKinds(s: Json): string[] | null {
  const kinds = discriminatedKinds(s)
  if (!kinds?.has('current_category') && !kinds?.has('current_product')) return null
  return [...kinds].filter((kind) => kind !== 'rows')
}

const isVideoSchema = (s: Json): boolean => {
  const branches = s.oneOf ?? s.anyOf
  return Array.isArray(branches) && branches.some((b) => (b.properties?.provider !== undefined && b.properties.videoId !== undefined) || isVideoSchema(b))
}

function stringField(maxLength: number | undefined): Field {
  return maxLength !== undefined && maxLength <= 160 ? { type: 'text' } : { type: 'textarea' }
}

function textOrFactSpec(schema: Json): { maxLength?: number } | null {
  if (!Array.isArray(schema.anyOf) || schema.anyOf.length !== 2) return null
  const str = schema.anyOf.find((b) => b.type === 'string')
  if (!str || !schema.anyOf.some(isFactRefSchema)) return null
  return { maxLength: str.maxLength }
}

function fieldFor(
  key: string,
  schema: Json,
  def: BlockDefinition,
  locale: EditorLocale,
  factValues: Readonly<Record<string, string>> | undefined,
  mediaAssets: readonly EditorMediaAsset[] | undefined,
  contentLocale: EditorLocale,
  required: boolean,
): Field {
  if ((def.slots ?? []).includes(key)) return { type: 'slot' }
  if (def.type === 'Columns' && key === 'ratio') return makeColumnsRatioField(locale)
  if (Array.isArray(schema.enum)) return { type: 'select', options: schema.enum.map((v: unknown) => ({ label: String(v), value: v })) } as Field
  if (schema.type === 'boolean') {
    const yes = locale === 'zh-CN' ? '是' : 'Yes'
    const no = locale === 'zh-CN' ? '否' : 'No'
    return {
      type: 'radio',
      options: [
        { label: yes, value: true },
        { label: no, value: false },
      ],
    }
  }
  if (schema.anyOf?.every((s) => typeof s.const === 'number')) {
    return { type: 'select', options: schema.anyOf.map((s) => ({ label: String(s.const), value: s.const })) } as Field
  }
  if (schema.type === 'number' || schema.type === 'integer') {
    return {
      type: 'number',
      ...(typeof schema.minimum === 'number' ? { min: schema.minimum } : {}),
      ...(typeof schema.maximum === 'number' ? { max: schema.maximum } : {}),
    }
  }
  if (schema.type === 'string') return stringField(schema.maxLength)
  if (isFactRefSchema(schema)) return makeFactField(locale, factValues) as unknown as Field
  const tof = textOrFactSpec(schema)
  if (tof !== null) {
    return isFactRefValue((def.defaults as Record<string, unknown>)[key]) ? (makeFactField(locale, factValues) as unknown as Field) : stringField(tof.maxLength)
  }

  // 复杂字段：保持 platformKind: 'readonly-json' 兼容既有锁测，同时升级交互式编辑 UI 与实拍位守卫
  const factualPhotoSlot = isFactualPhotoSlot({ blockType: def.type, fieldName: key })
  const imgCheck = isImageSchema(schema)
  if (imgCheck.match) {
    return makeImageField(locale, {
      allowClear: imgCheck.nullable || !required,
      cleared: imgCheck.nullable ? null : undefined,
      factualPhotoSlot,
      mediaAssets,
      contentLocale,
    }) as unknown as Field
  }
  if (isLinkSchema(schema)) return makeLinkField(locale, { allowClear: !Object.hasOwn(def.defaults, key) }) as unknown as Field
  if (isButtonSchema(schema)) return makeButtonField(locale, { allowClear: !Object.hasOwn(def.defaults, key) }) as unknown as Field
  if (isHeroMediaSchema(schema)) return makeHeroMediaField(locale, { factualPhotoSlot, mediaAssets, contentLocale }) as unknown as Field
  if (isRichTextSchema(schema)) return makeRichTextField(locale, factValues, def.type) as unknown as Field
  if (isVideoSchema(schema)) return makeVideoField(locale, { nullable: schema.anyOf !== undefined }) as unknown as Field
  const kinds = catalogSourceKinds(schema)
  if (kinds) return makeCatalogField(locale, { kinds, maxItems: 48 }, factValues) as unknown as Field
  if (discriminatedKinds(schema)?.has('tiers')) return makePlanField(locale, factValues) as unknown as Field
  // what the chat may quote is confirmed in the fact ledger, not typed here
  if (schema.type === 'array' && schema.items && key !== 'publishedFactsSummary') {
    const limits = { minItems: schema.minItems, maxItems: schema.maxItems }
    if (schema.items.format === 'uuid' && key === 'productIds') return makeCatalogField(locale, limits, factValues) as unknown as Field
    if (schema.items.type === 'array') return makeTableRowsField(locale, limits, factValues) as unknown as Field
    if (schema.items.type === 'string' && !schema.items.enum && !schema.items.format) {
      return makeWordsField(locale, { ...limits, maxLength: schema.items.maxLength }) as unknown as Field
    }
    if (schema.items.type === 'string' && Array.isArray(schema.items.enum)) {
      return makeEnumListField(
        locale,
        schema.items.enum.map((v) => String(v)),
      ) as unknown as Field
    }
    if (schema.items.type === 'object' && schema.items.properties) {
      return makeArrayField(
        locale,
        {
          minItems: schema.minItems,
          maxItems: schema.maxItems,
          blockType: def.type,
          mediaAssets,
          contentLocale,
          itemRequired: schema.items.required,
          itemProperties: schema.items.properties as Record<
            string,
            { type?: string; enum?: unknown[]; properties?: Record<string, unknown>; anyOf?: unknown[] }
          >,
        },
        factValues,
      ) as unknown as Field
    }
  }
  return makeReadonlyJsonField(locale) as unknown as Field
}

/** Names of the list properties that the shared messages do not have */
const LIST_LABELS: Record<EditorLocale, Readonly<Record<string, string>>> = {
  'zh-CN': {
    productIds: '产品',
    examplePictures: '示例产品的图片',
    headers: '列标题',
    rows: '表格内容',
    plan: '价格方案',
    paymentMethods: '付款方式',
    slots: '可选时间',
    wizardSteps: '步骤',
    suggestions: '搜索建议',
    regions: '地区',
    currencies: '货币',
  },
  en: {
    productIds: 'Products',
    examplePictures: 'Pictures of the sample products',
    headers: 'Column headings',
    rows: 'Table rows',
    plan: 'Price plans',
    paymentMethods: 'Payment methods',
    slots: 'Times to choose from',
    wizardSteps: 'Steps',
    suggestions: 'Search suggestions',
    regions: 'Regions',
    currencies: 'Currencies',
  },
}

/** 属性名的本地化标签，缺省回退到属性名 */
export function propLabel(key: string, locale: EditorLocale): string {
  const props = (MESSAGES[locale] as unknown as { editor?: { props?: Record<string, string> } }).editor?.props
  if (props && Object.hasOwn(props, key)) return props[key] as string
  return LIST_LABELS[locale][key] ?? key
}

/** 区块的 Puck 字段：id、_v、hidden 永不出现；_variant 只在区块声明了变体时出现（样式网格） */
export function fieldsForBlock(
  def: BlockDefinition,
  locale: EditorLocale,
  factValues?: Readonly<Record<string, string>>,
  mediaAssets?: readonly EditorMediaAsset[],
  contentLocale: EditorLocale = 'en',
): Record<string, Field> {
  const json = blockPropsJsonSchema(def) as Json
  const props = (json.properties ?? {}) as Record<string, Json>
  const out: Record<string, Field> = {}
  for (const [key, schema] of Object.entries(props)) {
    if (key === 'id' || key === '_v' || key === 'hidden') continue
    out[key] = {
      ...fieldFor(key, schema, def, locale, factValues, mediaAssets, contentLocale, json.required?.includes(key) === true),
      label: propLabel(key, locale),
    } as Field
    // not a choice: examples end by themselves once the shop has records or facts to show
    if (key === 'examples') out[key] = { ...out[key], visible: false } as Field
  }
  if (def.variants && def.variants.length > 0) {
    out._variant = {
      label: propLabel('_variant', locale),
      type: 'select',
      options: def.variants.map((v) => ({ label: v, value: v })),
      metadata: { variantPicker: true, blockType: def.type },
    } as Field
  }
  // the layout of sections without variants of their own: the same picture cards, and no slugs to read
  if (out.look && props.look) {
    const values = (props.look.enum ?? []) as string[]
    out.look = {
      ...out.look,
      type: 'select',
      options: values.map((v) => ({ label: v, value: v })),
      metadata: { variantPicker: true, blockType: def.type },
    } as Field
  }
  out._style = blockStyleField(locale) as unknown as Field
  out._devices = blockDevicesField(locale) as unknown as Field
  return out
}

/**
 * The shop's own categories or products for a block that has just been put on the page, in place of the examples.
 * Anything the merchant changes later is left alone, and so is the block when the lists cannot be read.
 */
async function fromTheShop(type: string, props: Record<string, unknown>, contentLocale: EditorLocale): Promise<Record<string, unknown>> {
  const choices = await loadCatalogChoicesAction().catch(() => null)
  if (!choices) return {}
  if (type === 'RelatedProducts') {
    if ((props.productIds as unknown[] | undefined)?.length) return {}
    const productIds = choices.products
      .filter((product) => product.live)
      .slice(0, 4)
      .map((product) => product.id)
    return productIds.length > 0 ? { productIds, examples: undefined } : {}
  }
  if (!((props.items as unknown[] | undefined) ?? []).every(isExampleCategory)) return {}
  const items = choices.categories
    // the top level: a path names the parents too
    .filter((category) => !category.path.includes(' / '))
    .slice(0, 6)
    .flatMap(({ id, path, slug }) => {
      // the catalog holds the Chinese name; a page in English shows the words of the category's address
      const words = slug.replaceAll(/[-_]+/g, ' ').trim()
      const name = contentLocale === 'zh-CN' || /^[ -~]+$/.test(path) ? path : words.charAt(0).toUpperCase() + words.slice(1)
      return name ? [{ categoryId: id, name: name.slice(0, 60) }] : []
    })
  return items.length > 0 ? { items } : {}
}

/**
 * Puck draws a section with the config's starting content behind whatever the section does not hold. Samples are for a
 * section that is being added, not for one on the page: there, a field the merchant left empty is empty, as it is for buyers.
 * The product list that publishing fills shows what it is filled with.
 */
function AsStored({
  slots,
  draw,
  drawn,
}: {
  slots: readonly string[]
  draw: (props: Record<string, unknown>, filled?: boolean) => ReactNode
  drawn: Record<string, unknown>
}): ReactNode {
  const [usePuck] = useState(() => createUsePuck())
  const id = String(drawn.id)
  const stored = usePuck((s) => (s.getSelectorForId(id) ? s.getItemById(id)?.props : undefined))
  const listing = useShopListing()
  const filled = usePuck((s) => listing !== undefined && shopListingOf(s.appState.data.content)?.props.id === id)
  if (!stored) return draw(drawn)
  // `puck` and the drop zones are Puck's own, not content
  const own = Object.fromEntries(Object.entries(drawn).filter(([key]) => key === 'puck' || slots.includes(key) || Object.hasOwn(stored, key)))
  return filled ? createElement(ShopListingContext, { value: listing }, draw(own, true)) : draw(own)
}

const isEmptyList = (value: unknown): boolean => !Array.isArray(value) || value.length === 0

/** Whether the block's own settings ask for sample product cards, whose pictures are then there to change */
function drawsSamples(type: string, props: Record<string, unknown>): boolean {
  if (props.examples !== true) return false
  if (type === 'RelatedProducts') return isEmptyList(props.productIds)
  if (type === 'ProductGrid' && (props.source as { kind?: unknown } | undefined)?.kind !== 'all') return false
  return isEmptyList(props.items)
}

const STARTS_FROM_THE_SHOP = new Set(['CategoryGrid', 'RelatedProducts'])

export function buildPuckConfig(registry: BlockRegistry, opts: PuckConfigOptions): Config {
  const required = new Set(opts.requiredBlockIds ?? [])
  const containerTypes = containerTypesOf(registry)
  const factValues = opts.factValues ?? {}
  const contentLocale = opts.contentLocale ?? 'en'
  const components: Record<string, unknown> = {}
  const groups = new Map<string, string[]>()
  const pictures = opts.sampleContent ? startingPictures(opts.mediaAssets) : []
  // what the library's thumbnails are drawn with
  const site: ThumbnailSite = { theme: opts.baseTheme, overrides: opts.themeOverrides, factValues }

  for (const def of registry.list()) {
    const props = (blockPropsJsonSchema(def).properties ?? {}) as Record<string, Json>
    const tofFields = new Map<string, number | undefined>()
    for (const [key, schema] of Object.entries(props)) {
      if (key === 'id' || key === '_v' || key === 'hidden') continue
      const tof = textOrFactSpec(schema)
      if (tof !== null) tofFields.set(key, tof.maxLength)
    }
    const draw = (renderProps: Record<string, unknown>, filled = false) => {
      const id = typeof renderProps.id === 'string' ? renderProps.id : ''
      const depth = opts.depthByBlockId?.get(id) ?? 1
      const drawn = renderBlockPreview({
        def,
        props: renderProps,
        locale: opts.locale,
        factValues,
        required: required.has(id),
        depth,
        containerTypes,
        defaultTheme: opts.baseTheme,
      })
      const styled = withBlockStyle(drawn, renderProps._style, (opts.baseTheme ?? defaultBaseTheme()).tokens.font.baseSize)
      const devices = withBlockDevices(styled, renderProps._devices, opts.locale)
      // an item of a grid is drawn at its size, with its handle
      const preview = (renderProps.puck as { isEditing?: boolean } | undefined)?.isEditing
        ? createElement(GridItemFrame, { blockId: id, place: renderProps._place, locale: opts.locale }, devices)
        : devices
      // the block note is for a block publishing leaves out; a field that alone is an example says so on its label
      if (filled || !exampleMarkOf(def.type, renderProps, contentLocale)?.left) return preview
      return createElement(
        Fragment,
        null,
        createElement('p', { 'data-example-mark': '', className: 'bg-warn-soft px-2 py-1 text-xs text-warn' }, EXAMPLE_NOTE[opts.locale]),
        preview,
      )
    }
    components[def.type] = {
      label: def.label[opts.locale],
      defaultProps: opts.sampleContent ? sampleProps(def, contentLocale, pictures) : structuredClone(def.defaults),
      ...(opts.sampleContent && STARTS_FROM_THE_SHOP.has(def.type)
        ? {
            resolveData: async ({ props = {} }: { props?: Record<string, unknown> }, { trigger }: { trigger: string }) => ({
              props: trigger === 'insert' ? { ...props, ...(await fromTheShop(def.type, props, contentLocale)) } : props,
            }),
          }
        : {}),
      fields: fieldsForBlock(def, opts.locale, opts.factValues, opts.mediaAssets, contentLocale),
      resolveFields: (data: { props?: Record<string, unknown> }, { fields }: { fields: Record<string, Field> }) => {
        const next: Record<string, Field> = { ...fields }
        const curProps = data.props ?? {}
        if (next.examplePictures) next.examplePictures = { ...next.examplePictures, visible: drawsSamples(def.type, curProps) } as Field
        if (required.has(String(curProps.id))) next._devices = blockDevicesField(opts.locale, true) as unknown as Field
        for (const [key, maxLength] of tofFields) {
          next[key] = {
            ...(isFactRefValue(curProps[key]) ? (makeFactField(opts.locale, opts.factValues) as unknown as Field) : stringField(maxLength)),
            label: propLabel(key, opts.locale),
          } as Field
        }
        // the cells of a table row are named after the headings beside it
        if ((next.rows as { editorKind?: string } | undefined)?.editorKind === 'table') {
          next.rows = { ...next.rows, metadata: { headers: curProps.headers } } as Field
        }
        for (const key of exampleMarkOf(def.type, curProps, contentLocale)?.fields ?? []) {
          const field = next[key]
          if (field) next[key] = { ...field, label: `${propLabel(key, opts.locale)} (${EXAMPLE_NOTE[opts.locale]})` } as Field
        }
        return next
      },
      render: opts.sampleContent ? (drawn: Record<string, unknown>) => createElement(AsStored, { slots: def.slots ?? [], draw, drawn }) : draw,
      // Puck asks every block that has this after every change, and each answer draws the editor once more
      ...(!opts.requiredTypes || opts.requiredTypes.has(def.type)
        ? {
            resolvePermissions: (data: { props: { id?: string } }) => (required.has(String(data.props.id)) ? { delete: false, duplicate: false } : {}),
          }
        : {}),
    }
    groups.set(def.group, [...(groups.get(def.group) ?? []), def.type])
  }

  const categories: Record<string, { title: string; components: string[] }> = {}
  for (const [group, types] of groups) {
    categories[group] = { title: GROUP_TITLES[group as BlockGroup]?.[opts.locale] ?? group, components: types }
  }

  return {
    components,
    categories,
    root: {
      metadata: { site },
      fields: {
        title: { type: 'text', label: propLabel('title', opts.locale) },
        description: { type: 'textarea', label: propLabel('description', opts.locale) },
      },
      render: ({ children, puck }: { children?: ReactNode; puck?: { isEditing?: boolean } }) =>
        createElement(
          Fragment,
          null,
          // inside the editor a section that arrives plays its motion once
          puck?.isEditing ? createElement(SectionArrivals) : null,
          createElement(CanvasRootRender, { baseTheme: opts.baseTheme, themeOverrides: opts.themeOverrides, children }),
        ),
    },
  } as unknown as Config
}
