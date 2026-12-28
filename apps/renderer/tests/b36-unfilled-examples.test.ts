// What the merchant wrote is published as written; only what is still the example is left out.
import type { PageData } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { FULL_BLOCK_REGISTRY } from '../src/extended-blocks.ts'
import { withoutUnfilledExamples } from '../src/unfilled-examples.ts'

const block = (type: string, own: object = {}) => ({
  type,
  props: { ...structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults as Record<string, unknown>), ...own, id: type, _v: 1 } as Record<string, unknown>,
})
const publish = (...content: unknown[]) =>
  withoutUnfilledExamples({ root: { props: { title: 'Lamps' } }, content } as PageData, 'en').content.map(
    (b) => [b.type, b.props as Record<string, unknown>] as const,
  )

describe('b36 example texts', () => {
  it('leaves every block the merchant changed', () => {
    const own = [
      block('Announcement', { text: 'We ship from Port Klang' }),
      block('StaticMap', { address: '1 Harbour Road' }),
      block('GlobalTrade', { regions: ['ASEAN'] }),
      block('Purchase', { sku: 'DL-12' }),
    ]
    expect(publish(...own).map(([type]) => type)).toEqual(['Announcement', 'StaticMap', 'GlobalTrade', 'Purchase'])
  })

  it('keeps the own entries of a list and drops the example ones, also inside a container', () => {
    const features = block('FeatureStrip')
    const [first] = features.props.items as object[]
    const mixed = { ...features, props: { ...features.props, items: [first, { icon: 'truck', title: 'Ships by sea' }] } }
    const [section] = publish({ type: 'Section', props: { id: 's', _v: 1, children: [mixed, block('CaseStudies')] } })
    const children = section?.[1].children as { type: string; props: { items: unknown[] } }[]
    expect(children.map((child) => [child.type, child.props.items])).toEqual([['FeatureStrip', [{ icon: 'truck', title: 'Ships by sea' }]]])
  })

  it('puts the page name where only a placeholder or the old switch claim stood', () => {
    const shown = publish(block('Hero'), block('Hero', { headline: 'Lamps · Direct Export Manufacturing' }), block('PageHeader'))
    expect(shown.map(([, props]) => props.headline ?? props.title)).toEqual(['Lamps', 'Lamps', 'Lamps'])
  })
})
