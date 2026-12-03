// ADM-CRM 安全预审修复的变异测试（规格 docs/engineering/adm-crm-spec.md 第 A 节 0、1、7、8、9、10 条与第 C 节 C1、C2）。
// 由非实现方编写并锁定，实现者不得修改。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite，已跑全量迁移）。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
// 造数据与断言库状态用库所有者连接切到 app_platform；被测函数只拿 t.db。造数据方式与 adm-crm-customers.test.ts 相同。
//
// 要钉住的回归：
// - C1：只读角色（VIEWER，redact_contact）搜索时不得匹配联系人邮箱，否则可逐字猜出被隐藏的邮箱。
//   counts 同样不能泄露（counts 受关键词筛选约束，与实现注释一致；本文件只断言 counts.all）。
// - C2：只看自己时，商机按公司判断可见性，公司为空才看联系人；“公司不可见、联系人可见”的商机等同不存在。
//   createDeal 不许挂属于别家公司的联系人；联系人没有公司时可以挂。
// 假设：引用校验失败为 invalid_input，改动对象不可见为 not_found（与 adm-crm-customers.test.ts 的假设一致）。

import { randomBytes, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDeal, createTask, listCompanies, setTaskStatus, updateDealStage } from '../src/server/crm.ts'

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

interface Org {
  tenantId: string
  ownerId: string
  owner: Member
}

async function seedOrg(opts: { salesOwnOnly?: boolean } = {}): Promise<Org> {
  const tenantId = randomUUID()
  const ownerId = randomUUID()
  const tag = randomBytes(5).toString('hex')
  const membershipId = await asPlat(async (q) => {
    await q(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, sales_sees_own_inquiries_only)
       VALUES ($1, $2, 'Test Co', '测试公司', 'VN', 'lighting', '1.0', $3)`,
      [tenantId, `crm-${tag}`, opts.salesOwnOnly === true],
    )
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '老板')`, [ownerId, `owner-${tag}@example.com`])
    const r = await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER') RETURNING id`, [tenantId, ownerId])
    return r[0]!.id as string
  })
  return { tenantId, ownerId, owner: { tenantId, userId: ownerId, membershipId } }
}

/** 新建一个用户并加入租户；suspended 时成员为停用状态 */
async function addMember(org: Org, role: Role, opts: { suspended?: boolean; userId?: string } = {}): Promise<Member> {
  const userId = opts.userId ?? randomUUID()
  const tag = randomBytes(5).toString('hex')
  const membershipId = await asPlat(async (q) => {
    if (!opts.userId) {
      await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [userId, `${role.toLowerCase()}-${tag}@example.com`, `成员-${tag}`])
    }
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

interface CompanyOpts {
  name?: string
  emailDomain?: string | null
  website?: string | null
  country?: string | null
  tags?: string[]
  source?: string
  createdBy?: string | null
  createdAt?: Date
}
async function seedCompany(org: Org, o: CompanyOpts = {}): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(
      `INSERT INTO company (id, tenant_id, name, email_domain, website, country, tags, source, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::text[], $8, $9, $10)`,
      [
        id,
        org.tenantId,
        o.name ?? `Company ${randomBytes(3).toString('hex')}`,
        o.emailDomain ?? null,
        o.website ?? null,
        o.country ?? null,
        o.tags ?? [],
        o.source ?? 'MANUAL',
        o.createdBy === undefined ? org.ownerId : o.createdBy,
        o.createdAt ?? new Date(),
      ],
    ),
  )
  return id
}

interface ContactOpts {
  companyId?: string | null
  name?: string | null
  email?: string | null
  phone?: string | null
  country?: string | null
  language?: string | null
  tags?: string[]
  createdAt?: Date
}
async function seedContact(org: Org, o: ContactOpts = {}): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(
      `INSERT INTO contact (id, tenant_id, company_id, name, email, phone, country, language, tags, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::text[], $10)`,
      [
        id,
        org.tenantId,
        o.companyId ?? null,
        o.name === undefined ? 'Jane Buyer' : o.name,
        o.email === undefined ? `jane-${randomBytes(4).toString('hex')}@buyer.example` : o.email,
        o.phone === undefined ? '+84912345678' : o.phone,
        o.country ?? null,
        o.language ?? null,
        o.tags ?? [],
        o.createdAt ?? new Date(),
      ],
    ),
  )
  return id
}

async function seedInquiry(org: Org, o: { contactId?: string | null; assignee?: string | null; receivedAt?: Date; subject?: string } = {}): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, subject, message, status, assignee_id, received_at, contact_id)
       VALUES ($1, $2, 'WEB_FORM', 'John Buyer', 'john@buyer.example', $3, 'Please quote 1000 pcs.', 'NEW', $4, $5, $6)`,
      [id, org.tenantId, o.subject ?? 'Need LED lamps', o.assignee ?? null, o.receivedAt ?? new Date(), o.contactId ?? null],
    ),
  )
  return id
}

interface DealOpts {
  title?: string
  stage?: string
  amountMinor?: number | null
  currency?: string | null
  companyId?: string | null
  contactId?: string | null
  ownerMembershipId?: string | null
  nextFollowUpOn?: string | null
  closeReason?: string | null
  updatedAt?: Date
  createdAt?: Date
}
async function seedDeal(org: Org, o: DealOpts = {}): Promise<string> {
  const id = randomUUID()
  const created = o.createdAt ?? o.updatedAt ?? new Date()
  await asPlat((q) =>
    q(
      `INSERT INTO deal (id, tenant_id, title, stage, amount_minor, currency, company_id, contact_id, owner_membership_id, next_follow_up_on, close_reason, created_by, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::date, $11, $12, $13, $14)`,
      [
        id,
        org.tenantId,
        o.title ?? 'Deal',
        o.stage ?? 'NEW',
        o.amountMinor ?? null,
        o.currency ?? null,
        o.companyId ?? null,
        o.contactId ?? null,
        o.ownerMembershipId === undefined ? org.owner.membershipId : o.ownerMembershipId,
        o.nextFollowUpOn ?? null,
        o.closeReason ?? null,
        org.ownerId,
        created,
        o.updatedAt ?? created,
      ],
    ),
  )
  return id
}

interface TaskOpts {
  title?: string
  status?: 'OPEN' | 'DONE' | 'CANCELLED'
  dueAt?: Date | null
  assigneeMembershipId?: string | null
  contactId?: string | null
  dealId?: string | null
}
async function seedTask(org: Org, o: TaskOpts = {}): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(
      `INSERT INTO task (id, tenant_id, kind, title, status, due_at, assignee_membership_id, contact_id, deal_id, created_by)
       VALUES ($1, $2, 'TODO', $3, $4, $5, $6, $7, $8, $9)`,
      [
        id,
        org.tenantId,
        o.title ?? 'Task',
        o.status ?? 'OPEN',
        o.dueAt ?? null,
        o.assigneeMembershipId === undefined ? org.owner.membershipId : o.assigneeMembershipId,
        o.contactId ?? null,
        o.dealId ?? null,
        org.ownerId,
      ],
    ),
  )
  return id
}

const dealRow = (id: string) => one(`SELECT * FROM deal WHERE id = $1`, [id])
const taskRow = (id: string) => one(`SELECT * FROM task WHERE id = $1`, [id])
const countOf = async (sql: string, params: unknown[]) => Number((await one(sql, params))!.n)
const dealsIn = (tenantId: string) => countOf(`SELECT count(*) AS n FROM deal WHERE tenant_id = $1`, [tenantId])
const tasksIn = (tenantId: string) => countOf(`SELECT count(*) AS n FROM task WHERE tenant_id = $1`, [tenantId])
const activitiesIn = (tenantId: string) => countOf(`SELECT count(*) AS n FROM activity WHERE tenant_id = $1`, [tenantId])

async function caught(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => null,
    (e: unknown) => e,
  )
}
async function expectAppError(p: Promise<unknown>, code: string): Promise<void> {
  const err = await caught(p)
  expect(err, `应当抛出 AppError(${code})`).toBeInstanceOf(AppError)
  expect((err as AppError).code).toBe(code)
}
const ids = (r: { items: { id: string }[] }) => r.items.map((i) => i.id)

// ---------------------------------------------------------------- C1 只读角色不按邮箱搜索

describe('C1 VIEWER 搜索不匹配联系人邮箱', () => {
  async function fixture() {
    const a = await seedOrg()
    const viewer = await addMember(a, 'VIEWER')
    const finance = await addMember(a, 'FINANCE')
    const local = `zq${randomBytes(4).toString('hex')}`
    const domain = `hid${randomBytes(3).toString('hex')}-mail.example`
    const email = `${local}@${domain}`
    // 公司名、联系人姓名都不含邮箱里的任何片段
    const co = await seedCompany(a, { name: 'Northwind Lighting' })
    await seedContact(a, { companyId: co, name: 'Maria Lopez', email })
    return { a, viewer, finance, co, email, local, domain }
  }

  it('VIEWER 用完整邮箱、本地部分、@域名搜索：0 条，total 与 counts.all 为 0', async () => {
    const f = await fixture()
    for (const q of [f.email, f.local, `@${f.domain}`, f.email.toUpperCase()]) {
      const r = await listCompanies(t.db, f.viewer, { q })
      expect(ids(r), `VIEWER q=${q}`).toEqual([])
      expect(r.total, `VIEWER q=${q}`).toBe(0)
      expect(r.counts.all, `VIEWER q=${q}`).toBe(0)
    }
  })

  it('OWNER 与 FINANCE 用同样的片段能搜到该公司，counts.all 为 1', async () => {
    const f = await fixture()
    for (const who of [f.a.owner, f.finance]) {
      for (const q of [f.email, f.local, `@${f.domain}`, f.email.toUpperCase()]) {
        const r = await listCompanies(t.db, who, { q })
        expect(ids(r), `q=${q}`).toEqual([f.co])
        expect(r.total).toBe(1)
        expect(r.counts.all).toBe(1)
      }
    }
  })

  it('VIEWER 按公司名、联系人姓名仍能搜到', async () => {
    const f = await fixture()
    for (const q of ['Northwind', 'northwind light', 'Maria', 'lopez']) {
      const r = await listCompanies(t.db, f.viewer, { q })
      expect(ids(r), `VIEWER q=${q}`).toEqual([f.co])
      expect(r.counts.all).toBe(1)
    }
  })
})

// ---------------------------------------------------------------- C2 只看自己时商机按公司判断

describe('C2 只看自己：公司不可见、联系人可见的商机等同不存在', () => {
  async function fixture() {
    const a = await seedOrg({ salesOwnOnly: true })
    const sales = await addMember(a, 'SALES')
    const other = await addMember(a, 'SALES')
    // X：与 sales 无关的公司（别人建、别人的询盘、别人的商机）
    const x = await seedCompany(a, { name: 'Hidden X', createdBy: other.userId })
    const xct = await seedContact(a, { companyId: x, name: 'X Buyer' })
    await seedInquiry(a, { contactId: xct, assignee: other.userId })
    // Y：sales 可见的公司（其联系人的询盘分给了 sales）
    const y = await seedCompany(a, { name: 'Visible Y', createdBy: other.userId })
    const yct = await seedContact(a, { companyId: y, name: 'Y Buyer' })
    await seedInquiry(a, { contactId: yct, assignee: sales.userId })
    // 没有公司、对 sales 可见的联系人（询盘分给了 sales）
    const lone = await seedContact(a, { name: 'Lone Mine' })
    await seedInquiry(a, { contactId: lone, assignee: sales.userId })
    // 越权构造的商机：公司 X（不可见），联系人可见，负责人是别人。createDeal 现在会拒绝，所以直接插入。
    const dealViaLone = await seedDeal(a, { title: 'X via lone', companyId: x, contactId: lone, ownerMembershipId: other.membershipId })
    const dealViaY = await seedDeal(a, { title: 'X via Y contact', companyId: x, contactId: yct, ownerMembershipId: other.membershipId })
    // 挂在这些商机上的任务：只挂商机，执行人是别人
    const taskViaLone = await seedTask(a, { dealId: dealViaLone, assigneeMembershipId: other.membershipId })
    const taskViaY = await seedTask(a, { dealId: dealViaY, assigneeMembershipId: other.membershipId })
    return { a, sales, other, x, y, yct, lone, dealViaLone, dealViaY, taskViaLone, taskViaY }
  }

  it('前提成立：联系人对 sales 可见（可用于 createTask），公司 X 不在列表里', async () => {
    const f = await fixture()
    const r = await listCompanies(t.db, f.sales, {})
    expect(ids(r)).toContain(f.y)
    expect(ids(r)).not.toContain(f.x)
    const tid = await createTask(t.db, f.sales, { title: 'via lone contact', contactId: f.lone })
    expect((await taskRow(tid))!.contact_id).toBe(f.lone)
  })

  it('updateDealStage：not_found，阶段不变，不写 activity', async () => {
    const f = await fixture()
    const before = await activitiesIn(f.a.tenantId)
    for (const d of [f.dealViaLone, f.dealViaY]) {
      await expectAppError(updateDealStage(t.db, f.sales, d, 'IN_PROGRESS'), 'not_found')
      await expectAppError(updateDealStage(t.db, f.sales, d, 'LOST', 'too expensive'), 'not_found')
      expect((await dealRow(d))!.stage).toBe('NEW')
    }
    expect(await activitiesIn(f.a.tenantId)).toBe(before)
    // 对照：所有者可以改
    await updateDealStage(t.db, f.a.owner, f.dealViaLone, 'IN_PROGRESS')
    expect((await dealRow(f.dealViaLone))!.stage).toBe('IN_PROGRESS')
  })

  it('createTask({ dealId })：invalid_input，不建任务', async () => {
    const f = await fixture()
    const before = await tasksIn(f.a.tenantId)
    for (const d of [f.dealViaLone, f.dealViaY]) {
      await expectAppError(createTask(t.db, f.sales, { title: 'sneak', dealId: d }), 'invalid_input')
      await expectAppError(createTask(t.db, f.sales, { title: 'sneak', dealId: d, contactId: f.lone }), 'invalid_input')
    }
    expect(await tasksIn(f.a.tenantId)).toBe(before)
  })

  it('setTaskStatus 挂在该商机上的任务：not_found，状态不变', async () => {
    const f = await fixture()
    for (const tk of [f.taskViaLone, f.taskViaY]) {
      await expectAppError(setTaskStatus(t.db, f.sales, tk, 'DONE'), 'not_found')
      await expectAppError(setTaskStatus(t.db, f.sales, tk, 'CANCELLED'), 'not_found')
      const row = (await taskRow(tk))!
      expect(row.status).toBe('OPEN')
      expect(row.completed_at).toBeNull()
    }
  })

  it('对照：商机没有公司、只挂可见联系人时，sales 可以改阶段、建任务、改任务状态', async () => {
    const f = await fixture()
    const d = await seedDeal(f.a, { title: 'lone only', companyId: null, contactId: f.lone, ownerMembershipId: f.other.membershipId })
    const tk = await seedTask(f.a, { dealId: d, assigneeMembershipId: f.other.membershipId })
    await updateDealStage(t.db, f.sales, d, 'IN_PROGRESS')
    expect((await dealRow(d))!.stage).toBe('IN_PROGRESS')
    const nt = await createTask(t.db, f.sales, { title: 'follow', dealId: d })
    expect((await taskRow(nt))!.deal_id).toBe(d)
    await setTaskStatus(t.db, f.sales, tk, 'DONE')
    expect((await taskRow(tk))!.status).toBe('DONE')
  })
})

describe('C2 createDeal 不许挂属于别家公司的联系人', () => {
  it('OWNER：companyId=A、contactId 属于公司 B → invalid_input，不建商机', async () => {
    const a = await seedOrg()
    const coA = await seedCompany(a, { name: 'A Co' })
    const coB = await seedCompany(a, { name: 'B Co' })
    const ctB = await seedContact(a, { companyId: coB })
    const before = await dealsIn(a.tenantId)
    await expectAppError(createDeal(t.db, a.owner, { title: 'mixed', companyId: coA, contactId: ctB }), 'invalid_input')
    expect(await dealsIn(a.tenantId)).toBe(before)
  })

  it('OWNER：联系人没有公司、或属于同一公司时可以挂；只给其一也可以', async () => {
    const a = await seedOrg()
    const coA = await seedCompany(a, { name: 'A Co' })
    const ctA = await seedContact(a, { companyId: coA })
    const lone = await seedContact(a, { companyId: null })
    const ctB = await seedContact(a, { companyId: await seedCompany(a, { name: 'B Co' }) })
    const d1 = await createDeal(t.db, a.owner, { title: 'lone', companyId: coA, contactId: lone })
    expect((await dealRow(d1))!.company_id).toBe(coA)
    expect((await dealRow(d1))!.contact_id).toBe(lone)
    const d2 = await createDeal(t.db, a.owner, { title: 'same', companyId: coA, contactId: ctA })
    expect((await dealRow(d2))!.contact_id).toBe(ctA)
    const d3 = await createDeal(t.db, a.owner, { title: 'contact only', contactId: ctB })
    expect((await dealRow(d3))!.contact_id).toBe(ctB)
  })

  it('跨租户：别的租户的联系人 → invalid_input，两边都不建商机', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    const coA = await seedCompany(a, { name: 'A Co' })
    const ctOther = await seedContact(b, { companyId: null })
    const beforeA = await dealsIn(a.tenantId)
    const beforeB = await dealsIn(b.tenantId)
    await expectAppError(createDeal(t.db, a.owner, { title: 'x', companyId: coA, contactId: ctOther }), 'invalid_input')
    await expectAppError(createDeal(t.db, a.owner, { title: 'x', contactId: ctOther }), 'invalid_input')
    expect(await dealsIn(a.tenantId)).toBe(beforeA)
    expect(await dealsIn(b.tenantId)).toBe(beforeB)
  })

  it('只看自己的 SALES：可见公司 A 挂可见公司 Y 的联系人 → invalid_input；挂自己可见的无公司联系人可以', async () => {
    const a = await seedOrg({ salesOwnOnly: true })
    const sales = await addMember(a, 'SALES')
    const coA = await seedCompany(a, { name: 'Mine A', createdBy: sales.userId })
    const coY = await seedCompany(a, { name: 'Mine Y', createdBy: sales.userId })
    const ctY = await seedContact(a, { companyId: coY })
    const lone = await seedContact(a, { companyId: null })
    await seedInquiry(a, { contactId: lone, assignee: sales.userId })
    const before = await dealsIn(a.tenantId)
    await expectAppError(createDeal(t.db, sales, { title: 'mixed', companyId: coA, contactId: ctY }), 'invalid_input')
    expect(await dealsIn(a.tenantId)).toBe(before)
    const d = await createDeal(t.db, sales, { title: 'ok', companyId: coA, contactId: lone })
    const row = (await dealRow(d))!
    expect(row.company_id).toBe(coA)
    expect(row.contact_id).toBe(lone)
    expect(row.owner_membership_id).toBe(sales.membershipId)
  })
})
