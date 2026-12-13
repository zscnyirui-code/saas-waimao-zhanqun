import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from '../src/app/api/notifications/quiet-hours/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
const id = (i: number) => `a6040011-0000-4000-8000-${String(i).padStart(12, '0')}`
const [tenant, other, user, colleague, suspended] = [id(1), id(2), id(3), id(4), id(5)] as const
const origin = 'https://admin.example.test'
let fixture: TestDb
const send = (input: unknown, from: string | null = origin) =>
  POST(
    new Request(`${origin}/api/notifications/quiet-hours`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(from === null ? {} : { Origin: from }) },
      body: JSON.stringify(input),
    }),
  )
const pair = { startHour: 22, endHour: 7 }
const clear = { startHour: null, endHour: null }
async function prefs(tenantId = tenant, userId = user) {
  return (
    await fixture.db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ event_type: string; user_id: string | null; channels: string[] | null; digest: boolean | null; s: number | null; e: number | null }>(
        'SELECT event_type,user_id,channels,digest,quiet_start_minute AS s,quiet_end_minute AS e FROM notification_pref ORDER BY user_id NULLS FIRST,event_type',
      ),
    )
  ).rows
}
async function audits() {
  return (
    await fixture.db.asTenant({ tenantId: tenant, userId: colleague, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ actor_type: string; actor_id: string; metadata: unknown }>(
        "SELECT actor_type,actor_id,metadata FROM audit_log WHERE tenant_id=$1 AND action='notification.quiet_hours_updated' ORDER BY created_at,id",
        [tenant],
      ),
    )
  ).rows
}
beforeAll(async () => {
  fixture = await createTestDb()
  await fixture.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
      ('${tenant}','quiet-hour-a','Demo A','示例甲','SG','lighting','1.0'),('${other}','quiet-hour-b','Demo B','示例乙','SG','lighting','1.0');
    INSERT INTO user_account(id,email,display_name) VALUES
      ('${user}','quiet-viewer@example.test','Viewer'),('${colleague}','quiet-owner@example.test','Owner'),('${suspended}','quiet-inactive@example.test','Inactive');
    INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES
      ('${tenant}','${user}','VIEWER','ACTIVE',null),('${tenant}','${colleague}','OWNER','ACTIVE',null),('${tenant}','${suspended}','SALES','SUSPENDED',now()),
      ('${other}','${user}','VIEWER','ACTIVE',null);
    RESET ROLE;
  `)
}, 120000)
afterAll(async () => {
  await fixture?.close()
})
beforeEach(async () => {
  currentSession.mockReset().mockResolvedValue({ tenantId: tenant, userId: user })
  getDb.mockReset().mockResolvedValue(fixture.db)
  await fixture.admin.exec(`SET ROLE app_platform; DELETE FROM notification_pref WHERE tenant_id IN ('${tenant}','${other}'); RESET ROLE;`)
})

describe('A6-04 personal quiet hours for the authenticated member', () => {
  it('以普通只读成员身份设置、重复保存再清除跨夜时段；按真实变化审计一次，最后不残留空行', async () => {
    const before = (await audits()).length
    for (const input of [pair, pair]) {
      const response = await send(input)
      expect(response.status).toBe(200)
      expect(response.headers.get('Cache-Control')).toBe('private, no-store')
      expect(await response.json()).toEqual(input)
    }
    expect(await prefs()).toEqual([{ event_type: '*', user_id: user, channels: null, digest: null, s: 1320, e: 420 }])
    expect((await audits()).length).toBe(before + 1)
    for (const input of [clear, clear]) {
      const response = await send(input)
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual(clear)
    }
    expect(await prefs()).toEqual([])
    const rows = await audits()
    expect(rows.length).toBe(before + 2)
    expect(rows.slice(before).map((r) => [r.actor_type, r.actor_id])).toEqual([
      ['USER', user],
      ['USER', user],
    ])
    expect(JSON.stringify(rows.slice(before))).not.toContain('@example.test')
  })
  it('保留空渠道、显式关闭摘要；另一个事件、租户默认、同事及另一租户的行不变', async () => {
    await fixture.admin.exec(`SET ROLE app_platform;
      INSERT INTO notification_pref(tenant_id,user_id,event_type,channels,digest,quiet_start_minute,quiet_end_minute) VALUES
        ('${tenant}','${user}','*','{}',false,60,120),
        ('${tenant}','${user}','inquiry.created','{EMAIL}',true,null,null),
        ('${tenant}',null,'*','{EMAIL}',true,0,60),
        ('${tenant}','${colleague}','*',null,null,180,240),
        ('${other}','${user}','*',null,null,300,360); RESET ROLE;`)
    const myRows = await prefs()
    const others = await prefs(tenant, colleague)
    const otherTenant = await prefs(other, user)
    for (const input of [{ startHour: 0, endHour: 23 }, clear]) {
      const response = await send(input)
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual(input)
      expect(await prefs()).toEqual(
        myRows.map((row) =>
          row.user_id === user && row.event_type === '*'
            ? { ...row, s: input.startHour === null ? null : input.startHour * 60, e: input.endHour === null ? null : input.endHour * 60 }
            : row,
        ),
      )
      expect(await prefs(tenant, colleague)).toEqual(others)
      expect(await prefs(other, user)).toEqual(otherTenant)
    }
  })
  it('双空是唯一清空方式；拒绝缺值、相同时间、越界、非整数和附带成员或租户选择器', async () => {
    const before = (await audits()).length
    for (const input of [
      null,
      [],
      {},
      { startHour: 22 },
      { ...pair, endHour: null },
      { ...pair, startHour: null },
      { startHour: 0, endHour: 0 },
      { ...pair, endHour: 24 },
      { ...pair, startHour: -1 },
      { ...pair, startHour: 1.5 },
      { ...pair, endHour: '7' },
      { ...pair, userId: colleague },
      { ...pair, tenantId: other },
    ]) {
      const response = await send(input)
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ code: 'invalid_input' })
      expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    }
    expect(await prefs()).toEqual([])
    expect((await audits()).length).toBe(before)
  })
  it('未登录、无来源、外站、暂停成员均不能保存', async () => {
    for (const site of [null, 'https://elsewhere.example.test']) expect((await send(pair, site)).status).toBe(403)
    currentSession.mockResolvedValue(null)
    expect((await send(pair)).status).toBe(401)
    currentSession.mockResolvedValue({ tenantId: tenant, userId: suspended })
    expect((await send(pair)).status).toBe(403)
    currentSession.mockResolvedValue({ tenantId: other, userId: colleague })
    expect((await send(pair)).status).toBe(403)
  })
  it('数据库出错时不回显连接细节，仍禁止共享缓存', async () => {
    getDb.mockRejectedValue(new Error('synthetic private database detail'))
    const response = await send(pair)
    expect(response.status).toBe(503)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await response.json()).toEqual({ code: 'external_unavailable' })
  })
})
