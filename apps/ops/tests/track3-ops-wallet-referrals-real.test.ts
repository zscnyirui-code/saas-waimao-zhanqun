// @vitest-environment happy-dom
// Track 3 real PostgreSQL + SSR + DOM integration suite for OPS:/referrals and OPS:/wallet-metering:
// 1. OPS:/referrals verifies staff_account role in PostgreSQL (fixing FINANCE_OPS with legacy role=OPS_READONLY and rejecting downgraded staff / QA sessions);
// 2. OPS:/referrals filters by ?merchant=, localizes English legal_name without CJK/UUID leakage, and renders per-referrer accrued/paid/pending (USD micros + wallet currency) and payout FX rate versions;
// 3. OPS:/wallet-metering propagates session.staffRole (preventing REVIEWER -> OPS_RISK write escalation) and URL searchParams (?periodMonth=&keyword=), localizes BankTopupPanel merchant names in English, and live-reloads workbench balances upon bank transfer confirmation.

import { randomBytes } from 'node:crypto'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { accrueReferralSharesInTx, bindReferralAtSignupInTx, payoutReferralCreditsInTx } from '../../../packages/db-repositories/src/referral.ts'
import { GET as walletSnapshotGet } from '../src/app/api/ops/wallet-metering/route'
import { POST as confirmBankTopupPost } from '../src/app/api/ops/wallet-metering/topups/[topupRef]/confirm/route'
import { GET as listBankTopupsGet } from '../src/app/api/ops/wallet-metering/topups/route'
import { setReferralShareRateAction } from '../src/app/referrals/actions'
import OpsReferralsPage from '../src/app/referrals/page'
import OpsWalletMeteringPage from '../src/app/wallet-metering/page'
import { OPS_SESSION_COOKIE, type OpsStaffSession, signOpsSession } from '../src/server/staff-session'

const ORIGIN = 'https://ops.track3.example.test'
const SYSTEM_STAFF = '00000000-0000-4000-8000-000000000000'
const STAFF_FINANCE = 'f9000000-0000-4000-8000-000000000101'
const STAFF_DOWNGRADED = 'f9000000-0000-4000-8000-000000000102'
const STAFF_REVIEWER = 'f9000000-0000-4000-8000-000000000103'
const STAFF_OPERATIONS = 'f9000000-0000-4000-8000-000000000104'
const QA_SESSION_ID = 'f9000000-0000-4000-8000-000000000199'

const REFERRER_MYR = 'a9000000-0000-4000-8000-000000000201'
const REFERRER_USD = 'a9000000-0000-4000-8000-000000000202'
const REFERRED_MYR = 'a9000000-0000-4000-8000-000000000203'
const REFERRED_USD = 'a9000000-0000-4000-8000-000000000204'

const PRICE_LIST_ID = 'b9000000-0000-4000-8000-000000000301'
const PRICE_ITEM_ID = 'b9000000-0000-4000-8000-000000000302'

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const CJK_RE = /[\u4e00-\u9fff]/

const { dbMock, cookieRef, localeRef, redirectMock, revalidatePathMock } = vi.hoisted(() => ({
  dbMock: vi.fn(),
  cookieRef: { value: '' },
  localeRef: { value: 'en' as 'en' | 'zh-CN' },
  redirectMock: vi.fn((target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`)
  }),
  revalidatePathMock: vi.fn(),
}))

vi.mock('@/server/db', () => ({ getOpsDb: dbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (name === OPS_SESSION_COOKIE && cookieRef.value ? { name, value: cookieRef.value } : undefined),
  }),
}))
vi.mock('next/navigation', () => ({
  redirect: redirectMock,
  usePathname: () => '/wallet-metering',
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}))
vi.mock('next/cache', () => ({ revalidatePath: revalidatePathMock }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => localeRef.value,
  getTranslations: async () => (k: string) => (k === 'common.skipToContent' ? (localeRef.value === 'en' ? 'Skip to content' : '跳到正文') : k),
}))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

const signingHex = randomBytes(32).toString('hex')
const gateRuntimeValue = randomBytes(12).toString('hex')
let tdb: TestDb
let fxEffectiveDateIso = ''
let myrReferrerCode = ''
let usdReferrerCode = ''

async function setCookieSession(overrides: Partial<OpsStaffSession> & Pick<OpsStaffSession, 'staffId' | 'email' | 'role'>) {
  const now = Math.floor(Date.now() / 1000)
  cookieRef.value = await signOpsSession(
    {
      mfaVerified: true,
      iat: now - 10,
      exp: now + 600,
      ...overrides,
    },
    signingHex,
  )
}

function incomingPost(path: string, body: unknown): Request {
  const headers = new Headers({ 'content-type': 'application/json' })
  headers.set('origin', ORIGIN)
  const req = new Request(`${ORIGIN}${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
  Object.defineProperty(req, 'headers', { value: headers })
  return req
}

function setFieldValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('ACCESS_GATE_PASSWORD', gateRuntimeValue)
  vi.stubEnv('OPS_SESSION_SECRET', signingHex)
  vi.stubEnv('OPS_QA_READONLY_SESSION_ENABLED', '1')
  vi.stubEnv('OPS_QA_READONLY_EMAIL', 'reviewer@track3.test')
  vi.stubEnv('OPS_QA_READONLY_TENANT_IDS', REFERRED_MYR)

  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const entryDb = createEntryDb(tdb.appDriver, 'ops')
  dbMock.mockResolvedValue(entryDb)

  await entryDb.asPlatform({ staffId: SYSTEM_STAFF, reason: 'track3 referrals wallet seed' }, async (tx) => {
    const staffRows = [
      [STAFF_FINANCE, 'finance@track3.test', 'FINANCE_OPS'],
      [STAFF_DOWNGRADED, 'ops.now.support@track3.test', 'SUPPORT'],
      [STAFF_REVIEWER, 'reviewer@track3.test', 'REVIEWER'],
      [STAFF_OPERATIONS, 'operations@track3.test', 'OPERATIONS'],
    ] as const
    for (const [id, email, role] of staffRows) {
      await tx.query('INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ($1, $2, $2, now())', [id, email])
      await tx.query('INSERT INTO staff_account (user_id, role) VALUES ($1, $2)', [id, role])
    }

    await tx.query(
      "INSERT INTO session (id, user_id, app, token_hash, login_method, mfa_verified_at, idle_expires_at, expires_at) VALUES ($1::uuid, $2::uuid, 'OPS', decode(repeat('ab', 32), 'hex'), 'EMAIL_CODE', now(), now() + interval '1 hour', now() + interval '1 hour')",
      [QA_SESSION_ID, STAFF_REVIEWER],
    )

    const tenants = [
      [REFERRER_MYR, 'penang-gears', 'Penang Precision Gears Sdn Bhd', '槟城精密齿轮有限公司'],
      [REFERRER_USD, 'johor-optics', 'Johor Marine Optics Co., Ltd.', '柔佛船舶光学有限公司'],
      [REFERRED_MYR, 'selangor-valves', 'Selangor Valve Works Sdn Bhd', '雪兰莪阀门厂'],
      [REFERRED_USD, 'melaka-cables', 'Melaka Solar Cables Sdn Bhd', '马六甲光伏线缆'],
    ] as const
    for (const [id, slug, legalName, zhName] of tenants) {
      await tx.query(
        "INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ($1, $2, $3, $4, 'MY', 'lighting', '1.0', 'ACTIVE')",
        [id, slug, legalName, zhName],
      )
    }

    await tx.query("INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'MYR'), ($2, 'USD'), ($3, 'USD'), ($4, 'USD')", [
      REFERRER_MYR,
      REFERRER_USD,
      REFERRED_MYR,
      REFERRED_USD,
    ])

    const codeRows = await tx.query<{ tenant_id: string; code: string }>(
      'SELECT tenant_id::text AS tenant_id, code FROM referral_code WHERE tenant_id = ANY($1::uuid[])',
      [[REFERRER_MYR, REFERRER_USD]],
    )
    myrReferrerCode = codeRows.rows.find((r) => r.tenant_id === REFERRER_MYR)?.code ?? ''
    usdReferrerCode = codeRows.rows.find((r) => r.tenant_id === REFERRER_USD)?.code ?? ''
    expect(myrReferrerCode).toMatch(/^[0-9A-F]{8}$/)
    expect(usdReferrerCode).toMatch(/^[0-9A-F]{8}$/)

    const bind1 = await bindReferralAtSignupInTx(tx, { referredTenantId: REFERRED_MYR, code: myrReferrerCode })
    const bind2 = await bindReferralAtSignupInTx(tx, { referredTenantId: REFERRED_USD, code: usdReferrerCode })
    expect(bind1.ok).toBe(true)
    expect(bind2.ok).toBe(true)

    const fxRes = await tx.query<{ d: Date | string }>(
      "INSERT INTO fx_rate (effective_date, quote_currency, rate, source) VALUES ((now() AT TIME ZONE 'UTC')::date, 'MYR', 4.45000000, 'BNM') RETURNING effective_date AS d",
    )
    const rawDate = fxRes.rows[0]?.d
    fxEffectiveDateIso = rawDate instanceof Date ? rawDate.toISOString().slice(0, 10) : String(rawDate).slice(0, 10)

    // the system account credits no money (R-046): the finance colleague does
    await tx.query("SELECT set_config('app.staff_id', $1, true)", [STAFF_FINANCE])
    for (const [tid, refCode] of [
      [REFERRED_MYR, 'SEED-WIRE-001'],
      [REFERRED_USD, 'SEED-WIRE-002'],
    ] as const) {
      const tp = await tx.query<{ id: string }>(
        "INSERT INTO topup (tenant_id, currency, method, amount_minor, note) VALUES ($1, 'USD', 'MANUAL', 50000, 'seed') RETURNING id::text AS id",
        [tid],
      )
      await tx.query("UPDATE topup SET status = 'CREDITED', bank_reference = $2, credited_by = $3 WHERE id = $1::uuid", [
        tp.rows[0]?.id,
        refCode,
        STAFF_FINANCE,
      ])
    }
    await tx.query("SELECT set_config('app.staff_id', $1, true)", [SYSTEM_STAFF])

    await tx.query('INSERT INTO price_list (id, version, markup_bps, effective_from) VALUES ($1, 9101, 2500, now())', [PRICE_LIST_ID])
    await tx.query(
      "INSERT INTO price_item (id, price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros) VALUES ($1, $2, 2500, 'THIRD_PARTY', 'kyb_verify_unit', 'COUNT', 'KYB_CHECK', 10000000, 12500000)",
      [PRICE_ITEM_ID, PRICE_LIST_ID],
    )
    await tx.query("UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = $2 WHERE id = $1", [PRICE_LIST_ID, SYSTEM_STAFF])

    await tx.query(
      "INSERT INTO usage_charge (tenant_id, currency, idempotency_key, charge_kind, task_key, price_list_id, price_item_id, quantity, cost_micros, markup_bps, price_micros, amount_micros) VALUES ($1, 'USD', 'ref-usage-myr-1', 'THIRD_PARTY', 'kyb.verify', $3, $4, 4, 40000000, 2500, 50000000, 50000000), ($2, 'USD', 'ref-usage-usd-1', 'THIRD_PARTY', 'kyb.verify', $3, $4, 2, 20000000, 2500, 25000000, 25000000)",
      [REFERRED_MYR, REFERRED_USD, PRICE_LIST_ID, PRICE_ITEM_ID],
    )
    const firstAccrual = await accrueReferralSharesInTx(tx)
    expect(firstAccrual.accrued).toBe(2)

    const paid = await payoutReferralCreditsInTx(tx, { staffId: SYSTEM_STAFF })
    expect(paid.payouts).toHaveLength(2)

    await tx.query(
      "INSERT INTO usage_charge (tenant_id, currency, idempotency_key, charge_kind, task_key, price_list_id, price_item_id, quantity, cost_micros, markup_bps, price_micros, amount_micros) VALUES ($1, 'USD', 'ref-usage-myr-2', 'THIRD_PARTY', 'kyb.verify', $2, $3, 2, 20000000, 2500, 25000000, 25000000)",
      [REFERRED_MYR, PRICE_LIST_ID, PRICE_ITEM_ID],
    )
    const secondAccrual = await accrueReferralSharesInTx(tx)
    expect(secondAccrual.accrued).toBe(1)

    await tx.query("INSERT INTO topup (tenant_id, currency, method, amount_minor, note) VALUES ($1, 'USD', 'MANUAL', 32000, 'OCBC wire slip 7781')", [
      REFERRER_USD,
    ])
  })
}, 180_000)

afterEach(() => {
  vi.unstubAllGlobals()
  redirectMock.mockClear()
  revalidatePathMock.mockClear()
  localeRef.value = 'en'
})

afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
})

describe('Track 3 · OPS:/referrals real PostgreSQL RBAC, merchant filter, referrer pending share & FX rate versions', () => {
  it('verifies PostgreSQL staff_account roles (allowing FINANCE_OPS even with legacy OPS_READONLY cookie, blocking downgraded staff and QA sessions)', async () => {
    await setCookieSession({
      staffId: STAFF_FINANCE,
      email: 'finance@track3.test',
      role: 'OPS_READONLY',
    })
    const htmlFinance = renderToStaticMarkup(await OpsReferralsPage({}))
    expect(htmlFinance).toContain('id="referral-rate-percent"')
    expect(htmlFinance).not.toContain('Your role can only view this page')

    const fd = new FormData()
    fd.set('percent', '25')
    fd.set('reason', 'Approved Q1 partner share rate')
    await expect(setReferralShareRateAction(fd)).rejects.toThrow('NEXT_REDIRECT:/referrals?status=saved')

    await setCookieSession({
      staffId: STAFF_DOWNGRADED,
      email: 'ops.now.support@track3.test',
      role: 'OPS_SUPER_ADMIN',
    })
    const htmlDowngraded = renderToStaticMarkup(await OpsReferralsPage({}))
    expect(htmlDowngraded).not.toContain('id="referral-rate-percent"')
    expect(htmlDowngraded).toContain('Your role can only view this page')

    const fdForbidden = new FormData()
    fdForbidden.set('percent', '30')
    fdForbidden.set('reason', 'Attempted write with stale elevated cookie')
    await expect(setReferralShareRateAction(fdForbidden)).rejects.toThrow('NEXT_REDIRECT:/referrals?status=forbidden')

    await setCookieSession({
      staffId: STAFF_REVIEWER,
      email: 'reviewer@track3.test',
      role: 'OPS_RISK',
      staffRole: 'REVIEWER',
      sessionId: QA_SESSION_ID,
      qaTenantIds: [REFERRED_MYR],
    })
    const htmlQa = renderToStaticMarkup(await OpsReferralsPage({}))
    expect(htmlQa).toContain('role="alert"')
    expect(htmlQa).not.toContain('Penang Precision Gears Sdn Bhd')
    expect(htmlQa).not.toContain(myrReferrerCode)
    await expect(setReferralShareRateAction(fdForbidden)).rejects.toThrow('NEXT_REDIRECT:/referrals?status=forbidden')
  })

  it('renders per-referrer accrued/paid/pending in USD micros & wallet currency, payout FX rate versions, merchant filter, and English zero-CJK/zero-UUID HTML', async () => {
    await setCookieSession({
      staffId: STAFF_FINANCE,
      email: 'finance@track3.test',
      role: 'OPS_READONLY',
      staffRole: 'FINANCE_OPS',
    })
    localeRef.value = 'en'

    const htmlEn = renderToStaticMarkup(await OpsReferralsPage({}))
    expect(htmlEn).toContain('Penang Precision Gears Sdn Bhd')
    expect(htmlEn).toContain('Selangor Valve Works Sdn Bhd')
    expect(htmlEn).toContain('Johor Marine Optics Co., Ltd.')
    expect(htmlEn).toContain('Melaka Solar Cables Sdn Bhd')
    expect(htmlEn).toContain('data-referrer-share-summary=""')
    expect(htmlEn).toContain('data-referral-payouts-ledger=""')
    expect(htmlEn).toContain('MYR 8.90')
    expect(htmlEn).toContain(`${fxEffectiveDateIso} · 1 USD = 4.45 MYR (BNM)`)
    expect(htmlEn).toContain('USD 1:1 (no FX conversion)')
    expect(htmlEn).toContain('USD micros')
    expect(htmlEn).not.toMatch(CJK_RE)
    expect(htmlEn).not.toMatch(RAW_UUID_RE)

    const htmlFiltered = renderToStaticMarkup(
      await OpsReferralsPage({
        searchParams: Promise.resolve({ merchant: 'Selangor' }),
      }),
    )
    expect(htmlFiltered).toContain('Penang Precision Gears Sdn Bhd')
    expect(htmlFiltered).toContain('Selangor Valve Works Sdn Bhd')
    expect(htmlFiltered).not.toContain('Johor Marine Optics Co., Ltd.')
    expect(htmlFiltered).not.toContain('Melaka Solar Cables Sdn Bhd')
    expect(htmlFiltered).toContain('href="/referrals"')

    // slug 不在页面显示的商户名里：服务端按 slug 筛出的推荐关系必须照样列出
    const htmlBySlug = renderToStaticMarkup(await OpsReferralsPage({ searchParams: Promise.resolve({ merchant: 'selangor-valves' }) }))
    expect(htmlBySlug).toContain('Selangor Valve Works Sdn Bhd')
    expect(htmlBySlug).not.toContain('No referral relationships match')
  })
})

describe('Track 3 · OPS:/wallet-metering REVIEWER RBAC guard, URL filter hydration, English top-up localization, and live balance sync', () => {
  it('enforces read-only UI for REVIEWER sessions mapped to legacy role OPS_RISK and hydrates URL ?periodMonth=&keyword= filters', async () => {
    await setCookieSession({
      staffId: STAFF_REVIEWER,
      email: 'reviewer@track3.test',
      role: 'OPS_RISK',
      staffRole: 'REVIEWER',
    })
    localeRef.value = 'en'

    const requestedUrls: string[] = []
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const u = String(url)
        requestedUrls.push(u)
        if (u.startsWith('/api/ops/wallet-metering/topups')) return listBankTopupsGet()
        if (u.startsWith('/api/ops/wallet-metering')) return walletSnapshotGet()
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }),
    )

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      const element = await OpsWalletMeteringPage({
        searchParams: Promise.resolve({ periodMonth: '2026-12', keyword: 'Johor' }),
      })
      await act(async () => {
        root.render(element)
      })
      await vi.waitFor(() => expect(host.querySelector('[data-readonly-guard="true"]')).not.toBeNull(), { timeout: 10_000 })

      expect(host.querySelector('form[data-wallet-adjustment-form]')).toBeNull()
      expect(host.querySelector('[data-bank-topup] form')).toBeNull()
      expect(requestedUrls.some((u) => u.includes('periodMonth=2026-12') && u.includes('keyword=Johor'))).toBe(true)
      const topupPanel = host.querySelector<HTMLElement>('[data-bank-topup-panel]')
      expect(topupPanel?.textContent ?? '').toContain('Johor Marine Optics Co., Ltd.')
      expect(topupPanel?.textContent ?? '').not.toMatch(CJK_RE)
      expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
    } finally {
      await act(async () => root.unmount())
      host.remove()
    }
  })

  it('confirms a pending bank transfer in BankTopupPanel and live-refreshes WalletMeteringWorkbench balance without page reload loss', async () => {
    await setCookieSession({
      staffId: STAFF_FINANCE,
      email: 'finance@track3.test',
      role: 'OPS_READONLY',
      staffRole: 'FINANCE_OPS',
    })
    localeRef.value = 'en'

    let snapshotFetchCount = 0
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const u = String(url)
        if (u.startsWith('/api/ops/wallet-metering/topups/') && u.endsWith('/confirm') && init?.method === 'POST') {
          const topupRef = u.split('/').at(-2) ?? ''
          return confirmBankTopupPost(incomingPost(u, JSON.parse(String(init.body))), { params: Promise.resolve({ topupRef }) })
        }
        if (u.startsWith('/api/ops/wallet-metering/topups')) return listBankTopupsGet()
        if (u.startsWith('/api/ops/wallet-metering')) {
          snapshotFetchCount += 1
          return walletSnapshotGet()
        }
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }),
    )

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      const element = await OpsWalletMeteringPage({})
      await act(async () => {
        root.render(element)
      })
      await vi.waitFor(() => expect(host.querySelector('[data-bank-topup] form')).not.toBeNull(), { timeout: 10_000 })

      const topupArticle = host.querySelector<HTMLElement>('[data-bank-topup]')
      if (!topupArticle) throw new Error('expected pending bank topup article')
      for (const inputName of ['bankReference', 'amount', 'reason']) {
        const input = topupArticle.querySelector<HTMLInputElement>(`input[name="${inputName}"]`)
        expect(input?.id).toBeTruthy()
        expect(topupArticle.querySelector(`label[for="${input?.id}"]`)).not.toBeNull()
      }

      const form = topupArticle.querySelector<HTMLFormElement>('form')
      if (!form) throw new Error('expected topup form')
      const beforeSnapshotCount = snapshotFetchCount

      await act(async () => {
        const refField = form.querySelector<HTMLInputElement>('input[name="bankReference"]')
        const reasonField = form.querySelector<HTMLInputElement>('input[name="reason"]')
        if (!refField || !reasonField) throw new Error('expected topup inputs')
        setFieldValue(refField, 'OCBC-WIRE-20261224-7781')
        setFieldValue(reasonField, 'Verified against OCBC USD statement')
      })
      await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })

      await vi.waitFor(() => expect(host.querySelector('[data-bank-topup]')).toBeNull(), { timeout: 10_000 })
      await vi.waitFor(() => expect(snapshotFetchCount).toBeGreaterThan(beforeSnapshotCount), { timeout: 10_000 })
      await vi.waitFor(() => expect(host.textContent ?? '').toContain('USD 321.00'), { timeout: 10_000 })
      const topupPanel = host.querySelector<HTMLElement>('[data-bank-topup-panel]')
      expect(topupPanel?.textContent ?? '').not.toMatch(CJK_RE)
      expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
    } finally {
      await act(async () => root.unmount())
      host.remove()
    }
  })
})
