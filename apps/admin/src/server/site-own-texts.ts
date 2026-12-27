// Texts the merchant wrote outside the pages (own menu labels, own specification names, own inquiry form labels).
// Their translations are kept in the site settings, keyed by the original text, and used when the site is built.
import type { SiteLocale } from '@platform/core'

export function ownTextTranslation(settings: unknown, locale: SiteLocale, source: string | null | undefined): string | undefined {
  const all = (settings as { textTranslations?: Record<string, Record<string, unknown> | undefined> } | null | undefined)?.textTranslations
  const value = source ? all?.[locale]?.[source] : undefined
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** A custom specification's name in this language: its own, else the merchant's translation of it. */
export function withOwnNameTranslation(
  names: Readonly<Record<string, string>> | null | undefined,
  locale: SiteLocale,
  settings: unknown,
): Readonly<Record<string, string>> | null | undefined {
  if (!names || names[locale]?.trim()) return names
  const translated = ownTextTranslation(settings, locale, names.en?.trim() || names['zh-CN']?.trim())
  return translated ? { ...names, [locale]: translated } : names
}
