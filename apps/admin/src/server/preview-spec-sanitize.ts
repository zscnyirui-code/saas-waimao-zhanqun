// Draft preview must not die because one page is broken: a link to a page that was
// deleted after the link was made, or one invalid page draft, used to fail the whole
// compile and the preview link answered 503. Publishing stays strict (validateSite
// errors block it); only the preview copy is repaired here, and nothing is stored.
import type { SiteSpec } from '@platform/renderer'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { REQUIRED_PAGE_TYPES, type SitePageInput, validatePageData } from '@platform/sitespec'

type Record_ = Record<string, unknown>

const isRecord = (value: unknown): value is Record_ => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** Removes blocks by id wherever they sit (top level or inside a slot). */
function withoutBlocks(node: unknown, blockIds: ReadonlySet<string>): unknown {
  if (Array.isArray(node)) {
    return node
      .filter((item) => !(isRecord(item) && isRecord(item.props) && typeof item.props.id === 'string' && blockIds.has(item.props.id)))
      .map((item) => withoutBlocks(item, blockIds))
  }
  if (!isRecord(node)) return node
  return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, withoutBlocks(value, blockIds)]))
}

/** Keeps the first block of each id; later duplicates are dropped. */
function dedupeBlockIds(doc: Record_): Record_ {
  const seen = new Set<string>()
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) {
      const kept: unknown[] = []
      for (const item of node) {
        const id = isRecord(item) && isRecord(item.props) && typeof item.props.id === 'string' ? item.props.id : null
        if (id !== null && typeof item === 'object' && isRecord(item) && typeof item.type === 'string') {
          if (seen.has(id)) continue
          seen.add(id)
        }
        kept.push(walk(item))
      }
      return kept
    }
    if (!isRecord(node)) return node
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, walk(value)]))
  }
  return walk(doc) as Record_
}

/**
 * Repairs one locale document: invalid blocks are dropped one round at a time until it
 * validates. Returns null when the document itself is unusable (caller decides).
 */
function repairedDocument(raw: unknown): Record_ | null {
  if (!isRecord(raw) || !isRecord(raw.root) || !Array.isArray(raw.content)) return null
  let doc = dedupeBlockIds(structuredClone(raw))
  for (let round = 0; round < 10; round++) {
    const check = validatePageData(doc, FULL_BLOCK_REGISTRY)
    if (check.ok) return doc
    const badIds = new Set(check.issues.flatMap((issue) => (issue.blockId ? [issue.blockId] : [])))
    if (badIds.size === 0) return null
    doc = withoutBlocks(doc, badIds) as Record_
  }
  return validatePageData(doc, FULL_BLOCK_REGISTRY).ok ? doc : null
}

const minimalDocument = (title: string): Record_ => ({
  root: { props: { title: title.slice(0, 120) || 'Preview' } },
  content: [],
})

/** Points every dangling page reference at the home page and drops dead ids from id lists. */
function repairPageReferences(node: unknown, validPageIds: ReadonlySet<string>, homePageId: string): unknown {
  if (Array.isArray(node)) return node.map((item) => repairPageReferences(item, validPageIds, homePageId))
  if (!isRecord(node)) return node
  const out: Record_ = {}
  for (const [key, value] of Object.entries(node)) {
    if ((key === 'pageIds' || key === 'morePageIds') && Array.isArray(value)) {
      out[key] = value.filter((id) => typeof id === 'string' && validPageIds.has(id))
    } else if (key === 'pageId' && typeof value === 'string' && !validPageIds.has(value)) {
      out[key] = homePageId
    } else {
      out[key] = repairPageReferences(value, validPageIds, homePageId)
    }
  }
  return out
}

/**
 * A preview-only copy of the assembled spec that compiles even when a draft page is
 * invalid or links point at deleted pages: broken blocks are dropped, an unusable
 * non-required page is left out, a required page falls back to a minimal document,
 * and dangling page links land on the home page instead of failing validation.
 */
export function sanitizeSiteSpecForPreview(spec: SiteSpec): SiteSpec {
  const home = spec.pages.find((page) => page.type === 'HOME') ?? spec.pages[0]
  if (!home) return spec

  const pages: SitePageInput[] = []
  for (const page of spec.pages) {
    const document = isRecord(page.document) ? page.document : {}
    const rawLocales = isRecord(document.locales) ? document.locales : {}
    const locales: Record<string, unknown> = {}
    let usable = true
    for (const [locale, rawDoc] of Object.entries(rawLocales)) {
      const repaired = repairedDocument(rawDoc)
      if (repaired) locales[locale] = repaired
      else if (REQUIRED_PAGE_TYPES.includes(page.type)) locales[locale] = minimalDocument(page.route)
      else usable = false
    }
    if (!usable || Object.keys(locales).length === 0) {
      if (REQUIRED_PAGE_TYPES.includes(page.type)) {
        const fallbackLocale = spec.settings.defaultLocale
        pages.push({ ...page, document: { schemaVersion: 1, locales: { [fallbackLocale]: minimalDocument(page.route) } } })
      }
      continue
    }
    pages.push({ ...page, document: { schemaVersion: 1, locales } })
  }

  const validPageIds = new Set(pages.map((page) => page.id))
  const homePageId = pages.find((page) => page.type === 'HOME')?.id ?? home.id
  const repaired = repairPageReferences({ settings: spec.settings, pages }, validPageIds, homePageId) as SiteSpec

  // Dropping broken blocks must not take the site's only inquiry entry with it.
  if (!repaired.settings.header.inquiryButton.enabled) {
    const entries = repaired.pages.reduce((sum, page) => {
      const doc = isRecord(page.document) && isRecord(page.document.locales) ? page.document.locales[repaired.settings.defaultLocale] : null
      return sum + (doc ? validatePageData(doc, FULL_BLOCK_REGISTRY).inquiryEntries : 0)
    }, 0)
    if (entries === 0) {
      return {
        ...repaired,
        settings: {
          ...repaired.settings,
          header: {
            ...repaired.settings.header,
            inquiryButton: { ...repaired.settings.header.inquiryButton, enabled: true },
          },
        },
      }
    }
  }
  return repaired
}
