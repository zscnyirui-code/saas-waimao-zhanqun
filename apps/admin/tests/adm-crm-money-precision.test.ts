// ADM-CRM A.1、A.2、A.7、A.8、B.3：成交额从数据库到金额文字不丢最小单位。
// 非实现方独立回归。普通金额沿用 number，超出安全整数范围的读值用十进制整数字符串。
// 新商机走实际建单和成交入口；只有历史 bigint 单条记录直接造数。仅用隔离测试库。
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, assert, beforeAll, expect, it } from 'vitest'
import { formatMoney } from '../src/app/customers/shared.ts'
import { createCompany, createDeal, getCompany, listCompanies, updateDealStage } from '../src/server/crm.ts'

let t: TestDb
const owner = { tenantId: randomUUID(), userId: randomUUID() }

beforeAll(async () => {
  t = await createTestDb()
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
       VALUES ($1, 'crm-precision', 'Precision Co', '金额测试', 'VN', 'lighting', '1.0')`,
      [owner.tenantId],
    )
    await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'owner@precision.example', 'Owner')`, [owner.userId])
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [owner.tenantId, owner.userId])
  })
}, 120_000)

afterAll(async () => {
  await t?.close()
})

async function win(companyId: string, currency: string, amountMinor: number) {
  const id = await createDeal(t.db, owner, { companyId, title: 'Won', amountMinor, currency })
  await updateDealStage(t.db, owner, id, 'WON')
  return id
}

async function listAmounts(companyId: string) {
  const { items } = await listCompanies(t.db, owner, { segment: 'won' })
  const item = items.find((row) => row.id === companyId)
  assert(item)
  return item.wonAmounts
}

it('普通金额保留数字类型，按币种只计入已成交商机，未填金额仍为 null', async () => {
  const companyId = await createCompany(t.db, owner, { name: 'Ordinary' })
  await win(companyId, 'USD', 123)
  await win(companyId, 'USD', 227)
  await win(companyId, 'JPY', 0)
  await createDeal(t.db, owner, { companyId, title: 'Open', amountMinor: 999, currency: 'USD' })
  const empty = await createDeal(t.db, owner, { companyId, title: 'Unset' })
  const detail = await getCompany(t.db, owner, companyId)
  assert(detail)
  const expected = [
    { currency: 'JPY', amountMinor: 0 },
    { currency: 'USD', amountMinor: 350 },
  ]
  expect(await listAmounts(companyId)).toEqual(expected)
  expect(detail.stats.wonAmounts).toEqual(expected)
  expect(detail.deals.find((row) => row.id === empty)?.amountMinor).toBeNull()
})

it('单笔均合法、同币种合计超安全整数：列表与详情精确一致，其他币种独立', async () => {
  const companyId = await createCompany(t.db, owner, { name: 'Large sum' })
  const first = await win(companyId, 'USD', Number.MAX_SAFE_INTEGER)
  await win(companyId, 'USD', 2)
  await win(companyId, 'EUR', 21)
  const expected = [
    { currency: 'EUR', amountMinor: 21 },
    { currency: 'USD', amountMinor: '9007199254740993' },
  ]
  const amounts = await listAmounts(companyId)
  const detail = await getCompany(t.db, owner, companyId)
  assert(detail)
  expect.soft(amounts).toEqual(expected)
  expect.soft(detail.stats.wonAmounts).toEqual(expected)
  expect(detail.deals.find((row) => row.id === first)?.amountMinor).toBe(Number.MAX_SAFE_INTEGER)
  expect(JSON.parse(JSON.stringify(detail.stats.wonAmounts))).toEqual(expected)
})

it('历史 bigint 最大值可读，连同另一笔成交的合计可超过 bigint 上限', async () => {
  const companyId = await createCompany(t.db, owner, { name: 'Historical' })
  const id = randomUUID()
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO deal (id, tenant_id, company_id, title, stage, amount_minor, currency, created_by)
       VALUES ($1, $2, $3, 'Historic', 'WON', 9223372036854775807, 'JPY', $4)`,
      [id, owner.tenantId, companyId, owner.userId],
    )
  })
  await win(companyId, 'JPY', 1)
  const detail = await getCompany(t.db, owner, companyId)
  assert(detail)
  expect(detail.deals.find((row) => row.id === id)?.amountMinor).toBe('9223372036854775807')
  const expected = [{ currency: 'JPY', amountMinor: '9223372036854775808' }]
  expect(detail.stats.wonAmounts).toEqual(expected)
  expect(await listAmounts(companyId)).toEqual(expected)
  expect(formatMoney(detail.stats.wonAmounts[0]!, 'en-US')).toBe('¥9,223,372,036,854,775,808')
})

it('安全整数上界换算后末位不变，整额仍省略小数', () => {
  expect(formatMoney({ amountMinor: 100, currency: 'USD' }, 'en-US')).toBe('$1')
  expect(formatMoney({ amountMinor: Number.MAX_SAFE_INTEGER, currency: 'USD' }, 'en-US')).toBe('$90,071,992,547,409.91')
})

it('直接使用列表合计格式化：两位与三位小数币种都不经浮点舍入', async () => {
  const companyId = await createCompany(t.db, owner, { name: 'Formatted' })
  for (const currency of ['USD', 'KWD']) {
    await win(companyId, currency, Number.MAX_SAFE_INTEGER)
    await win(companyId, currency, 2)
  }
  const amounts = await listAmounts(companyId)
  const formatted = Object.fromEntries(amounts.map((m) => [m.currency, formatMoney(m, 'en-US')]))
  expect(formatted).toEqual({ USD: '$90,071,992,547,409.93', KWD: 'KWD\u00a09,007,199,254,740.993' })
})
