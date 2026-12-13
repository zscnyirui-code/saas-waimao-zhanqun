// A3-01/02/14, B6-15, R-094. Only the repository owns this contract.
// Reproduce the two ordinary opening inserts, not the HTTP adapters in apps/admin.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { confirmOnboardingIndustry as confirm } from '../src/onboarding-industry.ts'

const id = (n: number) => 'a3030000-0000-4000-8000-' + String(n).padStart(12, '0')
const owner = id(101),
  editor = id(102),
  viewer = id(103)
const member = (n: number, userId = editor) => ({ actor: 'MEMBER' as const, tenantId: id(n), userId })
const admin = () => createDb(t.appDriver, { entry: 'admin' })
const pick = (sessionId: string, industryCode = 'a3_other') => ({ sessionId, industryCode, businessType: 'fixture_a' })
const save = (n: number, input: ReturnType<typeof pick>, userId = editor) => admin().asTenant(member(n, userId), (tx) => confirm(tx, input))
let t: TestDb

beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [i, user] of [owner, editor, viewer].entries()) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Fixture')", [user, 'a3-step-' + i + '@example.test'])
    }
    for (let n = 1; n <= 9; n++) {
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
    VALUES ($1,$2,'Fixture','示例','VN',NULL,NULL,'ONBOARDING')`,
        [id(n), 'a3-step-' + n],
      )
      await tx.query(
        `INSERT INTO membership(tenant_id,user_id,role,status)
    VALUES ($1,$2,'OWNER','ACTIVE'),($1,$3,'EDITOR','ACTIVE'),($1,$4,'VIEWER','ACTIVE')`,
        [id(n), owner, editor, viewer],
      )
    }
    await tx.query(`INSERT INTO industry_pack(code,names,enabled)
    SELECT code,'{"en":"Fixture","zh-CN":"示例"}',code <> 'a3_disabled'
    FROM unnest(ARRAY['a3_multi','a3_other','a3_disabled','a3_retired','a3_draft']) AS f(code)`)
    await tx.query(`INSERT INTO pack_version(pack_id,version)
    SELECT id,'1.0' FROM industry_pack WHERE code IN ('a3_other','a3_disabled','a3_retired','a3_draft')`)
    await tx.query(`INSERT INTO pack_version(pack_id,version)
    SELECT id,v FROM industry_pack CROSS JOIN unnest(ARRAY['9.3','1.10','1.9','99.0']) AS f(v) WHERE code='a3_multi'`)
    await tx.query(`UPDATE pack_version SET status='PUBLISHED',changelog='{"en":"Fixture"}',
    published_at=now()-CASE WHEN version='9.3' THEN interval '2 days' ELSE interval '1 day' END
    WHERE pack_code IN ('a3_multi','a3_other','a3_disabled','a3_retired') AND version<>'99.0'`)
    await tx.query("UPDATE pack_version SET status='RETIRED' WHERE pack_code='a3_retired'")
  })
}, 120_000)
afterAll(async () => {
  await t?.close()
}, 30_000)

// Begin with no progress. The clock represents an opening one hour before confirmation.
async function open(n: number) {
  return admin().asTenant(member(n, owner), async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO onboarding_session(tenant_id,started_by,started_at,last_activity_at)
   VALUES ($1,$2,now()-interval '1 hour',now()-interval '1 hour') RETURNING id`,
      [id(n), owner],
    )
    const sessionId = rows[0]?.id
    if (!sessionId) throw new Error('Missing opening progress')
    await tx.query(
      `INSERT INTO onboarding_event(tenant_id,session_id,event,step,actor_id)
    VALUES ($1,$2,'STEP_ENTERED','INDUSTRY',$3)`,
      [id(n), sessionId, owner],
    )
    return sessionId
  })
}
async function snapshot(n: number) {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const tenant = (await tx.query('SELECT industry_pack,industry_pack_version,status,xmin::text AS stamp FROM tenant WHERE id=$1', [id(n)])).rows[0]
    if (!tenant) throw new Error('Missing fixture tenant')
    const sessions = (
      await tx.query('SELECT *,xmin::text AS stamp,last_activity_at>started_at AS refreshed FROM onboarding_session WHERE tenant_id=$1', [id(n)])
    ).rows
    const events = (await tx.query('SELECT *,xmin::text AS stamp FROM onboarding_event WHERE tenant_id=$1 ORDER BY event,step,id', [id(n)])).rows
    return { tenant, sessions, events }
  })
}
const error = (code: string) => ({ name: 'AppError', code })

it('pins the newest published pair (C descending on ties) in one transaction and resumes the original session for another member', async () => {
  for (const n of [1, 2])
    expect(await snapshot(n)).toMatchObject({ tenant: { status: 'ONBOARDING', industry_pack: null, industry_pack_version: null }, sessions: [], events: [] })
  const sessionId = await open(1)
  const otherSession = await open(2)
  const other = await snapshot(2)
  const first = await snapshot(1)
  const input = pick(sessionId, 'a3_multi')
  await expect(save(2, input)).rejects.toMatchObject(error('not_found'))
  await expect(save(1, pick(otherSession))).rejects.toMatchObject(error('not_found'))
  expect(await snapshot(1)).toStrictEqual(first)
  expect(await save(1, input)).toBe(true)
  const after = await snapshot(1)
  const pair = { industry_pack: 'a3_multi', industry_pack_version: '1.9' }
  const stamp = after.tenant.stamp
  expect(after.tenant).toMatchObject(pair)
  expect(after.sessions).toMatchObject([
    { ...pair, stamp, id: sessionId, started_by: owner, refreshed: true, step_data: { INDUSTRY: { businessType: 'fixture_a' } } },
  ])
  expect(after.events).toHaveLength(3)
  expect(after.events).toContainEqual(first.events[0])
  const event = { stamp, actor_id: editor, session_id: sessionId }
  expect(after.events).toContainEqual(expect.objectContaining({ ...event, event: 'STEP_COMPLETED', step: 'INDUSTRY' }))
  expect(after.events).toContainEqual(expect.objectContaining({ ...event, event: 'STEP_ENTERED', step: 'MARKETS' }))
  const resumed = await admin().asTenant(
    { ...member(1, owner), readOnly: true },
    async (tx) => (await tx.query('SELECT id,status,current_step,completed_steps FROM onboarding_session WHERE tenant_id=$1', [id(1)])).rows,
  )
  expect(resumed).toStrictEqual([{ id: sessionId, status: 'IN_PROGRESS', current_step: 'MARKETS', completed_steps: ['INDUSTRY'] }])
  expect(await snapshot(2)).toStrictEqual(other)
  expect(await save(1, input, owner)).toBe(false)
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("UPDATE pack_version SET status='RETIRED' WHERE pack_code='a3_multi' AND version='1.9'")
    await tx.query(`UPDATE pack_version SET status='PUBLISHED',changelog='{"en":"New"}',published_at=now()
   WHERE pack_code='a3_multi' AND version='99.0'`)
  })
  expect(await save(1, input)).toBe(false)
  await expect(save(1, { ...input, businessType: 'fixture_b' })).rejects.toMatchObject(error('conflict'))
  await expect(save(1, pick(sessionId))).rejects.toMatchObject(error('conflict'))
  expect(await snapshot(1)).toStrictEqual(after)
})

it('does not start an absent session or accept disabled, draft-only or retired-only choices', async () => {
  const empty = await snapshot(3)
  await expect(save(3, pick(id(999)))).rejects.toMatchObject(error('not_found'))
  expect(await snapshot(3)).toStrictEqual(empty)
  const sessionId = await open(3)
  const before = await snapshot(3)
  for (const code of ['a3_disabled', 'a3_retired', 'a3_draft']) {
    await expect(save(3, pick(sessionId, code))).rejects.toMatchObject(error('precondition_failed'))
  }
  expect(await snapshot(3)).toStrictEqual(before)
})

it('checks current permissions on both initial confirmation and replay', async () => {
  const input = pick(await open(4))
  const before = await snapshot(4)
  await expect(save(4, input, viewer)).rejects.toMatchObject(error('forbidden'))
  expect(await snapshot(4)).toStrictEqual(before)
  expect(await save(4, input, owner)).toBe(true)
  const saved = await snapshot(4)
  await expect(save(4, input, viewer)).rejects.toMatchObject(error('forbidden'))
  expect(await snapshot(4)).toStrictEqual(saved)
  for (const status of ['ACTIVE', 'SUSPENDED']) {
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query('UPDATE tenant SET status=$1 WHERE id=$2', [status, id(4)])
    })
    const prior = await snapshot(4)
    if (status === 'ACTIVE') expect(await save(4, input)).toBe(false)
    else await expect(save(4, input)).rejects.toMatchObject(error('forbidden'))
    expect(await snapshot(4)).toStrictEqual(prior)
  }
})

it('requires exact option keys and a session UUID, without normalizing malformed input', async () => {
  const input = pick(await open(5))
  const before = await snapshot(5)
  for (const change of [
    { sessionId: 'not-a-uuid' },
    { industryCode: 'x' },
    { industryCode: 'A3_OTHER' },
    { industryCode: ' a3_other' },
    { businessType: '' },
    { businessType: 'Fixture_a' },
    { businessType: 'fixture_a ' },
    { businessType: 'a'.repeat(41) },
  ]) {
    await expect(save(5, { ...input, ...change })).rejects.toMatchObject(error('invalid_input'))
  }
  expect(await snapshot(5)).toStrictEqual(before)
})

it('preserves drafts for other steps while advancing', async () => {
  const input = pick(await open(6))
  await admin().asTenant(member(6), async (tx) => {
    await tx.query(`UPDATE onboarding_session SET step_data='{"MARKETS":{"choice":"VN"}}' WHERE id=$1`, [input.sessionId])
  })
  expect(await save(6, input)).toBe(true)
  expect((await snapshot(6)).sessions).toMatchObject([{ step_data: { MARKETS: { choice: 'VN' }, INDUSTRY: { businessType: input.businessType } } }])
})

it('never overwrites a pre-existing tenant pin or advances from another step', async () => {
  for (const n of [7, 8]) {
    const input = pick(await open(n))
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      if (n === 7) await tx.query("UPDATE tenant SET industry_pack='lighting',industry_pack_version='1.0' WHERE id=$1", [id(n)])
      else await tx.query("UPDATE onboarding_session SET current_step='MARKETS' WHERE id=$1", [input.sessionId])
    })
    const before = await snapshot(n)
    await expect(save(n, input)).rejects.toMatchObject(error('conflict'))
    expect(await snapshot(n)).toStrictEqual(before)
  }
})

it('rolls back both pins, progress and events on transaction failure, then a retry succeeds once', async () => {
  const input = pick(await open(9))
  const before = await snapshot(9)
  const cancel = new Error('fixture cancelled before commit')
  await expect(
    admin().asTenant(member(9), async (tx) => {
      expect(await confirm(tx, input)).toBe(true)
      throw cancel
    }),
  ).rejects.toBe(cancel)
  expect(await snapshot(9)).toStrictEqual(before)
  expect(await save(9, input)).toBe(true)
  expect(await save(9, input)).toBe(false)
  expect((await snapshot(9)).events).toHaveLength(3)
})
