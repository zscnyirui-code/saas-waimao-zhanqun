// Wave 1 PR-01 (#2296): Real PostgreSQL DSAR portability export and buyer erasure coverage
// for dedicated inquiry.shipping_address and inquiry.preferred_call_time columns.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { acceptPublicInquiryInDb } from '../../../packages/db-repositories/src/public-inquiry-intake.ts'
import { buildBuyerExport, buyerRefForAddress, eraseBuyer } from '../src/server/dsar-buyer-data'

const uid = (n: number) => `d5a20000-2222-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_ID = uid(1)
const SITE_ID = uid(11)
const OWNER_ID = uid(21)
const STAFF_ID = uid(31)
const CONTACT_ID = uid(41)
const QUOTE_ID = uid(51)
const BUYER_EMAIL = 'clara.dsar@munich-optics.example.invalid'
const STREET_ADDR = 'Landsberger Str. 318, Haus C, 80687 Muenchen'
const CALL_SLOT = '16:30 UTC'

let fx: TestDb
let edgeDb: ReturnType<typeof createEntryDb>
let adminDb: ReturnType<typeof createEntryDb>
let opsDb: ReturnType<typeof createEntryDb>

beforeAll(async () => {
  fx = await createTestDb({ files: loadMigrations(), cache: false })
  edgeDb = createEntryDb(fx.appDriver, 'edge')
  adminDb = createEntryDb(fx.appDriver, 'admin')
  opsDb = createEntryDb(fx.appDriver, 'ops')

  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO user_account (id, email, display_name) VALUES
       ($1, 'owner@dsar-pr01.example.invalid', 'Owner'),
       ($2, 'staff@dsar-pr01.example.invalid', 'Staff')`,
      [OWNER_ID, STAFF_ID],
    )
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')`, [STAFF_ID])
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'dsar-pr01', 'DSAR PR01 Lighting Ltd', '甲照明', 'DE', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT_ID],
    )
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [TENANT_ID, OWNER_ID])
    await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES ($1, $2, 'en', ARRAY['en'], 'LIVE')`, [SITE_ID, TENANT_ID])
    await tx.query(`INSERT INTO contact (id, tenant_id, name, email, source) VALUES ($1, $2, 'Clara Hoffman', $3, 'INQUIRY')`, [
      CONTACT_ID,
      TENANT_ID,
      BUYER_EMAIL,
    ])
  })
}, 120_000)

afterAll(async () => {
  await fx?.close()
}, 60_000)

describe('PR #2296: DSAR export and erasure for inquiry.shipping_address and inquiry.preferred_call_time', () => {
  it('exports both columns in DSAR portability JSON and blanks both on quote-retained inquiries while deleting unquoted inquiries on erasure', async () => {
    let sampleInquiryId = ''
    let callInquiryId = ''

    await acceptPublicInquiryInDb(
      edgeDb,
      { tenantId: TENANT_ID, siteId: SITE_ID },
      {
        idempotencyKey: 'dsar-pr01-sample-0001',
        buyerName: 'Clara Hoffman',
        buyerEmail: BUYER_EMAIL,
        shippingAddress: STREET_ADDR,
        message: 'Sample kit order with shipping address.',
        consent: { explicit: true, source: 'storefront_form', value: 'on' },
      },
      (id) => {
        sampleInquiryId = id
      },
    )

    await acceptPublicInquiryInDb(
      edgeDb,
      { tenantId: TENANT_ID, siteId: SITE_ID },
      {
        idempotencyKey: 'dsar-pr01-call-0002',
        buyerName: 'Clara Hoffman',
        buyerEmail: BUYER_EMAIL,
        preferredCallTime: CALL_SLOT,
        message: 'Book engineering call.',
        consent: { explicit: true, source: 'storefront_form', value: 'on' },
      },
      (id) => {
        callInquiryId = id
      },
    )

    expect(sampleInquiryId).toMatch(/^[0-9a-f-]{36}$/i)
    expect(callInquiryId).toMatch(/^[0-9a-f-]{36}$/i)

    // Attach an issued SENT quote to sampleInquiryId so R-120 retains and blanks it during erasure
    await adminDb.asTenant({ tenantId: TENANT_ID, userId: OWNER_ID, actor: 'MEMBER' }, async (tx) => {
      await tx.query(`INSERT INTO quote (id, tenant_id, kind, inquiry_id, contact_id, currency, created_by) VALUES ($1, $2, 'QUOTE', $3, $4, 'USD', $5)`, [
        QUOTE_ID,
        TENANT_ID,
        sampleInquiryId,
        CONTACT_ID,
        OWNER_ID,
      ])
      await tx.query(
        `INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source) VALUES ($1, $2, 'Optical Sample Kit', 2, 3900, 'MANUAL')`,
        [TENANT_ID, QUOTE_ID],
      )
      await tx.query(
        `UPDATE quote SET status = 'SENT', approved_by = $2, valid_until = now() + interval '30 days', public_token_hash = sha256('dsar-pr01-quote-token-000001'::bytea) WHERE id = $1`,
        [QUOTE_ID, OWNER_ID],
      )
      await tx.query(`INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ($1, $2, '{}')`, [TENANT_ID, QUOTE_ID])
    })

    const exported = await opsDb.asPlatform({ staffId: STAFF_ID, reason: 'dsar portability export test' }, async (tx) => {
      const ref = await buyerRefForAddress(tx, TENANT_ID, BUYER_EMAIL)
      return buildBuyerExport(tx, { tenantId: TENANT_ID, buyer: ref, requestRef: 'DSAR-PR2296-01' })
    })
    const parsed = JSON.parse(exported.file) as {
      data: { inquiries: Array<{ id: string; shipping_address: string | null; preferred_call_time: string | null }> }
    }
    expect(parsed.data.inquiries).toHaveLength(2)
    expect(parsed.data.inquiries.find((i) => i.id === sampleInquiryId)).toMatchObject({
      shipping_address: STREET_ADDR,
      preferred_call_time: null,
    })
    expect(parsed.data.inquiries.find((i) => i.id === callInquiryId)).toMatchObject({
      shipping_address: null,
      preferred_call_time: CALL_SLOT,
    })

    const erased = await opsDb.asPlatform({ staffId: STAFF_ID, reason: 'dsar erasure test' }, async (tx) => {
      const ref = await buyerRefForAddress(tx, TENANT_ID, BUYER_EMAIL)
      return eraseBuyer(tx, TENANT_ID, ref)
    })
    expect(erased.deleted.inquiries).toBe(1)
    expect(erased.deleted.inquiriesBlanked).toBe(1)

    const remainingRows = await opsDb.asPlatform({ staffId: STAFF_ID, reason: 'verify blanked columns' }, async (tx) => {
      const res = await tx.query<{
        id: string
        buyer_name: string | null
        buyer_email: string | null
        shipping_address: string | null
        preferred_call_time: string | null
        message: string
      }>(`SELECT id, buyer_name, buyer_email, shipping_address, preferred_call_time, message FROM inquiry WHERE tenant_id = $1::uuid`, [TENANT_ID])
      return res.rows
    })
    expect(remainingRows).toStrictEqual([
      {
        id: sampleInquiryId,
        buyer_name: null,
        buyer_email: null,
        shipping_address: null,
        preferred_call_time: null,
        message: '[erased]',
      },
    ])
  }, 120_000)
})
