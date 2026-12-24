// 1226: the buyer of a quote reads the url of the active link attached to that quote's payment request, and no other link.
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { readPublicQuoteByTokenInDb } from '../src/public-quote-read.ts'

const uid = (n: number) => `b9f00000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = uid(1)
const TENANT_B = uid(2)
const OWNER_A = uid(3)
const OWNER_B = uid(4)

// One quote with one payment request each: two for tenant A, one with a link that is disabled later, one for tenant B
const CASES = [
  { name: 'a1', tenant: TENANT_A, owner: OWNER_A, n: 10 },
  { name: 'a2', tenant: TENANT_A, owner: OWNER_A, n: 20 },
  { name: 'off', tenant: TENANT_A, owner: OWNER_A, n: 30 },
  { name: 'b1', tenant: TENANT_B, owner: OWNER_B, n: 40 },
] as const
const token = (name: string) => `buyer-payment-link-token-${name}-0123456789`
const url = (name: string) => `https://pay.link-test.invalid/${name}`

describe('buyer reads only the payment link of the own quote', () => {
  let fx: TestDb
  let edgeDb: Db

  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
    edgeDb = createEntryDb(fx.appDriver, 'edge')
    const adminDb = createEntryDb(fx.appDriver, 'admin')
    await fx.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
        ('${TENANT_A}','link-a','A','A','MY','lighting','1.0','ACTIVE'),
        ('${TENANT_B}','link-b','B','B','MY','lighting','1.0','ACTIVE');
      INSERT INTO user_account(id,email,display_name) VALUES ('${OWNER_A}','a@link.example.test','a'), ('${OWNER_B}','b@link.example.test','b');
      INSERT INTO membership(tenant_id,user_id,role) VALUES ('${TENANT_A}','${OWNER_A}','OWNER'), ('${TENANT_B}','${OWNER_B}','OWNER');
      INSERT INTO payment_link_domain(host,provider_label) VALUES ('pay.link-test.invalid','Synthetic');`)

    for (const c of CASES) {
      await adminDb.asTenant({ tenantId: c.tenant, userId: c.owner, actor: 'MEMBER' }, async (tx) => {
        await tx.query(`INSERT INTO quote(id,tenant_id,kind,currency,created_by) VALUES ($1,$2,'QUOTE','USD',$3)`, [uid(c.n), c.tenant, c.owner])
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
          url(c.name),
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
          [c.tenant, uid(c.n + 2), uid(c.n), uid(c.n + 1), `idem-buyer-link-${c.name}-0001`, c.owner],
        )
      })
    }
    await adminDb.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(`INSERT INTO payment_link(tenant_id,kind,label,url,created_by) VALUES ($1,'URL','Unused',$2,$3)`, [TENANT_A, url('unattached'), OWNER_A])
      await tx.query(`UPDATE payment_link SET status='ARCHIVED' WHERE id=$1`, [uid(31)])
    })
  }, 180_000)

  afterAll(async () => {
    await fx?.close()
  })

  const requests = async (tenantId: string, name: string) => (await readPublicQuoteByTokenInDb(edgeDb, { tenantId }, token(name))).paymentRequests
  const readableLinks = (tenantId: string, name: string) =>
    edgeDb.asPublic({ tenantId }, async (tx) => {
      await tx.query("SELECT set_config('app.buyer_token', $1, true)", [token(name)])
      return (await tx.query<{ url: string }>('SELECT url FROM payment_link')).rows.map((r) => r.url)
    })

  it('returns the stored url, amount and currency, and nothing of other links', async () => {
    expect(await requests(TENANT_A, 'a1')).toMatchObject([{ checkoutUrl: url('a1'), amountMinor: '1000', currency: 'USD' }])
    // not the other quote's link, the unattached one, the disabled one or the other tenant's
    expect(await readableLinks(TENANT_A, 'a1')).toEqual([url('a1')])
    expect(await readableLinks(TENANT_B, 'a1')).toEqual([])
  })

  it('gives no url for a disabled link', async () => {
    expect(await requests(TENANT_A, 'off')).toMatchObject([{ checkoutUrl: null }])
    expect(await readableLinks(TENANT_A, 'off')).toEqual([])
  })

  it('keeps the other columns closed to the buyer', async () => {
    await expect(edgeDb.asPublic({ tenantId: TENANT_A }, (tx) => tx.query('SELECT label FROM payment_link'))).rejects.toThrow()
  })
})
