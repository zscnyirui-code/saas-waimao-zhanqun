// D3: the conversation on one inquiry, oldest first: what the buyer wrote and every mail that went back.
// Inbound buyer mail (D3-11) is read here as further 'buyer' entries.
import type { Db } from '@platform/db'

type Tx = Parameters<Parameters<Db['asTenant']>[1]>[0]

export interface InquiryThreadEntry {
  readonly id: string
  readonly kind: 'buyer' | 'reply' | 'receipt'
  readonly atIso: string
  /** null = this role does not see message text. */
  readonly body: string | null
  readonly subject?: string
  /** The member who sent a reply. */
  readonly author?: string | null
  readonly toEmail?: string
  readonly status?: string
  readonly deliveryEnvironment?: 'LIVE' | 'SANDBOX_QUEUE'
  readonly fromEmail?: string
  readonly attachmentNames?: readonly string[]
  readonly automatic?: boolean
  readonly senderUnverified?: boolean
  readonly copySent?: boolean
}

export async function readInquiryThreadInTx(
  tx: Tx,
  inquiry: { readonly id: string; readonly message: string; readonly receivedAt: Date },
  redacted: boolean,
): Promise<readonly InquiryThreadEntry[]> {
  const sent = await tx.query<{
    id: string
    kind: string
    status: string
    to_email: string
    subject: string
    body_text: string
    provider: string | null
    author: string | null
    created_at: Date
  }>(
    `SELECT o.id, o.kind, o.status, o.to_email, o.subject, o.body_text, o.provider, o.created_at,
            coalesce(nullif(btrim(u.display_name), ''), split_part(u.email, '@', 1)) AS author
       FROM outbound_message o
       LEFT JOIN user_account u ON u.id = o.approved_by
      WHERE o.tenant_id = app_tenant_id() AND o.inquiry_id = $1::uuid AND o.kind IN ('REPLY', 'RECEIPT')
      ORDER BY o.created_at, o.id`,
    [inquiry.id],
  )
  const answers = await tx.query<{
    id: string
    from_email: string
    subject: string
    body_text: string
    attachment_names: string[]
    automatic: boolean
    sender_unverified: boolean
    copy_status: string | null
    received_at: Date
  }>(
    `SELECT m.id, m.from_email, m.subject, m.body_text, m.attachment_names, m.automatic, m.sender_unverified, m.received_at,
            o.status AS copy_status
       FROM inbound_message m
       LEFT JOIN outbound_message o ON o.tenant_id = m.tenant_id AND o.id = m.copy_message_id
      WHERE m.tenant_id = app_tenant_id() AND m.inquiry_id = $1::uuid
      ORDER BY m.received_at, m.id`,
    [inquiry.id],
  )
  const entries: InquiryThreadEntry[] = [
    { id: inquiry.id, kind: 'buyer', atIso: inquiry.receivedAt.toISOString(), body: inquiry.message },
    ...sent.rows.map(
      (o): InquiryThreadEntry => ({
        id: o.id,
        kind: o.kind === 'RECEIPT' ? 'receipt' : 'reply',
        atIso: o.created_at.toISOString(),
        // reply text can carry the buyer's contact details, so roles that see those redacted get none
        body: redacted ? null : o.body_text,
        subject: o.subject,
        author: o.author,
        toEmail: redacted ? '***' : o.to_email,
        status: o.status,
        deliveryEnvironment: o.provider ? 'LIVE' : 'SANDBOX_QUEUE',
      }),
    ),
    ...answers.rows.map(
      (m): InquiryThreadEntry => ({
        id: m.id,
        kind: 'buyer',
        atIso: m.received_at.toISOString(),
        body: redacted ? null : m.body_text,
        ...(redacted ? {} : { subject: m.subject, attachmentNames: m.attachment_names }),
        fromEmail: redacted ? '***' : m.from_email,
        automatic: m.automatic,
        senderUnverified: m.sender_unverified,
        // no copy was queued (no mailbox on file, or the merchant wrote it): nothing to report
        ...(m.copy_status === null ? {} : { copySent: m.copy_status === 'SENT' || m.copy_status === 'DELIVERED' }),
      }),
    ),
  ]
  return entries.sort((a, b) => a.atIso.localeCompare(b.atIso))
}
