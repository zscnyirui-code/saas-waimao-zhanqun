/**
 * 官网服务端统一解析商户工作台入口地址：
 * - 显式配置 ADMIN_URL 时优先采用；
 * - 生产构建（NODE_ENV === 'production'）未显式注入时指向线上正式商户工作台域名，杜绝线上回退 localhost:3100；
 * - 本机开发与单测维持 http://localhost:3100。
 */
export function resolveWwwAdminUrl(): string {
  const configured = process.env.ADMIN_URL?.trim()
  if (configured) return configured.replace(/\/+$/, '')
  if (process.env.NODE_ENV === 'production') {
    return 'https://admin.residential-agent.com'
  }
  return 'http://localhost:3100'
}
