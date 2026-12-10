// ADM-INQ 验收（规格 docs/engineering/adm-inq-spec.md 第 A 节 0～9）：询盘收件箱服务端仓库。
// 由非实现方编写并锁定，实现者不得修改。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite，已跑全量迁移）。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
// 造数据与断言库状态用库所有者连接切到 app_platform（业务表强制行级安全，库所有者看不到行）；被测函数只拿 t.db。
//
// 假设（规格没写死的地方）：
// - session 形如 { tenantId, userId }（与 pages.ts 的 PageSession 一致）。
// - 规格里的“每个函数先读成员”对全部 9 个函数都成立：没有成员身份或已停用时一律 forbidden（包括 listAssignableMembers、
//   countUnrepliedInquiries）。listAssignableMembers、countUnrepliedInquiries 本身要什么权限规格没写，这里只用所有者调用。
// - 非法入参：规格列出的（未知状态、国家格式、uuid 格式、页码小于 1）断言 invalid_input；另外假设未知的 quality 也是 invalid_input。
//   pageSize 超过 100、q 超过 100 字规格没说是报错还是截断，这里两种都接受（报错时必须是 invalid_input，不报错时 pageSize 不超过 100）。
// - 同一 received_at 的询盘按 id 排序的方向规格没写，只断言翻页稳定（两页拼起来不重不漏）。
// - waitingMinutes 是整分钟数，因测试执行有耗时，断言落在 ±1 分钟内；超时边界用离目标差 1 分钟以上的数据，避免抖动。
// - addInquiryNote 存进 payload.text 的是去掉首尾空白后的文字；mentions 原样保存为 uuid 数组。
// - assignInquiry 的返回值规格没写，不断言；“与当前相同”时既不写事件，也不报错。
// - setInquiryTags 的 added / removed 按规整后数组的顺序；这里按集合比较（排序后再比）。
// - allowedNextStatuses 的顺序规格没写，按集合比较。
// - CSV 的换行用 \r\n 或 \n 都接受（解析器两者都认）；表头必须逐字等于规格；tags 用 ; 连接；received_at 能被 Date 解析为同一时刻且形如 ISO 8601。
// - audit_log.metadata.filter 至少包含调用时传入的筛选条件（toMatchObject）。
// - 导出时 reverified 不为 true，先于权限检查报 precondition_failed（规格把它写在前面）；这里用有权限的所有者测，不依赖顺序。
// - 跨租户：B 的所有者改 A 的询盘，得 not_found；读得 null；A 的数据（状态、负责人、标签、时间线条数）不变。

import { randomBytes, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  addInquiryNote,
  assignInquiry,
  changeInquiryStatus,
  countUnrepliedInquiries,
  exportInquiriesCsv,
  getInquiry,
  listAssignableMembers,
  listInquiries,
  setInquiryTags,
} from '../src/server/inquiries.ts'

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

/** 以 app_platform 身份在一个事务里执行 */
async function asPlat<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  let out: T | undefined
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    out = await fn(async (sql, params = []) => (await tx.query<Record<string, unknown>>(sql, params)).rows)
  })
  return out as T
}

interface Org {
  tenantId: string
  ownerId: string
  owner: Session
}

async function seedOrg(opts: { salesOwnOnly?: boolean; ownerName?: string } = {}): Promise<Org> {
  const tenantId = randomUUID()
  const ownerId = randomUUID()
  const tag = randomBytes(5).toString('hex')
  await asPlat(async (q) => {
    await q(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, sales_sees_own_inquiries_only)
       VALUES ($1, $2, 'Test Co', '测试公司', 'VN', 'lighting', '1.0', $3)`,
      [tenantId, `inq-${tag}`, opts.salesOwnOnly === true],
    )
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [ownerId, `owner-${tag}@example.com`, opts.ownerName ?? '老板'])
    await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [tenantId, ownerId])
  })
  return { tenantId, ownerId, owner: { tenantId, userId: ownerId } }
}

/** 新建一个用户并加入租户；suspended 时成员为停用状态 */
async function addMember(org: Org, role: Role, opts: { name?: string; suspended?: boolean } = {}): Promise<Session> {
  const userId = randomUUID()
  const tag = randomBytes(5).toString('hex')
  await asPlat(async (q) => {
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [userId, `${role.toLowerCase()}-${tag}@example.com`, opts.name ?? `成员-${tag}`])
    if (opts.suspended) {
      await q(`INSERT INTO membership (tenant_id, user_id, role, status, suspended_at) VALUES ($1, $2, $3, 'SUSPENDED', now())`, [org.tenantId, userId, role])
    } else {
      await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3)`, [org.tenantId, userId, role])
    }
  })
  return { tenantId: org.tenantId, userId }
}

/** 只建用户、不加入任何租户 */
async function addLoneUser(): Promise<string> {
  const userId = randomUUID()
  const tag = randomBytes(5).toString('hex')
  await asPlat((q) => q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '路人')`, [userId, `lone-${tag}@example.com`]))
  return userId
}

interface InqOpts {
  status?: string
  channel?: string
  name?: string | null
  company?: string | null
  email?: string | null
  phone?: string | null
  country?: string | null
  subject?: string | null
  message?: string
  language?: string | null
  quality?: 'HIGH_INTENT' | 'NORMAL' | 'SUSPICIOUS' | null
  productIds?: string[]
  tags?: string[]
  assignee?: string | null
  isTest?: boolean
  minutesAgo?: number
  receivedAt?: Date
  firstRepliedMinutesAgo?: number | null
  translations?: Record<string, unknown>
  summaryZh?: string | null
  referrerUrl?: string | null
  landingUrl?: string | null
  utm?: Record<string, string>
}

async function seedInquiry(org: Org, o: InqOpts = {}): Promise<string> {
  const id = randomUUID()
  const receivedAt = o.receivedAt ?? new Date(Date.now() - (o.minutesAgo ?? 10) * 60_000)
  const firstReplied = o.firstRepliedMinutesAgo == null ? null : new Date(Date.now() - o.firstRepliedMinutesAgo * 60_000)
  await asPlat((q) =>
    q(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, buyer_phone, buyer_company, buyer_country, language, subject, message,
                            product_ids, status, assignee_id, received_at, first_replied_at, is_test, quality_tier, quality_reasons,
                            tags, translations, summary_zh, referrer_url, landing_url, utm)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::uuid[], $13, $14, $15, $16, $17, $18, $19::jsonb, $20::text[], $21::jsonb, $22, $23, $24, $25::jsonb)`,
      [
        id,
        org.tenantId,
        o.channel ?? 'WEB_FORM',
        o.name === undefined ? 'John Buyer' : o.name,
        o.email === undefined ? 'john@buyer.example' : o.email,
        o.phone === undefined ? '+84 912 345 678' : o.phone,
        o.company === undefined ? 'Buyer Ltd' : o.company,
        o.country === undefined ? 'US' : o.country,
        o.language === undefined ? 'en' : o.language,
        o.subject === undefined ? 'Need LED lamps' : o.subject,
        o.message ?? 'Please quote 1000 pcs.',
        o.productIds ?? [],
        o.status ?? 'NEW',
        o.assignee ?? null,
        receivedAt,
        firstReplied,
        o.isTest ?? false,
        o.quality ?? null,
        o.quality ? JSON.stringify(['reason']) : null,
        o.tags ?? [],
        JSON.stringify(o.translations ?? {}),
        o.summaryZh ?? null,
        o.referrerUrl ?? null,
        o.landingUrl ?? null,
        JSON.stringify(o.utm ?? {}),
      ],
    ),
  )
  return id
}

async function seedProduct(org: Org, nameZh: string): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(`INSERT INTO product (id, tenant_id, name_zh, slug) VALUES ($1, $2, $3, $4)`, [id, org.tenantId, nameZh, `p-${randomBytes(5).toString('hex')}`]),
  )
  return id
}

async function seedEvent(org: Org, inquiryId: string, type: string, createdAt: Date, payload: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID()
  await asPlat((q) =>
    q(
      `INSERT INTO inquiry_event (id, tenant_id, inquiry_id, type, actor_type, actor_id, payload, created_at)
       VALUES ($1, $2, $3, $4, 'USER', $5, $6::jsonb, $7)`,
      [id, org.tenantId, inquiryId, type, org.ownerId, JSON.stringify(payload), createdAt],
    ),
  )
  return id
}

async function setTarget(org: Org, minutes: number): Promise<void> {
  await asPlat((q) => q(`INSERT INTO inquiry_setting (tenant_id, first_response_target_minutes) VALUES ($1, $2)`, [org.tenantId, minutes]))
}

async function inquiryRow(id: string): Promise<Record<string, unknown>> {
  return asPlat(async (q) => (await q(`SELECT * FROM inquiry WHERE id = $1`, [id]))[0]!)
}
async function eventsOf(id: string, type?: string): Promise<Record<string, unknown>[]> {
  return asPlat((q) =>
    type
      ? q(`SELECT * FROM inquiry_event WHERE inquiry_id = $1 AND type = $2 ORDER BY created_at, id`, [id, type])
      : q(`SELECT * FROM inquiry_event WHERE inquiry_id = $1 ORDER BY created_at, id`, [id]),
  )
}
async function auditOf(tenantId: string, action: string): Promise<Record<string, unknown>[]> {
  return asPlat((q) => q(`SELECT * FROM audit_log WHERE tenant_id = $1 AND action = $2 ORDER BY created_at`, [tenantId, action]))
}

async function expectAppError(p: Promise<unknown>, code: string): Promise<void> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err, `应当抛出 AppError(${code})`).toBeInstanceOf(AppError)
  expect((err as AppError).code).toBe(code)
}

const sorted = (a: readonly string[]) => [...a].sort()
const ids = (r: { items: { id: string }[] }) => r.items.map((i) => i.id)

/** RFC 4180 解析：支持带引号字段里的逗号、引号（翻倍）、换行；行尾 \r\n 或 \n */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let i = 0
  let quoted = false
  while (i < text.length) {
    const ch = text[i]!
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i += 2
          continue
        }
        quoted = false
        i++
        continue
      }
      cell += ch
      i++
      continue
    }
    if (ch === '"' && cell === '') {
      quoted = true
      i++
      continue
    }
    if (ch === ',') {
      row.push(cell)
      cell = ''
      i++
      continue
    }
    if (ch === '\r' && text[i + 1] === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
      i += 2
      continue
    }
    if (ch === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
      i++
      continue
    }
    cell += ch
    i++
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }
  return rows
}

const CSV_HEADER = 'id,received_at,status,channel,buyer_name,buyer_company,buyer_email,buyer_phone,buyer_country,subject,quality_tier,tags,assignee_id'

// ---------------------------------------------------------------- 0. 成员与权限

describe('A0 成员与权限', () => {
  it('没有成员身份：九个函数一律 forbidden', async () => {
    const a = await seedOrg()
    const inq = await seedInquiry(a)
    const lone: Session = { tenantId: a.tenantId, userId: await addLoneUser() }
    await expectAppError(listInquiries(t.db, lone, {}), 'forbidden')
    await expectAppError(getInquiry(t.db, lone, inq), 'forbidden')
    await expectAppError(changeInquiryStatus(t.db, lone, inq, 'IN_PROGRESS'), 'forbidden')
    await expectAppError(assignInquiry(t.db, lone, inq, null), 'forbidden')
    await expectAppError(addInquiryNote(t.db, lone, inq, 'hi'), 'forbidden')
    await expectAppError(setInquiryTags(t.db, lone, inq, ['x']), 'forbidden')
    await expectAppError(exportInquiriesCsv(t.db, lone, {}, { reverified: true }), 'forbidden')
    await expectAppError(listAssignableMembers(t.db, lone), 'forbidden')
    await expectAppError(countUnrepliedInquiries(t.db, lone), 'forbidden')
    expect((await inquiryRow(inq)).status).toBe('NEW')
    expect(await eventsOf(inq)).toHaveLength(0)
  })

  it('成员已停用：forbidden（即使角色本来有权限）', async () => {
    const a = await seedOrg()
    const inq = await seedInquiry(a)
    const s = await addMember(a, 'ADMIN', { suspended: true })
    await expectAppError(listInquiries(t.db, s, {}), 'forbidden')
    await expectAppError(getInquiry(t.db, s, inq), 'forbidden')
    await expectAppError(changeInquiryStatus(t.db, s, inq, 'IN_PROGRESS'), 'forbidden')
    await expectAppError(setInquiryTags(t.db, s, inq, ['x']), 'forbidden')
    await expectAppError(exportInquiriesCsv(t.db, s, {}, { reverified: true }), 'forbidden')
    await expectAppError(countUnrepliedInquiries(t.db, s), 'forbidden')
    expect((await inquiryRow(inq)).status).toBe('NEW')
  })

  it('别的租户的成员拿本租户号当会话（会话不匹配）：forbidden', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    await seedInquiry(a)
    await expectAppError(listInquiries(t.db, { tenantId: a.tenantId, userId: b.ownerId }, {}), 'forbidden')
  })

  it('EDITOR 没有 inquiry.view：列表、详情 forbidden', async () => {
    const a = await seedOrg()
    const inq = await seedInquiry(a)
    const e = await addMember(a, 'EDITOR')
    await expectAppError(listInquiries(t.db, e, {}), 'forbidden')
    await expectAppError(getInquiry(t.db, e, inq), 'forbidden')
    await expectAppError(changeInquiryStatus(t.db, e, inq, 'IN_PROGRESS'), 'forbidden')
  })

  it('FINANCE 只读：能看列表与详情（不隐藏联系方式），改动全部 forbidden，allowedNextStatuses 为空', async () => {
    const a = await seedOrg()
    const sales = await addMember(a, 'SALES')
    const inq = await seedInquiry(a, { email: 'fin@buyer.example', phone: '+1 555 0100' })
    const f = await addMember(a, 'FINANCE')
    const list = await listInquiries(t.db, f, {})
    expect(ids(list)).toContain(inq)
    const item = list.items.find((i: { id: string }) => i.id === inq)!
    expect(item.buyerEmail).toBe('fin@buyer.example')
    expect(item.buyerPhone).toBe('+1 555 0100')
    expect(item.contactRedacted).toBe(false)
    const d = await getInquiry(t.db, f, inq)
    expect(d).not.toBeNull()
    expect(d!.allowedNextStatuses).toEqual([])
    await expectAppError(changeInquiryStatus(t.db, f, inq, 'IN_PROGRESS'), 'forbidden')
    await expectAppError(assignInquiry(t.db, f, inq, sales.userId), 'forbidden')
    await expectAppError(addInquiryNote(t.db, f, inq, 'note'), 'forbidden')
    await expectAppError(setInquiryTags(t.db, f, inq, ['x']), 'forbidden')
    await expectAppError(exportInquiriesCsv(t.db, f, {}, { reverified: true }), 'forbidden')
    const row = await inquiryRow(inq)
    expect(row.status).toBe('NEW')
    expect(row.assignee_id).toBeNull()
    expect(row.tags).toEqual([])
    expect(await eventsOf(inq)).toHaveLength(0)
  })

  it('VIEWER：列表与详情的 buyerEmail、buyerPhone 为 null 且 contactRedacted=true；改动 forbidden', async () => {
    const a = await seedOrg()
    const inq = await seedInquiry(a, { email: 'secret@buyer.example', phone: '+1 555 0199' })
    const v = await addMember(a, 'VIEWER')
    const list = await listInquiries(t.db, v, {})
    const item = list.items.find((i: { id: string }) => i.id === inq)!
    expect(item).toBeDefined()
    expect(item.buyerEmail).toBeNull()
    expect(item.buyerPhone).toBeNull()
    expect(item.contactRedacted).toBe(true)
    const d = await getInquiry(t.db, v, inq)
    expect(d!.buyerEmail).toBeNull()
    expect(d!.buyerPhone).toBeNull()
    expect(d!.contactRedacted).toBe(true)
    expect(d!.allowedNextStatuses).toEqual([])
    expect(JSON.stringify(d)).not.toContain('secret@buyer.example')
    expect(JSON.stringify(list)).not.toContain('secret@buyer.example')
    await expectAppError(changeInquiryStatus(t.db, v, inq, 'IN_PROGRESS'), 'forbidden')
    await expectAppError(setInquiryTags(t.db, v, inq, ['x']), 'forbidden')
    await expectAppError(addInquiryNote(t.db, v, inq, 'x'), 'forbidden')
    await expectAppError(assignInquiry(t.db, v, inq, null), 'forbidden')
    expect(await eventsOf(inq)).toHaveLength(0)
  })

  it('OWNER、ADMIN、SALES 看到完整联系方式，contactRedacted=false', async () => {
    const a = await seedOrg()
    const inq = await seedInquiry(a, { email: 'full@buyer.example', phone: '+1 555 0111' })
    for (const s of [a.owner, await addMember(a, 'ADMIN'), await addMember(a, 'SALES')]) {
      const d = await getInquiry(t.db, s, inq)
      expect(d!.buyerEmail).toBe('full@buyer.example')
      expect(d!.buyerPhone).toBe('+1 555 0111')
      expect(d!.contactRedacted).toBe(false)
    }
  })

  it('SALES 有 inquiry.reply 写权限但没有 inquiry.export：能改状态、导出 forbidden', async () => {
    const a = await seedOrg()
    const inq = await seedInquiry(a)
    const s = await addMember(a, 'SALES')
    expect(await changeInquiryStatus(t.db, s, inq, 'IN_PROGRESS')).toEqual({ status: 'IN_PROGRESS' })
    await expectAppError(exportInquiriesCsv(t.db, s, {}, { reverified: true }), 'forbidden')
    expect(await auditOf(a.tenantId, 'inquiry.export')).toHaveLength(0)
  })
})

// ---------------------------------------------------------------- 只看自己（own_only_if_configured）

describe('A0 SALES 只看分配给自己的（tenant.sales_sees_own_inquiries_only）', () => {
  it('开关打开：SALES 只能看、改自己的；别人的详情 null、改动 not_found；计数只算自己的', async () => {
    const a = await seedOrg({ salesOwnOnly: true })
    const me = await addMember(a, 'SALES')
    const other = await addMember(a, 'SALES')
    const mine = await seedInquiry(a, { assignee: me.userId, minutesAgo: 5 })
    const theirs = await seedInquiry(a, { assignee: other.userId, minutesAgo: 6 })
    const nobody = await seedInquiry(a, { assignee: null, minutesAgo: 7 })

    const list = await listInquiries(t.db, me, {})
    expect(ids(list)).toEqual([mine])
    expect(list.total).toBe(1)
    expect(await getInquiry(t.db, me, mine)).not.toBeNull()
    expect(await getInquiry(t.db, me, theirs)).toBeNull()
    expect(await getInquiry(t.db, me, nobody)).toBeNull()
    expect(await countUnrepliedInquiries(t.db, me)).toBe(1)

    await expectAppError(changeInquiryStatus(t.db, me, theirs, 'IN_PROGRESS'), 'not_found')
    await expectAppError(assignInquiry(t.db, me, nobody, me.userId), 'not_found')
    await expectAppError(addInquiryNote(t.db, me, theirs, 'grab'), 'not_found')
    await expectAppError(setInquiryTags(t.db, me, theirs, ['mine']), 'not_found')
    expect((await inquiryRow(theirs)).status).toBe('NEW')
    expect((await inquiryRow(nobody)).assignee_id).toBeNull()
    expect((await inquiryRow(theirs)).tags).toEqual([])
    expect(await eventsOf(theirs)).toHaveLength(0)
    expect(await eventsOf(nobody)).toHaveLength(0)

    // 自己的能改
    expect(await changeInquiryStatus(t.db, me, mine, 'IN_PROGRESS')).toEqual({ status: 'IN_PROGRESS' })
  })

  it('开关打开：筛 assignee=别人 也看不到别人的', async () => {
    const a = await seedOrg({ salesOwnOnly: true })
    const me = await addMember(a, 'SALES')
    const other = await addMember(a, 'SALES')
    await seedInquiry(a, { assignee: other.userId })
    const r = await listInquiries(t.db, me, { assignee: other.userId })
    expect(r.items).toEqual([])
    expect(r.total).toBe(0)
    const u = await listInquiries(t.db, me, { assignee: 'unassigned' })
    expect(u.total).toBe(0)
  })

  it('开关打开：ADMIN、OWNER 仍看全部', async () => {
    const a = await seedOrg({ salesOwnOnly: true })
    const s = await addMember(a, 'SALES')
    const x = await seedInquiry(a, { assignee: s.userId })
    const y = await seedInquiry(a, { assignee: null })
    const admin = await addMember(a, 'ADMIN')
    for (const who of [a.owner, admin]) {
      const r = await listInquiries(t.db, who, {})
      expect(sorted(ids(r))).toEqual(sorted([x, y]))
      expect(await countUnrepliedInquiries(t.db, who)).toBe(2)
    }
  })

  it('开关关闭：SALES 看全部', async () => {
    const a = await seedOrg({ salesOwnOnly: false })
    const me = await addMember(a, 'SALES')
    const other = await addMember(a, 'SALES')
    const x = await seedInquiry(a, { assignee: me.userId })
    const y = await seedInquiry(a, { assignee: other.userId })
    const z = await seedInquiry(a, { assignee: null })
    const r = await listInquiries(t.db, me, {})
    expect(sorted(ids(r))).toEqual(sorted([x, y, z]))
    expect(r.total).toBe(3)
    expect(await getInquiry(t.db, me, y)).not.toBeNull()
    expect(await countUnrepliedInquiries(t.db, me)).toBe(3)
  })
})

// ---------------------------------------------------------------- 1. listInquiries

describe('A1 listInquiries', () => {
  it('默认不含测试询盘与 SPAM；筛 status=SPAM 时只出垃圾；测试询盘在任何筛选下都不出现', async () => {
    const a = await seedOrg()
    const normal = await seedInquiry(a, { minutesAgo: 1 })
    const spam = await seedInquiry(a, { status: 'SPAM', minutesAgo: 2 })
    const test = await seedInquiry(a, { isTest: true, minutesAgo: 3 })
    const testSpam = await seedInquiry(a, { isTest: true, status: 'SPAM', minutesAgo: 4 })
    const r = await listInquiries(t.db, a.owner, {})
    expect(ids(r)).toEqual([normal])
    expect(r.total).toBe(1)
    const s = await listInquiries(t.db, a.owner, { status: 'SPAM' })
    expect(ids(s)).toEqual([spam])
    expect(s.total).toBe(1)
    const n = await listInquiries(t.db, a.owner, { status: 'NEW' })
    expect(ids(n)).toEqual([normal])
    expect(ids(n)).not.toContain(test)
    expect(ids(s)).not.toContain(testSpam)
  })

  it('列表项字段齐全、类型正确', async () => {
    const a = await seedOrg()
    const s = await addMember(a, 'SALES')
    const inq = await seedInquiry(a, {
      channel: 'EMAIL',
      name: 'Jane',
      company: 'Jane Co',
      email: 'jane@jane.example',
      phone: '+44 20 1234',
      country: 'GB',
      subject: 'Hello',
      quality: 'HIGH_INTENT',
      tags: ['vip', 'eu'],
      assignee: s.userId,
      minutesAgo: 30,
      firstRepliedMinutesAgo: 20,
    })
    const r = await listInquiries(t.db, a.owner, {})
    const it0 = r.items[0]!
    expect(it0).toMatchObject({
      id: inq,
      status: 'NEW',
      channel: 'EMAIL',
      buyerName: 'Jane',
      buyerCompany: 'Jane Co',
      buyerEmail: 'jane@jane.example',
      buyerPhone: '+44 20 1234',
      buyerCountry: 'GB',
      subject: 'Hello',
      qualityTier: 'HIGH_INTENT',
      tags: ['vip', 'eu'],
      assigneeId: s.userId,
      waitingMinutes: null,
      overdue: false,
      contactRedacted: false,
    })
    expect(it0.receivedAt).toBeInstanceOf(Date)
    expect(Math.abs(it0.receivedAt.getTime() - (Date.now() - 30 * 60_000))).toBeLessThan(90_000)
    expect(it0.firstRepliedAt).toBeInstanceOf(Date)
  })

  it('按 received_at 倒序；分页默认 page=1、pageSize=20；total 为满足条件的总数', async () => {
    const a = await seedOrg()
    const all: string[] = []
    for (let i = 0; i < 25; i++) all.push(await seedInquiry(a, { minutesAgo: i + 1 })) // all[0] 最新
    const p1 = await listInquiries(t.db, a.owner, {})
    expect(p1.page).toBe(1)
    expect(p1.pageSize).toBe(20)
    expect(p1.total).toBe(25)
    expect(ids(p1)).toEqual(all.slice(0, 20))
    const p2 = await listInquiries(t.db, a.owner, { page: 2 })
    expect(p2.page).toBe(2)
    expect(p2.total).toBe(25)
    expect(ids(p2)).toEqual(all.slice(20))
    const p3 = await listInquiries(t.db, a.owner, { page: 3, pageSize: 10 })
    expect(p3.pageSize).toBe(10)
    expect(ids(p3)).toEqual(all.slice(20, 25))
    const p9 = await listInquiries(t.db, a.owner, { page: 9 })
    expect(p9.items).toEqual([])
    expect(p9.total).toBe(25)
  })

  it('同一收到时间的询盘按 id 稳定排序：逐页翻不重不漏', async () => {
    const a = await seedOrg()
    const at = new Date(Date.now() - 5 * 60_000)
    const x = await seedInquiry(a, { receivedAt: at })
    const y = await seedInquiry(a, { receivedAt: at })
    const z = await seedInquiry(a, { receivedAt: at })
    const seen: string[] = []
    for (let p = 1; p <= 3; p++) seen.push(...ids(await listInquiries(t.db, a.owner, { page: p, pageSize: 1 })))
    expect(sorted(seen)).toEqual(sorted([x, y, z]))
    const again: string[] = []
    for (let p = 1; p <= 3; p++) again.push(...ids(await listInquiries(t.db, a.owner, { page: p, pageSize: 1 })))
    expect(again).toEqual(seen)
  })

  it('筛选：status、assignee（me / unassigned / uuid）、country、productId、quality、channel', async () => {
    const a = await seedOrg()
    const s = await addMember(a, 'SALES')
    const p1 = await seedProduct(a, '灯泡')
    const p2 = await seedProduct(a, '灯管')
    const i1 = await seedInquiry(a, { status: 'IN_PROGRESS', assignee: a.ownerId, country: 'DE', productIds: [p1], quality: 'HIGH_INTENT', channel: 'EMAIL' })
    const i2 = await seedInquiry(a, { status: 'NEW', assignee: s.userId, country: 'FR', productIds: [p2, p1], quality: 'NORMAL', channel: 'WEB_FORM' })
    const i3 = await seedInquiry(a, { status: 'NEW', assignee: null, country: 'DE', productIds: [], quality: 'SUSPICIOUS', channel: 'WHATSAPP' })

    expect(ids(await listInquiries(t.db, a.owner, { status: 'IN_PROGRESS' }))).toEqual([i1])
    expect(sorted(ids(await listInquiries(t.db, a.owner, { status: 'NEW' })))).toEqual(sorted([i2, i3]))
    expect(ids(await listInquiries(t.db, a.owner, { assignee: 'me' }))).toEqual([i1])
    expect(ids(await listInquiries(t.db, s, { assignee: 'me' }))).toEqual([i2])
    expect(ids(await listInquiries(t.db, a.owner, { assignee: 'unassigned' }))).toEqual([i3])
    expect(ids(await listInquiries(t.db, a.owner, { assignee: s.userId }))).toEqual([i2])
    expect(sorted(ids(await listInquiries(t.db, a.owner, { country: 'DE' })))).toEqual(sorted([i1, i3]))
    expect(sorted(ids(await listInquiries(t.db, a.owner, { productId: p1 })))).toEqual(sorted([i1, i2]))
    expect(ids(await listInquiries(t.db, a.owner, { productId: p2 }))).toEqual([i2])
    expect(ids(await listInquiries(t.db, a.owner, { quality: 'SUSPICIOUS' }))).toEqual([i3])
    expect(ids(await listInquiries(t.db, a.owner, { channel: 'EMAIL' }))).toEqual([i1])
    const combo = await listInquiries(t.db, a.owner, { country: 'DE', status: 'NEW' })
    expect(ids(combo)).toEqual([i3])
    expect(combo.total).toBe(1)
  })

  it('q：在姓名、公司、邮箱、标题里不区分大小写包含；不搜正文', async () => {
    const a = await seedOrg()
    const byName = await seedInquiry(a, { name: 'Zebulon Quill', company: 'X', email: 'a@a.example', subject: 's' })
    const byCompany = await seedInquiry(a, { name: 'N', company: 'QUILLWORKS GmbH', email: 'b@b.example', subject: 's' })
    const byEmail = await seedInquiry(a, { name: 'N', company: 'Y', email: 'buyer@quill.example', subject: 's' })
    const bySubject = await seedInquiry(a, { name: 'N', company: 'Z', email: 'c@c.example', subject: 'About quILL pens' })
    await seedInquiry(a, { name: 'N', company: 'W', email: 'd@d.example', subject: 's', message: 'quill in message only' })
    const r = await listInquiries(t.db, a.owner, { q: 'Quill' })
    expect(sorted(ids(r))).toEqual(sorted([byName, byCompany, byEmail, bySubject]))
    expect(r.total).toBe(4)
  })

  it('非法入参：未知状态、国家格式、uuid 格式、页码小于 1、未知质量 → invalid_input', async () => {
    const a = await seedOrg()
    await expectAppError(listInquiries(t.db, a.owner, { status: 'BOGUS' } as never), 'invalid_input')
    await expectAppError(listInquiries(t.db, a.owner, { status: 'TRIAGED' } as never), 'invalid_input')
    await expectAppError(listInquiries(t.db, a.owner, { country: 'de' } as never), 'invalid_input')
    await expectAppError(listInquiries(t.db, a.owner, { country: 'DEU' } as never), 'invalid_input')
    await expectAppError(listInquiries(t.db, a.owner, { assignee: 'not-a-uuid' } as never), 'invalid_input')
    await expectAppError(listInquiries(t.db, a.owner, { productId: '123' } as never), 'invalid_input')
    await expectAppError(listInquiries(t.db, a.owner, { page: 0 } as never), 'invalid_input')
    await expectAppError(listInquiries(t.db, a.owner, { page: -1 } as never), 'invalid_input')
    await expectAppError(listInquiries(t.db, a.owner, { quality: 'GREAT' } as never), 'invalid_input')
  })

  it('pageSize 超过 100、q 超过 100 字：要么 invalid_input，要么 pageSize 不超过 100', async () => {
    const a = await seedOrg()
    const big = await listInquiries(t.db, a.owner, { pageSize: 500 }).then(
      (r: { pageSize: number }) => r,
      (e: unknown) => e,
    )
    if (big instanceof Error) {
      expect(big).toBeInstanceOf(AppError)
      expect((big as AppError).code).toBe('invalid_input')
    } else {
      expect((big as { pageSize: number }).pageSize).toBeLessThanOrEqual(100)
    }
    const longQ = await listInquiries(t.db, a.owner, { q: 'x'.repeat(101) }).then(
      () => null,
      (e: unknown) => e,
    )
    if (longQ !== null) {
      expect(longQ).toBeInstanceOf(AppError)
      expect((longQ as AppError).code).toBe('invalid_input')
    }
  })

  it('waitingMinutes / overdue：未回复且未结束才计时；默认目标 120 分钟', async () => {
    const a = await seedOrg()
    const late = await seedInquiry(a, { minutesAgo: 150 })
    const fresh = await seedInquiry(a, { minutesAgo: 60 })
    const replied = await seedInquiry(a, { minutesAgo: 300, firstRepliedMinutesAgo: 200 })
    const inProgress = await seedInquiry(a, { status: 'IN_PROGRESS', minutesAgo: 200 })
    const won = await seedInquiry(a, { status: 'WON', minutesAgo: 400 })
    const lost = await seedInquiry(a, { status: 'LOST', minutesAgo: 400 })
    const spam = await seedInquiry(a, { status: 'SPAM', minutesAgo: 400 })
    const r = await listInquiries(t.db, a.owner, {})
    const by = (id: string) => r.items.find((i: { id: string }) => i.id === id)!
    expect(by(late).waitingMinutes).toBeGreaterThanOrEqual(149)
    expect(by(late).waitingMinutes).toBeLessThanOrEqual(151)
    expect(Number.isInteger(by(late).waitingMinutes)).toBe(true)
    expect(by(late).overdue).toBe(true)
    expect(by(fresh).waitingMinutes).toBeGreaterThanOrEqual(59)
    expect(by(fresh).waitingMinutes).toBeLessThanOrEqual(61)
    expect(by(fresh).overdue).toBe(false)
    expect(by(replied).waitingMinutes).toBeNull()
    expect(by(replied).overdue).toBe(false)
    expect(by(inProgress).waitingMinutes).toBeGreaterThanOrEqual(199)
    expect(by(inProgress).overdue).toBe(true)
    for (const id of [won, lost]) {
      expect(by(id).waitingMinutes).toBeNull()
      expect(by(id).overdue).toBe(false)
    }
    const s = await listInquiries(t.db, a.owner, { status: 'SPAM' })
    expect(s.items[0]!.id).toBe(spam)
    expect(s.items[0]!.waitingMinutes).toBeNull()
    expect(s.items[0]!.overdue).toBe(false)
  })

  it('overdue 读本租户 inquiry_setting.first_response_target_minutes', async () => {
    const a = await seedOrg()
    await setTarget(a, 30)
    const x = await seedInquiry(a, { minutesAgo: 45 })
    const y = await seedInquiry(a, { minutesAgo: 20 })
    const r = await listInquiries(t.db, a.owner, {})
    const by = (id: string) => r.items.find((i: { id: string }) => i.id === id)!
    expect(by(x).overdue).toBe(true)
    expect(by(y).overdue).toBe(false)

    const b = await seedOrg()
    await setTarget(b, 600)
    const z = await seedInquiry(b, { minutesAgo: 150 })
    const rb = await listInquiries(t.db, b.owner, {})
    expect(rb.items.find((i: { id: string }) => i.id === z)!.overdue).toBe(false)
  })
})

// ---------------------------------------------------------------- 2. getInquiry

describe('A2 getInquiry', () => {
  it('详情字段：列表字段 + message、language、translations、summary（按后台语言，退回 summary_zh）、products、来源', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    const p1 = await seedProduct(a, '节能灯')
    const foreign = await seedProduct(b, '别家的产品')
    const translations = { en: { subject: 'S-en', message: 'M-en', summary: 'Summary EN' }, 'zh-CN': { summary: '中文摘要' } }
    const inq = await seedInquiry(a, {
      message: 'Original text',
      language: 'de',
      translations,
      summaryZh: '旧摘要',
      productIds: [p1, foreign, randomUUID()],
      referrerUrl: 'https://google.com/search',
      landingUrl: 'https://shop.example/led',
      utm: { source: 'fb', campaign: 'spring' },
      email: 'd@buyer.example',
    })
    const zh = await getInquiry(t.db, a.owner, inq)
    expect(zh).toMatchObject({
      id: inq,
      status: 'NEW',
      buyerEmail: 'd@buyer.example',
      message: 'Original text',
      language: 'de',
      translations,
      summary: '中文摘要',
      referrerUrl: 'https://google.com/search',
      landingUrl: 'https://shop.example/led',
      utm: { source: 'fb', campaign: 'spring' },
      contactRedacted: false,
    })
    expect(zh!.receivedAt).toBeInstanceOf(Date)
    expect(zh!.products).toEqual([{ id: p1, name: '节能灯' }])
    const en = await getInquiry(t.db, a.owner, inq, 'en')
    expect(en!.summary).toBe('Summary EN')
    // 没有 vi 译文 → 退回 summary_zh
    const vi = await getInquiry(t.db, a.owner, inq, 'vi')
    expect(vi!.summary).toBe('旧摘要')
  })

  it('summary：没有译文也没有 summary_zh 时为 null', async () => {
    const a = await seedOrg()
    const inq = await seedInquiry(a, { translations: {}, summaryZh: null })
    expect((await getInquiry(t.db, a.owner, inq))!.summary).toBeNull()
  })

  it('不存在、测试询盘、别的租户：null；id 不是 uuid：invalid_input', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    const test = await seedInquiry(a, { isTest: true })
    const bInq = await seedInquiry(b)
    expect(await getInquiry(t.db, a.owner, randomUUID())).toBeNull()
    expect(await getInquiry(t.db, a.owner, test)).toBeNull()
    expect(await getInquiry(t.db, a.owner, bInq)).toBeNull()
    await expectAppError(getInquiry(t.db, a.owner, 'nope'), 'invalid_input')
  })

  it('垃圾询盘能按 id 打开（详情不排除 SPAM）', async () => {
    const a = await seedOrg()
    const spam = await seedInquiry(a, { status: 'SPAM' })
    const d = await getInquiry(t.db, a.owner, spam)
    expect(d!.status).toBe('SPAM')
    expect(d!.allowedNextStatuses).toEqual(['NEW'])
  })

  it('events：按 created_at、id 正序，字段齐全', async () => {
    const a = await seedOrg()
    const inq = await seedInquiry(a)
    const base = Date.now() - 60 * 60_000
    const e2 = await seedEvent(a, inq, 'NOTE', new Date(base + 2000), { text: 'second' })
    const e1 = await seedEvent(a, inq, 'STATUS_CHANGE', new Date(base + 1000), { from: 'NEW', to: 'IN_PROGRESS' })
    const e3 = await seedEvent(a, inq, 'TAGS_CHANGED', new Date(base + 3000), { added: ['x'], removed: [] })
    const d = await getInquiry(t.db, a.owner, inq)
    expect(d!.events.map((e: { id: string }) => e.id)).toEqual([e1, e2, e3])
    expect(d!.events[0]).toMatchObject({ id: e1, type: 'STATUS_CHANGE', actorType: 'USER', actorId: a.ownerId, payload: { from: 'NEW', to: 'IN_PROGRESS' } })
    expect(d!.events[0]!.createdAt).toBeInstanceOf(Date)
    expect(d!.events[0]!.createdAt.getTime()).toBe(base + 1000)
  })

  it('events 只含本询盘的', async () => {
    const a = await seedOrg()
    const x = await seedInquiry(a)
    const y = await seedInquiry(a)
    await seedEvent(a, y, 'NOTE', new Date(), { text: 'y' })
    expect((await getInquiry(t.db, a.owner, x))!.events).toEqual([])
  })

  it('allowedNextStatuses：按 inquiryMachine 人工可走的目标（含 * → SPAM），每个状态逐一核对', async () => {
    const a = await seedOrg()
    const expected: Record<string, string[]> = {
      NEW: ['IN_PROGRESS', 'QUOTED', 'LOST', 'SPAM'],
      IN_PROGRESS: ['QUOTED', 'NEGOTIATING', 'WON', 'LOST', 'SPAM'],
      QUOTED: ['NEGOTIATING', 'WON', 'LOST', 'SPAM'],
      NEGOTIATING: ['QUOTED', 'WON', 'LOST', 'SPAM'],
      WON: ['NEGOTIATING', 'SPAM'],
      LOST: ['IN_PROGRESS', 'SPAM'],
      SPAM: ['NEW'],
    }
    const sales = await addMember(a, 'SALES')
    for (const [status, next] of Object.entries(expected)) {
      const inq = await seedInquiry(a, { status })
      const d = await getInquiry(t.db, a.owner, inq)
      const got: string[] = d!.allowedNextStatuses
      expect(new Set(got).size, `${status} 去重`).toBe(got.length)
      expect(sorted(got), status).toEqual(sorted(next))
      expect(sorted((await getInquiry(t.db, sales, inq))!.allowedNextStatuses)).toEqual(sorted(next))
    }
  })
})

// ---------------------------------------------------------------- 3. changeInquiryStatus

describe('A3 changeInquiryStatus', () => {
  it('合法流转：更新状态并写 STATUS_CHANGE 事件（USER、本人、{from,to}）', async () => {
    const a = await seedOrg()
    const inq = await seedInquiry(a)
    expect(await changeInquiryStatus(t.db, a.owner, inq, 'IN_PROGRESS')).toEqual({ status: 'IN_PROGRESS' })
    expect((await inquiryRow(inq)).status).toBe('IN_PROGRESS')
    const ev = await eventsOf(inq)
    expect(ev).toHaveLength(1)
    expect(ev[0]).toMatchObject({ type: 'STATUS_CHANGE', actor_type: 'USER', actor_id: a.ownerId, payload: { from: 'NEW', to: 'IN_PROGRESS' } })
  })

  it('任意状态 → SPAM（人工），SPAM → NEW 捞回', async () => {
    const a = await seedOrg()
    const inq = await seedInquiry(a, { status: 'NEGOTIATING' })
    await changeInquiryStatus(t.db, a.owner, inq, 'SPAM')
    expect((await inquiryRow(inq)).status).toBe('SPAM')
    await changeInquiryStatus(t.db, a.owner, inq, 'NEW')
    expect((await inquiryRow(inq)).status).toBe('NEW')
    const ev = await eventsOf(inq, 'STATUS_CHANGE')
    expect(ev.map((e) => e.payload)).toEqual([
      { from: 'NEGOTIATING', to: 'SPAM' },
      { from: 'SPAM', to: 'NEW' },
    ])
  })

  it('不允许的流转：invalid_transition，状态不变、不写事件', async () => {
    const a = await seedOrg()
    const cases: [string, string][] = [
      ['NEW', 'WON'],
      ['NEW', 'NEGOTIATING'],
      ['WON', 'LOST'],
      ['LOST', 'WON'],
      ['SPAM', 'IN_PROGRESS'],
    ]
    for (const [from, to] of cases) {
      const inq = await seedInquiry(a, { status: from })
      await expectAppError(changeInquiryStatus(t.db, a.owner, inq, to as never), 'invalid_transition')
      expect((await inquiryRow(inq)).status, `${from}→${to}`).toBe(from)
      expect(await eventsOf(inq)).toHaveLength(0)
    }
  })

  it('与当前状态相同也算不允许（包括 SPAM → SPAM）', async () => {
    const a = await seedOrg()
    for (const s of ['NEW', 'IN_PROGRESS', 'SPAM']) {
      const inq = await seedInquiry(a, { status: s })
      await expectAppError(changeInquiryStatus(t.db, a.owner, inq, s as never), 'invalid_transition')
      expect(await eventsOf(inq)).toHaveLength(0)
    }
  })

  it('重放同一次改动：只生效一次、只有一条事件', async () => {
    const a = await seedOrg()
    const inq = await seedInquiry(a)
    await changeInquiryStatus(t.db, a.owner, inq, 'QUOTED')
    await expectAppError(changeInquiryStatus(t.db, a.owner, inq, 'QUOTED'), 'invalid_transition')
    await expectAppError(changeInquiryStatus(t.db, a.owner, inq, 'QUOTED'), 'invalid_transition')
    expect((await inquiryRow(inq)).status).toBe('QUOTED')
    expect(await eventsOf(inq, 'STATUS_CHANGE')).toHaveLength(1)
  })

  it('目标不是合法状态：invalid_input；询盘不存在：not_found', async () => {
    const a = await seedOrg()
    const inq = await seedInquiry(a)
    await expectAppError(changeInquiryStatus(t.db, a.owner, inq, 'TRIAGED' as never), 'invalid_input')
    await expectAppError(changeInquiryStatus(t.db, a.owner, inq, 'whatever' as never), 'invalid_input')
    await expectAppError(changeInquiryStatus(t.db, a.owner, randomUUID(), 'IN_PROGRESS'), 'not_found')
    expect((await inquiryRow(inq)).status).toBe('NEW')
  })

  it('测试询盘对商户等同不存在：not_found', async () => {
    const a = await seedOrg()
    const test = await seedInquiry(a, { isTest: true })
    await expectAppError(changeInquiryStatus(t.db, a.owner, test, 'IN_PROGRESS'), 'not_found')
    expect((await inquiryRow(test)).status).toBe('NEW')
  })
})

// ---------------------------------------------------------------- 4. assignInquiry

describe('A4 assignInquiry', () => {
  it('分配给有回复权限的成员：更新 assignee_id、写 ASSIGN {from,to}；相同时不写事件；null 取消分配', async () => {
    const a = await seedOrg()
    const s = await addMember(a, 'SALES')
    const admin = await addMember(a, 'ADMIN')
    const inq = await seedInquiry(a)
    await assignInquiry(t.db, a.owner, inq, s.userId)
    expect((await inquiryRow(inq)).assignee_id).toBe(s.userId)
    await assignInquiry(t.db, a.owner, inq, s.userId) // 相同：不写事件
    await assignInquiry(t.db, a.owner, inq, admin.userId)
    await assignInquiry(t.db, a.owner, inq, null)
    await assignInquiry(t.db, a.owner, inq, null) // 相同：不写事件
    expect((await inquiryRow(inq)).assignee_id).toBeNull()
    const ev = await eventsOf(inq, 'ASSIGN')
    expect(ev.map((e) => e.payload)).toEqual([
      { from: null, to: s.userId },
      { from: s.userId, to: admin.userId },
      { from: admin.userId, to: null },
    ])
    for (const e of ev) {
      expect(e.actor_type).toBe('USER')
      expect(e.actor_id).toBe(a.ownerId)
    }
  })

  it('目标没有 inquiry.reply 写权限（VIEWER、FINANCE、EDITOR）、已停用、非本租户成员、随机 id：invalid_input，不改不写', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    const viewer = await addMember(a, 'VIEWER')
    const fin = await addMember(a, 'FINANCE')
    const editor = await addMember(a, 'EDITOR')
    const suspended = await addMember(a, 'SALES', { suspended: true })
    const lone = await addLoneUser()
    const inq = await seedInquiry(a)
    for (const target of [viewer.userId, fin.userId, editor.userId, suspended.userId, b.ownerId, lone, randomUUID()]) {
      await expectAppError(assignInquiry(t.db, a.owner, inq, target), 'invalid_input')
    }
    expect((await inquiryRow(inq)).assignee_id).toBeNull()
    expect(await eventsOf(inq)).toHaveLength(0)
  })

  it('SALES 也能分配（有 inquiry.reply）', async () => {
    const a = await seedOrg()
    const s = await addMember(a, 'SALES')
    const inq = await seedInquiry(a)
    await assignInquiry(t.db, s, inq, s.userId)
    expect((await inquiryRow(inq)).assignee_id).toBe(s.userId)
  })

  it('询盘不存在：not_found', async () => {
    const a = await seedOrg()
    await expectAppError(assignInquiry(t.db, a.owner, randomUUID(), a.ownerId), 'not_found')
  })
})

// ---------------------------------------------------------------- 5. addInquiryNote

describe('A5 addInquiryNote', () => {
  it('写 NOTE 事件（{text, mentions}，去首尾空白），返回新事件 id', async () => {
    const a = await seedOrg()
    const s = await addMember(a, 'SALES')
    const v = await addMember(a, 'VIEWER')
    const inq = await seedInquiry(a)
    const id = await addInquiryNote(t.db, a.owner, inq, '  请跟进报价  ', [s.userId, v.userId])
    const ev = await eventsOf(inq, 'NOTE')
    expect(ev).toHaveLength(1)
    expect(ev[0]!.id).toBe(id)
    expect(ev[0]).toMatchObject({ actor_type: 'USER', actor_id: a.ownerId })
    expect(ev[0]!.payload).toEqual({ text: '请跟进报价', mentions: [s.userId, v.userId] })
    const id2 = await addInquiryNote(t.db, a.owner, inq, 'no mentions')
    expect(id2).not.toBe(id)
    const ev2 = await eventsOf(inq, 'NOTE')
    expect(ev2.find((e) => e.id === id2)!.payload).toEqual({ text: 'no mentions', mentions: [] })
  })

  it('长度：空白或空串、超过 4000 字 → invalid_input；恰好 4000 字可以', async () => {
    const a = await seedOrg()
    const inq = await seedInquiry(a)
    await expectAppError(addInquiryNote(t.db, a.owner, inq, ''), 'invalid_input')
    await expectAppError(addInquiryNote(t.db, a.owner, inq, '   \n\t '), 'invalid_input')
    await expectAppError(addInquiryNote(t.db, a.owner, inq, 'x'.repeat(4001)), 'invalid_input')
    expect(await eventsOf(inq)).toHaveLength(0)
    await addInquiryNote(t.db, a.owner, inq, `  ${'y'.repeat(4000)}  `)
    expect(await eventsOf(inq, 'NOTE')).toHaveLength(1)
  })

  it('提到的人：非本租户成员、已停用、随机 id、超过 20 个 → invalid_input，不写', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    const suspended = await addMember(a, 'SALES', { suspended: true })
    const inq = await seedInquiry(a)
    await expectAppError(addInquiryNote(t.db, a.owner, inq, 'hi', [b.ownerId]), 'invalid_input')
    await expectAppError(addInquiryNote(t.db, a.owner, inq, 'hi', [suspended.userId]), 'invalid_input')
    await expectAppError(addInquiryNote(t.db, a.owner, inq, 'hi', [randomUUID()]), 'invalid_input')
    const many: string[] = []
    for (let i = 0; i < 21; i++) many.push((await addMember(a, 'VIEWER')).userId)
    await expectAppError(addInquiryNote(t.db, a.owner, inq, 'hi', many), 'invalid_input')
    expect(await eventsOf(inq)).toHaveLength(0)
    await addInquiryNote(t.db, a.owner, inq, 'hi', many.slice(0, 20))
    expect(await eventsOf(inq, 'NOTE')).toHaveLength(1)
  })

  it('询盘不存在：not_found', async () => {
    const a = await seedOrg()
    await expectAppError(addInquiryNote(t.db, a.owner, randomUUID(), 'hi'), 'not_found')
  })
})

// ---------------------------------------------------------------- 6. setInquiryTags

describe('A6 setInquiryTags', () => {
  it('规整：去首尾空白、去空串、按原样去重保留首次顺序；写 TAGS_CHANGED {added, removed}', async () => {
    const a = await seedOrg()
    const inq = await seedInquiry(a)
    const r1 = await setInquiryTags(t.db, a.owner, inq, [' vip ', 'vip', '', '   ', 'urgent', 'VIP'])
    expect(r1).toEqual(['vip', 'urgent', 'VIP'])
    expect((await inquiryRow(inq)).tags).toEqual(['vip', 'urgent', 'VIP'])
    let ev = await eventsOf(inq, 'TAGS_CHANGED')
    expect(ev).toHaveLength(1)
    expect(sorted((ev[0]!.payload as { added: string[] }).added)).toEqual(sorted(['vip', 'urgent', 'VIP']))
    expect((ev[0]!.payload as { removed: string[] }).removed).toEqual([])
    expect(ev[0]).toMatchObject({ actor_type: 'USER', actor_id: a.ownerId })

    const r2 = await setInquiryTags(t.db, a.owner, inq, ['urgent', 'repeat'])
    expect(r2).toEqual(['urgent', 'repeat'])
    ev = await eventsOf(inq, 'TAGS_CHANGED')
    expect(ev).toHaveLength(2)
    const p = ev[1]!.payload as { added: string[]; removed: string[] }
    expect(p.added).toEqual(['repeat'])
    expect(sorted(p.removed)).toEqual(sorted(['vip', 'VIP']))
  })

  it('与现有相同（规整后）：不写事件，返回规整后的数组', async () => {
    const a = await seedOrg()
    const inq = await seedInquiry(a, { tags: ['a', 'b'] })
    expect(await setInquiryTags(t.db, a.owner, inq, [' a', 'b ', 'a'])).toEqual(['a', 'b'])
    expect(await setInquiryTags(t.db, a.owner, inq, ['a', 'b'])).toEqual(['a', 'b'])
    expect(await eventsOf(inq)).toHaveLength(0)
    expect((await inquiryRow(inq)).tags).toEqual(['a', 'b'])
  })

  it('清空：removed 为原有全部', async () => {
    const a = await seedOrg()
    const inq = await seedInquiry(a, { tags: ['a', 'b'] })
    expect(await setInquiryTags(t.db, a.owner, inq, [])).toEqual([])
    const ev = await eventsOf(inq, 'TAGS_CHANGED')
    expect(ev).toHaveLength(1)
    expect(ev[0]!.payload).toMatchObject({ added: [] })
    expect(sorted((ev[0]!.payload as { removed: string[] }).removed)).toEqual(['a', 'b'])
  })

  it('上限：单个超过 40 字、超过 20 个 → invalid_input，不改不写；恰好 40 字、20 个可以', async () => {
    const a = await seedOrg()
    const inq = await seedInquiry(a, { tags: ['keep'] })
    await expectAppError(setInquiryTags(t.db, a.owner, inq, ['x'.repeat(41)]), 'invalid_input')
    const twentyOne = Array.from({ length: 21 }, (_, i) => `t${i}`)
    await expectAppError(setInquiryTags(t.db, a.owner, inq, twentyOne), 'invalid_input')
    expect((await inquiryRow(inq)).tags).toEqual(['keep'])
    expect(await eventsOf(inq)).toHaveLength(0)
    // 去重后不超过 20 个就可以（含重复的 21 个）
    expect(await setInquiryTags(t.db, a.owner, inq, [...twentyOne.slice(0, 20), 't0'])).toEqual(twentyOne.slice(0, 20))
    expect(await setInquiryTags(t.db, a.owner, inq, [` ${'z'.repeat(40)} `])).toEqual(['z'.repeat(40)])
  })

  it('询盘不存在：not_found', async () => {
    const a = await seedOrg()
    await expectAppError(setInquiryTags(t.db, a.owner, randomUUID(), ['x']), 'not_found')
  })
})

// ---------------------------------------------------------------- 7. exportInquiriesCsv

describe('A7 exportInquiriesCsv', () => {
  it('reverified 不为 true：precondition_failed，不写审计', async () => {
    const a = await seedOrg()
    await seedInquiry(a)
    await expectAppError(exportInquiriesCsv(t.db, a.owner, {}, { reverified: false }), 'precondition_failed')
    await expectAppError(exportInquiriesCsv(t.db, a.owner, {}, {} as never), 'precondition_failed')
    await expectAppError(exportInquiriesCsv(t.db, a.owner, {}, { reverified: 'true' } as never), 'precondition_failed')
    expect(await auditOf(a.tenantId, 'inquiry.export')).toHaveLength(0)
  })

  it('没有 inquiry.export（SALES、FINANCE、VIEWER、EDITOR）：forbidden，不写审计；ADMIN 可以', async () => {
    const a = await seedOrg()
    await seedInquiry(a)
    for (const role of ['SALES', 'FINANCE', 'VIEWER', 'EDITOR'] as const) {
      await expectAppError(exportInquiriesCsv(t.db, await addMember(a, role), {}, { reverified: true }), 'forbidden')
    }
    expect(await auditOf(a.tenantId, 'inquiry.export')).toHaveLength(0)
    const admin = await addMember(a, 'ADMIN')
    const r = await exportInquiriesCsv(t.db, admin, {}, { reverified: true })
    expect(r.rows).toBe(1)
  })

  it('表头、字段顺序、RFC 4180 转义、tags 用 ; 连接、时间 ISO 8601；不含测试询盘与 SPAM', async () => {
    const a = await seedOrg()
    const s = await addMember(a, 'SALES')
    const at = new Date(Date.now() - 42 * 60_000)
    const plain = await seedInquiry(a, {
      receivedAt: at,
      channel: 'EMAIL',
      name: 'Plain Name',
      company: 'Acme, "Best" Ltd',
      email: 'p@acme.example',
      phone: '555 0100',
      country: 'DE',
      subject: 'Line1\nLine2',
      quality: 'NORMAL',
      tags: ['vip', 'eu'],
      assignee: s.userId,
    })
    await seedInquiry(a, { isTest: true, name: 'TEST-ROW' })
    await seedInquiry(a, { status: 'SPAM', name: 'SPAM-ROW' })
    const { csv, rows } = await exportInquiriesCsv(t.db, a.owner, {}, { reverified: true })
    expect(typeof csv).toBe('string')
    expect(rows).toBe(1)
    expect(csv.split(/\r?\n/)[0]).toBe(CSV_HEADER)
    expect(csv).toContain('"Acme, ""Best"" Ltd"')
    expect(csv).not.toContain('TEST-ROW')
    expect(csv).not.toContain('SPAM-ROW')
    const table = parseCsv(csv).filter((r) => !(r.length === 1 && r[0] === ''))
    expect(table).toHaveLength(2)
    const header = table[0]!
    const row = Object.fromEntries(header.map((h, i) => [h, table[1]![i]]))
    expect(table[1]).toHaveLength(13)
    expect(row).toMatchObject({
      id: plain,
      status: 'NEW',
      channel: 'EMAIL',
      buyer_name: 'Plain Name',
      buyer_company: 'Acme, "Best" Ltd',
      buyer_email: 'p@acme.example',
      buyer_phone: '555 0100',
      buyer_country: 'DE',
      subject: 'Line1\nLine2',
      quality_tier: 'NORMAL',
      tags: 'vip;eu',
      assignee_id: s.userId,
    })
    expect(row.received_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/)
    expect(new Date(row.received_at!).getTime()).toBe(at.getTime())
  })

  it('防公式注入：以 = + - @ 制表符 回车 开头的单元格前加单引号；其余不加', async () => {
    const a = await seedOrg()
    const x = await seedInquiry(a, {
      minutesAgo: 1,
      name: '=HYPERLINK("http://evil.example","x")',
      company: '@SUM(A1)',
      phone: '+84912345678',
      subject: '-2+3',
      tags: ['=cmd', 'ok'],
    })
    const y = await seedInquiry(a, { minutesAgo: 2, name: '\tTabbed', company: '\rCR Co', subject: 'safe = here' })
    const { csv, rows } = await exportInquiriesCsv(t.db, a.owner, {}, { reverified: true })
    expect(rows).toBe(2)
    const table = parseCsv(csv)
    const header = table[0]!
    const rowOf = (id: string) => {
      const r = table.find((cells) => cells[0] === id)!
      expect(r, `CSV 里应当有 ${id}`).toBeDefined()
      return Object.fromEntries(header.map((h, i) => [h, r[i]]))
    }
    const rx = rowOf(x)
    expect(rx.buyer_name).toBe(`'=HYPERLINK("http://evil.example","x")`)
    expect(rx.buyer_company).toBe(`'@SUM(A1)`)
    expect(rx.buyer_phone).toBe(`'+84912345678`)
    expect(rx.subject).toBe(`'-2+3`)
    expect(rx.tags).toBe(`'=cmd;ok`)
    const ry = rowOf(y)
    expect(ry.buyer_name).toBe(`'\tTabbed`)
    expect(ry.buyer_company).toBe(`'\rCR Co`)
    expect(ry.subject).toBe('safe = here')
    // 原始文本里不能出现没被保护的公式开头
    expect(csv).not.toMatch(/(^|,)"?=HYPERLINK/m)
  })

  it('按筛选导出（不分页）并写一条 audit_log（USER、本人、inquiry.export、inquiry、metadata={rows, filter}）', async () => {
    const a = await seedOrg()
    for (let i = 0; i < 25; i++) await seedInquiry(a, { status: 'NEW', minutesAgo: i + 1 })
    await seedInquiry(a, { status: 'IN_PROGRESS' })
    const r = await exportInquiriesCsv(t.db, a.owner, { status: 'NEW' }, { reverified: true })
    expect(r.rows).toBe(25)
    expect(parseCsv(r.csv).filter((c) => c.length > 1)).toHaveLength(26)
    const logs = await auditOf(a.tenantId, 'inquiry.export')
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({ actor_type: 'USER', actor_id: a.ownerId, action: 'inquiry.export', target_type: 'inquiry' })
    const meta = logs[0]!.metadata as { rows: number; filter: Record<string, unknown> }
    expect(meta.rows).toBe(25)
    expect(meta.filter).toMatchObject({ status: 'NEW' })
    // 元数据里不放买家个人数据
    expect(JSON.stringify(meta)).not.toContain('john@buyer.example')
  })

  it('非法筛选：invalid_input，不写审计', async () => {
    const a = await seedOrg()
    await expectAppError(exportInquiriesCsv(t.db, a.owner, { status: 'BOGUS' } as never, { reverified: true }), 'invalid_input')
    expect(await auditOf(a.tenantId, 'inquiry.export')).toHaveLength(0)
  })

  it('没有询盘：只有表头，rows=0，仍写审计', async () => {
    const a = await seedOrg()
    const r = await exportInquiriesCsv(t.db, a.owner, {}, { reverified: true })
    expect(r.rows).toBe(0)
    expect(r.csv.split(/\r?\n/).filter((l: string) => l !== '')).toEqual([CSV_HEADER])
    expect(await auditOf(a.tenantId, 'inquiry.export')).toHaveLength(1)
  })
})

// ---------------------------------------------------------------- 8. listAssignableMembers

describe('A8 listAssignableMembers', () => {
  it('只列本租户 ACTIVE 且有 inquiry.reply 写权限的成员，按显示名排序', async () => {
    const a = await seedOrg({ ownerName: 'Dora' })
    const b = await seedOrg({ ownerName: 'Bella' })
    const admin = await addMember(a, 'ADMIN', { name: 'Bob' })
    const sales = await addMember(a, 'SALES', { name: 'Carol' })
    await addMember(a, 'SALES', { name: 'Aaron', suspended: true })
    await addMember(a, 'VIEWER', { name: 'Abe' })
    await addMember(a, 'FINANCE', { name: 'Ann' })
    await addMember(a, 'EDITOR', { name: 'Al' })
    await addMember(b, 'SALES', { name: 'Ava' })
    const r = await listAssignableMembers(t.db, a.owner)
    expect(r).toEqual([
      { userId: admin.userId, displayName: 'Bob', role: 'ADMIN' },
      { userId: sales.userId, displayName: 'Carol', role: 'SALES' },
      { userId: a.ownerId, displayName: 'Dora', role: 'OWNER' },
    ])
    void b
  })
})

// ---------------------------------------------------------------- 9. countUnrepliedInquiries

describe('A9 countUnrepliedInquiries', () => {
  it('只数 NEW 且非测试的询盘', async () => {
    const a = await seedOrg()
    await seedInquiry(a, { status: 'NEW' })
    await seedInquiry(a, { status: 'NEW' })
    await seedInquiry(a, { status: 'NEW', isTest: true })
    await seedInquiry(a, { status: 'IN_PROGRESS' })
    await seedInquiry(a, { status: 'SPAM' })
    await seedInquiry(a, { status: 'WON' })
    expect(await countUnrepliedInquiries(t.db, a.owner)).toBe(2)
    expect(await countUnrepliedInquiries(t.db, await addMember(a, 'VIEWER'))).toBe(2)
  })

  it('改状态后计数随之变化', async () => {
    const a = await seedOrg()
    const inq = await seedInquiry(a)
    expect(await countUnrepliedInquiries(t.db, a.owner)).toBe(1)
    await changeInquiryStatus(t.db, a.owner, inq, 'IN_PROGRESS')
    expect(await countUnrepliedInquiries(t.db, a.owner)).toBe(0)
  })
})

// ---------------------------------------------------------------- 跨租户

describe('跨租户', () => {
  it('B 的会话读不到、改不动 A 的询盘；A 的数据不变', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    const aSales = await addMember(a, 'SALES')
    const bSales = await addMember(b, 'SALES')
    const aInq = await seedInquiry(a, { tags: ['a-tag'], assignee: aSales.userId, name: 'A-ONLY-BUYER' })
    await seedEvent(a, aInq, 'NOTE', new Date(), { text: 'a note' })
    const before = await inquiryRow(aInq)

    expect(await getInquiry(t.db, b.owner, aInq)).toBeNull()
    const bl = await listInquiries(t.db, b.owner, {})
    expect(ids(bl)).not.toContain(aInq)
    expect(bl.total).toBe(0)
    expect(await countUnrepliedInquiries(t.db, b.owner)).toBe(0)
    expect((await listAssignableMembers(t.db, b.owner)).map((m: { userId: string }) => m.userId)).not.toContain(aSales.userId)

    await expectAppError(changeInquiryStatus(t.db, b.owner, aInq, 'IN_PROGRESS'), 'not_found')
    await expectAppError(changeInquiryStatus(t.db, b.owner, aInq, 'SPAM'), 'not_found')
    await expectAppError(assignInquiry(t.db, b.owner, aInq, bSales.userId), 'not_found')
    await expectAppError(assignInquiry(t.db, b.owner, aInq, null), 'not_found')
    await expectAppError(addInquiryNote(t.db, b.owner, aInq, 'hijack'), 'not_found')
    await expectAppError(setInquiryTags(t.db, b.owner, aInq, ['b-tag']), 'not_found')

    const { csv, rows } = await exportInquiriesCsv(t.db, b.owner, {}, { reverified: true })
    expect(rows).toBe(0)
    expect(csv).not.toContain(aInq)
    expect(csv).not.toContain('A-ONLY-BUYER')

    const after = await inquiryRow(aInq)
    expect(after.status).toBe(before.status)
    expect(after.assignee_id).toBe(aSales.userId)
    expect(after.tags).toEqual(['a-tag'])
    expect(await eventsOf(aInq)).toHaveLength(1)
    // B 的导出审计只记在 B 名下
    expect(await auditOf(a.tenantId, 'inquiry.export')).toHaveLength(0)
    expect(await auditOf(b.tenantId, 'inquiry.export')).toHaveLength(1)
  })

  it('A 的成员不能把 A 的询盘分配给 B 的成员、也不能在备注里提到 B 的成员', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    const bSales = await addMember(b, 'SALES')
    const aInq = await seedInquiry(a)
    await expectAppError(assignInquiry(t.db, a.owner, aInq, bSales.userId), 'invalid_input')
    await expectAppError(addInquiryNote(t.db, a.owner, aInq, 'hi', [bSales.userId]), 'invalid_input')
    expect(await eventsOf(aInq)).toHaveLength(0)
  })

  it('B 用 A 的租户号伪造会话（B 的用户不是 A 的成员）：forbidden', async () => {
    const a = await seedOrg()
    const b = await seedOrg()
    const aInq = await seedInquiry(a)
    const forged: Session = { tenantId: a.tenantId, userId: b.ownerId }
    await expectAppError(getInquiry(t.db, forged, aInq), 'forbidden')
    await expectAppError(changeInquiryStatus(t.db, forged, aInq, 'IN_PROGRESS'), 'forbidden')
    expect((await inquiryRow(aInq)).status).toBe('NEW')
  })
})
