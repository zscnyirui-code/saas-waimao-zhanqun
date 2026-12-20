// /join 开户注册漏斗纯函数校验（不发真实验证邮件、不创建未接入后端的假账号）
// 所有者 2026-12-18 裁定（ADR-0009 / R-145）：注册不再需要邀请码；邀请码/推荐码一栏选填，填了才校验格式。

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const INVITE_CODE_RE = /^[A-Za-z0-9-]{6,32}$/
/** 与 @platform/db-repositories REFERRAL_CODE_PATTERN 一致：8 位大写十六进制 */
const REFERRAL_CODE_RE = /^[0-9A-F]{8}$/

export interface JoinInput {
  company: string
  email: string
  /** 选填：原邀请码格式或商户推荐码 */
  inviteCode: string
}

export interface JoinValidationResult {
  ok: boolean
  errors: {
    company: boolean
    email: boolean
    inviteCode: boolean
  }
}

/** 推荐码规范化：去掉空白与连字符、转大写；不是 8 位十六进制时返回 null */
export function normalizeJoinReferralCode(input: string | null | undefined): string | null {
  if (typeof input !== 'string') return null
  const code = input.replace(/[\s-]/g, '').toUpperCase()
  return REFERRAL_CODE_RE.test(code) ? code : null
}

export function validateJoinInput(input: JoinInput): JoinValidationResult {
  const companyBad = input.company.trim().length < 2
  const emailBad = !EMAIL_RE.test(input.email.trim())
  const code = input.inviteCode.trim()
  const inviteBad = code !== '' && !INVITE_CODE_RE.test(code) && normalizeJoinReferralCode(code) === null
  return {
    ok: !companyBad && !emailBad && !inviteBad,
    errors: {
      company: companyBad,
      email: emailBad,
      inviteCode: inviteBad,
    },
  }
}
