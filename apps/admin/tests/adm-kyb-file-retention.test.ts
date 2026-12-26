// A4-11: verification files are deleted when their retention ends, and only then. Real migrations, the real submit
// function, the `worker` database entry and real files.
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseKybRetentionDays, purgeExpiredKybFiles } from '@/server/kyb-file-retention'
import { submitKybDossier } from '@/server/kyb-submission'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const uid = (n: number) => `a4110000-0000-4000-8000-${String(n).padStart(12, '0')}`
// closed long ago (MY), closed but kept longer (VN), active, active with a date set by the platform
const [OLD, KEPT, ACTIVE, DATED] = [uid(1), uid(2), uid(3), uid(4)]

describe('A4-11 verification file retention', () => {
  let tdb: TestDb
  let root: string
  const platform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const files = (tenantId: string) => {
    const dir = join(root, 'objects', 'kyb', tenantId)
    return existsSync(dir) ? readdirSync(dir).length : 0
  }
  const purge = (days: Record<string, number>, staticRoot = root) =>
    purgeExpiredKybFiles(createEntryDb(tdb.appDriver, 'worker'), { staticRoot, days: parseKybRetentionDays(days) })

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'kyb-purge-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    vi.stubEnv('FIELD_ENCRYPTION_KEY', Buffer.alloc(32, 5).toString('base64'))
    tdb = await createTestDb()
    for (const [i, tenantId] of [OLD, KEPT, ACTIVE, DATED].entries()) {
      const userId = uid(11 + i)
      const country = tenantId === KEPT ? 'VN' : 'MY'
      await platform(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenantId, `tenant-${i}`],
      )
      await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [userId, `${userId}@t.test`])
      await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
      await platform("INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1, 'USD', $2)", [tenantId, userId])
      await platform(
        `INSERT INTO topup (tenant_id, currency, method, amount_minor, provider, provider_payment_id)
         VALUES ($1, 'USD', 'ONLINE', 9999, 'stripe', $2)`,
        [tenantId, `pi_${i}`],
      )
      await platform("UPDATE topup SET status = 'CREDITED' WHERE tenant_id = $1", [tenantId])
      await submitKybDossier(createEntryDb(tdb.appDriver, 'admin'), { tenantId, userId } as never, {
        legalName: `Company ${i}`,
        countryRegion: country,
        registrationNumber: '201801012345',
        legalRepresentative: 'Rep',
        registeredAddress: '1 Test Road',
        file: { name: 'reg.pdf', type: 'application/pdf', bytes: Buffer.from(`%PDF-1.4 ${i}`) },
        ubos: [{ fullName: 'Person', nationality: 'MY', residenceCountry: 'MY', ownershipBasisPoints: 10_000, isController: true }],
        supplementRemark: '',
      })
    }
    await platform("UPDATE tenant SET status = 'CLOSED', closed_at = now() - interval '100 days' WHERE id IN ($1, $2)", [OLD, KEPT])
    // only a platform program session sees KYB files without a view request
    await createEntryDb(tdb.appDriver, 'worker').asSystem({ workflowKey: 'test.set_date', runId: '1' }, (tx) =>
      tx.query('UPDATE kyb_document SET purge_after = current_date - 1 WHERE tenant_id = $1', [DATED]),
    )
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('deletes only what is due, keeps a record, and does nothing the second time', async () => {
    // a wrong storage directory: nothing is marked as deleted
    await expect(purge({ default: 90 }, join(root, 'elsewhere'))).rejects.toThrow()
    // no periods configured: only the file with a deletion date goes
    expect(await purge({})).toEqual({ purged: 1, failed: 0 })
    expect([OLD, KEPT, ACTIVE, DATED].map(files)).toEqual([2, 2, 2, 0])

    expect(await purge({ default: 90, VN: 3650 })).toEqual({ purged: 1, failed: 0 })
    expect([OLD, KEPT, ACTIVE, DATED].map(files)).toEqual([0, 2, 2, 0])
    expect(await purge({ default: 90, VN: 3650 })).toEqual({ purged: 0, failed: 0 })

    const records = await platform<{ tenant_id: string }>(
      "SELECT tenant_id::text AS tenant_id FROM audit_log WHERE action = 'kyb.document.purge' AND actor_type = 'SYSTEM' ORDER BY tenant_id",
    )
    expect(records.map((r) => r.tenant_id)).toEqual([OLD, DATED])
    expect(() => parseKybRetentionDays({ default: 0 })).toThrow()
  })
})
