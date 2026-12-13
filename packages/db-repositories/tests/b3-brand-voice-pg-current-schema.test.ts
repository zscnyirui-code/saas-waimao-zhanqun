import { createTestDb } from '@platform/db/testing'
import { createPgBrandVoiceRepository } from '@platform/db-repositories'
import { expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

it('B3-06 · full-schema locale boundaries, role checks and legacy brand preservation through the package entry', async () => {
  const t = await createTestDb({ engine: 'bridge', files: loadMigrations() })
  try {
    const tenantId = 'b3060000-0000-4000-8000-000000000001'
    const owner = 'b3060000-0000-4000-8000-000000000002'
    const admin = 'b3060000-0000-4000-8000-000000000003'
    const sales = 'b3060000-0000-4000-8000-000000000004'
    const finance = 'b3060000-0000-4000-8000-000000000005'
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version)
        VALUES ('${tenantId}','b3-voice-terms','Fixture','测试','VN','lighting','1.0');
      INSERT INTO user_account (id,email,display_name) VALUES
        ('${owner}','owner@example.test','Owner'), ('${admin}','admin@example.test','Admin'),
        ('${sales}','sales@example.test','Sales'), ('${finance}','finance@example.test','Finance');
      INSERT INTO membership (tenant_id,user_id,role) VALUES
        ('${tenantId}','${owner}','OWNER'), ('${tenantId}','${admin}','ADMIN'),
        ('${tenantId}','${sales}','SALES'), ('${tenantId}','${finance}','FINANCE');
      INSERT INTO brand (tenant_id,tone) VALUES ('${tenantId}','FRIENDLY');
      INSERT INTO brand_voice (tenant_id,guidance) VALUES ('${tenantId}','Keep existing guidance');
      RESET ROLE;`)

    // Migration 0350 limits each locale separately and counts characters, not UTF-16 code units.
    const terms = Array.from({ length: 500 }, (_, i) => 'fixture-term-' + i)
    const full = '💡'.repeat(100)
    const config = {
      preset: 'TECHNICAL' as const,
      requiredTerms: { en: terms, 'zh-TW': [full] },
      bannedTerms: { 'zh-CN': ['样本词'] },
    }
    const repo = createPgBrandVoiceRepository(t.db)
    const actor = { tenantId, userId: admin }
    const saved = await repo.save({ ...actor, ...config })
    expect(saved).toEqual({ ...config, tenantId, updatedBy: admin })
    for (const userId of [sales, finance]) {
      await expect(repo.get({ tenantId, userId })).rejects.toMatchObject({ code: 'forbidden' })
      await expect(repo.save({ tenantId, userId, ...config })).rejects.toMatchObject({ code: 'forbidden' })
    }
    for (const invalid of [{ requiredTerms: { en: [...terms, 'extra'] } }, { bannedTerms: { 'zh-CN': [full + '灯'] } }]) {
      await expect(repo.save({ ...actor, ...config, ...invalid })).rejects.toMatchObject({ code: 'invalid_input' })
    }
    expect(await createPgBrandVoiceRepository(t.db).get({ tenantId, userId: owner })).toEqual(saved)
    await t.db.asTenant({ tenantId, userId: owner, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const profile = await tx.query('SELECT tone,guidance FROM brand JOIN brand_voice USING (tenant_id) WHERE tenant_id=$1', [tenantId])
      expect(profile.rows).toEqual([{ tone: 'FRIENDLY', guidance: 'Keep existing guidance' }])
      const audit = await tx.query("SELECT actor_id,metadata FROM audit_log WHERE tenant_id=$1 AND action='brand.voice.set'", [tenantId])
      expect(audit.rows).toHaveLength(1)
      expect(audit.rows[0]).toMatchObject({ actor_id: admin })
      expect(JSON.stringify(audit.rows)).not.toMatch(/fixture-term-|💡|样本词/)
    })
  } finally {
    await t.close()
  }
}, 120_000)
