// Review findings on the money pages: the price of the model each task really uses, spendable credit, statements that
// tie to the balance, capped charges and the old charge reference. Real handlers and migrations; the provider is stubbed.
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
const registry = vi.hoisted(() => ({
  tasks: [{ key: 'site.patch', route: 'assistant', dataLevel: 'INTERNAL', href: '/editor', en: 'Editor AI edit', zh: '编辑器 AI 修改' }],
}))
vi.mock('@/server/metered-tasks', () => ({ METERED_TASKS: registry.tasks, EDITOR_AI_TASK: registry.tasks[0] }))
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
import { POST as dispute } from '@/app/api/wallet/disputes/route'
import { aiProposeAction } from '@/app/editor/actions'
import { demoHomePage } from '@/app/editor/demo-page'
import { readBillingLedger } from '@/app/wallet/billing/billing-ledger-read'
import {
  balanceRows,
  buildSampleStatementPlainText,
  computeMonthlySummary,
  normalizeAdjustmentEntry,
  normalizeUsageLineItem,
  statementBalances,
} from '@/app/wallet/billing/wallet-billing-model'
import { OpsWalletWorkbench, usageCsv } from '@/components/desktop/ops-wallet-workbench'
import { toPuckData } from '@/editor/puck-data'
import { noticeLowCredits } from '@/server/ai-credits'
import { readPublishedTextPrice } from '@/server/onboarding-text-price'
import { loadWalletOverview } from '@/server/wallet-overview'

describe('review findings on the money pages', () => {
  let tdb: TestDb
  const people: Record<string, { tenantId: string; userId: string }> = {}
  let staffId = ''
  let cheapId = ''
  let completionTokens = 500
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
  const tenant = (name: string) => people[name]?.tenantId ?? ''
  const grant = async (name: string, micros: number, key: string) => {
    await sql("INSERT INTO wallet (tenant_id, currency) VALUES ($1::uuid, 'MYR') ON CONFLICT DO NOTHING", [tenant(name)])
    await sql(
      "INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key) VALUES ($1::uuid, 'MYR', $2::bigint, 'goodwill', $3::uuid, $4)",
      [tenant(name), micros, staffId, key],
    )
  }
  const sandboxTopup = async (name: string, minor: number, key: string) => {
    const topup = await id(
      `INSERT INTO topup (tenant_id, currency, method, amount_minor, provider, provider_payment_id, created_by)
       VALUES ($1::uuid, 'MYR', 'ONLINE', $2::bigint, 'sandbox', $3, $4::uuid)`,
      [tenant(name), minor, key, people[name]?.userId],
    )
    await sql("UPDATE topup SET status = 'CREDITED' WHERE id = $1::uuid", [topup])
  }
  const ask = async () => aiProposeAction(toPuckData(demoHomePage('en')), 'Change the headline to LED', 'en')
  const balance = async (name: string) =>
    Number((await sql<{ b: string }>('SELECT balance_micros::text AS b FROM balance_gate WHERE tenant_id = $1::uuid', [tenant(name)]))[0]?.b)
  const workbench = async (name: string) =>
    renderToStaticMarkup(createElement(OpsWalletWorkbench, { locale: 'en', overview: await loadWalletOverview(as(name)) }))
  const walletPage = async (name: string) => {
    as(name)
    const mod = await import('@/app/wallet/page')
    return renderToStaticMarkup((await (mod.default as (p: object) => Promise<ReactNode>)({ searchParams: Promise.resolve({}) })) as never)
  }
  // the note above the wallet, and the task price rows (the full published price list below them names every model)
  const noteOf = (html: string) => html.match(/data-ai-terms[\s\S]*?<\/div>/)?.[0] ?? ''
  const taskRows = (html: string) =>
    html
      .split('data-task-price="')
      .slice(1)
      .map((row) => row.split('</li>')[0] ?? '')
  const month = new Date().toISOString().slice(0, 7)

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('AI_GATEWAY_API_KEY', 'x'.repeat(8))
    vi.stubEnv('AI_GATEWAY_BASE_URL', 'https://models.neutral-host.test/v1')
    vi.stubEnv('AI_GATEWAY_MODEL', 'neutral-text,neutral-cheap')
    vi.stubEnv('AI_GATEWAY_DATA_REGION', 'SG')
    vi.stubGlobal('fetch', async () =>
      Response.json({
        choices: [{ message: { content: JSON.stringify({ ops: [{ op: 'replace', path: '/root/props/title', value: 'LED' }], summary: 's' }) } }],
        usage: { prompt_tokens: 1000, completion_tokens: completionTokens },
      }),
    )
    tdb = await createTestDb()
    who.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    staffId = await id("INSERT INTO user_account (email, display_name) VALUES ('staff@x.test', 'staff')")
    await sql("INSERT INTO staff_account (user_id, role) VALUES ($1::uuid, 'PLATFORM_ADMIN')", [staffId])
    for (const name of ['boss', 'held', 'books', 'edge', 'cap']) {
      await sql(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [`t-${name}`],
      )
      const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $2)', [`${name}@x.test`, `Member ${name}`])
      const tenantId = (await sql<{ id: string }>('SELECT id::text AS id FROM tenant WHERE slug = $1', [`t-${name}`]))[0]?.id ?? ''
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tenantId, userId])
      people[name] = { tenantId, userId }
    }
    await sql("INSERT INTO fx_rate (quote_currency, rate, effective_date, source) VALUES ('MYR', 4, current_date, 'test')")
    const list = await id("INSERT INTO price_list (version, status, markup_bps, effective_from, change_note) VALUES (1, 'DRAFT', 3000, now(), 't')")
    // the cheaper model sorts first by code; the platform's default is the other one
    for (const [key, cost] of [
      ['neutral-cheap', 100_000],
      ['neutral-text', 1_000_000],
    ] as const) {
      const endpoint = await id(
        `INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, allows_personal_data, enabled)
         VALUES ($1, 'neutral', $1, 'https://models.neutral-host.test/v1', 'VENDOR', 'SG', false, true)`,
        [key],
      )
      if (key === 'neutral-cheap') cheapId = endpoint
      await sql(
        `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, model_endpoint_id, provider, model, data_region,
           input_cost_per_mtok_micros, output_cost_per_mtok_micros, input_price_per_mtok_micros, output_price_per_mtok_micros)
         VALUES ($1::uuid, 3000, 'MODEL', $2, 'TOKEN', $3::uuid, 'neutral', $2, 'SG', $4::bigint, $4::bigint * 2,
           $4::bigint * 13 / 10, $4::bigint * 26 / 10)`,
        [list, key, endpoint, cost],
      )
    }
    await sql("UPDATE price_list SET status = 'PUBLISHED', published_by = $2::uuid, effective_from = now() WHERE id = $1::uuid", [list, staffId])
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('shows the price of the model the task uses, not of the first model by code', async () => {
    const session = as('boss')
    for (const html of [noteOf(await walletPage('boss')), taskRows(await workbench('boss'))[0]]) {
      expect(html).toContain('USD 1.30')
      expect(html).not.toContain('USD 0.13')
    }
    const published = await readPublishedTextPrice(createEntryDb(tdb.appDriver, 'admin'), session)
    expect(published?.inputUsdMicrosPerMtok).toBe(1_300_000)
  })

  it('shows one price per task, and all of them where a general price is shown', async () => {
    registry.tasks.push({ key: 'product.copy', route: 'site', dataLevel: 'INTERNAL', href: '/products', en: 'Product text', zh: '产品文案' })
    await sql("INSERT INTO model_choice (tenant_id, task_category, primary_endpoint_id) VALUES ($1::uuid, 'SITE_WRITING', $2::uuid)", [tenant('boss'), cheapId])
    try {
      const [editor, product] = taskRows(await workbench('boss'))
      expect(editor).toContain('USD 1.30')
      expect(editor).not.toContain('USD 0.13')
      expect(product).toMatch(/^product\.copy"[\s\S]*USD 0\.13/)
      const note = await walletPage('boss')
      expect(note).toMatch(/Editor AI edit: USD 1\.30/)
      expect(note).toMatch(/Product text: USD 0\.13/)
    } finally {
      registry.tasks.pop()
    }
  })

  it('counts neither sandbox credit nor held credit as money left on the low-balance notice', async () => {
    await grant('held', 10_000_000, 'h-1')
    await sandboxTopup('held', 500, 'sbx-held')
    await sql("INSERT INTO hold (tenant_id, currency, amount_micros, task_key, idempotency_key) VALUES ($1::uuid, 'MYR', 3000000, 'site.patch', 'h-hold')", [
      tenant('held'),
    ])
    const session = as('held')
    await createEntryDb(tdb.appDriver, 'admin').asTenant({ ...session, actor: 'MEMBER' }, (tx) => noticeLowCredits(tx, session.tenantId))
    const sent = () =>
      sql<{ available: string; key: string }>(
        "SELECT payload->>'available_micros' AS available, dedupe_key AS key FROM notification WHERE tenant_id = $1::uuid AND template_key = 'wallet.low_balance' ORDER BY created_at",
        [tenant('held')],
      )
    expect((await sent()).map((n) => n.available)).toEqual(['7000000'])
    // and the notice the ledger trigger raises when a charge crosses the warning line
    await sql(
      'UPDATE wallet w SET low_balance_threshold_micros = g.balance_micros - 1 FROM balance_gate g WHERE g.tenant_id = w.tenant_id AND w.tenant_id = $1::uuid',
      [tenant('held')],
    )
    await ask()
    const crossed = (await sent()).find((n) => n.key.startsWith('wallet.low:'))
    expect(Number(crossed?.available)).toBe((await balance('held')) - 3_000_000 - 5_000_000)
  })

  it('lists refunds and reversals as their own lines and ties the statement to them', async () => {
    await grant('books', 10_000_000, 'k-1')
    await sandboxTopup('books', 200, 'sbx-books')
    as('books')
    await ask()
    const charge = (
      await sql<{ id: string; amount: string }>(
        "SELECT id::text AS id, amount_micros::text AS amount FROM wallet_ledger WHERE tenant_id = $1::uuid AND kind = 'USAGE'",
        [tenant('books')],
      )
    )[0]
    await sql(
      `INSERT INTO wallet_ledger (tenant_id, currency, kind, amount_micros, reverses_entry_id, reason, staff_id, idempotency_key)
       VALUES ($1::uuid, 'MYR', 'ADJUSTMENT', -($2::bigint), $3::uuid, 'Charge reversed', $4::uuid, 'rev-1')`,
      [tenant('books'), charge?.amount, charge?.id, staffId],
    )
    const session = as('books')
    const ledger = await readBillingLedger(session)
    const items = ledger.usageItems.map(normalizeUsageLineItem)
    const adjustments = ledger.adjustments.map(normalizeAdjustmentEntry)
    expect(items).toHaveLength(1)
    expect(adjustments.map((a) => a.reason)).toContain('Charge reversed')
    const balances = statementBalances(ledger.movements, month)
    const lines = ledger.usageItems.reduce((sum, i) => sum + (i.exactCents ?? i.amountCents), 0) + ledger.adjustments.reduce((sum, a) => sum + a.deltaCents, 0)
    expect(lines).toBeCloseTo(-balances.otherCents, 6)
    // one net figure, signed: credits larger than charges do not become zero
    const summary = computeMonthlySummary(month, [], items, adjustments)
    expect(summary.netSettlementCents).toBeCloseTo(lines, 6)
    expect(summary.netSettlementCents).toBeLessThan(0)
    const text = buildSampleStatementPlainText({
      locale: 'en',
      period: month,
      summary,
      ledgerConnected: true,
      currency: 'MYR',
      taxProfile: null,
      usageItems: items,
      adjustments,
      balances,
    })
    expect(text).toContain('of which sandbox test credit, no real money: MYR 2.00')
    expect(balanceRows(balances, 'zh-CN').map(([label]) => label)).toContain('其中沙箱测试额度（非真实资金）')
    const overview = await loadWalletOverview(as('books'))
    expect(usageCsv('en', 'MYR', overview?.monthUsage ?? [], overview?.monthSandboxTopupMicros)).toMatch(
      /^,,"of which sandbox test credit, no real money",{10}2\.000000,,MYR,SANDBOX$/m,
    )
  })

  it('lists a refund as a line of the month it was made', async () => {
    const topup = await id(
      "INSERT INTO topup (tenant_id, currency, method, amount_minor, slip_storage_key, created_by) VALUES ($1::uuid, 'MYR', 'MANUAL', 900, 'f.pdf', $2::uuid)",
      [tenant('books'), people.books?.userId],
    )
    await sql("UPDATE topup SET status = 'CREDITED', bank_reference = 'F1', credited_by = $2::uuid WHERE id = $1::uuid", [topup, staffId])
    await sql(
      `INSERT INTO wallet_ledger (tenant_id, currency, kind, amount_micros, reverses_entry_id, reason, staff_id, idempotency_key)
       SELECT tenant_id, currency, 'ADJUSTMENT', -amount_micros, id, 'Top-up entered twice', $2::uuid, 'rev-2' FROM wallet_ledger WHERE topup_id = $1::uuid`,
      [topup, staffId],
    )
    const ledger = await readBillingLedger(as('books'))
    expect(ledger.adjustments.find((a) => a.reason === 'Top-up entered twice')?.deltaCents).toBeCloseTo(900, 6)
    const balances = statementBalances(ledger.movements, month)
    const lines = ledger.usageItems.reduce((sum, i) => sum + (i.exactCents ?? i.amountCents), 0) + ledger.adjustments.reduce((sum, a) => sum + a.deltaCents, 0)
    expect(lines).toBeCloseTo(-balances.otherCents, 6)
    expect(balances.closingCents).toBeCloseTo(balances.openingCents + balances.topupCents + balances.otherCents, 6)
  })

  it('carries balances month to month when entries were numbered out of time order', async () => {
    await grant('edge', 1_000_000, 'e-1')
    await grant('edge', 2_000_000, 'e-2')
    // the later entry's transaction started before the month turned
    await tdb.admin.exec('ALTER TABLE wallet_ledger DISABLE TRIGGER USER')
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL SESSION AUTHORIZATION postgres')
      await tx.query(
        "UPDATE wallet_ledger SET created_at = date_trunc('month', now()) - interval '1 day' WHERE tenant_id = $1::uuid AND amount_micros = 2000000",
        [tenant('edge')],
      )
    })
    await tdb.admin.exec('ALTER TABLE wallet_ledger ENABLE TRIGGER USER')
    const { movements } = await readBillingLedger(as('edge'))
    expect(movements.map((m) => [m.openingCents, m.otherCents, m.closingCents])).toEqual([
      [0, 200, 200],
      [200, 100, 300],
    ])
  })

  it('marks a capped charge wherever its unit price is shown', async () => {
    await grant('cap', 50_000_000, 'c-1')
    as('cap')
    await ask()
    const items = async () => {
      as('cap')
      const res = await usageLedger(new Request('https://admin.test/api/merchant/wallet/usage'))
      return ((await res.json()) as { items: { capped: boolean; unitPriceLabel: string }[] }).items
    }
    expect((await items())[0]).toMatchObject({ capped: false })
    expect((await items())[0]?.unitPriceLabel).not.toContain('capped')
    completionTokens = 5_000_000
    as('cap')
    await ask()
    completionTokens = 500
    expect((await items())[0]).toMatchObject({ capped: true })
    expect((await items())[0]?.unitPriceLabel).toContain('capped')
    const overview = await loadWalletOverview(as('cap'))
    expect(usageCsv('en', 'MYR', overview?.monthUsage ?? []).split('\n')[1]).toContain('capped')
  })

  it('takes a dispute that quotes the old CHG- reference of a charge', async () => {
    const charge = (await sql<{ id: string }>('SELECT id::text AS id FROM usage_charge WHERE tenant_id = $1::uuid LIMIT 1', [tenant('cap')]))[0]?.id
    const code = (charge ?? '').replaceAll('-', '')
    const ref = `CHG-${(code.slice(0, 4) + code.slice(-4)).toUpperCase()}`
    as('cap')
    const res = await dispute(
      new Request('https://admin.test/api/wallet/disputes', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://admin.test' },
        body: JSON.stringify({ chargeRef: ref, amountMinor: 1, currency: 'MYR', category: 'other', detail: 'this charge looks wrong' }),
      }),
    )
    expect(res.status).toBe(201)
    expect(await sql("SELECT context->>'usageChargeId' AS id FROM ticket WHERE tenant_id = $1::uuid", [tenant('cap')])).toEqual([{ id: charge }])
  })
})
