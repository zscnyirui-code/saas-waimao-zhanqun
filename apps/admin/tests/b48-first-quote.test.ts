// Batch 48: a new merchant learns why payment details are not ready and from when; a full payment is called that.
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { shownPaymentLabel } from '@/lib/payment-label'
import { payoutReadyText } from '@/lib/payout-ready'
import { createMerchantQuoteDraft } from '@/server/merchant-quotes-payments'
import { readMerchantQuoteEditorSnapshot } from '@/server/quote-editor-server'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

let tdb: TestDb
let db: Db

async function workspace(slug: string) {
  return tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const t = await tx.query<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
      [slug],
    )
    const tenantId = t.rows[0]?.id ?? ''
    const member = async (role: string) => {
      const u = await tx.query<{ id: string }>(`INSERT INTO user_account (email, display_name, email_verified_at) VALUES ($1, $2, now()) RETURNING id`, [
        `${role}@${slug}.test`,
        role,
      ])
      const userId = u.rows[0]?.id ?? ''
      await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenantId, userId, role])
      return { tenantId, userId } as unknown as AdminSession
    }
    return { tenantId, owner: await member('OWNER'), sales: await member('SALES') }
  })
}

/** An account just added: it waits its 24 hours. */
async function pendingAccount(session: AdminSession, currency: string) {
  const id = randomUUID()
  await tdb.admin.transaction(async (tx) => {
    // the guard wants the member's own screen; it is lifted for this one insert
    await tx.query('ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard')
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
                                   status, created_by, created_mfa_at, created_at, cooling_off_until)
       VALUES ($1::uuid, $2, 'Holder', 'Bank', 'CN', $3, '0001', decode(repeat('b2', 40), 'hex'), sha256(convert_to($1::text, 'UTF8')),
               'PENDING', $4::uuid, now(), now(), now() + interval '24 hours')`,
      [id, session.tenantId, currency, session.userId],
    )
    await tx.query('RESET ROLE')
    await tx.query('ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard')
  })
}

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
}, 180_000)
afterAll(() => tdb?.close())

describe('b48 payment details before sending', () => {
  it('says when the account of this currency can be turned on, to owner and sales, from this workspace only', async () => {
    const [mine, other] = [await workspace('first'), await workspace('second')]
    const draft = await createMerchantQuoteDraft(db, mine.owner, { currency: 'USD', lines: [{ description: 'Lamp', quantity: '1', unitPriceMinor: '100' }] })
    const read = async (session: AdminSession) => await readMerchantQuoteEditorSnapshot(db, session, draft.id)
    await pendingAccount(other.owner, 'USD')
    await pendingAccount(mine.owner, 'EUR')
    expect(await read(mine.owner)).toMatchObject({ bankGap: 'none', bankReadyAtIso: null })
    await pendingAccount(mine.owner, 'USD')
    for (const session of [mine.owner, mine.sales]) {
      const snapshot = await read(session)
      const hours = (Date.parse(snapshot.bankReadyAtIso ?? '') - Date.now()) / 3_600_000
      expect(hours).toBeGreaterThan(23)
      expect(hours).toBeLessThanOrEqual(24)
    }
    await expect(read(other.owner)).rejects.toMatchObject({ code: 'not_found' })
  }, 120_000)

  it('words the wait, the finished wait and no account at all', () => {
    const now = Date.parse('2026-12-29T00:00:00Z')
    expect(payoutReadyText('en', 'USD', '2026-12-30T05:06:00.000Z', now)).toBe(
      'A USD account is in its 24-hour waiting period and can be turned on from 2026-12-30 05:06 UTC.',
    )
    expect(payoutReadyText('en', 'USD', '2026-12-28T00:00:00.000Z', now)).toContain('turn it on under Settings > Payments')
    expect(payoutReadyText('en', 'USD', null, now)).toContain('can be turned on 24 hours after you add it')
    expect(payoutReadyText('zh-CN', 'USD', '2026-12-30T05:06:00.000Z', now)).toContain('2026-12-30 05:06 UTC')
  })

  it('calls a whole-amount payment a full payment and leaves every other label alone', () => {
    expect(shownPaymentLabel('100% Order Settlement', 'en')).toBe('Full payment')
    expect(shownPaymentLabel('100% Order Settlement', 'zh-CN')).toBe('全款')
    expect(shownPaymentLabel('30% deposit', 'en')).toBe('30% deposit')
  })
})
