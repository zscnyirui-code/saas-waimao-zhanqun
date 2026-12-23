import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { proxy } from '../src/proxy'

describe('apps/admin proxy public signup regression', () => {
  const originalPassword = process.env.ACCESS_GATE_PASSWORD

  beforeEach(() => {
    delete process.env.ACCESS_GATE_PASSWORD
  })

  afterEach(() => {
    if (originalPassword === undefined) {
      delete process.env.ACCESS_GATE_PASSWORD
    } else {
      process.env.ACCESS_GATE_PASSWORD = originalPassword
    }
  })

  it('allows anonymous access to /signup and /signup query handoffs without redirecting to /login', async () => {
    for (const path of ['/signup', '/signup?handoff=abc123', '/signup?ref=PARTNER1', '/signup/callback']) {
      const req = new NextRequest(`https://admin.residential-agent.com${path}`)
      const res = await proxy(req)
      expect(res.status, `Expected ${path} not to redirect`).toBe(200)
      expect(res.headers.get('location'), `Expected no redirect location for ${path}`).toBeNull()
    }
  })

  it('keeps other public auth routes and signup APIs reachable anonymously', async () => {
    for (const path of ['/login', '/login/recover', '/invite/tok-123', '/api/signup/email-code', '/api/signup/complete', '/api/health']) {
      const req = new NextRequest(`https://admin.residential-agent.com${path}`)
      const res = await proxy(req)
      expect(res.status, `Expected ${path} not to redirect`).toBe(200)
      expect(res.headers.get('location')).toBeNull()
    }
  })

  it('still redirects all protected admin routes to /login with 307 when unauthenticated', async () => {
    for (const path of ['/', '/settings', '/products', '/inquiries', '/wallet', '/onboarding', '/signup-fake']) {
      const req = new NextRequest(`https://admin.residential-agent.com${path}`)
      const res = await proxy(req)
      expect(res.status, `Expected ${path} to redirect 307`).toBe(307)
      expect(res.headers.get('location')).toBe('https://admin.residential-agent.com/login')
    }
  })
})
