// Wave 1 PR-01 (#2296): Real PostgreSQL edge-to-admin CRM visibility + VIEWER piiRedacted masking test.
// Verifies app_public intake -> app_user OWNER vs VIEWER piiRedacted -> CRM desktop/studio UI rendering & search isolation.

import { type FactRecord, factRef } from '@platform/core'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { InquiryStudioWorkbench } from '@/app/inquiries/studio/inquiry-studio-workbench'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { listMerchantInboxInquiries, readMerchantInquiryDetail } from '@/server/merchant-inquiries-workbench'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'

const uid = (n: number) => `a2960000-2222-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_ID = uid(1)
const SITE_ID = uid(11)
const OWNER_ID = uid(21)
const VIEWER_ID = uid(22)
const FACT_PRICE = uid(91)
const RELEASE_ID = 'rel-pr2296-crm-ui'

let fx: TestDb
let edgeDb: Db
let adminDb: Db

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)

  fx = await createTestDb({ files: loadMigrations(), cache: false })
  edgeDb = createEntryDb(fx.appDriver, 'edge')
  adminDb = createEntryDb(fx.appDriver, 'admin')

  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'pr2296-crm-ui', 'PR2296 Precision Optics Ltd', '精密光学', 'DE', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT_ID],
    )
    await tx.query(
      `INSERT INTO user_account (id, email, display_name) VALUES
       ($1, 'owner@pr2296.example.invalid', 'Owner User'),
       ($2, 'viewer@pr2296.example.invalid', 'Viewer User')`,
      [OWNER_ID, VIEWER_ID],
    )
    await tx.query(
      `INSERT INTO membership (tenant_id, user_id, role, status) VALUES
       ($1, $2, 'OWNER', 'ACTIVE'),
       ($1, $3, 'VIEWER', 'ACTIVE')`,
      [TENANT_ID, OWNER_ID, VIEWER_ID],
    )
    await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES ($1, $2, 'en', ARRAY['en'], 'LIVE')`, [SITE_ID, TENANT_ID])
  })
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await fx?.close()
}, 60_000)

describe('PR #2296: Edge-to-Admin CRM visibility and VIEWER redaction for shipping_address & preferred_call_time', () => {
  it('persists live sample-checkout and book-a-call submissions, displays them in CRM for OWNER, and redacts shippingAddress for VIEWER', async () => {
    const runtime = createPlatformBackendRuntime()
    const host = runtime.siteEngine.allocatePlatformSubdomain(TENANT_ID, 'pr2296-live')
    const baseUrl = `https://${host}`
    const demo = buildDemoCompileInput()
    const renderer = createStaticSiteRenderer()
    const confirmedFacts = new Map<string, FactRecord>(demo.confirmedFacts)
    confirmedFacts.set(FACT_PRICE, {
      id: FACT_PRICE,
      subjectType: 'PRODUCT',
      subjectId: null,
      attributeKey: 'sample_price',
      value: { t: 'text', text: 'USD 39 / kit' },
      status: 'CONFIRMED',
      riskLevel: 'LOW',
      validUntil: null,
    })

    const blk = (type: string, props: Record<string, unknown>) => ({
      type,
      props: { ...(renderer.fullBlockRegistry.get(type)?.defaults ?? {}), ...props },
    })

    const artifact = renderer.compileStaticSiteRelease({
      ...demo,
      tenantId: TENANT_ID,
      releaseId: RELEASE_ID,
      baseUrl,
      confirmedFacts,
      site: {
        ...demo.site,
        pages: demo.site.pages.map((p) =>
          p.type === 'CONTACT'
            ? {
                ...p,
                document: {
                  schemaVersion: 1,
                  locales: {
                    en: {
                      root: { props: { title: 'Contact' } },
                      content: [
                        blk('Purchase', {
                          id: 'sample-box',
                          _v: 1,
                          _variant: 'sample-checkout',
                          title: 'Sample Kit',
                          priceSummary: factRef(FACT_PRICE),
                          options: [],
                          terms: [],
                          steps: [],
                          paymentMethods: ['Wire Transfer'],
                          hostedCheckoutUrl: 'https://checkout.example/kit',
                        }),
                        blk('Consult', {
                          id: 'call-box',
                          _v: 1,
                          _variant: 'book-a-call',
                          title: 'Book Call',
                          submitLabel: 'Schedule',
                          consentText: 'Agree',
                          successMessage: 'Booked',
                          channels: [],
                          salesReps: [],
                          slots: ['10:00 UTC', '16:30 UTC'],
                          wizardSteps: [],
                        }),
                      ],
                    },
                  },
                },
              }
            : p,
        ),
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

    const buyerEmail = 'clara.crm@munich-optics.example.invalid'
    const streetAddress = 'Landsberger Str. 318, Haus C, 80687 Muenchen'
    const callSlot = '16:30 UTC'

    const sampleRes = await worker.fetch(
      new Request(`${baseUrl}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
          Origin: baseUrl,
          Referer: `${baseUrl}/contact`,
          'cf-connecting-ip': '198.51.100.201',
          'cf-ipcountry': 'DE',
        },
        body: new URLSearchParams({
          idempotencyKey: 'pr2296-sample-inq-0001',
          name: 'Clara Hoffman',
          email: buyerEmail,
          address: streetAddress,
          message: 'Please dispatch 2x IP66 optical sample kits.',
          consent: 'on',
          'cf-turnstile-response': 'test-turnstile-pass',
        }).toString(),
      }),
    )
    expect(sampleRes.status).toBe(202)

    const callRes = await worker.fetch(
      new Request(`${baseUrl}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
          Origin: baseUrl,
          Referer: `${baseUrl}/contact`,
          'cf-connecting-ip': '198.51.100.202',
          'cf-ipcountry': 'DE',
        },
        body: new URLSearchParams({
          idempotencyKey: 'pr2296-call-inq-0002',
          name: 'Clara Hoffman',
          email: buyerEmail,
          slot: callSlot,
          message: 'Engineering call to confirm thermal derating curves.',
          consent: 'on',
          'cf-turnstile-response': 'test-turnstile-pass',
        }).toString(),
      }),
    )
    expect(callRes.status).toBe(202)

    const ownerSession = { tenantId: TENANT_ID, userId: OWNER_ID }
    const viewerSession = { tenantId: TENANT_ID, userId: VIEWER_ID }

    const ownerInbox = await listMerchantInboxInquiries(adminDb, ownerSession)
    expect(ownerInbox.items).toHaveLength(2)
    const sampleItem = ownerInbox.items.find((i) => i.shippingAddress === streetAddress)
    const callItem = ownerInbox.items.find((i) => i.preferredCallTime === callSlot)
    expect(sampleItem).toBeDefined()
    expect(callItem).toBeDefined()

    const sampleDetailOwner = await readMerchantInquiryDetail(adminDb, ownerSession, sampleItem?.id ?? '')
    expect(sampleDetailOwner.inquiry.shippingAddress).toBe(streetAddress)
    expect(sampleDetailOwner.inquiry.hasShippingAddress).toBe(true)
    expect(sampleDetailOwner.inquiry.piiRedacted).toBe(false)

    const callDetailOwner = await readMerchantInquiryDetail(adminDb, ownerSession, callItem?.id ?? '')
    expect(callDetailOwner.inquiry.preferredCallTime).toBe(callSlot)

    const ownerAddrSearch = await listMerchantInboxInquiries(adminDb, ownerSession, 'Landsberger Str. 318')
    expect(ownerAddrSearch.items.map((i) => i.id)).toEqual([sampleItem?.id ?? ''])
    const ownerSlotSearch = await listMerchantInboxInquiries(adminDb, ownerSession, '16:30 UTC')
    expect(ownerSlotSearch.items.map((i) => i.id)).toEqual([callItem?.id ?? ''])

    const desktopHtmlOwner = renderToStaticMarkup(
      createElement(SalesInquiriesDesktop, {
        locale: 'en',
        escalationHref: '/inquiries/escalation',
        escalationLabel: 'Escalation',
        initialInbox: { items: sampleItem ? [sampleItem] : [] },
      }),
    )
    expect(desktopHtmlOwner).toContain('Shipping address')
    expect(desktopHtmlOwner).toContain(streetAddress)

    const desktopCallHtmlOwner = renderToStaticMarkup(
      createElement(SalesInquiriesDesktop, {
        locale: 'en',
        escalationHref: '/inquiries/escalation',
        escalationLabel: 'Escalation',
        initialInbox: { items: callItem ? [callItem] : [] },
      }),
    )
    expect(desktopCallHtmlOwner).toContain('Preferred call time')
    expect(desktopCallHtmlOwner).toContain(callSlot)

    const studioHtmlOwner = renderToStaticMarkup(
      createElement(InquiryStudioWorkbench, {
        locale: 'en',
        initialSnapshot: {
          actorRole: 'owner',
          initialSelectedInquiryId: sampleItem?.id ?? null,
          inquiries: sampleItem
            ? [
                {
                  id: sampleItem.id,
                  buyerName: sampleItem.buyerName,
                  buyerCompany: sampleItem.buyerCompany,
                  buyerCountry: sampleItem.buyerCountry,
                  buyerEmail: sampleItem.buyerEmail,
                  buyerPhone: sampleItem.buyerPhone,
                  shippingAddress: sampleItem.shippingAddress,
                  hasShippingAddress: sampleItem.hasShippingAddress,
                  preferredCallTime: callSlot,
                  channel: sampleItem.channel,
                  status: sampleItem.status,
                  message: sampleDetailOwner.inquiry.message,
                  receivedAtIso: sampleItem.receivedAtIso,
                  piiRedacted: false,
                },
              ]
            : [],
        },
      }),
    )
    expect(studioHtmlOwner).toContain('Shipping Address')
    expect(studioHtmlOwner).toContain(streetAddress)
    expect(studioHtmlOwner).toContain('Preferred Call Time')
    expect(studioHtmlOwner).toContain(callSlot)

    // VIEWER role redaction: shippingAddress is null and never leaked in message or search, while preferredCallTime remains visible
    const viewerInbox = await listMerchantInboxInquiries(adminDb, viewerSession)
    const viewerSample = viewerInbox.items.find((i) => i.id === sampleItem?.id)
    const viewerCall = viewerInbox.items.find((i) => i.id === callItem?.id)
    expect(viewerSample?.piiRedacted).toBe(true)
    expect(viewerSample?.shippingAddress).toBeNull()
    expect(viewerSample?.hasShippingAddress).toBe(true)
    expect(JSON.stringify(viewerSample)).not.toContain('Landsberger')
    expect(viewerCall?.preferredCallTime).toBe(callSlot)

    const viewerSampleDetail = await readMerchantInquiryDetail(adminDb, viewerSession, sampleItem?.id ?? '')
    expect(viewerSampleDetail.inquiry.shippingAddress).toBeNull()
    expect(viewerSampleDetail.inquiry.hasShippingAddress).toBe(true)
    expect(JSON.stringify(viewerSampleDetail)).not.toContain('Landsberger')

    const viewerAddrSearch = await listMerchantInboxInquiries(adminDb, viewerSession, 'Landsberger')
    expect(viewerAddrSearch.items).toHaveLength(0)

    const desktopHtmlViewer = renderToStaticMarkup(
      createElement(SalesInquiriesDesktop, {
        locale: 'en',
        escalationHref: '/inquiries/escalation',
        escalationLabel: 'Escalation',
        initialInbox: { items: viewerSample ? [viewerSample] : [] },
      }),
    )
    expect(desktopHtmlViewer).toContain('Shipping address')
    expect(desktopHtmlViewer).toContain('Redacted (read-only role)')
    expect(desktopHtmlViewer).not.toContain('Landsberger')
  }, 120_000)
})
