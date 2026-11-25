// 应用错误：带稳定的机器可读错误码。界面文案按 code 查 i18n，不直接把 message 给用户看。
// 新增错误码只加不改；HTTP 状态码是它在对外接口上的默认映射。

export const ERROR_CODES = {
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  invalid_input: 400,
  validation_failed: 422,
  conflict: 409,
  invalid_state: 409,
  invalid_transition: 409,
  idempotency_conflict: 409,
  precondition_failed: 412,
  rate_limited: 429,
  /** 钱包余额不够（A5-14）：交互任务提示充值，自动任务暂停 */
  insufficient_balance: 402,
  /** 到了商户设的预算上限（A5-13） */
  budget_exceeded: 402,
  /** 信任等级不够（A4-01）：例如 T0 绑自有域名 */
  trust_level_required: 403,
  /** 非公开数据进境内端点前没有有效的同意书（H1-22） */
  consent_required: 403,
  /** 受限类模型只给核验合资格的商户（H1-10） */
  eligibility_required: 403,
  /** 自动动作没有有效的常设授权（H6） */
  grant_required: 403,
  /** 被程序闸门拦下（七道闸门、发布质检、声明扫描） */
  gate_blocked: 422,
  /** 引用的事实不是“已确认且未过期”（B2-12） */
  fact_unconfirmed: 422,
  /** 数据级别不允许送往该端点（H1-10） */
  data_level_forbidden: 403,
  /** 自动化被商户或平台暂停（H6-04） */
  automation_paused: 409,
  external_unavailable: 503,
  not_implemented: 501,
  internal: 500,
} as const

export type ErrorCode = keyof typeof ERROR_CODES

export class AppError extends Error {
  readonly code: ErrorCode
  readonly status: number
  readonly details: unknown

  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message)
    this.name = 'AppError'
    this.code = code
    this.status = ERROR_CODES[code]
    this.details = details
  }

  toJSON(): { code: ErrorCode; message: string; details?: unknown } {
    return this.details === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, details: this.details }
  }
}

export const isAppError = (e: unknown): e is AppError => e instanceof AppError

/** 把任意异常收敛成 AppError；未知异常一律 internal，不把内部细节带出去 */
export function toAppError(e: unknown): AppError {
  if (e instanceof AppError) return e
  return new AppError('internal', 'internal error')
}
