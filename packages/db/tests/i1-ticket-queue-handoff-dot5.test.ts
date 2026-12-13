// I1-02 / A7-02 / I3-02. Explicit queue writes, not automatic routing or a business-day SLA.
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { createEntryDb } from '../src/connect.ts'
import { loadMigrations } from '../src/migrations.ts'
import { createTestDb } from '../src/testing.ts'

const shop = () => ({ tenantId: randomUUID(), userId: randomUUID(), ticket: randomUUID() })
type Shop = ReturnType<typeof shop>

it('普通工单转交、补答和重开：接手不等于首响，旧案结果和每次队列审计可分别回读', async () => {
  const t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const a = shop()
    const b = shop()
    const day = randomUUID()
    const night = randomUUID()
    await t.admin.execInTransaction(`SET LOCAL ROLE app_platform;
     INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
       ('${a.tenantId}','queue-a','Fixture A','甲','MY','lighting','1.0','ACTIVE'),
       ('${b.tenantId}','queue-b','Fixture B','乙','MY','lighting','1.0','ACTIVE');
     INSERT INTO user_account(id,email,display_name) VALUES
       ('${a.userId}','a@example.test','Owner A'), ('${b.userId}','b@example.test','Owner B'),
       ('${day}','day@example.test','Day'), ('${night}','night@example.test','Night');
     INSERT INTO membership(tenant_id,user_id,role) VALUES
       ('${a.tenantId}','${a.userId}','OWNER'), ('${b.tenantId}','${b.userId}','OWNER');
     INSERT INTO staff_account(user_id,role) VALUES ('${day}','SUPPORT'), ('${night}','SUPPORT');`)

    const admin = createEntryDb(t.appDriver, 'admin')
    const ops = createEntryDb(t.appDriver, 'ops')
    const member = ({ tenantId, userId }: Shop) => ({ tenantId, userId, actor: 'MEMBER' }) as const
    const report = (s: Shop, body: string, reopen = false) =>
      admin.asTenant(member(s), async (tx) => {
        const keys = [s.tenantId, s.ticket]
        if (reopen) {
          const change = await tx.query("UPDATE ticket SET status='OPEN' WHERE tenant_id=$1 AND id=$2 AND status='RESOLVED'", keys)
          expect(change.rowCount).toBe(1)
        } else {
          await tx.query(
            `INSERT INTO ticket(tenant_id,id,category,subject,opened_by)
         VALUES ($1,$2,'GENERAL','站点帮助',$3)`,
            [...keys, s.userId],
          )
        }
        await tx.query(
          `INSERT INTO ticket_message(tenant_id,ticket_id,author_type,author_id,body)
        VALUES ($1,$2,'USER',$3,$4)`,
          [...keys, s.userId, body],
        )
      })

    async function readTicket(s: Shop) {
      return admin.asTenant({ ...member(s), readOnly: true }, async (tx) => {
        const { rows } = await tx.query(
          `SELECT status,first_responded_at::text AS first_reply,resolved_at::text AS resolved,
          (SELECT count(*) FROM ticket_message m WHERE m.tenant_id=t.tenant_id AND m.ticket_id=t.id AND m.author_type='STAFF') AS replies
          FROM ticket t WHERE tenant_id=$1 AND id=$2`,
          [s.tenantId, s.ticket],
        )
        expect(rows).toHaveLength(1)
        return rows[0]
      })
    }

    const enqueue = (s: Shop, reason: string) =>
      ops.asPlatform({ tenantId: s.tenantId, staffId: day, reason }, async (tx) => {
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO ops_queue_item(queue,tenant_id,ticket_id,title)
        VALUES ('TICKET',$1,$2,'普通站点帮助') RETURNING id`,
          [s.tenantId, s.ticket],
        )
        if (!rows[0]) throw new Error('Missing queue receipt')
        return rows[0].id
      })
    const queue = (s: Shop) =>
      ops.asPlatform({ tenantId: s.tenantId, staffId: night, reason: '核对工单处置记录' }, async (tx) => {
        const { rows } = await tx.query(
          `SELECT id, status,assignee_id,resolution,resolved_at::text AS resolved,resolved_by
        FROM ops_queue_item WHERE queue='TICKET' AND tenant_id=$1 AND ticket_id=$2 ORDER BY id`,
          [s.tenantId, s.ticket],
        )
        return rows
      })

    await report(a, '如何调整联系入口？')
    await report(b, '如何修改导航？')
    const original = await enqueue(a, '甲店首次入队')
    const other = await enqueue(b, '乙店首次入队')
    const pending = { status: 'OPEN', first_reply: null, resolved: null, replies: 0 }
    const unassigned = (id: string) => ({ id, status: 'OPEN', assignee_id: null, resolution: null, resolved: null, resolved_by: null })
    expect(await readTicket(b)).toStrictEqual(pending)
    expect(await queue(b)).toStrictEqual([unassigned(other)])

    const resolution = '已说明联系入口的调整步骤'
    async function step(staffId: string, reason: string, status: 'IN_PROGRESS' | 'WAITING' | 'RESOLVED') {
      await ops.asPlatform({ staffId, tenantId: a.tenantId, reason }, async (tx) => {
        const result = await tx.query(
          `UPDATE ops_queue_item SET status=$1,assignee_id=$2,resolution=$3
          WHERE id=$4 AND tenant_id=$5 AND ticket_id=$6`,
          [status, staffId, status === 'RESOLVED' ? resolution : null, original, a.tenantId, a.ticket],
        )
        expect(result.rowCount).toBe(1)
        if (status === 'RESOLVED') {
          await tx.query("UPDATE ticket SET status='RESOLVED' WHERE tenant_id=$1 AND id=$2", [a.tenantId, a.ticket])
        }
      })
      if (status !== 'RESOLVED') expect(await queue(a)).toStrictEqual([{ ...unassigned(original), status, assignee_id: staffId }])
    }
    async function reply(staffId: string, body: string) {
      return ops.asPlatform({ staffId, tenantId: a.tenantId, reason: '答复甲店普通工单' }, async (tx) => {
        const { rows } = await tx.query<{ stamp: string }>(
          `INSERT INTO ticket_message(tenant_id,ticket_id,author_type,author_id,body)
         VALUES ($1,$2,'STAFF',$3,$4) RETURNING created_at::text AS stamp`,
          [a.tenantId, a.ticket, staffId, body],
        )
        if (!rows[0]?.stamp) throw new Error('Missing reply timestamp')
        return rows[0].stamp
      })
    }

    await step(day, '日班接手甲店', 'IN_PROGRESS')
    expect(await readTicket(a)).toStrictEqual(pending)
    const first = await reply(day, '请确认调整的是页尾入口。')
    expect(await readTicket(a)).toStrictEqual({ ...pending, first_reply: first, replies: 1 })
    await step(day, '等待页面信息', 'WAITING')
    await admin.asTenant(member(a), async (tx) => {
      await tx.query(
        `INSERT INTO ticket_message(tenant_id,ticket_id,author_type,author_id,body)
       VALUES ($1,$2,'USER',$3,'是页尾入口。')`,
        [a.tenantId, a.ticket, a.userId],
      )
    })
    await step(night, '夜班接手补答', 'IN_PROGRESS')
    await reply(night, '在页尾编辑区更新后预览即可。')
    const answered = { ...pending, first_reply: first, replies: 2 }
    expect(await readTicket(a)).toStrictEqual(answered)
    await step(night, '已解答甲店问题', 'RESOLVED')
    const closed = await queue(a)
    expect(closed).toStrictEqual([{ id: original, status: 'RESOLVED', assignee_id: night, resolution, resolved: expect.any(String), resolved_by: night }])
    expect(await readTicket(a)).toStrictEqual({ ...answered, status: 'RESOLVED', resolved: closed[0]?.resolved })

    // A new queue item, but still the same merchant thread. Do not reopen the closed queue row.
    await report(a, '还想调整页首入口。', true)
    const reopened = await enqueue(a, '甲店追加问题')
    expect(reopened).not.toBe(original)
    expect(await readTicket(a)).toStrictEqual(answered)
    const after = await queue(a)
    expect(after).toHaveLength(2)
    expect(after).toEqual(expect.arrayContaining([...closed, unassigned(reopened)]))
    expect(await readTicket(b)).toStrictEqual(pending)
    expect(await queue(b)).toStrictEqual([unassigned(other)])

    // Compare the seven queue writes, not the number of ticket messages. Timestamps can tie.
    await ops.asPlatform({ staffId: day, reason: '核对两店工单流转' }, async (tx) => {
      const { rows } = await tx.query(
        `SELECT tenant_id,target_id,actor_type,actor_id,staff_id,access_reason,action,metadata
       FROM audit_log WHERE target_type='ops_queue_item' AND tenant_id IN ($1,$2)`,
        [a.tenantId, b.tenantId],
      )
      const audit = (s: Shop, target: string, staff: string, reason: string, from?: string, to?: string) => ({
        tenant_id: s.tenantId,
        target_id: target,
        actor_type: 'STAFF',
        actor_id: staff,
        staff_id: staff,
        access_reason: reason,
        action: from ? 'ops_queue_item.status' : 'ops_queue_item.insert',
        metadata: from ? { from, to } : { status: 'OPEN' },
      })
      expect(rows).toHaveLength(7)
      expect(rows).toEqual(
        expect.arrayContaining([
          audit(a, original, day, '甲店首次入队'),
          audit(b, other, day, '乙店首次入队'),
          audit(a, original, day, '日班接手甲店', 'OPEN', 'IN_PROGRESS'),
          audit(a, original, day, '等待页面信息', 'IN_PROGRESS', 'WAITING'),
          audit(a, original, night, '夜班接手补答', 'WAITING', 'IN_PROGRESS'),
          audit(a, original, night, '已解答甲店问题', 'IN_PROGRESS', 'RESOLVED'),
          audit(a, reopened, day, '甲店追加问题'),
        ]),
      )
    })
  } finally {
    await t.close()
  }
}, 120_000)
