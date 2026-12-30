// Puck 配置（C3-01 + C3-PUCK-DND-CANVAS）：
// 组件、分组、字段均由区块注册表（Zod 唯一来源）推出；渲染接入真实买家站预览与 Site Theme CSS 变量。
import { type BlockDefinition, type BlockGroup, type BlockRegistry, blockPropsJsonSchema, type Theme, type ThemeOverrides } from '@platform/sitespec'
import type { Config, Field } from '@puckeditor/core'
import { createElement, Fragment, type ReactNode } from 'react'
import { CanvasRootRender, renderBlockPreview } from './block-preview.tsx'
import type { EditorCatalogChoices } from './catalog-choices.ts'
import { containerTypesOf } from './dnd-guards.ts'
import { EXAMPLE_NOTE, exampleMarkOf } from './example-note.ts'
import { type EditorMediaAsset, isFactualPhotoSlot } from './factual-photo-guard.ts'
import {
  type EditorLocale,
  makeArrayField,
  makeButtonField,
  makeEnumListField,
  makeFactField,
  makeHeroMediaField,
  makeImageField,
  makeLinkField,
  makeReadonlyJsonField,
  makeRichTextField,
} from './fields.tsx'
import {
  isButtonSchema,
  isFactRefSchema,
  isFactRefValue,
  isHeroMediaSchema,
  isImageObjectSchema,
  isImageSchema,
  isLinkSchema,
  isRichTextSchema,
  type Json,
  literalOptions,
  textOrFactSpec,
} from './schema-shapes.ts'
import { completeListItem, makeStructuredField, nestedFieldOf, type StructuredContext } from './structured-field.tsx'
import { fieldLabel, lockedFieldNote } from './structured-labels.ts'

export interface PuckConfigOptions {
  locale: EditorLocale
  /** Language of the content being edited, which decides what counts as an unchanged example */
  contentLocale?: EditorLocale
  requiredBlockIds?: readonly string[]
  factValues?: Readonly<Record<string, string>>
  baseTheme?: Theme
  themeOverrides?: ThemeOverrides
  depthByBlockId?: ReadonlyMap<string, number>
  mediaAssets?: readonly EditorMediaAsset[]
  /** Products and categories the pickers offer; absent until they are read */
  catalogChoices?: EditorCatalogChoices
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

function stringField(maxLength: number | undefined): Field {
  return maxLength !== undefined && maxLength <= 160 ? { type: 'text' } : { type: 'textarea' }
}

function fieldFor(
  key: string,
  schema: Json,
  def: BlockDefinition,
  locale: EditorLocale,
  factValues: Readonly<Record<string, string>> | undefined,
  mediaAssets: readonly EditorMediaAsset[] | undefined,
  choices: EditorCatalogChoices | undefined,
): Field {
  if ((def.slots ?? []).includes(key)) return { type: 'slot' }
  const literals = literalOptions(schema)
  if (literals) return { type: 'select', options: literals.map((v) => ({ label: String(v), value: v })) } as Field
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
      allowClear: imgCheck.nullable || !Object.hasOwn(def.defaults, key),
      factualPhotoSlot,
      mediaAssets,
    }) as unknown as Field
  }
  const optional = !Object.hasOwn(def.defaults, key)
  if (isLinkSchema(schema)) return makeLinkField(locale, { allowClear: optional, choices }) as unknown as Field
  if (isButtonSchema(schema)) return makeButtonField(locale, { allowClear: optional, choices }) as unknown as Field
  if (isHeroMediaSchema(schema)) return makeHeroMediaField(locale, { factualPhotoSlot, mediaAssets }) as unknown as Field
  if (isRichTextSchema(schema)) return makeRichTextField(locale, factValues) as unknown as Field
  const note = lockedFieldNote(def.type, key, locale)
  if (note) return makeReadonlyJsonField(locale, note) as unknown as Field
  const ctx: StructuredContext = { locale, blockType: def.type, factValues, mediaAssets, choices }
  if (schema.type === 'array' && schema.items) {
    if (schema.items.type === 'string' && Array.isArray(schema.items.enum)) {
      return makeEnumListField(
        locale,
        schema.items.enum.map((v) => String(v)),
      ) as unknown as Field
    }
    if (schema.items.type === 'object' && schema.items.properties && !isImageObjectSchema(schema.items)) {
      const itemSchema = schema.items
      return makeArrayField(
        locale,
        {
          minItems: schema.minItems,
          maxItems: schema.maxItems,
          itemProperties: schema.items.properties as Record<
            string,
            { type?: string; enum?: unknown[]; properties?: Record<string, unknown>; anyOf?: unknown[] }
          >,
          renderNested: nestedFieldOf(itemSchema, ctx),
          completeItem: (blank, list) => completeListItem(itemSchema, blank, list, ctx),
        },
        factValues,
      ) as unknown as Field
    }
  }
  return makeStructuredField(schema, key, ctx, { optional }) as unknown as Field
}

/** 属性名的本地化标签，缺省回退到属性名 */
export function propLabel(key: string, locale: EditorLocale): string {
  return fieldLabel(key, locale)
}

/** 区块的 Puck 字段：id、_v、hidden 永不出现；_variant 只在区块声明了变体时出现（样式网格） */
export function fieldsForBlock(
  def: BlockDefinition,
  locale: EditorLocale,
  factValues?: Readonly<Record<string, string>>,
  mediaAssets?: readonly EditorMediaAsset[],
  choices?: EditorCatalogChoices,
): Record<string, Field> {
  const props = (blockPropsJsonSchema(def).properties ?? {}) as Record<string, Json>
  const out: Record<string, Field> = {}
  for (const [key, schema] of Object.entries(props)) {
    if (key === 'id' || key === '_v' || key === 'hidden') continue
    out[key] = { ...fieldFor(key, schema, def, locale, factValues, mediaAssets, choices), label: propLabel(key, locale) } as Field
  }
  if (def.variants && def.variants.length > 0) {
    out._variant = {
      label: propLabel('_variant', locale),
      type: 'select',
      options: def.variants.map((v) => ({ label: v, value: v })),
      metadata: { variantPicker: true, blockType: def.type },
    } as Field
  }
  return out
}

export function buildPuckConfig(registry: BlockRegistry, opts: PuckConfigOptions): Config {
  const required = new Set(opts.requiredBlockIds ?? [])
  const containerTypes = containerTypesOf(registry)
  const factValues = opts.factValues ?? {}
  const contentLocale = opts.contentLocale ?? 'en'
  const components: Record<string, unknown> = {}
  const groups = new Map<string, string[]>()

  for (const def of registry.list()) {
    const props = (blockPropsJsonSchema(def).properties ?? {}) as Record<string, Json>
    const tofFields = new Map<string, number | undefined>()
    for (const [key, schema] of Object.entries(props)) {
      if (key === 'id' || key === '_v' || key === 'hidden') continue
      const tof = textOrFactSpec(schema)
      if (tof !== null) tofFields.set(key, tof.maxLength)
    }
    components[def.type] = {
      label: def.label[opts.locale],
      defaultProps: structuredClone(def.defaults),
      fields: fieldsForBlock(def, opts.locale, opts.factValues, opts.mediaAssets, opts.catalogChoices),
      resolveFields: (data: { props?: Record<string, unknown> }, { fields }: { fields: Record<string, Field> }) => {
        const next: Record<string, Field> = { ...fields }
        const curProps = data.props ?? {}
        for (const [key, maxLength] of tofFields) {
          next[key] = {
            ...(isFactRefValue(curProps[key]) ? (makeFactField(opts.locale, opts.factValues) as unknown as Field) : stringField(maxLength)),
            label: propLabel(key, opts.locale),
          } as Field
        }
        for (const key of exampleMarkOf(def.type, curProps, contentLocale)?.fields ?? []) {
          const field = next[key]
          if (field) next[key] = { ...field, label: `${propLabel(key, opts.locale)} (${EXAMPLE_NOTE[opts.locale]})` } as Field
        }
        return next
      },
      render: (renderProps: Record<string, unknown>) => {
        const id = typeof renderProps.id === 'string' ? renderProps.id : ''
        const depth = opts.depthByBlockId?.get(id) ?? 1
        const preview = renderBlockPreview({
          def,
          props: renderProps,
          locale: opts.locale,
          factValues,
          required: required.has(id),
          depth,
          containerTypes,
          defaultTheme: opts.baseTheme,
        })
        // the block note is for a block publishing leaves out; a field that alone is an example says so on its label
        if (!exampleMarkOf(def.type, renderProps, contentLocale)?.left) return preview
        return createElement(
          Fragment,
          null,
          createElement('p', { 'data-example-mark': '', className: 'bg-warn-soft px-2 py-1 text-xs text-warn' }, EXAMPLE_NOTE[opts.locale]),
          preview,
        )
      },
      resolvePermissions: (data: { props: { id?: string } }) => (required.has(String(data.props.id)) ? { delete: false, duplicate: false } : {}),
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
      fields: {
        title: { type: 'text', label: propLabel('title', opts.locale) },
        description: { type: 'textarea', label: propLabel('description', opts.locale) },
      },
      render: ({ children }: { children?: ReactNode }) =>
        createElement(CanvasRootRender, { baseTheme: opts.baseTheme, themeOverrides: opts.themeOverrides, children }),
    },
  } as unknown as Config
}
