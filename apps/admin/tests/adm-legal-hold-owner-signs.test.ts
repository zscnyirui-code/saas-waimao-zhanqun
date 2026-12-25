import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ALL_LEGAL_DOC_KINDS } from '@/app/legal-hold/legal-hold-model'
import {
  evaluateTenantLegalPublishGate,
  recordTenantLegalAcceptancesInDb,
  registerLegalDocumentVersionInDb,
  resolveLegalHoldPageDocs,
  seedCatalogLegalDocumentVersionsInDb,
} from '@/server/legal-resign-gate'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Member = { tenantId: string; userId: string }
let testDb: TestDb
let ownerA: Member
let ownerB: Member
const others: Array<[string, Member]> = []

const provision = (email: string, slug: string) =>
  testDb.db.asAuth({}, async (tx) => {
    const res = await tx.query<{ out_tenant_id: string; out_user_id: string }>('SELECT * FROM a1_self_service_provision_workspace($1, $2, $3, $4, $5, NULL)', [
      email,
      slug,
      slug,
      'lighting',
      'en',
    ])
    const row = res.rows[0] as { out_tenant_id: string; out_user_id: string }
    return { tenantId: row.out_tenant_id, userId: row.out_user_id }
  })

const sign = (session: Member) => recordTenantLegalAcceptancesInDb({ db: testDb.db, session, kinds: ALL_LEGAL_DOC_KINDS })
const held = async (session: Member) => (await evaluateTenantLegalPublishGate(testDb.db, session, { uiLocale: 'en' })).allowed === false

beforeAll(async () => {
  testDb = await createTestDb()
  await seedCatalogLegalDocumentVersionsInDb(testDb.db, { kinds: ALL_LEGAL_DOC_KINDS, effectiveAt: new Date('2026-01-01T00:00:00.000Z') })
  ownerA = await provision('owner-a@legal.example', 'legal-a')
  ownerB = await provision('owner-b@legal.example', 'legal-b')
  for (const role of ['ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER']) {
    const userId = randomUUID()
    await testDb.db.asPlatform({ staffId: randomUUID(), reason: 'test member' }, async (tx) => {
      await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [userId, `${role.toLowerCase()}@legal.example`])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [ownerA.tenantId, userId, role])
    })
    others.push([role, { tenantId: ownerA.tenantId, userId }])
  }
  await sign(ownerA)
  await sign(ownerB)
}, 120_000)

afterAll(async () => {
  await testDb.close()
})

describe('a new agreement version holds the workspace until its owner signs', () => {
  it('lets only the owner sign, and other workspaces that sign are not affected', async () => {
    expect(await held(ownerA)).toBe(false)
    await registerLegalDocumentVersionInDb(testDb.db, { kind: 'DPA', version: 'v9.0', effectiveAt: new Date('2026-02-01T00:00:00.000Z') })
    expect(await held(ownerA)).toBe(true)

    await sign(ownerB)
    for (const [role, member] of others) {
      await expect(sign(member), role).rejects.toMatchObject({ code: 'forbidden' })
      const page = await resolveLegalHoldPageDocs({ db: testDb.db, session: member, rawDocsQuery: undefined })
      expect(page.canSign, role).toBe(false)
      expect(page.requiredDocs, role).toEqual(['DPA'])
    }
    expect(await held(ownerA)).toBe(true)
    expect(await held(ownerB)).toBe(false)

    expect((await resolveLegalHoldPageDocs({ db: testDb.db, session: ownerA, rawDocsQuery: undefined })).canSign).toBe(true)
    await sign(ownerA)
    expect(await held(ownerA)).toBe(false)
  })
})
