// D1-PUBLIC-INQUIRY-INSERT-PG: public write-only inquiry intake repository.
// Uses edge entry (app_public) only; never queries, returns, or exposes historical rows or inquiry IDs.
import { createHash, randomUUID } from 'node:crypto'
import { AppError, toAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput, isValidUuid } from './helpers.ts'

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_.:-]{16,128}$/
const EMAIL_RE = /^[^@\s]+@[^@\s]+$/
const COUNTRY_RE = /^[A-Z]{2}$/
const LANGUAGE_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/
const TIME_ZONE_RE = /^[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+){0,2}$/
const UTM_KEYS = new Set(['source', 'medium', 'campaign', 'term', 'content'])
const ALLOWED_INPUT_KEYS = new Set([
  'idempotencyKey',
  'message',
  'consent',
  'buyerName',
  'buyerEmail',
  'buyerPhone',
  'buyerCompany',
  'buyerCountry',
  'buyerTimeZone',
  'language',
  'subject',
  'shippingAddress',
  'preferredCallTime',
  'intakeSignals',
  'referrerUrl',
  'landingUrl',
  'utm',
  'viewedProductIds',
  'firstTouch',
  'sourcePostId',
  'isTest',
  'attachments',
])

/** A buyer's file that already passed the entry's type, size and virus checks. */
export interface PublicInquiryAttachment {
  readonly fileName: string
  readonly mimeType: string
  readonly content: Uint8Array
}

export interface PublicInquiryTarget {
  readonly tenantId: string
  readonly siteId?: string | null
}

export interface PublicInquirySubmission {
  readonly idempotencyKey: string
  readonly message: string
  readonly consent: Readonly<Record<string, unknown>>
  readonly buyerName?: string | null
  readonly buyerEmail?: string | null
  readonly buyerPhone?: string | null
  readonly buyerCompany?: string | null
  readonly buyerCountry?: string | null
  readonly buyerTimeZone?: string | null
  readonly language?: string | null
  readonly subject?: string | null
  readonly shippingAddress?: string | null
  readonly preferredCallTime?: string | null
  readonly intakeSignals?: Readonly<Record<string, unknown>>
  readonly referrerUrl?: string | null
  readonly landingUrl?: string | null
  readonly utm?: Readonly<Partial<Record<'source' | 'medium' | 'campaign' | 'term' | 'content', string>>>
  readonly viewedProductIds?: readonly string[]
  readonly firstTouch?: Readonly<Record<string, unknown>> | null
  readonly sourcePostId?: string | null
  readonly isTest?: boolean
  readonly attachments?: readonly PublicInquiryAttachment[]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function assertOptionalString(value: unknown, fieldName: string, maxLen: number, pattern?: RegExp): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || value.length > maxLen) {
    throw new AppError('invalid_input', `Invalid ${fieldName}`)
  }
  if (pattern && !pattern.test(value)) {
    throw new AppError('invalid_input', `Invalid ${fieldName}`)
  }
  return value
}

function assertNonBlankOptionalString(value: unknown, fieldName: string, maxLen: number): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > maxLen) {
    throw new AppError('invalid_input', `Invalid ${fieldName}`)
  }
  return value.trim()
}

function assertJsonObject(value: unknown, fieldName: string, maxBytes?: number): string {
  if (!isPlainObject(value)) {
    throw new AppError('invalid_input', `${fieldName} must be a JSON object`)
  }
  const serialized = JSON.stringify(value)
  if (maxBytes !== undefined && serialized.length > maxBytes) {
    throw new AppError('invalid_input', `${fieldName} exceeds maximum size`)
  }
  return serialized
}

function assertOptionalUtm(value: unknown): string {
  if (value === undefined || value === null) return '{}'
  if (!isPlainObject(value)) {
    throw new AppError('invalid_input', 'utm must be a JSON object')
  }
  for (const key of Object.keys(value)) {
    if (!UTM_KEYS.has(key)) {
      throw new AppError('invalid_input', 'utm contains unsupported key')
    }
  }
  const serialized = JSON.stringify(value)
  if (serialized.length > 1500) {
    throw new AppError('invalid_input', 'utm exceeds maximum size')
  }
  return serialized
}

function assertViewedProductIds(value: unknown): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length > 50) {
    throw new AppError('invalid_input', 'viewedProductIds must be an array of at most 50 UUIDs')
  }
  return value.map((item) => {
    if (!isValidUuid(item)) {
      throw new AppError('invalid_input', 'viewedProductIds must contain valid UUIDs')
    }
    return item.toLowerCase()
  })
}

/**
 * Public write-only website inquiry intake (`app_public` / edge entry).
 * Returns an opaque acknowledgement `{ accepted: true }` for both first and idempotent duplicate submissions.
 * Never queries or returns inquiry IDs, historical rows, contact details, or duplicate status.
 */
export async function acceptPublicInquiryInDb(
  db: Db,
  target: PublicInquiryTarget,
  input: PublicInquirySubmission,
  /** Called once a new inquiry is written, with its id (the buyer role cannot read it back) */
  onStored?: (inquiryId: string) => void,
): Promise<{ readonly accepted: true }> {
  if (db.roles.length !== 1 || db.roles[0] !== 'app_public') {
    throw new AppError('forbidden', 'Edge entry required')
  }
  const tenantId = assertUuidInput(target?.tenantId, 'tenantId')
  const siteId = target?.siteId === undefined || target.siteId === null ? null : assertUuidInput(target.siteId, 'siteId')

  if (!isPlainObject(input) || Object.keys(input).some((key) => !ALLOWED_INPUT_KEYS.has(key))) {
    throw new AppError('invalid_input', 'Invalid inquiry submission')
  }

  const idempotencyKey = input.idempotencyKey
  if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
    throw new AppError('invalid_input', 'Invalid idempotencyKey')
  }

  const message = input.message
  if (typeof message !== 'string' || message.trim().length === 0 || message.length > 20000) {
    throw new AppError('invalid_input', 'Invalid message')
  }

  const consentJson = assertJsonObject(input.consent, 'consent')
  const intakeSignalsJson = input.intakeSignals === undefined ? '{}' : assertJsonObject(input.intakeSignals, 'intakeSignals', 4000)
  const utmJson = assertOptionalUtm(input.utm)
  const firstTouchJson = input.firstTouch === undefined || input.firstTouch === null ? null : assertJsonObject(input.firstTouch, 'firstTouch', 4000)

  const buyerName = assertOptionalString(input.buyerName, 'buyerName', 200)
  const buyerEmail = assertOptionalString(input.buyerEmail, 'buyerEmail', 320, EMAIL_RE)
  const buyerPhone = assertOptionalString(input.buyerPhone, 'buyerPhone', 50)
  const buyerCompany = assertOptionalString(input.buyerCompany, 'buyerCompany', 300)
  const buyerCountry = assertOptionalString(input.buyerCountry, 'buyerCountry', 2, COUNTRY_RE)
  const buyerTimeZone = assertOptionalString(input.buyerTimeZone, 'buyerTimeZone', 128, TIME_ZONE_RE)
  const language = assertOptionalString(input.language, 'language', 64, LANGUAGE_RE)
  const subject = assertOptionalString(input.subject, 'subject', 500)
  const shippingAddress = assertNonBlankOptionalString(input.shippingAddress, 'shippingAddress', 512)
  const preferredCallTime = assertNonBlankOptionalString(input.preferredCallTime, 'preferredCallTime', 200)
  const referrerUrl = assertOptionalString(input.referrerUrl, 'referrerUrl', 2048)
  const landingUrl = assertOptionalString(input.landingUrl, 'landingUrl', 2048)
  const viewedProductIds = assertViewedProductIds(input.viewedProductIds)
  const sourcePostId = input.sourcePostId === undefined || input.sourcePostId === null ? null : assertUuidInput(input.sourcePostId, 'sourcePostId')
  if (input.isTest !== undefined && typeof input.isTest !== 'boolean') {
    throw new AppError('invalid_input', 'isTest must be a boolean')
  }
  const isTest = input.isTest ?? false

  const attachments = input.attachments ?? []
  // The buyer role cannot read the inquiry back, so the entry names it for the files that belong to it.
  const inquiryId = randomUUID()

  let stored = false
  try {
    await db.asPublic({ tenantId }, async (tx) => {
      // 0500_d1_inquiry_intake.sql + 1451_d1_inquiry_shipping_and_call_time.sql:
      // app_public has column-level INSERT only (no SELECT).
      // Use ON CONFLICT DO NOTHING without naming conflict columns and without RETURNING.
      const result = await tx.query(
        `INSERT INTO public.inquiry (
           id, tenant_id, site_id, channel, idempotency_key,
           buyer_name, buyer_email, buyer_phone, buyer_company,
           buyer_country, buyer_time_zone, language, subject, message,
           consent, intake_signals, referrer_url, landing_url,
           utm, viewed_product_ids, first_touch, source_post_id, is_test,
           shipping_address, preferred_call_time
         ) VALUES (
           $22::uuid, $1::uuid, $2::uuid, 'WEB_FORM', $3,
           $4, $5, $6, $7,
           $8, $9, $10, $11, $12,
           $13::jsonb, $14::jsonb, $15, $16,
           $17::jsonb, $18::uuid[], $19::jsonb, $20::uuid, $21,
           $23, $24
         )
         ON CONFLICT DO NOTHING`,
        [
          tenantId,
          siteId,
          idempotencyKey,
          buyerName,
          buyerEmail,
          buyerPhone,
          buyerCompany,
          buyerCountry,
          buyerTimeZone,
          language,
          subject,
          message,
          consentJson,
          intakeSignalsJson,
          referrerUrl,
          landingUrl,
          utmJson,
          viewedProductIds,
          firstTouchJson,
          sourcePostId,
          isTest,
          inquiryId,
          shippingAddress,
          preferredCallTime,
        ],
      )
      stored = result.rowCount > 0
      // A repeat stores nothing, so its files were already stored with the first copy.
      for (const file of stored ? attachments : []) {
        const attachmentId = randomUUID()
        await tx.query(
          `INSERT INTO public.inquiry_attachment (id, tenant_id, inquiry_id, file_name, mime_type, size_bytes, sha256, storage_key)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            attachmentId,
            tenantId,
            inquiryId,
            file.fileName,
            file.mimeType,
            file.content.byteLength,
            createHash('sha256').update(file.content).digest('hex'),
            `db/${attachmentId}`,
          ],
        )
        await tx.query('INSERT INTO public.inquiry_attachment_file (attachment_id, tenant_id, content) VALUES ($1, $2, $3)', [
          attachmentId,
          tenantId,
          Buffer.from(file.content),
        ])
      }
    })
  } catch (err) {
    throw toAppError(err)
  }

  // D1-06: a repeat of the same submission stores nothing, so the caller must not announce it again.
  if (stored) onStored?.(inquiryId)
  return { accepted: true }
}

export interface InquiryReceiptMail {
  readonly id: string
  readonly from_name: string | null
  readonly from_email: string
  readonly to_email: string
  readonly reply_to_email: string | null
  readonly subject: string
  readonly body_text: string
}

/**
 * D1-08: queue the one confirmation mail of a website inquiry. Returns it only the first time and only when it may be sent
 * (not test, not spam, not on the do-not-send list, sending not paused). `provider` null means no mail is configured.
 */
export async function queueInquiryReceiptInDb(
  db: Db,
  tenantId: string,
  input: {
    readonly idempotencyKey: string
    readonly fromEmail: string
    readonly subject: string
    readonly body: string
    readonly chinese: boolean
    readonly provider: string | null
    /** Set when inbound mail is configured: the reply-to becomes this inquiry's own address on the domain. */
    readonly inboundDomain?: string | null
  },
): Promise<InquiryReceiptMail | null> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  return db.asPublic({ tenantId: tenant }, async (tx) => {
    if (input.inboundDomain) await tx.query(`SELECT set_config('app.inbound_mail_domain', $1, true)`, [input.inboundDomain])
    const { rows } = await tx.query<InquiryReceiptMail & { status: string }>('SELECT * FROM d1_queue_inquiry_receipt($1, $2, $3, $4, $5, $6)', [
      input.idempotencyKey,
      input.fromEmail,
      input.subject,
      input.body,
      input.chinese,
      input.provider,
    ])
    const row = rows[0]
    return row && row.status === 'QUEUED' ? row : null
  })
}

export async function recordInquiryReceiptInDb(db: Db, tenantId: string, id: string, result: { messageId: string } | { failure: string }): Promise<void> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  await db.asPublic({ tenantId: tenant }, (tx) =>
    tx.query('SELECT d1_record_inquiry_receipt($1::uuid, $2, $3)', [
      id,
      'messageId' in result ? result.messageId : null,
      'failure' in result ? result.failure : null,
    ]),
  )
}

export interface InquiryAlertMail {
  readonly delivery_id: string
  readonly to_email: string
  readonly locale: string
  readonly payload: { readonly country?: string; readonly product?: string; readonly quantity?: number }
  /** Set when the member is in quiet hours: the time they end. */
  readonly send_at: Date | null
}

/** A6-06: the merchant e-mails about this website inquiry that nobody has handled yet; each is returned once. */
export async function claimInquiryAlertMailsInDb(db: Db, tenantId: string, idempotencyKey: string, provider: string): Promise<InquiryAlertMail[]> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  return db.asPublic({ tenantId: tenant }, async (tx) => {
    const { rows } = await tx.query<InquiryAlertMail>('SELECT * FROM a6_claim_inquiry_mails($1, $2)', [idempotencyKey, provider])
    return rows
  })
}

export async function recordInquiryAlertMailInDb(db: Db, tenantId: string, id: string, result: { messageId: string } | { failure: string }): Promise<void> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  await db.asPublic({ tenantId: tenant }, (tx) =>
    tx.query('SELECT a6_record_inquiry_mail($1::uuid, $2, $3)', [
      id,
      'messageId' in result ? result.messageId : null,
      'failure' in result ? result.failure : null,
    ]),
  )
}
