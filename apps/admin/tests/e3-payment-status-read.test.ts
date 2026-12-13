// HTTP 入口只替换会话与数据库连接。隔离库全部迁移；没有真实单据、支付链接或支付机构调用。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const id = (kind: number, n: number) => `e300000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenant = (n: number) => id(1, n)
const user = (n: number) => id(2, n)
const requestId = (n: number) => id(3, n)
const quote = (n: number) => id(4, n)
const plan = (n: number) => id(5, n)
const link = (n: number) => id(6, n)
const connection = id(7, 1)
const big = '9007199254740993'
let t: TestDb

async function read(key: string) {
  const path = '../src/app/api/payment-requests/[requestId]/status/route'
  const { GET } = (await import(path)) as { GET: (req: Request, ctx: { params: Promise<{ requestId: string }> }) => Promise<Response> }
  return GET(new Request(`http://localhost/api/payment-requests/${key}/status`), { params: Promise.resolve({ requestId: key }) })
}

function login(tn: number, un: number) {
  currentSession.mockResolvedValue({ tenantId: tenant(tn), userId: user(un) })
}

function privateResponse(response: Response, status: number) {
  expect(response.status).toBe(status)
  expect(response.headers.get('cache-control')).toMatch(/\bprivate\b/i)
  expect(response.headers.get('cache-control')).toMatch(/\bno-store\b/i)
}

// 不建收款账户。离线路径只登记保留域名 .invalid 上的合成占位符，不访问任何地址。
function seedPlan(n: number, milestones: string, total: string) {
  return `
    SET ROLE app_user;
    SET app.tenant_id = '${tenant(n)}';
    SET app.user_id = '${user(n)}';
    INSERT INTO payment_link (id,tenant_id,kind,label,url,created_by)
      VALUES ('${link(n)}','${tenant(n)}','URL','Fixture','https://status-fixture.invalid/','${user(n)}');
    INSERT INTO quote (id,tenant_id,kind,currency) VALUES ('${quote(n)}','${tenant(n)}','QUOTE','USD');
    INSERT INTO quote_line (tenant_id,quote_id,description,quantity,unit_price_minor,price_source)
      VALUES ('${tenant(n)}','${quote(n)}','Fixture',1,${total},'MANUAL');
    UPDATE quote SET status='SENT', approved_by='${user(n)}',valid_until=now()+interval '1 day',
      public_token_hash=sha256(convert_to('fixture-status-${n}','UTF8')) WHERE id='${quote(n)}';
    INSERT INTO quote_version (tenant_id,quote_id,document) VALUES ('${tenant(n)}','${quote(n)}','{}');
    INSERT INTO payment_plan (id,tenant_id,quote_id,currency,total_minor,milestones)
      VALUES ('${plan(n)}','${tenant(n)}','${quote(n)}','USD',${total},'${milestones}');
    SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
    SET CONSTRAINTS quote_issued_has_version DEFERRED;
  `
}

function seedOffline(tn: number, rn: number, seq: number) {
  // now() 是本事务的起点；正常通过 INSERT 的未来时刻校验，提交后自然到期，无需篡改时间或禁用触发器。
  return `
    INSERT INTO payment_request (id,tenant_id,plan_id,quote_id,milestone_seq,method,payment_link_id,currency,expires_at,idempotency_key,note)
      VALUES ('${requestId(rn)}','${tenant(tn)}','${plan(tn)}','${quote(tn)}',${seq},'PAYMENT_LINK','${link(tn)}','USD',
              now()+interval '1 microsecond','fixture-offline-status-${rn}','Fixture metadata');`
}

function seedPsp(rn: number, seq: number) {
  return `
    INSERT INTO payment_request (id,tenant_id,plan_id,quote_id,milestone_seq,method,psp_connection_id,provider,currency,expires_at,idempotency_key)
      VALUES ('${requestId(rn)}','${tenant(1)}','${plan(1)}','${quote(1)}',${seq},'PSP','${connection}','PAYPAL','USD',
              now()+interval '1 day','fixture-psp-status-${rn}');`
}

beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
      ('${tenant(1)}','e3-status-first','Fixture A','示例甲','VN','lighting','1.0','ACTIVE'),
      ('${tenant(2)}','e3-status-second','Fixture B','示例乙','VN','lighting','1.0','ONBOARDING'),
      ('${tenant(3)}','e3-status-paused','Fixture C','示例丙','VN','lighting','1.0','SUSPENDED');
    INSERT INTO user_account (id,email,display_name)
      SELECT ('e3000002-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid, 'status' || n || '@example.invalid','Fixture ' || n
      FROM generate_series(1,9) AS n;
    INSERT INTO membership (tenant_id,user_id,role,status,suspended_at) VALUES
      ('${tenant(1)}','${user(1)}','OWNER','ACTIVE',NULL),
      ('${tenant(2)}','${user(2)}','OWNER','ACTIVE',NULL),
      ('${tenant(1)}','${user(3)}','FINANCE','ACTIVE',NULL),
      ('${tenant(1)}','${user(4)}','SALES','ACTIVE',NULL),
      ('${tenant(1)}','${user(5)}','ADMIN','ACTIVE',NULL),
      ('${tenant(1)}','${user(6)}','VIEWER','ACTIVE',NULL),
      ('${tenant(1)}','${user(7)}','EDITOR','ACTIVE',NULL),
      ('${tenant(1)}','${user(8)}','ADMIN','SUSPENDED',now()),
      ('${tenant(3)}','${user(9)}','OWNER','ACTIVE',NULL);
    INSERT INTO payment_link_domain (host,provider_label) VALUES ('status-fixture.invalid','Fixture');
    ${seedPlan(2, '[{"seq":1,"kind":"CUSTOM","label":"Fixture","amount_minor":11}]', '11')}
    ${seedOffline(2, 4, 1)}
    ${seedPlan(
      1,
      `[{"seq":1,"kind":"SAMPLE_FEE","label":"Sample","amount_minor":3},
      {"seq":2,"kind":"DEPOSIT","label":"Deposit","amount_minor":11},
      {"seq":3,"kind":"BALANCE","label":"Balance","amount_minor":${big}}]`,
      (BigInt(big) + 14n).toString(),
    )}
    ${seedOffline(1, 3, 3)}
    INSERT INTO psp_connection (id,tenant_id,provider,adapter,connector_ref,connected_by)
      VALUES ('${connection}','${tenant(1)}','PAYPAL','HYPERSWITCH','fixture-reference','${user(1)}');
    SET ROLE app_platform;
    INSERT INTO psp_capability (tenant_id,psp_connection_id,capability,status) VALUES ('${tenant(1)}','${connection}','PAYMENTS','ACTIVE');
    SET ROLE app_user;
    ${seedPsp(1, 1)}
    SET ROLE app_platform;
    UPDATE payment_request SET status='SUCCEEDED' WHERE id='${requestId(1)}';
    SET ROLE app_user;
    UPDATE psp_connection SET mode='LIVE' WHERE id='${connection}';
    ${seedPsp(2, 2)}
    SET ROLE app_platform;
    UPDATE payment_request SET status='PROCESSING' WHERE id='${requestId(2)}';
    RESET ROLE;
    RESET app.tenant_id;
    RESET app.user_id;
  `)
}, 120_000)

afterAll(async () => {
  await t?.close()
})

beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset().mockResolvedValue(t.db)
})

async function snapshot(tn: number, rn: number) {
  return t.db.asTenant({ tenantId: tenant(tn), userId: user(tn), actor: 'MEMBER', readOnly: true }, async (tx) => {
    const r = await tx.query<{ expires_at: Date; status_changed_at: Date; updated_at: Date; status: string; events: number; entries: number }>(
      `SELECT expires_at,status_changed_at,updated_at,status,
       (SELECT count(*)::int FROM payment_event WHERE payment_request_id=$1) AS events,
       (SELECT count(*)::int FROM ledger_entry WHERE payment_request_id=$1) AS entries
       FROM payment_request WHERE tenant_id=$2 AND id=$1`,
      [requestId(rn), tenant(tn)],
    )
    const row = r.rows[0]
    if (!row) throw new Error('缺少本租户的测试记录')
    return row
  })
}

describe('E3 GET /api/payment-requests/[requestId]/status', () => {
  it('未登录不查询数据库', async () => {
    currentSession.mockResolvedValue(null)
    privateResponse(await read(requestId(1)), 401)
    expect(getDb).not.toHaveBeenCalled()
  })

  it.each([
    [1, 6],
    [1, 7],
    [1, 8],
    [1, 2],
    [3, 9],
  ])('拒绝无对应权限、归属关系或已停用的成员/商户 (%i,%i)', async (tn, un) => {
    login(tn, un)
    privateResponse(await read(requestId(3)), 403)
  })

  it('其他租户的请求与不存在的请求不可区分，入驻中的租户仍可读自己的请求', async () => {
    login(2, 2)
    const own = await read(requestId(4))
    privateResponse(own, 200)
    expect((await own.json()).paymentRequest.id).toBe(requestId(4))
    const absent = await read(requestId(99))
    const other = await read(requestId(3))
    privateResponse(absent, 404)
    privateResponse(other, 404)
    expect(await other.json()).toEqual(await absent.json())
  })

  it('已登录成员使用非 UUID 不会触发内部错误', async () => {
    login(1, 1)
    expect([400, 404]).toContain((await read('invalid')).status)
  })

  it.each([
    [1, 1, 1, 'SAMPLE_FEE', 'PSP', 'SUCCEEDED', '3', false],
    [5, 2, 2, 'DEPOSIT', 'PSP', 'PROCESSING', '11', true],
    [4, 3, 3, 'BALANCE', 'PAYMENT_LINK', 'PENDING', big, null],
    [3, 3, 3, 'BALANCE', 'PAYMENT_LINK', 'PENDING', big, null],
  ] as const)('角色成员 %i 读取请求 %i：只读精确投影，保留三态模式、已存状态和精确金额', async (un, rn, seq, kind, method, status, amount, live) => {
    login(1, un)
    const before = await snapshot(1, rn)
    if (rn === 3) expect(before.expires_at.getTime()).toBeLessThan(Date.now())
    const response = await read(requestId(rn))
    privateResponse(response, 200)
    expect(await response.json()).toEqual({
      paymentRequest: {
        id: requestId(rn),
        milestoneSequence: seq,
        milestoneKind: kind,
        method,
        status,
        currency: 'USD',
        amountMinor: amount,
        livemode: live,
        expiresAt: before.expires_at.toISOString(),
        statusChangedAt: before.status_changed_at.toISOString(),
      },
    })
    expect(await snapshot(1, rn)).toEqual(before)
  })
})
