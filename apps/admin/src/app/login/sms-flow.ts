// FRZ09-UI-SMS-ERROR：手机短信验证码流程状态与上下文保留纯函数。
// 约定：短信验证码无效或过期时必须留在当前短信验证码输入页以行内错误提示反馈并保留原手机号，
// 仅在用户主动点击换邮箱时才切换回邮箱渠道；不发送真实验证码、不授权登录。

export const SMS_DIAL_CODES = ['+86', '+60', '+65', '+852', '+1', '+44'] as const

export type SmsDialCode = (typeof SMS_DIAL_CODES)[number]

export type LoginChannel = 'email' | 'sms'

export type SmsStep = 'phone' | 'code'

export interface SmsFlowState {
  step: SmsStep
  dialCode: SmsDialCode
  phone: string
  phoneInvalid: boolean
  codeError: boolean
}

export const INITIAL_SMS_FLOW_STATE: SmsFlowState = {
  step: 'phone',
  dialCode: '+86',
  phone: '',
  phoneInvalid: false,
  codeError: false,
}

export function normalizePhoneDisplay(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ')
}

export function isValidPhoneInput(raw: string): boolean {
  const digits = raw.replace(/\D/g, '')
  return digits.length >= 6 && digits.length <= 15
}

export function isValidSmsCodeInput(raw: string): boolean {
  return /^\d{6}$/.test(raw.trim())
}

export function formatSmsContextValue(prefix: string, dialCode: string, phone: string, fallback: string): string {
  const cleanPhone = normalizePhoneDisplay(phone)
  const target = cleanPhone ? `${dialCode} ${cleanPhone}` : fallback
  return `${prefix} · ${target}`
}

export function submitSmsPhone(state: SmsFlowState, dialCode: SmsDialCode, rawPhone: string): SmsFlowState {
  const phone = normalizePhoneDisplay(rawPhone)
  if (!isValidPhoneInput(phone)) {
    return { ...state, step: 'phone', dialCode, phone, phoneInvalid: true, codeError: false }
  }
  return { step: 'code', dialCode, phone, phoneInvalid: false, codeError: false }
}

/** 验证码格式无效或未接入短信服务校验失败：留在当前验证码页以行内错误提示反馈，原手机号上下文不变 */
export function markSmsCodeError(state: SmsFlowState): SmsFlowState {
  return { ...state, step: 'code', phoneInvalid: false, codeError: true }
}

/** 用户修改验证码输入时清除行内错误提示，等待下次提交再校验 */
export function clearSmsCodeError(state: SmsFlowState): SmsFlowState {
  return state.codeError ? { ...state, codeError: false } : state
}
