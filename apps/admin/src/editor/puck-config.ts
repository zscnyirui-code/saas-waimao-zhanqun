// Puck 配置（C3-01）：组件、分组、字段都由区块注册表（Zod 唯一来源）推出，不手写第二份。
import { MESSAGES } from '@platform/i18n'
import { type BlockDefinition, type BlockGroup, type BlockRegistry, blockPropsJsonSchema } from '@platform/sitespec'
import type { Config, Field } from '@puckeditor/core'
import { type EditorLocale, makeFactField, makeReadonlyJsonField } from './fields.tsx'
import { renderPlaceholder, RootRender } from './placeholder.tsx'

export interface PuckConfigOptions {
  locale: EditorLocale
  requiredBlockIds?: readonly string[]
  factValues?: Readonly<Record<string, string>>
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
  type?: string
  enum?: unknown[]
  anyOf?: Json[]
  properties?: Record<string, Json>
  maxLength?: number
  minimum?: number
  maximum?: number
}

const isFactRefSchema = (s: Json): boolean => s.type === 'object' && s.properties !== undefined && Object.hasOwn(s.properties, '$fact')
const isFactRefValue = (v: unknown): boolean => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.hasOwn(v, '$fact')

function stringField(maxLength: number | undefined): Field {
  return maxLength !== undefined && maxLength <= 160 ? { type: 'text' } : { type: 'textarea' }
}

function textOrFactSpec(schema: Json): { maxLength?: number } | null {
  if (!Array.isArray(schema.anyOf) || schema.anyOf.length !== 2) return null
  const str = schema.anyOf.find((b) => b.type === 'string')
  if (!str || !schema.anyOf.some(isFactRefSchema)) return null
  return { maxLength: str.maxLength }
}

function fieldFor(key: string, schema: Json, def: BlockDefinition, locale: EditorLocale, factValues: Readonly<Record<string, string>> | undefined): Field {
  if ((def.slots ?? []).includes(key)) return { type: 'slot' }
  if (Array.isArray(schema.enum)) return { type: 'select', options: schema.enum.map((v: unknown) => ({ label: String(v), value: v })) } as Field
  if (schema.type === 'boolean') {
    const yes = locale === 'zh-CN' ? '是' : 'Yes'
    const no = locale === 'zh-CN' ? '否' : 'No'
    return { type: 'radio', options: [{ label: yes, value: true }, { label: no, value: false }] }
  }
  if (schema.type === 'number' || schema.type === 'integer') return { type: 'number', ...(typeof schema.minimum === 'number' ? { min: schema.minimum } : {}), ...(typeof schema.maximum === 'number' ? { max: schema.maximum } : {}) }
  if (schema.type === 'string') return stringField(schema.maxLength)
  if (isFactRefSchema(schema)) return makeFactField(locale, factValues) as unknown as Field
  const tof = textOrFactSpec(schema)
  if (tof !== null) {
    return isFactRefValue((def.defaults as Record<string, unknown>)[key]) ? (makeFactField(locale, factValues) as unknown as Field) : stringField(tof.maxLength)
  }
  return makeReadonlyJsonField(locale) as unknown as Field
}

/** 属性名的本地化标签，缺省回退到属性名 */
export function propLabel(key: string, locale: EditorLocale): string {
  const props = (MESSAGES[locale] as unknown as { editor?: { props?: Record<string, string> } }).editor?.props
  return props && Object.hasOwn(props, key) ? (props[key] as string) : key
}

/** 区块的 Puck 字段：id、_v、hidden 永不出现；_variant 只在区块声明了变体时出现（样式网格） */
export function fieldsForBlock(def: BlockDefinition, locale: EditorLocale, factValues?: Readonly<Record<string, string>>): Record<string, Field> {
  const props = (blockPropsJsonSchema(def).properties ?? {}) as Record<string, Json>
  const out: Record<string, Field> = {}
  for (const [key, schema] of Object.entries(props)) {
    if (key === 'id' || key === '_v' || key === 'hidden') continue
    out[key] = { ...fieldFor(key, schema, def, locale, factValues), label: propLabel(key, locale) } as Field
  }
  if (def.variants && def.variants.length > 0) {
    out._variant = { label: propLabel('_variant', locale), type: 'select', options: def.variants.map((v) => ({ label: v, value: v })) } as Field
  }
  return out
}

export function buildPuckConfig(registry: BlockRegistry, opts: PuckConfigOptions): Config {
  const required = new Set(opts.requiredBlockIds ?? [])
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
      fields: fieldsForBlock(def, opts.locale, opts.factValues),
      ...(tofFields.size > 0
        ? {
            resolveFields: (data: { props?: Record<string, unknown> }, { fields }: { fields: Record<string, Field> }) => {
              const next: Record<string, Field> = { ...fields }
              const curProps = data.props ?? {}
              for (const [key, maxLength] of tofFields) {
                next[key] = {
                  ...(isFactRefValue(curProps[key]) ? (makeFactField(opts.locale, opts.factValues) as unknown as Field) : stringField(maxLength)),
                  label: propLabel(key, opts.locale),
                } as Field
              }
              return next
            },
          }
        : {}),
      render: (props: Record<string, unknown>) => renderPlaceholder(def.label[opts.locale], def.slots ?? [], props),
      resolvePermissions: (data: { props: { id?: string } }) => (required.has(String(data.props.id)) ? { delete: false, duplicate: false } : {}),
    }
    groups.set(def.group, [...(groups.get(def.group) ?? []), def.type])
  }
  const categories: Record<string, { title: string; components: string[] }> = {}
  for (const [group, types] of groups) categories[group] = { title: GROUP_TITLES[group as BlockGroup]?.[opts.locale] ?? group, components: types }
  return {
    components,
    categories,
    root: { fields: { title: { type: 'text', label: propLabel('title', opts.locale) }, description: { type: 'textarea', label: propLabel('description', opts.locale) } }, render: RootRender },
  } as unknown as Config
}
