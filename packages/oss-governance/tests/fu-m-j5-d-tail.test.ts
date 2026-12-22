// FU-M-J5-D-TAIL independent acceptance tests for L1-L7 (locked before implementation).
// L8 (scheduler wiring) is covered by packages/scheduler/tests/fu-m-j5-d-tail-scheduler.test.ts.
// Note: DB tests run on in-process PGlite (not real PostgreSQL; 未在真库验证).
// Note on L5: existing locked test packages/adapters/tests/fix-m-j5-d-retention-review.test.ts (C3)
// explicitly requires chatwoot openConversation replay after purge to return { deduplicated: true }
// and NOT recreate the purged conversation. That C3 contract is preserved pending owner decision on L5.

import { createAdapterSuite, createBuiltinSiteAnalyticsAdapter } from '@platform/adapters'
import { AppError } from '@platform/core'
import type { SystemCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createPgOssGovernanceService, J5_RETENTION_POLICY, resolveRetentionPolicy } from '../src/index.ts'

const STAFF = 'e5f00000-2222-4000-8000-000000000009'
const TEN = (n: number) => `e5f${String(n).padStart(5, '0')}-0000-4000-8000-0000000000e5`
const REQ = (n: number) => `a5f00000-4444-4000-8000-${String(n).padStart(12, '0')}`
const P = { staffId: STAFF, reason: 'FU-M-J5-D-TAIL L1-L7 独立验收核验' }
const DAY = 86_400_000

const SYS = (tenantId: string): SystemCtx => ({
  tenantId,
  workflowKey: 'j5.retention_tail_test',
  runId: `run-${tenantId.slice(0, 8)}`,
})

describe('FU-M-J5-D-TAIL: L1-L4 & L6 DB lifecycle guards (PGlite)', () => {
  let testDb: TestDb
  let gov: ReturnType<typeof createPgOssGovernanceService>
  let suite: ReturnType<typeof createAdapterSuite>

  beforeAll(async () => {
    testDb = await createTestDb({ engine: 'pglite' })
    suite = createAdapterSuite()
    gov = createPgOssGovernanceService({ db: testDb.db, suite })
    await gov.seedComponentRegistry(P)
    for (const n of [1, 2, 3, 4]) {
      const tid = TEN(n)
      await testDb.db.asSystem(SYS(tid), async (tx) => {
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
           VALUES ($1, $2, $3, $4, 'MY', 'lighting', '1.0') ON CONFLICT (id) DO NOTHING`,
          [tid, `tail-tenant-${n}`, `Tail Tenant ${n}`, `尾部测试租户 ${n}`],
        )
      })
    }
    await testDb.admin.exec(`SET ROLE app_platform;
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${STAFF}','tail-staff@platform.example','运维',now()) ON CONFLICT (id) DO NOTHING;
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}','OPERATIONS') ON CONFLICT (user_id) DO NOTHING;
      RESET ROLE;`)
  })

  afterAll(async () => {
    await testDb.close()
  })

  it('L1: deleteTenantSystems rejects when a tenant has an active PURGE step', async () => {
    const tenantId = TEN(1)
    const purgeReq = REQ(101)
    const delReq = REQ(102)
    await testDb.db.asSystem(SYS(tenantId), async (tx) => {
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key)
         VALUES ($1, $2, 'PURGE', 'chatwoot', $3) RETURNING id`,
        [tenantId, purgeReq, `pur:${tenantId}:${purgeReq}:chatwoot`],
      )
      await tx.query(`UPDATE provision_run SET status = 'RUNNING' WHERE id = $1`, [ins.rows[0]?.id])
    })

    await expect(gov.deleteTenantSystems(SYS(tenantId), { tenantId, requestId: delReq, reason: 'test L1' })).rejects.toSatisfy(
      (err: unknown) => err instanceof AppError && err.code === 'invalid_state',
    )
  })

  it('L2: exportTenantSystems aborts finalize (completed=false, no audit, records=null) if an active PURGE starts during export', async () => {
    const tenantId = TEN(2)
    const expReq = REQ(201)
    const purgeReq = REQ(202)
    const origExport = suite.analytics.exportTenantData.bind(suite.analytics)
    suite.analytics.exportTenantData = async (tid: string) => {
      if (tid === tenantId) {
        await testDb.db.asSystem(SYS(tenantId), async (tx) => {
          const ins = await tx.query<{ id: string }>(
            `INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key)
             VALUES ($1, $2, 'PURGE', 'umami', $3) RETURNING id`,
            [tenantId, purgeReq, `pur:${tenantId}:${purgeReq}:umami`],
          )
          await tx.query(`UPDATE provision_run SET status = 'RUNNING' WHERE id = $1`, [ins.rows[0]?.id])
        })
      }
      return origExport(tid)
    }

    try {
      const report = await gov.exportTenantSystems(SYS(tenantId), { tenantId, requestId: expReq, requestedBy: STAFF, reason: 'test L2' })
      expect(report.completed).toBe(false)
      for (const s of report.exportedSystems) {
        expect(s.records).toBeNull()
      }
      const auditCount = await testDb.db.asSystem(SYS(tenantId), async (tx) => {
        const r = await tx.query<{ c: number }>(
          `SELECT count(*)::int AS c FROM audit_log WHERE tenant_id = $1 AND action = 'j5.tenant.exported' AND metadata->>'requestId' = $2`,
          [tenantId, expReq],
        )
        return r.rows[0]?.c ?? 0
      })
      expect(auditCount).toBe(0)
    } finally {
      suite.analytics.exportTenantData = origExport
    }
  })

  it('L3: purgeExpiredTenantSystems throws AppError(conflict, { busy: true }) when same requestId has an active PURGE step', async () => {
    const tenantId = TEN(3)
    const purgeReq = REQ(301)
    await testDb.db.asSystem(SYS(tenantId), async (tx) => {
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key)
         VALUES ($1, $2, 'PURGE', 'chatwoot', $3) RETURNING id`,
        [tenantId, purgeReq, `pur:${tenantId}:${purgeReq}:chatwoot`],
      )
      await tx.query(`UPDATE provision_run SET status = 'RUNNING' WHERE id = $1`, [ins.rows[0]?.id])
    })

    await expect(gov.purgeExpiredTenantSystems(SYS(tenantId), { tenantId, requestId: purgeReq, requestedBy: STAFF })).rejects.toSatisfy(
      (err: unknown) => err instanceof AppError && err.code === 'conflict' && (err.details as Record<string, unknown> | undefined)?.busy === true,
    )
  })

  it('L4: purgeExpiredTenantSystems computes cutoff strictly in UTC even under non-UTC session TimeZone', async () => {
    const tenantId = TEN(4)
    const purgeReq = REQ(401)
    await testDb.db.asSystem(SYS(tenantId), async (tx) => {
      await tx.query(`SET LOCAL TimeZone = 'America/Los_Angeles'`)
    })
    const expectedUtc = await testDb.db.asSystem(SYS(tenantId), async (tx) => {
      const r = await tx.query<{ cutoff: string }>(
        `SELECT to_char(((now() AT TIME ZONE 'UTC') - make_interval(days => 90)), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS cutoff`,
      )
      return Date.parse(String(r.rows[0]?.cutoff))
    })

    const report = await gov.purgeExpiredTenantSystems(SYS(tenantId), { tenantId, requestId: purgeReq, requestedBy: STAFF })
    expect(report.completed).toBe(true)
    const chatwoot = report.purgedSystems.find((s) => s.system === 'chatwoot')
    expect(chatwoot).toBeTruthy()
    expect(chatwoot?.cutoff).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    expect(Math.abs(Date.parse(chatwoot?.cutoff ?? '') - expectedUtc)).toBeLessThan(60_000)
  })

  it('L6: resolveRetentionPolicy throws precondition_failed for unregistered system keys', () => {
    expect(resolveRetentionPolicy(J5_RETENTION_POLICY, 'logto')).toBeNull()
    expect(resolveRetentionPolicy(J5_RETENTION_POLICY, 'chatwoot')).toEqual({ days: 90, dataClass: '聊天记录' })
    expect(() => resolveRetentionPolicy(J5_RETENTION_POLICY, 'unknown-system-xyz')).toThrowError(AppError)
    try {
      resolveRetentionPolicy(J5_RETENTION_POLICY, 'unknown-system-xyz')
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      expect((err as AppError).code).toBe('precondition_failed')
    }
  })
})

describe('FU-M-J5-D-TAIL: L5 (C3 conflict documented) & L7 (umami) adapter semantics', () => {
  it('L5 (conflict with locked C3): preserves C3 tombstone semantics on chatwoot replay after purge', async () => {
    let clockMs = Date.parse('2026-01-01T00:00:00.000Z')
    const { inbox } = createAdapterSuite({ now: () => new Date(clockMs) })
    const tenantId = TEN(5)
    await inbox.provisionTenant(tenantId, 'prov-5')

    const first = await inbox.openConversation({
      tenantId,
      channel: 'WEB',
      buyerHandle: 'buyer-a',
      idempotencyKey: 'conv-key-1',
    })
    expect(first.deduplicated).toBe(false)

    clockMs += 120 * DAY
    const purged = await inbox.purgeExpiredTenantData(tenantId, new Date(clockMs - 90 * DAY))
    expect(purged.purgedCount).toBe(1)

    const replay = await inbox.openConversation({
      tenantId,
      channel: 'WEB',
      buyerHandle: 'buyer-a',
      idempotencyKey: 'conv-key-1',
    })
    expect(replay).toEqual({ conversationId: first.conversationId, deduplicated: true })
  })

  it('L7: umami does not double-count uniqueVisitors after purgeExpiredTenantData, and resets on full purgeTenantData', async () => {
    let clockMs = Date.parse('2025-01-01T00:00:00.000Z')
    const umami = createBuiltinSiteAnalyticsAdapter({ now: () => new Date(clockMs) })
    const tenantId = TEN(7)
    await umami.provisionTenant(tenantId, 'prov-7')

    await umami.recordPageView({ tenantId, siteId: 'site-1', pathname: '/', visitorDailyHash: 'visitor-hash-alpha' })
    const s1 = await umami.summarizeSite(tenantId, 'site-1')
    expect(s1).toEqual({ pageViews: 1, uniqueVisitors: 1 })

    clockMs += 400 * DAY
    const purged = await umami.purgeExpiredTenantData(tenantId, new Date(clockMs - 30 * DAY))
    expect(purged.purgedCount).toBe(1)

    // Returning visitor with same hash after raw view retention purge must NOT increment uniqueVisitors again
    await umami.recordPageView({ tenantId, siteId: 'site-1', pathname: '/pricing', visitorDailyHash: 'visitor-hash-alpha' })
    const s2 = await umami.summarizeSite(tenantId, 'site-1')
    expect(s2).toEqual({ pageViews: 2, uniqueVisitors: 1 })

    // Full purge resets everything
    await umami.purgeTenantData(tenantId)
    await umami.recordPageView({ tenantId, siteId: 'site-1', pathname: '/', visitorDailyHash: 'visitor-hash-alpha' })
    const s3 = await umami.summarizeSite(tenantId, 'site-1')
    expect(s3).toEqual({ pageViews: 1, uniqueVisitors: 1 })
  })
})
