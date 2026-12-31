import type { SiteLocale } from '@platform/core'
import { starterCc0ById, starterCc0Label } from '@platform/renderer/example-content'

// Where the pictures of a section are. A picture is any object that carries an assetId, however deep it sits; its place is
// written with dots ('image', 'media.images.1', 'items.0.logo'). Sections held in a slot keep their own pictures.

export function picturePaths(value: unknown, path: readonly string[] = []): string[] {
  if (value === null || typeof value !== 'object') return []
  const node = value as { assetId?: unknown; type?: unknown; props?: unknown }
  if (typeof node.assetId === 'string') return [path.join('.')]
  if (typeof node.type === 'string' && node.props !== null && typeof node.props === 'object') return []
  return Object.entries(value).flatMap(([key, inner]) => picturePaths(inner, [...path, key]))
}

export function pictureAt(props: Record<string, unknown>, path: string): { assetId: string; alt?: string } | undefined {
  return path.split('.').reduce<unknown>((value, key) => (value as Record<string, unknown> | undefined)?.[key], props) as
    | { assetId: string; alt?: string }
    | undefined
}

/**
 * The words for a picture once `picked` stands where `before` did. They belong to the picture, never to the place: another
 * picture brings its own (a starter photo its description in the page's language) or none. The same one picked again takes
 * the library's words when it has some, and otherwise keeps what was typed.
 */
export function altAfterChange(before: unknown, picked: { assetId: string; alt?: string }, contentLocale: SiteLocale): string {
  const old = before as { assetId?: unknown; alt?: unknown } | null | undefined
  const kept =
    typeof old?.assetId === 'string' && typeof old.alt === 'string' && old.assetId.toLowerCase() === picked.assetId.toLowerCase() ? old.alt : undefined
  const starter = starterCc0ById(picked.assetId)
  if (starter) return kept ?? starterCc0Label(starter, contentLocale)
  return picked.alt || (kept ?? '')
}
