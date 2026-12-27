// C4-08 / H1-17: the proxy cuts a request at 120 seconds. Asking again after a refused proposal must not add a second
// round of model time limits on top of the first one. Real server action and rows; provider and clock are stubbed.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { aiProposeAction } from '@/app/editor/actions'
import { demoHomePage } from '@/app/editor/demo-page'
import { toPuckData } from '@/editor/puck-data'
import { saveCallableChoice } from '@/server/platform-model-routing'
import { MODEL_ENV, openAiEditDb, type Person } from './site-ai-edit-fixture'

const PRIMARY = 'neutral-text'
const BACKUP = 'neutral-backup'
const PROXY_LIMIT_MS = 120_000
const home = demoHomePage('en')
const heroPath = `/content/${home.content.findIndex((b) => b.type === 'Hero')}/props`
const good = { ops: [{ op: 'replace', path: `${heroPath}/headline`, value: 'Lamps for hotels' }], summary: 'New headline' }
const wrongField = { ops: [{ op: 'add', path: `${heroPath}/_variant`, value: 'split' }], summary: 'wrong field' }
/** What the provider does with one call: answer after some seconds, or stay silent until the caller gives up */
type Step = 'silent' | { after: number; say: unknown }

describe('AI edit: the whole request stays under the proxy limit', () => {
  let env: Awaited<ReturnType<typeof openAiEditDb>>
  let acme: Person
  let called: string[] = []
  let steps: Step[] = []
  let waited = 0
  const realTick = () => new Promise<void>((resolve) => setImmediate(resolve))
  const booked = async () =>
    (await env.sql<{ n: number }>('SELECT coalesce(sum(amount_micros), 0)::int AS n FROM usage_charge WHERE tenant_id = $1::uuid', [acme.tenantId]))[0]?.n ?? 0

  /** Runs one request on the stubbed clock; time only passes while a model call is open */
  const run = async (...plan: Step[]) => {
    steps = plan
    let settled = false
    const result = aiProposeAction(toPuckData(home), 'Change the headline to Lamps for hotels', 'en').finally(() => {
      settled = true
    })
    result.catch(() => {})
    while (!settled && waited < 400_000) {
      if (open > 0) {
        await vi.advanceTimersByTimeAsync(1_000)
        waited += 1_000
      }
      await realTick()
    }
    return result
  }
  let open = 0

  beforeAll(async () => {
    for (const [k, v] of Object.entries({ ...MODEL_ENV, AI_GATEWAY_MODEL: `${PRIMARY},${BACKUP}` })) vi.stubEnv(k, v)
    vi.stubEnv('AI_GATEWAY_TIMEOUT_MS', undefined)
    env = await openAiEditDb()
    who.getDb.mockResolvedValue(env.db)
    acme = await env.workspace('acme')
    who.session = acme
    await env.sql(
      `INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, allows_personal_data, enabled)
       VALUES ($1, 'neutral', $1, $2, 'VENDOR', 'SG', false, true)`,
      [BACKUP, MODEL_ENV.AI_GATEWAY_BASE_URL],
    )
    const [list] = await env.sql<{ id: string }>(
      "INSERT INTO price_list (version, status, markup_bps, effective_from, change_note) VALUES (2, 'DRAFT', 3000, now(), 't') RETURNING id::text AS id",
    )
    await env.sql(
      `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, model_endpoint_id, provider, model, data_region,
         input_cost_per_mtok_micros, output_cost_per_mtok_micros, cached_cost_per_mtok_micros,
         input_price_per_mtok_micros, output_price_per_mtok_micros, cached_price_per_mtok_micros)
       SELECT $1::uuid, 3000, 'MODEL', key, 'TOKEN', id, 'neutral', key, 'SG', 1000000, 2000000, 200000, 1300000, 2600000, 260000
         FROM model_endpoint WHERE key IN ($2, $3)`,
      [list?.id, PRIMARY, BACKUP],
    )
    await env.sql(
      "UPDATE price_list SET status = 'PUBLISHED', published_by = (SELECT user_id FROM staff_account LIMIT 1), effective_from = now() WHERE id = $1::uuid",
      [list?.id],
    )
    await saveCallableChoice(env.db, acme, 'assistant', PRIMARY, BACKUP)
  }, 120_000)

  beforeEach(() => {
    called = []
    waited = 0
    open = 0
    // setImmediate stays real, so the in-process database keeps working
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
    // The built-in runs on a native clock that fake timers do not move
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController()
      setTimeout(() => controller.abort(new DOMException('timed out', 'TimeoutError')), ms)
      return controller.signal
    })
    vi.stubGlobal('fetch', (_url: string, init: { body: string; signal?: AbortSignal }) => {
      const step = steps[called.length] ?? 'silent'
      called.push((JSON.parse(init.body) as { model: string }).model)
      open++
      return new Promise<Response>((resolve, reject) => {
        const { signal } = init
        const giveUp = () => reject(signal?.reason)
        if (signal?.aborted) giveUp()
        signal?.addEventListener('abort', giveUp)
        if (step !== 'silent')
          setTimeout(
            () =>
              resolve(Response.json({ choices: [{ message: { content: JSON.stringify(step.say) } }], usage: { prompt_tokens: 1000, completion_tokens: 500 } })),
            step.after * 1_000,
          )
      }).finally(() => {
        open--
      })
    })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })
  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await env?.tdb.close()
  })

  it('both models run into their time limit: each is called once and the built-in proposal follows', async () => {
    const before = await booked()
    const res = await run('silent', 'silent')
    expect(called).toEqual([PRIMARY, BACKUP])
    expect(waited).toBeLessThan(PROXY_LIMIT_MS)
    expect(res).toMatchObject({ ok: true, mode: 'sandbox', fallbackReason: 'gateway_error' })
    expect(await booked()).toBe(before)
  })

  it.each([
    ['at the end of its time', 44],
    ['quickly', 5],
  ])('the first model is silent and the backup sends a refused proposal %s: the answer comes in time, with reason and cost', async (_when, after) => {
    const before = await booked()
    const res = await run('silent', { after, say: wrongField }, 'silent', 'silent')
    expect(waited, `models called: ${called.join(', ')}`).toBeLessThan(PROXY_LIMIT_MS)
    expect(called.slice(0, 2)).toEqual([PRIMARY, BACKUP])
    if (res.ok) throw new Error('a refused proposal was offered')
    expect(res.issues.join('\n')).toContain('_variant is not editable by AI')
    expect(res.costMicrosUsd).toBe((await booked()) - before)
    expect(res.costMicrosUsd).toBe(2600)
  })

  it('a refused proposal that came in ten seconds is still asked for again', async () => {
    const res = await run({ after: 10, say: wrongField }, { after: 10, say: good })
    expect(called).toEqual([PRIMARY, PRIMARY])
    expect(res).toMatchObject({ ok: true, mode: 'gateway', summary: 'New headline', costMicrosUsd: 5200 })
  })
})
