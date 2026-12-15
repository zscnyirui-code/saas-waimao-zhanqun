// B3-02：仓储执行实际写入，商户 GET 读取已提交的整份条款，未假设存在质保写入 HTTP 接口。
// 只替换登录会话及数据库工厂；编辑、权限、事务、审计和读回均走本地全迁移库的正常路径。
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { setMerchantCompanyWarrantyAfterSales } from '@platform/db-repositories/company-warranty-after-sales'
import { expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET } from '../src/app/api/company/trade-terms/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

it('质保与售后遇审计失败一起回滚；同店查看者只在成功重试后读到新条款，重复提交不再写入', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const tenantId = randomUUID()
    const editor = { tenantId, userId: randomUUID() }
    const viewer = { tenantId, userId: randomUUID() }
    const initial = {
      ports: ['Da Nang', 'Hai Phong'],
      incoterms: ['FOB', 'FCA'],
      payment_methods: ['T/T'],
      sample_policy: '样品运费到付\nFreight collect',
      warranty: '12 months',
      after_sales: 'Email support',
    }
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
          VALUES ($1,'b3-support-fixture','Test Lighting','示例灯具','VN','lighting','1.0','ACTIVE')`,
        [tenantId],
      )
      for (const [member, role] of [
        [editor, 'EDITOR'],
        [viewer, 'VIEWER'],
      ] as const) {
        await tx.query('INSERT INTO user_account(id, email, display_name) VALUES ($1,$2,$3)', [member.userId, role.toLowerCase() + '@example.invalid', role])
        await tx.query("INSERT INTO membership(tenant_id, user_id, role, status) VALUES ($1,$2,$3,'ACTIVE')", [tenantId, member.userId, role])
      }
      await tx.query('INSERT INTO company_profile(tenant_id, trade_terms) VALUES ($1,$2::jsonb)', [tenantId, JSON.stringify(initial)])
    })
    getDb.mockResolvedValue(fixture.db)
    async function read(member: typeof viewer) {
      currentSession.mockResolvedValueOnce(member)
      const response = await GET()
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toContain('no-store')
      const body: { tradeTerms: typeof initial } = await response.json()
      return body.tradeTerms
    }
    const receipt = () =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        const profile = await tx.query('SELECT xmin::text AS version, trade_terms FROM company_profile WHERE tenant_id=$1', [tenantId])
        const logs = await tx.query(
          "SELECT id, actor_id, target_type, target_id, metadata FROM audit_log WHERE tenant_id=$1 AND action='company_profile.warranty_after_sales.set'",
          [tenantId],
        )
        return { profile: profile.rows[0], audit: logs.rows }
      })

    const baseline = await read(editor)
    expect(baseline).toEqual(initial)
    const before = await receipt()
    expect(before.audit).toEqual([])
    const edit = {
      expectedWarranty: baseline.warranty,
      expectedAfterSales: baseline.after_sales,
      warranty: '质保两年\n24 months from delivery',
      afterSales: '请提供订单编号\nInclude the order reference',
    }
    const save = () => setMerchantCompanyWarrantyAfterSales(fixture.db, editor, edit)

    // 仅在独立内存库临时约束这次审计的写入。保留原有约束和实际审计逻辑。
    await fixture.admin.exec(
      "ALTER TABLE audit_log ADD CONSTRAINT fixture_b3_terms_receipt CHECK (action <> 'company_profile.warranty_after_sales.set') NOT VALID",
    )
    try {
      await expect(save()).rejects.toMatchObject({ code: '23514', constraint: 'fixture_b3_terms_receipt' })
      expect(await read(viewer)).toEqual(initial)
      expect(await receipt()).toEqual(before)
    } finally {
      await fixture.admin.exec('ALTER TABLE audit_log DROP CONSTRAINT fixture_b3_terms_receipt')
    }

    const pair = { warranty: edit.warranty, afterSales: edit.afterSales }
    const revised = { ...initial, warranty: edit.warranty, after_sales: edit.afterSales }
    expect(await save()).toEqual({ ...pair, changed: true })
    expect(await read(viewer)).toEqual(revised)
    const committed = await receipt()
    expect(committed.profile).toEqual({ version: expect.any(String), trade_terms: revised })
    expect(committed.audit).toEqual([
      {
        id: expect.any(String),
        actor_id: editor.userId,
        target_type: 'COMPANY_PROFILE',
        target_id: tenantId,
        metadata: { fields: ['warranty', 'after_sales'] },
      },
    ])
    expect(await save()).toEqual({ ...pair, changed: false })
    expect(await read(viewer)).toEqual(revised)
    expect(await receipt()).toEqual(committed)
  } finally {
    currentSession.mockReset()
    getDb.mockReset()
    await fixture.close()
  }
}, 120_000)
