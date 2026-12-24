// Page item #105 /settings: every tab shows the workspace's stored values, not fixed dashes. Real migrations and `admin` database entry.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }))

import { loadSettingsOverview } from '@/server/settings-overview'

describe('#105 settings overview', () => {
  let tdb: TestDb
  const ids: { tenantId: string; userId: string }[] = []

  beforeAll(async () => {
    tdb = await createTestDb()
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const slug of ['acme', 'other']) {
        const tenant = await tx.query<{ id: string }>(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1 || ' Ltd', $1 || '公司', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
          [slug],
        )
        const tenantId = tenant.rows[0]?.id ?? ''
        const user = await tx.query<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $2) RETURNING id', [
          `boss@${slug}.test`,
          `Boss ${slug}`,
        ])
        const userId = user.rows[0]?.id ?? ''
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
        await tx.query(`INSERT INTO company_profile (tenant_id, legal_names, registered_address) VALUES ($1, jsonb_build_object('en', $2::text), $3)`, [
          tenantId,
          `${slug} Trading`,
          `${slug} street 1`,
        ])
        await tx.query("INSERT INTO product (tenant_id, name_zh, slug, status) VALUES ($1, $2, 'p1', 'ACTIVE')", [tenantId, `${slug} lamp`])
        ids.push({ tenantId, userId })
      }
    })
    const db = createEntryDb(tdb.appDriver, 'admin')
    for (const [i, slug] of ['acme', 'other'].entries()) {
      const who = ids[i] as { tenantId: string; userId: string }
      const actorCtx = { ...who, actor: 'MEMBER' as const }
      await db.asTenant(actorCtx, async (tx) => {
        await tx.query("INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id) VALUES ($1, 'USER', $2, $3, 'tenant', $1)", [
          who.tenantId,
          who.userId,
          `${slug}.changed`,
        ])
      })
    }
  }, 120_000)
  afterAll(async () => tdb?.close(), 60_000)

  it('returns the stored company, members, audit entries and two-factor state of this workspace only', async () => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    const own = await loadSettingsOverview(db, ids[0] as never)
    expect(own.company).toMatchObject({ nameEn: 'acme Trading', nameZh: 'acme公司', address: 'acme street 1', products: 'acme lamp' })
    expect(own.members?.rows).toEqual([expect.objectContaining({ email: 'boss@acme.test', role: 'OWNER' })])
    expect(own.audit?.map((e) => e.action)).toEqual(['acme.changed'])
    expect(own.twoFactor).toEqual({ enabled: false, codesLeft: 0 })
    expect(JSON.stringify(own)).not.toContain('other')
  })

  it('gives a non-member nothing of the other workspace', async () => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    const crossed = await loadSettingsOverview(db, { tenantId: ids[1]?.tenantId, userId: ids[0]?.userId } as never)
    expect(crossed.company).toBeNull()
    expect(crossed.members).toBeNull()
    expect(crossed.audit).toBeNull()
  })
})
