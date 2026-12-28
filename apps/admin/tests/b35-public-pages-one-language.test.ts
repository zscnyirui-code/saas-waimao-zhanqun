// The public unsubscribe page shows one language: English, the site's being unknown to it.
import { describe, expect, it, vi } from 'vitest'

const { claims } = vi.hoisted(() => ({ claims: vi.fn() }))
vi.mock('@/server/d6-f7-operations-pg', () => ({ verifyOutreachUnsubscribeToken: claims }))
vi.mock('@/server/db', () => ({
  getDb: async () => ({ asAuth: async (_ctx: unknown, fn: (tx: unknown) => unknown) => fn({ query: async () => ({ rows: [{ newly_suppressed: true }] }) }) }),
}))

import { GET } from '@/app/api/public/unsubscribe/[token]/route'

describe('the unsubscribe page', () => {
  it.each([
    ['a good link', { tenantId: 't', sequenceId: 's', email: 'buyer@example.test' }, 'You have been unsubscribed'],
    ['a bad link', null, 'Invalid or expired unsubscribe link'],
  ])('is English only for %s', async (_name, value, heading) => {
    claims.mockReturnValue(value)
    const html = await (await GET(new Request('https://x.test/u'), { params: Promise.resolve({ token: 'u1' }) })).text()
    expect(html).toContain('<html lang="en">')
    expect(html).toContain(heading)
    expect(html).not.toMatch(/[\u4e00-\u9fff]/)
  })
})
