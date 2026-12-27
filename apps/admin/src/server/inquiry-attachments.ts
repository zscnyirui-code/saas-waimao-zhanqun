// D1-03: a member downloads a file the buyer sent with an inquiry. The same people who may read the buyer's contact details
// and that inquiry; the bytes pass the virus scanner before they leave.
import { inspectForViruses } from '@platform/adapters/clamav-scan'
import { AppError, type Role } from '@platform/core'
import type { Db } from '@platform/db'
import type { AdminSession } from '@/server/session'

/** The scanner answered that it cannot look inside this file, so it is never served. */
export class UncheckableFile extends Error {}

export async function readMerchantInquiryAttachment(db: Db, session: AdminSession, inquiryId: string, attachmentId: string) {
  const file = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const member = (
      await tx.query<{ role: Role; can_view: boolean; own_only: boolean }>(
        `SELECT m.role, app_member_can(app_tenant_id(), 'inquiry.view', 'read') AS can_view, t.sales_sees_own_inquiries_only AS own_only
           FROM membership m JOIN tenant t ON t.id = m.tenant_id
          WHERE m.tenant_id = app_tenant_id() AND m.user_id = app_user_id() AND m.status = 'ACTIVE'
            AND t.status IN ('ONBOARDING', 'ACTIVE')`,
      )
    ).rows[0]
    if (!member?.can_view || member.role === 'VIEWER') throw new AppError('forbidden', 'insufficient permission to open attachments')
    const res = await tx.query<{ file_name: string; mime_type: string; content: Uint8Array }>(
      `SELECT a.file_name, a.mime_type, f.content
         FROM inquiry_attachment a
         JOIN inquiry_attachment_file f ON f.tenant_id = a.tenant_id AND f.attachment_id = a.id
         JOIN inquiry i ON i.tenant_id = a.tenant_id AND i.id = a.inquiry_id
        WHERE a.tenant_id = app_tenant_id() AND a.id = $1::uuid AND i.id = $2::uuid AND i.is_test = false
          AND a.scan_status <> 'INFECTED' AND (NOT $3::boolean OR i.assignee_id = app_user_id())`,
      [attachmentId, inquiryId, member.role === 'SALES' && member.own_only],
    )
    const row = res.rows[0]
    if (!row) throw new AppError('not_found', 'attachment not found')
    return { fileName: row.file_name, mimeType: row.mime_type, content: Buffer.from(row.content) }
  })
  const scan = await inspectForViruses(file.content)
  if (scan.status === 'unscannable') throw new UncheckableFile()
  if (scan.status === 'infected') throw new AppError('forbidden', 'the file did not pass the virus check', { reason: 'infected' })
  if (scan.status === 'unavailable') throw new AppError('external_unavailable', 'the virus scanner is not available, try again later')
  return file
}
