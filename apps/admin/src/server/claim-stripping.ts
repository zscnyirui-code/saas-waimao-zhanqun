// B2-09: what publishing drops when the site cites a certification fact that may not be said in the merchant's own name
// (not checked, refused, expired, or held by someone else): the citing entry or paragraph, and the block left empty.

import { scanFactRefs } from '@platform/core'

type Node = Record<string, unknown>
const isNode = (value: unknown): value is Node => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** `onWall` are the facts behind a checked record: a certificate block may still list those, with the record's wording. */
export function withoutClaimCitations<T>(tree: T, claimIds: ReadonlySet<string>, onWall: ReadonlySet<string>): T {
  if (claimIds.size === 0) return tree
  const cites = (value: unknown, allowed?: ReadonlySet<string>) => scanFactRefs(value).refs.some((ref) => claimIds.has(ref.factId) && !allowed?.has(ref.factId))
  const kept = (entries: unknown) => (Array.isArray(entries) ? entries.filter((entry) => !cites(entry)) : [])

  const richText = (blocks: unknown[]) =>
    blocks.flatMap((block) => {
      if (!isNode(block)) return [block]
      if (Array.isArray(block.items)) {
        const items = kept(block.items)
        return items.length ? [{ ...block, items }] : []
      }
      return cites(block) ? [] : [block]
    })

  /** undefined: the block has nothing left to show */
  const block = (type: string, props: Node): Node | undefined => {
    if (type === 'CertificateWall') {
      const source = props.source as Node | undefined
      if (source?.kind !== 'selected' || !Array.isArray(source.certificates)) return props
      const certificates = source.certificates.filter((entry) => !cites(entry, onWall))
      return certificates.length ? { ...props, source: { ...source, certificates } } : undefined
    }
    if (!cites(props)) return props
    if (type === 'RichText' && isNode(props.content) && Array.isArray(props.content.blocks)) {
      const blocks = richText(props.content.blocks)
      return blocks.length ? { ...props, content: { ...props.content, blocks } } : undefined
    }
    if (type === 'SpecTable' && isNode(props.source)) {
      const rows = kept(props.source.rows)
      return rows.length ? { ...props, source: { ...props.source, rows } } : undefined
    }
    if (type === 'Faq' || type === 'FactoryStats') {
      const items = kept(props.items)
      return items.length ? { ...props, items } : undefined
    }
    if (type === 'FeatureStrip' && Array.isArray(props.items)) {
      const items = kept(props.items)
      // the block needs two entries: below that the citing text goes and the titles stay
      if (items.length >= 2) return { ...props, items }
      return { ...props, items: props.items.map((item) => (cites(item) ? { ...(item as Node), text: undefined } : item)) }
    }
    return props
  }

  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit).filter((entry) => entry !== undefined)
    if (!isNode(value)) return value
    let node = value
    if (typeof node.type === 'string' && isNode(node.props)) {
      const props = block(node.type, node.props)
      if (!props) return undefined
      node = { ...node, props }
    }
    // a single field bound to such a fact (contact details and the like) is left out
    return Object.fromEntries(
      Object.entries(node).flatMap(([key, child]) => {
        if (isNode(child) && typeof child.$fact === 'string') return claimIds.has(child.$fact.toLowerCase()) && !onWall.has(child.$fact) ? [] : [[key, child]]
        const next = visit(child)
        return next === undefined ? [] : [[key, next]]
      }),
    )
  }
  return visit(tree) as T
}
