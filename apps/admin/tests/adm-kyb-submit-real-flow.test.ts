// #115 /settings/verification: the owner submits a dossier into manual review. Real route handler, migrations and `admin`
// database entry; only the session is supplied.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { POST as submit } from '@/app/api/merchant/kyb/submissions/route'

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `a4050000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, OWNER, ADMIN, OUTSIDER] = [uid(1), uid(2), uid(11), uid(12), uid(13)]
const content = Buffer.from('%PDF-1.4 registration certificate')

describe('#115 KYB submission', () => {
  let tdb: TestDb
  let root: string
  const platform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const send = async (userId: string, tenantId = A) => {
    ctx.session = { tenantId, userId }
    const res = await submit(
      new Request(`${ORIGIN}/api/merchant/kyb/submissions`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          legalName: 'Acme Lighting Sdn Bhd',
          countryRegion: 'MY',
          registrationNumber: '202601000001',
          legalRepresentative: 'Lee',
          registeredAddress: 'Street 1',
          licenseFile: { name: 'reg.pdf', type: 'application/pdf', size: content.length, contentBase64: content.toString('base64') },
          ubos: [{ fullName: 'Lee', nationality: 'MY', residenceCountry: 'MY', ownershipBasisPoints: 10_000, isController: true }],
          uboDeclaration: true,
          supplementRemark: 'Please review',
        }),
      }),
    )
    return { status: res.status, body: await res.json() }
  }

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'kyb-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    vi.stubEnv('FIELD_ENCRYPTION_KEY', Buffer.alloc(32, 7).toString('base64'))
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const [id, slug] of [
      [A, 'acme'],
      [B, 'other'],
    ]) {
      await platform(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [id, slug],
      )
    }
    for (const [id, tenant, role] of [
      [OWNER, A, 'OWNER'],
      [ADMIN, A, 'ADMIN'],
      [OUTSIDER, B, 'OWNER'],
    ]) {
      await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [id, `${id}@t.test`])
      await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenant, id, role])
    }
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('needs a credited top-up, then files the case for review with an encrypted certificate', async () => {
    expect((await send(ADMIN)).status).toBe(403)
    expect(await send(OWNER)).toMatchObject({ status: 409, body: { reason: 'topup_required' } })
    expect(await platform('SELECT 1 FROM kyb_case')).toEqual([])

    await platform("INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1, 'USD', $2)", [A, OWNER])
    await platform(
      `INSERT INTO topup (tenant_id, currency, method, amount_minor, provider, provider_payment_id)
       VALUES ($1, 'USD', 'ONLINE', 9999, 'stripe', 'pi_1')`,
      [A],
    )
    await platform("UPDATE topup SET status = 'CREDITED' WHERE tenant_id = $1", [A])
    expect(await send(OWNER)).toMatchObject({ status: 201, body: { reviewMode: 'MANUAL_QUEUE' } })

    expect(await platform('SELECT tenant_id, status, legal_name, submitted_by FROM kyb_case')).toEqual([
      { tenant_id: A, status: 'IN_REVIEW', legal_name: 'Acme Lighting Sdn Bhd', submitted_by: OWNER },
    ])
    // 受益人与文件对平台角色有读取闸门，用所有者本人的身份读回
    const asOwner = <T>(sql: string) =>
      createEntryDb(tdb.appDriver, 'admin').asTenant(
        { tenantId: A, userId: OWNER, actor: 'MEMBER', readOnly: true },
        async (tx) => (await tx.query<T>(sql)).rows,
      )
    expect(await asOwner('SELECT full_name, is_ubo, is_controller FROM beneficial_owner')).toEqual([{ full_name: 'Lee', is_ubo: true, is_controller: true }])
    const [doc] = await asOwner<{ storage_key: string }>('SELECT storage_key FROM kyb_document')
    const stored = readFileSync(join(root, 'objects', doc?.storage_key ?? ''))
    expect(stored.includes(content.subarray(0, 8))).toBe(false)
    expect((await send(OWNER)).status).toBe(409)

    // 另一个租户看不到这些资料
    const other = await createEntryDb(tdb.appDriver, 'admin').asTenant({ tenantId: B, userId: OUTSIDER, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query('SELECT 1 FROM kyb_case'),
    )
    expect(other.rows).toEqual([])
  })
})
