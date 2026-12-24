import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ALL_LEGAL_DOC_KINDS } from '@/app/legal-hold/legal-hold-model'
import {
  recordTenantLegalAcceptancesInDb,
  registerLegalDocumentVersionInDb,
  resolveLegalHoldPageDocs,
  seedCatalogLegalDocumentVersionsInDb,
} from '@/server/legal-resign-gate'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

let testDb: TestDb
let session: { tenantId: string; userId: string }

const page = (docs?: string) => resolveLegalHoldPageDocs({ db: testDb.db, session, rawDocsQuery: docs })

beforeAll(async () => {
  testDb = await createTestDb()
  await seedCatalogLegalDocumentVersionsInDb(testDb.db, {
    kinds: ALL_LEGAL_DOC_KINDS,
    effectiveAt: new Date('2026-01-01T00:00:00.000Z'),
    requiresReacceptance: true,
  })
  session = await testDb.db.asAuth({}, async (tx) => {
    const res = await tx.query<{ out_tenant_id: string; out_user_id: string }>(
      "SELECT * FROM a1_self_service_provision_workspace('owner@legal.example', 'Legal Co', 'legal-co', 'lighting', 'en', NULL)",
    )
    const row = res.rows[0] as { out_tenant_id: string; out_user_id: string }
    return { tenantId: row.out_tenant_id, userId: row.out_user_id }
  })
}, 120_000)

afterAll(async () => {
  await testDb.close()
})

describe('/legal-hold after the agreements are accepted', () => {
  it('lists what is pending, clears once accepted, and asks again for a new version', async () => {
    expect((await page()).requiredDocs).toEqual(ALL_LEGAL_DOC_KINDS)

    await recordTenantLegalAcceptancesInDb({ db: testDb.db, session, kinds: ALL_LEGAL_DOC_KINDS })
    for (const docs of [undefined, 'TERMS,DPA']) {
      const cleared = await page(docs)
      expect(cleared.requiredDocs).toEqual([])
      expect(cleared.clearedReceipts?.map((r) => r.kind)).toEqual(ALL_LEGAL_DOC_KINDS)
    }

    await registerLegalDocumentVersionInDb(testDb.db, {
      kind: 'DPA',
      version: 'v9.0',
      effectiveAt: new Date('2026-02-01T00:00:00.000Z'),
      requiresReacceptance: true,
    })
    const again = await page()
    expect(again.requiredDocs).toEqual(['DPA'])
    expect(again.clearedReceipts).toBeUndefined()
  })
})
