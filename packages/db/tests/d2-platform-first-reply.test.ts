import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Tx } from '../src/client.ts'
import { loadMigrations } from '../src/migrations.ts'
import { createTestDb, type TestDb } from '../src/testing.ts'

const a = randomUUID()
const b = randomUUID()
const sales = randomUUID()
let t: TestDb
const provider = <T>(tenantId: string, fn: (tx: Tx) => Promise<T>) => t.db.asSystem({ tenantId, workflowKey: 'mail.delivery', runId: randomUUID() }, fn)
const member = <T>(fn: (tx: Tx) => Promise<T>) => t.db.asTenant({ tenantId: a, userId: sales, actor: 'MEMBER' }, fn)

async function inquiry(tenantId = a, isTest = false, alreadyReplied = false) {
  const id = randomUUID()
  await provider(tenantId, (tx) =>
    tx.query(
      `INSERT INTO inquiry(id,tenant_id,channel,message,buyer_email,is_test,first_replied_at)
       VALUES($1,$2,'WEB_FORM','Synthetic inquiry','buyer@example.test',$3,CASE WHEN $4 THEN now()-interval '1 day' END)`,
      [id, tenantId, isTest, alreadyReplied],
    ),
  )
  return id
}
async function stored(tenantId: string, id: string) {
  const { rows } = await provider(tenantId, (tx) =>
    tx.query<{ first: string | null; status: string }>('SELECT first_replied_at::text AS first,status FROM inquiry WHERE tenant_id=$1 AND id=$2', [
      tenantId,
      id,
    ]),
  )
  if (!rows[0]) throw new Error('fixture inquiry not found')
  return rows[0]
}
async function queue(id: string, kind: 'REPLY' | 'RECEIPT' | 'FORWARD' = 'REPLY') {
  const msg = randomUUID()
  if (kind === 'REPLY') {
    await member(async (tx) => {
      const draft = randomUUID()
      await tx.query("INSERT INTO reply_draft(id,tenant_id,inquiry_id,author_type,language,body,created_by) VALUES($1,$2,$3,'USER','en','Reply',$4)", [
        draft,
        a,
        id,
        sales,
      ])
      await tx.query(
        `INSERT INTO outbound_message(id,tenant_id,inquiry_id,reply_draft_id,kind,from_email,to_email,subject,body_text,idempotency_key,approved_by,approved_at)
         VALUES($1,$2,$3,$4,'REPLY','sender@example.test','buyer@example.test','Synthetic','Reply',$5,$6,now())`,
        [msg, a, id, draft, msg, sales],
      )
    })
  } else {
    await provider(a, (tx) =>
      tx.query(
        `INSERT INTO outbound_message(id,tenant_id,inquiry_id,kind,from_email,to_email,subject,body_text,idempotency_key)
         VALUES($1,$2,$3,$4,'sender@example.test','buyer@example.test','Synthetic','Auto',$5)`,
        [msg, a, id, kind, msg],
      ),
    )
  }
  return msg
}
async function sent(msg: string) {
  const { rows } = await provider(a, (tx) =>
    tx.query<{ sent: string }>(
      "UPDATE outbound_message SET status='SENT',provider='fixture',provider_message_id=$2 WHERE tenant_id=$1 AND id=$2::uuid RETURNING sent_at::text AS sent",
      [a, msg],
    ),
  )
  if (!rows[0]?.sent) throw new Error('fixture did not reach SENT')
  return rows[0].sent
}

describe('D2: platform-approved reply and inquiry first-response clock', () => {
  beforeAll(async () => {
    t = await createTestDb({ files: loadMigrations(), cache: true })
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
       ('${a}','d2-clock-a','A','甲','MY','lighting','1.0'),('${b}','d2-clock-b','B','乙','MY','lighting','1.0');
      INSERT INTO user_account(id,email,display_name) VALUES ('${sales}','clock@example.test','Fixture');
      INSERT INTO membership(tenant_id,user_id,role) VALUES('${a}','${sales}','SALES');
      RESET ROLE;`)
  }, 120_000)
  afterAll(async () => {
    await t?.close()
  })

  it('uses the durable first provider send timestamp, not draft approval; unrelated rows and status stay untouched', async () => {
    const id = await inquiry()
    const other = await inquiry()
    const peer = await inquiry(b)
    const msg = await queue(id)
    expect(await stored(a, id)).toEqual({ first: null, status: 'NEW' })
    const expected = await sent(msg)
    expect(await stored(a, id)).toEqual({ first: expected, status: 'NEW' })
    expect((await stored(a, other)).first).toBeNull()
    expect((await stored(b, peer)).first).toBeNull()
  })

  it('does not reset on repeated SENT, a later receipt or a second approved reply', async () => {
    const id = await inquiry()
    const msg = await queue(id)
    const first = await sent(msg)
    await sent(msg)
    await provider(a, (tx) => tx.query("UPDATE outbound_message SET status='DELIVERED' WHERE tenant_id=$1 AND id=$2", [a, msg]))
    const second = await sent(await queue(id))
    expect(second).not.toBe(first)
    expect((await stored(a, id)).first).toBe(first)
  })

  it.each(['RECEIPT', 'FORWARD'] as const)('does not count an automatic %s as a merchant reply', async (kind) => {
    const id = await inquiry()
    await sent(await queue(id, kind))
    expect((await stored(a, id)).first).toBeNull()
  })

  it.each(['FAILED', 'SUPPRESSED'] as const)('does not count a queued reply that reached %s without sending', async (status) => {
    const id = await inquiry()
    const msg = await queue(id)
    await provider(a, (tx) => tx.query("UPDATE outbound_message SET status=$3,failure_reason='fixture outcome' WHERE tenant_id=$1 AND id=$2", [a, msg, status]))
    expect((await stored(a, id)).first).toBeNull()
  })

  it('does not treat a platform self-test inquiry as merchant response activity', async () => {
    const id = await inquiry(a, true)
    await sent(await queue(id))
    expect((await stored(a, id)).first).toBeNull()
  })

  it('leaves an already recorded first reply untouched', async () => {
    const id = await inquiry(a, false, true)
    const before = await stored(a, id)
    expect(before.first).not.toBeNull()
    await sent(await queue(id))
    expect(await stored(a, id)).toEqual(before)
  })
})
