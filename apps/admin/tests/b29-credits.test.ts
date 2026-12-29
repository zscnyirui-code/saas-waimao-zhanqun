// Batch 29 credits: the cost of a call, what the editor knows before it, the low-credit notice, the ledger filter and the
// amounts on every page. Real migrations and server code; only the model provider and the session are stubbed.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { aiProposeAction } from '@/app/editor/actions'
import { demoHomePage } from '@/app/editor/demo-page'
import { readBillingLedger } from '@/app/wallet/billing/billing-ledger-read'
import { formatBillingCents } from '@/app/wallet/billing/wallet-billing-model'
import { walletTaskName } from '@/app/wallet/task-name'
import { toPuckData } from '@/editor/puck-data'
import * as proposer from '@/server/ai-proposer'
import { loadWalletOverview } from '@/server/wallet-overview'

describe('batch 29 credits', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let staffId = ''
  const people: Record<string, { tenantId: string; userId: string }> = {}
  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(text, values)).rows
    })
  const as = (name: string) => {
    const session = people[name]
    if (!session) throw new Error(name)
    who.session = session
    return session
  }
  const topUp = async (name: string, minor: number, reference: string) => {
    const [row] = await sql<{ id: string }>(
      "INSERT INTO topup (tenant_id, currency, method, amount_minor) VALUES ($1::uuid, 'USD', 'MANUAL', $2) RETURNING id::text AS id",
      [people[name]?.tenantId, minor],
    )
    await sql("UPDATE topup SET status = 'CREDITED', bank_reference = $2, credited_by = $3::uuid WHERE id = $1::uuid", [row?.id, reference, staffId])
  }
  const ask = async (name: string) => {
    as(name)
    const res = await aiProposeAction(toPuckData(demoHomePage('en')), 'Change the headline to LED', 'en')
    if (!res.ok) throw new Error(res.issues.join(';'))
    return res
  }
  const status = (name: string, env?: Record<string, string>) => proposer.readEditorAiStatus(db, as(name), demoHomePage('en'), env)
  const notices = async (name: string) =>
    (await sql("SELECT 1 FROM notification WHERE tenant_id = $1::uuid AND event_type = 'wallet.low_balance'", [people[name]?.tenantId])).length

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('AI_GATEWAY_API_KEY', 'x'.repeat(8))
    vi.stubEnv('AI_GATEWAY_BASE_URL', 'https://models.neutral-host.test/v1')
    vi.stubEnv('AI_GATEWAY_MODEL', 'neutral-text')
    vi.stubEnv('AI_GATEWAY_DATA_REGION', 'SG')
    vi.stubGlobal('fetch', async () =>
      Response.json({
        choices: [{ message: { content: JSON.stringify({ ops: [{ op: 'replace', path: '/root/props/title', value: 'LED' }], summary: 's' }) } }],
        usage: { prompt_tokens: 1000, completion_tokens: 500 },
      }),
    )
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    who.getDb.mockResolvedValue(db)
    const id = async (text: string, values: unknown[] = []) => (await sql<{ id: string }>(`${text} RETURNING id::text AS id`, values))[0]?.id ?? ''
    staffId = await id("INSERT INTO user_account (email, display_name) VALUES ('staff@x.test', 'staff')")
    await sql("INSERT INTO staff_account (user_id, role) VALUES ($1::uuid, 'PLATFORM_ADMIN')", [staffId])
    for (const [name, slug] of [
      ['rich', 'rich'],
      ['poor', 'poor'],
    ] as const) {
      const tenantId = await id(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1::text, $1::text, $1::text, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [slug],
      )
      const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1::text, $1::text)', [`${name}@x.test`])
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tenantId, userId])
      await sql("INSERT INTO wallet (tenant_id, currency) VALUES ($1::uuid, 'USD')", [tenantId])
      people[name] = { tenantId, userId }
    }
    const list = await id("INSERT INTO price_list (version, status, markup_bps, effective_from, change_note) VALUES (1, 'DRAFT', 3000, now(), 't')")
    const endpoint = await id(
      `INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, allows_personal_data, enabled)
       VALUES ('neutral-text', 'neutral', 'neutral-text', 'https://models.neutral-host.test/v1', 'VENDOR', 'SG', false, true)`,
    )
    await sql(
      `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, model_endpoint_id, provider, model, data_region,
         input_cost_per_mtok_micros, output_cost_per_mtok_micros, cached_cost_per_mtok_micros,
         input_price_per_mtok_micros, output_price_per_mtok_micros, cached_price_per_mtok_micros)
       VALUES ($1::uuid, 3000, 'MODEL', 'neutral-text', 'TOKEN', $2::uuid, 'neutral', 'neutral-text', 'SG',
         30000000, 120000000, 3000000, 39000000, 156000000, 3900000)`,
      [list, endpoint],
    )
    await sql("UPDATE price_list SET status = 'PUBLISHED', published_by = $2::uuid, effective_from = now() WHERE id = $1::uuid", [list, staffId])
    await topUp('rich', 1000, 'R-1')
    await topUp('poor', 1, 'P-1')
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('says before the first request whether a priced model will be used', async () => {
    const price = { inputUsdMicrosPerMtok: '39000000', outputUsdMicrosPerMtok: '156000000' }
    expect(await status('rich')).toEqual({ mode: 'paid', short: null, price, upTo: { amountMicros: expect.any(String), currency: 'USD' } })
    expect(await status('poor')).toEqual({ mode: 'paid', short: 'credits', price, needed: { amountMicros: expect.any(String), currency: 'USD' } })
    expect(await status('rich', {})).toEqual({ mode: 'sandbox', short: null, price: null })
  })

  it('records the price-list cost of a call, the same figure everywhere', async () => {
    expect((await ask('rich')).mode).toBe('gateway')
    // 1000 input at USD 30 and 500 output at USD 120 per 1M tokens
    const [call] = await sql<{ cost: string }>('SELECT cost_micros::text AS cost FROM model_call WHERE tenant_id = $1::uuid', [people.rich?.tenantId])
    const [charge] = await sql<{ cost: string }>('SELECT cost_micros::text AS cost FROM usage_charge WHERE tenant_id = $1::uuid', [people.rich?.tenantId])
    expect([call?.cost, charge?.cost]).toEqual(['90000', '90000'])
  })

  it('tells the wallet managers once when a task is refused for lack of credits, again after a top-up', async () => {
    expect(await ask('poor')).toMatchObject({ mode: 'sandbox', fallbackReason: 'insufficient_balance' })
    await ask('poor')
    expect(await notices('poor')).toBe(1)
    await topUp('poor', 1, 'P-2')
    await ask('poor')
    expect(await notices('poor')).toBe(2)
    expect(await notices('rich')).toBe(0)
  })

  it('keeps an old top-up findable behind newer charges, and says when a list is cut', async () => {
    const tenantId = people.rich?.tenantId
    await sql(
      `INSERT INTO usage_charge (tenant_id, currency, idempotency_key, charge_kind, task_key, price_list_id, price_item_id,
         input_tokens, output_tokens, cached_tokens, cost_micros, markup_bps, price_micros, amount_micros)
       SELECT u.tenant_id, u.currency, 'b29-many-' || lpad(n::text, 8, '0'), u.charge_kind, u.task_key, u.price_list_id, u.price_item_id,
              1, 1, 0, 150, u.markup_bps, 195, 195
         FROM usage_charge u, generate_series(1, 55) n WHERE u.tenant_id = $1::uuid AND u.idempotency_key NOT LIKE 'b29-many-%'`,
      [tenantId],
    )
    const overview = await loadWalletOverview(as('rich') as never)
    expect(overview?.entries.filter((e) => e.kind === 'TOPUP')).toEqual([])
    expect(overview?.topupEntries?.map((e) => e.amountMicros)).toEqual(['10000000'])
    expect(overview?.chargeEntries).toHaveLength(50)
    expect(overview?.ledgerCut).toEqual({ all: true, topup: false, charge: true })
    expect((await loadWalletOverview(as('poor') as never))?.chargeEntries).toEqual([])
  })

  it('adds billing rows exactly and names the tasks', async () => {
    const ledger = await readBillingLedger(as('rich') as never)
    const used = ledger.usageItems.reduce((sum, item) => sum + (item.exactCents ?? item.amountCents), 0)
    const spent = 10_000_000 - Number((await loadWalletOverview(as('rich') as never))?.availableMicros)
    // 117000 for the call and 55 rows of 195
    expect(spent).toBe(127_725)
    expect(formatBillingCents(used, 'en', 'USD')).toBe('USD 0.127725')
    expect(walletTaskName('site.patch', 'en')).toBe('Editor AI edit')
    expect(walletTaskName('site.patch', 'zh-CN')).toBe('编辑器 AI 修改')
    expect(walletTaskName('something.new', 'en')).toBe('something.new')
  })

  it('never goes above the figure shown when the draft has grown since: it says the new one and waits for a second click', async () => {
    const page = toPuckData(demoHomePage('en'))
    const click = (data: unknown, stated: string, confirmed?: string) => {
      as('rich')
      return aiProposeAction(data, 'Change the headline to LED', 'en', undefined, confirmed, stated)
    }
    const shown = (await status('rich')).upTo?.amountMicros as string
    const count = async () =>
      (await sql('SELECT 1 FROM usage_charge WHERE tenant_id = $1::uuid UNION ALL SELECT 1 FROM hold WHERE tenant_id = $1::uuid', [people.rich?.tenantId]))
        .length
    const before = await count()

    const grown = structuredClone(page)
    const [first] = grown.content
    for (let i = 0; i < 40; i++) grown.content.push({ ...first, props: { ...structuredClone(first?.props), id: `grown-${i}` } } as never)
    const refused = await click(grown, shown)
    expect(refused).toMatchObject({ ok: false, confirm: { currency: 'USD' } })
    const higher = (refused as { confirm: { amountMicros: string } }).confirm.amountMicros
    expect(BigInt(higher)).toBeGreaterThan(BigInt(shown))
    expect((refused as { issues: string[] }).issues.join(' ')).toMatch(/grown.*No model was called and nothing was charged/)
    expect(await count()).toBe(before)

    expect(await click(grown, shown, higher)).toMatchObject({ ok: true, mode: 'gateway' })
    // an unchanged draft needs one click
    expect(await click(page, shown)).toMatchObject({ ok: true, mode: 'gateway' })
  })
})
