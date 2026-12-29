// What the stored case says about each item of the material list. "Accepted" only where a reviewer marked the file.
import type { KybFiled } from '@/server/kyb-filed'

export type KybItemState = 'NOT_SENT' | 'SENT' | 'ASKED' | 'ASKED_AGAIN' | 'ACCEPTED'
export type KybItemSlot = 'REGISTRATION_CERT' | 'LEGAL_REP_ID' | 'UBO_DECLARATION' | 'ADDRESS_PROOF' | 'OTHER_DOCUMENT'

export function kybItemRows(input: {
  readonly filed: KybFiled | null
  /** newest first */
  readonly documents: KybFiled['documents']
  /** codes the reviewers are asking for now */
  readonly asked: readonly string[]
  /** the full form was just sent and the page not yet read again */
  readonly justSentForm: boolean
}): readonly { slot: KybItemSlot; state: KybItemState }[] {
  const { filed, documents, asked, justSentForm } = input
  const fromFile = (docType: string, code: string): KybItemState | null => {
    const latest = documents.find((doc) => doc.docType === docType)
    if (asked.includes(code)) return latest ? 'ASKED_AGAIN' : 'ASKED'
    if (!latest) return null
    if (latest.reviewStatus === 'ACCEPTED') return 'ACCEPTED'
    return latest.reviewStatus === 'REJECTED' ? 'ASKED_AGAIN' : 'SENT'
  }
  const typed = (value: boolean): KybItemState => (value || justSentForm ? 'SENT' : 'NOT_SENT')
  const rows: { slot: KybItemSlot; state: KybItemState }[] = [
    { slot: 'REGISTRATION_CERT', state: fromFile('REGISTRATION_CERT', 'BUSINESS_REGISTRATION_PROOF') ?? typed(false) },
    { slot: 'LEGAL_REP_ID', state: typed(Boolean(filed?.legalRepresentative)) },
    { slot: 'UBO_DECLARATION', state: fromFile('OWNERSHIP_PROOF', 'BENEFICIAL_OWNER_DECLARATION') ?? typed(Boolean(filed?.ubos.length)) },
  ]
  // not part of every case: listed once sent or asked for
  for (const [slot, docType, code] of [
    ['ADDRESS_PROOF', 'ADDRESS_PROOF', 'ADDRESS_UTILITY_STATEMENT'],
    ['OTHER_DOCUMENT', 'OTHER', 'AUTHORIZED_SIGNATORY_LETTER'],
  ] as const) {
    const state = fromFile(docType, code)
    if (state) rows.push({ slot, state })
  }
  return rows
}
