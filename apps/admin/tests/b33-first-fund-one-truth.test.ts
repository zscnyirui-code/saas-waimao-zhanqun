// @vitest-environment happy-dom
// Batch 33 lane T: /onboarding/first-fund and /wallet/transfer tell one truth about where to pay, and its form keeps the slip.

import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), db: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: () => mocks.session(), requireSession: () => mocks.session() }))
vi.mock('@/server/db', () => ({ getDb: () => mocks.db() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push() {}, refresh() {} }), usePathname: () => '/onboarding/first-fund' }))

import { GET as getFirstFund, POST as lockCurrency } from '@/app/api/wallet/first-fund/route'
import { OnboardingFirstFundWorkbench } from '@/app/onboarding/first-fund/first-fund-workbench'
import { WalletGovernancePanel } from '@/app/wallet/transfer/wallet-governance-panel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const STAFF = '00000000-0000-4000-8000-000000000000'
const ORIGIN = 'https://merchant.example.test'

function lock(): Request {
  const request = new Request(`${ORIGIN}/api/wallet/first-fund`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ currency: 'USD' }),
  })
  const get = request.headers.get.bind(request.headers)
  vi.spyOn(request.headers, 'get').mockImplementation((name: string) => (name.toLowerCase() === 'origin' ? ORIGIN : get(name)))
  return request
}

describe('b33 first-fund after the currency lock', () => {
  let tdb: TestDb

  beforeAll(async () => {
    tdb = await createTestDb()
    const actor = await tdb.db.asPlatform({ staffId: STAFF, reason: 'b33 first-fund fixtures' }, async (tx) => {
      const one = async (sql: string, args: unknown[] = []) => (await tx.query<Record<string, string>>(sql, args)).rows[0] ?? {}
      const pack = await one('SELECT pack_code, version FROM pack_version LIMIT 1')
      const tenant = await one(
        "INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ('b33-ff','b33-ff','b33-ff','SG',$1,$2,'ACTIVE') RETURNING id::text AS id",
        [pack.pack_code, pack.version],
      )
      const user = await one("INSERT INTO user_account (email, display_name) VALUES ('b33-ff@example.test','owner') RETURNING id::text AS id")
      await tx.query("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1::uuid,$2::uuid,'OWNER','ACTIVE')", [tenant.id, user.id])
      await tx.query(
        "INSERT INTO platform_receiving_account (account_name, bank_name, account_number, swift_bic, currency, updated_by) VALUES ('Platform Sdn Bhd','Test Bank','5140 1234 5678','MBBEMYKL','USD',$1::uuid)",
        [user.id],
      )
      return { tenantId: tenant.id as string, userId: user.id as string }
    })
    mocks.session.mockResolvedValue(actor)
    mocks.db.mockResolvedValue(tdb.db)
  }, 180_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('returns the platform account before the lock and the workspace code after it', async () => {
    const before = await (await getFirstFund()).json()
    expect(before.beneficiaryAccount).toMatchObject({ bankName: 'Test Bank', accountNumberMasked: '5140 1234 5678', memoCode: null })
    expect((await lockCurrency(lock())).status).toBe(200)
    const after = await (await getFirstFund()).json()
    expect(after.beneficiaryAccount.memoCode).toMatch(/^[A-Z0-9]{6,16}$/)
  })

  it('shows them on the page, and its form sends the slip bytes', async () => {
    const sent: Record<string, string>[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: { body?: string }) => {
        if (input === '/api/wallet/first-fund') return getFirstFund()
        if (input === '/api/wallet/transfers') {
          sent.push(JSON.parse(init?.body ?? '{}'))
          return new Response(JSON.stringify({ reason: 'virus_found' }), { status: 422 })
        }
        return new Response('{}', { status: 503 })
      }),
    )
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    await act(async () => {
      const page = h(OnboardingFirstFundWorkbench, { locale: 'en', initialCurrency: 'USD' })
      root.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' } as never, page))
      await new Promise((resolve) => setTimeout(resolve, 100))
    })
    const code = (await (await getFirstFund()).json()).beneficiaryAccount.memoCode as string
    const card = host.querySelector('[data-first-fund-card="bank-transfer"]')
    expect(card?.textContent).toContain('Test Bank')
    expect(card?.textContent).toContain(code)
    expect(card?.textContent).not.toMatch(/not uploaded|is assigning/)

    const field = (name: string) => host.querySelector(`input[data-transfer-input="${name}"]`) as HTMLInputElement
    const type = (name: string, value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field(name), value)
      field(name).dispatchEvent(new Event('input', { bubbles: true }))
    }
    Object.defineProperty(field('slip-file'), 'files', {
      value: [new File(['%PDF-1.7 slip'], 'wire.pdf', { type: 'application/pdf' })],
      configurable: true,
    })
    await act(async () => {
      type('amount', '120.00')
      type('payer-name', 'QA Payer Ltd')
      type('remittance-ref', 'B33-FF-1')
      field('slip-file').dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => {
      ;(host.querySelector('button[data-transfer-action="submit"]') as HTMLButtonElement).click()
      await new Promise((resolve) => setTimeout(resolve, 100))
    })
    expect(Buffer.from(sent[0]?.fileContentBase64 ?? '', 'base64').toString()).toBe('%PDF-1.7 slip')
    expect(card?.querySelector('[data-transfer-alert="virus"]')).not.toBeNull()
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  })

  it('fills the amount a link names and remembers the way back', () => {
    const html = renderToStaticMarkup(h(WalletGovernancePanel, { locale: 'en', walletCurrency: 'USD', liveApiEnabled: true, initialAmountMinor: 30000 }))
    expect(html).toContain('value="300.00"')
    expect(html).toContain('/onboarding/first-fund?from=wallet-transfer')
  })
})
