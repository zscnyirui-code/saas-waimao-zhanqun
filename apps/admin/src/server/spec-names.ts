// Specification names and option names for the public pages, from the platform's known attributes and the industry packs.
import type { SiteLocale } from '@platform/core'
import type { Db } from '@platform/db'
import { type FactEnumLabels, publicSpecLabel, SPEC_OPTION_TRANSLATIONS } from '@platform/renderer'
import { createDefaultIndustryRegistry, GLOBAL_ATTRIBUTES } from '../../../../packages/industry-packs/src/index.ts'
import { CERTIFICATE_ATTRIBUTES, certificateName } from '../lib/fact-attributes.ts'
import { isInternalFact } from '../lib/fact-evidence-rule.ts'
import type { AdminSession } from './session'

const registry = createDefaultIndustryRegistry()
const ATTRIBUTES = [...GLOBAL_ATTRIBUTES, ...registry.list().flatMap((pack) => pack.attributes)]

// written by the product forms, in no pack
const TRADE_LABELS: Readonly<Record<string, { readonly en: string; readonly 'zh-CN': string }>> = {
  carton_dimensions_mm: { en: 'Carton size (mm)', 'zh-CN': '外箱尺寸 (mm)' },
  gross_weight_kg: { en: 'Gross weight (kg)', 'zh-CN': '整箱毛重 (kg)' },
  units_per_carton: { en: 'Units per carton', 'zh-CN': '每箱数量' },
  country_of_origin: { en: 'Country of origin', 'zh-CN': '原产国' },
}

/** The name of a known attribute in the page's language (packs carry Chinese and English, the renderer the rest) */
export function knownSpecName(attributeKey: string, locale: SiteLocale): string | undefined {
  const labels = ATTRIBUTES.find((a) => a.key === attributeKey)?.labels ?? TRADE_LABELS[attributeKey]
  return (
    publicSpecLabel(attributeKey, locale) ??
    certificateName(attributeKey) ??
    (locale === 'zh-CN' ? labels?.['zh-CN'] : (labels?.en ?? publicSpecLabel(attributeKey, 'en')))
  )
}

/**
 * The one name of a specification for what others read (pages, documents, messages): the merchant's own words for a
 * field of their own, else the known name, else the words of the key. The stored prefix x_ is never part of it.
 */
export function buyerSpecName(attributeKey: string, names: Readonly<Partial<Record<string, string>>> | null | undefined, locale: SiteLocale): string {
  const own = [names?.[locale], names?.en, names?.['zh-CN'], knownSpecName(attributeKey, locale)].find((n) => n?.trim())
  if (own) return own.trim()
  const words = attributeKey.replace(/^x_/, '').replaceAll('_', ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The key with a capital, as article tables were written before rows carried names */
export function capitalisedKeyLabel(attributeKey: string): string {
  const words = attributeKey.replaceAll('_', ' ')
  return (words.charAt(0).toUpperCase() + words.slice(1)).slice(0, 80)
}

/**
 * What earlier versions wrote into page tables in place of a name, so it is nobody's wording. A capitalised platform
 * key ("Weight", "Material") is a word a merchant may well have typed; only an own field's x_ marks it as ours.
 */
export function isStoredKeyLabel(label: string, attributeKey: string): boolean {
  if (label === attributeKey.replaceAll('_', ' ').slice(0, 60)) return true
  return attributeKey.startsWith('x_') && label === capitalisedKeyLabel(attributeKey)
}

export const PACK_ENUM_LABELS: FactEnumLabels = Object.fromEntries(
  ATTRIBUTES.flatMap((a) =>
    a.enumOptions?.length
      ? [
          [
            a.key,
            {
              ...SPEC_OPTION_TRANSLATIONS[a.key],
              en: Object.fromEntries(a.enumOptions.map((o) => [o.code, o.labels.en])),
              'zh-CN': Object.fromEntries(a.enumOptions.map((o) => [o.code, o.labels['zh-CN']])),
            },
          ],
        ]
      : [],
  ),
)

/** Every known attribute key with its name, for the merchant's own screens. */
export function specNames(locale: 'en' | 'zh-CN'): Record<string, string> {
  const keys = [...ATTRIBUTES.map((a) => a.key), ...Object.keys(TRADE_LABELS), ...CERTIFICATE_ATTRIBUTES.map(([key]) => key)]
  return Object.fromEntries(keys.map((key) => [key, knownSpecName(key, locale) ?? key]))
}

/** The workspace's own attribute names. A name kept in one language only is shown in both. */
async function ownSpecNames(db: Db, session: AdminSession, locale: 'en' | 'zh-CN'): Promise<Record<string, string>> {
  const res = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query<{ key: string; names: Partial<Record<string, string>> }>('SELECT key, names FROM custom_attribute_def WHERE tenant_id = app_tenant_id()'),
  )
  const name = (names: Partial<Record<string, string>>) => names[locale] ?? names.en ?? names['zh-CN'] ?? Object.values(names)[0]
  return Object.fromEntries(res.rows.flatMap((row) => (name(row.names) ? [[row.key, name(row.names) as string]] : [])))
}

/** Whether buyers see each field of the workspace's own: the merchant's choice, or what the rule makes of its names. */
export async function ownFieldVisibility(db: Db, session: AdminSession): Promise<Record<string, boolean>> {
  const res = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query<{ key: string; names: Partial<Record<string, string>>; buyer_visible: boolean | null }>(
      'SELECT key, names, buyer_visible FROM custom_attribute_def WHERE tenant_id = app_tenant_id()',
    ),
  )
  return Object.fromEntries(res.rows.map((row) => [row.key, !isInternalFact(row.key, row.names, row.buyer_visible)]))
}

/** `specNames` plus the workspace's own attributes; the known ones alone if those cannot be read. */
export async function merchantSpecNames(db: Db, session: AdminSession, locale: 'en' | 'zh-CN'): Promise<Record<string, string>> {
  const own = await ownSpecNames(db, session, locale).catch(() => ({}))
  return { ...own, ...specNames(locale) }
}

/** The names of these keys in both screen languages, for a refusal that names them. */
export const namesOfSpecs = (
  keys: readonly string[],
  en: Readonly<Record<string, string>> = specNames('en'),
  zh: Readonly<Record<string, string>> = specNames('zh-CN'),
) => ({ en: keys.map((key) => en[key] ?? key.replaceAll('_', ' ')), 'zh-CN': keys.map((key) => zh[key] ?? key.replaceAll('_', ' ')) })

/** `namesOfSpecs` with the workspace's own attributes. */
export async function merchantNamesOfSpecs(db: Db, session: AdminSession, keys: readonly string[]) {
  return namesOfSpecs(keys, await merchantSpecNames(db, session, 'en'), await merchantSpecNames(db, session, 'zh-CN'))
}
