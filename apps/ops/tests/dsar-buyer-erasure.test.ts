// I5-04：商户替买家提交的导出与删除走通：核实身份、生成文件、删除、回执；删前删后逐表读；别的租户同一邮箱不动。
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { mutateOpsDsarInDb, readOpsDsarFromDb } from '../src/server/ops-dsar'

const id = (n: number) => `12420000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT, OTHER, OWNER, COLLEAGUE, OTHER_OWNER, STAFF] = [id(1), id(2), id(11), id(12), id(13), id(21)] as const
const [CONTACT, OTHER_CONTACT, QUOTED, PLAIN, OTHER_INQ, QUOTE, SENT_MAIL] = [id(31), id(32), id(41), id(42), id(43), id(51), id(61)] as const
const SENT_QUOTE = id(52)
const [CHAT, HOLD] = [id(81), id(82)] as const
const [PAYLINK, PLAN, PAYMENT, CLAIM] = [id(91), id(92), id(93), id(94)] as const
const [EXPORT_TICKET, ERASE_TICKET] = [id(71), id(72)] as const
const EMAIL = 'ana@buyer.test'
const staff = { staffId: STAFF, email: 'admin@erase.test' }

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
let admin: ReturnType<typeof createEntryDb>

const member = (userId: string, tenantId: string = TENANT) => ({ tenantId, userId, actor: 'MEMBER' as const })
const platform = <T>(fn: Parameters<typeof db.asPlatform<T>>[1]) => db.asPlatform({ staffId: STAFF, reason: 'test: seed and read back' }, fn)
const act = (ticketId: string, body: Record<string, unknown>) =>
  mutateOpsDsarInDb(db, { ...staff, ticketId, body: { reason: 'handling this request', ...body } })

const TABLES = [
  'contact',
  'inquiry',
  'inquiry_item',
  'outbound_message',
  'conversation',
  'activity',
  'task',
  'deal',
  'trade_show_lead',
  'outreach_declared_contact',
  'suppression_list',
  'quote',
  'quote_comment',
  'message',
  'inbound_message',
  'bank_transfer_claim',
] as const
const [TOKEN, MSG, SITE_CHAT, ACCOUNT] = ['a'.repeat(32), id(83), id(84), id(85)] as const
/** 聊天附件：100 个长对象键，加一个只有网址（网址里带买家姓名）的 */
const KEYS = Array.from({ length: 100 }, (_, i) => `hub/${String(i).padStart(3, '0')}-${'k'.repeat(120)}`)
/** 这个租户里每张表里还带着买家个人数据的行数 */
async function traces(tenantId: string) {
  const out: Record<string, number> = {}
  await platform(async (tx) => {
    for (const table of TABLES) {
      const { rows } = await tx.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${table} r WHERE r.tenant_id = $1::uuid AND to_jsonb(r)::text ~* '(ana@buyer|Ana Buyer|\\+60123456789)'`,
        [tenantId],
      )
      out[table] = rows[0]?.n ?? 0
    }
  })
  return out
}

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'ops')
  admin = createEntryDb(tdb.appDriver, 'admin')
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO user_account(id, email, display_name, preferred_locale) VALUES ($1,'owner@erase.test','Owner','en'),
         ($2,'colleague@erase.test','Colleague','en'), ($3,'other@erase.test','Other','en'), ($4,'admin@erase.test','Admin','en')`,
      [OWNER, COLLEAGUE, OTHER_OWNER, STAFF],
    )
    await tx.query(`INSERT INTO staff_account(user_id, role) VALUES ($1,'PLATFORM_ADMIN')`, [STAFF])
    for (const [tenant, slug] of [
      [TENANT, 'erase-a'],
      [OTHER, 'erase-b'],
    ]) {
      await tx.query(
        `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenant, slug],
      )
    }
    await tx.query(`INSERT INTO membership(tenant_id, user_id, role) VALUES ($1,$2,'OWNER'), ($1,$3,'ADMIN'), ($4,$5,'OWNER')`, [
      TENANT,
      OWNER,
      COLLEAGUE,
      OTHER,
      OTHER_OWNER,
    ])
    for (const [tenant, contact] of [
      [TENANT, CONTACT],
      [OTHER, OTHER_CONTACT],
    ]) {
      await tx.query(`INSERT INTO contact(id, tenant_id, name, email, phone, source) VALUES ($1,$2,'Ana Buyer',$3,'+60123456789','INQUIRY')`, [
        contact,
        tenant,
        EMAIL,
      ])
      await tx.query(
        `INSERT INTO trade_show_event(id, tenant_id, show_name, city_country, booth_no, checkin_slug, starts_on, ends_on)
         VALUES ($1,$2,'Fair','Kuala Lumpur, MY','A1',$3,'2026-10-01','2026-10-03')`,
        [contact, tenant, `fair-${contact}`],
      )
      await tx.query(
        `INSERT INTO trade_show_lead(tenant_id, show_id, buyer_name, buyer_company, buyer_email, buyer_country, source_method, interest_note) VALUES ($1,$2,'Ana Buyer','Ana Co',$3,'MY','BOOTH_QR','lamps')`,
        [tenant, contact, EMAIL],
      )
      await tx.query(`INSERT INTO task(tenant_id, kind, title, contact_id) VALUES ($1,'TODO','Call Ana Buyer',$2)`, [tenant, contact])
      await tx.query(`INSERT INTO deal(tenant_id, title, contact_id) VALUES ($1,'Ana Buyer lamps',$2)`, [tenant, contact])
    }
    for (const [tenant, contact, inquiry] of [
      [TENANT, CONTACT, QUOTED],
      [TENANT, CONTACT, PLAIN],
      [OTHER, OTHER_CONTACT, OTHER_INQ],
    ]) {
      await tx.query(
        `INSERT INTO inquiry(id, tenant_id, channel, buyer_name, buyer_email, buyer_phone, message, contact_id)
         VALUES ($1,$2,'WEB_FORM','Ana Buyer',$3,'+60123456789','I am Ana Buyer, quote please',$4)`,
        [inquiry, tenant, EMAIL, contact],
      )
      await tx.query(`INSERT INTO inquiry_item(tenant_id, inquiry_id, product_name, note) VALUES ($1,$2,'Lamp','for Ana Buyer')`, [tenant, inquiry])
    }
    await tx.query(
      `INSERT INTO outbound_message(id, tenant_id, inquiry_id, kind, from_email, to_email, subject, body_text, idempotency_key)
       VALUES ($1,$2,$3,'RECEIPT','sales@erase.test',$4,'Re','Dear Ana Buyer','erase-mail-0000000001')`,
      [SENT_MAIL, TENANT, PLAIN, EMAIL],
    )
    await tx.query(
      `INSERT INTO inquiry_attachment(tenant_id, inquiry_id, file_name, mime_type, size_bytes, sha256, storage_key)
       VALUES ($1,$2,'Ana Buyer passport.pdf','application/pdf',10,repeat('a',64),'private/att-0001')`,
      [TENANT, PLAIN],
    )
    await tx.query(`INSERT INTO conversation(id, tenant_id, channel, contact_id) VALUES ($1,$2,'WEB_FORM',$3)`, [CHAT, TENANT, CONTACT])
    await tx.query(
      `INSERT INTO message(id, tenant_id, conversation_id, sender_type, channel, body, attachments, external_message_id)
       VALUES ($1,$2,$3,'BUYER','EMAIL','Ana Buyer here', $4::jsonb, 'wamid-0001')`,
      [MSG, TENANT, CHAT, JSON.stringify([...KEYS.map((storage_key) => ({ storage_key })), { url: 'https://files.test/Ana-Buyer-id.jpg' }])],
    )
    // 网站聊天：访客留资后会话没挂上联系人，只经询盘找得到
    await tx.query(`INSERT INTO channel_account(id, tenant_id, channel, label, connected_by) VALUES ($1,$2,'WEB_CHAT','Website chat',$3)`, [
      ACCOUNT,
      TENANT,
      OWNER,
    ])
    await tx.query(`INSERT INTO conversation(id, tenant_id, channel, channel_account_id, visitor_key_hash) VALUES ($1,$2,'WEB_CHAT',$3,repeat('b',64))`, [
      SITE_CHAT,
      TENANT,
      ACCOUNT,
    ])
    await tx.query(
      `INSERT INTO message(tenant_id, conversation_id, sender_type, channel, body, idempotency_key)
       VALUES ($1,$2,'BUYER','WEB_CHAT','It is Ana Buyer, on the chat','chat:walk-000000000000001')`,
      [TENANT, SITE_CHAT],
    )
    await tx.query(`UPDATE inquiry SET conversation_id = $2 WHERE id = $1`, [QUOTED, SITE_CHAT])
    // 买家回信走真实的入库函数：来信、转给商户的副本、站内通知
    await tx.query(`INSERT INTO inquiry_reply_address(tenant_id, inquiry_id, token) VALUES ($1,$2,$3)`, [TENANT, QUOTED, TOKEN])
    await tx.query(
      `SELECT * FROM d3_store_inbound_mail($1,'email-0001',$2,'Re: lamps','Ana Buyer, call +60123456789','["Ana Buyer cv.pdf"]'::jsonb,
              false,false,'mail@platform.test','Fwd: lamps','From Ana Buyer',NULL)`,
      [TOKEN, EMAIL],
    )
    for (const tenant of [TENANT, OTHER]) await tx.query(`INSERT INTO suppression_list(tenant_id, email, reason) VALUES ($1,$2,'UNSUBSCRIBE')`, [tenant, EMAIL])
    await tx.query(`INSERT INTO payment_link_domain(host, provider_label) VALUES ('buy.stripe.com','Stripe') ON CONFLICT DO NOTHING`)
  })
  await admin.asTenant(member(OWNER), async (tx) => {
    await tx.query(
      `INSERT INTO quote(id, tenant_id, kind, status, inquiry_id, contact_id, locale, currency, created_by)
       VALUES ($1,$2,'QUOTE','DRAFT',$3,$4,'en','USD',$5)`,
      [QUOTE, TENANT, PLAIN, CONTACT, OWNER],
    )
    await tx.query(`INSERT INTO quote(id, tenant_id, kind, inquiry_id, contact_id, currency, created_by) VALUES ($1,$2,'QUOTE',$3,$4,'USD',$5)`, [
      SENT_QUOTE,
      TENANT,
      QUOTED,
      CONTACT,
      OWNER,
    ])
    await tx.query(`INSERT INTO quote_line(tenant_id, quote_id, description, quantity, unit_price_minor, price_source) VALUES ($1,$2,'Panel',1,100,'MANUAL')`, [
      TENANT,
      SENT_QUOTE,
    ])
    await tx.query(
      `UPDATE quote SET status = 'SENT', approved_by = $2, valid_until = now() + interval '30 days', public_token_hash = sha256('erase-buyer-link-token-000001'::bytea) WHERE id = $1`,
      [SENT_QUOTE, OWNER],
    )
    await tx.query(`INSERT INTO quote_version(tenant_id, quote_id, document) VALUES ($1,$2,'{}')`, [TENANT, SENT_QUOTE])
    // 买家的转账水单：付款记录，按法定期限保留
    await tx.query(`INSERT INTO payment_link(id, tenant_id, kind, label, url, created_by) VALUES ($1,$2,'URL','Link','https://buy.stripe.com/test_ana',$3)`, [
      PAYLINK,
      TENANT,
      OWNER,
    ])
    await tx.query(
      `INSERT INTO payment_plan(id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
       VALUES ($1,$2,$3,'USD',100,'[{"seq":1,"kind":"DEPOSIT","label":"Deposit","amount_minor":100}]',$4)`,
      [PLAN, TENANT, SENT_QUOTE, OWNER],
    )
    await tx.query(
      `INSERT INTO payment_request(id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payment_link_id, currency, amount_minor, expires_at, idempotency_key, created_by)
       VALUES ($1,$2,$3,$4,1,'DEPOSIT','Deposit','PAYMENT_LINK',$5,'USD',100, now() + interval '14 days','erase-pay-000000000001',$6)`,
      [PAYMENT, TENANT, PLAN, SENT_QUOTE, PAYLINK, OWNER],
    )
  })
  // the buyer's own messages, one of them worded like the system's note
  await admin.asTenant(member(OWNER), async (tx) => {
    for (const body of ['Quote v1 accepted by: Ana Buyer, call me on +60123456789', 'Ana Buyer: call me on +60123456789']) {
      await tx.query(`INSERT INTO quote_comment(tenant_id, quote_id, body) VALUES ($1,$2,$3)`, [TENANT, SENT_QUOTE, body])
    }
  })
  // accepting writes the note in the same transaction
  await createEntryDb(tdb.appDriver, 'edge').asPublic({ tenantId: TENANT }, async (tx) => {
    await tx.query("SELECT set_config('app.buyer_token', $1, true)", ['erase-buyer-link-token-000001'])
    await tx.query(`UPDATE quote SET status = 'ACCEPTED' WHERE id = $1`, [SENT_QUOTE])
    await tx.query(`INSERT INTO quote_comment(tenant_id, quote_id, body) VALUES ($1,$2,$3)`, [TENANT, SENT_QUOTE, 'Quote v1 accepted by: Ana Buyer'])
  })
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO bank_transfer_claim(id, tenant_id, payment_request_id, currency, amount_minor, payer_reference, slip_storage_key, slip_sha256, slip_mime_type, slip_size_bytes)
       VALUES ($1,$2,$3,'USD',100,'from Ana Buyer','db/slip-0001',repeat('c',64),'application/pdf',4)`,
      [CLAIM, TENANT, PAYMENT],
    )
    await tx.query(
      `INSERT INTO bank_transfer_slip_file(claim_id, tenant_id, payment_request_id, mime_type, content) VALUES ($1,$2,$3,'application/pdf','\\x25504446')`,
      [CLAIM, TENANT, PAYMENT],
    )
  })
  await admin.asTenant(member(OWNER), async (tx) => {
    for (const [ticket, action] of [
      [EXPORT_TICKET, 'export'],
      [ERASE_TICKET, 'erase'],
    ]) {
      await tx.query(
        `INSERT INTO ticket(id, tenant_id, category, subject, source, opened_by, context)
         VALUES ($1,$2,'DATA_SUBJECT_REQUEST','Buyer data request','ADMIN',$3,$4::jsonb)`,
        [ticket, TENANT, OWNER, JSON.stringify({ privacyContactId: CONTACT, action })],
      )
    }
  })
})
afterAll(async () => tdb.close())

describe('buyer data request filed by the merchant', () => {
  it('gives the filer the buyer file only after identity is recorded, from this tenant only', async () => {
    await act(EXPORT_TICKET, { action: 'take' })
    const close = { action: 'close', outcome: 'COMPLETED', reply: 'The file is ready.' }
    await expect(act(EXPORT_TICKET, close)).rejects.toMatchObject({ code: 'precondition_failed' })
    await act(EXPORT_TICKET, { action: 'verify' })
    await act(EXPORT_TICKET, close)
    const files = (userId: string, tenantId?: string) =>
      admin.asTenant(member(userId, tenantId), async (tx) => (await tx.query<{ content: string }>('SELECT content FROM dsar_export_file')).rows)
    const [mine] = await files(OWNER)
    const data = JSON.parse(mine?.content ?? '{}').data
    expect(data.contact).toMatchObject([{ email: EMAIL }])
    expect(data.inquiries).toHaveLength(2)
    expect(data.emailsSentToYou).toHaveLength(1)
    expect(data.quoteComments).toHaveLength(3)
    expect(data.chatMessages).toHaveLength(2)
    expect(data.bankTransferSlips).toMatchObject([{ payer_reference: 'from Ana Buyer', status: 'SUBMITTED', file_base64: 'JVBERg==' }])
    expect(data.emailsYouSent).toMatchObject([{ from_email: EMAIL, subject: 'Re: lamps', attachment_names: ['Ana Buyer cv.pdf'] }])
    expect(await files(COLLEAGUE)).toEqual([])
    expect(await files(OTHER_OWNER, OTHER)).toEqual([])
    const view = (await readOpsDsarFromDb(db, staff)).view.cases.find((c) => c.id === EXPORT_TICKET)
    expect(view?.status).toBe('COMPLETED')
    expect(view?.identityVerifiedAt).not.toBeNull()

    // 商户重新打开已办结的导出请求后再办结：回“冲突”，不是数据库报错
    await platform((tx) => tx.query(`UPDATE ticket SET status = 'OPEN' WHERE id = $1::uuid`, [EXPORT_TICKET]))
    await expect(act(EXPORT_TICKET, close)).rejects.toMatchObject({ code: 'conflict' })
  })

  it('erases the buyer in this tenant, keeps and names what stays, and leaves the other tenant alone', async () => {
    const before = await traces(TENANT)
    const otherBefore = await traces(OTHER)
    expect(before).toMatchObject({ contact: 1, inquiry: 2, inquiry_item: 2, outbound_message: 2, inbound_message: 1, task: 1, deal: 1, trade_show_lead: 1 })
    await act(ERASE_TICKET, { action: 'take' })
    const erase = { action: 'erase', reply: 'We erased this buyer.' }
    await expect(act(ERASE_TICKET, erase)).rejects.toMatchObject({ code: 'precondition_failed' })
    expect(await traces(TENANT)).toEqual(before)
    await act(ERASE_TICKET, { action: 'verify' })
    await platform((tx) =>
      tx.query(
        `INSERT INTO official_request(id, tenant_id, authority, jurisdiction, request_type, reference_no, received_via, summary)
         VALUES ($1,$2,'Police','MY','DATA_PRESERVATION','PDRM-1','EMAIL','keep everything')`,
        [HOLD, TENANT],
      ),
    )
    const withChat = await traces(TENANT)
    await expect(act(ERASE_TICKET, erase)).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('PDRM-1') })
    expect(await traces(TENANT)).toEqual(withChat)
    await platform((tx) =>
      tx.query(`UPDATE official_request SET status = 'DECLINED', response_summary = 'withdrawn', handled_by = $2 WHERE id = $1::uuid`, [HOLD, STAFF]),
    )
    await act(ERASE_TICKET, erase)

    const after = await traces(TENANT)
    expect(after).toEqual(Object.fromEntries(TABLES.map((t) => [t, t === 'suppression_list' || t === 'quote_comment' || t === 'bank_transfer_claim' ? 1 : 0])))
    expect(await traces(OTHER)).toEqual(otherBefore)

    const read = await platform(async (tx) => ({
      reply: (await tx.query<{ body: string }>(`SELECT body FROM ticket_message WHERE ticket_id = $1::uuid`, [ERASE_TICKET])).rows
        .map((r) => r.body)
        .join('\n'),
      record: (await tx.query(`SELECT basis, data_category, outcome FROM deletion_record WHERE tenant_id = $1::uuid`, [TENANT])).rows,
      quotes: (await tx.query(`SELECT id::text AS id, status FROM quote WHERE tenant_id = $1::uuid`, [TENANT])).rows,
      inquiries: (await tx.query(`SELECT id::text AS id, message, buyer_email FROM inquiry WHERE tenant_id = $1::uuid`, [TENANT])).rows,
    }))
    expect(read.reply).toContain('Erasure receipt')
    expect(read.reply).toContain('do-not-email')
    expect(read.reply).toContain('payment records at least 7 years')
    expect(read.record).toEqual([{ basis: 'MERCHANT_REQUEST', data_category: 'INQUIRY_AND_CONTACT', outcome: 'PARTIAL' }])
    expect(read.quotes).toEqual([{ id: SENT_QUOTE, status: 'ACCEPTED' }])
    expect(read.inquiries).toEqual([{ id: QUOTED, message: '[erased]', buyer_email: null }])
    expect(read.reply).toMatch(/issued quotes[^;]*QT-\d{4}-0001/)
    expect(read.reply).toContain('acceptance note')
    expect(read.reply).toContain('bank transfer slips: 1')
    expect(read.reply).toContain('data files: 1')
    // 办结导出时给成员的那份买家数据文件也删掉
    expect((await platform((tx) => tx.query(`SELECT 1 FROM dsar_export_file WHERE tenant_id = $1::uuid`, [TENANT]))).rows).toEqual([])
    const logged = (
      await platform((tx) =>
        tx.query<{ action: string; metadata: { objectKeys?: string[] } }>(
          `SELECT action, metadata FROM audit_log WHERE target_id = $1::uuid AND action IN ('privacy.request.erase', 'privacy.erasure.files')`,
          [ERASE_TICKET],
        ),
      )
    ).rows
    const parts = logged.filter((r) => r.action === 'privacy.erasure.files')
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.flatMap((r) => r.metadata.objectKeys ?? []).sort()).toEqual([...KEYS, `message:${MSG}`, 'private/att-0001'].sort())
    expect(JSON.stringify(logged)).not.toContain('passport')
    expect(JSON.stringify(logged)).not.toContain('Ana-Buyer')
    expect(read.reply).toContain('102 attachment file(s)')
    expect(read.reply).toContain('e-mails you received from this buyer: 1')
    expect(read.reply).toContain('reply addresses: 1')
    // 回复地址删掉以后，买家再回信不会再存下来
    const late = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query<{ outcome: string }>(
          `SELECT outcome FROM d3_store_inbound_mail($1,'email-0002',$2,'again','Ana Buyer again','[]'::jsonb,false,false,'mail@platform.test','s','b',NULL)`,
          [TOKEN, EMAIL],
        )
      ).rows[0]?.outcome
    })
    expect(late).toBe('unknown')
    expect((await traces(TENANT)).inbound_message).toBe(0)
    await expect(act(ERASE_TICKET, erase)).rejects.toMatchObject({ code: 'conflict' })
  })
})
