// 各登录入口能切换到的行级安全角色。connect.ts（启动时身份核对）与 client.ts（入口开放哪些角色）共用这一份。
export const DB_ENTRIES = {
  edge: { login: 'app_login_edge', roles: ['app_public'] },
  admin: { login: 'app_login_admin', roles: ['app_user', 'app_auth'] },
  ops: { login: 'app_login_ops', roles: ['app_platform', 'app_auth'] },
  worker: { login: 'app_login_worker', roles: ['app_user', 'app_platform'] },
  all: { login: 'app_login', roles: ['app_user', 'app_public', 'app_platform', 'app_auth'] },
} as const
export type DbEntry = keyof typeof DB_ENTRIES
