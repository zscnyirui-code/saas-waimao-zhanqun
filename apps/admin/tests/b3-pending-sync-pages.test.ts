// Acceptance: the merchant GET reads real current versions and tenant-scoped facts, not fixture usage IDs.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '../src/app/api/company/pending-sync-pages/route'
import { createHomeDraft } from '../src/server/pages'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
let t: TestDb
beforeAll(async () => {
  t = await createTestDb()
}, 120_000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset().mockResolvedValue(t.db)
})
const read = (query = '') => GET(new Request(`https://example.test/api/company/pending-sync-pages${query}`))

async function fixture() {
  const tenantId = randomUUID(),
    userId = randomUUID(),
    siteId = randomUUID()
  const session = { tenantId, userId },
    ctx = { ...session, actor: 'MEMBER' as const }
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES ($1,$2,'Factory Co','Factory','VN','lighting','1.0')",
      [tenantId, `b3-${tenantId.slice(0, 12)}`],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Merchant')", [userId, `owner-${userId}@example.test`])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,'OWNER')", [tenantId, userId])
    await tx.query("INSERT INTO site(id,tenant_id,default_locale,locales) VALUES($1,$2,'en',ARRAY['en','zh-CN'])", [siteId, tenantId])
  })
  const fact = async (key: string, value: number, previous?: string) => {
    const id = randomUUID()
    await t.db.asTenant(ctx, async (tx) => {
      await tx.query("INSERT INTO fact(id,tenant_id,subject_type,attribute_key,value,origin) VALUES($1,$2,'COMPANY',$3,$4::jsonb,'OWNER_INPUT')", [
        id,
        tenantId,
        key,
        JSON.stringify({ t: 'number', n: value }),
      ])
      if (previous) await tx.query("UPDATE fact SET status='SUPERSEDED' WHERE id=$1", [previous])
      await tx.query("UPDATE fact SET status='CONFIRMED',confirmed_by=$2,confirmed_at=now(),supersedes_id=$3 WHERE id=$1", [id, userId, previous ?? null])
    })
    return id
  }
  // Reproduce documents saved before the usage index shipped: immutable version exists but no fact_usage.
  const legacy = async (refs: unknown[], pageId: string = randomUUID()) => {
    const doc = JSON.stringify({ schemaVersion: 1, locales: { en: { root: {}, content: refs } } })
    await t.db.asTenant(ctx, async (tx) => {
      const p = await tx.query<{ draft_version: number }>(
        `INSERT INTO page(id,tenant_id,site_id,route,page_type,draft_data,draft_version)
        VALUES($1,$2,$3,$4,'CUSTOM',$5::jsonb,1) ON CONFLICT(id) DO UPDATE SET draft_data=excluded.draft_data,draft_version=page.draft_version+1 RETURNING draft_version`,
        [pageId, tenantId, siteId, `/p-${pageId}`, doc],
      )
      await tx.query("INSERT INTO page_version(tenant_id,page_id,version,data,author_type,author_id) VALUES($1,$2,$3,$4::jsonb,'USER',$5)", [
        tenantId,
        pageId,
        p.rows[0]?.draft_version,
        doc,
        userId,
      ])
    })
    return pageId
  }
  return { session, ctx, siteId, fact, legacy }
}

describe('B3 GET /api/company/pending-sync-pages', () => {
  it('lists the current draft once across repeated references and successive human confirmations, without exposing facts or documents', async () => {
    const f = await fixture(),
      other = await fixture()
    currentSession.mockResolvedValue(f.session)
    const id = await f.fact('employee_count', 10)
    const data = {
      root: { props: { title: 'Private title' } },
      content: [
        {
          type: 'FactoryStats',
          props: {
            ...coreRegistry.get('FactoryStats')?.defaults,
            id: 'stats',
            title: 'Numbers',
            items: [
              { label: 'A', value: { $fact: id } },
              { label: 'B', value: { $fact: id } },
            ],
          },
        },
      ],
    } as PageData
    const { pageId } = await createHomeDraft(t.db, f.session, f.siteId, 'en', data)
    expect(await (await read()).json()).toEqual({ pages: [], nextCursor: null })
    const middle = await f.fact('employee_count', 20, id)
    const expected = { pages: [{ pageId, siteId: f.siteId, route: '/', draftVersion: 1 }], nextCursor: null }
    expect(await (await read()).json()).toEqual(expected)
    await f.fact('employee_count', 30, middle)
    expect(await (await read()).json()).toEqual(expected)
    currentSession.mockResolvedValue(other.session)
    const res = await read()
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(await res.json()).toEqual({ pages: [], nextCursor: null })
  })
  it('covers pre-index current versions; rejects malformed references, unrelated keys and old versions', async () => {
    const f = await fixture()
    currentSession.mockResolvedValue(f.session)
    const id = await f.fact('founded_year', 1990),
      outside = await f.fact('other_number', 5)
    const pageId = await f.legacy([{ $fact: id.toUpperCase() }])
    await f.legacy([{ $fact: id, extra: 'malformed' }])
    await f.legacy([{ $fact: outside }])
    const next = await f.fact('founded_year', 1991, id)
    await f.fact('other_number', 6, outside)
    expect(await (await read()).json()).toEqual({ pages: [{ pageId, siteId: f.siteId, route: `/p-${pageId}`, draftVersion: 1 }], nextCursor: null })
    await f.legacy([{ $fact: next }], pageId)
    expect(await (await read()).json()).toEqual({ pages: [], nextCursor: null })
  })
  it('lets clients page past a window with zero matches, without dropping the last affected draft', async () => {
    const f = await fixture()
    currentSession.mockResolvedValue(f.session)
    const id = await f.fact('annual_capacity', 200)
    await f.fact('annual_capacity', 300, id)
    const pageId = (i: number) => `50000000-0000-4000-8000-${String(i).padStart(12, '0')}`
    for (let i = 1; i <= 51; i++) await f.legacy(i === 51 ? [{ $fact: id }] : [], pageId(i))
    expect(await (await read()).json()).toEqual({ pages: [], nextCursor: pageId(50) })
    expect(await (await read(`?after=${pageId(50)}`)).json()).toEqual({
      pages: [{ pageId: pageId(51), siteId: f.siteId, route: `/p-${pageId(51)}`, draftVersion: 1 }],
      nextCursor: null,
    })
  })
  it('requires an active member allowed to read profile and page data, and rejects an invalid cursor', async () => {
    currentSession.mockResolvedValue(null)
    expect((await read()).status).toBe(401)
    expect(getDb).not.toHaveBeenCalled()
    const f = await fixture()
    currentSession.mockResolvedValue(f.session)
    expect((await read('?after=bad')).status).toBe(400)
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE membership SET role='SALES' WHERE tenant_id=$1 AND user_id=$2", [f.session.tenantId, f.session.userId])
    })
    expect((await read()).status).toBe(403)
    currentSession.mockResolvedValue({ ...f.session, userId: randomUUID() })
    expect((await read()).status).toBe(403)
    getDb.mockRejectedValue(new Error('private details'))
    expect(await (await read()).json()).toEqual({ code: 'external_unavailable' })
  })
})
