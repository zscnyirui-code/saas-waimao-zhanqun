// Wave 4 Track-1 P1 ADM-NOTIFY-PREFS-PUT-API 独立 PostgreSQL / PGlite 验收测试（J2-03）：
// 覆盖 PUT /api/notifications/preferences/[eventType]：
//   1) 未登录 401、跨源 Origin 403、查询串 400、非 JSON Content-Type 415、未知 eventType 400、未知 body 字段 400、停用成员 403；
//   2) 写入本人事件通知偏好（自动剥离常驻 IN_APP 并对外部渠道去重，幂等更新 notification_pref_one_row），
//      经 createNotificationPreferenceRepository.readEffective 读回合并结果（含 Cache-Control: private, no-store）；
//   3) channels: null 且 digest 省略/null 时删除本人覆盖行，回退至租户级默认偏好；
//   4) 严格跨成员与跨租户 RLS 隔离：修改本人偏好绝不影响同租户其他成员或他租户成员。

import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { PUT } from '../src/app/api/notifications/preferences/[eventType]/route'
import { GET as getEffectiveRoute } from '../src/app/api/notifications/preferences/effective/route'

const { currentSession, getDb } = vi.hoisted(() => ({
  currentSession: vi.fn(),
  getDb: vi.fn(),
}))

vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const uid = (n: number) => `a6042000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = uid(1)
const TENANT_B = uid(2)
const MEMBER_A1 = uid(11)
const MEMBER_A2 = uid(12)
const MEMBER_SUSPENDED = uid(13)
const MEMBER_B1 = uid(21)

const EVENT_WALLET = 'wallet.low_balance'

function putPrefRequest(eventType: string, body: unknown, opts: { query?: string; origin?: string | null; contentType?: string } = {}): Promise<Response> {
  const headers: Record<string, string> = {}
  if (opts.origin !== null) {
    headers.origin = opts.origin ?? 'https://merchant.example.test'
  }
  if (opts.contentType !== '') {
    headers['content-type'] = opts.contentType ?? 'application/json'
  }
  return PUT(
    new Request(`https://merchant.example.test/api/notifications/preferences/${encodeURIComponent(eventType)}${opts.query ?? ''}`, {
      method: 'PUT',
      headers,
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve({ eventType }) },
  )
}

describe('ADM-NOTIFY-PREFS-PUT-API · PUT /api/notifications/preferences/[eventType] 个人通知偏好持久化与隔离真库验收', () => {
  let fx: TestDb
  let adminDb: Db

  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
    adminDb = createEntryDb(fx.appDriver, 'admin')

    await fx.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${TENANT_A}', 'a6-pref-alpha', 'Pref Alpha Co.', '阿尔法偏好', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ('${TENANT_B}', 'a6-pref-bravo', 'Pref Bravo Co.', '布拉沃偏好', 'MY', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name, time_zone) VALUES
        ('${MEMBER_A1}', 'a1@pref.example', 'Member A1', 'Asia/Kuala_Lumpur'),
        ('${MEMBER_A2}', 'a2@pref.example', 'Member A2', 'Asia/Kuala_Lumpur'),
        ('${MEMBER_SUSPENDED}', 'susp@pref.example', 'Suspended', 'UTC'),
        ('${MEMBER_B1}', 'b1@pref.example', 'Member B1', 'Asia/Singapore');
      INSERT INTO membership (tenant_id, user_id, role, status, suspended_at) VALUES
        ('${TENANT_A}', '${MEMBER_A1}', 'SALES', 'ACTIVE', NULL),
        ('${TENANT_A}', '${MEMBER_A2}', 'OWNER', 'ACTIVE', NULL),
        ('${TENANT_A}', '${MEMBER_SUSPENDED}', 'EDITOR', 'SUSPENDED', now()),
        ('${TENANT_B}', '${MEMBER_B1}', 'OWNER', 'ACTIVE', NULL);
      INSERT INTO notification_pref (tenant_id, user_id, event_type, channels, digest, updated_by) VALUES
        ('${TENANT_A}', NULL, '*', ARRAY['EMAIL']::text[], false, '${MEMBER_A2}');
      RESET ROLE;
    `)
  }, 180_000)

  afterAll(async () => {
    await fx?.close()
  })

  beforeEach(() => {
    currentSession.mockReset().mockResolvedValue({ tenantId: TENANT_A, userId: MEMBER_A1 })
    getDb.mockReset().mockResolvedValue(adminDb)
  })

  it('1. 鉴权、Origin、Content-Type、查询串与 eventType 白名单门禁', async () => {
    currentSession.mockResolvedValueOnce(null)
    expect((await putPrefRequest(EVENT_WALLET, { channels: ['EMAIL'] })).status).toBe(401)

    expect((await putPrefRequest(EVENT_WALLET, { channels: ['EMAIL'] }, { origin: 'https://evil.example' })).status).toBe(403)
    expect((await putPrefRequest(EVENT_WALLET, { channels: ['EMAIL'] }, { query: `?userId=${MEMBER_A2}` })).status).toBe(400)
    expect((await putPrefRequest(EVENT_WALLET, { channels: ['EMAIL'] }, { contentType: 'text/plain' })).status).toBe(415)
    expect((await putPrefRequest('not.a.real.event', { channels: ['EMAIL'] })).status).toBe(400)
    expect((await putPrefRequest(EVENT_WALLET, { channels: ['EMAIL'], extraField: true })).status).toBe(400)

    currentSession.mockResolvedValueOnce({ tenantId: TENANT_A, userId: MEMBER_SUSPENDED })
    expect((await putPrefRequest(EVENT_WALLET, { channels: ['EMAIL'] })).status).toBe(403)
  })

  it('2. 写入个人覆盖（剥离 IN_APP 并去重）-> 幂等更新 -> 置空删除回退租户默认，且跨成员/跨租户严格隔离', async () => {
    const put1 = await putPrefRequest(EVENT_WALLET, {
      channels: ['IN_APP', 'EMAIL', 'WHATSAPP', 'EMAIL'],
      digest: true,
    })
    expect(put1.status).toBe(200)
    expect(put1.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await put1.json()).toEqual({
      preference: {
        channels: ['EMAIL', 'WHATSAPP'],
        digest: true,
        quietStartMinute: null,
        quietEndMinute: null,
        timeZone: 'Asia/Kuala_Lumpur',
      },
    })

    // 通过 GET /api/notifications/preferences/effective 跨接口读回一致
    const getEff = await getEffectiveRoute(
      new Request(`https://merchant.example.test/api/notifications/preferences/effective?eventType=${EVENT_WALLET}`, { method: 'GET' }),
    )
    expect(getEff.status).toBe(200)
    expect(await getEff.json()).toEqual({
      preference: {
        channels: ['EMAIL', 'WHATSAPP'],
        digest: true,
        quietStartMinute: null,
        quietEndMinute: null,
        timeZone: 'Asia/Kuala_Lumpur',
      },
    })

    // 同租户另一成员 MEMBER_A2 与他租户 MEMBER_B1 完全不受影响
    currentSession.mockResolvedValueOnce({ tenantId: TENANT_A, userId: MEMBER_A2 })
    const colleagueEff = await getEffectiveRoute(
      new Request(`https://merchant.example.test/api/notifications/preferences/effective?eventType=${EVENT_WALLET}`, { method: 'GET' }),
    )
    expect(await colleagueEff.json()).toEqual({
      preference: {
        channels: ['EMAIL'],
        digest: false,
        quietStartMinute: null,
        quietEndMinute: null,
        timeZone: 'Asia/Kuala_Lumpur',
      },
    })

    currentSession.mockResolvedValueOnce({ tenantId: TENANT_B, userId: MEMBER_B1 })
    const tenantBEff = await getEffectiveRoute(
      new Request(`https://merchant.example.test/api/notifications/preferences/effective?eventType=${EVENT_WALLET}`, { method: 'GET' }),
    )
    expect(await tenantBEff.json()).toEqual({
      preference: {
        channels: null,
        digest: null,
        quietStartMinute: null,
        quietEndMinute: null,
        timeZone: 'Asia/Singapore',
      },
    })

    // 幂等更新为空数组（显式关闭全部外部渠道）
    const putEmpty = await putPrefRequest(EVENT_WALLET, {
      channels: ['IN_APP'],
      digest: false,
    })
    expect(putEmpty.status).toBe(200)
    expect(await putEmpty.json()).toEqual({
      preference: {
        channels: [],
        digest: false,
        quietStartMinute: null,
        quietEndMinute: null,
        timeZone: 'Asia/Kuala_Lumpur',
      },
    })

    // channels: null 且 digest: null 时删除个人覆盖行，回退至租户级默认 ['EMAIL'] / false
    const putReset = await putPrefRequest(EVENT_WALLET, {
      channels: null,
      digest: null,
    })
    expect(putReset.status).toBe(200)
    expect(await putReset.json()).toEqual({
      preference: {
        channels: ['EMAIL'],
        digest: false,
        quietStartMinute: null,
        quietEndMinute: null,
        timeZone: 'Asia/Kuala_Lumpur',
      },
    })
  })
})
