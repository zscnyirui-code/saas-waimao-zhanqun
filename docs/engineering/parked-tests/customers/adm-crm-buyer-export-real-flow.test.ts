// D4-08: exporting a buyer hands over all their data, not only the contact row: every inquiry in full, the replies,
// quotes, deals and notes. Real route handler, migrations, authenticator check and `admin` database entry.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import {
  computeMerchantTotpCodeAt,
  confirmMerchantTotpFactorInDb,
  enrollMerchantTotpFactorInDb,
} from '../../../packages/db-repositories/src/merchant-auth-pg.ts'

type Member = { tenantId: string; userId: string }
const ctx = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { POST as privacyRequest } from '@/app/api/crm/contacts/[contactId]/privacy-requests/route'
import { totpEnv } from '@/server/auth'

const ORIGIN = 'https://admin.neutral-host.test'
const LONG_MESSAGE = `Need 500 panels. ${'Details follow. '.repeat(20)}Deliver to Hamburg.`

describe('D4-08 buyer data export', () => {
  let tdb: TestDb
  let a: Member
  let admin: Member
  let b: Member
  let buyer = ''

  const file = (who: Member, action: 'export' | 'erase', verificationCode: string) => {
    ctx.session = who
    return privacyRequest(
      new Request(`${ORIGIN}/api/crm/contacts/${buyer}/privacy-requests`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ action, verificationCode }),
      }),
      { params: Promise.resolve({ contactId: buyer }) },
    )
  }
  /** Turns on the authenticator for a member and returns a code that is valid now. */
  async function authenticator(userId: string) {
    const db = createEntryDb(tdb.appDriver, 'admin')
    const { base32Key } = await enrollMerchantTotpFactorInDb(db, { userId, accountEmail: `${userId}@t.test`, env: totpEnv() })
    await confirmMerchantTotpFactorInDb(db, { userId, code: computeMerchantTotpCodeAt(base32Key, Date.now() - 30_000), env: totpEnv() })
    return computeMerchantTotpCodeAt(base32Key)
  }

  beforeAll(async () => {
    vi.stubEnv('SESSION_SECRET', 'test-only-session-material-0123456789')
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const id = async (sql: string, p: unknown[]) => ((await tx.query<{ id: string }>(sql, p)).rows[0] as { id: string }).id
      const tenant = (slug: string) =>
        id(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
          [slug],
        )
      const member = async (tenantId: string, name: string, role: string) => {
        const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`${name}@t.test`])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
        return { tenantId, userId }
      }
      const contact = (tenantId: string, name: string, email: string) =>
        id('INSERT INTO contact (tenant_id, name, email) VALUES ($1, $2, $3) RETURNING id', [tenantId, name, email])
      const inquiry = (tenantId: string, contactId: string, message: string, key: string) =>
        id(
          `INSERT INTO inquiry (tenant_id, contact_id, channel, buyer_name, buyer_email, message, idempotency_key)
           VALUES ($1, $2, 'EMAIL', 'Buyer', 'buyer@x.test', $3, $4) RETURNING id`,
          [tenantId, contactId, message, `idem-export-${key}`],
        )
      const acme = await tenant('acme')
      const other = await tenant('other')
      a = await member(acme, 'owner-a', 'OWNER')
      admin = await member(acme, 'admin-a', 'ADMIN')
      b = await member(other, 'owner-b', 'OWNER')
      buyer = await contact(acme, 'Clara', 'clara@zeta.test')
      const inquiryId = await inquiry(acme, buyer, LONG_MESSAGE, 'long-inquiry')
      // More than one screen of history
      for (let n = 1; n <= 24; n++) await inquiry(acme, buyer, `Follow-up question #${n}.`, `follow-up-${n}`)
      await inquiry(acme, await contact(acme, 'Noor', 'noor@beta.test'), 'Neighbour secret', 'neighbour')
      await inquiry(other, await contact(other, 'Clara', 'clara@zeta.test'), 'Other workspace secret', 'outsider')

      await tx.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [acme, a.userId])
      const draftId = await id(
        `INSERT INTO reply_draft (tenant_id, inquiry_id, author_type, language, subject, body, created_by)
         VALUES ($1, $2, 'USER', 'en', 'Re: panels', 'We can ship in 4 weeks', $3) RETURNING id`,
        [acme, inquiryId, a.userId],
      )
      await tx.query("UPDATE reply_draft SET status = 'SENT', sent_via = 'COPY', sent_by = $2 WHERE id = $1", [draftId, a.userId])
      // As the quote pages create it: linked to the inquiry, contact_id left empty.
      const quoteId = await id("INSERT INTO quote (tenant_id, kind, currency, inquiry_id) VALUES ($1, 'QUOTE', 'USD', $2) RETURNING id", [acme, inquiryId])
      await tx.query(
        "INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source) VALUES ($1, $2, 'Panel', 1, 120000, 'MANUAL')",
        [acme, quoteId],
      )
      await tx.query("INSERT INTO deal (tenant_id, title, contact_id) VALUES ($1, 'Hamburg panels', $2)", [acme, buyer])
      await tx.query("INSERT INTO activity (tenant_id, kind, contact_id, note, actor_type, actor_id) VALUES ($1, 'NOTE', $2, 'Prefers calls', 'USER', $3)", [
        acme,
        buyer,
        a.userId,
      ])
    })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('hands over every record of the buyer, and of nobody else', async () => {
    const res = await file(a, 'export', await authenticator(a.userId))
    expect(res.status).toBe(201)
    const body = (await res.json()) as { action: string; file?: Record<string, unknown[]> }
    expect(body.action).toBe('export')
    expect(body.file).toMatchObject({ contact: { name: 'Clara', email: 'clara@zeta.test' } })
    const { file: data = {} } = body
    expect(data.inquiries).toHaveLength(25)
    const text = JSON.stringify(data)
    // The whole message, not a preview
    expect(text).toContain('Deliver to Hamburg.')
    expect(text).toContain('Follow-up question #1.')
    expect(data.replies).toEqual([expect.objectContaining({ subject: 'Re: panels', body: 'We can ship in 4 weeks' })])
    expect(data.quotes).toEqual([expect.objectContaining({ currency: 'USD', totalMinor: '120000' })])
    expect(data.deals).toEqual([expect.objectContaining({ title: 'Hamburg panels' })])
    expect(data.notes).toEqual([expect.objectContaining({ note: 'Prefers calls' })])
    expect(text).not.toMatch(/Neighbour secret|Other workspace secret|noor@beta\.test/)
  })

  it('gives no data without a valid code, to another workspace, or for an erasure', async () => {
    const code = await authenticator(admin.userId)
    const wrong = await file(admin, 'export', code === '000000' ? '111111' : '000000')
    expect(wrong.status).toBe(401)
    const wrongBody = await wrong.json()
    expect(wrongBody).toMatchObject({ code: 'unauthenticated' })
    expect(wrongBody).not.toHaveProperty('file')
    const outside = await file(b, 'export', '123456')
    expect(outside.status).toBe(404)
    const outsideBody = await outside.json()
    expect(outsideBody).toMatchObject({ code: 'not_found' })
    expect(outsideBody).not.toHaveProperty('file')
    const erase = await file(admin, 'erase', code)
    expect(erase.status).toBe(201)
    expect(await erase.json()).not.toHaveProperty('file')
  })
})
