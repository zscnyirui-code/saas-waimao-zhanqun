// E2-10 / E3-06 / E4：同一 TEST 记录的三个读入口。状态仅由隔离库夹具推进，绝不调用支付机构。
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { readRecordedSandboxSuccess } from '@platform/db-repositories/payment-sandbox-evidence'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as evidenceQueue } from '../src/app/api/merchant/disputes/evidence-queue/route'
import { GET as paymentStatus } from '../src/app/api/payment-requests/[requestId]/status/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const tenantId = randomUUID()
const userId = randomUUID()
const connectionId = randomUUID()
const quoteId = randomUUID()
const planId = randomUUID()
const requestId = randomUUID()
const disputeId = randomUUID()

async function seed(t: TestDb) {
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
      VALUES ('${tenantId}','qa-dispute','Fixture','示例','MY','lighting','1.0','ACTIVE');
    INSERT INTO user_account(id,email,display_name) VALUES ('${userId}','qa@example.invalid','Fixture');
    INSERT INTO membership(tenant_id,user_id,role) VALUES ('${tenantId}','${userId}','OWNER');
    SET ROLE app_user;
    SET app.tenant_id = '${tenantId}'; SET app.user_id = '${userId}';
    INSERT INTO psp_connection(id,tenant_id,provider,adapter,connector_ref,connected_by)
      VALUES ('${connectionId}','${tenantId}','PAYPAL','HYPERSWITCH','fixture-only','${userId}');
    INSERT INTO quote(id,tenant_id,kind,currency) VALUES ('${quoteId}','${tenantId}','PROFORMA','USD');
    INSERT INTO quote_line(tenant_id,quote_id,description,quantity,unit_price_minor,price_source)
      VALUES ('${tenantId}','${quoteId}','Fixture',1,100,'MANUAL');
    UPDATE quote SET status='SENT',approved_by='${userId}',valid_until=now()+interval '7 days',
      public_token_hash=sha256(convert_to(id::text,'UTF8')) WHERE id='${quoteId}';
    INSERT INTO quote_version(tenant_id,quote_id,document) VALUES ('${tenantId}','${quoteId}','{}');
    SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
    INSERT INTO payment_plan(id,tenant_id,quote_id,currency,total_minor,milestones)
      VALUES ('${planId}','${tenantId}','${quoteId}','USD',100,'[{"seq":1,"kind":"CUSTOM","label":"Fixture","amount_minor":100}]');
    SET ROLE app_platform;
    INSERT INTO psp_capability(tenant_id,psp_connection_id,capability,status)
      VALUES ('${tenantId}','${connectionId}','PAYMENTS','ACTIVE');
    INSERT INTO payment_request(id,tenant_id,plan_id,quote_id,milestone_seq,method,psp_connection_id,provider,currency,expires_at,idempotency_key)
      VALUES ('${requestId}','${tenantId}','${planId}','${quoteId}',1,'PSP','${connectionId}','PAYPAL','USD',now()+interval '1 day','fixture-composition-only');
    RESET ROLE; RESET app.tenant_id; RESET app.user_id;
  `)
}

// xmin 也能发现把同样的值写回原行的操作；不能只比两次响应。
async function snapshot(t: TestDb) {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const { rows } = await tx.query(`SELECT
      (SELECT mode FROM psp_connection WHERE id='${connectionId}') AS mode,
      (SELECT xmin::text FROM psp_connection WHERE id='${connectionId}') AS connection_version,
      (SELECT xmin::text FROM payment_request WHERE id='${requestId}') AS request_version,
      (SELECT xmin::text FROM dispute WHERE id='${disputeId}') AS dispute_version,
      (SELECT count(*)::int FROM payment_event) AS events,
      (SELECT count(*)::int FROM refund) AS refunds,
      (SELECT count(*)::int FROM ledger_entry) AS entries,
      (SELECT count(*)::int FROM workflow_run) AS workflows`)
    return rows[0]
  })
}

async function privateJson(response: Response) {
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toMatch(/\bprivate\b/i)
  expect(response.headers.get('cache-control')).toMatch(/\bno-store\b/i)
  return response.json()
}

it('同一 TEST 请求：沙箱记录按当前状态判定，商户状态随单据更新，待举证队列只展示 OPEN，重读无写入', async () => {
  const t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    await seed(t)
    currentSession.mockResolvedValue({ tenantId, userId })
    getDb.mockResolvedValue(createEntryDb(t.appDriver, 'admin'))
    const worker = createEntryDb(t.appDriver, 'worker')
    const read = async () => ({
      sandbox: await readRecordedSandboxSuccess(worker, { tenantId, connectionId }),
      merchant: await privateJson(
        await paymentStatus(new Request(`https://example.invalid/api/payment-requests/${requestId}/status`), {
          params: Promise.resolve({ requestId }),
        }),
      ),
      queue: await privateJson(await evidenceQueue(new Request('https://example.invalid/api/merchant/disputes/evidence-queue'))),
    })
    const open = {
      id: disputeId,
      status: 'OPEN',
      evidenceDueAt: null,
      checklist: ['PROFORMA_INVOICE', 'COMMUNICATION', 'DELIVERY_PROOF'].map((item) => ({ item, status: 'MISSING' })),
    }

    async function check(status: 'PENDING' | 'SUCCEEDED' | 'DISPUTED' | 'REFUNDED', hasRecordedSandboxSuccess: boolean) {
      const before = await snapshot(t)
      expect(before).toMatchObject({ mode: 'TEST', events: 0, refunds: 0, entries: 0, workflows: 0 })
      const result = await read()
      expect(result.sandbox).toEqual({ hasRecordedSandboxSuccess })
      expect(result.merchant).toMatchObject({ paymentRequest: { id: requestId, status, livemode: false, amountMinor: '100', currency: 'USD', method: 'PSP' } })
      expect(result.queue).toEqual({ items: status === 'DISPUTED' ? [open] : [], hasMore: false })
      expect(await read()).toEqual(result)
      expect(await snapshot(t)).toEqual(before)
    }

    await check('PENDING', false)
    await t.admin.exec(`SET ROLE app_platform;
      UPDATE payment_request SET status='SUCCEEDED' WHERE id='${requestId}'; RESET ROLE;`)
    await check('SUCCEEDED', true)
    await t.admin.exec(`SET ROLE app_platform;
      INSERT INTO dispute(id,tenant_id,payment_request_id,provider,provider_dispute_id,currency,amount_minor,opened_at)
        VALUES ('${disputeId}','${tenantId}','${requestId}','PAYPAL','fixture-dispute','USD',100,now());
      UPDATE payment_request SET status='DISPUTED' WHERE id='${requestId}'; RESET ROLE;`)
    await check('DISPUTED', false)
    await t.admin.exec(`SET ROLE app_platform;
      UPDATE dispute SET status='LOST' WHERE id='${disputeId}';
      UPDATE payment_request SET status='REFUNDED' WHERE id='${requestId}'; RESET ROLE;`)
    // 0620 仍认可 REFUNDED 这一沙箱记录；不代表资金到账、执行退款或获准切 LIVE。
    await check('REFUNDED', true)
  } finally {
    await t.close()
  }
}, 60000)
