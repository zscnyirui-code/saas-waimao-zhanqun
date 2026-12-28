// Batch 31, D-48: AI site editing obeys the workspace's saved per-task confirmation threshold before a model is called.
// Real server action, cost-cap handler, migrations and `admin` database entry; only the model provider is stubbed.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }))

import { GET as readPolicy, PUT as savePolicy } from '@/app/api/wallet/cost-cap/route'
import { aiProposeAction } from '@/app/editor/actions'
import { demoHomePage } from '@/app/editor/demo-page'
import { toPuckData } from '@/editor/puck-data'

describe('the editor AI and the saved cost-cap policy', () => {
  let tdb: TestDb
  const people: Record<string, { tenantId: string; userId: string }> = {}
  let staffId = ''
  let calls = 0
  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(text, values)).rows
    })
  const balance = async (name: string) =>
    Number((await sql<{ b: string }>('SELECT available_micros::text AS b FROM balance_gate WHERE tenant_id = $1::uuid', [people[name]?.tenantId]))[0]?.b ?? 0)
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
    vi.stubGlobal('fetch', async () => {
      calls++
      const content = JSON.stringify({ ops: [{ op: 'replace', path: '/root/props/title', value: 'LED' }], summary: 's' })
      return Response.json({ choices: [{ message: { content } }], usage: { prompt_tokens: 1000, completion_tokens: 500 } })
    })
    tdb = await createTestDb()
    who.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    const id = async (text: string, values: unknown[]) => (await sql<{ id: string }>(`${text} RETURNING id::text AS id`, values))[0]?.id ?? ''
    staffId = await id("INSERT INTO user_account (email, display_name) VALUES ('staff@x.test', 'staff')", [])
    await sql("INSERT INTO staff_account (user_id, role) VALUES ($1::uuid, 'PLATFORM_ADMIN')", [staffId])
    for (const [name, slug, role] of [
      ['boss', 'acme', 'OWNER'],
      ['viewer', 'acme', 'VIEWER'],
      ['other', 'other', 'OWNER'],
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
         10000000, 20000000, 2000000, 13000000, 26000000, 2600000)`,
      [list, endpoint],
    )
    await sql("UPDATE price_list SET status = 'PUBLISHED', published_by = $2::uuid, effective_from = now() WHERE id = $1::uuid", [list, staffId])
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  const edit = async (name: string, confirmed?: string) => {
    who.session = people[name] ?? null
    const before = calls
    const res = await aiProposeAction(toPuckData(demoHomePage('en')), 'Change the headline to LED', 'en', null, confirmed)
    return { res, called: calls - before }
  }
  const policy = async (name: string, threshold: number | null, daily = 0) => {
    who.session = people[name] ?? null
    const res = await savePolicy(
      new Request('https://admin.test/api/wallet/cost-cap', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', origin: 'https://admin.test' },
        body: JSON.stringify({ singleTaskConfirmThresholdMinor: threshold, dailyInquiryCapMinor: daily, dailySiteChatCapMinor: daily }),
      }),
    )
    expect(res.status).toBe(200)
  }
  const money = async (name: string) =>
    (
      await sql(
        `SELECT (SELECT count(*)::int FROM hold WHERE tenant_id = $1::uuid) AS holds,
                (SELECT count(*)::int FROM usage_charge WHERE tenant_id = $1::uuid) AS charges,
                (SELECT held_micros::int FROM balance_gate WHERE tenant_id = $1::uuid) AS held`,
        [people[name]?.tenantId],
      )
    )[0]

  it('asks before an edit estimated over the threshold, with nothing called, held or charged', async () => {
    await grant('boss', 10_000_000, 'b31-1')
    await grant('other', 10_000_000, 'b31-2')
    await policy('boss', 1)
    const before = await balance('boss')
    const { res, called } = await edit('boss')
    expect(res).toMatchObject({ ok: false, confirm: { thresholdMicros: '10000', currency: 'USD' } })
    if (res.ok || !res.confirm) return
    expect(res.issues.join()).toContain('per-task confirmation threshold')
    expect(called).toBe(0)
    expect(await money('boss')).toEqual({ holds: 0, charges: 0, held: 0 })
    expect(await balance('boss')).toBe(before)

    // an amount lower than the estimate confirms nothing
    expect((await edit('boss', '10001')).called).toBe(0)
    const confirmed = await edit('boss', res.confirm.amountMicros)
    expect(confirmed.res).toMatchObject({ ok: true, mode: 'gateway', charge: { amountMicros: 26_000 } })
    expect(await balance('boss')).toBe(before - 26_000)
    expect(Number(res.confirm.amountMicros)).toBeGreaterThanOrEqual(26_000)
  })

  it('leaves another workspace, a threshold above the estimate and the inquiry and chat daily caps out of it', async () => {
    expect((await edit('other')).res).toMatchObject({ ok: true, mode: 'gateway' })
    await policy('boss', 100_000, 1)
    expect((await edit('boss')).res).toMatchObject({ ok: true, mode: 'gateway' })
  })

  it('does not let two edits at once pass the monthly total together', async () => {
    await policy('boss', 1)
    const asked = (await edit('boss')).res
    const estimate = Number(!asked.ok && asked.confirm?.amountMicros)
    await policy('boss', null)
    await sql(
      `INSERT INTO budget (tenant_id, currency, scope, period, limit_micros)
       SELECT $1::uuid, 'USD', 'TOTAL', 'MONTHLY', coalesce(sum(amount_micros), 0) + $2::bigint FROM usage_charge WHERE tenant_id = $1::uuid`,
      [people.boss?.tenantId, Math.floor(estimate * 1.5)],
    )
    who.session = people.boss ?? null
    const before = calls
    const two = () => aiProposeAction(toPuckData(demoHomePage('en')), 'Change the headline to LED', 'en')
    const both = await Promise.all([two(), two()])
    expect(both.map((r) => (r.ok ? r.mode : 'no')).sort()).toEqual(['gateway', 'sandbox'])
    expect(calls - before).toBe(1)
  })

  // Batch 32: the queue is what was registered on the cost-cap page; a finished AI edit is no hold waiting there
  it('does not list AI edits, finished or running, as registered cost-cap holds', async () => {
    who.session = people.boss ?? null
    const read = async () => ((await (await readPolicy(new Request('https://admin.test/api/wallet/cost-cap'))).json()) as { jobs: unknown[] }).jobs
    expect((await money('boss'))?.holds).toBeGreaterThan(0)
    expect(await read()).toEqual([])
    await sql(
      `INSERT INTO hold (tenant_id, currency, amount_micros, task_key, idempotency_key)
       VALUES ($1::uuid, 'USD', 1000, 'site.patch', 'b32-running'), ($1::uuid, 'USD', 200000, 'cost_cap.preflight', 'b32-preflight')`,
      [people.boss?.tenantId],
    )
    expect(await read()).toEqual([expect.objectContaining({ originalBudgetCents: '20', frozenHoldCents: '20' })])
  })
})
