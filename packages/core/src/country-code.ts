// A country as a person types it (code or name) to the two-letter code that is stored and matched by assignment rules.

// Unions, pseudo-locales and "unknown region" have names but are not countries
const notCountries = ['EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'ZZ']
export const currentRegionCode = (code: string) => new Intl.Locale(`und-${code}`).region ?? code
// Common short forms the runtime's region names lack; "UK" is not a region code
const aliases: Readonly<Record<string, string>> = { uk: 'GB', usa: 'US', 'u.s.': 'US', 'u.s.a.': 'US', uae: 'AE', korea: 'KR', 'viet nam': 'VN' }
const tables = new Map<string, Map<string, string | null>>()

/** The names of every region in the given languages, lower case; a name shared by two codes maps to null. */
export function countryCodesByName(locales: readonly string[]): ReadonlyMap<string, string | null> {
  const key = locales.join()
  const known = tables.get(key)
  if (known) return known
  const names = new Map<string, string | null>()
  const lists = locales.flatMap((locale) =>
    (['long', 'short'] as const).map((style) => new Intl.DisplayNames(locale, { type: 'region', style, fallback: 'none' })),
  )
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
  for (const first of letters) {
    for (const second of letters) {
      const code = first + second
      // Retired codes (DD for Germany) would make their successor's name look ambiguous
      if (notCountries.includes(code) || currentRegionCode(code) !== code) continue
      for (const list of lists) {
        const name = list.of(code)?.toLowerCase()
        if (name) names.set(name, names.has(name) && names.get(name) !== code ? null : code)
      }
    }
  }
  tables.set(key, names)
  return names
}

/** The code for a real two-letter code, common short form or country name in one of `locales`; null when unknown or ambiguous. */
export function countryCodeFromText(value: string, locales: readonly string[]): string | null {
  const text = value.trim().toLowerCase()
  const alias = Object.hasOwn(aliases, text) ? aliases[text] : undefined
  if (alias) return alias
  if (/^[a-z]{2}$/.test(text)) {
    const code = currentRegionCode(text.toUpperCase())
    return new Intl.DisplayNames('en', { type: 'region', fallback: 'none' }).of(code) && !notCountries.includes(code) ? code : null
  }
  return countryCodesByName(locales).get(text) ?? null
}
