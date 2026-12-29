// Batch 40 review: a stored quote full of zero-width marks must not keep the server busy, and a long unit stays in its column.
import type { Db } from '@platform/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createMerchantQuoteDraft } from '@/server/merchant-quotes-payments'
import { renderMerchantQuotePdf } from '@/server/quote-pdf'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = { tenantId: '', userId: '' }
let tdb: TestDb
let db: Db

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const t = await tx.query<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('worst', 'Worst', 'Worst', 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    )
    const u = await tx.query<{ id: string }>(
      `INSERT INTO user_account (email, display_name, email_verified_at) VALUES ('owner@worst.test', 'Owner', now()) RETURNING id`,
    )
    who.tenantId = t.rows[0]?.id ?? ''
    who.userId = u.rows[0]?.id ?? ''
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [who.tenantId, who.userId])
  })
}, 180_000)
afterAll(() => tdb?.close())

async function pdfOf(input: Record<string, unknown>) {
  const session = who as unknown as AdminSession
  const draft = await createMerchantQuoteDraft(db, session, { currency: 'USD', ...input } as never)
  const started = performance.now()
  const bytes = Buffer.from((await renderMerchantQuotePdf(db, session, draft.id, 'quote')).bytes)
  return { raw: bytes.toString('latin1'), ms: performance.now() - started }
}

describe('b40 quote PDF limits', () => {
  it('draws 50 descriptions of 2000 zero-width marks in linear time, on lines of bounded length', async () => {
    const marks = '\u0301'.repeat(2000)
    const { raw, ms } = await pdfOf({
      lines: Array.from({ length: 50 }, () => ({ description: marks, quantity: '1', unitPriceMinor: '100' })),
      notes: '\u0301'.repeat(5000),
    })
    // measuring the line again for each character took over a minute here
    expect(ms).toBeLessThan(10_000)
    const lengths = [...raw.matchAll(/<([0-9A-F]+)> Tj/g)].map((m) => (m[1]?.length ?? 0) / 4)
    expect(Math.max(...lengths)).toBeLessThanOrEqual(500)
    expect(lengths.reduce((a, b) => a + b, 0)).toBe(50 * 2000 + 5000)
  }, 600_000)

  it('keeps a long unit out of the description column', async () => {
    const { raw } = await pdfOf({ lines: [{ description: 'Lamp', quantity: '12500', unit: 'cartons of twenty pieces each', unitPriceMinor: '100' }] })
    const shown = [...raw.matchAll(/BT ([\d.]+) ([\d.]+) Td \/F1 10 Tf \(([^)]*)\) Tj/g)].map((m) => ({ x: Number(m[1]), text: m[3] ?? '' }))
    const unit = shown.filter((s) => /12500|cartons|twenty|pieces|each/.test(s.text))
    expect(unit.length).toBeGreaterThan(1)
    for (const part of unit) expect(part.x).toBeGreaterThanOrEqual(264)
    expect(unit.map((s) => s.text).join(' ')).toBe('12500 cartons of twenty pieces each')
  })
})
