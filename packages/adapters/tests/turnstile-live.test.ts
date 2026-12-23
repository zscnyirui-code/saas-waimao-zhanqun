import { describe, expect, it } from 'vitest'
import { createCloudLiveTurnstileAdapter } from '../src/index.ts'

const TENANT = '11111111-1111-4111-8111-111111111111'
const answering = (body: unknown, status = 200) => {
  const sent: string[] = []
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    sent.push(String(init.body))
    return new Response(JSON.stringify(body), { status })
  }) as unknown as typeof fetch
  return { sent, verify: () => createCloudLiveTurnstileAdapter('secret-value', fetchImpl).verifyToken({ tenantId: TENANT, token: 'visitor-token' }) }
}

describe('live Turnstile check', () => {
  it('accepts only what Cloudflare confirms', async () => {
    const ok = answering({ success: true, 'error-codes': [] })
    expect(await ok.verify()).toMatchObject({ verified: true, sandbox: false })
    expect(ok.sent).toEqual(['secret=secret-value&response=visitor-token'])
    expect(await answering({ success: false, 'error-codes': ['invalid-input-response'] }).verify()).toMatchObject({ verified: false })
  })

  it('reports an outage or a wrong secret key as unavailable instead of blaming the visitor', async () => {
    await expect(answering({}, 500).verify()).rejects.toThrow('500')
    await expect(answering({ success: false, 'error-codes': ['invalid-input-secret'] }).verify()).rejects.toThrow('secret key')
  })
})
