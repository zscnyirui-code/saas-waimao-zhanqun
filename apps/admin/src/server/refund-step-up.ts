// Two-factor confirmation for refunds, checked against the member's own enrolled authenticator in every profile.
import { isAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { verifyMerchantTotpFactorInDb } from '@platform/db-repositories/merchant-auth-pg'
import { totpEnv } from './auth'
import type { AdminSession } from './session'
import { loadTwoFactorStatus } from './two-factor-pg'

export class StepUpRefused extends Error {
  constructor(readonly reason: 'code_required' | 'code_rejected' | 'not_enrolled' | 'locked') {
    super(`step-up refused: ${reason}`)
  }
}

/** 428 asks for a code; it is not 401/403, which the finance page treats as losing access altogether. */
export function stepUpResponse({ reason }: StepUpRefused): Response {
  return Response.json(
    { code: 'step_up_required', error: 'step_up_required', reason },
    { status: reason === 'locked' ? 429 : 428, headers: { 'Cache-Control': 'private, no-store' } },
  )
}

export async function verifyRefundStepUp(db: Db, session: AdminSession, rawCode: string | null | undefined): Promise<void> {
  // Asked first: the verifier counts an unenrolled member as a failed sign-in attempt, and five of those lock them out.
  if (!(await loadTwoFactorStatus(db, session)).enabled) throw new StepUpRefused('not_enrolled')
  const code = (rawCode ?? '').trim()
  if (!/^\d{6}$/.test(code)) throw new StepUpRefused('code_required')
  let result: Awaited<ReturnType<typeof verifyMerchantTotpFactorInDb>>
  try {
    result = await verifyMerchantTotpFactorInDb(db, { userId: session.userId, tenantId: session.tenantId, code, env: totpEnv() })
  } catch (error) {
    // A stored secret that cannot be decrypted cannot confirm anything.
    if (isAppError(error) && error.code === 'unauthenticated') throw new StepUpRefused('code_rejected')
    throw error
  }
  if (result.verified) return
  if (result.reason === 'locked') throw new StepUpRefused('locked')
  throw new StepUpRefused('code_rejected')
}
