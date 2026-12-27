// I5-04: the one acknowledgement a buyer gets after sending a data request from a merchant's site. Neutral built-in wording;
// nothing the buyer typed is repeated, and no identity is claimed to be checked.
import { sendResendMail } from '@platform/adapters'
import type { Db } from '../../../packages/db/src/client.ts'

const WORDING = {
  en: [
    'We received your data request - {{company}}',
    'Hello,\n\n{{company}} has received a request about personal data for this email address. They may first ask you to confirm that the address is yours, and will answer you.\n\nIf you did not send it, you can ignore this message.\n\n{{company}}',
  ],
  zh: [
    '我们已收到您的个人数据请求 - {{company}}',
    '您好，\n\n{{company}} 收到了一项针对此邮箱的个人数据请求。对方可能会先请您确认邮箱确属本人，之后给您答复。\n\n如果这不是您提交的，请忽略本邮件。\n\n{{company}}',
  ],
  'zh-TW': [
    '我們已收到您的個人資料請求 - {{company}}',
    '您好，\n\n{{company}} 收到了一項針對此信箱的個人資料請求。對方可能會先請您確認信箱確屬本人，之後給您答覆。\n\n如果這不是您提交的，請忽略本郵件。\n\n{{company}}',
  ],
} as const

/** Never throws: the request is already stored and the buyer's submit must not fail because of this mail. */
export async function sendDsarAck(db: Db, tenantId: string, requestKey: string, acceptLanguage: string | null): Promise<void> {
  try {
    const apiKey = process.env.RESEND_API_KEY?.trim()
    const sender = process.env.RESEND_FROM_EMAIL?.trim() || process.env.MAIL_FROM?.trim() || 'no-reply@residential-agent.com'
    const chinese = /^\s*zh/i.test(acceptLanguage ?? '')
    const traditional = /^\s*zh-(tw|hk|mo|hant)/i.test(acceptLanguage ?? '')
    const [subject, body] = WORDING[traditional ? 'zh-TW' : chinese ? 'zh' : 'en']
    const { rows } = await db.asPublic({ tenantId }, (tx) =>
      tx.query<{
        id: string
        from_email: string
        from_name: string | null
        to_email: string
        reply_to_email: string | null
        subject: string
        body_text: string
      }>('SELECT * FROM i5_queue_dsar_ack($1, $2, $3, $4, $5, $6)', [
        requestKey,
        (sender.match(/<([^>]+)>/)?.[1] ?? sender).toLowerCase(),
        subject,
        body,
        chinese,
        apiKey ? 'resend' : null,
      ]),
    )
    const mail = rows[0]
    // without a key the row stays QUEUED (not sent)
    if (!mail || !apiKey) return
    const name = (mail.from_name ?? '').replace(/["<>\r\n]/g, '').trim()
    const result = await sendResendMail(apiKey, {
      from: name ? `"${name}" <${mail.from_email}>` : mail.from_email,
      to: mail.to_email,
      ...(mail.reply_to_email ? { replyTo: mail.reply_to_email } : {}),
      subject: mail.subject,
      text: mail.body_text,
      idempotencyKey: mail.id,
    })
    await db.asPublic({ tenantId }, (tx) =>
      tx.query('SELECT i5_record_dsar_ack($1::uuid, $2, $3)', [
        mail.id,
        'messageId' in result ? result.messageId : null,
        'failure' in result ? result.failure : null,
      ]),
    )
  } catch (error) {
    console.error('data request acknowledgement not sent:', error instanceof Error ? error.message : 'unknown error')
  }
}
