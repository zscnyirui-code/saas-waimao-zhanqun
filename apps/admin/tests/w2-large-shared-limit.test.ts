// Lane "large pages", L1: the editor has no number of its own. It takes the limit of @platform/sitespec, so the two can never
// disagree again: here that limit is changed to 7, and everything the editor checks follows it.
import { type PageData, validatePageData } from '@platform/sitespec'
import { expect, it, vi } from 'vitest'

vi.mock('@platform/sitespec', async (original) => ({ ...(await original<typeof import('@platform/sitespec')>()), MAX_BLOCKS_PER_PAGE: 7 }))

import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { MAX_TOTAL_BLOCKS, validateCanvasTransition } from '@/editor/dnd-guards'
import { fromPuckData } from '@/editor/puck-data'

const page = (parts: number) =>
  ({
    root: { props: { title: 'Page' } },
    content: [
      {
        type: 'Grid',
        props: {
          id: 'grid',
          _v: 1,
          columns: 3,
          gap: 'md',
          items: Array.from({ length: parts - 1 }, (_, n) => ({ type: 'Spacer', props: { id: `s${n}`, _v: 1, size: 'sm', divider: false } })),
        },
      },
    ],
  }) as unknown as PageData

it('the editor counts against the limit of the page format', () => {
  expect(validatePageData(page(8), FULL_BLOCK_REGISTRY).issues).toEqual([])
  expect(MAX_TOTAL_BLOCKS).toBe(7)
  expect(validateCanvasTransition(page(6), page(7), FULL_BLOCK_REGISTRY)).toMatchObject({ ok: true, metrics: { totalBlocks: 7 } })
  expect(validateCanvasTransition(page(7), page(8), FULL_BLOCK_REGISTRY)).toMatchObject({ ok: false, reason: 'max_blocks' })
})

it('so does what the server takes from the editor', () => {
  expect(fromPuckData(page(7), FULL_BLOCK_REGISTRY)).toMatchObject({ ok: true })
  expect(fromPuckData(page(8), FULL_BLOCK_REGISTRY)).toMatchObject({ ok: false, issues: [expect.stringContaining('7')] })
})
