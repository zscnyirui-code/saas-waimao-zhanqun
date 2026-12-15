// A7-02 (A7-TICKET-FIRST-DUE-PG):
// 平台侧为 GENERAL / SITE 普通工单按显式起算点、时区与工作日历计算 1 个工作日的首次响应期限并写库，
// 商户按原工单编号 GET /api/support/tickets/[ticketId]/status 读回；重放、转交、回信不重置期限或实际首响；
// 无日历保留空值（不默认 +24h、不猜线上政策、不回填历史空值），商户不可指定期限，特殊工单不适用。
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { assignOrdinaryTicketFirstResponseDueInDb, type TicketWorkingCalendar } from '@platform/db-repositories'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '../src/app/api/support/tickets/[ticketId]/status/route'
import { POST } from '../src/app/api/support/tickets/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const origin = 'https://merchant.example.test'
const ticketsUrl = `${origin}/api/support/tickets`

const submitTicket = (body: Record<string, unknown>) =>
  POST(
    new Request(ticketsUrl, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

const readTicketStatus = (ticketId: string) =>
  GET(new Request(`${ticketsUrl}/${ticketId}/status`), {
    params: Promise.resolve({ ticketId }),
  })

let t: TestDb
let tenantId: string
let ownerId: string
let dayStaffId: string
let nightStaffId: string
let legacyNullTicketId: string

beforeAll(async () => {
  t = await createTestDb()
  tenantId = randomUUID()
  ownerId = randomUUID()
  dayStaffId = randomUUID()
  nightStaffId = randomUUID()
  legacyNullTicketId = randomUUID()

  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
       VALUES ($1,$2,'Ticket SLA Co','工单时效示例','VN','lighting','1.0','ACTIVE')`,
      [tenantId, 'a7-due-' + tenantId.slice(0, 12)],
    )
    await tx.query(
      `INSERT INTO user_account(id,email,display_name) VALUES
       ($1,'owner-sla@example.test','Owner'),
       ($2,'day-sla@example.test','Day Staff'),
       ($3,'night-sla@example.test','Night Staff')`,
      [ownerId, dayStaffId, nightStaffId],
    )
    await tx.query(`INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,'OWNER','ACTIVE')`, [tenantId, ownerId])
    await tx.query(`INSERT INTO staff_account(user_id,role) VALUES ($1,'SUPPORT'),($2,'SUPPORT')`, [dayStaffId, nightStaffId])
    // 历史空值普通工单：平台仅为目标工单写期限，绝不扫描或回填历史空值行
    await tx.query(
      `INSERT INTO ticket(id,tenant_id,category,priority,subject,source,opened_by,first_response_due_at,first_responded_at)
       VALUES ($1,$2,'GENERAL','NORMAL','Legacy ticket without SLA','ADMIN',$3,NULL,NULL)`,
      [legacyNullTicketId, tenantId, ownerId],
    )
  })
}, 120_000)

afterAll(async () => {
  await t?.close()
}, 30_000)

beforeEach(() => {
  currentSession.mockReset().mockResolvedValue({ tenantId, userId: ownerId })
  getDb.mockReset().mockResolvedValue(t.db)
})

const opsDb = () => t.db
const adminDb = () => t.db

describe('A7-TICKET-FIRST-DUE-PG 按工作日历为普通工单写入首次响应期限', () => {
  it('跨周末、法定休息日与调休补班日计算 1 个工作日期限，并按原编号经 GET 读回，同时保持历史空值行不变', async () => {
    // 1. GENERAL 工单：跨普通周末（周五 15:30+08 -> 下周一 15:30+08）
    const createWeekendRes = await submitTicket({
      category: 'GENERAL',
      priority: 'NORMAL',
      subject: '询问发票抬头说明',
      body: '请问平台账单抬头在哪里核对？',
      idempotencyKey: 'a7-due-weekend-1',
    })
    expect(createWeekendRes.status).toBe(201)
    const weekendTicket = (await createWeekendRes.json()) as { id: string; status: string }

    // 平台未赋期限前 GET 返回 null
    expect(await (await readTicketStatus(weekendTicket.id)).json()).toEqual({
      status: 'OPEN',
      firstResponseDueAt: null,
      firstRespondedAt: null,
    })

    const shanghaiCalendar: TicketWorkingCalendar = {
      timeZone: 'Asia/Shanghai',
      holidays: ['2026-05-01', '2026-05-04'],
      makeupWorkdays: ['2026-05-03'],
    }

    const assignedWeekend = await opsDb().asPlatform({ staffId: dayStaffId, tenantId, reason: '为新入队普通咨询工单计算首响期限' }, (tx) =>
      assignOrdinaryTicketFirstResponseDueInDb(tx, {
        tenantId,
        ticketId: weekendTicket.id,
        startedAt: '2026-05-08T15:30:00+08:00', // 周五
        calendar: shanghaiCalendar,
      }),
    )
    expect(assignedWeekend).toEqual({
      ticketId: weekendTicket.id,
      category: 'GENERAL',
      firstResponseDueAt: '2026-05-11T07:30:00.000Z', // 周一 15:30+08:00
      firstRespondedAt: null,
      changed: true,
    })
    expect(await (await readTicketStatus(weekendTicket.id)).json()).toEqual({
      status: 'OPEN',
      firstResponseDueAt: '2026-05-11T07:30:00.000Z',
      firstRespondedAt: null,
    })

    // 2. SITE 工单：跨休息日 + 周末调休补班（周四 04-30 14:15+08 -> 跳过周五 05-01 假期与周六 05-02 -> 落在周日 05-03 调休补班 14:15+08）
    const createMakeupRes = await submitTicket({
      category: 'SITE',
      priority: 'HIGH',
      subject: '首页轮播图切换咨询',
      body: '移动端第二张横幅如何隐藏？',
      idempotencyKey: 'a7-due-makeup-1',
    })
    expect(createMakeupRes.status).toBe(201)
    const makeupTicket = (await createMakeupRes.json()) as { id: string; status: string }

    const assignedMakeup = await opsDb().asPlatform({ staffId: dayStaffId, tenantId, reason: '为网站类普通工单按调休日历写入首响期限' }, (tx) =>
      assignOrdinaryTicketFirstResponseDueInDb(tx, {
        tenantId,
        ticketId: makeupTicket.id,
        startedAt: '2026-04-30T14:15:00+08:00',
        calendar: shanghaiCalendar,
      }),
    )
    expect(assignedMakeup).toEqual({
      ticketId: makeupTicket.id,
      category: 'SITE',
      firstResponseDueAt: '2026-05-03T06:15:00.000Z', // 周日调休工作日 14:15+08:00
      firstRespondedAt: null,
      changed: true,
    })
    expect(await (await readTicketStatus(makeupTicket.id)).json()).toEqual({
      status: 'OPEN',
      firstResponseDueAt: '2026-05-03T06:15:00.000Z',
      firstRespondedAt: null,
    })

    // 3. 起算点本身落在非工作日（周六 2026-05-09 11:00+07 河内时区，周一 2026-05-11 休息日，周二 2026-05-12 为首个工作日）：
    // 给予首个工作日完整 1 个工作日（至周二日终 24:00+07 = 周三 00:00+07 = 2026-05-12T17:00:00.000Z）
    const createHolidayOpenRes = await submitTicket({
      category: 'GENERAL',
      priority: 'LOW',
      subject: '非工作日留言咨询',
      body: '周末提交一条一般问题。',
      idempotencyKey: 'a7-due-nonworkday-open-1',
    })
    expect(createHolidayOpenRes.status).toBe(201)
    const nonWorkdayTicket = (await createHolidayOpenRes.json()) as { id: string; status: string }

    const assignedNonWorkday = await opsDb().asPlatform({ staffId: dayStaffId, tenantId, reason: '为周末开启的普通工单计算首个完整工作日期限' }, (tx) =>
      assignOrdinaryTicketFirstResponseDueInDb(tx, {
        tenantId,
        ticketId: nonWorkdayTicket.id,
        startedAt: '2026-05-09T11:00:00+07:00',
        calendar: {
          timeZone: 'Asia/Ho_Chi_Minh',
          holidays: ['2026-05-11'],
        },
      }),
    )
    expect(assignedNonWorkday.firstResponseDueAt).toBe('2026-05-12T17:00:00.000Z')
    expect(await (await readTicketStatus(nonWorkdayTicket.id)).json()).toEqual({
      status: 'OPEN',
      firstResponseDueAt: '2026-05-12T17:00:00.000Z',
      firstRespondedAt: null,
    })

    // 历史空值工单保持 NULL，绝不被顺带回填
    expect(await (await readTicketStatus(legacyNullTicketId)).json()).toEqual({
      status: 'OPEN',
      firstResponseDueAt: null,
      firstRespondedAt: null,
    })
  })

  it('无日历时保留空值（不默认加 24 小时、不猜线上策略）', async () => {
    const createRes = await submitTicket({
      category: 'SITE',
      priority: 'NORMAL',
      subject: '未配置工作日历时的普通工单',
      body: '无日历参数调用应保留 NULL。',
      idempotencyKey: 'a7-due-no-calendar-1',
    })
    expect(createRes.status).toBe(201)
    const ticket = (await createRes.json()) as { id: string }

    for (const calendar of [undefined, null] as const) {
      const result = await opsDb().asPlatform({ staffId: dayStaffId, tenantId, reason: '无工作日历入队时不猜测期限' }, (tx) =>
        assignOrdinaryTicketFirstResponseDueInDb(tx, {
          tenantId,
          ticketId: ticket.id,
          startedAt: '2026-05-06T09:00:00Z',
          calendar,
        }),
      )
      expect(result).toEqual({
        ticketId: ticket.id,
        category: 'SITE',
        firstResponseDueAt: null,
        firstRespondedAt: null,
        changed: false,
      })
    }

    expect(await (await readTicketStatus(ticket.id)).json()).toEqual({
      status: 'OPEN',
      firstResponseDueAt: null,
      firstRespondedAt: null,
    })
  })

  it('幂等重放、客服转交与多次往来回信均不重置已写期限或首次响应时间', async () => {
    const payload = {
      category: 'GENERAL',
      priority: 'NORMAL',
      subject: '重放与转交稳定性校验',
      body: '验证重放、转交、员工首响与追问不重置期限。',
      idempotencyKey: 'a7-due-immutability-1',
    }
    const createRes = await submitTicket(payload)
    expect(createRes.status).toBe(201)
    const ticket = (await createRes.json()) as { id: string }

    const expectedDueIso = '2026-05-07T02:00:00.000Z' // 2026-05-06 10:00+08 -> 2026-05-07 10:00+08
    const firstAssign = await opsDb().asPlatform({ staffId: dayStaffId, tenantId, reason: '首次计算并写入普通工单首响期限' }, (tx) =>
      assignOrdinaryTicketFirstResponseDueInDb(tx, {
        tenantId,
        ticketId: ticket.id,
        startedAt: '2026-05-06T10:00:00+08:00',
        calendar: { timeZone: 'Asia/Shanghai' },
      }),
    )
    expect(firstAssign.changed).toBe(true)
    expect(firstAssign.firstResponseDueAt).toBe(expectedDueIso)

    // 1. 商户同幂等键重放 POST：返回 200，不重置期限
    const replayPost = await submitTicket(payload)
    expect(replayPost.status).toBe(200)

    // 2. 平台重放期限计算（即使传入更晚的起算点）：changed=false，不重写行版本或覆盖期限
    const stampBeforeReplay = await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query<{ stamp: string; updated: string }>('SELECT xmin::text AS stamp, updated_at::text AS updated FROM ticket WHERE id=$1', [ticket.id])
      ).rows[0]
    })
    const replayAssign = await opsDb().asPlatform({ staffId: nightStaffId, tenantId, reason: '队列重放时不覆盖既有首响期限' }, (tx) =>
      assignOrdinaryTicketFirstResponseDueInDb(tx, {
        tenantId,
        ticketId: ticket.id,
        startedAt: '2026-05-08T16:00:00+08:00',
        calendar: { timeZone: 'Asia/Shanghai' },
      }),
    )
    expect(replayAssign).toEqual({
      ticketId: ticket.id,
      category: 'GENERAL',
      firstResponseDueAt: expectedDueIso,
      firstRespondedAt: null,
      changed: false,
    })
    const stampAfterReplay = await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query<{ stamp: string; updated: string }>('SELECT xmin::text AS stamp, updated_at::text AS updated FROM ticket WHERE id=$1', [ticket.id])
      ).rows[0]
    })
    expect(stampAfterReplay).toStrictEqual(stampBeforeReplay)

    // 3. 平台转交客服（dayStaff -> nightStaff）：不改期限，也不算首响
    await opsDb().asPlatform({ staffId: dayStaffId, tenantId, reason: '白班转交晚班继续跟进' }, async (tx) => {
      const queued = await tx.query<{ id: string }>(
        `INSERT INTO ops_queue_item(queue,tenant_id,ticket_id,title) VALUES ('TICKET',$1,$2,'转交测试') RETURNING id`,
        [tenantId, ticket.id],
      )
      await tx.query(`UPDATE ops_queue_item SET status='IN_PROGRESS', assignee_id=$1 WHERE id=$2`, [nightStaffId, queued.rows[0]?.id])
      await tx.query(`UPDATE ticket SET assignee_id=$1 WHERE tenant_id=$2 AND id=$3`, [nightStaffId, tenantId, ticket.id])
    })
    expect(await (await readTicketStatus(ticket.id)).json()).toEqual({
      status: 'OPEN',
      firstResponseDueAt: expectedDueIso,
      firstRespondedAt: null,
    })

    // 4. 第一次员工回信盖上 first_responded_at，期限保持不变；后续商户追问、第二次员工回信与再次重放均不改变两者
    const firstReplyIso = '2026-05-06T06:45:00.000Z'
    await opsDb().asPlatform({ staffId: nightStaffId, tenantId, reason: '首次回复商户普通工单' }, async (tx) => {
      await tx.query(
        `INSERT INTO ticket_message(tenant_id,ticket_id,author_type,author_id,body,created_at)
         VALUES ($1,$2,'STAFF',$3,'您好，已为您核实路径。',$4::timestamptz)`,
        [tenantId, ticket.id, nightStaffId, firstReplyIso],
      )
      await tx.query(`UPDATE ticket SET status='WAITING_CUSTOMER' WHERE tenant_id=$1 AND id=$2`, [tenantId, ticket.id])
    })
    expect(await (await readTicketStatus(ticket.id)).json()).toEqual({
      status: 'WAITING_CUSTOMER',
      firstResponseDueAt: expectedDueIso,
      firstRespondedAt: firstReplyIso,
    })

    await adminDb().asTenant({ tenantId, userId: ownerId, actor: 'MEMBER' }, async (tx) => {
      await tx.query(`INSERT INTO ticket_message(tenant_id,ticket_id,author_type,author_id,body) VALUES ($1,$2,'USER',$3,'收到，再确认一个细节')`, [
        tenantId,
        ticket.id,
        ownerId,
      ])
    })
    await opsDb().asPlatform({ staffId: dayStaffId, tenantId, reason: '补充二次答复' }, async (tx) => {
      await tx.query(
        `INSERT INTO ticket_message(tenant_id,ticket_id,author_type,author_id,body,created_at)
         VALUES ($1,$2,'STAFF',$3,'补充说明如下。','2026-05-06T09:10:00.000Z'::timestamptz)`,
        [tenantId, ticket.id, dayStaffId],
      )
    })
    const postReplyReplay = await opsDb().asPlatform({ staffId: dayStaffId, tenantId, reason: '回信后再次重放期限任务核对幂等' }, (tx) =>
      assignOrdinaryTicketFirstResponseDueInDb(tx, {
        tenantId,
        ticketId: ticket.id,
        startedAt: '2026-05-09T10:00:00+08:00',
        calendar: { timeZone: 'Asia/Shanghai' },
      }),
    )
    expect(postReplyReplay).toEqual({
      ticketId: ticket.id,
      category: 'GENERAL',
      firstResponseDueAt: expectedDueIso,
      firstRespondedAt: firstReplyIso,
      changed: false,
    })
    expect(await (await readTicketStatus(ticket.id)).json()).toEqual({
      status: 'WAITING_CUSTOMER',
      firstResponseDueAt: expectedDueIso,
      firstRespondedAt: firstReplyIso,
    })
  })

  it('禁止商户指定期限、拒绝成员角色调用，并拒绝非 GENERAL/SITE 特殊工单及非法日历参数', async () => {
    // 1. 商户 POST 携带 firstResponseDueAt / first_response_due_at 一律 400 拒绝
    const badMerchantPost1 = await submitTicket({
      category: 'GENERAL',
      subject: '尝试自定首响期限',
      body: '商户不能指定期限',
      idempotencyKey: 'a7-due-merchant-forbid-1',
      firstResponseDueAt: '2026-05-10T00:00:00Z',
    })
    expect(badMerchantPost1.status).toBe(400)

    const badMerchantPost2 = await submitTicket({
      category: 'SITE',
      subject: '尝试自定下划线期限字段',
      body: '商户不能指定期限',
      idempotencyKey: 'a7-due-merchant-forbid-2',
      first_response_due_at: '2026-05-10T00:00:00Z',
    })
    expect(badMerchantPost2.status).toBe(400)

    // 2. 成员事务（app_user）调用平台写期限函数被拒绝（forbidden）
    await expect(
      adminDb().asTenant({ tenantId, userId: ownerId, actor: 'MEMBER' }, (tx) =>
        assignOrdinaryTicketFirstResponseDueInDb(tx, {
          tenantId,
          ticketId: legacyNullTicketId,
          startedAt: '2026-05-06T09:00:00Z',
          calendar: { timeZone: 'Asia/Shanghai' },
        }),
      ),
    ).rejects.toMatchObject({ code: 'forbidden' })

    // 3. 特殊工单（BILLING_DISPUTE / DATA_SUBJECT_REQUEST / ACCOUNT_RECOVERY）被拒绝且保留空值
    const specialId = randomUUID()
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO ticket(id,tenant_id,category,priority,subject,source,opened_by)
         VALUES ($1,$2,'BILLING_DISPUTE','HIGH','账单核对争议','ADMIN',$3)`,
        [specialId, tenantId, ownerId],
      )
    })
    await expect(
      opsDb().asPlatform({ staffId: dayStaffId, tenantId, reason: '特殊工单不走普通首响日历' }, (tx) =>
        assignOrdinaryTicketFirstResponseDueInDb(tx, {
          tenantId,
          ticketId: specialId,
          startedAt: '2026-05-06T09:00:00Z',
          calendar: { timeZone: 'Asia/Shanghai' },
        }),
      ),
    ).rejects.toMatchObject({ code: 'precondition_failed' })

    expect(await (await readTicketStatus(specialId)).json()).toEqual({
      status: 'OPEN',
      firstResponseDueAt: null,
      firstRespondedAt: null,
    })

    // 4. 跨租户/不存在工单返回 not_found；非法时区、非法日期、休息日与调休日重叠返回 invalid_input
    await expect(
      opsDb().asPlatform({ staffId: dayStaffId, tenantId, reason: '核对不存在工单报错' }, (tx) =>
        assignOrdinaryTicketFirstResponseDueInDb(tx, {
          tenantId,
          ticketId: randomUUID(),
          startedAt: '2026-05-06T09:00:00Z',
          calendar: { timeZone: 'Asia/Shanghai' },
        }),
      ),
    ).rejects.toMatchObject({ code: 'not_found' })

    for (const badInput of [
      { startedAt: 'not-a-timestamp', calendar: { timeZone: 'Asia/Shanghai' } },
      { startedAt: '2026-05-06T09:00:00Z', calendar: { timeZone: 'Invalid/No_Such_Zone' } },
      { startedAt: '2026-05-06T09:00:00Z', calendar: { timeZone: 'Asia/Shanghai', holidays: ['2026-02-30'] } },
      {
        startedAt: '2026-05-06T09:00:00Z',
        calendar: { timeZone: 'Asia/Shanghai', holidays: ['2026-05-03'], makeupWorkdays: ['2026-05-03'] },
      },
      { startedAt: '2026-05-06T09:00:00Z', calendar: { timeZone: 'Asia/Shanghai', workingWeekdays: [] } },
    ]) {
      await expect(
        opsDb().asPlatform({ staffId: dayStaffId, tenantId, reason: '校验非法日历参数' }, (tx) =>
          assignOrdinaryTicketFirstResponseDueInDb(tx, {
            tenantId,
            ticketId: legacyNullTicketId,
            ...badInput,
          }),
        ),
      ).rejects.toMatchObject({ code: 'invalid_input' })
    }
  })
})
