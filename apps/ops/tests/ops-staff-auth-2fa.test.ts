import { NextRequest } from 'next/server'
import { describe, expect, it } from 'vitest'
import { proxy } from '../src/proxy'
import {
  isOpsPublicPath,
  OPS_SESSION_COOKIE,
  resolveOpsSessionSecret,
  sanitizeOpsRedirectPath,
  signOpsSession,
  verifyOpsSession,
} from '../src/server/staff-session'

const TEST_SECRET = 'ops-unit-test-signing-material-32bytes-ok'

describe('OPS-STAFF-AUTH-2FA · 运营台员工鉴权、会话签名与强制 2FA 中间件拦截', () => {
  it('未登录请求访问受保护页面一律 307 跳转 /login，且携带安全的 next 参数', async () => {
    const protectedPaths = ['/', '/tenants', '/tenants/t-001', '/tickets/tk-001', '/audit', '/staff', '/kyb']
    for (const pathname of protectedPaths) {
      const req = new NextRequest(`http://127.0.0.1:3303${pathname}`)
      const res = await proxy(req)
      expect(res.status, `${pathname} 未登录应 307 拦截`).toBe(307)
      const location = res.headers.get('location') ?? ''
      const target = new URL(location)
      expect(target.pathname).toBe('/login')
      expect(target.searchParams.get('next')).toBe(pathname)
    }
  })

  it('未登录访问受保护 API 返回 401 JSON；公开路径 /login 与 /api/health 放行', async () => {
    const apiRes = await proxy(new NextRequest('http://127.0.0.1:3303/api/tenants'))
    expect(apiRes.status).toBe(401)
    const body = (await apiRes.json()) as { code?: string }
    expect(body.code).toBe('unauthorized')

    expect(isOpsPublicPath('/login')).toBe(true)
    expect(isOpsPublicPath('/api/health')).toBe(true)
    expect(isOpsPublicPath('/_next/static/chunk.js')).toBe(true)
    expect(isOpsPublicPath('/tenants')).toBe(false)

    const loginRes = await proxy(new NextRequest('http://127.0.0.1:3303/login'))
    expect(loginRes.status).toBe(200)
    const healthRes = await proxy(new NextRequest('http://127.0.0.1:3303/api/health'))
    expect(healthRes.status).toBe(200)
  })

  it('防开放重定向：外部域名、协议相对路径与反斜杠路径一律回退到 /', () => {
    expect(sanitizeOpsRedirectPath('/tenants/t-001?jit=authorized')).toBe('/tenants/t-001?jit=authorized')
    expect(sanitizeOpsRedirectPath('https://evil.example/phish')).toBe('/')
    expect(sanitizeOpsRedirectPath('//evil.example/phish')).toBe('/')
    expect(sanitizeOpsRedirectPath('/\\evil.example')).toBe('/')
    expect(sanitizeOpsRedirectPath('/login')).toBe('/')
    expect(sanitizeOpsRedirectPath('')).toBe('/')
    expect(sanitizeOpsRedirectPath(undefined)).toBe('/')
  })

  it('签名会话强制要求 mfaVerified=true、未过期且签名未被篡改', async () => {
    const nowSec = Math.floor(Date.now() / 1000)
    const validToken = await signOpsSession(
      {
        staffId: 'staff-001',
        email: 'ops.admin@platform.local',
        role: 'OPS_SUPER_ADMIN',
        mfaVerified: true,
        iat: nowSec,
        exp: nowSec + 3600,
      },
      TEST_SECRET,
    )

    const verified = await verifyOpsSession(validToken, TEST_SECRET)
    expect(verified?.email).toBe('ops.admin@platform.local')
    expect(verified?.mfaVerified).toBe(true)

    // 篡改签名必须失败
    const tampered = `${validToken.slice(0, -4)}AAAA`
    expect(await verifyOpsSession(tampered, TEST_SECRET)).toBeNull()

    // 过期必须失败
    const expiredToken = await signOpsSession(
      {
        staffId: 'staff-001',
        email: 'ops.admin@platform.local',
        role: 'OPS_SUPER_ADMIN',
        mfaVerified: true,
        iat: nowSec - 7200,
        exp: nowSec - 60,
      },
      TEST_SECRET,
    )
    expect(await verifyOpsSession(expiredToken, TEST_SECRET)).toBeNull()

    // 生产非 local 档位未配 OPS_SESSION_SECRET 时必须 fail-closed
    expect(resolveOpsSessionSecret({ NODE_ENV: 'production', APP_PROFILE: 'cloud' })).toBeNull()
    expect(resolveOpsSessionSecret({ NODE_ENV: 'production', APP_PROFILE: 'cloud', OPS_SESSION_SECRET: TEST_SECRET })).toBe(TEST_SECRET)
  })

  it('携带有效 2FA 签名 ops_session Cookie 的请求经 proxy 放行', async () => {
    const prevSecret = process.env.OPS_SESSION_SECRET
    process.env.OPS_SESSION_SECRET = TEST_SECRET
    try {
      const nowSec = Math.floor(Date.now() / 1000)
      const token = await signOpsSession(
        {
          staffId: 'staff-002',
          email: 'risk.reviewer@platform.local',
          role: 'OPS_RISK',
          mfaVerified: true,
          iat: nowSec,
          exp: nowSec + 3600,
        },
        TEST_SECRET,
      )

      const req = new NextRequest('http://127.0.0.1:3303/tenants', {
        headers: { cookie: `${OPS_SESSION_COOKIE}=${token}` },
      })
      const res = await proxy(req)
      expect(res.status).toBe(200)
    } finally {
      if (prevSecret === undefined) delete process.env.OPS_SESSION_SECRET
      else process.env.OPS_SESSION_SECRET = prevSecret
    }
  })
})
