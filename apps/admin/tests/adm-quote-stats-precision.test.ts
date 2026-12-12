// ADM-QUOTE A.2：仅在隔离库生成单据快照，不投递。按币种汇总时不能抹掉最小货币单位。
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { formatMoney } from '../src/app/customers/shared.ts'
import { addQuoteLine, createQuote, quoteStats, sendQuote } from '../src/server/quotes.ts'

let t: TestDb
const member = { tenantId: randomUUID(), userId: randomUUID() }

beforeAll(async () => {
  t = await createTestDb()
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ($1, 'quote-totals', 'Synthetic', '合成', 'VN', 'lighting', '1.0')",
      [member.tenantId],
    )
    await tx.query("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'owner@totals.example', 'Owner')", [member.userId])
    await tx.query("INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')", [member.tenantId, member.userId])
  })
}, 120_000)

afterAll(async () => {
  await t?.close()
})

async function issue(currency: string, price: number) {
  const id = await createQuote(t.db, member, { kind: 'QUOTE', currency, validUntil: new Date(Date.now() + 86_400_000) })
  await addQuoteLine(t.db, member, id, { description: 'Sample', quantity: 1, unitPriceMinor: price })
  const { token } = await sendQuote(t.db, member, id)
  return { id, token }
}

it('不同币种独立；两张单的金额均为安全整数，待查看和本月接受的合计仍要精确', async () => {
  const quotes = [await issue('USD', Number.MAX_SAFE_INTEGER), await issue('USD', 2), await issue('JPY', 15)]
  const expected = [
    { currency: 'JPY', amountMinor: 15 },
    { currency: 'USD', amountMinor: '9007199254740993' },
  ]
  const before = await quoteStats(t.db, member)
  expect(before.awaitingView.count).toBe(3)
  expect.soft(before.awaitingView.totals).toEqual(expected)
  expect.soft(formatMoney(before.awaitingView.totals[1]!, 'en-US')).toBe('$90,071,992,547,409.93')
  for (const { id, token } of quotes) {
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_public')
      await tx.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.buyer_token', $2, true)", [member.tenantId, token])
      const result = await tx.query("UPDATE quote SET status = 'ACCEPTED' WHERE id = $1 RETURNING id", [id])
      expect(result.rows).toHaveLength(1)
    })
  }
  const after = await quoteStats(t.db, member)
  expect(after.awaitingView.count).toBe(0)
  expect(after.acceptedThisMonth.count).toBe(3)
  expect.soft(JSON.parse(JSON.stringify(after.acceptedThisMonth.totals))).toEqual(expected)
})
