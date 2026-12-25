import { beforeAll, describe, expect, it, vi } from 'vitest'

const { refused, asTenant } = vi.hoisted(() => ({ refused: vi.fn(), asTenant: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: async () => ({ asTenant }) }))
vi.mock('@/server/session', () => ({ currentSession: async () => ({ tenantId: 't', userId: 'u' }) }))
vi.mock('@/server/step-up-if-enrolled', () => ({ refusedStepUp: refused }))

import { POST } from '@/app/api/wallet/refunds/route'

const ORIGIN = 'https://admin.zhanqun.test'

describe('wallet refund request needs the two-factor code', () => {
  beforeAll(() => {
    process.env.DATABASE_URL = 'postgresql://local-pglite/test'
  })

  it('checks the submitted code and writes nothing when it is refused', async () => {
    refused.mockResolvedValue(new Response(null, { status: 401 }))
    const res = await POST(
      new Request(`${ORIGIN}/api/wallet/refunds`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-step-up-code': '000000' },
        body: '{}',
      }),
    )
    expect(res.status).toBe(401)
    expect(refused.mock.calls[0]?.[2]).toEqual({ stepUpCode: '000000' })
    expect(asTenant).not.toHaveBeenCalled()
  })
})
