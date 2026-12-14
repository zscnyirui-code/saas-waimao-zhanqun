// G1-01/05 + B4-02/10：同名替代款不继承旧款的商品浏览。显式按榜单编号读详情，不假设界面已联动。
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { createExtendedPgRepositories } from '@platform/db-repositories'
import { expect, it, vi } from 'vitest'
import { GET as topProducts } from '@/app/api/analytics/top-products/route'
import { PUT as putRelation } from '@/app/api/merchant/products/[productId]/relations/[relatedProductId]/[kind]/route'
import { GET as getRelations } from '@/app/api/merchant/products/[productId]/relations/route'
import { GET as getDetail } from '@/app/api/merchant/products/[productId]/route'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const origin = 'https://merchant.example.test'
const productUrl = (id: string) => origin + '/api/merchant/products/' + id
type Rank = { productId: string; views: string }
type Link = { id: string; relatedProductId: string; kind: string; sortOrder: number; createdAt: string }

async function ok(response: Response) {
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  return response.json()
}
async function ranking(expected: Rank[]) {
  const result = (await ok(await topProducts(new Request(origin + '/api/analytics/top-products')))) as { products: Rank[] }
  expect(result).toEqual({ products: expected })
  const winner = result.products[0]
  if (!winner) throw new Error('Expected a ranked product')
  return winner.productId
}
const detail = async (productId: string) => ok(await getDetail(new Request(productUrl(productId)), { params: Promise.resolve({ productId }) }))
const links = async (productId: string): Promise<{ items: Link[]; nextCursor: string | null }> =>
  ok(await getRelations(new Request(productUrl(productId) + '/relations'), { params: Promise.resolve({ productId }) }))
async function link(productId: string, relatedProductId: string) {
  const kind = 'ALTERNATIVE'
  const request = new Request(productUrl(productId) + '/relations/' + relatedProductId + '/' + kind, { method: 'PUT', headers: { origin } })
  const body = (await ok(await putRelation(request, { params: Promise.resolve({ productId, relatedProductId, kind }) }))) as { item: Link }
  expect(body.item).toEqual({ id: expect.any(String), relatedProductId, kind, sortOrder: 0, createdAt: expect.any(String) })
  return body.item
}

it('keeps the retired leader’s own views when its same-name alternative earns a separate place in the top ten', async () => {
  const t = await createTestDb({ engine: 'bridge', files: loadMigrations(), cache: false })
  const outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No external traffic in this fixture'))
  try {
    const member = { tenantId: randomUUID(), userId: randomUUID() }
    const { tenantId, userId } = member
    const admin = createEntryDb(t.appDriver, 'admin')
    const edge = createEntryDb(t.appDriver, 'edge')
    const catalog = createExtendedPgRepositories(admin)
    getDb.mockResolvedValue(admin)
    currentSession.mockResolvedValue(member)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-16T08:00:00Z'))
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query('SELECT analytics_event_ensure_partitions(0)')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,'rank-lamps','Fixture','示例','MY','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'owner@example.test','Owner')", [userId])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId, userId])
    })
    const save = (modelNo: string, nameZh: string, status: 'ACTIVE' | 'DISCONTINUED' = 'ACTIVE') =>
      catalog.upsertProductInDb({ ...member, nameZh, sku: 'SKU-' + modelNo, slug: modelNo.toLowerCase(), modelNo, status })
    // 合成的已观察事件经 edge 写入，不由编辑产品或保存关系制造浏览。
    const observe = (productId: string, count: number, event: 'PRODUCT_VIEW' | 'PAGE_VIEW' = 'PRODUCT_VIEW') =>
      edge.asPublic({ tenantId }, (tx) =>
        tx.query(
          `INSERT INTO analytics_event(tenant_id,event_type,product_id,visitor_hash,page_path)
        SELECT $1::uuid,$2::text,$3::uuid,repeat('a',64),'/catalog' FROM generate_series(1,$4::int)`,
          [tenantId, event, productId, count],
        ),
      )
    const events = () =>
      admin.asTenant(
        { ...member, actor: 'MEMBER', readOnly: true },
        async (tx) => (await tx.query('SELECT id,product_id,event_type FROM analytics_event WHERE tenant_id=$1 ORDER BY id', [tenantId])).rows,
      )

    const label = '台灯'
    const old = await save('LT-007', label)
    const next = await save('LT-008', label)
    expect(next.id).not.toBe(old.id)
    const peers: string[] = []
    for (let i = 1; i <= 9; i++) peers.push((await save('LED-' + i, '面板灯 ' + i)).id)
    expect(new Set([old.id, next.id, ...peers]).size).toBe(11)
    await observe(old.id, 3)
    for (const id of peers) await observe(id, 2)
    await observe(next.id, 1)
    await observe(next.id, 5, 'PAGE_VIEW')
    const baseline = await events()
    expect(baseline).toHaveLength(27)

    // 沿用 G1-STORED-TOP-PRODUCTS-READ 的同分 UUID 升序与十条上限。
    vi.setSystemTime(new Date('2026-11-17T10:00:00Z'))
    const tied = peers.sort().map((productId) => ({ productId, views: '2' }))
    const former = { productId: old.id, views: '3' }
    const initial = [former, ...tied]
    const originalId = await ranking(initial)
    const original = { id: old.id, nameZh: label, modelNo: 'LT-007', sku: 'SKU-LT-007', slug: 'lt-007', categoryId: null, status: 'ACTIVE' }
    const replacement = { id: next.id, nameZh: label, modelNo: 'LT-008', sku: 'SKU-LT-008', slug: 'lt-008', categoryId: null, status: 'ACTIVE' }
    expect(await detail(originalId)).toEqual(original)
    expect((await save('LT-007', label, 'DISCONTINUED')).id).toBe(originalId)
    const retired = { ...original, status: 'DISCONTINUED' }
    expect(await detail(await ranking(initial))).toEqual(retired)
    const relation = await link(originalId, next.id)
    expect(await link(originalId, next.id)).toEqual(relation)
    const related = await links(await ranking(initial))
    expect(related).toEqual({ items: [relation], nextCursor: null })
    const alternative = related.items[0]
    if (!alternative) throw new Error('Expected the persisted alternative')
    expect(await detail(alternative.relatedProductId)).toEqual(replacement)
    expect(await events()).toEqual(baseline)

    await observe(alternative.relatedProductId, 3)
    vi.setSystemTime(new Date('2026-11-18T10:00:00Z'))
    const promoted = [{ productId: next.id, views: '4' }, former, ...tied.slice(0, 8)]
    expect(await detail(await ranking(promoted))).toEqual(replacement)
    expect(await detail(originalId)).toEqual(retired)
    expect(await links(originalId)).toEqual(related)
    const after = await events()
    expect(after).toHaveLength(30)
    expect(after).toEqual(expect.arrayContaining(baseline))
    expect(after.filter((r) => r.product_id === next.id && r.event_type === 'PRODUCT_VIEW')).toHaveLength(4)
    expect(after.filter((r) => r.product_id === old.id)).toHaveLength(3)
    expect(outbound).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
    outbound.mockRestore()
    await t.close()
  }
}, 120_000)
