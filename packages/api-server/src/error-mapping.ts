// docs/API.md §4 错误码到 HTTP 状态码的确定性映射与双语公开错误文案（绝不泄露内部堆栈或原始异常消息）。

import { type AdminLocale, AppError, ERROR_CODES, type ErrorCode, isAppError } from '@platform/core'

export type PublicErrorLocale = 'zh-CN' | 'en'

export const ERROR_HTTP_STATUS_MAP: Readonly<Record<ErrorCode, number>> = {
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
  insufficient_balance: 402,
  budget_exceeded: 402,
  trust_level_required: 403,
  consent_required: 403,
  eligibility_required: 403,
  data_level_forbidden: 403,
  grant_required: 403,
  automation_paused: 409,
  gate_blocked: 422,
  fact_unconfirmed: 422,
  external_unavailable: 503,
  not_implemented: 501,
  internal: 500,
}

const LOCALIZED_ERROR_MESSAGES: Readonly<Record<ErrorCode, Readonly<Record<PublicErrorLocale, string>>>> = {
  unauthenticated: {
    'zh-CN': '未登录或会话凭证已失效，请重新验证后再试。',
    en: 'Authentication is required or your session has expired. Please sign in again.',
  },
  forbidden: {
    'zh-CN': '当前账号权限不足，无法执行该操作。',
    en: 'You do not have permission to perform this action.',
  },
  not_found: {
    'zh-CN': '请求的资源或接口不存在。',
    en: 'The requested resource or procedure was not found.',
  },
  invalid_input: {
    'zh-CN': '请求参数格式无效，请检查输入后重试。',
    en: 'The request input is invalid. Please verify your parameters and try again.',
  },
  validation_failed: {
    'zh-CN': '数据校验未通过，请补全或修正必填字段。',
    en: 'Validation failed. Please review and correct the submitted fields.',
  },
  conflict: {
    'zh-CN': '资源状态冲突，该标识或记录已存在。',
    en: 'A resource conflict occurred because the record already exists.',
  },
  invalid_state: {
    'zh-CN': '当前对象状态不允许执行此操作。',
    en: 'The current state of the resource does not allow this operation.',
  },
  invalid_transition: {
    'zh-CN': '不支持当前状态到目标状态的流转。',
    en: 'The requested state transition is not permitted.',
  },
  idempotency_conflict: {
    'zh-CN': '同一幂等键被用于不同的请求载荷，请更换幂等键后重试。',
    en: 'The idempotency key was reused with a different request payload.',
  },
  precondition_failed: {
    'zh-CN': '未满足前置条件，无法继续当前操作。',
    en: 'A required precondition was not met for this operation.',
  },
  rate_limited: {
    'zh-CN': '请求过于频繁，已触发限流保护，请稍后再试。',
    en: 'Too many requests have been sent. Please wait and try again later.',
  },
  insufficient_balance: {
    'zh-CN': '账户可用余额不足，请先充值后再试。',
    en: 'Insufficient wallet balance. Please top up your account to continue.',
  },
  budget_exceeded: {
    'zh-CN': '已超出配置的月度或日度预算上限。',
    en: 'The configured spending budget limit has been exceeded.',
  },
  trust_level_required: {
    'zh-CN': '当前企业信任等级未达到该能力要求，请先完成企业验证。',
    en: 'A higher tenant trust level is required. Please complete business verification first.',
  },
  consent_required: {
    'zh-CN': '调用该端点前需先完成有效的数据处理同意授权。',
    en: 'Valid data processing consent is required before using this endpoint.',
  },
  eligibility_required: {
    'zh-CN': '当前商户尚未获得受限能力的准入资格。',
    en: 'Your tenant is not currently eligible for this restricted capability.',
  },
  data_level_forbidden: {
    'zh-CN': '当前数据密级禁止传输至所选处理端点。',
    en: 'The data classification level is not permitted for the selected endpoint.',
  },
  grant_required: {
    'zh-CN': '自动执行该动作前需要有效的常设授权。',
    en: 'An active standing authorization grant is required for this automated action.',
  },
  automation_paused: {
    'zh-CN': '自动化任务已被商户或平台暂停。',
    en: 'Automation is currently paused by the merchant or platform.',
  },
  gate_blocked: {
    'zh-CN': '内容或发布未通过平台合规闸门校验。',
    en: 'The action was blocked by platform compliance and quality gates.',
  },
  fact_unconfirmed: {
    'zh-CN': '所引用的事实尚未经人工确认或已过期。',
    en: 'Referenced facts must be human-confirmed and unexpired.',
  },
  external_unavailable: {
    'zh-CN': '外部依赖服务暂时不可用，请稍后重试。',
    en: 'An external service is temporarily unavailable. Please try again later.',
  },
  not_implemented: {
    'zh-CN': '该功能尚未开放或暂未实现。',
    en: 'This capability is not implemented yet.',
  },
  internal: {
    'zh-CN': '服务内部处理异常，请稍后重试或联系平台支持。',
    en: 'An internal server error occurred. Please try again later.',
  },
}

export function mapErrorCodeToHttpStatus(code: ErrorCode): number {
  if (!Object.hasOwn(ERROR_HTTP_STATUS_MAP, code)) {
    return ERROR_CODES.internal
  }
  return ERROR_HTTP_STATUS_MAP[code]
}

export function getLocalizedErrorMessage(code: ErrorCode, locale: PublicErrorLocale): string {
  const entry = Object.hasOwn(LOCALIZED_ERROR_MESSAGES, code) ? LOCALIZED_ERROR_MESSAGES[code] : LOCALIZED_ERROR_MESSAGES.internal
  return locale === 'en' ? entry.en : entry['zh-CN']
}

export function resolvePublicErrorLocale(sessionLocale?: AdminLocale, acceptLanguageHeader?: string | null): PublicErrorLocale {
  if (sessionLocale === 'en') {
    return 'en'
  }
  if (sessionLocale === 'zh-CN' || sessionLocale === 'vi') {
    return 'zh-CN'
  }
  if (typeof acceptLanguageHeader === 'string' && acceptLanguageHeader.toLowerCase().includes('en')) {
    return 'en'
  }
  return 'zh-CN'
}

export function toPublicErrorResponse(err: unknown, locale: PublicErrorLocale): Response {
  const appErr = isAppError(err) ? err : new AppError('internal', 'internal error')
  const status = mapErrorCodeToHttpStatus(appErr.code)
  const message = getLocalizedErrorMessage(appErr.code, locale)

  return new Response(
    JSON.stringify({
      ok: false,
      error: {
        code: appErr.code,
        message,
      },
    }),
    {
      status,
      headers: {
        'content-type': 'application/json; charset=utf-8',
      },
    },
  )
}
