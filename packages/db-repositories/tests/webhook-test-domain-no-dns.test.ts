// A send to a reserved test domain with a stand-in receiver makes no DNS request, so a slow resolver cannot fail it.
// Every other address is still looked up.
import { describe, expect, it, vi } from 'vitest'

const lookup = vi.hoisted(() => vi.fn(() => new Promise<never>(() => undefined)))
vi.mock('node:dns/promises', () => ({ lookup }))

import { verifyWebhookTargetUrlAndDns } from '../src/tenant-webhook-dispatch.ts'

const settled = <T>(p: Promise<T>) => Promise.race([p, new Promise<'waiting'>((resolve) => setTimeout(() => resolve('waiting'), 200))])

describe('webhook address check', () => {
  it('does not ask DNS for a reserved test domain when the receiver is a stand-in', async () => {
    expect(await settled(verifyWebhookTargetUrlAndDns('https://erp.example.com/hook', { allowRfc2606WhenFetchMocked: true }))).toMatchObject({ ok: true })
    expect(lookup).not.toHaveBeenCalled()
  })

  it('asks DNS for the same domain on a real send, and for any other domain', async () => {
    expect(await settled(verifyWebhookTargetUrlAndDns('https://erp.example.com/hook'))).toBe('waiting')
    expect(await settled(verifyWebhookTargetUrlAndDns('https://erp.acme-lighting.com/hook', { allowRfc2606WhenFetchMocked: true }))).toBe('waiting')
    expect(lookup).toHaveBeenCalledTimes(2)
  })
})
