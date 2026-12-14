// Independent D1-PUBLIC-INQUIRY-INSERT-PG acceptance test.
// All tenants, sites, idempotency keys, and buyer payloads are synthetic fixtures.
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import * as repositories from '@platform/db-repositories'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

type Target = { tenantId: string; siteId?: string | null }
type Submission = {
  idempotencyKey: string
  message: string
  consent: Record<string, unknown>
  buyerName?: string | null
  buyerEmail?: string | null
  buyerCountry?: string | null
  language?: string | null
  subject?: string | null
  utm?: Record<string, string>
}
type AcceptFn = (db: Db, target: Target, input: Submission) => Promise<{ accepted: true }>

function loadAcceptFn(): AcceptFn {
  const fn = (repositories as unknown as { acceptPublicInquiryInDb?: AcceptFn }).acceptPublicInquiryInDb
  if (typeof fn !== 'function') {
    throw new Error('Missing public repository export acceptPublicInquiryInDb')
  }
  return fn
}

const uid = (n: number) => `d1000000-1111-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = uid(1)
const TENANT_B = uid(2)
const SITE_A = uid(11)
const SITE_B = uid(12)
const UNKNOWN_SITE = uid(99)
const ACCEPTED = { accepted: true }

let fx: TestDb
let edge: Db
let appUserDb: Db

async function auditInquiryRows(tenantId: string, idempotencyKey: string) {
  return fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const res = await tx.query<{
      tenant_id: string
      site_id: string | null
      channel: string
      status: string
      idempotency_key: string
      buyer_name: string | null
      buyer_email: string | null
      buyer_country: string | null
      message: string
      consent: Record<string, unknown> | null
      assignee_id: string | null
    }>(
      `SELECT tenant_id, site_id, channel, status, idempotency_key,
              buyer_name, buyer_email, buyer_country, message, consent, assignee_id
         FROM inquiry
        WHERE tenant_id = $1 AND idempotency_key = $2`,
      [tenantId, idempotencyKey],
    )
    return res.rows
  })
}

beforeAll(async () => {
  const files = loadMigrations()
  expect(files.some((f) => f.name === '0500_d1_inquiry_intake.sql')).toBe(true)
  fx = await createTestDb({ files, cache: false })
  edge = createEntryDb(fx.appDriver, 'edge')
  appUserDb = createEntryDb(fx.appDriver, 'admin')
  await fx.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
      ('${TENANT_A}', 'd1-pub-inq-a', 'Synthetic Export A Ltd', '合成外贸甲', 'VN', 'lighting', '1.0'),
      ('${TENANT_B}', 'd1-pub-inq-b', 'Synthetic Export B Ltd', '合成外贸乙', 'MY', 'lighting', '1.0');
    INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES
      ('${SITE_A}', '${TENANT_A}', 'en', ARRAY['en'], 'LIVE'),
      ('${SITE_B}', '${TENANT_B}', 'en', ARRAY['en'], 'LIVE');
    RESET ROLE;
  `)
}, 120_000)

afterAll(async () => {
  await fx?.close()
})

describe('D1-PUBLIC-INQUIRY-INSERT-PG: public edge write-only inquiry intake', () => {
  it('fixture control: app_public has column INSERT on inquiry and no SELECT privilege', async () => {
    const res = await edge.asPublic({ tenantId: TENANT_A }, (tx) =>
      tx.query(`SELECT current_user::text AS role,
                       has_column_privilege(current_user, 'inquiry', 'idempotency_key', 'INSERT') AS can_insert,
                       has_table_privilege(current_user, 'inquiry', 'SELECT') AS can_select`),
    )
    expect(res.rows).toStrictEqual([{ role: 'app_public', can_insert: true, can_select: false }])
  })

  it('inserts one WEB_FORM NEW row via edge asPublic and returns only an opaque acknowledgement', async () => {
    const accept = loadAcceptFn()
    const key = 'd1-idem-key-first-0001'
    const spy = vi.spyOn(edge, 'asPublic')
    try {
      const receipt = await accept(
        edge,
        { tenantId: TENANT_A, siteId: SITE_A },
        {
          idempotencyKey: key,
          buyerName: 'Synthetic Buyer',
          buyerEmail: 'buyer.alpha@example.invalid',
          buyerCountry: 'US',
          language: 'en',
          subject: 'Fixture LED Quote',
          message: 'Requesting MOQ and lead time for fixture industrial lamps.',
          consent: { version: '2026-01', acceptedAt: '2026-12-14T00:00:00Z' },
          utm: { source: 'search', medium: 'organic' },
        },
      )
      expect(receipt).toStrictEqual(ACCEPTED)
      expect(Object.keys(receipt)).toStrictEqual(['accepted'])
      expect(spy).toHaveBeenCalledWith(expect.objectContaining({ tenantId: TENANT_A }), expect.any(Function))
    } finally {
      spy.mockRestore()
    }

    const rows = await auditInquiryRows(TENANT_A, key)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      tenant_id: TENANT_A,
      site_id: SITE_A,
      channel: 'WEB_FORM',
      status: 'NEW',
      idempotency_key: key,
      buyer_name: 'Synthetic Buyer',
      buyer_email: 'buyer.alpha@example.invalid',
      buyer_country: 'US',
      assignee_id: null,
    })
  })

  it('same tenant + same idempotencyKey (sequential and concurrent) writes exactly 1 row with identical receipt', async () => {
    const accept = loadAcceptFn()
    const key = 'd1-idem-key-replay-0002'
    const payload: Submission = {
      idempotencyKey: key,
      buyerEmail: 'replay.buyer@example.invalid',
      message: 'First submission payload for replay idempotency check.',
      consent: { version: '2026-01', accepted: true },
    }
    const concurrent = await Promise.all([
      accept(edge, { tenantId: TENANT_A, siteId: SITE_A }, payload),
      accept(edge, { tenantId: TENANT_A, siteId: SITE_A }, payload),
      accept(edge, { tenantId: TENANT_A, siteId: SITE_A }, payload),
    ])
    const replay = await accept(
      edge,
      { tenantId: TENANT_A, siteId: SITE_A },
      {
        ...payload,
        message: 'Modified replay payload that must not overwrite original row.',
      },
    )
    expect([...concurrent, replay]).toStrictEqual([ACCEPTED, ACCEPTED, ACCEPTED, ACCEPTED])

    const rows = await auditInquiryRows(TENANT_A, key)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.message).toBe(payload.message)
  })

  it('cross-tenant submissions with the exact same idempotencyKey persist independently', async () => {
    const accept = loadAcceptFn()
    const sharedKey = 'd1-idem-key-shared-0003'
    const [rA, rB] = await Promise.all([
      accept(
        edge,
        { tenantId: TENANT_A, siteId: SITE_A },
        {
          idempotencyKey: sharedKey,
          message: 'Tenant A inquiry message.',
          consent: { version: 'v1' },
        },
      ),
      accept(
        edge,
        { tenantId: TENANT_B, siteId: SITE_B },
        {
          idempotencyKey: sharedKey,
          message: 'Tenant B inquiry message.',
          consent: { version: 'v1' },
        },
      ),
    ])
    expect([rA, rB]).toStrictEqual([ACCEPTED, ACCEPTED])

    const rowsA = await auditInquiryRows(TENANT_A, sharedKey)
    const rowsB = await auditInquiryRows(TENANT_B, sharedKey)
    expect(rowsA).toHaveLength(1)
    expect(rowsB).toHaveLength(1)
    expect(rowsA[0]?.tenant_id).toBe(TENANT_A)
    expect(rowsA[0]?.message).toBe('Tenant A inquiry message.')
    expect(rowsB[0]?.tenant_id).toBe(TENANT_B)
    expect(rowsB[0]?.message).toBe('Tenant B inquiry message.')
  })

  it('propagates real database transaction failures (e.g., foreign key violation) and writes 0 rows', async () => {
    const accept = loadAcceptFn()
    const key = 'd1-idem-key-fkfail-0004'
    await expect(
      accept(
        edge,
        { tenantId: TENANT_A, siteId: UNKNOWN_SITE },
        {
          idempotencyKey: key,
          message: 'Should fail on site foreign key constraint.',
          consent: { version: 'v1' },
        },
      ),
    ).rejects.toThrow()

    expect(await auditInquiryRows(TENANT_A, key)).toStrictEqual([])
  })

  it('rejects non-edge DB entry, invalid idempotencyKey, and forbidden extra fields without writing rows', async () => {
    const accept = loadAcceptFn()
    const validKey = 'd1-idem-key-reject-0005'
    await expect(
      accept(appUserDb, { tenantId: TENANT_A, siteId: SITE_A }, { idempotencyKey: validKey, message: 'Wrong entry role.', consent: { version: 'v1' } }),
    ).rejects.toThrow()

    await expect(
      accept(edge, { tenantId: TENANT_A, siteId: SITE_A }, { idempotencyKey: 'short', message: 'Key too short.', consent: { version: 'v1' } }),
    ).rejects.toThrow()

    await expect(
      accept(edge, { tenantId: TENANT_A, siteId: SITE_A }, {
        idempotencyKey: validKey,
        message: 'Attempted status override.',
        consent: { version: 'v1' },
        status: 'SPAM',
      } as unknown as Submission),
    ).rejects.toThrow()

    expect(await auditInquiryRows(TENANT_A, validKey)).toStrictEqual([])
  })
})
