// Batch 45: a line description taller than the page continues on the next one, so nothing the merchant wrote is lost.
import { writeFileSync } from 'node:fs'
import type { Db } from '@platform/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createMerchantQuoteDraft } from '@/server/merchant-quotes-payments'
import { renderMerchantQuotePdf, renderTextPdf } from '@/server/quote-pdf'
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
       VALUES ('rows', 'Rows', 'Rows', 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    )
    const u = await tx.query<{ id: string }>(
      `INSERT INTO user_account (email, display_name, email_verified_at) VALUES ('owner@rows.test', 'Owner', now()) RETURNING id`,
    )
    who.tenantId = t.rows[0]?.id ?? ''
    who.userId = u.rows[0]?.id ?? ''
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [who.tenantId, who.userId])
  })
}, 180_000)
afterAll(() => tdb?.close())

/** Every string drawn, page by page in drawing order, read back from the uncompressed page streams. */
function drawn(raw: string) {
  return [...raw.matchAll(/BT (-?[\d.]+) (-?[\d.]+) Td \/F\d ([\d.]+) Tf (?:\(((?:\\.|[^\\)])*)\)|<([0-9A-F]+)>) Tj/g)].map((m) => ({
    x: Number(m[1]),
    y: Number(m[2]),
    size: Number(m[3]),
    text:
      m[4] !== undefined
        ? m[4].replace(/\\(.)/g, '$1')
        : Buffer.from(m[5] ?? '', 'hex')
            .swap16()
            .toString('utf16le'),
  }))
}

const fill = (part: string) => part.repeat(Math.ceil(2000 / part.length)).slice(0, 2000)
const DESCRIPTIONS = {
  Chinese: fill('户外投光灯外壳为压铸铝，防护等级六十六，适用于港口和仓库。'),
  English: fill('Die-cast aluminium flood light for ports and warehouses, sealed against dust and water. '),
  'one long word': fill('ABCDEFGHIJ'),
}

describe('b45 quote PDF long rows', () => {
  for (const [kind, description] of Object.entries(DESCRIPTIONS))
    for (const count of [1, 2, 50])
      it(`prints all of ${count} line(s) of 2000 characters, ${kind}`, async () => {
        const session = who as unknown as AdminSession
        const draft = await createMerchantQuoteDraft(db, session, {
          currency: 'USD',
          notes: 'after the lines',
          lines: Array.from({ length: count }, () => ({ description, quantity: '7', unitPriceMinor: '100' })),
        } as never)
        const raw = Buffer.from((await renderMerchantQuotePdf(db, session, draft.id, 'quote')).bytes).toString('latin1')
        if (process.env.KEEP_PDF && count === 2) writeFileSync(`${process.env.KEEP_PDF}/${kind}.pdf`, raw, 'latin1')
        const all = drawn(raw)
        // nothing below the bottom margin
        expect(Math.min(...all.map((s) => s.y))).toBeGreaterThanOrEqual(50)
        const from = all.findIndex((s) => s.text === 'Description')
        const to = all.findIndex((s) => s.text.startsWith('Total:'))
        const rows = all.slice(from, to).filter((s) => s.x === 50 && s.text !== 'Description')
        const tight = (text: string) => text.replace(/\s/g, '')
        expect(tight(rows.map((s) => s.text).join(''))).toBe(tight(description).repeat(count))
        // quantity, price and amount once per line
        expect(all.filter((s) => s.text === '7 pcs')).toHaveLength(count)
        expect(all.filter((s) => s.text === 'USD 1.00')).toHaveLength(count)
        expect(all.filter((s) => s.text === 'USD 7.00')).toHaveLength(count)
        // the header is repeated at the top of each page the table runs onto
        for (const s of all.filter((part) => part.y === 790).slice(1))
          expect(['Description', 'Qty', 'Unit price', 'Amount', 'Notes', 'after the lines']).toContain(s.text)
      }, 300_000)

  it('keeps long free text outside the table, and the other text document, complete and on the page', async () => {
    const session = who as unknown as AdminSession
    const long = DESCRIPTIONS['one long word'].repeat(4)
    const draft = await createMerchantQuoteDraft(db, session, {
      currency: 'USD',
      incoterm: 'FOB',
      incotermPlace: long.slice(0, 100),
      paymentTerms: long.slice(0, 500),
      leadTime: long.slice(0, 200),
      notes: long.slice(0, 4000),
      terms: long.slice(0, 4000),
      lines: [{ description: 'Lamp', quantity: '1', unitPriceMinor: '100' }],
    } as never)
    const quote = Buffer.from((await renderMerchantQuotePdf(db, session, draft.id, 'pi')).bytes).toString('latin1')
    const other = Buffer.from(renderTextPdf([{ text: long, size: 14 }, { text: long }])).toString('latin1')
    for (const raw of [quote, other]) expect(Math.min(...drawn(raw).map((s) => s.y))).toBeGreaterThanOrEqual(50)
    const tight = drawn(quote)
      .map((s) => s.text)
      .join('')
      .replace(/\s/g, '')
    for (const value of [long.slice(0, 500), long.slice(0, 200), long.slice(0, 4000)]) expect(tight).toContain(value)
    expect(
      drawn(other)
        .map((s) => s.text)
        .join(''),
    ).toBe(long + long)
  }, 300_000)
})
