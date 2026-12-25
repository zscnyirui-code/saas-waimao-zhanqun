// Every overview queue row leads to the page that handles it, and a business check carries the same code as on /kyb.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db', () => ({ hasConfiguredOpsDatabase: () => true, getOpsDb: () => state.db }))
vi.mock('@/server/ops-api-http', () => ({ currentOpsCookieSession: async () => null }))

import { toShortKybRef } from '@/app/kyb/kyb-review-model'
import { loadOpsLiveSectionData } from '@/server/ops-workbench-loader'

const STAFF = '00000000-0000-4000-8000-000000000000'
const TENANT = '11111111-0000-4000-8000-000000000000'
const CASE = '22222222-0000-4000-8000-000000000000'

let tdb: TestDb

describe('ops overview queue links', () => {
  beforeAll(async () => {
    tdb = await createTestDb()
    state.db = tdb.db
    process.env.OPS_OVERVIEW_PUBLIC_AGGREGATES = '1'
    await tdb.db.asPlatform({ staffId: STAFF, reason: 'one waiting business check for a test' }, async (tx) => {
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         SELECT $1, 'queue-link', 'Queue Link Co', 'Queue Link Co', 'MY', pack_code, version, 'ACTIVE' FROM pack_version LIMIT 1`,
        [TENANT],
      )
      await tx.query(
        `INSERT INTO kyb_case (id, tenant_id, legal_name, registration_country, registration_no, legal_representative, registered_address, status, submitted_at)
         VALUES ($1, $2, 'Queue Link Co', 'MY', 'REG-1', 'Lee', '1 Road', 'IN_REVIEW', now())`,
        [CASE, TENANT],
      )
    })
  }, 180_000)
  afterAll(async () => {
    await tdb.close()
  })

  it('a waiting business check links to its own review page', async () => {
    const data = await loadOpsLiveSectionData('overview')
    const [row] = data.overviewMetrics?.queueRows.kyb ?? []
    expect(row?.href).toBe(`/kyb/${CASE}`)
    expect(row?.ticketLabel).toBe(toShortKybRef(CASE))
  })
})
