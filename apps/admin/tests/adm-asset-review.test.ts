// ADM-ASSET 安全预审修复的回归测试（规格 docs/engineering/adm-asset-spec.md 第 C 节“已修”：C1、C4、C5 与“同角色换变体”）。
// 由非实现方编写并锁定，实现者不得修改。搭建与造数据照抄 adm-asset-assets.test.ts。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite，已跑全量迁移）。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
//
// 假设（规格没写死的地方）：
// - C1“晚于今天（UTC）”：今天与更早的日期都 invalid_input；“今天”按 new Date().toISOString() 的 UTC 日期取。
// - C1 被拒时什么都不写：不插 asset_rights、不改 rights_confirmed_*、不写 asset.rights_confirm 审计。
// - C4 setAssetOrigin 的拒绝发生在任何写入之前：来源、ai_model 不变，不写 asset.origin 审计。
// - C5：无写权限角色拿到的 rights[i] 仍带这四个键，只是值为 null（不是删掉键）。
// - 换变体按“改动”处理：product_asset 仍只有一行（同一产品同一素材一行），variant_id 改为新变体。

import { randomBytes, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assetStats, attachToProduct, confirmRights, getAsset, listAssets, setAssetOrigin } from '../src/server/assets.ts'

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
type Origin = 'UPLOADED' | 'AI_GENERATED' | 'AI_EDITED' | 'LICENSED_STOCK'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

const tag = () => randomBytes(4).toString('hex')
const sha = () => randomBytes(32).toString('hex')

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
      [tenantId, `ar-${tg}`, `Lumen ${tg} Co., Ltd`],
    )
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '老板')`, [ownerId, `owner-${tg}@example.com`])
    const r = await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER') RETURNING id`, [tenantId, ownerId])
    return r[0]!.id as string
  })
  return { tenantId, ownerId, owner: { tenantId, userId: ownerId, membershipId } }
}

async function addMember(org: Org, role: Role, opts: { name?: string } = {}): Promise<Member> {
  const userId = randomUUID()
  const tg = randomBytes(5).toString('hex')
  const membershipId = await asPlat(async (q) => {
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [
      userId,
      `${role.toLowerCase()}-${tg}@example.com`,
      opts.name ?? `成员-${tg}`,
    ])
    const r = await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3) RETURNING id`, [org.tenantId, userId, role])
    return r[0]!.id as string
  })
  return { tenantId: org.tenantId, userId, membershipId }
}

async function seedProduct(org: Org): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(`INSERT INTO product (id, tenant_id, name_zh, model_no, slug, status) VALUES ($1, $2, $3, $4, $5, 'DRAFT')`, [
      id,
      org.tenantId,
      `面板灯${tag()}`,
      `M-${tag()}`,
      `p-${tag()}-${tag()}`,
    ]),
  )
  return id
}

async function seedVariant(org: Org, productId: string): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(`INSERT INTO product_variant (id, tenant_id, product_id, model_no) VALUES ($1, $2, $3, $4)`, [id, org.tenantId, productId, `V-${tag()}`]),
  )
  return id
}

async function seedAsset(org: Org, o: { origin?: Origin; rightsIssues?: string[]; rightsConfirmedBy?: string | null } = {}): Promise<string> {
  const id = randomUUID()
  const origin = o.origin ?? 'UPLOADED'
  const ai = origin === 'AI_GENERATED' || origin === 'AI_EDITED'
  await asPlat((q) =>
    q(
      `INSERT INTO asset (id, tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, width, height, ai_model,
                          rights_issues, rights_confirmed_by, rights_confirmed_at)
       VALUES ($1, $2, 'IMAGE', $3, $4, 'image/jpeg', 1000, $5, 1200, 800, $6, $7::text[], $8,
               CASE WHEN $8::uuid IS NULL THEN NULL ELSE now() END)`,
      [id, org.tenantId, origin, `t/${org.tenantId}/${id}.jpg`, sha(), ai ? 'img-model-1' : null, o.rightsIssues ?? [], o.rightsConfirmedBy ?? null],
    ),
  )
  return id
}

async function seedRights(
  org: Org,
  assetId: string,
  o: {
    kind: string
    licensor?: string | null
    licenseRef?: string | null
    scope?: string | null
    validUntil?: string | null
    by: string
    note?: string | null
  },
): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(
      `INSERT INTO asset_rights (id, tenant_id, asset_id, kind, licensor, license_ref, scope, valid_until, confirmed_by, confirmed_at, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date, $9, now(), $10)`,
      [id, org.tenantId, assetId, o.kind, o.licensor ?? null, o.licenseRef ?? null, o.scope ?? null, o.validUntil ?? null, o.by, o.note ?? null],
    ),
  )
  return id
}

async function seedPaymentQr(org: Org, assetId: string): Promise<void> {
  const host = `pay-${tag()}.example.com`
  await asPlat(async (q) => {
    await q(`INSERT INTO payment_link_domain (host, provider_label) VALUES ($1, 'TestPay')`, [host])
    await q(`INSERT INTO payment_link (tenant_id, kind, label, url, qr_asset_id) VALUES ($1, 'QR_CODE', '收款码', $2, $3)`, [
      org.tenantId,
      `https://${host}/pay/1`,
      assetId,
    ])
  })
}

const assetRow = (id: string) => one(`SELECT * FROM asset WHERE id = $1`, [id])
const linksOf = (productId: string) => rows(`SELECT * FROM product_asset WHERE product_id = $1 ORDER BY sort_order, asset_id`, [productId])
const linkOf = (productId: string, assetId: string) => one(`SELECT * FROM product_asset WHERE product_id = $1 AND asset_id = $2`, [productId, assetId])
const rightsOf = (assetId: string) => rows(`SELECT * FROM asset_rights WHERE asset_id = $1 ORDER BY confirmed_at`, [assetId])
const auditOf = (targetId: string, action: string) =>
  rows(`SELECT * FROM audit_log WHERE target_id = $1 AND action = $2 ORDER BY created_at`, [targetId, action])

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
const ids = (r: { items: { id: string }[] }) => r.items.map((i) => i.id)
function utcDay(offset: number): string {
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offset)).toISOString().slice(0, 10)
}
function ymd(v: unknown): string {
  if (v instanceof Date) {
    const p = (n: number) => String(n).padStart(2, '0')
    return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`
  }
  return String(v).slice(0, 10)
}

// ---------------------------------------------------------------- C1

describe('C1 confirmRights：过期授权不能清掉待确认权利', () => {
  let org: Org
  let pid: string
  beforeAll(async () => {
    org = await seedOrg()
    pid = await seedProduct(org)
  })

  for (const [label, offset] of [
    ['今天（UTC）', 0],
    ['昨天', -1],
    ['一年前', -365],
  ] as const) {
    it(`validUntil = ${label}：invalid_input，不插记录、不确认、不审计；之后挂图仍 precondition_failed`, async () => {
      const id = await seedAsset(org, { rightsIssues: ['FACE'] })
      await expectAppError(confirmRights(t.db, org.owner, id, { kind: 'PORTRAIT_CONSENT', validUntil: utcDay(offset) }), 'invalid_input')
      expect(await rightsOf(id)).toHaveLength(0)
      const a = (await assetRow(id))!
      expect(a.rights_confirmed_at).toBeNull()
      expect(a.rights_confirmed_by).toBeNull()
      expect(await auditOf(id, 'asset.rights_confirm')).toHaveLength(0)
      const d: Any = await getAsset(t.db, org.owner, id)
      expect(d.rightsPending).toBe(true)
      await expectAppError(attachToProduct(t.db, org.owner, id, { productId: pid, role: 'GALLERY' }), 'precondition_failed')
      expect(await linkOf(pid, id)).toBeUndefined()
    })
  }

  it('同一过期授权重放多次：每次都 invalid_input，库里始终没有记录', async () => {
    const id = await seedAsset(org, { rightsIssues: ['THIRD_PARTY_LOGO'] })
    for (let i = 0; i < 3; i++)
      await expectAppError(confirmRights(t.db, org.owner, id, { kind: 'LOGO_PERMISSION', licensor: 'Brand X', validUntil: utcDay(-1) }), 'invalid_input')
    expect(await rightsOf(id)).toHaveLength(0)
    expect((await assetRow(id))!.rights_confirmed_at).toBeNull()
  })

  it('validUntil = 明天：成功，记下有效期并确认；之后可以挂图', async () => {
    const id = await seedAsset(org, { rightsIssues: ['FACE'] })
    const editor = await addMember(org, 'EDITOR')
    await confirmRights(t.db, editor, id, { kind: 'PORTRAIT_CONSENT', validUntil: utcDay(1) })
    const rs = await rightsOf(id)
    expect(rs).toHaveLength(1)
    expect(ymd(rs[0]!.valid_until)).toBe(utcDay(1))
    const a = (await assetRow(id))!
    expect(a.rights_confirmed_by).toBe(editor.userId)
    expect(a.rights_confirmed_at).not.toBeNull()
    await attachToProduct(t.db, org.owner, id, { productId: pid, role: 'GALLERY' })
    expect((await linkOf(pid, id))!.role).toBe('GALLERY')
  })

  it('validUntil 在明年：成功', async () => {
    const id = await seedAsset(org, { rightsIssues: ['FACE'] })
    await confirmRights(t.db, org.owner, id, { kind: 'PORTRAIT_CONSENT', validUntil: utcDay(400) })
    expect(await rightsOf(id)).toHaveLength(1)
    expect((await assetRow(id))!.rights_confirmed_at).not.toBeNull()
  })

  it('不给 validUntil：成功（长期授权）', async () => {
    const id = await seedAsset(org, { rightsIssues: ['FACE'] })
    await confirmRights(t.db, org.owner, id, { kind: 'PORTRAIT_CONSENT' })
    const rs = await rightsOf(id)
    expect(rs).toHaveLength(1)
    expect(rs[0]!.valid_until).toBeNull()
    expect((await assetRow(id))!.rights_confirmed_at).not.toBeNull()
  })
})

// ---------------------------------------------------------------- C4

describe('C4 被收款码引用的素材算作已使用', () => {
  let org: Org
  let qr: string
  let plain: string
  beforeAll(async () => {
    org = await seedOrg()
    qr = await seedAsset(org)
    plain = await seedAsset(org)
    await seedPaymentQr(org, qr)
  })

  it('listAssets：usageCount = 1，不在 unused 分组；未引用的仍在', async () => {
    const all: Any = await listAssets(t.db, org.owner, {})
    const item = all.items.find((i: Any) => i.id === qr)
    expect(item).toBeDefined()
    expect(item.usageCount).toBe(1)
    expect(all.items.find((i: Any) => i.id === plain).usageCount).toBe(0)
    const unused = ids(await listAssets(t.db, org.owner, { group: 'unused' } as Any))
    expect(unused).not.toContain(qr)
    expect(unused).toContain(plain)
    expect(all.counts.unused).toBe(1)
  })

  it('getAsset：usages 含 { type: payment_qr }，caps.canDelete = false', async () => {
    const d: Any = await getAsset(t.db, org.owner, qr)
    expect(d.usages).toContainEqual({ type: 'payment_qr' })
    expect(d.usageCount).toBe(1)
    expect(d.caps.canWrite).toBe(true)
    expect(d.caps.canDelete).toBe(false)
    const p: Any = await getAsset(t.db, org.owner, plain)
    expect(p.usages).toEqual([])
    expect(p.caps.canDelete).toBe(true)
  })

  it('assetStats.unusedCount 不计收款码图片', async () => {
    const s: Any = await assetStats(t.db, org.owner)
    expect(s.total).toBe(2)
    expect(s.unusedCount).toBe(1)
  })

  it('setAssetOrigin 改成 LICENSED_STOCK：precondition_failed，来源不变、无审计', async () => {
    await expectAppError(setAssetOrigin(t.db, org.owner, qr, { origin: 'LICENSED_STOCK' }), 'precondition_failed')
    const a = (await assetRow(qr))!
    expect(a.origin).toBe('UPLOADED')
    expect(await auditOf(qr, 'asset.origin')).toHaveLength(0)
  })

  it('setAssetOrigin 改成 AI_EDITED（带模型）：precondition_failed，来源与模型不变', async () => {
    await expectAppError(setAssetOrigin(t.db, org.owner, qr, { origin: 'AI_EDITED', aiModel: 'img-edit-2' }), 'precondition_failed')
    const a = (await assetRow(qr))!
    expect(a.origin).toBe('UPLOADED')
    expect(a.ai_model).toBeNull()
    expect(await auditOf(qr, 'asset.origin')).toHaveLength(0)
  })

  it('对照：未被引用的实拍素材可以改标（说明拒绝来自收款码引用）', async () => {
    const other = await seedAsset(org)
    await setAssetOrigin(t.db, org.owner, other, { origin: 'LICENSED_STOCK' })
    expect((await assetRow(other))!.origin).toBe('LICENSED_STOCK')
  })

  it('跨租户：别的租户的收款码引用不影响本租户；别的租户看不到这张图', async () => {
    const b = await seedOrg()
    const bAsset = await seedAsset(b)
    const bAll: Any = await listAssets(t.db, b.owner, {})
    expect(ids(bAll)).toEqual([bAsset])
    expect(bAll.items[0].usageCount).toBe(0)
    expect(await getAsset(t.db, b.owner, qr)).toBeNull()
    await expectAppError(setAssetOrigin(t.db, b.owner, qr, { origin: 'LICENSED_STOCK' }), 'not_found')
    expect((await assetRow(qr))!.origin).toBe('UPLOADED')
  })
})

// ---------------------------------------------------------------- C5

describe('C5 权利记录的授权方、编号、范围、备注只给有写权限的人', () => {
  let org: Org
  let id: string
  let rid: string
  let validUntil: string
  beforeAll(async () => {
    org = await seedOrg()
    id = await seedAsset(org, { rightsIssues: ['FACE'], rightsConfirmedBy: null })
    validUntil = utcDay(500)
    rid = await seedRights(org, id, {
      kind: 'PORTRAIT_CONSENT',
      licensor: '阮文安（身份证 0791xxxx）',
      licenseRef: 'CONSENT-2026-07',
      scope: '官网与社媒',
      validUntil,
      by: org.ownerId,
      note: '本人签字的肖像同意书',
    })
  })

  for (const role of ['SALES', 'VIEWER'] as const) {
    it(`${role}：licensor、licenseRef、scope、note 为 null，其余照常`, async () => {
      const m = await addMember(org, role)
      const d: Any = await getAsset(t.db, m, id)
      expect(d).not.toBeNull()
      expect(d.rights).toHaveLength(1)
      const r = d.rights[0]
      expect(r.id).toBe(rid)
      for (const k of ['licensor', 'licenseRef', 'scope', 'note']) {
        expect(r).toHaveProperty(k)
        expect(r[k]).toBeNull()
      }
      expect(r.kind).toBe('PORTRAIT_CONSENT')
      expect(ymd(r.validUntil)).toBe(validUntil)
      expect(r.confirmedAt).not.toBeNull()
      expect(r.confirmedBy).toMatchObject({ id: org.ownerId, name: '老板' })
      expect(JSON.stringify(d)).not.toContain('0791')
      expect(JSON.stringify(d)).not.toContain('CONSENT-2026-07')
    })
  }

  for (const role of ['OWNER', 'EDITOR'] as const) {
    it(`${role}：看得到原值`, async () => {
      const m = role === 'OWNER' ? org.owner : await addMember(org, role)
      const d: Any = await getAsset(t.db, m, id)
      expect(d.rights[0]).toMatchObject({
        id: rid,
        kind: 'PORTRAIT_CONSENT',
        licensor: '阮文安（身份证 0791xxxx）',
        licenseRef: 'CONSENT-2026-07',
        scope: '官网与社媒',
        note: '本人签字的肖像同意书',
        confirmedBy: { id: org.ownerId, name: '老板' },
      })
      expect(ymd(d.rights[0].validUntil)).toBe(validUntil)
    })
  }
})

// ---------------------------------------------------------------- 同角色换变体

describe('attachToProduct：同角色换变体按改动处理', () => {
  let org: Org
  beforeAll(async () => {
    org = await seedOrg()
  })

  it('GALLERY（无变体）→ GALLERY + 变体：成功，variant_id 改为该变体；同角色同变体再挂：conflict', async () => {
    const pid = await seedProduct(org)
    const vid = await seedVariant(org, pid)
    const id = await seedAsset(org)
    await attachToProduct(t.db, org.owner, id, { productId: pid, role: 'GALLERY' })
    expect((await linkOf(pid, id))!.variant_id).toBeNull()
    await attachToProduct(t.db, org.owner, id, { productId: pid, role: 'GALLERY', variantId: vid })
    const ls = await linksOf(pid)
    expect(ls).toHaveLength(1)
    expect(ls[0]).toMatchObject({ asset_id: id, role: 'GALLERY', variant_id: vid })
    // 重放多次只生效一次
    for (let i = 0; i < 2; i++) await expectAppError(attachToProduct(t.db, org.owner, id, { productId: pid, role: 'GALLERY', variantId: vid }), 'conflict')
    expect(await linksOf(pid)).toHaveLength(1)
    expect((await linkOf(pid, id))!.variant_id).toBe(vid)
    expect(await auditOf(id, 'asset.attach')).toHaveLength(2)
  })

  it('主图从产品级移到变体：MAIN（无变体）→ MAIN + 变体 成功', async () => {
    const pid = await seedProduct(org)
    const vid = await seedVariant(org, pid)
    const id = await seedAsset(org)
    await attachToProduct(t.db, org.owner, id, { productId: pid, role: 'MAIN' })
    expect((await linkOf(pid, id))!).toMatchObject({ role: 'MAIN', variant_id: null })
    await attachToProduct(t.db, org.owner, id, { productId: pid, role: 'MAIN', variantId: vid })
    const ls = await linksOf(pid)
    expect(ls).toHaveLength(1)
    expect(ls[0]).toMatchObject({ asset_id: id, role: 'MAIN', variant_id: vid })
    await expectAppError(attachToProduct(t.db, org.owner, id, { productId: pid, role: 'MAIN', variantId: vid }), 'conflict')
  })

  it('同角色、都不挂变体再挂：仍 conflict', async () => {
    const pid = await seedProduct(org)
    const id = await seedAsset(org)
    await attachToProduct(t.db, org.owner, id, { productId: pid, role: 'GALLERY' })
    await expectAppError(attachToProduct(t.db, org.owner, id, { productId: pid, role: 'GALLERY' }), 'conflict')
    expect(await linksOf(pid)).toHaveLength(1)
  })

  it('跨租户：别的租户产品的变体不能用来改挂（invalid_input），原行不变', async () => {
    const pid = await seedProduct(org)
    const id = await seedAsset(org)
    await attachToProduct(t.db, org.owner, id, { productId: pid, role: 'GALLERY' })
    const b = await seedOrg()
    const bVid = await seedVariant(b, await seedProduct(b))
    await expectAppError(attachToProduct(t.db, org.owner, id, { productId: pid, role: 'GALLERY', variantId: bVid }), 'invalid_input')
    expect((await linkOf(pid, id))!.variant_id).toBeNull()
  })
})
