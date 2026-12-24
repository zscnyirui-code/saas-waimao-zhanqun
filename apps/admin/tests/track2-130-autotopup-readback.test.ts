import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@/components/ui/toast-viewport'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as getAutoTopup, PUT as putAutoTopup } from '../src/app/api/wallet/auto-topup/route'
import { GET as getBudgetInvoice } from '../src/app/api/wallet/budget-invoice/route'
import {
  normalizeWalletBudgetInvoiceSnapshot,
  parseAutoTopupSaveConfirmation,
  parseWalletBudgetInvoiceApiResponse,
} from '../src/app/wallet/budget-invoice/wallet-budget-invoice-model'

import { WalletBudgetInvoiceWorkbench } from '../src/app/wallet/budget-invoice/wallet-budget-invoice-workbench'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const id = (n: number) => `a5300000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: id(1), userId: id(11) }
const B = { tenantId: id(2), userId: id(21) }
const C = { tenantId: id(3), userId: id(31) }
const ORIGIN = 'https://merchant.example.test'
const req = (body: Record<string, unknown>) =>
  new Request(ORIGIN + '/api/wallet/auto-topup', { method: 'PUT', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })

describe('Track 2 #130 authoritative auto-topup settings', () => {
  let fx: TestDb
  let db: Db
  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
    db = createEntryDb(fx.appDriver, 'admin')
    await fx.admin.exec(`
      BEGIN;
      SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${A.tenantId}', 'auto-a', 'Auto A', 'A', 'SG', 'lighting', '1.0', 'ACTIVE'),
        ('${B.tenantId}', 'auto-b', 'Auto B', 'B', 'SG', 'lighting', '1.0', 'ACTIVE'),
        ('${C.tenantId}', 'auto-c', 'Auto C', 'C', 'SG', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name) VALUES
        ('${A.userId}', 'a@auto.example', 'A'), ('${B.userId}', 'b@auto.example', 'B'), ('${C.userId}', 'c@auto.example', 'C');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${A.tenantId}', '${A.userId}', 'OWNER', 'ACTIVE'), ('${B.tenantId}', '${B.userId}', 'OWNER', 'ACTIVE'), ('${C.tenantId}', '${C.userId}', 'OWNER', 'ACTIVE');
      INSERT INTO wallet (tenant_id, currency, created_by) VALUES
        ('${A.tenantId}', 'USD', '${A.userId}'), ('${B.tenantId}', 'USD', '${B.userId}');
      -- Synthetic existing history only; no payment provider or live credit.
      INSERT INTO topup (tenant_id, currency, method, amount_minor, is_auto, provider, provider_payment_id, created_by)
      VALUES ('${A.tenantId}', 'USD', 'ONLINE', 55, true, 'fixture', 't2-130-a', '${A.userId}'),
             ('${B.tenantId}', 'USD', 'ONLINE', 77, true, 'fixture', 't2-130-b', '${B.userId}');
      UPDATE topup SET status='CREDITED' WHERE provider='fixture';
      COMMIT;
    `)
    getDb.mockResolvedValue(db)
  }, 180_000)
  afterAll(() => fx?.close())

  it('PUT and aggregate GET reload exact persisted values, proof of save and current credited usage for independent tenants', async () => {
    const values = [
      { session: A, trigger: 321, amount: 1234, cap: 5678, used: 55 },
      { session: B, trigger: 789, amount: 2468, cap: 7777, used: 77 },
    ]
    const saves = new Map<string, { autoTopupId: string; updatedAt: string }>()
    for (const v of values) {
      currentSession.mockResolvedValue(v.session)
      const submitted = { enabled: false, triggerBelowMinor: BigInt(v.trigger), rechargeAmountMinor: BigInt(v.amount), monthlyAutoCapMinor: BigInt(v.cap) }
      const saved = await putAutoTopup(req({ enabled: false, triggerBelowMinor: v.trigger, rechargeAmountMinor: v.amount, monthlyAutoCapMinor: v.cap }))
      expect(saved.status).toBe(200)
      const body = await saved.json()
      saves.set(v.session.tenantId, { autoTopupId: body.autoTopupId, updatedAt: body.updatedAt })
      expect(parseAutoTopupSaveConfirmation({ status: saved.status, rawBody: body, submitted }).confirmed).toBe(true)
    }
    for (const v of values) {
      currentSession.mockResolvedValue(v.session)
      const res = await getBudgetInvoice()
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.pspConnected).toBe(false)
      const save = saves.get(v.session.tenantId)
      if (!save) throw new Error('Missing saved receipt')
      expect(body.autoTopup).toMatchObject(save)
      expect(body.autoTopup).toMatchObject({
        enabled: false,
        triggerBelowMinor: String(v.trigger),
        rechargeAmountMinor: String(v.amount),
        monthlyAutoCapMinor: String(v.cap),
        monthAutoTopupUsedMinor: String(v.used),
      })
      const standalone = await getAutoTopup(new Request(ORIGIN + '/api/wallet/auto-topup'))
      expect(standalone.status).toBe(200)
      expect(await standalone.json()).toMatchObject(body.autoTopup)
      const model = parseWalletBudgetInvoiceApiResponse(body)
      expect(model?.autoTopup).toMatchObject({
        enabled: false,
        triggerBelowMinor: BigInt(v.trigger),
        rechargeAmountMinor: BigInt(v.amount),
        monthlyAutoCapMinor: BigInt(v.cap),
        monthAutoTopupUsedMinor: BigInt(v.used),
      })
      expect(model?.autoTopup.updatedAt).toBe(body.autoTopup.updatedAt)
      const toastProps = { locale: 'en', children: h(WalletBudgetInvoiceWorkbench, { locale: 'en', autoFetch: false, initialSnapshot: body }) }
      const html = renderToStaticMarkup(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' }, h(ToastProvider, toastProps)))
      const card = html.split('data-card="auto-topup"')[1]?.split('</section>')[0] ?? ''
      for (const minor of [v.trigger, v.amount, v.cap]) expect(card).toContain(`USD ${(minor / 100).toFixed(2)}`)
      expect(card).not.toContain('USD 500.00')
      expect(card).toContain('data-psp-guard="auto-topup-disabled"')
      expect(await (await getBudgetInvoice()).json()).toEqual(body)
      const stored = await db.asTenant({ ...v.session, actor: 'MEMBER', readOnly: true }, (tx) =>
        tx.query(
          'SELECT auto_topup_threshold_micros::text AS threshold, auto_topup_amount_minor::text AS amount, auto_topup_monthly_cap_minor::text AS cap FROM wallet WHERE tenant_id=$1',
          [v.session.tenantId],
        ),
      )
      expect(stored.rows).toEqual([{ threshold: String(v.trigger * 10000), amount: String(v.amount), cap: String(v.cap) }])
    }
    currentSession.mockResolvedValue(C)
    const unopened = await (await getBudgetInvoice()).json()
    expect(unopened.autoTopup).toMatchObject({
      walletOpened: false,
      enabled: false,
      triggerBelowMinor: '0',
      rechargeAmountMinor: '0',
      monthlyAutoCapMinor: '0',
      monthAutoTopupUsedMinor: '0',
    })
  })

  it('does not invent auto-topup values for missing or explicitly zero fields', () => {
    const expected = { triggerBelowMinor: 0n, rechargeAmountMinor: 0n, monthlyAutoCapMinor: 0n }
    expect(normalizeWalletBudgetInvoiceSnapshot().autoTopup).toMatchObject(expected)
    expect(normalizeWalletBudgetInvoiceSnapshot({ apiConnected: true }).autoTopup).toMatchObject(expected)
    expect(
      parseWalletBudgetInvoiceApiResponse({ autoTopup: { triggerBelowMinor: '0', rechargeAmountMinor: '0', monthlyAutoCapMinor: '0' } })?.autoTopup,
    ).toMatchObject(expected)
  })
})
