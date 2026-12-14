// A3-01 / A3-02 / A3-14 (A3-MARKETS-CHECKPOINT-PG):
// 授权成员在 MARKETS 步骤显式确认 ISO 3166-1 国家代码与支持的站点语言（不推断认证区域），
// 同事务写入 target_markets、site_locales，保留行业包版本绑定并推进至 MATERIALS，记录完成与进入事件各一次。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { confirmOnboardingIndustry } from '../src/onboarding-industry.ts'
import { confirmOnboardingMarkets as confirm, type OnboardingMarketsSelection } from '../src/onboarding-markets.ts'

const id = (n: number) => 'a3040000-0000-4000-8000-' + String(n).padStart(12, '0')
const owner = id(101)
const editor = id(102)
const viewer = id(103)
const member = (n: number, userId = editor) => ({ actor: 'MEMBER' as const, tenantId: id(n), userId })
const admin = () => createDb(t.appDriver, { entry: 'admin' })
const pick = (
  sessionId: string,
  targetMarkets: readonly string[] = ['DE', 'US', 'VN'],
  siteLocales: readonly string[] = ['en', 'zh-TW'],
): OnboardingMarketsSelection => ({
  sessionId,
  targetMarkets,
  siteLocales,
})
const save = (n: number, input: OnboardingMarketsSelection, userId = editor) => admin().asTenant(member(n, userId), (tx) => confirm(tx, input))
const error = (code: string) => ({ name: 'AppError', code })

let t: TestDb

beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [i, user] of [owner, editor, viewer].entries()) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Fixture')", [user, 'a3-markets-' + i + '@example.test'])
    }
    for (let n = 1; n <= 9; n++) {
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
         VALUES ($1,$2,'Fixture','示例','VN',NULL,NULL,'ONBOARDING')`,
        [id(n), 'a3-markets-' + n],
      )
      await tx.query(
        `INSERT INTO membership(tenant_id,user_id,role,status)
         VALUES ($1,$2,'OWNER','ACTIVE'),($1,$3,'EDITOR','ACTIVE'),($1,$4,'VIEWER','ACTIVE')`,
        [id(n), owner, editor, viewer],
      )
    }
    await tx.query(`INSERT INTO industry_pack(code,names,enabled) VALUES ('a3_mk_pack','{"en":"Fixture","zh-CN":"示例"}',true)`)
    await tx.query(`INSERT INTO pack_version(pack_id,version)
      SELECT id, v FROM industry_pack CROSS JOIN unnest(ARRAY['1.2','2.0']) AS f(v) WHERE code='a3_mk_pack'`)
    await tx.query(`UPDATE pack_version SET status='PUBLISHED',changelog='{"en":"Published"}',published_at=now()-interval '1 day'
      WHERE pack_code='a3_mk_pack' AND version='1.2'`)
  })
}, 120_000)

afterAll(async () => {
  await t?.close()
}, 30_000)

async function openAtIndustry(n: number): Promise<string> {
  return admin().asTenant(member(n, owner), async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO onboarding_session(tenant_id,started_by,started_at,last_activity_at)
       VALUES ($1,$2,now()-interval '2 hours',now()-interval '2 hours') RETURNING id`,
      [id(n), owner],
    )
    const sessionId = rows[0]?.id
    if (!sessionId) throw new Error('Missing opening onboarding session')
    await tx.query(
      `INSERT INTO onboarding_event(tenant_id,session_id,event,step,actor_id)
       VALUES ($1,$2,'STEP_ENTERED','INDUSTRY',$3)`,
      [id(n), sessionId, owner],
    )
    return sessionId
  })
}

async function openAtMarkets(n: number): Promise<string> {
  const sessionId = await openAtIndustry(n)
  const confirmed = await admin().asTenant(member(n, owner), (tx) =>
    confirmOnboardingIndustry(tx, { sessionId, industryCode: 'a3_mk_pack', businessType: 'oem' }),
  )
  expect(confirmed).toBe(true)
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(`UPDATE onboarding_session SET last_activity_at = now() - interval '1 hour' WHERE id = $1`, [sessionId])
  })
  return sessionId
}

async function snapshot(n: number) {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const tenant = (await tx.query('SELECT industry_pack,industry_pack_version,status,xmin::text AS stamp FROM tenant WHERE id=$1', [id(n)])).rows[0]
    if (!tenant) throw new Error('Missing fixture tenant')
    const sessions = (
      await tx.query("SELECT *,xmin::text AS stamp,last_activity_at > now() - interval '30 minutes' AS refreshed FROM onboarding_session WHERE tenant_id=$1", [
        id(n),
      ])
    ).rows
    const events = (await tx.query('SELECT *,xmin::text AS stamp FROM onboarding_event WHERE tenant_id=$1 ORDER BY created_at,event,step,id', [id(n)])).rows
    return { tenant, sessions, events }
  })
}

it('persists ISO target_markets and supported site_locales in one transaction, preserves industry pin, advances to MATERIALS, and does not rewrite on same-value retry', async () => {
  const sessionId = await openAtMarkets(1)
  const otherSession = await openAtMarkets(2)
  const before1 = await snapshot(1)
  const before2 = await snapshot(2)
  const input = pick(sessionId, ['DE', 'US', 'VN'], ['en', 'zh-TW', 'vi'])

  await expect(save(2, input)).rejects.toMatchObject(error('not_found'))
  await expect(save(1, pick(otherSession))).rejects.toMatchObject(error('not_found'))
  expect(await snapshot(1)).toStrictEqual(before1)

  expect(await save(1, input, editor)).toBe(true)
  const after = await snapshot(1)
  const pair = { industry_pack: 'a3_mk_pack', industry_pack_version: '1.2' }
  expect(after.tenant).toStrictEqual(before1.tenant)
  expect(after.tenant).toMatchObject(pair)

  const sessionStamp = after.sessions[0]?.stamp
  expect(after.sessions).toMatchObject([
    {
      ...pair,
      id: sessionId,
      stamp: sessionStamp,
      started_by: owner,
      status: 'IN_PROGRESS',
      current_step: 'MATERIALS',
      completed_steps: ['INDUSTRY', 'MARKETS'],
      target_markets: ['DE', 'US', 'VN'],
      site_locales: ['en', 'zh-TW', 'vi'],
      step_data: { INDUSTRY: { businessType: 'oem' } },
      refreshed: true,
    },
  ])
  expect(after.events).toHaveLength(5)
  for (const priorEvent of before1.events) {
    expect(after.events).toContainEqual(priorEvent)
  }
  expect(after.events).toContainEqual(
    expect.objectContaining({ stamp: sessionStamp, session_id: sessionId, actor_id: editor, event: 'STEP_COMPLETED', step: 'MARKETS' }),
  )
  expect(after.events).toContainEqual(
    expect.objectContaining({ stamp: sessionStamp, session_id: sessionId, actor_id: editor, event: 'STEP_ENTERED', step: 'MATERIALS' }),
  )

  // 换会话续读：另一授权成员在新只读事务内读回一致的步骤、市场、语言与原行业绑定
  const resumed = await admin().asTenant(
    { ...member(1, owner), readOnly: true },
    async (tx) =>
      (
        await tx.query(
          'SELECT id,status,current_step,completed_steps,industry_pack,industry_pack_version,target_markets,site_locales FROM onboarding_session WHERE tenant_id=$1',
          [id(1)],
        )
      ).rows,
  )
  expect(resumed).toStrictEqual([
    {
      id: sessionId,
      status: 'IN_PROGRESS',
      current_step: 'MATERIALS',
      completed_steps: ['INDUSTRY', 'MARKETS'],
      industry_pack: 'a3_mk_pack',
      industry_pack_version: '1.2',
      target_markets: ['DE', 'US', 'VN'],
      site_locales: ['en', 'zh-TW', 'vi'],
    },
  ])
  expect(await snapshot(2)).toStrictEqual(before2)

  // 同值重试（含换成员、已绑定行业版本退役后）：返回 false，绝不重写行版本或追加事件
  expect(await save(1, input, owner)).toBe(false)
  expect(await snapshot(1)).toStrictEqual(after)

  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("UPDATE pack_version SET status='RETIRED' WHERE pack_code='a3_mk_pack' AND version='1.2'")
    await tx.query("UPDATE pack_version SET status='PUBLISHED',changelog='{\"en\":\"v2\"}',published_at=now() WHERE pack_code='a3_mk_pack' AND version='2.0'")
  })
  expect(await save(1, input, editor)).toBe(false)
  expect(await snapshot(1)).toStrictEqual(after)

  // 异值或顺序不同的冲突提交：拒绝且零部分变更
  for (const conflicting of [
    pick(sessionId, ['DE', 'US'], ['en', 'zh-TW', 'vi']),
    pick(sessionId, ['VN', 'US', 'DE'], ['en', 'zh-TW', 'vi']),
    pick(sessionId, ['DE', 'US', 'VN'], ['en', 'zh-CN']),
    pick(sessionId, ['DE', 'US', 'VN'], ['zh-TW', 'en', 'vi']),
  ]) {
    await expect(save(1, conflicting)).rejects.toMatchObject(error('conflict'))
  }
  expect(await snapshot(1)).toStrictEqual(after)
})

it('rejects certification region hints, non-ISO codes, unsupported or unnormalized locales, duplicates, and extra keys', async () => {
  const sessionId = await openAtMarkets(3)
  const base = pick(sessionId)
  const before = await snapshot(3)

  const invalidPayloads: unknown[] = [
    null,
    [],
    { sessionId, targetMarkets: base.targetMarkets },
    { ...base, certRegion: 'eu' },
    { ...base, tenantId: id(3) },
    { ...base, sessionId: 'not-a-uuid' },
    { ...base, targetMarkets: [] },
    { ...base, targetMarkets: ['eu'] },
    { ...base, targetMarkets: ['na'] },
    { ...base, targetMarkets: ['mea'] },
    { ...base, targetMarkets: ['EU'] },
    { ...base, targetMarkets: ['EZ'] },
    { ...base, targetMarkets: ['UN'] },
    { ...base, targetMarkets: ['ZZ'] },
    { ...base, targetMarkets: ['XX'] },
    { ...base, targetMarkets: ['ANZ'] },
    { ...base, targetMarkets: ['MENA'] },
    { ...base, targetMarkets: ['Germany'] },
    { ...base, targetMarkets: ['vn'] },
    { ...base, targetMarkets: [' VN'] },
    { ...base, targetMarkets: ['DE', 'DE'] },
    { ...base, siteLocales: [] },
    { ...base, siteLocales: ['EN'] },
    { ...base, siteLocales: ['zhCN'] },
    { ...base, siteLocales: ['zhTW'] },
    { ...base, siteLocales: ['zh-cn'] },
    { ...base, siteLocales: [' en'] },
    { ...base, siteLocales: ['xx'] },
    { ...base, siteLocales: ['en', 'en'] },
  ]

  for (const bad of invalidPayloads) {
    await expect(save(3, bad as OnboardingMarketsSelection)).rejects.toMatchObject(error('invalid_input'))
  }
  expect(await snapshot(3)).toStrictEqual(before)
})

it('enforces write permission and active tenant/member status on both initial confirmation and same-value replay', async () => {
  const input = pick(await openAtMarkets(4))
  const before = await snapshot(4)

  await expect(save(4, input, viewer)).rejects.toMatchObject(error('forbidden'))
  expect(await snapshot(4)).toStrictEqual(before)

  expect(await save(4, input, owner)).toBe(true)
  const saved = await snapshot(4)

  await expect(save(4, input, viewer)).rejects.toMatchObject(error('forbidden'))
  expect(await snapshot(4)).toStrictEqual(saved)

  for (const status of ['ACTIVE', 'SUSPENDED'] as const) {
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query('UPDATE tenant SET status=$1 WHERE id=$2', [status, id(4)])
    })
    const prior = await snapshot(4)
    if (status === 'ACTIVE') {
      expect(await save(4, input, editor)).toBe(false)
    } else {
      await expect(save(4, input, editor)).rejects.toMatchObject(error('forbidden'))
    }
    expect(await snapshot(4)).toStrictEqual(prior)
  }
})

it('preserves existing step_data drafts while advancing MARKETS to MATERIALS', async () => {
  const sessionId = await openAtMarkets(5)
  await admin().asTenant(member(5, editor), async (tx) => {
    await tx.query(`UPDATE onboarding_session SET step_data = step_data || '{"MATERIALS":{"pendingFiles":2}}' WHERE id=$1`, [sessionId])
  })
  expect(await save(5, pick(sessionId, ['MY', 'SG'], ['en', 'zh-CN']))).toBe(true)
  expect((await snapshot(5)).sessions).toMatchObject([
    {
      current_step: 'MATERIALS',
      completed_steps: ['INDUSTRY', 'MARKETS'],
      target_markets: ['MY', 'SG'],
      site_locales: ['en', 'zh-CN'],
      step_data: { INDUSTRY: { businessType: 'oem' }, MATERIALS: { pendingFiles: 2 } },
    },
  ])
})

it('rejects absent session, unconfirmed INDUSTRY step, or out-of-step mutation without partial writes', async () => {
  const empty6 = await snapshot(6)
  await expect(save(6, pick(id(999)))).rejects.toMatchObject(error('not_found'))
  expect(await snapshot(6)).toStrictEqual(empty6)

  // 尚未完成 INDUSTRY 步骤
  const unconfirmedIndustrySession = await openAtIndustry(6)
  const before6 = await snapshot(6)
  await expect(save(6, pick(unconfirmedIndustrySession))).rejects.toMatchObject(error('conflict'))
  expect(await snapshot(6)).toStrictEqual(before6)

  // 已在 MARKETS 但已有非空 target_markets 或处于其他步骤且未完成 MARKETS
  const session7 = await openAtMarkets(7)
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("UPDATE onboarding_session SET target_markets = ARRAY['JP'] WHERE id = $1", [session7])
  })
  const before7 = await snapshot(7)
  await expect(save(7, pick(session7))).rejects.toMatchObject(error('conflict'))
  expect(await snapshot(7)).toStrictEqual(before7)

  const session8 = await openAtMarkets(8)
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("UPDATE onboarding_session SET current_step = 'MATERIALS' WHERE id = $1", [session8])
  })
  const before8 = await snapshot(8)
  await expect(save(8, pick(session8))).rejects.toMatchObject(error('conflict'))
  expect(await snapshot(8)).toStrictEqual(before8)
})

it('rolls back markets, locales, step progress, and events on transaction failure, then succeeds once on retry', async () => {
  const input = pick(await openAtMarkets(9), ['AU', 'NZ', 'AE'], ['en', 'ar'])
  const before = await snapshot(9)
  const cancel = new Error('fixture transaction aborted before commit')

  await expect(
    admin().asTenant(member(9, editor), async (tx) => {
      expect(await confirm(tx, input)).toBe(true)
      throw cancel
    }),
  ).rejects.toBe(cancel)

  expect(await snapshot(9)).toStrictEqual(before)
  expect(await save(9, input, editor)).toBe(true)
  expect(await save(9, input, editor)).toBe(false)
  expect((await snapshot(9)).events).toHaveLength(5)
})
