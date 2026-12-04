// ADM-PROD 安全预审回归（规格 docs/engineering/adm-prod-spec.md 第 C 节 F1、F3、F4，及第 A 节第 1、2 条）。
// 由非实现方编写并锁定，实现者不得修改。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite，已跑全量迁移）。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
// 辅助函数从锁定的 adm-prod-products.test.ts 复制（不 import 它）。
// “今天”一律取数据库的 (now() AT TIME ZONE 'UTC')::date（规格 C 节：目前按 UTC），避免时区边界。
// 有效期为今天的已确认事实按真实路径造不出来（确认时触发器拒绝过期日期），由库所有者在事务内临时 DISABLE TRIGGER USER 后直接写。
//
// 假设：
// - session 形如 { tenantId, userId }。
// - F1：内部价（COST、FLOOR）的版本说明里不得出现类型名（不区分大小写的 cost、floor）、中文“成本”“底价”、内部价专用币种 EUR、内部价金额；
//   TIER 的说明可以带类型与币种。版本照常写（所有者、只读、业务看到的版本数相同，且等于库里的行数）。
// - F4：默认 pageSize 20 时 page 1e9、2**31 都是“超大页码”，报 invalid_input；page 1000 合法，返回空 items，total 照常。

import { randomBytes, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { type AttributeDef, createDefaultIndustryRegistry, LIGHTING_PACK, resolveAttributesForCategory } from '@platform/industry-packs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addPrice, createProduct, getProduct, listProducts, removePrice } from '../src/server/products.ts'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
}, 120_000)

afterAll(async () => {
  await t?.close()
})

// ---------------------------------------------------------------- 造数据（复制自 adm-prod-products.test.ts）

type Q = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>
type Role = 'OWNER' | 'ADMIN' | 'EDITOR' | 'SALES' | 'FINANCE' | 'VIEWER'
type Session = { tenantId: string; userId: string }
type Member = Session & { membershipId: string }

const tag = () => randomBytes(4).toString('hex')
const REG = createDefaultIndustryRegistry()

async function asPlat<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  let out: T | undefined
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    out = await fn(async (sql, params = []) => (await tx.query<Record<string, unknown>>(sql, params)).rows)
  })
  return out as T
}
const one = async (sql: string, params: unknown[] = []) => (await asPlat((q) => q(sql, params)))[0]
const rows = (sql: string, params: unknown[] = []) => asPlat((q) => q(sql, params))

async function forced<T>(tables: string[], fn: (q: Q) => Promise<T>): Promise<T> {
  let out: T | undefined
  await t.admin.transaction(async (tx) => {
    for (const tb of tables) await tx.query(`ALTER TABLE ${tb} DISABLE TRIGGER USER`)
    await tx.query('SET LOCAL ROLE app_platform')
    out = await fn(async (sql, params = []) => (await tx.query<Record<string, unknown>>(sql, params)).rows)
    await tx.query('RESET ROLE')
    for (const tb of tables) await tx.query(`ALTER TABLE ${tb} ENABLE TRIGGER USER`)
  })
  return out as T
}

interface Org {
  tenantId: string
  ownerId: string
  owner: Member
}

async function seedOrg(): Promise<Org> {
  const tenantId = randomUUID()
  const ownerId = randomUUID()
  const tg = randomBytes(5).toString('hex')
  const membershipId = await asPlat(async (q) => {
    await q(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
       VALUES ($1, $2, $3, '测试灯具', 'VN', 'lighting', '1.0')`,
      [tenantId, `pr-${tg}`, `Lumen ${tg} Co., Ltd`],
    )
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '老板')`, [ownerId, `owner-${tg}@example.com`])
    const r = await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER') RETURNING id`, [tenantId, ownerId])
    return r[0]!.id as string
  })
  return { tenantId, ownerId, owner: { tenantId, userId: ownerId, membershipId } }
}

async function addMember(org: Org, role: Role): Promise<Member> {
  const userId = randomUUID()
  const tg = randomBytes(5).toString('hex')
  const membershipId = await asPlat(async (q) => {
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [userId, `${role.toLowerCase()}-${tg}@example.com`, `成员-${tg}`])
    const r = await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3) RETURNING id`, [org.tenantId, userId, role])
    return r[0]!.id as string
  })
  return { tenantId: org.tenantId, userId, membershipId }
}

async function seedCategory(org: Org, o: { name?: string; packCode?: string | null } = {}): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(`INSERT INTO product_category (id, tenant_id, parent_id, name_zh, slug, sort_order, pack_category_code) VALUES ($1, $2, NULL, $3, $4, 0, $5)`, [
      id,
      org.tenantId,
      o.name ?? `分类${tag()}`,
      `c-${tag()}-${tag()}`,
      o.packCode ?? null,
    ]),
  )
  return id
}

async function seedProduct(org: Org, o: { name?: string; categoryId?: string | null } = {}): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(
      `INSERT INTO product (id, tenant_id, name_zh, model_no, sku, slug, status, category_id, sort_order, price_display)
       VALUES ($1, $2, $3, $4, NULL, $5, 'DRAFT', $6, 0, 'AUTO')`,
      [id, org.tenantId, o.name ?? `面板灯${tag()}`, `M-${tag()}`, `p-${tag()}-${tag()}`, o.categoryId ?? null],
    ),
  )
  return id
}

async function seedPrice(
  org: Org,
  productId: string,
  p: { kind: 'TIER' | 'RANGE'; currency?: string; price: number; factId?: string | null },
): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(
      `INSERT INTO price_tier (id, tenant_id, product_id, variant_id, kind, currency, min_qty, price_minor, price_max_minor, fact_id)
       VALUES ($1, $2, $3, NULL, $4, $5, $6, $7, $8, $9)`,
      [
        id,
        org.tenantId,
        productId,
        p.kind,
        p.currency ?? 'USD',
        p.kind === 'TIER' ? 1 : null,
        p.price,
        p.kind === 'RANGE' ? p.price + 100 : null,
        p.factId ?? null,
      ],
    ),
  )
  return id
}

/** 已确认事实；validDays 相对 UTC 今天（数据库的 (now() AT TIME ZONE 'UTC')::date）的天数，0 即今天到期 */
async function seedConfirmedFactUtc(org: Org, productId: string, key: string, validDays: number): Promise<string> {
  const id = randomUUID()
  await forced(['fact'], (q) =>
    q(
      `INSERT INTO fact (id, tenant_id, subject_type, subject_id, attribute_key, value, unit, origin, status, confirmed_by, confirmed_at, valid_until)
       VALUES ($1, $2, 'PRODUCT', $3, $4, $5::jsonb, NULL, 'OWNER_INPUT', 'CONFIRMED', $6, now(),
               (now() AT TIME ZONE 'UTC')::date + $7::int)`,
      [id, org.tenantId, productId, key, JSON.stringify({ t: 'text', text: `v-${key}` }), org.ownerId, validDays],
    ),
  )
  return id
}

async function caught(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => null,
    (e: unknown) => e,
  )
}
async function expectAppError(p: Promise<unknown>, code: string): Promise<AppError> {
  const err = await caught(p)
  expect(err, `应当抛出 AppError(${code})`).toBeInstanceOf(AppError)
  expect((err as AppError).code).toBe(code)
  return err as AppError
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
const itemOf = (c: { items: { key: string; ok: boolean }[] }, key: string) => c.items.find((i) => i.key === key)

function requiredKeys(sub: string): string[] {
  expect(LIGHTING_PACK.subcategories.some((s) => s.code === sub)).toBe(true)
  const defs: readonly AttributeDef[] = resolveAttributesForCategory(REG, 'lighting', sub)
  return [...new Set(defs.filter((a) => a.required).map((a) => a.key))]
}

// ---------------------------------------------------------------- F1

describe('F1 版本说明不泄露内部价（COST、FLOOR）的类型、币种与金额', () => {
  let org: Org
  let pid: string
  let viewer: Member
  let sales: Member
  const COST_AMOUNT = 734_519
  const FLOOR_AMOUNT = 862_407
  const LEAK_RE = /cost|floor|成本|底价|EUR|734519|862407/i

  beforeAll(async () => {
    org = await seedOrg()
    viewer = await addMember(org, 'VIEWER')
    sales = await addMember(org, 'SALES')
    pid = await createProduct(t.db, org.owner, { nameZh: '内部价回归', modelNo: 'F1-1' })
    await addPrice(t.db, org.owner, pid, { kind: 'TIER', currency: 'USD', priceMinor: 1200, minQty: 1 })
    const cost = await addPrice(t.db, org.owner, pid, { kind: 'COST', currency: 'EUR', priceMinor: COST_AMOUNT })
    const floor = await addPrice(t.db, org.owner, pid, { kind: 'FLOOR', currency: 'EUR', priceMinor: FLOOR_AMOUNT })
    await removePrice(t.db, org.owner, cost)
    await removePrice(t.db, org.owner, floor)
  })

  it('（前提）库里写了 6 个版本：创建、加 TIER、加 COST、加 FLOOR、删 COST、删 FLOOR', async () => {
    const n = Number((await one(`SELECT count(*) AS n FROM product_revision WHERE product_id = $1`, [pid]))!.n)
    expect(n).toBe(6)
  })

  for (const who of ['VIEWER', 'SALES'] as const) {
    it(`${who}：revisions[].changeNote 不含 COST、FLOOR、成本、底价、EUR、内部价金额；版本数与所有者相同`, async () => {
      const member = who === 'VIEWER' ? viewer : sales
      const mine: Any = await getProduct(t.db, member, pid)
      const own: Any = await getProduct(t.db, org.owner, pid)
      expect(mine).not.toBeNull()
      expect(mine.revisions.length).toBe(6)
      expect(own.revisions.length).toBe(6)
      expect(mine.revisions.map((r: Any) => r.revision)).toEqual(own.revisions.map((r: Any) => r.revision))
      for (const r of mine.revisions) {
        expect(r.snapshot).toBeUndefined()
        if (r.changeNote !== null) expect(r.changeNote).not.toMatch(LEAK_RE)
      }
    })
  }

  it('所有者看到的四条内部价版本说明同样不带类型与币种（说明对所有人是同一份）', async () => {
    const own: Any = await getProduct(t.db, org.owner, pid)
    const notes = own.revisions.filter((r: Any) => r.revision >= 3).map((r: Any) => r.changeNote ?? '')
    expect(notes).toHaveLength(4)
    for (const n of notes) expect(n).not.toMatch(LEAK_RE)
    const dbNotes = await rows(`SELECT change_note FROM product_revision WHERE product_id = $1 AND revision >= 3`, [pid])
    for (const r of dbNotes) expect(String(r.change_note ?? '')).not.toMatch(LEAK_RE)
  })
})

// ---------------------------------------------------------------- F3

describe('F3 有效期为今天（UTC）的事实不算有效', () => {
  let org: Org
  let category: string

  beforeAll(async () => {
    org = await seedOrg()
    category = await seedCategory(org, { name: '商业照明', packCode: 'commercial_lighting' })
  })

  it('（前提）造出来的有效期确实是 UTC 今天与明天', async () => {
    const pid = await seedProduct(org)
    const f0 = await seedConfirmedFactUtc(org, pid, 'x_check_today', 0)
    const f1 = await seedConfirmedFactUtc(org, pid, 'x_check_tomorrow', 1)
    const r = (await one(
      `SELECT (SELECT valid_until FROM fact WHERE id = $1) = (now() AT TIME ZONE 'UTC')::date AS today,
              (SELECT valid_until FROM fact WHERE id = $2) = (now() AT TIME ZONE 'UTC')::date + 1 AS tomorrow,
              (SELECT status FROM fact WHERE id = $1) AS status`,
      [f0, f1],
    ))!
    expect(r).toEqual({ today: true, tomorrow: true, status: 'CONFIRMED' })
  })

  it('完整度：今天到期的 attr:<key> 为 false，明天到期的为 true', async () => {
    const [kToday, kTomorrow] = requiredKeys('commercial_lighting')
    const pid = await seedProduct(org, { categoryId: category })
    await seedConfirmedFactUtc(org, pid, kToday!, 0)
    await seedConfirmedFactUtc(org, pid, kTomorrow!, 1)
    const d: Any = await getProduct(t.db, org.owner, pid)
    expect(itemOf(d.completeness, `attr:${kToday}`)).toEqual({ key: `attr:${kToday}`, ok: false })
    expect(itemOf(d.completeness, `attr:${kTomorrow}`)).toEqual({ key: `attr:${kTomorrow}`, ok: true })
  })

  it('价格：挂在今天到期事实上的 public 为 false，挂在明天到期事实上的为 true', async () => {
    const pid = await seedProduct(org)
    const fToday = await seedConfirmedFactUtc(org, pid, 'x_price_today', 0)
    const fTomorrow = await seedConfirmedFactUtc(org, pid, 'x_price_tomorrow', 1)
    const pToday = await seedPrice(org, pid, { kind: 'TIER', currency: 'USD', price: 100, factId: fToday })
    const pTomorrow = await seedPrice(org, pid, { kind: 'RANGE', currency: 'USD', price: 200, factId: fTomorrow })
    const d: Any = await getProduct(t.db, org.owner, pid)
    const pub = Object.fromEntries(d.prices.map((x: Any) => [x.id, x.public]))
    expect(pub).toEqual({ [pToday]: false, [pTomorrow]: true })
  })

  it('只读角色看到的 public 判定相同', async () => {
    const viewer = await addMember(org, 'VIEWER')
    const pid = await seedProduct(org)
    const fToday = await seedConfirmedFactUtc(org, pid, 'x_v_today', 0)
    const pToday = await seedPrice(org, pid, { kind: 'TIER', currency: 'USD', price: 100, factId: fToday })
    const d: Any = await getProduct(t.db, viewer, pid)
    expect(d.prices.find((x: Any) => x.id === pToday).public).toBe(false)
  })
})

// ---------------------------------------------------------------- F4

describe('F4 超大页码报 invalid_input', () => {
  let org: Org
  beforeAll(async () => {
    org = await seedOrg()
    await seedProduct(org)
    await seedProduct(org)
  })

  it('page = 1e9：invalid_input', async () => {
    await expectAppError(listProducts(t.db, org.owner, { page: 1e9 }), 'invalid_input')
  })

  it('page = 2**31：invalid_input', async () => {
    await expectAppError(listProducts(t.db, org.owner, { page: 2 ** 31 }), 'invalid_input')
  })

  it('page = 1000：不报错，items 为空，total 与 page 照常', async () => {
    const r: Any = await listProducts(t.db, org.owner, { page: 1000 })
    expect(r.items).toEqual([])
    expect(r.total).toBe(2)
    expect(r.page).toBe(1000)
    expect(r.pageSize).toBe(20)
  })
})
