// /join 邀请码注册漏斗纯函数校验（不发真实验证邮件、不创建未接入后端的假账号）

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const INVITE_CODE_RE = /^[A-Za-z0-9-]{6,32}$/

export interface JoinInput {
  company: string
  email: string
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

export function validateJoinInput(input: JoinInput): JoinValidationResult {
  const companyBad = input.company.trim().length < 2
  const emailBad = !EMAIL_RE.test(input.email.trim())
  const inviteBad = !INVITE_CODE_RE.test(input.inviteCode.trim())
  return {
    ok: !companyBad && !emailBad && !inviteBad,
    errors: {
      company: companyBad,
      email: emailBad,
      inviteCode: inviteBad,
    },
  }
}
