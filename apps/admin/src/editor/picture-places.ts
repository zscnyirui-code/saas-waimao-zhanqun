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

const LANGUAGES = ['en', 'zh-CN', 'zh-TW'] as const

/** Whether these words are the picture's own: a starter photo's description, or the one saved for it in the library */
function ownWords(words: string, assetId: string, library: Library): boolean {
  const id = assetId.toLowerCase()
  const starter = starterCc0ById(id)
  const saved = library.find((asset) => asset.assetId.toLowerCase() === id)?.alt
  return saved?.trim() === words.trim() || (starter !== undefined && LANGUAGES.some((locale) => starterCc0Label(starter, locale) === words.trim()))
}

type Library = readonly { readonly assetId: string; readonly alt?: string }[]

/**
 * The words for a picture once `picked` stands where `before` did. A new picture brings its own (a starter photo its
 * description in the page's language). Without any, what the merchant typed stays, and words that were only the old
 * picture's own go with it. The same one picked again takes the library's words when it has some.
 */
export function altAfterChange(before: unknown, picked: { assetId: string; alt?: string }, contentLocale: SiteLocale, library: Library = []): string {
  const old = before as { assetId?: unknown; alt?: unknown } | null | undefined
  const oldId = typeof old?.assetId === 'string' ? old.assetId : ''
  const words = typeof old?.alt === 'string' ? old.alt : ''
  const same = oldId.toLowerCase() === picked.assetId.toLowerCase()
  const starter = starterCc0ById(picked.assetId)
  if (starter) return same ? words : starterCc0Label(starter, contentLocale)
  if (picked.alt) return picked.alt
  return same || !ownWords(words, oldId, library) ? words : ''
}
