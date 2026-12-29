// Batch 39, the wallet: the currency is permanent, so only one that can be paid and used is preselected; the editor says
// why no model is called; one minimum top-up everywhere; prices are shown with every digit. Real migrations and routes.
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { createElement as h, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {} }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))

import { GET as optionsGet } from '@/app/api/wallet/currency-options/route'
import { POST as slipPost } from '@/app/api/wallet/transfer-slips/route'
import { POST as transferPost } from '@/app/api/wallet/transfers/route'
import { AiPanel } from '@/app/editor/ai-panel'
import { demoHomePage } from '@/app/editor/demo-page'
import { minimumTopupText } from '@/lib/min-topup'
import * as proposer from '@/server/ai-proposer'
import { preselectedCurrency, readWalletCurrencyOptions } from '@/server/wallet-currency'

const panel = (status: object) =>
  renderToStaticMarkup(
    h(
      NextIntlClientProvider,
      { locale: 'en', timeZone: 'UTC', messages: MESSAGES.en } as never,
      h(AiPanel, { data: { content: [], root: {} }, locale: 'en', onReplace() {}, status } as never) as ReactElement,
    ),
  )

describe('batch 39 wallet', () => {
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
  const options = (name: string) => db.asTenant({ ...as(name), actor: 'MEMBER', readOnly: true }, (tx) => readWalletCurrencyOptions(tx))
  const post = (handler: (r: Request) => Promise<Response>, path: string, body: unknown) =>
    handler(
      new Request(`https://admin.neutral-host.test${path}`, {
        method: 'POST',
        headers: { origin: 'https://admin.neutral-host.test', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )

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
      await sql("INSERT INTO wallet (tenant_id, currency) VALUES ($1::uuid, 'CNY')", [tenantId])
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
    // the platform's one receiving account is in dollars, and no exchange rate has been published
    await sql(
      "INSERT INTO platform_receiving_account (account_name, bank_name, account_number, swift_bic, currency, updated_by) VALUES ('P', 'B', '12345678', 'MBBEMYKL', 'USD', $1::uuid)",
      [staffId],
    )
    const [credit] = await sql<{ id: string }>(
      "INSERT INTO topup (tenant_id, currency, method, amount_minor) VALUES ($1::uuid, 'CNY', 'MANUAL', 100000) RETURNING id::text AS id",
      [people.rich?.tenantId],
    )
    await sql("UPDATE topup SET status = 'CREDITED', bank_reference = 'R-1', credited_by = $2::uuid WHERE id = $1::uuid", [credit?.id, staffId])
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('preselects only a currency that can be both paid and used', async () => {
    const found = await options('rich')
    expect(found.find((o) => o.code === 'CNY')).toMatchObject({ code: 'CNY', receivable: false, priced: false })
    expect(found.find((o) => o.code === 'USD')).toMatchObject({ code: 'USD', receivable: true, priced: true })
    expect(preselectedCurrency(found, 'CNY')).toBe('USD')
    expect(
      preselectedCurrency(
        found.map((o) => ({ ...o, receivable: false })),
        'CNY',
      ),
    ).toBeNull()
  })

  it('lists the currencies over the route only while there is no wallet', async () => {
    as('rich')
    const res = await optionsGet(new Request('https://admin.neutral-host.test/api/wallet/currency-options'))
    expect(await res.json()).toEqual({ walletOpened: true })
  })

  it('tells the editor why no model is called: nothing is published for the wallet currency', async () => {
    const status = await proposer.readEditorAiStatus(db, as('rich'), demoHomePage('en'))
    expect(status).toEqual({ mode: 'sandbox', short: 'no_price', price: null, currency: 'CNY' })
    expect(panel(status)).toMatch(/data-ai-short="no_price"[^>]*>[^<]*CNY/)
  })

  it('shows the price per million tokens with the digits the price list has', () => {
    const html = panel({ mode: 'paid', short: null, price: { inputUsdMicrosPerMtok: '195000', outputUsdMicrosPerMtok: '39000000' } })
    expect(html).toContain('USD 0.195')
  })

  it('refuses a transfer below the minimum on the server, in the words the forms use', async () => {
    as('poor')
    const count = async () => (await sql('SELECT 1 FROM topup WHERE tenant_id = $1::uuid', [people.poor?.tenantId])).length
    for (const [handler, path, extra] of [
      [transferPost, '/api/wallet/transfers', { remittanceRef: 'REF-1' }],
      [slipPost, '/api/wallet/transfer-slips', { slipReferenceNo: 'REF-2' }],
    ] as const) {
      const low = await post(handler, path, { currency: 'CNY', amountMinor: 5000, ...extra })
      expect(low.status).toBe(400)
      expect(await low.json()).toMatchObject({ reason: 'below_minimum' })
    }
    expect(await count()).toBe(0)
    expect((await post(transferPost, '/api/wallet/transfers', { currency: 'CNY', amountMinor: 7250, remittanceRef: 'REF-3' })).status).toBe(201)
    expect(minimumTopupText('CNY', 'zh-CN')).toContain('72.50')
  })

  it('still takes a small transfer that is already pending, and opens nothing new below the minimum', async () => {
    const { tenantId, userId } = as('rich')
    for (const note of ['OLD-1', 'OLD-2'])
      await sql(
        `INSERT INTO topup (tenant_id, currency, method, status, amount_minor, note, created_by)
         VALUES ($1::uuid, 'CNY', 'MANUAL', 'PENDING', 5000, $2, $3::uuid)`,
        [tenantId, note, userId],
      )
    const count = async () => (await sql('SELECT 1 FROM topup WHERE tenant_id = $1::uuid', [tenantId])).length

    const before = await count()

    const transfer = await post(transferPost, '/api/wallet/transfers', { currency: 'CNY', amountMinor: 5000, remittanceRef: 'OLD-1' })
    expect(transfer.status).toBe(200)
    expect(await transfer.json()).toMatchObject({ deduplicated: true })
    const slip = await post(slipPost, '/api/wallet/transfer-slips', { currency: 'CNY', amountMinor: 5000, slipReferenceNo: 'OLD-2' })
    expect(slip.status).toBe(200)
    expect(await slip.json()).toMatchObject({ status: 'duplicate' })
    expect(await count()).toBe(before)
  })

  it('opens no first wallet by bank transfer in a currency the platform cannot be paid in, when it can be in another', async () => {
    const tenantId = (
      await sql<{ id: string }>(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ('unopened', 'unopened', 'unopened', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id::text AS id`,
      )
    )[0]?.id as string
    const userId = (await sql<{ id: string }>("INSERT INTO user_account (email, display_name) VALUES ('u@x.test', 'u') RETURNING id::text AS id"))[0]
      ?.id as string
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tenantId, userId])
    people.unopened = { tenantId, userId }
    as('unopened')
    const wallets = () => sql('SELECT currency FROM wallet WHERE tenant_id = $1::uuid', [tenantId])

    // the one receiving account is in dollars
    for (const [handler, path, extra] of [
      [transferPost, '/api/wallet/transfers', { remittanceRef: 'NEW-1' }],
      [slipPost, '/api/wallet/transfer-slips', { slipReferenceNo: 'NEW-1' }],
    ] as const) {
      const refused = await post(handler, path, { currency: 'CNY', amountMinor: 100000, ...extra })
      expect(refused.status).toBe(400)
      expect(await refused.json()).toMatchObject({ reason: 'no_receiving_account', payableCurrencies: ['USD'] })
    }
    expect(await wallets()).toEqual([])
    expect((await post(transferPost, '/api/wallet/transfers', { currency: 'USD', amountMinor: 100000, remittanceRef: 'NEW-2' })).status).toBe(201)
    expect(await wallets()).toEqual([{ currency: 'USD' }])
  })
})
