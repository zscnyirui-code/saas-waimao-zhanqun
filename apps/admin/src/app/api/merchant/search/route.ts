import { getLocale } from 'next-intl/server'
import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { type SearchKind, searchMerchantRecords } from '@/server/merchant-search'

export const dynamic = 'force-dynamic'

const GROUPS = { inquiry: 'inquiries_customers', contact: 'inquiries_customers', product: 'products_models', quote: 'quotes_payments' } as const

/** The page never shows raw record ids, so links carry a compact reference that `/open` resolves. */
function hrefFor(kind: SearchKind, id: string): string {
  const ref = id.replaceAll('-', '')
  return kind === 'product' ? `/products#product-${ref}` : `/search/command-palette/open/${kind}/${ref}`
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const query = new URL(request.url).searchParams.get('q')?.trim() ?? ''
    if (!query || query.length > 100) return jsonFailure('invalid_input')
    const [hits, locale] = await Promise.all([getDb().then((db) => searchMerchantRecords(db, session, query)), getLocale()])
    return jsonOk({
      items: hits.map((hit) => ({
        id: `${hit.kind}-${hit.id}`,
        group: GROUPS[hit.kind],
        title: hit.title ?? (locale === 'en' ? 'Draft quote' : '报价草稿'),
        subtitle: hit.subtitle,
        href: hrefFor(hit.kind, hit.id),
        requiresWrite: false,
      })),
    })
  } catch (error) {
    return mapRouteError(error)
  }
}
