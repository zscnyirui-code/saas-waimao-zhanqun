// Lane "large pages", L1 and L2: a page holds 500 parts and not one more, however they are arranged. Nested parts count,
// nesting stays at four levels below the page, and what the AI may write stays as small as it was.
import { describe, expect, it } from 'vitest'
import {
  applyGuardedPatch,
  coreRegistry,
  MAX_BLOCK_DEPTH,
  MAX_BLOCKS_PER_PAGE,
  type PageData,
  pageJsonSchema,
  SITESPEC_PATCH_LIMITS,
  slot,
  validatePageData,
} from '../src/index.ts'

interface Part {
  type: string
  props: Record<string, unknown>
}
const small = (id: string): Part => ({ type: 'Spacer', props: { id, _v: 1, size: 'sm', divider: false } })
const row = (count: number, prefix = 'p'): Part[] => Array.from({ length: count }, (_, n) => small(`${prefix}-${n}`))
const section = (id: string, children: Part[]): Part => ({
  type: 'Section',
  props: { id, _v: 1, background: 'default', width: 'container', padding: 'normal', children },
})
const columns = (id: string, first: Part[], second: Part[], third: Part[] = []): Part => ({
  type: 'Columns',
  props: { id, _v: 1, ratio: '1:1', stackOrder: 'first', first, second, third },
})
const page = (content: Part[]): PageData => ({ root: { props: { title: 'Large' } }, content }) as unknown as PageData
const check = (content: Part[]) => validatePageData(page(content), coreRegistry)

/** Sections of 24 parts each, `total` parts with the sections themselves */
function grouped(total: number): Part[] {
  const out: Part[] = []
  for (let made = 0; made < total; made += 25) out.push(section(`s-${made}`, row(Math.min(24, total - made - 1), `s${made}`)))
  return out
}

describe('L1: one limit of 500 parts', () => {
  it('is 500, and a change of a page is counted against the same number', () => {
    expect(MAX_BLOCKS_PER_PAGE).toBe(500)
    expect(SITESPEC_PATCH_LIMITS.maxBlocks).toBe(MAX_BLOCKS_PER_PAGE)
  })

  it('500 parts in sections pass, every nested one counted; the 501st is refused and named', () => {
    const full = check(grouped(500))
    expect(full.issues).toEqual([])
    expect(full).toMatchObject({ ok: true, blockCount: 500 })

    const over = check(grouped(501))
    expect(over).toMatchObject({ ok: false, blockCount: 501 })
    expect(over.issues).toEqual([expect.objectContaining({ level: 'error', code: 'too_many_blocks', message: expect.stringContaining('500') })])
  })
})

describe('L2: the same 500 in every arrangement', () => {
  it('500 sections one under the other pass, 501 are refused with the limit in the message', () => {
    const full = check(row(500))
    expect(full.issues).toEqual([])
    expect(full).toMatchObject({ ok: true, blockCount: 500 })

    const over = check(row(501))
    expect(over.ok).toBe(false)
    expect(over.issues[0]).toMatchObject({ level: 'error', pointer: '/content', message: expect.stringContaining('500') })
  })

  const containers: [string, (children: Part[]) => Part][] = [
    ['a section', (children) => section('box', children)],
    ['the first column', (children) => columns('box', children, [])],
    ['the last column', (children) => columns('box', [], [], children)],
  ]
  it.each(containers)('%s holds all the parts a page has room for: 499 beside itself, not 500', (_name, around) => {
    const full = check([around(row(499))])
    expect(full.issues).toEqual([])
    expect(full).toMatchObject({ ok: true, blockCount: 500 })

    const over = check([around(row(500))])
    expect(over.ok).toBe(false)
    expect(over.issues.map((issue) => issue.code)).toContain('too_many_blocks')
  })

  it('the list of parts inside a container ends at 500 by itself', () => {
    expect(slot().safeParse(row(500)).success).toBe(true)
    expect(slot().safeParse(row(501)).success).toBe(false)
  })

  it('nesting stays as deep as it was: four containers in one another pass, five do not', () => {
    const chain = (levels: number): Part => (levels === 0 ? small('bottom') : section(`level-${levels}`, [chain(levels - 1)]))
    expect(MAX_BLOCK_DEPTH).toBe(4)
    expect(check([chain(4)]).issues).toEqual([])
    expect(check([chain(5)]).issues.map((issue) => issue.code)).toEqual(['too_deep'])
  })
})

describe('a change of a page with 500 parts', () => {
  const run = (content: Part[], ops: unknown[]) => {
    try {
      return { page: applyGuardedPatch(page(content), ops, coreRegistry) }
    } catch (error) {
      return { refused: (error as { details?: unknown }).details }
    }
  }
  it('is taken; one that adds the 501st part is refused with the limit it hit', () => {
    const renamed = run(grouped(500), [{ op: 'replace', path: '/root/props/title', value: 'Renamed' }])
    expect(JSON.stringify(renamed)).toContain('Renamed')
    expect(run(grouped(499), [{ op: 'add', path: '/content/-', value: small('last') }])).not.toHaveProperty('refused')
    expect(run(grouped(500), [{ op: 'add', path: '/content/-', value: small('one-more') }])).toMatchObject({ refused: { limit: 'maxBlocks', opIndex: 0 } })
  })
})

describe('what the AI may write stays as it was', () => {
  it('40 sections, 60 parts in a container, 200 changes at a time', () => {
    const schema = pageJsonSchema(coreRegistry) as {
      properties: { content: { maxItems: number } }
      $defs: { block: { anyOf: { title: string; properties: { props: { properties: Record<string, { maxItems?: number }> } } }[] } }
    }
    expect(schema.properties.content.maxItems).toBe(40)
    const inside = (type: string, slot: string) => schema.$defs.block.anyOf.find((each) => each.title === type)?.properties.props.properties[slot]?.maxItems
    expect([inside('Section', 'children'), inside('Columns', 'first'), inside('Columns', 'third')]).toEqual([60, 60, 60])
    expect(SITESPEC_PATCH_LIMITS).toMatchObject({ maxOps: 200, maxSerializedBytes: 1_000_000 })
  })
})
