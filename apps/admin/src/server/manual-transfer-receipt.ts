import { toBigIntSafe, toIsoString, toShortWalletCode } from '@/app/api/wallet/_shared'

export interface PendingManualTransferRow {
  readonly id: string
  readonly currency: string
  readonly amount_minor: string
  readonly note: string | null
  readonly created_at: Date | string
  readonly slip_storage_key: string | null
}

/** One canonical pending receipt for POST, replay and the reloaded transfer page.
 * An object key is a recorded reference, not proof of file name, bytes or MIME type.
 */
export function parseManualTransferNote(rawNote: string | null) {
  const note = rawNote ?? ''
  const sep = note.indexOf(' | ')
  const suffix = sep < 0 ? '' : note.slice(sep + 3).trim()
  // Older rows used this suffix for either payer or free-form note. Do not claim a payer without provenance.
  const payer = suffix.startsWith('payer:v1:') ? suffix.slice('payer:v1:'.length).trim() : null
  return {
    remittanceRef: (sep < 0 ? note : note.slice(0, sep)).trim() || null,
    payerAccountName: payer || null,
  }
}

export function buildManualTransferReceipt(row: PendingManualTransferRow) {
  return {
    transferId: toShortWalletCode(row.id, 'TRF'),
    currency: row.currency,
    amountMinor: toBigIntSafe(row.amount_minor).toString(),
    status: 'PENDING_REVIEW' as const,
    ...parseManualTransferNote(row.note),
    submittedAt: toIsoString(row.created_at),
    attachmentState: row.slip_storage_key ? ('STORAGE_REFERENCE_RECORDED' as const) : ('NOT_STORED' as const),
  }
}
