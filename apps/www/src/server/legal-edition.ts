import type { WwwLegalDocSlug } from '@/components/www-legal-page'

const LEGAL_VERSION_PATTERN = /^[A-Za-z0-9._-]{1,64}$/

export type LegalEditionLookupResult =
  | { readonly status: 'default'; readonly version: null }
  | { readonly status: 'matched'; readonly version: string }
  | { readonly status: 'not_found' }

/**
 * Resolves a requested `?version=` query parameter against explicitly configured
 * approved public editions (`WWW_APPROVED_LEGAL_VERSIONS`, JSON map of slug -> version[]).
 *
 * Security / honesty contract:
 * - Never echoes an unverified query string back into HTML.
 * - Malformed or invented editions always return `{ status: 'not_found' }` (HTTP 404).
 */
export function resolveApprovedLegalEdition(
  slug: WwwLegalDocSlug,
  rawVersion: string | string[] | undefined,
  envValue: string | undefined = process.env.WWW_APPROVED_LEGAL_VERSIONS,
): LegalEditionLookupResult {
  const candidate = Array.isArray(rawVersion) ? rawVersion[0] : rawVersion
  if (candidate === undefined || candidate.trim().length === 0) {
    return { status: 'default', version: null }
  }
  const trimmed = candidate.trim()
  if (!LEGAL_VERSION_PATTERN.test(trimmed)) {
    return { status: 'not_found' }
  }

  let approvedList: readonly string[] = []
  if (typeof envValue === 'string' && envValue.trim().length > 0) {
    try {
      const parsed = JSON.parse(envValue) as Record<string, unknown>
      const entry = parsed[slug] ?? parsed[slug.toUpperCase()]
      if (Array.isArray(entry)) {
        approvedList = entry.filter((v): v is string => typeof v === 'string' && LEGAL_VERSION_PATTERN.test(v))
      }
    } catch {
      approvedList = []
    }
  }

  return approvedList.includes(trimmed) ? { status: 'matched', version: trimmed } : { status: 'not_found' }
}
