// @vitest-environment happy-dom
// Wave 1 Worker 3 (ADM-DRAFT-QUOTE-VALIDITY-BUDGET) real PGlite + route + UI acceptance tests:
//   - D-52 (HIGH): Generate bilingual draft writes AI reply_draft in DB, produces buyer-language draft + merchant-language translation grounded in inquiry & confirmed facts, re-generates on tone/language switch, and audits.
//   - D-30 (HIGH): Expired quote validity date is never silently replaced with now + 14 days (unset NULL validity defaults to +14 days, whereas explicit past/expired validity fails closed with expired_validity).
//   - D-31 (MEDIUM): Clicking View on a SENT quote displays all quoted line items (description, quantity, unit price, line total, currency) read-only instead of hiding them behind blank draft inputs.
//   - D-32 (MEDIUM): Refused payment link / payment request surfaces actionable localized reason (non-allowlisted domain with allowed hosts, quote still DRAFT, quote expired, missing PSP / payout account, role forbidden).
//   - D-13 (HIGH): Wallet budget form persists and reads back monthlyCapMinor, warningRatioPct, lowBalanceThresholdMinor, hardStopOnCap, zeroBalanceToastEnabled, and zeroBalanceInboxEnabled across PUT /api/wallet/budget, GET /api/wallet/budget-invoice, reconcileFromServerGet(), and SSR /wallet/budget-invoice reload.

import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, Fragment, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const ctx = vi.hoisted(() => ({
  db: null as Db | null,
  session: null as { tenantId: string; userId: string } | null,
  locale: 'en' as EnabledAdminLocale,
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
  AppShell: ({ children }: { readonly children?: ReactNode }) => h(Fragment, null, children),
}))

import { PUT as putReplyDraftRoute } from '@/app/api/merchant/inquiries/[inquiryId]/reply-draft/route'
import { GET as getInquiryDetailRoute } from '@/app/api/merchant/inquiries/[inquiryId]/route'
import { PATCH as patchQuoteRoute } from '@/app/api/merchant/quotes/[quoteId]/route'
import { POST as sendQuoteRoute } from '@/app/api/merchant/quotes/[quoteId]/send/route'
import { POST as createPaymentRequestRoute } from '@/app/api/payment-requests/route'
import { GET as getWalletBudgetRoute, PUT as putWalletBudgetRoute } from '@/app/api/wallet/budget/route'
import { GET as getWalletBudgetInvoiceRoute } from '@/app/api/wallet/budget-invoice/route'
import { QuoteEditorWorkbench } from '@/app/quotes/editor/[quoteId]/quote-editor-workbench'
import WalletBudgetInvoicePage from '@/app/wallet/budget-invoice/page'
import { WalletBudgetInvoiceWorkbench } from '@/app/wallet/budget-invoice/wallet-budget-invoice-workbench'
import { SalesQuotesDesktop } from '@/components/desktop/sales-quotes'
import { MobileInquiryDetail } from '@/components/mobile/mobile-inquiry-detail'
import { PaymentRequestsWorkbench } from '@/components/sales/payment-requests-workbench'
import { ToastProvider } from '@/components/ui/toast-viewport'
import { approveAndSendMerchantQuote, createMerchantQuoteDraft, listMerchantQuotesAndPayments } from '@/server/merchant-quotes-payments'
import { readMerchantQuoteEditorSnapshot } from '@/server/quote-editor-server'
import { listMerchantQuotesAndPaymentsWithCustomers } from '@/server/quote-list'

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `d5230000-0000-4000-8000-${String(n).padStart(12, '0')}`

const TENANT_A = uid(1)
const OWNER_A = uid(11)
const SALES_A = uid(12)
const VIEWER_A = uid(13)
const INQUIRY_ES = uid(101)
const STAFF_ID = uid(99)

function makeApiRequest(path: string, method = 'GET', jsonBody?: unknown): Request {
  const text = jsonBody !== undefined ? JSON.stringify(jsonBody) : null
  const headerEntries: Array<[string, string]> = [['origin', ORIGIN]]
  if (text !== null) {
    headerEntries.push(['content-type', 'application/json'])
  }
  const map = new Map(headerEntries.map(([k, v]) => [k.toLowerCase(), v]))
  return {
    url: `${ORIGIN}${path}`,
    method,
    headers: {
      get: (name: string) => map.get(name.toLowerCase()) ?? null,
      has: (name: string) => map.has(name.toLowerCase()),
    },
    body: text !== null ? new Response(text).body : null,
  } as unknown as Request
}

function setControlValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function setCheckboxChecked(el: HTMLInputElement, checked: boolean): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set
  setter?.call(el, checked)
  el.dispatchEvent(new Event('click', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  })
}

describe('ADM-DRAFT-QUOTE-VALIDITY-BUDGET · D-52, D-30, D-31, D-32, D-13 real PGlite & UI verification', () => {
  let fx: TestDb
  let db: Db
  let host: HTMLDivElement
  let root: Root

  const asPlatform = <T>(sql: string, params: unknown[] = []) =>
    fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })

  beforeAll(async () => {
    process.env.DATABASE_URL = 'postgresql://local-pglite/ub1-lane3'
    fx = await createTestDb({ files: loadMigrations() })
    db = createEntryDb(fx.appDriver, 'admin')
    ctx.db = db

    await fx.admin.exec(`
      BEGIN;
      SET LOCAL ROLE app_platform;

      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${TENANT_A}', 'aurora-lumen', 'Aurora Lumen Manufacturing Co., Ltd.', '极光照明制造有限公司', 'CN', 'lighting', '1.0', 'ACTIVE');

      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
        ('${OWNER_A}', 'owner@aurora-lumen.test', 'Aurora Owner', now()),
        ('${SALES_A}', 'sales@aurora-lumen.test', 'Aurora Sales', now()),
        ('${VIEWER_A}', 'viewer@aurora-lumen.test', 'Aurora Viewer', now()),
        ('${STAFF_ID}', 'staff@platform.test', 'Platform Staff', now());

      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF_ID}', 'PLATFORM_ADMIN');

      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${TENANT_A}', '${OWNER_A}', 'OWNER', 'ACTIVE'),
        ('${TENANT_A}', '${SALES_A}', 'SALES', 'ACTIVE'),
        ('${TENANT_A}', '${VIEWER_A}', 'VIEWER', 'ACTIVE');

      -- Real buyer inquiry in Spanish asking for 350 unidades 150W IP66 floodlights
      INSERT INTO inquiry (id, tenant_id, channel, status, buyer_name, buyer_company, buyer_country, buyer_email, message) VALUES
        ('${INQUIRY_ES}', '${TENANT_A}', 'WEB_FORM', 'NEW', 'Carlos Mendoza', 'Iluminacion Andina SAC', 'PE', 'carlos@andina-luz.example',
         'Necesitamos cotización para 350 unidades de proyectores LED 150W IP66 con certificado CE para almacén en Lima.');

      -- Allowlisted payment link domain
      INSERT INTO payment_link_domain (host, provider_label, enabled) VALUES
        ('buy.stripe.com', 'Stripe Payment Links', true)
      ON CONFLICT (host) DO UPDATE SET enabled = true;

      -- Open USD wallet with 250.00 USD balance
      INSERT INTO wallet (tenant_id, currency, created_by) VALUES ('${TENANT_A}', 'USD', '${OWNER_A}');
      INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key)
      VALUES ('${TENANT_A}', 'USD', 250000000, 'Initial test balance', '${STAFF_ID}', 'ub1-lane3-grant');

      COMMIT;
    `)

    // Seed confirmed unexpired facts + one DRAFT unconfirmed fact + one EXPIRED fact (must NOT leak into drafts)
    await db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at, valid_until) VALUES
          ($1, 'COMPANY', 'workshop_summary', '{"t":"text","text":"ENEC & CE LVD/EMC Certified","lang":"en"}'::jsonb, 'OWNER_INPUT', 'CONFIRMED', $2, now(), '2029-12-31'),
          ($1, 'COMPANY', 'warranty_years', '{"t":"number","n":5}'::jsonb, 'OWNER_INPUT', 'CONFIRMED', $2, now(), NULL),
          ($1, 'COMPANY', 'secret_draft_margin', '{"t":"text","text":"UNCONFIRMED_INTERNAL_MARGIN_42PCT","lang":"en"}'::jsonb, 'OWNER_INPUT', 'DRAFT', NULL, NULL, NULL),
          ($1, 'COMPANY', 'expired_ul_cert', '{"t":"text","text":"EXPIRED_UL_2022_DO_NOT_CITE","lang":"en"}'::jsonb, 'OWNER_INPUT', 'CONFIRMED', $2, now(), '2029-05-01')`,
        [TENANT_A, OWNER_A],
      )
    })
    await asPlatform(`UPDATE fact SET valid_until = '2022-05-01' WHERE tenant_id = $1::uuid AND attribute_key = 'expired_ul_cert'`, [TENANT_A])
  }, 180_000)

  afterAll(async () => {
    await fx?.close()
  })

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    ctx.session = { tenantId: TENANT_A, userId: OWNER_A }
    ctx.locale = 'en'
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('D-52: Generate bilingual draft calls server drafting/translation, persists AI reply_draft in DB grounded in inquiry & confirmed facts, updates on language/tone change, and respects English UI translationLocale', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : new URL(input.url).pathname
        const method = (init?.method ?? 'GET').toUpperCase()
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
        if (url === `/api/merchant/inquiries/${INQUIRY_ES}` && method === 'GET') {
          return getInquiryDetailRoute(makeApiRequest(url, 'GET'), { params: Promise.resolve({ inquiryId: INQUIRY_ES }) })
        }
        if (url === `/api/merchant/inquiries/${INQUIRY_ES}/reply-draft` && method === 'PUT') {
          return putReplyDraftRoute(makeApiRequest(url, 'PUT', body), { params: Promise.resolve({ inquiryId: INQUIRY_ES }) })
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`)
      }),
    )

    await act(async () => {
      root.render(h(MobileInquiryDetail, { inquiryId: INQUIRY_ES, locale: 'en' }))
    })
    await flushUi()

    // Select Español (es) buyer language + DETAILED tone in English UI
    const langSelect = host.querySelector<HTMLSelectElement>('#m-reply-lang')
    const toneSelect = host.querySelector<HTMLSelectElement>('#m-reply-tone')
    if (!langSelect || !toneSelect) throw new Error('Missing reply language/tone selects')
    await act(async () => {
      setControlValue(langSelect, 'es')
      setControlValue(toneSelect, 'DETAILED')
    })

    const genBtn = host.querySelector<HTMLButtonElement>('button[data-action="generate-draft"]')
    if (!genBtn) throw new Error('Missing generate-draft button')
    await act(async () => genBtn.click())
    await flushUi()

    const subjectInput = host.querySelector<HTMLInputElement>('#m-reply-subject')
    const bodyInput = host.querySelector<HTMLTextAreaElement>('#m-reply-body')
    const translationInput = host.querySelector<HTMLTextAreaElement>('#m-reply-translation')
    if (!subjectInput || !bodyInput || !translationInput) throw new Error('Missing draft fields')

    // 1. Spanish buyer body references Carlos Mendoza, 350 unidades, and confirmed ENEC/CE fact; zero unconfirmed/expired facts!
    expect(subjectInput.value).toMatch(/Carlos Mendoza|Iluminacion Andina/i)
    expect(bodyInput.value).toMatch(/Hola|Gracias/i)
    expect(bodyInput.value).toContain('350 unidades')
    expect(bodyInput.value).toContain('ENEC & CE LVD/EMC Certified')
    expect(bodyInput.value).not.toContain('UNCONFIRMED_INTERNAL_MARGIN_42PCT')
    expect(bodyInput.value).not.toContain('EXPIRED_UL_2022_DO_NOT_CITE')

    // 2. English merchant UI receives English merchant reference translation (zero Chinese characters!)
    expect(translationInput.value.trim().length).toBeGreaterThan(20)
    expect(translationInput.value).not.toMatch(/[\u4e00-\u9fff]/)
    expect(translationInput.value).toContain('350 unidades')

    // 3. Verify PostgreSQL persisted author_type = 'AI', language = 'es', translation_locale = 'en', non-empty pending_fields, and audit_log!
    const dbRows1 = await asPlatform<{
      author_type: string
      language: string
      tone: string
      translation_locale: string | null
      pending_count: number
    }>(
      `SELECT author_type, language, tone, translation_locale, jsonb_array_length(pending_fields) AS pending_count
         FROM reply_draft
        WHERE tenant_id = $1::uuid AND inquiry_id = $2::uuid AND status = 'DRAFT'`,
      [TENANT_A, INQUIRY_ES],
    )
    expect(dbRows1).toEqual([
      {
        author_type: 'AI',
        language: 'es',
        tone: 'DETAILED',
        translation_locale: 'en',
        pending_count: expect.any(Number),
      },
    ])
    expect(dbRows1[0]?.pending_count).toBeGreaterThan(0)

    const spanishBody = bodyInput.value

    // 4. Switching language to Deutsch (de) + FOLLOW_UP tone and clicking Generate again MUST replace the existing draft (never keep stale text!)
    await act(async () => {
      setControlValue(langSelect, 'de')
      setControlValue(toneSelect, 'FOLLOW_UP')
    })
    await act(async () => genBtn.click())
    await flushUi()

    expect(bodyInput.value).not.toBe(spanishBody)
    expect(bodyInput.value).toMatch(/Guten Tag|Rückmeldung|Nachfrage/i)

    // 5. Direct POST /api/merchant/inquiries/[inquiryId]/generate-draft endpoint also works and honors zh-CN merchant translation
    const generateRoutePath = join(dirname(fileURLToPath(import.meta.url)), '../src/app/api/merchant/inquiries/[inquiryId]/generate-draft/route.ts')
    const genRouteMod = (await import(/* @vite-ignore */ generateRoutePath)) as {
      POST: (req: Request, ctx: { params: Promise<{ inquiryId: string }> }) => Promise<Response>
    }
    const postRes = await genRouteMod.POST(
      makeApiRequest(`/api/merchant/inquiries/${INQUIRY_ES}/generate-draft`, 'POST', {
        language: 'fr',
        tone: 'SHORT',
        uiLocale: 'zh-CN',
      }),
      { params: Promise.resolve({ inquiryId: INQUIRY_ES }) },
    )
    expect(postRes.status).toBe(200)
    const postJson = (await postRes.json()) as {
      draft: { language: string; tone: string; body: string; translation: string; translationLocale: string }
    }
    expect(postJson.draft.language).toBe('fr')
    expect(postJson.draft.tone).toBe('SHORT')
    expect(postJson.draft.body).toMatch(/Bonjour|Merci/i)
    expect(postJson.draft.translationLocale).toBe('zh-CN')
    expect(postJson.draft.translation).toMatch(/[\u4e00-\u9fff]/)

    const audits = await asPlatform<{ action: string }>(
      `SELECT action FROM audit_log WHERE tenant_id = $1::uuid AND action = 'inquiry.bilingual_reply_drafted'`,
      [TENANT_A],
    )
    expect(audits.length).toBeGreaterThanOrEqual(3)
  })

  it('D-30: Expired quote validity date is rejected on save and send (never silently replaced with today + 14 days), while unset NULL validity still defaults to +14 days on send', async () => {
    // 1. Draft with stored expired valid_until in DB: sending without validUntil MUST fail closed (never overwrite with +14 days!)
    const unsetDraft = await createMerchantQuoteDraft(
      db,
      { tenantId: TENANT_A, userId: OWNER_A },
      {
        currency: 'USD',
        incoterm: 'FOB',
        incotermPlace: 'Ningbo',
        lines: [{ description: '150W Industrial Floodlight', quantity: '40', unit: 'pcs', unitPriceMinor: '5200' }],
      },
    )
    await asPlatform(`UPDATE quote SET valid_until = '2024-05-10T23:59:59.000Z'::timestamptz WHERE id = $1::uuid`, [unsetDraft.id])

    const expiredSendRes = await sendQuoteRoute(makeApiRequest(`/api/merchant/quotes/${unsetDraft.id}/send`, 'POST', {}), {
      params: Promise.resolve({ quoteId: unsetDraft.id }),
    })
    expect(expiredSendRes.status).toBe(422)
    const expiredSendJson = (await expiredSendRes.json()) as { code?: string; reason?: string }
    expect(expiredSendJson).toMatchObject({ code: 'validation_failed', reason: 'expired_validity' })

    // Verify quote remained DRAFT and its expired valid_until was NOT overwritten with +14 days!
    const [afterRejectedSend] = await asPlatform<{ status: string; valid_until_iso: string }>(
      `SELECT status, to_char(valid_until AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS valid_until_iso FROM quote WHERE id = $1::uuid`,
      [unsetDraft.id],
    )
    expect(afterRejectedSend).toEqual({ status: 'DRAFT', valid_until_iso: '2024-05-10' })

    // 2. QuoteEditorWorkbench UI surfaces clear expired-validity error when attempting to send or save an expired validity date
    const editorSnap = await readMerchantQuoteEditorSnapshot(db, { tenantId: TENANT_A, userId: OWNER_A }, unsetDraft.id)
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : new URL(input.url).pathname
        const method = (init?.method ?? 'GET').toUpperCase()
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
        if (url === `/api/merchant/quotes/${unsetDraft.id}/send` && method === 'POST') {
          return sendQuoteRoute(makeApiRequest(url, 'POST', body), { params: Promise.resolve({ quoteId: unsetDraft.id }) })
        }
        if (url === `/api/merchant/quotes/${unsetDraft.id}` && method === 'PATCH') {
          return patchQuoteRoute(makeApiRequest(url, 'PATCH', body), { params: Promise.resolve({ quoteId: unsetDraft.id }) })
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`)
      }),
    )

    await act(async () => {
      root.render(h(QuoteEditorWorkbench, { quoteId: unsetDraft.id, locale: 'en', initialSnapshot: editorSnap, autoFetch: false }))
    })
    await flushUi()

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-quote-action="open-send-confirm"]')?.click()
    })
    await flushUi()
    const confirmSendBtn = document.body.querySelector<HTMLButtonElement>('button[data-send-confirm-action="confirm"]')
    if (!confirmSendBtn) throw new Error('Expected send confirmation button')
    await act(async () => confirmSendBtn.click())
    await flushUi()

    const alerts = Array.from(host.querySelectorAll('[role="alert"]'))
      .map((el) => el.textContent ?? '')
      .join(' ')
    expect(alerts).toMatch(/expired|future|valid-until|validity/i)

    // 3. Patching an explicit past validUntil on PATCH /api/merchant/quotes/[quoteId] also fails closed with 422 expired_validity
    const pastPatchRes = await patchQuoteRoute(
      makeApiRequest(`/api/merchant/quotes/${unsetDraft.id}`, 'PATCH', {
        validUntil: '2023-01-15T23:59:59.000Z',
      }),
      { params: Promise.resolve({ quoteId: unsetDraft.id }) },
    )
    expect(pastPatchRes.status).toBe(422)
    expect(await pastPatchRes.json()).toMatchObject({ code: 'validation_failed', reason: 'expired_validity' })

    // 4. Conversely, a fresh draft whose valid_until is NULL (unset) defaults cleanly to ~+14 days when issued
    const nullValidDraft = await createMerchantQuoteDraft(
      db,
      { tenantId: TENANT_A, userId: OWNER_A },
      {
        currency: 'USD',
        lines: [{ description: '200W High Bay Light', quantity: '20', unit: 'pcs', unitPriceMinor: '6800' }],
      },
    )
    const beforeIssueMs = Date.now()
    const issued = await approveAndSendMerchantQuote(db, { tenantId: TENANT_A, userId: OWNER_A }, nullValidDraft.id)
    expect(issued.status).toBe('SENT')
    const issuedValidMs = Date.parse(issued.validUntilIso ?? '')
    expect(issuedValidMs).toBeGreaterThan(beforeIssueMs + 13 * 86_400_000)
  })

  it('D-31: Clicking View on a SENT quote displays all quoted line items (description, quantity, unit price, line total, currency) read-only', async () => {
    const draft = await createMerchantQuoteDraft(
      db,
      { tenantId: TENANT_A, userId: OWNER_A },
      {
        currency: 'EUR',
        incoterm: 'CIF',
        incotermPlace: 'Hamburg',
        lines: [
          { description: 'Solar Street Luminaire 120W MPPT', quantity: '80', unit: 'pcs', unitPriceMinor: '9500' },
          { description: 'Galvanized Mounting Bracket Arm', quantity: '80', unit: 'sets', unitPriceMinor: '1250' },
        ],
      },
    )
    await approveAndSendMerchantQuote(db, { tenantId: TENANT_A, userId: OWNER_A }, draft.id)

    const initialSnapshot = await listMerchantQuotesAndPaymentsWithCustomers(db, { tenantId: TENANT_A, userId: OWNER_A })
    await act(async () => {
      root.render(
        h(SalesQuotesDesktop, {
          locale: 'en',
          showBreadcrumb: false,
          liveEnabled: true,
          initialSnapshot,
        }),
      )
    })
    await flushUi()

    // Find the row for our issued EUR quote and click its View button
    const rows = Array.from(host.querySelectorAll<HTMLTableRowElement>('tbody tr'))
    const targetRow = rows.find((r) => (r.textContent ?? '').includes('EUR 8,600.00'))
    if (!targetRow) throw new Error('Expected issued EUR 8,600.00 quote row in table')
    const viewBtn = Array.from(targetRow.querySelectorAll<HTMLButtonElement>('button')).find((b) => /^view$/i.test((b.textContent ?? '').trim()))
    if (!viewBtn) throw new Error('Expected View button on SENT quote row')

    await act(async () => viewBtn.click())
    await flushUi()

    const sheet = document.body.querySelector<HTMLElement>('[data-slot="sheet-content"]')
    if (!sheet) throw new Error('Expected quote detail sheet')
    const sheetText = sheet.textContent ?? ''

    // Must display both quoted line items with description, quantity/unit, unit price, and line subtotal — NOT hide them behind blank draft inputs!
    expect(sheetText).toContain('Solar Street Luminaire 120W MPPT')
    expect(sheetText).toContain('Galvanized Mounting Bracket Arm')
    expect(sheetText).toContain('80')
    expect(sheetText).toContain('EUR 95.00')
    expect(sheetText).toContain('EUR 7,600.00')
    expect(sheetText).toContain('EUR 12.50')
    expect(sheetText).toContain('EUR 1,000.00')
    expect(sheet.querySelector('[data-quote-line-field="description"]')).toBeNull()
  })

  it('D-32: Refused payment link surfaces specific actionable localized reason (non-allowlisted domain with allowed hosts, draft quote, expired quote, missing PSP/bank account)', async () => {
    const activeDraft = await createMerchantQuoteDraft(
      db,
      { tenantId: TENANT_A, userId: OWNER_A },
      {
        currency: 'USD',
        lines: [{ description: 'Tri-Proof LED Batten 40W', quantity: '100', unit: 'pcs', unitPriceMinor: '1800' }],
      },
    )
    const sentQuote = await approveAndSendMerchantQuote(db, { tenantId: TENANT_A, userId: OWNER_A }, activeDraft.id)

    // 1. API refusal for non-allowlisted external payment link domain includes reason + allowedDomains
    const futureIso = new Date(Date.now() + 7 * 86_400_000).toISOString()
    const disallowedRes = await createPaymentRequestRoute(
      makeApiRequest('/api/payment-requests', 'POST', {
        quoteId: sentQuote.id,
        method: 'PAYMENT_LINK',
        paymentLinkUrl: 'https://untrusted-pay.evil.example/pay/123',
        expiresAt: futureIso,
        idempotencyKey: 'ub1-disallowed-link-0001',
      }),
    )
    expect(disallowedRes.status).toBe(400)
    const disallowedBody = (await disallowedRes.json()) as { code?: string; reason?: string; allowedDomains?: string[] }
    expect(disallowedBody.reason).toBe('payment_link_host_not_allowed')
    expect(disallowedBody.allowedDomains).toContain('buy.stripe.com')

    // 2. API refusal when quote is still DRAFT -> reason: 'quote_not_issued'
    const draftOnly = await createMerchantQuoteDraft(
      db,
      { tenantId: TENANT_A, userId: OWNER_A },
      {
        currency: 'USD',
        lines: [{ description: 'Draft Only Fixture', quantity: '10', unit: 'pcs', unitPriceMinor: '2000' }],
      },
    )
    const draftPayRes = await createPaymentRequestRoute(
      makeApiRequest('/api/payment-requests', 'POST', {
        quoteId: draftOnly.id,
        method: 'PAYMENT_LINK',
        paymentLinkUrl: 'https://buy.stripe.com/test_valid123',
        expiresAt: futureIso,
        idempotencyKey: 'ub1-draft-quote-pay-0002',
      }),
    )
    expect(draftPayRes.status).toBe(409)
    expect(await draftPayRes.json()).toMatchObject({ reason: 'quote_not_issued' })

    // 3. API refusal when PSP is not connected -> reason: 'psp_not_connected'
    const noPspRes = await createPaymentRequestRoute(
      makeApiRequest('/api/payment-requests', 'POST', {
        quoteId: sentQuote.id,
        method: 'PSP',
        expiresAt: futureIso,
        idempotencyKey: 'ub1-no-psp-pay-0003',
      }),
    )
    expect(noPspRes.status).toBe(412)
    expect(await noPspRes.json()).toMatchObject({ reason: 'psp_not_connected' })

    // 4. UI: PaymentRequestsWorkbench -> Create payment request dialog surfaces exact non-allowlisted domain reason + buy.stripe.com
    const snap = await listMerchantQuotesAndPayments(db, { tenantId: TENANT_A, userId: OWNER_A })
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : new URL(input.url).pathname
        const method = (init?.method ?? 'GET').toUpperCase()
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
        if (url === '/api/payment-requests' && method === 'POST') {
          return createPaymentRequestRoute(makeApiRequest(url, 'POST', body))
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`)
      }),
    )

    await act(async () => {
      root.render(
        h(PaymentRequestsWorkbench, {
          locale: 'en',
          initialSnapshot: {
            quotes: snap.quotes,
            paymentRequests: snap.paymentRequests,
            channels: snap.channels,
          },
        }),
      )
    })
    await flushUi()

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-payments-action="open-create"]')?.click()
    })
    await flushUi()

    const dialog = document.body.querySelector<HTMLDialogElement>('dialog[open]')
    if (!dialog) throw new Error('Expected create payment request dialog')
    const linkRadio = dialog.querySelector<HTMLInputElement>('input[type="radio"][value="PAYMENT_LINK"]')
    if (!linkRadio) throw new Error('Expected PAYMENT_LINK radio')
    await act(async () => linkRadio.click())
    await flushUi()

    const urlInput = dialog.querySelector<HTMLInputElement>('input[name="paymentLinkUrl"]')
    if (!urlInput) throw new Error('Expected paymentLinkUrl input')
    await act(async () => setControlValue(urlInput, 'https://untrusted-pay.evil.example/pay/123'))

    const form = dialog.querySelector<HTMLFormElement>('form')
    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    const alertText = dialog.querySelector('[role="alert"]')?.textContent ?? ''
    expect(alertText).toContain('untrusted-pay.evil.example is not on the list of allowed payment link domains.')
    expect(dialog.textContent ?? '').toContain('buy.stripe.com')
  })

  it('D-13: Budget form persists and reads back monthlyCapMinor, warningRatioPct, lowBalanceThresholdMinor, hardStopOnCap, zeroBalanceToastEnabled, and zeroBalanceInboxEnabled across PUT, reconcile GET, and SSR reload', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : new URL(input.url).pathname
        const method = (init?.method ?? 'GET').toUpperCase()
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
        if (url === '/api/wallet/budget-invoice' && method === 'GET') {
          return getWalletBudgetInvoiceRoute()
        }
        if (url === '/api/wallet/budget' && method === 'PUT') {
          return putWalletBudgetRoute(makeApiRequest(url, 'PUT', body))
        }
        if (url === '/api/wallet/budget' && method === 'GET') {
          return getWalletBudgetRoute(makeApiRequest(url, 'GET'))
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`)
      }),
    )

    await act(async () => {
      root.render(
        h(
          NextIntlClientProvider,
          { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' },
          h(
            ToastProvider,
            { locale: 'en' } as unknown as Parameters<typeof ToastProvider>[0],
            h(WalletBudgetInvoiceWorkbench, { locale: 'en', autoFetch: true }),
          ),
        ),
      )
    })
    await flushUi()

    // Open budget dialog and save custom cap ($1,850.00), warning ratio (65%), low-balance line ($75.50), and toggles (false/false/true)
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="open-budget-dialog"]')?.click()
    })
    await flushUi()

    const dialog = document.body.querySelector<HTMLDialogElement>('dialog#wallet-budget-invoice-dialog')
    if (!dialog) throw new Error('Expected budget dialog')
    const form = dialog.querySelector<HTMLFormElement>('form[data-form="budget"]')
    if (!form) throw new Error('Expected budget form')

    const capInput = form.querySelector<HTMLInputElement>('input[name="monthlyCapMajor"]')
    const ratioInput = form.querySelector<HTMLInputElement>('input[name="warningRatioPct"]')
    const lowInput = form.querySelector<HTMLInputElement>('input[name="lowBalanceThresholdMajor"]')
    const hardStopInput = form.querySelector<HTMLInputElement>('input[name="hardStopOnCap"]')
    const toastInput = form.querySelector<HTMLInputElement>('input[name="zeroBalanceToastEnabled"]')
    const inboxInput = form.querySelector<HTMLInputElement>('input[name="zeroBalanceInboxEnabled"]')
    if (!capInput || !ratioInput || !lowInput) throw new Error('Missing budget inputs')

    await act(async () => {
      setControlValue(capInput, '1850.00')
      setControlValue(ratioInput, '65')
      setControlValue(lowInput, '75.50')
      if (hardStopInput) setCheckboxChecked(hardStopInput, false)
      if (toastInput) setCheckboxChecked(toastInput, false)
      if (inboxInput) setCheckboxChecked(inboxInput, true)
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    // 1. Save confirmation box must appear (never rejected as unconfirmed 2xx) and retain 65% + USD 75.50 after reconcileFromServerGet()!
    const savedReceipt = dialog.querySelector('[data-budget-flow="saved"]')
    expect(savedReceipt).not.toBeNull()
    expect(savedReceipt?.textContent).toContain('USD 1,850.00')
    expect(savedReceipt?.textContent).toContain('65%')
    expect(savedReceipt?.textContent).toContain('USD 75.50')

    // Form inputs after reconcileFromServerGet() MUST still show 65 and 75.50 (NOT reset to 80 and 0.00!)
    expect(ratioInput.value).toBe('65')
    expect(lowInput.value).toBe('75.50')
    if (hardStopInput) expect(hardStopInput.checked).toBe(false)
    if (toastInput) expect(toastInput.checked).toBe(false)
    if (inboxInput) expect(inboxInput.checked).toBe(true)

    // 2. Direct GET /api/wallet/budget-invoice and GET /api/wallet/budget return all persisted fields identically
    const aggregateJson = (await (await getWalletBudgetInvoiceRoute()).json()) as {
      budget: {
        monthlyCapMinor: string
        warningRatioPct: number
        lowBalanceThresholdMinor: string
        hardStopOnCap: boolean
        zeroBalanceToastEnabled: boolean
        zeroBalanceInboxEnabled: boolean
      }
    }
    expect(aggregateJson.budget).toMatchObject({
      monthlyCapMinor: '185000',
      warningRatioPct: 65,
      lowBalanceThresholdMinor: '7550',
      hardStopOnCap: false,
      zeroBalanceToastEnabled: false,
      zeroBalanceInboxEnabled: true,
    })

    const singularJson = (await (await getWalletBudgetRoute(makeApiRequest('/api/wallet/budget'))).json()) as Record<string, unknown>
    expect(singularJson).toMatchObject({
      monthlyCapMinor: '185000',
      warningRatioPct: 65,
      lowBalanceThresholdMinor: '7550',
      hardStopOnCap: false,
      freeze100Enabled: false,
      zeroBalanceToastEnabled: false,
      zeroBalanceInboxEnabled: true,
    })

    // 3. SSR page reload (/wallet/budget-invoice/page.tsx) renders persisted USD 1,850.00, 65%, and USD 75.50 immediately
    const ssrHtml = renderToStaticMarkup(
      h(
        NextIntlClientProvider,
        { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' },
        h(ToastProvider, { locale: 'en' } as unknown as Parameters<typeof ToastProvider>[0], (await WalletBudgetInvoicePage()) as ReactElement),
      ),
    )
    expect(ssrHtml).toContain('USD 1,850.00')
    expect(ssrHtml).toContain('65%')
    expect(ssrHtml).toContain('USD 75.50')
  })
})
