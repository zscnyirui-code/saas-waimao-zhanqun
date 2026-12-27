// C4-05 and the C4 acceptance line "no instruction may put an unconfirmed number on the page": a specification value the
// workspace has not confirmed is not previewed; the merchant is sent to the fact ledger. Real rows, stubbed provider.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))
const ui = vi.hoisted(() => ({ locale: 'en' }))
vi.mock('next-intl/server', () => ({ getLocale: async () => ui.locale }))

import { aiProposeAction } from '@/app/editor/actions'
import { demoHomePage } from '@/app/editor/demo-page'
import { toPuckData } from '@/editor/puck-data'
import { MODEL_ENV, modelStub, openAiEditDb, type Person } from './site-ai-edit-fixture'

const home = demoHomePage('en')
const headline = `/content/${home.content.findIndex((b) => b.type === 'Hero')}/props/headline`

describe('AI edit and specification values', () => {
  let env: Awaited<ReturnType<typeof openAiEditDb>>
  let acme: Person
  let other: Person
  const model = modelStub()
  const askFor = (value: string, uiLocale = 'en') => {
    ui.locale = uiLocale
    model.answerWith({ ops: [{ op: 'replace', path: headline, value }], summary: 'New headline' })
    return aiProposeAction(toPuckData(home), `Change the headline to ${value}`, 'en')
  }
  const addFact = (p: Person, status: 'DRAFT' | 'CONFIRMED', n: number, unit: string) =>
    env.db.asTenant({ tenantId: p.tenantId, userId: p.userId, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, unit, origin, status, confirmed_by, confirmed_at)
       VALUES ($1::uuid, 'COMPANY', $2, $3::jsonb, $4, 'OWNER_INPUT', $5, $6::uuid, $7::timestamptz)`,
        [
          p.tenantId,
          `max_${unit.toLowerCase()}_${n}`,
          JSON.stringify({ n, unit }),
          unit,
          status,
          status === 'CONFIRMED' ? p.userId : null,
          status === 'CONFIRMED' ? new Date().toISOString() : null,
        ],
      ),
    )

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

  it.each([
    ['50W LED panels', '50W'],
    ['Panels with 6000 lm output', '6000 lm'],
  ])('does not preview %s when nothing confirms the value', async (value, shown) => {
    const res = await askFor(value)
    if (res.ok) throw new Error(`"${value}" was offered for the page`)
    expect(res.issues.join('\n')).toContain(shown)
    expect(res.issues.join('\n')).toMatch(/fact/i)
  })

  it('says it in Chinese to a merchant who uses the Chinese interface', async () => {
    const res = await askFor('50W LED panels', 'zh-CN')
    if (res.ok) throw new Error('an unconfirmed value was offered for the page')
    expect(res.issues.join('\n')).toMatch(/50W[\s\S]*事实|事实[\s\S]*50W/)
  })

  it("an unconfirmed candidate, or another workspace's confirmed fact, does not allow the value", async () => {
    await addFact(acme, 'DRAFT', 70, 'W')
    await addFact(other, 'CONFIRMED', 70, 'W')
    expect((await askFor('70W LED panels')).ok).toBe(false)
  })

  it('previews a value this workspace has confirmed, and plain wording without values', async () => {
    await addFact(acme, 'CONFIRMED', 30, 'W')
    expect(await askFor('30W LED panels')).toMatchObject({ ok: true, changed: [{ type: 'Hero' }] })
    expect(await askFor('Lamps for hotels in 3 steps')).toMatchObject({ ok: true, changed: [{ type: 'Hero' }] })
  })
})
