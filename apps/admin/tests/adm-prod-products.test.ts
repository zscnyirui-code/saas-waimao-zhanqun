// ADM-PROD 验收（规格 docs/engineering/adm-prod-spec.md 第 A 节 0～11）：商户后台产品的服务端仓库。
// 由非实现方编写并锁定，实现者不得修改。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite，已跑全量迁移）。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
// 被测函数只拿 t.db。造数据与断言库状态用库所有者连接（t.admin）切到 app_platform；
// 事实（含“已确认”“已确认但有效期已过”“已过期”）、updated_at 这类按真实路径造不出来或造起来与本模块无关的数据，
// 由库所有者在事务内临时 DISABLE TRIGGER USER 后以 app_platform 直接写，事务结束前恢复触发器。
//
// 假设（规格没写死的地方）：
// - session 形如 { tenantId, userId }；没有成员身份、已停用：forbidden。
// - “→ id”的函数（createProduct、addVariant、addPrice、createCategory）返回 uuid 字符串；listCategories 返回数组。
// - listCategories 与读同权：业务、只读能读，财务 forbidden。
// - 别的租户的、不存在的产品、变体、价格：写操作抛 not_found；getProduct 返回 null。
// - categoryId（createProduct、updateProduct）、parentId（createCategory）、variantId（addPrice）不属于本租户或本产品时，
//   规格只说“必须是”，错误码接受 invalid_input 或 not_found 两者之一（都不许成功、库里不许留下记录）。
// - 创建时 sku 与本租户已有产品重复：conflict（与 ADM-QUOTE 一样，唯一冲突 → conflict）。
// - slug 生成：型号优先于名称；测试只用“单个分隔符、首尾是字母数字”的型号与名称，不断言连续分隔符是否合并、首尾 - 是否去掉。
//   全中文名称（没有型号）得到 p- 加 8 位小写字母数字。分类的 slug 规则同产品。
// - 显式给了空串 slug 按“给了但不匹配 ^[a-z0-9-]+$”处理：invalid_input（不当作没给）。
// - 文案的卖点、应用场景“每条 1～200 字”：含空串条目整体 invalid_input，不静默丢掉。
// - q 是字面包含：'%'、'_' 不当通配符。
// - counts 的键是三个状态名加 all，值为数字；不受 status、分页影响。
// - listCategories 的 productCount 只断言“没有下级的分类”与“有直属产品但没有下级的根分类”（是否含下级规格没写）。
// - getProduct 的 category 与列表同形 { id, nameZh, path }。
// - 价格汇总只算 TIER、RANGE；变体级价格不在汇总用例里出现（规格没说是否计入）。
// - 价格 public 的“今天”可能取租户时区，用例只用今天前后两天以上的有效期，避开边界。
// - 完整度：没有分类的产品不断言属性项的个数，只断言 category 项为 false 与 score 和 items 一致；
//   属性项用 @platform/industry-packs 的注册表算出期望（required 为 true 的键，去重）。
//   主图只用产品级（variant_id 为空）的 MAIN 断言。
// - 行业包按 tenant.industry_pack 的代码在注册表里取（库里的版本号是 '1.0'，注册表里是 semver '1.0.0'，对不上，所以不按版本取）；
//   “注册表里找不到”的用例用库里有夹具、注册表里没有的 furniture 包。
// - 读权限的人拿到的 revisions[].snapshot 为 undefined（不带这个键或值为 undefined 都算）。
// - updateProduct 的 patch 只含要改的键；传 null、非法值用 `as never` 绕过实现方的入参类型，按规格断言行为。
// - 版本快照里变体、价格、文案每项的字段名规格没写死：只断言 product 段的七个字段，变体型号、价格 kind、文案语言出现在对应数组里。
// - 删除写 audit_log：tenant_id 为本租户、actor_id 为本人、target_id 为产品 id；metadata 的 JSON 文本含名称与型号。

import { randomBytes, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { type AttributeDef, createDefaultIndustryRegistry, LIGHTING_PACK, resolveAttributesForCategory } from '@platform/industry-packs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  addPrice,
  addVariant,
  createCategory,
  createProduct,
  deleteProduct,
  getProduct,
  listCategories,
  listProducts,
  removePrice,
  removeVariant,
  saveCopy,
  setProductStatus,
  updateProduct,
  updateVariant,
} from '../src/server/products.ts'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
}, 120_000)

afterAll(async () => {
  await t?.close()
})

// ---------------------------------------------------------------- 造数据

type Q = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>
type Role = 'OWNER' | 'ADMIN' | 'EDITOR' | 'SALES' | 'FINANCE' | 'VIEWER'
type Session = { tenantId: string; userId: string }
type Member = Session & { membershipId: string }
type Status = 'DRAFT' | 'ACTIVE' | 'DISCONTINUED'

const tag = () => randomBytes(4).toString('hex')
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const REG = createDefaultIndustryRegistry()

/** 以 app_platform 身份在一个事务里执行 */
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

/** 临时关掉若干表的用户触发器，以 app_platform 直接写 */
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

/** 以某成员本人（app_user）在一个事务里执行 */
async function asUser<T>(tenantId: string, userId: string, fn: (q: Q) => Promise<T>): Promise<T> {
  let out: T | undefined
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_user')
    await tx.query(
      `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true), set_config('app.initiator', 'MEMBER', true),
              set_config('app.staff_id', '', true), set_config('app.access_reason', '', true)`,
      [tenantId, userId],
    )
    out = await fn(async (sql, params = []) => (await tx.query<Record<string, unknown>>(sql, params)).rows)
  })
  return out as T
}

interface Org {
  tenantId: string
  ownerId: string
  owner: Member
}

async function seedOrg(opts: { pack?: string } = {}): Promise<Org> {
  const tenantId = randomUUID()
  const ownerId = randomUUID()
  const tg = randomBytes(5).toString('hex')
  const pack = opts.pack ?? 'lighting'
  const membershipId = await asPlat(async (q) => {
    await q(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
       VALUES ($1, $2, $3, '测试灯具', 'VN', $4, $5)`,
      [tenantId, `pd-${tg}`, `Lumen ${tg} Co., Ltd`, pack, '1.0'],
    )
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '老板')`, [ownerId, `owner-${tg}@example.com`])
    const r = await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER') RETURNING id`, [tenantId, ownerId])
    return r[0]!.id as string
  })
  return { tenantId, ownerId, owner: { tenantId, userId: ownerId, membershipId } }
}

async function addMember(org: Org, role: Role, opts: { suspended?: boolean } = {}): Promise<Member> {
  const userId = randomUUID()
  const tg = randomBytes(5).toString('hex')
  const membershipId = await asPlat(async (q) => {
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [userId, `${role.toLowerCase()}-${tg}@example.com`, `成员-${tg}`])
    const r = opts.suspended
      ? await q(`INSERT INTO membership (tenant_id, user_id, role, status, suspended_at) VALUES ($1, $2, $3, 'SUSPENDED', now()) RETURNING id`, [
          org.tenantId,
          userId,
          role,
        ])
      : await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3) RETURNING id`, [org.tenantId, userId, role])
    return r[0]!.id as string
  })
  return { tenantId: org.tenantId, userId, membershipId }
}

async function addLoneUser(): Promise<string> {
  const userId = randomUUID()
  await asPlat((q) => q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '路人')`, [userId, `lone-${tag()}@example.com`]))
  return userId
}

async function seedCategory(org: Org, o: { name?: string; parentId?: string | null; packCode?: string | null; sortOrder?: number } = {}): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(`INSERT INTO product_category (id, tenant_id, parent_id, name_zh, slug, sort_order, pack_category_code) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [
      id,
      org.tenantId,
      o.parentId ?? null,
      o.name ?? `分类${tag()}`,
      `c-${tag()}-${tag()}`,
      o.sortOrder ?? 0,
      o.packCode ?? null,
    ]),
  )
  return id
}

interface ProductSeed {
  name?: string
  modelNo?: string | null
  sku?: string | null
  status?: Status
  categoryId?: string | null
  sortOrder?: number
  priceDisplay?: 'AUTO' | 'INQUIRY'
}
async function seedProduct(org: Org, o: ProductSeed = {}): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(
      `INSERT INTO product (id, tenant_id, name_zh, model_no, sku, slug, status, category_id, sort_order, price_display)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        id,
        org.tenantId,
        o.name ?? `面板灯${tag()}`,
        o.modelNo === undefined ? `M-${tag()}` : o.modelNo,
        o.sku ?? null,
        `p-${tag()}-${tag()}`,
        o.status ?? 'DRAFT',
        o.categoryId ?? null,
        o.sortOrder ?? 0,
        o.priceDisplay ?? 'AUTO',
      ],
    ),
  )
  return id
}

async function seedVariant(
  org: Org,
  productId: string,
  o: { modelNo?: string; sku?: string | null; options?: Record<string, string>; sortOrder?: number } = {},
): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(`INSERT INTO product_variant (id, tenant_id, product_id, model_no, sku, option_values, sort_order) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`, [
      id,
      org.tenantId,
      productId,
      o.modelNo ?? `V-${tag()}`,
      o.sku ?? null,
      JSON.stringify(o.options ?? {}),
      o.sortOrder ?? 0,
    ]),
  )
  return id
}

interface PriceSeed {
  kind: 'TIER' | 'RANGE' | 'COST' | 'FLOOR'
  currency?: string
  price: number
  minQty?: number | null
  max?: number | null
  variantId?: string | null
  factId?: string | null
}
async function seedPrice(org: Org, productId: string, p: PriceSeed): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(
      `INSERT INTO price_tier (id, tenant_id, product_id, variant_id, kind, currency, min_qty, price_minor, price_max_minor, fact_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        id,
        org.tenantId,
        productId,
        p.variantId ?? null,
        p.kind,
        p.currency ?? 'USD',
        p.kind === 'TIER' ? (p.minQty ?? 1) : null,
        p.price,
        p.kind === 'RANGE' ? p.max : null,
        p.factId ?? null,
      ],
    ),
  )
  return id
}

type FactStatus = 'DRAFT' | 'CONFIRMED' | 'EXPIRED' | 'REJECTED' | 'SUPERSEDED'
/** validDays：有效期相对今天的天数（负数为已过） */
async function seedFact(
  org: Org,
  productId: string,
  key: string,
  o: { status?: FactStatus; validDays?: number | null; value?: Record<string, unknown>; unit?: string | null } = {},
): Promise<string> {
  const id = randomUUID()
  const status = o.status ?? 'CONFIRMED'
  const confirmed = status !== 'DRAFT'
  await forced(['fact'], (q) =>
    q(
      `INSERT INTO fact (id, tenant_id, subject_type, subject_id, attribute_key, value, unit, origin, status, confirmed_by, confirmed_at, valid_until)
       VALUES ($1, $2, 'PRODUCT', $3, $4, $5::jsonb, $6, 'OWNER_INPUT', $7, $8, CASE WHEN $9::boolean THEN now() END,
               CASE WHEN $10::int IS NULL THEN NULL ELSE current_date + $10::int END)`,
      [
        id,
        org.tenantId,
        productId,
        key,
        JSON.stringify(o.value ?? { t: 'text', text: `v-${key}` }),
        o.unit ?? null,
        status,
        confirmed ? org.ownerId : null,
        confirmed,
        o.validDays ?? null,
      ],
    ),
  )
  return id
}

async function seedAsset(org: Org, kind: 'IMAGE' | 'VIDEO' | 'DOCUMENT' = 'IMAGE'): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(`INSERT INTO asset (id, tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256) VALUES ($1, $2, $3, 'UPLOADED', $4, $5, 1024, $6)`, [
      id,
      org.tenantId,
      kind,
      `t/${id}`,
      kind === 'IMAGE' ? 'image/jpeg' : kind === 'VIDEO' ? 'video/mp4' : 'application/pdf',
      randomBytes(32).toString('hex'),
    ]),
  )
  return id
}

async function attachAsset(org: Org, productId: string, role: 'MAIN' | 'GALLERY' | 'DATASHEET' | 'VIDEO'): Promise<void> {
  const assetId = await seedAsset(org, role === 'VIDEO' ? 'VIDEO' : role === 'DATASHEET' ? 'DOCUMENT' : 'IMAGE')
  await asPlat((q) => q(`INSERT INTO product_asset (tenant_id, product_id, asset_id, role) VALUES ($1, $2, $3, $4)`, [org.tenantId, productId, assetId, role]))
}

async function seedCopyRow(org: Org, productId: string, locale: string, o: { title?: string; author?: 'AI' | 'SYSTEM' } = {}): Promise<void> {
  await asPlat((q) =>
    q(`INSERT INTO product_copy (tenant_id, product_id, locale, title, author_type) VALUES ($1, $2, $3, $4, $5)`, [
      org.tenantId,
      productId,
      locale,
      o.title ?? `Title ${locale}`,
      o.author ?? 'AI',
    ]),
  )
}

/** 一份草稿报价，行项目引用产品 */
async function seedQuoteLines(org: Org, productId: string, n: number): Promise<void> {
  const quoteId = randomUUID()
  await asUser(org.tenantId, org.ownerId, async (q) => {
    await q(`INSERT INTO quote (id, tenant_id, kind, currency, created_by, valid_until) VALUES ($1, $2, 'QUOTE', 'USD', $3, now() + interval '14 days')`, [
      quoteId,
      org.tenantId,
      org.ownerId,
    ])
    for (let i = 0; i < n; i++) {
      await q(
        `INSERT INTO quote_line (tenant_id, quote_id, position, kind, description, quantity, unit, unit_price_minor, price_source, product_id)
         VALUES ($1, $2, $3, 'ITEM', $4, '10', 'pcs', 1000, 'MANUAL', $5)`,
        [org.tenantId, quoteId, i, `Line ${i}`, productId],
      )
    }
  })
}

const productRow = (id: string) => one(`SELECT * FROM product WHERE id = $1`, [id])
const revisionsOf = (id: string) => rows(`SELECT *, snapshot::text AS snap_text FROM product_revision WHERE product_id = $1 ORDER BY revision`, [id])
const revCount = async (id: string) => (await revisionsOf(id)).length
const variantsOf = (id: string) => rows(`SELECT * FROM product_variant WHERE product_id = $1 ORDER BY model_no`, [id])
const pricesOf = (id: string) => rows(`SELECT * FROM price_tier WHERE product_id = $1`, [id])
const copiesOf = (id: string) => rows(`SELECT * FROM product_copy WHERE product_id = $1 ORDER BY locale`, [id])
const productsIn = async (tenantId: string) => Number((await one(`SELECT count(*) AS n FROM product WHERE tenant_id = $1`, [tenantId]))!.n)
const categoriesIn = async (tenantId: string) => Number((await one(`SELECT count(*) AS n FROM product_category WHERE tenant_id = $1`, [tenantId]))!.n)

async function caught(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => null,
    (e: unknown) => e,
  )
}
async function expectAppError(p: Promise<unknown>, code: string | readonly string[]): Promise<AppError> {
  const err = await caught(p)
  const codes = typeof code === 'string' ? [code] : code
  expect(err, `应当抛出 AppError(${codes.join('|')})`).toBeInstanceOf(AppError)
  expect(codes).toContain((err as AppError).code)
  return err as AppError
}
const NOT_OURS = ['invalid_input', 'not_found'] as const

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
const ids = (r: { items: { id: string }[] }) => r.items.map((i) => i.id)
const sorted = (a: readonly string[]) => [...a].sort()
const itemOf = (c: { items: { key: string; ok: boolean }[] }, key: string) => c.items.find((i) => i.key === key)

/** 行业包里某品类的必填属性键（品类为空或不在包里：GLOBAL 与 FAMILY 两层） */
function requiredKeys(sub: string | null): string[] {
  let defs: readonly AttributeDef[]
  if (sub !== null && LIGHTING_PACK.subcategories.some((s) => s.code === sub)) {
    defs = resolveAttributesForCategory(REG, 'lighting', sub)
  } else {
    const pack = REG.get('lighting')!
    defs = [...REG.globalAttributes(), ...pack.attributes.filter((a) => a.layer === 'FAMILY')]
  }
  return [...new Set(defs.filter((a) => a.required).map((a) => a.key))]
}
const BASE_KEYS = ['basic', 'category', 'main_image', 'copy_en', 'price_or_inquiry']
const scoreOf = (c: { items: { ok: boolean }[] }) => Math.round((c.items.filter((i) => i.ok).length / c.items.length) * 100)

/** 一个五项基础全过的产品（名称、型号、分类、主图、英文文案、阶梯价） */
async function seedFullBase(org: Org, categoryId: string): Promise<string> {
  const id = await seedProduct(org, { categoryId, modelNo: `FB-${tag()}` })
  await attachAsset(org, id, 'MAIN')
  await seedCopyRow(org, id, 'en')
  await seedPrice(org, id, { kind: 'TIER', price: 1000, minQty: 1 })
  return id
}

// ---------------------------------------------------------------- 0. 权限

describe('0 权限（product.manage）', () => {
  let org: Org
  let pid: string
  beforeAll(async () => {
    org = await seedOrg()
    pid = await seedProduct(org, { name: '权限产品', modelNo: 'PERM-1' })
    await seedPrice(org, pid, { kind: 'TIER', price: 1200, minQty: 1 })
    await seedPrice(org, pid, { kind: 'COST', price: 500 })
    await seedPrice(org, pid, { kind: 'FLOOR', price: 800 })
    await updateProduct(t.db, org.owner, pid, { nameZh: '权限产品 v2' })
  })

  it('财务：读写都 forbidden', async () => {
    const f = await addMember(org, 'FINANCE')
    await expectAppError(listProducts(t.db, f, {}), 'forbidden')
    await expectAppError(getProduct(t.db, f, pid), 'forbidden')
    await expectAppError(listCategories(t.db, f), 'forbidden')
    await expectAppError(createProduct(t.db, f, { nameZh: '财务建的' }), 'forbidden')
    await expectAppError(updateProduct(t.db, f, pid, { nameZh: '财务改的' }), 'forbidden')
    await expectAppError(addPrice(t.db, f, pid, { kind: 'COST', currency: 'USD', priceMinor: 1 }), 'forbidden')
    await expectAppError(createCategory(t.db, f, { nameZh: '财务分类' }), 'forbidden')
    expect((await productRow(pid))!.name_zh).toBe('权限产品 v2')
  })

  it('非成员、已停用成员：forbidden', async () => {
    const lone = await addLoneUser()
    await expectAppError(listProducts(t.db, { tenantId: org.tenantId, userId: lone }, {}), 'forbidden')
    await expectAppError(createProduct(t.db, { tenantId: org.tenantId, userId: lone }, { nameZh: '路人建的' }), 'forbidden')
    const s = await addMember(org, 'EDITOR', { suspended: true })
    await expectAppError(getProduct(t.db, s, pid), 'forbidden')
    await expectAppError(createProduct(t.db, s, { nameZh: '停用者建的' }), 'forbidden')
  })

  for (const role of ['SALES', 'VIEWER'] as const) {
    it(`${role}：能读，看不到 COST/FLOOR 与快照；所有写入 forbidden`, async () => {
      const m = await addMember(org, role)
      const list = await listProducts(t.db, m, {})
      expect(ids(list)).toContain(pid)
      const d: Any = await getProduct(t.db, m, pid)
      expect(d).not.toBeNull()
      expect(d.prices.map((p: Any) => p.kind)).toEqual(['TIER'])
      expect(JSON.stringify(d)).not.toContain('"COST"')
      expect(JSON.stringify(d)).not.toContain('"FLOOR"')
      expect(d.revisions.length).toBeGreaterThanOrEqual(1)
      for (const r of d.revisions) {
        expect(r.snapshot).toBeUndefined()
        expect(typeof r.revision).toBe('number')
      }
      expect(d.caps).toEqual({ canWrite: false, canActivate: expect.any(Boolean), seesInternalPrices: false })
      expect(Array.isArray(await listCategories(t.db, m))).toBe(true)

      const before = await revCount(pid)
      const n = await productsIn(org.tenantId)
      await expectAppError(createProduct(t.db, m, { nameZh: '只读建的' }), 'forbidden')
      await expectAppError(updateProduct(t.db, m, pid, { nameZh: '只读改的' }), 'forbidden')
      await expectAppError(setProductStatus(t.db, m, pid, 'DISCONTINUED'), 'forbidden')
      await expectAppError(addVariant(t.db, m, pid, { modelNo: 'RO-V1' }), 'forbidden')
      await expectAppError(addPrice(t.db, m, pid, { kind: 'TIER', currency: 'USD', priceMinor: 1, minQty: 5 }), 'forbidden')
      await expectAppError(addPrice(t.db, m, pid, { kind: 'COST', currency: 'EUR', priceMinor: 1 }), 'forbidden')
      await expectAppError(saveCopy(t.db, m, pid, 'en', { title: 'RO title' }), 'forbidden')
      await expectAppError(createCategory(t.db, m, { nameZh: '只读分类' }), 'forbidden')
      await expectAppError(deleteProduct(t.db, m, pid), 'forbidden')
      const price = (await pricesOf(pid)).find((p) => p.kind === 'COST')!
      await expectAppError(removePrice(t.db, m, price.id as string), 'forbidden')
      expect(await productsIn(org.tenantId)).toBe(n)
      expect(await revCount(pid)).toBe(before)
      expect((await productRow(pid))!.name_zh).toBe('权限产品 v2')
      expect((await pricesOf(pid)).length).toBe(3)
    })
  }

  for (const role of ['OWNER', 'ADMIN', 'EDITOR'] as const) {
    it(`${role}：能写，看得到 COST/FLOOR 与快照`, async () => {
      const m = role === 'OWNER' ? org.owner : await addMember(org, role)
      const d: Any = await getProduct(t.db, m, pid)
      expect(sorted(d.prices.map((p: Any) => p.kind))).toEqual(['COST', 'FLOOR', 'TIER'])
      expect(d.caps.canWrite).toBe(true)
      expect(d.caps.seesInternalPrices).toBe(true)
      expect(d.revisions[0].snapshot).toBeTypeOf('object')
      const id = await createProduct(t.db, m, { nameZh: `${role} 建的` })
      expect(id).toMatch(UUID_RE)
      expect((await productRow(id))!.tenant_id).toBe(org.tenantId)
    })
  }
})

// ---------------------------------------------------------------- 跨租户

describe('跨租户', () => {
  let a: Org
  let b: Org
  let bProduct: string
  let bVariant: string
  let bPrice: string
  let bCategory: string
  let aProduct: string
  beforeAll(async () => {
    a = await seedOrg()
    b = await seedOrg()
    bCategory = await seedCategory(b, { name: 'B 的分类' })
    bProduct = await seedProduct(b, { name: 'B 的产品', modelNo: 'B-1', categoryId: bCategory })
    bVariant = await seedVariant(b, bProduct, { modelNo: 'B-1-V' })
    bPrice = await seedPrice(b, bProduct, { kind: 'COST', price: 100 })
    aProduct = await seedProduct(a, { name: 'A 的产品', modelNo: 'A-1' })
  })

  it('列表、分类只含本租户；别的租户的产品详情为 null', async () => {
    const list = await listProducts(t.db, a.owner, {})
    expect(ids(list)).toContain(aProduct)
    expect(ids(list)).not.toContain(bProduct)
    expect(list.counts.all).toBe(list.total)
    const cats = await listCategories(t.db, a.owner)
    expect(cats.map((c: Any) => c.id)).not.toContain(bCategory)
    expect(await getProduct(t.db, a.owner, bProduct)).toBeNull()
  })

  it('改、删、上下架、加变体、加价、存文案别的租户的产品：not_found，且 B 的数据不变', async () => {
    await expectAppError(updateProduct(t.db, a.owner, bProduct, { nameZh: '被 A 改了' }), 'not_found')
    await expectAppError(setProductStatus(t.db, a.owner, bProduct, 'DISCONTINUED'), 'not_found')
    await expectAppError(deleteProduct(t.db, a.owner, bProduct), 'not_found')
    await expectAppError(addVariant(t.db, a.owner, bProduct, { modelNo: 'A-INJ' }), 'not_found')
    await expectAppError(addPrice(t.db, a.owner, bProduct, { kind: 'TIER', currency: 'USD', priceMinor: 1, minQty: 1 }), 'not_found')
    await expectAppError(saveCopy(t.db, a.owner, bProduct, 'en', { title: 'Injected' }), 'not_found')
    await expectAppError(updateVariant(t.db, a.owner, bVariant, { modelNo: 'A-CHANGED' }), 'not_found')
    await expectAppError(removeVariant(t.db, a.owner, bVariant), 'not_found')
    await expectAppError(removePrice(t.db, a.owner, bPrice), 'not_found')
    const p = await productRow(bProduct)
    expect(p!.name_zh).toBe('B 的产品')
    expect(p!.status).toBe('DRAFT')
    expect((await variantsOf(bProduct)).map((v) => v.model_no)).toEqual(['B-1-V'])
    expect((await pricesOf(bProduct)).length).toBe(1)
    expect((await copiesOf(bProduct)).length).toBe(0)
    expect(await revCount(bProduct)).toBe(0)
  })

  it('用别的租户的分类、变体：被拒', async () => {
    const n = await productsIn(a.tenantId)
    await expectAppError(createProduct(t.db, a.owner, { nameZh: '挂 B 分类', categoryId: bCategory }), NOT_OURS)
    expect(await productsIn(a.tenantId)).toBe(n)
    await expectAppError(updateProduct(t.db, a.owner, aProduct, { categoryId: bCategory }), NOT_OURS)
    expect((await productRow(aProduct))!.category_id).toBeNull()
    const nc = await categoriesIn(a.tenantId)
    await expectAppError(createCategory(t.db, a.owner, { nameZh: '挂 B 下面', parentId: bCategory }), NOT_OURS)
    expect(await categoriesIn(a.tenantId)).toBe(nc)
    await expectAppError(addPrice(t.db, a.owner, aProduct, { kind: 'TIER', currency: 'USD', priceMinor: 1, minQty: 1, variantId: bVariant }), NOT_OURS)
    expect((await pricesOf(aProduct)).length).toBe(0)
  })

  it('同一个 slug 在两个租户里互不冲突', async () => {
    const s = `shared-${tag()}`
    await createProduct(t.db, a.owner, { nameZh: 'A 共用 slug', slug: s })
    const id = await createProduct(t.db, b.owner, { nameZh: 'B 共用 slug', slug: s })
    expect((await productRow(id))!.slug).toBe(s)
  })
})

// ---------------------------------------------------------------- 1. listProducts

describe('1 listProducts', () => {
  let org: Org
  let root: string
  let child: string
  let grand: string
  let other: string
  const p = { inGrand: '', inChild: '', inRoot: '', inOther: '', noCat: '' }
  beforeAll(async () => {
    org = await seedOrg()
    root = await seedCategory(org, { name: '灯具' })
    child = await seedCategory(org, { name: '商业照明', parentId: root })
    grand = await seedCategory(org, { name: '面板灯', parentId: child })
    other = await seedCategory(org, { name: '其他' })
    p.inGrand = await seedProduct(org, { name: '600 面板', modelNo: 'XL-ABC-01', categoryId: grand, status: 'ACTIVE' })
    p.inChild = await seedProduct(org, { name: '筒灯', modelNo: 'DL-1', sku: 'sku-AbC-9', categoryId: child })
    p.inRoot = await seedProduct(org, { name: '灯具总成 abc', modelNo: 'RT-1', categoryId: root, status: 'DISCONTINUED' })
    p.inOther = await seedProduct(org, { name: '杂项', modelNo: 'OT-1', categoryId: other })
    p.noCat = await seedProduct(org, { name: '无分类 100%', modelNo: 'NC-1' })
  })

  it('默认分页与返回形状；item 字段齐全', async () => {
    const r: Any = await listProducts(t.db, org.owner, {})
    expect(r.page).toBe(1)
    expect(r.pageSize).toBe(20)
    expect(r.total).toBe(5)
    expect(r.items.length).toBe(5)
    const it0 = r.items.find((i: Any) => i.id === p.inGrand)
    expect(it0).toMatchObject({ id: p.inGrand, nameZh: '600 面板', modelNo: 'XL-ABC-01', sku: null, status: 'ACTIVE', variantCount: 0, price: null })
    expect(it0.category).toEqual({ id: grand, nameZh: '面板灯', path: '灯具 / 商业照明 / 面板灯' })
    expect(Number.isInteger(it0.completeness)).toBe(true)
    expect(it0.completeness).toBeGreaterThanOrEqual(0)
    expect(it0.completeness).toBeLessThanOrEqual(100)
    expect(it0.updatedAt).toBeDefined()
    expect(r.items.find((i: Any) => i.id === p.noCat).category).toBeNull()
  })

  it('counts：各状态与 all，不受 status 筛选影响，受 q、categoryId 约束', async () => {
    const r: Any = await listProducts(t.db, org.owner, { status: 'DRAFT' })
    expect(sorted(ids(r))).toEqual(sorted([p.inChild, p.inOther, p.noCat]))
    expect(r.total).toBe(3)
    expect(r.counts).toEqual({ all: 5, DRAFT: 3, ACTIVE: 1, DISCONTINUED: 1 })
    const c: Any = await listProducts(t.db, org.owner, { categoryId: child })
    expect(c.counts).toEqual({ all: 2, DRAFT: 1, ACTIVE: 1, DISCONTINUED: 0 })
    const q: Any = await listProducts(t.db, org.owner, { q: 'abc', status: 'ACTIVE' })
    expect(ids(q)).toEqual([p.inGrand])
    expect(q.counts).toEqual({ all: 3, DRAFT: 1, ACTIVE: 1, DISCONTINUED: 1 })
  })

  it('categoryId 含下级分类', async () => {
    expect(sorted(ids(await listProducts(t.db, org.owner, { categoryId: root })))).toEqual(sorted([p.inGrand, p.inChild, p.inRoot]))
    expect(sorted(ids(await listProducts(t.db, org.owner, { categoryId: child })))).toEqual(sorted([p.inGrand, p.inChild]))
    expect(ids(await listProducts(t.db, org.owner, { categoryId: grand }))).toEqual([p.inGrand])
    expect(ids(await listProducts(t.db, org.owner, { categoryId: other }))).toEqual([p.inOther])
  })

  it('q 在中文名、型号、SKU 里不区分大小写包含；% 是字面字符', async () => {
    expect(sorted(ids(await listProducts(t.db, org.owner, { q: 'ABC' })))).toEqual(sorted([p.inGrand, p.inChild, p.inRoot]))
    expect(ids(await listProducts(t.db, org.owner, { q: '筒灯' }))).toEqual([p.inChild])
    expect(ids(await listProducts(t.db, org.owner, { q: 'xl-abc' }))).toEqual([p.inGrand])
    expect(ids(await listProducts(t.db, org.owner, { q: '100%' }))).toEqual([p.noCat])
    expect(ids(await listProducts(t.db, org.owner, { q: '%' }))).toEqual([p.noCat])
    expect(ids(await listProducts(t.db, org.owner, { q: 'zzz-none' }))).toEqual([])
  })

  it('非法筛选：invalid_input', async () => {
    await expectAppError(listProducts(t.db, org.owner, { status: 'SOLD' } as never), 'invalid_input')
    await expectAppError(listProducts(t.db, org.owner, { categoryId: 'not-a-uuid' }), 'invalid_input')
    await expectAppError(listProducts(t.db, org.owner, { q: 'x'.repeat(101) }), 'invalid_input')
    await expectAppError(listProducts(t.db, org.owner, { page: 0 }), 'invalid_input')
    await expectAppError(listProducts(t.db, org.owner, { page: 1.5 } as never), 'invalid_input')
    await expectAppError(listProducts(t.db, org.owner, { pageSize: 101 }), 'invalid_input')
    await expectAppError(listProducts(t.db, org.owner, { pageSize: 0 }), 'invalid_input')
    const ok: Any = await listProducts(t.db, org.owner, { q: 'x'.repeat(100), pageSize: 100 })
    expect(ok.pageSize).toBe(100)
  })

  it('排序：sort_order，再 updated_at 倒序，再 id；分页不重不漏', async () => {
    const o = await seedOrg()
    const a1 = await seedProduct(o, { sortOrder: 0 })
    const a2 = await seedProduct(o, { sortOrder: 0 })
    const a3 = await seedProduct(o, { sortOrder: 0 })
    const first = await seedProduct(o, { sortOrder: -5 })
    const last = await seedProduct(o, { sortOrder: 9 })
    await forced(['product'], async (q) => {
      await q(`UPDATE product SET updated_at = now() - interval '3 days' WHERE id = $1`, [a1])
      await q(`UPDATE product SET updated_at = now() - interval '1 day' WHERE id = $1`, [a2])
      await q(`UPDATE product SET updated_at = now() - interval '2 days' WHERE id = $1`, [a3])
      await q(`UPDATE product SET updated_at = now() - interval '9 days' WHERE id = $1`, [first])
      await q(`UPDATE product SET updated_at = now() WHERE id = $1`, [last])
    })
    const all: Any = await listProducts(t.db, o.owner, {})
    expect(ids(all)).toEqual([first, a2, a3, a1, last])
    const pg1: Any = await listProducts(t.db, o.owner, { pageSize: 2, page: 1 })
    const pg2: Any = await listProducts(t.db, o.owner, { pageSize: 2, page: 2 })
    const pg3: Any = await listProducts(t.db, o.owner, { pageSize: 2, page: 3 })
    expect(pg2.page).toBe(2)
    expect(pg2.total).toBe(5)
    expect([...ids(pg1), ...ids(pg2), ...ids(pg3)]).toEqual([first, a2, a3, a1, last])
  })

  it('variantCount 与 price 汇总：TIER/RANGE 首个币种的最低与最高，不含 COST/FLOOR；只有内部价时为 null', async () => {
    const o = await seedOrg()
    const sales = await addMember(o, 'SALES')
    const usd = await seedProduct(o)
    await seedVariant(o, usd)
    await seedVariant(o, usd)
    await seedPrice(o, usd, { kind: 'TIER', price: 1000, minQty: 1 })
    await seedPrice(o, usd, { kind: 'TIER', price: 800, minQty: 100 })
    await seedPrice(o, usd, { kind: 'RANGE', price: 900, max: 1500 })
    await seedPrice(o, usd, { kind: 'COST', price: 100 })
    await seedPrice(o, usd, { kind: 'FLOOR', price: 99_999 })
    const multi = await seedProduct(o)
    await seedPrice(o, multi, { kind: 'TIER', currency: 'USD', price: 10, minQty: 1 })
    await seedPrice(o, multi, { kind: 'TIER', currency: 'EUR', price: 700, minQty: 1 })
    await seedPrice(o, multi, { kind: 'TIER', currency: 'EUR', price: 650, minQty: 50 })
    await seedPrice(o, multi, { kind: 'COST', currency: 'AUD', price: 1 })
    const internal = await seedProduct(o)
    await seedPrice(o, internal, { kind: 'COST', price: 300 })
    await seedPrice(o, internal, { kind: 'FLOOR', price: 400 })
    for (const who of [o.owner, sales]) {
      const r: Any = await listProducts(t.db, who, {})
      const by = (id: string) => r.items.find((i: Any) => i.id === id)
      expect(by(usd).variantCount).toBe(2)
      expect(by(usd).price).toEqual({ currency: 'USD', minMinor: 800, maxMinor: 1500 })
      expect(by(multi).price).toEqual({ currency: 'EUR', minMinor: 650, maxMinor: 700 })
      expect(by(internal).price).toBeNull()
    }
  })

  it('列表的 completeness 与详情的 score 一致', async () => {
    const r: Any = await listProducts(t.db, org.owner, {})
    for (const it0 of r.items) {
      const d: Any = await getProduct(t.db, org.owner, it0.id)
      expect(it0.completeness).toBe(d.completeness.score)
    }
  })
})

// ---------------------------------------------------------------- 2. getProduct

describe('2 getProduct', () => {
  let org: Org
  let pid: string
  let cat: string
  let otherPid: string
  beforeAll(async () => {
    org = await seedOrg()
    const root = await seedCategory(org, { name: '灯具' })
    cat = await seedCategory(org, { name: '面板灯', parentId: root, packCode: 'commercial_lighting' })
    pid = await seedProduct(org, { name: '详情产品', modelNo: 'DT-1', sku: 'DT-SKU', categoryId: cat })
    otherPid = await seedProduct(org, { name: '别的产品' })
  })

  it('非 uuid：invalid_input；不存在：null', async () => {
    await expectAppError(getProduct(t.db, org.owner, 'abc'), 'invalid_input')
    expect(await getProduct(t.db, org.owner, randomUUID())).toBeNull()
  })

  it('基本字段与分类', async () => {
    const d: Any = await getProduct(t.db, org.owner, pid)
    const row = await productRow(pid)
    expect(d).toMatchObject({ id: pid, nameZh: '详情产品', modelNo: 'DT-1', sku: 'DT-SKU', slug: row!.slug, status: 'DRAFT', priceDisplay: 'AUTO' })
    expect(d.category).toEqual({ id: cat, nameZh: '面板灯', path: '灯具 / 面板灯' })
    expect(d.createdAt).toBeDefined()
    expect(d.updatedAt).toBeDefined()
    for (const k of ['variants', 'prices', 'copies', 'facts', 'completeness', 'revisions', 'assetCounts', 'usage', 'caps']) expect(d).toHaveProperty(k)
  })

  it('variants：按 sort_order、model_no；optionValues 为对象', async () => {
    const o = await seedOrg()
    const prod = await seedProduct(o)
    const vC = await seedVariant(o, prod, { modelNo: 'C', sortOrder: 0, options: { color: 'black' } })
    const vA = await seedVariant(o, prod, { modelNo: 'A', sortOrder: 1, sku: 'V-SKU-A' })
    const vB = await seedVariant(o, prod, { modelNo: 'B', sortOrder: 0, options: { color: 'white', wattage: '30' } })
    const d: Any = await getProduct(t.db, o.owner, prod)
    expect(d.variants.map((v: Any) => v.id)).toEqual([vB, vC, vA])
    expect(d.variants[0]).toEqual({ id: vB, modelNo: 'B', sku: null, optionValues: { color: 'white', wattage: '30' }, sortOrder: 0 })
    expect(d.variants[2]).toEqual({ id: vA, modelNo: 'A', sku: 'V-SKU-A', optionValues: {}, sortOrder: 1 })
  })

  it('prices：排序与 public 判定（挂事实、事实已确认、有效期不早于今天）', async () => {
    const o = await seedOrg()
    const prod = await seedProduct(o)
    const fOk = await seedFact(o, prod, 'x_price_a')
    const fFuture = await seedFact(o, prod, 'x_price_b', { validDays: 3 })
    const fDraft = await seedFact(o, prod, 'x_price_c', { status: 'DRAFT' })
    const fPast = await seedFact(o, prod, 'x_price_d', { validDays: -3 })
    const fExpired = await seedFact(o, prod, 'x_price_e', { status: 'EXPIRED', validDays: -3 })
    const floor = await seedPrice(o, prod, { kind: 'FLOOR', currency: 'USD', price: 50 })
    const cost = await seedPrice(o, prod, { kind: 'COST', currency: 'USD', price: 40 })
    const rangeUsd = await seedPrice(o, prod, { kind: 'RANGE', currency: 'USD', price: 100, max: 200, factId: fDraft })
    const tierUsd100 = await seedPrice(o, prod, { kind: 'TIER', currency: 'USD', price: 90, minQty: 100, factId: fFuture })
    const tierUsd1 = await seedPrice(o, prod, { kind: 'TIER', currency: 'USD', price: 120, minQty: 1, factId: fOk })
    const tierEur = await seedPrice(o, prod, { kind: 'TIER', currency: 'EUR', price: 110, minQty: 10, factId: fPast })
    const tierAud = await seedPrice(o, prod, { kind: 'TIER', currency: 'AUD', price: 160, minQty: 10 })
    const rangeEur = await seedPrice(o, prod, { kind: 'RANGE', currency: 'EUR', price: 100, max: 100, factId: fExpired })
    const d: Any = await getProduct(t.db, o.owner, prod)
    expect(d.prices.map((x: Any) => x.id)).toEqual([tierAud, tierEur, tierUsd1, tierUsd100, rangeEur, rangeUsd, cost, floor])
    const pub = Object.fromEntries(d.prices.map((x: Any) => [x.id, x.public]))
    expect(pub).toEqual({
      [tierAud]: false,
      [tierEur]: false,
      [tierUsd1]: true,
      [tierUsd100]: true,
      [rangeEur]: false,
      [rangeUsd]: false,
      [cost]: false,
      [floor]: false,
    })
    expect(d.prices.find((x: Any) => x.id === rangeUsd)).toEqual({
      id: rangeUsd,
      variantId: null,
      kind: 'RANGE',
      currency: 'USD',
      minQty: null,
      priceMinor: 100,
      priceMaxMinor: 200,
      public: false,
    })
    expect(d.prices.find((x: Any) => x.id === tierUsd100)).toMatchObject({ minQty: 100, priceMinor: 90, priceMaxMinor: null })
  })

  it('copies：按语言排序，字段齐全', async () => {
    const o = await seedOrg()
    const prod = await seedProduct(o)
    await seedCopyRow(o, prod, 'zh-CN', { title: '中文标题' })
    await saveCopy(t.db, o.owner, prod, 'en', { title: 'Panel', description: 'Desc', sellingPoints: ['Bright'], applications: ['Office'] })
    await seedCopyRow(o, prod, 'de', { title: 'Platte' })
    const d: Any = await getProduct(t.db, o.owner, prod)
    expect(d.copies.map((c: Any) => c.locale)).toEqual(['de', 'en', 'zh-CN'])
    expect(d.copies[1]).toMatchObject({
      locale: 'en',
      title: 'Panel',
      description: 'Desc',
      sellingPoints: ['Bright'],
      applications: ['Office'],
      authorType: 'USER',
    })
    expect(d.copies[1].updatedAt).toBeDefined()
    expect(d.copies[0]).toMatchObject({ locale: 'de', title: 'Platte', authorType: 'AI', sellingPoints: [], applications: [] })
  })

  it('facts：本产品的 DRAFT、CONFIRMED、EXPIRED，按 attribute_key；不含 REJECTED、SUPERSEDED 与别的产品', async () => {
    const o = await seedOrg()
    const prod = await seedProduct(o)
    const other = await seedProduct(o)
    const fW = await seedFact(o, prod, 'wattage', { value: { t: 'number', n: 30 }, unit: 'W', validDays: 30 })
    const fA = await seedFact(o, prod, 'a_draft', { status: 'DRAFT' })
    const fE = await seedFact(o, prod, 'm_expired', { status: 'EXPIRED', validDays: -2 })
    await seedFact(o, prod, 'r_rejected', { status: 'REJECTED' })
    await seedFact(o, prod, 's_superseded', { status: 'SUPERSEDED' })
    await seedFact(o, other, 'b_other')
    const d: Any = await getProduct(t.db, o.owner, prod)
    expect(d.facts.map((f: Any) => f.id)).toEqual([fA, fE, fW])
    const w = d.facts[2]
    const exp = (await one(`SELECT to_char(valid_until, 'YYYY-MM-DD') AS d FROM fact WHERE id = $1`, [fW]))!.d
    expect(w).toEqual({ id: fW, attributeKey: 'wattage', value: { t: 'number', n: 30 }, unit: 'W', status: 'CONFIRMED', validUntil: exp })
    expect(d.facts[0]).toMatchObject({ status: 'DRAFT', validUntil: null, unit: null })
    expect(d.facts[1].validUntil).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('assetCounts 各角色数量（没有的不列）；usage.quoteLines', async () => {
    await attachAsset(org, pid, 'MAIN')
    await attachAsset(org, pid, 'GALLERY')
    await attachAsset(org, pid, 'GALLERY')
    await seedQuoteLines(org, pid, 2)
    await seedQuoteLines(org, otherPid, 1)
    const d: Any = await getProduct(t.db, org.owner, pid)
    expect(d.assetCounts).toEqual({ MAIN: 1, GALLERY: 2 })
    expect(d.usage).toEqual({ quoteLines: 2 })
    const d2: Any = await getProduct(t.db, org.owner, otherPid)
    expect(d2.assetCounts).toEqual({})
    expect(d2.usage).toEqual({ quoteLines: 1 })
  })

  it('revisions：最近 20 个、倒序，作者与说明', async () => {
    const o = await seedOrg()
    const ed = await addMember(o, 'EDITOR')
    const id = await createProduct(t.db, ed, { nameZh: '版本多的' })
    for (let i = 1; i <= 21; i++) await updateProduct(t.db, ed, id, { nameZh: `版本多的 ${i}` })
    const d: Any = await getProduct(t.db, ed, id)
    expect(d.revisions.length).toBe(20)
    expect(d.revisions.map((r: Any) => r.revision)).toEqual(Array.from({ length: 20 }, (_, i) => 22 - i))
    expect(d.revisions[0]).toMatchObject({ revision: 22, authorType: 'USER', authorId: ed.userId })
    expect(d.revisions[0].createdAt).toBeDefined()
    expect(d.revisions[0]).toHaveProperty('changeNote')
    expect(d.revisions[0].snapshot.product.nameZh).toBe('版本多的 21')
  })
})

// ---------------------------------------------------------------- 2. 完整度与上架门槛（B4-08）

describe('2/5 完整度与上架门槛', () => {
  let org: Org
  let smart: string
  let commercial: string
  let noPackCat: string
  let unknownCat: string
  beforeAll(async () => {
    org = await seedOrg()
    smart = await seedCategory(org, { name: '智能照明', packCode: 'smart_lighting' })
    commercial = await seedCategory(org, { name: '商业照明', packCode: 'commercial_lighting' })
    noPackCat = await seedCategory(org, { name: '没对应品类' })
    unknownCat = await seedCategory(org, { name: '包里没有的品类', packCode: 'no_such_sub' })
  })

  it('（前提）行业包：smart_lighting 比通用层+品类族层多出细分品类必填属性', () => {
    expect(requiredKeys('smart_lighting').length).toBeGreaterThan(requiredKeys(null).length)
    expect(requiredKeys('commercial_lighting').length).toBeGreaterThanOrEqual(5)
  })

  it('项目集合：五项基础 + 行业包该品类的必填属性 attr:<key>', async () => {
    const id = await seedProduct(org, { modelNo: 'CP-1', categoryId: smart })
    const d: Any = await getProduct(t.db, org.owner, id)
    const keys = d.completeness.items.map((i: Any) => i.key)
    expect(sorted(keys)).toEqual(sorted([...BASE_KEYS, ...requiredKeys('smart_lighting').map((k) => `attr:${k}`)]))
    expect(itemOf(d.completeness, 'basic')!.ok).toBe(true)
    expect(itemOf(d.completeness, 'category')!.ok).toBe(true)
    expect(itemOf(d.completeness, 'main_image')!.ok).toBe(false)
    expect(itemOf(d.completeness, 'copy_en')!.ok).toBe(false)
    expect(itemOf(d.completeness, 'price_or_inquiry')!.ok).toBe(false)
    expect(d.completeness.score).toBe(Math.round((2 / keys.length) * 100))
    expect(d.caps.canActivate).toBe(false)
  })

  it('分类没有对应品类（未设或包里没有）：只取 GLOBAL 与 FAMILY 的必填属性', async () => {
    const expected = sorted([...BASE_KEYS, ...requiredKeys(null).map((k) => `attr:${k}`)])
    for (const c of [noPackCat, unknownCat]) {
      const id = await seedProduct(org, { categoryId: c })
      const d: Any = await getProduct(t.db, org.owner, id)
      expect(sorted(d.completeness.items.map((i: Any) => i.key))).toEqual(expected)
    }
  })

  it('租户的行业包在注册表里找不到：只有五项基础', async () => {
    const o = await seedOrg({ pack: 'furniture' })
    const c = await seedCategory(o, { packCode: 'commercial_lighting' })
    const id = await seedProduct(o, { categoryId: c })
    const d: Any = await getProduct(t.db, o.owner, id)
    expect(sorted(d.completeness.items.map((i: Any) => i.key))).toEqual(sorted(BASE_KEYS))
    expect(d.completeness.score).toBe(40)
  })

  it('basic 要中文名与型号都有；没有分类时 category 为 false；score 与 items 一致', async () => {
    const id = await seedProduct(org, { modelNo: null })
    const d: Any = await getProduct(t.db, org.owner, id)
    expect(itemOf(d.completeness, 'basic')!.ok).toBe(false)
    expect(itemOf(d.completeness, 'category')!.ok).toBe(false)
    expect(d.completeness.score).toBe(scoreOf(d.completeness))
  })

  it('main_image 只认 MAIN；copy_en 只认英文；price_or_inquiry 认 TIER、RANGE 或 INQUIRY，不认 COST、FLOOR', async () => {
    const id = await seedProduct(org, { categoryId: commercial })
    await attachAsset(org, id, 'GALLERY')
    await seedCopyRow(org, id, 'de')
    await seedPrice(org, id, { kind: 'COST', price: 1 })
    await seedPrice(org, id, { kind: 'FLOOR', price: 2 })
    let d: Any = await getProduct(t.db, org.owner, id)
    expect(itemOf(d.completeness, 'main_image')!.ok).toBe(false)
    expect(itemOf(d.completeness, 'copy_en')!.ok).toBe(false)
    expect(itemOf(d.completeness, 'price_or_inquiry')!.ok).toBe(false)
    await attachAsset(org, id, 'MAIN')
    await seedCopyRow(org, id, 'en')
    await seedPrice(org, id, { kind: 'RANGE', price: 1, max: 2 })
    d = await getProduct(t.db, org.owner, id)
    expect(itemOf(d.completeness, 'main_image')!.ok).toBe(true)
    expect(itemOf(d.completeness, 'copy_en')!.ok).toBe(true)
    expect(itemOf(d.completeness, 'price_or_inquiry')!.ok).toBe(true)

    const inq = await seedProduct(org, { categoryId: commercial })
    expect(itemOf(((await getProduct(t.db, org.owner, inq)) as Any).completeness, 'price_or_inquiry')!.ok).toBe(false)
    await updateProduct(t.db, org.owner, inq, { priceDisplay: 'INQUIRY' })
    expect(itemOf(((await getProduct(t.db, org.owner, inq)) as Any).completeness, 'price_or_inquiry')!.ok).toBe(true)
    const tier = await seedProduct(org, { categoryId: commercial })
    await seedPrice(org, tier, { kind: 'TIER', price: 5, minQty: 10 })
    expect(itemOf(((await getProduct(t.db, org.owner, tier)) as Any).completeness, 'price_or_inquiry')!.ok).toBe(true)
  })

  it('attr:<key> 只认已确认且未过期的事实', async () => {
    const [k1, k2, k3, k4, k5] = requiredKeys('commercial_lighting')
    const id = await seedProduct(org, { categoryId: commercial })
    await seedFact(org, id, k1!)
    await seedFact(org, id, k2!, { validDays: 5 })
    await seedFact(org, id, k3!, { status: 'DRAFT' })
    await seedFact(org, id, k4!, { validDays: -2 })
    await seedFact(org, id, k5!, { status: 'EXPIRED', validDays: -2 })
    const other = await seedProduct(org, { categoryId: commercial })
    const k6 = requiredKeys('commercial_lighting')[5]!
    await seedFact(org, other, k6)
    const d: Any = await getProduct(t.db, org.owner, id)
    const ok = (k: string) => itemOf(d.completeness, `attr:${k}`)!.ok
    expect([ok(k1!), ok(k2!), ok(k3!), ok(k4!), ok(k5!), ok(k6)]).toEqual([true, true, false, false, false, false])
    expect(d.completeness.score).toBe(scoreOf(d.completeness))
  })

  it('上架门槛：75 分 precondition_failed（状态不变、不写版本）；80 分可上架并写版本', async () => {
    const keys = requiredKeys('commercial_lighting')
    const total = BASE_KEYS.length + keys.length
    // 需要的属性数：恰好落在 80 分以下一格与 80 分
    const need80 = Math.ceil(total * 0.8 - 1e-9) - BASE_KEYS.length
    expect(Math.round(((BASE_KEYS.length + need80 - 1) / total) * 100)).toBeLessThan(80)
    const id = await seedFullBase(org, commercial)
    for (const k of keys.slice(0, need80 - 1)) await seedFact(org, id, k)
    let d: Any = await getProduct(t.db, org.owner, id)
    expect(d.completeness.score).toBe(Math.round(((BASE_KEYS.length + need80 - 1) / total) * 100))
    expect(d.caps.canActivate).toBe(false)
    const before = await revCount(id)
    await expectAppError(setProductStatus(t.db, org.owner, id, 'ACTIVE'), 'precondition_failed')
    expect((await productRow(id))!.status).toBe('DRAFT')
    expect(await revCount(id)).toBe(before)

    await seedFact(org, id, keys[need80 - 1]!)
    d = await getProduct(t.db, org.owner, id)
    expect(d.completeness.score).toBeGreaterThanOrEqual(80)
    expect(d.caps.canActivate).toBe(true)
    await setProductStatus(t.db, org.owner, id, 'ACTIVE')
    expect((await productRow(id))!.status).toBe('ACTIVE')
    expect(await revCount(id)).toBe(before + 1)
    const last = (await revisionsOf(id)).at(-1)!
    expect((last.snapshot as Any).product.status).toBe('ACTIVE')
  })
})

// ---------------------------------------------------------------- 3. createProduct 与 slug

describe('3 createProduct', () => {
  let org: Org
  beforeAll(async () => {
    org = await seedOrg()
  })

  it('建草稿并写第 1 个版本（created，作者本人）', async () => {
    const ed = await addMember(org, 'EDITOR')
    const cat = await seedCategory(org)
    const id = await createProduct(t.db, ed, { nameZh: '新产品', modelNo: 'NP-100', sku: 'NP-SKU-100', categoryId: cat })
    expect(id).toMatch(UUID_RE)
    const r = await productRow(id)
    expect(r).toMatchObject({ tenant_id: org.tenantId, name_zh: '新产品', model_no: 'NP-100', sku: 'NP-SKU-100', category_id: cat, status: 'DRAFT' })
    const revs = await revisionsOf(id)
    expect(revs.length).toBe(1)
    expect(revs[0]).toMatchObject({ revision: 1, change_note: 'created', author_type: 'USER', author_id: ed.userId })
  })

  it('slug 由型号得出（小写、其他字符换 -）；无型号由名称得出', async () => {
    const a = await createProduct(t.db, org.owner, { nameZh: '面板灯', modelNo: 'PL-600X600' })
    expect((await productRow(a))!.slug).toBe('pl-600x600')
    const b = await createProduct(t.db, org.owner, { nameZh: '筒灯', modelNo: 'DL 9W' })
    expect((await productRow(b))!.slug).toBe('dl-9w')
    const c = await createProduct(t.db, org.owner, { nameZh: 'LED Panel Light' })
    expect((await productRow(c))!.slug).toBe('led-panel-light')
  })

  it('型号和名称都没有 ASCII 字母数字：p- 加 8 位随机', async () => {
    const a = await createProduct(t.db, org.owner, { nameZh: '吸顶灯' })
    const b = await createProduct(t.db, org.owner, { nameZh: '吸顶灯' })
    const sa = (await productRow(a))!.slug as string
    const sb = (await productRow(b))!.slug as string
    expect(sa).toMatch(/^p-[a-z0-9]{8}$/)
    expect(sb).toMatch(/^p-[a-z0-9]{8}$/)
    expect(sa).not.toBe(sb)
  })

  it('生成的 slug 重复：自动加 -2、-3', async () => {
    const m = `DUP${tag()}`
    const s = m.toLowerCase()
    const a = await createProduct(t.db, org.owner, { nameZh: '甲', modelNo: m })
    const b = await createProduct(t.db, org.owner, { nameZh: '乙', modelNo: m })
    const c = await createProduct(t.db, org.owner, { nameZh: '丙', modelNo: m })
    expect([(await productRow(a))!.slug, (await productRow(b))!.slug, (await productRow(c))!.slug]).toEqual([s, `${s}-2`, `${s}-3`])
  })

  it('显式 slug：格式不对 invalid_input，重复 conflict', async () => {
    const s = `my-slug-${tag()}`
    const id = await createProduct(t.db, org.owner, { nameZh: '显式', slug: s })
    expect((await productRow(id))!.slug).toBe(s)
    const n = await productsIn(org.tenantId)
    await expectAppError(createProduct(t.db, org.owner, { nameZh: '撞了', slug: s }), 'conflict')
    await expectAppError(createProduct(t.db, org.owner, { nameZh: '大写', slug: 'Bad-Slug' }), 'invalid_input')
    await expectAppError(createProduct(t.db, org.owner, { nameZh: '空格', slug: 'bad slug' }), 'invalid_input')
    await expectAppError(createProduct(t.db, org.owner, { nameZh: '空', slug: '' }), 'invalid_input')
    await expectAppError(createProduct(t.db, org.owner, { nameZh: '太长', slug: 'a'.repeat(101) }), 'invalid_input')
    expect(await productsIn(org.tenantId)).toBe(n)
    const ok = await createProduct(t.db, org.owner, { nameZh: '刚好', slug: 'b'.repeat(100) })
    expect((await productRow(ok))!.slug).toBe('b'.repeat(100))
  })

  it('长度与必填校验：invalid_input；sku 重复：conflict', async () => {
    const n = await productsIn(org.tenantId)
    await expectAppError(createProduct(t.db, org.owner, { nameZh: '' }), 'invalid_input')
    await expectAppError(createProduct(t.db, org.owner, { nameZh: 'x'.repeat(201) }), 'invalid_input')
    await expectAppError(createProduct(t.db, org.owner, {} as never), 'invalid_input')
    await expectAppError(createProduct(t.db, org.owner, { nameZh: '型号长', modelNo: 'm'.repeat(101) }), 'invalid_input')
    await expectAppError(createProduct(t.db, org.owner, { nameZh: 'SKU 长', sku: 's'.repeat(101) }), 'invalid_input')
    await expectAppError(createProduct(t.db, org.owner, { nameZh: '分类坏', categoryId: 'nope' }), 'invalid_input')
    await expectAppError(createProduct(t.db, org.owner, { nameZh: '分类不存在', categoryId: randomUUID() }), NOT_OURS)
    expect(await productsIn(org.tenantId)).toBe(n)
    const sku = `SKU-${tag()}`
    await createProduct(t.db, org.owner, { nameZh: 'SKU 一', sku })
    await expectAppError(createProduct(t.db, org.owner, { nameZh: 'SKU 二', sku }), 'conflict')
    expect(await productsIn(org.tenantId)).toBe(n + 1)
    const ok = await createProduct(t.db, org.owner, { nameZh: 'x'.repeat(200), modelNo: 'm'.repeat(100), sku: 's'.repeat(100) })
    expect(ok).toMatch(UUID_RE)
  })
})

// ---------------------------------------------------------------- 4. updateProduct

describe('4 updateProduct', () => {
  let org: Org
  let cat: string
  beforeAll(async () => {
    org = await seedOrg()
    cat = await seedCategory(org)
  })

  it('可改六个字段；有改动才写新版本，重复同一 patch 只写一次', async () => {
    const id = await createProduct(t.db, org.owner, { nameZh: '原名', modelNo: 'UP-1' })
    expect(await revCount(id)).toBe(1)
    const s = `new-slug-${tag()}`
    const patch = { nameZh: '新名', modelNo: 'UP-2', sku: `UPS-${tag()}`, slug: s, categoryId: cat, priceDisplay: 'INQUIRY' as const }
    await updateProduct(t.db, org.owner, id, patch)
    expect(await productRow(id)).toMatchObject({ name_zh: '新名', model_no: 'UP-2', sku: patch.sku, slug: s, category_id: cat, price_display: 'INQUIRY' })
    expect(await revCount(id)).toBe(2)
    await updateProduct(t.db, org.owner, id, patch)
    await updateProduct(t.db, org.owner, id, patch)
    await updateProduct(t.db, org.owner, id, {})
    expect(await revCount(id)).toBe(2)
    await updateProduct(t.db, org.owner, id, { priceDisplay: 'AUTO' })
    expect(await revCount(id)).toBe(3)
    expect((await productRow(id))!.price_display).toBe('AUTO')
  })

  it('null 清空型号、SKU、分类；名称、slug 不能清空', async () => {
    const id = await seedProduct(org, { modelNo: 'CLR-1', sku: `CLR-${tag()}`, categoryId: cat })
    await updateProduct(t.db, org.owner, id, { modelNo: null, sku: null, categoryId: null })
    expect(await productRow(id)).toMatchObject({ model_no: null, sku: null, category_id: null })
    const before = await productRow(id)
    await expectAppError(updateProduct(t.db, org.owner, id, { nameZh: null } as never), 'invalid_input')
    await expectAppError(updateProduct(t.db, org.owner, id, { slug: null } as never), 'invalid_input')
    await expectAppError(updateProduct(t.db, org.owner, id, { nameZh: '' }), 'invalid_input')
    await expectAppError(updateProduct(t.db, org.owner, id, { nameZh: 'x'.repeat(201) }), 'invalid_input')
    await expectAppError(updateProduct(t.db, org.owner, id, { modelNo: 'm'.repeat(101) }), 'invalid_input')
    await expectAppError(updateProduct(t.db, org.owner, id, { priceDisplay: 'HIDDEN' } as never), 'invalid_input')
    await expectAppError(updateProduct(t.db, org.owner, id, { slug: 'Not OK' }), 'invalid_input')
    expect((await productRow(id))!.name_zh).toBe(before!.name_zh)
    expect((await productRow(id))!.slug).toBe(before!.slug)
  })

  it('slug、sku 与别的产品重复：conflict；非 uuid invalid_input；不存在 not_found', async () => {
    const s = `taken-${tag()}`
    const sku = `TK-${tag()}`
    await seedProduct(org, { sku })
    await createProduct(t.db, org.owner, { nameZh: '占位', slug: s })
    const id = await seedProduct(org)
    const before = await revCount(id)
    await expectAppError(updateProduct(t.db, org.owner, id, { slug: s }), 'conflict')
    await expectAppError(updateProduct(t.db, org.owner, id, { sku }), 'conflict')
    expect(await revCount(id)).toBe(before)
    await expectAppError(updateProduct(t.db, org.owner, 'x', { nameZh: '坏 id' }), 'invalid_input')
    await expectAppError(updateProduct(t.db, org.owner, randomUUID(), { nameZh: '没有' }), 'not_found')
  })
})

// ---------------------------------------------------------------- 5. setProductStatus

describe('5 setProductStatus', () => {
  it('相同状态 invalid_transition；下架、回草稿各写版本；非法状态 invalid_input', async () => {
    const org = await seedOrg()
    const id = await seedProduct(org, { status: 'ACTIVE' })
    await expectAppError(setProductStatus(t.db, org.owner, id, 'ACTIVE'), 'invalid_transition')
    expect(await revCount(id)).toBe(0)
    await setProductStatus(t.db, org.owner, id, 'DISCONTINUED')
    expect((await productRow(id))!.status).toBe('DISCONTINUED')
    await expectAppError(setProductStatus(t.db, org.owner, id, 'DISCONTINUED'), 'invalid_transition')
    await setProductStatus(t.db, org.owner, id, 'DRAFT')
    expect((await productRow(id))!.status).toBe('DRAFT')
    await expectAppError(setProductStatus(t.db, org.owner, id, 'DRAFT'), 'invalid_transition')
    const revs = await revisionsOf(id)
    expect(revs.map((r) => r.revision)).toEqual([1, 2])
    expect(revs.map((r) => (r.snapshot as Any).product.status)).toEqual(['DISCONTINUED', 'DRAFT'])
    await expectAppError(setProductStatus(t.db, org.owner, id, 'SOLD_OUT' as never), 'invalid_input')
    await expectAppError(setProductStatus(t.db, org.owner, randomUUID(), 'DRAFT'), 'not_found')
  })

  it('从下架改回上架同样要过完整度门槛', async () => {
    const org = await seedOrg()
    const id = await seedProduct(org, { status: 'DISCONTINUED' })
    await expectAppError(setProductStatus(t.db, org.owner, id, 'ACTIVE'), 'precondition_failed')
    expect((await productRow(id))!.status).toBe('DISCONTINUED')
  })
})

// ---------------------------------------------------------------- 6. 变体

describe('6 变体', () => {
  let org: Org
  let pid: string
  beforeAll(async () => {
    org = await seedOrg()
    pid = await seedProduct(org)
  })

  it('addVariant 返回 id，写库并写版本', async () => {
    const before = await revCount(pid)
    const id = await addVariant(t.db, org.owner, pid, { modelNo: 'V-30W', sku: `VS-${tag()}`, optionValues: { wattage: '30W', cct: '4000K' } })
    expect(id).toMatch(UUID_RE)
    const v = (await variantsOf(pid)).find((x) => x.id === id)!
    expect(v).toMatchObject({ tenant_id: org.tenantId, model_no: 'V-30W', option_values: { wattage: '30W', cct: '4000K' } })
    expect(await revCount(pid)).toBe(before + 1)
    const id2 = await addVariant(t.db, org.owner, pid, { modelNo: 'V-BARE' })
    expect((await variantsOf(pid)).find((x) => x.id === id2)).toMatchObject({ sku: null, option_values: {} })
  })

  it('入参校验：invalid_input，且不写库', async () => {
    const n = (await variantsOf(pid)).length
    const r = await revCount(pid)
    const bad: unknown[] = [
      { modelNo: '' },
      { modelNo: 'm'.repeat(101) },
      { modelNo: 'B1', optionValues: { Color: 'red' } },
      { modelNo: 'B2', optionValues: { c: 'red' } },
      { modelNo: 'B3', optionValues: { '1abc': 'red' } },
      { modelNo: 'B4', optionValues: { color: '' } },
      { modelNo: 'B5', optionValues: { color: 'r'.repeat(101) } },
      { modelNo: 'B6', optionValues: { wattage: 30 } },
      { modelNo: 'B7', optionValues: Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`k${i}x`, 'v'])) },
      { modelNo: 'B8', optionValues: ['red'] },
      { modelNo: 'B9', sku: 's'.repeat(101) },
    ]
    for (const b of bad) await expectAppError(addVariant(t.db, org.owner, pid, b as never), 'invalid_input')
    expect((await variantsOf(pid)).length).toBe(n)
    expect(await revCount(pid)).toBe(r)
    const ten = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`k${i}x`, 'v'.repeat(100)]))
    const ok = await addVariant(t.db, org.owner, pid, { modelNo: 'm'.repeat(100), optionValues: ten })
    expect(ok).toMatch(UUID_RE)
  })

  it('同一产品型号重复、规格组合重复、SKU 重复：conflict；别的产品同型号可以', async () => {
    const p = await seedProduct(org)
    const sku = `VK-${tag()}`
    await addVariant(t.db, org.owner, p, { modelNo: 'DUP-M', sku, optionValues: { color: 'red' } })
    const r = await revCount(p)
    await expectAppError(addVariant(t.db, org.owner, p, { modelNo: 'DUP-M' }), 'conflict')
    await expectAppError(addVariant(t.db, org.owner, p, { modelNo: 'OTHER-M', optionValues: { color: 'red' } }), 'conflict')
    const p2 = await seedProduct(org)
    await expectAppError(addVariant(t.db, org.owner, p2, { modelNo: 'NEW-M', sku }), 'conflict')
    expect(await revCount(p)).toBe(r)
    expect((await variantsOf(p)).length).toBe(1)
    const id = await addVariant(t.db, org.owner, p2, { modelNo: 'DUP-M', optionValues: { color: 'red' } })
    expect(id).toMatch(UUID_RE)
  })

  it('updateVariant 改字段并写版本；冲突 conflict；非法 invalid_input', async () => {
    const p = await seedProduct(org)
    const a = await addVariant(t.db, org.owner, p, { modelNo: 'UA', optionValues: { color: 'red' } })
    await addVariant(t.db, org.owner, p, { modelNo: 'UB', optionValues: { color: 'blue' } })
    const r = await revCount(p)
    await updateVariant(t.db, org.owner, a, { modelNo: 'UA2', optionValues: { color: 'green' } })
    const row = (await variantsOf(p)).find((v) => v.id === a)!
    expect(row).toMatchObject({ model_no: 'UA2', option_values: { color: 'green' } })
    expect(await revCount(p)).toBe(r + 1)
    await expectAppError(updateVariant(t.db, org.owner, a, { modelNo: 'UB' }), 'conflict')
    await expectAppError(updateVariant(t.db, org.owner, a, { optionValues: { color: 'blue' } }), 'conflict')
    await expectAppError(updateVariant(t.db, org.owner, a, { modelNo: '' }), 'invalid_input')
    await expectAppError(updateVariant(t.db, org.owner, a, { optionValues: { Bad: 'x' } }), 'invalid_input')
    await expectAppError(updateVariant(t.db, org.owner, 'nope', { modelNo: 'X' }), 'invalid_input')
    await expectAppError(updateVariant(t.db, org.owner, randomUUID(), { modelNo: 'X' }), 'not_found')
    expect(await revCount(p)).toBe(r + 1)
  })

  it('removeVariant 删除并写版本；再删 not_found', async () => {
    const p = await seedProduct(org)
    const a = await addVariant(t.db, org.owner, p, { modelNo: 'RM-1' })
    const r = await revCount(p)
    await removeVariant(t.db, org.owner, a)
    expect((await variantsOf(p)).length).toBe(0)
    expect(await revCount(p)).toBe(r + 1)
    await expectAppError(removeVariant(t.db, org.owner, a), 'not_found')
    expect(await revCount(p)).toBe(r + 1)
  })
})

// ---------------------------------------------------------------- 7. 价格

describe('7 价格', () => {
  let org: Org
  beforeAll(async () => {
    org = await seedOrg()
  })

  it('四类价格都能加；新价格不公开；每次写版本', async () => {
    const p = await seedProduct(org)
    const r = await revCount(p)
    const tier = await addPrice(t.db, org.owner, p, { kind: 'TIER', currency: 'USD', priceMinor: 1250, minQty: 100 })
    const range = await addPrice(t.db, org.owner, p, { kind: 'RANGE', currency: 'USD', priceMinor: 1000, priceMaxMinor: 1500 })
    const cost = await addPrice(t.db, org.owner, p, { kind: 'COST', currency: 'USD', priceMinor: 600 })
    const floor = await addPrice(t.db, org.owner, p, { kind: 'FLOOR', currency: 'USD', priceMinor: 900 })
    for (const id of [tier, range, cost, floor]) expect(id).toMatch(UUID_RE)
    expect(await revCount(p)).toBe(r + 4)
    const rowsP = await pricesOf(p)
    expect(rowsP.every((x) => x.fact_id === null)).toBe(true)
    expect(rowsP.find((x) => x.id === tier)).toMatchObject({ kind: 'TIER', currency: 'USD', min_qty: expect.anything(), price_max_minor: null })
    expect(Number(rowsP.find((x) => x.id === tier)!.min_qty)).toBe(100)
    expect(Number(rowsP.find((x) => x.id === range)!.price_max_minor)).toBe(1500)
    const d: Any = await getProduct(t.db, org.owner, p)
    expect(d.prices.every((x: Any) => x.public === false)).toBe(true)
  })

  it('字段约束：TIER 要 minQty、RANGE 要 priceMaxMinor ≥ priceMinor，其他不许有；金额非负安全整数', async () => {
    const p = await seedProduct(org)
    const r = await revCount(p)
    const bad: unknown[] = [
      { kind: 'TIER', currency: 'USD', priceMinor: 100 },
      { kind: 'TIER', currency: 'USD', priceMinor: 100, minQty: 0 },
      { kind: 'TIER', currency: 'USD', priceMinor: 100, minQty: 1.5 },
      { kind: 'TIER', currency: 'USD', priceMinor: 100, minQty: 1, priceMaxMinor: 200 },
      { kind: 'RANGE', currency: 'USD', priceMinor: 100 },
      { kind: 'RANGE', currency: 'USD', priceMinor: 100, priceMaxMinor: 99 },
      { kind: 'RANGE', currency: 'USD', priceMinor: 100, priceMaxMinor: 200, minQty: 1 },
      { kind: 'COST', currency: 'USD', priceMinor: 100, minQty: 1 },
      { kind: 'COST', currency: 'USD', priceMinor: 100, priceMaxMinor: 200 },
      { kind: 'FLOOR', currency: 'USD', priceMinor: 100, minQty: 5 },
      { kind: 'COST', currency: 'USD', priceMinor: -1 },
      { kind: 'COST', currency: 'USD', priceMinor: 1.5 },
      { kind: 'COST', currency: 'USD', priceMinor: 2 ** 53 },
      { kind: 'COST', currency: 'USD', priceMinor: '100' },
      { kind: 'COST', currency: 'usd', priceMinor: 100 },
      { kind: 'COST', currency: 'US', priceMinor: 100 },
      { kind: 'MSRP', currency: 'USD', priceMinor: 100 },
      { kind: 'COST', currency: 'USD', priceMinor: 100, variantId: 'nope' },
    ]
    for (const b of bad) await expectAppError(addPrice(t.db, org.owner, p, b as never), 'invalid_input')
    expect((await pricesOf(p)).length).toBe(0)
    expect(await revCount(p)).toBe(r)
    const zero = await addPrice(t.db, org.owner, p, { kind: 'RANGE', currency: 'USD', priceMinor: 0, priceMaxMinor: 0 })
    expect(zero).toMatch(UUID_RE)
    const big = await addPrice(t.db, org.owner, p, { kind: 'COST', currency: 'USD', priceMinor: Number.MAX_SAFE_INTEGER })
    expect(big).toMatch(UUID_RE)
  })

  it('variantId 必须是本产品的变体', async () => {
    const p = await seedProduct(org)
    const p2 = await seedProduct(org)
    const v = await seedVariant(org, p)
    const v2 = await seedVariant(org, p2)
    await expectAppError(addPrice(t.db, org.owner, p, { kind: 'TIER', currency: 'USD', priceMinor: 1, minQty: 1, variantId: v2 }), NOT_OURS)
    await expectAppError(addPrice(t.db, org.owner, p, { kind: 'TIER', currency: 'USD', priceMinor: 1, minQty: 1, variantId: randomUUID() }), NOT_OURS)
    expect((await pricesOf(p)).length).toBe(0)
    const ok = await addPrice(t.db, org.owner, p, { kind: 'TIER', currency: 'USD', priceMinor: 1, minQty: 1, variantId: v })
    expect((await pricesOf(p)).find((x) => x.id === ok)!.variant_id).toBe(v)
  })

  it('同一组合重复：conflict；换变体、币种、起订量不算重复', async () => {
    const p = await seedProduct(org)
    const v = await seedVariant(org, p)
    await addPrice(t.db, org.owner, p, { kind: 'TIER', currency: 'USD', priceMinor: 100, minQty: 10 })
    await addPrice(t.db, org.owner, p, { kind: 'COST', currency: 'USD', priceMinor: 50 })
    const r = await revCount(p)
    await expectAppError(addPrice(t.db, org.owner, p, { kind: 'TIER', currency: 'USD', priceMinor: 99, minQty: 10 }), 'conflict')
    await expectAppError(addPrice(t.db, org.owner, p, { kind: 'COST', currency: 'USD', priceMinor: 40 }), 'conflict')
    expect(await revCount(p)).toBe(r)
    expect((await pricesOf(p)).length).toBe(2)
    await addPrice(t.db, org.owner, p, { kind: 'TIER', currency: 'USD', priceMinor: 99, minQty: 10, variantId: v })
    await addPrice(t.db, org.owner, p, { kind: 'TIER', currency: 'EUR', priceMinor: 99, minQty: 10 })
    await addPrice(t.db, org.owner, p, { kind: 'TIER', currency: 'USD', priceMinor: 90, minQty: 20 })
    await addPrice(t.db, org.owner, p, { kind: 'COST', currency: 'EUR', priceMinor: 40 })
    expect((await pricesOf(p)).length).toBe(6)
  })

  it('removePrice 删除并写版本；再删 not_found；非 uuid invalid_input', async () => {
    const p = await seedProduct(org)
    const id = await addPrice(t.db, org.owner, p, { kind: 'FLOOR', currency: 'USD', priceMinor: 10 })
    const r = await revCount(p)
    await removePrice(t.db, org.owner, id)
    expect((await pricesOf(p)).length).toBe(0)
    expect(await revCount(p)).toBe(r + 1)
    await expectAppError(removePrice(t.db, org.owner, id), 'not_found')
    await expectAppError(removePrice(t.db, org.owner, 'x'), 'invalid_input')
    expect(await revCount(p)).toBe(r + 1)
  })
})

// ---------------------------------------------------------------- 8. 文案

describe('8 文案', () => {
  let org: Org
  beforeAll(async () => {
    org = await seedOrg()
  })

  it('新建与更新（upsert）：同一语言只有一行，author_type=USER、edited_by 本人；每次写版本', async () => {
    const ed = await addMember(org, 'EDITOR')
    const p = await seedProduct(org)
    const r = await revCount(p)
    await saveCopy(t.db, ed, p, 'en', { title: 'First', sellingPoints: ['A'], applications: ['Office'] })
    let c = await copiesOf(p)
    expect(c.length).toBe(1)
    expect(c[0]).toMatchObject({ locale: 'en', title: 'First', author_type: 'USER', edited_by: ed.userId, selling_points: ['A'], applications: ['Office'] })
    await saveCopy(t.db, ed, p, 'en', { title: 'Second', description: 'Long text' })
    await saveCopy(t.db, ed, p, 'en', { title: 'Second', description: 'Long text' })
    c = await copiesOf(p)
    expect(c.length).toBe(1)
    expect(c[0]).toMatchObject({ title: 'Second', description: 'Long text' })
    await saveCopy(t.db, org.owner, p, 'zh-CN', { title: '中文' })
    expect((await copiesOf(p)).map((x) => x.locale)).toEqual(['en', 'zh-CN'])
    expect(await revCount(p)).toBeGreaterThanOrEqual(r + 3)
    const snap = (await revisionsOf(p)).at(-1)!.snap_text as string
    expect(snap).toContain('zh-CN')
  })

  it('改模型生成的文案：变成 USER、记下本人', async () => {
    const ed = await addMember(org, 'EDITOR')
    const p = await seedProduct(org)
    await seedCopyRow(org, p, 'de', { title: 'KI Titel', author: 'AI' })
    await saveCopy(t.db, ed, p, 'de', { title: 'Mein Titel' })
    const c = await copiesOf(p)
    expect(c.length).toBe(1)
    expect(c[0]).toMatchObject({ title: 'Mein Titel', author_type: 'USER', edited_by: ed.userId })
  })

  it('语言必须在站点语言表里；字段长度与条数：invalid_input', async () => {
    const p = await seedProduct(org)
    const r = await revCount(p)
    for (const loc of ['xx', 'EN', 'zh', 'en-US', '']) await expectAppError(saveCopy(t.db, org.owner, p, loc, { title: 'T' }), 'invalid_input')
    const bad: unknown[] = [
      { title: '' },
      { title: 't'.repeat(201) },
      { title: 'T', description: 'd'.repeat(10_001) },
      { title: 'T', sellingPoints: Array.from({ length: 11 }, () => 'p') },
      { title: 'T', sellingPoints: [''] },
      { title: 'T', sellingPoints: ['p'.repeat(201)] },
      { title: 'T', applications: Array.from({ length: 11 }, () => 'a') },
      { title: 'T', applications: [''] },
      { title: 'T', applications: ['a'.repeat(201)] },
      {},
    ]
    for (const b of bad) await expectAppError(saveCopy(t.db, org.owner, p, 'en', b as never), 'invalid_input')
    expect((await copiesOf(p)).length).toBe(0)
    expect(await revCount(p)).toBe(r)
    for (const loc of ['en', 'zh-CN', 'zh-TW', 'es', 'de', 'fr', 'pt', 'ar', 'ru', 'ja', 'vi', 'id', 'ms', 'th', 'ko']) {
      await saveCopy(t.db, org.owner, p, loc, {
        title: 't'.repeat(200),
        description: 'd'.repeat(10_000),
        sellingPoints: Array.from({ length: 10 }, () => 'p'.repeat(200)),
        applications: Array.from({ length: 10 }, () => 'a'.repeat(200)),
      })
    }
    expect((await copiesOf(p)).length).toBe(15)
  })

  it('不存在的产品：not_found', async () => {
    await expectAppError(saveCopy(t.db, org.owner, randomUUID(), 'en', { title: 'T' }), 'not_found')
  })
})

// ---------------------------------------------------------------- 9. 分类

describe('9 分类', () => {
  it('listCategories：先序、同级按 sort_order 与 name_zh；depth、path、productCount', async () => {
    const org = await seedOrg()
    const viewer = await addMember(org, 'VIEWER')
    const b = await seedCategory(org, { name: '乙根', sortOrder: 1 })
    const a = await seedCategory(org, { name: '甲根', sortOrder: 0 })
    const a2 = await seedCategory(org, { name: 'B 子', parentId: a, sortOrder: 0 })
    const a1 = await seedCategory(org, { name: 'A 子', parentId: a, sortOrder: 0 })
    const a1x = await seedCategory(org, { name: '孙', parentId: a1 })
    await seedProduct(org, { categoryId: a1x })
    await seedProduct(org, { categoryId: a1x })
    await seedProduct(org, { categoryId: b })
    for (const who of [org.owner, viewer]) {
      const cats: Any[] = await listCategories(t.db, who)
      expect(cats.map((c) => c.id)).toEqual([a, a1, a1x, a2, b])
      const by = (id: string) => cats.find((c) => c.id === id)
      expect(by(a1x)).toMatchObject({ parentId: a1, nameZh: '孙', depth: 3, path: '甲根 / A 子 / 孙', productCount: 2 })
      expect(by(a)).toMatchObject({ parentId: null, depth: 1, path: '甲根' })
      expect(by(a2)).toMatchObject({ parentId: a, depth: 2, path: '甲根 / B 子', productCount: 0 })
      expect(by(b)).toMatchObject({ depth: 1, productCount: 1 })
      expect(typeof by(b).slug).toBe('string')
    }
  })

  it('createCategory：slug 规则同产品，重复自动加 -2，显式重复 conflict；超过三级 invalid_input', async () => {
    const org = await seedOrg()
    const r1 = await createCategory(t.db, org.owner, { nameZh: 'Panel Lights' })
    expect(r1).toMatch(UUID_RE)
    const r2 = await createCategory(t.db, org.owner, { nameZh: 'Panel Lights' })
    const slugOf = async (id: string) => (await one(`SELECT slug FROM product_category WHERE id = $1`, [id]))!.slug
    expect(await slugOf(r1)).toBe('panel-lights')
    expect(await slugOf(r2)).toBe('panel-lights-2')
    const zh = await createCategory(t.db, org.owner, { nameZh: '面板灯' })
    expect(await slugOf(zh)).toMatch(/^[a-z0-9-]+$/)
    await expectAppError(createCategory(t.db, org.owner, { nameZh: '撞', slug: 'panel-lights' }), 'conflict')
    await expectAppError(createCategory(t.db, org.owner, { nameZh: '坏', slug: 'Bad Slug' }), 'invalid_input')
    await expectAppError(createCategory(t.db, org.owner, { nameZh: '' }), 'invalid_input')
    await expectAppError(createCategory(t.db, org.owner, { nameZh: 'x'.repeat(101) }), 'invalid_input')
    await expectAppError(createCategory(t.db, org.owner, { nameZh: '坏父', parentId: 'x' }), 'invalid_input')
    const l2 = await createCategory(t.db, org.owner, { nameZh: 'Level Two', parentId: r1 })
    const l3 = await createCategory(t.db, org.owner, { nameZh: 'Level Three', parentId: l2, slug: `l3-${tag()}` })
    const n = await categoriesIn(org.tenantId)
    await expectAppError(createCategory(t.db, org.owner, { nameZh: 'Level Four', parentId: l3 }), 'invalid_input')
    expect(await categoriesIn(org.tenantId)).toBe(n)
    const cats: Any[] = await listCategories(t.db, org.owner)
    expect(cats.find((c) => c.id === l3)).toMatchObject({ parentId: l2, depth: 3, path: 'Panel Lights / Level Two / Level Three', productCount: 0 })
    const ok = await createCategory(t.db, org.owner, { nameZh: 'x'.repeat(100) })
    expect(ok).toMatch(UUID_RE)
  })
})

// ---------------------------------------------------------------- 10. deleteProduct

describe('10 deleteProduct', () => {
  it('ACTIVE 不能删（invalid_transition）；DRAFT、DISCONTINUED 能删并写审计', async () => {
    const org = await seedOrg()
    const ed = await addMember(org, 'EDITOR')
    const active = await seedProduct(org, { status: 'ACTIVE', name: '在售品', modelNo: 'ACT-1' })
    await expectAppError(deleteProduct(t.db, ed, active), 'invalid_transition')
    expect(await productRow(active)).toBeDefined()
    expect((await rows(`SELECT 1 FROM audit_log WHERE target_id = $1`, [active])).length).toBe(0)

    for (const status of ['DRAFT', 'DISCONTINUED'] as const) {
      const name = `待删 ${status} ${tag()}`
      const model = `DEL-${tag()}`
      const id = await seedProduct(org, { status, name, modelNo: model })
      await seedVariant(org, id)
      await deleteProduct(t.db, ed, id)
      expect(await productRow(id)).toBeUndefined()
      const audits = await rows(`SELECT *, metadata::text AS meta FROM audit_log WHERE target_id = $1 AND action = 'product.delete'`, [id])
      expect(audits.length).toBe(1)
      expect(audits[0]).toMatchObject({ tenant_id: org.tenantId, actor_id: ed.userId })
      expect(audits[0]!.meta as string).toContain(name)
      expect(audits[0]!.meta as string).toContain(model)
      await expectAppError(deleteProduct(t.db, ed, id), 'not_found')
      expect((await rows(`SELECT 1 FROM audit_log WHERE target_id = $1 AND action = 'product.delete'`, [id])).length).toBe(1)
    }
    await expectAppError(deleteProduct(t.db, ed, 'nope'), 'invalid_input')
  })
})

// ---------------------------------------------------------------- 11. 版本快照

describe('11 版本快照', () => {
  it('revision 逐次 +1；快照含 product 七字段、变体、价格（含 COST、FLOOR）、文案；作者本人', async () => {
    const org = await seedOrg()
    const ed = await addMember(org, 'EDITOR')
    const cat = await seedCategory(org)
    const id = await createProduct(t.db, ed, { nameZh: '快照产品', modelNo: 'SNAP-1', categoryId: cat })
    await addVariant(t.db, ed, id, { modelNo: 'SNAP-V1', optionValues: { color: 'red' } })
    await addPrice(t.db, ed, id, { kind: 'TIER', currency: 'USD', priceMinor: 1000, minQty: 1 })
    await addPrice(t.db, ed, id, { kind: 'COST', currency: 'USD', priceMinor: 400 })
    await addPrice(t.db, ed, id, { kind: 'FLOOR', currency: 'USD', priceMinor: 700 })
    await saveCopy(t.db, ed, id, 'en', { title: 'Snapshot Panel' })
    await updateProduct(t.db, ed, id, { sku: 'SNAP-SKU', priceDisplay: 'INQUIRY' })
    const revs = await revisionsOf(id)
    expect(revs.map((r) => r.revision)).toEqual([1, 2, 3, 4, 5, 6, 7])
    for (const r of revs) expect(r).toMatchObject({ author_type: 'USER', author_id: ed.userId })
    const last = revs.at(-1)!
    const snap = last.snapshot as Any
    const row = await productRow(id)
    expect(snap.product).toEqual({
      nameZh: '快照产品',
      modelNo: 'SNAP-1',
      sku: 'SNAP-SKU',
      slug: row!.slug,
      status: 'DRAFT',
      priceDisplay: 'INQUIRY',
      categoryId: cat,
    })
    expect(Array.isArray(snap.variants)).toBe(true)
    expect(JSON.stringify(snap.variants)).toContain('SNAP-V1')
    expect(sorted(snap.prices.map((p: Any) => p.kind))).toEqual(['COST', 'FLOOR', 'TIER'])
    expect(JSON.stringify(snap.copies)).toContain('Snapshot Panel')
    expect(JSON.stringify(snap.copies)).toContain('"en"')
    const first = revs[0]!.snapshot as Any
    expect(first.product.nameZh).toBe('快照产品')
    expect(first.variants).toEqual([])
    expect(first.prices).toEqual([])
    expect(first.copies).toEqual([])

    const d: Any = await getProduct(t.db, ed, id)
    expect(d.revisions[0].revision).toBe(7)
    expect(d.revisions[0].snapshot).toEqual(snap)
    const viewer = await addMember(org, 'VIEWER')
    const dv: Any = await getProduct(t.db, viewer, id)
    expect(dv.revisions.map((r: Any) => r.revision)).toEqual([7, 6, 5, 4, 3, 2, 1])
    expect(dv.revisions.every((r: Any) => r.snapshot === undefined)).toBe(true)
    expect(JSON.stringify(dv)).not.toContain('"COST"')
  })
})
