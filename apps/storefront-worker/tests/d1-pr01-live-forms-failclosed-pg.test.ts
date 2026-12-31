// Wave 1 PR-01 (#2296): Real PostgreSQL (PGlite + full migrations + app_public RLS) live storefront intake test
// verifying Purchase/sample-checkout shipping_address, Consult/book-a-call preferred_call_time, merchant extraFields,
// and fail-closed HTTP 400 (never 200/202 accepted) on unrecognized, malformed, or unpersistable fields.

import { type FactRecord, factRef } from '@platform/core'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompileInput, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { createStorefrontWorker } from '../src/index.ts'

const uid = (n: number) => `d1510000-2222-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_ID = uid(1)
const SITE_ID = uid(11)
const OWNER_ID = uid(21)
const MEMBER_ID = uid(31)
const FACT_PRICE = uid(91)
const RELEASE_ID = 'rel-pr01-pg-1451'

let fx: TestDb
let edgeDb: Db
let ipCounter = 10

function nextIp(): string {
  ipCounter += 1
  return `198.51.100.${(ipCounter % 200) + 10}`
}

async function readStoredInquiries() {
  return fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const res = await tx.query<{
      id: string
      idempotency_key: string
      buyer_name: string | null
      buyer_email: string | null
      buyer_phone: string | null
      buyer_company: string | null
      buyer_country: string | null
      shipping_address: string | null
      preferred_call_time: string | null
      subject: string | null
      message: string
      intake_signals: Record<string, unknown>
    }>(
      `SELECT id, idempotency_key, buyer_name, buyer_email, buyer_phone, buyer_company,
              buyer_country::text AS buyer_country, shipping_address, preferred_call_time,
              subject, message, intake_signals
         FROM inquiry
        WHERE tenant_id = $1
        ORDER BY received_at ASC, id ASC`,
      [TENANT_ID],
    )
    return res.rows
  })
}

beforeAll(async () => {
  const files = loadMigrations()
  expect(files.some((f) => f.name === '1451_d1_inquiry_shipping_and_call_time.sql')).toBe(true)
  fx = await createTestDb({ files, cache: false })
  edgeDb = createEntryDb(fx.appDriver, 'edge')

  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'pr01-pg-forms', 'PR01 Industrial Lighting Ltd', '甲照明', 'DE', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT_ID],
    )
    await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'owner@pr01.example.invalid', 'Owner PR01')`, [OWNER_ID])
    await tx.query(`INSERT INTO membership (id, tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'OWNER', 'ACTIVE')`, [MEMBER_ID, TENANT_ID, OWNER_ID])
    await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES ($1, $2, 'en', ARRAY['en'], 'LIVE')`, [SITE_ID, TENANT_ID])
  })
}, 120_000)

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

afterAll(async () => {
  await fx?.close()
}, 60_000)

async function buildLivePgWorker() {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)

  const runtime = createPlatformBackendRuntime()
  const host = runtime.siteEngine.allocatePlatformSubdomain(TENANT_ID, 'pr01-live-pg')
  const baseUrl = `https://${host}`

  const demo = buildDemoCompileInput()
  const renderer = createStaticSiteRenderer()
  const confirmedFacts = new Map<string, FactRecord>(demo.confirmedFacts)
  confirmedFacts.set(FACT_PRICE, {
    id: FACT_PRICE,
    subjectType: 'PRODUCT',
    subjectId: null,
    attributeKey: 'sample_price',
    value: { t: 'text', text: 'USD 45 / sample kit' },
    status: 'CONFIRMED',
    riskLevel: 'LOW',
    validUntil: null,
  })

  const blk = (type: string, props: Record<string, unknown>) => ({
    type,
    props: { ...(renderer.fullBlockRegistry.get(type)?.defaults ?? {}), ...props },
  })

  const contactBlocks = [
    blk('Purchase', {
      id: 'sample-box',
      _v: 1,
      _variant: 'sample-checkout',
      title: 'Order Sample Kit',
      priceSummary: factRef(FACT_PRICE),
      options: [],
      terms: [],
      steps: [],
      paymentMethods: ['Wire Transfer'],
      hostedCheckoutUrl: 'https://checkout.example/sample',
    }),
    blk('Consult', {
      id: 'book-call',
      _v: 1,
      _variant: 'book-a-call',
      title: 'Book an Engineering Call',
      submitLabel: 'Schedule Call',
      consentText: 'I agree to process my contact details.',
      successMessage: 'Call scheduled.',
      channels: [],
      salesReps: [],
      slots: ['09:30 UTC', '15:00 UTC'],
      wizardSteps: [],
    }),
    blk('InquiryForm', {
      id: 'custom-rfq',
      _v: 1,
      title: 'Custom RFQ',
      submitLabel: 'Send RFQ',
      consentText: 'I agree to RFQ processing.',
      successMessage: 'RFQ received.',
      extraFields: ['company', 'phone', 'country', 'quantity'],
    }),
  ]

  const pages: CompileInput['site']['pages'] = demo.site.pages.map((p) =>
    p.type === 'CONTACT'
      ? {
          ...p,
          document: {
            schemaVersion: 1,
            locales: {
              en: { root: { props: { title: 'Contact' } }, content: contactBlocks },
              'zh-CN': { root: { props: { title: '联系' } }, content: contactBlocks },
            },
          },
        }
      : p,
  )

  const artifact = renderer.compileStaticSiteRelease({
    ...demo,
    tenantId: TENANT_ID,
    releaseId: RELEASE_ID,
    baseUrl,
    confirmedFacts,
    inquiryForm: {
      fields: [
        { key: 'name', labelEn: 'Name', labelZh: '姓名', required: true },
        { key: 'email', labelEn: 'Email', labelZh: '邮箱', required: true },
        { key: 'target_port', labelEn: 'Destination Port', labelZh: '目的港', required: false },
        { key: 'message', labelEn: 'Message', labelZh: '需求', required: true },
      ],
      postSubmitMessageEn: 'Thank you.',
      postSubmitMessageZh: '感谢您的询盘。',
    },
    site: {
      ...demo.site,
      pages,
    },
  })

  await runtime.siteEngine.publishStaticRelease({
    tenantId: TENANT_ID,
    releaseId: RELEASE_ID,
    trustLevel: 'T2',
    servingState: 'NORMAL',
    files: artifact.files,
  })

  const worker = createStorefrontWorker({
    runtime,
    pgEdge: {
      edgeDb,
      resolveSiteTarget: ({ hostname }) =>
        hostname === host ? { tenantId: TENANT_ID, siteId: SITE_ID, releaseId: RELEASE_ID, canonicalSiteUrl: `${baseUrl}/` } : null,
    },
  })

  return { worker, baseUrl, artifact }
}

describe('PR-01 (#2296) live PostgreSQL persistence & fail-closed HTTP 400 contract', () => {
  it('verifies app_public has INSERT-only privilege on shipping_address and preferred_call_time (zero SELECT/UPDATE)', async () => {
    const res = await edgeDb.asPublic({ tenantId: TENANT_ID }, (tx) =>
      tx.query(`SELECT has_column_privilege(current_user, 'inquiry', 'shipping_address', 'INSERT') AS ins_addr,
                       has_column_privilege(current_user, 'inquiry', 'preferred_call_time', 'INSERT') AS ins_slot,
                       has_column_privilege(current_user, 'inquiry', 'shipping_address', 'SELECT') AS sel_addr,
                       has_column_privilege(current_user, 'inquiry', 'preferred_call_time', 'SELECT') AS sel_slot,
                       has_table_privilege(current_user, 'inquiry', 'UPDATE') AS upd_inq`),
    )
    expect(res.rows).toStrictEqual([
      {
        ins_addr: true,
        ins_slot: true,
        sel_addr: false,
        sel_slot: false,
        upd_inq: false,
      },
    ])
  })

  it('persists Purchase/sample-checkout shipping_address, Consult/book-a-call preferred_call_time, and merchant extraFields end-to-end into PostgreSQL', async () => {
    const { worker, baseUrl, artifact } = await buildLivePgWorker()
    const contactHtml = artifact.files['contact/index.html']?.content ?? ''
    expect(contactHtml).toContain('name="address"')
    expect(contactHtml).toContain('name="slot"')
    expect(contactHtml).toContain('name="target_port"')

    // 1. Purchase/sample-checkout form POST -> dedicated inquiry.shipping_address column (NOT leaked into inquiry.message)
    const sampleFd = new FormData()
    sampleFd.set('idempotencyKey', 'pr01-pg-sample-checkout-001')
    sampleFd.set('name', 'Clara Meyer')
    sampleFd.set('email', 'clara@lichtwerk.example.invalid')
    sampleFd.set('address', 'Industriestr. 14, Gate B\n80331 Munich, Germany')
    sampleFd.set('message', '2x HB-150 4000K DALI2 engineering samples')
    sampleFd.set('consent', 'on')
    sampleFd.set('cf-turnstile-response', 'test-turnstile-pass')

    const sampleRes = await worker.fetch(
      new Request(`${baseUrl}/_api/inquiry`, {
        method: 'POST',
        headers: {
          Origin: baseUrl,
          Referer: `${baseUrl}/contact`,
          'cf-connecting-ip': nextIp(),
          'cf-ipcountry': 'DE',
          'x-inquiry-receipt-mode': 'durable-ref',
        },
        body: sampleFd,
      }),
    )
    expect(sampleRes.status).toBe(202)
    const sampleReceipt = (await sampleRes.json()) as { accepted?: boolean; receiptRef?: string }
    expect(sampleReceipt.accepted).toBe(true)
    expect(sampleReceipt.receiptRef).toMatch(/^INQ-[0-9A-F]{16}$/)

    // 2. Consult/book-a-call form POST -> dedicated inquiry.preferred_call_time column
    const consultParams = new URLSearchParams({
      idempotencyKey: 'pr01-pg-book-a-call-002',
      name: 'Elena Rossi',
      email: 'elena@rossiproject.example.invalid',
      slot: '15:00 UTC',
      message: 'Need photometric IES files for warehouse tender',
      consent: 'on',
      'cf-turnstile-response': 'test-turnstile-pass',
    })
    const consultRes = await worker.fetch(
      new Request(`${baseUrl}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
          Origin: baseUrl,
          Referer: `${baseUrl}/contact`,
          'cf-connecting-ip': nextIp(),
          'cf-ipcountry': 'IT',
          'x-inquiry-receipt-mode': 'durable-ref',
        },
        body: consultParams.toString(),
      }),
    )
    expect(consultRes.status).toBe(202)

    // 3. Merchant InquiryForm with custom published field target_port + built-in extraFields (company, phone, country, quantity)
    const customParams = new URLSearchParams({
      idempotencyKey: 'pr01-pg-custom-extra-003',
      name: 'Henrik Larsen',
      email: 'henrik@nordicport.example.invalid',
      company: 'Nordic Port Logistics A/S',
      phone: '+45-33-112233',
      country: 'Denmark',
      quantity: '400',
      target_port: 'Aarhus Container Terminal',
      message: 'CIF Aarhus quotation for 400 marine floodlights.',
      consent: 'on',
      'cf-turnstile-response': 'test-turnstile-pass',
    })
    const customRes = await worker.fetch(
      new Request(`${baseUrl}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
          Origin: baseUrl,
          Referer: `${baseUrl}/contact`,
          'cf-connecting-ip': nextIp(),
        },
        body: customParams.toString(),
      }),
    )
    expect(customRes.status).toBe(202)

    // 4. JSON submission with shippingAddress, preferredCallTime, and explicit extraFields object
    const jsonRes = await worker.fetch(
      new Request(`${baseUrl}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          Origin: baseUrl,
          Referer: `${baseUrl}/contact`,
          'cf-connecting-ip': nextIp(),
        },
        body: JSON.stringify({
          idempotencyKey: 'pr01-pg-json-both-004',
          buyerName: 'Nadia Benali',
          buyerEmail: 'nadia@casalumina.example.invalid',
          shippingAddress: 'Zone Industrielle Ain Sebaa, Lot 18, Casablanca',
          preferredCallTime: '09:30 UTC',
          extraFields: { incoterm: 'CIF Casablanca', voltage: '230V 50Hz' },
          message: 'Sample kit plus 15-minute engineering review.',
          consent: true,
          turnstileToken: 'test-turnstile-pass',
        }),
      }),
    )
    expect(jsonRes.status).toBe(202)

    const rows = await readStoredInquiries()
    const sampleRow = rows.find((r) => r.idempotency_key === 'pr01-pg-sample-checkout-001')
    expect(sampleRow).toMatchObject({
      buyer_name: 'Clara Meyer',
      buyer_email: 'clara@lichtwerk.example.invalid',
      shipping_address: 'Industriestr. 14, Gate B\n80331 Munich, Germany',
      preferred_call_time: null,
      message: '2x HB-150 4000K DALI2 engineering samples',
    })
    // PII shipping_address must live in dedicated shipping_address column, NOT leaked in plain message
    expect(sampleRow?.message).not.toContain('Industriestr. 14')

    const consultRow = rows.find((r) => r.idempotency_key === 'pr01-pg-book-a-call-002')
    expect(consultRow).toMatchObject({
      buyer_name: 'Elena Rossi',
      buyer_email: 'elena@rossiproject.example.invalid',
      shipping_address: null,
      preferred_call_time: '15:00 UTC',
      message: 'Need photometric IES files for warehouse tender',
    })

    const customRow = rows.find((r) => r.idempotency_key === 'pr01-pg-custom-extra-003')
    expect(customRow).toMatchObject({
      buyer_name: 'Henrik Larsen',
      buyer_company: 'Nordic Port Logistics A/S',
      buyer_phone: '+45-33-112233',
      buyer_country: 'DK',
    })
    expect(customRow?.intake_signals).toMatchObject({ requestedQuantity: 400 })
    expect(customRow?.message).toContain('target_port: Aarhus Container Terminal')
    expect(customRow?.message).toContain('CIF Aarhus quotation for 400 marine floodlights.')

    const jsonRow = rows.find((r) => r.idempotency_key === 'pr01-pg-json-both-004')
    expect(jsonRow).toMatchObject({
      shipping_address: 'Zone Industrielle Ain Sebaa, Lot 18, Casablanca',
      preferred_call_time: '09:30 UTC',
    })
    expect(jsonRow?.message).toContain('incoterm: CIF Casablanca')
    expect(jsonRow?.message).toContain('voltage: 230V 50Hz')
  })

  it('fails closed with HTTP 400 (never 200/202 accepted) and writes zero rows if any submitted field is unrecognized, malformed, or unpersistable', async () => {
    const { worker, baseUrl } = await buildLivePgWorker()
    const beforeCount = (await readStoredInquiries()).length

    const badFormCases: readonly { readonly label: string; readonly fields: Record<string, string> }[] = [
      {
        label: 'unrecognized form field',
        fields: {
          idempotencyKey: 'pr01-bad-form-unknown-01',
          name: 'Buyer One',
          email: 'b1@corp.example.invalid',
          message: 'Valid message',
          unmapped_field: 'would have been dropped',
          consent: 'on',
          'cf-turnstile-response': 'test-turnstile-pass',
        },
      },
      {
        label: 'whitespace-only shipping address',
        fields: {
          idempotencyKey: 'pr01-bad-form-blank-addr-02',
          name: 'Buyer Two',
          email: 'b2@corp.example.invalid',
          address: '    ',
          message: 'Sample request with blank address',
          consent: 'on',
          'cf-turnstile-response': 'test-turnstile-pass',
        },
      },
      {
        label: 'whitespace-only preferred call time slot',
        fields: {
          idempotencyKey: 'pr01-bad-form-blank-slot-03',
          name: 'Buyer Three',
          email: 'b3@corp.example.invalid',
          slot: '   ',
          message: 'Call request with blank slot',
          consent: 'on',
          'cf-turnstile-response': 'test-turnstile-pass',
        },
      },
      {
        label: 'over-length preferred call time slot (>200 chars)',
        fields: {
          idempotencyKey: 'pr01-bad-form-long-slot-04',
          name: 'Buyer Four',
          email: 'b4@corp.example.invalid',
          slot: 'S'.repeat(205),
          message: 'Call request with oversized slot',
          consent: 'on',
          'cf-turnstile-response': 'test-turnstile-pass',
        },
      },
      {
        label: 'unpersistable typed country overflowing combined message limit',
        fields: {
          idempotencyKey: 'pr01-bad-form-overflow-country-05',
          name: 'Buyer Five',
          email: 'b5@corp.example.invalid',
          country: 'Custom Freeform Region Not ISO',
          message: 'M'.repeat(9990),
          consent: 'on',
          'cf-turnstile-response': 'test-turnstile-pass',
        },
      },
    ]

    for (const tc of badFormCases) {
      const res = await worker.fetch(
        new Request(`${baseUrl}/_api/inquiry`, {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
            Origin: baseUrl,
            Referer: `${baseUrl}/contact`,
            'cf-connecting-ip': nextIp(),
          },
          body: new URLSearchParams(tc.fields).toString(),
        }),
      )
      expect(res.status, tc.label).toBe(400)
      const body = (await res.json()) as { accepted?: boolean; code?: string }
      expect(body.accepted, tc.label).toBeUndefined()
      expect(body.code, tc.label).toBe('invalid_input')
    }

    const badJsonCases: readonly { readonly label: string; readonly payload: Record<string, unknown> }[] = [
      {
        label: 'unrecognized JSON key',
        payload: {
          idempotencyKey: 'pr01-bad-json-unknown-01',
          buyerName: 'JSON Buyer',
          buyerEmail: 'jb1@corp.example.invalid',
          message: 'Hello',
          deliveryDock: 'Dock 9',
          consent: true,
          turnstileToken: 'test-turnstile-pass',
        },
      },
      {
        label: 'blank shippingAddress in JSON',
        payload: {
          idempotencyKey: 'pr01-bad-json-addr-02',
          buyerName: 'JSON Buyer',
          buyerEmail: 'jb2@corp.example.invalid',
          shippingAddress: '   ',
          message: 'Hello',
          consent: true,
          turnstileToken: 'test-turnstile-pass',
        },
      },
      {
        label: 'over-length shippingAddress in JSON (>512 chars)',
        payload: {
          idempotencyKey: 'pr01-bad-json-addr-len-03',
          buyerName: 'JSON Buyer',
          buyerEmail: 'jb3@corp.example.invalid',
          shippingAddress: 'A'.repeat(513),
          message: 'Hello',
          consent: true,
          turnstileToken: 'test-turnstile-pass',
        },
      },
      {
        label: 'malformed extraFields value in JSON',
        payload: {
          idempotencyKey: 'pr01-bad-json-extra-04',
          buyerName: 'JSON Buyer',
          buyerEmail: 'jb4@corp.example.invalid',
          extraFields: { target_port: '   ' },
          message: 'Hello',
          consent: true,
          turnstileToken: 'test-turnstile-pass',
        },
      },
      {
        label: 'unsupported key inside utm object',
        payload: {
          idempotencyKey: 'pr01-bad-json-utm-05',
          buyerName: 'JSON Buyer',
          buyerEmail: 'jb5@corp.example.invalid',
          utm: { source: 'google', rogue_param: 'dropped' },
          message: 'Hello',
          consent: true,
          turnstileToken: 'test-turnstile-pass',
        },
      },
    ]

    for (const tc of badJsonCases) {
      const res = await worker.fetch(
        new Request(`${baseUrl}/_api/inquiry`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            Origin: baseUrl,
            Referer: `${baseUrl}/contact`,
            'cf-connecting-ip': nextIp(),
          },
          body: JSON.stringify(tc.payload),
        }),
      )
      expect(res.status, tc.label).toBe(400)
      const body = (await res.json()) as { accepted?: boolean; code?: string }
      expect(body.accepted, tc.label).toBeUndefined()
      expect(body.code, tc.label).toBe('invalid_input')
    }

    const afterCount = (await readStoredInquiries()).length
    expect(afterCount).toBe(beforeCount)
  })
})
