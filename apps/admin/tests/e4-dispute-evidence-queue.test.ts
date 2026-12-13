// 真实 HTTP GET + 全部迁移；只在隔离库准备合成状态。不接支付机构，不传证据，不发生支付。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const key = (k: number, n: number) => `e400000${k}-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenant = (n: number) => key(1, n),
  user = (n: number) => key(2, n),
  quote = (n: number) => key(3, n),
  plan = (n: number) => key(4, n),
  connection = (n: number) => key(5, n),
  request = (n: number) => key(6, n),
  dispute = (n: number) => key(7, n)
const past = '2020-01-01T08:09:10.123Z',
  future = '2099-01-02T03:04:05.789Z'
const defaults = ['PROFORMA_INVOICE', 'COMMUNICATION', 'DELIVERY_PROOF'].map((item) => ({ item, status: 'MISSING' }))
const custom = [
  { item: 'OTHER', status: 'READY' },
  { item: 'COMMUNICATION', status: 'MISSING' },
  { item: 'OTHER', status: 'MISSING' },
  { item: 'OTHER', status: 'READY' },
]
let t: TestDb

function login(tn: number, un = tn) {
  currentSession.mockResolvedValue({ tenantId: tenant(tn), userId: user(un) })
}
async function read(query = '') {
  const path = '../src/app/api/merchant/disputes/evidence-queue/route'
  const { GET } = (await import(path)) as { GET: (req: Request) => Promise<Response> }
  return GET(new Request(`http://localhost/api/merchant/disputes/evidence-queue${query}`))
}
function check(r: Response, status: number) {
  expect(r.status).toBe(status)
  const h = r.headers.get('cache-control')
  expect(h).toMatch(/\bprivate\b/i)
  expect(h).toMatch(/\bno-store\b/i)
}
const item = (n: number, evidenceDueAt: string | null, checklist = defaults) => ({ id: dispute(n), status: 'OPEN', evidenceDueAt, checklist })

// 为组合外键准备最小依赖。仅登记合成测试连接；保持 TEST，不生成实际凭据、链接、支付、回调或单据。
function preparation(n: number) {
  return `
    SET ROLE app_user;
    SET app.tenant_id='${tenant(n)}'; SET app.user_id='${user(n)}';
    INSERT INTO quote(id,tenant_id,kind,currency) VALUES ('${quote(n)}','${tenant(n)}','QUOTE','USD');
    INSERT INTO quote_line(tenant_id,quote_id,description,quantity,unit_price_minor,price_source)
      VALUES ('${tenant(n)}','${quote(n)}','Fixture',1,100,'MANUAL');
    UPDATE quote SET status='SENT',approved_by='${user(n)}',valid_until=now()+interval '1 day',
      public_token_hash=sha256(convert_to('e4-queue-fixture-${n}','UTF8')) WHERE id='${quote(n)}';
    INSERT INTO quote_version(tenant_id,quote_id,document) VALUES ('${tenant(n)}','${quote(n)}','{}');
    SET CONSTRAINTS quote_issued_has_version IMMEDIATE; SET CONSTRAINTS quote_issued_has_version DEFERRED;
    INSERT INTO payment_plan(id,tenant_id,quote_id,currency,total_minor,milestones) VALUES
      ('${plan(n)}','${tenant(n)}','${quote(n)}','USD',100,'[{"seq":1,"kind":"CUSTOM","label":"Fixture","amount_minor":100}]');
    INSERT INTO psp_connection(id,tenant_id,provider,adapter,connector_ref,connected_by) VALUES
      ('${connection(n)}','${tenant(n)}','PAYPAL','HYPERSWITCH','fixture-${n}','${user(n)}');
    SET ROLE app_platform;
    INSERT INTO psp_capability(tenant_id,psp_connection_id,capability,status) VALUES ('${tenant(n)}','${connection(n)}','PAYMENTS','ACTIVE');
    SET ROLE app_user;
    INSERT INTO payment_request(id,tenant_id,plan_id,quote_id,milestone_seq,method,psp_connection_id,provider,currency,expires_at,idempotency_key)
      VALUES ('${request(n)}','${tenant(n)}','${plan(n)}','${quote(n)}',1,'PSP','${connection(n)}','PAYPAL','USD',now()+interval '1 day','fixture-e4-queue-${n}');
    SET ROLE app_platform;
    UPDATE payment_request SET status='SUCCEEDED' WHERE id='${request(n)}';
    RESET ROLE;RESET app.tenant_id;RESET app.user_id;
  `
}
async function state() {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT ARRAY(SELECT concat(id,':',xmin::text) FROM dispute ORDER BY id) AS disputes,
      ARRAY(SELECT concat(id,':',xmin::text) FROM payment_request ORDER BY id) AS requests,
      (SELECT count(*)::int FROM ledger_entry) AS ledger_entries,(SELECT count(*)::int FROM payment_event) AS events,
      (SELECT count(*)::int FROM refund) AS refunds,(SELECT count(*)::int FROM workflow_run) AS runs`)
    ).rows
  })
}

beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
      SELECT ('e4000001-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,'e4-queue-' || n,'Fixture','示例','VN','lighting','1.0',
        (ARRAY['ACTIVE','ONBOARDING','ACTIVE','SUSPENDED'])[n] FROM generate_series(1,4) AS n;
    INSERT INTO user_account(id,email,display_name) SELECT ('e4000002-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,'e4-queue-' || n || '@example.invalid','Fixture'
      FROM generate_series(1,10) AS n;
    INSERT INTO membership(tenant_id,user_id,role,status)
      SELECT ('e4000001-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,('e4000002-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,'OWNER','ACTIVE'
      FROM generate_series(1,4) AS n;
    INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES
      ('${tenant(1)}','${user(5)}','FINANCE','ACTIVE',NULL),('${tenant(1)}','${user(6)}','ADMIN','ACTIVE',NULL),
      ('${tenant(1)}','${user(7)}','EDITOR','ACTIVE',NULL),('${tenant(1)}','${user(8)}','SALES','ACTIVE',NULL),
      ('${tenant(1)}','${user(9)}','VIEWER','ACTIVE',NULL),('${tenant(1)}','${user(10)}','FINANCE','SUSPENDED',now());
    ${preparation(1)} ${preparation(2)}
  `)
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const checklist = JSON.stringify(custom.map((entry) => ({ ...entry, ref: 'fixture-internal-ref', note: 'fixture-private-note' })))
    for (const n of [...Array.from({ length: 26 }, (_, i) => 26 - i), ...Array.from({ length: 20 }, (_, i) => 120 - i)]) {
      const tn = n < 100 ? 1 : 2
      const due = n >= 100 || n <= 4 ? null : n === 23 || n >= 25 ? past : future
      await tx.query(
        `INSERT INTO dispute(id,tenant_id,payment_request_id,provider,provider_dispute_id,currency,amount_minor,reason_code,evidence_due_at,
          evidence_checklist,opened_at) VALUES ($1,$2,$3,'PAYPAL',$4,'USD',1,'fixture-reason',$5,$6::jsonb,'2019-01-01T00:00:00Z')`,
        [dispute(n), tenant(tn), request(tn), `fixture-external-${n}`, due, n === 23 ? checklist : '[]'],
      )
    }
    await tx.query("UPDATE dispute SET status='SUBMITTED',submitted_by=$1 WHERE id=$2", [user(1), dispute(24)])
    await tx.query("UPDATE dispute SET status='WON' WHERE id=$1", [dispute(25)])
    await tx.query("UPDATE dispute SET status='LOST' WHERE id=$1", [dispute(26)])
  })
}, 120_000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset().mockResolvedValue(t.db)
  login(1)
})

describe('E4 GET 商户待整理争议证据队列', () => {
  it('未登录不查库', async () => {
    currentSession.mockResolvedValue(null)
    check(await read(), 401)
    expect(getDb).not.toHaveBeenCalled()
  })
  it.each([
    [1, 6],
    [1, 7],
    [1, 8],
    [1, 9],
    [1, 10],
    [1, 2],
    [4, 4],
  ])('不具有实际权限或租户/成员无效时拒绝访问 (%i,%i)', async (tn, un) => {
    login(tn, un)
    check(await read(), 403)
  })
  it('财务仅看本租户 OPEN 前 20 个，保留过期的截止日、重复项及顺序；先按日期、再按 ID、空日期最后', async () => {
    login(1, 5)
    const before = await state()
    const expected = { items: [item(23, past, custom), ...Array.from({ length: 18 }, (_, i) => item(5 + i, future)), item(1, null)], hasMore: true }
    for (let i = 0; i < 2; i++) {
      const r = await read()
      check(r, 200)
      expect(await r.json()).toEqual(expected)
    }
    expect(await state()).toEqual(before)
  })
  it('入驻中所有者的 20 条空截止日均原样返回，严格按 ID，并且恰好 20 不算还有结果', async () => {
    login(2)
    const r = await read()
    check(r, 200)
    expect(await r.json()).toEqual({ items: Array.from({ length: 20 }, (_, i) => item(101 + i, null)), hasMore: false })
  })
  it('没有争议记录的本租户返回空队列，不用其他租户的争议补充', async () => {
    login(3)
    const r = await read()
    check(r, 200)
    expect(await r.json()).toEqual({ items: [], hasMore: false })
  })
  it('不可通过租户/记录参数读取别人的清单', async () => {
    login(3)
    const r = await read(`?tenantId=${tenant(1)}&disputeId=${dispute(23)}`)
    if (r.status === 400) {
      check(r, 400)
      return
    }
    check(r, 200)
    expect(await r.json()).toEqual({ items: [], hasMore: false })
  })
})
