// 运行档位与 Cookie 的 Secure 判断，外壳、首页、登录共用，避免各处口径不一。
import { headers } from 'next/headers'

/** 本机档位：APP_PROFILE 未设、空串或 local。外部系统此时都走内置或沙盒实现。 */
export function isLocalProfile(): boolean {
  // 与启动守卫（boot-guard.ts）同口径：先去首尾空白，空值按 local
  const profile = process.env.APP_PROFILE?.trim()
  return profile === undefined || profile === '' || profile === 'local'
}

/**
 * Cookie 要不要带 Secure：生产构建默认带；只有前面的反向代理明确告诉我们这次是明文 HTTP（X-Forwarded-Proto: http）时才不带。
 * 测试服务器暂时是 nginx 明文 80 端口（infra/deploy/README.md），带 Secure 的 Cookie 浏览器存不下，登录与语言切换都会失效。
 * 这个头若被客户端伪造，最多让他自己的 Cookie 少一个 Secure 标记，影响不到别人；上 HTTPS 之后代理会如实写 https。
 */
export async function cookieSecure(): Promise<boolean> {
  if (process.env.NODE_ENV !== 'production') return false
  try {
    const proto = (await headers()).get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
    return proto !== 'http'
  } catch {
    return true
  }
}
