// What a new merchant is told on the way to the first publish: the pages that were made.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

describe('new merchant launch path', () => {
  let tdb: TestDb
  const who = { tenantId: '', userId: '' }
  const platform = <T>(sql: string, args: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(sql, args)).rows
    })

  beforeAll(async () => {
    tdb = await createTestDb()
    const [t] = await platform<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('acme', 'acme', 'acme', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    )
    const [u] = await platform<{ id: string }>("INSERT INTO user_account (email, display_name) VALUES ('owner@acme.test', 'o') RETURNING id")
    await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [t?.id, u?.id])
    who.tenantId = String(t?.id)
    who.userId = String(u?.id)
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('names every page the draft has, from the database', async () => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    const made = await generateOnboardingDraft(db, who, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-studio', locale: 'en' })
    expect(made.routes).toEqual(['/', '/company', '/contact', '/privacy', '/terms'])
  })
})
