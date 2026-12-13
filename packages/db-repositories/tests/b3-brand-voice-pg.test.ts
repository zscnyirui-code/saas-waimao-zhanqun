import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb, testEngine } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createPgBrandVoiceRepository } from '../src/index.ts'

describe('B3-06 · 品牌语气经商户仓储持久化', () => {
  let t: TestDb
  let a: string
  let b: string
  let owner: string
  let editor: string
  let viewer: string
  let other: string
  const saved = { preset: 'TECHNICAL' as const, bannedTerms: { en: ['noisy-marketing-term'], vi: ['rẻ nhất'] }, requiredTerms: { en: ['tested-optic'] } }

  beforeAll(async () => {
    // 包脚本默认只装 0001–0006；此验收明确验证实际建 brand_voice 的迁移，不能降格成内存仓储。
    t = await createTestDb({ engine: testEngine(), files: loadMigrations(undefined, { range: '0001-0350' }) })
  }, 120_000)

  beforeEach(async () => {
    a = randomUUID()
    b = randomUUID()
    owner = randomUUID()
    editor = randomUUID()
    viewer = randomUUID()
    other = randomUUID()
    await t.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
        ('${a}','a-${a.slice(0, 12)}','Synthetic A','合成甲','MY','lighting','1'),
        ('${b}','b-${b.slice(0, 12)}','Synthetic B','合成乙','MY','lighting','1');
      INSERT INTO user_account (id,email,display_name) VALUES
        ('${owner}','${owner}@example.com','Owner A'), ('${editor}','${editor}@example.com','Editor A'),
        ('${viewer}','${viewer}@example.com','Viewer A'), ('${other}','${other}@example.com','Owner B');
      INSERT INTO membership (tenant_id,user_id,role) VALUES
        ('${a}','${owner}','OWNER'), ('${a}','${editor}','EDITOR'), ('${a}','${viewer}','VIEWER'), ('${b}','${other}','OWNER');
      RESET ROLE;
    `)
  })

  afterAll(async () => {
    if (t) await t.close()
  }, 30_000)

  it('从空记录到保存、覆盖与新仓储实例读取，保留按语言的词表和最后一位编辑人', async () => {
    const repo = createPgBrandVoiceRepository(t.db)
    const member = { tenantId: a, userId: owner }
    expect(await repo.get(member)).toBeNull()
    expect(await repo.save({ ...member, ...saved })).toMatchObject({ tenantId: a, updatedBy: owner, ...saved })
    const revised = { preset: 'FRIENDLY' as const, bannedTerms: {}, requiredTerms: { 'zh-CN': ['质检'], en: ['inspected', 'calibrated'] } }
    await repo.save({ tenantId: a, userId: editor, ...revised })
    expect(await createPgBrandVoiceRepository(t.db).get(member)).toMatchObject({ tenantId: a, updatedBy: editor, ...revised })
    const stored = await t.db.asTenant({ ...member, actor: 'MEMBER' }, (tx) =>
      tx.query('SELECT preset, banned_terms, required_terms, updated_by FROM brand_voice WHERE tenant_id = $1', [a]),
    )
    expect(stored.rows).toEqual([{ preset: revised.preset, banned_terms: {}, required_terms: revised.requiredTerms, updated_by: editor }])
  })

  it('租户相互隔离；当前租户无此成员时，不能读写', async () => {
    const repo = createPgBrandVoiceRepository(t.db)
    const m = { tenantId: a, userId: owner }
    await repo.save({ ...m, ...saved })
    expect(await repo.get({ tenantId: b, userId: other })).toBeNull()
    await expect(repo.get({ tenantId: a, userId: other })).rejects.toThrow()
    await expect(repo.save({ tenantId: a, userId: other, ...saved, preset: 'PREMIUM' })).rejects.toThrow()
    expect(await repo.get(m)).toMatchObject({ ...saved, updatedBy: owner })
  })

  it('只读角色能读取，不能改；被停用的编辑不能再写', async () => {
    const repo = createPgBrandVoiceRepository(t.db)
    const m = { tenantId: a, userId: owner }
    await repo.save({ ...m, ...saved })
    expect(await repo.get({ tenantId: a, userId: viewer })).toMatchObject(saved)
    await expect(repo.save({ tenantId: a, userId: viewer, ...saved, preset: 'PREMIUM' })).rejects.toThrow()
    await t.admin.exec(
      `SET ROLE app_platform; UPDATE membership SET status='SUSPENDED',suspended_at=now() WHERE tenant_id='${a}' AND user_id='${editor}'; RESET ROLE;`,
    )
    await expect(repo.save({ tenantId: a, userId: editor, ...saved, preset: 'PREMIUM' })).rejects.toThrow()
    expect(await repo.get(m)).toMatchObject({ ...saved, updatedBy: owner })
  })

  it('未知语言与空词被拒，旧记录不变；审计仅记录已成功的变更，不复制词条原文', async () => {
    const repo = createPgBrandVoiceRepository(t.db)
    const m = { tenantId: a, userId: owner }
    await repo.save({ ...m, ...saved })
    await expect(repo.save({ ...m, ...saved, bannedTerms: { xx: ['off-list'] } })).rejects.toThrow()
    await expect(repo.save({ ...m, ...saved, requiredTerms: { en: ['  '] } })).rejects.toThrow()
    expect(await repo.get(m)).toMatchObject(saved)
    const audit = await t.db.asTenant({ ...m, actor: 'MEMBER' }, (tx) =>
      tx.query('SELECT actor_id, metadata FROM audit_log WHERE tenant_id=$1 AND action=$2 AND target_type=$3', [a, 'brand.voice.set', 'brand_voice']),
    )
    expect(audit.rows).toHaveLength(1)
    expect(audit.rows[0]).toMatchObject({ actor_id: owner })
    const payload = JSON.stringify(audit.rows)
    for (const term of [...Object.values(saved.bannedTerms).flat(), ...Object.values(saved.requiredTerms).flat()]) expect(payload).not.toContain(term)
  })
})
