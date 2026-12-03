// 登录表单两步（填邮箱 → 填验证码）的状态。放在单独文件里：'use server' 的文件只能导出异步函数。
export type LoginError = 'invalidEmail' | 'invalidCode' | 'unavailable'

export type LoginState = {
  step: 'email' | 'code'
  email?: string
  /** 只在本机档位出现：内置实现不发邮件，把验证码直接显示在页面上 */
  devCode?: string
  error?: LoginError
}

export const INITIAL_LOGIN_STATE: LoginState = { step: 'email' }
