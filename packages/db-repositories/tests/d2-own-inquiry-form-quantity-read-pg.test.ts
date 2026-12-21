// D2-OWN-INQUIRY-FORM-QUANTITY-READ-PG: independent acceptance test.
// Verifies read-only PG merchant inquiry detail readback for unbound WEB_FORM/CONTACT_FORM
// explicit finite positive procurement quantity and form source without leaking intake_signals.
import type { Db, TenantCtx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { acceptPublicInquiryInDb } from '@platform/db-repositories/public-inquiry-intake'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const uid = (n: number) => `d2f90000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = uid(1)
const TENANT_B = uid(2)
const SITE_A = uid(11)
const SITE_B = uid(12)
const PRODUCT_A = uid(21)

const SALES = uid(101)
const OWNER = uid(102)
const VIEWER = uid(103)
const EDITOR = uid(104)
const OTHER_SALES = uid(105)

const KEY_ALPHA = 'd2-fq-alpha-00000001'
const KEY_BETA = 'd2-fq-beta-000000002'
const KEY_UNFILLED = 'd2-fq-unfilled-00003'
const KEY_VIEWED_PROD = 'd2-fq-viewed-prod-04'
const KEY_NON_CONTACT = 'd2-fq-quote-form-005'

const ID_BAD_ZERO = uid(201)
const ID_BAD_NEG = uid(202)
const ID_BAD_STRING = uid(203)
const ID_BAD_BOOL = uid(204)
const ID_BAD_NULL = uid(205)
const ID_BAD_OBJ = uid(206)
const ID_BAD_INF = uid(207)
const ID_ITEM_BOUND = uid(208)
const ID_PRODUCT_IDS_BOUND = uid(209)
const ID_EMAIL_CHANNEL = uid(210)
const ID_TEST = uid(211)
const ID_SPAM = uid(212)
const ID_UNASSIGNED = uid(213)

const MSG_ALPHA = 'Need outdoor floodlights for logistics yard phase 1.'
const MSG_BETA = 'Custom linear profile inquiry for showroom ceiling.'
const MSG_UNFILLED = 'Please quote 500 pcs at USD 18 each for 2027 catalog.'

let fixture: TestDb
let edgeDb: Db
let memberDb: Db
let idAlpha = ''
let idBeta = ''
let idUnfilled = ''
let idViewedProd = ''
let idNonContact = ''
let baseline: Awaited<ReturnType<typeof snapshot>>

async function readOwnMessage(inquiryId: string, userId = SALES, tenantId = TENANT_A, conn = memberDb) {
  const entry = '@platform/db-repositories/own-inquiry-message'
  const { getOwnInquiryMessageInDb } = await import(entry)
  return getOwnInquiryMessageInDb(conn, tenantId, userId, inquiryId)
}

async function adminRowsByKey(tenantId: string, key: string) {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query<{ id: string; message: string; intake_signals: Record<string, unknown> }>(
        `SELECT id, message, intake_signals
           FROM inquiry
          WHERE tenant_id = $1::uuid AND idempotency_key = $2`,
        [tenantId, key],
      )
    ).rows
  })
}

async function snapshot() {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT
        ARRAY(SELECT (id, xmin::text)::text FROM inquiry ORDER BY id) AS versions,
        (SELECT count(*)::int FROM inquiry_item) AS items,
        (SELECT count(*)::int FROM inquiry_event) AS events,
        (SELECT count(*)::int FROM audit_log) AS logs`)
    ).rows
  })
}

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  edgeDb = createEntryDb(fixture.appDriver, 'edge')
  memberDb = createEntryDb(fixture.appDriver, 'admin')

  await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, sales_sees_own_inquiries_only) VALUES
      ('${TENANT_A}', 'd2-fq-tenant-a', 'Synthetic FQ A', '甲', 'CN', 'lighting', '1.0', 'ACTIVE', false),
      ('${TENANT_B}', 'd2-fq-tenant-b', 'Synthetic FQ B', '乙', 'CN', 'lighting', '1.0', 'ACTIVE', true);
    INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES
      ('${SITE_A}', '${TENANT_A}', 'en', ARRAY['en'], 'LIVE'),
      ('${SITE_B}', '${TENANT_B}', 'en', ARRAY['en'], 'LIVE');
    INSERT INTO user_account (id, email, display_name) VALUES
      ('${SALES}', 'sales@fq.example.test', 'Sales'),
      ('${OWNER}', 'owner@fq.example.test', 'Owner'),
      ('${VIEWER}', 'viewer@fq.example.test', 'Viewer'),
      ('${EDITOR}', 'editor@fq.example.test', 'Editor'),
      ('${OTHER_SALES}', 'other@fq.example.test', 'Other Sales');
    INSERT INTO membership (tenant_id, user_id, role) VALUES
      ('${TENANT_A}', '${SALES}', 'SALES'),
      ('${TENANT_A}', '${OWNER}', 'OWNER'),
      ('${TENANT_A}', '${VIEWER}', 'VIEWER'),
      ('${TENANT_A}', '${EDITOR}', 'EDITOR'),
      ('${TENANT_B}', '${OTHER_SALES}', 'SALES');`)

  // 1) Normal unbound CONTACT_FORM submissions through the real public write-only repository
  const rAlpha = await acceptPublicInquiryInDb(
    edgeDb,
    { tenantId: TENANT_A, siteId: SITE_A },
    {
      idempotencyKey: KEY_ALPHA,
      message: MSG_ALPHA,
      consent: { explicit: true, source: 'storefront_form' },
      buyerName: 'Alice Meyer',
      buyerEmail: 'alice@nord.example.test',
      intakeSignals: { entryKind: 'CONTACT_FORM', requestedQuantity: 350, releaseId: 'rel-1', honeypot: '' },
    },
  )
  const rBeta = await acceptPublicInquiryInDb(
    edgeDb,
    { tenantId: TENANT_A, siteId: SITE_A },
    {
      idempotencyKey: KEY_BETA,
      message: MSG_BETA,
      consent: { explicit: true, source: 'storefront_form' },
      buyerName: 'Bob Rossi',
      buyerEmail: 'bob@sud.example.test',
      intakeSignals: { entryKind: 'CONTACT_FORM', requestedQuantity: 12.5, releaseId: 'rel-1' },
    },
  )
  // Same-key replay of first submission with tampered quantity & message must not overwrite or duplicate
  const rAlphaReplay = await acceptPublicInquiryInDb(
    edgeDb,
    { tenantId: TENANT_A, siteId: SITE_A },
    {
      idempotencyKey: KEY_ALPHA,
      message: 'TAMPERED replay message',
      consent: { explicit: true, source: 'storefront_form' },
      buyerName: 'Alice Meyer',
      buyerEmail: 'alice@nord.example.test',
      intakeSignals: { entryKind: 'CONTACT_FORM', requestedQuantity: 999, releaseId: 'rel-2' },
    },
  )
  expect([rAlpha, rBeta, rAlphaReplay]).toStrictEqual([{ accepted: true }, { accepted: true }, { accepted: true }])

  // Unfilled CONTACT_FORM with numbers in message body
  await acceptPublicInquiryInDb(
    edgeDb,
    { tenantId: TENANT_A, siteId: SITE_A },
    {
      idempotencyKey: KEY_UNFILLED,
      message: MSG_UNFILLED,
      consent: { explicit: true, source: 'storefront_form' },
      intakeSignals: { entryKind: 'CONTACT_FORM', releaseId: 'rel-1' },
    },
  )
  // Bound via viewed_product_ids
  await acceptPublicInquiryInDb(
    edgeDb,
    { tenantId: TENANT_A, siteId: SITE_A },
    {
      idempotencyKey: KEY_VIEWED_PROD,
      message: 'Viewed a product before submitting.',
      consent: { explicit: true, source: 'storefront_form' },
      viewedProductIds: [PRODUCT_A],
      intakeSignals: { entryKind: 'CONTACT_FORM', requestedQuantity: 64, releaseId: 'rel-1' },
    },
  )
  // Non-CONTACT_FORM entryKind
  await acceptPublicInquiryInDb(
    edgeDb,
    { tenantId: TENANT_A, siteId: SITE_A },
    {
      idempotencyKey: KEY_NON_CONTACT,
      message: 'Quote form without product.',
      consent: { explicit: true, source: 'storefront_form' },
      intakeSignals: { entryKind: 'QUOTE_FORM', requestedQuantity: 70, releaseId: 'rel-1' },
    },
  )

  const alphaRows = await adminRowsByKey(TENANT_A, KEY_ALPHA)
  const betaRows = await adminRowsByKey(TENANT_A, KEY_BETA)
  const unfilledRows = await adminRowsByKey(TENANT_A, KEY_UNFILLED)
  const viewedRows = await adminRowsByKey(TENANT_A, KEY_VIEWED_PROD)
  const nonContactRows = await adminRowsByKey(TENANT_A, KEY_NON_CONTACT)
  expect(alphaRows).toHaveLength(1)
  expect(betaRows).toHaveLength(1)
  expect(alphaRows[0]?.message).toBe(MSG_ALPHA)
  expect(alphaRows[0]?.intake_signals?.requestedQuantity).toBe(350)

  idAlpha = alphaRows[0]?.id ?? ''
  idBeta = betaRows[0]?.id ?? ''
  idUnfilled = unfilledRows[0]?.id ?? ''
  idViewedProd = viewedRows[0]?.id ?? ''
  idNonContact = nonContactRows[0]?.id ?? ''

  // Assign the accepted inquiries to SALES and insert edge-case fixtures
  await fixture.admin.execInTransaction(`SET LOCAL ROLE app_platform;
    UPDATE inquiry SET assignee_id = '${SALES}'
     WHERE id IN ('${idAlpha}', '${idBeta}', '${idUnfilled}', '${idViewedProd}', '${idNonContact}');

    INSERT INTO inquiry (id, tenant_id, assignee_id, channel, status, is_test, message, intake_signals, product_ids) VALUES
      ('${ID_BAD_ZERO}', '${TENANT_A}', '${SALES}', 'WEB_FORM', 'NEW', false, 'Zero quantity', '{"entryKind":"CONTACT_FORM","requestedQuantity":0}', '{}'),
      ('${ID_BAD_NEG}', '${TENANT_A}', '${SALES}', 'WEB_FORM', 'NEW', false, 'Negative quantity', '{"entryKind":"CONTACT_FORM","requestedQuantity":-20}', '{}'),
      ('${ID_BAD_STRING}', '${TENANT_A}', '${SALES}', 'WEB_FORM', 'NEW', false, 'String quantity', '{"entryKind":"CONTACT_FORM","requestedQuantity":"120"}', '{}'),
      ('${ID_BAD_BOOL}', '${TENANT_A}', '${SALES}', 'WEB_FORM', 'NEW', false, 'Boolean quantity', '{"entryKind":"CONTACT_FORM","requestedQuantity":true}', '{}'),
      ('${ID_BAD_NULL}', '${TENANT_A}', '${SALES}', 'WEB_FORM', 'NEW', false, 'Null quantity', '{"entryKind":"CONTACT_FORM","requestedQuantity":null}', '{}'),
      ('${ID_BAD_OBJ}', '${TENANT_A}', '${SALES}', 'WEB_FORM', 'NEW', false, 'Object quantity', '{"entryKind":"CONTACT_FORM","requestedQuantity":{"v":10}}', '{}'),
      ('${ID_BAD_INF}', '${TENANT_A}', '${SALES}', 'WEB_FORM', 'NEW', false, 'Overflow quantity', '{"entryKind":"CONTACT_FORM","requestedQuantity":1e309}', '{}'),
      ('${ID_ITEM_BOUND}', '${TENANT_A}', '${SALES}', 'WEB_FORM', 'NEW', false, 'Item bound inquiry', '{"entryKind":"CONTACT_FORM","requestedQuantity":64}', '{}'),
      ('${ID_PRODUCT_IDS_BOUND}', '${TENANT_A}', '${SALES}', 'WEB_FORM', 'NEW', false, 'Product IDs bound', '{"entryKind":"CONTACT_FORM","requestedQuantity":64}', ARRAY['${PRODUCT_A}']::uuid[]),
      ('${ID_EMAIL_CHANNEL}', '${TENANT_A}', '${SALES}', 'EMAIL', 'NEW', false, 'Email channel', '{"entryKind":"CONTACT_FORM","requestedQuantity":80}', '{}'),
      ('${ID_TEST}', '${TENANT_A}', '${SALES}', 'WEB_FORM', 'NEW', true, 'Test inquiry', '{"entryKind":"CONTACT_FORM","requestedQuantity":90}', '{}'),
      ('${ID_SPAM}', '${TENANT_A}', '${SALES}', 'WEB_FORM', 'SPAM', false, 'Spam inquiry', '{"entryKind":"CONTACT_FORM","requestedQuantity":90}', '{}'),
      ('${ID_UNASSIGNED}', '${TENANT_A}', NULL, 'WEB_FORM', 'NEW', false, 'Unassigned inquiry', '{"entryKind":"CONTACT_FORM","requestedQuantity":45}', '{}');

    INSERT INTO inquiry_item (tenant_id, inquiry_id, position, product_name, quantity) VALUES
      ('${TENANT_A}', '${ID_ITEM_BOUND}', 0, 'Synthetic Floodlight', 64);`)

  baseline = await snapshot()
}, 120_000)

afterEach(async () => {
  expect(await snapshot()).toStrictEqual(baseline)
})

afterAll(async () => {
  await fixture?.close()
})

describe('D2-OWN-INQUIRY-FORM-QUANTITY-READ-PG', () => {
  it('reads distinct valid unbound WEB_FORM/CONTACT_FORM quantities in one read-only query without leaking intake_signals', async () => {
    const scopes: TenantCtx[] = []
    const counts: number[] = []
    const observed: Db = {
      ...memberDb,
      asTenant(ctx, fn) {
        scopes.push(ctx)
        return memberDb.asTenant(ctx, (tx) =>
          fn({
            ...tx,
            async query<R>(sql: string, params?: readonly unknown[]) {
              const result = await tx.query<R>(sql, params)
              counts.push(result.rows.length)
              return result
            },
          }),
        )
      },
    }

    const alpha = await readOwnMessage(idAlpha, SALES, TENANT_A, observed)
    const beta = await readOwnMessage(idBeta, SALES, TENANT_A)

    expect(alpha).toStrictEqual({
      id: idAlpha,
      message: MSG_ALPHA,
      formQuantity: { entryKind: 'CONTACT_FORM', quantity: 350 },
    })
    expect(beta).toStrictEqual({
      id: idBeta,
      message: MSG_BETA,
      formQuantity: { entryKind: 'CONTACT_FORM', quantity: 12.5 },
    })

    // Whitelist keys only: no intake_signals, unit, price, quote, or product fields
    expect(Object.keys(alpha ?? {}).sort()).toStrictEqual(['formQuantity', 'id', 'message'])
    expect(Object.keys((alpha as { formQuantity?: Record<string, unknown> })?.formQuantity ?? {}).sort()).toStrictEqual(['entryKind', 'quantity'])
    expect(scopes).toMatchObject([{ tenantId: TENANT_A, userId: SALES, actor: 'MEMBER', readOnly: true }])
    expect(counts).toStrictEqual([1])
  })

  it('omits formQuantity when unfilled or invalid without guessing from message body', async () => {
    const unfilled = await readOwnMessage(idUnfilled)
    expect(unfilled).toStrictEqual({ id: idUnfilled, message: MSG_UNFILLED })
    expect(Object.keys(unfilled ?? {}).sort()).toStrictEqual(['id', 'message'])

    for (const [inquiryId, expectedMsg] of [
      [ID_BAD_ZERO, 'Zero quantity'],
      [ID_BAD_NEG, 'Negative quantity'],
      [ID_BAD_STRING, 'String quantity'],
      [ID_BAD_BOOL, 'Boolean quantity'],
      [ID_BAD_NULL, 'Null quantity'],
      [ID_BAD_OBJ, 'Object quantity'],
      [ID_BAD_INF, 'Overflow quantity'],
    ] as const) {
      const row = await readOwnMessage(inquiryId)
      expect(row).toStrictEqual({ id: inquiryId, message: expectedMsg })
      expect(row).not.toHaveProperty('formQuantity')
    }
  })

  it('keeps original detail contract for bound products, non-CONTACT_FORM, non-WEB_FORM, test, and spam rows', async () => {
    expect(await readOwnMessage(idViewedProd)).toStrictEqual({ id: idViewedProd, message: 'Viewed a product before submitting.' })
    expect(await readOwnMessage(ID_ITEM_BOUND)).toStrictEqual({ id: ID_ITEM_BOUND, message: 'Item bound inquiry' })
    expect(await readOwnMessage(ID_PRODUCT_IDS_BOUND)).toStrictEqual({ id: ID_PRODUCT_IDS_BOUND, message: 'Product IDs bound' })
    expect(await readOwnMessage(idNonContact)).toStrictEqual({ id: idNonContact, message: 'Quote form without product.' })
    expect(await readOwnMessage(ID_EMAIL_CHANNEL)).toStrictEqual({ id: ID_EMAIL_CHANNEL, message: 'Email channel' })

    expect(await readOwnMessage(ID_TEST)).toBeNull()
    expect(await readOwnMessage(ID_SPAM)).toBeNull()
  })

  it('does not widen existing role, assignment scope, or cross-tenant permissions', async () => {
    expect(await readOwnMessage(ID_UNASSIGNED, SALES, TENANT_A)).toBeNull()
    expect(await readOwnMessage(idAlpha, OWNER, TENANT_A)).toBeNull()
    expect(await readOwnMessage(idAlpha, OTHER_SALES, TENANT_B)).toBeNull()

    await expect(readOwnMessage(idAlpha, VIEWER, TENANT_A)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(readOwnMessage(idAlpha, EDITOR, TENANT_A)).rejects.toMatchObject({ code: 'forbidden' })
  })
})
