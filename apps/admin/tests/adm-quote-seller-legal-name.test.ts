// The seller on a quote is the company's saved legal name, not the workspace name typed at signup.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { readPublicQuoteByTokenInDb } from '../../../packages/db-repositories/src/public-quote-read.ts'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { PUT as saveProfile } from '@/app/api/company/profile/route'
import { POST as sendQuote } from '@/app/api/merchant/quotes/[quoteId]/send/route'
import { createMerchantQuoteDraft } from '@/server/merchant-quotes-payments'
import { renderMerchantQuotePdf } from '@/server/quote-pdf'

const ORIGIN = 'https://admin.neutral-host.test'

describe('seller legal name on quotes', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  const a = { tenantId: '', userId: '' }
  const b = { tenantId: '', userId: '' }

  const request = (method: string, url: string, body: unknown) =>
    new Request(`${ORIGIN}${url}`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const save = async (who: typeof a, companyName: string) => {
    ctx.session = who
    const res = await saveProfile(
      request('PUT', '/api/company/profile', { companyName, registeredAddress: '1 Port Road', employeeCount: 20, foundedYear: 2010 }),
    )
    expect(res.status).toBe(200)
  }
  const draft = async (who: typeof a) =>
    (await createMerchantQuoteDraft(db, who, { currency: 'USD', lines: [{ description: 'Lamp', quantity: '10', unitPriceMinor: '100' }] })).id
  const send = async (who: typeof a, quoteId: string) => {
    ctx.session = who
    const res = await sendQuote(request('POST', `/api/merchant/quotes/${quoteId}/send`, {}), { params: Promise.resolve({ quoteId }) })
    expect(res.status).toBe(200)
    return String(((await res.json()) as { buyerViewToken: string }).buyerViewToken)
  }
  const buyerSees = async (who: typeof a, token: string) =>
    (await readPublicQuoteByTokenInDb(createEntryDb(tdb.appDriver, 'edge'), { tenantId: who.tenantId }, token)).sellerLegalName
  const pdf = async (who: typeof a, quoteId: string) => Buffer.from((await renderMerchantQuotePdf(db, who, quoteId, 'quote')).bytes).toString('latin1')

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('SESSION_SECRET', 'test-only-seller-name-secret-0123456789')
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [who, slug] of [
        [a, 'seller-a'],
        [b, 'seller-b'],
      ] as const) {
        const t = await tx.query<{ id: string }>(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $2, $2, 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
          [slug, `Workspace ${slug}`],
        )
        const u = await tx.query<{ id: string }>(`INSERT INTO user_account (email, display_name, email_verified_at) VALUES ($1, 'Owner', now()) RETURNING id`, [
          `owner@${slug}.test`,
        ])
        who.tenantId = t.rows[0]?.id ?? ''
        who.userId = u.rows[0]?.id ?? ''
        await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [who.tenantId, who.userId])
      }
    })
  }, 180_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('keeps the workspace name while no company name is saved', async () => {
    const id = await draft(b)
    expect(await pdf(b, id)).toContain('Workspace seller-b')
    expect(await buyerSees(b, await send(b, id))).toBe('Workspace seller-b')
  })

  it('shows and freezes the saved company name, per workspace, and leaves sent quotes alone', async () => {
    await save(a, 'Ningbo Harbor Lighting Co., Ltd.')
    const id = await draft(a)
    expect(await pdf(a, id)).toContain('Ningbo Harbor Lighting Co., Ltd.')
    const token = await send(a, id)
    expect(await buyerSees(a, token)).toBe('Ningbo Harbor Lighting Co., Ltd.')

    await save(a, 'Renamed Lighting Ltd.')
    expect(await buyerSees(a, token)).toBe('Ningbo Harbor Lighting Co., Ltd.')
    expect(await pdf(a, id)).toContain('Ningbo Harbor Lighting Co., Ltd.')

    // B saved nothing: A's profile never reaches B's quote.
    const other = await draft(b)
    expect(await pdf(b, other)).not.toContain('Lighting')
  })

  it('takes a name stored in another language only', async () => {
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO company_profile (tenant_id, legal_names) VALUES ($1, '{"vi":"Cong ty Den Bien"}'::jsonb)
         ON CONFLICT (tenant_id) DO UPDATE SET legal_names = EXCLUDED.legal_names`,
        [b.tenantId],
      )
    })
    const id = await draft(b)
    expect(await pdf(b, id)).toContain('Cong ty Den Bien')
  })

  it('writes the registered Chinese name into an English document, with its letters inside the file', async () => {
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`UPDATE company_profile SET legal_names = '{"en":"Northgate Lighting","zh-CN":"北门(深圳)灯饰有限公司"}'::jsonb WHERE tenant_id = $1`, [
        b.tenantId,
      ])
    })
    const id = await draft(b)
    const name = Buffer.from('北', 'utf16le').swap16().toString('hex').toUpperCase()
    const file = await pdf(b, id)
    expect(file).toContain('(Seller: Northgate Lighting \\()')
    expect(file).toContain(`<${name}`)
    expect(file).toContain('/FontFile2')
    expect(await buyerSees(b, await send(b, id))).toBe('Northgate Lighting (北门(深圳)灯饰有限公司)')
    expect(await pdf(b, id)).toContain(`<${name}`)
  })
})
