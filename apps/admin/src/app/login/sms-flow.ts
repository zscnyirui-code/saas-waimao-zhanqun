// FRZ09-UI-SMS-ERROR：手机短信验证码流程状态与上下文保留纯函数。
// 约定：短信验证码无效或过期时必须留在当前短信验证流程并保留原手机号，
// 仅在用户主动选择备用邮箱（或短信页既有余额不足回退）时才切换回邮箱渠道；不发送真实验证码、不授权登录。

export const SMS_DIAL_CODES = ['+86', '+60', '+65', '+852', '+1', '+44'] as const

export type SmsDialCode = (typeof SMS_DIAL_CODES)[number]

export type LoginChannel = 'email' | 'sms'

export type SmsStep = 'phone' | 'code' | 'error'

export interface SmsFlowState {
  step: SmsStep
  dialCode: SmsDialCode
  phone: string
  phoneInvalid: boolean
}

export const INITIAL_SMS_FLOW_STATE: SmsFlowState = {
  step: 'phone',
  dialCode: '+86',
  phone: '',
  phoneInvalid: false,
}

export function normalizePhoneDisplay(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ')
}

export function isValidPhoneInput(raw: string): boolean {
  const digits = raw.replace(/\D/g, '')
  return digits.length >= 6 && digits.length <= 15
}

export function formatSmsContextValue(prefix: string, dialCode: string, phone: string, fallback: string): string {
  const cleanPhone = normalizePhoneDisplay(phone)
  const target = cleanPhone ? `${dialCode} ${cleanPhone}` : fallback
  return `${prefix} · ${target}`
}

export function submitSmsPhone(state: SmsFlowState, dialCode: SmsDialCode, rawPhone: string): SmsFlowState {
  const phone = normalizePhoneDisplay(rawPhone)
  if (!isValidPhoneInput(phone)) {
    return { ...state, step: 'phone', dialCode, phone, phoneInvalid: true }
  }
  return { step: 'code', dialCode, phone, phoneInvalid: false }
}

/** 验证码无效或过期：留在同一短信验证流程，原手机号上下文不变 */
export function enterSmsCodeError(state: SmsFlowState): SmsFlowState {
  return { ...state, step: 'error', phoneInvalid: false }
}

/** 从短信错误态返回短信验证码输入：保留原区号与原手机号，不要求重填手机号 */
export function returnToSmsVerification(state: SmsFlowState): SmsFlowState {
  return { ...state, step: 'code', phoneInvalid: false }
}
