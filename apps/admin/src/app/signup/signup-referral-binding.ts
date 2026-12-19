// 开户事务内推荐码绑定适配层（server-only 事务工具，供 /api/signup/complete 在开通租户的同一平台事务中调用）。
// 任何空推荐码直接跳过；无效格式、触发器拒绝或意外异常均返回结构化原因，绝不抛错阻断开户主流程。
import type { Tx } from '@platform/db'
import { bindReferralAtSignupInTx } from '@platform/db-repositories'
import { mapReferralReasonCode, normalizeReferralCodeInput, type ReferralReasonCode } from './signup-model'

export type SignupReferralBindingResult =
  | {
      readonly attempted: false
      readonly bound: false
      readonly skipped: true
    }
  | {
      readonly attempted: true
      readonly bound: true
      readonly skipped: false
      readonly code: string
      readonly referralId: string
      readonly referrerTenantId: string
    }
  | {
      readonly attempted: true
      readonly bound: false
      readonly skipped: false
      readonly code?: string
      readonly reason: ReferralReasonCode
    }

export async function tryBindReferralAtSignupInTx(
  tx: Tx,
  input: { readonly referredTenantId: string; readonly referralCode: unknown },
): Promise<SignupReferralBindingResult> {
  const raw = input?.referralCode
  if (raw === null || raw === undefined) {
    return { attempted: false, bound: false, skipped: true }
  }
  if (typeof raw === 'string' && raw.trim().length === 0) {
    return { attempted: false, bound: false, skipped: true }
  }

  const normalized = normalizeReferralCodeInput(raw)
  if (normalized === null) {
    return { attempted: true, bound: false, skipped: false, reason: 'INVALID_CODE' }
  }

  try {
    const result = await bindReferralAtSignupInTx(tx, {
      referredTenantId: input.referredTenantId,
      code: normalized,
    })
    if (result.ok) {
      return {
        attempted: true,
        bound: true,
        skipped: false,
        code: normalized,
        referralId: result.referralId,
        referrerTenantId: result.referrerTenantId,
      }
    }
    return {
      attempted: true,
      bound: false,
      skipped: false,
      code: normalized,
      reason: mapReferralReasonCode(result.reason),
    }
  } catch {
    return {
      attempted: true,
      bound: false,
      skipped: false,
      code: normalized,
      reason: 'INVALID_CODE',
    }
  }
}
