// Sections that publishing fills with what the shop has: the publish and the editor canvas ask here which ones, so both
// fill the same. The editor runs this in the browser: no node modules here.
import type { PageData } from '@platform/sitespec'

type Block = PageData['content'][number]

/** The page that lists what the shop sells */
export const SHOP_LISTING_ROUTE = '/products'

/**
 * The product list on that page that the live products go into: the first one without products of its own. A hidden one is
 * not on the site, so the next takes its place.
 */
export const shopListingOf = <T extends { readonly type: string; readonly props: object }>(content: readonly T[]): T | undefined =>
  content.find(({ type, props }) => {
    const { items, hidden } = props as { items?: unknown; hidden?: unknown }
    return type === 'Catalog' && hidden !== true && !(Array.isArray(items) && items.length > 0)
  })

/** A numbers section that still reads "Your number". On the company page the shop's confirmed figures take the place of that. */
export const showsExampleFigures = (type: unknown, props: Readonly<Record<string, unknown>>): boolean =>
  type === 'FactoryStats' && props.examples === true && !(Array.isArray(props.items) && props.items.length > 0)

/** The page with those figures in every numbers section that has none of its own, also inside another section. The same list when there is none. */
export function withCompanyFigures(content: Block[], items: readonly object[]): Block[] {
  let filled = false
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit)
    if (!value || typeof value !== 'object') return value
    const node = Object.fromEntries(Object.entries(value).map(([key, child]) => [key, visit(child)]))
    const props = node.props as Record<string, unknown> | undefined
    if (!props || items.length === 0 || !showsExampleFigures(node.type, props)) return node
    filled = true
    return { ...node, props: { ...props, items } }
  }
  const next = content.map((block) => visit(block) as Block)
  return filled ? next : content
}
