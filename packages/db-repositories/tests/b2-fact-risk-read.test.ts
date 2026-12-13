import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb, testEngine } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createPgDatabaseRepositories } from '../src/index.ts'

const fixtureText = '{"t":"text","text":"plain fixture"}'
const tenantA = randomUUID(),
  tenantB = randomUUID(),
  owner = randomUUID()
async function tenants(t: TestDb) {
  await t.admin.execInTransaction(`SET LOCAL ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
      ('${tenantA}','risk-a','Example A','测试甲','CN','lighting','1.0'), ('${tenantB}','risk-b','Example B','测试乙','CN','lighting','1.0');
    INSERT INTO user_account(id,email,display_name) VALUES ('${owner}','risk-owner@example.test','测试');
    INSERT INTO membership(tenant_id,user_id,role) VALUES ('${tenantA}','${owner}','OWNER');`)
}

describe('B2-04 — FactReader honors stored risk on a migrated schema', () => {
  let t: TestDb
  const low = randomUUID(),
    medium = randomUUID(),
    high = randomUUID(),
    foreign = randomUUID()
  beforeAll(async () => {
    t = await createTestDb({ engine: testEngine(), files: loadMigrations(undefined, { range: '0001-0340' }) })
    await tenants(t)
    await t.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO fact(id,tenant_id,subject_type,attribute_key,value,origin,risk_level) VALUES
      ('${low}','${tenantA}','COMPANY','fixture_finish','${fixtureText}','OWNER_INPUT','LOW'),
      ('${high}','${tenantA}','COMPANY','fixture_finish','${fixtureText}','OWNER_INPUT','HIGH'),
      ('${medium}','${tenantA}','COMPANY','fixture_color','${fixtureText}','OWNER_INPUT','MEDIUM'),
      ('${foreign}','${tenantB}','COMPANY','fixture_finish','${fixtureText}','OWNER_INPUT','HIGH');`)
    // Human confirmation under normal DB rules. The synthetic HIGH drafts remain unconfirmed.
    await t.db.asTenant({ tenantId: tenantA, userId: owner, actor: 'MEMBER' }, async (tx) => {
      await tx.query("UPDATE fact SET status = 'CONFIRMED', confirmed_by = $1, confirmed_at = now() WHERE id = ANY($2::uuid[])", [owner, [low, medium]])
    })
  }, 150_000)
  afterAll(async () => {
    if (t) await t.close()
  }, 30_000)

  it('same key/value can have different stored risks; getMany does not re-infer them or include another tenant', async () => {
    const facts = await createPgDatabaseRepositories(t.db).factReaderForTenant(tenantA).getMany([low, high, medium, foreign])
    expect([facts.get(low)?.riskLevel, facts.get(high)?.riskLevel, facts.get(medium)?.riskLevel]).toEqual(['LOW', 'HIGH', 'MEDIUM'])
    expect(facts.has(foreign)).toBe(false)
    expect(facts.get(high)?.status).toBe('DRAFT')
  })
  it('confirmedFor preserves LOW and MEDIUM, excludes the unconfirmed HIGH draft', async () => {
    const facts = await createPgDatabaseRepositories(t.db).factReaderForTenant(tenantA).confirmedFor('COMPANY', null)
    expect(Object.fromEntries(facts.map((f) => [f.id, f.riskLevel]))).toEqual({ [low]: 'LOW', [medium]: 'MEDIUM' })
  })
})

describe('B2-04 — baseline without a risk column', () => {
  let t: TestDb
  const ordinary = randomUUID(),
    origin = randomUUID()
  beforeAll(async () => {
    t = await createTestDb({ engine: testEngine(), files: loadMigrations(undefined, { range: '0001-0006' }) })
    await tenants(t)
    await t.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO fact(id,tenant_id,subject_type,attribute_key,value,origin) VALUES
      ('${ordinary}','${tenantA}','COMPANY','fixture_finish','${fixtureText}','OWNER_INPUT'),
      ('${origin}','${tenantA}','COMPANY','country_of_origin','${fixtureText}','OWNER_INPUT');`)
  }, 150_000)
  afterAll(async () => {
    if (t) await t.close()
  }, 30_000)
  it('still reads 0001–0006 without a missing-column error and retains fallback risk behavior', async () => {
    const reader = createPgDatabaseRepositories(t.db).factReaderForTenant(tenantA)
    const rows = await reader.getMany([ordinary, origin])
    expect([rows.get(ordinary)?.riskLevel, rows.get(origin)?.riskLevel]).toEqual(['MEDIUM', 'HIGH'])
    expect(await reader.confirmedFor('COMPANY', null)).toEqual([])
  })
})
