// J4 / I1-04: in-process rollout configuration only. No release, network or database restart.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createEnvAndReleaseGovernanceService } from '../src/index.ts'

const staff = { staffId: '44b00000-3000-4000-8000-000000000001', reason: '合成商户灰度回退独立验收' }
const key = 'jfour.preview_guide'
// Frozen 0920 buckets for this key, not expectations computed by calling feature_enabled or its bucket function.
function fixture(bucket: number, suffix: number, industry = 'lighting') {
  const id = String(suffix).padStart(12, '0')
  return { bucket, tenantId: `44b00000-1000-4000-8000-${id}`, userId: `44b00000-2000-4000-8000-${id}`, industry }
}

const holdout = fixture(0, 15)
const invited = fixture(90, 39, 'appliance')
const merchants = [holdout, fixture(1, 311), fixture(24, 66), fixture(25, 441), invited, fixture(99, 11)]
let testDb: TestDb

beforeAll(async () => {
  testDb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  await testDb.db.asPlatform(staff, async (tx) => {
    await tx.query("INSERT INTO user_account(id,email,display_name,email_verified_at) VALUES ($1,'ops@cohort.example','Operator',now())", [staff.staffId])
    await tx.query("INSERT INTO staff_account(user_id,role) VALUES ($1,'OPERATIONS')", [staff.staffId])
    for (const { tenantId, userId, industry, bucket } of merchants) {
      const name = `cohort-${bucket}`
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
          VALUES ($1,$2,$3,$4,'MY',$5,'1.0','ACTIVE')`,
        [tenantId, name, name, name, industry],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name,email_verified_at) VALUES ($1,$2,'Synthetic owner',now())", [
        userId,
        `${name}@cohort.example`,
      ])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId, userId])
    }
  })
}, 120_000)

afterAll(async () => {
  await testDb?.close()
})

function services() {
  const ops = createEnvAndReleaseGovernanceService({ db: createEntryDb(testDb.appDriver, 'ops') })
  const admin = createEnvAndReleaseGovernanceService({ db: createEntryDb(testDb.appDriver, 'admin') })
  return {
    set: (rolloutPercent: number, enabled = true) =>
      ops.upsertFeatureFlag(staff, { key, description: 'Synthetic guide preview', enabled, rolloutPercent, industries: ['lighting'] }),
    override: (tenantId: string, enabled: boolean) =>
      ops.setTenantFeatureOverride(staff, { flagKey: key, tenantId, enabled, reason: 'Synthetic cohort exception' }),
    async cohort() {
      const active: number[] = []
      for (const { tenantId, userId, bucket } of merchants) {
        if (await admin.isFeatureEnabledForTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, key)) active.push(bucket)
      }
      return active
    },
  }
}

it('restores identical merchants on percentage rollback and preserves explicit exceptions across global shutdown and service recreation', async () => {
  const live = services()
  await live.set(0)
  expect(await live.cohort()).toEqual([])
  await live.set(1)
  expect(await live.cohort()).toEqual([0])
  await live.set(25)
  const pilot = await live.cohort()
  expect(pilot).toEqual([0, 1, 24])
  await live.set(100)
  expect(await live.cohort()).toEqual([0, 1, 24, 25, 99])
  await live.set(25)
  expect(await services().cohort()).toEqual(pilot)

  // Force an eligible merchant off and invite one outside both the industry and percentage.
  await live.override(holdout.tenantId, false)
  await live.override(invited.tenantId, true)
  const adjusted = await live.cohort()
  expect(adjusted).toEqual([1, 24, 90])
  await live.set(100)
  expect(await live.cohort()).toEqual([1, 24, 25, 90, 99])
  await live.set(25)
  expect(await live.cohort()).toEqual(adjusted)

  await live.set(25, false)
  expect(await live.cohort()).toEqual([])
  const restarted = services()
  expect(await restarted.cohort()).toEqual([])
  await restarted.set(25)
  expect(await restarted.cohort()).toEqual(adjusted)
  expect(await live.cohort()).toEqual(adjusted)
}, 30_000)
