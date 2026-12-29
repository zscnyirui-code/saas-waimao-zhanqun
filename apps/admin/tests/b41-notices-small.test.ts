// Batch 41 browser walk: the return route is not a bare dash, notices say what happened, a freight line has no unit of
// its own and an amount beyond the limit is refused readably. Real handlers, migrations and `admin` entry.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { POST as createQuote } from '@/app/api/merchant/quotes/route'
import { GET as inbox } from '@/app/api/notifications/route'
import { GET as refunds } from '@/app/api/wallet/refunds/route'
import copy from '@/components/ui/notification-drawer-messages.en.json'
import zhCopy from '@/components/ui/notification-drawer-messages.zh-CN.json'
import { parseNotificationsPayload, toNotificationViewItems } from '@/components/ui/notification-drawer-model'
import { loadWalletOverview } from '@/server/wallet-overview'

const ORIGIN = 'https://admin.neutral-host.test'
const owner = { tenantId: randomUUID(), userId: randomUUID() }
const staff = randomUUID()
const approved = randomUUID()
const refused = randomUUID()
let tdb: TestDb

const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T & Record<string, unknown>>(text, params)).rows
  })

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb()
  who.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  await sql(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, 'b41-n', 'Acme', 'Acme', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [owner.tenantId],
  )
  await sql(
    `INSERT INTO user_account (id, email, display_name, preferred_locale) VALUES ($1, 'o@b41.test', 'Owner', 'en'), ($2, 's@b41.test', 'Staff', 'en')`,
    [owner.userId, staff],
  )
  await sql(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'FINANCE_OPS')`, [staff])
  await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [owner.tenantId, owner.userId])
  await sql(`INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'USD')`, [owner.tenantId])
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(`SELECT set_config('app.staff_id', $1, true)`, [staff])
    await tx.query(`INSERT INTO topup (tenant_id, currency, method, amount_minor) VALUES ($1, 'USD', 'MANUAL', 100000)`, [owner.tenantId])
    await tx.query(`UPDATE topup SET status = 'CREDITED', bank_reference = 'IN-B41', credited_by = $1`, [staff])
  })
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
})

const notices = async (locale: 'en' | 'zh-CN') => {
  who.session = owner
  const res = await inbox()
  expect(res.status).toBe(200)
  const messages = locale === 'en' ? copy : zhCopy
  return toNotificationViewItems(parseNotificationsPayload(await res.json())?.items ?? [], messages as typeof copy, locale)
}

const emit = (event: string, key: string, payload: Record<string, unknown>) =>
  sql(`SELECT a6_emit($1::uuid, $2, $3, $4::jsonb, '{}'::text[], $5::uuid)`, [owner.tenantId, event, key, JSON.stringify(payload), owner.userId])

describe('batch 41 small points', () => {
  it('does not show a dash as the way a refund is returned', async () => {
    who.session = owner
    const res = await refunds()
    expect(res.status).toBe(200)
    const body = (await res.json()) as { refundQuote: { originalChannelDisplay: string } }
    expect(body.refundQuote.originalChannelDisplay).toBe('')
  })

  it('says which security event and which refund decision', async () => {
    await emit('security.alert', 'b41:device', { kind: 'new_device' })
    await emit('security.alert', 'b41:method', { kind: 'sign_in_method', event: 'removed' })
    await emit('security.alert', 'b41:recovery', { kind: 'account_recovery', reference: 'T-1' })
    await sql(
      `INSERT INTO refund_request (id, tenant_id, currency, requested_micros, status, approved_micros, requested_by)
       VALUES ($1, $2, 'USD', 200000000, 'REQUESTED', NULL, $3),
              ($4, $2, 'USD', 100000000, 'REQUESTED', NULL, $3)`,
      [approved, owner.tenantId, owner.userId, refused],
    )
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`SELECT set_config('app.staff_id', $1, true)`, [staff])
      await tx.query(
        `UPDATE refund_request SET status = 'APPROVED', route = 'SAME_NAME_BANK_ACCOUNT', approved_micros = 150000000, fee_minor = 0, payout_minor = 15000, decided_by = $2, decided_at = now() WHERE id = $1`,
        [approved, staff],
      )
      await tx.query(
        `UPDATE refund_request SET status = 'REJECTED', decision_note = 'Compensation credit only.', decided_by = $2, decided_at = now() WHERE id = $1`,
        [refused, staff],
      )
    })
    await emit('refund_request.decided', 'b41:approved', { request_id: approved, result: 'APPROVED' })
    await emit('refund_request.decided', 'b41:refused', { request_id: refused, result: 'REJECTED' })

    const en = (await notices('en')).map((n) => `${n.title} | ${n.body ?? ''}`)
    expect(en).toContain('Security alert | Your account was signed in on a new device or browser')
    expect(en).toContain('Security alert | A sign-in method (authenticator or passkey) was removed from your account')
    expect(en.some((t) => t.startsWith('Security alert | A request to recover'))).toBe(true)
    expect(en.some((t) => t.startsWith('Refund request approved | ') && t.includes('USD 150.00'))).toBe(true)
    expect(en.some((t) => t.startsWith('Refund request refused | ') && t.includes('Compensation credit only.'))).toBe(true)

    const zh = (await notices('zh-CN')).map((n) => `${n.title} | ${n.body ?? ''}`)
    expect(zh).toContain('安全提醒 | 你的账号在一台新设备或新浏览器上登录')
    expect(zh.some((t) => t.startsWith('退款申请已通过 | ') && t.includes('USD 150.00'))).toBe(true)
    expect(zh.some((t) => t.startsWith('退款申请未通过 | '))).toBe(true)
  })

  const draft = async (lines: unknown[]) => {
    who.session = owner
    return createQuote(
      new Request(`${ORIGIN}/api/merchant/quotes`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ currency: 'USD', lines }),
      }),
    )
  }

  it('gives a freight line no unit of pieces', async () => {
    const res = await draft([
      { description: 'Panel', quantity: '2', unitPriceMinor: '100' },
      { kind: 'SHIPPING', description: 'Freight', quantity: '1', unitPriceMinor: '500' },
    ])
    expect(res.status).toBe(201)
    const rows = await sql<{ kind: string; unit: string | null }>('SELECT kind, unit FROM quote_line WHERE tenant_id = $1 ORDER BY position', [owner.tenantId])
    expect(rows.map((r) => [r.kind, r.unit])).toEqual([
      ['ITEM', 'pcs'],
      ['SHIPPING', null],
    ])
  })

  it('refuses an amount beyond the limit as a validation problem', async () => {
    const res = await draft([{ description: 'Panel', quantity: '123456789.125', unitPriceMinor: '99999999999' }])
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ code: 'validation_failed', reason: 'amount_too_large' })
  })

  it('names money back after a failed transfer as a returned refund, not an adjustment', async () => {
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`SELECT set_config('app.staff_id', $1, true)`, [staff])
      // approving the request already took the money from the wallet
      const debit = await tx.query<{ id: string }>(`SELECT id FROM wallet_ledger WHERE tenant_id = $1 AND refund_request_id = $2`, [owner.tenantId, approved])
      await tx.query(
        `INSERT INTO wallet_ledger (tenant_id, currency, kind, amount_micros, reverses_entry_id, reason, staff_id, idempotency_key)
         VALUES ($1, 'USD', 'ADJUSTMENT', 150000000, $2, 'returned', $3, 'b41-ledger-return-0001')`,
        [owner.tenantId, debit.rows[0]?.id, staff],
      )
    })
    const overview = await loadWalletOverview(owner as never)
    expect(overview?.entries.map((e) => e.kind)).toEqual(['REFUND_RETURNED', 'REFUND', 'TOPUP'])
  })

  it('names the transferred amount and the fee when a fee was kept', async () => {
    const id = randomUUID()
    await sql(`INSERT INTO refund_request (id, tenant_id, currency, requested_micros, requested_by) VALUES ($1, $2, 'USD', 80000000, $3)`, [
      id,
      owner.tenantId,
      owner.userId,
    ])
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`SELECT set_config('app.staff_id', $1, true)`, [staff])
      await tx.query(
        `UPDATE refund_request SET status = 'APPROVED', route = 'SAME_NAME_BANK_ACCOUNT', approved_micros = 70000000, fee_minor = 250, payout_minor = 6750, decided_by = $2, decided_at = now() WHERE id = $1`,
        [id, staff],
      )
    })
    await emit('refund_request.decided', 'b41:fee', { request_id: id, result: 'APPROVED' })

    const en = (await notices('en')).map((n) => n.body ?? '')
    expect(en).toContain('Approved: USD 70.00. Fee kept: USD 2.50. Our finance staff will transfer USD 67.50 to you by hand.')
    const zh = (await notices('zh-CN')).map((n) => n.body ?? '')
    expect(zh.some((b) => b.includes('手续费 USD 2.50') && b.includes('USD 67.50'))).toBe(true)
  })
})
