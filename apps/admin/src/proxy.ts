import { accessGate } from '@platform/access-gate'
import { type NextRequest, NextResponse } from 'next/server'

/**
 * DEPLOY-ACCESS-GATE-PAGE 商户后台请求边界（Next.js 16 proxy）：
 * 测试服配置 ACCESS_GATE_PASSWORD 时，所有页面与接口先过共用访问密码网页（替代 nginx Basic Auth 弹窗），
 * 通过后再走后台自己的登录；/api/health 与静态资源不拦。未配置密码（本机开发、单测）时完全放行。
 */
export async function proxy(request: NextRequest): Promise<Response> {
  const gated = await accessGate(request, { password: process.env.ACCESS_GATE_PASSWORD, appLabel: { 'zh-CN': '商户后台', en: 'Merchant Admin' } })
  return gated ?? NextResponse.next()
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg|robots.txt).*)'],
}
