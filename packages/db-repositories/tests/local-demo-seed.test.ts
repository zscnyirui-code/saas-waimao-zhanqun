// FIX-C6-PUBLISH-LOCAL-SEED（P1-1）：本机演示租户幂等种子验收测试。
// 默认 PGlite；TEST_DB=real 时连真实 PostgreSQL，同一套断言。
import { createHash } from 'node:crypto'
import { createTestDb, type TestDb, type TestEngine, testEngine } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'
import {
  DEFAULT_LOCAL_DEMO_EMAIL,
  isLocalDemoSeedAllowed,
  LOCAL_DEMO_TENANT_ID,
  localDemoUserIdFor,
  parseLocalDemoOwnerEmails,
  seedLocalDemoTenant,
} from '../src/local-demo-seed.ts'

const ENGINE: TestEngine = testEngine() === 'real' ? 'real' : 'pglite'

type Row = Record<string, unknown>

describe(`P1-1 本机演示租户幂等种子（${ENGINE}）`, () => {
  let t: TestDb

  const sys = <T>(fn: (tx: { query: <R extends Row>(sql: string, params?: unknown[]) => Promise<{ rows: R[] }> }) => Promise<T>) =>
    t.db.asSystem({ workflowKey: 'local.demo_seed_test', runId: 'verify' }, fn)

  beforeAll(async () => {
    t = await createTestDb({ engine: ENGINE, files: loadMigrations(), cache: false })
  }, 180_000)

  afterAll(async () => {
    await t?.close()
  }, 30_000)

  it('1. 档位守卫：只允许未设、local 或 test；生产与预发档位直接跳过且一行不写', async () => {
    expect(isLocalDemoSeedAllowed(undefined)).toBe(true)
    expect(isLocalDemoSeedAllowed('')).toBe(true)
    expect(isLocalDemoSeedAllowed('local')).toBe(true)
    expect(isLocalDemoSeedAllowed('LOCAL')).toBe(true)
    expect(isLocalDemoSeedAllowed('test')).toBe(true)
    expect(isLocalDemoSeedAllowed('staging')).toBe(false)
    expect(isLocalDemoSeedAllowed('prod')).toBe(false)
    expect(isLocalDemoSeedAllowed('production')).toBe(false)

    const skipped = await seedLocalDemoTenant(t.db, { appProfile: 'production' })
    expect(skipped).toMatchObject({ seeded: false, skippedReason: 'profile_not_allowed', productsInserted: 0, inquiriesInserted: 0 })

    const tenantCount = await sys((tx) => tx.query<{ n: number }>('SELECT count(*)::int AS n FROM tenant WHERE id = $1', [LOCAL_DEMO_TENANT_ID])).then(
      (r) => r.rows[0]?.n,
    )
    expect(tenantCount).toBe(0)
  })

  it('2. 用户编号公式与 apps/admin localUserIdFor 完全一致，邮箱解析去重且支持默认值', () => {
    const email = 'Owner@Local.Test'
    const h = createHash('sha256').update('admin-local-user:owner@local.test').digest('hex')
    const expected = `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
    expect(localDemoUserIdFor(email)).toBe(expected)
    expect(localDemoUserIdFor('  owner@local.test  ')).toBe(expected)

    expect(parseLocalDemoOwnerEmails(undefined)).toEqual([DEFAULT_LOCAL_DEMO_EMAIL])
    expect(parseLocalDemoOwnerEmails('   ')).toEqual([DEFAULT_LOCAL_DEMO_EMAIL])
    expect(parseLocalDemoOwnerEmails('a@local.test, B@local.test ; a@local.test, invalid')).toEqual(['a@local.test', 'b@local.test'])
  })

  it('3. 首次运行建演示租户、OWNER + ADMIN 成员、3 个产品与 2 条询盘', async () => {
    const res = await seedLocalDemoTenant(t.db, {
      appProfile: 'local',
      ownerEmailsRaw: 'owner@local.test, admin1@local.test, admin2@local.test',
    })
    expect(res.seeded).toBe(true)
    expect(res.tenantId).toBe(LOCAL_DEMO_TENANT_ID)
    expect(res.productsInserted).toBe(3)
    expect(res.inquiriesInserted).toBe(2)
    expect(res.members).toEqual([
      { email: 'owner@local.test', userId: localDemoUserIdFor('owner@local.test'), role: 'OWNER' },
      { email: 'admin1@local.test', userId: localDemoUserIdFor('admin1@local.test'), role: 'ADMIN' },
      { email: 'admin2@local.test', userId: localDemoUserIdFor('admin2@local.test'), role: 'ADMIN' },
    ])

    const state = await sys(async (tx) => {
      const tenant = await tx.query<{ id: string; industry_pack: string; industry_pack_version: string; status: string }>(
        'SELECT id, industry_pack, industry_pack_version, status FROM tenant WHERE id = $1',
        [LOCAL_DEMO_TENANT_ID],
      )
      const members = await tx.query<{ user_id: string; role: string }>(
        'SELECT user_id, role FROM membership WHERE tenant_id = $1 ORDER BY role DESC, user_id ASC',
        [LOCAL_DEMO_TENANT_ID],
      )
      const products = await tx.query<{ id: string; slug: string }>('SELECT id, slug FROM product WHERE tenant_id = $1 ORDER BY sort_order', [
        LOCAL_DEMO_TENANT_ID,
      ])
      const inquiries = await tx.query<{ id: string; external_ref: string; status: string }>(
        'SELECT id, external_ref, status FROM inquiry WHERE tenant_id = $1 ORDER BY external_ref',
        [LOCAL_DEMO_TENANT_ID],
      )
      return { tenant: tenant.rows[0], members: members.rows, products: products.rows, inquiries: inquiries.rows }
    })

    expect(state.tenant).toEqual({
      id: LOCAL_DEMO_TENANT_ID,
      industry_pack: 'lighting',
      industry_pack_version: '1.0',
      status: 'ACTIVE',
    })
    expect(state.members.filter((m) => m.role === 'OWNER')).toHaveLength(1)
    expect(state.members.filter((m) => m.role === 'ADMIN')).toHaveLength(2)
    expect(state.products).toHaveLength(3)
    expect(state.inquiries).toHaveLength(2)

    // 成员会话可通过 RLS 看到本租户的产品与询盘
    const ownerId = localDemoUserIdFor('owner@local.test')
    const visible = await t.db.asTenant({ tenantId: LOCAL_DEMO_TENANT_ID, userId: ownerId, actor: 'MEMBER', readOnly: true }, async (tx) => ({
      products: (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM product')).rows[0]?.n,
      inquiries: (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM inquiry')).rows[0]?.n,
    }))
    expect(visible).toEqual({ products: 3, inquiries: 2 })
  })

  it('4. 幂等且不覆盖用户修改：改名、改产品、改询盘后重跑，且换邮箱也不触发单 OWNER 冲突', async () => {
    await sys(async (tx) => {
      await tx.query(`UPDATE tenant SET display_name_zh = '用户自定义灯饰' WHERE id = $1`, [LOCAL_DEMO_TENANT_ID])
      await tx.query(`UPDATE product SET name_zh = '用户修改后的工矿灯' WHERE id = '00000000-0000-4000-8000-00000000b101'`)
      await tx.query(`UPDATE inquiry SET status = 'IN_PROGRESS' WHERE id = '00000000-0000-4000-8000-00000000c101'`)
      return null
    })

    // 即使换了新的第一个邮箱（已有 OWNER），也因 ON CONFLICT DO NOTHING 不报错
    const rerun = await seedLocalDemoTenant(t.db, {
      appProfile: 'test',
      ownerEmailsRaw: 'another-owner@local.test, admin3@local.test',
    })
    expect(rerun.seeded).toBe(true)
    expect(rerun.productsInserted).toBe(0)
    expect(rerun.inquiriesInserted).toBe(0)

    const after = await sys(async (tx) => ({
      tenantName: (await tx.query<{ display_name_zh: string }>('SELECT display_name_zh FROM tenant WHERE id = $1', [LOCAL_DEMO_TENANT_ID])).rows[0]
        ?.display_name_zh,
      productName: (await tx.query<{ name_zh: string }>(`SELECT name_zh FROM product WHERE id = '00000000-0000-4000-8000-00000000b101'`)).rows[0]?.name_zh,
      inquiryStatus: (await tx.query<{ status: string }>(`SELECT status FROM inquiry WHERE id = '00000000-0000-4000-8000-00000000c101'`)).rows[0]?.status,
      productCount: (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM product WHERE tenant_id = $1', [LOCAL_DEMO_TENANT_ID])).rows[0]?.n,
      inquiryCount: (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM inquiry WHERE tenant_id = $1', [LOCAL_DEMO_TENANT_ID])).rows[0]?.n,
      ownerCount: (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM membership WHERE tenant_id = $1 AND role = 'OWNER'`, [LOCAL_DEMO_TENANT_ID]))
        .rows[0]?.n,
    }))

    expect(after).toEqual({
      tenantName: '用户自定义灯饰',
      productName: '用户修改后的工矿灯',
      inquiryStatus: 'IN_PROGRESS',
      productCount: 3,
      inquiryCount: 2,
      ownerCount: 1,
    })
  })
})
