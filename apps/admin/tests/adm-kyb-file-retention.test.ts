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
// all closed long ago: an authority's request, a payment dispute, reopened since, a hold that arrives mid-run, purged mid-run
const [ORDERED, DISPUTED, REOPENED, LATE, RACED] = [uid(5), uid(6), uid(7), uid(8), uid(9)]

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
    for (const [i, tenantId] of [OLD, KEPT, ACTIVE, DATED, ORDERED, DISPUTED, REOPENED, LATE, RACED].entries()) {
      const userId = uid(21 + i)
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

  const official = (tenantId: string) =>
    platform(
      `INSERT INTO official_request (tenant_id, authority, jurisdiction, request_type, received_via, summary)
       VALUES ($1, 'Neutral authority', 'MY', 'DATA_PRESERVATION', 'EMAIL', 'keep everything')`,
      [tenantId],
    )
  const close = (...ids: string[]) => platform("UPDATE tenant SET status = 'CLOSED', closed_at = now() - interval '100 days' WHERE id = ANY($1::uuid[])", [ids])
  // runs `between` after the list of due files is read and before the first one is deleted
  const purgeWith = (between: () => Promise<unknown>) => {
    const worker = createEntryDb(tdb.appDriver, 'worker')
    let calls = 0
    const db = {
      ...worker,
      asSystem: async <T>(...args: Parameters<typeof worker.asSystem<T>>) => {
        calls += 1
        if (calls === 2) await between()
        return worker.asSystem<T>(...args)
      },
    } as typeof worker
    return purgeExpiredKybFiles(db, { staticRoot: root, days: { default: 90 } })
  }

  it('keeps files under a legal hold or of a reopened workspace, and a hold that arrives mid-run', async () => {
    await close(ORDERED, DISPUTED, REOPENED)
    await platform("UPDATE tenant SET status = 'ACTIVE' WHERE id = $1", [REOPENED])
    expect((await platform<{ closed_at: unknown }>('SELECT closed_at FROM tenant WHERE id = $1', [REOPENED]))[0]?.closed_at).toBeNull()
    await official(ORDERED)
    // a dispute needs a whole quote and payment behind it; only its tenant and status matter here
    await tdb.admin.query('ALTER TABLE dispute DROP CONSTRAINT IF EXISTS dispute_tenant_id_payment_request_id_provider_currency_fkey')
    await platform(
      `INSERT INTO dispute (tenant_id, payment_request_id, provider, provider_dispute_id, currency, amount_minor, opened_at)
       VALUES ($1, gen_random_uuid(), 'PAYPAL', 'held-1', 'USD', 1, now())`,
      [DISPUTED],
    )
    // KEPT stays under its own longer period
    expect(await purgeExpiredKybFiles(createEntryDb(tdb.appDriver, 'worker'), { staticRoot: root, days: { default: 90, VN: 3650 } })).toEqual({
      purged: 0,
      failed: 0,
    })
    expect([ORDERED, DISPUTED, REOPENED].map(files)).toEqual([2, 2, 2])

    await platform("UPDATE tenant SET status = 'ACTIVE' WHERE id = $1", [KEPT])
    await close(LATE)
    expect(await purgeWith(() => official(LATE))).toEqual({ purged: 0, failed: 0 })
    expect(files(LATE)).toBe(2)
  })

  it('writes no deletion record for a file another run already marked', async () => {
    await close(RACED)
    const result = await purgeWith(() =>
      createEntryDb(tdb.appDriver, 'worker').asSystem({ workflowKey: 'test.race', runId: '2' }, (tx) =>
        tx.query(
          'UPDATE kyb_document SET storage_key = NULL, file_name = NULL, doc_number_enc = NULL, ocr_fields_enc = NULL, purged_at = now() WHERE tenant_id = $1',
          [RACED],
        ),
      ),
    )
    expect(result).toEqual({ purged: 0, failed: 0 })
    expect(await platform("SELECT 1 FROM audit_log WHERE action = 'kyb.document.purge' AND tenant_id = $1", [RACED])).toEqual([])
  })
})
