// Specification names and option names for the public pages, from the platform's known attributes and the industry packs.
import type { SiteLocale } from '@platform/core'
import { type FactEnumLabels, publicSpecLabel, SPEC_OPTION_TRANSLATIONS } from '@platform/renderer'
import { createDefaultIndustryRegistry, GLOBAL_ATTRIBUTES } from '../../../../packages/industry-packs/src/index.ts'
import { CERTIFICATE_ATTRIBUTES, certificateName } from '../lib/fact-attributes.ts'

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

/** The names of these keys in both screen languages, for a refusal that names them. */
export const namesOfSpecs = (keys: readonly string[]) => ({
  en: keys.map((key) => knownSpecName(key, 'en') ?? key.replaceAll('_', ' ')),
  'zh-CN': keys.map((key) => knownSpecName(key, 'zh-CN') ?? key.replaceAll('_', ' ')),
})
