import { describe, expect, it } from 'vitest'
import { SECURITY_HEADERS } from '../src/http.ts'

describe('D1-FORM-TURNSTILE-WIDGET · Storefront Worker CSP 放行 Cloudflare Turnstile', () => {
  it('SECURITY_HEADERS 的 CSP 放行 challenges.cloudflare.com 的 script-src、frame-src 与 connect-src，并保留核心收紧策略', () => {
    const csp = SECURITY_HEADERS['content-security-policy'] ?? ''
    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toContain("form-action 'self'")
    expect(csp).toMatch(/script-src[^;]*'self'[^;]*https:\/\/challenges\.cloudflare\.com/)
    expect(csp).toMatch(/frame-src[^;]*https:\/\/challenges\.cloudflare\.com/)
    expect(csp).toMatch(/connect-src[^;]*'self'[^;]*https:\/\/challenges\.cloudflare\.com/)
  })
})
