import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { expect, it, vi } from 'vitest'
import { planSettingsAction } from '../src/app/marketing/actions'
import { getPlanSettings, listPlanProducts, savePlanSettings } from '../src/server/marketing'

const doubles = vi.hoisted(() => ({ session: vi.fn(), db: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: doubles.db }))
vi.mock('@/server/session', () => ({ requireSession: doubles.session }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

it('editing weekly frequency retains focus products beyond the first 500 choices and still permits explicit deselection', async () => {
  const t = await createTestDb()
  const tenantId = randomUUID()
  const userId = randomUUID()
  const selected = randomUUID()
  const session = { tenantId, userId }
  try {
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ($1,$2,'Synthetic','合成','VN','lighting','1.0')",
        [tenantId, 'f-' + tenantId.slice(0, 10)],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Test')", [userId, userId + '@example.test'])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId, userId])
      await tx.query(
        "INSERT INTO product (tenant_id, name_zh, model_no, slug) SELECT $1::uuid, 'A-' || i, 'SKU-' || i, 'item-' || i FROM generate_series(1, 500) AS x(i)",
        [tenantId],
      )
      await tx.query("INSERT INTO product (id, tenant_id, name_zh, model_no, slug) VALUES ($1, $2, 'Z-last', 'Z-last', 'z-last')", [selected, tenantId])
    })
    doubles.session.mockResolvedValue(session)
    doubles.db.mockResolvedValue(t.db)
    await savePlanSettings(t.db, session, { focusProductIds: [selected], weeklyFrequency: { FACEBOOK: 1 } })
    const shown = await listPlanProducts(t.db, session)
    const before = await getPlanSettings(t.db, session)
    expect(before.focusProductIds).toEqual([selected])
    const form = new FormData()
    form.set('freq_FACEBOOK', '2')
    form.set('avoidTopics', '')
    form.set('blackoutDates', '')
    form.set('focus', '')
    for (const p of shown) {
      if (before.focusProductIds.includes(p.id)) form.append('focus', p.id)
    }
    expect(await planSettingsAction({}, form)).toMatchObject({ ok: true })
    const after = await getPlanSettings(t.db, session)
    expect(after.weeklyFrequency).toEqual({ FACEBOOK: 2 })
    expect(after.focusProductIds).toEqual([selected])
    expect(shown.length).toBeLessThanOrEqual(500)
    expect(shown.filter((p) => p.id === selected)).toHaveLength(1)
    form.set('focus', '')
    expect(await planSettingsAction({}, form)).toMatchObject({ ok: true })
    expect((await getPlanSettings(t.db, session)).focusProductIds).toEqual([])
  } finally {
    await t.close()
  }
}, 120_000)
