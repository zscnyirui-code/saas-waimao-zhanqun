// C4-05 / C4-08: a proposal and a refusal both show what the wallet was really charged for the tries, that is the sum of
// usage_charge.amount_micros, not the model client's estimate.
// Real server action and rows; the provider is stubbed.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { aiProposeAction } from '@/app/editor/actions'
import { demoHomePage } from '@/app/editor/demo-page'
import { toPuckData } from '@/editor/puck-data'
import { MODEL_ENV, modelStub, openAiEditDb, type Person } from './site-ai-edit-fixture'

const home = demoHomePage('en')
const heroPath = `/content/${home.content.findIndex((b) => b.type === 'Hero')}/props`
const good = { ops: [{ op: 'replace', path: `${heroPath}/headline`, value: 'Lamps for hotels' }], summary: 'New headline' }
const wrongPath = { ops: [{ op: 'replace', path: '/content/99/props/headline', value: 'Lamps for hotels' }], summary: 'wrong path' }
const wrongField = { ops: [{ op: 'add', path: `${heroPath}/_variant`, value: 'split' }], summary: 'wrong field' }
const unconfirmed = { ops: [{ op: 'replace', path: `${heroPath}/headline`, value: '50W LED panels' }], summary: 'New headline' }
// 1000 input and 500 output tokens at the published 1 and 2 USD per million, plus 30%. The client's own estimate is 1250
const ONE_CALL = 2600

describe('the cost of a refused AI edit', () => {
  let env: Awaited<ReturnType<typeof openAiEditDb>>
  let acme: Person
  let other: Person
  const model = modelStub()
  const ask = (instruction = 'Change the headline to Lamps for hotels') => aiProposeAction(toPuckData(home), instruction, 'en')
  const spent = async (p: Person) => {
    const [row] = await env.sql<{ charges: number; cost: number }>(
      'SELECT count(*)::int AS charges, coalesce(sum(amount_micros), 0)::int AS cost FROM usage_charge WHERE tenant_id = $1::uuid',
      [p.tenantId],
    )
    return { charges: row?.charges ?? 0, cost: row?.cost ?? 0 }
  }
  /** What one request added to acme's rows; the other workspace must stay at zero */
  const costOf = async (run: () => ReturnType<typeof ask>) => {
    const before = await spent(acme)
    const res = await run()
    const after = await spent(acme)
    expect(await spent(other)).toEqual({ charges: 0, cost: 0 })
    return { res, charges: after.charges - before.charges, cost: after.cost - before.cost }
  }

  beforeAll(async () => {
    for (const [k, v] of Object.entries(MODEL_ENV)) vi.stubEnv(k, v)
    env = await openAiEditDb()
    who.getDb.mockResolvedValue(env.db)
    acme = await env.workspace('acme')
    other = await env.workspace('other')
    who.session = acme
  }, 120_000)
  beforeEach(() => {
    vi.stubGlobal('fetch', model.fetchStub)
  })
  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await env?.tdb.close()
  })

  it('two refused tries report the sum of both calls', async () => {
    model.answerWith(wrongPath, wrongField)
    const { res, charges, cost } = await costOf(ask)
    expect({ charges, cost }).toEqual({ charges: 2, cost: 2 * ONE_CALL })
    expect(res).toMatchObject({ ok: false, costMicrosUsd: 2 * ONE_CALL })
    if (!res.ok) expect(res.issues.join('\n')).toContain('_variant is not editable by AI')
  })

  it('a refused value reports its one call', async () => {
    model.answerWith(unconfirmed)
    const { res, charges, cost } = await costOf(() => ask('Change the headline to 50W LED panels'))
    expect({ charges, cost }).toEqual({ charges: 1, cost: ONE_CALL })
    expect(res).toMatchObject({ ok: false, costMicrosUsd: ONE_CALL })
    if (!res.ok) expect(res.issues.join('\n')).toContain('50W')
  })

  it('the first call is still reported when the second one does not reach the model', async () => {
    model.answerWith(wrongPath)
    let requests = 0
    vi.stubGlobal('fetch', async () => (++requests === 1 ? model.fetchStub() : new Response('down', { status: 503 })))
    const { res, charges, cost } = await costOf(ask)
    expect(requests).toBe(2)
    expect({ charges, cost }).toEqual({ charges: 1, cost: ONE_CALL })
    expect(res).toMatchObject({ ok: false, costMicrosUsd: ONE_CALL })
  })

  it('an accepted second try reports both calls', async () => {
    model.answerWith(wrongPath, good)
    const { res, charges, cost } = await costOf(ask)
    expect({ charges, cost }).toEqual({ charges: 2, cost: 2 * ONE_CALL })
    expect(res).toMatchObject({ ok: true, costMicrosUsd: 2 * ONE_CALL })
  })

  it('an accepted first try reports what the wallet was charged', async () => {
    model.answerWith(good)
    const { res, charges, cost } = await costOf(ask)
    expect({ charges, cost }).toEqual({ charges: 1, cost: ONE_CALL })
    expect(res).toMatchObject({ ok: true, costMicrosUsd: ONE_CALL })
  })

  it('tries of different size, one with cached tokens, are added up as they were charged', async () => {
    const answers = [
      { proposal: wrongPath, usage: { prompt_tokens: 1000, completion_tokens: 500, prompt_tokens_details: { cached_tokens: 400 } } },
      { proposal: good, usage: { prompt_tokens: 3000, completion_tokens: 100 } },
    ]
    vi.stubGlobal('fetch', async () => {
      const next = answers.shift()
      return Response.json({ choices: [{ message: { content: JSON.stringify(next?.proposal) } }], usage: next?.usage })
    })
    const { res, charges, cost } = await costOf(ask)
    // (600 + 400 * 0.2 + 500 * 2) * 1.3 and (3000 + 100 * 2) * 1.3
    expect({ charges, cost }).toEqual({ charges: 2, cost: 2184 + 4160 })
    expect(res).toMatchObject({ ok: true, costMicrosUsd: 2184 + 4160 })
  })

  it('an instruction refused before any model call reports no cost', async () => {
    model.answerWith(good)
    const { res, charges } = await costOf(() => ask('   '))
    expect(res.ok).toBe(false)
    expect({ charges, calls: model.state.calls }).toEqual({ charges: 0, calls: 0 })
    expect((res as { costMicrosUsd?: number }).costMicrosUsd ?? 0).toBe(0)
  })
})
