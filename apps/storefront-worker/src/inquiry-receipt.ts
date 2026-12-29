// D1-08: the automatic confirmation a buyer gets after sending a website inquiry. Neutral built-in wording only; nothing
// the buyer typed is repeated, and nothing is promised or advertised.
import { sendResendMail } from '@platform/adapters'
import { inquiryAlertTitle } from '@platform/core/inquiry-alert-title'
import type { Db } from '../../../packages/db/src/client.ts'
import {
  claimInquiryAlertMailsInDb,
  queueInquiryReceiptInDb,
  recordInquiryAlertMailInDb,
  recordInquiryReceiptInDb,
} from '../../../packages/db-repositories/src/public-inquiry-intake.ts'

const WORDING = {
  en: [
    'We received your inquiry - {{company}}',
    'Hello,\n\nThank you for contacting {{company}}. We have received your inquiry and will reply to you.\n\nThis is an automatic confirmation.\n\n{{company}}',
  ],
  zh: ['我们已收到您的询盘 - {{company}}', '您好，\n\n感谢联系 {{company}}。我们已收到您的询盘，会尽快回复您。\n\n本邮件为系统自动发送的确认。\n\n{{company}}'],
  'zh-TW': [
    '我們已收到您的詢價 - {{company}}',
    '您好，\n\n感謝聯絡 {{company}}。我們已收到您的詢價，會盡快回覆您。\n\n本郵件為系統自動發送的確認。\n\n{{company}}',
  ],
  es: [
    'Hemos recibido su consulta - {{company}}',
    'Hola:\n\nGracias por contactar con {{company}}. Hemos recibido su consulta y le responderemos.\n\nEste es un mensaje automático de confirmación.\n\n{{company}}',
  ],
  fr: [
    'Nous avons bien reçu votre demande - {{company}}',
    'Bonjour,\n\nMerci d’avoir contacté {{company}}. Nous avons bien reçu votre demande et nous vous répondrons.\n\nCeci est un accusé de réception automatique.\n\n{{company}}',
  ],
  de: [
    'Wir haben Ihre Anfrage erhalten - {{company}}',
    'Guten Tag,\n\nvielen Dank für Ihre Nachricht an {{company}}. Wir haben Ihre Anfrage erhalten und melden uns bei Ihnen.\n\nDies ist eine automatische Bestätigung.\n\n{{company}}',
  ],
  pt: [
    'Recebemos o seu pedido - {{company}}',
    'Olá,\n\nObrigado por contactar {{company}}. Recebemos o seu pedido e iremos responder.\n\nEsta é uma confirmação automática.\n\n{{company}}',
  ],
  ru: [
    'Мы получили ваш запрос - {{company}}',
    'Здравствуйте!\n\nСпасибо за обращение в {{company}}. Мы получили ваш запрос и ответим вам.\n\nЭто автоматическое подтверждение.\n\n{{company}}',
  ],
  ar: [
    // U+2068 … U+2069 isolate the company name, so a Latin name keeps its own order in the Arabic sentence
    'لقد استلمنا استفسارك - \u2068{{company}}\u2069',
    'مرحباً،\n\nشكراً لتواصلك مع \u2068{{company}}\u2069. لقد استلمنا استفسارك وسنرد عليك.\n\nهذه رسالة تأكيد تلقائية.\n\n\u2068{{company}}\u2069',
  ],
  ja: [
    'お問い合わせを受け付けました - {{company}}',
    '{{company}} にお問い合わせいただきありがとうございます。お問い合わせを受け付けました。追ってご返信いたします。\n\nこのメールは自動送信の確認です。\n\n{{company}}',
  ],
} as const

type Language = keyof typeof WORDING

/** Subject and body, with {{company}} still to be filled in. */
export const receiptWording = (language: Language): readonly [string, string] => WORDING[language]

/** The language of the page the buyer wrote from, else of their browser, else English. */
export function receiptLanguage(landingPath: string | null | undefined, acceptLanguage: string | null): Language {
  // Traditional Chinese has its own wording; every other tag is looked up by its two-letter language
  const code = (tag: string | undefined) => (tag && /^zh-(tw|hk|mo|hant)/i.test(tag) ? 'zh-TW' : tag?.slice(0, 2).toLowerCase())
  const fromPath = code(landingPath?.match(/^\/([a-z]{2}(?:-[A-Za-z]{2})?)(?:\/|\?|$)/)?.[1])
  const fromBrowser = code(acceptLanguage?.trim())
  const known = (code: string | undefined): code is Language => code !== undefined && code in WORDING
  return known(fromPath) ? fromPath : known(fromBrowser) ? fromBrowser : 'en'
}

function mailSender(): string {
  return process.env.RESEND_FROM_EMAIL?.trim() || process.env.MAIL_FROM?.trim() || 'no-reply@residential-agent.com'
}

/** A6-03: e-mails the members about the new inquiry. Without a key nothing is claimed and the rows stay QUEUED (not sent). */
async function sendInquiryAlerts(db: Db, tenantId: string, idempotencyKey: string): Promise<void> {
  try {
    const apiKey = process.env.RESEND_API_KEY?.trim()
    if (!apiKey) return
    for (const mail of await claimInquiryAlertMailsInDb(db, tenantId, idempotencyKey, 'resend')) {
      const title = inquiryAlertTitle(mail.locale, mail.payload)
      const result = await sendResendMail(apiKey, {
        from: mailSender(),
        to: mail.to_email,
        subject: title,
        text: mail.locale.startsWith('zh')
          ? `${title}\n\n请登录商户后台，在通知或询盘中查看并回复。`
          : `${title}\n\nSign in to your dashboard and open Notifications or Inquiries to read and reply.`,
        idempotencyKey: mail.delivery_id,
        ...(mail.send_at ? { scheduledAt: mail.send_at.toISOString() } : {}),
      })
      await recordInquiryAlertMailInDb(db, tenantId, mail.delivery_id, result)
    }
  } catch (error) {
    console.error('inquiry alert not sent:', error instanceof Error ? error.message : 'unknown error')
  }
}

/** Never throws: the inquiry is already stored and the buyer's submit must not fail because of the confirmation. */
export async function sendInquiryReceipt(
  db: Db,
  tenantId: string,
  idempotencyKey: string,
  landingPath: string | null | undefined,
  acceptLanguage: string | null,
): Promise<void> {
  void sendInquiryAlerts(db, tenantId, idempotencyKey)
  try {
    const apiKey = process.env.RESEND_API_KEY?.trim()
    const sender = mailSender()
    const language = receiptLanguage(landingPath, acceptLanguage)
    const [subject, body] = WORDING[language]
    const mail = await queueInquiryReceiptInDb(db, tenantId, {
      idempotencyKey,
      fromEmail: (sender.match(/<([^>]+)>/)?.[1] ?? sender).toLowerCase(),
      subject,
      body,
      chinese: language.startsWith('zh'),
      provider: apiKey ? 'resend' : null,
      inboundDomain: apiKey ? process.env.INBOUND_MAIL_DOMAIN?.trim() : null,
    })
    // without a key the row stays QUEUED, which the merchant's delivery list shows as not sent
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
    await recordInquiryReceiptInDb(db, tenantId, mail.id, result)
  } catch (error) {
    console.error('inquiry receipt not sent:', error instanceof Error ? error.message : 'unknown error')
  }
}
