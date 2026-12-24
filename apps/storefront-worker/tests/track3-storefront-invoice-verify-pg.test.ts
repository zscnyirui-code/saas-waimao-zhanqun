// STOREFRONT:/ & STOREFRONT-PUBLIC-DOMAIN-MOUNT：/_api/invoice-verify/:token 直连 pgEdge PostgreSQL 只读核验并严格隔离跨租户站点。
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { createStorefrontWorker } from '../src/index.ts'

const TENANT_A = 'b9f10000-0000-4000-8000-000000000001'
const TENANT_B = 'b9f10000-0000-4000-8000-000000000002'
const OWNER_A = 'b9f10000-0000-4000-8000-000000000011'
const OWNER_B = 'b9f10000-0000-4000-8000-000000000012'
const QUOTE_A = 'b9f10000-0000-4000-8000-000000000021'
const TOKEN_A = 'storefront-pg-invoice-verify-alpha-token-012345'

describe('STOREFRONT-INVOICE-VERIFY-PG · /_api/invoice-verify/:token live PostgreSQL edge verification', () => {
  let fx: TestDb
  let edgeDb: Db
  let adminDb: Db
  let issuedNumber = ''

  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
    edgeDb = createEntryDb(fx.appDriver, 'edge')
    adminDb = createEntryDb(fx.appDriver, 'admin')

    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
           ($1::uuid, 'inv-alpha', 'Alpha Precision Lighting Sdn Bhd', 'Alpha Precision', 'MY', 'lighting', '1.0', 'ACTIVE'),
           ($2::uuid, 'inv-bravo', 'Bravo Controls Pte Ltd', 'Bravo Controls', 'SG', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
           ($1::uuid, 'owner-a@inv-pg.example', 'Owner A', now()),
           ($2::uuid, 'owner-b@inv-pg.example', 'Owner B', now())`,
        [OWNER_A, OWNER_B],
      )
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status) VALUES
           ($1::uuid, $3::uuid, 'OWNER', 'ACTIVE'),
           ($2::uuid, $4::uuid, 'OWNER', 'ACTIVE')`,
        [TENANT_A, TENANT_B, OWNER_A, OWNER_B],
      )
    })

    await adminDb.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO quote (id, tenant_id, kind, currency, incoterm, incoterm_place, created_by)
         VALUES ($1::uuid, $2::uuid, 'PROFORMA', 'USD', 'FOB', 'Port Klang', $3::uuid)`,
        [QUOTE_A, TENANT_A, OWNER_A],
      )
      await tx.query(
        `INSERT INTO quote_line (tenant_id, quote_id, position, kind, description, quantity, unit, unit_price_minor, price_source)
         VALUES ($1::uuid, $2::uuid, 0, 'ITEM', 'Industrial High-Bay LED 200W', 50, 'pcs', 12000, 'MANUAL')`,
        [TENANT_A, QUOTE_A],
      )
      const issued = await tx.query<{ number: string }>(
        `UPDATE quote
            SET status = 'SENT',
                approved_by = $1::uuid,
                valid_until = now() + interval '14 days',
                public_token_hash = sha256(convert_to($2, 'UTF8'))
          WHERE tenant_id = $3::uuid AND id = $4::uuid
          RETURNING number`,
        [OWNER_A, TOKEN_A, TENANT_A, QUOTE_A],
      )
      issuedNumber = issued.rows[0]?.number ?? ''
      await tx.query(
        `INSERT INTO quote_version (tenant_id, quote_id, document)
         VALUES ($1::uuid, $2::uuid, $3::jsonb)`,
        [
          TENANT_A,
          QUOTE_A,
          JSON.stringify({
            schemaVersion: 1,
            sellerLegalName: 'Alpha Precision Lighting Sdn Bhd',
            kind: 'PROFORMA',
            number: issuedNumber,
            revision: 1,
            currency: 'USD',
            totalMinor: '600000',
            lines: [
              {
                position: 0,
                kind: 'ITEM',
                description: 'Industrial High-Bay LED 200W',
                quantity: '50.000',
                unit: 'pcs',
                unit_price_minor: '12000',
                amount_minor: '600000',
              },
            ],
          }),
        ],
      )
    })
  }, 180_000)

  afterAll(async () => {
    await fx?.close()
  })

  it('verifies a stored PostgreSQL proforma token on its own storefront host and returns valid:false on another tenant host or forged token', async () => {
    const runtime = createPlatformBackendRuntime()
    const hostA = runtime.siteEngine.allocatePlatformSubdomain(TENANT_A, 'inv-worker-alpha')
    const hostB = runtime.siteEngine.allocatePlatformSubdomain(TENANT_B, 'inv-worker-bravo')
    const minimalFiles = { '/index.html': { content: '<!doctype html><title>ok</title>', contentType: 'text/html; charset=utf-8' } }
    const pubA = await runtime.siteEngine.publishStaticRelease({ tenantId: TENANT_A, releaseId: 'rel-alpha-1', trustLevel: 'T2', files: minimalFiles })
    const pubB = await runtime.siteEngine.publishStaticRelease({ tenantId: TENANT_B, releaseId: 'rel-bravo-1', trustLevel: 'T2', files: minimalFiles })
    await runtime.adapters.edgeKv.putRoute({ hostname: hostA, tenantId: TENANT_A, releaseId: 'rel-alpha-1', storagePrefix: pubA.storagePrefix })
    await runtime.adapters.edgeKv.putRoute({ hostname: hostB, tenantId: TENANT_B, releaseId: 'rel-bravo-1', storagePrefix: pubB.storagePrefix })

    const worker = createStorefrontWorker({
      runtime,
      pgEdge: {
        edgeDb,
        resolveSiteTarget: ({ hostname, pointer }) => ({
          tenantId: pointer.tenantId,
          siteId: null,
          releaseId: pointer.releaseId,
          canonicalSiteUrl: `https://${hostname}`,
        }),
      },
    })

    // 1. Valid token on Tenant A's host -> valid: true with stored quoteNumber & beneficiaryName
    const okRes = await worker.fetch(new Request(`https://${hostA}/_api/invoice-verify/${encodeURIComponent(TOKEN_A)}`))
    expect(okRes.status).toBe(200)
    expect(okRes.headers.get('x-robots-tag')).toBe('noindex, nofollow')
    const okBody = await okRes.json()
    expect(okBody).toMatchObject({
      valid: true,
      quoteNumber: issuedNumber,
      beneficiaryName: 'Alpha Precision Lighting Sdn Bhd',
      currency: 'USD',
      totalMinor: '600000',
    })

    // 2. Tenant A's token probed on Tenant B's storefront host -> valid: false (strict tenant isolation)
    const crossTenantRes = await worker.fetch(new Request(`https://${hostB}/_api/invoice-verify/${encodeURIComponent(TOKEN_A)}`))
    expect(crossTenantRes.status).toBe(200)
    expect(await crossTenantRes.json()).toEqual({ valid: false })

    // 3. Forged token on Tenant A's host -> valid: false
    const forgedRes = await worker.fetch(new Request(`https://${hostA}/_api/invoice-verify/forged-token-00000000000000000`))
    expect(forgedRes.status).toBe(200)
    expect(await forgedRes.json()).toEqual({ valid: false })
  })
})
