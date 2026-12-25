export const WWW_LEGAL_DOC_SLUGS = ['terms', 'privacy', 'dpa', 'ai', 'aup'] as const
export type WwwLegalDocSlug = (typeof WWW_LEGAL_DOC_SLUGS)[number]

export type WwwLegalDocResolution = { status: 'ok'; slug: WwwLegalDocSlug } | { status: 'unavailable'; requestedSlug: string }

export function resolveLegalDoc(docSegments?: readonly string[]): WwwLegalDocResolution {
  if (!docSegments || docSegments.length === 0) {
    return { status: 'ok', slug: 'terms' }
  }

  if (docSegments.length === 1) {
    const candidate = docSegments[0]?.trim().toLowerCase()
    if (candidate && (WWW_LEGAL_DOC_SLUGS as readonly string[]).includes(candidate)) {
      return { status: 'ok', slug: candidate as WwwLegalDocSlug }
    }
  }

  return { status: 'unavailable', requestedSlug: docSegments.join('/') }
}
