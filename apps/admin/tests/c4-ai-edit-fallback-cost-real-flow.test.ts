// C4-08 / A5-12: the model answered, the answer was charged but could not be used, and the built-in proposal took over.
// The result then carries the amount that was booked. Real server action and rows; the provider is stubbed.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { aiProposeAction } from '@/app/editor/actions'
import { demoHomePage } from '@/app/editor/demo-page'
import { toPuckData } from '@/editor/puck-data'
import { MODEL_ENV, openAiEditDb, type Person } from './site-ai-edit-fixture'

const home = demoHomePage('en')
// 1000 input and 500 output tokens at the published 1 and 2 USD per million, plus 30%
const ONE_CALL = 2600
const answer = (content: string, usage?: object) => async () => Response.json({ choices: [{ message: { content } }], usage })

describe('a charged answer that could not be used', () => {
  let env: Awaited<ReturnType<typeof openAiEditDb>>
  let acme: Person
  let other: Person
  const ask = (text = 'Lamps for hotels') => aiProposeAction(toPuckData(home), `Change the headline to ${text}`, 'en')
  const booked = async (p: Person) =>
    (await env.sql<{ n: number }>('SELECT coalesce(sum(amount_micros), 0)::int AS n FROM usage_charge WHERE tenant_id = $1::uuid', [p.tenantId]))[0]?.n ?? 0

  beforeAll(async () => {
    for (const [k, v] of Object.entries(MODEL_ENV)) vi.stubEnv(k, v)
    env = await openAiEditDb()
    who.getDb.mockResolvedValue(env.db)
    acme = await env.workspace('acme')
    other = await env.workspace('other')
  }, 120_000)
  beforeEach(() => {
    who.session = acme
  })
  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await env?.tdb.close()
  })

  it('the built-in proposal reports what was booked, in this workspace only', async () => {
    vi.stubGlobal('fetch', answer('not json', { prompt_tokens: 1000, completion_tokens: 500 }))
    const before = await booked(acme)
    const res = await ask()
    expect((await booked(acme)) - before).toBe(ONE_CALL)
    expect(await booked(other)).toBe(0)
    expect(res).toMatchObject({
      ok: true,
      mode: 'sandbox',
      sandbox: true,
      fallbackReason: 'output_rejected',
      endpointKey: 'neutral-text',
      costMicrosUsd: ONE_CALL,
      costCurrency: 'USD',
    })
  })

  it('a built-in proposal that is refused reports it too', async () => {
    vi.stubGlobal('fetch', answer('not json', { prompt_tokens: 1000, completion_tokens: 500 }))
    const res = await ask('50W LED panels')
    expect(res).toMatchObject({ ok: false, costMicrosUsd: ONE_CALL })
    if (!res.ok) expect(res.issues.join('\n')).toContain('50W')
  })

  it('nothing is reported when nothing was booked', async () => {
    vi.stubGlobal('fetch', async () => new Response('down', { status: 503 }))
    const before = await booked(acme)
    const res = await ask()
    expect((await booked(acme)) - before).toBe(0)
    expect(res).toMatchObject({ ok: true, mode: 'sandbox', fallbackReason: 'gateway_error' })
    expect((res as { costMicrosUsd?: number }).costMicrosUsd ?? 0).toBe(0)
  })
})
