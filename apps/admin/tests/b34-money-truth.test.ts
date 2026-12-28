// Money pages tell the truth: what merchants read about prices, free building, charges and balances, against the real
// handlers, migrations and `admin` database entry. Only the model provider is stubbed.
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => who.session,
  requireSession: async () => who.session,
}))
vi.mock('next-intl/server', () => ({
  getLocale: async () => 'en',
  getTranslations: async () => (key: string) => key,
}))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
  redirect: () => {},
}))

import { GET as usageLedger } from '@/app/api/merchant/wallet/usage/route'
import { aiProposeAction } from '@/app/editor/actions'
import { demoHomePage, requiredBlockIdsOf } from '@/app/editor/demo-page'
import { readBillingLedger } from '@/app/wallet/billing/billing-ledger-read'
import { buildSampleStatementPlainText, normalizeUsageLineItem, statementBalances } from '@/app/wallet/billing/wallet-billing-model'
import WalletLayout from '@/app/wallet/layout'
import { OpsWalletWorkbench, usageCsv } from '@/components/desktop/ops-wallet-workbench'
import { toPuckData } from '@/editor/puck-data'
import { loadWalletOverview } from '@/server/wallet-overview'

describe('what the money pages say', () => {
  let tdb: TestDb
  const people: Record<string, { tenantId: string; userId: string }> = {}
  let staffId = ''
  let answer: object = { ops: [{ op: 'replace', path: '/root/props/title', value: 'LED' }], summary: 's' }
  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(text, values)).rows
    })
  const id = async (text: string, values: unknown[] = []) => (await sql<{ id: string }>(`${text} RETURNING id::text AS id`, values))[0]?.id ?? ''
  const as = (name: string) => {
    who.session = people[name] ?? null
    return who.session as { tenantId: string; userId: string }
  }
  const grant = async (name: string, micros: number, key: string) => {
    const tenantId = people[name]?.tenantId
    await sql("INSERT INTO wallet (tenant_id, currency) VALUES ($1::uuid, 'MYR') ON CONFLICT DO NOTHING", [tenantId])
    await sql(
      "INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key) VALUES ($1::uuid, 'MYR', $2::bigint, 'credit', $3::uuid, $4)",
      [tenantId, micros, staffId, key],
    )
  }
  const ask = async () => aiProposeAction(toPuckData(demoHomePage('en')), 'Change the headline to LED', 'en')
  const page = async (path: string) => {
    const mod = (await import(/* @vite-ignore */ path)) as { default: (props?: object) => Promise<ReactNode> }
    return renderToStaticMarkup((await mod.default({ searchParams: Promise.resolve({}) })) as never)
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubGlobal('fetch', async () =>
      Response.json({
        choices: [{ message: { content: JSON.stringify(answer) } }],
        usage: { prompt_tokens: 1000, completion_tokens: 500, prompt_tokens_details: { cached_tokens: 400 } },
      }),
    )
    tdb = await createTestDb()
    who.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    staffId = await id("INSERT INTO user_account (email, display_name) VALUES ('staff@x.test', 'staff')")
    await sql("INSERT INTO staff_account (user_id, role) VALUES ($1::uuid, 'PLATFORM_ADMIN')", [staffId])
    for (const [name, slug, role] of [
      ['boss', 'acme', 'OWNER'],
      ['writer', 'acme', 'EDITOR'],
      ['poor', 'poor', 'OWNER'],
    ] as const) {
      await sql(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') ON CONFLICT (slug) DO NOTHING`,
        [slug],
      )
      const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $2)', [`${name}@x.test`, `Member ${name}`])
      const tenantId = (await sql<{ id: string }>('SELECT id::text AS id FROM tenant WHERE slug = $1', [slug]))[0]?.id ?? ''
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, $3, 'ACTIVE')", [tenantId, userId, role])
      people[name] = { tenantId, userId }
    }
    await sql("INSERT INTO fx_rate (quote_currency, rate, effective_date, source) VALUES ('MYR', 4, current_date, 'test')")
    // Only the registered model has a price: no "default text model" row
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
         1000000, 2000000, 200000, 1300000, 2600000, 260000)`,
      [list, endpoint],
    )
    await sql("UPDATE price_list SET status = 'PUBLISHED', published_by = $2::uuid, effective_from = now() WHERE id = $1::uuid", [list, staffId])
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  const PAGES = ['@/app/wallet/page', '@/app/wallet/topup/page', '@/app/wallet/transfer/page', '@/app/onboarding/first-fund/page']

  it('says AI is not switched on, on every page that takes money, while no model is configured', async () => {
    as('boss')
    for (const path of PAGES) expect(await page(path), path).toContain('data-ai-off')
  })

  it('says building is free and asks for no deposit to build', async () => {
    as('boss')
    const html = await page('@/app/onboarding/first-fund/page')
    expect(html).toContain('Building your site is free')
    expect(html).not.toMatch(/full-site (AI )?generation/i)
  })

  it('lists only metered tasks that exist, with the price that would be charged', async () => {
    vi.stubEnv('AI_GATEWAY_API_KEY', 'x'.repeat(8))
    vi.stubEnv('AI_GATEWAY_BASE_URL', 'https://models.neutral-host.test/v1')
    vi.stubEnv('AI_GATEWAY_MODEL', 'neutral-text')
    vi.stubEnv('AI_GATEWAY_DATA_REGION', 'SG')
    const overview = await loadWalletOverview(as('boss'))
    const html = renderToStaticMarkup(createElement(OpsWalletWorkbench, { locale: 'en', overview }))
    expect([...html.matchAll(/data-task-price="([^"]+)"/g)].map((m) => m[1])).toEqual(['site.patch', 'reply.draft', 'product.copy', 'product.translate'])
    expect(html).toContain('USD 1.30')
    as('boss')
    const transfer = await page('@/app/onboarding/first-fund/page')
    expect(transfer).not.toContain('data-ai-off')
    expect(transfer).toContain('USD 1.30')
  })

  it('names the cause, the amount needed and the amount available when credits run short', async () => {
    as('poor')
    await grant('poor', 1_000, 'p-1')
    const res = await ask()
    expect(res.ok && res.shortfall).toMatchObject({ cause: 'credits', availableMicros: 1_000, currency: 'MYR' })
    expect(res.ok && Number(res.shortfall?.neededMicros)).toBeGreaterThan(1_000)
  })

  it('tells the merchant what a proposal blocked by review cost, and marks the charge', async () => {
    await grant('boss', 10_000_000, 'b-1')
    as('boss')
    const home = demoHomePage('en')
    const required = requiredBlockIdsOf(home)[0]
    const index = home.content.findIndex((b) => b.props.id === required)
    answer = { ops: [{ op: 'remove', path: `/content/${index}` }], summary: 's' }
    const res = await ask()
    expect(res.ok).toBe(false)
    expect(!res.ok && res.issues.join(' ')).toMatch(/MYR 0\.0\d+ was charged/)
    expect(await sql('SELECT is_blocked FROM usage_charge WHERE tenant_id = $1::uuid', [people.boss?.tenantId])).toEqual([{ is_blocked: true }])
  })

  it('shows cached tokens, the exchange rate, the member and the blocked mark in the usage ledger', async () => {
    as('boss')
    const body = (await (await usageLedger(new Request('https://admin.test/api/merchant/wallet/usage'))).json()) as { items: Record<string, unknown>[] }
    expect(body.items[0]).toMatchObject({
      inputTokens: 600,
      cachedTokens: 400,
      outputTokens: 500,
      fxRate: '4',
      memberName: 'Member boss',
      blocked: true,
      failed: false,
    })
    expect(body.items[0]?.unitPriceLabel).toContain('USD 0.26 / 1M cached')
  })

  it('exports the same columns as the ledger, newest first', async () => {
    const overview = await loadWalletOverview(as('boss'))
    const [header, ...rows] = usageCsv('en', 'MYR', overview?.monthUsage ?? []).split('\n')
    expect(header).toContain('cached_tokens,output_tokens,unit_price,exchange_rate,member,status,outcome')
    expect(rows[0]).toMatch(/,USG-[0-9A-F]{8},.*,600,400,500,.*,4,Member boss,SETTLED,BLOCKED,/)
  })

  it('uses one reference number for a charge and ties the statement to the balance', async () => {
    const session = as('boss')
    const body = (await (await usageLedger(new Request('https://admin.test/api/merchant/wallet/usage'))).json()) as { items: { id: string }[] }
    const ledger = await readBillingLedger(session)
    const items = ledger.usageItems.map(normalizeUsageLineItem)
    expect(items.map((i) => i.shortId)).toEqual(body.items.map((i) => i.id))
    // fresh input, cached input and output: the 1,500 tokens the usage ledger shows for this charge
    expect(ledger.usageItems[0]?.tokensCount).toBe(1500)
    const month = new Date().toISOString().slice(0, 7)
    const balances = statementBalances(ledger.movements, month)
    expect(balances.openingCents).toBe(0)
    expect(balances.closingCents).toBeCloseTo(balances.openingCents + balances.topupCents + balances.otherCents, 6)
    expect(balances.closingCents).toBeCloseTo(ledger.balanceCents ?? 0, 6)
    const text = buildSampleStatementPlainText({
      locale: 'en',
      period: month,
      summary: null,
      ledgerConnected: true,
      currency: 'MYR',
      taxProfile: null,
      usageItems: items,
      adjustments: [],
      balances,
    })
    expect(text).toContain('Opening Balance')
    expect(text).toContain('Closing Balance')
  })

  it('lets a member who can use AI but not the wallet read the published price', async () => {
    as('writer')
    const html = renderToStaticMarkup((await WalletLayout({ children: null })) as never)
    expect(html).toContain('data-wallet-no-access')
    expect(html).toContain('USD 1.30')
  })

  it('puts the balance on the low-balance notice', async () => {
    // the next charge takes the balance across the merchant's warning line
    await sql(
      'UPDATE wallet w SET low_balance_threshold_micros = g.balance_micros - 1 FROM balance_gate g WHERE g.tenant_id = w.tenant_id AND w.tenant_id = $1::uuid',
      [people.boss?.tenantId],
    )
    as('boss')
    answer = { ops: [{ op: 'replace', path: '/root/props/title', value: 'LED' }], summary: 's' }
    await ask()
    const left = (await sql<{ b: string }>('SELECT balance_micros::text AS b FROM balance_gate WHERE tenant_id = $1::uuid', [people.boss?.tenantId]))[0]?.b
    as('boss')
    const { GET } = await import('@/app/api/notifications/route')
    const body = (await (await GET()).json()) as { items: { lowBalance?: object }[] }
    expect(body.items.find((i) => i.lowBalance)?.lowBalance).toEqual({ currency: 'MYR', availableMicros: left })
  })
})
