// B4-11 recommends what to check. The matrix is never a claim that a product is certified.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '../src/app/api/products/[productId]/certification-hints/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const a = randomUUID(),
  b = randomUUID(),
  former = randomUUID(),
  noRead = randomUUID(),
  viewer = randomUUID()
const pinned = randomUUID(),
  next = randomUUID(),
  draft = randomUUID(),
  otherPack = randomUUID()
const product = randomUUID(),
  foreign = randomUUID(),
  uncategorized = randomUUID(),
  unrelated = randomUUID(),
  draftProduct = randomUUID(),
  suspendedProduct = randomUUID()
const draftTenant = randomUUID(),
  suspendedTenant = randomUUID()
const names = JSON.stringify({ 'zh-CN': '示例', en: 'Example' })
let t: TestDb
beforeAll(async () => {
  t = await createTestDb()
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const p = randomUUID(),
      q = randomUUID()
    await tx.query("INSERT INTO industry_pack(id,code,names) VALUES($1,'hint_test',$3),($2,'hint_other',$3)", [p, q, names])
    await tx.query("INSERT INTO pack_version(id,pack_id,version) VALUES($1,$5,'1.0'),($2,$5,'2.0'),($3,$5,'3.0'),($4,$6,'1.0')", [
      pinned,
      next,
      draft,
      otherPack,
      p,
      q,
    ])
    const family = randomUUID(),
      group = randomUUID(),
      specific = randomUUID(),
      other = randomUUID()
    for (const [id, code, parent] of [
      [family, 'lighting', null],
      [group, 'industrial', family],
      [specific, 'pendant', group],
      [other, 'kitchen', null],
    ] as const) {
      await tx.query('INSERT INTO pack_category(id,pack_version_id,code,parent_id,names) VALUES($1,$2,$3,$4,$5)', [id, pinned, code, parent, names])
    }
    const notes = JSON.stringify({ en: 'Private editorial note; not evidence of certification' })
    for (const [version, market, category, code] of [
      [pinned, 'EU', specific, 'SPECIFIC'],
      [pinned, 'EU', group, 'GROUP'],
      [pinned, 'EU', family, 'FAMILY'],
      [pinned, 'EU', null, 'GLOBAL'],
      [pinned, 'EU', specific, 'GLOBAL'],
      [pinned, 'EU', other, 'SIBLING'],
      [pinned, 'US', specific, 'US_ONLY'],
      [next, 'EU', null, 'NEXT_RELEASE'],
      [draft, 'EU', null, 'UNPUBLISHED'],
      [otherPack, 'EU', null, 'DIFFERENT_PACK'],
    ] as const) {
      await tx.query('INSERT INTO cert_matrix(pack_version_id,market,pack_category_id,cert_code,notes) VALUES($1,$2,$3,$4,$5)', [
        version,
        market,
        category,
        code,
        notes,
      ])
    }
    for (const v of [pinned, next, otherPack]) {
      await tx.query("UPDATE pack_version SET status='PUBLISHED',published_at=now(),changelog=$1 WHERE id=$2", [names, v])
    }
    for (const [tenantId, slug, version] of [
      [a, 'hint-a', '1.0'],
      [b, 'hint-b', '2.0'],
      [draftTenant, 'hint-d', '3.0'],
      [suspendedTenant, 'hint-s', '1.0'],
    ] as const) {
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES($1,$2,'Merchant','商户','VN','hint_test',$3)",
        [tenantId, slug, version],
      )
    }
    // Existing tenants can use the release they pinned even after it retires.
    await tx.query("UPDATE pack_version SET status='RETIRED' WHERE id=$1", [pinned])
    await tx.query("UPDATE tenant SET status='SUSPENDED' WHERE id=$1", [suspendedTenant])
    for (const userId of [viewer, noRead, former]) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Reader')", [userId, userId + '@example.test'])
    }
    for (const tenantId of [a, b, draftTenant, suspendedTenant]) {
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,'VIEWER')", [tenantId, viewer])
    }
    await tx.query(
      "INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES($1,$2,'FINANCE','ACTIVE',NULL),($1,$3,'VIEWER','SUSPENDED',now())",
      [a, noRead, former],
    )
    const root = randomUUID(),
      middle = randomUUID(),
      leaf = randomUUID(),
      elsewhere = randomUUID()
    // Two mapped merchant ancestors deliberately disagree: only the nearest mapped category applies.
    for (const [id, slug, parent, code] of [
      [root, 'root', null, 'kitchen'],
      [middle, 'middle', root, 'pendant'],
      [leaf, 'leaf', middle, null],
      [elsewhere, 'other', null, 'kitchen'],
    ] as const) {
      await tx.query("INSERT INTO product_category(id,tenant_id,slug,name_zh,parent_id,pack_category_code) VALUES($1,$2,$3,'示例',$4,$5)", [
        id,
        a,
        slug,
        parent,
        code,
      ])
    }
    for (const [id, tenantId, categoryId] of [
      [product, a, leaf],
      [uncategorized, a, null],
      [unrelated, a, elsewhere],
      [foreign, b, null],
      [draftProduct, draftTenant, null],
      [suspendedProduct, suspendedTenant, null],
    ] as const) {
      await tx.query("INSERT INTO product(id,tenant_id,category_id,slug,name_zh) VALUES($1,$2,$3,$4,'示例')", [id, tenantId, categoryId, 'hint-' + id])
    }
  })
}, 120_000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  currentSession.mockReset().mockResolvedValue({ tenantId: a, userId: viewer })
  getDb.mockReset().mockResolvedValue(t.db)
})
const read = (productId: string = product, query = '?market=EU') =>
  GET(new Request('https://merchant.example.test/api/products/' + productId + '/certification-hints' + query), { params: Promise.resolve({ productId }) })
const advisory = (market: string, certCodes: string[]) => ({ market, kind: 'advisory', certCodes })

describe('B4-11 GET product certification hints', () => {
  it('lists only advisory codes for the session tenant’s pinned release, selected market and nearest mapped category, including its ancestors and pack-wide rules', async () => {
    const asTenant = vi.fn(t.db.asTenant.bind(t.db))
    getDb.mockResolvedValue({ asTenant })
    const r = await read()
    expect(r.status).toBe(200)
    expect(r.headers.get('cache-control')).toBe('private, no-store')
    expect(await r.json()).toEqual(advisory('EU', ['FAMILY', 'GLOBAL', 'GROUP', 'SPECIFIC']))
    expect(asTenant.mock.calls[0]?.[0]).toMatchObject({ tenantId: a, userId: viewer, actor: 'MEMBER', readOnly: true })
    expect(await (await read(product, '?market=US')).json()).toEqual(advisory('US', ['US_ONLY']))
    expect(await (await read(unrelated)).json()).toEqual(advisory('EU', ['GLOBAL', 'SIBLING']))
    expect(await (await read(uncategorized)).json()).toEqual(advisory('EU', ['GLOBAL']))
    expect(await (await read(product, '?market=JP')).json()).toEqual(advisory('JP', []))
  })

  it('follows the session pin, not the latest version; never publishes draft rules or invents replacements', async () => {
    currentSession.mockResolvedValue({ tenantId: b, userId: viewer })
    expect(await (await read(foreign)).json()).toEqual(advisory('EU', ['NEXT_RELEASE']))
    currentSession.mockResolvedValue({ tenantId: draftTenant, userId: viewer })
    const r = await read(draftProduct)
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual(advisory('EU', []))
  })

  it('treats a foreign product exactly like a missing one even when the same person belongs to both tenants', async () => {
    for (const productId of [foreign, randomUUID()]) {
      const r = await read(productId)
      expect(r.status).toBe(404)
      expect(await r.json()).toEqual({ code: 'not_found' })
      expect(r.headers.get('cache-control')).toBe('private, no-store')
    }
  })

  it('requires a valid session, active membership, product read permission and an active or onboarding tenant', async () => {
    currentSession.mockResolvedValue(null)
    expect((await read()).status).toBe(401)
    expect(getDb).not.toHaveBeenCalled()
    for (const [tenantId, userId, productId] of [
      [a, noRead, product],
      [a, former, product],
      [b, noRead, foreign],
      [suspendedTenant, viewer, suspendedProduct],
    ] as const) {
      currentSession.mockResolvedValue({ tenantId, userId })
      const r = await read(productId)
      expect(r.status).toBe(403)
      expect(await r.json()).toEqual({ code: 'forbidden' })
    }
  })

  it('rejects malformed product IDs, missing/repeated markets and caller-selected tenant or pack before DB access', async () => {
    for (const query of ['', '?market=', '?market=EU&market=US', '?market=eu', '?market=EUR', '?market=EU&tenantId=' + b, '?market=EU&version=2.0']) {
      const r = await read(product, query)
      expect(r.status).toBe(400)
      expect(await r.json()).toEqual({ code: 'invalid_input' })
    }
    expect((await read('not-a-uuid')).status).toBe(400)
    expect(getDb).not.toHaveBeenCalled()
  })

  it('returns a private generic error if the database cannot be read', async () => {
    getDb.mockRejectedValue(new Error('internal connection details'))
    const r = await read()
    expect(r.status).toBe(503)
    expect(r.headers.get('cache-control')).toBe('private, no-store')
    expect(await r.json()).toEqual({ code: 'external_unavailable' })
  })
})
