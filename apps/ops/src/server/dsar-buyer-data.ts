// I5-04：商户替某位买家提交的导出与删除。范围只限提交请求的那个租户：按联系人编号和他用过的邮箱找，
// 每条语句都带 tenant_id，别的租户里同一邮箱的数据不碰。已发出的单据与付款记录依法保留，回执里点名。

import { AppError } from '@platform/core'
import type { getOpsDb } from '@/server/db'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>
type OpsTx = Parameters<Parameters<OpsDb['asPlatform']>[1]>[0]
type Row = Record<string, unknown>

const ERASED = '[erased]'
/** 导出文件里水单原件的总量上限（导出文件本身有长度限制） */
const SLIP_EXPORT_BYTES = 45_000_000

interface Subject {
  readonly tenantId: string
  readonly contactId: string | null
  readonly emails: readonly string[]
  readonly inquiryIds: readonly string[]
  readonly conversationIds: readonly string[]
  /** 已发出的报价、形式发票：保留 */
  readonly issuedQuotes: readonly { readonly id: string; readonly number: string }[]
  /** 草稿报价：删除 */
  readonly draftQuoteIds: readonly string[]
}

/** A buyer of one workspace: a contact record, or only an address found on records that have no contact */
export type BuyerRef = { readonly contactId: string } | { readonly email: string }

/** The contact that carries the address, else the address itself */
export async function buyerRefForAddress(tx: OpsTx, tenantId: string, email: string): Promise<BuyerRef> {
  const contact = (
    await tx.query<{ id: string }>(
      `SELECT c.id::text AS id FROM contact c WHERE c.tenant_id = $1::uuid AND (lower(c.email) = lower($2)
          OR EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id = c.tenant_id AND i.contact_id = c.id AND lower(i.buyer_email) = lower($2)))
        ORDER BY (lower(c.email) = lower($2)) DESC NULLS LAST, c.created_at LIMIT 1`,
      [tenantId, email],
    )
  ).rows[0]
  return contact ? { contactId: contact.id } : { email: email.toLowerCase() }
}

async function findSubject(tx: OpsTx, tenantId: string, buyer: BuyerRef): Promise<Subject> {
  const contactId = 'contactId' in buyer ? buyer.contactId : null
  const contact = contactId
    ? (await tx.query<{ email: string | null }>(`SELECT email FROM contact WHERE tenant_id = $1::uuid AND id::text = $2 FOR UPDATE`, [tenantId, contactId]))
        .rows[0]
    : { email: 'email' in buyer ? buyer.email : null }
  if (!contact) throw new AppError('precondition_failed', 'the buyer is no longer in this workspace')
  const emails = (
    await tx.query<{ email: string }>(
      `SELECT lower(buyer_email) AS email FROM inquiry WHERE tenant_id = $1::uuid AND contact_id = $2::uuid AND buyer_email IS NOT NULL
       UNION SELECT $3::text WHERE $3::text IS NOT NULL`,
      [tenantId, contactId, contact.email],
    )
  ).rows.map((r) => r.email)
  const inquiryIds = (
    await tx.query<{ id: string }>(
      `SELECT id::text AS id FROM inquiry WHERE tenant_id = $1::uuid AND (contact_id = $2::uuid OR lower(buyer_email) = ANY($3::text[]))`,
      [tenantId, contactId, emails],
    )
  ).rows.map((r) => r.id)
  // 网站聊天留资后会话可能没挂上联系人，只经询盘指回；已挂在别人名下的会话不算这位买家的
  const conversationIds = (
    await tx.query<{ id: string }>(
      `SELECT id::text AS id FROM conversation c WHERE c.tenant_id = $1::uuid AND (c.contact_id = $2::uuid OR (c.contact_id IS NULL
         AND EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id = c.tenant_id AND i.conversation_id = c.id AND i.id = ANY($3::uuid[]))))`,
      [tenantId, contactId, inquiryIds],
    )
  ).rows.map((r) => r.id)
  const quotes = (
    await tx.query<{ id: string; status: string; label: string }>(
      `SELECT id::text AS id, status, number || CASE WHEN revision > 1 THEN ' rev.' || revision ELSE '' END AS label
         FROM quote WHERE tenant_id = $1::uuid AND (contact_id = $2::uuid OR inquiry_id = ANY($3::uuid[]))`,
      [tenantId, contactId, inquiryIds],
    )
  ).rows
  return {
    tenantId,
    contactId,
    emails,
    inquiryIds,
    conversationIds,
    issuedQuotes: quotes.filter((q) => q.status !== 'DRAFT').map((q) => ({ id: q.id, number: q.label })),
    draftQuoteIds: quotes.filter((q) => q.status === 'DRAFT').map((q) => q.id),
  }
}

/** 这位买家在本工作区里的全部数据（JSON）。密钥类字段（链接令牌、幂等键）不导出。 */
export async function buildBuyerExport(tx: OpsTx, input: { tenantId: string; buyer: BuyerRef; requestRef: string }) {
  const s = await findSubject(tx, input.tenantId, input.buyer)
  const quoteIds = [...s.issuedQuotes.map((q) => q.id), ...s.draftQuoteIds]
  const q = async (sql: string, params: readonly unknown[]) => (await tx.query<Row>(sql, [s.tenantId, ...params])).rows
  const data = {
    contact: await q(
      `SELECT name, email, phone, job_title, country, language, time_zone, tags, source, data_source, created_at FROM contact
        WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      [s.contactId],
    ),
    inquiries: await q(
      `SELECT id, channel, received_at, status, buyer_name, buyer_email, buyer_phone, buyer_company, buyer_country, buyer_website,
              shipping_address, preferred_call_time,
              subject, message, summary_zh, translations, consent, referrer_url, landing_url, utm
         FROM inquiry WHERE tenant_id = $1::uuid AND id = ANY($2::uuid[]) ORDER BY received_at`,
      [s.inquiryIds],
    ),
    inquiryItems: await q(
      `SELECT inquiry_id, product_name, quantity, unit, attributes, note FROM inquiry_item WHERE tenant_id = $1::uuid AND inquiry_id = ANY($2::uuid[])`,
      [s.inquiryIds],
    ),
    // 买家随询盘上传的文件；和水单共用一个总量上限（水单优先），超过的只列明细
    attachments: await q(
      `SELECT a.inquiry_id, a.file_name, a.mime_type, a.size_bytes,
              CASE WHEN sum(octet_length(f.content)) OVER (ORDER BY a.created_at, a.id) <= ${SLIP_EXPORT_BYTES} - (
                     SELECT coalesce(sum(octet_length(s.content)), 0) FROM bank_transfer_slip_file s
                       JOIN payment_request r ON r.tenant_id = s.tenant_id AND r.id = s.payment_request_id
                      WHERE s.tenant_id = $1::uuid AND r.quote_id = ANY($3::uuid[]))
                   THEN translate(encode(f.content, 'base64'), E'\n', '') END AS file_base64
         FROM inquiry_attachment a
         LEFT JOIN inquiry_attachment_file f ON f.tenant_id = a.tenant_id AND f.attachment_id = a.id
        WHERE a.tenant_id = $1::uuid AND a.inquiry_id = ANY($2::uuid[]) ORDER BY a.created_at, a.id`,
      [s.inquiryIds, quoteIds],
    ),
    chatMessages: await q(
      `SELECT channel, sender_type, body, sent_at FROM message WHERE tenant_id = $1::uuid AND conversation_id = ANY($2::uuid[]) ORDER BY sent_at`,
      [s.conversationIds],
    ),
    emailsSentToYou: await q(
      `SELECT to_email, subject, body_text, status, created_at, sent_at FROM outbound_message
        WHERE tenant_id = $1::uuid AND (lower(to_email) = ANY($2::text[]) OR (kind IN ('RECEIPT', 'REPLY') AND inquiry_id = ANY($3::uuid[])))
        ORDER BY created_at`,
      [s.emails, s.inquiryIds],
    ),
    emailsYouSent: await q(
      `SELECT from_email, subject, body_text, attachment_names, received_at FROM inbound_message
        WHERE tenant_id = $1::uuid AND (inquiry_id = ANY($2::uuid[]) OR lower(from_email) = ANY($3::text[])) ORDER BY received_at`,
      [s.inquiryIds, s.emails],
    ),
    quotes: await q(
      `SELECT id, kind, number_year, number_seq, revision, status, currency, total_minor, sent_at, accepted_at
         FROM quote WHERE tenant_id = $1::uuid AND id = ANY($2::uuid[])`,
      [quoteIds],
    ),
    quoteLines: await q(
      `SELECT quote_id, description, quantity, unit, unit_price_minor, amount_minor FROM quote_line WHERE tenant_id = $1::uuid AND quote_id = ANY($2::uuid[])`,
      [quoteIds],
    ),
    quoteComments: await q(
      `SELECT quote_id, body, created_at FROM quote_comment WHERE tenant_id = $1::uuid AND quote_id = ANY($2::uuid[]) ORDER BY created_at`,
      [quoteIds],
    ),
    // 买家的转账水单（付款记录）。文件按总量放进来，超过导出文件上限的只列明细
    bankTransferSlips: await q(
      `SELECT c.payment_request_id, c.source, c.currency, c.amount_minor, c.payer_reference, c.paid_on, c.status, c.slip_mime_type, c.created_at,
              CASE WHEN sum(octet_length(f.content)) OVER (ORDER BY c.created_at, c.id) <= ${SLIP_EXPORT_BYTES}
                   THEN translate(encode(f.content, 'base64'), E'\n', '') END AS file_base64
         FROM bank_transfer_claim c
         JOIN payment_request r ON r.tenant_id = c.tenant_id AND r.id = c.payment_request_id
         LEFT JOIN bank_transfer_slip_file f ON f.tenant_id = c.tenant_id AND f.claim_id = c.id
        WHERE c.tenant_id = $1::uuid AND r.quote_id = ANY($2::uuid[]) ORDER BY c.created_at, c.id`,
      [quoteIds],
    ),
    orders: await q(
      `SELECT quote_id, status, carrier, tracking_number, shipped_at, completed_at FROM order_lite WHERE tenant_id = $1::uuid AND quote_id = ANY($2::uuid[])`,
      [quoteIds],
    ),
    payments: await q(
      `SELECT quote_id, label, currency, amount_minor, status, paid_at FROM payment_request WHERE tenant_id = $1::uuid AND quote_id = ANY($2::uuid[])`,
      [quoteIds],
    ),
    deals: await q(
      `SELECT title, stage, currency, amount_minor, created_at FROM deal WHERE tenant_id = $1::uuid AND (contact_id = $2::uuid OR inquiry_id = ANY($3::uuid[]))`,
      [s.contactId, s.inquiryIds],
    ),
    notes: await q(
      `SELECT kind, note, occurred_at FROM activity WHERE tenant_id = $1::uuid AND (contact_id = $2::uuid OR inquiry_id = ANY($3::uuid[])) ORDER BY occurred_at`,
      [s.contactId, s.inquiryIds],
    ),
    tradeShowLeads: await q(
      `SELECT buyer_name, buyer_company, buyer_email, buyer_country, interest_note, created_at FROM trade_show_lead
        WHERE tenant_id = $1::uuid AND lower(buyer_email) = ANY($2::text[])`,
      [s.emails],
    ),
    outreachList: await q(
      `SELECT buyer_email_norm, buyer_name, buyer_company, declared_source, source_statement, created_at, unsubscribed_at
         FROM outreach_declared_contact WHERE tenant_id = $1::uuid AND buyer_email_norm = ANY($2::text[])`,
      [s.emails],
    ),
    downloadLeads: await q(
      `SELECT buyer_email_norm, captured_at FROM content_gated_lead_capture WHERE tenant_id = $1::uuid AND buyer_email_norm = ANY($2::text[])`,
      [s.emails],
    ),
    doNotEmail: await q(`SELECT email, reason, created_at FROM suppression_list WHERE tenant_id = $1::uuid AND email = ANY($2::text[])`, [s.emails]),
  }
  const file = JSON.stringify(
    {
      requestId: input.requestRef,
      requestType: 'PORTABILITY',
      generatedAt: new Date().toISOString(),
      scope: 'The records about this buyer held in the workspace that filed the request. Link tokens and internal keys are not included.',
      data,
    },
    null,
    2,
  )
  return { file, records: Object.fromEntries(Object.entries(data).map(([key, value]) => [key, value.length])) }
}

export interface BuyerErasure {
  readonly deleted: Readonly<Record<string, number>>
  readonly retainedQuotes: readonly string[]
  readonly retainedPayments: number
  /** 买家的转账水单是付款记录，连同文件按法定期限保留 */
  readonly retainedSlips: number
  readonly suppressed: number
  readonly blockedRules: number
  /** 接受报价时记下的那条留言，随保留的报价一起留下 */
  readonly acceptanceNotes: number
  /** 附件的文件本体这里删不了（只删了登记行） */
  readonly filesLeft: number
  /** 这些文件在对象存储里的键，记进审计日志，供之后删除 */
  readonly objectKeys: readonly string[]
  readonly rowsAffected: number
}

/** 删掉或抹掉这位买家的个人数据；依法保留的单据与付款记录原样留下。要在一个事务里调用。 */
export async function eraseBuyer(tx: OpsTx, tenantId: string, buyer: BuyerRef): Promise<BuyerErasure> {
  const s = await findSubject(tx, tenantId, buyer)
  const { contactId } = s
  const deleted: Record<string, number> = {}
  const run = async (label: string, sql: string, params: readonly unknown[]) => {
    const { rows } = await tx.query<{ n: number }>(`WITH gone AS (${sql} RETURNING 1) SELECT count(*)::int AS n FROM gone`, [tenantId, ...params])
    const n = Number(rows[0]?.n ?? 0)
    if (n) deleted[label] = (deleted[label] ?? 0) + n
  }
  const count = async (sql: string, params: readonly unknown[]) =>
    Number((await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, [tenantId, ...params])).rows[0]?.n ?? 0)

  const issuedIds = s.issuedQuotes.map((q) => q.id)
  // 挂着已发出单据的询盘按 R-120 不能删，只抹掉里面的个人数据
  const keptInquiries = (
    await tx.query<{ id: string }>(
      `SELECT DISTINCT inquiry_id::text AS id FROM quote WHERE tenant_id = $1::uuid AND id = ANY($2::uuid[]) AND inquiry_id IS NOT NULL`,
      [tenantId, issuedIds],
    )
  ).rows.map((r) => r.id)
  const inq = s.inquiryIds
  // 删行之前先记下文件本体的位置。只记对象键；没有键的记所在消息或询盘的编号，不记网址和文件名（可能带姓名，审计日志删不掉）
  const files = (
    await tx.query<{ key: string }>(
      `SELECT storage_key AS key FROM inquiry_attachment a WHERE tenant_id = $1::uuid AND inquiry_id = ANY($2::uuid[])
          AND NOT EXISTS (SELECT 1 FROM inquiry_attachment_file f WHERE f.tenant_id = a.tenant_id AND f.attachment_id = a.id)
       UNION ALL
       SELECT coalesce(a->>'storage_key', a->>'key', 'message:' || m.id) FROM message m, jsonb_array_elements(m.attachments) a
        WHERE m.tenant_id = $1::uuid AND m.conversation_id = ANY($3::uuid[])
       UNION ALL
       SELECT coalesce(a->>'storage_key', a->>'key', 'inquiry:' || i.id) FROM inquiry i, jsonb_array_elements(i.attachments) a
        WHERE i.tenant_id = $1::uuid AND i.id = ANY($2::uuid[])`,
      [tenantId, inq, s.conversationIds],
    )
  ).rows

  // 之前办结导出时生成的买家数据文件，也是这位买家的数据
  await run(
    'dataFiles',
    `DELETE FROM dsar_export_file WHERE tenant_id = $1::uuid
       AND ticket_id IN (SELECT id FROM ticket WHERE tenant_id = $1::uuid AND context->>'privacyContactId' = $2
                         UNION SELECT ticket_id FROM data_subject_request
                                WHERE tenant_id = $1::uuid AND subject_kind = 'BUYER' AND lower(requester_email) = ANY($3::text[]))`,
    [contactId, s.emails],
  )
  // the owner's stored export of the whole workspace holds this buyer too; the owner can ask again
  await run('workspaceFiles', `DELETE FROM dsar_export_file WHERE tenant_id = $1::uuid AND holds_workspace`, [])
  // 只保留买家接受报价时系统记下的那条（与接受同一事务写入，时间等于 accepted_at）；买家自己写的一律删除，措辞相同也删
  await run(
    'quoteComments',
    `DELETE FROM quote_comment m WHERE m.tenant_id = $1::uuid AND m.quote_id = ANY($2::uuid[])
       AND NOT EXISTS (SELECT 1 FROM quote q WHERE q.tenant_id = m.tenant_id AND q.id = m.quote_id AND q.accepted_at = m.created_at)`,
    [issuedIds],
  )

  await run('draftQuotes', `DELETE FROM quote WHERE tenant_id = $1::uuid AND id = ANY($2::uuid[])`, [s.draftQuoteIds])
  // 发给买家的邮件，和买家来信转给商户邮箱的副本
  await run(
    'emails',
    `DELETE FROM outbound_message WHERE tenant_id = $1::uuid AND (lower(to_email) = ANY($2::text[]) OR inquiry_id = ANY($3::uuid[])
       OR id IN (SELECT copy_message_id FROM inbound_message WHERE tenant_id = $1::uuid AND lower(from_email) = ANY($2::text[])))`,
    [s.emails, inq],
  )
  // 保留的询盘不会级联删来信；回复地址一并删掉，之后的回信不再入库
  await run(
    'inboundEmails',
    `DELETE FROM inbound_message WHERE tenant_id = $1::uuid AND (inquiry_id = ANY($2::uuid[]) OR lower(from_email) = ANY($3::text[]))`,
    [inq, s.emails],
  )
  await run('replyAddresses', `DELETE FROM inquiry_reply_address WHERE tenant_id = $1::uuid AND inquiry_id = ANY($2::uuid[])`, [inq])
  await run('chats', `DELETE FROM conversation WHERE tenant_id = $1::uuid AND id = ANY($2::uuid[])`, [s.conversationIds])
  await run('notes', `DELETE FROM activity WHERE tenant_id = $1::uuid AND (contact_id = $2::uuid OR inquiry_id = ANY($3::uuid[]))`, [contactId, inq])
  await run('tasks', `DELETE FROM task WHERE tenant_id = $1::uuid AND (contact_id = $2::uuid OR inquiry_id = ANY($3::uuid[]))`, [contactId, inq])
  await run(
    'deals',
    `UPDATE deal SET title = '${ERASED}', close_reason = NULL WHERE tenant_id = $1::uuid AND (contact_id = $2::uuid OR inquiry_id = ANY($3::uuid[]))`,
    [contactId, inq],
  )
  await run('socialMessages', `DELETE FROM social_interaction WHERE tenant_id = $1::uuid AND converted_inquiry_id = ANY($2::uuid[])`, [inq])
  await run('notifications', `DELETE FROM notification WHERE tenant_id = $1::uuid AND payload::text ~ ANY($2::text[])`, [[contactId, ...inq].filter(Boolean)])
  await run(
    'webhookCopies',
    `DELETE FROM tenant_webhook_delivery WHERE tenant_id = $1::uuid AND EXISTS (
       SELECT 1 FROM unnest($2::text[]) AS k(v) WHERE position(k.v IN lower(payload::text)) > 0)`,
    [[contactId, ...inq, ...s.emails].filter(Boolean)],
  )
  await run('tradeShowLeads', `DELETE FROM trade_show_lead WHERE tenant_id = $1::uuid AND lower(buyer_email) = ANY($2::text[])`, [s.emails])
  await run('outreachList', `DELETE FROM outreach_declared_contact WHERE tenant_id = $1::uuid AND buyer_email_norm = ANY($2::text[])`, [s.emails])
  await run('downloadLeads', `DELETE FROM content_gated_lead_capture WHERE tenant_id = $1::uuid AND buyer_email_norm = ANY($2::text[])`, [s.emails])

  await run('inquiries', `DELETE FROM inquiry WHERE tenant_id = $1::uuid AND id = ANY($2::uuid[]) AND NOT id = ANY($3::uuid[])`, [inq, keptInquiries])
  for (const [label, table] of [
    ['replyDrafts', 'reply_draft'],
    ['inquiryEvents', 'inquiry_event'],
    ['inquiryItems', 'inquiry_item'],
    ['attachments', 'inquiry_attachment'],
  ] as const) {
    await run(label, `DELETE FROM ${table} WHERE tenant_id = $1::uuid AND inquiry_id = ANY($2::uuid[])`, [keptInquiries])
  }
  await run(
    'inquiriesBlanked',
    `UPDATE inquiry SET buyer_name = NULL, buyer_email = NULL, buyer_phone = NULL, buyer_company = NULL, buyer_website = NULL,
            shipping_address = NULL, preferred_call_time = NULL,
            buyer_time_zone = NULL, subject = NULL, message = '${ERASED}', attachments = '[]'::jsonb, summary_zh = NULL, translations = DEFAULT,
            consent = NULL, referrer_url = NULL, landing_url = NULL, utm = DEFAULT, first_touch = NULL, intake_signals = DEFAULT
      WHERE tenant_id = $1::uuid AND id = ANY($2::uuid[])`,
    [keptInquiries],
  )
  await run(
    'contact',
    `UPDATE contact SET name = '${ERASED}', email = NULL, phone = NULL, job_title = NULL, country = NULL, language = NULL, time_zone = NULL,
            tags = DEFAULT, company_id = NULL
      WHERE tenant_id = $1::uuid AND id = $2::uuid`,
    [contactId],
  )

  return {
    deleted,
    retainedQuotes: s.issuedQuotes.map((q) => q.number),
    retainedPayments: await count(`payment_request WHERE tenant_id = $1::uuid AND quote_id = ANY($2::uuid[])`, [issuedIds]),
    retainedSlips: await count(
      `bank_transfer_claim c JOIN payment_request r ON r.tenant_id = c.tenant_id AND r.id = c.payment_request_id
        WHERE c.tenant_id = $1::uuid AND r.quote_id = ANY($2::uuid[])`,
      [issuedIds],
    ),
    suppressed: await count(`suppression_list WHERE tenant_id = $1::uuid AND email = ANY($2::text[])`, [s.emails]),
    blockedRules: await count(`inquiry_sender_block WHERE tenant_id = $1::uuid AND value = ANY($2::text[])`, [s.emails]),
    acceptanceNotes: await count(`quote_comment WHERE tenant_id = $1::uuid AND quote_id = ANY($2::uuid[])`, [issuedIds]),
    filesLeft: files.length,
    objectKeys: [...new Set(files.map((f) => f.key))],
    rowsAffected: Object.values(deleted).reduce((sum, n) => sum + n, 0),
  }
}

const LABELS: Record<string, readonly [string, string]> = {
  draftQuotes: ['draft quotes', '报价草稿'],
  dataFiles: ['data files', '数据文件'],
  workspaceFiles: ['workspace data files', '工作区数据文件'],
  quoteComments: ['buyer comments on quotes', '买家的报价留言'],
  emails: ['e-mails', '邮件'],
  inboundEmails: ['e-mails you received from this buyer', '收到的这位买家的来信'],
  replyAddresses: ['reply addresses', '专用回复地址'],
  chats: ['chat conversations', '聊天会话'],
  notes: ['timeline notes', '跟进记录'],
  tasks: ['tasks', '待办'],
  deals: ['deals (title blanked)', '商机（抹掉标题）'],
  socialMessages: ['social messages', '社媒消息'],
  notifications: ['notifications', '通知'],
  webhookCopies: ['webhook copies', 'Webhook 副本'],
  tradeShowLeads: ['trade show leads', '展会线索'],
  outreachList: ['outreach list entries', '开发信名单条目'],
  downloadLeads: ['download leads', '资料下载线索'],
  inquiries: ['inquiries', '询盘'],
  replyDrafts: ['reply drafts', '回复草稿'],
  inquiryEvents: ['inquiry events', '询盘记录'],
  inquiryItems: ['inquiry items', '询盘条目'],
  attachments: ['attachment records', '附件登记'],
  inquiriesBlanked: ['inquiries (personal data blanked)', '询盘（抹掉个人数据）'],
  contact: ['contact record (personal data blanked)', '联系人（抹掉个人数据）'],
}

/** 回执：删了什么、留了什么、为什么留 */
export function erasureReceipt(result: BuyerErasure, retention: readonly string[], en: boolean): string {
  const i = en ? 0 : 1
  const sep = en ? '; ' : '；'
  const done = Object.entries(result.deleted)
    .map(([key, n]) => `${LABELS[key]?.[i] ?? key}: ${n}`)
    .join(sep)
  const kept: string[] = []
  if (result.retainedQuotes.length)
    kept.push(
      en
        ? `issued quotes / proforma invoices with their lines and orders, as transaction records (${result.retainedQuotes.join(', ')})`
        : `已发出的报价单／形式发票及其明细和订单，作为交易记录（${result.retainedQuotes.join('、')}）`,
    )
  if (result.acceptanceNotes)
    kept.push(en ? 'the acceptance note on the accepted quote, with the name typed when accepting it' : '已接受报价上的接受记录（含接受时填写的姓名）')
  if (result.retainedPayments) kept.push(en ? `payment records: ${result.retainedPayments}` : `收款记录：${result.retainedPayments}`)
  if (result.retainedSlips)
    kept.push(
      en ? `bank transfer slips: ${result.retainedSlips}, with their files, as payment records` : `转账水单: ${result.retainedSlips}（连同文件，作为收款记录）`,
    )
  if (result.suppressed) kept.push(en ? 'the do-not-email entry for this address, so it is never mailed again' : '“不再发送”名单里的这个邮箱，避免再次发信')
  if (result.blockedRules) kept.push(en ? 'the blocked-sender rule for this address' : '针对这个邮箱的屏蔽规则')
  kept.push(en ? 'this request, its replies and the audit log' : '本次请求、回复和审计日志')
  if (result.filesLeft)
    kept.push(
      en
        ? `${result.filesLeft} attachment file(s) still in file storage (only their records were removed)`
        : `${result.filesLeft} 个附件文件仍在文件存储里（只删了登记）`,
    )
  return en
    ? `Erasure receipt. Removed or blanked: ${done || 'nothing'}. Kept: ${kept.join(sep)}. Legal minimum retention: ${retention.join(sep)}.`
    : `删除回执。已删除或抹掉：${done || '无'}。保留：${kept.join(sep)}。法定最低保留期：${retention.join(sep)}。`
}
