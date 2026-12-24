'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { parseMonth, recordAgencyShareReview } from '@/server/ops-commissions'
import { OpsWriteError } from '@/server/ops-finance-write'
import { requireCommissionsStaff } from './ops-route-session'

export async function recordAgencyShareReviewAction(formData: FormData): Promise<void> {
  const month = parseMonth(formData.get('month'))
  let status = 'unavailable'
  try {
    const { db, staff, qaTenantIds } = await requireCommissionsStaff()
    if (qaTenantIds) status = 'forbidden'
    else {
      status = await recordAgencyShareReview(db, staff, {
        linkId: formData.get('linkId'),
        month: formData.get('month'),
        note: formData.get('note'),
      })
    }
  } catch (error) {
    if (!(error instanceof OpsWriteError)) throw error
    status = error.code
  }
  revalidatePath('/commissions')
  redirect(`/commissions?month=${month}&status=${status}`)
}
