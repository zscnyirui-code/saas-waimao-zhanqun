// The inquiry page's way to set a follow-up date: the existing new-deal form, with this buyer chosen.
import type { Db } from '@platform/db'
import { readMerchantInquiryDetail } from './merchant-inquiries-workbench'
import type { AdminSession } from './session'

/** null when the inquiry has no contact record; the inquiry read applies tenant and own-only visibility */
export async function readFollowUpDateHref(db: Db, session: AdminSession, inquiryId: string): Promise<string | null> {
  const { inquiry } = await readMerchantInquiryDetail(db, session, inquiryId)
  return inquiry.contactId ? `/customers/open-deals?contact=${encodeURIComponent(inquiry.contactId)}` : null
}
