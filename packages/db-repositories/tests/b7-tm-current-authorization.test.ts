import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createTranslationMemoryRepository } from '../src/translation-memory-repo.ts'

const tenantId = 'c2042140-0000-4000-8000-000000000001'
const owner = { tenantId, userId: 'c2042140-0000-4000-8000-000000000011' }
const editor = { tenantId, userId: 'c2042140-0000-4000-8000-000000000012' }
const viewer = { tenantId, userId: 'c2042140-0000-4000-8000-000000000013' }
const finance = { tenantId, userId: 'c2042140-0000-4000-8000-000000000014' }
const pair = { sourceLocale: 'en', targetLocale: 'fr' } as const

describe('B7-04: translation memory authorizes through shared membership policy on the current schema', () => {
  let testDb: TestDb

  beforeAll(async () => {
    testDb = await createTestDb({ engine: 'bridge', files: loadMigrations(), cache: false })
    await testDb.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
      VALUES ('${tenantId}', 'tm-policy-fixture', 'Synthetic tenant', '合成租户', 'CN', 'lighting', '1.0');
      INSERT INTO user_account (id, email, display_name)
      VALUES ('${owner.userId}', 'tm-current-owner@example.test', 'Owner'),
             ('${editor.userId}', 'tm-current-editor@example.test', 'Editor'),
             ('${viewer.userId}', 'tm-current-viewer@example.test', 'Viewer'),
             ('${finance.userId}', 'tm-current-finance@example.test', 'Finance');
      INSERT INTO membership (tenant_id, user_id, role, status)
      VALUES ('${tenantId}', '${owner.userId}', 'OWNER', 'ACTIVE'),
             ('${tenantId}', '${editor.userId}', 'EDITOR', 'ACTIVE'),
             ('${tenantId}', '${viewer.userId}', 'VIEWER', 'ACTIVE'),
             ('${tenantId}', '${finance.userId}', 'FINANCE', 'ACTIVE');
      RESET ROLE;
    `)
  }, 120_000)

  afterAll(async () => {
    await testDb?.close()
  })

  it('uses the supported active-membership policy without querying the membership table from the repository', async () => {
    const segments = { ...pair, sourceText: 'Synthetic policy segment' }
    const observed: string[] = []
    const real = testDb.db
    const watched: Db = {
      ...real,
      // The driver and its trusted tenant-context checks still execute normally.
      asTenant: (ctx, fn) =>
        real.asTenant(ctx, (tx) =>
          fn({
            ...tx,
            query: (sql, params) => {
              observed.push(sql)
              return tx.query(sql, params)
            },
          }),
        ),
    }
    const repository = createTranslationMemoryRepository(watched)
    await repository.confirm(owner, { ...segments, targetText: 'Segment synthétique' })
    expect(await repository.lookup(viewer, segments)).toBe('Segment synthétique')
    await expect(repository.confirm(viewer, { ...segments, targetText: 'Not permitted' })).rejects.toMatchObject({ code: 'forbidden' })
    await expect(repository.lookup(finance, segments)).rejects.toMatchObject({ code: 'forbidden' })
    expect(await repository.lookup(owner, segments)).toBe('Segment synthétique')
    expect(observed.some((sql) => /\b(?:from|join)\s+(?:public\.)?["]?membership\b/i.test(sql))).toBe(false)
  })

  it('a new confirmed translation advances confirmation and updates the same row on the current migrations', async () => {
    const versions = await testDb.admin.query<{ name: string }>('SELECT name FROM schema_migration ORDER BY name')
    expect(versions.rows.map(({ name }) => name)).toEqual(loadMigrations().map(({ name }) => name))
    expect(versions.rows).toContainEqual({ name: '1000_b7_tm_pair_reconfirm.sql' })

    const segment = { ...pair, sourceText: 'Synthetic revision segment' }
    const repository = createTranslationMemoryRepository(testDb.db)
    await repository.confirm(owner, { ...segment, targetText: 'Version une' })
    const readContext = { ...owner, actor: 'MEMBER', readOnly: true } as const
    const old = await testDb.db.asTenant(readContext, (tx) =>
      tx.query<{ id: string; stamp: string }>('SELECT id, confirmed_at::text AS stamp FROM translation_memory WHERE tenant_id=$1 AND source_text=$2', [
        tenantId,
        segment.sourceText,
      ]),
    )
    expect(old.rows).toHaveLength(1)
    await repository.confirm(editor, { ...segment, targetText: 'Version deux' })
    const current = await testDb.db.asTenant(readContext, (tx) =>
      tx.query<{ id: string; confirmed_by: string; advanced: boolean }>(
        'SELECT id, confirmed_by, confirmed_at > $3::timestamptz AS advanced FROM translation_memory WHERE tenant_id=$1 AND source_text=$2',
        [tenantId, segment.sourceText, old.rows[0]?.stamp],
      ),
    )
    expect(current.rows).toEqual([{ id: old.rows[0]?.id, confirmed_by: editor.userId, advanced: true }])
    expect(await repository.lookup(viewer, segment)).toBe('Version deux')
  })
})
