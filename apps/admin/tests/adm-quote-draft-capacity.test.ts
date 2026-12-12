// ADM-QUOTE A.6：草稿按现存行数限额；移除中间行后能继续在末尾追加。独立 PGlite 验收。
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, assert, beforeAll, expect, it } from 'vitest'
import { addQuoteLine, createQuote, getQuote, removeQuoteLine } from '../src/server/quotes.ts'

let t: TestDb
const member = { tenantId: randomUUID(), userId: randomUUID() }

beforeAll(async () => {
  t = await createTestDb()
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ($1, 'quote-capacity', 'Synthetic', '合成', 'VN', 'lighting', '1.0')",
      [member.tenantId],
    )
    await tx.query("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'owner@capacity.example', 'Owner')", [member.userId])
    await tx.query("INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')", [member.tenantId, member.userId])
  })
}, 120_000)

afterAll(async () => {
  await t?.close()
})

it('满行后移除中间一行，再追加一行：保留原顺序、金额和行号范围，仍然拒绝第 201 行', async () => {
  const q = await createQuote(t.db, member, { kind: 'QUOTE', currency: 'USD' })
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO quote_line (tenant_id, quote_id, position, description, quantity, unit_price_minor, price_source)
        SELECT $1, $2, n, 'Item ' || n, 1, n + 1, 'MANUAL' FROM generate_series(0, 199) n`,
      [member.tenantId, q],
    )
  })
  const full = await getQuote(t.db, member, q)
  assert(full)
  expect(full.lines).toHaveLength(200)
  const removed = full.lines[72]
  assert(removed)
  const replacement = { description: 'Replacement', quantity: 3, unitPriceMinor: 100 }
  await expect(addQuoteLine(t.db, member, q, replacement)).rejects.toMatchObject({ code: 'invalid_input' })
  await removeQuoteLine(t.db, member, removed.id)
  const newId = await addQuoteLine(t.db, member, q, replacement)
  const detail = await getQuote(t.db, member, q)
  assert(detail)
  const survivors = full.lines.filter((line) => line.id !== removed.id)
  expect(detail.lines.map((line) => line.id)).toEqual([...survivors.map((line) => line.id), newId])
  expect(detail.lines.map((line) => line.position)).toEqual(Array.from({ length: 200 }, (_, n) => n))
  expect(detail.totalMinor).toBe(20100 - 73 + 300)
  await expect(addQuoteLine(t.db, member, q, replacement)).rejects.toMatchObject({ code: 'invalid_input' })
}, 60_000)
