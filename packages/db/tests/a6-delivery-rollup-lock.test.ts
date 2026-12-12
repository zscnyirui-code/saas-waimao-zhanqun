import { setTimeout as delay } from 'node:timers/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Queryable } from '../src/driver.ts'
import { createTestDb, type TestDb, testRange } from '../src/testing.ts'

const tenant = 'aaaaaaaa-0000-4000-8000-000000000001'
const member = 'bbbbbbbb-0000-4000-8000-000000000002'
const note = 'cccccccc-0000-4000-8000-000000000003'
const ctx = { tenantId: tenant, userId: null, actor: 'SYSTEM' } as const
let t: TestDb

function latch<T>() {
  let release: (value: T) => void = () => {
    throw new Error('uninitialized latch')
  }
  const promise = new Promise<T>((resolve) => {
    release = resolve
  })
  return { promise, resolve: release }
}

// No sleeps to guess which callback holds the lock: release the first commit only when the server confirms the second is waiting.
async function waitForBlockedWriter(pid: number) {
  const timeout = Date.now() + 5_000
  while (Date.now() < timeout) {
    const { rows } = await t.admin.query<{ blocked: boolean }>('SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked', [pid])
    if (rows[0]?.blocked) return
    await delay(10)
  }
  throw new Error('Second delivery did not block on the first')
}

describe.skipIf(testRange() !== null)('A6-06: aggregate all channel receipts for a notification', () => {
  beforeAll(async () => {
    t = await createTestDb()
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version)
        VALUES ('${tenant}','a6-rollup','Rollup Test','测试','MY','lighting','1.0');
      INSERT INTO user_account (id,email,display_name) VALUES ('${member}','rollup@example.test','A');
      INSERT INTO membership (tenant_id,user_id,role) VALUES ('${tenant}','${member}','OWNER');
      INSERT INTO notification (id,tenant_id,user_id,template_key,payload,dedupe_key)
        VALUES ('${note}','${tenant}','${member}','site.published','{}','a6-rollup');
      INSERT INTO notification_delivery (tenant_id,notification_id,channel,idempotency_key) VALUES
        ('${tenant}','${note}','EMAIL','first'), ('${tenant}','${note}','TELEGRAM','second');
      RESET ROLE;`)
  }, 60_000)
  afterAll(async () => {
    if (t) await t.close()
  })

  it('preserves confirmed delivery and the earliest send when a different channel reports SENT', async () => {
    const update = (tx: Queryable, key: string, status: string) =>
      tx.query('UPDATE notification_delivery SET status=$1, sent_at=clock_timestamp() WHERE tenant_id=$2::uuid AND idempotency_key=$3', [status, tenant, key])
    if (t.engine === 'real') {
      const firstReady = latch<void>()
      const release = latch<void>()
      const secondPid = latch<number>()
      // Observe both promises immediately; propagate errors even if the expected lock point is never reached.
      const first = t.db.asTenant(ctx, async (tx) => {
        await update(tx, 'first', 'DELIVERED')
        firstReady.resolve()
        await release.promise
      })
      let second: Promise<void> | undefined
      try {
        await Promise.race([firstReady.promise, first])
        second = t.db.asTenant(ctx, async (tx) => {
          await tx.query("SET LOCAL statement_timeout = '8s'")
          const { rows } = await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
          const pid = rows[0]?.pid
          if (!pid) throw new Error('No backend PID for second writer')
          secondPid.resolve(pid)
          await update(tx, 'second', 'SENT')
        })
        await Promise.race([secondPid.promise.then(waitForBlockedWriter), second])
      } finally {
        release.resolve()
        await Promise.all([first, second])
      }
    } else {
      // PGlite and bridge share a single serial session; they verify the same result, not concurrency.
      await t.db.asTenant(ctx, (tx) => update(tx, 'first', 'DELIVERED'))
      await t.db.asTenant(ctx, (tx) => update(tx, 'second', 'SENT'))
    }
    const row = await t.db.asTenant(
      ctx,
      async (tx) =>
        (
          await tx.query<{ status: string; earliest: boolean }>(
            `SELECT n.status, n.sent_at = (SELECT min(d.sent_at) FROM notification_delivery d
         WHERE d.tenant_id=n.tenant_id AND d.notification_id=n.id) AS earliest
         FROM notification n WHERE n.tenant_id=$1::uuid AND n.id=$2::uuid`,
            [tenant, note],
          )
        ).rows[0],
    )
    expect(row).toEqual({ status: 'DELIVERED', earliest: true })
  }, 20_000)
})
