// What a security alert says happened, keyed by payload `kind` or `kind.event`. The mail and the in-app notice read
// the same words.
export const SECURITY_EVENTS: Record<string, { zh: string; en: string }> = {
  new_device: { zh: '你的账号在一台新设备或新浏览器上登录', en: 'Your account was signed in on a new device or browser' },
  'sign_in_method.added': {
    zh: '你的账号新增了一种登录验证方式（验证器或通行密钥）',
    en: 'A sign-in method (authenticator or passkey) was added to your account',
  },
  'sign_in_method.removed': {
    zh: '你的账号移除了一种登录验证方式（验证器或通行密钥）',
    en: 'A sign-in method (authenticator or passkey) was removed from your account',
  },
  'ownership_transfer.PENDING': { zh: '有人发起了工作区所有权转让', en: 'A transfer of workspace ownership was started' },
  'ownership_transfer.COOLING_OFF': { zh: '工作区所有权转让已被接受，进入冷静期', en: 'A transfer of workspace ownership was accepted and is cooling off' },
  'ownership_transfer.COMPLETED': { zh: '工作区所有权转让已完成', en: 'The transfer of workspace ownership is complete' },
  'ownership_transfer.CANCELLED': { zh: '工作区所有权转让已取消', en: 'The transfer of workspace ownership was cancelled' },
}

// Said in the app only here: the recovery request sends its own mail
const IN_APP_ONLY: typeof SECURITY_EVENTS = {
  account_recovery: { zh: '有人发起了恢复本工作区账号的申请', en: 'A request to recover access to this workspace was made' },
}

export function securityEventWords(kind: string | undefined, event: string | undefined): { zh: string; en: string } | undefined {
  const key = [kind, event].filter(Boolean).join('.')
  return SECURITY_EVENTS[key] ?? IN_APP_ONLY[key]
}
