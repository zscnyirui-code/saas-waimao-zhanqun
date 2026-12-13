// I4-01 / I3-02. Synthetic daily counters only: no model, balance, subscription or vendor call.
// A fresh worker entry is used for each tenant SYSTEM read; it shares the isolated in-memory driver.
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb } from '@platform/db/testing'
import { expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createExtendedPgRepositories } from '../src/index.ts'

type Meter = 'PAGEVIEWS' | 'AI_COST_MICROS' | 'STORAGE_BYTES'
const feb = '2028-02-29'
const mar = '2028-03-01'
const bucket = (periodDate: string, meter: Meter, quantity: number) => ({ periodDate, meter, quantity })

it('跨月补录只累加原商户原日期：提交前中断同时回滚日用量和员工审计，确认回滚后重试一次', async () => {
  const t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const a = randomUUID()
    const b = randomUUID()
    const dayStaff = randomUUID()
    const nightStaff = randomUUID()
    await t.admin.execInTransaction(`SET LOCAL ROLE app_platform;
     INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
       ('${a}','meter-a','Fixture A','甲','MY','lighting','1.0','ACTIVE'),
       ('${b}','meter-b','Fixture B','乙','MY','lighting','1.0','ACTIVE');
     INSERT INTO user_account(id,email,display_name) VALUES
       ('${dayStaff}','day@example.test','Fixture Day'), ('${nightStaff}','night@example.test','Fixture Night');
     INSERT INTO staff_account(user_id,role) VALUES ('${dayStaff}','OPERATIONS'), ('${nightStaff}','OPERATIONS');`)

    const ops = createEntryDb(t.appDriver, 'ops')
    const write = createExtendedPgRepositories(ops).incrementUsageAndUpsertSubscriptionByPlatform
    const usage = (tenantId: string) => createExtendedPgRepositories(createEntryDb(t.appDriver, 'worker')).listTenantUsageRecordsFromDb(tenantId)
    const entries: Record<string, unknown>[] = []
    async function post(
      staffId: string,
      tenantId: string,
      reason: string,
      periodDate: string,
      meter: Meter,
      deltaQuantity: number,
      currentQuantity = deltaQuantity,
    ) {
      const data = { staffId, tenantId, reason, periodDate, meter, deltaQuantity }
      expect(await write(data)).toStrictEqual({ currentQuantity })
      entries.push({
        tenant_id: tenantId,
        actor_type: 'STAFF',
        actor_id: staffId,
        staff_id: staffId,
        access_reason: reason,
        action: 'metering.increment',
        target_type: 'USAGE_RECORD',
        target_id: tenantId,
        metadata: { meter, periodDate, deltaQuantity, currentQuantity, hasSubscriptionUpdate: false, reason },
      })
    }

    // Compare complete receipts independently of timestamps; transactions can share a timestamp.
    async function checkJournal() {
      const reader = createEntryDb(t.appDriver, 'ops')
      return reader.asPlatform({ staffId: dayStaff, reason: 'Reconcile local usage counters' }, async (tx) => {
        const { rows } = await tx.query<{ id: string } & Record<string, unknown>>(
          `SELECT id,tenant_id,actor_type,actor_id,staff_id,access_reason,action,target_type,target_id,metadata
          FROM audit_log WHERE tenant_id IN ($1,$2) ORDER BY id`,
          [a, b],
        )
        expect(rows).toHaveLength(entries.length)
        expect(new Set(rows.map((r) => r.id)).size).toBe(entries.length)
        for (const expected of entries) expect(rows).toContainEqual({ id: expect.any(String), ...expected })
        const subscriptions = await tx.query('SELECT tenant_id FROM subscription WHERE tenant_id IN ($1,$2)', [a, b])
        expect(subscriptions.rows).toEqual([])
        return rows
      })
    }

    expect(await usage(a)).toEqual([])
    expect(await usage(b)).toEqual([])
    await checkJournal()
    await post(dayStaff, a, 'A storage snapshot', feb, 'STORAGE_BYTES', 4_294_967_300)
    await post(dayStaff, b, 'B previous visits', feb, 'PAGEVIEWS', 31)
    await post(dayStaff, a, 'A previous visits', feb, 'PAGEVIEWS', 12)
    await post(dayStaff, b, 'B previous AI meter', feb, 'AI_COST_MICROS', 340)
    await post(nightStaff, a, 'A new month visits', mar, 'PAGEVIEWS', 5)
    await post(nightStaff, b, 'B new month storage', mar, 'STORAGE_BYTES', 8_192)
    await post(nightStaff, a, 'A new month AI meter', mar, 'AI_COST_MICROS', 711)
    await post(nightStaff, b, 'B new month visits', mar, 'PAGEVIEWS', 9)

    const expectedA = (previous: number) => [
      bucket(feb, 'PAGEVIEWS', previous),
      bucket(feb, 'STORAGE_BYTES', 4_294_967_300),
      bucket(mar, 'AI_COST_MICROS', 711),
      bucket(mar, 'PAGEVIEWS', 5),
    ]
    const expectedB = [bucket(feb, 'AI_COST_MICROS', 340), bucket(feb, 'PAGEVIEWS', 31), bucket(mar, 'PAGEVIEWS', 9), bucket(mar, 'STORAGE_BYTES', 8_192)]
    async function reconcile(previous: number) {
      expect(await usage(b)).toStrictEqual(expectedB)
      expect(await usage(a)).toStrictEqual(expectedA(previous))
      return checkJournal()
    }
    const before = await reconcile(12)
    const reason = 'A late February visits'
    const interrupted = new Error('fixture: stop before commit')
    // The real repository performs both writes. Observe both *inside* that transaction first.
    const stopBeforeCommit: Db = {
      ...ops,
      asPlatform(ctx, fn) {
        return ops.asPlatform(ctx, async (tx) => {
          await fn(tx)
          const result = await tx.query(
            `SELECT u.quantity::text AS total, l.metadata->>'currentQuantity' AS receipt
            FROM usage_record u JOIN audit_log l ON l.tenant_id=u.tenant_id
            WHERE u.tenant_id=$1 AND u.meter='PAGEVIEWS' AND u.period_date=$2::date
              AND l.action='metering.increment' AND l.access_reason=$3`,
            [a, feb, reason],
          )
          expect(result.rows).toStrictEqual([{ total: '19', receipt: '19' }])
          throw interrupted
        })
      },
    }
    await expect(
      createExtendedPgRepositories(stopBeforeCommit).incrementUsageAndUpsertSubscriptionByPlatform({
        tenantId: a,
        staffId: nightStaff,
        reason,
        periodDate: feb,
        meter: 'PAGEVIEWS',
        deltaQuantity: 7,
      }),
    ).rejects.toBe(interrupted)
    expect(await reconcile(12)).toStrictEqual(before)
    // Only retry a known rollback. Independent successful increments are additive, not idempotent.
    await post(nightStaff, a, reason, feb, 'PAGEVIEWS', 7, 19)
    const after = await reconcile(19)
    expect(after).toHaveLength(9)
    expect(after).toEqual(expect.arrayContaining(before))
    expect(await reconcile(19)).toStrictEqual(after)
  } finally {
    await t.close()
  }
}, 120_000)
