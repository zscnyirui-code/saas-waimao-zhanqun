// OPS: a tenant or verification reference reads the same in Ops as on the merchant's screens, and Ops search finds it.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { makeShortCode } from '../../admin/src/app/settings/verification/verification-model'
import { toShortEntityRef as automationRef } from '../src/app/automation-control/automation-control-model'
import { toShortEntityRef as chargebackRef } from '../src/app/chargeback-cases/chargeback-case-model'
import { toDsarShortRef } from '../src/app/dsar-workflow/dsar-workflow-model'
import { toShortEntityRef as enforcementRef } from '../src/app/enforcement/enforcement-model'
import { toShortKybRef } from '../src/app/kyb/kyb-review-model'
import { maskTenantShortRef } from '../src/app/notice-authority/notice-authority-model'
import { toShortEntityRef as auditRef } from '../src/app/staff-audit/staff-audit-model'
import { toShortEntityRef as directoryRef } from '../src/app/tenant-directory/tenant-directory-model'
import { toShortEntityRef as offboardRef } from '../src/app/tenant-offboard/tenant-offboard-model'
import { toShortEntityRef as walletRef } from '../src/app/wallet-metering/wallet-metering-model'
import { toShortAppealTenantRef } from '../src/server/ops-appeals'
import { queryOpsTenantDirectoryRawFromDb } from '../src/server/ops-tenant-directory-loader'

const STAFF_ID = 'e7910000-0000-4000-8000-000000000001'
const TENANT = '0a205b55-ead3-4388-80e9-43b073486c03'
const CASE = '6d1c0e52-9b1f-4c7a-8f0e-2b3c4d5e6f70'

let tdb: TestDb

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(`INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ($1, 'admin@ref.example', 'Ops', now())`, [STAFF_ID])
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')`, [STAFF_ID])
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'ref-a', 'Ref A', 'Ref A', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT],
    )
  })
}, 180_000)

afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
})

describe('Ops references match the merchant form', () => {
  const tenant = makeShortCode(TENANT, 'TNT')

  it('writes one tenant code on every Ops page', () => {
    expect([
      directoryRef(TENANT, 'TNT'),
      toShortKybRef(TENANT, 'TNT'),
      automationRef(TENANT, 'TNT'),
      chargebackRef(TENANT, 'TNT'),
      toDsarShortRef(TENANT, 'TNT'),
      enforcementRef(TENANT, 'TNT'),
      maskTenantShortRef(TENANT),
      auditRef(TENANT, 'TNT'),
      offboardRef(TENANT, 'TNT'),
      walletRef(TENANT, 'TNT'),
      toShortAppealTenantRef(TENANT),
    ]).toEqual(Array(11).fill(tenant))
  })

  it('writes the verification case code the merchant sees', () => {
    expect(toShortKybRef(CASE, 'KYB')).toBe(makeShortCode(CASE, 'KYB'))
  })

  it('finds the tenant by the code the merchant reads out', async () => {
    for (const prefix of ['TNT', 'WSP']) {
      const found = await queryOpsTenantDirectoryRawFromDb(createEntryDb(tdb.appDriver, 'ops'), {
        staffId: STAFF_ID,
        search: makeShortCode(TENANT, prefix),
      } as Parameters<typeof queryOpsTenantDirectoryRawFromDb>[1])
      expect(found.map((row) => JSON.stringify(row)).join()).toContain('ref-a')
    }
  })
})
