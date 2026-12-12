import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertOptionalDateString, assertUuidInput } from './helpers.ts'

export interface InquiryRetentionPreviewInput {
  readonly tenantId: string
  readonly asOfDate: string
  readonly limit?: number
}

export interface InquiryRetentionCandidate {
  readonly inquiryId: string
  readonly purgeAfter: string
}

/**
 * D2-11 / R-032 / R-120. Trusted tenant-worker preview only: the transaction cannot write.
 * A later cleanup must recheck its criteria; this snapshot is not authorisation to delete.
 */
export async function previewInquiryRetentionInDb(db: Db, input: InquiryRetentionPreviewInput): Promise<readonly InquiryRetentionCandidate[]> {
  const tenantId = assertUuidInput(input.tenantId, 'tenantId')
  const date = assertOptionalDateString(input.asOfDate, 'asOfDate')
  if (!date || date.startsWith('0000-')) throw new AppError('validation_failed', 'asOfDate must be a valid Gregorian YYYY-MM-DD date')
  const limit = input.limit === undefined ? 100 : input.limit
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new AppError('invalid_input', 'limit must be an integer from 1 to 200')

  return db.asTenant({ tenantId, userId: null, actor: 'SYSTEM', readOnly: true }, async (tx) => {
    // Use the stored policy deadline, never recompute it from age or status. All payment
    // requests reference a quote; excluding linked quotes also protects their payments.
    const result = await tx.query<{ inquiryId: string; purgeAfter: string }>(
      `SELECT i.id AS "inquiryId", to_char(i.pii_purge_after, 'YYYY-MM-DD') AS "purgeAfter"
       FROM inquiry i
       WHERE i.tenant_id = $1::uuid AND i.pii_purge_after <= $2::date
         AND NOT EXISTS (SELECT 1 FROM quote q WHERE q.tenant_id = i.tenant_id AND q.inquiry_id = i.id)
       ORDER BY i.pii_purge_after, i.id
       LIMIT $3::int`,
      [tenantId, date, limit],
    )
    return result.rows
  })
}
