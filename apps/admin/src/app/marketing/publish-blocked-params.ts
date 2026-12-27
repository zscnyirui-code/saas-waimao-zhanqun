// The part of a refused publish that the page it returns to needs: the untranslated pages, or the check's own words.
import type { PublishReleaseResult } from '@/server/editor-publish'

export function publishBlockedParams(pub: PublishReleaseResult): Record<string, string> {
  if (pub.ok || pub.code !== 'validation_failed') return {}
  if (pub.untranslated?.length) {
    return {
      languages: [...new Set(pub.untranslated.map((u) => u.locale))].join(','),
      pages: [...new Set(pub.untranslated.map((u) => u.route))].join(', '),
    }
  }
  return { reason: pub.issues.join(' ').slice(0, 600) }
}
