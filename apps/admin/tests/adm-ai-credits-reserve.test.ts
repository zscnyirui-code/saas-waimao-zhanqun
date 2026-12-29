// What a model call may do with the wallet: nothing past the monthly cap or without a published price, an amount reserved
// while the provider works, charged once on success and released on failure. Only the model provider is stubbed.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { GET as ledger } from '@/app/api/merchant/wallet/usage/route'
import { aiProposeAction } from '@/app/editor/actions'
import { demoHomePage } from '@/app/editor/demo-page'
import { readBillingLedger } from '@/app/wallet/billing/billing-ledger-read'
import { toPuckData } from '@/editor/puck-data'
import { chargeModelCall, releaseAbandonedModelCalls, releaseModelCall, reserveModelCall } from '@/server/ai-credits'
import { proposeEditorAiEdit, readEditorAiStatus } from '@/server/ai-proposer'
import { saveCallableChoice } from '@/server/platform-model-routing'
import { loadWalletOverview } from '@/server/wallet-overview'

const answer = () =>
  Response.json({
    choices: [{ message: { content: JSON.stringify({ ops: [{ op: 'replace', path: '/root/props/title', value: 'LED' }], summary: 's' }) } }],
    usage: { prompt_tokens: 1000, completion_tokens: 500 },
  })

describe('the editor AI and the wallet', () => {
  let tdb: TestDb
  const people: Record<string, { tenantId: string; userId: string }> = {}
  let staffId = ''
  let calls = 0
  // what the stubbed provider does with the next call
  let provider: (signal: AbortSignal | null | undefined, model: string) => Promise<Response>
  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(text, values)).rows
    })
  const ask = async (name: string) => {
    who.session = people[name] ?? null
    const before = calls
    const res = await aiProposeAction(toPuckData(demoHomePage('en')), 'Change the headline to LED', 'en')
    if (!res.ok) throw new Error(res.issues.join(';'))
    return { mode: res.mode, reason: res.fallbackReason, called: calls - before }
  }
  const balance = async (name: string) =>
    Number((await sql<{ b: string }>('SELECT available_micros::text AS b FROM balance_gate WHERE tenant_id = $1::uuid', [people[name]?.tenantId]))[0]?.b ?? 0)
  const statement = async (name: string) => {
    who.session = people[name] ?? null
    return (await (await ledger(new Request('https://admin.test/api/merchant/wallet/usage'))).json()) as { items: { deductedMicros: string }[] }
  }
  // What the ops console's compensation grant writes
  const grant = async (name: string, micros: number, key: string) => {
    const tenantId = people[name]?.tenantId
    await sql("INSERT INTO wallet (tenant_id, currency) VALUES ($1::uuid, 'USD') ON CONFLICT DO NOTHING", [tenantId])
    await sql(
      "INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key) VALUES ($1::uuid, 'USD', $2::bigint, 'launch credit', $3::uuid, $4)",
      [tenantId, micros, staffId, key],
    )
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('AI_GATEWAY_API_KEY', 'x'.repeat(8))
    vi.stubEnv('AI_GATEWAY_BASE_URL', 'https://models.neutral-host.test/v1')
    vi.stubEnv('AI_GATEWAY_MODEL', 'neutral-text')
    vi.stubEnv('AI_GATEWAY_DATA_REGION', 'SG')
    vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit) => {
      calls++
      return provider(init?.signal, (JSON.parse(String(init?.body)) as { model: string }).model)
    })
    tdb = await createTestDb()
    who.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    const id = async (text: string, values: unknown[]) => (await sql<{ id: string }>(`${text} RETURNING id::text AS id`, values))[0]?.id ?? ''
    staffId = await id("INSERT INTO user_account (email, display_name) VALUES ('staff@x.test', 'staff')", [])
    await sql("INSERT INTO staff_account (user_id, role) VALUES ($1::uuid, 'PLATFORM_ADMIN')", [staffId])
    for (const [name, slug, role] of [
      ['boss', 'acme', 'OWNER'],
      ['other', 'other', 'OWNER'],
      ['seller', 'acme', 'SALES'],
    ] as const) {
      await sql(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') ON CONFLICT (slug) DO NOTHING`,
        [slug],
      )
      const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${name}@x.test`])
      const tenantId = (await sql<{ id: string }>('SELECT id::text AS id FROM tenant WHERE slug = $1', [slug]))[0]?.id ?? ''
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, $3, 'ACTIVE')", [tenantId, userId, role])
      people[name] = { tenantId, userId }
    }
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
    // a second priced model, and one that has no price
    for (const key of ['neutral-backup', 'neutral-unpriced']) {
      const extra = await id(
        `INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, allows_personal_data, enabled)
         VALUES ($1, 'neutral', $1, 'https://models.neutral-host.test/v1', 'VENDOR', 'SG', false, true)`,
        [key],
      )
      if (key === 'neutral-backup')
        await sql(
          `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, model_endpoint_id, provider, model, data_region,
             input_cost_per_mtok_micros, output_cost_per_mtok_micros, cached_cost_per_mtok_micros,
             input_price_per_mtok_micros, output_price_per_mtok_micros, cached_price_per_mtok_micros)
           VALUES ($1::uuid, 3000, 'MODEL', 'neutral-backup', 'TOKEN', $2::uuid, 'neutral', 'neutral-backup', 'SG',
             1000000, 2000000, 200000, 1300000, 2600000, 260000)`,
          [list, extra],
        )
    }
    await sql("UPDATE price_list SET status = 'PUBLISHED', published_by = $2::uuid, effective_from = now() WHERE id = $1::uuid", [list, staffId])
    await grant('boss', 1_000_000, 'g-1')
  }, 120_000)

  beforeEach(async () => {
    provider = async () => answer()
    await sql('DELETE FROM budget')
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('refuses a suspended workspace before any call or charge, until the suspension is lifted', async () => {
    const tenantId = people.boss?.tenantId
    const before = await balance('boss')
    const calledBefore = calls
    await sql("UPDATE tenant SET status = 'SUSPENDED' WHERE id = $1::uuid", [tenantId])
    who.session = people.boss ?? null
    for (const bill of [true, false]) {
      const res = bill
        ? await aiProposeAction(toPuckData(demoHomePage('en')), 'Change the headline to LED', 'en')
        : await proposeEditorAiEdit({
            db: await who.getDb(),
            session: people.boss as never,
            page: demoHomePage('en'),
            instruction: 'Change the headline to LED',
            locale: 'en',
          })
      expect(res).toEqual({ ok: false, issues: [expect.stringContaining('suspended')] })
    }
    expect(await readEditorAiStatus(await who.getDb(), people.boss as never, demoHomePage('en'))).toMatchObject({ short: 'workspace_suspended' })
    expect(calls).toBe(calledBefore)
    expect(await balance('boss')).toBe(before)
    await sql("UPDATE tenant SET status = 'ACTIVE' WHERE id = $1::uuid", [tenantId])
    expect((await ask('boss')).mode).toBe('gateway')
  })

  it('does not call the model once the monthly cap is reached', async () => {
    const tenantId = people.boss?.tenantId
    await sql("INSERT INTO budget (tenant_id, currency, scope, period, limit_micros) VALUES ($1::uuid, 'USD', 'TOTAL', 'MONTHLY', 100)", [tenantId])
    const before = await balance('boss')
    expect(await ask('boss')).toEqual({ mode: 'sandbox', reason: 'insufficient_balance', called: 0 })
    expect(await balance('boss')).toBe(before)
  })

  it('lets one authorized overrun past the cap, once', async () => {
    const tenantId = people.boss?.tenantId
    await sql("INSERT INTO budget (tenant_id, currency, scope, period, limit_micros) VALUES ($1::uuid, 'USD', 'TOTAL', 'MONTHLY', 100)", [tenantId])
    await sql(
      "INSERT INTO wallet_overrun_grant (tenant_id, currency, overrun_limit_micros, reason, authorized_by) VALUES ($1::uuid, 'USD', 500000, 'launch batch', $2::uuid)",
      [tenantId, people.boss?.userId],
    )
    expect((await ask('boss')).called).toBe(1)
    expect((await sql<{ status: string }>('SELECT status FROM wallet_overrun_grant'))[0]?.status).toBe('CONSUMED')
    expect((await ask('boss')).called).toBe(0)
  })

  it('gives up on a provider that never answers and charges nothing', async () => {
    vi.stubEnv('AI_GATEWAY_TIMEOUT_MS', '50')
    provider = (signal) => new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason)))
    const before = await balance('boss')
    expect(await ask('boss')).toEqual({ mode: 'sandbox', reason: 'gateway_error', called: 1 })
    expect(await balance('boss')).toBe(before)
  }, 10_000)

  it('does not call a model it cannot price in the wallet currency', async () => {
    const tenantId = people.other?.tenantId
    await sql("INSERT INTO wallet (tenant_id, currency) VALUES ($1::uuid, 'MYR')", [tenantId])
    await sql(
      "INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key) VALUES ($1::uuid, 'MYR', 1000000, 'launch credit', $2::uuid, 'g-myr')",
      [tenantId, staffId],
    )
    expect(await ask('other')).toEqual({ mode: 'sandbox', reason: 'price_unavailable', called: 0 })
    expect(await balance('other')).toBe(1_000_000)
  })

  const holds = () => sql<{ status: string; amount: string }>('SELECT status, amount_micros::text AS amount FROM hold ORDER BY created_at')

  it('reserves credits while the provider works, then charges the metered amount once', async () => {
    const before = await balance('boss')
    let during: { status: string }[] = []
    let availableDuring = 0
    provider = async () => {
      during = await holds()
      availableDuring = await balance('boss')
      return answer()
    }
    expect((await ask('boss')).mode).toBe('gateway')
    expect(during.at(-1)?.status).toBe('ACTIVE')
    expect(availableDuring).toBeLessThan(before - 2600)
    expect((await holds()).at(-1)?.status).toBe('SETTLED')
    expect(await balance('boss')).toBe(before - 2600)
    expect((await statement('boss')).items[0]?.deductedMicros).toBe('2600')
    // the billing page and the wallet page name the charge of a settled reservation too
    const session = people.boss as never
    expect(JSON.stringify(await readBillingLedger(session))).toContain('site.patch')
    expect(JSON.stringify(await loadWalletOverview(session))).toContain('site.patch')
  })

  it('releases the reservation when the provider fails', async () => {
    const before = await balance('boss')
    provider = async () => new Response('no', { status: 500 })
    expect((await ask('boss')).reason).toBe('gateway_error')
    expect((await holds()).at(-1)?.status).toBe('RELEASED')
    expect(await balance('boss')).toBe(before)
  })

  it('calls the provider and charges once for a repeated request key', async () => {
    const db = await who.getDb()
    const session = { ...(people.boss as { tenantId: string; userId: string }) }
    const again = () =>
      proposeEditorAiEdit({
        db,
        session: session as never,
        page: demoHomePage('en'),
        instruction: 'Change the headline to LED',
        locale: 'en',
        bill: true,
        idempotencyKey: 'same-click-0001',
      })
    const before = await balance('boss')
    const calledBefore = calls
    await again()
    const second = await again()
    expect(second).toMatchObject({ mode: 'sandbox', fallbackReason: 'duplicate_request' })
    expect(calls - calledBefore).toBe(1)
    expect(await balance('boss')).toBe(before - 2600)
  })

  const gate = async (name: string) =>
    (
      await sql<{ balance: string; held: string }>(
        'SELECT balance_micros::text AS balance, held_micros::text AS held FROM balance_gate WHERE tenant_id = $1::uuid',
        [people[name]?.tenantId],
      )
    )[0]
  const used = async () =>
    (await sql<{ n: number }>("SELECT count(*)::int AS n FROM wallet_ledger WHERE tenant_id = $1::uuid AND kind = 'USAGE'", [people.boss?.tenantId]))[0]?.n ?? 0

  it('lets only one of two concurrent calls spend the last credits', async () => {
    // room for one worst case reservation, not two
    const db = await who.getDb()
    const boss = people.boss as { tenantId: string; userId: string }
    let finish = () => {}
    let started = () => {}
    const running = new Promise<void>((resolve) => {
      started = resolve
    })
    provider = () =>
      new Promise((resolve) => {
        finish = () => resolve(answer())
        started()
      })
    const first = ask('boss')
    await running
    const reserved = Number((await gate('boss'))?.held)
    await sql(
      "INSERT INTO hold (tenant_id, currency, amount_micros, task_key, idempotency_key) VALUES ($1::uuid, 'USD', $2::bigint, 'test.block', 'block-1')",
      [boss.tenantId, (await balance('boss')) - reserved + 1],
    )
    const calledBefore = calls
    const second = await proposeEditorAiEdit({
      db,
      session: boss as never,
      page: demoHomePage('en'),
      instruction: 'Change the headline to LED',
      locale: 'en',
      bill: true,
    })
    expect(second).toMatchObject({ mode: 'sandbox', fallbackReason: 'insufficient_balance' })
    expect(calls).toBe(calledBefore)
    await sql("UPDATE hold SET status = 'RELEASED' WHERE idempotency_key = 'block-1'")
    finish()
    expect((await first).mode).toBe('gateway')
    expect((await gate('boss'))?.held).toBe('0')
  })

  it('charges once when the same request key arrives twice at the same time', async () => {
    const db = await who.getDb()
    const boss = people.boss as never
    const before = await balance('boss')
    const rows = await used()
    const calledBefore = calls
    const one = () =>
      proposeEditorAiEdit({
        db,
        session: boss,
        page: demoHomePage('en'),
        instruction: 'Change the headline to LED',
        locale: 'en',
        bill: true,
        idempotencyKey: 'double-0001',
      })
    const both = await Promise.all([one(), one()])
    expect(both.map((r) => r.ok && r.mode).sort()).toEqual(['gateway', 'sandbox'])
    expect(calls - calledBefore).toBe(1)
    expect(await used()).toBe(rows + 1)
    expect(await balance('boss')).toBe(before - 2600)
  })

  it('gives back the credits a crashed call left reserved, on the next call and on the wallet page', async () => {
    const tenantId = people.boss?.tenantId
    const free = await balance('boss')
    const crash = (key: string, age: string) =>
      sql(
        "INSERT INTO hold (tenant_id, currency, amount_micros, task_key, idempotency_key, created_at) VALUES ($1::uuid, 'USD', $2::bigint, 'site.patch', $3, now() - $4::interval)",
        [tenantId, free, key, age],
      )
    await crash('crashed-1', '1 hour')
    expect((await ask('boss')).mode).toBe('gateway')
    expect((await gate('boss'))?.held).toBe('0')

    const left = await balance('boss')
    await sql(
      "INSERT INTO hold (tenant_id, currency, amount_micros, task_key, idempotency_key, created_at) VALUES ($1::uuid, 'USD', 10, 'site.patch', 'running-1', now()), ($1::uuid, 'USD', 20, 'site.patch', 'crashed-2', now() - interval '1 hour')",
      [tenantId],
    )
    await loadWalletOverview(people.boss as never)
    // the recent one may still be running
    expect((await gate('boss'))?.held).toBe('10')
    expect(await balance('boss')).toBe(left - 10)
    await sql("UPDATE hold SET status = 'RELEASED' WHERE idempotency_key = 'running-1'")
  })

  it('refuses another workspace any hold, charge or view of this one', async () => {
    const db = await who.getDb()
    const boss = people.boss as { tenantId: string; userId: string }
    const other = people.other as { tenantId: string; userId: string }
    const as = (p: { tenantId: string; userId: string }) => ({ ...p, actor: 'MEMBER' as const })
    const call = { endpointKeys: ['neutral-text'], worstCase: { inputTokens: 100, outputTokens: 100, cachedTokens: 0 }, idempotencyKey: 'cross-0001' }
    const before = await gate('boss')
    // a session naming this workspace with a user who is not its member is stopped before any query
    await expect(
      db.asTenant(as({ tenantId: boss.tenantId, userId: other.userId }), (tx: never) => reserveModelCall(tx, { ...boss, userId: other.userId } as never, call)),
    ).rejects.toThrow()
    const mine = await db.asTenant(as(boss), (tx: never) => reserveModelCall(tx, boss as never, call))
    const holdId = (mine as { holdId: string }).holdId
    await db.asTenant(as(other), (tx: never) => releaseModelCall(tx, boss.tenantId, holdId))
    expect((await holds()).at(-1)?.status).toBe('ACTIVE')
    // charging it from the other workspace, with or without a price there, writes nothing against this one
    const charges = () => sql<{ n: number }>("SELECT count(*)::int AS n FROM usage_charge WHERE idempotency_key = 'cross-charge'")
    await db
      .asTenant(as(other), (tx: never) =>
        chargeModelCall(
          tx,
          other as never,
          [{ endpointKey: 'neutral-text', inputTokens: 10, outputTokens: 10, cachedTokens: 0, idempotencyKey: 'cross-charge', modelCallId: null }],
          holdId,
        ),
      )
      .catch(() => {})
    expect((await charges())[0]?.n).toBe(0)
    expect((await holds()).at(-1)?.status).toBe('ACTIVE')
    await db.asTenant(as(boss), (tx: never) => releaseModelCall(tx, boss.tenantId, holdId))
    expect(await gate('boss')).toEqual(before)
    expect((await statement('other')).items).toEqual([])
  })

  const lastHold = async () =>
    (
      await sql<{ status: string; amount: string; settled: string | null; ceiling: string }>(
        'SELECT status, amount_micros::text AS amount, settled_micros::text AS settled, ceiling_micros::text AS ceiling FROM hold ORDER BY created_at DESC LIMIT 1',
      )
    )[0]
  const unusable = (usage?: object) => async () => Response.json({ choices: [{ message: { content: '{"ops": [' } }], ...(usage ? { usage } : {}) })
  // The merchant's own choice of a primary and a backup model, as the model settings page saves it
  const withModels = async <T>(primary: string, fallback: string | null, run: () => Promise<T>) => {
    vi.stubEnv('AI_GATEWAY_MODEL', [primary, fallback].filter(Boolean).join(','))
    try {
      const db = await who.getDb()
      await saveCallableChoice(db, people.boss as never, 'assistant', primary, fallback)
      return await run()
    } finally {
      await sql('DELETE FROM model_choice')
      vi.stubEnv('AI_GATEWAY_MODEL', 'neutral-text')
    }
  }

  it('charges the reported usage of an answer it cannot use', async () => {
    const before = await balance('boss')
    provider = unusable({ prompt_tokens: 1000, completion_tokens: 500 })
    who.session = people.boss ?? null
    const rejected = await aiProposeAction(toPuckData(demoHomePage('en')), 'Change the headline to LED', 'en')
    expect(rejected).toMatchObject({ mode: 'sandbox', fallbackReason: 'output_rejected', charge: { amountMicros: 2600, currency: 'USD' } })
    expect((await lastHold())?.status).toBe('SETTLED')
    expect(await balance('boss')).toBe(before - 2600)
    provider = unusable()
    expect((await ask('boss')).reason).toBe('gateway_error')
    expect((await lastHold())?.status).toBe('RELEASED')
    expect(await balance('boss')).toBe(before - 2600)
  })

  it('reserves for every candidate and charges a rejected first model as well as the backup', async () => {
    await ask('boss')
    const single = Number((await lastHold())?.amount)
    const before = await balance('boss')
    provider = async (_signal, model) => (model === 'neutral-text' ? unusable({ prompt_tokens: 1000, completion_tokens: 500 })() : answer())
    expect(await withModels('neutral-text', 'neutral-backup', () => ask('boss'))).toMatchObject({ mode: 'gateway', called: 2 })
    expect(Number((await lastHold())?.amount)).toBe(2 * single)
    expect((await lastHold())?.settled).toBe('5200')
    expect(await balance('boss')).toBe(before - 5200)
    // the billing page shows one line per charge, each under the reference the usage ledger gives it, adding to the hold
    const lines = (await readBillingLedger(people.boss as never)).usageItems.slice(0, 2)
    expect(lines.map((l) => [l.tokensCount, l.exactCents])).toEqual([
      [1500, 0.26],
      [1500, 0.26],
    ])
    expect(new Set(lines.map((l) => l.id)).size).toBe(2)
  })

  it('never calls a model that has no price', async () => {
    const asked: string[] = []
    provider = async (_signal, model) => {
      asked.push(model)
      return answer()
    }
    await withModels('neutral-unpriced', 'neutral-text', () => ask('boss'))
    expect(asked).toEqual(['neutral-text'])
    expect(await withModels('neutral-unpriced', null, () => ask('boss'))).toEqual({ mode: 'sandbox', reason: 'price_unavailable', called: 0 })
  })

  it('does not let a role without page editing spend credits', async () => {
    const before = await balance('boss')
    expect(await ask('seller')).toEqual({ mode: 'sandbox', reason: 'read_only', called: 0 })
    expect(await balance('boss')).toBe(before)
  })

  it('locks the balance before it releases abandoned holds', async () => {
    const queries: string[] = []
    const tx = {
      query: async (text: string) => {
        queries.push(text)
        return { rows: [] }
      },
    }
    await releaseAbandonedModelCalls(tx as never, people.boss?.tenantId ?? '')
    expect(queries[0]).toContain('balance_gate')
    expect(queries[0]).toContain('FOR UPDATE')
    expect(queries.at(-1)).toContain('UPDATE hold')
  })

  it('charges up to the hold ceiling when the provider reports more, and says so', async () => {
    const before = await balance('boss')
    provider = async () =>
      Response.json({
        choices: [{ message: { content: JSON.stringify({ ops: [{ op: 'replace', path: '/root/props/title', value: 'LED' }], summary: 's' }) } }],
        usage: { prompt_tokens: 100_000, completion_tokens: 500 },
      })
    who.session = people.boss ?? null
    const res = await aiProposeAction(toPuckData(demoHomePage('en')), 'Change the headline to LED', 'en')
    expect(res).toMatchObject({ ok: true, mode: 'gateway', chargeCapped: true })
    const hold = await lastHold()
    expect(hold?.status).toBe('SETTLED')
    // within the rounding of one markup step of the ceiling, never above it
    expect(Number(hold?.settled)).toBeGreaterThanOrEqual(Number(hold?.ceiling) - 2)
    expect(Number(hold?.settled)).toBeLessThanOrEqual(Number(hold?.ceiling))
    expect(await balance('boss')).toBe(before - Number(hold?.settled))
  })

  it('never charges more than the amount the member confirmed', async () => {
    who.session = people.boss ?? null
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query('UPDATE wallet SET estimate_confirm_threshold_micros = 1 WHERE tenant_id = $1::uuid', [people.boss?.tenantId])
    })
    const ask = (confirmed?: string) => aiProposeAction(toPuckData(demoHomePage('en')), 'Change the headline to LED', 'en', undefined, confirmed)
    const asked = (await ask()) as { ok: boolean; confirm?: { amountMicros: string } }
    expect(asked.confirm).toBeDefined()
    const before = await balance('boss')
    provider = async () =>
      Response.json({
        choices: [{ message: { content: JSON.stringify({ ops: [{ op: 'replace', path: '/root/props/title', value: 'LED' }], summary: 's' }) } }],
        usage: { prompt_tokens: 100_000, completion_tokens: 500 },
      })
    const done = await ask(asked.confirm?.amountMicros)
    expect(done).toMatchObject({ ok: true, mode: 'gateway', chargeCapped: true })
    expect(before - (await balance('boss'))).toBeLessThanOrEqual(Number(asked.confirm?.amountMicros))
  })

  it('names what the next request needs when the credits are too low for it', async () => {
    await sql(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('empty-wallet', 'e', 'e', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    )
    const tenantId = (await sql<{ id: string }>("SELECT id::text AS id FROM tenant WHERE slug = 'empty-wallet'"))[0]?.id ?? ''
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')`, [tenantId, people.boss?.userId])
    await sql("INSERT INTO wallet (tenant_id, currency) VALUES ($1::uuid, 'USD')", [tenantId])
    const session = { tenantId, userId: people.boss?.userId ?? '' }
    const status = await readEditorAiStatus(await who.getDb(), session as never, demoHomePage('en'))
    expect(status).toMatchObject({ short: 'credits', needed: { currency: 'USD', amountMicros: expect.stringMatching(/^[1-9]\d*$/) } })
  })
})
