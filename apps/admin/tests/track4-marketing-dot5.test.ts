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

import { GET, POST } from '@/app/api/r3/marketing/route'

const SYSTEM_STAFF = '00000000-0000-4000-8000-000000000000'
const UNKNOWN_RELEASE = '00000000-0000-4000-8000-0000000000aa'

function makeFormReq(fields: Record<string, string>) {
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.set(k, v)
  return new Request('https://admin.residential-agent.com/api/r3/marketing', {
    method: 'POST',
    headers: { origin: 'https://admin.residential-agent.com' },
    body: form,
  })
}

describe('Dot5 #1866 Track 4 R3 marketing launch gates (real PGlite)', () => {
  let tdb: TestDb
  let tenantId = ''
  let userId = ''

  beforeAll(async () => {
    tdb = await createTestDb()
    const seeded = await tdb.db.asPlatform({ staffId: SYSTEM_STAFF, reason: 'seed track4 dot5 test' }, async (tx) => {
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
      const tRes = await tx.query<{ id: string }>(
        "INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ('t4-dot5-tenant', 'T4 Dot5 Co', '营销测试商户', 'SG', $1, $2, 'ACTIVE') RETURNING id::text AS id",
        [pack, ver],
      )
      const uRes = await tx.query<{ id: string }>(
        "INSERT INTO user_account (email, display_name) VALUES ('t4-owner@example.com', 'T4 Owner') RETURNING id::text AS id",
      )
      const t = tRes.rows[0]?.id ?? ''
      const u = uRes.rows[0]?.id ?? ''
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [t, u])
      return { t, u }
    })
    tenantId = seeded.t
    userId = seeded.u
  }, 60_000)

  afterAll(async () => {
    await tdb?.close()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockCurrentSession.mockResolvedValue({ tenantId, userId })
    mockGetDb.mockResolvedValue(tdb.db)
  })

  it('F5: approve_reply stores APPROVED (not REPLIED without delivery receipt), and convert_to_inquiry prevents duplicate replay', async () => {
    const createRes = await POST(
      makeFormReq({
        action: 'create_interaction',
        platform: 'LINKEDIN',
        interactionKind: 'COMMENT',
        senderDisplayName: 'Henrik Buyer',
        bodyText: 'Please send MOQ and FOB price for IP65 downlight',
      }),
    )
    expect(createRes.status).toBe(303)

    const snap1 = await (await GET()).json()
    expect(snap1.outboundDeliveryEnabled).toBe(false)
    const interId = String(snap1.interactions[0]?.id)
    expect(snap1.interactions[0]?.status).toBe('DRAFTED')

    const approveRes = await POST(makeFormReq({ action: 'approve_reply', interactionId: interId, replyDraft: 'Verified MOQ is 100 pcs.' }))
    expect(approveRes.status).toBe(303)

    const snap2 = await (await GET()).json()
    const approvedRow = snap2.interactions.find((x: { id: string }) => x.id === interId)
    expect(approvedRow.status).toBe('APPROVED')
    expect(approvedRow.approved_at).toBeTruthy()
    expect(approvedRow.delivered_at).toBeNull()
    expect(approvedRow.delivery_receipt_ref).toBeNull()

    const conv1 = await POST(makeFormReq({ action: 'convert_to_inquiry', interactionId: interId }))
    expect(conv1.status).toBe(303)
    const conv2 = await POST(makeFormReq({ action: 'convert_to_inquiry', interactionId: interId }))
    expect(conv2.status).toBe(409)
    expect((await conv2.json()).code).toBe('already_converted')
  })

  it('F6: initial save preserves DRAFT + fact_verified=false + published_at=NULL; publishing needs a fact review (not a ticked box) and gated capture needs a published article', async () => {
    // 1. Create non-gated article & gated article -> both start DRAFT & fact_verified=false
    await POST(
      makeFormReq({
        action: 'create_article',
        contentKind: 'TECHNICAL_ARTICLE',
        title: 'Open Technical Article Guide',
        summary: 'Public technical guide without email gate.',
        gatedDownload: 'false',
      }),
    )
    await POST(
      makeFormReq({
        action: 'create_article',
        contentKind: 'WHITEPAPER',
        title: 'Gated DALI-2 Engineering Whitepaper',
        summary: 'Downloadable whitepaper requiring work email.',
        gatedDownload: 'true',
      }),
    )

    const snap1 = await (await GET()).json()
    const openArt = snap1.articles.find((a: { gated_download: boolean }) => !a.gated_download)
    const gatedArt = snap1.articles.find((a: { gated_download: boolean }) => a.gated_download)
    expect(openArt.status).toBe('DRAFT')
    expect(openArt.fact_verified).toBe(false)
    expect(openArt.published_at).toBeNull()
    expect(gatedArt.status).toBe('DRAFT')
    expect(gatedArt.fact_verified).toBe(false)
    expect(gatedArt.published_at).toBeNull()

    // 2. Reject gated capture on non-gated article (400 article_not_gated)
    const nonGatedRes = await POST(
      makeFormReq({
        action: 'capture_article_lead',
        articleId: String(openArt.id),
        buyerEmail: 'buyer1@nordic.example',
        releaseId: UNKNOWN_RELEASE,
      }),
    )
    expect(nonGatedRes.status).toBe(400)
    expect((await nonGatedRes.json()).code).toBe('article_not_gated')

    // 3. Reject gated capture on DRAFT unverified gated article (409 article_not_published)
    const draftCaptureRes = await POST(
      makeFormReq({
        action: 'capture_article_lead',
        articleId: String(gatedArt.id),
        buyerEmail: 'buyer1@nordic.example',
        releaseId: UNKNOWN_RELEASE,
      }),
    )
    expect(draftCaptureRes.status).toBe(409)
    expect((await draftCaptureRes.json()).code).toBe('article_not_published')

    // 4. Ticking confirmFactVerified is not a fact review: publishing is refused and the article stays an unverified draft
    const pubRes = await POST(
      makeFormReq({
        action: 'review_publish_article',
        articleId: String(gatedArt.id),
        confirmFactVerified: 'true',
      }),
    )
    expect(pubRes.status).toBe(409)
    expect((await pubRes.json()).code).toBe('fact_review_required')

    // 5. With no published article and no live site release, a replayed capture never creates leads
    for (const buyerEmail of ['Buyer1@Nordic.Example', 'buyer1@nordic.example']) {
      const capRes = await POST(
        makeFormReq({
          action: 'capture_article_lead',
          articleId: String(gatedArt.id),
          buyerEmail,
          buyerName: 'Lars Buyer',
          releaseId: UNKNOWN_RELEASE,
        }),
      )
      expect(capRes.status).toBe(409)
      expect((await capRes.json()).code).toBe('article_not_published')
    }

    const snap2 = await (await GET()).json()
    const updatedGated = snap2.articles.find((a: { id: string }) => a.id === gatedArt.id)
    expect(updatedGated.status).toBe('DRAFT')
    expect(updatedGated.fact_verified).toBe(false)
    expect(updatedGated.published_at).toBeNull()
    expect(updatedGated.lead_capture_count).toBe(0)
    const leads = await tdb.db.asPlatform({ staffId: SYSTEM_STAFF, reason: 'count track4 dot5 leads' }, async (tx) =>
      tx.query<{ captures: number; inquiries: number }>(
        `SELECT (SELECT count(*)::int FROM content_gated_lead_capture WHERE tenant_id = $1::uuid) AS captures,
                (SELECT count(*)::int FROM inquiry WHERE tenant_id = $1::uuid AND channel = 'WEB_FORM') AS inquiries`,
        [tenantId],
      ),
    )
    expect(leads.rows).toEqual([{ captures: 0, inquiries: 0 }])
  })

  it('F8: create_campaign rejects missing dates with 400 and persists campaign_type, objective, start_date, and end_date in DRAFT', async () => {
    const missingDates = await POST(
      makeFormReq({
        action: 'create_campaign',
        campaignName: 'Missing Dates Campaign',
        channel: 'GOOGLE_ADS',
        campaignType: 'PAID_SEARCH',
        objective: 'RFQ_LEAD_GEN',
        budgetUsd: '400',
      }),
    )
    expect(missingDates.status).toBe(400)
    expect((await missingDates.json()).code).toBe('invalid_date_range')

    const validCamp = await POST(
      makeFormReq({
        action: 'create_campaign',
        campaignName: 'Q3 DACH Search Campaign',
        channel: 'LINKEDIN_ADS',
        campaignType: 'PAID_SOCIAL',
        objective: 'SAMPLE_REQUEST',
        budgetUsd: '1200',
        startDate: '2027-07-01',
        endDate: '2027-07-31',
      }),
    )
    expect(validCamp.status).toBe(303)

    const snap = await (await GET()).json()
    const camp = snap.campaigns.find((c: { campaign_name: string }) => c.campaign_name === 'Q3 DACH Search Campaign')
    expect(camp.status).toBe('DRAFT')
    expect(camp.campaign_type).toBe('PAID_SOCIAL')
    expect(camp.objective).toBe('SAMPLE_REQUEST')
    expect(camp.start_date).toBe('2027-07-01')
    expect(camp.end_date).toBe('2027-07-31')
  })
})
