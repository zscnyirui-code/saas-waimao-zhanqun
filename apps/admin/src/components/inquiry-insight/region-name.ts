import regionNames from './region-names.json'

// Server and browser carry different ICU data, so a region is named from one list (CLDR long names) on both sides.
export function regionName(locale: string, code: string): string {
  const names: Readonly<Record<string, string>> = regionNames[locale === 'en' ? 'en' : 'zh-CN']
  return names[code] ?? code
}
