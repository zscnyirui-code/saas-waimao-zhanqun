// 登录表单两步（填邮箱 → 填验证码）的状态。放在单独文件里：'use server' 的文件只能导出异步函数。
export type LoginError = 'invalidEmail' | 'invalidCode' | 'limited' | 'unavailable' | 'mailFailed' | 'noAccount' | 'accessEnded' | 'suspended'

export type LoginState = {
  step: 'email' | 'code'
  email?: string
  /** 只在本机档位出现：内置实现不发邮件，把验证码直接显示在页面上 */
  devCode?: string
  error?: LoginError
  /** With error 'suspended': the policy category, or UNSPECIFIED */
  suspendedCategory?: string
  /** 当前验证挑战连续核验失败次数（1..5 返回 invalidCode，第 6 次起进入 limited 锁定态） */
  failedAttempts?: number
  /** 进入 limited 锁定态时的剩余冷却秒数 */
  retryAfterSec?: number
}

export const INITIAL_LOGIN_STATE: LoginState = { step: 'email' }
