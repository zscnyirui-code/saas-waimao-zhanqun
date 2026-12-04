// ADM-ASSET 验收（规格 docs/engineering/adm-asset-spec.md 第 A 节 0～12 与“测试约束”）：商户后台素材库的服务端仓库。
// 由非实现方编写并锁定，实现者不得修改。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite，已跑全量迁移）。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
// 被测函数只拿 t.db。造数据与断言库状态用库所有者连接（t.admin）切到 app_platform 直接写（上传不在本任务）；
// app_platform 下 b_require_session_user 不生效，所以“已确认权利”“已确认字幕”的夹具可以直接写确认人。被测动作本身一律走被测函数。
//
// 假设（规格没写死的地方）：
// - session 形如 { tenantId, userId }；非成员、已停用成员：forbidden。
// - 别的租户的、不存在的素材或派生文件：写操作抛 not_found；getAsset 返回 null。
//   attachToProduct 用别的租户的产品、别的产品的变体：按规格 invalid_input。
// - ASSET_GROUPS 的元素可以是字符串，也可以是带 key（或 id）的对象；只断言正好是规格的 8 个分组。
// - counts 的键是 8 个分组名，值为数字。
// - sizeBytes、focal、qualityScore 这类 bigint、numeric 列允许以字符串返回，用 Number() 比较。
// - 日期（validUntil）允许是 'YYYY-MM-DD' 字符串或 Date，按本地日期部件比较。
// - 标签“最多 20 个”只用 21 个互不相同的标签断言超限；“按小写去重”保留第一次出现的写法与顺序。
// - 焦点“保留三位小数”只用四舍五入与截断结果相同的值（0.12345 → 0.123）。
// - setAssetOrigin：规格写明“从 AI、图库改走的由数据库拒绝（precondition_failed）”，
//   因此 AI_GENERATED → AI_EDITED、AI_GENERATED → LICENSED_STOCK、LICENSED_STOCK → AI_GENERATED 都断言 precondition_failed 且来源不变。
// - confirmRights：素材已被别人确认过权利时，rights_confirmed_by 保持原确认人（规格“还没确认的”才写）。
// - attachToProduct 的 sort_order：只断言“该产品已有最大值 + 1”（产品已有行时）。
// - publicMissingAlt 按不同的图片计数（同一张图挂在两个产品上只算一张）；视频挂成 GALLERY 不算。
// - duplicates 里 sha256 相同的标 same_file；只 phash 相同的标 similar；不含自己、不含别的租户。
// - usages[].productName 只断言含产品中文名（是否带“ · 型号”规格没写）。
// - 列表排序“created_at 倒序、id”：id 没写方向，按升序断言（方向词只修饰紧跟的列）。
// - tag 的“1～40 字”：显式给空串按非法处理（invalid_input），不当作没给。
// - 审计：tenant_id 为本租户、actor_id 为本人、target_id 为素材 id；metadata 用 JSON 文本断言含有的键值。
// - 重放：同一挂图、同一取下、同一字幕确认、同一删除重放第二次被拒（conflict / not_found / invalid_transition），库里只生效一次、审计只一条。

import { randomBytes, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  ASSET_GROUPS,
  assetCapabilities,
  assetStats,
  attachToProduct,
  confirmRights,
  confirmSubtitle,
  deleteAsset,
  detachFromProduct,
  getAsset,
  listAssetProducts,
  listAssets,
  setAssetOrigin,
  updateAsset,
} from '../src/server/assets.ts'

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
type Kind = 'IMAGE' | 'VIDEO' | 'DOCUMENT'
type Origin = 'UPLOADED' | 'AI_GENERATED' | 'AI_EDITED' | 'LICENSED_STOCK'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

const tag = () => randomBytes(4).toString('hex')
const sha = () => randomBytes(32).toString('hex')
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const GROUPS = ['all', 'product', 'factory', 'certificate', 'video', 'ai', 'unused', 'rights']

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
      [tenantId, `as-${tg}`, `Lumen ${tg} Co., Ltd`],
    )
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '老板')`, [ownerId, `owner-${tg}@example.com`])
    const r = await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER') RETURNING id`, [tenantId, ownerId])
    return r[0]!.id as string
  })
  return { tenantId, ownerId, owner: { tenantId, userId: ownerId, membershipId } }
}

async function addMember(org: Org, role: Role, opts: { suspended?: boolean; name?: string } = {}): Promise<Member> {
  const userId = randomUUID()
  const tg = randomBytes(5).toString('hex')
  const membershipId = await asPlat(async (q) => {
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [
      userId,
      `${role.toLowerCase()}-${tg}@example.com`,
      opts.name ?? `成员-${tg}`,
    ])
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

async function seedProduct(org: Org, o: { name?: string; modelNo?: string } = {}): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(`INSERT INTO product (id, tenant_id, name_zh, model_no, slug, status) VALUES ($1, $2, $3, $4, $5, 'DRAFT')`, [
      id,
      org.tenantId,
      o.name ?? `面板灯${tag()}`,
      o.modelNo ?? `M-${tag()}`,
      `p-${tag()}-${tag()}`,
    ]),
  )
  return id
}

async function seedVariant(org: Org, productId: string, modelNo?: string): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(`INSERT INTO product_variant (id, tenant_id, product_id, model_no) VALUES ($1, $2, $3, $4)`, [id, org.tenantId, productId, modelNo ?? `V-${tag()}`]),
  )
  return id
}

async function seedSourceFile(org: Org, name: string): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(
      `INSERT INTO source_file (id, tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key)
       VALUES ($1, $2, 'IMAGE', $3, 'image/jpeg', 2048, $4, $5)`,
      [id, org.tenantId, name, sha(), `src/${id}`],
    ),
  )
  return id
}

interface AssetSeed {
  kind?: Kind
  origin?: Origin
  aiModel?: string | null
  aiProvider?: string | null
  key?: string
  mime?: string
  size?: number
  sha256?: string
  phash?: string | null
  width?: number | null
  height?: number | null
  tags?: string[]
  galleryGroup?: string | null
  factual?: boolean
  rightsIssues?: string[]
  rightsConfirmedBy?: string | null
  rightsNote?: string | null
  altText?: Record<string, string>
  focal?: { x: number; y: number } | null
  sourceFileId?: string | null
  derivedFrom?: string | null
  quality?: number | null
  createdAgoMin?: number
}
async function seedAsset(org: Org, o: AssetSeed = {}): Promise<string> {
  const id = randomUUID()
  const kind = o.kind ?? 'IMAGE'
  const origin = o.origin ?? 'UPLOADED'
  const ai = origin === 'AI_GENERATED' || origin === 'AI_EDITED'
  await asPlat((q) =>
    q(
      `INSERT INTO asset (id, tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, width, height, ai_model, ai_provider_code,
                          is_factual_depiction, rights_note, tags, rights_issues, rights_confirmed_by, rights_confirmed_at, alt_text,
                          focal_x, focal_y, source_file_id, derived_from_asset_id, quality_score, phash, gallery_group, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::text[], $16::text[], $17,
               CASE WHEN $17::uuid IS NULL THEN NULL ELSE now() END, $18::jsonb, $19, $20, $21, $22, $23, $24::bigint, $25,
               now() - make_interval(mins => $26::int))`,
      [
        id,
        org.tenantId,
        kind,
        origin,
        o.key ?? `t/${org.tenantId}/${id}.${kind === 'IMAGE' ? 'jpg' : kind === 'VIDEO' ? 'mp4' : 'pdf'}`,
        o.mime ?? (kind === 'IMAGE' ? 'image/jpeg' : kind === 'VIDEO' ? 'video/mp4' : 'application/pdf'),
        o.size ?? 1000,
        o.sha256 ?? sha(),
        o.width === undefined ? (kind === 'IMAGE' ? 1200 : null) : o.width,
        o.height === undefined ? (kind === 'IMAGE' ? 800 : null) : o.height,
        o.aiModel === undefined ? (ai ? 'img-model-1' : null) : o.aiModel,
        o.aiProvider ?? null,
        o.factual ?? false,
        o.rightsNote ?? null,
        o.tags ?? [],
        o.rightsIssues ?? [],
        o.rightsConfirmedBy ?? null,
        JSON.stringify(o.altText ?? {}),
        o.focal ? o.focal.x : null,
        o.focal ? o.focal.y : null,
        o.sourceFileId ?? null,
        o.derivedFrom ?? null,
        o.quality ?? null,
        o.phash ?? null,
        o.galleryGroup ?? null,
        o.createdAgoMin ?? 0,
      ],
    ),
  )
  return id
}

async function linkAsset(org: Org, productId: string, assetId: string, role: string, o: { variantId?: string | null; sortOrder?: number } = {}): Promise<void> {
  await asPlat((q) =>
    q(`INSERT INTO product_asset (tenant_id, product_id, asset_id, role, variant_id, sort_order) VALUES ($1, $2, $3, $4, $5, $6)`, [
      org.tenantId,
      productId,
      assetId,
      role,
      o.variantId ?? null,
      o.sortOrder ?? 0,
    ]),
  )
}

async function seedCertificate(org: Org, o: { scheme?: string; number?: string; displayAssetId?: string | null } = {}): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(`INSERT INTO certificate (id, tenant_id, scheme_code, cert_number, holder_name, display_asset_id) VALUES ($1, $2, $3, $4, 'Holder Co.', $5)`, [
      id,
      org.tenantId,
      o.scheme ?? 'CE',
      o.number ?? `N-${tag()}`,
      o.displayAssetId ?? null,
    ]),
  )
  return id
}

async function setBrandLogo(org: Org, assetId: string): Promise<void> {
  await asPlat((q) =>
    q(`INSERT INTO brand (tenant_id, logo_asset_id) VALUES ($1, $2) ON CONFLICT (tenant_id) DO UPDATE SET logo_asset_id = EXCLUDED.logo_asset_id`, [
      org.tenantId,
      assetId,
    ]),
  )
}

async function seedRendition(
  org: Org,
  assetId: string,
  o: { purpose: string; format: string; width?: number | null; height?: number | null; locale?: string | null; size?: number; confirmedBy?: string | null },
): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(
      `INSERT INTO asset_rendition (id, tenant_id, asset_id, purpose, format, width, height, locale, storage_key, mime_type, size_bytes, confirmed_by, confirmed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'application/octet-stream', $10, $11, CASE WHEN $11::uuid IS NULL THEN NULL ELSE now() END)`,
      [id, org.tenantId, assetId, o.purpose, o.format, o.width ?? null, o.height ?? null, o.locale ?? null, `r/${id}`, o.size ?? 100, o.confirmedBy ?? null],
    ),
  )
  return id
}

async function seedRights(
  org: Org,
  assetId: string,
  o: { kind: string; licensor?: string | null; licenseRef?: string | null; by: string; agoMin?: number; note?: string | null },
): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(
      `INSERT INTO asset_rights (id, tenant_id, asset_id, kind, licensor, license_ref, confirmed_by, confirmed_at, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now() - make_interval(mins => $8::int), $9)`,
      [id, org.tenantId, assetId, o.kind, o.licensor ?? null, o.licenseRef ?? null, o.by, o.agoMin ?? 0, o.note ?? null],
    ),
  )
  return id
}

const assetRow = (id: string) => one(`SELECT *, alt_text::text AS alt_json FROM asset WHERE id = $1`, [id])
const linksOf = (productId: string) => rows(`SELECT * FROM product_asset WHERE product_id = $1 ORDER BY sort_order, asset_id`, [productId])
const linkOf = (productId: string, assetId: string) => one(`SELECT * FROM product_asset WHERE product_id = $1 AND asset_id = $2`, [productId, assetId])
const rightsOf = (assetId: string) => rows(`SELECT * FROM asset_rights WHERE asset_id = $1 ORDER BY confirmed_at`, [assetId])
const renditionRow = (id: string) => one(`SELECT * FROM asset_rendition WHERE id = $1`, [id])
const auditOf = (targetId: string, action: string) =>
  rows(`SELECT *, metadata::text AS m FROM audit_log WHERE target_id = $1 AND action = $2 ORDER BY created_at`, [targetId, action])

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
const ids = (r: { items: { id: string }[] }) => r.items.map((i) => i.id)
const sorted = (a: readonly string[]) => [...a].sort()
function ymd(v: unknown): string {
  if (v instanceof Date) {
    const p = (n: number) => String(n).padStart(2, '0')
    return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`
  }
  return String(v).slice(0, 10)
}
function expectAudit(a: Record<string, unknown> | undefined, org: Org, actor: string): void {
  expect(a).toBeDefined()
  expect(a!.tenant_id).toBe(org.tenantId)
  expect(a!.actor_id).toBe(actor)
}

// ---------------------------------------------------------------- 0. 权限

describe('0 权限（product.manage）', () => {
  let org: Org
  let asset: string
  let pending: string
  let sub: string
  let pid: string
  beforeAll(async () => {
    org = await seedOrg()
    asset = await seedAsset(org, { tags: ['orig'] })
    pending = await seedAsset(org, { rightsIssues: ['FACE'] })
    const video = await seedAsset(org, { kind: 'VIDEO' })
    sub = await seedRendition(org, video, { purpose: 'SUBTITLE', format: 'VTT', locale: 'en' })
    pid = await seedProduct(org)
    await linkAsset(org, pid, asset, 'GALLERY')
  })

  it('财务：读写都 forbidden，库里不变', async () => {
    const f = await addMember(org, 'FINANCE')
    await expectAppError(listAssets(t.db, f, {}), 'forbidden')
    await expectAppError(getAsset(t.db, f, asset), 'forbidden')
    await expectAppError(assetStats(t.db, f), 'forbidden')
    await expectAppError(assetCapabilities(t.db, f), 'forbidden')
    await expectAppError(listAssetProducts(t.db, f), 'forbidden')
    await expectAppError(updateAsset(t.db, f, asset, { tags: ['x'] }), 'forbidden')
    await expectAppError(setAssetOrigin(t.db, f, pending, { origin: 'LICENSED_STOCK' }), 'forbidden')
    await expectAppError(confirmRights(t.db, f, pending, { kind: 'PORTRAIT_CONSENT' }), 'forbidden')
    await expectAppError(attachToProduct(t.db, f, asset, { productId: pid, role: 'MAIN' }), 'forbidden')
    await expectAppError(detachFromProduct(t.db, f, asset, pid), 'forbidden')
    await expectAppError(confirmSubtitle(t.db, f, sub), 'forbidden')
    await expectAppError(deleteAsset(t.db, f, pending), 'forbidden')
    expect((await assetRow(asset))!.tags).toEqual(['orig'])
    expect((await linkOf(pid, asset))!.role).toBe('GALLERY')
    expect((await assetRow(pending))!.rights_confirmed_by).toBeNull()
  })

  it('非成员、已停用成员：forbidden', async () => {
    const lone = await addLoneUser()
    const ls = { tenantId: org.tenantId, userId: lone }
    await expectAppError(listAssets(t.db, ls, {}), 'forbidden')
    await expectAppError(updateAsset(t.db, ls, asset, { tags: ['x'] }), 'forbidden')
    const s = await addMember(org, 'EDITOR', { suspended: true })
    await expectAppError(getAsset(t.db, s, asset), 'forbidden')
    await expectAppError(deleteAsset(t.db, s, pending), 'forbidden')
    expect(await assetRow(pending)).toBeDefined()
  })

  for (const role of ['SALES', 'VIEWER'] as const) {
    it(`${role}：能读（caps.canWrite=false、canDelete=false），所有写入 forbidden`, async () => {
      const m = await addMember(org, role)
      expect(ids(await listAssets(t.db, m, {}))).toContain(asset)
      const d: Any = await getAsset(t.db, m, pending)
      expect(d).not.toBeNull()
      expect(d.caps.canWrite).toBe(false)
      expect(d.caps.canDelete).toBe(false)
      expect(await assetCapabilities(t.db, m)).toEqual({ canWrite: false })
      expect(typeof (await assetStats(t.db, m)).total).toBe('number')
      expect(Array.isArray(await listAssetProducts(t.db, m))).toBe(true)

      await expectAppError(updateAsset(t.db, m, asset, { tags: ['ro'] }), 'forbidden')
      await expectAppError(setAssetOrigin(t.db, m, pending, { origin: 'LICENSED_STOCK' }), 'forbidden')
      await expectAppError(confirmRights(t.db, m, pending, { kind: 'PORTRAIT_CONSENT' }), 'forbidden')
      await expectAppError(attachToProduct(t.db, m, asset, { productId: pid, role: 'MAIN' }), 'forbidden')
      await expectAppError(detachFromProduct(t.db, m, asset, pid), 'forbidden')
      await expectAppError(confirmSubtitle(t.db, m, sub), 'forbidden')
      await expectAppError(deleteAsset(t.db, m, pending), 'forbidden')

      expect((await assetRow(asset))!.tags).toEqual(['orig'])
      expect((await assetRow(pending))!.origin).toBe('UPLOADED')
      expect((await assetRow(pending))!.rights_confirmed_by).toBeNull()
      expect(await rightsOf(pending)).toHaveLength(0)
      expect((await linkOf(pid, asset))!.role).toBe('GALLERY')
      expect((await renditionRow(sub))!.confirmed_at).toBeNull()
    })
  }

  for (const role of ['OWNER', 'ADMIN', 'EDITOR'] as const) {
    it(`${role}：能写（assetCapabilities.canWrite=true，updateAsset 生效）`, async () => {
      const m = role === 'OWNER' ? org.owner : await addMember(org, role)
      expect(await assetCapabilities(t.db, m)).toEqual({ canWrite: true })
      const d: Any = await getAsset(t.db, m, asset)
      expect(d.caps.canWrite).toBe(true)
      await updateAsset(t.db, m, asset, { rightsNote: `by ${role}` })
      expect((await assetRow(asset))!.rights_note).toBe(`by ${role}`)
    })
  }
})

// ---------------------------------------------------------------- 跨租户

describe('跨租户', () => {
  let a: Org
  let b: Org
  let bAsset: string
  let bSub: string
  let bProduct: string
  let bVariant: string
  let aAsset: string
  let aProduct: string
  beforeAll(async () => {
    a = await seedOrg()
    b = await seedOrg()
    bAsset = await seedAsset(b, { tags: ['b-tag'], rightsIssues: ['FACE'] })
    const bVideo = await seedAsset(b, { kind: 'VIDEO' })
    bSub = await seedRendition(b, bVideo, { purpose: 'SUBTITLE', format: 'VTT', locale: 'en' })
    bProduct = await seedProduct(b, { name: 'B 的产品', modelNo: 'B-1' })
    bVariant = await seedVariant(b, bProduct, 'B-1-V')
    await linkAsset(b, bProduct, bAsset, 'GALLERY')
    aAsset = await seedAsset(a)
    aProduct = await seedProduct(a, { name: 'A 的产品', modelNo: 'A-1' })
  })

  it('列表、统计、产品选项只含本租户；别的租户的素材详情为 null', async () => {
    const l = await listAssets(t.db, a.owner, {})
    expect(ids(l)).toEqual([aAsset])
    expect(l.total).toBe(1)
    expect(await getAsset(t.db, a.owner, bAsset)).toBeNull()
    expect((await assetStats(t.db, a.owner)).total).toBe(1)
    const ps = await listAssetProducts(t.db, a.owner)
    expect(ps.map((p: Any) => p.id)).toEqual([aProduct])
  })

  it('写别的租户的素材、派生文件：not_found，B 的数据不变', async () => {
    await expectAppError(updateAsset(t.db, a.owner, bAsset, { tags: ['hack'] }), 'not_found')
    await expectAppError(setAssetOrigin(t.db, a.owner, bAsset, { origin: 'LICENSED_STOCK' }), 'not_found')
    await expectAppError(confirmRights(t.db, a.owner, bAsset, { kind: 'PORTRAIT_CONSENT' }), 'not_found')
    await expectAppError(attachToProduct(t.db, a.owner, bAsset, { productId: aProduct, role: 'GALLERY' }), 'not_found')
    await expectAppError(detachFromProduct(t.db, a.owner, bAsset, bProduct), 'not_found')
    await expectAppError(confirmSubtitle(t.db, a.owner, bSub), 'not_found')
    await expectAppError(deleteAsset(t.db, a.owner, bAsset), 'not_found')
    const r = (await assetRow(bAsset))!
    expect(r.tags).toEqual(['b-tag'])
    expect(r.origin).toBe('UPLOADED')
    expect(r.rights_confirmed_by).toBeNull()
    expect(await rightsOf(bAsset)).toHaveLength(0)
    expect((await linkOf(bProduct, bAsset))!.role).toBe('GALLERY')
    expect((await renditionRow(bSub))!.confirmed_at).toBeNull()
    expect(await linksOf(aProduct)).toHaveLength(0)
  })

  it('把本租户素材挂到别的租户的产品、变体：invalid_input，什么都不写', async () => {
    await expectAppError(attachToProduct(t.db, a.owner, aAsset, { productId: bProduct, role: 'GALLERY' }), 'invalid_input')
    await expectAppError(attachToProduct(t.db, a.owner, aAsset, { productId: aProduct, role: 'GALLERY', variantId: bVariant }), 'invalid_input')
    expect(await linksOf(bProduct)).toHaveLength(1)
    expect(await linksOf(aProduct)).toHaveLength(0)
  })

  it('同一 sha256 在别的租户里不算重复', async () => {
    const s = sha()
    const mine = await seedAsset(a, { sha256: s })
    await seedAsset(b, { sha256: s })
    const d: Any = await getAsset(t.db, a.owner, mine)
    expect(d.duplicates).toEqual([])
  })
})

// ---------------------------------------------------------------- 1/2 分组与列表

describe('1/2 ASSET_GROUPS 与 listAssets', () => {
  let org: Org
  let pid: string
  let pid2: string
  const A: Record<string, string> = {}
  beforeAll(async () => {
    org = await seedOrg()
    pid = await seedProduct(org, { name: '分组产品' })
    pid2 = await seedProduct(org, { name: '另一个产品' })
    const src = await seedSourceFile(org, 'Factory-Photo.JPG')
    // 创建时间：a1 最新……a9 最旧
    A.a1 = await seedAsset(org, { createdAgoMin: 1, tags: ['Panel', 'LED'], altText: { vi: 'x', en: 'y', de: 'z' }, key: 'tenant/x/main-shot.jpg' })
    A.a2 = await seedAsset(org, { createdAgoMin: 2, galleryGroup: 'WORKSHOP', sourceFileId: src })
    A.a3 = await seedAsset(org, { createdAgoMin: 3, tags: ['cert'] })
    A.a4 = await seedAsset(org, { createdAgoMin: 4 })
    A.a5 = await seedAsset(org, { createdAgoMin: 5, kind: 'VIDEO' })
    A.a6 = await seedAsset(org, { createdAgoMin: 6, origin: 'AI_GENERATED', tags: ['led'] })
    A.a7 = await seedAsset(org, { createdAgoMin: 7, origin: 'LICENSED_STOCK', rightsIssues: ['THIRD_PARTY_LOGO'] })
    A.a8 = await seedAsset(org, { createdAgoMin: 8, rightsIssues: ['FACE'], rightsConfirmedBy: org.ownerId })
    A.a9 = await seedAsset(org, { createdAgoMin: 9, kind: 'DOCUMENT', origin: 'AI_EDITED' })
    await linkAsset(org, pid, A.a1!, 'MAIN')
    await linkAsset(org, pid2, A.a1!, 'GALLERY')
    await linkAsset(org, pid, A.a3!, 'CERTIFICATE')
    await seedCertificate(org, { displayAssetId: A.a4! })
    await linkAsset(org, pid, A.a5!, 'VIDEO')
    await linkAsset(org, pid, A.a6!, 'GALLERY')
    await setBrandLogo(org, A.a8!)
    await linkAsset(org, pid, A.a9!, 'DATASHEET')
  })

  it('ASSET_GROUPS 正好是规格的 8 个分组', () => {
    const keys = (ASSET_GROUPS as readonly Any[]).map((g) => (typeof g === 'string' ? g : (g.key ?? g.id)))
    expect(sorted(keys)).toEqual(sorted(GROUPS))
  })

  it('默认：第 1 页、每页 24，按 created_at 倒序；total 与 counts', async () => {
    const r: Any = await listAssets(t.db, org.owner, {})
    expect(r.page).toBe(1)
    expect(r.pageSize).toBe(24)
    expect(r.total).toBe(9)
    expect(ids(r)).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9'].map((k) => A[k]))
    expect(r.counts).toEqual({ all: 9, product: 2, factory: 1, certificate: 2, video: 1, ai: 2, unused: 2, rights: 1 })
  })

  it('各分组的筛选结果', async () => {
    const g = async (group: string) => sorted(ids(await listAssets(t.db, org.owner, { group } as Any)))
    expect(await g('product')).toEqual(sorted([A.a1!, A.a6!]))
    expect(await g('factory')).toEqual([A.a2])
    expect(await g('certificate')).toEqual(sorted([A.a3!, A.a4!]))
    expect(await g('video')).toEqual([A.a5])
    expect(await g('ai')).toEqual(sorted([A.a6!, A.a9!]))
    expect(await g('unused')).toEqual(sorted([A.a2!, A.a7!]))
    expect(await g('rights')).toEqual([A.a7])
    expect((await g('all')).length).toBe(9)
  })

  it('counts 不受 group 约束，受 kind、origin、productId、tag、q 约束', async () => {
    const base = { all: 9, product: 2, factory: 1, certificate: 2, video: 1, ai: 2, unused: 2, rights: 1 }
    expect((await listAssets(t.db, org.owner, { group: 'video' } as Any)).counts).toEqual(base)
    expect((await listAssets(t.db, org.owner, { kind: 'VIDEO' } as Any)).counts).toEqual({
      all: 1,
      product: 0,
      factory: 0,
      certificate: 0,
      video: 1,
      ai: 0,
      unused: 0,
      rights: 0,
    })
    const byOrigin: Any = await listAssets(t.db, org.owner, { origin: 'LICENSED_STOCK' } as Any)
    expect(ids(byOrigin)).toEqual([A.a7])
    expect(byOrigin.counts).toMatchObject({ all: 1, unused: 1, rights: 1, product: 0 })
    const byProduct: Any = await listAssets(t.db, org.owner, { productId: pid2 } as Any)
    expect(ids(byProduct)).toEqual([A.a1])
    expect(byProduct.counts).toMatchObject({ all: 1, product: 1, unused: 0 })
  })

  it('kind、origin、productId 筛选', async () => {
    expect(sorted(ids(await listAssets(t.db, org.owner, { kind: 'DOCUMENT' } as Any)))).toEqual([A.a9])
    expect(sorted(ids(await listAssets(t.db, org.owner, { origin: 'AI_GENERATED' } as Any)))).toEqual([A.a6])
    expect(sorted(ids(await listAssets(t.db, org.owner, { productId: pid } as Any)))).toEqual(sorted([A.a1!, A.a3!, A.a5!, A.a6!, A.a9!]))
  })

  it('tag 精确匹配、不区分大小写；不做包含匹配', async () => {
    expect(sorted(ids(await listAssets(t.db, org.owner, { tag: 'LED' } as Any)))).toEqual(sorted([A.a1!, A.a6!]))
    expect(ids(await listAssets(t.db, org.owner, { tag: 'pan' } as Any))).toEqual([])
    expect(ids(await listAssets(t.db, org.owner, { tag: 'panel' } as Any))).toEqual([A.a1])
  })

  it('q 在文件名与标签里不区分大小写包含', async () => {
    expect(ids(await listAssets(t.db, org.owner, { q: 'factory-ph' } as Any))).toEqual([A.a2])
    expect(ids(await listAssets(t.db, org.owner, { q: 'MAIN-SH' } as Any))).toEqual([A.a1])
    expect(ids(await listAssets(t.db, org.owner, { q: 'CER' } as Any))).toEqual([A.a3])
    const qc: Any = await listAssets(t.db, org.owner, { q: 'pane' } as Any)
    expect(ids(qc)).toEqual([A.a1])
    expect(qc.counts.all).toBe(1)
  })

  it('列表项字段：fileName 规则、altLocales 按字母序、rightsPending、usageCount', async () => {
    const r: Any = await listAssets(t.db, org.owner, {})
    const it1 = r.items.find((i: Any) => i.id === A.a1)
    for (const k of [
      'id',
      'fileName',
      'kind',
      'origin',
      'mimeType',
      'sizeBytes',
      'width',
      'height',
      'durationSec',
      'tags',
      'galleryGroup',
      'isFactualDepiction',
      'rightsPending',
      'altLocales',
      'usageCount',
      'createdAt',
    ])
      expect(it1).toHaveProperty(k)
    expect(it1.fileName).toBe('main-shot.jpg')
    expect(it1.altLocales).toEqual(['de', 'en', 'vi'])
    expect(it1.usageCount).toBe(2)
    expect(it1.kind).toBe('IMAGE')
    expect(it1.origin).toBe('UPLOADED')
    expect(it1.mimeType).toBe('image/jpeg')
    expect(Number(it1.sizeBytes)).toBe(1000)
    expect(it1.tags).toEqual(['Panel', 'LED'])
    expect(it1.rightsPending).toBe(false)
    const it2 = r.items.find((i: Any) => i.id === A.a2)
    expect(it2.fileName).toBe('Factory-Photo.JPG')
    expect(it2.galleryGroup).toBe('WORKSHOP')
    expect(it2.usageCount).toBe(0)
    expect(it2.altLocales).toEqual([])
    const it4 = r.items.find((i: Any) => i.id === A.a4)
    expect(it4.usageCount).toBe(1)
    const it7 = r.items.find((i: Any) => i.id === A.a7)
    expect(it7.rightsPending).toBe(true)
    const it8 = r.items.find((i: Any) => i.id === A.a8)
    expect(it8.rightsPending).toBe(false)
    expect(it8.usageCount).toBe(1)
  })

  it('分页：pageSize、page，不重不漏；pageSize 100 可用', async () => {
    const p1: Any = await listAssets(t.db, org.owner, { pageSize: 4, page: 1 } as Any)
    const p2: Any = await listAssets(t.db, org.owner, { pageSize: 4, page: 2 } as Any)
    const p3: Any = await listAssets(t.db, org.owner, { pageSize: 4, page: 3 } as Any)
    expect(p1.items).toHaveLength(4)
    expect(p3.items).toHaveLength(1)
    expect(p2.total).toBe(9)
    expect(p2.page).toBe(2)
    expect(p2.pageSize).toBe(4)
    expect([...ids(p1), ...ids(p2), ...ids(p3)]).toEqual(ids(await listAssets(t.db, org.owner, {})))
    expect((await listAssets(t.db, org.owner, { pageSize: 100 } as Any)).items).toHaveLength(9)
  })

  it('同一 created_at 按 id 排序', async () => {
    const o2 = await seedOrg()
    const x = await seedAsset(o2)
    const y = await seedAsset(o2)
    await asPlat((q) => q(`UPDATE asset SET created_at = '2026-01-01T00:00:00Z' WHERE id IN ($1, $2)`, [x, y]))
    expect(ids(await listAssets(t.db, o2.owner, {}))).toEqual(sorted([x, y]))
  })

  it('非法筛选：invalid_input', async () => {
    const bad: Any[] = [
      { group: 'foo' },
      { kind: 'AUDIO' },
      { origin: 'STOLEN' },
      { productId: 'not-a-uuid' },
      { tag: '' },
      { tag: 'x'.repeat(41) },
      { q: 'x'.repeat(101) },
      { page: 0 },
      { page: -1 },
      { page: 1.5 },
      { pageSize: 0 },
      { pageSize: 101 },
      { page: 2147483647, pageSize: 100 },
    ]
    const wrong: string[] = []
    for (const f of bad) {
      const e = await caught(listAssets(t.db, org.owner, f))
      if (!(e instanceof AppError) || e.code !== 'invalid_input') wrong.push(JSON.stringify(f))
    }
    expect(wrong, '这些筛选应当 invalid_input').toEqual([])
    // 边界内可用
    await listAssets(t.db, org.owner, { tag: 'x'.repeat(40), q: 'y'.repeat(100) } as Any)
  })
})

// ---------------------------------------------------------------- 3. getAsset

describe('3 getAsset', () => {
  let org: Org
  let pid: string
  let vid: string
  let other: Member
  beforeAll(async () => {
    org = await seedOrg()
    other = await addMember(org, 'EDITOR', { name: '小李' })
    pid = await seedProduct(org, { name: '详情产品', modelNo: 'DT-1' })
    vid = await seedVariant(org, pid, 'DT-1-W')
  })

  it('非 uuid：invalid_input；不存在：null', async () => {
    await expectAppError(getAsset(t.db, org.owner, 'abc'), 'invalid_input')
    expect(await getAsset(t.db, org.owner, randomUUID())).toBeNull()
  })

  it('详情字段：模型、替代文本、焦点、哈希、质量分、权利确认人、来源资料、派生自', async () => {
    const src = await seedSourceFile(org, 'brochure-p3.png')
    const parent = await seedAsset(org, { key: 'a/b/parent.jpg' })
    const s = sha()
    const id = await seedAsset(org, {
      origin: 'AI_EDITED',
      aiModel: 'edit-v2',
      aiProvider: 'acme',
      altText: { en: 'Panel light', vi: 'Đèn' },
      focal: { x: 0.25, y: 0.75 },
      sha256: s,
      quality: 0.875,
      rightsIssues: ['FACE'],
      rightsConfirmedBy: other.userId,
      rightsNote: '模特已签',
      sourceFileId: src,
      derivedFrom: parent,
    })
    const d: Any = await getAsset(t.db, org.owner, id)
    expect(d.id).toBe(id)
    expect(d.fileName).toBe('brochure-p3.png')
    expect(d.aiModel).toBe('edit-v2')
    expect(d.aiProvider).toBe('acme')
    expect(d.altText).toEqual({ en: 'Panel light', vi: 'Đèn' })
    expect(d.altLocales).toEqual(['en', 'vi'])
    expect(Number(d.focal.x)).toBe(0.25)
    expect(Number(d.focal.y)).toBe(0.75)
    expect(d.sha256).toBe(s)
    expect(Number(d.qualityScore)).toBe(0.875)
    expect(d.rightsIssues).toEqual(['FACE'])
    expect(d.rightsPending).toBe(false)
    expect(d.rightsConfirmedBy).toEqual({ id: other.userId, name: '小李' })
    expect(d.rightsConfirmedAt).toBeTruthy()
    expect(d.rightsNote).toBe('模特已签')
    expect(d.sourceFile).toEqual({ id: src, fileName: 'brochure-p3.png' })
    expect(d.derivedFrom).toEqual({ id: parent, fileName: 'parent.jpg' })
  })

  it('没有的为 null：focal、rightsConfirmedBy、sourceFile、derivedFrom', async () => {
    const id = await seedAsset(org)
    const d: Any = await getAsset(t.db, org.owner, id)
    expect(d.focal).toBeNull()
    expect(d.rightsConfirmedBy).toBeNull()
    expect(d.sourceFile).toBeNull()
    expect(d.derivedFrom).toBeNull()
    expect(d.altText).toEqual({})
    expect(d.renditions).toEqual([])
    expect(d.rights).toEqual([])
    expect(d.usages).toEqual([])
    expect(d.duplicates).toEqual([])
  })

  it('renditions 按用途、格式、宽度排序，字段齐全', async () => {
    const id = await seedAsset(org)
    await seedRendition(org, id, { purpose: 'RESPONSIVE', format: 'WEBP', width: 800, height: 533, size: 50 })
    await seedRendition(org, id, { purpose: 'RESPONSIVE', format: 'AVIF', width: 1600, height: 1066 })
    await seedRendition(org, id, { purpose: 'RESPONSIVE', format: 'WEBP', width: 400, height: 266 })
    await seedRendition(org, id, { purpose: 'POSTER', format: 'JPEG', width: 640, height: 360 })
    const d: Any = await getAsset(t.db, org.owner, id)
    expect(d.renditions.map((r: Any) => `${r.purpose}/${r.format}/${r.width}`)).toEqual([
      'POSTER/JPEG/640',
      'RESPONSIVE/AVIF/1600',
      'RESPONSIVE/WEBP/400',
      'RESPONSIVE/WEBP/800',
    ])
    const r800 = d.renditions[3]
    for (const k of ['id', 'purpose', 'format', 'width', 'height', 'locale', 'sizeBytes', 'confirmedAt']) expect(r800).toHaveProperty(k)
    expect(r800.height).toBe(533)
    expect(Number(r800.sizeBytes)).toBe(50)
    expect(r800.locale).toBeNull()
    expect(r800.confirmedAt).toBeNull()
  })

  it('rights 按确认时间倒序，带确认人', async () => {
    const id = await seedAsset(org, { origin: 'LICENSED_STOCK' })
    const old = await seedRights(org, id, { kind: 'STOCK_LICENSE', licensor: 'Shutter', licenseRef: 'L-1', by: org.ownerId, agoMin: 60 })
    const recent = await seedRights(org, id, { kind: 'LOGO_PERMISSION', by: other.userId, agoMin: 1, note: '品牌方邮件' })
    const d: Any = await getAsset(t.db, org.owner, id)
    expect(d.rights.map((r: Any) => r.id)).toEqual([recent, old])
    expect(d.rights[0]).toMatchObject({ kind: 'LOGO_PERMISSION', confirmedBy: { id: other.userId, name: '小李' }, note: '品牌方邮件' })
    expect(d.rights[1]).toMatchObject({ kind: 'STOCK_LICENSE', licensor: 'Shutter', licenseRef: 'L-1', confirmedBy: { id: org.ownerId, name: '老板' } })
    for (const k of ['id', 'kind', 'licensor', 'licenseRef', 'scope', 'validUntil', 'confirmedBy', 'confirmedAt', 'note']) expect(d.rights[0]).toHaveProperty(k)
  })

  it('usages：产品（含变体型号与角色）、品牌标志、证书展示图', async () => {
    const id = await seedAsset(org)
    const p2 = await seedProduct(org, { name: '第二个', modelNo: 'DT-2' })
    await linkAsset(org, pid, id, 'GALLERY', { variantId: vid })
    await linkAsset(org, p2, id, 'MAIN')
    await setBrandLogo(org, id)
    const cert = await seedCertificate(org, { scheme: 'ETL', number: 'ETL-778', displayAssetId: id })
    const d: Any = await getAsset(t.db, org.owner, id)
    expect(d.usageCount).toBe(4)
    const prod = d.usages.filter((u: Any) => u.type === 'product')
    expect(prod).toHaveLength(2)
    expect(prod.find((u: Any) => u.productId === pid)).toMatchObject({ variantModel: 'DT-1-W', role: 'GALLERY' })
    expect(prod.find((u: Any) => u.productId === p2)).toMatchObject({ variantModel: null, role: 'MAIN' })
    // productName 的写法规格没定死：只要求含中文名
    expect(prod.find((u: Any) => u.productId === pid).productName).toContain('详情产品')
    expect(prod.find((u: Any) => u.productId === p2).productName).toContain('第二个')
    expect(d.usages.filter((u: Any) => u.type === 'brand_logo')).toHaveLength(1)
    const c = d.usages.find((u: Any) => u.type === 'certificate')
    expect(c.certificateId).toBe(cert)
    expect(c.label).toContain('ETL')
    expect(c.label).toContain('ETL-778')
    expect(d.caps.canDelete).toBe(false)
    await setBrandLogo(org, await seedAsset(org)) // 还原品牌标志，免得影响后面
  })

  it('usages 最多 50 条', async () => {
    const id = await seedAsset(org)
    for (let i = 0; i < 52; i++) await linkAsset(org, await seedProduct(org), id, 'GALLERY')
    const d: Any = await getAsset(t.db, org.owner, id)
    expect(d.usages).toHaveLength(50)
    expect(d.usageCount).toBe(52)
  })

  it('duplicates：sha256 相同为 same_file、phash 相同为 similar；不含自己与无关素材', async () => {
    const s = sha()
    const me = await seedAsset(org, { sha256: s, phash: '123456789' })
    const same = await seedAsset(org, { sha256: s, key: 'k/same.jpg' })
    const sim = await seedAsset(org, { phash: '123456789', key: 'k/sim.jpg' })
    await seedAsset(org, { phash: '987654321' })
    const d: Any = await getAsset(t.db, org.owner, me)
    expect(d.duplicates).toHaveLength(2)
    expect(d.duplicates.find((x: Any) => x.id === same)).toEqual({ id: same, fileName: 'same.jpg', reason: 'same_file' })
    expect(d.duplicates.find((x: Any) => x.id === sim)).toEqual({ id: sim, fileName: 'sim.jpg', reason: 'similar' })
    // 两张都没有 phash 时不因“都为空”算相似
    const lone: Any = await getAsset(t.db, org.owner, await seedAsset(org))
    expect(lone.duplicates).toEqual([])
  })

  it('duplicates 最多 20 条', async () => {
    const s = sha()
    const me = await seedAsset(org, { sha256: s })
    for (let i = 0; i < 22; i++) await seedAsset(org, { sha256: s })
    const d: Any = await getAsset(t.db, org.owner, me)
    expect(d.duplicates).toHaveLength(20)
  })

  it('caps：canBeMain 只有实拍图片；canDelete 要有写权限且无引用', async () => {
    const real = await seedAsset(org)
    const ai = await seedAsset(org, { origin: 'AI_GENERATED' })
    const stock = await seedAsset(org, { origin: 'LICENSED_STOCK' })
    const video = await seedAsset(org, { kind: 'VIDEO' })
    expect(((await getAsset(t.db, org.owner, real)) as Any).caps).toEqual({ canWrite: true, canBeMain: true, canDelete: true })
    expect(((await getAsset(t.db, org.owner, ai)) as Any).caps.canBeMain).toBe(false)
    expect(((await getAsset(t.db, org.owner, stock)) as Any).caps.canBeMain).toBe(false)
    expect(((await getAsset(t.db, org.owner, video)) as Any).caps.canBeMain).toBe(false)
    await linkAsset(org, pid, real, 'DATASHEET')
    expect(((await getAsset(t.db, org.owner, real)) as Any).caps.canDelete).toBe(false)
  })
})

// ---------------------------------------------------------------- 4. updateAsset

describe('4 updateAsset', () => {
  let org: Org
  beforeAll(async () => {
    org = await seedOrg()
  })

  it('标签：去首尾空白，按小写去重保留第一次写法；写 asset.update 审计', async () => {
    const id = await seedAsset(org, { tags: ['old'] })
    await updateAsset(t.db, org.owner, id, { tags: [' Panel ', 'panel', 'LED', ' led ', 'Office'] })
    expect((await assetRow(id))!.tags).toEqual(['Panel', 'LED', 'Office'])
    const au = await auditOf(id, 'asset.update')
    expect(au).toHaveLength(1)
    expectAudit(au[0], org, org.ownerId)
    expect(au[0]!.target_type).toBe('asset')
    expect((au[0]!.metadata as Any).fields).toEqual(['tags'])
  })

  it('标签非法：超过 20 个、空白、超过 40 字、非字符串 → invalid_input，原值不变', async () => {
    const id = await seedAsset(org, { tags: ['keep'] })
    const many = Array.from({ length: 21 }, (_, i) => `t${i}`)
    await expectAppError(updateAsset(t.db, org.owner, id, { tags: many }), 'invalid_input')
    await expectAppError(updateAsset(t.db, org.owner, id, { tags: ['ok', '   '] }), 'invalid_input')
    await expectAppError(updateAsset(t.db, org.owner, id, { tags: ['x'.repeat(41)] }), 'invalid_input')
    await expectAppError(updateAsset(t.db, org.owner, id, { tags: [1] as never }), 'invalid_input')
    await expectAppError(updateAsset(t.db, org.owner, id, { tags: 'a,b' as never }), 'invalid_input')
    expect((await assetRow(id))!.tags).toEqual(['keep'])
    // 边界：20 个、40 字可以；去空白后 40 字也可以
    await updateAsset(t.db, org.owner, id, { tags: Array.from({ length: 20 }, (_, i) => `t${i}`) })
    expect((await assetRow(id))!.tags).toHaveLength(20)
    await updateAsset(t.db, org.owner, id, { tags: [`  ${'y'.repeat(40)}  `] })
    expect((await assetRow(id))!.tags).toEqual(['y'.repeat(40)])
    await updateAsset(t.db, org.owner, id, { tags: [] })
    expect((await assetRow(id))!.tags).toEqual([])
  })

  it('替代文本：与原有合并，值去空白，null 删除该语言', async () => {
    const id = await seedAsset(org, { altText: { en: 'A', vi: 'B' } })
    await updateAsset(t.db, org.owner, id, { altText: { de: '  Hallo  ', vi: null } })
    expect(JSON.parse((await assetRow(id))!.alt_json as string)).toEqual({ en: 'A', de: 'Hallo' })
    await updateAsset(t.db, org.owner, id, { altText: { 'zh-CN': '面板灯', en: 'Panel' } })
    expect(JSON.parse((await assetRow(id))!.alt_json as string)).toEqual({ en: 'Panel', de: 'Hallo', 'zh-CN': '面板灯' })
    const d: Any = await getAsset(t.db, org.owner, id)
    expect(d.altLocales).toEqual(['de', 'en', 'zh-CN'])
    const au = await auditOf(id, 'asset.update')
    expect((au[0]!.metadata as Any).fields).toEqual(['altText'])
  })

  it('替代文本非法：非站点语言、空串、全空白、超过 250 字、非字符串 → invalid_input，原值不变', async () => {
    const id = await seedAsset(org, { altText: { en: 'Keep' } })
    const bad: Any[] = [{ xx: 'x' }, { EN: 'x' }, { 'zh-cn': 'x' }, { en: '' }, { en: '   ' }, { en: 'x'.repeat(251) }, { en: 5 }, ['en']]
    for (const altText of bad) await expectAppError(updateAsset(t.db, org.owner, id, { altText } as Any), 'invalid_input')
    expect(JSON.parse((await assetRow(id))!.alt_json as string)).toEqual({ en: 'Keep' })
    await updateAsset(t.db, org.owner, id, { altText: { ko: 'x'.repeat(250) } })
    expect(JSON.parse((await assetRow(id))!.alt_json as string).ko).toHaveLength(250)
  })

  it('焦点：0～1、保留三位小数；null 清空；越界 invalid_input', async () => {
    const id = await seedAsset(org)
    await updateAsset(t.db, org.owner, id, { focal: { x: 0.12345, y: 1 } })
    let r = (await assetRow(id))!
    expect(Number(r.focal_x)).toBe(0.123)
    expect(Number(r.focal_y)).toBe(1)
    for (const focal of [{ x: 1.1, y: 0.5 }, { x: 0.5, y: -0.1 }, { x: 0.5 }, { x: '0.5', y: 0.5 }] as Any[])
      await expectAppError(updateAsset(t.db, org.owner, id, { focal }), 'invalid_input')
    r = (await assetRow(id))!
    expect(Number(r.focal_x)).toBe(0.123)
    await updateAsset(t.db, org.owner, id, { focal: null })
    r = (await assetRow(id))!
    expect(r.focal_x).toBeNull()
    expect(r.focal_y).toBeNull()
  })

  it('galleryGroup：五种之一或 null；其他 invalid_input', async () => {
    const id = await seedAsset(org)
    await updateAsset(t.db, org.owner, id, { galleryGroup: 'TESTING' })
    expect((await assetRow(id))!.gallery_group).toBe('TESTING')
    await expectAppError(updateAsset(t.db, org.owner, id, { galleryGroup: 'KITCHEN' } as Any), 'invalid_input')
    expect((await assetRow(id))!.gallery_group).toBe('TESTING')
    await updateAsset(t.db, org.owner, id, { galleryGroup: null })
    expect((await assetRow(id))!.gallery_group).toBeNull()
  })

  it('rightsNote：≤500 字或 null；超长 invalid_input', async () => {
    const id = await seedAsset(org)
    await updateAsset(t.db, org.owner, id, { rightsNote: 'n'.repeat(500) })
    expect((await assetRow(id))!.rights_note).toHaveLength(500)
    await expectAppError(updateAsset(t.db, org.owner, id, { rightsNote: 'n'.repeat(501) }), 'invalid_input')
    await updateAsset(t.db, org.owner, id, { rightsNote: null })
    expect((await assetRow(id))!.rights_note).toBeNull()
  })

  it('一次改多项：审计 fields 列出改动的字段名', async () => {
    const id = await seedAsset(org)
    await updateAsset(t.db, org.owner, id, { tags: ['a'], galleryGroup: 'TEAM', focal: { x: 0.5, y: 0.5 } })
    const au = await auditOf(id, 'asset.update')
    expect(sorted((au[0]!.metadata as Any).fields)).toEqual(sorted(['tags', 'galleryGroup', 'focal']))
  })

  it('空 patch：invalid_input，不写审计；非 uuid：invalid_input；不存在：not_found', async () => {
    const id = await seedAsset(org)
    await expectAppError(updateAsset(t.db, org.owner, id, {}), 'invalid_input')
    expect(await auditOf(id, 'asset.update')).toHaveLength(0)
    await expectAppError(updateAsset(t.db, org.owner, 'nope', { tags: ['a'] }), 'invalid_input')
    await expectAppError(updateAsset(t.db, org.owner, randomUUID(), { tags: ['a'] }), 'not_found')
  })
})

// ---------------------------------------------------------------- 5. setAssetOrigin

describe('5 setAssetOrigin', () => {
  let org: Org
  let pid: string
  beforeAll(async () => {
    org = await seedOrg()
    pid = await seedProduct(org)
  })

  it('实拍 → AI 生成（带模型）：来源、模型改好，is_factual_depiction 置 false；写 asset.origin 审计', async () => {
    const id = await seedAsset(org, { factual: true })
    await setAssetOrigin(t.db, org.owner, id, { origin: 'AI_GENERATED', aiModel: 'gen-x' })
    const r = (await assetRow(id))!
    expect(r.origin).toBe('AI_GENERATED')
    expect(r.ai_model).toBe('gen-x')
    expect(r.is_factual_depiction).toBe(false)
    const au = await auditOf(id, 'asset.origin')
    expect(au).toHaveLength(1)
    expectAudit(au[0], org, org.ownerId)
    expect(au[0]!.m).toContain('UPLOADED')
    expect(au[0]!.m).toContain('AI_GENERATED')
  })

  it('实拍 → 授权图库：不需要模型；被用作图集照样可以改', async () => {
    const id = await seedAsset(org, { factual: true })
    await linkAsset(org, pid, id, 'GALLERY')
    await setAssetOrigin(t.db, org.owner, id, { origin: 'LICENSED_STOCK' })
    const r = (await assetRow(id))!
    expect(r.origin).toBe('LICENSED_STOCK')
    expect(r.is_factual_depiction).toBe(false)
  })

  it('目标是 AI 而没有模型、模型为空或超过 100 字：invalid_input，来源不变', async () => {
    const id = await seedAsset(org)
    await expectAppError(setAssetOrigin(t.db, org.owner, id, { origin: 'AI_EDITED' }), 'invalid_input')
    await expectAppError(setAssetOrigin(t.db, org.owner, id, { origin: 'AI_GENERATED', aiModel: '' }), 'invalid_input')
    await expectAppError(setAssetOrigin(t.db, org.owner, id, { origin: 'AI_GENERATED', aiModel: 'm'.repeat(101) }), 'invalid_input')
    expect((await assetRow(id))!.origin).toBe('UPLOADED')
    await setAssetOrigin(t.db, org.owner, id, { origin: 'AI_EDITED', aiModel: 'm'.repeat(100) })
    expect((await assetRow(id))!.origin).toBe('AI_EDITED')
  })

  it('与当前相同：invalid_transition；目标 UPLOADED：invalid_transition；非法来源：invalid_input', async () => {
    const ai = await seedAsset(org, { origin: 'AI_GENERATED' })
    await expectAppError(setAssetOrigin(t.db, org.owner, ai, { origin: 'AI_GENERATED', aiModel: 'again' }), 'invalid_transition')
    await expectAppError(setAssetOrigin(t.db, org.owner, ai, { origin: 'UPLOADED' } as Any), 'invalid_transition')
    const real = await seedAsset(org)
    await expectAppError(setAssetOrigin(t.db, org.owner, real, { origin: 'UPLOADED' } as Any), 'invalid_transition')
    await expectAppError(setAssetOrigin(t.db, org.owner, real, { origin: 'FAKE' } as Any), 'invalid_input')
    expect((await assetRow(ai))!.origin).toBe('AI_GENERATED')
    expect((await assetRow(ai))!.ai_model).toBe('img-model-1')
    expect((await assetRow(real))!.origin).toBe('UPLOADED')
    expect(await auditOf(ai, 'asset.origin')).toHaveLength(0)
  })

  it('从 AI、图库改走：precondition_failed，来源不变', async () => {
    const ai = await seedAsset(org, { origin: 'AI_GENERATED' })
    await expectAppError(setAssetOrigin(t.db, org.owner, ai, { origin: 'AI_EDITED', aiModel: 'e' }), 'precondition_failed')
    await expectAppError(setAssetOrigin(t.db, org.owner, ai, { origin: 'LICENSED_STOCK' }), 'precondition_failed')
    const stock = await seedAsset(org, { origin: 'LICENSED_STOCK' })
    await expectAppError(setAssetOrigin(t.db, org.owner, stock, { origin: 'AI_GENERATED', aiModel: 'g' }), 'precondition_failed')
    expect((await assetRow(ai))!.origin).toBe('AI_GENERATED')
    expect((await assetRow(stock))!.origin).toBe('LICENSED_STOCK')
  })

  it('正被用作产品主图、证书图、证书展示图：precondition_failed，来源不变', async () => {
    const main = await seedAsset(org)
    await linkAsset(org, pid, main, 'MAIN')
    const certImg = await seedAsset(org)
    await linkAsset(org, pid, certImg, 'CERTIFICATE')
    const display = await seedAsset(org)
    await seedCertificate(org, { displayAssetId: display })
    for (const id of [main, certImg, display]) {
      await expectAppError(setAssetOrigin(t.db, org.owner, id, { origin: 'LICENSED_STOCK' }), 'precondition_failed')
      await expectAppError(setAssetOrigin(t.db, org.owner, id, { origin: 'AI_GENERATED', aiModel: 'g' }), 'precondition_failed')
      expect((await assetRow(id))!.origin).toBe('UPLOADED')
      expect(await auditOf(id, 'asset.origin')).toHaveLength(0)
    }
  })

  it('不存在：not_found；非 uuid：invalid_input', async () => {
    await expectAppError(setAssetOrigin(t.db, org.owner, randomUUID(), { origin: 'LICENSED_STOCK' }), 'not_found')
    await expectAppError(setAssetOrigin(t.db, org.owner, '123', { origin: 'LICENSED_STOCK' }), 'invalid_input')
  })
})

// ---------------------------------------------------------------- 6. confirmRights

describe('6 confirmRights', () => {
  let org: Org
  let editor: Member
  beforeAll(async () => {
    org = await seedOrg()
    editor = await addMember(org, 'EDITOR')
  })

  it('有未确认的权利问题：插入记录（本人确认），同时把 rights_confirmed_by 设为本人；写审计', async () => {
    const id = await seedAsset(org, { rightsIssues: ['THIRD_PARTY_LOGO'] })
    const rid = await confirmRights(t.db, editor, id, {
      kind: 'LOGO_PERMISSION',
      licensor: 'Brand X',
      scope: '官网与社媒',
      validUntil: '2030-06-30',
      note: '邮件授权',
    })
    expect(rid).toMatch(UUID_RE)
    const rs = await rightsOf(id)
    expect(rs).toHaveLength(1)
    expect(rs[0]).toMatchObject({ id: rid, kind: 'LOGO_PERMISSION', licensor: 'Brand X', scope: '官网与社媒', note: '邮件授权', confirmed_by: editor.userId })
    expect(ymd(rs[0]!.valid_until)).toBe('2030-06-30')
    const a = (await assetRow(id))!
    expect(a.rights_confirmed_by).toBe(editor.userId)
    expect(a.rights_confirmed_at).not.toBeNull()
    const au = await auditOf(id, 'asset.rights_confirm')
    expect(au).toHaveLength(1)
    expectAudit(au[0], org, editor.userId)
    expect(au[0]!.m).toContain('LOGO_PERMISSION')
    const d: Any = await getAsset(t.db, org.owner, id)
    expect(d.rightsPending).toBe(false)
  })

  it('没有权利问题：只插记录，rights_confirmed_by 仍为空', async () => {
    const id = await seedAsset(org, { origin: 'LICENSED_STOCK' })
    await confirmRights(t.db, org.owner, id, { kind: 'STOCK_LICENSE', licensor: 'Shutter', licenseRef: 'SS-123' })
    const rs = await rightsOf(id)
    expect(rs).toHaveLength(1)
    expect(rs[0]).toMatchObject({ kind: 'STOCK_LICENSE', licensor: 'Shutter', license_ref: 'SS-123', confirmed_by: org.ownerId })
    expect((await assetRow(id))!.rights_confirmed_by).toBeNull()
  })

  it('已被别人确认过：再加记录不改原确认人', async () => {
    const id = await seedAsset(org, { rightsIssues: ['FACE'], rightsConfirmedBy: org.ownerId })
    const before = (await assetRow(id))!
    await confirmRights(t.db, editor, id, { kind: 'PORTRAIT_CONSENT' })
    const after = (await assetRow(id))!
    expect(after.rights_confirmed_by).toBe(org.ownerId)
    expect(String(after.rights_confirmed_at)).toBe(String(before.rights_confirmed_at))
    expect(await rightsOf(id)).toHaveLength(1)
  })

  it('STOCK_LICENSE 缺 licensor 或 licenseRef：invalid_input，不插记录', async () => {
    const id = await seedAsset(org, { origin: 'LICENSED_STOCK', rightsIssues: ['THIRD_PARTY_WATERMARK'] })
    await expectAppError(confirmRights(t.db, org.owner, id, { kind: 'STOCK_LICENSE', licenseRef: 'R' }), 'invalid_input')
    await expectAppError(confirmRights(t.db, org.owner, id, { kind: 'STOCK_LICENSE', licensor: 'L' }), 'invalid_input')
    expect(await rightsOf(id)).toHaveLength(0)
    expect((await assetRow(id))!.rights_confirmed_by).toBeNull()
  })

  it('其他非法输入：invalid_input', async () => {
    const id = await seedAsset(org)
    const bad: Any[] = [
      { kind: 'COPYRIGHT' },
      { kind: 'LOGO_PERMISSION', licensor: 'x'.repeat(201) },
      { kind: 'LOGO_PERMISSION', licenseRef: 'x'.repeat(201) },
      { kind: 'LOGO_PERMISSION', scope: 'x'.repeat(501) },
      { kind: 'LOGO_PERMISSION', note: 'x'.repeat(501) },
      { kind: 'LOGO_PERMISSION', validUntil: '2030/01/01' },
      { kind: 'LOGO_PERMISSION', validUntil: '2030-13-01' },
      { kind: 'LOGO_PERMISSION', validUntil: '2030-02-30' },
    ]
    for (const input of bad) await expectAppError(confirmRights(t.db, org.owner, id, input), 'invalid_input')
    expect(await rightsOf(id)).toHaveLength(0)
    await expectAppError(confirmRights(t.db, org.owner, 'x', { kind: 'PORTRAIT_CONSENT' }), 'invalid_input')
    await expectAppError(confirmRights(t.db, org.owner, randomUUID(), { kind: 'PORTRAIT_CONSENT' }), 'not_found')
  })
})

// ---------------------------------------------------------------- 7/8. attachToProduct / detachFromProduct

describe('7 attachToProduct', () => {
  let org: Org
  let editor: Member
  beforeAll(async () => {
    org = await seedOrg()
    editor = await addMember(org, 'EDITOR')
  })

  it('实拍图挂成主图：MANUAL、本人确认、sort_order = 现有最大值 + 1；写 asset.attach 审计', async () => {
    const pid = await seedProduct(org)
    await linkAsset(org, pid, await seedAsset(org), 'GALLERY', { sortOrder: 5 })
    const id = await seedAsset(org)
    await attachToProduct(t.db, editor, id, { productId: pid, role: 'MAIN' })
    const l = (await linkOf(pid, id))!
    expect(l.role).toBe('MAIN')
    expect(l.match_method).toBe('MANUAL')
    expect(l.confirmed_by).toBe(editor.userId)
    expect(l.confirmed_at).not.toBeNull()
    expect(l.sort_order).toBe(6)
    expect(l.variant_id).toBeNull()
    expect(l.tenant_id).toBe(org.tenantId)
    const au = await auditOf(id, 'asset.attach')
    expect(au).toHaveLength(1)
    expectAudit(au[0], org, editor.userId)
    expect(au[0]!.m).toContain(pid)
    expect(au[0]!.m).toContain('MAIN')
  })

  it('AI 生成的图挂成主图：precondition_failed（B5 验收），什么都不写', async () => {
    const pid = await seedProduct(org)
    const ai = await seedAsset(org, { origin: 'AI_GENERATED' })
    await expectAppError(attachToProduct(t.db, org.owner, ai, { productId: pid, role: 'MAIN' }), 'precondition_failed')
    const edited = await seedAsset(org, { origin: 'AI_EDITED' })
    await expectAppError(attachToProduct(t.db, org.owner, edited, { productId: pid, role: 'MAIN' }), 'precondition_failed')
    expect(await linksOf(pid)).toHaveLength(0)
    expect(await auditOf(ai, 'asset.attach')).toHaveLength(0)
    // AI 图做图集可以
    await attachToProduct(t.db, org.owner, ai, { productId: pid, role: 'GALLERY' })
    expect((await linkOf(pid, ai))!.role).toBe('GALLERY')
  })

  it('图库图挂成证书图、主图：precondition_failed', async () => {
    const pid = await seedProduct(org)
    const stock = await seedAsset(org, { origin: 'LICENSED_STOCK' })
    await expectAppError(attachToProduct(t.db, org.owner, stock, { productId: pid, role: 'CERTIFICATE' }), 'precondition_failed')
    await expectAppError(attachToProduct(t.db, org.owner, stock, { productId: pid, role: 'MAIN' }), 'precondition_failed')
    expect(await linksOf(pid)).toHaveLength(0)
  })

  it('视频挂成主图、图片挂成视频：precondition_failed', async () => {
    const pid = await seedProduct(org)
    const video = await seedAsset(org, { kind: 'VIDEO' })
    await expectAppError(attachToProduct(t.db, org.owner, video, { productId: pid, role: 'MAIN' }), 'precondition_failed')
    const img = await seedAsset(org)
    await expectAppError(attachToProduct(t.db, org.owner, img, { productId: pid, role: 'VIDEO' }), 'precondition_failed')
    expect(await linksOf(pid)).toHaveLength(0)
    await attachToProduct(t.db, org.owner, video, { productId: pid, role: 'VIDEO' })
    expect((await linkOf(pid, video))!.role).toBe('VIDEO')
  })

  it('主图替换：已有别的主图时旧主图改成 GALLERY；变体的主图互不影响', async () => {
    const pid = await seedProduct(org)
    const vid = await seedVariant(org, pid)
    const oldMain = await seedAsset(org)
    const variantMain = await seedAsset(org)
    await linkAsset(org, pid, oldMain, 'MAIN')
    await linkAsset(org, pid, variantMain, 'MAIN', { variantId: vid })
    const next = await seedAsset(org)
    await attachToProduct(t.db, org.owner, next, { productId: pid, role: 'MAIN' })
    expect((await linkOf(pid, next))!.role).toBe('MAIN')
    expect((await linkOf(pid, oldMain))!.role).toBe('GALLERY')
    expect((await linkOf(pid, variantMain))!.role).toBe('MAIN')
    // 再给变体换主图
    const vNext = await seedAsset(org)
    await attachToProduct(t.db, org.owner, vNext, { productId: pid, role: 'MAIN', variantId: vid })
    const l = (await linkOf(pid, vNext))!
    expect(l.role).toBe('MAIN')
    expect(l.variant_id).toBe(vid)
    expect((await linkOf(pid, variantMain))!.role).toBe('GALLERY')
    expect((await linkOf(pid, next))!.role).toBe('MAIN')
    const mains = (await linksOf(pid)).filter((r) => r.role === 'MAIN')
    expect(mains).toHaveLength(2)
  })

  it('已挂着：角色相同 conflict（重放只生效一次）；角色不同就改角色并按主图规则处理', async () => {
    const pid = await seedProduct(org)
    const oldMain = await seedAsset(org)
    await linkAsset(org, pid, oldMain, 'MAIN')
    const id = await seedAsset(org)
    await attachToProduct(t.db, org.owner, id, { productId: pid, role: 'GALLERY' })
    await expectAppError(attachToProduct(t.db, org.owner, id, { productId: pid, role: 'GALLERY' }), 'conflict')
    await expectAppError(attachToProduct(t.db, org.owner, id, { productId: pid, role: 'GALLERY' }), 'conflict')
    expect((await linksOf(pid)).filter((r) => r.asset_id === id)).toHaveLength(1)
    expect(await auditOf(id, 'asset.attach')).toHaveLength(1)
    await attachToProduct(t.db, org.owner, id, { productId: pid, role: 'MAIN' })
    expect((await linkOf(pid, id))!.role).toBe('MAIN')
    expect((await linkOf(pid, oldMain))!.role).toBe('GALLERY')
    expect(await linksOf(pid)).toHaveLength(2)
  })

  it('权利未确认：precondition_failed；confirmRights 后可挂，rights_confirmed_by 为本人', async () => {
    const pid = await seedProduct(org)
    const id = await seedAsset(org, { rightsIssues: ['FACE', 'THIRD_PARTY_LOGO'] })
    await expectAppError(attachToProduct(t.db, editor, id, { productId: pid, role: 'GALLERY' }), 'precondition_failed')
    expect(await linksOf(pid)).toHaveLength(0)
    await confirmRights(t.db, editor, id, { kind: 'PORTRAIT_CONSENT', note: '员工签了同意书' })
    expect((await assetRow(id))!.rights_confirmed_by).toBe(editor.userId)
    await attachToProduct(t.db, editor, id, { productId: pid, role: 'MAIN' })
    expect((await linkOf(pid, id))!.role).toBe('MAIN')
  })

  it('非法入参：角色不对、产品不存在、非 uuid、变体不属于该产品 → invalid_input；素材不存在 → not_found', async () => {
    const pid = await seedProduct(org)
    const pOther = await seedProduct(org)
    const vOther = await seedVariant(org, pOther)
    const id = await seedAsset(org)
    await expectAppError(attachToProduct(t.db, org.owner, id, { productId: pid, role: 'BANNER' } as Any), 'invalid_input')
    await expectAppError(attachToProduct(t.db, org.owner, id, { productId: randomUUID(), role: 'GALLERY' }), 'invalid_input')
    await expectAppError(attachToProduct(t.db, org.owner, id, { productId: 'x', role: 'GALLERY' }), 'invalid_input')
    await expectAppError(attachToProduct(t.db, org.owner, id, { productId: pid, role: 'GALLERY', variantId: vOther }), 'invalid_input')
    await expectAppError(attachToProduct(t.db, org.owner, id, { productId: pid, role: 'GALLERY', variantId: 'v' }), 'invalid_input')
    await expectAppError(attachToProduct(t.db, org.owner, randomUUID(), { productId: pid, role: 'GALLERY' }), 'not_found')
    expect(await linksOf(pid)).toHaveLength(0)
  })

  it('其余角色（DATASHEET、MANUAL、PHOTOMETRIC、CERTIFICATE）可挂', async () => {
    const pid = await seedProduct(org)
    for (const role of ['DATASHEET', 'MANUAL', 'PHOTOMETRIC'] as const) {
      const id = await seedAsset(org, { kind: 'DOCUMENT' })
      await attachToProduct(t.db, org.owner, id, { productId: pid, role })
      expect((await linkOf(pid, id))!.role).toBe(role)
    }
    const cert = await seedAsset(org)
    await attachToProduct(t.db, org.owner, cert, { productId: pid, role: 'CERTIFICATE' })
    expect((await linkOf(pid, cert))!.role).toBe('CERTIFICATE')
  })
})

describe('8 detachFromProduct', () => {
  it('取下：删挂图行，写 asset.detach 审计；重放第二次 not_found，审计只一条', async () => {
    const org = await seedOrg()
    const pid = await seedProduct(org)
    const id = await seedAsset(org)
    await linkAsset(org, pid, id, 'GALLERY')
    await detachFromProduct(t.db, org.owner, id, pid)
    expect(await linkOf(pid, id)).toBeUndefined()
    await expectAppError(detachFromProduct(t.db, org.owner, id, pid), 'not_found')
    const au = await auditOf(id, 'asset.detach')
    expect(au).toHaveLength(1)
    expectAudit(au[0], org, org.ownerId)
    expect(await assetRow(id)).toBeDefined()
  })

  it('没挂着：not_found', async () => {
    const org = await seedOrg()
    const pid = await seedProduct(org)
    const id = await seedAsset(org)
    await expectAppError(detachFromProduct(t.db, org.owner, id, pid), 'not_found')
    await expectAppError(detachFromProduct(t.db, org.owner, id, randomUUID()), 'not_found')
  })
})

// ---------------------------------------------------------------- 9. confirmSubtitle

describe('9 confirmSubtitle', () => {
  let org: Org
  let editor: Member
  let video: string
  beforeAll(async () => {
    org = await seedOrg()
    editor = await addMember(org, 'EDITOR')
    video = await seedAsset(org, { kind: 'VIDEO' })
  })

  it('确认字幕：confirmed_by 本人、confirmed_at 有值；重放 invalid_transition，确认人不变', async () => {
    const sub = await seedRendition(org, video, { purpose: 'SUBTITLE', format: 'VTT', locale: 'vi' })
    await confirmSubtitle(t.db, editor, sub)
    const r = (await renditionRow(sub))!
    expect(r.confirmed_by).toBe(editor.userId)
    expect(r.confirmed_at).not.toBeNull()
    await expectAppError(confirmSubtitle(t.db, org.owner, sub), 'invalid_transition')
    expect((await renditionRow(sub))!.confirmed_by).toBe(editor.userId)
    const d: Any = await getAsset(t.db, org.owner, video)
    expect(d.renditions.find((x: Any) => x.id === sub).confirmedAt).toBeTruthy()
  })

  it('已确认的：invalid_transition', async () => {
    const sub = await seedRendition(org, video, { purpose: 'SUBTITLE', format: 'VTT', locale: 'en', confirmedBy: org.ownerId })
    await expectAppError(confirmSubtitle(t.db, editor, sub), 'invalid_transition')
    expect((await renditionRow(sub))!.confirmed_by).toBe(org.ownerId)
  })

  it('不是字幕：invalid_input；不存在：not_found；非 uuid：invalid_input', async () => {
    const poster = await seedRendition(org, video, { purpose: 'POSTER', format: 'JPEG', width: 640, height: 360 })
    await expectAppError(confirmSubtitle(t.db, org.owner, poster), 'invalid_input')
    expect((await renditionRow(poster))!.confirmed_at).toBeNull()
    await expectAppError(confirmSubtitle(t.db, org.owner, randomUUID()), 'not_found')
    await expectAppError(confirmSubtitle(t.db, org.owner, 'r1'), 'invalid_input')
  })
})

// ---------------------------------------------------------------- 10. deleteAsset

describe('10 deleteAsset', () => {
  let org: Org
  beforeAll(async () => {
    org = await seedOrg()
  })

  it('无引用：删除，派生文件与权利记录级联删除；写 asset.delete 审计（含 fileName、sha256）；重放 not_found', async () => {
    const s = sha()
    const id = await seedAsset(org, { sha256: s, key: 'x/y/to-delete.png' })
    const r1 = await seedRendition(org, id, { purpose: 'RESPONSIVE', format: 'WEBP', width: 400, height: 300 })
    await seedRights(org, id, { kind: 'LOGO_PERMISSION', by: org.ownerId })
    await deleteAsset(t.db, org.owner, id)
    expect(await assetRow(id)).toBeUndefined()
    expect(await renditionRow(r1)).toBeUndefined()
    expect(await rightsOf(id)).toHaveLength(0)
    const au = await auditOf(id, 'asset.delete')
    expect(au).toHaveLength(1)
    expectAudit(au[0], org, org.ownerId)
    expect(au[0]!.m).toContain('to-delete.png')
    expect(au[0]!.m).toContain(s)
    await expectAppError(deleteAsset(t.db, org.owner, id), 'not_found')
    expect(await auditOf(id, 'asset.delete')).toHaveLength(1)
  })

  it('被产品、品牌标志、证书展示图引用：precondition_failed，素材与引用都在', async () => {
    const pid = await seedProduct(org)
    const a1 = await seedAsset(org)
    await linkAsset(org, pid, a1, 'GALLERY')
    const a2 = await seedAsset(org)
    await setBrandLogo(org, a2)
    const a3 = await seedAsset(org)
    const cert = await seedCertificate(org, { displayAssetId: a3 })
    for (const id of [a1, a2, a3]) {
      await expectAppError(deleteAsset(t.db, org.owner, id), 'precondition_failed')
      expect(await assetRow(id)).toBeDefined()
      expect(await auditOf(id, 'asset.delete')).toHaveLength(0)
    }
    expect(await linkOf(pid, a1)).toBeDefined()
    expect((await one(`SELECT display_asset_id FROM certificate WHERE id = $1`, [cert]))!.display_asset_id).toBe(a3)
  })

  it('取下引用后可删', async () => {
    const pid = await seedProduct(org)
    const id = await seedAsset(org)
    await linkAsset(org, pid, id, 'GALLERY')
    await expectAppError(deleteAsset(t.db, org.owner, id), 'precondition_failed')
    await detachFromProduct(t.db, org.owner, id, pid)
    await deleteAsset(t.db, org.owner, id)
    expect(await assetRow(id)).toBeUndefined()
  })

  it('其他表的外键挡住（收款码图片）：precondition_failed', async () => {
    const id = await seedAsset(org)
    const host = `pay-${tag()}.example.com`
    await asPlat(async (q) => {
      await q(`INSERT INTO payment_link_domain (host, provider_label) VALUES ($1, 'TestPay')`, [host])
      await q(`INSERT INTO payment_link (tenant_id, kind, label, url, qr_asset_id) VALUES ($1, 'QR_CODE', '收款码', $2, $3)`, [
        org.tenantId,
        `https://${host}/pay/1`,
        id,
      ])
    })
    await expectAppError(deleteAsset(t.db, org.owner, id), 'precondition_failed')
    expect(await assetRow(id)).toBeDefined()
  })

  it('派生出别的素材的原图可删，派生图的 derived_from 置空', async () => {
    const parent = await seedAsset(org)
    const child = await seedAsset(org, { derivedFrom: parent, origin: 'AI_EDITED' })
    await deleteAsset(t.db, org.owner, parent)
    expect((await assetRow(child))!.derived_from_asset_id).toBeNull()
  })

  it('非 uuid：invalid_input；不存在：not_found', async () => {
    await expectAppError(deleteAsset(t.db, org.owner, 'zzz'), 'invalid_input')
    await expectAppError(deleteAsset(t.db, org.owner, randomUUID()), 'not_found')
  })
})

// ---------------------------------------------------------------- 11. assetStats

describe('11 assetStats', () => {
  it('各项数字', async () => {
    const org = await seedOrg()
    const p1 = await seedProduct(org)
    const p2 = await seedProduct(org)
    const dup = sha()
    // 图片
    const mainNoAlt = await seedAsset(org, { size: 1000, sha256: dup }) // 主图，无 en
    const galleryWithEn = await seedAsset(org, { size: 2000, altText: { en: 'ok' } }) // 图集，有 en
    const galleryViOnly = await seedAsset(org, { size: 3000, altText: { vi: 'chỉ' }, sha256: dup }) // 图集，只有 vi
    const aiImg = await seedAsset(org, { size: 400, origin: 'AI_GENERATED' }) // 未使用
    const certImg = await seedAsset(org, { size: 500 }) // 证书图，无 en，不算公开图
    const pending = await seedAsset(org, { size: 600, origin: 'LICENSED_STOCK', rightsIssues: ['THIRD_PARTY_WATERMARK'] }) // 未使用、待确认
    const confirmed = await seedAsset(org, { size: 700, rightsIssues: ['FACE'], rightsConfirmedBy: org.ownerId, sha256: sha() }) // 品牌标志
    // 视频与文档
    const video = await seedAsset(org, { kind: 'VIDEO', size: 10_000 }) // 挂成 GALLERY，不算图片
    const doc = await seedAsset(org, { kind: 'DOCUMENT', size: 800, origin: 'AI_EDITED' }) // 说明书
    const dup2a = sha()
    await seedAsset(org, { size: 1, sha256: dup2a }) // 未使用
    await seedAsset(org, { size: 1, sha256: dup2a }) // 未使用
    await linkAsset(org, p1, mainNoAlt, 'MAIN')
    await linkAsset(org, p2, mainNoAlt, 'GALLERY') // 同一张图两处，只算一张
    await linkAsset(org, p1, galleryWithEn, 'GALLERY')
    await linkAsset(org, p1, galleryViOnly, 'GALLERY')
    await linkAsset(org, p1, certImg, 'CERTIFICATE')
    await linkAsset(org, p1, video, 'GALLERY')
    await linkAsset(org, p1, doc, 'MANUAL')
    await setBrandLogo(org, confirmed)
    await seedRendition(org, galleryWithEn, { purpose: 'RESPONSIVE', format: 'WEBP', width: 400, height: 300, size: 111 })
    await seedRendition(org, video, { purpose: 'SUBTITLE', format: 'VTT', locale: 'en', size: 22 })

    const s: Any = await assetStats(t.db, org.owner)
    expect(s.total).toBe(11)
    expect(Number(s.storageBytes)).toBe(1000 + 2000 + 3000 + 400 + 500 + 600 + 700 + 10_000 + 800 + 1 + 1 + 111 + 22)
    expect(s.byKind).toEqual({ IMAGE: 9, VIDEO: 1, DOCUMENT: 1 })
    expect(s.aiCount).toBe(2)
    expect(s.unusedCount).toBe(4) // aiImg、pending、两张 dup2a
    expect(s.rightsPending).toBe(1)
    expect(s.publicMissingAlt).toBe(2) // mainNoAlt、galleryViOnly
    expect(s.duplicateGroups).toBe(2)
    void aiImg
    void pending
  })

  it('空租户：全为 0', async () => {
    const org = await seedOrg()
    const s: Any = await assetStats(t.db, org.owner)
    expect(s.total).toBe(0)
    expect(Number(s.storageBytes)).toBe(0)
    expect(s.byKind).toEqual({ IMAGE: 0, VIDEO: 0, DOCUMENT: 0 })
    expect(s).toMatchObject({ aiCount: 0, unusedCount: 0, rightsPending: 0, publicMissingAlt: 0, duplicateGroups: 0 })
  })

  it('补上英文替代文本、确认权利后数字随之变化', async () => {
    const org = await seedOrg()
    const pid = await seedProduct(org)
    const img = await seedAsset(org, { rightsIssues: ['FACE'] })
    await asPlat((q) => q(`INSERT INTO product_asset (tenant_id, product_id, asset_id, role) VALUES ($1, $2, $3, 'GALLERY')`, [org.tenantId, pid, img]))
    let s: Any = await assetStats(t.db, org.owner)
    expect(s.publicMissingAlt).toBe(1)
    expect(s.rightsPending).toBe(1)
    await updateAsset(t.db, org.owner, img, { altText: { en: 'Light' } })
    await confirmRights(t.db, org.owner, img, { kind: 'PORTRAIT_CONSENT' })
    s = await assetStats(t.db, org.owner)
    expect(s.publicMissingAlt).toBe(0)
    expect(s.rightsPending).toBe(0)
  })
})

// ---------------------------------------------------------------- 12. assetCapabilities / listAssetProducts

describe('12 assetCapabilities 与 listAssetProducts', () => {
  it('listAssetProducts：本租户产品，名称“中文名 · 型号”，带变体', async () => {
    const org = await seedOrg()
    const p = await seedProduct(org, { name: '吸顶灯', modelNo: 'CL-9' })
    const v1 = await seedVariant(org, p, 'CL-9-3000K')
    const v2 = await seedVariant(org, p, 'CL-9-4000K')
    const q = await seedProduct(org, { name: '筒灯', modelNo: 'DL-1' })
    const list: Any[] = await listAssetProducts(t.db, org.owner)
    expect(sorted(list.map((x) => x.id))).toEqual(sorted([p, q]))
    const pp = list.find((x) => x.id === p)
    expect(pp.name).toBe('吸顶灯 · CL-9')
    expect(sorted(pp.variants.map((v: Any) => v.id))).toEqual(sorted([v1, v2]))
    expect(pp.variants.find((v: Any) => v.id === v1).modelNo).toBe('CL-9-3000K')
    expect(list.find((x) => x.id === q).variants).toEqual([])
    expect(list.find((x) => x.id === q).name).toBe('筒灯 · DL-1')
  })

  it('listAssetProducts 最多 200 个', async () => {
    const org = await seedOrg()
    await asPlat(async (qq) => {
      for (let i = 0; i < 205; i++)
        await qq(`INSERT INTO product (tenant_id, name_zh, model_no, slug, status) VALUES ($1, $2, $3, $4, 'DRAFT')`, [
          org.tenantId,
          `批量${i}`,
          `B-${i}`,
          `b-${i}-${tag()}`,
        ])
    })
    expect(await listAssetProducts(t.db, org.owner)).toHaveLength(200)
  })
})
