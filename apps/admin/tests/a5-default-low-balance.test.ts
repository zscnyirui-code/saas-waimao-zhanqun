// Batch 47: a merchant who never opened the wallet settings is still warned before the credits run out. The threshold
// starts at a fifth of the first real top-up. Real routes, ledger triggers, metering and the per-minute job; only the
// model provider is stubbed.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { PUT as saveBudget } from '@/app/api/wallet/budget/route'
import { aiProposeAction } from '@/app/editor/actions'
import { demoHomePage } from '@/app/editor/demo-page'
import { toPuckData } from '@/editor/puck-data'
import { readLowCredits } from '@/server/low-credits'
import { sendDueNotificationMails } from '@/server/notification-sweep'

describe('a low-balance warning without any wallet setting', () => {
  let tdb: TestDb
  const people: Record<string, { tenantId: string; userId: string }> = {}
  let staffId = ''
  let calls = 0
  let worker: ReturnType<typeof createEntryDb>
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
  // the merchant asks for a top-up and Ops books the bank transfer, as the two consoles write it
  const topUp = async (name: string, dollars: number, provider: string | null = null) => {
    const tenantId = people[name]?.tenantId
    await sql("INSERT INTO wallet (tenant_id, currency) VALUES ($1::uuid, 'USD') ON CONFLICT DO NOTHING", [tenantId])
    const [row] = await sql<{ id: string }>(
      `INSERT INTO topup (tenant_id, currency, method, amount_minor, provider, provider_payment_id)
       VALUES ($1::uuid, 'USD', $2, $3::bigint, $4::text, CASE WHEN $4::text IS NULL THEN NULL ELSE gen_random_uuid()::text END) RETURNING id::text AS id`,
      [tenantId, provider ? 'ONLINE' : 'MANUAL', dollars * 100, provider],
    )
    await sql(
      `UPDATE topup SET status = 'CREDITED', bank_reference = CASE WHEN method = 'MANUAL' THEN id::text END,
              credited_by = CASE WHEN method = 'MANUAL' THEN $2::uuid END WHERE id = $1::uuid`,
      [row?.id, staffId],
    )
  }
  const minuteJob = async () => void (await sendDueNotificationMails(worker, []))
  const threshold = async (name: string) =>
    Number(
      (await sql<{ t: string }>('SELECT low_balance_threshold_micros::text AS t FROM wallet WHERE tenant_id = $1::uuid', [people[name]?.tenantId]))[0]?.t ?? -1,
    )
  const notices = async (name: string) =>
    (
      await sql<{ event_type: string; mail: boolean }>(
        `SELECT n.event_type, EXISTS (SELECT 1 FROM notification_delivery d WHERE d.notification_id = n.id AND d.channel = 'EMAIL') AS mail
           FROM notification n WHERE n.tenant_id = $1::uuid AND n.event_type IN ('wallet.low_balance', 'wallet.empty') ORDER BY n.created_at, n.id`,
        [people[name]?.tenantId],
      )
    ).map((r) => `${r.event_type}${r.mail ? ' +mail' : ''}`)
  const banner = async (name: string) => {
    const { tenantId, userId } = people[name] ?? { tenantId: '', userId: '' }
    return createEntryDb(tdb.appDriver, 'admin').asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, (tx) => readLowCredits(tx, tenantId))
  }
  const spend = async (name: string, calls: number) => {
    for (let i = 0; i < calls; i += 1) expect((await ask(name)).mode, `call ${i + 1}`).toBe('gateway')
  }
  // minor left out: the transfer page's save, which carries only the monthly cap
  const choose = async (name: string, minor?: number) => {
    who.session = people[name] ?? null
    const headers: Record<string, string> = { origin: 'https://admin.test', 'content-type': 'application/json', host: 'admin.test' }
    const body = JSON.stringify({ monthlyCapMinor: 100000, lowBalanceThresholdMinor: minor })
    const real = new Request('https://admin.test/api/wallet/budget', { method: 'PUT', body })
    Object.defineProperty(real, 'headers', { value: { get: (key: string) => headers[key.toLowerCase()] ?? null } })
    expect((await saveBudget(real)).status).toBe(200)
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
    worker = createEntryDb(tdb.appDriver, 'worker')
    const id = async (text: string, values: unknown[]) => (await sql<{ id: string }>(`${text} RETURNING id::text AS id`, values))[0]?.id ?? ''
    staffId = await id("INSERT INTO user_account (email, display_name) VALUES ('staff@x.test', 'staff')", [])
    await sql("INSERT INTO staff_account (user_id, role) VALUES ($1::uuid, 'PLATFORM_ADMIN')", [staffId])
    for (const [name, slug, role] of [
      ['boss', 'acme', 'OWNER'],
      ['off', 'off', 'OWNER'],
      ['own', 'own', 'OWNER'],
      ['box', 'box', 'OWNER'],
      ['cap', 'cap', 'OWNER'],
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
         50000000, 100000000, 10000000, 65000000, 130000000, 13000000)`,
      [list, endpoint],
    )
    await sql("UPDATE price_list SET status = 'PUBLISHED', published_by = $2::uuid, effective_from = now() WHERE id = $1::uuid", [list, staffId])
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('warns once per fall below a fifth of the first top-up, by notice, banner and mail, before the credits are gone', async () => {
    await topUp('boss', 10)
    await minuteJob()
    expect(await threshold('boss')).toBe(2_000_000)
    await spend('boss', 61)
    expect(await notices('boss')).toEqual([])
    expect(await banner('boss')).toBeNull()
    await spend('boss', 1)
    expect(await balance('boss')).toBe(1_940_000)
    expect(await notices('boss')).toEqual(['wallet.low_balance +mail'])
    expect(await banner('boss')).toBe('low')

    // a new top-up re-arms it, and the threshold stays the one of the first top-up
    await topUp('boss', 10)
    await minuteJob()
    expect(await threshold('boss')).toBe(2_000_000)
    await spend('boss', 76)
    expect(await notices('boss')).toEqual(['wallet.low_balance +mail'])
    await spend('boss', 1)
    expect(await notices('boss')).toEqual(['wallet.low_balance +mail', 'wallet.low_balance +mail'])
  }, 120_000)

  it('never overrides a choice: switched off stays off, an own value stays', async () => {
    await choose('off', 0)
    await choose('own', 700)
    for (const name of ['off', 'own']) await topUp(name, 10)
    await minuteJob()
    expect(await threshold('off')).toBe(0)
    expect(await threshold('own')).toBe(7_000_000)
    // switching the default off afterwards holds too
    await choose('boss', 0)
    await minuteJob()
    expect(await threshold('boss')).toBe(0)
  })

  it('a save of the monthly cap alone chooses nothing and erases nothing', async () => {
    await choose('own')
    expect(await threshold('own')).toBe(7_000_000)
    // a budget saved on a wallet that was already open, before the first top-up
    await sql("INSERT INTO wallet (tenant_id, currency) VALUES ($1::uuid, 'USD')", [people.cap?.tenantId])
    await choose('cap')
    await topUp('cap', 10)
    await minuteJob()
    expect(await threshold('cap')).toBe(2_000_000)
  })

  it('does not derive a threshold from sandbox test money', async () => {
    await topUp('box', 10, 'sandbox')
    await minuteJob()
    expect(await threshold('box')).toBe(0)
  })
})
