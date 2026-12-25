// @vitest-environment happy-dom
// /wallet/refund-invoice-sample: an account with two-factor on can file the unused-balance refund from this page.
// Real page component, real refunds route handlers, real migrations and TOTP factor on PGlite.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import {
  computeMerchantTotpCodeAt,
  confirmMerchantTotpFactorInDb,
  enrollMerchantTotpFactorInDb,
} from '../../../packages/db-repositories/src/merchant-auth-pg.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession, requireSession: currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

import { GET, POST } from '@/app/api/wallet/refunds/route'
import { WalletRefundInvoiceWorkbench } from '@/app/wallet/refund-invoice-sample/wallet-refund-invoice-workbench'
import { totpEnv } from '@/server/auth'

const ORIGIN = 'https://admin.zhanqun.test'
const uid = (n: number) => `a5180000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: uid(1), userId: uid(11) }
const B = { tenantId: uid(2), userId: uid(21) }

describe('refund request on /wallet/refund-invoice-sample with two-factor', () => {
  let tdb: TestDb
  let secret = ''
  let root: Root
  const host = document.createElement('div')
  const posted: Array<{ status: number; code: string | null }> = []

  beforeAll(async () => {
    tdb = await createTestDb()
    process.env.DATABASE_URL = 'postgresql://local-pglite/test'
    process.env.SESSION_SECRET = 'test-only-session-material-0123456789'
    await tdb.admin.exec(`
      BEGIN;
      SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${A.tenantId}', 'refund-a', 'Refund A', '甲', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ('${B.tenantId}', 'refund-b', 'Refund B', '乙', 'SG', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name) VALUES ('${A.userId}', 'a@refund.test', 'A'), ('${B.userId}', 'b@refund.test', 'B');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${A.tenantId}', '${A.userId}', 'OWNER', 'ACTIVE'), ('${B.tenantId}', '${B.userId}', 'OWNER', 'ACTIVE');
      INSERT INTO wallet (tenant_id, currency, created_by) VALUES ('${A.tenantId}', 'USD', '${A.userId}'), ('${B.tenantId}', 'USD', '${B.userId}');
      INSERT INTO topup (id, tenant_id, currency, method, amount_minor, slip_storage_key, created_by) VALUES
        ('${uid(201)}', '${A.tenantId}', 'USD', 'MANUAL', 10000, 'wallets/a/slip.pdf', '${A.userId}'),
        ('${uid(202)}', '${B.tenantId}', 'USD', 'MANUAL', 5000, 'wallets/b/slip.pdf', '${B.userId}');
      INSERT INTO staff_account (user_id, role) VALUES ('${A.userId}', 'PLATFORM_ADMIN');
      UPDATE topup SET status = 'CREDITED', bank_reference = 'REF-A', credited_by = '${A.userId}' WHERE id = '${uid(201)}';
      UPDATE topup SET status = 'CREDITED', bank_reference = 'REF-B', credited_by = '${A.userId}' WHERE id = '${uid(202)}';
      COMMIT;
    `)
    const db = createEntryDb(tdb.appDriver, 'admin')
    getDb.mockResolvedValue(db)
    currentSession.mockResolvedValue(A)
    const env = totpEnv()
    const factor = await enrollMerchantTotpFactorInDb(db, { userId: A.userId, accountEmail: 'a@refund.test', env })
    secret = factor.base32Key
    await confirmMerchantTotpFactorInDb(db, { userId: A.userId, code: computeMerchantTotpCodeAt(secret, Date.now() - 30_000), env })

    // the page's own requests go to the real handlers
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit = {}) => {
      if ((init.method ?? 'GET') === 'GET') return GET()
      const sent = new Map(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]))
      sent.set('origin', ORIGIN)
      const request = new Request(`${ORIGIN}/api/wallet/refunds`, { method: 'POST', body: init.body as string })
      // the browser adds Origin itself; this DOM drops it from a script-built Request, so the headers are handed over as sent
      Object.defineProperty(request, 'headers', { value: { get: (name: string) => sent.get(name.toLowerCase()) ?? null } })
      const res = await POST(request)
      posted.push({ status: res.status, code: sent.get('x-step-up-code') ?? null })
      return res
    })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    document.body.append(host)
  }, 180_000)

  afterAll(async () => {
    act(() => root?.unmount())
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  const refunds = async () => {
    await tdb.admin.exec('BEGIN; SET LOCAL ROLE app_platform;')
    const res = await tdb.admin.query<{ tenant_id: string; requested_micros: string }>(
      'SELECT tenant_id, requested_micros::text AS requested_micros FROM refund_request',
    )
    await tdb.admin.exec('COMMIT;')
    return res.rows
  }
  const q = (selector: string) => host.querySelector<HTMLElement>(selector) ?? document.querySelector<HTMLElement>(selector)
  const found = async (selector: string) => {
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(q(selector)).not.toBeNull()
    }, 15_000)
    return q(selector) as HTMLElement
  }
  const click = async (element: HTMLElement) => act(async () => element.click())
  const sendWithCode = async (code: string) => {
    await click(await found('[data-action="confirm-submit-refund"]'))
    const input = (await found('input[name="totpCode"]')) as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, code)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => input.closest('form')?.requestSubmit())
  }

  it('refuses a wrong code with no row, then stores the request with the right one, only for this workspace', async () => {
    await act(async () => {
      root = createRoot(host)
      root.render(createElement(WalletRefundInvoiceWorkbench, { locale: 'en' }))
    })
    await click(await found('[data-action="open-refund-dialog"]'))

    await sendWithCode(computeMerchantTotpCodeAt(secret, Date.now() - 600_000))
    const error = await found('[data-refund-submit-error]')
    expect(error.textContent).toContain('authenticator code was not accepted')
    expect(posted.map((p) => p.status)).toEqual([401])
    expect(await refunds()).toEqual([])

    await sendWithCode(computeMerchantTotpCodeAt(secret, Date.now()))
    await vi.waitFor(async () => expect(posted.map((p) => p.status)).toEqual([401, 201]), 15_000)
    expect(await refunds()).toEqual([{ tenant_id: A.tenantId, requested_micros: '100000000' }])
    // the page lists it without a reload, and again after one
    expect((await found('[data-own-request-status="REQUESTED"]')).textContent).toBe('Waiting for review')
    act(() => root.unmount())
    root = createRoot(host)
    await act(async () => root.render(createElement(WalletRefundInvoiceWorkbench, { locale: 'en' })))
    const row = await found('[data-own-request^="RFD-"]')
    expect(row.textContent).toContain('USD 100.00')

    currentSession.mockResolvedValue(B)
    const other = (await (await GET()).json()) as { stepUpRequired: boolean; refundQuote: { canSubmitRefund: boolean } }
    expect(other).toMatchObject({ stepUpRequired: false, refundQuote: { canSubmitRefund: true } })
  })

  it('lets an account without two-factor submit with no code field', async () => {
    currentSession.mockResolvedValue(B)
    await act(async () => root.render(createElement(WalletRefundInvoiceWorkbench, { key: 'b', locale: 'en' })))
    await click(await found('[data-action="open-refund-dialog"]'))
    await click(await found('[data-action="confirm-submit-refund"]'))
    await vi.waitFor(async () => expect(posted.at(-1)).toEqual({ status: 201, code: null }), 15_000)
    expect(q('input[name="totpCode"]')).toBeNull()
    expect((await refunds()).map((r) => r.tenant_id).sort()).toEqual([A.tenantId, B.tenantId])
  })
})
