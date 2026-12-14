// B7-01：先让旧版中文仓储真正存下术语，再在同一座库上执行 0360 及之后的迁移。
import { createTestDb } from '@platform/db/testing'
import { expect, it } from 'vitest'
import { loadMigrations, migrateUp, migrationStatus } from '../../db/src/migrations.ts'
import { createExtendedPgRepositories } from '../src/index.ts'
import { listMerchantGlossaryTerms } from '../src/merchant-glossary-list.ts'
import { upsertMerchantGlossaryTerm } from '../src/merchant-glossary-term.ts'

const tenantId = 'b7035000-0000-4000-8000-000000000001'
const editor = { tenantId, userId: 'b7035000-0000-4000-8000-000000000002' }
const viewer = { tenantId, userId: 'b7035000-0000-4000-8000-000000000003' }
const sourceTerm = 'LED 光源'
const pair = { sourceLocale: 'zh-CN', targetLocale: 'en' }
const legacy = [
  { sourceZh: 'E27 灯座', locale: 'en', target: 'E27 lamp holder', note: '配件' },
  { sourceZh: sourceTerm, locale: 'en', target: 'LED lamp', note: '英文目录' },
  { sourceZh: sourceTerm, locale: 'fr', target: 'Source lumineuse LED', note: '法文目录' },
  { sourceZh: 'UV 灯管', locale: 'en', target: 'UV tube', note: null },
]

it('中文术语带数据升级：沿用原词游标和旧仓储，更正只作用于一个语言对，重试不重复记账', async () => {
  const files = loadMigrations()
  const start = files.findIndex((file) => file.name === '0360_b7_glossary.sql')
  expect(files[start - 1]?.name).toBe('0350_b3_profile.sql')
  const { db, admin, close } = await createTestDb({ engine: 'pglite', cache: false, files: files.slice(0, start) })
  try {
    await admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
      VALUES ('${tenantId}', 'b7-upgrade', 'Test Lighting', '测试灯具', 'CN', 'lighting', '1.0');
      INSERT INTO user_account (id, email, display_name)
      VALUES ('${editor.userId}', 'editor@example.invalid', 'Editor'), ('${viewer.userId}', 'viewer@example.invalid', 'Viewer');
      INSERT INTO membership (tenant_id, user_id, role)
      VALUES ('${tenantId}', '${editor.userId}', 'EDITOR'), ('${tenantId}', '${viewer.userId}', 'VIEWER');
      RESET ROLE;
    `)
    const repo = createExtendedPgRepositories(db)
    const expected = []
    for (const { sourceZh, locale, target, note } of legacy) {
      const { id } = await repo.upsertGlossaryTermInDb({ ...editor, sourceZh, locale, target, note })
      expected.push({ id, source_locale: 'zh-CN', source_term: sourceZh, locale, target, note })
    }
    const oldList = legacy.map(({ sourceZh, locale, target }) => ({ sourceZh, locale, target }))
    expect(await repo.listGlossaryTermsFromDb(tenantId, undefined, viewer.userId)).toEqual(oldList)
    const upgrade = await migrateUp(admin, { files })
    expect(upgrade.applied).toEqual(files.slice(start).map((file) => file.name))
    const status = await migrationStatus(admin, files)
    expect(status).toMatchObject({ pending: [], missing: [], modified: [] })
    expect(status.applied.map((row) => row.name)).toEqual(files.map((file) => file.name))

    const stored = async () =>
      db.asTenant(
        { ...editor, actor: 'MEMBER', readOnly: true },
        async (tx) =>
          (
            await tx.query(
              "SELECT id, source_locale, source_term, locale, target, note FROM glossary_term WHERE source_locale = 'zh-CN' ORDER BY source_term, locale",
            )
          ).rows,
      )
    expect(await stored()).toEqual(expected)
    const alternate = { ...pair, sourceLocale: 'zh-TW' }
    expect(await upsertMerchantGlossaryTerm(db, editor, { ...alternate, sourceTerm, target: 'LED illuminant' })).toBe(true)
    const first = await listMerchantGlossaryTerms(db, viewer, { ...pair, limit: 1 })
    expect(first).toEqual({ terms: [{ sourceTerm: 'E27 灯座', target: 'E27 lamp holder' }], nextSourceTerm: 'E27 灯座' })

    const corrected = 'LED light source'
    const change = { ...pair, sourceTerm, target: corrected }
    const termId = expected.find((row) => row.source_term === sourceTerm && row.locale === 'en')?.id
    const audits = () =>
      db.asTenant(
        { ...editor, actor: 'MEMBER', readOnly: true },
        async (tx) =>
          (await tx.query("SELECT id, actor_id, metadata FROM audit_log WHERE action = 'glossary.upsert_term' AND target_id = $1::uuid", [termId])).rows,
      )
    expect(await audits()).toEqual([])
    expect(await upsertMerchantGlossaryTerm(db, editor, change)).toBe(true)
    const afterEdit = await audits()
    expect(afterEdit).toEqual([{ id: expect.any(String), actor_id: editor.userId, metadata: pair }])
    expect(await upsertMerchantGlossaryTerm(db, editor, change)).toBe(false)
    expect(await audits()).toEqual(afterEdit)
    expect(await stored()).toEqual(expected.map((row) => (row.id === termId ? { ...row, target: corrected } : row)))

    expect(await listMerchantGlossaryTerms(db, viewer, { ...pair, afterSourceTerm: first.nextSourceTerm ?? undefined, limit: 2 })).toEqual({
      terms: [
        { sourceTerm, target: corrected },
        { sourceTerm: 'UV 灯管', target: 'UV tube' },
      ],
      nextSourceTerm: null,
    })
    expect(await listMerchantGlossaryTerms(db, viewer, alternate)).toEqual({ terms: [{ sourceTerm, target: 'LED illuminant' }], nextSourceTerm: null })
    expect(await listMerchantGlossaryTerms(db, viewer, { ...pair, targetLocale: 'fr' })).toEqual({
      terms: [{ sourceTerm, target: 'Source lumineuse LED' }],
      nextSourceTerm: null,
    })
    expect(await repo.listGlossaryTermsFromDb(tenantId, undefined, viewer.userId)).toEqual(
      oldList.map((row) => (row.sourceZh === sourceTerm && row.locale === 'en' ? { ...row, target: corrected } : row)),
    )
  } finally {
    await close()
  }
}, 120_000)
