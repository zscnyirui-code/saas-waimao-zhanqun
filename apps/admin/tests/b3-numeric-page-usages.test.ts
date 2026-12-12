// B3-01 dependency: a real merchant editor save indexes each reference against its immutable page_version, not a legacy site_spec_version.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHomeDraft, saveDraft } from '../src/server/pages'

let t: TestDb
beforeAll(async () => {
  t = await createTestDb()
}, 120_000)
afterAll(async () => {
  await t?.close()
})

async function fixture() {
  const tenantId = randomUUID(),
    userId = randomUUID(),
    siteId = randomUUID()
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES ($1,$2,'A Ltd','A','VN','lighting','1.0')",
      [tenantId, `b3-${tenantId.slice(0, 12)}`],
    )
    await tx.query("INSERT INTO user_account (id,email,display_name) VALUES ($1,$2,'Owner')", [userId, `u-${userId}@example.test`])
    await tx.query("INSERT INTO membership (tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId, userId])
    await tx.query("INSERT INTO site (id,tenant_id,default_locale,locales) VALUES ($1,$2,'en',ARRAY['en','zh-CN'])", [siteId, tenantId])
  })
  const session = { tenantId, userId }
  const ctx = { ...session, actor: 'MEMBER' as const }
  const fact = async (key: string, value: object = { n: 10 }) => {
    const id = randomUUID()
    await t.db.asTenant(ctx, (tx) =>
      tx.query(
        "INSERT INTO fact (id,tenant_id,subject_type,attribute_key,value,origin,status,confirmed_by,confirmed_at) VALUES ($1,$2,'COMPANY',$3,$4::jsonb,'OWNER_INPUT','CONFIRMED',$5,now())",
        [id, tenantId, key, JSON.stringify(value), userId],
      ),
    )
    return id
  }
  const usages = async (pageId: string) =>
    t.db.asTenant(
      ctx,
      async (tx) =>
        (
          await tx.query<{ version: number; pointer: string; id: string; legacy: string | null }>(
            `SELECT pv.version,u.json_pointer AS pointer,u.fact_id AS id,u.spec_version_id AS legacy FROM fact_usage u
       JOIN page_version pv ON pv.tenant_id=u.tenant_id AND pv.id=u.consumer_id
       WHERE u.tenant_id=$1 AND pv.page_id=$2 AND u.consumer_type='PAGE_VERSION'
       ORDER BY pv.version,u.json_pointer`,
            [tenantId, pageId],
          )
        ).rows,
    )
  return { session, ctx, siteId, fact, usages }
}
function page(ids: string[]): PageData {
  const block = (type: string, id: string, extra: Record<string, unknown> = {}) => ({ type, props: { ...coreRegistry.get(type)?.defaults, id, ...extra } })
  return {
    root: { props: { title: 'Factory' } },
    content: [block('FactoryStats', 'stats', { title: 'Numbers', items: ids.map((id, i) => ({ label: `Stat ${i + 1}`, value: { $fact: id } })) })],
  } as PageData
}
const pointer = (locale: string, index: number) => `/locales/${locale}/content/0/props/items/${index}/value`

describe('B3-01 numeric profile facts referenced by the merchant editor', () => {
  it('records each position for the five B3 numbers, not unrelated facts; each saved version indexes all locales independently', async () => {
    const a = await fixture()
    const [founded, employees, ...more] = await Promise.all([
      a.fact('founded_year'),
      a.fact('employee_count'),
      a.fact('factory_area_sqm'),
      a.fact('production_lines'),
      a.fact('annual_capacity'),
    ] as const)
    const other = await a.fact('other_number')
    const first = [founded, founded, employees, other]
    const { pageId } = await createHomeDraft(t.db, a.session, a.siteId, 'en', page(first))
    const v1 = first.slice(0, 3).map((id, i) => ({ id, pointer: pointer('en', i), version: 1, legacy: null }))
    expect(await a.usages(pageId)).toEqual(v1)
    const input = { pageId, locale: 'zh-CN' as const, baseVersion: 1, data: page(more), requiredBlockIds: [] }
    expect(await saveDraft(t.db, a.session, input)).toEqual({ ok: true, draftVersion: 2 })
    const expected = [...v1, ...v1.map((u) => ({ ...u, version: 2 })), ...more.map((id, i) => ({ id, pointer: pointer('zh-CN', i), version: 2, legacy: null }))]
    expect(await a.usages(pageId)).toEqual(expected)
    expect(await saveDraft(t.db, a.session, input)).toMatchObject({ ok: false, conflict: true })
    expect(await a.usages(pageId)).toEqual(expected)
  })
  it('can resolve the affected current draft after the merchant replaces its numeric company fact', async () => {
    const a = await fixture(),
      previous = await a.fact('employee_count', { n: 30 })
    const { pageId } = await createHomeDraft(t.db, a.session, a.siteId, 'en', page([previous]))
    const replacement = randomUUID()
    await t.db.asTenant(a.ctx, async (tx) => {
      await tx.query("UPDATE fact SET status='SUPERSEDED' WHERE id=$1", [previous])
      await tx.query(
        `INSERT INTO fact (id,tenant_id,subject_type,attribute_key,value,origin,status,confirmed_by,confirmed_at,supersedes_id)
                     VALUES ($1,$2,'COMPANY','employee_count','{"n":44}','OWNER_INPUT','CONFIRMED',$3,now(),$4)`,
        [replacement, a.session.tenantId, a.session.userId, previous],
      )
    })
    const rows = await t.db.asTenant(
      a.ctx,
      async (tx) =>
        (
          await tx.query(
            `SELECT DISTINCT v.page_id FROM fact n
      JOIN fact_usage u ON u.tenant_id=n.tenant_id AND u.fact_id=n.supersedes_id
      JOIN page_version v ON v.tenant_id=u.tenant_id AND v.id=u.page_version_id
      JOIN page p ON p.tenant_id=v.tenant_id AND p.id=v.page_id AND p.draft_version=v.version
      WHERE n.id=$1 AND n.status='CONFIRMED'`,
            [replacement],
          )
        ).rows,
    )
    expect(rows).toEqual([{ page_id: pageId }])
  })
  it('does not index a missing or other-tenant ID, or a nonnumeric value', async () => {
    const a = await fixture(),
      b = await fixture()
    const own = await a.fact('founded_year'),
      theirs = await b.fact('founded_year'),
      text = await a.fact('employee_count', { text: 'unspecified' })
    const { pageId } = await createHomeDraft(t.db, a.session, a.siteId, 'en', page([theirs, randomUUID(), text, own]))
    expect(await a.usages(pageId)).toEqual([{ version: 1, pointer: pointer('en', 3), id: own, legacy: null }])
    expect(await b.usages(pageId)).toEqual([])
  })
  it('rolls back the new draft and version if indexing a referenced number fails', async () => {
    const a = await fixture(),
      id = await a.fact('employee_count')
    // Failure injection on this disposable database, for this synthetic fact only.
    await t.admin.exec(`ALTER TABLE fact_usage ADD CONSTRAINT test_b3_usage_reject CHECK (fact_id <> '${id}'::uuid) NOT VALID`)
    try {
      await expect(createHomeDraft(t.db, a.session, a.siteId, 'en', page([id]))).rejects.toThrow()
      expect(await t.db.asTenant(a.ctx, async (tx) => (await tx.query('SELECT id FROM page WHERE site_id=$1', [a.siteId])).rows)).toEqual([])
    } finally {
      await t.admin.exec('ALTER TABLE fact_usage DROP CONSTRAINT test_b3_usage_reject')
    }
  })
})
