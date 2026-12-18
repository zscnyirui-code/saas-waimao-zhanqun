// DEPLOY-ACCESS-GATE-PAGE 验收测试（所有者 2026-12-18 指示）：
// 测试服 admin. 与 ops. 域名仍要访问密码，但用网页登录界面替代浏览器 Basic Auth 弹窗。
import { describe, expect, it } from 'vitest'
import { ACCESS_GATE_COOKIE, ACCESS_GATE_PATH, accessGate, accessGateToken } from '../src/index.ts'

const PW = 'S3cret-Team-Pass'
const opts = { password: PW, appLabel: '商户后台' }
const req = (path: string, init: RequestInit & { cookie?: string; lang?: string } = {}) => {
  const headers = new Headers(init.headers)
  headers.set('host', 'admin.residential-agent.com')
  if (init.cookie) headers.set('cookie', init.cookie)
  if (init.lang) headers.set('accept-language', init.lang)
  return new Request(`http://admin.residential-agent.com${path}`, { ...init, headers })
}
const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString()
const formHeaders = { 'content-type': 'application/x-www-form-urlencoded' }
// Next.js proxy 只接受绝对 Location（相对地址在 NextURL 解析时报 Invalid URL），断言时取路径部分比较
const ORIGIN = 'http://admin.residential-agent.com'
const pathOf = (loc: string | null | undefined) => {
  const u = new URL(loc ?? '')
  return `${u.pathname}${u.search}`
}

describe('访问密码网关', () => {
  it('未配置密码时完全放行（本机开发不受影响）', async () => {
    expect(await accessGate(req('/'), { password: undefined, appLabel: 'x' })).toBeNull()
    expect(await accessGate(req('/'), { password: '', appLabel: 'x' })).toBeNull()
  })

  it('未带凭证的页面请求跳转到访问密码页，并保留原路径', async () => {
    const res = await accessGate(req('/inquiries?tab=new'), opts)
    expect(res?.status).toBe(303)
    const raw = res?.headers.get('location') ?? ''
    expect(raw.startsWith(`${ORIGIN}${ACCESS_GATE_PATH}?next=`)).toBe(true)
    const loc = pathOf(raw)
    expect(decodeURIComponent(loc.split('next=')[1] ?? '')).toBe('/inquiries?tab=new')
  })

  it('未带凭证的 API 请求返回 401 JSON，不跳转', async () => {
    const res = await accessGate(req('/api/merchant/inquiries'), opts)
    expect(res?.status).toBe(401)
    expect(res?.headers.get('content-type')).toContain('application/json')
  })

  it('健康检查 /api/health 始终放行（部署脚本在本机探活）', async () => {
    expect(await accessGate(req('/api/health'), opts)).toBeNull()
  })

  it('访问密码页是可用的网页表单：label、current-password、required、提交按钮', async () => {
    const res = await accessGate(req(ACCESS_GATE_PATH, { lang: 'zh-CN,zh;q=0.9' }), opts)
    expect(res?.status).toBe(200)
    expect(res?.headers.get('content-type')).toContain('text/html')
    expect(res?.headers.get('cache-control')).toContain('no-store')
    const html = (await res?.text()) ?? ''
    expect(html).toContain('<form')
    expect(html).toContain('method="post"')
    expect(html).toMatch(/<label[^>]+for="password"/)
    expect(html).toMatch(/<input[^>]+type="password"[^>]+autocomplete="current-password"[^>]+required/)
    expect(html).toMatch(/<button[^>]+type="submit"/)
    expect(html).toContain('商户后台')
    expect(html).toContain('lang="zh-CN"')
  })

  it('英文浏览器显示英文页面', async () => {
    const res = await accessGate(req(ACCESS_GATE_PATH, { lang: 'en-US,en;q=0.9' }), opts)
    const html = (await res?.text()) ?? ''
    expect(html).toContain('lang="en"')
    expect(html).toMatch(/Access password/i)
  })

  it('密码正确：设置 HttpOnly Cookie 并跳回原路径', async () => {
    const res = await accessGate(req(ACCESS_GATE_PATH, { method: 'POST', headers: formHeaders, body: form({ password: PW, next: '/quotes' }) }), opts)
    expect(res?.status).toBe(303)
    expect(res?.headers.get('location')).toBe(`${ORIGIN}/quotes`)
    const cookie = res?.headers.get('set-cookie') ?? ''
    expect(cookie).toContain(`${ACCESS_GATE_COOKIE}=${await accessGateToken(PW)}`)
    expect(cookie).toMatch(/HttpOnly/i)
    expect(cookie).toMatch(/SameSite=Lax/i)
    expect(cookie).toMatch(/Path=\//)
  })

  it('经 HTTPS 访问时 Cookie 带 Secure', async () => {
    const res = await accessGate(
      req(ACCESS_GATE_PATH, {
        method: 'POST',
        headers: { ...formHeaders, 'x-forwarded-proto': 'https' },
        body: form({ password: PW, next: '/' }),
      }),
      opts,
    )
    expect(res?.headers.get('set-cookie') ?? '').toMatch(/Secure/)
    expect(res?.headers.get('location')).toBe('https://admin.residential-agent.com/')
  })

  it('密码错误：不设 Cookie，回到密码页并提示错误', async () => {
    const res = await accessGate(req(ACCESS_GATE_PATH, { method: 'POST', headers: formHeaders, body: form({ password: 'wrong', next: '/quotes' }) }), opts)
    expect(res?.status).toBe(303)
    expect(res?.headers.get('set-cookie')).toBeNull()
    expect(pathOf(res?.headers.get('location'))).toContain(`${ACCESS_GATE_PATH}?`)
    expect(res?.headers.get('location')).toContain('error=1')
    const page = await accessGate(req(`${ACCESS_GATE_PATH}?error=1`, { lang: 'zh-CN' }), opts)
    const html = (await page?.text()) ?? ''
    expect(html).toContain('role="alert"')
    expect(html).toContain('aria-invalid="true"')
  })

  it('跳转目标只允许本站相对路径（防开放重定向）', async () => {
    for (const next of ['https://evil.example/', '//evil.example/x', '/\\evil.example', 'javascript:alert(1)']) {
      const res = await accessGate(req(ACCESS_GATE_PATH, { method: 'POST', headers: formHeaders, body: form({ password: PW, next }) }), opts)
      expect(res?.headers.get('location')).toBe(`${ORIGIN}/`)
    }
  })

  it('跨站来源的提交被拒绝', async () => {
    const res = await accessGate(
      req(ACCESS_GATE_PATH, {
        method: 'POST',
        headers: { ...formHeaders, origin: 'https://evil.example' },
        body: form({ password: PW, next: '/' }),
      }),
      opts,
    )
    expect(res?.status).toBe(403)
    expect(res?.headers.get('set-cookie')).toBeNull()
  })

  it('带正确 Cookie 放行；伪造或旧密码的 Cookie 不放行', async () => {
    const good = `${ACCESS_GATE_COOKIE}=${await accessGateToken(PW)}`
    expect(await accessGate(req('/inquiries', { cookie: good }), opts)).toBeNull()
    expect(await accessGate(req('/api/merchant/inquiries', { cookie: good }), opts)).toBeNull()
    const forged = `${ACCESS_GATE_COOKIE}=${'0'.repeat(64)}`
    expect((await accessGate(req('/inquiries', { cookie: forged }), opts))?.status).toBe(303)
    const old = `${ACCESS_GATE_COOKIE}=${await accessGateToken('old-password')}`
    expect((await accessGate(req('/inquiries', { cookie: old }), opts))?.status).toBe(303)
  })

  it('页面不回显密码，也不把密码写进 HTML', async () => {
    const res = await accessGate(req(`${ACCESS_GATE_PATH}?error=1&next=/x`), opts)
    const html = (await res?.text()) ?? ''
    expect(html).not.toContain(PW)
  })

  it('next 参数在页面里被转义（防 XSS）', async () => {
    const res = await accessGate(req(`${ACCESS_GATE_PATH}?next=${encodeURIComponent('/"><script>alert(1)</script>')}`), opts)
    const html = (await res?.text()) ?? ''
    expect(html).not.toContain('<script>alert(1)</script>')
  })
})
