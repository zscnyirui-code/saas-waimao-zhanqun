// D4-03 / D2-03 / D2-08：同一联系人最近 20 条可见询盘。状态调整是已提交的夹具，不代替收件箱写流程。
import { createTestDb } from '@platform/db/testing'
import { listContactInquiryHistoryInDb } from '@platform/db-repositories/contact-inquiry-history'
import { expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const id = (n: number) => 'd4030000-0000-4000-8000-' + String(n).padStart(12, '0')
const tenant = id(1),
  seller = id(2),
  colleague = id(3),
  viewer = id(4),
  buyer = id(5),
  anchor = id(6)
const item = (n: number) => ({
  id: id(100 + n),
  status: 'NEW',
  channel: 'EMAIL',
  receivedAtIso: new Date(Date.UTC(2031, 5, 1, 0, 0, 30 - n)).toISOString(),
})
const run = (start: number, count: number) => Array.from({ length: count }, (_, i) => item(start + i))

it('联系人历史中的询盘变成垃圾后，两种可见范围各补一条；锚点也变成垃圾后不再返回历史', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const db = createEntryDb(fixture.appDriver, 'admin')
    const history = (user: string, start = anchor) => listContactInquiryHistoryInDb(db, tenant, user, start)
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status,sales_sees_own_inquiries_only)
        VALUES ($1,'history-refill','Fixture','示例','MY','lighting','1.0','ACTIVE',true)`,
        [tenant],
      )
      for (const [user, role] of [
        [seller, 'SALES'],
        [colleague, 'SALES'],
        [viewer, 'VIEWER'],
      ] as const) {
        await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Fixture')", [user, user + '@example.test'])
        await tx.query('INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,$3)', [tenant, user, role])
      }
      await tx.query("INSERT INTO contact(id,tenant_id,name,email) VALUES ($1,$2,'Buyer','buyer@example.test')", [buyer, tenant])
      // 锚点比所有候选项新；下一条归同事。插入顺序与接收时间降序相反。
      await tx.query(
        `INSERT INTO inquiry(id,tenant_id,contact_id,assignee_id,channel,status,received_at,message,buyer_email)
        VALUES ($1,$2,$3,$4,'WEB_FORM','NEW','2031-06-01T00:01:00Z','Fixture anchor','buyer@example.test')`,
        [anchor, tenant, buyer, seller],
      )
      await tx.query(
        `INSERT INTO inquiry(id,tenant_id,contact_id,assignee_id,channel,status,received_at,message,buyer_email)
        SELECT ('d4030000-0000-4000-8000-' || lpad((100+n)::text,12,'0'))::uuid, $1, $2,
               CASE WHEN n=0 THEN $3::uuid ELSE $4::uuid END, 'EMAIL', 'NEW',
               timestamptz '2031-06-01T00:00:30Z' - n * interval '1 second', 'Fixture detail','buyer@example.test'
          FROM generate_series(22,0,-1) n`,
        [tenant, buyer, colleague, seller],
      )
    })
    const versions = () =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET TRANSACTION READ ONLY')
        await tx.query('SET LOCAL ROLE app_platform')
        return (
          await tx.query(`SELECT ARRAY(SELECT concat(id,':',xmin::text) FROM inquiry ORDER BY id) AS inquiries,
        ARRAY(SELECT concat(id,':',xmin::text) FROM contact ORDER BY id) AS contacts,
        ARRAY(SELECT concat(id,':',xmin::text) FROM audit_log ORDER BY id) AS audits`)
        ).rows
      })
    const markSpam = (target: string) =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        const result = await tx.query("UPDATE inquiry SET status='SPAM' WHERE tenant_id=$1 AND id=$2 AND status='NEW' RETURNING id", [tenant, target])
        expect(result.rows).toStrictEqual([{ id: target }])
      })

    const initial = await versions()
    expect(await history(seller)).toStrictEqual(run(1, 20))
    expect(await history(viewer)).toStrictEqual(run(0, 20))
    expect(await versions()).toStrictEqual(initial)

    await markSpam(item(4).id)
    const changed = await versions()
    // 销售仅本人分配，补到第 21 号；只读角色有全队范围，补到第 20 号。均只投影四个公开摘要字段。
    const own = [...run(1, 3), ...run(5, 17)]
    const team = [...run(0, 4), ...run(5, 16)]
    expect(await history(seller)).toStrictEqual(own)
    expect(await history(viewer)).toStrictEqual(team)
    for (const user of [seller, viewer]) expect(await history(user, item(4).id)).toStrictEqual([])
    expect(await versions()).toStrictEqual(changed)

    await markSpam(anchor)
    const retired = await versions()
    for (const user of [seller, viewer]) expect(await history(user)).toStrictEqual([])
    // 改用同一联系人的窗口外条目作锚点，仍能读到刚补齐的窗口，原锚点不能再作为候选回流。
    expect(await history(seller, item(22).id)).toStrictEqual(own)
    expect(await history(viewer, item(22).id)).toStrictEqual(team)
    expect(await versions()).toStrictEqual(retired)
  } finally {
    await fixture.close()
  }
}, 120_000)
