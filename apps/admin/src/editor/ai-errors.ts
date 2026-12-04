// AI 一句话修改的错误文案（FU-C3-PUCK-D-GW 1E）：按 AppError.code 查 i18n 文案，
// 不使用 message 与 details——网关与路由的消息里有端点键、供应商名与任务键，不能给商户看。
import { AppError, type ErrorCode } from '@platform/core'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'

type AiErrKey =
  | 'aiErrInsufficientBalance'
  | 'aiErrBudgetExceeded'
  | 'aiErrConsentRequired'
  | 'aiErrEligibilityRequired'
  | 'aiErrDataLevelForbidden'
  | 'aiErrModelNotReady'
  | 'aiErrDuplicateRequest'
  | 'aiErrRateLimited'
  | 'aiErrTryAgain'

const KEY_BY_CODE: Partial<Record<ErrorCode, AiErrKey>> = {
  insufficient_balance: 'aiErrInsufficientBalance',
  budget_exceeded: 'aiErrBudgetExceeded',
  consent_required: 'aiErrConsentRequired',
  eligibility_required: 'aiErrEligibilityRequired',
  data_level_forbidden: 'aiErrDataLevelForbidden',
  not_found: 'aiErrModelNotReady',
  precondition_failed: 'aiErrModelNotReady',
  forbidden: 'aiErrModelNotReady',
  conflict: 'aiErrDuplicateRequest',
  idempotency_conflict: 'aiErrDuplicateRequest',
  rate_limited: 'aiErrRateLimited',
}

/** 模型路径上抛出的任何错误 → 给商户看的文案（只看 code；非 AppError 一律“请稍后再试”） */
export function publicAiErrorMessage(e: unknown, uiLocale: EnabledAdminLocale): string {
  const key = e instanceof AppError ? (KEY_BY_CODE[e.code] ?? 'aiErrTryAgain') : 'aiErrTryAgain'
  return MESSAGES[uiLocale].editor[key]
}
