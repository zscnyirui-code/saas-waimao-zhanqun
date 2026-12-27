// /site must not call a site published and reachable while the platform has it offline.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import type { AdminSession } from '../src/server/session'
import { loadSiteOverview } from '../src/server/site-overview'

const uid = (n: number) => `0f550000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANTS = [uid(1), uid(2), uid(3), uid(4)]

describe('site overview of an offline site', () => {
  let tdb: TestDb

  beforeAll(async () => {
    tdb = await createTestDb()
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [i, [status, siteStatus]] of [
        ['ACTIVE', 'SUBDOMAIN_ONLY'],
        ['ACTIVE', 'OFFLINE'],
        ['ACTIVE', 'FROZEN'],
        ['SUSPENDED', 'SUBDOMAIN_ONLY'],
      ].entries()) {
        const tenantId = TENANTS[i] as string
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, site_status)
           VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', $3, $4)`,
          [tenantId, `overview-${i}`, status, siteStatus],
        )
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [uid(20 + i), `o${i}@overview.test`])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, uid(20 + i)])
        await tx.query("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en'])", [tenantId])
      }
    })
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('reports frozen, taken-down and suspended sites as offline', async () => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    const offline = await Promise.all(
      TENANTS.map(async (tenantId, i) => (await loadSiteOverview(db, { tenantId, userId: uid(20 + i), role: 'OWNER' } as AdminSession))?.offline),
    )
    expect(offline).toEqual([false, true, true, true])
  })
})
