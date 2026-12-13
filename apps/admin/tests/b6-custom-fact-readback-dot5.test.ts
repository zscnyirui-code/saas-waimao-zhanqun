// B6-07, B4-02/03, B2-01/03/04. Creating a merchant dictionary entry does not
// create a fact. Explicitly use its key and unit on three independent subjects.
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import { createTestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { afterEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { POST } from '../src/app/api/catalog/custom-attributes/route'
import { GET } from '../src/app/api/merchant/products/[productId]/variants/route'
import { currentSession } from '../src/server/session'

const { cookie, getDb } = vi.hoisted(() => ({ cookie: vi.fn(), getDb: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: cookie }) }))
vi.mock('@/server/db', () => ({ getDb }))
const auth = createBuiltinAuthAdapter('local')
vi.mock('@/server/auth', () => ({
  SESSION_COOKIE: 'admin_session',
  readSession: (value?: string) => (value ? auth.verifySession(value) : null),
}))
const origin = 'https://lights.example.test'
const drop = { key: 'x_pendant_drop', names: { en: 'Pendant drop', 'zh-CN': '灯具垂吊长度' }, valueType: 'number', unit: 'cm' }
const depth = {
  key: 'x_box_depth',
  names: { en: 'Box depth', 'zh-CN': '包装盒深度' },
  valueType: 'number',
  unit: 'cm',
  riskLevel: 'HIGH',
  subjectTypes: ['VARIANT'],
}
type Subject = { subjectType: 'PRODUCT' | 'VARIANT'; subjectId: string }
type Definition = { key: string; unit: string; risk_level: string }
afterEach(() => {
  vi.unstubAllGlobals()
  cookie.mockReset()
  getDb.mockReset()
})

it('records separate custom measurements on a product and both variants, replacing only one confirmed measurement and leaving a HIGH draft pending', async () => {
  const migrations = loadMigrations()
  const fixture = await createTestDb({ engine: 'pglite', files: migrations, cache: false })
  try {
    const applied = await fixture.admin.query<{ name: string }>('SELECT name FROM schema_migration ORDER BY name')
    expect(applied.rows.map((row) => row.name)).toEqual(migrations.map((file) => file.name))
    const tenantId = randomUUID(),
      userId = randomUUID(),
      productId = randomUUID()
    const variants = [
      { id: randomUUID(), modelNo: 'PD-22A', sku: 'DROP-A', optionValues: { finish: 'bronze' }, sortOrder: 1 },
      { id: randomUUID(), modelNo: 'PD-22B', sku: 'DROP-B', optionValues: { finish: 'ivory' }, sortOrder: 2 },
    ]
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,'pendant-drop','Sample Lighting','示例照明','MY','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'owner@example.test','Owner')", [userId])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,'OWNER','ACTIVE')", [tenantId, userId])
      await tx.query("INSERT INTO product(id,tenant_id,model_no,name_zh,slug) VALUES ($1,$2,'PD-22','吊灯','pendant')", [productId, tenantId])
      for (const v of variants)
        await tx.query('INSERT INTO product_variant(id,tenant_id,product_id,model_no,sku,option_values,sort_order) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)', [
          v.id,
          tenantId,
          productId,
          v.modelNo,
          v.sku,
          JSON.stringify(v.optionValues),
          v.sortOrder,
        ])
    })
    const outbound = vi.fn(() => {
      throw new Error('No external calls in this local fixture')
    })
    vi.stubGlobal('fetch', outbound)
    const entry = () => createEntryDb(fixture.appDriver, 'admin')
    getDb.mockImplementation(async () => entry())
    const local = await auth.createSession({ tenantId, userId, ttlSec: 3600 })
    cookie.mockImplementation((name: string) => (name === 'admin_session' ? { value: local.tokenHash } : undefined))
    const member = await currentSession()
    expect(member).toEqual({ tenantId, userId })
    if (!member) throw new Error('Expected a local merchant session')

    async function options() {
      const response = await GET(new Request(origin + '/api/merchant/products/' + productId + '/variants'), { params: Promise.resolve({ productId }) })
      expect(response.status).toBe(200)
      const result = (await response.json()) as { items: typeof variants; nextCursor: string | null }
      expect(result).toEqual({ items: variants, nextCursor: null })
      return result.items
    }
    const [bronze, ivory] = await options()
    if (!bronze || !ivory) throw new Error('Both product variants are required')
    const parent: Subject = { subjectType: 'PRODUCT', subjectId: productId }
    const a: Subject = { subjectType: 'VARIANT', subjectId: bronze.id }
    const b: Subject = { subjectType: 'VARIANT', subjectId: ivory.id }
    async function define(input: typeof drop | typeof depth) {
      const request = new Request(origin + '/api/catalog/custom-attributes', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      })
      const response = await POST(request)
      expect(response.status).toBe(201)
      const { id } = await response.json()
      const definitions = await entry().asTenant(
        { tenantId, userId, actor: 'MEMBER', readOnly: true },
        async (tx) =>
          (
            await tx.query<Definition>('SELECT key,unit,risk_level FROM custom_attribute_def WHERE tenant_id=$1 AND id=$2 AND value_type=$3', [
              tenantId,
              id,
              input.valueType,
            ])
          ).rows,
      )
      expect(definitions).toEqual([{ key: input.key, unit: input.unit, risk_level: 'riskLevel' in input ? input.riskLevel : 'MEDIUM' }])
      const [definition] = definitions
      if (!definition) throw new Error('Missing saved definition')
      return definition
    }
    const length = await define(drop)
    const box = await define(depth)
    const repo = () => createPgDatabaseRepositories(entry())
    const reader = () => repo().factReaderForTenant(tenantId, userId)
    const draft = (subject: Subject, attribute: Definition, n: number) =>
      repo().createDraftFactInDb({
        ...member,
        ...subject,
        attributeKey: attribute.key,
        origin: 'OWNER_INPUT',
        value: { t: 'number', n, unit: attribute.unit },
      })
    const confirm = (factId: string) => repo().confirmFactInDb({ tenantId, actor: { type: 'USER', id: userId }, factId })
    const current = (subject: Subject) => reader().confirmedFor(subject.subjectType, subject.subjectId)
    const snapshot = async () => ({ parent: await current(parent), a: await current(a), b: await current(b) })
    const empty = { parent: [], a: [], b: [] }
    expect(await snapshot()).toEqual(empty)
    const standard = await draft(parent, length, 80)
    const old = await draft(a, length, 90)
    const sibling = await draft(b, length, 110)
    const pending = await draft(a, box, 35)
    const boxDraft = { ...a, attributeKey: depth.key, value: { t: 'number', n: 35, unit: 'cm' }, riskLevel: 'HIGH', status: 'DRAFT' }
    const candidates = await reader().getMany([standard.id, old.id, sibling.id, pending.id])
    expect(candidates.size).toBe(4)
    expect(candidates.get(pending.id)).toMatchObject(boxDraft)
    expect(await snapshot()).toEqual(empty)
    for (const fact of [standard, old, sibling]) {
      expect(candidates.get(fact.id)).toMatchObject({ riskLevel: 'MEDIUM', status: 'DRAFT', attributeKey: drop.key })
      expect(await confirm(fact.id)).toMatchObject({ confirmed: { id: fact.id, confirmedBy: userId, status: 'CONFIRMED' }, supersededFactId: null })
    }
    const expected = (subject: Subject, id: string, n: number) => ({
      ...subject,
      id,
      attributeKey: drop.key,
      value: { t: 'number', n, unit: 'cm' },
      riskLevel: 'MEDIUM',
      status: 'CONFIRMED',
    })
    const before = await snapshot()
    expect(before).toMatchObject({ parent: [expected(parent, standard.id, 80)], a: [expected(a, old.id, 90)], b: [expected(b, sibling.id, 110)] })
    const updated = await draft(a, length, 95)
    expect(updated.status).toBe('DRAFT')
    expect(await snapshot()).toEqual(before)
    expect(await confirm(updated.id)).toMatchObject({ confirmed: { id: updated.id, confirmedBy: userId, status: 'CONFIRMED' }, supersededFactId: old.id })
    const after = await snapshot()
    expect(after.parent).toEqual(before.parent)
    expect(after.b).toEqual(before.b)
    expect(after.a).toMatchObject([expected(a, updated.id, 95)])
    const history = await reader().getMany([old.id, updated.id, pending.id])
    expect(history.get(old.id)).toMatchObject({ ...expected(a, old.id, 90), status: 'SUPERSEDED' })
    expect(history.get(updated.id)).toEqual(after.a[0])
    expect(history.get(pending.id)).toMatchObject(boxDraft)
    expect(await options()).toEqual(variants)
    expect(outbound).not.toHaveBeenCalled()
  } finally {
    await fixture.close()
  }
}, 120_000)
