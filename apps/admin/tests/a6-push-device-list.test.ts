import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '../src/app/api/notifications/push-devices/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const id = (group: number, n: number) => `a602000${group}-0000-4000-8000-${String(n).padStart(12, '0')}`
const [tenant, otherTenant, member, colleague] = [id(1, 1), id(1, 2), id(2, 1), id(2, 2)] as const
const request = (query = '') => GET(new Request(`http://localhost/api/notifications/push-devices${query}`))
let fixture: TestDb

beforeAll(async () => {
  fixture = await createTestDb()
  await fixture.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
      ('${tenant}','a6-devices-a','Demo A','示例甲','SG','lighting','1.0'),
      ('${otherTenant}','a6-devices-b','Demo B','示例乙','SG','lighting','1.0');
    INSERT INTO user_account (id,email,display_name) VALUES
      ('${member}','a6-device@example.test','Member'), ('${colleague}','a6-colleague@example.test','Colleague');
    INSERT INTO membership (tenant_id,user_id,role) VALUES
      ('${tenant}','${member}','OWNER'), ('${tenant}','${colleague}','VIEWER'), ('${otherTenant}','${member}','OWNER');
    INSERT INTO push_subscription (id,tenant_id,user_id,device_label,status,endpoint_hash,subscription_enc)
      SELECT ('a6020003-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid, '${tenant}', '${member}',
             CASE WHEN n > 1 THEN 'Browser ' || n END,
             CASE n WHEN 2 THEN 'EXPIRED' WHEN 3 THEN 'REVOKED' ELSE 'ACTIVE' END,
             sha256(n::text::bytea), 'synthetic-key-material'::bytea FROM generate_series(1,51) AS n;
    INSERT INTO push_subscription (id,tenant_id,user_id,device_label,endpoint_hash,subscription_enc) VALUES
      ('${id(4, 1)}','${otherTenant}','${member}','Other tenant',sha256('a'::bytea),'a'::bytea),
      ('${id(4, 2)}','${tenant}','${colleague}','Colleague',sha256('b'::bytea),'b'::bytea);
    RESET ROLE;
  `)
}, 120_000)

afterAll(async () => {
  await fixture?.close()
})
beforeEach(() => {
  currentSession.mockReset().mockResolvedValue({ tenantId: tenant, userId: member })
  getDb.mockReset().mockResolvedValue(fixture.db)
})

describe('A6-02 GET /api/notifications/push-devices', () => {
  it('只返回本人本租户的设备编号、标签、状态；连续翻页不遗漏或重复', async () => {
    const response = await request(`?tenantId=${otherTenant}&userId=${colleague}`)
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await response.json()).toEqual({
      items: Array.from({ length: 50 }, (_, i) => ({
        id: id(3, i + 1),
        label: i === 0 ? null : `Browser ${i + 1}`,
        status: i === 1 ? 'EXPIRED' : i === 2 ? 'REVOKED' : 'ACTIVE',
      })),
      nextCursor: id(3, 50),
    })
    const second = await request(`?after=${id(3, 50)}`)
    expect(await second.json()).toEqual({ items: [{ id: id(3, 51), label: 'Browser 51', status: 'ACTIVE' }], nextCursor: null })
  })

  it('同一账号切换租户只返回该租户的设备', async () => {
    currentSession.mockResolvedValue({ tenantId: otherTenant, userId: member })
    expect(await (await request()).json()).toEqual({ items: [{ id: id(4, 1), label: 'Other tenant', status: 'ACTIVE' }], nextCursor: null })
  })

  it('没有该租户成员资格返回 403', async () => {
    currentSession.mockResolvedValue({ tenantId: otherTenant, userId: colleague })
    expect((await request()).status).toBe(403)
  })

  it('未登录与非法游标不访问数据库', async () => {
    expect((await request('?after=bad')).status).toBe(400)
    currentSession.mockResolvedValue(null)
    expect((await request()).status).toBe(401)
    expect(getDb).not.toHaveBeenCalled()
  })

  it('数据库不可用不泄露错误详情', async () => {
    getDb.mockRejectedValue(new Error('private connection details'))
    const response = await request()
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ code: 'external_unavailable' })
  })
})
