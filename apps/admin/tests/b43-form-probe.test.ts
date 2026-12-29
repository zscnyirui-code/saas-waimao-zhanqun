// Batch 43: the publish check learns from the site service whether a buyer's form can pass, without storing anything.
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { handleFormSelfTest } from '../../storefront-worker/src/form-selftest'

vi.mock('@/server/db', () => ({ getDb: vi.fn() }))

import { evaluatePreflightChecklist } from '@/app/onboarding/preflight/preflight-done-model'
import { probeBuyerForm } from '@/server/self-check'

const SECRET = 'probe-session-secret'
let server: Server
let origin = ''

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const request = new Request(`http://x${req.url}`, {
      method: req.method,
      headers: req.headers as Record<string, string>,
      body: Buffer.concat(chunks).toString(),
    })
    // no database in the config: a probe must not need one
    const answer = await handleFormSelfTest(request, String(req.headers.host), {} as never, Date.now())
    res.writeHead(answer.status).end(await answer.text())
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => {
  vi.unstubAllEnvs()
  server.close()
})

const probe = (site: string, secret: string) => {
  vi.stubEnv('SESSION_SECRET', SECRET)
  vi.stubEnv('TURNSTILE_SITE_KEY', site)
  vi.stubEnv('NEXT_PUBLIC_TURNSTILE_SITE_KEY', '')
  vi.stubEnv('TURNSTILE_SECRET_KEY', secret)
  return probeBuyerForm({ SESSION_SECRET: SECRET, STOREFRONT_INTERNAL_ORIGIN: origin } as never)
}

describe('b43: buyer form probe', () => {
  it('is ready only with both keys, and unknown when the service cannot be asked', async () => {
    expect(await probe('', '')).toBe(false)
    expect(await probe('site-key', '')).toBe(false)
    expect(await probe('', 'secret-key')).toBe(false)
    expect(await probe('site-key', 'secret-key')).toBe(true)
    expect(await probeBuyerForm({ SESSION_SECRET: SECRET, STOREFRONT_INTERNAL_ORIGIN: 'http://127.0.0.1:1' } as never)).toBeNull()
    expect(await probeBuyerForm({ STOREFRONT_INTERNAL_ORIGIN: origin } as never)).toBeNull()
  })
})

describe('b43: the inquiry pillar of the publish check', () => {
  it('is not called ready while buyers cannot get through the form', () => {
    const evaluate = (buyerFormNote: string | null) =>
      evaluatePreflightChecklist({
        inquirySettingsPhase: 'ready',
        inquirySettings: { configured: true, hasRequiredContactFields: true },
        externalChannelsDisabled: false,
        buyerFormNote,
        qaPhase: 'loading',
        domainsPhase: 'loading',
        pendingAgreements: null,
        legalConsentActive: true,
        releasesSnapshot: null,
        qaReport: null,
        domainsSnapshot: null,
        serverPublishBlockers: [],
        fallbackMessages: {} as never,
      } as never).pillars.contact_info
    expect(evaluate(null)).toMatchObject({ status: 'pass' })
    expect(evaluate('not set up')).toMatchObject({ status: 'warning', note: 'not set up' })
  })
})
