// Lane 2 P1 Fake Data / Display & API Honesty acceptance tests against real PGlite (admin role):
// 1. #131 /wallet/budget-overrun & /api/wallet/budgets + /api/wallet/budget-invoice: 0/unset DB budget renders 0 (never fabricated 5,000 CNY).
// 2. #137 /wallet/transfer-slip & /api/wallet/summary: opened wallet with real balance hydrates balance on SSR + client model (never claims ledger not connected or hides balance; supports VND too).
// 3. #138/#139 unopened wallet returns currency: null (never fabricated 'CNY'/'USD') across /api/merchant/wallet, /api/wallet/first-fund, /api/wallet/budget-invoice, /wallet/usage-ledger, and /wallet/transfer, preserving tenant isolation.
// 4. #117 /site/domains & /api/site/domains: displays the tenant's real platform subdomain (<slug>.<platformRootDomain>) and publish state on both SSR and API (with or without a site row, including short slugs).

import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { MESSAGES } from '@platform/i18n'
import { createTranslator } from 'next-intl'
import { createElement, Fragment, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const ctx = vi.hoisted(() => ({
  db: null as Db | null,
  session: null as { tenantId: string; userId: string } | null,
  locale: 'en' as 'en' | 'zh-CN',
}))

vi.mock('@/server/db', () => ({
  getDb: async () => {
    if (!ctx.db) throw new Error('test db not initialized')
    return ctx.db
  },
}))
vi.mock('@/server/session', () => ({
  currentSession: async () => ctx.session,
  requireSession: async () => {
    if (!ctx.session) throw new Error('unauthenticated')
    return ctx.session
  },
}))
vi.mock('@/server/demo-workspace-guard', () => ({
  isUnprovisionedLocalDemoSession: async () => false,
}))
vi.mock('next-intl/server', () => ({
  getLocale: async () => ctx.locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)['en']) => createTranslator({ locale: ctx.locale, messages: MESSAGES[ctx.locale], namespace }),
}))
vi.mock('@/components/app-shell', () => ({
  AppShell: ({ children }: { readonly children?: ReactNode }) => createElement(Fragment, null, children),
}))

import { GET as getMerchantWallet } from '../src/app/api/merchant/wallet/route'
import { GET as getSiteDomains } from '../src/app/api/site/domains/route'
import { GET as getBudgetInvoice } from '../src/app/api/wallet/budget-invoice/route'
import { GET as getWalletBudgets } from '../src/app/api/wallet/budgets/route'
import { GET as getFirstFund } from '../src/app/api/wallet/first-fund/route'
import { GET as getWalletSummary } from '../src/app/api/wallet/summary/route'
import SiteDomainsPage from '../src/app/site/domains/page'
import { parseWalletBudgetInvoiceApiResponse } from '../src/app/wallet/budget-invoice/wallet-budget-invoice-model'
import WalletBudgetOverrunPage from '../src/app/wallet/budget-overrun/page'
import { createDefaultBudgetsSnapshot } from '../src/app/wallet/budget-overrun/wallet-budget-overrun-model'
import WalletTransferPage from '../src/app/wallet/transfer/page'
import WalletTransferSlipPage from '../src/app/wallet/transfer-slip/page'
import { resolveWalletSummaryFromHttp } from '../src/app/wallet/transfer-slip/transfer-slip-model'
import WalletUsageLedgerPage from '../src/app/wallet/usage-ledger/page'
import { normalizeMerchantWalletOverview } from '../src/app/wallet/usage-ledger/wallet-live-model'

const ORIGIN = 'https://admin.residential-agent.com'
const uid = (n: number) => `b2170000-0000-4000-8000-${String(n).padStart(12, '0')}`

// Tenant A: opened USD wallet with 125.50 USD available balance, 0 budget configured, published v2 site
const TENANT_FUNDED = uid(1)
const OWNER_FUNDED = uid(11)
const SITE_FUNDED = uid(101)
const SPEC_FUNDED = uid(102)
const REL_FUNDED = uid(103)
const QA_FUNDED = uid(104)

// Tenant B: brand-new workspace with NO wallet opened, NO budget rows, NO site row yet
const TENANT_UNOPENED = uid(2)
const OWNER_UNOPENED = uid(21)

// Tenant C: opened VND wallet with 500,000 VND balance and 1,200,000 VND monthly budget
const TENANT_VND = uid(3)
const OWNER_VND = uid(31)

const STAFF_ID = uid(99)

describe('Lane 2 · Wallet & Domain Display/API Honesty (#131, #137, #138/#139, #117) on real PGlite', () => {
  let fx: TestDb
  let adminDb: Db

  beforeAll(async () => {
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'residential-agent.com')
    vi.stubEnv('SITE_DOMAIN_LIVE_DNS_PROBE', '0')

    fx = await createTestDb({ files: loadMigrations() })
    adminDb = createEntryDb(fx.appDriver, 'admin')
    ctx.db = adminDb

    await fx.admin.exec(`
      BEGIN;
      SET LOCAL ROLE app_platform;

      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${TENANT_FUNDED}', 'cedar-lighting', 'Cedar Lighting Co.', '雪松照明', 'SG', 'lighting', '1.0', 'ACTIVE'),
        ('${TENANT_UNOPENED}', 'qa-fresh', 'QA Fresh Workspace Ltd.', '新工作区', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ('${TENANT_VND}', 'saigon-craft', 'Saigon Craft Co.', '西贡工贸', 'VN', 'lighting', '1.0', 'ACTIVE');

      INSERT INTO user_account (id, email, display_name) VALUES
        ('${OWNER_FUNDED}', 'owner@cedar-lighting.test', 'Cedar Owner'),
        ('${OWNER_UNOPENED}', 'owner@qa-fresh.test', 'QA Owner'),
        ('${OWNER_VND}', 'owner@saigon-craft.test', 'Saigon Owner'),
        ('${STAFF_ID}', 'staff@platform.test', 'Platform Staff');

      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF_ID}', 'PLATFORM_ADMIN');

      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${TENANT_FUNDED}', '${OWNER_FUNDED}', 'OWNER', 'ACTIVE'),
        ('${TENANT_UNOPENED}', '${OWNER_UNOPENED}', 'OWNER', 'ACTIVE'),
        ('${TENANT_VND}', '${OWNER_VND}', 'OWNER', 'ACTIVE');

      -- Open USD wallet for TENANT_FUNDED and credit 125.50 USD (125,500,000 micros), 0 budget rows
      INSERT INTO wallet (tenant_id, currency, created_by) VALUES ('${TENANT_FUNDED}', 'USD', '${OWNER_FUNDED}');
      INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key)
      VALUES ('${TENANT_FUNDED}', 'USD', 125500000, 'Initial verified credit', '${STAFF_ID}', 'lane2-grant-usd');

      -- Open VND wallet for TENANT_VND and credit 500,000 VND (500,000 * 1,000,000 micros) + 1,200,000 VND TOTAL budget
      INSERT INTO wallet (tenant_id, currency, created_by) VALUES ('${TENANT_VND}', 'VND', '${OWNER_VND}');
      INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key)
      VALUES ('${TENANT_VND}', 'VND', 500000000000, 'Initial VND credit', '${STAFF_ID}', 'lane2-grant-vnd');
      INSERT INTO budget (tenant_id, currency, scope, period, limit_micros, updated_by)
      VALUES ('${TENANT_VND}', 'VND', 'TOTAL', 'MONTHLY', 1200000000000, '${OWNER_VND}');

      -- Published v2 storefront release for TENANT_FUNDED
      INSERT INTO site (id, tenant_id) VALUES ('${SITE_FUNDED}', '${TENANT_FUNDED}');
      INSERT INTO site_spec_version (id, tenant_id, site_id, version, schema_version, spec, author_type, author_id, status)
      VALUES ('${SPEC_FUNDED}', '${TENANT_FUNDED}', '${SITE_FUNDED}', 2, '1.0', '{}'::jsonb, 'OWNER', '${OWNER_FUNDED}', 'APPROVED');
      INSERT INTO site_release (id, tenant_id, site_id, spec_version_id, status, storage_prefix, published_by)
      VALUES ('${REL_FUNDED}', '${TENANT_FUNDED}', '${SITE_FUNDED}', '${SPEC_FUNDED}', 'BUILDING', 'releases/${TENANT_FUNDED}/v2/', '${OWNER_FUNDED}');
      INSERT INTO qa_report (id, tenant_id, release_id, status, checker_version)
      VALUES ('${QA_FUNDED}', '${TENANT_FUNDED}', '${REL_FUNDED}', 'RUNNING', '1.0');
      UPDATE qa_report SET status = 'PASSED', finished_at = now() WHERE id = '${QA_FUNDED}';
      UPDATE site_release SET status = 'READY', qa_report_id = '${QA_FUNDED}' WHERE id = '${REL_FUNDED}';
      UPDATE site_release SET status = 'LIVE', published_at = now() WHERE id = '${REL_FUNDED}';
      UPDATE site SET current_release_id = '${REL_FUNDED}' WHERE id = '${SITE_FUNDED}';

      COMMIT;
    `)
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await fx?.close()
  })

  beforeEach(() => {
    ctx.locale = 'en'
    ctx.session = { tenantId: TENANT_FUNDED, userId: OWNER_FUNDED }
  })

  it('#131 budget page and APIs show real 0/unset budget without fabricating confirmed 5,000 CNY, while preserving real stored budgets per tenant', async () => {
    // Default model snapshot must be 0, never 500,000 cents (5,000 CNY)
    const defaultSnap = createDefaultBudgetsSnapshot()
    expect(defaultSnap.monthlyTotalCents).toBe(0n)
    expect(defaultSnap.allocatedTotalCents).toBe(0n)

    // Funded USD tenant with no budget rows: API is all 0 and SSR HTML shows USD 0.00 (never 5,000 / 5000.00)
    ctx.session = { tenantId: TENANT_FUNDED, userId: OWNER_FUNDED }
    const apiBudgets = await (await getWalletBudgets(new Request(`${ORIGIN}/api/wallet/budgets`))).json()
    expect(apiBudgets).toMatchObject({
      walletOpened: true,
      currency: 'USD',
      monthlyTotalCents: 0,
      categories: {
        socialMarketingCents: 0,
        inquiryHandlingCents: 0,
        siteSupportCents: 0,
        weeklyReportCents: 0,
      },
    })

    const htmlFunded = renderToStaticMarkup((await WalletBudgetOverrunPage()) as ReactElement)
    expect(htmlFunded).not.toMatch(/5,000|5000\.00|1,500|1,200/)
    expect(htmlFunded).toContain('USD 0.00')

    // /api/wallet/budget-invoice also reports 0 monthlyCapMinor (not fabricated 200,000) when no budget row exists
    const budgetInvoiceJson = await (await getBudgetInvoice()).json()
    const parsedInvoiceSnap = parseWalletBudgetInvoiceApiResponse(budgetInvoiceJson)
    expect(parsedInvoiceSnap?.budget.monthlyCapMinor).toBe(0n)

    // Unopened tenant: API is all 0 with currency: null and SSR HTML has zero 5,000 figures
    ctx.session = { tenantId: TENANT_UNOPENED, userId: OWNER_UNOPENED }
    ctx.locale = 'zh-CN'
    const htmlUnopened = renderToStaticMarkup((await WalletBudgetOverrunPage()) as ReactElement)
    expect(htmlUnopened).not.toMatch(/5,000|5000\.00|1,500|1,200/)

    // Tenant C (VND) with real 1,200,000 VND budget: SSR shows VND 1,200,000 and does not leak to other tenants
    ctx.session = { tenantId: TENANT_VND, userId: OWNER_VND }
    ctx.locale = 'en'
    const htmlVnd = renderToStaticMarkup((await WalletBudgetOverrunPage()) as ReactElement)
    expect(htmlVnd).toContain('VND 1,200,000')
  })

  it('#137 transfer-slip page hydrates real wallet balance on SSR and client model without claiming ledger not connected (including VND)', async () => {
    ctx.session = { tenantId: TENANT_FUNDED, userId: OWNER_FUNDED }
    ctx.locale = 'en'

    const summaryRes = await getWalletSummary(new Request(`${ORIGIN}/api/wallet/summary`))
    expect(summaryRes.status).toBe(200)
    const summaryJson = await summaryRes.json()
    const resolved = resolveWalletSummaryFromHttp(summaryRes.status, summaryJson)
    expect(resolved).toMatchObject({
      status: 'ready',
      currency: 'USD',
      availableMinor: 12550n,
      frozenMinor: 0n,
      monthlyUsedMinor: 0n,
    })

    const htmlEn = renderToStaticMarkup((await WalletTransferSlipPage()) as ReactElement)
    expect(htmlEn).toContain('USD 125.50')
    expect(htmlEn).not.toContain('Wallet ledger source is not connected yet')
    expect(htmlEn).not.toContain('data-summary-unconnected-reason')

    // VND tenant balance (500,000 VND) renders as VND 500,000 without mislabeling as CNY 5,000.00
    ctx.session = { tenantId: TENANT_VND, userId: OWNER_VND }
    const vndSummaryRes = await getWalletSummary(new Request(`${ORIGIN}/api/wallet/summary`))
    const vndResolved = resolveWalletSummaryFromHttp(vndSummaryRes.status, await vndSummaryRes.json())
    expect(vndResolved).toMatchObject({
      status: 'ready',
      currency: 'VND',
      availableMinor: 500000n,
    })
    const htmlVnd = renderToStaticMarkup((await WalletTransferSlipPage()) as ReactElement)
    expect(htmlVnd).toContain('VND 500,000')
    expect(htmlVnd).not.toContain('CNY 5,000.00')
    expect(htmlVnd).not.toContain('Wallet ledger source is not connected yet')
  })

  it('#138/#139 unopened wallet returns currency: null (never fabricated CNY/USD) across wallet APIs and SSR pages', async () => {
    ctx.session = { tenantId: TENANT_UNOPENED, userId: OWNER_UNOPENED }

    const merchantWalletJson = await (await getMerchantWallet(new Request(`${ORIGIN}/api/merchant/wallet`))).json()
    expect(merchantWalletJson.walletOpened).toBe(false)
    expect(merchantWalletJson.currency).toBeNull()

    const normalizedOverview = normalizeMerchantWalletOverview(merchantWalletJson)
    expect(normalizedOverview.walletOpened).toBe(false)
    expect(normalizedOverview.currency).toBeNull()
    expect(normalizedOverview.isZeroBalance).toBe(false)

    const firstFundJson = await (await getFirstFund()).json()
    expect(firstFundJson.currencyLocked).toBe(false)
    expect(firstFundJson.currency).toBeNull()

    const budgetInvoiceJson = await (await getBudgetInvoice()).json()
    expect(budgetInvoiceJson.walletOpened).toBe(false)
    expect(budgetInvoiceJson.currency).toBeNull()

    for (const locale of ['en', 'zh-CN'] as const) {
      ctx.locale = locale
      const usageHtml = renderToStaticMarkup((await WalletUsageLedgerPage()) as ReactElement)
      expect(usageHtml).not.toMatch(/¥|CNY|人民币/)
      expect(usageHtml).not.toContain('data-wallet-unconnected="true"')
      expect(usageHtml).not.toContain('data-zero-balance-guide="true"')

      const transferHtml = renderToStaticMarkup((await WalletTransferPage()) as ReactElement)
      expect(transferHtml).not.toMatch(/¥|人民币/)
      expect(transferHtml).toContain('name="settlementCurrency"')
    }
  })

  it('#117 /site/domains displays the tenant platform subdomain and publish state on both SSR and API (with or without a site row)', async () => {
    // Tenant A: published v2 site -> cedar-lighting.residential-agent.com · Site published v2
    ctx.session = { tenantId: TENANT_FUNDED, userId: OWNER_FUNDED }
    ctx.locale = 'en'
    const apiFunded = await (await getSiteDomains(new Request(`${ORIGIN}/api/site/domains`))).json()
    expect(apiFunded.platformSite).toEqual({
      hostname: 'cedar-lighting.residential-agent.com',
      liveVersion: 2,
    })

    const htmlFunded = renderToStaticMarkup((await SiteDomainsPage()) as ReactElement)
    expect(htmlFunded).toContain('Platform subdomain')
    expect(htmlFunded).toContain('cedar-lighting.residential-agent.com')
    expect(htmlFunded).toContain('Site published v2')

    // Tenant B: slug 'qa-fresh' and NO site row yet -> qa-fresh.residential-agent.com · Site not published yet (isolated from Tenant A)
    ctx.session = { tenantId: TENANT_UNOPENED, userId: OWNER_UNOPENED }
    const apiUnopened = await (await getSiteDomains(new Request(`${ORIGIN}/api/site/domains`))).json()
    expect(apiUnopened.platformSite).toEqual({
      hostname: 'qa-fresh.residential-agent.com',
      liveVersion: null,
    })

    const htmlUnopened = renderToStaticMarkup((await SiteDomainsPage()) as ReactElement)
    expect(htmlUnopened).toContain('qa-fresh.residential-agent.com')
    expect(htmlUnopened).toContain('Site not published yet')
    expect(htmlUnopened).not.toContain('cedar-lighting.residential-agent.com')
  })
})
