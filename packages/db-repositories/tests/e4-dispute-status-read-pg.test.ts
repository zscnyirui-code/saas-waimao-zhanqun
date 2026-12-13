// Dot3 S2 · E4-04 / A2. Only synthetic TEST rows in PGlite. No PSP, evidence upload or money movement.
import type { Db, TenantCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const id = (n: number) => `e4040000-0000-4000-8000-${String(n).padStart(12, '0')}`
const active = id(1),
  onboarding = id(2),
  paused = id(3)
const owner = id(11),
  other = id(12),
  finance = id(14)
const overdue = id(101),
  progressing = id(102),
  direct = id(103),
  undated = id(104)
const past = '2021-06-01T15:16:17.123Z',
  future = '2099-06-01T15:16:17.456Z'
let fixture: TestDb
let db: Db

async function read(tenantId: string, userId: string, disputeId: string, connection = db) {
  const { getDisputeStatusInDb } = await import('@platform/db-repositories/dispute-status')
  return getDisputeStatusInDb(connection, tenantId, userId, disputeId)
}

// Build the 0610/0620 foreign-key chain using the same TEST-only setup as the OPEN queue.
function settledFixture(n: number) {
  const merchant = id(n),
    user = id(10 + n),
    quote = id(20 + n),
    plan = id(30 + n),
    connector = id(40 + n),
    request = id(50 + n)
  return `
    SET ROLE app_user;
    SET app.tenant_id='${merchant}'; SET app.user_id='${user}';
    INSERT INTO quote(id,tenant_id,kind,currency) VALUES ('${quote}','${merchant}','QUOTE','USD');
    INSERT INTO quote_line(tenant_id,quote_id,description,quantity,unit_price_minor,price_source)
      VALUES ('${merchant}','${quote}','Sample',1,100,'MANUAL');
    UPDATE quote SET status='SENT',approved_by='${user}',valid_until=now()+interval '1 day',
      public_token_hash=sha256(convert_to(id::text,'UTF8')) WHERE id='${quote}';
    INSERT INTO quote_version(tenant_id,quote_id,document) VALUES ('${merchant}','${quote}','{}');
    SET CONSTRAINTS quote_issued_has_version IMMEDIATE; SET CONSTRAINTS quote_issued_has_version DEFERRED;
    INSERT INTO payment_plan(id,tenant_id,quote_id,currency,total_minor,milestones)
      VALUES ('${plan}','${merchant}','${quote}','USD',100,'[{"seq":1,"kind":"CUSTOM","label":"Sample","amount_minor":100}]');
    INSERT INTO psp_connection(id,tenant_id,provider,adapter,connector_ref,connected_by)
      VALUES ('${connector}','${merchant}','PAYPAL','HYPERSWITCH','sample-status-${n}','${user}');
    SET ROLE app_platform;
    INSERT INTO psp_capability(tenant_id,psp_connection_id,capability,status)
      VALUES ('${merchant}','${connector}','PAYMENTS','ACTIVE');
    INSERT INTO payment_request(id,tenant_id,plan_id,quote_id,milestone_seq,method,psp_connection_id,provider,currency,expires_at,idempotency_key)
      VALUES ('${request}','${merchant}','${plan}','${quote}',1,'PSP','${connector}','PAYPAL','USD',now()+interval '1 day','sample-e4-status-${n}');
    UPDATE payment_request SET status='SUCCEEDED' WHERE id='${request}';
    RESET app.tenant_id; RESET app.user_id; RESET ROLE;
  `
}

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  db = createEntryDb(fixture.appDriver, 'admin')
  await fixture.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
      ('${active}','status-a','Vendor A','甲','VN','lighting','1.0','ACTIVE'),
      ('${onboarding}','status-b','Vendor B','乙','VN','lighting','1.0','ONBOARDING'),
      ('${paused}','status-c','Vendor C','丙','VN','lighting','1.0','SUSPENDED');
    INSERT INTO user_account(id,email,display_name) VALUES
      ${Array.from({ length: 9 }, (_, i) => `('${id(i + 11)}','status-${i}@example.invalid','Member ${i}')`).join(',')};
    INSERT INTO membership(tenant_id,user_id,role) VALUES
      ('${active}','${owner}','OWNER'), ('${onboarding}','${other}','OWNER'), ('${paused}','${id(13)}','OWNER'),
      ('${active}','${finance}','FINANCE'), ('${active}','${id(15)}','ADMIN'), ('${active}','${id(16)}','EDITOR'),
      ('${active}','${id(17)}','SALES'), ('${active}','${id(18)}','VIEWER'), ('${onboarding}','${finance}','VIEWER');
    INSERT INTO membership(tenant_id,user_id,role,status,suspended_at)
      VALUES ('${active}','${id(19)}','FINANCE','SUSPENDED',now());
    ${settledFixture(1)} ${settledFixture(2)}
    SET ROLE app_platform;
    INSERT INTO dispute(id,tenant_id,payment_request_id,provider,provider_dispute_id,currency,amount_minor,reason_code,evidence_due_at,opened_at) VALUES
      ('${overdue}','${active}','${id(51)}','PAYPAL','sample-one','USD',20,'sample','2021-06-01T23:16:17.123+08:00','2021-05-01T00:00:00Z'),
      ('${progressing}','${active}','${id(51)}','PAYPAL','sample-two','USD',30,'sample','${future}',now()),
      ('${direct}','${active}','${id(51)}','PAYPAL','sample-three','USD',40,'sample',NULL,now()),
      ('${undated}','${onboarding}','${id(52)}','PAYPAL','sample-four','USD',50,'sample',NULL,now());
    UPDATE dispute SET evidence_checklist='[{"item":"OTHER","status":"READY","ref":"test-ref","note":"test-note"}]' WHERE id='${overdue}';
    UPDATE dispute SET status='SUBMITTED',submitted_by='${owner}' WHERE id='${progressing}';
    UPDATE dispute SET status='LOST' WHERE id='${direct}';
    RESET ROLE;
  `)
}, 120_000)

afterAll(async () => {
  await fixture?.close()
})

async function snapshot() {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const result = await tx.query(`SELECT
      ARRAY(SELECT mode FROM psp_connection ORDER BY id) AS modes,
      ARRAY(SELECT xmin::text FROM dispute ORDER BY id) AS disputes,
      ARRAY(SELECT xmin::text FROM payment_request ORDER BY id) AS requests,
      (SELECT count(*)::int FROM payment_event) AS events, (SELECT count(*)::int FROM refund) AS refunds,
      (SELECT count(*)::int FROM ledger_entry) AS entries, (SELECT count(*)::int FROM workflow_run) AS runs`)
    return result.rows[0]
  })
}

const open = (disputeId: string, due: string | null) => ({
  id: disputeId,
  status: 'OPEN',
  evidenceDueAtIso: due,
  evidenceSubmittedAtIso: null,
  closedAtIso: null,
})

describe('E4 – stored status of a known dispute', () => {
  it('control: both synthetic connections remain TEST and 0630 supplies independent submission and closing stamps', async () => {
    expect(await snapshot()).toMatchObject({ modes: ['TEST', 'TEST'], events: 0, refunds: 0, entries: 0, runs: 0 })
    const result = await db.asTenant({ tenantId: active, userId: finance, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query(
        `SELECT status,evidence_submitted_at IS NOT NULL AS submitted,closed_at IS NOT NULL AS closed
       FROM dispute WHERE tenant_id=$1 ORDER BY id`,
        [active],
      ),
    )
    expect(result.rows).toStrictEqual([
      { status: 'OPEN', submitted: false, closed: false },
      expect.objectContaining({ submitted: true }),
      { status: 'LOST', submitted: false, closed: true },
    ])
  })

  it('keeps a past due date OPEN, exposing exactly five fields in one read-only MEMBER query', async () => {
    const scopes: TenantCtx[] = []
    let queries = 0
    const observed: Db = {
      ...db,
      asTenant(ctx, fn) {
        scopes.push(ctx)
        return db.asTenant(ctx, (tx) =>
          fn({
            ...tx,
            query<R>(sql: string, params?: readonly unknown[]) {
              queries++
              return tx.query<R>(sql, params)
            },
          }),
        )
      },
    }
    const before = await snapshot()
    expect(await read(active, finance, overdue, observed)).toStrictEqual(open(overdue, past))
    expect(scopes).toStrictEqual([expect.objectContaining({ tenantId: active, userId: finance, actor: 'MEMBER', readOnly: true })])
    expect(queries).toBe(1)
    expect(await read(active, owner, overdue)).toStrictEqual(open(overdue, past))
    expect(await snapshot()).toStrictEqual(before)
  })

  it('reports the original submission after the stored outcome changes from SUBMITTED to WON', async () => {
    const submitted = await db.asTenant({ tenantId: active, userId: owner, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ stamp: Date }>('SELECT evidence_submitted_at AS stamp FROM dispute WHERE id=$1', [progressing]),
    )
    const expected = { ...open(progressing, future), status: 'SUBMITTED', evidenceSubmittedAtIso: submitted.rows[0]?.stamp.toISOString() }
    expect(await read(active, finance, progressing)).toStrictEqual(expected)
    const closed = await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query<{ stamp: Date }>("UPDATE dispute SET status='WON' WHERE id=$1 RETURNING closed_at AS stamp", [progressing])
    })
    expect(await read(active, owner, progressing)).toStrictEqual({ ...expected, status: 'WON', closedAtIso: closed.rows[0]?.stamp.toISOString() })
  })

  it('does not invent evidence or a deadline for a direct OPEN to LOST decision', async () => {
    const lost = await db.asTenant({ tenantId: active, userId: finance, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ stamp: Date }>('SELECT closed_at AS stamp FROM dispute WHERE id=$1', [direct]),
    )
    expect(await read(active, finance, direct)).toStrictEqual({ ...open(direct, null), status: 'LOST', closedAtIso: lost.rows[0]?.stamp.toISOString() })
  })

  it('supports onboarding and a missing deadline, with null for any unavailable ID in an authorized scope', async () => {
    expect(await read(onboarding, other, undated)).toStrictEqual(open(undated, null))
    expect(await read(active, owner, undated)).toBeNull()
    expect(await read(onboarding, other, overdue)).toBeNull()
    expect(await read(active, finance, id(999))).toBeNull()
  })

  it('uses the current team’s active finance permission, distinguishing denial from a missing record', async () => {
    for (const user of [other, id(15), id(16), id(17), id(18), id(19)]) {
      await expect(read(active, user, overdue)).rejects.toMatchObject({ code: 'forbidden' })
    }
    await expect(read(onboarding, finance, undated)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(read(paused, id(13), id(999))).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('rejects malformed tenant, user or dispute UUIDs as invalid input', async () => {
    await expect(read('', owner, overdue)).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(read(active, 'not-a-member', overdue)).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(read(active, owner, 'not-a-dispute')).rejects.toMatchObject({ code: 'invalid_input' })
  })
})
