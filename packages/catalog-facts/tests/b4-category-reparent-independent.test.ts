import { describe, expect, it } from 'vitest'
import { createBrandAndCatalogStudio, createCatalogFactsService } from '../src/index.ts'

const a = 'tenant-alpha'
const b = 'tenant-beta'
function harness() {
  const audit = { async record() {} }
  const studio = createBrandAndCatalogStudio({ audit, catalogFacts: createCatalogFactsService({ audit }) })
  const add = (code: string, parentId: string | null = null, tenantId = a) =>
    studio.upsertCategoryNode({ tenantId, code, names: { en: code }, parentId })
  return { studio, add }
}

describe.each(['id', 'code'] as const)('B4-01 reparent by %s', key => {
  const setParent = (studio: ReturnType<typeof harness>['studio'], node: { id: string; code: string }, parentId: string | null) =>
    studio.upsertCategoryNode({ tenantId: a, ...(key === 'id' ? { categoryId: node.id } : {}), code: node.code, names: { en: 'Changed' }, parentId, sortOrder: 77 })

  it('moves a branch down and back to root, updates all child depths, and preserves other branches and tenants', () => {
    const { studio, add } = harness()
    const pivot = add('pivot'), left = add('left', pivot.id), right = add('right', pivot.id)
    const dest = add('destination'), untouched = add('unrelated')
    const foreign = add('pivot', null, b)
    add('left', foreign.id, b)
    const beforeB = studio.listCategoryTree(b)
    const nodes = () => new Map(studio.listCategoryTree(a).map(n => [n.id, n]))
    expect(setParent(studio, pivot, dest.id)).toMatchObject({ id: pivot.id, parentId: dest.id, depth: 2 })
    expect(nodes().get(left.id)).toEqual({ ...left, depth: 3 })
    expect(nodes().get(right.id)).toEqual({ ...right, depth: 3 })
    expect(nodes().get(untouched.id)).toEqual(untouched)
    expect(setParent(studio, pivot, null)).toMatchObject({ id: pivot.id, parentId: null, depth: 1 })
    expect(nodes().get(left.id)).toEqual(left)
    expect(nodes().get(right.id)).toEqual(right)
    expect(nodes().size).toBe(5)
    expect(studio.listCategoryTree(b)).toEqual(beforeB)
  })

  it.each(['self', 'child', 'fourth', 'foreign'] as const)('rejects %s parenting atomically, leaving the visible trees unchanged', kind => {
    const { studio, add } = harness()
    const root = add('root'), sub = add('sub', root.id), target = add('target')
    const foreign = add('root', null, b)
    if (kind === 'fourth') add('grandchild', sub.id)
    const invalid = { self: root.id, child: sub.id, fourth: target.id, foreign: foreign.id }[kind]
    const beforeA = studio.listCategoryTree(a), beforeB = studio.listCategoryTree(b)
    expect(() => setParent(studio, root, invalid)).toThrow()
    expect(studio.listCategoryTree(a)).toEqual(beforeA)
    expect(studio.listCategoryTree(b)).toEqual(beforeB)
  })
})
