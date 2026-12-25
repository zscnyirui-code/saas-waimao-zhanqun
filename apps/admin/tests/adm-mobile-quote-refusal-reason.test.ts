// Mobile approvals: a quote the server refuses to issue says why.
import { AppError } from '@platform/core'
import { describe, expect, it, vi } from 'vitest'

const send = vi.hoisted(() => vi.fn())
vi.mock('@/server/db', () => ({ getDb: async () => ({}) }))
vi.mock('@/server/session', () => ({ currentSession: async () => ({ tenantId: 't', userId: 'u' }) }))
vi.mock('@/server/merchant-quotes-payments', async (load) => ({ ...(await load<object>()), approveAndSendMerchantQuote: send }))

import { POST } from '@/app/api/merchant/quotes/[quoteId]/send/route'

const call = () =>
  POST(
    new Request('https://admin.neutral-host.test/api/merchant/quotes/x/send', {
      method: 'POST',
      headers: { origin: 'https://admin.neutral-host.test', 'content-type': 'application/json' },
      body: '{}',
    }),
    { params: Promise.resolve({ quoteId: '7f0c1d2e-1111-4222-8333-944455556666' }) },
  )

describe('quote issue refusal', () => {
  it('names unpriced lines and leaves other conflicts alone', async () => {
    send.mockRejectedValueOnce(new AppError('conflict', 'all quote lines must be priced before sending'))
    const unpriced = await call()
    expect([unpriced.status, (await unpriced.json()).reason]).toEqual([409, 'unpriced_lines'])
    send.mockRejectedValueOnce(new AppError('conflict', 'only DRAFT quotes can be issued'))
    const other = await call()
    expect([other.status, (await other.json()).reason]).toEqual([409, undefined])
  })
})
