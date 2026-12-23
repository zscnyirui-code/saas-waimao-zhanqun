import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mockCurrentSession = vi.fn()
const mockGetDb = vi.fn()

vi.mock('@/server/session', () => ({
  currentSession: () => mockCurrentSession(),
}))

vi.mock('@/server/db', () => ({
  getDb: () => mockGetDb(),
}))

import { POST as postMarketing } from '@/app/api/r3/marketing/route'
import { GET as getGrowthExport, POST as postGrowth } from '@/app/api/r3r4/growth/route'
import { loadD6TradeShowsWorkspace, loadF7OutreachWorkspace, loadG5SearchWorkspace, loadG6OpenApiWorkspace } from '@/server/r3r4-growth-store'

const SYSTEM_STAFF = '00000000-0000-4000-8000-000000000000'

function makeCampaignRequest(fields: Record<string, string>) {
  const form = new FormData()
  form.set('action', 'create_campaign')
  for (const [k, v] of Object.entries(fields)) form.set(k, v)
  return new Request('https://admin.residential-agent.com/api/r3/marketing', {
    method: 'POST',
    headers: { origin: 'https://admin.residential-agent.com' },
    body: form,
  })
}

function makeGrowthPost(fields: Record<string, string>, extraHeaders?: Record<string, string>) {
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.set(k, v)
  return new Request('https://admin.residential-agent.com/api/r3r4/growth', {
    method: 'POST',
    headers: {
      origin: 'https://admin.residential-agent.com',
      ...extraHeaders,
    },
    body: form,
  })
}

describe('Dot5 #1867 Track 5 growth provenance, F7 eligibility, G5 nullable rank/page binding, and G6 RBAC/API key auth (real PGlite)', () => {
  let tdb: TestDb
  let tenantA = ''
  let ownerUserA = ''
  let adminUserA = ''
  let editorUserA = ''
  let financeUserA = ''

  beforeAll(async () => {
    tdb = await createTestDb()
    const seeded = await tdb.db.asPlatform({ staffId: SYSTEM_STAFF, reason: 'seed track5 dot5 pglite' }, async (tx) => {
      const pv = (await tx.query<{ pack_code: string; version: string }>('SELECT pack_code, version FROM pack_version LIMIT 1')).rows[0]
      let pack = pv?.pack_code ?? 'lighting'
      let ver = pv?.version ?? '1.0.0'
      if (!pv) {
        await tx.query("INSERT INTO industry_pack (code, name_zh, name_en) VALUES ('lighting', '照明', 'Lighting') ON CONFLICT DO NOTHING")
        await tx.query("INSERT INTO pack_version (pack_code, version, spec) VALUES ('lighting', '1.0.0', '{}'::jsonb) ON CONFLICT DO NOTHING")
      } else {
        pack = pv.pack_code
        ver = pv.version
      }

      const ta =
        (
          await tx.query<{ id: string }>(
            "INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ('t5-dot5-a', 'T5 Tenant A Ltd', '增长测试租户A', 'SG', $1, $2, 'ACTIVE') RETURNING id::text AS id",
            [pack, ver],
          )
        ).rows[0]?.id ?? ''
      const tb =
        (
          await tx.query<{ id: string }>(
            "INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ('t5-dot5-b', 'T5 Tenant B Ltd', '增长测试租户B', 'SG', $1, $2, 'ACTIVE') RETURNING id::text AS id",
            [pack, ver],
          )
        ).rows[0]?.id ?? ''

      const uOwnerA =
        (await tx.query<{ id: string }>("INSERT INTO user_account (email, display_name) VALUES ('t5-owner-a@example.com', 'Owner A') RETURNING id::text AS id"))
          .rows[0]?.id ?? ''
      const uAdminA =
        (await tx.query<{ id: string }>("INSERT INTO user_account (email, display_name) VALUES ('t5-admin-a@example.com', 'Admin A') RETURNING id::text AS id"))
          .rows[0]?.id ?? ''
      const uEditorA =
        (
          await tx.query<{ id: string }>(
            "INSERT INTO user_account (email, display_name) VALUES ('t5-editor-a@example.com', 'Editor A') RETURNING id::text AS id",
          )
        ).rows[0]?.id ?? ''
      const uFinanceA =
        (
          await tx.query<{ id: string }>(
            "INSERT INTO user_account (email, display_name) VALUES ('t5-finance-a@example.com', 'Finance A') RETURNING id::text AS id",
          )
        ).rows[0]?.id ?? ''
      const uOwnerB =
        (await tx.query<{ id: string }>("INSERT INTO user_account (email, display_name) VALUES ('t5-owner-b@example.com', 'Owner B') RETURNING id::text AS id"))
          .rows[0]?.id ?? ''

      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [ta, uOwnerA])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'ADMIN', 'ACTIVE')", [ta, uAdminA])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'EDITOR', 'ACTIVE')", [ta, uEditorA])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'FINANCE', 'ACTIVE')", [ta, uFinanceA])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tb, uOwnerB])

      const siteA =
        (
          await tx.query<{ id: string }>(
            "INSERT INTO site (tenant_id, default_locale, locales, status) VALUES ($1::uuid, 'en', ARRAY['en'], 'DRAFT') RETURNING id::text AS id",
            [ta],
          )
        ).rows[0]?.id ?? ''
      await tx.query("INSERT INTO page (tenant_id, site_id, route, page_type, status) VALUES ($1::uuid, $2::uuid, '/about', 'ABOUT', 'DRAFT')", [ta, siteA])

      await tx.query(
        "INSERT INTO product (tenant_id, sku, model_no, name_zh, slug, status) VALUES ($1::uuid, '=CMD()', 'DL-12', '工业筒灯', 'ind-downlight', 'ACTIVE')",
        [ta],
      )
      await tx.query(
        "INSERT INTO product (tenant_id, sku, model_no, name_zh, slug, status) VALUES ($1::uuid, 'TENANT-B-SKU', 'TB-99', '租户B产品', 'tb-prod', 'ACTIVE')",
        [tb],
      )

      await tx.query("INSERT INTO quote (tenant_id, kind, status, currency, incoterm) VALUES ($1::uuid, 'QUOTE', 'DRAFT', 'USD', 'FOB')", [ta])
      await tx.query("INSERT INTO quote (tenant_id, kind, status, currency, incoterm) VALUES ($1::uuid, 'PROFORMA', 'DRAFT', 'EUR', 'CIF')", [tb])

      return { ta, tb, uOwnerA, uAdminA, uEditorA, uFinanceA, uOwnerB }
    })

    tenantA = seeded.ta
    ownerUserA = seeded.uOwnerA
    adminUserA = seeded.uAdminA
    editorUserA = seeded.uEditorA
    financeUserA = seeded.uFinanceA
  }, 60_000)

  afterAll(async () => {
    await tdb?.close()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetDb.mockResolvedValue(tdb.db)
    mockCurrentSession.mockResolvedValue({ tenantId: tenantA, userId: ownerUserA })
  })

  it('validates T4 campaign input boundaries cleanly', async () => {
    const missingName = await postMarketing(makeCampaignRequest({ campaignName: ' ' }))
    expect(missingName.status).toBe(400)
    expect((await missingName.json()).code).toBe('invalid_campaign_name')

    const inverted = await postMarketing(
      makeCampaignRequest({
        campaignName: 'Q1 Industrial LED Push',
        channel: 'GOOGLE_ADS',
        budgetUsd: '500',
        startDate: '2026-06-01',
        endDate: '2026-05-01',
      }),
    )
    expect(inverted.status).toBe(400)
    expect((await inverted.json()).code).toBe('invalid_date_range')

    const leapInvalid = await postMarketing(
      makeCampaignRequest({
        campaignName: 'Leap Invalid',
        channel: 'GOOGLE_ADS',
        budgetUsd: '200',
        startDate: '2027-02-29',
        endDate: '2027-03-05',
      }),
    )
    expect(leapInvalid.status).toBe(400)
    expect((await leapInvalid.json()).code).toBe('invalid_date_range')
  })

  it('D6 + F7 P0 addendum: ordinary captured synthetic contact without verified country or consent reads/exports Unknown, followup_sent=false, and is ineligible for F7 activation', async () => {
    const showRes = await postGrowth(
      makeGrowthPost({
        action: 'create_show',
        showName: 'Light + Building Expo',
        cityCountry: 'Frankfurt, DE',
        boothNo: 'Hall 6.1 B28',
        costUsd: '8500',
      }),
    )
    expect(showRes.status).toBe(303)

    const d6Before = await loadD6TradeShowsWorkspace({ tenantId: tenantA, userId: ownerUserA } as never)
    const showId = d6Before.shows[0]?.id ?? ''

    // Ordinary booth capture: neither countryVerified nor outreachConsent checked (even though venue is Frankfurt, DE)
    const leadRes = await postGrowth(
      makeGrowthPost({
        action: 'create_show_lead',
        showId,
        buyerName: 'Unverified Visitor',
        buyerCompany: 'Booth Walk-In Co',
        buyerEmail: 'walkin@visitor.example',
        sourceMethod: 'CARD_OCR',
      }),
    )
    expect(leadRes.status).toBe(303)

    const d6After = await loadD6TradeShowsWorkspace({ tenantId: tenantA, userId: ownerUserA } as never)
    const captured = d6After.leads.find((l) => l.buyerEmail === 'walkin@visitor.example')
    if (!captured) throw new Error('missing captured lead')
    expect(captured.buyerCountry).toBe('Unknown')
    expect(captured.countryVerified).toBe(false)
    expect(captured.outreachConsent).toBe(false)
    expect(captured.followupSent).toBe(false)

    // CSV export must export "Unknown" (not "DE")
    const csvRes = await getGrowthExport(new Request('https://admin.residential-agent.com/api/r3r4/growth?export=trade-show-leads'))
    expect(csvRes.status).toBe(200)
    const csvText = await csvRes.text()
    expect(csvText).toContain('"walkin@visitor.example","Unknown","CARD_OCR"')
    expect(csvText).not.toContain('"walkin@visitor.example","DE"')

    // Create F7 sequence -> MUST start DRAFT with 0 enrolled, 0 eligible, 0 queued/dispatched
    const seqCreate = await postGrowth(
      makeGrowthPost({
        action: 'create_sequence',
        sequenceName: 'Post-Show Follow-Up',
        audienceSource: 'TRADE_SHOW_OPTIN',
        dailySendCap: '30',
        firstMessageDraft: 'Hello from our booth team — sharing the requested photometric catalog with 1-click unsubscribe.',
      }),
    )
    expect(seqCreate.status).toBe(303)

    const seqs1 = await loadF7OutreachWorkspace({ tenantId: tenantA, userId: ownerUserA } as never)
    const seq = seqs1[0]
    if (!seq) throw new Error('missing seq')
    expect(seq.status).toBe('DRAFT')
    expect(seq.enrolledCount).toBe(0)
    expect(seq.eligibleContactsCount).toBe(0)
    expect(seq.queuedDispatchCount).toBe(0)

    // Attempting activation before first-message human approval -> 409
    const actUnapproved = await postGrowth(
      makeGrowthPost({
        action: 'toggle_sequence',
        sequenceId: seq.id,
        status: 'ACTIVE',
      }),
    )
    expect(actUnapproved.status).toBe(409)
    expect((await actUnapproved.json()).code).toBe('first_message_approval_required')

    // Approve first message
    const approveRes = await postGrowth(
      makeGrowthPost({
        action: 'approve_sequence_first_message',
        sequenceId: seq.id,
        confirmFirstMessageApproved: 'true',
      }),
    )
    expect(approveRes.status).toBe(303)

    // Attempting activation with ONLY the unverified/unconsented contact -> 422 ineligible, remains DRAFT, 0 enrolled, 0 queued
    const actIneligible = await postGrowth(
      makeGrowthPost({
        action: 'toggle_sequence',
        sequenceId: seq.id,
        status: 'ACTIVE',
      }),
    )
    expect(actIneligible.status).toBe(422)
    const ineligibleBody = await actIneligible.json()
    expect(ineligibleBody.code).toBe('no_eligible_consented_recipients')
    expect(ineligibleBody.eligibleContactsCount).toBe(0)
    expect(ineligibleBody.enrolledCount).toBe(0)
    expect(ineligibleBody.queuedDispatchCount).toBe(0)

    const seqs2 = await loadF7OutreachWorkspace({ tenantId: tenantA, userId: ownerUserA } as never)
    expect(seqs2[0]?.status).toBe('DRAFT')
    expect(seqs2[0]?.enrolledCount).toBe(0)

    // EXISTING_BUYERS and GATED_WHITEPAPER_LEADS with 0 eligible contacts also start DRAFT and fail activation 422
    await postGrowth(
      makeGrowthPost({
        action: 'create_sequence',
        sequenceName: 'Existing Buyers Reactivation',
        audienceSource: 'EXISTING_BUYERS',
        dailySendCap: '25',
        firstMessageDraft: 'Checking in on your previous quotation with 1-click unsubscribe.',
      }),
    )
    const existingSeq = (await loadF7OutreachWorkspace({ tenantId: tenantA, userId: ownerUserA } as never)).find(
      (s) => s.sequenceName === 'Existing Buyers Reactivation',
    )
    if (!existingSeq) throw new Error('missing existingSeq')
    expect(existingSeq.status).toBe('DRAFT')
    await postGrowth(
      makeGrowthPost({
        action: 'approve_sequence_first_message',
        sequenceId: existingSeq.id,
        confirmFirstMessageApproved: 'true',
      }),
    )
    const existingAct = await postGrowth(makeGrowthPost({ action: 'toggle_sequence', sequenceId: existingSeq.id, status: 'ACTIVE' }))
    expect(existingAct.status).toBe(422)

    // Now capture a lead with explicit verified country SE and explicit outreach consent -> eligible = 1, queuedDispatchCount = 0 (outbound disabled)
    await postGrowth(
      makeGrowthPost({
        action: 'create_show_lead',
        showId,
        buyerName: 'Astrid Lind',
        buyerCompany: 'Nordic Spec AB',
        buyerEmail: 'astrid@nordicspec.example',
        buyerCountry: 'SE',
        countryVerified: 'true',
        outreachConsent: 'true',
        sourceMethod: 'BOOTH_QR',
      }),
    )
    const actEligible = await postGrowth(makeGrowthPost({ action: 'toggle_sequence', sequenceId: seq.id, status: 'ACTIVE' }))
    expect(actEligible.status).toBe(303)
    const seqs3 = await loadF7OutreachWorkspace({ tenantId: tenantA, userId: ownerUserA } as never)
    const activeSeq = seqs3.find((s) => s.id === seq.id)
    if (!activeSeq) throw new Error('missing activeSeq')
    expect(activeSeq.status).toBe('ACTIVE')
    expect(activeSeq.eligibleContactsCount).toBe(1)
    expect(activeSeq.enrolledCount).toBe(1)
    expect(activeSeq.queuedDispatchCount).toBe(0)
  })

  it('G5: rejects nonexistent page paths, stores SQL NULL for missing rank (never 100/64), preserves genuinely sourced 6.4 rank, and emits zero ENEC claims', async () => {
    // 1. Nonexistent path -> 422 unverified_page_path
    const badPage = await postGrowth(
      makeGrowthPost({
        action: 'seed_search_queries',
        queryText: 'led commercial supplier',
        pagePath: '/en/products/nonexistent-dl-999',
        impressions: '500',
        clicks: '10',
      }),
    )
    expect(badPage.status).toBe(422)
    expect((await badPage.json()).code).toBe('unverified_page_path')

    // 2. Existing page (/en/about -> matches /about on site locale 'en') with missing avgPosition -> SQL NULL, factual advice without ENEC
    const missingRank = await postGrowth(
      makeGrowthPost({
        action: 'seed_search_queries',
        searchEngine: 'GOOGLE',
        telemetryProvenance: 'MANUAL_UNVERIFIED',
        queryText: 'architectural lighting manufacturer',
        pagePath: '/en/about',
        impressions: '800',
        clicks: '12',
      }),
    )
    expect(missingRank.status).toBe(303)

    // 3. Genuinely sourced rank 6.4 -> avgPositionTenths = 64 preserved
    const sourcedRank = await postGrowth(
      makeGrowthPost({
        action: 'seed_search_queries',
        searchEngine: 'BING',
        telemetryProvenance: 'BING_VERIFIED',
        queryText: 'oem lighting factory about',
        pagePath: '/about',
        impressions: '400',
        clicks: '25',
        avgPosition: '6.4',
      }),
    )
    expect(sourcedRank.status).toBe(303)

    const metrics = await loadG5SearchWorkspace({ tenantId: tenantA, userId: ownerUserA } as never)
    const unranked = metrics.find((m) => m.queryText === 'architectural lighting manufacturer')
    if (!unranked) throw new Error('missing unranked')
    expect(unranked.avgPositionTenths).toBeNull()
    expect(unranked.telemetryProvenance).toBe('MANUAL_UNVERIFIED')
    expect(unranked.boundPageId).toBeTruthy()
    expect(unranked.optimizationHint).not.toContain('ENEC')

    const ranked64 = metrics.find((m) => m.queryText === 'oem lighting factory about')
    if (!ranked64) throw new Error('missing ranked64')
    expect(ranked64.avgPositionTenths).toBe(64)
    expect(ranked64.telemetryProvenance).toBe('BING_VERIFIED')
    expect(ranked64.optimizationHint).toContain('#6.4')
    expect(ranked64.optimizationHint).not.toContain('ENEC')
  })

  it('G6-01: rejects duplicate/unknown selectors, enforces dataset-specific RBAC & ADMIN->VIEWER live downgrade, and isolates tenants on real schema', async () => {
    const dupRes = await getGrowthExport(new Request('https://admin.residential-agent.com/api/r3r4/growth?export=inquiries&export=products'))
    expect(dupRes.status).toBe(400)
    expect((await dupRes.json()).code).toBe('duplicate_export_selector')

    const blankRes = await getGrowthExport(new Request('https://admin.residential-agent.com/api/r3r4/growth?export='))
    expect(blankRes.status).toBe(400)
    expect((await blankRes.json()).code).toBe('invalid_export_dataset')

    const unknownRes = await getGrowthExport(new Request('https://admin.residential-agent.com/api/r3r4/growth?export=../secrets'))
    expect(unknownRes.status).toBe(400)

    // EDITOR can export products (200) with formula neutralization & tenant isolation, but is forbidden from quotes & inquiries (403)
    mockCurrentSession.mockResolvedValue({ tenantId: tenantA, userId: editorUserA })
    const editorProd = await getGrowthExport(new Request('https://admin.residential-agent.com/api/r3r4/growth?export=products'))
    expect(editorProd.status).toBe(200)
    const prodCsv = await editorProd.text()
    expect(prodCsv).toContain('sku,model_no,name_zh,slug,status')
    expect(prodCsv).toContain('"\'=CMD()"')
    expect(prodCsv).not.toContain('TENANT-B-SKU')

    const editorQuotes = await getGrowthExport(new Request('https://admin.residential-agent.com/api/r3r4/growth?export=quotes'))
    expect(editorQuotes.status).toBe(403)

    // FINANCE can export quotes (200, isolated to Tenant A USD/FOB), forbidden from inquiries (403)
    mockCurrentSession.mockResolvedValue({ tenantId: tenantA, userId: financeUserA })
    const finQuotes = await getGrowthExport(new Request('https://admin.residential-agent.com/api/r3r4/growth?export=quotes'))
    expect(finQuotes.status).toBe(200)
    const quotesCsv = await finQuotes.text()
    expect(quotesCsv).toContain('quote_number,kind,status,currency,total_minor,incoterm,created_at')
    expect(quotesCsv).toContain('"QUOTE","DRAFT","USD","0","FOB"')
    expect(quotesCsv).not.toContain('"EUR"')

    const finInq = await getGrowthExport(new Request('https://admin.residential-agent.com/api/r3r4/growth?export=inquiries'))
    expect(finInq.status).toBe(403)

    // ADMIN -> VIEWER live role downgrade with same session cookie
    mockCurrentSession.mockResolvedValue({ tenantId: tenantA, userId: adminUserA })
    const adminOk = await getGrowthExport(new Request('https://admin.residential-agent.com/api/r3r4/growth?export=inquiries'))
    expect(adminOk.status).toBe(200)

    await tdb.db.asPlatform({ staffId: SYSTEM_STAFF, reason: 'downgrade admin to viewer test' }, async (tx) => {
      await tx.query("UPDATE membership SET role = 'VIEWER' WHERE tenant_id = $1::uuid AND user_id = $2::uuid", [tenantA, adminUserA])
    })

    // Same session cookie immediately rejected on private export (403)
    const viewerBlocked = await getGrowthExport(new Request('https://admin.residential-agent.com/api/r3r4/growth?export=inquiries'))
    expect(viewerBlocked.status).toBe(403)
    expect((await viewerBlocked.json()).code).toBe('forbidden_dataset_role')
  })

  it('G6-02 & G6-03: issues one-time API key receipt, authenticates scoped Bearer requests, enforces immediate revocation, and records honest dry-run webhook signature without egress', async () => {
    const form = new FormData()
    form.set('action', 'create_api_key')
    form.set('keyLabel', 'Odoo Scoped Sync')
    form.append('scopes', 'products:read')
    const issueRes = await postGrowth(
      new Request('https://admin.residential-agent.com/api/r3r4/growth', {
        method: 'POST',
        headers: { origin: 'https://admin.residential-agent.com' },
        body: form,
      }),
    )
    expect(issueRes.status).toBe(201)
    const receipt = await issueRes.json()
    expect(receipt.issued).toBe(true)
    expect(typeof receipt.apiKeyOnce).toBe('string')
    expect(receipt.apiKeyOnce.startsWith('tp_live_')).toBe(true)

    // Unauthenticated (no cookie) request with issued Bearer token succeeds for in-scope products (200) and rejects out-of-scope quotes (403)
    mockCurrentSession.mockResolvedValue(null)
    const bearerProd = await getGrowthExport(
      new Request('https://admin.residential-agent.com/api/r3r4/growth?export=products', {
        headers: { authorization: `Bearer ${receipt.apiKeyOnce}` },
      }),
    )
    expect(bearerProd.status).toBe(200)
    expect(await bearerProd.text()).toContain('ind-downlight')

    const bearerQuotes = await getGrowthExport(
      new Request('https://admin.residential-agent.com/api/r3r4/growth?export=quotes', {
        headers: { authorization: `Bearer ${receipt.apiKeyOnce}` },
      }),
    )
    expect(bearerQuotes.status).toBe(403)
    expect((await bearerQuotes.json()).code).toBe('insufficient_api_key_scope')

    // Revoke key as OWNER -> Bearer token immediately returns 401
    mockCurrentSession.mockResolvedValue({ tenantId: tenantA, userId: ownerUserA })
    const revokeRes = await postGrowth(makeGrowthPost({ action: 'revoke_api_key', keyId: String(receipt.keyId) }))
    expect(revokeRes.status).toBe(303)

    mockCurrentSession.mockResolvedValue(null)
    const afterRevoke = await getGrowthExport(
      new Request('https://admin.residential-agent.com/api/r3r4/growth?export=products', {
        headers: { authorization: `Bearer ${receipt.apiKeyOnce}` },
      }),
    )
    expect(afterRevoke.status).toBe(401)
    expect((await afterRevoke.json()).code).toBe('invalid_or_revoked_api_key')

    // Webhook registration + controlled local signature dry-run (outboundDispatched = false, deliveryVerified = false)
    mockCurrentSession.mockResolvedValue({ tenantId: tenantA, userId: ownerUserA })
    const hookCreate = await postGrowth(
      makeGrowthPost({
        action: 'create_webhook',
        targetUrl: 'https://erp.nordicspec.example/hooks/rfq',
      }),
    )
    expect(hookCreate.status).toBe(303)

    const ws1 = await loadG6OpenApiWorkspace({ tenantId: tenantA, userId: ownerUserA } as never)
    expect(ws1.outboundDispatchEnabled).toBe(false)
    const hook = ws1.webhooks[0]
    if (!hook) throw new Error('missing hook')
    expect(hook.deliveryVerified).toBe(false)

    const dryRunRes = await postGrowth(
      makeGrowthPost({
        action: 'dry_run_webhook_signature',
        webhookId: hook.id,
      }),
    )
    expect(dryRunRes.status).toBe(200)
    const dryBody = await dryRunRes.json()
    expect(dryBody.dryRun).toBe(true)
    expect(dryBody.outboundDispatched).toBe(false)
    expect(dryBody.deliveryVerified).toBe(false)
    expect(String(dryBody.signatureHeader)).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/)
  })
})
