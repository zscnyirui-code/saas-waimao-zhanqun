// B7-02 / A2-01: two ordinary, sequential calls with the same member identity.
import { createTestDb } from '@platform/db/testing'
import { setMerchantGlossaryLock } from '@platform/db-repositories/merchant-glossary-lock'
import { expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'

it('an active editor demoted to viewer cannot remove the stored lock or append another glossary audit', async () => {
  const t = await createTestDb({ files: loadMigrations(), cache: false })
  const member = { tenantId: 'b7020000-0000-4000-8000-000000000001', userId: 'b7020000-0000-4000-8000-000000000002' }
  const term = { sourceLocale: 'en', targetLocale: 'de', sourceTerm: 'S2 Atlas' }
  const state = () =>
    t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const terms = await tx.query('SELECT id,xmin::text AS version,target,do_not_translate FROM glossary_term WHERE tenant_id=$1', [member.tenantId])
      const audits = await tx.query("SELECT id,actor_id,target_id,metadata FROM audit_log WHERE tenant_id=$1 AND action='glossary.set_lock'", [member.tenantId])
      return { terms: terms.rows, audits: audits.rows }
    })
  try {
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,'b7-role','Test','样本','VN','lighting','1.0','ACTIVE')",
        [member.tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'b7-role@example.test','Editor')", [member.userId])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,'EDITOR','ACTIVE')", [member.tenantId, member.userId])
    })
    expect(await setMerchantGlossaryLock(t.db, member, { ...term, locked: true })).toBe(true)
    const saved = await state()
    expect(saved.terms).toMatchObject([{ target: term.sourceTerm, do_not_translate: true }])
    expect(saved.audits).toMatchObject([{ actor_id: member.userId, target_id: saved.terms[0]?.id, metadata: { locked: true } }])
    // The test administrator commits the role change before the second call.
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const changed = await tx.query("UPDATE membership SET role='VIEWER' WHERE tenant_id=$1 AND user_id=$2 AND role='EDITOR' RETURNING role,status", [
        member.tenantId,
        member.userId,
      ])
      expect(changed.rows).toEqual([{ role: 'VIEWER', status: 'ACTIVE' }])
    })
    await expect(setMerchantGlossaryLock(t.db, member, { ...term, locked: false, target: 'Atlas DE' })).rejects.toMatchObject({ code: 'forbidden' })
    expect(await state()).toEqual(saved)
  } finally {
    await t.close()
  }
}, 120_000)
