// ADM-CRM 验收（规格 docs/engineering/adm-crm-spec.md 第 A 节 0～12）：客户与线索服务端仓库。
// 由非实现方编写并锁定，实现者不得修改。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite，已跑全量迁移）。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
// 造数据与断言库状态用库所有者连接切到 app_platform（业务表强制行级安全，库所有者看不到行）；被测函数只拿 t.db。
//
// 假设（规格没写死的地方）：
// - session 形如 { tenantId, userId }（与 inquiries.ts / pages.ts 一致）。
// - 所有函数先读成员：没有成员身份、已停用、会话租户与用户不匹配时一律 forbidden（含 listMyTasks）。
//   listMyTasks 本身要什么权限规格没写，这里只用有读写权限的角色调用。
// - create* 与 addCompanyNote “返回新 id”：返回值就是 uuid 字符串（不是对象）。
// - listMyTasks 的返回值形状规格没写：数组，或带 items 数组的对象，两者都接受（见 taskList()）；每项至少有 id。
// - counts 是以五个分段名为键的对象：{ all, active, new, won, dormant }，取值为数字；只在不带其他筛选时断言。
// - “按 lastInteractionAt 倒序、再按 id 排序”的 id 方向规格没写死：只断言同一时刻的公司整体按 id 单调（升或降）、翻页不重不漏。
// - 金额（amountMinor）以 JS number 返回（规格写“整数”）。
// - timeline 中 INQUIRY 项的 title 取询盘的 subject，at 取 received_at；activity 项的 title 规格没写，不断言。
// - deals[].ownerUserId 是负责成员的 user_id（不是 membership.id）；tasks[].assigneeUserId 同理。
// - “必须是本租户（可见）的……”这类引用校验（create* 的 companyId、contactId、dealId、ownerUserId、assigneeUserId，
//   以及 updateContact 改 companyId）失败时一律 invalid_input（规格第 5 条写明了 invalid_input，其余条目照此推定）。
//   改动对象本身不存在、别的租户或只看自己时不可见：not_found（规格第 0 条）。
// - LOST 不给原因、非结束阶段给了原因、原因超长、未知阶段、未知任务状态：invalid_input。
// - 标签超限（单个超过 40 字、多于 30 个）抛 invalid_input（与询盘的标签规整规则一致），去重保留首次出现的顺序。
// - updateCompany / updateContact 的 patch 只含要改的键；没出现的键保持原值。tags 传 null 表示清空为 []。
//   规格写明“null 表示清空（name 不能清空）”，传 null 的几处用 `as never` 绕开实现方的入参类型，按规格断言行为。
// - nextFollowUpOn 不是合法的 YYYY-MM-DD 日期时抛 invalid_input。
// - addCompanyNote 存进 activity.note 的是去首尾空白后的文字（测试只用不带首尾空白的文字断言相等）。
// - setTaskStatus 把状态设成与当前相同（重放）时可以报错也可以不报错，但 completed_at 不得变化。
// - 询盘只造 status='NEW'、is_test=false 的，避免“测试询盘、垃圾询盘算不算”这一未定问题。

import { randomBytes, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  addCompanyNote,
  createCompany,
  createContact,
  createDeal,
  createTask,
  getCompany,
  listCompanies,
  listMyTasks,
  setTaskStatus,
  updateCompany,
  updateContact,
  updateDealStage,
} from '../src/server/crm.ts'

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

const DAY = 86_400_000
const daysAgo = (n: number) => new Date(Date.now() - n * DAY)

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

async function addLoneUser(): Promise<string> {
  const userId = randomUUID()
  const tag = randomBytes(5).toString('hex')
  await asPlat((q) => q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '路人')`, [userId, `lone-${tag}@example.com`]))
  return userId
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

async function seedActivity(
  org: Org,
  o: { companyId?: string | null; contactId?: string | null; dealId?: string | null; at: Date; note?: string; actorId?: string },
): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(
      `INSERT INTO activity (id, tenant_id, kind, company_id, contact_id, deal_id, note, actor_type, actor_id, occurred_at)
       VALUES ($1, $2, 'NOTE', $3, $4, $5, $6, 'USER', $7, $8)`,
      [id, org.tenantId, o.companyId ?? null, o.contactId ?? null, o.dealId ?? null, o.note ?? 'note', o.actorId ?? org.ownerId, o.at],
    ),
  )
  return id
}

const companyRow = (id: string) => one(`SELECT * FROM company WHERE id = $1`, [id])
const contactRow = (id: string) => one(`SELECT * FROM contact WHERE id = $1`, [id])
const dealRow = (id: string) => one(`SELECT * FROM deal WHERE id = $1`, [id])
const taskRow = (id: string) => one(`SELECT * FROM task WHERE id = $1`, [id])
const countOf = async (sql: string, params: unknown[]) => Number((await one(sql, params))!.n)
const companiesIn = (tenantId: string) => countOf(`SELECT count(*) AS n FROM company WHERE tenant_id = $1`, [tenantId])
const contactsIn = (tenantId: string) => countOf(`SELECT count(*) AS n FROM contact WHERE tenant_id = $1`, [tenantId])
const dealsIn = (tenantId: string) => countOf(`SELECT count(*) AS n FROM deal WHERE tenant_id = $1`, [tenantId])
const tasksIn = (tenantId: string) => countOf(`SELECT count(*) AS n FROM task WHERE tenant_id = $1`, [tenantId])
const activitiesIn = (tenantId: string) => countOf(`SELECT count(*) AS n FROM activity WHERE tenant_id = $1`, [tenantId])
const dealActivities = (dealId: string) => rows(`SELECT * FROM activity WHERE deal_id = $1 ORDER BY created_at, id`, [dealId])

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
const sorted = (a: readonly string[]) => [...a].sort()
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const byCurrency = (a: readonly { currency: string; amountMinor: unknown }[]) =>
  [...a].sort((x, y) => x.currency.localeCompare(y.currency)).map((x) => ({ currency: x.currency, amountMinor: x.amountMinor }))
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const taskList = (r: any): { id: string }[] => (Array.isArray(r) ? r : r.items)

// ---------------------------------------------------------------- 0. 成员与权限

describe('A0 成员身份', () => {
  it('没有成员身份：十二个函数一律 forbidden，库不变', async () => {
    const a = await seedOrg()
    const co = await seedCompany(a)
    const ct = await seedContact(a, { companyId: co })
    const deal = await seedDeal(a, { companyId: co })
    const task = await seedTask(a, { contactId: ct })
    const lone: Session = { tenantId: a.tenantId, userId: await addLoneUser() }
    await expectAppError(listCompanies(t.db, lone, {}), 'forbidden')
    await expectAppError(getCompany(t.db, lone, co), 'forbidden')
    await expectAppError(createCompany(t.db, lone, { name: 'X' }), 'forbidden')
    await expectAppError(updateCompany(t.db, lone, co, { name: 'X' }), 'forbidden')
    await expectAppError(createContact(t.db, lone, { name: 'X' }), 'forbidden')
    await expectAppError(updateContact(t.db, lone, ct, { name: 'X' }), 'forbidden')
    await expectAppError(createDeal(t.db, lone, { title: 'X' }), 'forbidden')
    await expectAppError(updateDealStage(t.db, lone, deal, 'WON'), 'forbidden')
    await expectAppError(createTask(t.db, lone, { title: 'X' }), 'forbidden')
    await expectAppError(setTaskStatus(t.db, lone, task, 'DONE'), 'forbidden')
    await expectAppError(addCompanyNote(t.db, lone, co, 'hi'), 'forbidden')
    await expectAppError(listMyTasks(t.db, lone, {}), 'forbidden')
    expect(await companiesIn(a.tenantId)).toBe(1)
    expect(await contactsIn(a.tenantId)).toBe(1)
    expect((await dealRow(deal))!.stage).toBe('NEW')
    expect((await taskRow(task))!.status).toBe('OPEN')
    expect(await activitiesIn(a.tenantId)).toBe(0)
  })

  it('成员已停用：forbidden（即使角色本来有读写权限）', async () => {
    const a = await seedOrg()
    const co = await seedCompany(a, { name: 'Orig' })
    const s = await addMember(a, 'ADMIN', { suspended: true })
    await expectAppError(listCompanies(t.db, s, {}), 'forbidden')
    await expectAppError(getCompany(t.db, s, co), 'forbidden')
    await expectAppError(updateCompany(t.db, s, co, { name: 'X' }), 'forbidden')
    await expectAppError(addCompanyNote(t.db, s, co, 'hi'), 'forbidden')
    await expectAppError(listMyTasks(t.db, s, {}), 'forbidden')
    expect((await companyRow(co))!.name).toBe('Orig')
    expect(await activitiesIn(a.tenantId)).toBe(0)
  })

  it('别的租户的成员拿本租户号当会话：forbidden', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    const co = await seedCompany(a)
    const spoof: Session = { tenantId: a.tenantId, userId: b.ownerId }
    await expectAppError(listCompanies(t.db, spoof, {}), 'forbidden')
    await expectAppError(getCompany(t.db, spoof, co), 'forbidden')
    await expectAppError(updateCompany(t.db, spoof, co, { name: 'X' }), 'forbidden')
  })
})

describe('A0 权限：读要 inquiry.view，写要 inquiry.reply', () => {
  it('EDITOR 没有 inquiry.view：列表、详情都 forbidden，写也 forbidden', async () => {
    const a = await seedOrg()
    const co = await seedCompany(a)
    const s = await addMember(a, 'EDITOR')
    await expectAppError(listCompanies(t.db, s, {}), 'forbidden')
    await expectAppError(getCompany(t.db, s, co), 'forbidden')
    await expectAppError(createCompany(t.db, s, { name: 'X' }), 'forbidden')
    await expectAppError(addCompanyNote(t.db, s, co, 'hi'), 'forbidden')
    expect(await companiesIn(a.tenantId)).toBe(1)
  })

  for (const role of ['FINANCE', 'VIEWER'] as const) {
    it(`${role} 只读：能看列表与详情，所有写操作 forbidden 且库不变`, async () => {
      const a = await seedOrg()
      const co = await seedCompany(a, { name: 'Orig', emailDomain: `orig-${randomBytes(3).toString('hex')}.com` })
      const ct = await seedContact(a, { companyId: co, name: 'Old' })
      const deal = await seedDeal(a, { companyId: co })
      const task = await seedTask(a, { contactId: ct })
      const s = await addMember(a, role)

      const list = await listCompanies(t.db, s, {})
      expect(ids(list)).toEqual([co])
      expect(await getCompany(t.db, s, co)).not.toBeNull()

      await expectAppError(createCompany(t.db, s, { name: 'New' }), 'forbidden')
      await expectAppError(updateCompany(t.db, s, co, { name: 'Changed' }), 'forbidden')
      await expectAppError(createContact(t.db, s, { name: 'New', companyId: co }), 'forbidden')
      await expectAppError(updateContact(t.db, s, ct, { name: 'Changed' }), 'forbidden')
      await expectAppError(createDeal(t.db, s, { title: 'New', companyId: co }), 'forbidden')
      await expectAppError(updateDealStage(t.db, s, deal, 'IN_PROGRESS'), 'forbidden')
      await expectAppError(createTask(t.db, s, { title: 'New', contactId: ct }), 'forbidden')
      await expectAppError(setTaskStatus(t.db, s, task, 'DONE'), 'forbidden')
      await expectAppError(addCompanyNote(t.db, s, co, 'hi'), 'forbidden')

      expect(await companiesIn(a.tenantId)).toBe(1)
      expect((await companyRow(co))!.name).toBe('Orig')
      expect(await contactsIn(a.tenantId)).toBe(1)
      expect((await contactRow(ct))!.name).toBe('Old')
      expect(await dealsIn(a.tenantId)).toBe(1)
      expect((await dealRow(deal))!.stage).toBe('NEW')
      expect(await tasksIn(a.tenantId)).toBe(1)
      expect((await taskRow(task))!.status).toBe('OPEN')
      expect(await activitiesIn(a.tenantId)).toBe(0)
    })
  }

  it('VIEWER（redact_contact）：联系人的 email、phone 为 null，contactRedacted 为 true；姓名仍在', async () => {
    const a = await seedOrg()
    const co = await seedCompany(a)
    await seedContact(a, { companyId: co, name: 'Jane', email: 'jane@viewer.example', phone: '+84911111111' })
    const s = await addMember(a, 'VIEWER')
    const d = await getCompany(t.db, s, co)
    expect(d).not.toBeNull()
    expect(d!.contactRedacted).toBe(true)
    expect(d!.contacts).toHaveLength(1)
    expect(d!.contacts[0]!.name).toBe('Jane')
    expect(d!.contacts[0]!.email).toBeNull()
    expect(d!.contacts[0]!.phone).toBeNull()
    expect(JSON.stringify(d)).not.toContain('jane@viewer.example')
    expect(JSON.stringify(d)).not.toContain('+84911111111')
  })

  it('FINANCE 与所有者看得到联系方式：contactRedacted 为 false', async () => {
    const a = await seedOrg()
    const co = await seedCompany(a)
    await seedContact(a, { companyId: co, name: 'Jane', email: 'jane@fin.example', phone: '+84922222222' })
    const fin = await addMember(a, 'FINANCE')
    for (const s of [fin, a.owner]) {
      const d = await getCompany(t.db, s, co)
      expect(d!.contactRedacted).toBe(false)
      expect(d!.contacts[0]!.email).toBe('jane@fin.example')
      expect(d!.contacts[0]!.phone).toBe('+84922222222')
    }
  })

  it('SALES、ADMIN 有写权限：能建公司', async () => {
    const a = await seedOrg()
    for (const role of ['SALES', 'ADMIN'] as const) {
      const s = await addMember(a, role)
      const id = await createCompany(t.db, s, { name: `By ${role}` })
      expect(id).toMatch(UUID_RE)
      expect((await companyRow(id as string))!.created_by).toBe(s.userId)
    }
  })
})

describe('A0 SALES 只看自己（tenant.sales_sees_own_inquiries_only）', () => {
  async function fixture(salesOwnOnly: boolean) {
    const a = await seedOrg({ salesOwnOnly })
    const sales = await addMember(a, 'SALES')
    const other = await addMember(a, 'SALES')
    // C1：其联系人的询盘分配给了自己
    const c1 = await seedCompany(a, { name: 'Via Inquiry' })
    const c1ct = await seedContact(a, { companyId: c1 })
    await seedInquiry(a, { contactId: c1ct, assignee: sales.userId })
    // C2：有自己负责的商机
    const c2 = await seedCompany(a, { name: 'Via Deal' })
    await seedDeal(a, { companyId: c2, ownerMembershipId: sales.membershipId })
    // C3：自己创建
    const c3 = await seedCompany(a, { name: 'Via Creator', createdBy: sales.userId })
    // C4：无关（询盘分给别人、商机别人负责、别人创建）
    const c4 = await seedCompany(a, { name: 'Unrelated', createdBy: other.userId })
    const c4ct = await seedContact(a, { companyId: c4, name: 'Hidden' })
    await seedInquiry(a, { contactId: c4ct, assignee: other.userId })
    const c4deal = await seedDeal(a, { companyId: c4, ownerMembershipId: other.membershipId })
    const c4task = await seedTask(a, { contactId: c4ct, assigneeMembershipId: other.membershipId })
    const c4myTask = await seedTask(a, { contactId: c4ct, assigneeMembershipId: sales.membershipId })
    // 没有公司的联系人：一个询盘分给自己，一个分给别人
    const loneMine = await seedContact(a, { name: 'Lone Mine' })
    await seedInquiry(a, { contactId: loneMine, assignee: sales.userId })
    const loneOther = await seedContact(a, { name: 'Lone Other' })
    await seedInquiry(a, { contactId: loneOther, assignee: other.userId })
    return { a, sales, other, c1, c2, c3, c4, c4ct, c4deal, c4task, c4myTask, loneMine, loneOther }
  }

  it('开关打开：列表只含三条路径可见的公司，total 与 counts.all 同样受约束', async () => {
    const f = await fixture(true)
    const r = await listCompanies(t.db, f.sales, {})
    expect(sorted(ids(r))).toEqual(sorted([f.c1, f.c2, f.c3]))
    expect(r.total).toBe(3)
    expect(r.counts.all).toBe(3)
    // 所有者不受约束
    const ro = await listCompanies(t.db, f.a.owner, {})
    expect(sorted(ids(ro))).toEqual(sorted([f.c1, f.c2, f.c3, f.c4]))
    expect(ro.counts.all).toBe(4)
  })

  it('开关打开：无关公司详情为 null，三条路径的公司详情可见', async () => {
    const f = await fixture(true)
    expect(await getCompany(t.db, f.sales, f.c4)).toBeNull()
    for (const id of [f.c1, f.c2, f.c3]) expect((await getCompany(t.db, f.sales, id))!.id).toBe(id)
    expect((await getCompany(t.db, f.a.owner, f.c4))!.id).toBe(f.c4)
  })

  it('开关打开：改动无关公司及其联系人、商机得 not_found，库不变', async () => {
    const f = await fixture(true)
    await expectAppError(updateCompany(t.db, f.sales, f.c4, { name: 'Hacked' }), 'not_found')
    await expectAppError(addCompanyNote(t.db, f.sales, f.c4, 'hi'), 'not_found')
    await expectAppError(updateContact(t.db, f.sales, f.c4ct, { name: 'Hacked' }), 'not_found')
    await expectAppError(updateDealStage(t.db, f.sales, f.c4deal, 'IN_PROGRESS'), 'not_found')
    expect((await companyRow(f.c4))!.name).toBe('Unrelated')
    expect((await contactRow(f.c4ct))!.name).toBe('Hidden')
    expect((await dealRow(f.c4deal))!.stage).toBe('NEW')
    expect(await activitiesIn(f.a.tenantId)).toBe(0)
    // 可见的公司能改
    await updateCompany(t.db, f.sales, f.c1, { name: 'Renamed' })
    expect((await companyRow(f.c1))!.name).toBe('Renamed')
  })

  it('开关打开：不能把联系人、商机、任务挂到无关公司或其联系人、商机上（invalid_input）', async () => {
    const f = await fixture(true)
    const before = { ct: await contactsIn(f.a.tenantId), deal: await dealsIn(f.a.tenantId), task: await tasksIn(f.a.tenantId) }
    await expectAppError(createContact(t.db, f.sales, { name: 'X', companyId: f.c4 }), 'invalid_input')
    await expectAppError(createDeal(t.db, f.sales, { title: 'X', companyId: f.c4 }), 'invalid_input')
    await expectAppError(createDeal(t.db, f.sales, { title: 'X', contactId: f.c4ct }), 'invalid_input')
    await expectAppError(createTask(t.db, f.sales, { title: 'X', contactId: f.c4ct }), 'invalid_input')
    await expectAppError(createTask(t.db, f.sales, { title: 'X', dealId: f.c4deal }), 'invalid_input')
    expect(await contactsIn(f.a.tenantId)).toBe(before.ct)
    expect(await dealsIn(f.a.tenantId)).toBe(before.deal)
    expect(await tasksIn(f.a.tenantId)).toBe(before.task)
  })

  it('开关打开：没有公司的联系人按联系人判断', async () => {
    const f = await fixture(true)
    await expectAppError(updateContact(t.db, f.sales, f.loneOther, { name: 'Hacked' }), 'not_found')
    expect((await contactRow(f.loneOther))!.name).toBe('Lone Other')
    await updateContact(t.db, f.sales, f.loneMine, { name: 'Lone Renamed' })
    expect((await contactRow(f.loneMine))!.name).toBe('Lone Renamed')
    await expectAppError(createTask(t.db, f.sales, { title: 'X', contactId: f.loneOther }), 'invalid_input')
    const tid = await createTask(t.db, f.sales, { title: 'Call', contactId: f.loneMine })
    expect((await taskRow(tid as string))!.contact_id).toBe(f.loneMine)
  })

  it('开关打开：任务挂在不可见的联系人上且不是分给自己的 → not_found；分给自己的可以改', async () => {
    const f = await fixture(true)
    await expectAppError(setTaskStatus(t.db, f.sales, f.c4task, 'DONE'), 'not_found')
    expect((await taskRow(f.c4task))!.status).toBe('OPEN')
    await setTaskStatus(t.db, f.sales, f.c4myTask, 'DONE')
    expect((await taskRow(f.c4myTask))!.status).toBe('DONE')
  })

  it('开关关闭：SALES 全看、全能改', async () => {
    const f = await fixture(false)
    const r = await listCompanies(t.db, f.sales, {})
    expect(sorted(ids(r))).toEqual(sorted([f.c1, f.c2, f.c3, f.c4]))
    expect((await getCompany(t.db, f.sales, f.c4))!.id).toBe(f.c4)
    await updateCompany(t.db, f.sales, f.c4, { name: 'Edited' })
    expect((await companyRow(f.c4))!.name).toBe('Edited')
    await updateContact(t.db, f.sales, f.loneOther, { name: 'Edited Lone' })
    expect((await contactRow(f.loneOther))!.name).toBe('Edited Lone')
    await setTaskStatus(t.db, f.sales, f.c4task, 'DONE')
    expect((await taskRow(f.c4task))!.status).toBe('DONE')
  })
})

// ---------------------------------------------------------------- 1. listCompanies

describe('A1 listCompanies：分段、counts、最近互动、排序', () => {
  async function fixture() {
    const a = await seedOrg()
    // 活跃：创建于 200 天前，联系人询盘 5 天前，公司级备注 10 天前
    const cAct = await seedCompany(a, { name: 'Active', createdAt: daysAgo(200) })
    const cActCt = await seedContact(a, { companyId: cAct, createdAt: daysAgo(200) })
    const actInq = daysAgo(5)
    await seedInquiry(a, { contactId: cActCt, receivedAt: actInq })
    await seedActivity(a, { companyId: cAct, at: daysAgo(10) })
    // 新线索：3 天前创建，没有商机、没有互动 → 最近互动 = 创建时间（也算活跃）
    const newAt = daysAgo(3)
    const cNew = await seedCompany(a, { name: 'Fresh', createdAt: newAt })
    // 新建但有商机：不算新线索；2 天前创建
    const cNewDeal = await seedCompany(a, { name: 'Fresh With Deal', createdAt: daysAgo(2) })
    await seedDeal(a, { companyId: cNewDeal, createdAt: daysAgo(2) })
    // 已成交：200 天前创建；询盘 80 天前；商机上的活动 60 天前 → 最近互动 60 天前（不活跃也不沉睡）
    const cWon = await seedCompany(a, { name: 'Won', createdAt: daysAgo(200) })
    const cWonCt = await seedContact(a, { companyId: cWon, createdAt: daysAgo(200) })
    await seedInquiry(a, { contactId: cWonCt, receivedAt: daysAgo(80) })
    const wonDeal = await seedDeal(a, { companyId: cWon, stage: 'WON', amountMinor: 1000, currency: 'USD', createdAt: daysAgo(150) })
    const wonAt = daysAgo(60)
    await seedActivity(a, { dealId: wonDeal, at: wonAt })
    // 沉睡：400 天前创建；询盘 120 天前；联系人上的活动 100 天前
    const cDorm = await seedCompany(a, { name: 'Dormant', createdAt: daysAgo(400) })
    const cDormCt = await seedContact(a, { companyId: cDorm, createdAt: daysAgo(400) })
    await seedInquiry(a, { contactId: cDormCt, receivedAt: daysAgo(120) })
    const dormAt = daysAgo(100)
    await seedActivity(a, { contactId: cDormCt, at: dormAt })
    // 沉睡：300 天前创建，毫无互动
    const dorm2At = daysAgo(300)
    const cDorm2 = await seedCompany(a, { name: 'Dormant Quiet', createdAt: dorm2At })
    return { a, cAct, actInq, cNew, newAt, cNewDeal, cWon, wonAt, cDorm, dormAt, cDorm2, dorm2At }
  }

  it('默认 segment=all，按 lastInteractionAt 倒序；page、pageSize 默认 1、20', async () => {
    const f = await fixture()
    const r = await listCompanies(t.db, f.a.owner, {})
    expect(ids(r)).toEqual([f.cNewDeal, f.cNew, f.cAct, f.cWon, f.cDorm, f.cDorm2])
    expect(r.total).toBe(6)
    expect(r.page).toBe(1)
    expect(r.pageSize).toBe(20)
  })

  it('lastInteractionAt：询盘、公司 / 联系人 / 商机上的 activity 取最晚，都没有时用 created_at', async () => {
    const f = await fixture()
    const r = await listCompanies(t.db, f.a.owner, {})
    const at = (id: string) => {
      const it = r.items.find((i) => i.id === id)!
      expect(it.lastInteractionAt).toBeInstanceOf(Date)
      return (it.lastInteractionAt as Date).getTime()
    }
    expect(at(f.cAct)).toBe(f.actInq.getTime())
    expect(at(f.cWon)).toBe(f.wonAt.getTime())
    expect(at(f.cDorm)).toBe(f.dormAt.getTime())
    expect(at(f.cDorm2)).toBe(f.dorm2At.getTime())
    expect(at(f.cNew)).toBe(f.newAt.getTime())
  })

  it('分段：active / new / won / dormant 的成员与 counts', async () => {
    const f = await fixture()
    const seg = async (segment: string) => sorted(ids(await listCompanies(t.db, f.a.owner, { segment })))
    expect(await seg('all')).toEqual(sorted([f.cAct, f.cNew, f.cNewDeal, f.cWon, f.cDorm, f.cDorm2]))
    expect(await seg('active')).toEqual(sorted([f.cAct, f.cNew, f.cNewDeal]))
    expect(await seg('new')).toEqual([f.cNew])
    expect(await seg('won')).toEqual([f.cWon])
    expect(await seg('dormant')).toEqual(sorted([f.cDorm, f.cDorm2]))
    const r = await listCompanies(t.db, f.a.owner, {})
    expect(r.counts).toMatchObject({ all: 6, active: 3, new: 1, won: 1, dormant: 2 })
    const w = await listCompanies(t.db, f.a.owner, { segment: 'won' })
    expect(w.total).toBe(1)
  })

  it('最近互动相同时按 id 排序（单调）；翻页不重不漏', async () => {
    const a = await seedOrg()
    const at = daysAgo(1)
    const made: string[] = []
    for (let i = 0; i < 25; i++) made.push(await seedCompany(a, { name: `Same ${i}`, createdAt: at }))
    const p1 = await listCompanies(t.db, a.owner, {})
    expect(p1.total).toBe(25)
    expect(p1.items).toHaveLength(20)
    const p2 = await listCompanies(t.db, a.owner, { page: 2 })
    expect(p2.page).toBe(2)
    expect(p2.items).toHaveLength(5)
    const all = [...ids(p1), ...ids(p2)]
    // 方向规格没写死：整体按 id 单调（升序或降序之一），两页拼起来不重不漏
    const asc = sorted(made)
    const expected = all[0] === asc[0] ? asc : [...asc].reverse()
    expect(all).toEqual(expected)
    const p3 = await listCompanies(t.db, a.owner, { page: 3, pageSize: 10 })
    expect(p3.pageSize).toBe(10)
    expect(ids(p3)).toEqual(expected.slice(20, 25))
    const big = await listCompanies(t.db, a.owner, { pageSize: 100 })
    expect(ids(big)).toEqual(expected)
  })
})

describe('A1 listCompanies：筛选与非法入参', () => {
  it('q：公司名、联系人姓名、联系人邮箱不区分大小写包含；% 按字面', async () => {
    const a = await seedOrg()
    const byName = await seedCompany(a, { name: 'Lumière Lighting GmbH' })
    const byContact = await seedCompany(a, { name: 'Alpha' })
    await seedContact(a, { companyId: byContact, name: 'Hans Zimmer', email: 'hz@alpha.example' })
    const byEmail = await seedCompany(a, { name: 'Beta' })
    await seedContact(a, { companyId: byEmail, name: 'Bob', email: 'procurement@bigshop.example' })
    const pct = await seedCompany(a, { name: '100% Cotton' })
    await seedCompany(a, { name: 'Unrelated' })
    const q = async (s: string) => sorted(ids(await listCompanies(t.db, a.owner, { q: s })))
    expect(await q('lighting')).toEqual([byName])
    expect(await q('LUMIÈRE')).toEqual([byName])
    expect(await q('zimmer')).toEqual([byContact])
    expect(await q('BIGSHOP')).toEqual([byEmail])
    expect(await q('%')).toEqual([pct])
    expect(await q('nothing-matches-this')).toEqual([])
  })

  it('country 与 tag（单个标签精确匹配）', async () => {
    const a = await seedOrg()
    const us = await seedCompany(a, { country: 'US', tags: ['led', 'vip'] })
    const de = await seedCompany(a, { country: 'DE', tags: ['led-strip'] })
    await seedCompany(a, { country: null })
    expect(ids(await listCompanies(t.db, a.owner, { country: 'US' }))).toEqual([us])
    expect(ids(await listCompanies(t.db, a.owner, { country: 'DE' }))).toEqual([de])
    expect(ids(await listCompanies(t.db, a.owner, { tag: 'led' }))).toEqual([us])
    expect(ids(await listCompanies(t.db, a.owner, { tag: 'led-strip' }))).toEqual([de])
    expect(ids(await listCompanies(t.db, a.owner, { tag: 'le' }))).toEqual([])
  })

  it('非法取值抛 invalid_input', async () => {
    const a = await seedOrg()
    const bad: Record<string, unknown>[] = [
      { segment: 'hot' },
      { country: 'us' },
      { country: 'USA' },
      { page: 0 },
      { page: 1.5 },
      { pageSize: 0 },
      { pageSize: 101 },
      { q: 'x'.repeat(101) },
    ]
    for (const f of bad) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await expectAppError(listCompanies(t.db, a.owner, f as any), 'invalid_input')
    }
    // 100 字的 q 合法
    await listCompanies(t.db, a.owner, { q: 'x'.repeat(100) })
  })
})

describe('A1 listCompanies：items 字段', () => {
  it('name、country、tags、primaryContact（最早建的联系人）、inquiryCount、wonAmounts 按币种汇总', async () => {
    const a = await seedOrg()
    const co = await seedCompany(a, { name: 'Acme', country: 'US', tags: ['vip', 'led'] })
    const late = await seedContact(a, { companyId: co, name: 'Late', createdAt: daysAgo(1) })
    const early = await seedContact(a, { companyId: co, name: 'Early', createdAt: daysAgo(9) })
    await seedInquiry(a, { contactId: late })
    await seedInquiry(a, { contactId: late })
    await seedInquiry(a, { contactId: early })
    // 别的公司的询盘不算
    const other = await seedCompany(a, { name: 'Other' })
    const otherCt = await seedContact(a, { companyId: other })
    await seedInquiry(a, { contactId: otherCt })
    await seedDeal(a, { companyId: co, stage: 'WON', amountMinor: 100, currency: 'USD' })
    await seedDeal(a, { companyId: co, stage: 'WON', amountMinor: 250, currency: 'USD' })
    await seedDeal(a, { companyId: co, stage: 'WON', amountMinor: 999, currency: 'EUR' })
    await seedDeal(a, { companyId: co, stage: 'WON' }) // 没有金额的成交不进汇总
    await seedDeal(a, { companyId: co, stage: 'NEGOTIATING', amountMinor: 5000, currency: 'USD' })
    await seedDeal(a, { companyId: co, stage: 'LOST', amountMinor: 7000, currency: 'USD', closeReason: 'price' })
    await seedDeal(a, { companyId: other, stage: 'WON', amountMinor: 1, currency: 'USD' })

    const r = await listCompanies(t.db, a.owner, {})
    const item = r.items.find((i) => i.id === co)!
    expect(item.name).toBe('Acme')
    expect(item.country).toBe('US')
    expect(item.tags).toEqual(['vip', 'led'])
    expect(item.primaryContact).toEqual({ id: early, name: 'Early' })
    expect(item.inquiryCount).toBe(3)
    expect(byCurrency(item.wonAmounts)).toEqual([
      { currency: 'EUR', amountMinor: 999 },
      { currency: 'USD', amountMinor: 350 },
    ])
    const o = r.items.find((i) => i.id === other)!
    expect(o.inquiryCount).toBe(1)
    expect(byCurrency(o.wonAmounts)).toEqual([{ currency: 'USD', amountMinor: 1 }])
  })

  it('没有联系人：primaryContact 为 null；没有成交：wonAmounts 为空数组；inquiryCount 为 0', async () => {
    const a = await seedOrg()
    const co = await seedCompany(a, { name: 'Empty' })
    await seedDeal(a, { companyId: co, stage: 'QUOTED', amountMinor: 10, currency: 'USD' })
    const item = (await listCompanies(t.db, a.owner, {})).items[0]!
    expect(item.id).toBe(co)
    expect(item.primaryContact).toBeNull()
    expect(item.wonAmounts).toEqual([])
    expect(item.inquiryCount).toBe(0)
  })
})

// ---------------------------------------------------------------- 2. getCompany

describe('A2 getCompany', () => {
  it('id 不是 uuid 抛 invalid_input；不存在返回 null', async () => {
    const a = await seedOrg()
    await expectAppError(getCompany(t.db, a.owner, 'not-a-uuid'), 'invalid_input')
    expect(await getCompany(t.db, a.owner, randomUUID())).toBeNull()
  })

  it('基本字段', async () => {
    const a = await seedOrg()
    const createdAt = daysAgo(7)
    const domain = `acme-${randomBytes(3).toString('hex')}.com`
    const co = await seedCompany(a, {
      name: 'Acme',
      emailDomain: domain,
      website: 'https://acme.example',
      country: 'US',
      tags: ['vip'],
      source: 'INQUIRY',
      createdAt,
    })
    const d = (await getCompany(t.db, a.owner, co))!
    expect(d.id).toBe(co)
    expect(d.name).toBe('Acme')
    expect(d.emailDomain).toBe(domain)
    expect(d.website).toBe('https://acme.example')
    expect(d.country).toBe('US')
    expect(d.tags).toEqual(['vip'])
    expect(d.source).toBe('INQUIRY')
    expect(d.createdAt).toBeInstanceOf(Date)
    expect((d.createdAt as Date).getTime()).toBe(createdAt.getTime())
    expect(d.contactRedacted).toBe(false)
    expect(d.contacts).toEqual([])
    expect(d.deals).toEqual([])
    expect(d.tasks).toEqual([])
    expect(d.timeline).toEqual([])
    expect(d.stats).toMatchObject({ inquiryCount: 0, wonAmounts: [], openDeals: 0, openTasks: 0 })
  })

  it('contacts：字段齐全，按创建时间正序，只含本公司', async () => {
    const a = await seedOrg()
    const co = await seedCompany(a)
    const c2 = await seedContact(a, {
      companyId: co,
      name: 'Second',
      email: 'b@x.example',
      phone: '+4915112345678',
      country: 'DE',
      language: 'de',
      tags: ['t'],
      createdAt: daysAgo(1),
    })
    const c1 = await seedContact(a, { companyId: co, name: 'First', email: 'a@x.example', phone: null, createdAt: daysAgo(5) })
    await seedContact(a, { companyId: await seedCompany(a), name: 'Elsewhere' })
    await seedContact(a, { name: 'No Company' })
    const d = (await getCompany(t.db, a.owner, co))!
    expect(d.contacts.map((c) => c.id)).toEqual([c1, c2])
    expect(d.contacts[1]).toEqual({ id: c2, name: 'Second', email: 'b@x.example', phone: '+4915112345678', country: 'DE', language: 'de', tags: ['t'] })
    expect(d.contacts[0]!.phone).toBeNull()
  })

  it('deals：字段齐全，按 updated_at 倒序', async () => {
    const a = await seedOrg()
    const sales = await addMember(a, 'SALES')
    const co = await seedCompany(a)
    const old = await seedDeal(a, { companyId: co, title: 'Old', updatedAt: daysAgo(10) })
    const recent = await seedDeal(a, {
      companyId: co,
      title: 'Recent',
      stage: 'LOST',
      amountMinor: 123456,
      currency: 'EUR',
      nextFollowUpOn: '2027-01-15',
      closeReason: 'too expensive',
      ownerMembershipId: sales.membershipId,
      updatedAt: daysAgo(1),
    })
    const mid = await seedDeal(a, { companyId: co, title: 'Mid', ownerMembershipId: null, updatedAt: daysAgo(5) })
    const d = (await getCompany(t.db, a.owner, co))!
    expect(d.deals.map((x) => x.id)).toEqual([recent, mid, old])
    expect(d.deals[0]).toEqual({
      id: recent,
      title: 'Recent',
      stage: 'LOST',
      amountMinor: 123456,
      currency: 'EUR',
      nextFollowUpOn: '2027-01-15',
      closeReason: 'too expensive',
      ownerUserId: sales.userId,
    })
    expect(d.deals[1]!.ownerUserId).toBeNull()
    expect(d.deals[2]).toMatchObject({ stage: 'NEW', amountMinor: null, currency: null, nextFollowUpOn: null, closeReason: null, ownerUserId: a.ownerId })
  })

  it('tasks：挂在本公司联系人或商机上的；OPEN 在前，再按 due_at 正序（空的最后）', async () => {
    const a = await seedOrg()
    const sales = await addMember(a, 'SALES')
    const co = await seedCompany(a)
    const ct = await seedContact(a, { companyId: co })
    const deal = await seedDeal(a, { companyId: co })
    const dueNull = await seedTask(a, { title: 'open-null', contactId: ct, dueAt: null })
    const due2 = await seedTask(a, { title: 'open-2', dealId: deal, dueAt: daysAgo(-2) })
    const due1 = await seedTask(a, { title: 'open-1', contactId: ct, dueAt: daysAgo(-1), assigneeMembershipId: sales.membershipId })
    const done = await seedTask(a, { title: 'done', contactId: ct, status: 'DONE', dueAt: daysAgo(3) })
    const cancelled = await seedTask(a, { title: 'cancelled', dealId: deal, status: 'CANCELLED', dueAt: null })
    // 别处的任务不算
    const otherCt = await seedContact(a, { companyId: await seedCompany(a) })
    await seedTask(a, { contactId: otherCt })
    await seedTask(a, { title: 'no-link' })
    const d = (await getCompany(t.db, a.owner, co))!
    expect(d.tasks.map((x) => x.id)).toEqual([due1, due2, dueNull, done, cancelled])
    const t1 = d.tasks[0]!
    expect(t1).toMatchObject({ id: due1, title: 'open-1', status: 'OPEN', assigneeUserId: sales.userId, contactId: ct, dealId: null })
    expect(t1.dueAt).toBeInstanceOf(Date)
    expect(d.tasks[1]).toMatchObject({ dealId: deal, contactId: null, assigneeUserId: a.ownerId })
    expect(d.tasks[2]!.dueAt).toBeNull()
    expect(d.stats.openTasks).toBe(3)
  })

  it('timeline：联系人的询盘 + 公司 / 联系人 / 商机上的 activity，按时间倒序，最多 50 条', async () => {
    const a = await seedOrg()
    const sales = await addMember(a, 'SALES')
    const co = await seedCompany(a)
    const ct = await seedContact(a, { companyId: co })
    const deal = await seedDeal(a, { companyId: co })
    const inqAt = daysAgo(2)
    await seedInquiry(a, { contactId: ct, receivedAt: inqAt, subject: 'Need 500 ceiling lights' })
    const aCo = await seedActivity(a, { companyId: co, at: daysAgo(1), actorId: sales.userId })
    await seedActivity(a, { contactId: ct, at: daysAgo(3) })
    await seedActivity(a, { dealId: deal, at: daysAgo(4) })
    // 别的公司的活动不进来
    await seedActivity(a, { companyId: await seedCompany(a), at: daysAgo(0.5) })
    void aCo
    const d = (await getCompany(t.db, a.owner, co))!
    expect(d.timeline).toHaveLength(4)
    const times = d.timeline.map((x) => (x.at as Date).getTime())
    expect(times).toEqual([...times].sort((x, y) => y - x))
    expect(d.timeline[0]).toMatchObject({ kind: 'NOTE', actorId: sales.userId })
    expect(d.timeline[1]).toMatchObject({ kind: 'INQUIRY', title: 'Need 500 ceiling lights' })
    expect((d.timeline[1]!.at as Date).getTime()).toBe(inqAt.getTime())
    expect(d.timeline[2]).toMatchObject({ kind: 'NOTE', actorId: a.ownerId })
  })

  it('timeline 超过 50 条时只给最新的 50 条', async () => {
    const a = await seedOrg()
    const co = await seedCompany(a)
    await asPlat(async (q) => {
      for (let i = 0; i < 55; i++) {
        await q(`INSERT INTO activity (tenant_id, kind, company_id, note, actor_type, actor_id, occurred_at) VALUES ($1, 'NOTE', $2, $3, 'USER', $4, $5)`, [
          a.tenantId,
          co,
          `n${i}`,
          a.ownerId,
          new Date(Date.now() - (i + 1) * 60_000),
        ])
      }
    })
    const d = (await getCompany(t.db, a.owner, co))!
    expect(d.timeline).toHaveLength(50)
    const oldestShown = (d.timeline[49]!.at as Date).getTime()
    expect(oldestShown).toBeGreaterThan(Date.now() - 51 * 60_000 - 5_000)
  })

  it('stats：inquiryCount、wonAmounts、openDeals（未结束的商机）、openTasks', async () => {
    const a = await seedOrg()
    const co = await seedCompany(a)
    const ct = await seedContact(a, { companyId: co })
    await seedInquiry(a, { contactId: ct })
    await seedInquiry(a, { contactId: ct })
    await seedDeal(a, { companyId: co, stage: 'WON', amountMinor: 300, currency: 'USD' })
    await seedDeal(a, { companyId: co, stage: 'WON', amountMinor: 200, currency: 'USD' })
    await seedDeal(a, { companyId: co, stage: 'LOST', closeReason: 'x' })
    await seedDeal(a, { companyId: co, stage: 'NEW' })
    await seedDeal(a, { companyId: co, stage: 'QUOTED' })
    await seedDeal(a, { companyId: co, stage: 'NEGOTIATING' })
    await seedTask(a, { contactId: ct })
    await seedTask(a, { contactId: ct, status: 'DONE' })
    const d = (await getCompany(t.db, a.owner, co))!
    expect(d.stats.inquiryCount).toBe(2)
    expect(byCurrency(d.stats.wonAmounts)).toEqual([{ currency: 'USD', amountMinor: 500 }])
    expect(d.stats.openDeals).toBe(3)
    expect(d.stats.openTasks).toBe(1)
  })
})

// ---------------------------------------------------------------- 3. createCompany

describe('A3 createCompany', () => {
  it('规整：名称去空白、域名转小写、标签去空白去空串去重；source=MANUAL、created_by=本人；返回新 id', async () => {
    const a = await seedOrg()
    const sales = await addMember(a, 'SALES')
    const id = await createCompany(t.db, sales, {
      name: '  Acme Lighting  ',
      emailDomain: 'Acme-Lighting.COM',
      website: 'https://acme-lighting.com',
      country: 'US',
      tags: [' vip ', 'vip', '', '   ', 'led'],
    })
    expect(id).toMatch(UUID_RE)
    const row = (await companyRow(id as string))!
    expect(row.tenant_id).toBe(a.tenantId)
    expect(row.name).toBe('Acme Lighting')
    expect(row.email_domain).toBe('acme-lighting.com')
    expect(row.website).toBe('https://acme-lighting.com')
    expect(row.country).toBe('US')
    expect(row.tags).toEqual(['vip', 'led'])
    expect(row.source).toBe('MANUAL')
    expect(row.created_by).toBe(sales.userId)
  })

  it('只给名称也行', async () => {
    const a = await seedOrg()
    const id = await createCompany(t.db, a.owner, { name: 'Only Name' })
    const row = (await companyRow(id as string))!
    expect(row).toMatchObject({ name: 'Only Name', email_domain: null, website: null, country: null, tags: [] })
  })

  it('名称为空、全空白、超过 300 字：invalid_input；300 字可以', async () => {
    const a = await seedOrg()
    await expectAppError(createCompany(t.db, a.owner, { name: '' }), 'invalid_input')
    await expectAppError(createCompany(t.db, a.owner, { name: '    ' }), 'invalid_input')
    await expectAppError(createCompany(t.db, a.owner, { name: 'x'.repeat(301) }), 'invalid_input')
    expect(await companiesIn(a.tenantId)).toBe(0)
    await createCompany(t.db, a.owner, { name: 'x'.repeat(300) })
    expect(await companiesIn(a.tenantId)).toBe(1)
  })

  it('域名格式不对：invalid_input', async () => {
    const a = await seedOrg()
    for (const d of ['not a domain', 'nodot', 'bad_char.com', '-lead.com', 'a@b.com']) {
      await expectAppError(createCompany(t.db, a.owner, { name: 'X', emailDomain: d }), 'invalid_input')
    }
    expect(await companiesIn(a.tenantId)).toBe(0)
  })

  it('与本租户已有公司域名重复（大小写不同也算）：conflict；别的租户同域名不冲突', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    const domain = `dup-${randomBytes(3).toString('hex')}.com`
    await createCompany(t.db, a.owner, { name: 'First', emailDomain: domain })
    await expectAppError(createCompany(t.db, a.owner, { name: 'Second', emailDomain: domain.toUpperCase() }), 'conflict')
    expect(await companiesIn(a.tenantId)).toBe(1)
    const idB = await createCompany(t.db, b.owner, { name: 'B', emailDomain: domain })
    expect((await companyRow(idB as string))!.email_domain).toBe(domain)
  })

  it('标签超限：单个超过 40 字、多于 30 个，invalid_input', async () => {
    const a = await seedOrg()
    await expectAppError(createCompany(t.db, a.owner, { name: 'X', tags: ['x'.repeat(41)] }), 'invalid_input')
    await expectAppError(createCompany(t.db, a.owner, { name: 'X', tags: Array.from({ length: 31 }, (_, i) => `t${i}`) }), 'invalid_input')
    expect(await companiesIn(a.tenantId)).toBe(0)
    const id = await createCompany(t.db, a.owner, { name: 'X', tags: Array.from({ length: 30 }, (_, i) => `t${i}`) })
    expect(((await companyRow(id as string))!.tags as string[]).length).toBe(30)
  })
})

// ---------------------------------------------------------------- 4. updateCompany

describe('A4 updateCompany', () => {
  it('改名称、域名、网站、国家、标签，规则同 createCompany；没给的键不变', async () => {
    const a = await seedOrg()
    const co = await seedCompany(a, { name: 'Old', country: 'US', tags: ['a'], website: 'https://old.example' })
    await updateCompany(t.db, a.owner, co, { name: '  New Name ', emailDomain: 'NEW-Domain.io', tags: ['x', ' x ', 'y'] })
    const row = (await companyRow(co))!
    expect(row.name).toBe('New Name')
    expect(row.email_domain).toBe('new-domain.io')
    expect(row.tags).toEqual(['x', 'y'])
    expect(row.country).toBe('US')
    expect(row.website).toBe('https://old.example')
  })

  it('null 表示清空；name 不能清空（invalid_input）', async () => {
    const a = await seedOrg()
    const co = await seedCompany(a, {
      name: 'Keep',
      emailDomain: `k-${randomBytes(3).toString('hex')}.com`,
      website: 'https://k.example',
      country: 'US',
      tags: ['a'],
    })
    await updateCompany(t.db, a.owner, co, { emailDomain: null, website: null, country: null, tags: null } as never)
    const row = (await companyRow(co))!
    expect(row).toMatchObject({ name: 'Keep', email_domain: null, website: null, country: null, tags: [] })
    await expectAppError(updateCompany(t.db, a.owner, co, { name: null } as never), 'invalid_input')
    await expectAppError(updateCompany(t.db, a.owner, co, { name: '   ' }), 'invalid_input')
    expect((await companyRow(co))!.name).toBe('Keep')
  })

  it('改成本租户别的公司已有的域名：conflict，原值不变；非法域名 invalid_input', async () => {
    const a = await seedOrg()
    const taken = `taken-${randomBytes(3).toString('hex')}.com`
    await seedCompany(a, { emailDomain: taken })
    const co = await seedCompany(a, { emailDomain: 'mine-original.com' })
    await expectAppError(updateCompany(t.db, a.owner, co, { emailDomain: taken.toUpperCase() }), 'conflict')
    await expectAppError(updateCompany(t.db, a.owner, co, { emailDomain: 'not a domain' }), 'invalid_input')
    expect((await companyRow(co))!.email_domain).toBe('mine-original.com')
  })

  it('id 不是 uuid：invalid_input；不存在：not_found', async () => {
    const a = await seedOrg()
    await expectAppError(updateCompany(t.db, a.owner, 'nope', { name: 'X' }), 'invalid_input')
    await expectAppError(updateCompany(t.db, a.owner, randomUUID(), { name: 'X' }), 'not_found')
  })
})

// ---------------------------------------------------------------- 5. createContact

describe('A5 createContact', () => {
  it('建联系人：邮箱转小写，挂到本租户公司；返回新 id', async () => {
    const a = await seedOrg()
    const co = await seedCompany(a)
    const id = await createContact(t.db, a.owner, {
      companyId: co,
      name: 'Jane',
      email: 'Jane.Doe@Buyer.EXAMPLE',
      phone: '+84912345678',
      country: 'VN',
      language: 'vi',
    })
    expect(id).toMatch(UUID_RE)
    const row = (await contactRow(id as string))!
    expect(row).toMatchObject({
      tenant_id: a.tenantId,
      company_id: co,
      name: 'Jane',
      email: 'jane.doe@buyer.example',
      phone: '+84912345678',
      country: 'VN',
      language: 'vi',
    })
  })

  it('name、email、phone 至少一个；只给其中一个都可以', async () => {
    const a = await seedOrg()
    await expectAppError(createContact(t.db, a.owner, {}), 'invalid_input')
    await expectAppError(createContact(t.db, a.owner, { country: 'US', language: 'en' }), 'invalid_input')
    expect(await contactsIn(a.tenantId)).toBe(0)
    await createContact(t.db, a.owner, { name: 'Only Name' })
    await createContact(t.db, a.owner, { email: `only-${randomBytes(3).toString('hex')}@x.example` })
    await createContact(t.db, a.owner, { phone: '+12025550123' })
    expect(await contactsIn(a.tenantId)).toBe(3)
  })

  it('电话须为 E.164（+ 加 6～15 位数字）', async () => {
    const a = await seedOrg()
    for (const p of ['0912345678', '+12345', '+1234567890123456', '+84-912-345', '84912345678', '+84abc45678']) {
      await expectAppError(createContact(t.db, a.owner, { name: 'X', phone: p }), 'invalid_input')
    }
    expect(await contactsIn(a.tenantId)).toBe(0)
    await createContact(t.db, a.owner, { name: 'Min', phone: '+123456' })
    await createContact(t.db, a.owner, { name: 'Max', phone: '+123456789012345' })
    expect(await contactsIn(a.tenantId)).toBe(2)
  })

  it('同租户同邮箱（大小写不同也算）：conflict；别的租户同邮箱可以', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    const email = `dup-${randomBytes(3).toString('hex')}@buyer.example`
    await seedContact(a, { email })
    await expectAppError(createContact(t.db, a.owner, { name: 'Again', email: email.toUpperCase() }), 'conflict')
    expect(await contactsIn(a.tenantId)).toBe(1)
    const idB = await createContact(t.db, b.owner, { email })
    expect((await contactRow(idB as string))!.tenant_id).toBe(b.tenantId)
  })

  it('companyId 不存在或属于别的租户：invalid_input', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    const coB = await seedCompany(b)
    await expectAppError(createContact(t.db, a.owner, { name: 'X', companyId: randomUUID() }), 'invalid_input')
    await expectAppError(createContact(t.db, a.owner, { name: 'X', companyId: coB }), 'invalid_input')
    await expectAppError(createContact(t.db, a.owner, { name: 'X', companyId: 'not-a-uuid' }), 'invalid_input')
    expect(await contactsIn(a.tenantId)).toBe(0)
    expect(await contactsIn(b.tenantId)).toBe(0)
  })
})

// ---------------------------------------------------------------- 6. updateContact

describe('A6 updateContact', () => {
  it('改字段与 companyId，规则同 createContact', async () => {
    const a = await seedOrg()
    const co1 = await seedCompany(a)
    const co2 = await seedCompany(a)
    const ct = await seedContact(a, { companyId: co1, name: 'Old', email: 'old@x.example', phone: null })
    await updateContact(t.db, a.owner, ct, { name: 'New', email: 'NEW@X.Example', phone: '+4915112345678', companyId: co2, country: 'DE', language: 'de' })
    expect(await contactRow(ct)).toMatchObject({ name: 'New', email: 'new@x.example', phone: '+4915112345678', company_id: co2, country: 'DE', language: 'de' })
    await updateContact(t.db, a.owner, ct, { companyId: null })
    expect((await contactRow(ct))!.company_id).toBeNull()
  })

  it('不能把三项身份字段都清空；清掉其中一项可以', async () => {
    const a = await seedOrg()
    const ct = await seedContact(a, { name: 'Keep', email: 'keep@x.example', phone: null })
    await updateContact(t.db, a.owner, ct, { email: null })
    expect(await contactRow(ct)).toMatchObject({ name: 'Keep', email: null })
    await expectAppError(updateContact(t.db, a.owner, ct, { name: null }), 'invalid_input')
    await expectAppError(updateContact(t.db, a.owner, ct, { name: null, email: null, phone: null }), 'invalid_input')
    expect((await contactRow(ct))!.name).toBe('Keep')
  })

  it('邮箱与本租户别的联系人重复：conflict；电话不合 E.164：invalid_input', async () => {
    const a = await seedOrg()
    const taken = `taken-${randomBytes(3).toString('hex')}@x.example`
    await seedContact(a, { email: taken })
    const ct = await seedContact(a, { email: 'mine@x.example', phone: '+84912345678' })
    await expectAppError(updateContact(t.db, a.owner, ct, { email: taken.toUpperCase() }), 'conflict')
    await expectAppError(updateContact(t.db, a.owner, ct, { phone: '0912' }), 'invalid_input')
    expect(await contactRow(ct)).toMatchObject({ email: 'mine@x.example', phone: '+84912345678' })
  })

  it('companyId 改成别的租户的公司：invalid_input，不变', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    const coA = await seedCompany(a)
    const coB = await seedCompany(b)
    const ct = await seedContact(a, { companyId: coA })
    await expectAppError(updateContact(t.db, a.owner, ct, { companyId: coB }), 'invalid_input')
    await expectAppError(updateContact(t.db, a.owner, ct, { companyId: randomUUID() }), 'invalid_input')
    expect((await contactRow(ct))!.company_id).toBe(coA)
  })

  it('id 不是 uuid：invalid_input；不存在：not_found', async () => {
    const a = await seedOrg()
    await expectAppError(updateContact(t.db, a.owner, 'x', { name: 'X' }), 'invalid_input')
    await expectAppError(updateContact(t.db, a.owner, randomUUID(), { name: 'X' }), 'not_found')
  })
})

// ---------------------------------------------------------------- 7. createDeal

describe('A7 createDeal', () => {
  it('默认负责人是本人（存 membership.id），阶段 NEW；金额与币种一起存；返回新 id', async () => {
    const a = await seedOrg()
    const sales = await addMember(a, 'SALES')
    const co = await seedCompany(a)
    const ct = await seedContact(a, { companyId: co })
    const id = await createDeal(t.db, sales, {
      title: '500 ceiling lights',
      companyId: co,
      contactId: ct,
      amountMinor: 1_250_000,
      currency: 'USD',
      nextFollowUpOn: '2027-01-31',
    })
    expect(id).toMatch(UUID_RE)
    const row = (await dealRow(id as string))!
    expect(row.tenant_id).toBe(a.tenantId)
    expect(row.title).toBe('500 ceiling lights')
    expect(row.stage).toBe('NEW')
    expect(Number(row.amount_minor)).toBe(1_250_000)
    expect(row.currency).toBe('USD')
    expect(row.company_id).toBe(co)
    expect(row.contact_id).toBe(ct)
    expect(row.owner_membership_id).toBe(sales.membershipId)
    expect(row.closed_at).toBeNull()
    const ymd = await one(`SELECT next_follow_up_on::text AS d FROM deal WHERE id = $1`, [id])
    expect(ymd!.d).toBe('2027-01-31')
  })

  it('ownerUserId 指定本租户在职成员：存成其 membership.id', async () => {
    const a = await seedOrg()
    const sales = await addMember(a, 'SALES')
    const id = await createDeal(t.db, a.owner, { title: 'Assigned', ownerUserId: sales.userId })
    expect((await dealRow(id as string))!.owner_membership_id).toBe(sales.membershipId)
  })

  it('ownerUserId 是停用成员、别的租户的人、不存在的人：invalid_input', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    const gone = await addMember(a, 'SALES', { suspended: true })
    await expectAppError(createDeal(t.db, a.owner, { title: 'X', ownerUserId: gone.userId }), 'invalid_input')
    await expectAppError(createDeal(t.db, a.owner, { title: 'X', ownerUserId: b.ownerId }), 'invalid_input')
    await expectAppError(createDeal(t.db, a.owner, { title: 'X', ownerUserId: randomUUID() }), 'invalid_input')
    expect(await dealsIn(a.tenantId)).toBe(0)
  })

  it('金额与币种规则：非负整数；要么都给要么都不给；币种三位大写字母', async () => {
    const a = await seedOrg()
    const bad: Record<string, unknown>[] = [
      { amountMinor: 100 },
      { currency: 'USD' },
      { amountMinor: -1, currency: 'USD' },
      { amountMinor: 1.5, currency: 'USD' },
      { amountMinor: Number.NaN, currency: 'USD' },
      { amountMinor: '100', currency: 'USD' },
      { amountMinor: 100, currency: 'usd' },
      { amountMinor: 100, currency: 'US' },
      { amountMinor: 100, currency: 'USDT' },
    ]
    for (const extra of bad) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await expectAppError(createDeal(t.db, a.owner, { title: 'X', ...extra } as any), 'invalid_input')
    }
    expect(await dealsIn(a.tenantId)).toBe(0)
    const zero = await createDeal(t.db, a.owner, { title: 'Zero', amountMinor: 0, currency: 'JPY' })
    expect(await dealRow(zero as string)).toMatchObject({ currency: 'JPY' })
    expect(Number((await dealRow(zero as string))!.amount_minor)).toBe(0)
    const none = await createDeal(t.db, a.owner, { title: 'No amount' })
    expect(await dealRow(none as string)).toMatchObject({ amount_minor: null, currency: null })
  })

  it('标题 1～200 字；跟进日期非法：invalid_input', async () => {
    const a = await seedOrg()
    await expectAppError(createDeal(t.db, a.owner, { title: '' }), 'invalid_input')
    await expectAppError(createDeal(t.db, a.owner, { title: '   ' }), 'invalid_input')
    await expectAppError(createDeal(t.db, a.owner, { title: 'x'.repeat(201) }), 'invalid_input')
    await expectAppError(createDeal(t.db, a.owner, { title: 'X', nextFollowUpOn: '2027-13-01' }), 'invalid_input')
    await expectAppError(createDeal(t.db, a.owner, { title: 'X', nextFollowUpOn: 'tomorrow' }), 'invalid_input')
    expect(await dealsIn(a.tenantId)).toBe(0)
    await createDeal(t.db, a.owner, { title: 'x'.repeat(200) })
    expect(await dealsIn(a.tenantId)).toBe(1)
  })

  it('companyId、contactId 不存在或属于别的租户：invalid_input', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    const coB = await seedCompany(b)
    const ctB = await seedContact(b)
    await expectAppError(createDeal(t.db, a.owner, { title: 'X', companyId: coB }), 'invalid_input')
    await expectAppError(createDeal(t.db, a.owner, { title: 'X', contactId: ctB }), 'invalid_input')
    await expectAppError(createDeal(t.db, a.owner, { title: 'X', companyId: randomUUID() }), 'invalid_input')
    expect(await dealsIn(a.tenantId)).toBe(0)
    expect(await dealsIn(b.tenantId)).toBe(0)
  })
})

// ---------------------------------------------------------------- 8. updateDealStage

describe('A8 updateDealStage', () => {
  it('与当前相同：invalid_transition，不写 activity', async () => {
    const a = await seedOrg()
    const deal = await seedDeal(a, { stage: 'QUOTED' })
    await expectAppError(updateDealStage(t.db, a.owner, deal, 'QUOTED'), 'invalid_transition')
    expect((await dealRow(deal))!.stage).toBe('QUOTED')
    expect(await dealActivities(deal)).toHaveLength(0)
  })

  it('未知阶段：invalid_input', async () => {
    const a = await seedOrg()
    const deal = await seedDeal(a)
    for (const s of ['SPAM', 'won', 'CLOSED', '']) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await expectAppError(updateDealStage(t.db, a.owner, deal, s as any), 'invalid_input')
    }
    expect((await dealRow(deal))!.stage).toBe('NEW')
    expect(await dealActivities(deal)).toHaveLength(0)
  })

  it('改阶段并写一条 activity（NOTE、deal_id、note 非空、USER、本人）', async () => {
    const a = await seedOrg()
    const sales = await addMember(a, 'SALES')
    const deal = await seedDeal(a)
    await updateDealStage(t.db, sales, deal, 'IN_PROGRESS')
    expect((await dealRow(deal))!.stage).toBe('IN_PROGRESS')
    const acts = await dealActivities(deal)
    expect(acts).toHaveLength(1)
    expect(acts[0]).toMatchObject({ tenant_id: a.tenantId, kind: 'NOTE', deal_id: deal, actor_type: 'USER', actor_id: sales.userId })
    expect(String(acts[0]!.note).trim().length).toBeGreaterThan(0)
  })

  it('LOST 必须给原因；给了原因则存下并盖结束时间', async () => {
    const a = await seedOrg()
    const deal = await seedDeal(a, { stage: 'NEGOTIATING' })
    await expectAppError(updateDealStage(t.db, a.owner, deal, 'LOST'), 'invalid_input')
    await expectAppError(updateDealStage(t.db, a.owner, deal, 'LOST', ''), 'invalid_input')
    await expectAppError(updateDealStage(t.db, a.owner, deal, 'LOST', '   '), 'invalid_input')
    await expectAppError(updateDealStage(t.db, a.owner, deal, 'LOST', 'x'.repeat(1001)), 'invalid_input')
    expect((await dealRow(deal))!.stage).toBe('NEGOTIATING')
    expect(await dealActivities(deal)).toHaveLength(0)
    await updateDealStage(t.db, a.owner, deal, 'LOST', 'Price too high')
    const row = (await dealRow(deal))!
    expect(row.stage).toBe('LOST')
    expect(row.close_reason).toBe('Price too high')
    expect(row.closed_at).not.toBeNull()
    expect(await dealActivities(deal)).toHaveLength(1)
  })

  it('WON 原因可给可不给；1000 字原因可以', async () => {
    const a = await seedOrg()
    const d1 = await seedDeal(a)
    await updateDealStage(t.db, a.owner, d1, 'WON')
    expect(await dealRow(d1)).toMatchObject({ stage: 'WON', close_reason: null })
    const d2 = await seedDeal(a, { stage: 'QUOTED' })
    await updateDealStage(t.db, a.owner, d2, 'WON', 'y'.repeat(1000))
    expect(await dealRow(d2)).toMatchObject({ stage: 'WON', close_reason: 'y'.repeat(1000) })
  })

  it('非结束阶段不能给原因：invalid_input', async () => {
    const a = await seedOrg()
    const deal = await seedDeal(a)
    for (const s of ['IN_PROGRESS', 'QUOTED', 'NEGOTIATING'] as const) {
      await expectAppError(updateDealStage(t.db, a.owner, deal, s, 'because'), 'invalid_input')
    }
    expect(await dealRow(deal)).toMatchObject({ stage: 'NEW', close_reason: null })
    expect(await dealActivities(deal)).toHaveLength(0)
  })

  it('从 LOST 重新打开：原因与结束时间被清掉；每次成功的改动各写一条 activity', async () => {
    const a = await seedOrg()
    const deal = await seedDeal(a, { stage: 'LOST', closeReason: 'gone' })
    await updateDealStage(t.db, a.owner, deal, 'IN_PROGRESS')
    expect(await dealRow(deal)).toMatchObject({ stage: 'IN_PROGRESS', close_reason: null, closed_at: null })
    await updateDealStage(t.db, a.owner, deal, 'WON')
    await expectAppError(updateDealStage(t.db, a.owner, deal, 'WON'), 'invalid_transition')
    expect(await dealActivities(deal)).toHaveLength(2)
  })

  it('id 不是 uuid：invalid_input；不存在：not_found', async () => {
    const a = await seedOrg()
    await expectAppError(updateDealStage(t.db, a.owner, 'x', 'WON'), 'invalid_input')
    await expectAppError(updateDealStage(t.db, a.owner, randomUUID(), 'WON'), 'not_found')
  })
})

// ---------------------------------------------------------------- 9. createTask

describe('A9 createTask', () => {
  it('kind=TODO、状态 OPEN、执行人默认本人；挂联系人与商机；返回新 id', async () => {
    const a = await seedOrg()
    const sales = await addMember(a, 'SALES')
    const co = await seedCompany(a)
    const ct = await seedContact(a, { companyId: co })
    const deal = await seedDeal(a, { companyId: co })
    const due = new Date(Date.now() + 3 * DAY)
    const id = await createTask(t.db, sales, { title: 'Send samples', description: 'DHL', dueAt: due, contactId: ct, dealId: deal })
    expect(id).toMatch(UUID_RE)
    const row = (await taskRow(id as string))!
    expect(row).toMatchObject({
      tenant_id: a.tenantId,
      kind: 'TODO',
      status: 'OPEN',
      title: 'Send samples',
      description: 'DHL',
      assignee_membership_id: sales.membershipId,
      contact_id: ct,
      deal_id: deal,
    })
    expect((row.due_at as Date).getTime()).toBe(due.getTime())
  })

  it('assigneeUserId 指定同事：存成其 membership.id；停用、别的租户、不存在：invalid_input', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    const sales = await addMember(a, 'SALES')
    const gone = await addMember(a, 'SALES', { suspended: true })
    const id = await createTask(t.db, a.owner, { title: 'For colleague', assigneeUserId: sales.userId })
    expect((await taskRow(id as string))!.assignee_membership_id).toBe(sales.membershipId)
    await expectAppError(createTask(t.db, a.owner, { title: 'X', assigneeUserId: gone.userId }), 'invalid_input')
    await expectAppError(createTask(t.db, a.owner, { title: 'X', assigneeUserId: b.ownerId }), 'invalid_input')
    await expectAppError(createTask(t.db, a.owner, { title: 'X', assigneeUserId: randomUUID() }), 'invalid_input')
    expect(await tasksIn(a.tenantId)).toBe(1)
  })

  it('标题 1～300 字；contactId、dealId 属于别的租户：invalid_input', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    const ctB = await seedContact(b)
    const dealB = await seedDeal(b)
    await expectAppError(createTask(t.db, a.owner, { title: '' }), 'invalid_input')
    await expectAppError(createTask(t.db, a.owner, { title: '  ' }), 'invalid_input')
    await expectAppError(createTask(t.db, a.owner, { title: 'x'.repeat(301) }), 'invalid_input')
    await expectAppError(createTask(t.db, a.owner, { title: 'X', contactId: ctB }), 'invalid_input')
    await expectAppError(createTask(t.db, a.owner, { title: 'X', dealId: dealB }), 'invalid_input')
    expect(await tasksIn(a.tenantId)).toBe(0)
    expect(await tasksIn(b.tenantId)).toBe(0)
    await createTask(t.db, a.owner, { title: 'x'.repeat(300) })
    expect(await tasksIn(a.tenantId)).toBe(1)
  })
})

// ---------------------------------------------------------------- 10. setTaskStatus

describe('A10 setTaskStatus', () => {
  it('OPEN → DONE（盖完成时间）→ OPEN（清掉）→ CANCELLED', async () => {
    const a = await seedOrg()
    const ct = await seedContact(a)
    const task = await seedTask(a, { contactId: ct })
    await setTaskStatus(t.db, a.owner, task, 'DONE')
    let row = (await taskRow(task))!
    expect(row.status).toBe('DONE')
    expect(row.completed_at).not.toBeNull()
    await setTaskStatus(t.db, a.owner, task, 'OPEN')
    row = (await taskRow(task))!
    expect(row).toMatchObject({ status: 'OPEN', completed_at: null })
    await setTaskStatus(t.db, a.owner, task, 'CANCELLED')
    expect((await taskRow(task))!.status).toBe('CANCELLED')
  })

  it('重放：重复设 DONE 只生效一次（completed_at 不变）', async () => {
    const a = await seedOrg()
    const ct = await seedContact(a)
    const task = await seedTask(a, { contactId: ct })
    await setTaskStatus(t.db, a.owner, task, 'DONE')
    const first = (await taskRow(task))!.completed_at as Date
    for (let i = 0; i < 3; i++) {
      const err = await caught(setTaskStatus(t.db, a.owner, task, 'DONE'))
      if (err) expect(err).toBeInstanceOf(AppError)
    }
    const row = (await taskRow(task))!
    expect(row.status).toBe('DONE')
    expect((row.completed_at as Date).getTime()).toBe(first.getTime())
  })

  it('未知状态：invalid_input；id 不是 uuid：invalid_input；不存在：not_found', async () => {
    const a = await seedOrg()
    const task = await seedTask(a, { contactId: await seedContact(a) })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expectAppError(setTaskStatus(t.db, a.owner, task, 'FINISHED' as any), 'invalid_input')
    await expectAppError(setTaskStatus(t.db, a.owner, 'x', 'DONE'), 'invalid_input')
    await expectAppError(setTaskStatus(t.db, a.owner, randomUUID(), 'DONE'), 'not_found')
    expect((await taskRow(task))!.status).toBe('OPEN')
  })

  it('任务既不挂联系人也不挂商机、又不是分给本人的：not_found；分给本人的可以改', async () => {
    const a = await seedOrg()
    const sales = await addMember(a, 'SALES')
    const loose = await seedTask(a, { assigneeMembershipId: sales.membershipId })
    await expectAppError(setTaskStatus(t.db, a.owner, loose, 'DONE'), 'not_found')
    expect((await taskRow(loose))!.status).toBe('OPEN')
    await setTaskStatus(t.db, sales, loose, 'DONE')
    expect((await taskRow(loose))!.status).toBe('DONE')
  })

  it('任务挂在商机上（可见）：可以改', async () => {
    const a = await seedOrg()
    const sales = await addMember(a, 'SALES')
    const deal = await seedDeal(a)
    const task = await seedTask(a, { dealId: deal, assigneeMembershipId: sales.membershipId })
    await setTaskStatus(t.db, a.owner, task, 'CANCELLED')
    expect((await taskRow(task))!.status).toBe('CANCELLED')
  })
})

// ---------------------------------------------------------------- 11. addCompanyNote

describe('A11 addCompanyNote', () => {
  it('插入 activity（NOTE、company_id、USER、本人），返回其 id', async () => {
    const a = await seedOrg()
    const sales = await addMember(a, 'SALES')
    const co = await seedCompany(a)
    const id = await addCompanyNote(t.db, sales, co, 'Met at Canton Fair')
    expect(id).toMatch(UUID_RE)
    const row = (await one(`SELECT * FROM activity WHERE id = $1`, [id]))!
    expect(row).toMatchObject({ tenant_id: a.tenantId, kind: 'NOTE', company_id: co, actor_type: 'USER', actor_id: sales.userId, note: 'Met at Canton Fair' })
    // 出现在详情时间线里
    const d = (await getCompany(t.db, a.owner, co))!
    expect(d.timeline[0]).toMatchObject({ kind: 'NOTE', actorId: sales.userId })
  })

  it('1～5000 字：空、全空白、超长 invalid_input；5000 字可以', async () => {
    const a = await seedOrg()
    const co = await seedCompany(a)
    await expectAppError(addCompanyNote(t.db, a.owner, co, ''), 'invalid_input')
    await expectAppError(addCompanyNote(t.db, a.owner, co, '   '), 'invalid_input')
    await expectAppError(addCompanyNote(t.db, a.owner, co, 'x'.repeat(5001)), 'invalid_input')
    expect(await activitiesIn(a.tenantId)).toBe(0)
    await addCompanyNote(t.db, a.owner, co, 'x'.repeat(5000))
    expect(await activitiesIn(a.tenantId)).toBe(1)
  })

  it('companyId 不是 uuid：invalid_input；不存在：not_found', async () => {
    const a = await seedOrg()
    await expectAppError(addCompanyNote(t.db, a.owner, 'x', 'hi'), 'invalid_input')
    await expectAppError(addCompanyNote(t.db, a.owner, randomUUID(), 'hi'), 'not_found')
    expect(await activitiesIn(a.tenantId)).toBe(0)
  })
})

// ---------------------------------------------------------------- 12. listMyTasks

describe('A12 listMyTasks', () => {
  it('只含分配给本人的；默认 OPEN；按 due_at 正序', async () => {
    const a = await seedOrg()
    const me = await addMember(a, 'SALES')
    const other = await addMember(a, 'SALES')
    const t3 = await seedTask(a, { assigneeMembershipId: me.membershipId, dueAt: daysAgo(-3) })
    const t1 = await seedTask(a, { assigneeMembershipId: me.membershipId, dueAt: daysAgo(1) })
    const t2 = await seedTask(a, { assigneeMembershipId: me.membershipId, dueAt: daysAgo(-1) })
    const done = await seedTask(a, { assigneeMembershipId: me.membershipId, status: 'DONE', dueAt: daysAgo(2) })
    await seedTask(a, { assigneeMembershipId: other.membershipId, dueAt: daysAgo(5) })
    await seedTask(a, { assigneeMembershipId: null, dueAt: daysAgo(5) })
    const r = taskList(await listMyTasks(t.db, me, {}))
    expect(r.map((x) => x.id)).toEqual([t1, t2, t3])
    const d = taskList(await listMyTasks(t.db, me, { status: 'DONE' }))
    expect(d.map((x) => x.id)).toEqual([done])
    expect(taskList(await listMyTasks(t.db, me, { status: 'CANCELLED' }))).toEqual([])
  })

  it('最多 100 条', async () => {
    const a = await seedOrg()
    const me = await addMember(a, 'SALES')
    await asPlat(async (q) => {
      for (let i = 0; i < 105; i++) {
        await q(`INSERT INTO task (tenant_id, title, assignee_membership_id, due_at) VALUES ($1, $2, $3, $4)`, [
          a.tenantId,
          `t${i}`,
          me.membershipId,
          new Date(Date.now() + i * 60_000),
        ])
      }
    })
    expect(taskList(await listMyTasks(t.db, me, {}))).toHaveLength(100)
  })

  it('未知状态：invalid_input', async () => {
    const a = await seedOrg()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expectAppError(listMyTasks(t.db, a.owner, { status: 'LATE' } as any), 'invalid_input')
  })

  it('同一用户在两个租户都有任务：只列当前会话租户的', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    const inB = await addMember(b, 'SALES', { userId: a.ownerId })
    const ta = await seedTask(a, { assigneeMembershipId: a.owner.membershipId })
    const tb = await seedTask(b, { assigneeMembershipId: inB.membershipId })
    expect(taskList(await listMyTasks(t.db, a.owner, {})).map((x) => x.id)).toEqual([ta])
    expect(taskList(await listMyTasks(t.db, { tenantId: b.tenantId, userId: a.ownerId }, {})).map((x) => x.id)).toEqual([tb])
  })
})

// ---------------------------------------------------------------- 跨租户

describe('跨租户：B 读改 A 的数据得 null / not_found，A 不变', () => {
  async function fixture() {
    const a = await seedOrg()
    const b = await seedOrg()
    const co = await seedCompany(a, { name: 'A Corp', tags: ['a'] })
    const ct = await seedContact(a, { companyId: co, name: 'A Person', email: `ap-${randomBytes(3).toString('hex')}@a.example` })
    const deal = await seedDeal(a, { companyId: co, contactId: ct })
    const task = await seedTask(a, { contactId: ct })
    const coB = await seedCompany(b, { name: 'B Corp' })
    return { a, b, co, ct, deal, task, coB }
  }

  it('读：列表不含、详情为 null', async () => {
    const f = await fixture()
    const r = await listCompanies(t.db, f.b.owner, {})
    expect(ids(r)).toEqual([f.coB])
    expect(r.counts.all).toBe(1)
    expect(await getCompany(t.db, f.b.owner, f.co)).toBeNull()
  })

  it('改：not_found，A 的数据不变', async () => {
    const f = await fixture()
    await expectAppError(updateCompany(t.db, f.b.owner, f.co, { name: 'Hijacked', tags: null } as never), 'not_found')
    await expectAppError(updateContact(t.db, f.b.owner, f.ct, { name: 'Hijacked' }), 'not_found')
    await expectAppError(updateDealStage(t.db, f.b.owner, f.deal, 'LOST', 'stolen'), 'not_found')
    await expectAppError(setTaskStatus(t.db, f.b.owner, f.task, 'CANCELLED'), 'not_found')
    await expectAppError(addCompanyNote(t.db, f.b.owner, f.co, 'spy'), 'not_found')
    expect(await companyRow(f.co)).toMatchObject({ name: 'A Corp', tags: ['a'] })
    expect((await contactRow(f.ct))!.name).toBe('A Person')
    expect(await dealRow(f.deal)).toMatchObject({ stage: 'NEW', close_reason: null })
    expect((await taskRow(f.task))!.status).toBe('OPEN')
    expect(await activitiesIn(f.a.tenantId)).toBe(0)
    expect(await activitiesIn(f.b.tenantId)).toBe(0)
  })

  it('引用：B 不能把联系人、商机、任务挂到 A 的公司 / 联系人 / 商机上，也不能把 A 的人设为负责人', async () => {
    const f = await fixture()
    const ctB = await seedContact(f.b, { companyId: f.coB })
    await expectAppError(createContact(t.db, f.b.owner, { name: 'X', companyId: f.co }), 'invalid_input')
    await expectAppError(updateContact(t.db, f.b.owner, ctB, { companyId: f.co }), 'invalid_input')
    await expectAppError(createDeal(t.db, f.b.owner, { title: 'X', companyId: f.co }), 'invalid_input')
    await expectAppError(createDeal(t.db, f.b.owner, { title: 'X', contactId: f.ct }), 'invalid_input')
    await expectAppError(createDeal(t.db, f.b.owner, { title: 'X', ownerUserId: f.a.ownerId }), 'invalid_input')
    await expectAppError(createTask(t.db, f.b.owner, { title: 'X', dealId: f.deal }), 'invalid_input')
    await expectAppError(createTask(t.db, f.b.owner, { title: 'X', contactId: f.ct }), 'invalid_input')
    await expectAppError(createTask(t.db, f.b.owner, { title: 'X', assigneeUserId: f.a.ownerId }), 'invalid_input')
    expect((await contactRow(ctB))!.company_id).toBe(f.coB)
    expect(await contactsIn(f.b.tenantId)).toBe(1)
    expect(await dealsIn(f.b.tenantId)).toBe(0)
    expect(await tasksIn(f.b.tenantId)).toBe(0)
    expect(await contactsIn(f.a.tenantId)).toBe(1)
    expect(await dealsIn(f.a.tenantId)).toBe(1)
    expect(await tasksIn(f.a.tenantId)).toBe(1)
  })

  it('A 的所有者不能把 A 的联系人挂到 B 的公司上', async () => {
    const f = await fixture()
    await expectAppError(updateContact(t.db, f.a.owner, f.ct, { companyId: f.coB }), 'invalid_input')
    expect((await contactRow(f.ct))!.company_id).toBe(f.co)
  })
})
