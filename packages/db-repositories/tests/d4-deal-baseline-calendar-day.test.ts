// D4-02 / A2-02 / A2-05. A SQL date is a calendar day, not an instant at local midnight.
import type { Db, TenantCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { listOwnDealEditBaselinesInDb } from '@platform/db-repositories/own-deal-edit-baselines'
import { listOwnDueDealFollowUpsInDb } from '@platform/db-repositories/own-deal-followup-due'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const id = (n: number) => `d4020904-0000-4000-8000-${String(n).padStart(12, '0')}`
const a = id(1),
  b = id(2),
  rep = id(10),
  owner = id(11),
  viewer = id(12),
  paused = id(13)
const prior = '2011-12-29',
  skipped = '2011-12-30',
  later = '2011-12-31',
  leap = '2012-02-29'
const due = (n: number, day: string) => ({ id: id(n), expectedNextFollowUpOn: day })
const baseline = (n: number, day: string | null, expected: { amountMinor: string; currency: string } | null = null) => ({
  id: id(n),
  expectedNextFollowUpOn: day,
  expected,
})
const mine = [
  baseline(101, later),
  baseline(103, null, { amountMinor: '0', currency: 'JPY' }),
  baseline(105, skipped, { amountMinor: '9223372036854775807', currency: 'EUR' }),
  baseline(108, prior),
  baseline(111, leap, { amountMinor: '125', currency: 'USD' }),
]
let fixture: TestDb
let members: Db

// Set only the current test transaction's zone, after normal app_login/MEMBER setup.
// No process TZ changes, connection defaults, date mocks or repository result substitutions.
function inZone(zone: 'UTC' | 'Pacific/Apia') {
  const scopes: TenantCtx[] = []
  const entry: Db = {
    ...members,
    asTenant(ctx, fn) {
      scopes.push(ctx)
      return members.asTenant(ctx, async (tx) => {
        const setting = await tx.query(`SELECT set_config('TimeZone',$1,true) AS zone,current_setting('transaction_read_only') AS ro`, [zone])
        expect(setting.rows).toStrictEqual([{ zone, ro: 'on' }])
        return fn(tx)
      })
    },
  }
  return { entry, scopes }
}

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations() })
  members = createEntryDb(fixture.appDriver, 'admin')
  await fixture.admin.execInTransaction(`
    SET LOCAL ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only) VALUES
      ('${a}','calendar-a','Synthetic A','甲','CN','lighting','1.0','ACTIVE',false),
      ('${b}','calendar-b','Synthetic B','乙','CN','lighting','1.0','ONBOARDING',true);
    INSERT INTO user_account(id,email,display_name) VALUES
      ${[rep, owner, viewer, paused].map((u, n) => `('${u}','calendar${n}@example.test','Member ${n}')`).join(',')};
    INSERT INTO membership(id,tenant_id,user_id,role) VALUES
      ('${id(21)}','${a}','${rep}','SALES'),('${id(22)}','${a}','${owner}','OWNER'),
      ('${id(23)}','${a}','${viewer}','VIEWER'),('${id(24)}','${a}','${paused}','SALES'),
      ('${id(25)}','${b}','${rep}','ADMIN');
    UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE id='${id(24)}';
    INSERT INTO deal(id,tenant_id,owner_membership_id,title,stage,next_follow_up_on,amount_minor,currency) VALUES
      ('${id(111)}','${a}','${id(21)}','Leap','IN_PROGRESS','${leap}',125,'USD'),
      ('${id(110)}','${a}','${id(24)}','Paused','NEW','${prior}',NULL,NULL),
      ('${id(109)}','${a}','${id(23)}','Reader','NEW','${prior}',NULL,NULL),
      ('${id(108)}','${a}','${id(21)}','Earlier','QUOTED','${prior}',NULL,NULL),
      ('${id(107)}','${a}','${id(21)}','Closed','WON','${skipped}',NULL,NULL),
      ('${id(106)}','${b}','${id(25)}','Second tenant','NEW','${leap}',NULL,NULL),
      ('${id(105)}','${a}','${id(21)}','Date only','NEGOTIATING','${skipped}',9223372036854775807,'EUR'),
      ('${id(104)}','${a}',NULL,'Unassigned','NEW','${skipped}',NULL,NULL),
      ('${id(103)}','${a}','${id(21)}','No date','NEW',NULL,0,'JPY'),
      ('${id(102)}','${a}','${id(22)}','Owner','NEW','${later}',NULL,NULL),
      ('${id(101)}','${a}','${id(21)}','Later','NEW','${later}',NULL,NULL);`)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

it('control: the stored DATE and existing due reader retain December 30 in both sessions', async () => {
  for (const zone of ['UTC', 'Pacific/Apia'] as const) {
    const { entry } = inZone(zone)
    const stored = await entry.asTenant({ tenantId: a, userId: rep, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query(
        `SELECT current_setting('TimeZone') AS zone,pg_typeof(next_follow_up_on)::text AS kind,
        next_follow_up_on=DATE '2011-12-30' AS same_day FROM deal WHERE tenant_id=$1 AND id=$2`,
        [a, id(105)],
      ),
    )
    expect(stored.rows).toStrictEqual([{ zone, kind: 'date', same_day: true }])
    expect(await listOwnDueDealFollowUpsInDb(entry, a, rep, skipped)).toStrictEqual([due(108, prior), due(105, skipped)])
    expect(await listOwnDueDealFollowUpsInDb(entry, a, rep, leap)).toStrictEqual([due(108, prior), due(105, skipped), due(101, later), due(111, leap)])
  }
})

it('control: UTC returns minimal fields, exact money strings and UUID pages in the current read-only member scope', async () => {
  const { entry, scopes } = inZone('UTC')
  const first = await listOwnDealEditBaselinesInDb(entry, a, rep, { limit: 2 })
  expect(first).toStrictEqual({ items: mine.slice(0, 2), nextCursor: id(103) })
  const second = await listOwnDealEditBaselinesInDb(entry, a, rep, { after: first.nextCursor, limit: 2 })
  expect(second).toStrictEqual({ items: mine.slice(2, 4), nextCursor: id(108) })
  const last = await listOwnDealEditBaselinesInDb(entry, a, rep, { after: second.nextCursor, limit: 2 })
  expect(last).toStrictEqual({ items: mine.slice(4), nextCursor: null })
  const scope = { tenantId: a, userId: rep, actor: 'MEMBER', readOnly: true }
  expect(scopes).toMatchObject([scope, scope, scope])
})

it('control: the Apia session preserves both adjacent dates, leap day, null and the normal tenant and ownership rules', async () => {
  const { entry } = inZone('Pacific/Apia')
  const page = await listOwnDealEditBaselinesInDb(entry, a, rep)
  expect(page.items.filter((row) => row.id !== id(105))).toStrictEqual(mine.filter((row) => row.id !== id(105)))
  expect(page.nextCursor).toBeNull()
  expect(await listOwnDealEditBaselinesInDb(entry, a, owner)).toStrictEqual({ items: [baseline(102, later)], nextCursor: null })
  expect(await listOwnDealEditBaselinesInDb(entry, b, rep)).toStrictEqual({ items: [baseline(106, leap)], nextCursor: null })
  for (const [tenant, user] of [
    [a, viewer],
    [a, paused],
    [b, owner],
  ] as const)
    await expect(listOwnDealEditBaselinesInDb(entry, tenant, user)).rejects.toMatchObject({ code: 'forbidden' })
})

it('preserves 2011-12-30 in the edit baseline even though Pacific/Apia skipped that local midnight', async () => {
  const { entry } = inZone('Pacific/Apia')
  const first = await listOwnDealEditBaselinesInDb(entry, a, rep, { limit: 2 })
  expect(first).toStrictEqual({ items: mine.slice(0, 2), nextCursor: id(103) })
  const next = await listOwnDealEditBaselinesInDb(entry, a, rep, { after: first.nextCursor, limit: 2 })
  const same = (await listOwnDueDealFollowUpsInDb(entry, a, rep, skipped)).find((row) => row.id === id(105))
  expect(same).toStrictEqual(due(105, skipped))
  expect(next.items[0]?.expectedNextFollowUpOn).toBe(same?.expectedNextFollowUpOn)
  expect(next).toStrictEqual({ items: mine.slice(2, 4), nextCursor: id(108) })
  expect(await listOwnDealEditBaselinesInDb(entry, a, rep)).toStrictEqual({ items: mine, nextCursor: null })
})
