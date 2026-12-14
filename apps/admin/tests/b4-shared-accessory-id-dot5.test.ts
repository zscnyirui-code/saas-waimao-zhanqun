// B4-02/10: an accessory link follows the product ID, not a commercial code that can later be reassigned.
// Only synthetic merchant drafts. Stock product repository and relation/detail routes; no storefront.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { createExtendedPgRepositories } from '@platform/db-repositories/extended-sql-repos'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { PUT } from '../src/app/api/merchant/products/[productId]/relations/[relatedProductId]/[kind]/route'
import { GET as list } from '../src/app/api/merchant/products/[productId]/relations/route'
import { GET as detail } from '../src/app/api/merchant/products/[productId]/route'

const { getDb, currentSession } = vi.hoisted(() => ({ getDb: vi.fn(), currentSession: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/session', () => ({ currentSession }))

const origin = 'https://merchant.example.test'
const base = origin + '/api/merchant/products/'
type Edge = { id: string; relatedProductId: string; kind: 'ACCESSORY'; createdAt: string; sortOrder: number }
type Draft = { id: string; slug: string; modelNo: string; sku: string; nameZh: string; status: 'DRAFT'; categoryId: null }

async function read(pending: Promise<Response>) {
  const result = await pending
  expect(result.status).toBe(200)
  expect(result.headers.get('cache-control')).toBe('private, no-store')
  return result.json()
}
async function attach(productId: string, relatedProductId: string): Promise<Edge> {
  const kind = 'ACCESSORY'
  const params = Promise.resolve({ productId, relatedProductId, kind })
  const request = new Request(base + productId + '/relations/' + relatedProductId + '/' + kind, { method: 'PUT', headers: { origin } })
  const { item } = await read(PUT(request, { params }))
  expect(item).toMatchObject({ id: expect.any(String), relatedProductId, kind, sortOrder: 0, createdAt: expect.any(String) })
  return item
}
const getDetail = (productId: string) => read(detail(new Request(base + productId), { params: Promise.resolve({ productId }) }))
async function verify(productId: string, expected: [Edge, Draft][]) {
  const page = await read(list(new Request(base + productId + '/relations'), { params: Promise.resolve({ productId }) }))
  expect(page.nextCursor).toBeNull()
  expect(page.items).toHaveLength(expected.length)
  // Follow the actual returned target IDs. Neither insertion order nor a SKU lookup determines the result.
  for (const [receipt, product] of expected) {
    const edge = page.items.find((entry: Edge) => entry.id === receipt.id)
    expect(edge).toStrictEqual(receipt)
    expect(await getDetail(edge.relatedProductId)).toStrictEqual(product)
  }
}

it('两款灯共用的支架更正型号和 SKU 后，旧号用于新件也不会改变原关联；只有主动选配的一款增加新件', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const tenantId = randomUUID(),
      owner = { tenantId, userId: randomUUID() }
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,'shared-accessory','Fixture','示例','VN','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,'accessory@example.test','Owner')", [owner.userId])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,'OWNER')", [tenantId, owner.userId])
    })
    const db = createEntryDb(fixture.appDriver, 'admin')
    getDb.mockResolvedValue(db)
    currentSession.mockResolvedValue(owner)
    const repo = createExtendedPgRepositories(db)
    async function save(slug: string, modelNo: string, sku: string, nameZh: string): Promise<Draft> {
      const draft = { slug, modelNo, sku, nameZh, categoryId: null, status: 'DRAFT' } as const
      const { id } = await repo.upsertProductInDb({ ...owner, ...draft })
      return { id, ...draft }
    }
    const links = () =>
      db.asTenant(
        { ...owner, actor: 'MEMBER', readOnly: true },
        async (tx) =>
          (await tx.query('SELECT id,product_id,related_product_id,xmin::text AS version FROM product_relation WHERE tenant_id=$1 ORDER BY id', [tenantId]))
            .rows,
      )
    const a = await save('small-lamp', 'L-20', 'L20', '小号灯')
    const b = await save('large-lamp', 'L-40', 'L40', '大号灯')
    const original = await save('wall-bracket', 'B-007', '0007', '墙装支架')
    const first = await attach(a.id, original.id)
    const second = await attach(b.id, original.id)
    expect(first.id).not.toBe(second.id)
    await verify(a.id, [[first, original]])
    await verify(b.id, [[second, original]])
    const baseline = await links()
    expect(baseline).toHaveLength(2)

    // First correct the existing draft at its own slug. Only then can a different item reuse its freed code.
    const corrected = await save(original.slug, 'B-017', '0017', original.nameZh)
    expect(corrected.id).toBe(original.id)
    expect(await getDetail(original.id)).toStrictEqual(corrected)
    const extra = await save('pole-bracket', original.modelNo, original.sku, '杆装支架')
    expect(extra.id).not.toBe(original.id)
    expect(await getDetail(extra.id)).toStrictEqual(extra)
    expect(await attach(a.id, original.id)).toStrictEqual(first)
    await verify(a.id, [[first, corrected]])
    await verify(b.id, [[second, corrected]])
    expect(await links()).toStrictEqual(baseline)

    const added = await attach(a.id, extra.id)
    const after = await links()
    expect(after).toHaveLength(3)
    expect(after).toEqual(expect.arrayContaining(baseline))
    expect(await attach(a.id, extra.id)).toStrictEqual(added)
    await verify(a.id, [
      [first, corrected],
      [added, extra],
    ])
    await verify(b.id, [[second, corrected]])
    expect(await links()).toStrictEqual(after)
  } finally {
    await fixture.close()
  }
}, 120000)
