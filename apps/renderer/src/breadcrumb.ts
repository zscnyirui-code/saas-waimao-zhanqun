// C9-02: only already-public, visible page links may become structured breadcrumbs.
import type { SiteLocale } from '@platform/core'
import { type BlockRegistry, type PageDocument, type SitePageInput, type SiteSettings, walkBlocks } from '@platform/sitespec'

type Crumb = { label: string; link?: { kind: string; pageId?: string } }
export type BreadcrumbScope = { home: boolean; pageIds: ReadonlySet<string> }
export type BreadcrumbScopes = ReadonlyMap<SiteLocale, BreadcrumbScope>

export function publishedBreadcrumbScopes(pages: readonly SitePageInput[], settings: SiteSettings): BreadcrumbScopes {
  const scopes = new Map<SiteLocale, BreadcrumbScope>()
  for (const locale of settings.locales) {
    const scope = { home: false, pageIds: new Set<string>() }
    for (const page of pages) {
      if (page.type === 'NOT_FOUND' || page.route.includes(':slug')) continue
      const doc = page.document as PageDocument
      const data = doc.locales[locale] ?? doc.locales[settings.defaultLocale]
      if (!data || data.root.props.noindex) continue
      scope.pageIds.add(page.id)
      if (page.type === 'HOME') scope.home = true
    }
    scopes.set(locale, scope)
  }
  return scopes
}

export function canAnnotateBreadcrumb(scope: BreadcrumbScope | undefined, items: readonly Crumb[]): boolean {
  return (
    !!scope?.home &&
    items.length > 0 &&
    items.every(({ link }, i) => (link ? link.kind === 'page' && !!link.pageId && scope.pageIds.has(link.pageId) : i === items.length - 1))
  )
}

export function changedBreadcrumbLocales(before: BreadcrumbScopes, after: BreadcrumbScopes): SiteLocale[] {
  return [...after]
    .filter(([locale, next]) => {
      const prev = before.get(locale)
      return !prev || prev.home !== next.home || prev.pageIds.size !== next.pageIds.size || [...prev.pageIds].some((id) => !next.pageIds.has(id))
    })
    .map(([locale]) => locale)
}

// A referenced ancestor (including implicit home) can become noindex without changing its route.
// Only invalidate pages whose actual trail would gain or lose its annotation in a rendered locale.
export function breadcrumbEligibilityChanged(
  page: SitePageInput,
  settings: SiteSettings,
  registry: BlockRegistry,
  changedLocales: readonly SiteLocale[],
  before: BreadcrumbScopes,
  after: BreadcrumbScopes,
) {
  const doc = page.document as PageDocument
  for (const locale of changedLocales) {
    if (!after.get(locale)?.pageIds.has(page.id)) continue
    const data = doc.locales[locale] ?? doc.locales[settings.defaultLocale]
    if (!data) continue
    let changed = false
    walkBlocks(
      data,
      (type) => registry.get(type)?.slots ?? [],
      ({ block }) => {
        if (block.type !== 'Breadcrumb') return
        const items = block.props.items as Crumb[]
        if (canAnnotateBreadcrumb(before.get(locale), items) !== canAnnotateBreadcrumb(after.get(locale), items)) changed = true
      },
    )
    if (changed) return true
  }
  return false
}
