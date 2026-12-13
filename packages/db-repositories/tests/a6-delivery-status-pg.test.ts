// A6-14 独立验收；只用已迁移 PGlite、虚构的租户、成员、渠道回执。
import type { Db } from '@platform/db'
import { createTestDb, loadTestMigrations, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createNotificationDeliveryReader } from '@platform/db-repositories/notification-delivery-reader'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [ta, tb, alice, bob, erin, notice, other, empty, first, second] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(id) as [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
]
let fixture: TestDb
beforeAll(async () => {
  vi.stubEnv('PLATFORM_DB_ONLY_RANGE', '0001-0154')
  const files = loadTestMigrations()
  vi.unstubAllEnvs()
  fixture = await createTestDb({ files, cache: true })
  await fixture.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
      ('${ta}','a6-trace-a','A','A','MY','lighting','1.0'),('${tb}','a6-trace-b','B','B','SG','lighting','1.0');
    INSERT INTO user_account (id,email,display_name) VALUES ('${alice}','alice@example.test','Alice'),('${bob}','bob@example.test','Bob'),('${erin}','erin@example.test','Erin');
    INSERT INTO membership (tenant_id,user_id,role) VALUES ('${ta}','${alice}','SALES'),('${ta}','${bob}','OWNER'),('${tb}','${erin}','OWNER');
    INSERT INTO notification(id,tenant_id,user_id,template_key,payload,dedupe_key) VALUES
      ('${notice}','${ta}','${alice}','a6.fixture','{"private":"do-not-expose"}','one'),
      ('${other}','${ta}','${bob}','a6.fixture','{}','two'),('${empty}','${ta}','${alice}','a6.fixture','{}','three');
    INSERT INTO notification_delivery(id,tenant_id,notification_id,channel,idempotency_key,provider,provider_message_id)
      VALUES ('${first}','${ta}','${notice}','TELEGRAM','internal-a','private_source','provider-id-a');
    UPDATE notification_delivery SET status='FAILED', failed_at='2026-12-01T10:00:00Z',attempts=2,error_code='provider-detail',error='synthetic-sensitive-error' WHERE id='${first}';
    INSERT INTO notification_delivery(id,tenant_id,notification_id,channel,fallback_of_id,idempotency_key)
      VALUES ('${second}','${ta}','${notice}','EMAIL','${first}','internal-b');
    UPDATE notification_delivery SET status='DELIVERED',attempts=1,sent_at='2026-12-01T11:00:00Z',delivered_at='2026-12-01T11:02:00Z' WHERE id='${second}';
    RESET ROLE;
  `)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

describe('A6-14 member-visible delivery receipts', () => {
  it('exposes only the personal receipt, its fallback relationship and normalized timestamps', async () => {
    const calls: unknown[] = []
    const guarded: Db = {
      ...fixture.db,
      asTenant(ctx, fn) {
        calls.push(ctx)
        return fixture.db.asTenant(ctx, fn)
      },
      asPlatform: async () => {
        throw new Error('member reader may not elevate')
      },
      asSystem: async () => {
        throw new Error('member reader may not elevate')
      },
    }
    const reader = createNotificationDeliveryReader(guarded)
    const input = { tenantId: ta, userId: alice, notificationId: notice }
    const result = await reader.listForMember(input)
    expect(result).toEqual([
      {
        id: first,
        channel: 'TELEGRAM',
        status: 'FAILED',
        attempts: 2,
        fallbackOfId: null,
        sentAt: null,
        deliveredAt: null,
        failedAt: '2026-12-01T10:00:00.000Z',
      },
      {
        id: second,
        channel: 'EMAIL',
        status: 'DELIVERED',
        attempts: 1,
        fallbackOfId: first,
        sentAt: '2026-12-01T11:00:00.000Z',
        deliveredAt: '2026-12-01T11:02:00.000Z',
        failedAt: null,
      },
    ])
    expect(await reader.listForMember(input)).toEqual(result)
    expect(calls.length).toBeGreaterThan(0)
    for (const ctx of calls) expect(ctx).toMatchObject({ tenantId: ta, userId: alice, actor: 'MEMBER', readOnly: true })
  })
  it('does not give owners, other tenants or unrelated members access to someone else’s delivery', async () => {
    const reader = createNotificationDeliveryReader(fixture.db)
    expect(await reader.listForMember({ tenantId: ta, userId: bob, notificationId: notice })).toEqual([])
    expect(await reader.listForMember({ tenantId: tb, userId: erin, notificationId: notice })).toEqual([])
    expect(await reader.listForMember({ tenantId: ta, userId: alice, notificationId: empty })).toEqual([])
    await expect(reader.listForMember({ tenantId: ta, userId: erin, notificationId: notice }).catch(() => [])).resolves.toEqual([])
  })
})
