// Track 2 #094 /settings/audit: step-up verified CSV export through POST /api/audit/exports with real admin database entry.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import {
  computeMerchantTotpCodeAt,
  confirmMerchantTotpFactorInDb,
  enrollMerchantTotpFactorInDb,
} from '../../../packages/db-repositories/src/merchant-auth-pg.ts'

const ctx = vi.hoisted(() => ({
  session: null as { tenantId: string; userId: string } | null,
  getDb: vi.fn(),
}))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => ctx.session,
  requireSession: async () => ctx.session,
}))

import { GET as listAuditEvents } from '@/app/api/audit/events/route'
import { POST as exportAuditCsv } from '@/app/api/audit/exports/route'
import { containsRawUuid } from '@/app/settings/audit/audit-log-model'
import { totpEnv } from '@/server/auth'

const ORIGIN = 'https://admin.neutral-host.test'

describe('#094 merchant audit step-up CSV export', () => {
  let tdb: TestDb
  let ownerA = { tenantId: '', userId: '', totpKey: '' }
  let viewerA = { tenantId: '', userId: '', totpKey: '' }
  let ownerB = { tenantId: '', userId: '', totpKey: '' }

  const nextCode = (base32Key: string) => {
    vi.setSystemTime(Date.now() + 31_000)
    return computeMerchantTotpCodeAt(base32Key, Date.now())
  }

  const postExport = (who: { tenantId: string; userId: string } | null, body: unknown, stepUpHeader?: string) => {
    ctx.session = who
    return exportAuditCsv(
      new Request(`${ORIGIN}/api/audit/exports`, {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          'content-type': 'application/json',
          ...(stepUpHeader !== undefined ? { 'X-Step-Up-Code': stepUpHeader } : {}),
        },
        body: JSON.stringify(body),
      }),
    )
  }

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-24T10:00:00.000Z'))
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('SESSION_SECRET', 'test-only-audit-export-secret-0123456789')
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)

    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const one = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(`${sql} RETURNING id`, params)).rows[0]?.id ?? ''

      const tenantA = await one(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ('audit-a', 'Audit Tenant A', 'Audit Tenant A', 'US', 'lighting', '1.0', 'ACTIVE')`,
        [],
      )
      const tenantB = await one(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ('audit-b', 'Audit Tenant B', 'Audit Tenant B', 'US', 'lighting', '1.0', 'ACTIVE')`,
        [],
      )

      const userOwnerA = await one(`INSERT INTO user_account (email, display_name) VALUES ('owner@audit-a.test', '=Owner A')`, [])
      const userViewerA = await one(`INSERT INTO user_account (email, display_name) VALUES ('viewer@audit-a.test', 'Viewer A')`, [])
      const userOwnerB = await one(`INSERT INTO user_account (email, display_name) VALUES ('owner@audit-b.test', 'Owner B')`, [])

      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status) VALUES
         ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE'),
         ($1::uuid, $3::uuid, 'VIEWER', 'ACTIVE'),
         ($4::uuid, $5::uuid, 'OWNER', 'ACTIVE')`,
        [tenantA, userOwnerA, userViewerA, tenantB, userOwnerB],
      )

      ownerA = { tenantId: tenantA, userId: userOwnerA, totpKey: '' }
      viewerA = { tenantId: tenantA, userId: userViewerA, totpKey: '' }
      ownerB = { tenantId: tenantB, userId: userOwnerB, totpKey: '' }
    })

    await db.asTenant({ tenantId: ownerA.tenantId, userId: ownerA.userId, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata, created_at) VALUES
         ($1::uuid, 'USER', $2::uuid, 'site.published', 'site_release', '11111111-1111-4111-8111-111111111111'::uuid, '{"summary":"Published release"}'::jsonb, '2026-12-23T12:00:00Z'),
         ($1::uuid, 'USER', $2::uuid, 'member.invited', 'invite', '22222222-2222-4222-8222-222222222222'::uuid, '{"summary":"=Formula payload"}'::jsonb, '2026-12-24T08:00:00Z')`,
        [ownerA.tenantId, ownerA.userId],
      )
    })

    await db.asTenant({ tenantId: ownerB.tenantId, userId: ownerB.userId, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata, created_at) VALUES
         ($1::uuid, 'USER', $2::uuid, 'site.published', 'site_release', '33333333-3333-4333-8333-333333333333'::uuid, '{"summary":"Tenant B secret release"}'::jsonb, '2026-12-24T08:30:00Z')`,
        [ownerB.tenantId, ownerB.userId],
      )
    })

    for (const acct of [ownerA, viewerA, ownerB]) {
      const enrolled = await enrollMerchantTotpFactorInDb(db, {
        userId: acct.userId,
        accountEmail: `${acct.userId}@audit.test`,
        env: totpEnv(),
      })
      acct.totpKey = enrolled.base32Key
      await confirmMerchantTotpFactorInDb(db, {
        userId: acct.userId,
        code: nextCode(acct.totpKey),
        env: totpEnv(),
      })
    }
  })

  afterAll(async () => {
    vi.useRealTimers()
    await tdb?.close()
  })

  it('rejects wrong TOTP, non-admin VIEWER role, and invalid Gregorian calendar bounds', async () => {
    const badTotp = await postExport(ownerA, { format: 'csv', stepUpCode: '000000', filters: {} }, '000000')
    expect(badTotp.status).toBe(403)

    const viewerCode = nextCode(viewerA.totpKey)
    const viewerRes = await postExport(viewerA, { format: 'csv', stepUpCode: viewerCode, filters: {} }, viewerCode)
    expect(viewerRes.status).toBe(403)

    const feb30Code = nextCode(ownerA.totpKey)
    const feb30Res = await postExport(ownerA, { format: 'csv', stepUpCode: feb30Code, filters: { from: '2026-02-30' } }, feb30Code)
    expect(feb30Res.status).toBe(400)
  })

  it('exports tenant-isolated redacted CSV on valid OWNER TOTP and records audit.exported receipt', async () => {
    const code = nextCode(ownerA.totpKey)
    const res = await postExport(
      ownerA,
      {
        format: 'csv',
        stepUpCode: code,
        filters: { category: 'MEMBER', from: '2026-12-24', to: '2026-12-24' },
      },
      code,
    )
    expect(res.status).toBe(201)
    const body = (await res.json()) as {
      exportId: string
      status: string
      createdAt: string
      recordCount: number
      csv: string
    }
    expect(body.exportId).toMatch(/^EXP-[A-Z0-9]{6}$/)
    expect(body.status).toBe('READY')
    expect(body.recordCount).toBe(1)
    expect(containsRawUuid(body.csv)).toBe(false)
    expect(body.csv).not.toContain('Tenant B secret release')
    expect(body.csv).toContain("'=Owner A")
    expect(body.csv).toContain("'=Formula payload")

    ctx.session = ownerA
    const listRes = await listAuditEvents(new Request(`${ORIGIN}/api/audit/events?limit=10`))
    expect(listRes.status).toBe(200)
    const listed = (await listRes.json()) as { events: Array<{ action: string }> }
    expect(listed.events.some((e) => e.action === 'audit.exported')).toBe(true)
  })
})
