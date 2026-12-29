// D3: the conversation on one inquiry, oldest first: what the buyer wrote and every mail that went back.
// Inbound buyer mail (D3-11) is read here as further 'buyer' entries.
import type { Db } from '@platform/db'
import type { InquiryThreadEntry } from '@/lib/inquiry-thread-entry'

type Tx = Parameters<Parameters<Db['asTenant']>[1]>[0]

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
    copy_without_files: boolean
    received_at: Date
  }>(
    `SELECT m.id, m.from_email, m.subject, m.body_text, m.attachment_names, m.automatic, m.sender_unverified, m.received_at,
            o.status AS copy_status,
            -- the mail webhook says so above the first blank line of the copy; the buyer's own words come after it
            coalesce(strpos(split_part(o.body_text, E'\\n\\n', 1), E'\\nAttachments too large to copy') > 0, false) AS copy_without_files
       FROM inbound_message m
       LEFT JOIN outbound_message o ON o.tenant_id = m.tenant_id AND o.id = m.copy_message_id
      WHERE m.tenant_id = app_tenant_id() AND m.inquiry_id = $1::uuid
      ORDER BY m.received_at, m.id`,
    [inquiry.id],
  )
  const inquirer = await tx.query<{ buyer_email: string | null }>('SELECT buyer_email FROM inquiry WHERE tenant_id = app_tenant_id() AND id = $1::uuid', [
    inquiry.id,
  ])
  const address = (value: string | null | undefined) => (value ?? '').trim().toLowerCase()
  const asked = address(inquirer.rows[0]?.buyer_email)
  // a colleague writing into the thread from their own mailbox is not somebody else posing as the buyer
  const members = await tx.query<{ email: string | null }>(
    `SELECT u.email FROM membership m JOIN user_account u ON u.id = m.user_id WHERE m.tenant_id = app_tenant_id() AND m.status = 'ACTIVE'`,
  )
  const own = new Set(members.rows.map((m) => address(m.email)))
  // the file names can carry the buyer's contact details, like the message text of later mails
  const files = redacted
    ? []
    : (
        await tx.query<{ id: string; file_name: string; size_bytes: number }>(
          `SELECT a.id, a.file_name, a.size_bytes::int AS size_bytes
             FROM inquiry_attachment a
             JOIN inquiry_attachment_file f ON f.tenant_id = a.tenant_id AND f.attachment_id = a.id
            WHERE a.tenant_id = app_tenant_id() AND a.inquiry_id = $1::uuid
            ORDER BY a.file_name, a.id`,
          [inquiry.id],
        )
      ).rows.map((a) => ({ id: a.id, fileName: a.file_name, sizeBytes: a.size_bytes }))
  const entries: InquiryThreadEntry[] = [
    {
      id: inquiry.id,
      kind: 'buyer',
      atIso: inquiry.receivedAt.toISOString(),
      body: inquiry.message,
      ...(files.length > 0 ? { attachments: files } : {}),
    },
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
        // the address is only what the mail says about itself, so it never vouches for a colleague
        ...(own.has(address(m.from_email)) && address(m.from_email) !== asked ? { teamAddress: true } : {}),
        ...(m.from_email.includes('@') ? {} : { unknownSender: true }),
        ...(asked && m.from_email.includes('@') && address(m.from_email) !== asked && !own.has(address(m.from_email)) ? { otherAddress: true } : {}),
        // no copy was queued (no mailbox on file, or the merchant wrote it): nothing to report
        ...(m.copy_status === null ? {} : { copySent: m.copy_status === 'SENT' || m.copy_status === 'DELIVERED' }),
        ...(m.copy_without_files ? { copyWithoutFiles: true } : {}),
      }),
    ),
  ]
  return entries.sort((a, b) => a.atIso.localeCompare(b.atIso))
}
