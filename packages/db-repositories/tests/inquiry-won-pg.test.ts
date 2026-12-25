// 1249 / D2-03: the inquiry of a quote moves to WON when the buyer accepts or the money is received, never for a pending link.
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { listCustomersInDb } from '../src/customer-list.ts'
import { acceptPublicQuoteInDb } from '../src/public-quote-respond.ts'

const uid = (n: number) => `b8f00000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = uid(1)
const TENANT_B = uid(2)
const OWNER_A = uid(3)
const OWNER_B = uid(4)

// accept: the buyer accepts; pay: a link request is reconciled; early: inquiry not yet quoted; other: tenant B, untouched
const CASES = [
  { name: 'accept', tenant: TENANT_A, owner: OWNER_A, n: 10, inquiry: 'QUOTED' },
  { name: 'pay', tenant: TENANT_A, owner: OWNER_A, n: 20, inquiry: 'NEGOTIATING' },
  { name: 'early', tenant: TENANT_A, owner: OWNER_A, n: 30, inquiry: 'IN_PROGRESS' },
  { name: 'other', tenant: TENANT_B, owner: OWNER_B, n: 40, inquiry: 'QUOTED' },
] as const
const token = (name: string) => `buyer-inquiry-won-token-${name}-0123456789`

describe('inquiry is won on acceptance or money received', () => {
  let fx: TestDb
  let edgeDb: Db
  let adminDb: Db

  const platform = <T>(sql: string, params: unknown[] = []) =>
    fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(sql, params)).rows
    })
  const state = async (n: number) => ({
    status: (await platform<{ status: string }>('SELECT status FROM inquiry WHERE id = $1', [uid(n + 3)]))[0]?.status,
    events: (await platform<{ payload: unknown }>(`SELECT payload FROM inquiry_event WHERE inquiry_id = $1 AND type = 'STATUS_CHANGE'`, [uid(n + 3)])).map(
      (row) => row.payload,
    ),
  })
  const accept = (name: string) => acceptPublicQuoteInDb(edgeDb, { tenantId: TENANT_A }, token(name), { acceptedByName: 'Anna', revision: 1 })

  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
    edgeDb = createEntryDb(fx.appDriver, 'edge')
    adminDb = createEntryDb(fx.appDriver, 'admin')
    await fx.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
        ('${TENANT_A}','won-a','A','A','MY','lighting','1.0','ACTIVE'),
        ('${TENANT_B}','won-b','B','B','MY','lighting','1.0','ACTIVE');
      INSERT INTO user_account(id,email,display_name) VALUES ('${OWNER_A}','a@won.example.test','a'), ('${OWNER_B}','b@won.example.test','b');
      INSERT INTO membership(tenant_id,user_id,role) VALUES ('${TENANT_A}','${OWNER_A}','OWNER'), ('${TENANT_B}','${OWNER_B}','OWNER');
      INSERT INTO payment_link_domain(host,provider_label) VALUES ('pay.won-test.invalid','Synthetic');`)

    for (const c of CASES) {
      await platform(`INSERT INTO contact(id,tenant_id,name,email,source) VALUES ($1,$2,'Anna',$3,'INQUIRY')`, [
        uid(c.n + 4),
        c.tenant,
        `${c.name}@buyer.example.test`,
      ])
      await platform(`INSERT INTO inquiry(id,tenant_id,contact_id,channel,buyer_name,message) VALUES ($1,$2,$3,'WEB_FORM','Anna','500 panels')`, [
        uid(c.n + 3),
        c.tenant,
        uid(c.n + 4),
      ])
      await platform('UPDATE inquiry SET status = $2 WHERE id = $1', [uid(c.n + 3), c.inquiry])
      await adminDb.asTenant({ tenantId: c.tenant, userId: c.owner, actor: 'MEMBER' }, async (tx) => {
        await tx.query(`INSERT INTO quote(id,tenant_id,kind,currency,inquiry_id,created_by) VALUES ($1,$2,'QUOTE','USD',$3,$4)`, [
          uid(c.n),
          c.tenant,
          uid(c.n + 3),
          c.owner,
        ])
        await tx.query(
          `INSERT INTO quote_line(tenant_id,quote_id,position,kind,description,quantity,unit_price_minor,price_source)
           VALUES ($1,$2,0,'ITEM','Lamp',10,100,'MANUAL')`,
          [c.tenant, uid(c.n)],
        )
        await tx.query(
          `UPDATE quote SET status='SENT', approved_by=$2, valid_until=now()+interval '7 days', public_token_hash=sha256(convert_to($3,'UTF8'))
            WHERE id=$1`,
          [uid(c.n), c.owner, token(c.name)],
        )
        await tx.query(`INSERT INTO quote_version(tenant_id,quote_id,document) VALUES ($1,$2,'{"schemaVersion":1,"lines":[]}')`, [c.tenant, uid(c.n)])
        await tx.query(`INSERT INTO payment_link(id,tenant_id,kind,label,url,created_by) VALUES ($1,$2,'URL','Link',$3,$4)`, [
          uid(c.n + 1),
          c.tenant,
          `https://pay.won-test.invalid/${c.name}`,
          c.owner,
        ])
        await tx.query(
          `INSERT INTO payment_plan(id,tenant_id,quote_id,currency,total_minor,milestones,created_by)
           VALUES ($1,$2,$3,'USD',1000,'[{"seq":1,"kind":"DEPOSIT","label":"All","amount_minor":1000}]',$4)`,
          [uid(c.n + 2), c.tenant, uid(c.n), c.owner],
        )
        await tx.query(
          `INSERT INTO payment_request(tenant_id,plan_id,quote_id,milestone_seq,milestone_kind,label,method,payment_link_id,currency,
                                       amount_minor,expires_at,idempotency_key,created_by)
           VALUES ($1,$2,$3,1,'DEPOSIT','All','PAYMENT_LINK',$4,'USD',1000,now()+interval '7 days',$5,$6)`,
          [c.tenant, uid(c.n + 2), uid(c.n), uid(c.n + 1), `idem-inquiry-won-${c.name}-0001`, c.owner],
        )
      })
    }
  }, 180_000)

  afterAll(async () => {
    await fx?.close()
  })

  it('does not count a pending link', async () => {
    for (const c of CASES) expect(await state(c.n)).toEqual({ status: c.inquiry, events: [] })
  })

  it('records one win when the buyer accepts twice, and leaves the other tenant alone', async () => {
    await accept('accept')
    expect((await accept('accept')).alreadyAccepted).toBe(true)
    expect(await state(10)).toEqual({ status: 'WON', events: [{ from: 'QUOTED', to: 'WON', reason: 'QUOTE_ACCEPTED', quoteId: uid(10) }] })
    expect(await state(40)).toEqual({ status: 'QUOTED', events: [] })
    const list = await listCustomersInDb(adminDb, TENANT_A, OWNER_A, 10)
    expect(list?.items.find((item) => item.id === uid(14))?.stage).toBe('won')
    expect(list?.items.find((item) => item.id === uid(24))?.stage).not.toBe('won')
    // the buyer gained no access to inquiries
    await expect(edgeDb.asPublic({ tenantId: TENANT_A }, (tx) => tx.query('SELECT status FROM inquiry'))).rejects.toThrow()
  })

  it('records the win when a member confirms the money, not on an edge the machine gives only to people', async () => {
    for (const c of CASES.filter((item) => item.name === 'pay' || item.name === 'early')) {
      await adminDb.asTenant({ tenantId: c.tenant, userId: c.owner, actor: 'MEMBER' }, (tx) =>
        tx.query(`UPDATE payment_request SET status='SUCCEEDED', reconciled_by=$2, reconcile_note='Seen on the statement' WHERE quote_id=$1`, [
          uid(c.n),
          c.owner,
        ]),
      )
    }
    expect(await state(20)).toEqual({ status: 'WON', events: [{ from: 'NEGOTIATING', to: 'WON', reason: 'PAYMENT_RECEIVED', quoteId: uid(20) }] })
    expect(await state(30)).toEqual({ status: 'IN_PROGRESS', events: [] })
  })
})
