// C4-08: a proposal that fails the program's check is asked for once more; after the second failure the reasons are shown.
// Real server action and rows; the provider is stubbed.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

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
// A path the page does not have, and a field the AI may never touch
const wrongPath = { ops: [{ op: 'replace', path: '/content/99/props/headline', value: 'Lamps for hotels' }], summary: 'wrong path' }
const wrongField = { ops: [{ op: 'add', path: `${heroPath}/_variant`, value: 'split' }], summary: 'wrong field' }

describe('AI edit retries a rejected proposal once', () => {
  let env: Awaited<ReturnType<typeof openAiEditDb>>
  let acme: Person
  let other: Person
  const model = modelStub()
  const ask = () => aiProposeAction(toPuckData(home), 'Change the headline to Lamps for hotels', 'en')
  const charges = async (p: Person) =>
    Number((await env.sql<{ n: string }>('SELECT count(*)::text AS n FROM usage_charge WHERE tenant_id = $1::uuid', [p.tenantId]))[0]?.n)

  beforeAll(async () => {
    for (const [k, v] of Object.entries(MODEL_ENV)) vi.stubEnv(k, v)
    vi.stubGlobal('fetch', model.fetchStub)
    env = await openAiEditDb()
    who.getDb.mockResolvedValue(env.db)
    acme = await env.workspace('acme')
    other = await env.workspace('other')
    who.session = acme
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await env?.tdb.close()
  })

  it('shows the second proposal when the first one fails the check, and records both calls in that workspace only', async () => {
    const before = await charges(acme)
    model.answerWith(wrongPath, good)
    const res = await ask()
    expect(res).toMatchObject({ ok: true, mode: 'gateway', summary: 'New headline', changed: [{ type: 'Hero' }] })
    expect(model.state.calls).toBe(2)
    expect((await charges(acme)) - before).toBe(2)
    expect(await charges(other)).toBe(0)
  })

  it('stops after two failures and says why', async () => {
    model.answerWith(wrongPath, wrongField, good)
    const res = await ask()
    if (res.ok) throw new Error('a third proposal was used')
    expect(model.state.calls).toBe(2)
    expect(res.issues.join('\n')).toContain('_variant is not editable by AI')
  })

  it('does not ask twice when the first proposal passes', async () => {
    model.answerWith(good, wrongPath)
    expect(await ask()).toMatchObject({ ok: true, mode: 'gateway', summary: 'New headline' })
    expect(model.state.calls).toBe(1)
  })
})
