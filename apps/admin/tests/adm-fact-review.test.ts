// ADM-FACT 安全预审修复的回归测试（docs/engineering/adm-fact-spec.md 第 C 节 C1、C2、C3、P1）。
// 由非实现方编写并锁定，实现者不得修改。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite，已跑全量迁移）。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
// 搭建与造数据照抄 adm-fact-facts.test.ts：被测函数只拿 t.db；造数据、断言库状态用库所有者连接切到 app_platform，
// 需要精确控制状态、风险、有效期的事实关触发器直接写；fact_evidence 由 app_platform 直接写。
//
// 锁定的目标行为：
// - C1：confirmFact(id, { validUntil: undefined })（行内确认，表单不带有效期）不碰有效期；
//   有效期已过（UTC 今天或更早）的 DRAFT，确认时把有效期清空（null）或改成未来日期 → precondition_failed，事实仍是 DRAFT、有效期不变；
//   未过期的候选确认时改有效期 → 成功，并写一条 audit_log action='fact.validity'，metadata 含 from、to；updateDraftFact 改有效期也写 fact.validity。
// - C2：挂有任何 fact_evidence（不论检查结论）的 DRAFT：改值 → invalid_transition（值不变、没有 fact.correct）；
//   有效期延后或清空 → invalid_transition；有效期提前（含从“不限期”改成某个日期）→ 允许。没有证据的照旧能改值。
// - C3：confirmFacts 里 HIGH 风险的（即使有 PASSED 证据）记 precondition_failed；同主体同属性另有值不同的 DRAFT 时记 conflict、两条都保持 DRAFT；
//   只与已确认的旧值不同、没有竞争 DRAFT 的照常确认并替代旧的。
// - P1：csvCell 对制表符、回车开头的单元格也加 '（去掉外层引号后以 ' 开头）。
//
// 假设（规格没写死的地方）：
// - 有效期没有变化（重放同一个有效期）不再写 fact.validity，即“重放多次只生效一次”。
// - 别的租户的事实：写操作 not_found，什么都不改、不写审计（与 adm-fact-facts.test.ts 一致）。
// - fact.validity 的 metadata.from、metadata.to 是 YYYY-MM-DD 或 null。
import { randomBytes, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { confirmFact, confirmFacts, csvCell, updateDraftFact } from '../src/server/facts.ts'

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
type FactStatus = 'DRAFT' | 'CONFIRMED' | 'EXPIRED' | 'REJECTED' | 'SUPERSEDED'
type Risk = 'LOW' | 'MEDIUM' | 'HIGH'

const tag = () => randomBytes(4).toString('hex')
/** UTC 今天加减天数，YYYY-MM-DD */
const day = (off: number) => new Date(Date.now() + off * 86_400_000).toISOString().slice(0, 10)
/** 随机的属性键（不会撞上行业包或自定义属性的键） */
const key = (p = 'zq') => `${p}_${tag()}`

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
      [tenantId, `fa-${tg}`, `Lumen ${tg} Co., Ltd`],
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

async function seedProduct(org: Org, o: { name?: string; modelNo?: string | null } = {}): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(`INSERT INTO product (id, tenant_id, name_zh, model_no, slug) VALUES ($1, $2, $3, $4, $5)`, [
      id,
      org.tenantId,
      o.name ?? `面板灯${tag()}`,
      o.modelNo === undefined ? `M-${tag()}` : o.modelNo,
      `p-${tag()}-${tag()}`,
    ]),
  )
  return id
}

interface CertSeed {
  scheme?: string
  number?: string
  validFrom?: string | null
  validUntil?: string | null
  holder?: string
}
async function seedCertificate(org: Org, o: CertSeed = {}): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(
      `INSERT INTO certificate (id, tenant_id, scheme_code, cert_number, holder_name, valid_from, valid_until)
       VALUES ($1, $2, $3, $4, $5, $6::date, $7::date)`,
      [id, org.tenantId, o.scheme ?? 'CE', o.number ?? `N-${tag()}`, o.holder ?? 'Holder Co.', o.validFrom ?? null, o.validUntil ?? null],
    ),
  )
  return id
}

interface FileSeed {
  name?: string
  kind?: string
  parseStatus?: string
  pageCount?: number | null
  createdAgoMin?: number
}
async function seedSourceFile(org: Org, o: FileSeed = {}): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(
      `INSERT INTO source_file (id, tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key, page_count, parse_status, created_at)
       VALUES ($1, $2, $3, $4, 'application/pdf', 1024, $5, $6, $7, $8, now() - make_interval(mins => $9::int))`,
      [
        id,
        org.tenantId,
        o.kind ?? 'PDF',
        o.name ?? `资料-${tag()}.pdf`,
        randomBytes(32).toString('hex'),
        `t/${id}`,
        o.pageCount === undefined ? 3 : o.pageCount,
        o.parseStatus ?? 'DONE',
        o.createdAgoMin ?? 0,
      ],
    ),
  )
  return id
}

interface FactSeed {
  subjectType?: string
  subjectId?: string | null
  key?: string
  value?: Record<string, unknown>
  status?: FactStatus
  risk?: Risk
  confidence?: number | null
  origin?: 'OWNER_INPUT' | 'EXTRACTED' | 'IMPORTED'
  sourceFileId?: string | null
  page?: number | null
  quote?: string | null
  region?: Record<string, unknown> | null
  model?: string | null
  validUntil?: string | null
  createdAgoMin?: number
  updatedAgoMin?: number
  supersedesId?: string | null
  confirmedBy?: string
}
/** 直接写一条事实（关触发器，精确控制状态、风险与时间） */
async function seedFact(org: Org, o: FactSeed): Promise<string> {
  const id = randomUUID()
  const status = o.status ?? 'DRAFT'
  const confirmed = status !== 'DRAFT' && status !== 'REJECTED'
  const created = o.createdAgoMin ?? 0
  await forced(['fact'], (q) =>
    q(
      `INSERT INTO fact (id, tenant_id, subject_type, subject_id, attribute_key, value, origin, source_file_id, source_page, source_quote,
                         source_region, extract_model, confidence, status, risk_level, confirmed_by, confirmed_at, valid_until, supersedes_id,
                         created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11::jsonb, $12, $13, $14, $15, $16,
               CASE WHEN $17::boolean THEN now() END, $18::date, $19,
               now() - make_interval(mins => $20::int), now() - make_interval(mins => $21::int))`,
      [
        id,
        org.tenantId,
        o.subjectType ?? 'COMPANY',
        o.subjectType === undefined || o.subjectType === 'COMPANY' ? null : o.subjectId,
        o.key ?? key(),
        JSON.stringify(o.value ?? { t: 'text', text: `v-${tag()}` }),
        o.origin ?? (o.sourceFileId ? 'EXTRACTED' : 'OWNER_INPUT'),
        o.sourceFileId ?? null,
        o.page ?? null,
        o.quote ?? null,
        o.region ? JSON.stringify(o.region) : null,
        o.model ?? null,
        o.confidence === undefined ? null : o.confidence,
        status,
        o.risk ?? 'MEDIUM',
        confirmed ? (o.confirmedBy ?? org.ownerId) : null,
        confirmed,
        o.validUntil ?? null,
        o.supersedesId ?? null,
        created,
        o.updatedAgoMin ?? created,
      ],
    ),
  )
  return id
}

async function seedEvidence(
  org: Org,
  factId: string,
  o: { status?: 'PENDING' | 'PASSED' | 'FAILED'; certificateId?: string | null; sourceFileId?: string | null; kind?: string; note?: string | null } = {},
): Promise<string> {
  const id = randomUUID()
  const status = o.status ?? 'PASSED'
  await asPlat((q) =>
    q(
      `INSERT INTO fact_evidence (id, tenant_id, fact_id, kind, source_file_id, certificate_id, note, check_status, check_result, checked_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $8 = 'PENDING' THEN NULL ELSE '{"ok":true}'::jsonb END,
               CASE WHEN $8 = 'PENDING' THEN NULL ELSE now() END)`,
      [
        id,
        org.tenantId,
        factId,
        o.kind ?? (o.certificateId ? 'CERTIFICATE' : 'TEST_REPORT'),
        o.sourceFileId ?? null,
        o.certificateId ?? null,
        o.note ?? null,
        status,
      ],
    ),
  )
  return id
}

const factRow = (id: string) => one(`SELECT *, value::text AS value_text, to_char(valid_until, 'YYYY-MM-DD') AS vu FROM fact WHERE id = $1`, [id])
const auditOf = (targetId: string, action: string) =>
  rows(`SELECT *, metadata::text AS m FROM audit_log WHERE target_id = $1 AND action = $2 ORDER BY created_at`, [targetId, action])
const auditsIn = (tenantId: string, action: string) =>
  rows(`SELECT *, metadata::text AS m FROM audit_log WHERE tenant_id = $1 AND action = $2 ORDER BY created_at`, [tenantId, action])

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

// biome-ignore lint/suspicious/noExplicitAny: 被测模块由实现方提供，返回形状按规格断言
type Any = any

const meta = (a: Record<string, unknown>) => a.metadata as Any

// ---------------------------------------------------------------- C1 有效期与行内确认

describe('C1 确认不得清空或“复活”有效期；有效期变更写 fact.validity', () => {
  let org: Org
  let other: Org
  beforeAll(async () => {
    org = await seedOrg()
    other = await seedOrg()
  })

  it('行内确认（validUntil: undefined）不改动有效期，也不写 fact.validity', async () => {
    const id = await seedFact(org, { key: key(), risk: 'LOW', validUntil: day(30) })
    await confirmFact(t.db, org.owner, id, { validUntil: undefined })
    const r = await factRow(id)
    expect(r!.status).toBe('CONFIRMED')
    expect(r!.vu).toBe(day(30))
    expect(await auditOf(id, 'fact.validity')).toEqual([])
    expect((await auditOf(id, 'fact.confirm')).length).toBe(1)
  })

  it('行内确认已过期的候选（validUntil: undefined）：precondition_failed，仍是 DRAFT、有效期不变', async () => {
    const id = await seedFact(org, { key: key(), risk: 'LOW', validUntil: day(-3) })
    await expectAppError(confirmFact(t.db, org.owner, id, { validUntil: undefined }), 'precondition_failed')
    const r = await factRow(id)
    expect(r!.status).toBe('DRAFT')
    expect(r!.vu).toBe(day(-3))
    expect(await auditOf(id, 'fact.confirm')).toEqual([])
  })

  it('已过期（昨天、今天）的 DRAFT 确认时清空有效期：precondition_failed，仍是 DRAFT、有效期不变、没有审计', async () => {
    for (const off of [-1, 0, -400]) {
      const id = await seedFact(org, { key: key(), risk: 'LOW', validUntil: day(off) })
      await expectAppError(confirmFact(t.db, org.owner, id, { validUntil: null }), 'precondition_failed')
      const r = await factRow(id)
      expect(r!.status).toBe('DRAFT')
      expect(r!.vu).toBe(day(off))
      expect(r!.confirmed_by).toBeNull()
      expect(await auditOf(id, 'fact.confirm')).toEqual([])
      expect(await auditOf(id, 'fact.validity')).toEqual([])
    }
  })

  it('已过期的 DRAFT 确认时把有效期改成未来日期：precondition_failed，仍是 DRAFT、有效期不变', async () => {
    for (const off of [-1, 0]) {
      const id = await seedFact(org, { key: key(), risk: 'MEDIUM', validUntil: day(off) })
      await expectAppError(confirmFact(t.db, org.owner, id, { validUntil: day(365) }), 'precondition_failed')
      const r = await factRow(id)
      expect(r!.status).toBe('DRAFT')
      expect(r!.vu).toBe(day(off))
      expect(await auditOf(id, 'fact.confirm')).toEqual([])
      expect(await auditOf(id, 'fact.validity')).toEqual([])
    }
  })

  it('已过期的 DRAFT 连同改值一起确认也被拒：值、有效期都回滚', async () => {
    const id = await seedFact(org, { key: key(), risk: 'LOW', value: { t: 'number', n: 1 }, validUntil: day(-2) })
    await expectAppError(confirmFact(t.db, org.owner, id, { value: { t: 'number', n: 2 }, validUntil: null }), 'precondition_failed')
    const r = await factRow(id)
    expect(r!.status).toBe('DRAFT')
    expect(r!.value).toEqual({ t: 'number', n: 1 })
    expect(r!.vu).toBe(day(-2))
    expect(await auditOf(id, 'fact.correct')).toEqual([])
  })

  it('未过期的候选确认时改有效期：成功，写一条 fact.validity（from、to）', async () => {
    const id = await seedFact(org, { key: key(), risk: 'LOW', validUntil: day(10) })
    await confirmFact(t.db, org.owner, id, { validUntil: day(60) })
    const r = await factRow(id)
    expect(r!.status).toBe('CONFIRMED')
    expect(r!.vu).toBe(day(60))
    const au = await auditOf(id, 'fact.validity')
    expect(au.length).toBe(1)
    expect(au[0]).toMatchObject({ tenant_id: org.tenantId, actor_id: org.ownerId, target_type: 'fact' })
    expect(meta(au[0]!)).toMatchObject({ from: day(10), to: day(60) })
  })

  it('不限期的候选确认时设有效期、清空有效期：成功并记 from、to', async () => {
    const a = await seedFact(org, { key: key(), risk: 'LOW' })
    await confirmFact(t.db, org.owner, a, { validUntil: day(90) })
    expect((await factRow(a))!.vu).toBe(day(90))
    const au = await auditOf(a, 'fact.validity')
    expect(au.length).toBe(1)
    expect(meta(au[0]!).from ?? null).toBeNull()
    expect(meta(au[0]!).to).toBe(day(90))

    const b = await seedFact(org, { key: key(), risk: 'LOW', validUntil: day(20) })
    await confirmFact(t.db, org.owner, b, { validUntil: null })
    const rb = await factRow(b)
    expect(rb!.status).toBe('CONFIRMED')
    expect(rb!.vu).toBeNull()
    const bu = await auditOf(b, 'fact.validity')
    expect(bu.length).toBe(1)
    expect(meta(bu[0]!).from).toBe(day(20))
    expect(meta(bu[0]!).to ?? null).toBeNull()
  })

  it('确认时有效期与原值相同：不算变更，不写 fact.validity', async () => {
    const id = await seedFact(org, { key: key(), risk: 'LOW', validUntil: day(15) })
    await confirmFact(t.db, org.owner, id, { validUntil: day(15) })
    expect((await factRow(id))!.status).toBe('CONFIRMED')
    expect(await auditOf(id, 'fact.validity')).toEqual([])
  })

  it('updateDraftFact 改有效期写 fact.validity；重放同一有效期只记一次；清空也记', async () => {
    const id = await seedFact(org, { key: key(), risk: 'LOW', validUntil: day(30) })
    const editor = await addMember(org, 'EDITOR')
    for (let i = 0; i < 3; i++) await updateDraftFact(t.db, editor, id, { validUntil: day(45) })
    expect((await factRow(id))!.vu).toBe(day(45))
    expect((await factRow(id))!.status).toBe('DRAFT')
    let au = await auditOf(id, 'fact.validity')
    expect(au.length).toBe(1)
    expect(au[0]).toMatchObject({ tenant_id: org.tenantId, actor_id: editor.userId, target_type: 'fact' })
    expect(meta(au[0]!)).toMatchObject({ from: day(30), to: day(45) })

    await updateDraftFact(t.db, editor, id, { validUntil: null })
    expect((await factRow(id))!.vu).toBeNull()
    au = await auditOf(id, 'fact.validity')
    expect(au.length).toBe(2)
    expect(au.map((a) => meta(a).from)).toContain(day(45))
    expect(au.some((a) => meta(a).from === day(45) && (meta(a).to ?? null) === null)).toBe(true)
  })

  it('updateDraftFact 只改值不写 fact.validity；只改有效期不写 fact.correct', async () => {
    const id = await seedFact(org, { key: key(), risk: 'LOW', value: { t: 'number', n: 5 }, validUntil: day(30) })
    await updateDraftFact(t.db, org.owner, id, { value: { t: 'number', n: 6 } })
    expect(await auditOf(id, 'fact.validity')).toEqual([])
    expect((await auditOf(id, 'fact.correct')).length).toBe(1)
    await updateDraftFact(t.db, org.owner, id, { validUntil: day(20) })
    expect((await auditOf(id, 'fact.correct')).length).toBe(1)
    expect((await auditOf(id, 'fact.validity')).length).toBe(1)
  })

  it('跨租户：别的租户改有效期、确认改有效期 → not_found，有效期不变、没有审计', async () => {
    const id = await seedFact(org, { key: key(), risk: 'LOW', validUntil: day(30) })
    await expectAppError(updateDraftFact(t.db, other.owner, id, { validUntil: null }), 'not_found')
    await expectAppError(confirmFact(t.db, other.owner, id, { validUntil: day(90) }), 'not_found')
    const r = await factRow(id)
    expect(r!.status).toBe('DRAFT')
    expect(r!.vu).toBe(day(30))
    expect(await auditOf(id, 'fact.validity')).toEqual([])
    expect(await auditsIn(other.tenantId, 'fact.validity')).toEqual([])
  })
})

// ---------------------------------------------------------------- C2 挂有证据的事实

describe('C2 挂有证据的 DRAFT：不能改值、不能延后或清空有效期', () => {
  let org: Org
  let pid: string
  let file: string
  beforeAll(async () => {
    org = await seedOrg()
    pid = await seedProduct(org)
    file = await seedSourceFile(org)
  })

  it('updateDraftFact 改值：invalid_transition，值不变，没有 fact.correct（PASSED、PENDING、FAILED 证据都算）', async () => {
    for (const status of ['PASSED', 'PENDING', 'FAILED'] as const) {
      const id = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: key(), value: { t: 'number', n: 2015 }, risk: 'MEDIUM' })
      await seedEvidence(org, id, { status, sourceFileId: file })
      await expectAppError(updateDraftFact(t.db, org.owner, id, { value: { t: 'number', n: 2008 } }), 'invalid_transition')
      const r = await factRow(id)
      expect(r!.status).toBe('DRAFT')
      expect(r!.value).toEqual({ t: 'number', n: 2015 })
      expect(await auditOf(id, 'fact.correct')).toEqual([])
    }
  })

  it('证书证据也算：改值 invalid_transition', async () => {
    const cert = await seedCertificate(org, { validUntil: day(300) })
    const id = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: key(), value: { t: 'text', text: 'CE' }, risk: 'MEDIUM' })
    await seedEvidence(org, id, { certificateId: cert })
    await expectAppError(updateDraftFact(t.db, org.owner, id, { value: { t: 'text', text: 'CE, RoHS' } }), 'invalid_transition')
    expect((await factRow(id))!.value).toEqual({ t: 'text', text: 'CE' })
  })

  it('高风险、有 PASSED 证据：confirmFact 带新值 → invalid_transition，仍是 DRAFT、值不变、没有 fact.correct / fact.confirm', async () => {
    const k = key()
    const old = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: k, value: { t: 'number', n: 1 }, status: 'CONFIRMED', risk: 'HIGH' })
    const id = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: k, value: { t: 'number', n: 2015 }, risk: 'HIGH' })
    await seedEvidence(org, id, { status: 'PASSED', sourceFileId: file })
    await expectAppError(confirmFact(t.db, org.owner, id, { value: { t: 'number', n: 1999 } }), 'invalid_transition')
    const r = await factRow(id)
    expect(r!.status).toBe('DRAFT')
    expect(r!.value).toEqual({ t: 'number', n: 2015 })
    expect(r!.confirmed_by).toBeNull()
    expect((await factRow(old))!.status).toBe('CONFIRMED')
    expect(await auditOf(id, 'fact.correct')).toEqual([])
    expect(await auditOf(id, 'fact.confirm')).toEqual([])

    // 不改值照常可以确认（证据仍然成立）
    await confirmFact(t.db, org.owner, id)
    expect((await factRow(id))!.status).toBe('CONFIRMED')
    expect((await factRow(old))!.status).toBe('SUPERSEDED')
  })

  it('有效期延后：updateDraftFact 与 confirmFact 都 invalid_transition，有效期不变', async () => {
    const id = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: key(), risk: 'HIGH', validUntil: day(30) })
    await seedEvidence(org, id, { status: 'PASSED', sourceFileId: file })
    await expectAppError(updateDraftFact(t.db, org.owner, id, { validUntil: day(31) }), 'invalid_transition')
    await expectAppError(confirmFact(t.db, org.owner, id, { validUntil: day(400) }), 'invalid_transition')
    const r = await factRow(id)
    expect(r!.status).toBe('DRAFT')
    expect(r!.vu).toBe(day(30))
    expect(await auditOf(id, 'fact.validity')).toEqual([])
    expect(await auditOf(id, 'fact.confirm')).toEqual([])
  })

  it('有效期清空（null）：updateDraftFact 与 confirmFact 都 invalid_transition，有效期不变', async () => {
    const id = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: key(), risk: 'MEDIUM', validUntil: day(30) })
    await seedEvidence(org, id, { status: 'PENDING', sourceFileId: file })
    await expectAppError(updateDraftFact(t.db, org.owner, id, { validUntil: null }), 'invalid_transition')
    await expectAppError(confirmFact(t.db, org.owner, id, { validUntil: null }), 'invalid_transition')
    const r = await factRow(id)
    expect(r!.status).toBe('DRAFT')
    expect(r!.vu).toBe(day(30))
    expect(await auditOf(id, 'fact.validity')).toEqual([])
  })

  it('有效期提前：允许；updateDraftFact 写 fact.validity，confirmFact 带提前的有效期能确认', async () => {
    const a = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: key(), risk: 'MEDIUM', validUntil: day(60) })
    await seedEvidence(org, a, { status: 'PASSED', sourceFileId: file })
    await updateDraftFact(t.db, org.owner, a, { validUntil: day(30) })
    expect((await factRow(a))!.vu).toBe(day(30))
    const au = await auditOf(a, 'fact.validity')
    expect(au.length).toBe(1)
    expect(meta(au[0]!)).toMatchObject({ from: day(60), to: day(30) })

    const b = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: key(), risk: 'HIGH', validUntil: day(60) })
    await seedEvidence(org, b, { status: 'PASSED', sourceFileId: file })
    await confirmFact(t.db, org.owner, b, { validUntil: day(20) })
    const rb = await factRow(b)
    expect(rb!.status).toBe('CONFIRMED')
    expect(rb!.vu).toBe(day(20))
  })

  it('从不限期改成某个日期（收紧）：允许', async () => {
    const id = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: key(), risk: 'MEDIUM' })
    await seedEvidence(org, id, { status: 'PASSED', sourceFileId: file })
    await updateDraftFact(t.db, org.owner, id, { validUntil: day(100) })
    expect((await factRow(id))!.vu).toBe(day(100))
  })

  it('没有证据的事实改值照旧允许，并记 fact.correct', async () => {
    const id = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: key(), value: { t: 'number', n: 3 }, risk: 'MEDIUM', validUntil: day(30) })
    await updateDraftFact(t.db, org.owner, id, { value: { t: 'number', n: 4 }, validUntil: day(90) })
    const r = await factRow(id)
    expect(r!.value).toEqual({ t: 'number', n: 4 })
    expect(r!.vu).toBe(day(90))
    expect((await auditOf(id, 'fact.correct')).length).toBe(1)

    const c = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: key(), value: { t: 'number', n: 7 }, risk: 'LOW' })
    await confirmFact(t.db, org.owner, c, { value: { t: 'number', n: 8 } })
    const rc = await factRow(c)
    expect(rc!.status).toBe('CONFIRMED')
    expect(rc!.value).toEqual({ t: 'number', n: 8 })
  })

  it('别的事实的证据不影响本事实', async () => {
    const withEv = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: key(), risk: 'MEDIUM' })
    await seedEvidence(org, withEv, { status: 'PASSED', sourceFileId: file })
    const plain = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: key(), value: { t: 'number', n: 1 }, risk: 'MEDIUM' })
    await updateDraftFact(t.db, org.owner, plain, { value: { t: 'number', n: 2 } })
    expect((await factRow(plain))!.value).toEqual({ t: 'number', n: 2 })
  })
})

// ---------------------------------------------------------------- C3 批量确认

describe('C3 confirmFacts 不收高风险、不替商户裁决冲突候选', () => {
  let org: Org
  let other: Org
  let pid: string
  let pid2: string
  beforeAll(async () => {
    org = await seedOrg()
    other = await seedOrg()
    pid = await seedProduct(org)
    pid2 = await seedProduct(org)
  })

  it('高风险即使有 PASSED 证据也记 precondition_failed，保持 DRAFT；逐条确认可以', async () => {
    const f = await seedSourceFile(org)
    const hi = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: key(), risk: 'HIGH' })
    await seedEvidence(org, hi, { status: 'PASSED', sourceFileId: f })
    const lo = await seedFact(org, { key: key(), risk: 'LOW' })
    const r: Any = await confirmFacts(t.db, org.owner, [hi, lo])
    expect(r.confirmed).toEqual([lo])
    expect(r.failed).toEqual([{ id: hi, code: 'precondition_failed' }])
    expect((await factRow(hi))!.status).toBe('DRAFT')
    expect(await auditOf(hi, 'fact.confirm')).toEqual([])

    await confirmFact(t.db, org.owner, hi)
    expect((await factRow(hi))!.status).toBe('CONFIRMED')
  })

  it('同主体同属性另有值不同的 DRAFT：两条都记 conflict、都保持 DRAFT；其他条照常确认', async () => {
    const k = key()
    const a = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: k, value: { t: 'number', n: 10 }, risk: 'LOW' })
    const b = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: k, value: { t: 'number', n: 12 }, risk: 'LOW' })
    const c = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: key(), risk: 'LOW' })
    const r: Any = await confirmFacts(t.db, org.owner, [a, b, c])
    expect(r.confirmed).toEqual([c])
    const codes = Object.fromEntries(r.failed.map((x: Any) => [x.id, x.code]))
    expect(codes).toEqual({ [a]: 'conflict', [b]: 'conflict' })
    expect((await factRow(a))!.status).toBe('DRAFT')
    expect((await factRow(b))!.status).toBe('DRAFT')
    expect(await auditOf(a, 'fact.confirm')).toEqual([])
    expect(await auditOf(b, 'fact.confirm')).toEqual([])
  })

  it('只提交冲突中的一条也记 conflict；重放多次仍不确认', async () => {
    const k = key()
    const a = await seedFact(org, { key: k, value: { t: 'text', text: '50000h' }, risk: 'LOW' })
    const b = await seedFact(org, { key: k, value: { t: 'text', text: '30000h' }, risk: 'MEDIUM' })
    for (let i = 0; i < 3; i++) {
      const r: Any = await confirmFacts(t.db, org.owner, [a])
      expect(r.confirmed).toEqual([])
      expect(r.failed).toEqual([{ id: a, code: 'conflict' }])
    }
    expect((await factRow(a))!.status).toBe('DRAFT')
    expect((await factRow(b))!.status).toBe('DRAFT')
    expect(await auditOf(a, 'fact.confirm')).toEqual([])

    // 单条确认是商户自己的裁决：逐条确认 a 可以
    await confirmFact(t.db, org.owner, a)
    expect((await factRow(a))!.status).toBe('CONFIRMED')
  })

  it('只与已确认旧值不同、没有竞争 DRAFT：照常确认并替代旧的；重放只生效一次', async () => {
    const k = key()
    const old = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: k, value: { t: 'number', n: 1 }, status: 'CONFIRMED', risk: 'LOW' })
    const nu = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: k, value: { t: 'number', n: 2 }, risk: 'LOW' })
    const r: Any = await confirmFacts(t.db, org.owner, [nu])
    expect(r.confirmed).toEqual([nu])
    expect(r.failed).toEqual([])
    expect((await factRow(old))!.status).toBe('SUPERSEDED')
    expect((await factRow(nu))!.supersedes_id).toBe(old)
    const r2: Any = await confirmFacts(t.db, org.owner, [nu])
    expect(r2.failed).toEqual([{ id: nu, code: 'invalid_transition' }])
    expect((await auditOf(nu, 'fact.confirm')).length).toBe(1)
  })

  it('同属性但不同主体、或已拒绝的旧候选，不算竞争', async () => {
    const k = key()
    const a = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: k, value: { t: 'number', n: 1 }, risk: 'LOW' })
    await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid2, key: k, value: { t: 'number', n: 9 }, risk: 'LOW' })
    await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: k, value: { t: 'number', n: 7 }, status: 'REJECTED', risk: 'LOW' })
    const r: Any = await confirmFacts(t.db, org.owner, [a])
    expect(r.confirmed).toEqual([a])
    expect(r.failed).toEqual([])
  })

  it('跨租户：别的租户同属性（公司主体）值不同的 DRAFT 不构成冲突；也不能被本租户确认', async () => {
    const k = key()
    const mine = await seedFact(org, { key: k, value: { t: 'text', text: 'A' }, risk: 'LOW' })
    const theirs = await seedFact(other, { key: k, value: { t: 'text', text: 'B' }, risk: 'LOW' })
    const r: Any = await confirmFacts(t.db, org.owner, [mine, theirs])
    expect(r.confirmed).toEqual([mine])
    expect(r.failed).toEqual([{ id: theirs, code: 'not_found' }])
    expect((await factRow(theirs))!.status).toBe('DRAFT')
    expect(await auditOf(theirs, 'fact.confirm')).toEqual([])
  })
})

// ---------------------------------------------------------------- P1 CSV 防公式注入

describe("P1 csvCell：制表符、回车开头也加 '", () => {
  const unquote = (s: string) => (s.length >= 2 && s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1).replace(/""/g, '"') : s)

  it("'\\t=1+1'、'\\r=1+1' 去掉外层引号后以 ' 开头，且其后是原文", () => {
    for (const raw of ['\t=1+1', '\r=1+1']) {
      const inner = unquote(csvCell(raw))
      expect(inner.startsWith("'")).toBe(true)
      expect(inner.slice(1)).toBe(raw)
    }
  })

  it("原有的 = + - @ 仍然加 '；普通文本不加", () => {
    for (const raw of ['=1+1', '+1', '-1', '@SUM(A1)']) {
      const inner = unquote(csvCell(raw))
      expect(inner).toBe(`'${raw}`)
    }
    expect(unquote(csvCell('LED Panel'))).toBe('LED Panel')
    expect(unquote(csvCell('a\t=1'))).toBe('a\t=1')
  })
})
