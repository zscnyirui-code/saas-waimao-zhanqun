// The published articles of the content hub, as buyers reach them on the site: a list at /resources with a menu entry
// (only when there is an article), each article described by its own summary, and its figures under their proper names.
import type { SiteLocale } from '@platform/core'
import type { PageData } from '@platform/sitespec'
import { coreRegistry, SITESPEC_SCHEMA_VERSION } from '@platform/sitespec'
import type { AssembledMerchantSitePayload } from './merchant-site-compile.ts'
import { knownSpecName } from './spec-names.ts'

export interface PublishedArticle {
  readonly pageId: string
  readonly summary: string
}

type Site = AssembledMerchantSitePayload['siteSpec']
type Document = { schemaVersion?: number; locales?: Partial<Record<SiteLocale, PageData>> }

const LIST_PAGE_ID = '00000000-0000-4000-8000-0000000a57c1'
const HEADINGS: Partial<Record<SiteLocale, string>> = { 'zh-CN': '文章', 'zh-TW': '文章', ar: 'المقالات' }
const heading = (locale: SiteLocale) => HEADINGS[locale] ?? 'Articles'
const oneLine = (text: string) => {
  const plain = text.replace(/[<>\p{Cc}\s]+/gu, ' ').trim()
  return plain.length > 300 ? `${plain.slice(0, 299)}…` : plain
}

type Fact = { readonly attributeKey?: string | null | undefined }
type Row = { label: string; value?: { $fact?: string } }
/** Specification names the merchant made, by attribute key and language. */
export type OwnSpecNames = ReadonlyMap<string, Partial<Record<SiteLocale, string>>>

/** The summary as this language's version of the article page words it: its first paragraphs, else the original. */
function summaryIn(data: PageData | undefined, summary: string): string {
  const lines = summary.split(/\r?\n/).filter((line) => line.trim()).length
  const body = data?.content.find((block) => (block.props as { id?: string }).id === 'article-content')
  const blocks = (body?.props as { content?: { blocks?: { children?: unknown[]; items?: unknown[][] }[] } } | undefined)?.content?.blocks ?? []
  const text = blocks
    .slice(0, lines)
    .flatMap((b) => [...(b.children ?? []), ...(b.items ?? []).flat()].map((node) => (node as { text?: string }).text ?? ''))
    .join(' ')
  return oneLine(text || summary)
}

function dressed(data: PageData, locale: SiteLocale, summary: string, facts: ReadonlyMap<string, Fact>, own: OwnSpecNames): PageData {
  const content = data.content.map((block) => {
    const source = (block.props as { id?: string; source?: { kind: string; rows: Row[] } }).source
    if (block.type !== 'SpecTable' || source?.kind !== 'rows') return block
    const rows = source.rows.map((row) => {
      const key = facts.get(row.value?.$fact ?? '')?.attributeKey
      const names = key ? own.get(key) : undefined
      return { ...row, label: names?.[locale] || names?.en || names?.['zh-CN'] || (key && knownSpecName(key, locale)) || row.label }
    })
    return { ...block, props: { ...block.props, source: { ...source, rows } } } as typeof block
  })
  const description = data.root.props.description || summaryIn(data, summary) || undefined
  return { root: { props: { ...data.root.props, ...(description ? { description } : {}) } }, content }
}

export function withPublishedArticles(
  site: Site,
  articles: readonly PublishedArticle[],
  facts: ReadonlyMap<string, Fact>,
  ownNames: OwnSpecNames = new Map(),
): Site {
  const { defaultLocale, locales } = site.settings
  const summaries = new Map(articles.map((a) => [a.pageId, a.summary]))
  const listed: { pageId: string; summary: string; document: Document }[] = []
  let pages = site.pages.map((page) => {
    const summary = summaries.get(page.id)
    const document = page.document as Document
    if (summary === undefined || !document.locales) return page
    listed.push({ pageId: page.id, summary, document })
    const next = Object.entries(document.locales).map(([loc, data]) => [loc, data && dressed(data, loc as SiteLocale, summary, facts, ownNames)])
    return { ...page, document: { ...document, locales: Object.fromEntries(next) } }
  })
  const linked = listed.filter((a) => {
    const data = a.document.locales?.[defaultLocale]
    return data && data.root.props.noindex !== true
  })
  if (linked.length === 0) return { ...site, pages }

  const listBlock = (locale: SiteLocale) => ({
    type: 'RichText' as const,
    props: {
      id: 'article-list',
      _v: 1,
      width: 'normal' as const,
      content: {
        blocks: linked.flatMap((a) => {
          const data = a.document.locales?.[locale] ?? a.document.locales?.[defaultLocale]
          const title = {
            type: 'h' as const,
            level: 2 as const,
            children: [{ text: data?.root.props.title ?? '', link: { kind: 'page' as const, pageId: a.pageId } }],
          }
          const summary = summaryIn(data, a.summary)
          return summary ? [title, { type: 'p' as const, children: [{ text: summary }] }] : [title]
        }),
      },
    },
  })
  const existing = pages.find((p) => p.route === '/resources')
  const listId = existing?.id ?? LIST_PAGE_ID
  if (existing) {
    const document = existing.document as Document
    const next = Object.entries(document.locales ?? {}).map(([loc, data]) => [
      loc,
      data && { ...data, content: [...data.content, listBlock(loc as SiteLocale)] },
    ])
    pages = pages.map((p) => (p === existing ? { ...p, document: { ...document, locales: Object.fromEntries(next) } } : p))
  } else {
    const data = (locale: SiteLocale) => ({
      root: { props: { title: heading(locale) } },
      content: [
        {
          type: 'Hero' as const,
          props: { ...structuredClone(coreRegistry.get('Hero')?.defaults ?? {}), id: 'article-list-hero', _v: 1, headline: heading(locale) },
        },
        listBlock(locale),
      ],
    })
    pages = [
      ...pages,
      {
        id: LIST_PAGE_ID,
        route: '/resources',
        type: 'CUSTOM',
        document: { schemaVersion: SITESPEC_SCHEMA_VERSION, locales: Object.fromEntries(locales.map((l) => [l, data(l)])) },
      } as unknown as Site['pages'][number],
    ]
  }
  const { nav } = site.settings.header
  if (nav.length >= 8 || nav.some((item) => item.link?.kind === 'page' && item.link.pageId === listId)) return { ...site, pages }
  const label = Object.fromEntries(locales.map((l) => [l, heading(l)]))
  return { pages, settings: { ...site.settings, header: { ...site.settings.header, nav: [...nav, { label, link: { kind: 'page', pageId: listId } }] } } }
}
