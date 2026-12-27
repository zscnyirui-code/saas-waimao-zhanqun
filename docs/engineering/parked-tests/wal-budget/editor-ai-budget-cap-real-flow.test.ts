// A5-13 and A5-10 on the editor AI: the monthly cap set in the wallet stops new model calls, and calls made at the same
// moment cannot spend the same credits. Real server action, wallet routes, migrations and `admin` database entry; only
// the model provider is stubbed. One call is charged 2600 micros: 1000 + 500 tokens at 1 and 2 USD per million, plus 30 %.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

interface Person {
  tenantId: string
  userId: string
}
const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { PUT as putBudget } from '@/app/api/wallet/budget/route'
import { POST as postOverrunGrant } from '@/app/api/wallet/overrun-grants/route'
import { aiProposeAction } from '@/app/editor/actions'
import { demoHomePage } from '@/app/editor/demo-page'
import { toPuckData } from '@/editor/puck-data'

const ORIGIN = 'https://admin.neutral-host.test'
const CHARGE = 2600
const CAP_CENTS = 3
const CAP_MICROS = CAP_CENTS * 10_000
const PLENTY = 1_000_000
const ANSWERED = { mode: 'gateway', reason: undefined }
const REFUSED = { mode: 'sandbox', reason: 'insufficient_balance' }

describe('the editor AI respects the monthly cap and parallel calls', () => {
  let tdb: TestDb
  let staffId = ''
  let calls = 0
  let made = 0
  let provider: () => Promise<Response>

  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(text, values)).rows
    })
  const id = async (text: string, values: unknown[]) => (await sql<{ id: string }>(`${text} RETURNING id::text AS id`, values))[0]?.id ?? ''

  /** A workspace with an owner and granted credits */
  const workspace = async (credits: number): Promise<Person> => {
    const slug = `ws-${++made}`
    const tenantId = await id(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [slug],
    )
    const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${slug}@x.test`])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tenantId, userId])
    await sql("INSERT INTO wallet (tenant_id, currency) VALUES ($1::uuid, 'USD')", [tenantId])
    if (credits > 0) await grant({ tenantId, userId }, credits)
    return { tenantId, userId }
  }
  const grant = (p: Person, micros: number) =>
    sql(
      `INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key)
       VALUES ($1::uuid, 'USD', $2::bigint, 'credit', $3::uuid, gen_random_uuid()::text)`,
      [p.tenantId, micros, staffId],
    )
  const ask = async (p: Person) => {
    who.session = p
    const res = await aiProposeAction(toPuckData(demoHomePage('en')), 'Change the headline to LED', 'en')
    if (!res.ok) throw new Error(res.issues.join(';'))
    return { mode: res.mode, reason: res.fallbackReason }
  }
  const send = (method: string, path: string, body: unknown) =>
    new Request(`${ORIGIN}${path}`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  /** Saves the cap the way /wallet/transfer does */
  const setCap = async (p: Person, cents: number, freeze = true) => {
    who.session = p
    const body = { currency: 'USD', monthlyCapMinor: cents, warning80Enabled: true, freeze100Enabled: freeze }
    expect((await putBudget(send('PUT', '/api/wallet/budget', body))).status).toBe(200)
  }
  const state = async (p: Person) => {
    const rows = await sql<{ balance: string; held: string; spent: string; n: number }>(
      `SELECT g.balance_micros::text AS balance, g.held_micros::text AS held,
              (SELECT coalesce(sum(u.amount_micros), 0)::text FROM usage_charge u WHERE u.tenant_id = g.tenant_id) AS spent,
              (SELECT count(*)::int FROM usage_charge u WHERE u.tenant_id = g.tenant_id) AS n
         FROM balance_gate g WHERE g.tenant_id = $1::uuid`,
      [p.tenantId],
    )
    const r = rows[0]
    return { balance: Number(r?.balance), held: Number(r?.held), spent: Number(r?.spent), charges: r?.n }
  }
  /** Asks until refused; the cap covers at most 11 charges */
  const askUntilRefused = async (p: Person) => {
    let answered = 0
    while (answered < 12) {
      const res = await ask(p)
      if (res.mode === 'sandbox') return { answered, res }
      answered++
    }
    return { answered, res: null }
  }
  /** Two calls started together; the provider answers once both reached it or one was already refused */
  const askTwiceAtOnce = async (p: Person) => {
    const before = calls
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const answer = provider
    provider = async () => {
      if (calls - before >= 2) release()
      await gate
      return answer()
    }
    const both = [ask(p), ask(p)]
    void Promise.race(both).then(release, release)
    const results = await Promise.all(both)
    return { called: calls - before, results: results.sort((a, b) => a.mode.localeCompare(b.mode)) }
  }
  /** The smallest credit (in steps below one charge) that pays for one call but not for a second */
  const creditsForOneCall = async () => {
    const probe = await workspace(0)
    for (let credits = 2000; credits <= 200_000; credits += 2000) {
      await grant(probe, 2000)
      if ((await ask(probe)).mode === 'gateway') return credits
    }
    throw new Error('no amount was enough for one call')
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('AI_GATEWAY_API_KEY', 'x'.repeat(8))
    vi.stubEnv('AI_GATEWAY_BASE_URL', 'https://models.neutral-host.test/v1')
    vi.stubEnv('AI_GATEWAY_MODEL', 'neutral-text')
    vi.stubEnv('AI_GATEWAY_DATA_REGION', 'SG')
    vi.stubGlobal('fetch', async () => {
      calls++
      return provider()
    })
    tdb = await createTestDb()
    who.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    staffId = await id("INSERT INTO user_account (email, display_name) VALUES ('staff@x.test', 'staff')", [])
    await sql("INSERT INTO staff_account (user_id, role) VALUES ($1::uuid, 'PLATFORM_ADMIN')", [staffId])
    const list = await id("INSERT INTO price_list (version, status, markup_bps, effective_from, change_note) VALUES (1, 'DRAFT', 3000, now(), 't')", [])
    const endpoint = await id(
      `INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, allows_personal_data, enabled)
       VALUES ('neutral-text', 'neutral', 'neutral-text', 'https://models.neutral-host.test/v1', 'VENDOR', 'SG', false, true)`,
      [],
    )
    await sql(
      `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, model_endpoint_id, provider, model, data_region,
         input_cost_per_mtok_micros, output_cost_per_mtok_micros, cached_cost_per_mtok_micros,
         input_price_per_mtok_micros, output_price_per_mtok_micros, cached_price_per_mtok_micros)
       VALUES ($1::uuid, 3000, 'MODEL', 'neutral-text', 'TOKEN', $2::uuid, 'neutral', 'neutral-text', 'SG',
         1000000, 2000000, 200000, 1300000, 2600000, 260000)`,
      [list, endpoint],
    )
    await sql("UPDATE price_list SET status = 'PUBLISHED', published_by = $2::uuid, effective_from = now() WHERE id = $1::uuid", [list, staffId])
  }, 120_000)

  beforeEach(() => {
    provider = async () => {
      const content = JSON.stringify({ ops: [{ op: 'replace', path: '/root/props/title', value: 'LED' }], summary: 's' })
      return Response.json({ choices: [{ message: { content } }], usage: { prompt_tokens: 1000, completion_tokens: 500 } })
    }
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('stops calling the model at the monthly cap, for that workspace only, until the cap is raised', async () => {
    const boss = await workspace(PLENTY)
    const other = await workspace(PLENTY)
    await setCap(boss, CAP_CENTS)

    const { answered, res } = await askUntilRefused(boss)
    expect(res).toEqual(REFUSED)
    expect(answered).toBeGreaterThan(0)
    expect(await state(boss)).toEqual({ balance: PLENTY - answered * CHARGE, held: 0, spent: answered * CHARGE, charges: answered })
    expect(answered * CHARGE).toBeLessThanOrEqual(CAP_MICROS)

    const before = calls
    expect(await ask(boss)).toEqual(REFUSED)
    expect(calls).toBe(before)
    expect(await ask(other)).toEqual(ANSWERED)

    await setCap(boss, 5000)
    expect(await ask(boss)).toEqual(ANSWERED)
  }, 60_000)

  it('keeps answering when the cap is 0 (not set) or the merchant turned the pause off', async () => {
    const boss = await workspace(PLENTY)
    await setCap(boss, 0)
    expect(await ask(boss)).toEqual(ANSWERED)
    await setCap(boss, CAP_CENTS, false)
    expect(await askUntilRefused(boss)).toEqual({ answered: 12, res: null })
  }, 60_000)

  it('lets exactly one more call through after a one-time overrun approval', async () => {
    const boss = await workspace(PLENTY)
    await setCap(boss, CAP_CENTS)
    expect((await askUntilRefused(boss)).res).toEqual(REFUSED)

    who.session = boss
    const approval = { currency: 'USD', overrunLimitMinor: 100, reason: 'finish the launch page' }
    expect((await postOverrunGrant(send('POST', '/api/wallet/overrun-grants', approval))).status).toBe(201)
    expect(await ask(boss)).toEqual(ANSWERED)
    expect(await ask(boss)).toEqual(REFUSED)
    expect(await sql('SELECT status FROM wallet_overrun_grant WHERE tenant_id = $1::uuid', [boss.tenantId])).toEqual([{ status: 'CONSUMED' }])
  }, 60_000)

  it('calls the model once when two calls start together and the credits cover one', async () => {
    const credits = await creditsForOneCall()
    const boss = await workspace(credits)
    expect(await askTwiceAtOnce(boss)).toEqual({ called: 1, results: [ANSWERED, REFUSED] })
    expect(await state(boss)).toEqual({ balance: credits - CHARGE, held: 0, spent: CHARGE, charges: 1 })
  }, 60_000)

  it('calls the model once when two calls start together and the monthly cap covers one', async () => {
    const boss = await workspace(PLENTY)
    await setCap(boss, Math.ceil((await creditsForOneCall()) / 10_000))
    expect(await askTwiceAtOnce(boss)).toEqual({ called: 1, results: [ANSWERED, REFUSED] })
    expect(await state(boss)).toEqual({ balance: PLENTY - CHARGE, held: 0, spent: CHARGE, charges: 1 })
  }, 60_000)

  it('leaves no credits set aside and charges nothing when the provider fails', async () => {
    const boss = await workspace(PLENTY)
    const answer = provider
    provider = async () => new Response('down', { status: 503 })
    expect(await ask(boss)).toEqual({ mode: 'sandbox', reason: 'gateway_error' })
    expect(await state(boss)).toEqual({ balance: PLENTY, held: 0, spent: 0, charges: 0 })
    provider = answer
    expect(await ask(boss)).toEqual(ANSWERED)
  }, 60_000)
})
