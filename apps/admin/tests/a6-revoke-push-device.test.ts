import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DELETE } from '../src/app/api/notifications/push-devices/[deviceId]/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const id = (n: number) => `a6020001-0000-4000-8000-${String(n).padStart(12, '0')}`
const [tenant, otherTenant, member, colleague] = [id(1), id(2), id(3), id(4)] as const
const [active, expired, otherMemberDevice, otherTenantDevice] = [id(5), id(6), id(7), id(8)] as const
const origin = 'https://admin.example.test'
let fixture: TestDb

const revoke = (deviceId: string, from: string | null = origin) =>
  DELETE(new Request(`${origin}/api/notifications/push-devices/${deviceId}`, { method: 'DELETE', headers: from === null ? {} : { Origin: from } }), {
    params: Promise.resolve({ deviceId }),
  })

async function device(tenantId: string, userId: string, deviceId: string) {
  return fixture.db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<{ status: string; disabled_at: Date | null }>(`SELECT status, disabled_at FROM push_subscription WHERE id = $1::uuid`, [
      deviceId,
    ])
    return rows[0]
  })
}

beforeAll(async () => {
  fixture = await createTestDb()
  await fixture.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
      ('${tenant}','revoke-dev-a','Demo A','示例甲','SG','lighting','1.0'), ('${otherTenant}','revoke-dev-b','Demo B','示例乙','SG','lighting','1.0');
    INSERT INTO user_account (id,email,display_name) VALUES
      ('${member}','device-owner@example.test','Member'), ('${colleague}','device-peer@example.test','Colleague');
    INSERT INTO membership (tenant_id,user_id,role) VALUES
      ('${tenant}','${member}','OWNER'), ('${tenant}','${colleague}','VIEWER'), ('${otherTenant}','${member}','OWNER');
    INSERT INTO push_subscription (id,tenant_id,user_id,status,endpoint_hash,subscription_enc) VALUES
      ('${active}','${tenant}','${member}','ACTIVE',sha256('a'::bytea),'a'::bytea),
      ('${expired}','${tenant}','${member}','EXPIRED',sha256('b'::bytea),'b'::bytea),
      ('${otherMemberDevice}','${tenant}','${colleague}','ACTIVE',sha256('c'::bytea),'c'::bytea),
      ('${otherTenantDevice}','${otherTenant}','${member}','ACTIVE',sha256('d'::bytea),'d'::bytea);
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

describe('A6-02 DELETE /api/notifications/push-devices/[deviceId]', () => {
  it.each([active, expired])('撤销自己的设备 %s；重试保留原时间且只记一次审计', async (deviceId) => {
    const response = await revoke(deviceId)
    expect(response.status).toBe(204)
    expect(await response.text()).toBe('')
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    const first = await device(tenant, member, deviceId)
    expect(first).toEqual({ status: 'REVOKED', disabled_at: expect.any(Date) })
    expect((await revoke(deviceId)).status).toBe(204)
    expect(await device(tenant, member, deviceId)).toEqual(first)
    const { rows } = await fixture.db.asTenant({ tenantId: tenant, userId: member, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query(`SELECT actor_type, actor_id, action, target_type FROM audit_log WHERE target_id=$1::uuid`, [deviceId]),
    )
    expect(rows).toEqual([{ actor_type: 'USER', actor_id: member, action: 'push_subscription.revoke', target_type: 'push_subscription' }])
  })

  it('别人的设备与不存在一律 204，不改变其他成员或其他租户的状态', async () => {
    for (const deviceId of [otherMemberDevice, otherTenantDevice, id(99)]) expect((await revoke(deviceId)).status).toBe(204)
    expect(await device(tenant, colleague, otherMemberDevice)).toEqual({ status: 'ACTIVE', disabled_at: null })
    expect(await device(otherTenant, member, otherTenantDevice)).toEqual({ status: 'ACTIVE', disabled_at: null })
  })

  it('拒绝未登录、外站、缺少来源及无效设备编号，不访问数据库', async () => {
    expect((await revoke(active, 'https://other.example.test')).status).toBe(403)
    expect((await revoke(active, null)).status).toBe(403)
    expect((await revoke('not-an-id')).status).toBe(400)
    currentSession.mockResolvedValue(null)
    expect((await revoke(active)).status).toBe(401)
    expect(getDb).not.toHaveBeenCalled()
  })

  it('不属于当前租户的会话不能撤销设备', async () => {
    currentSession.mockResolvedValue({ tenantId: otherTenant, userId: colleague })
    expect((await revoke(otherTenantDevice)).status).toBe(403)
    expect(await device(otherTenant, member, otherTenantDevice)).toEqual({ status: 'ACTIVE', disabled_at: null })
  })
})
