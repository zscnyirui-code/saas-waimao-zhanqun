// ADM-FACT 验收（规格 docs/engineering/adm-fact-spec.md 第 A 节 0～11 与“测试约束”）：商户后台资料与事实的服务端仓库。
// 由非实现方编写并锁定，实现者不得修改。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite，已跑全量迁移）。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
// 被测函数只拿 t.db。造数据与断言库状态用库所有者连接（t.admin）切到 app_platform；
// 已确认、已过期、已拒绝、已替代的事实，以及要精确控制风险等级、created_at、updated_at 的事实，
// 由库所有者在事务内临时 DISABLE TRIGGER USER 后以 app_platform 直接写（事务结束前恢复触发器）；
// 一致性检查结论（fact_evidence.check_status = PASSED）只有平台角色能写，也由 app_platform 直接写。被测动作本身一律走被测函数。
//
// 假设（规格没写死的地方）：
// - session 形如 { tenantId, userId }；非成员、已停用成员：forbidden。
// - createFact、createCertificate 返回 uuid 字符串；confirmFacts 返回 { confirmed, failed }。
// - 别的租户的、不存在的事实：写操作抛 not_found；getFact 返回 null；confirmFacts 里记作 failed，code 为 not_found。
// - core 的 parseFactValue 抛 validation_failed，规格要求对外是 invalid_input：按规格断言 invalid_input。
// - exportFactsCsv 的 filter 与 listFacts 同形（status 默认 DRAFT），测试一律显式给 status；不受分页影响。
//   CSV 用 RFC 4180 解析后断言单元格内容（不强求“每格都加引号”还是“需要时才加”，但解析结果必须对，换行用 CRLF 或 LF 都接受）；
//   表头解析后必须正好是规格的 11 列。confirmed_by、confirmed_at 的写法不断言。
// - 防公式注入：解析后的单元格以 = + - @ 开头的，必须是在原文前加了一个 '（即解析结果以 "'" 开头且其后是原文）。
// - 5000 行上限只做小规模（不造 5000 行）；本文件不断言上限。
// - listSourceFiles 的 factCount 计以该文件为出处的全部事实（各状态），draftCount 只计 DRAFT。
// - listCertificates 的 factCount 只断言“以该证书为主体的事实”（本用例只造 DRAFT 与 CONFIRMED 两种），不造证据关联。
// - getFact 的 evidence[].certificate.label 只断言含认证种类与证书编号；evidence 的顺序不断言。
// - getFact 的 usages 只断言条数上限 50 与字段形状。
// - 审计：actor_id 为本人、tenant_id 为本租户；fact.* 的 target_id 为事实 id；certificate.create 的 target_id 为证书 id；
//   fact.export 只按租户与 action 查（target_id 不断言）。fact.confirm 没有被替代的旧事实时 supersededId 为 null 或不出现。
// - createFact 带 confirm 且 validUntil 已过：数据库拒绝（23514）按规格映射为 precondition_failed；
//   实现若先行校验报 invalid_input 也接受（两者之一，且什么都不能写入）。
// - confirmFact 带 opts 失败时整个事务回滚：值与有效期都保持原样（规格 5“拒绝时整个事务回滚”）。
// - 批量确认：同一批 ids 重放第二次，全部 failed（invalid_transition），每条事实的 fact.confirm 审计只有一条。
// - 风险：被测函数创建的事实只断言证书主体为 HIGH（数据库下限），不断言其他主体的默认等级。
// - daysLeft 按 UTC 日期算；用例里的日期用 JS 的 UTC 今天加减天数造，避开 0 点附近的边界由运行者负责。
// - listFacts 的 q 只用产品中文名的一部分、属性键、文本值去搜（不搜型号，避免“主体名称是否含型号”的歧义）。

import { randomBytes, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  confirmFact,
  confirmFacts,
  createCertificate,
  createFact,
  exportFactsCsv,
  factStats,
  getFact,
  listCertificates,
  listFacts,
  listSourceFiles,
  rejectFact,
  updateDraftFact,
} from '../src/server/facts.ts'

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
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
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

async function addLoneUser(): Promise<string> {
  const userId = randomUUID()
  await asPlat((q) => q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '路人')`, [userId, `lone-${tag()}@example.com`]))
  return userId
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

async function seedVariant(org: Org, productId: string, modelNo: string): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(`INSERT INTO product_variant (id, tenant_id, product_id, model_no, option_values) VALUES ($1, $2, $3, $4, '{}'::jsonb)`, [
      id,
      org.tenantId,
      productId,
      modelNo,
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

async function seedUsages(org: Org, factId: string, n: number): Promise<void> {
  await asPlat(async (q) => {
    for (let i = 0; i < n; i++) {
      await q(`INSERT INTO fact_usage (tenant_id, fact_id, json_pointer, consumer_type, consumer_id) VALUES ($1, $2, $3, 'QUOTE', $4)`, [
        org.tenantId,
        factId,
        `/lines/${i}/specs/0`,
        randomUUID(),
      ])
    }
  })
}

const factRow = (id: string) => one(`SELECT *, value::text AS value_text, to_char(valid_until, 'YYYY-MM-DD') AS vu FROM fact WHERE id = $1`, [id])
const factsIn = async (tenantId: string) => Number((await one(`SELECT count(*) AS n FROM fact WHERE tenant_id = $1`, [tenantId]))!.n)
const certRow = (id: string) =>
  one(`SELECT *, to_char(valid_from, 'YYYY-MM-DD') AS vf, to_char(valid_until, 'YYYY-MM-DD') AS vu FROM certificate WHERE id = $1`, [id])
const certsIn = async (tenantId: string) => Number((await one(`SELECT count(*) AS n FROM certificate WHERE tenant_id = $1`, [tenantId]))!.n)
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
const ids = (r: { items: { id: string }[] }) => r.items.map((i) => i.id)
const sorted = (a: readonly string[]) => [...a].sort()

/** RFC 4180 解析（接受 CRLF 或 LF） */
function parseCsv(s: string): string[][] {
  const out: string[][] = []
  let row: string[] = []
  let cell = ''
  let i = 0
  let quoted = false
  while (i < s.length) {
    const c = s[i]!
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          cell += '"'
          i += 2
          continue
        }
        quoted = false
        i++
        continue
      }
      cell += c
      i++
      continue
    }
    if (c === '"') {
      quoted = true
      i++
      continue
    }
    if (c === ',') {
      row.push(cell)
      cell = ''
      i++
      continue
    }
    if (c === '\r' && s[i + 1] === '\n') {
      i++
      continue
    }
    if (c === '\n') {
      row.push(cell)
      out.push(row)
      row = []
      cell = ''
      i++
      continue
    }
    cell += c
    i++
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell)
    out.push(row)
  }
  return out
}
const CSV_HEADER = ['id', 'subject_type', 'subject', 'attribute_key', 'value', 'status', 'risk', 'origin', 'confirmed_by', 'confirmed_at', 'valid_until']

// ---------------------------------------------------------------- 0. 权限

describe('0 权限（fact.manage）', () => {
  let org: Org
  let pid: string
  let draft: string
  let draftKey: string
  beforeAll(async () => {
    org = await seedOrg()
    pid = await seedProduct(org, { name: '权限产品', modelNo: 'PERM-1' })
    draftKey = key()
    draft = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: draftKey, value: { t: 'text', text: '原值' }, risk: 'LOW' })
  })

  for (const role of ['SALES', 'FINANCE'] as const) {
    it(`${role}：读写都 forbidden，库里不变`, async () => {
      const m = await addMember(org, role)
      const n = await factsIn(org.tenantId)
      const nc = await certsIn(org.tenantId)
      await expectAppError(listFacts(t.db, m, {}), 'forbidden')
      await expectAppError(getFact(t.db, m, draft), 'forbidden')
      await expectAppError(listSourceFiles(t.db, m), 'forbidden')
      await expectAppError(listCertificates(t.db, m), 'forbidden')
      await expectAppError(exportFactsCsv(t.db, m, { status: 'DRAFT' }), 'forbidden')
      await expectAppError(factStats(t.db, m), 'forbidden')
      await expectAppError(createFact(t.db, m, { subjectType: 'COMPANY', attributeKey: key(), value: { t: 'text', text: 'x' } }), 'forbidden')
      await expectAppError(updateDraftFact(t.db, m, draft, { value: { t: 'text', text: '被改' } }), 'forbidden')
      await expectAppError(confirmFact(t.db, m, draft), 'forbidden')
      await expectAppError(rejectFact(t.db, m, draft, 'no'), 'forbidden')
      await expectAppError(confirmFacts(t.db, m, [draft]), 'forbidden')
      await expectAppError(createCertificate(t.db, m, { schemeCode: 'CE', certNumber: `X-${tag()}`, holderName: 'H' }), 'forbidden')
      expect(await factsIn(org.tenantId)).toBe(n)
      expect(await certsIn(org.tenantId)).toBe(nc)
      const r = await factRow(draft)
      expect(r!.status).toBe('DRAFT')
      expect(JSON.parse(String(r!.value_text))).toEqual({ t: 'text', text: '原值' })
      expect(await auditsIn(org.tenantId, 'fact.export')).toEqual([])
    })
  }

  it('非成员、已停用成员：forbidden', async () => {
    const lone = await addLoneUser()
    const ls = { tenantId: org.tenantId, userId: lone }
    await expectAppError(listFacts(t.db, ls, {}), 'forbidden')
    await expectAppError(confirmFact(t.db, ls, draft), 'forbidden')
    const s = await addMember(org, 'EDITOR', { suspended: true })
    await expectAppError(getFact(t.db, s, draft), 'forbidden')
    await expectAppError(createFact(t.db, s, { subjectType: 'COMPANY', attributeKey: key(), value: { t: 'text', text: 'x' } }), 'forbidden')
    await expectAppError(confirmFact(t.db, s, draft), 'forbidden')
    expect((await factRow(draft))!.status).toBe('DRAFT')
  })

  it('VIEWER：能读（含导出、统计），caps 全为 false；所有写入 forbidden', async () => {
    const v = await addMember(org, 'VIEWER')
    expect(ids(await listFacts(t.db, v, {}))).toContain(draft)
    const d: Any = await getFact(t.db, v, draft)
    expect(d).not.toBeNull()
    expect(d.caps).toEqual({ canWrite: false, canConfirm: false })
    expect(Array.isArray(await listSourceFiles(t.db, v))).toBe(true)
    expect(Array.isArray(await listCertificates(t.db, v))).toBe(true)
    expect(typeof (await exportFactsCsv(t.db, v, { status: 'DRAFT' }))).toBe('string')
    expect((await factStats(t.db, v)).draft).toBeGreaterThanOrEqual(1)

    const n = await factsIn(org.tenantId)
    const nc = await certsIn(org.tenantId)
    await expectAppError(createFact(t.db, v, { subjectType: 'COMPANY', attributeKey: key(), value: { t: 'text', text: 'x' } }), 'forbidden')
    await expectAppError(updateDraftFact(t.db, v, draft, { value: { t: 'text', text: '只读改' } }), 'forbidden')
    await expectAppError(confirmFact(t.db, v, draft), 'forbidden')
    await expectAppError(rejectFact(t.db, v, draft), 'forbidden')
    await expectAppError(confirmFacts(t.db, v, [draft]), 'forbidden')
    await expectAppError(createCertificate(t.db, v, { schemeCode: 'CE', certNumber: `V-${tag()}`, holderName: 'H' }), 'forbidden')
    expect(await factsIn(org.tenantId)).toBe(n)
    expect(await certsIn(org.tenantId)).toBe(nc)
    expect((await factRow(draft))!.status).toBe('DRAFT')
    expect(await auditOf(draft, 'fact.confirm')).toEqual([])
    expect(await auditOf(draft, 'fact.reject')).toEqual([])
  })

  for (const role of ['OWNER', 'ADMIN', 'EDITOR'] as const) {
    it(`${role}：能写；caps 在 DRAFT 上为 true；确认人是本人`, async () => {
      const m = role === 'OWNER' ? org.owner : await addMember(org, role)
      const id = await createFact(t.db, m, { subjectType: 'PRODUCT', subjectId: pid, attributeKey: key(), value: { t: 'number', n: 7 } })
      expect(id).toMatch(UUID_RE)
      const d: Any = await getFact(t.db, m, id)
      expect(d.caps).toEqual({ canWrite: true, canConfirm: true })
      await confirmFact(t.db, m, id)
      const r = await factRow(id)
      expect(r!.status).toBe('CONFIRMED')
      expect(r!.confirmed_by).toBe(m.userId)
      expect(r!.tenant_id).toBe(org.tenantId)
      const d2: Any = await getFact(t.db, m, id)
      expect(d2.caps).toEqual({ canWrite: true, canConfirm: false })
    })
  }
})

// ---------------------------------------------------------------- 跨租户

describe('跨租户', () => {
  let a: Org
  let b: Org
  let aFact: string
  let bDraft: string
  let bConfirmed: string
  let bProduct: string
  let bVariant: string
  let bCert: string
  let bFile: string
  beforeAll(async () => {
    a = await seedOrg()
    b = await seedOrg()
    aFact = await seedFact(a, { key: key(), risk: 'LOW' })
    bProduct = await seedProduct(b, { name: 'B 的产品', modelNo: 'B-1' })
    bVariant = await seedVariant(b, bProduct, 'B-1-V')
    bCert = await seedCertificate(b, { scheme: 'UL', number: 'B-UL-1', validUntil: day(100) })
    bFile = await seedSourceFile(b, { name: 'b-secret.pdf' })
    bDraft = await seedFact(b, {
      subjectType: 'PRODUCT',
      subjectId: bProduct,
      key: key(),
      value: { t: 'text', text: 'B 的值' },
      risk: 'LOW',
      sourceFileId: bFile,
      page: 1,
    })
    bConfirmed = await seedFact(b, { key: key(), status: 'CONFIRMED', risk: 'LOW', validUntil: day(10) })
  })

  it('列表、详情、资料、证书、统计、导出只含本租户', async () => {
    const all = [...ids(await listFacts(t.db, a.owner, {})), ...ids(await listFacts(t.db, a.owner, { status: 'CONFIRMED' }))]
    expect(all).toContain(aFact)
    expect(all).not.toContain(bDraft)
    expect(all).not.toContain(bConfirmed)
    const l: Any = await listFacts(t.db, a.owner, {})
    expect(l.counts.DRAFT).toBe(1)
    expect(l.counts.CONFIRMED).toBe(0)
    expect(await getFact(t.db, a.owner, bDraft)).toBeNull()
    expect(await getFact(t.db, a.owner, bConfirmed)).toBeNull()
    expect((await listSourceFiles(t.db, a.owner)).map((f: Any) => f.id)).not.toContain(bFile)
    expect((await listCertificates(t.db, a.owner)).map((c: Any) => c.id)).not.toContain(bCert)
    expect(await factStats(t.db, a.owner)).toEqual({ draft: 1, confirmed: 0, expired: 0, rejected: 0, expiringSoon: 0, highRiskDraft: 0 })
    const csv = await exportFactsCsv(t.db, a.owner, { status: 'DRAFT' })
    expect(csv).toContain(aFact)
    expect(csv).not.toContain(bDraft)
    expect(csv).not.toContain('B 的值')
  })

  it('按 subjectId 筛别的租户的产品：空列表', async () => {
    const r: Any = await listFacts(t.db, a.owner, { subjectType: 'PRODUCT', subjectId: bProduct })
    expect(r.items).toEqual([])
    expect(r.total).toBe(0)
  })

  it('改、确认、拒绝别的租户的事实：not_found，B 的数据不变；批量确认里记作 not_found', async () => {
    await expectAppError(updateDraftFact(t.db, a.owner, bDraft, { value: { t: 'text', text: 'A 改的' } }), 'not_found')
    await expectAppError(confirmFact(t.db, a.owner, bDraft), 'not_found')
    await expectAppError(rejectFact(t.db, a.owner, bDraft, 'A 拒的'), 'not_found')
    const r: Any = await confirmFacts(t.db, a.owner, [bDraft])
    expect(r.confirmed).toEqual([])
    expect(r.failed).toEqual([{ id: bDraft, code: 'not_found' }])
    const row = await factRow(bDraft)
    expect(row!.status).toBe('DRAFT')
    expect(JSON.parse(String(row!.value_text))).toEqual({ t: 'text', text: 'B 的值' })
    expect(row!.confirmed_by).toBeNull()
    expect((await factRow(bConfirmed))!.status).toBe('CONFIRMED')
    expect(await auditOf(bDraft, 'fact.confirm')).toEqual([])
    expect(await auditOf(bDraft, 'fact.reject')).toEqual([])
    expect(await auditOf(bDraft, 'fact.correct')).toEqual([])
  })

  it('用别的租户的产品、变体、证书作主体：invalid_input，A 里不留记录', async () => {
    const n = await factsIn(a.tenantId)
    await expectAppError(
      createFact(t.db, a.owner, { subjectType: 'PRODUCT', subjectId: bProduct, attributeKey: key(), value: { t: 'number', n: 1 } }),
      'invalid_input',
    )
    await expectAppError(
      createFact(t.db, a.owner, { subjectType: 'VARIANT', subjectId: bVariant, attributeKey: key(), value: { t: 'number', n: 1 } }),
      'invalid_input',
    )
    await expectAppError(
      createFact(t.db, a.owner, { subjectType: 'CERTIFICATE', subjectId: bCert, attributeKey: key(), value: { t: 'boolean', b: true } }),
      'invalid_input',
    )
    await expectAppError(
      createFact(t.db, a.owner, { subjectType: 'PRODUCT', subjectId: bProduct, attributeKey: key(), value: { t: 'number', n: 1 }, confirm: true }),
      'invalid_input',
    )
    expect(await factsIn(a.tenantId)).toBe(n)
    expect(
      Number((await one(`SELECT count(*) AS n FROM fact WHERE subject_id = ANY($1::uuid[]) AND tenant_id = $2`, [[bProduct, bVariant, bCert], b.tenantId]))!.n),
    ).toBe(1)
  })

  it('同种类同编号的证书在两个租户里互不冲突', async () => {
    const id = await createCertificate(t.db, a.owner, { schemeCode: 'UL', certNumber: 'B-UL-1', holderName: 'A Holder' })
    expect(id).toMatch(UUID_RE)
    expect((await certRow(id))!.tenant_id).toBe(a.tenantId)
  })
})

// ---------------------------------------------------------------- 1. listFacts

describe('1 listFacts', () => {
  let org: Org
  let pA: string
  let pNoModel: string
  let vA: string
  let cert: string
  let file: string
  const f = { prod: '', noModel: '', variant: '', cert: '', company: '', brand: '', confirmed: '', expired: '', rejected: '', superseded: '' }
  const k = { prod: '', text: '' }
  beforeAll(async () => {
    org = await seedOrg()
    pA = await seedProduct(org, { name: '格栅面板灯', modelNo: 'XL-600' })
    pNoModel = await seedProduct(org, { name: '无型号筒灯', modelNo: null })
    vA = await seedVariant(org, pA, 'XL-600-W')
    cert = await seedCertificate(org, { scheme: 'CE', number: 'CE-2024-001', validUntil: day(200) })
    file = await seedSourceFile(org, { name: 'catalog-2024.pdf' })
    k.prod = key('lumen')
    k.text = key('housing')
    f.prod = await seedFact(org, {
      subjectType: 'PRODUCT',
      subjectId: pA,
      key: k.prod,
      value: { t: 'number', n: 1500, unit: 'lm' },
      risk: 'MEDIUM',
      confidence: 0.85,
      sourceFileId: file,
      page: 4,
      validUntil: day(60),
      createdAgoMin: 50,
    })
    f.noModel = await seedFact(org, {
      subjectType: 'PRODUCT',
      subjectId: pNoModel,
      key: k.text,
      value: { t: 'text', text: 'Aluminum Housing' },
      risk: 'LOW',
      createdAgoMin: 40,
    })
    f.variant = await seedFact(org, {
      subjectType: 'VARIANT',
      subjectId: vA,
      key: key(),
      value: { t: 'enum', code: 'warm-white' },
      risk: 'LOW',
      createdAgoMin: 30,
    })
    f.cert = await seedFact(org, { subjectType: 'CERTIFICATE', subjectId: cert, key: key(), value: { t: 'boolean', b: true }, risk: 'HIGH', createdAgoMin: 20 })
    f.company = await seedFact(org, { subjectType: 'COMPANY', key: key(), value: { t: 'number', n: 2008 }, risk: 'HIGH', createdAgoMin: 10 })
    f.brand = await seedFact(org, {
      subjectType: 'BRAND',
      subjectId: randomUUID(),
      key: key(),
      value: { t: 'text', text: 'LumenX' },
      risk: 'LOW',
      createdAgoMin: 5,
    })
    f.confirmed = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pA, key: key(), status: 'CONFIRMED', risk: 'LOW', updatedAgoMin: 30 })
    f.expired = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pA, key: key(), status: 'EXPIRED', risk: 'MEDIUM', validUntil: day(-5) })
    f.rejected = await seedFact(org, { subjectType: 'COMPANY', key: key(), status: 'REJECTED', risk: 'LOW' })
    f.superseded = await seedFact(org, { subjectType: 'COMPANY', key: key(), status: 'SUPERSEDED', risk: 'LOW' })
  })

  it('默认 DRAFT、第 1 页、每页 20；item 字段齐全', async () => {
    const r: Any = await listFacts(t.db, org.owner, {})
    expect(r.page).toBe(1)
    expect(r.pageSize).toBe(20)
    expect(r.total).toBe(6)
    expect(sorted(ids(r))).toEqual(sorted([f.prod, f.noModel, f.variant, f.cert, f.company, f.brand]))
    const it0 = r.items.find((i: Any) => i.id === f.prod)
    expect(it0).toMatchObject({
      id: f.prod,
      subject: { type: 'PRODUCT', id: pA, name: '格栅面板灯 · XL-600' },
      attributeKey: k.prod,
      value: { t: 'number', n: 1500, unit: 'lm' },
      status: 'DRAFT',
      risk: 'MEDIUM',
      origin: 'EXTRACTED',
      confidence: 0.85,
      source: { fileId: file, fileName: 'catalog-2024.pdf', page: 4 },
      validUntil: day(60),
      confirmedAt: null,
      hasConflict: false,
    })
    expect(it0.updatedAt).toBeDefined()
    expect(it0).toHaveProperty('unit')
    const by = (id: string) => r.items.find((i: Any) => i.id === id)
    expect(by(f.noModel).subject).toEqual({ type: 'PRODUCT', id: pNoModel, name: '无型号筒灯' })
    expect(by(f.noModel).source).toBeNull()
    expect(by(f.noModel).confidence).toBeNull()
    expect(by(f.noModel).validUntil).toBeNull()
    expect(by(f.noModel).origin).toBe('OWNER_INPUT')
    expect(by(f.variant).subject).toEqual({ type: 'VARIANT', id: vA, name: '格栅面板灯 · XL-600-W' })
    expect(by(f.variant).value).toEqual({ t: 'enum', code: 'warm-white' })
    expect(by(f.cert).subject).toEqual({ type: 'CERTIFICATE', id: cert, name: 'CE CE-2024-001' })
    expect(by(f.company).subject).toEqual({ type: 'COMPANY', id: null, name: null })
    expect(by(f.brand).subject.name).toBeNull()
  })

  it('counts：五个状态，不受 status 约束；受 subjectType、subjectId、risk、q 约束', async () => {
    const all: Any = await listFacts(t.db, org.owner, { status: 'CONFIRMED' })
    expect(ids(all)).toEqual([f.confirmed])
    expect(all.counts).toEqual({ DRAFT: 6, CONFIRMED: 1, EXPIRED: 1, REJECTED: 1, SUPERSEDED: 1 })
    const company: Any = await listFacts(t.db, org.owner, { subjectType: 'COMPANY' })
    expect(company.counts).toEqual({ DRAFT: 1, CONFIRMED: 0, EXPIRED: 0, REJECTED: 1, SUPERSEDED: 1 })
    const pa: Any = await listFacts(t.db, org.owner, { subjectType: 'PRODUCT', subjectId: pA })
    expect(ids(pa)).toEqual([f.prod])
    expect(pa.counts).toEqual({ DRAFT: 1, CONFIRMED: 1, EXPIRED: 1, REJECTED: 0, SUPERSEDED: 0 })
    const high: Any = await listFacts(t.db, org.owner, { risk: 'HIGH' })
    expect(sorted(ids(high))).toEqual(sorted([f.cert, f.company]))
    expect(high.counts).toEqual({ DRAFT: 2, CONFIRMED: 0, EXPIRED: 0, REJECTED: 0, SUPERSEDED: 0 })
    const q: Any = await listFacts(t.db, org.owner, { q: '格栅', status: 'EXPIRED' })
    expect(ids(q)).toEqual([f.expired])
    expect(q.counts.DRAFT).toBe(2)
    expect(q.counts.CONFIRMED).toBe(1)
    expect(q.counts.EXPIRED).toBe(1)
    expect(q.counts.REJECTED).toBe(0)
  })

  it('各状态标签的列表', async () => {
    expect(ids(await listFacts(t.db, org.owner, { status: 'EXPIRED' }))).toEqual([f.expired])
    expect(ids(await listFacts(t.db, org.owner, { status: 'REJECTED' }))).toEqual([f.rejected])
    expect(ids(await listFacts(t.db, org.owner, { status: 'SUPERSEDED' }))).toEqual([f.superseded])
    const c: Any = await listFacts(t.db, org.owner, { status: 'CONFIRMED' })
    expect(c.items[0].status).toBe('CONFIRMED')
    expect(c.items[0].confirmedAt).not.toBeNull()
  })

  it('subjectType、risk 筛选', async () => {
    expect(sorted(ids(await listFacts(t.db, org.owner, { subjectType: 'PRODUCT' })))).toEqual(sorted([f.prod, f.noModel]))
    expect(ids(await listFacts(t.db, org.owner, { subjectType: 'VARIANT' }))).toEqual([f.variant])
    expect(ids(await listFacts(t.db, org.owner, { subjectType: 'CERTIFICATE', subjectId: cert }))).toEqual([f.cert])
    expect(ids(await listFacts(t.db, org.owner, { subjectType: 'CASE' }))).toEqual([])
    expect(sorted(ids(await listFacts(t.db, org.owner, { risk: 'LOW' })))).toEqual(sorted([f.noModel, f.variant, f.brand]))
    expect(ids(await listFacts(t.db, org.owner, { risk: 'MEDIUM' }))).toEqual([f.prod])
  })

  it('q：属性键、主体名称、文本值，不区分大小写', async () => {
    expect(ids(await listFacts(t.db, org.owner, { q: k.prod }))).toEqual([f.prod])
    expect(ids(await listFacts(t.db, org.owner, { q: k.prod.toUpperCase() }))).toEqual([f.prod])
    expect(ids(await listFacts(t.db, org.owner, { q: 'aluminum' }))).toEqual([f.noModel])
    expect(ids(await listFacts(t.db, org.owner, { q: 'HOUSING' })).sort()).toEqual([f.noModel])
    expect(ids(await listFacts(t.db, org.owner, { q: '无型号' }))).toEqual([f.noModel])
    expect(sorted(ids(await listFacts(t.db, org.owner, { q: '格栅' })))).toEqual(sorted([f.prod, f.variant]))
    expect(ids(await listFacts(t.db, org.owner, { q: 'zzz-none-zzz' }))).toEqual([])
  })

  it('非法参数：invalid_input；边界值可用', async () => {
    await expectAppError(listFacts(t.db, org.owner, { status: 'ARCHIVED' } as never), 'invalid_input')
    await expectAppError(listFacts(t.db, org.owner, { subjectType: 'PERSON' } as never), 'invalid_input')
    await expectAppError(listFacts(t.db, org.owner, { subjectId: 'not-a-uuid' }), 'invalid_input')
    await expectAppError(listFacts(t.db, org.owner, { risk: 'EXTREME' } as never), 'invalid_input')
    await expectAppError(listFacts(t.db, org.owner, { q: 'x'.repeat(101) }), 'invalid_input')
    await expectAppError(listFacts(t.db, org.owner, { page: 0 }), 'invalid_input')
    await expectAppError(listFacts(t.db, org.owner, { page: 1.5 }), 'invalid_input')
    await expectAppError(listFacts(t.db, org.owner, { pageSize: 0 }), 'invalid_input')
    await expectAppError(listFacts(t.db, org.owner, { pageSize: 101 }), 'invalid_input')
    const ok: Any = await listFacts(t.db, org.owner, { q: 'x'.repeat(100), pageSize: 100 })
    expect(ok.pageSize).toBe(100)
    expect(ok.items).toEqual([])
  })

  it('DRAFT 排序：风险高到低、置信度低到高（空值最后）、created_at、id；分页不重不漏', async () => {
    const o = await seedOrg()
    const s = (risk: Risk, confidence: number | null, createdAgoMin: number) => seedFact(o, { key: key(), risk, confidence, createdAgoMin })
    const lowA = await s('LOW', 0.1, 100)
    const medNull = await s('MEDIUM', null, 100)
    const med5late = await s('MEDIUM', 0.5, 10)
    const high9 = await s('HIGH', 0.9, 1)
    const med2 = await s('MEDIUM', 0.2, 1)
    const med5early = await s('MEDIUM', 0.5, 60)
    const expected = [high9, med2, med5early, med5late, medNull, lowA]
    expect(ids(await listFacts(t.db, o.owner, {}))).toEqual(expected)
    const pages: string[] = []
    for (const page of [1, 2, 3]) {
      const r: Any = await listFacts(t.db, o.owner, { page, pageSize: 2 })
      expect(r.page).toBe(page)
      expect(r.pageSize).toBe(2)
      expect(r.total).toBe(6)
      pages.push(...ids(r))
    }
    expect(pages).toEqual(expected)
    expect((await listFacts(t.db, o.owner, { page: 4, pageSize: 2 })).items).toEqual([])
  })

  it('其他状态按 updated_at 倒序', async () => {
    const o = await seedOrg()
    const c1 = await seedFact(o, { key: key(), status: 'CONFIRMED', risk: 'HIGH', updatedAgoMin: 300 })
    const c2 = await seedFact(o, { key: key(), status: 'CONFIRMED', risk: 'LOW', updatedAgoMin: 5 })
    const c3 = await seedFact(o, { key: key(), status: 'CONFIRMED', risk: 'MEDIUM', updatedAgoMin: 60 })
    expect(ids(await listFacts(t.db, o.owner, { status: 'CONFIRMED' }))).toEqual([c2, c3, c1])
    const r1 = await seedFact(o, { key: key(), status: 'REJECTED', updatedAgoMin: 10 })
    const r2 = await seedFact(o, { key: key(), status: 'REJECTED', updatedAgoMin: 1 })
    expect(ids(await listFacts(t.db, o.owner, { status: 'REJECTED' }))).toEqual([r2, r1])
  })

  it('hasConflict：同主体同属性还有值不同的 DRAFT 或 CONFIRMED（REJECTED、别的主体不算）', async () => {
    const o = await seedOrg()
    const p = await seedProduct(o)
    const p2 = await seedProduct(o)
    const kPower = key('power')
    const kColor = key('color')
    const kSize = key('size')
    const d1 = await seedFact(o, { subjectType: 'PRODUCT', subjectId: p, key: kPower, value: { t: 'number', n: 10, unit: 'W' } })
    const c1 = await seedFact(o, { subjectType: 'PRODUCT', subjectId: p, key: kPower, value: { t: 'number', n: 12, unit: 'W' }, status: 'CONFIRMED' })
    const d2 = await seedFact(o, { subjectType: 'PRODUCT', subjectId: p, key: kPower, value: { t: 'number', n: 12, unit: 'W' } })
    const d3 = await seedFact(o, { subjectType: 'PRODUCT', subjectId: p, key: kColor, value: { t: 'text', text: 'red' } })
    const r1 = await seedFact(o, { subjectType: 'PRODUCT', subjectId: p, key: kColor, value: { t: 'text', text: 'blue' }, status: 'REJECTED' })
    const d4 = await seedFact(o, { subjectType: 'PRODUCT', subjectId: p, key: kSize, value: { t: 'number', n: 5 } })
    const d5 = await seedFact(o, { subjectType: 'PRODUCT', subjectId: p, key: kSize, value: { t: 'number', n: 5 } })
    const q1 = await seedFact(o, { subjectType: 'PRODUCT', subjectId: p2, key: kPower, value: { t: 'number', n: 99, unit: 'W' } })
    const drafts: Any = await listFacts(t.db, o.owner, {})
    const flag = (id: string) => drafts.items.find((i: Any) => i.id === id).hasConflict
    expect(flag(d1)).toBe(true)
    expect(flag(d2)).toBe(true)
    expect(flag(d3)).toBe(false)
    expect(flag(d4)).toBe(false)
    expect(flag(d5)).toBe(false)
    expect(flag(q1)).toBe(false)
    const conf: Any = await listFacts(t.db, o.owner, { status: 'CONFIRMED' })
    expect(conf.items.find((i: Any) => i.id === c1).hasConflict).toBe(true)
    const rej: Any = await listFacts(t.db, o.owner, { status: 'REJECTED' })
    expect(rej.items.find((i: Any) => i.id === r1)).toBeDefined()

    // 2：alternatives 只含同主体同属性的其他 DRAFT、CONFIRMED
    const g1: Any = await getFact(t.db, o.owner, d1)
    expect(g1.hasConflict).toBe(true)
    expect(sorted(g1.alternatives.map((x: Any) => x.id))).toEqual(sorted([c1, d2]))
    const altC1 = g1.alternatives.find((x: Any) => x.id === c1)
    expect(altC1).toMatchObject({ id: c1, value: { t: 'number', n: 12, unit: 'W' }, status: 'CONFIRMED', source: null, confidence: null })
    const g3: Any = await getFact(t.db, o.owner, d3)
    expect(g3.alternatives).toEqual([])
    const gq: Any = await getFact(t.db, o.owner, q1)
    expect(gq.alternatives).toEqual([])
  })
})

// ---------------------------------------------------------------- 2. getFact

describe('2 getFact', () => {
  let org: Org
  let pid: string
  let file: string
  let evFile: string
  let cert: string
  let oldId: string
  let newId: string
  let draft: string
  let k: string
  beforeAll(async () => {
    org = await seedOrg()
    pid = await seedProduct(org, { name: '投光灯', modelNo: 'FL-100' })
    file = await seedSourceFile(org, { name: 'spec-sheet.pdf' })
    evFile = await seedSourceFile(org, { name: 'test-report.pdf' })
    cert = await seedCertificate(org, { scheme: 'ETL', number: 'ETL-778', validUntil: day(300) })
    k = key('ip')
    oldId = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: k, value: { t: 'text', text: 'IP65' }, status: 'SUPERSEDED', risk: 'LOW' })
    newId = await seedFact(org, {
      subjectType: 'PRODUCT',
      subjectId: pid,
      key: k,
      value: { t: 'text', text: 'IP66' },
      status: 'CONFIRMED',
      risk: 'LOW',
      supersedesId: oldId,
    })
    draft = await seedFact(org, {
      subjectType: 'PRODUCT',
      subjectId: pid,
      key: k,
      value: { t: 'text', text: 'IP67' },
      risk: 'HIGH',
      confidence: 0.42,
      sourceFileId: file,
      page: 2,
      quote: 'Protection: IP67',
      region: { x: 10, y: 20, w: 100, h: 12 },
      model: 'extract-model-x',
    })
    await seedEvidence(org, draft, { status: 'FAILED', sourceFileId: evFile, kind: 'TEST_REPORT', note: '型号不符' })
    await seedEvidence(org, draft, { status: 'PENDING', certificateId: cert, kind: 'CERTIFICATE' })
    await seedUsages(org, newId, 55)
  })

  it('非 uuid：invalid_input；不存在：null', async () => {
    await expectAppError(getFact(t.db, org.owner, 'nope'), 'invalid_input')
    expect(await getFact(t.db, org.owner, randomUUID())).toBeNull()
  })

  it('详情字段：出处、原文片段、证据、候选、caps', async () => {
    const d: Any = await getFact(t.db, org.owner, draft)
    expect(d).toMatchObject({
      id: draft,
      subject: { type: 'PRODUCT', id: pid, name: '投光灯 · FL-100' },
      attributeKey: k,
      value: { t: 'text', text: 'IP67' },
      status: 'DRAFT',
      risk: 'HIGH',
      origin: 'EXTRACTED',
      confidence: 0.42,
      source: { fileId: file, fileName: 'spec-sheet.pdf', page: 2 },
      sourceQuote: 'Protection: IP67',
      sourceRegion: { x: 10, y: 20, w: 100, h: 12 },
      extractModel: 'extract-model-x',
      confirmedBy: null,
      supersedesId: null,
      supersededBy: null,
      hasConflict: true,
      caps: { canWrite: true, canConfirm: true },
    })
    expect(d.evidence.length).toBe(2)
    const evF = d.evidence.find((e: Any) => e.kind === 'TEST_REPORT')
    expect(evF).toMatchObject({ kind: 'TEST_REPORT', fileName: 'test-report.pdf', certificate: null, checkStatus: 'FAILED', note: '型号不符' })
    expect(evF.id).toMatch(UUID_RE)
    const evC = d.evidence.find((e: Any) => e.kind === 'CERTIFICATE')
    expect(evC.checkStatus).toBe('PENDING')
    expect(evC.fileName).toBeNull()
    expect(evC.certificate.id).toBe(cert)
    expect(evC.certificate.label).toContain('ETL')
    expect(evC.certificate.label).toContain('ETL-778')
    // 候选：只有已确认的 newId（SUPERSEDED 的 oldId 不算）
    expect(d.alternatives.map((x: Any) => x.id)).toEqual([newId])
    expect(d.usages).toEqual([])
  })

  it('已确认：confirmedBy、supersedesId；被替代的：supersededBy；usages 最多 50 条', async () => {
    const d: Any = await getFact(t.db, org.owner, newId)
    expect(d.confirmedBy).toEqual({ id: org.ownerId, name: '老板' })
    expect(d.confirmedAt).not.toBeNull()
    expect(d.supersedesId).toBe(oldId)
    expect(d.supersededBy).toBeNull()
    expect(d.caps).toEqual({ canWrite: true, canConfirm: false })
    expect(d.usages.length).toBe(50)
    for (const u of d.usages) {
      expect(u.consumerType).toBe('QUOTE')
      expect(u.consumerId).toMatch(UUID_RE)
      expect(u.jsonPointer).toMatch(/^\/lines\/\d+\/specs\/0$/)
    }
    const o: Any = await getFact(t.db, org.owner, oldId)
    expect(o.status).toBe('SUPERSEDED')
    expect(o.supersededBy).toBe(newId)
    expect(o.caps.canConfirm).toBe(false)
  })
})

// ---------------------------------------------------------------- 3. createFact

describe('3 createFact', () => {
  let org: Org
  let pid: string
  let vid: string
  let cert: string
  beforeAll(async () => {
    org = await seedOrg()
    pid = await seedProduct(org, { name: '吸顶灯', modelNo: 'CL-1' })
    vid = await seedVariant(org, pid, 'CL-1-B')
    cert = await seedCertificate(org, { scheme: 'CB', number: 'CB-1', validUntil: day(365) })
  })

  it('录入一条 DRAFT（OWNER_INPUT）；写 fact.create 审计', async () => {
    const k = key()
    const id = await createFact(t.db, org.owner, {
      subjectType: 'PRODUCT',
      subjectId: pid,
      attributeKey: k,
      value: { t: 'range', min: 3000, max: 6500, unit: 'K' },
      validUntil: day(90),
    })
    expect(id).toMatch(UUID_RE)
    const r = await factRow(id)
    expect(r).toMatchObject({
      tenant_id: org.tenantId,
      subject_type: 'PRODUCT',
      subject_id: pid,
      attribute_key: k,
      origin: 'OWNER_INPUT',
      status: 'DRAFT',
      confirmed_by: null,
    })
    expect(JSON.parse(String(r!.value_text))).toEqual({ t: 'range', min: 3000, max: 6500, unit: 'K' })
    expect(r!.vu).toBe(day(90))
    const au = await auditOf(id, 'fact.create')
    expect(au.length).toBe(1)
    expect(au[0]).toMatchObject({ tenant_id: org.tenantId, actor_id: org.ownerId, target_type: 'fact' })
    expect((au[0]!.metadata as Any).attributeKey).toBe(k)
    expect((au[0]!.metadata as Any).subjectType).toBe('PRODUCT')
    expect(await auditOf(id, 'fact.confirm')).toEqual([])
  })

  it('各种主体：公司（无 subjectId）、变体、证书（风险抬到 HIGH）、品牌', async () => {
    const c = await createFact(t.db, org.owner, { subjectType: 'COMPANY', attributeKey: key(), value: { t: 'number', n: 120 } })
    expect((await factRow(c))!.subject_id).toBeNull()
    const v = await createFact(t.db, org.owner, { subjectType: 'VARIANT', subjectId: vid, attributeKey: key(), value: { t: 'list', items: ['a', 2] } })
    expect((await factRow(v))!.subject_id).toBe(vid)
    const ce = await createFact(t.db, org.owner, { subjectType: 'CERTIFICATE', subjectId: cert, attributeKey: key(), value: { t: 'boolean', b: true } })
    expect((await factRow(ce))!.risk_level).toBe('HIGH')
    const b = randomUUID()
    const br = await createFact(t.db, org.owner, { subjectType: 'BRAND', subjectId: b, attributeKey: key(), value: { t: 'date', date: '2020-02-29' } })
    expect((await factRow(br))!.subject_id).toBe(b)
  })

  it('入参校验：invalid_input，什么都不写', async () => {
    const n = await factsIn(org.tenantId)
    const ok = { subjectType: 'PRODUCT', subjectId: pid, attributeKey: key(), value: { t: 'number', n: 1 } }
    const bad: unknown[] = [
      { subjectType: 'COMPANY', subjectId: pid, attributeKey: key(), value: { t: 'number', n: 1 } },
      { subjectType: 'PRODUCT', attributeKey: key(), value: { t: 'number', n: 1 } },
      { subjectType: 'BRAND', attributeKey: key(), value: { t: 'number', n: 1 } },
      { ...ok, subjectId: 'not-a-uuid' },
      { ...ok, subjectId: randomUUID() },
      { ...ok, subjectType: 'PERSON' },
      { ...ok, attributeKey: 'Power' },
      { ...ok, attributeKey: 'p' },
      { ...ok, attributeKey: '1power' },
      { ...ok, attributeKey: `a${'b'.repeat(64)}` },
      { ...ok, value: { n: 1 } },
      { ...ok, value: { t: 'number', n: 1, extra: true } },
      { ...ok, value: { t: 'range' } },
      { ...ok, value: { t: 'range', min: 5, max: 1 } },
      { ...ok, value: { t: 'text', text: '' } },
      { ...ok, value: { t: 'date', date: '2026-02-30' } },
      { ...ok, value: { t: 'enum', code: 'Bad Code' } },
      { ...ok, validUntil: '2026-02-30' },
      { ...ok, validUntil: '2026/03/01' },
    ]
    for (const input of bad) await expectAppError(createFact(t.db, org.owner, input as never), 'invalid_input')
    expect(await factsIn(org.tenantId)).toBe(n)
    const max = await createFact(t.db, org.owner, { ...ok, attributeKey: `a${'b'.repeat(63)}` } as never)
    expect(max).toMatch(UUID_RE)
  })

  it('confirm: true：当场确认（本人、现在），写 fact.create 与 fact.confirm', async () => {
    const k = key()
    const id = await createFact(t.db, org.owner, {
      subjectType: 'PRODUCT',
      subjectId: pid,
      attributeKey: k,
      value: { t: 'number', n: 40, unit: 'W' },
      confirm: true,
    })
    const r = await factRow(id)
    expect(r!.status).toBe('CONFIRMED')
    expect(r!.confirmed_by).toBe(org.ownerId)
    expect(r!.confirmed_at).not.toBeNull()
    expect(r!.supersedes_id).toBeNull()
    expect((await auditOf(id, 'fact.create')).length).toBe(1)
    expect((await auditOf(id, 'fact.confirm')).length).toBe(1)
  })

  it('confirm: true 且已有已确认：旧的 SUPERSEDED，新的 supersedes_id 指向旧的', async () => {
    const k = key()
    const old = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: k, value: { t: 'number', n: 30 }, status: 'CONFIRMED', risk: 'LOW' })
    const editor = await addMember(org, 'EDITOR')
    const id = await createFact(t.db, editor, { subjectType: 'PRODUCT', subjectId: pid, attributeKey: k, value: { t: 'number', n: 35 }, confirm: true })
    expect((await factRow(old))!.status).toBe('SUPERSEDED')
    const r = await factRow(id)
    expect(r!.status).toBe('CONFIRMED')
    expect(r!.supersedes_id).toBe(old)
    expect(r!.confirmed_by).toBe(editor.userId)
  })

  it('高风险当场确认：precondition_failed；不留新事实，旧的已确认保持 CONFIRMED', async () => {
    const k = key()
    const old = await seedFact(org, {
      subjectType: 'CERTIFICATE',
      subjectId: cert,
      key: k,
      value: { t: 'boolean', b: false },
      status: 'CONFIRMED',
      risk: 'HIGH',
    })
    const n = await factsIn(org.tenantId)
    await expectAppError(
      createFact(t.db, org.owner, { subjectType: 'CERTIFICATE', subjectId: cert, attributeKey: k, value: { t: 'boolean', b: true }, confirm: true }),
      'precondition_failed',
    )
    expect(await factsIn(org.tenantId)).toBe(n)
    expect((await factRow(old))!.status).toBe('CONFIRMED')
    expect(await auditsIn(org.tenantId, 'fact.confirm').then((a) => a.filter((x) => (x.metadata as Any)?.attributeKey === k))).toEqual([])
  })

  it('有效期已过又要当场确认：被拒（precondition_failed，或先行校验的 invalid_input），什么都不写', async () => {
    const n = await factsIn(org.tenantId)
    await expectAppError(
      createFact(t.db, org.owner, { subjectType: 'COMPANY', attributeKey: key(), value: { t: 'number', n: 1 }, validUntil: day(-3), confirm: true }),
      ['precondition_failed', 'invalid_input'],
    )
    expect(await factsIn(org.tenantId)).toBe(n)
  })
})

// ---------------------------------------------------------------- 4. updateDraftFact

describe('4 updateDraftFact', () => {
  let org: Org
  beforeAll(async () => {
    org = await seedOrg()
  })

  it('改值：写 fact.correct，metadata 含旧值与新值', async () => {
    const id = await seedFact(org, { key: key(), value: { t: 'text', text: 'OLD-VALUE-1' }, risk: 'LOW' })
    await updateDraftFact(t.db, org.owner, id, { value: { t: 'text', text: 'NEW-VALUE-2' } })
    const r = await factRow(id)
    expect(r!.status).toBe('DRAFT')
    expect(JSON.parse(String(r!.value_text))).toEqual({ t: 'text', text: 'NEW-VALUE-2' })
    const au = await auditOf(id, 'fact.correct')
    expect(au.length).toBe(1)
    expect(au[0]).toMatchObject({ tenant_id: org.tenantId, actor_id: org.ownerId, target_type: 'fact' })
    expect(String(au[0]!.m)).toContain('OLD-VALUE-1')
    expect(String(au[0]!.m)).toContain('NEW-VALUE-2')
  })

  it('有效期：设置、null 清空；只改有效期不记 fact.correct', async () => {
    const id = await seedFact(org, { key: key(), risk: 'LOW' })
    await updateDraftFact(t.db, org.owner, id, { validUntil: day(45) })
    expect((await factRow(id))!.vu).toBe(day(45))
    await updateDraftFact(t.db, org.owner, id, { validUntil: null })
    expect((await factRow(id))!.valid_until).toBeNull()
    expect(await auditOf(id, 'fact.correct')).toEqual([])
  })

  it('非 DRAFT：invalid_transition，内容不变', async () => {
    for (const status of ['CONFIRMED', 'REJECTED', 'EXPIRED', 'SUPERSEDED'] as const) {
      const id = await seedFact(org, { key: key(), status, value: { t: 'text', text: 'frozen' }, risk: 'LOW' })
      await expectAppError(updateDraftFact(t.db, org.owner, id, { value: { t: 'text', text: 'changed' } }), 'invalid_transition')
      expect(JSON.parse(String((await factRow(id))!.value_text))).toEqual({ t: 'text', text: 'frozen' })
    }
  })

  it('非法值、非法日期、非 uuid：invalid_input；不存在：not_found', async () => {
    const id = await seedFact(org, { key: key(), value: { t: 'number', n: 5 }, risk: 'LOW' })
    await expectAppError(updateDraftFact(t.db, org.owner, id, { value: { t: 'number', n: 'five' } } as never), 'invalid_input')
    await expectAppError(updateDraftFact(t.db, org.owner, id, { value: { t: 'list', items: [] } }), 'invalid_input')
    await expectAppError(updateDraftFact(t.db, org.owner, id, { validUntil: '2025-13-01' }), 'invalid_input')
    await expectAppError(updateDraftFact(t.db, org.owner, 'x', { validUntil: null }), 'invalid_input')
    await expectAppError(updateDraftFact(t.db, org.owner, randomUUID(), { validUntil: null }), 'not_found')
    expect(JSON.parse(String((await factRow(id))!.value_text))).toEqual({ t: 'number', n: 5 })
    expect(await auditOf(id, 'fact.correct')).toEqual([])
  })
})

// ---------------------------------------------------------------- 5. confirmFact

describe('5 confirmFact', () => {
  let org: Org
  let pid: string
  beforeAll(async () => {
    org = await seedOrg()
    pid = await seedProduct(org)
  })

  it('确认 DRAFT：本人、现在；fact.confirm 审计（attributeKey，supersededId 为空）', async () => {
    const k = key()
    const id = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: k, risk: 'LOW' })
    const admin = await addMember(org, 'ADMIN')
    await confirmFact(t.db, admin, id)
    const r = await factRow(id)
    expect(r!.status).toBe('CONFIRMED')
    expect(r!.confirmed_by).toBe(admin.userId)
    expect(r!.confirmed_at).not.toBeNull()
    const au = await auditOf(id, 'fact.confirm')
    expect(au.length).toBe(1)
    expect(au[0]).toMatchObject({ tenant_id: org.tenantId, actor_id: admin.userId, target_type: 'fact' })
    expect((au[0]!.metadata as Any).attributeKey).toBe(k)
    expect((au[0]!.metadata as Any).supersededId ?? null).toBeNull()
  })

  it('替代旧的已确认：旧的 SUPERSEDED，新的 supersedes_id；审计 supersededId', async () => {
    const k = key()
    const old = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: k, value: { t: 'number', n: 1 }, status: 'CONFIRMED', risk: 'LOW' })
    const id = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: k, value: { t: 'number', n: 2 }, risk: 'LOW' })
    await confirmFact(t.db, org.owner, id)
    expect((await factRow(old))!.status).toBe('SUPERSEDED')
    const r = await factRow(id)
    expect(r!.status).toBe('CONFIRMED')
    expect(r!.supersedes_id).toBe(old)
    expect((await auditOf(id, 'fact.confirm'))[0]!.metadata as Any).toMatchObject({ attributeKey: k, supersededId: old })
    const g: Any = await getFact(t.db, org.owner, old)
    expect(g.supersededBy).toBe(id)
  })

  it('非 DRAFT：invalid_transition；重放确认只生效一次', async () => {
    for (const status of ['CONFIRMED', 'REJECTED', 'EXPIRED', 'SUPERSEDED'] as const) {
      const id = await seedFact(org, { key: key(), status, risk: 'LOW' })
      await expectAppError(confirmFact(t.db, org.owner, id), 'invalid_transition')
      expect((await factRow(id))!.status).toBe(status)
    }
    const id = await seedFact(org, { key: key(), risk: 'LOW' })
    await confirmFact(t.db, org.owner, id)
    await expectAppError(confirmFact(t.db, org.owner, id), 'invalid_transition')
    await expectAppError(confirmFact(t.db, org.owner, id), 'invalid_transition')
    expect((await auditOf(id, 'fact.confirm')).length).toBe(1)
  })

  it('非 uuid：invalid_input；不存在：not_found', async () => {
    await expectAppError(confirmFact(t.db, org.owner, '123'), 'invalid_input')
    await expectAppError(confirmFact(t.db, org.owner, randomUUID()), 'not_found')
  })

  it('高风险缺证据：precondition_failed，整个回滚，旧的保持 CONFIRMED；PENDING、FAILED 证据也不算', async () => {
    const k = key()
    const old = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: k, value: { t: 'number', n: 2015 }, status: 'CONFIRMED', risk: 'HIGH' })
    const id = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: k, value: { t: 'number', n: 2008 }, risk: 'HIGH' })
    await expectAppError(confirmFact(t.db, org.owner, id), 'precondition_failed')
    const f = await seedSourceFile(org)
    await seedEvidence(org, id, { status: 'PENDING', sourceFileId: f })
    await seedEvidence(org, id, { status: 'FAILED', sourceFileId: f })
    await expectAppError(confirmFact(t.db, org.owner, id), 'precondition_failed')
    expect((await factRow(old))!.status).toBe('CONFIRMED')
    const r = await factRow(id)
    expect(r!.status).toBe('DRAFT')
    expect(r!.supersedes_id).toBeNull()
    expect(r!.confirmed_by).toBeNull()
    expect(await auditOf(id, 'fact.confirm')).toEqual([])
    expect(await auditOf(old, 'fact.confirm')).toEqual([])

    // 补上 PASSED 证据就能确认，并替代旧的
    await seedEvidence(org, id, { status: 'PASSED', sourceFileId: f })
    await confirmFact(t.db, org.owner, id)
    expect((await factRow(id))!.status).toBe('CONFIRMED')
    expect((await factRow(id))!.supersedes_id).toBe(old)
    expect((await factRow(old))!.status).toBe('SUPERSEDED')
  })

  it('风险下限由数据库定：自定义属性为 HIGH 时，写成 LOW 的候选也要证据', async () => {
    const k = `x_${tag()}`
    await asPlat((q) =>
      q(
        `INSERT INTO custom_attribute_def (tenant_id, key, names, value_type, risk_level) VALUES ($1, $2, '{"zh-CN":"专利","en":"Patent"}'::jsonb, 'text', 'HIGH')`,
        [org.tenantId, k],
      ),
    )
    const id = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: k, value: { t: 'text', text: 'ZL2020' }, risk: 'LOW' })
    await expectAppError(confirmFact(t.db, org.owner, id), 'precondition_failed')
    expect((await factRow(id))!.status).toBe('DRAFT')
  })

  it('证书主体的高风险事实：有 PASSED 证书证据才能确认', async () => {
    const cert = await seedCertificate(org, { scheme: 'UKCA', number: `U-${tag()}`, validUntil: day(500) })
    const id = await createFact(t.db, org.owner, { subjectType: 'CERTIFICATE', subjectId: cert, attributeKey: key(), value: { t: 'boolean', b: true } })
    await expectAppError(confirmFact(t.db, org.owner, id), 'precondition_failed')
    await seedEvidence(org, id, { status: 'PASSED', certificateId: cert })
    await confirmFact(t.db, org.owner, id)
    expect((await factRow(id))!.status).toBe('CONFIRMED')
  })

  it('有效期已过（昨天、更早）：precondition_failed，仍是 DRAFT', async () => {
    for (const off of [-1, -30]) {
      const id = await seedFact(org, { key: key(), risk: 'LOW', validUntil: day(off) })
      await expectAppError(confirmFact(t.db, org.owner, id), 'precondition_failed')
      expect((await factRow(id))!.status).toBe('DRAFT')
      expect(await auditOf(id, 'fact.confirm')).toEqual([])
    }
  })

  it('opts：先改再确认，记 fact.correct 与 fact.confirm', async () => {
    const id = await seedFact(org, { key: key(), value: { t: 'text', text: 'BEFORE-X' }, risk: 'LOW', validUntil: day(10) })
    await confirmFact(t.db, org.owner, id, { value: { t: 'text', text: 'AFTER-Y' }, validUntil: day(20) })
    const r = await factRow(id)
    expect(r!.status).toBe('CONFIRMED')
    expect(JSON.parse(String(r!.value_text))).toEqual({ t: 'text', text: 'AFTER-Y' })
    expect(r!.vu).toBe(day(20))
    const c = await auditOf(id, 'fact.correct')
    expect(c.length).toBe(1)
    expect(String(c[0]!.m)).toContain('BEFORE-X')
    expect(String(c[0]!.m)).toContain('AFTER-Y')
    expect((await auditOf(id, 'fact.confirm')).length).toBe(1)
  })

  it('opts 带来的确认失败整个回滚：值、有效期不变，不记 fact.correct', async () => {
    const id = await seedFact(org, { key: key(), value: { t: 'text', text: 'KEEP-ME' }, risk: 'LOW', validUntil: day(10) })
    await expectAppError(confirmFact(t.db, org.owner, id, { value: { t: 'text', text: 'LOST' }, validUntil: day(-2) }), 'precondition_failed')
    const r = await factRow(id)
    expect(r!.status).toBe('DRAFT')
    expect(JSON.parse(String(r!.value_text))).toEqual({ t: 'text', text: 'KEEP-ME' })
    expect(r!.vu).toBe(day(10))
    expect(await auditOf(id, 'fact.correct')).toEqual([])

    const hi = await seedFact(org, { key: key(), value: { t: 'text', text: 'HI-KEEP' }, risk: 'HIGH' })
    await expectAppError(confirmFact(t.db, org.owner, hi, { value: { t: 'text', text: 'HI-LOST' } }), 'precondition_failed')
    expect(JSON.parse(String((await factRow(hi))!.value_text))).toEqual({ t: 'text', text: 'HI-KEEP' })
    expect(await auditOf(hi, 'fact.correct')).toEqual([])

    await expectAppError(confirmFact(t.db, org.owner, id, { value: { t: 'bogus' } } as never), 'invalid_input')
    expect((await factRow(id))!.status).toBe('DRAFT')
  })
})

// ---------------------------------------------------------------- 6. rejectFact

describe('6 rejectFact', () => {
  let org: Org
  beforeAll(async () => {
    org = await seedOrg()
  })

  it('拒绝 DRAFT：REJECTED，fact.reject 审计含原因；不给原因也行', async () => {
    const id = await seedFact(org, { key: key(), risk: 'LOW' })
    const editor = await addMember(org, 'EDITOR')
    await rejectFact(t.db, editor, id, '与规格书不符 REASON-77')
    expect((await factRow(id))!.status).toBe('REJECTED')
    const au = await auditOf(id, 'fact.reject')
    expect(au.length).toBe(1)
    expect(au[0]).toMatchObject({ tenant_id: org.tenantId, actor_id: editor.userId, target_type: 'fact' })
    expect(String(au[0]!.m)).toContain('REASON-77')
    const id2 = await seedFact(org, { key: key(), risk: 'HIGH' })
    await rejectFact(t.db, org.owner, id2)
    expect((await factRow(id2))!.status).toBe('REJECTED')
    expect((await auditOf(id2, 'fact.reject')).length).toBe(1)
  })

  it('原因超过 500 字：invalid_input，仍是 DRAFT；500 字可以', async () => {
    const id = await seedFact(org, { key: key(), risk: 'LOW' })
    await expectAppError(rejectFact(t.db, org.owner, id, 'x'.repeat(501)), 'invalid_input')
    expect((await factRow(id))!.status).toBe('DRAFT')
    await rejectFact(t.db, org.owner, id, 'y'.repeat(500))
    expect((await factRow(id))!.status).toBe('REJECTED')
  })

  it('非 DRAFT：invalid_transition；重放拒绝只生效一次', async () => {
    for (const status of ['CONFIRMED', 'EXPIRED', 'SUPERSEDED', 'REJECTED'] as const) {
      const id = await seedFact(org, { key: key(), status, risk: 'LOW' })
      await expectAppError(rejectFact(t.db, org.owner, id, 'r'), 'invalid_transition')
      expect((await factRow(id))!.status).toBe(status)
    }
    const id = await seedFact(org, { key: key(), risk: 'LOW' })
    await rejectFact(t.db, org.owner, id)
    await expectAppError(rejectFact(t.db, org.owner, id), 'invalid_transition')
    expect((await auditOf(id, 'fact.reject')).length).toBe(1)
    await expectAppError(rejectFact(t.db, org.owner, randomUUID()), 'not_found')
    await expectAppError(rejectFact(t.db, org.owner, 'bad'), 'invalid_input')
  })
})

// ---------------------------------------------------------------- 7. confirmFacts

describe('7 confirmFacts', () => {
  let org: Org
  let other: Org
  beforeAll(async () => {
    org = await seedOrg()
    other = await seedOrg()
  })

  it('部分失败：成功的照样确认，失败的给出 code', async () => {
    const g1 = await seedFact(org, { key: key(), risk: 'LOW' })
    const g2 = await seedFact(org, { key: key(), risk: 'MEDIUM' })
    const hi = await seedFact(org, { key: key(), risk: 'HIGH' })
    const done = await seedFact(org, { key: key(), status: 'CONFIRMED', risk: 'LOW' })
    const exp = await seedFact(org, { key: key(), risk: 'LOW', validUntil: day(-1) })
    const foreign = await seedFact(other, { key: key(), risk: 'LOW' })
    const ghost = randomUUID()
    const r: Any = await confirmFacts(t.db, org.owner, [g1, hi, done, g2, exp, foreign, ghost])
    expect(sorted(r.confirmed)).toEqual(sorted([g1, g2]))
    const codes = Object.fromEntries(r.failed.map((x: Any) => [x.id, x.code]))
    expect(codes).toEqual({
      [hi]: 'precondition_failed',
      [done]: 'invalid_transition',
      [exp]: 'precondition_failed',
      [foreign]: 'not_found',
      [ghost]: 'not_found',
    })
    expect((await factRow(g1))!.status).toBe('CONFIRMED')
    expect((await factRow(g2))!.status).toBe('CONFIRMED')
    expect((await factRow(g1))!.confirmed_by).toBe(org.ownerId)
    expect((await factRow(hi))!.status).toBe('DRAFT')
    expect((await factRow(exp))!.status).toBe('DRAFT')
    expect((await factRow(foreign))!.status).toBe('DRAFT')
    expect((await auditOf(g1, 'fact.confirm')).length).toBe(1)
    expect(await auditOf(hi, 'fact.confirm')).toEqual([])
  })

  it('重放同一批只生效一次', async () => {
    const a = await seedFact(org, { key: key(), risk: 'LOW' })
    const b = await seedFact(org, { key: key(), risk: 'LOW' })
    const r1: Any = await confirmFacts(t.db, org.owner, [a, b])
    expect(sorted(r1.confirmed)).toEqual(sorted([a, b]))
    expect(r1.failed).toEqual([])
    for (let i = 0; i < 2; i++) {
      const r2: Any = await confirmFacts(t.db, org.owner, [a, b])
      expect(r2.confirmed).toEqual([])
      expect(sorted(r2.failed.map((x: Any) => x.id))).toEqual(sorted([a, b]))
      for (const x of r2.failed) expect(x.code).toBe('invalid_transition')
    }
    expect((await auditOf(a, 'fact.confirm')).length).toBe(1)
    expect((await auditOf(b, 'fact.confirm')).length).toBe(1)
  })

  it('批量里替代旧的已确认', async () => {
    const k = key()
    const old = await seedFact(org, { key: k, status: 'CONFIRMED', value: { t: 'number', n: 1 }, risk: 'LOW' })
    const nu = await seedFact(org, { key: k, value: { t: 'number', n: 2 }, risk: 'LOW' })
    const r: Any = await confirmFacts(t.db, org.owner, [nu])
    expect(r.confirmed).toEqual([nu])
    expect((await factRow(old))!.status).toBe('SUPERSEDED')
    expect((await factRow(nu))!.supersedes_id).toBe(old)
  })

  it('ids 校验：空、超过 100、重复、非 uuid、非数组：invalid_input', async () => {
    const id = await seedFact(org, { key: key(), risk: 'LOW' })
    await expectAppError(confirmFacts(t.db, org.owner, []), 'invalid_input')
    await expectAppError(
      confirmFacts(
        t.db,
        org.owner,
        Array.from({ length: 101 }, () => randomUUID()),
      ),
      'invalid_input',
    )
    await expectAppError(confirmFacts(t.db, org.owner, [id, id]), 'invalid_input')
    await expectAppError(confirmFacts(t.db, org.owner, [id, 'nope']), 'invalid_input')
    await expectAppError(confirmFacts(t.db, org.owner, id as never), 'invalid_input')
    expect((await factRow(id))!.status).toBe('DRAFT')
    const r: Any = await confirmFacts(t.db, org.owner, [id, ...Array.from({ length: 99 }, () => randomUUID())])
    expect(r.confirmed).toEqual([id])
    expect(r.failed.length).toBe(99)
  })
})

// ---------------------------------------------------------------- 8. listSourceFiles

describe('8 listSourceFiles', () => {
  it('最近的在前，默认 5 条，最多 50；factCount、draftCount', async () => {
    const org = await seedOrg()
    const fileIds: string[] = []
    for (let i = 0; i < 7; i++) fileIds.push(await seedSourceFile(org, { name: `f${i}.pdf`, createdAgoMin: 100 - i * 10 }))
    // 最新的是 f6
    const newest = fileIds[6]!
    await seedFact(org, { key: key(), sourceFileId: newest, page: 1, risk: 'LOW' })
    await seedFact(org, { key: key(), sourceFileId: newest, page: 2, risk: 'LOW' })
    await seedFact(org, { key: key(), sourceFileId: newest, page: 3, status: 'CONFIRMED', risk: 'LOW' })
    await seedFact(org, { key: key(), sourceFileId: newest, page: 3, status: 'REJECTED', risk: 'LOW' })
    const r: Any = await listSourceFiles(t.db, org.owner)
    expect(r.map((x: Any) => x.id)).toEqual([...fileIds].reverse().slice(0, 5))
    expect(r[0]).toMatchObject({ id: newest, fileName: 'f6.pdf', kind: 'PDF', parseStatus: 'DONE', pageCount: 3, factCount: 4, draftCount: 2 })
    expect(r[0].createdAt).toBeDefined()
    expect(r[1]).toMatchObject({ factCount: 0, draftCount: 0 })
    expect((await listSourceFiles(t.db, org.owner, 2)).length).toBe(2)
    expect((await listSourceFiles(t.db, org.owner, 50)).length).toBe(7)
    await expectAppError(listSourceFiles(t.db, org.owner, 51), 'invalid_input')
    await expectAppError(listSourceFiles(t.db, org.owner, 0), 'invalid_input')
    await expectAppError(listSourceFiles(t.db, org.owner, 2.5), 'invalid_input')
  })

  it('解析状态与没有页数的文件', async () => {
    const org = await seedOrg()
    await seedSourceFile(org, { name: 'sheet.xlsx', kind: 'SPREADSHEET', parseStatus: 'FAILED', pageCount: null })
    const r: Any = await listSourceFiles(t.db, org.owner)
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ fileName: 'sheet.xlsx', kind: 'SPREADSHEET', parseStatus: 'FAILED', pageCount: null, factCount: 0, draftCount: 0 })
  })
})

// ---------------------------------------------------------------- 9. 证书

describe('9 证书', () => {
  it('listCertificates：按到期日升序、没有到期日的在后；daysLeft；factCount', async () => {
    const org = await seedOrg()
    const none = await seedCertificate(org, { scheme: 'CE', number: 'CE-NONE', validUntil: null })
    const late = await seedCertificate(org, { scheme: 'UL', number: 'UL-9', validUntil: day(10) })
    const past = await seedCertificate(org, { scheme: 'FCC', number: 'FCC-1', validFrom: day(-400), validUntil: day(-3) })
    await seedFact(org, { subjectType: 'CERTIFICATE', subjectId: late, key: key(), risk: 'HIGH' })
    await seedFact(org, { subjectType: 'CERTIFICATE', subjectId: late, key: key(), risk: 'HIGH', status: 'CONFIRMED', validUntil: day(10) })
    const r: Any = await listCertificates(t.db, org.owner)
    expect(r.map((c: Any) => c.id)).toEqual([past, late, none])
    expect(r[0]).toMatchObject({ id: past, schemeCode: 'FCC', certNumber: 'FCC-1', validFrom: day(-400), validUntil: day(-3), daysLeft: -3, factCount: 0 })
    expect(r[1]).toMatchObject({ id: late, daysLeft: 10, factCount: 2, holderName: 'Holder Co.', holderIsSelf: false, claimScope: 'MADE_BY_HOLDER' })
    expect(r[2]).toMatchObject({ id: none, validUntil: null, daysLeft: null, validFrom: null })
    expect(r[1]).toHaveProperty('standard')
    expect(r[1]).toHaveProperty('issuer')
    expect(r[1].applicableModels).toEqual([])
  })

  it('createCertificate：默认 MADE_BY_HOLDER、非本公司；created_by 本人；certificate.create 审计', async () => {
    const org = await seedOrg()
    const editor = await addMember(org, 'EDITOR')
    const id = await createCertificate(t.db, editor, {
      schemeCode: 'ENERGY_STAR',
      certNumber: 'ES-123',
      standard: 'EN 60598-1:2015',
      issuer: 'TUV',
      holderName: 'Factory Ltd',
      applicableModels: ['XL-600', 'XL-1200'],
      validFrom: day(-10),
      validUntil: day(355),
    })
    expect(id).toMatch(UUID_RE)
    const c = await certRow(id)
    expect(c).toMatchObject({
      tenant_id: org.tenantId,
      scheme_code: 'ENERGY_STAR',
      cert_number: 'ES-123',
      standard: 'EN 60598-1:2015',
      issuer: 'TUV',
      holder_name: 'Factory Ltd',
      holder_is_self: false,
      claim_scope: 'MADE_BY_HOLDER',
      created_by: editor.userId,
      vf: day(-10),
      vu: day(355),
    })
    expect(c!.applicable_models).toEqual(['XL-600', 'XL-1200'])
    const au = await auditOf(id, 'certificate.create')
    expect(au.length).toBe(1)
    expect(au[0]).toMatchObject({ tenant_id: org.tenantId, actor_id: editor.userId })
    const l: Any = await listCertificates(t.db, editor)
    expect(l.find((x: Any) => x.id === id)).toMatchObject({ daysLeft: 355, applicableModels: ['XL-600', 'XL-1200'], factCount: 0 })
  })

  it('AS_HOLDER：持证人不是本公司又没有授权书 invalid_input；是本公司可以', async () => {
    const org = await seedOrg()
    const n = await certsIn(org.tenantId)
    await expectAppError(
      createCertificate(t.db, org.owner, { schemeCode: 'CE', certNumber: 'AH-1', holderName: 'Other Factory', claimScope: 'AS_HOLDER' }),
      'invalid_input',
    )
    await expectAppError(
      createCertificate(t.db, org.owner, { schemeCode: 'CE', certNumber: 'AH-2', holderName: 'Other Factory', holderIsSelf: false, claimScope: 'AS_HOLDER' }),
      'invalid_input',
    )
    expect(await certsIn(org.tenantId)).toBe(n)
    const id = await createCertificate(t.db, org.owner, {
      schemeCode: 'CE',
      certNumber: 'AH-3',
      holderName: 'Us Ltd',
      holderIsSelf: true,
      claimScope: 'AS_HOLDER',
    })
    expect(await certRow(id)).toMatchObject({ holder_is_self: true, claim_scope: 'AS_HOLDER' })
  })

  it('同种类同编号重复：conflict；同编号不同种类可以', async () => {
    const org = await seedOrg()
    await createCertificate(t.db, org.owner, { schemeCode: 'UL', certNumber: 'DUP-1', holderName: 'H' })
    await expectAppError(createCertificate(t.db, org.owner, { schemeCode: 'UL', certNumber: 'DUP-1', holderName: 'H2' }), 'conflict')
    expect(await certsIn(org.tenantId)).toBe(1)
    await createCertificate(t.db, org.owner, { schemeCode: 'ETL', certNumber: 'DUP-1', holderName: 'H' })
    expect(await certsIn(org.tenantId)).toBe(2)
    expect((await auditsIn(org.tenantId, 'certificate.create')).length).toBe(2)
  })

  it('到期日不晚于起始日：invalid_input', async () => {
    const org = await seedOrg()
    await expectAppError(
      createCertificate(t.db, org.owner, { schemeCode: 'CE', certNumber: 'D-1', holderName: 'H', validFrom: day(10), validUntil: day(10) }),
      'invalid_input',
    )
    await expectAppError(
      createCertificate(t.db, org.owner, { schemeCode: 'CE', certNumber: 'D-2', holderName: 'H', validFrom: day(10), validUntil: day(5) }),
      'invalid_input',
    )
    expect(await certsIn(org.tenantId)).toBe(0)
  })

  it('入参校验：invalid_input', async () => {
    const org = await seedOrg()
    const ok = { schemeCode: 'CE', certNumber: 'OK-1', holderName: 'H' }
    const bad: unknown[] = [
      { ...ok, schemeCode: 'ce' },
      { ...ok, schemeCode: 'C' },
      { ...ok, schemeCode: '_CE' },
      { ...ok, schemeCode: `A${'B'.repeat(32)}` },
      { ...ok, certNumber: '' },
      { ...ok, certNumber: 'x'.repeat(101) },
      { ...ok, holderName: '' },
      { ...ok, holderName: 'h'.repeat(201) },
      { ...ok, standard: 's'.repeat(201) },
      { ...ok, issuer: 'i'.repeat(201) },
      { ...ok, claimScope: 'ANY' },
      { ...ok, applicableModels: [''] },
      { ...ok, applicableModels: ['m'.repeat(101)] },
      { ...ok, applicableModels: Array.from({ length: 51 }, (_, i) => `M${i}`) },
      { ...ok, validFrom: '2026-02-30' },
      { ...ok, validUntil: 'tomorrow' },
    ]
    for (const input of bad) await expectAppError(createCertificate(t.db, org.owner, input as never), 'invalid_input')
    expect(await certsIn(org.tenantId)).toBe(0)
    const id = await createCertificate(t.db, org.owner, {
      ...ok,
      schemeCode: `A${'B'.repeat(31)}`,
      applicableModels: Array.from({ length: 50 }, (_, i) => `M${i}`),
    })
    expect(id).toMatch(UUID_RE)
  })
})

// ---------------------------------------------------------------- 10. exportFactsCsv

describe('10 exportFactsCsv', () => {
  let org: Org
  const f = { quote: '', formula: '', neg: '', plus: '', at: '', newline: '', num: '', confirmed: '' }
  let pid: string
  beforeAll(async () => {
    org = await seedOrg()
    pid = await seedProduct(org, { name: '=HYPERLINK("x")', modelNo: 'EV-1' })
    f.quote = await seedFact(org, { key: key('q'), value: { t: 'text', text: 'He said "hi", ok' }, risk: 'LOW', validUntil: day(30) })
    f.formula = await seedFact(org, { key: key('f'), value: { t: 'text', text: '=SUM(A1:A9)' }, risk: 'LOW' })
    f.neg = await seedFact(org, { key: key('n'), value: { t: 'number', n: -5 }, risk: 'LOW' })
    f.plus = await seedFact(org, { key: key('p'), value: { t: 'text', text: '+86 123' }, risk: 'LOW' })
    f.at = await seedFact(org, { key: key('a'), value: { t: 'text', text: '@cmd' }, risk: 'LOW' })
    f.newline = await seedFact(org, { key: key('l'), value: { t: 'text', text: 'line1\nline2' }, risk: 'LOW' })
    f.num = await seedFact(org, { subjectType: 'PRODUCT', subjectId: pid, key: key('lm'), value: { t: 'number', n: 1500, unit: 'lm' }, risk: 'MEDIUM' })
    f.confirmed = await seedFact(org, { key: key('c'), value: { t: 'text', text: 'confirmed-one' }, status: 'CONFIRMED', risk: 'LOW', validUntil: day(15) })
  })

  it('表头；按筛选出行；值用 formatFactValue(en)；RFC 4180 转义；防公式注入；写 fact.export', async () => {
    const before = (await auditsIn(org.tenantId, 'fact.export')).length
    const csv = await exportFactsCsv(t.db, org.owner, { status: 'DRAFT' })
    expect(typeof csv).toBe('string')
    const table = parseCsv(csv).filter((r) => !(r.length === 1 && r[0] === ''))
    expect(table[0]).toEqual(CSV_HEADER)
    const body = table.slice(1)
    expect(body.length).toBe(7)
    for (const r of body) expect(r.length).toBe(11)
    const by = (id: string) => body.find((r) => r[0] === id)!
    expect(body.map((r) => r[0])).not.toContain(f.confirmed)

    const q = by(f.quote)
    expect(q[1]).toBe('COMPANY')
    expect(q[4]).toBe('He said "hi", ok')
    expect(q[5]).toBe('DRAFT')
    expect(q[6]).toBe('LOW')
    expect(q[7]).toBe('OWNER_INPUT')
    expect(q[10]).toBe(day(30))
    // 原文里的双引号必须被转义成两个（RFC 4180），且整格加引号
    expect(csv).toContain('"He said ""hi"", ok"')

    expect(by(f.formula)[4]).toBe("'=SUM(A1:A9)")
    expect(by(f.neg)[4]).toBe("'-5")
    expect(by(f.plus)[4]).toBe("'+86 123")
    expect(by(f.at)[4]).toBe("'@cmd")
    expect(by(f.newline)[4]).toBe('line1\nline2')
    const n = by(f.num)
    expect(n[1]).toBe('PRODUCT')
    expect(n[2]).toBe(`'=HYPERLINK("x") · EV-1`)
    expect(n[4]).toBe('1,500 lm')
    expect(n[6]).toBe('MEDIUM')
    for (const r of body) for (const cell of r) expect(/^[=+\-@]/.test(cell), `单元格不能以公式字符开头：${cell}`).toBe(false)

    const au = await auditsIn(org.tenantId, 'fact.export')
    expect(au.length).toBe(before + 1)
    expect(au[au.length - 1]).toMatchObject({ actor_id: org.ownerId })
  })

  it('CONFIRMED 筛选只导出已确认的；只读也能导出', async () => {
    const v = await addMember(org, 'VIEWER')
    const csv = await exportFactsCsv(t.db, v, { status: 'CONFIRMED' })
    const body = parseCsv(csv)
      .filter((r) => !(r.length === 1 && r[0] === ''))
      .slice(1)
    expect(body.map((r) => r[0])).toEqual([f.confirmed])
    expect(body[0]![5]).toBe('CONFIRMED')
    expect(body[0]![10]).toBe(day(15))
    expect(body[0]![9]).not.toBe('')
    const au = await auditsIn(org.tenantId, 'fact.export')
    expect(au[au.length - 1]).toMatchObject({ actor_id: v.userId })
  })

  it('非法筛选：invalid_input', async () => {
    await expectAppError(exportFactsCsv(t.db, org.owner, { status: 'NOPE' } as never), 'invalid_input')
  })
})

// ---------------------------------------------------------------- 11. factStats

describe('11 factStats', () => {
  it('各状态数量、30 天内到期的已确认、高风险待确认', async () => {
    const org = await seedOrg()
    await seedFact(org, { key: key(), risk: 'LOW' })
    await seedFact(org, { key: key(), risk: 'MEDIUM' })
    await seedFact(org, { key: key(), risk: 'HIGH' })
    await seedFact(org, { key: key(), risk: 'HIGH' })
    await seedFact(org, { key: key(), status: 'CONFIRMED', risk: 'LOW', validUntil: day(10) })
    await seedFact(org, { key: key(), status: 'CONFIRMED', risk: 'LOW', validUntil: day(45) })
    await seedFact(org, { key: key(), status: 'CONFIRMED', risk: 'HIGH' })
    await seedFact(org, { key: key(), status: 'EXPIRED', risk: 'LOW', validUntil: day(-2) })
    await seedFact(org, { key: key(), status: 'REJECTED', risk: 'HIGH' })
    await seedFact(org, { key: key(), status: 'REJECTED', risk: 'LOW' })
    await seedFact(org, { key: key(), status: 'SUPERSEDED', risk: 'LOW', validUntil: day(5) })
    expect(await factStats(t.db, org.owner)).toEqual({ draft: 4, confirmed: 3, expired: 1, rejected: 2, expiringSoon: 1, highRiskDraft: 2 })
  })

  it('空租户全为 0', async () => {
    const org = await seedOrg()
    expect(await factStats(t.db, org.owner)).toEqual({ draft: 0, confirmed: 0, expired: 0, rejected: 0, expiringSoon: 0, highRiskDraft: 0 })
  })
})
