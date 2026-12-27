// Specification names and option names for the public pages, from the platform's known attributes and the industry packs.
import type { SiteLocale } from '@platform/core'
import { type FactEnumLabels, publicSpecLabel } from '@platform/renderer'
import { createDefaultIndustryRegistry, GLOBAL_ATTRIBUTES } from '../../../../packages/industry-packs/src/index.ts'

const registry = createDefaultIndustryRegistry()
const ATTRIBUTES = [...GLOBAL_ATTRIBUTES, ...registry.list().flatMap((pack) => pack.attributes)]

/** The name of a known attribute in the page's language; packs carry Chinese and English, other languages read English */
export function knownSpecName(attributeKey: string, locale: SiteLocale): string | undefined {
  const labels = ATTRIBUTES.find((a) => a.key === attributeKey)?.labels
  return publicSpecLabel(attributeKey, locale) ?? (locale === 'zh-CN' ? labels?.['zh-CN'] : (labels?.en ?? publicSpecLabel(attributeKey, 'en')))
}

export const PACK_ENUM_LABELS: FactEnumLabels = Object.fromEntries(
  ATTRIBUTES.flatMap((a) =>
    a.enumOptions?.length
      ? [
          [
            a.key,
            {
              en: Object.fromEntries(a.enumOptions.map((o) => [o.code, o.labels.en])),
              'zh-CN': Object.fromEntries(a.enumOptions.map((o) => [o.code, o.labels['zh-CN']])),
            },
          ],
        ]
      : [],
  ),
)
