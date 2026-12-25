'use server'

// 运营台 /referrals 写入口：登记新的平台级返利比例（只增不改、不追溯；审计日志由数据库触发器写入）。
// 失败一律带白名单状态码重定向回 /referrals，不回显数据库错误细节。

import { isAppError } from '@platform/core'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { getOpsDb } from '@/server/db'
import { verifyReferralsStaffRoleInDb } from '@/server/ops-referrals'
import { setReferralShareRateInDb } from '../../../../../packages/db-repositories/src/referral.ts'
import { requireReferralsOpsSession } from './ops-route-session'
import { canWriteReferralShareRate, parseShareRateForm, type ReferralsStatus } from './referrals-model'

export async function setReferralShareRateAction(formData: FormData): Promise<void> {
  const session = await requireReferralsOpsSession('/referrals')
  let status: ReferralsStatus = 'saved'
  if (session.qaTenantIds !== undefined) {
    status = 'forbidden'
  } else {
    const parsed = parseShareRateForm(formData)
    try {
      const db = await getOpsDb()
      const staffCheck = await verifyReferralsStaffRoleInDb(db, {
        staffId: session.staffId,
        email: session.email,
        qaTenantIds: session.qaTenantIds,
        reason: '运营台校验推荐返利比例写权限',
      })
      if (!staffCheck.allowed || !canWriteReferralShareRate(staffCheck.staffRole)) {
        status = 'forbidden'
      } else if (!parsed.ok) {
        status = 'invalid'
      } else {
        await setReferralShareRateInDb(db, {
          staffId: session.staffId,
          reason: parsed.reason,
          shareBps: parsed.shareBps,
          effectiveFrom: parsed.effectiveFrom,
        })
      }
    } catch (error) {
      if (isAppError(error) && error.code === 'forbidden') status = 'forbidden'
      else if (isAppError(error) && error.code === 'invalid_input') status = 'invalid'
      else if (error instanceof Error && /retroactive|追溯|effective_from/i.test(error.message)) status = 'invalid'
      else status = 'unavailable'
    }
  }
  revalidatePath('/referrals')
  redirect(`/referrals?status=${status}`)
}
