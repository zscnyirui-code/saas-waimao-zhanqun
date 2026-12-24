// Track 4 · F5 社媒互动管理（F5-01..F5-05）全闭环真实 PGlite + API Route + SSR 页面验收测试
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { sessionRef, getDbMock, localeRef } = vi.hoisted(() => ({
  sessionRef: { current: null as AdminSession | null },
  getDbMock: vi.fn<() => Promise<Db>>(),
  localeRef: { current: 'en' as 'en' | 'zh-CN' },
}))

vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('@/server/session', () => ({
  currentSession: async () => sessionRef.current,
  requireSession: async () => {
    if (!sessionRef.current) throw new Error('unauthenticated')
    return sessionRef.current
  },
}))
vi.mock('next-intl/server', () => ({
  getLocale: async () => localeRef.current,
}))
vi.mock('@/components/app-shell', () => ({
  AppShell: ({ title, children }: { title: string; children: React.ReactNode }) => createElement('div', { 'data-shell-title': title }, children),
}))

import { GET, POST } from '@/app/api/r3/interactions/route'
import SocialInteractionsPage from '@/app/marketing/interactions/page'

const ORIGIN = 'https://admin.neutral-host.test'

interface TenantActors {
  readonly tenantId: string
  readonly owner: AdminSession
  readonly sales: AdminSession
  readonly viewer: AdminSession
}

describe('Track 4 F5 Social Engagement Management (F5-01..F5-05, real PGlite + SSR)', () => {
  let tdb: TestDb
  let db: Db

  async function sql<T extends Record<string, unknown> = Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> {
    return tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  }

  async function seedTenant(prefix: string): Promise<TenantActors> {
    const tenantId = randomUUID()
    const ownerId = randomUUID()
    const salesId = randomUUID()
    const viewerId = randomUUID()
    const slug = `${prefix}-${tenantId.slice(0, 8)}`

    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1::uuid, $2, 'Nordic Export Luminaire Co', '北欧出口照明有限公司', 'SG', 'lighting', '1.0', 'ACTIVE')`,
        [tenantId, slug],
      )
      for (const [uid, role] of [
        [ownerId, 'OWNER'],
        [salesId, 'SALES'],
        [viewerId, 'VIEWER'],
      ] as const) {
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, $2, $3)', [
          uid,
          `${role.toLowerCase()}-${slug}@example.test`,
          `F5 ${role}`,
        ])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, $3, 'ACTIVE')", [tenantId, uid, role])
      }
    })

    return {
      tenantId,
      owner: { tenantId, userId: ownerId },
      sales: { tenantId, userId: salesId },
      viewer: { tenantId, userId: viewerId },
    }
  }

  async function addDraftFact(owner: AdminSession, attributeKey: string, value: unknown, validUntil?: string): Promise<string> {
    const repos = createPgDatabaseRepositories(db)
    const fact = await repos.createDraftFactInDb({
      tenantId: owner.tenantId,
      userId: owner.userId,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey,
      origin: 'OWNER_INPUT',
      value,
      ...(validUntil ? { validUntil } : {}),
    } as Parameters<typeof repos.createDraftFactInDb>[0])
    return fact.id
  }

  async function addConfirmedFact(owner: AdminSession, attributeKey: string, value: unknown, validUntil?: string): Promise<string> {
    const id = await addDraftFact(owner, attributeKey, value, validUntil)
    const repos = createPgDatabaseRepositories(db)
    return (await repos.confirmFactInDb({ tenantId: owner.tenantId, actor: { type: 'USER', id: owner.userId }, factId: id })).confirmed.id
  }

  async function postForm(session: AdminSession, fields: Record<string, string>) {
    sessionRef.current = session
    const form = new FormData()
    for (const [k, v] of Object.entries(fields)) form.set(k, v)
    return POST(
      new Request(`${ORIGIN}/api/r3/interactions`, {
        method: 'POST',
        headers: { origin: ORIGIN },
        body: form,
      }),
    )
  }

  async function getInbox(session: AdminSession, query = '') {
    sessionRef.current = session
    const qs = query ? (query.startsWith('?') ? query : `?${query}`) : ''
    return GET(new Request(`${ORIGIN}/api/r3/interactions${qs}`, { method: 'GET' }))
  }

  async function renderPage(session: AdminSession, params: Record<string, string> = {}, locale: 'en' | 'zh-CN' = 'en') {
    sessionRef.current = session
    localeRef.current = locale
    const el = await SocialInteractionsPage({ searchParams: Promise.resolve(params) })
    return renderToStaticMarkup(createElement('div', null, el))
  }

  beforeAll(async () => {
    tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: true })
    db = createEntryDb(tdb.appDriver, 'admin')
  }, 180_000)

  beforeEach(() => {
    getDbMock.mockReset().mockResolvedValue(db)
    sessionRef.current = null
    localeRef.current = 'en'
  })

  afterAll(async () => {
    await tdb?.close()
  }, 60_000)

  it('F5-01: supports all 6 aggregator platforms, rejects unsupported platforms with 400 unsupported_aggregator_platform, filters by platform/kind/view in API & SSR, and renders zero placeholder dashes', async () => {
    const [tenantA, tenantB] = [await seedTenant('f5-01-a'), await seedTenant('f5-01-b')]

    for (const unsupported of ['WECHAT', 'WHATSAPP', 'PINTEREST']) {
      const badPost = await postForm(tenantA.owner, {
        action: 'create_interaction',
        platform: unsupported,
        interactionKind: 'COMMENT',
        senderDisplayName: 'Unsupported Channel Buyer',
        bodyText: 'Hello from unsupported platform',
      })
      expect(badPost.status).toBe(400)
      expect((await badPost.json()).code).toBe('unsupported_aggregator_platform')

      const badGet = await getInbox(tenantA.owner, `platform=${unsupported}`)
      expect(badGet.status).toBe(400)
      expect((await badGet.json()).code).toBe('unsupported_aggregator_platform')
    }

    const supported = ['LINKEDIN', 'FACEBOOK', 'INSTAGRAM', 'YOUTUBE', 'TIKTOK', 'X'] as const
    for (const [idx, platform] of supported.entries()) {
      const kind = idx % 2 === 0 ? 'COMMENT' : 'DIRECT_MESSAGE'
      const body = platform === 'X' ? 'Please send FOB price and MOQ for outdoor floodlights' : `General product inquiry on ${platform} channel`
      const res = await postForm(tenantA.owner, {
        action: 'create_interaction',
        platform,
        interactionKind: kind,
        senderDisplayName: `Buyer ${platform}`,
        senderHandle: `@buyer_${platform.toLowerCase()}`,
        bodyText: body,
      })
      expect(res.status).toBe(303)
    }

    // Tenant B records its own message (must never leak into Tenant A)
    await postForm(tenantB.owner, {
      action: 'create_interaction',
      platform: 'LINKEDIN',
      interactionKind: 'COMMENT',
      senderDisplayName: 'Other Tenant Buyer',
      bodyText: 'Other tenant secret comment',
    })

    const allActiveRes = await getInbox(tenantA.owner, 'platform=ALL&kind=ALL&view=ACTIVE')
    expect(allActiveRes.status).toBe(200)
    const allActive = await allActiveRes.json()
    expect(allActive.aggregatorSupportedPlatforms).toEqual([...supported])
    expect(allActive.items).toHaveLength(6)

    const xDmHighRes = await getInbox(tenantA.owner, 'platform=X&kind=DIRECT_MESSAGE&view=HIGH_INTENT')
    expect(xDmHighRes.status).toBe(200)
    const xDmHigh = await xDmHighRes.json()
    expect(xDmHigh.items).toHaveLength(1)
    expect(xDmHigh.items[0].platform).toBe('X')
    expect(xDmHigh.items[0].interactionKind).toBe('DIRECT_MESSAGE')
    expect(xDmHigh.items[0].intentTier).toBe('HIGH_INTENT')

    const ssrHtml = await renderPage(tenantA.owner, { platform: 'X', kind: 'DIRECT_MESSAGE', view: 'HIGH_INTENT' })
    expect(ssrHtml).toContain('Buyer X')
    expect(ssrHtml).not.toContain('Buyer LINKEDIN')
    expect(ssrHtml).not.toContain('Other Tenant Buyer')
    expect(ssrHtml).toContain('LINKEDIN, FACEBOOK, INSTAGRAM, YOUTUBE, TIKTOK, X')
    expect(ssrHtml).not.toContain('—')
    expect(ssrHtml).not.toContain('待接入')
  })

  it('F5-02: drafts AI reply suggestions strictly from CONFIRMED facts (ignoring DRAFT/EXPIRED facts and never inventing numbers), renders editable textarea, and stores APPROVED on human confirmation without faking delivered_at', async () => {
    const ws = await seedTenant('f5-02')

    // Confirmed facts: MOQ = 200 pcs, warranty_months = 36 months
    await addConfirmedFact(ws.owner, 'moq_pcs', { t: 'number', n: 200, unit: 'pcs' })
    await addConfirmedFact(ws.owner, 'warranty_months', { t: 'number', n: 36, unit: 'months' })
    // DRAFT unconfirmed certification fact -> MUST NOT be cited!
    await addDraftFact(ws.owner, 'iso_certification', { t: 'text', text: 'ISO 9001:2015', lang: 'en' })
    // EXPIRED lead_time_days fact -> MUST NOT be cited!
    const expiredLeadId = await addConfirmedFact(ws.owner, 'lead_time_days', { t: 'number', n: 7, unit: 'days' }, '2099-01-01')
    await sql(`UPDATE fact SET valid_until = (now() AT TIME ZONE 'UTC')::date - 1 WHERE id = $1::uuid`, [expiredLeadId])

    // 1. Inbound comment asking about MOQ, warranty, ISO certification, and lead time
    const res1 = await postForm(ws.owner, {
      action: 'create_interaction',
      platform: 'LINKEDIN',
      interactionKind: 'COMMENT',
      senderDisplayName: 'Clara Procurement',
      bodyText: 'What is your MOQ, warranty, lead time, and ISO certification status?',
    })
    expect(res1.status).toBe(303)

    // 2. Inbound DM asking about payment terms (no confirmed fact on payment terms -> neutral clarification reply)
    const res2 = await postForm(ws.owner, {
      action: 'create_interaction',
      platform: 'FACEBOOK',
      interactionKind: 'DIRECT_MESSAGE',
      senderDisplayName: 'Marco Buyer',
      bodyText: 'Do you accept L/C at 60 days for distributor orders?',
    })
    expect(res2.status).toBe(303)

    const inbox = await (await getInbox(ws.owner)).json()
    const claraItem = inbox.items.find((i: { senderDisplayName: string }) => i.senderDisplayName === 'Clara Procurement')
    const marcoItem = inbox.items.find((i: { senderDisplayName: string }) => i.senderDisplayName === 'Marco Buyer')

    expect(claraItem.status).toBe('DRAFTED')
    expect(claraItem.aiReplyDraft).toContain('200 pcs')
    expect(claraItem.aiReplyDraft).toContain('36 months')
    expect(claraItem.aiReplyDraft).not.toContain('ISO 9001')
    expect(claraItem.aiReplyDraft).not.toContain('7 days')

    expect(marcoItem.status).toBe('DRAFTED')
    expect(marcoItem.aiReplyDraft).not.toMatch(/\d+/)
    expect(marcoItem.aiReplyDraft).not.toMatch(/\b(ISO|CE|UL|verified|certified)\b/i)

    // SSR renders editable <textarea name="replyDraft"> pre-filled with AI draft inside POST /api/r3/interactions form
    const htmlBefore = await renderPage(ws.owner)
    expect(htmlBefore).toContain('action="/api/r3/interactions"')
    expect(htmlBefore).toContain('name="replyDraft"')
    expect(htmlBefore).toContain('200 pcs')

    // Merchant edits the AI draft and approves
    const editedReply = 'Hi Clara, our standard MOQ is 200 pcs with a 36 months warranty. Please share your target port.'
    const approveRes = await postForm(ws.sales, {
      action: 'approve_reply',
      interactionId: claraItem.id,
      replyDraft: editedReply,
    })
    expect(approveRes.status).toBe(303)

    const [dbRow] = await sql<{
      status: string
      ai_reply_draft: string
      approved_by: string | null
      approved_at: Date | string | null
      delivered_at: Date | string | null
      delivery_receipt_ref: string | null
      auto_replied: boolean
    }>(
      `SELECT status, ai_reply_draft, approved_by::text AS approved_by, approved_at, delivered_at, delivery_receipt_ref, auto_replied
         FROM social_interaction WHERE id = $1::uuid`,
      [claraItem.id],
    )
    expect(dbRow?.status).toBe('APPROVED')
    expect(dbRow?.ai_reply_draft).toBe(editedReply)
    expect(dbRow?.approved_by).toBe(ws.sales.userId)
    expect(dbRow?.approved_at).toBeTruthy()
    expect(dbRow?.delivered_at).toBeNull()
    expect(dbRow?.delivery_receipt_ref).toBeNull()
    expect(dbRow?.auto_replied).toBe(false)
  })

  it('F5-03: detects buying/RFQ intent in both English and Chinese, converts idempotently into a real inquiry with optional buyerEmail, and links to /inquiries/<id>', async () => {
    const ws = await seedTenant('f5-03')

    const cases: readonly [string, 'HIGH_INTENT' | 'QUESTION'][] = [
      ['Can you send datasheet, lead time and CIF Hamburg quotation for 800 units?', 'HIGH_INTENT'],
      ['请问这款工业投光灯的起订量、样品交期和FOB报价是多少？', 'HIGH_INTENT'],
      ['A priceless photo from the Frankfurt lighting fair!', 'QUESTION'],
    ]

    for (const [idx, [bodyText, expectedTier]] of cases.entries()) {
      const res = await postForm(ws.owner, {
        action: 'create_interaction',
        platform: 'INSTAGRAM',
        interactionKind: 'DIRECT_MESSAGE',
        senderDisplayName: `Lead Case ${idx}`,
        bodyText,
      })
      expect(res.status).toBe(303)
      const inbox = await (await getInbox(ws.owner, 'view=ACTIVE')).json()
      const created = inbox.items.find((i: { senderDisplayName: string }) => i.senderDisplayName === `Lead Case ${idx}`)
      expect(created.intentTier).toBe(expectedTier)
    }

    const highOnly = await (await getInbox(ws.owner, 'view=HIGH_INTENT')).json()
    expect(highOnly.items).toHaveLength(2)
    const targetLead = highOnly.items[0]

    // Invalid buyerEmail is rejected cleanly
    const badEmail = await postForm(ws.sales, {
      action: 'convert_to_inquiry',
      interactionId: targetLead.id,
      buyerEmail: 'not-an-email',
    })
    expect(badEmail.status).toBe(400)
    expect((await badEmail.json()).code).toBe('invalid_buyer_email')

    // Valid conversion creates real inquiry row
    const conv1 = await postForm(ws.sales, {
      action: 'convert_to_inquiry',
      interactionId: targetLead.id,
      buyerEmail: 'Purchasing@HansaLight.de',
    })
    expect(conv1.status).toBe(303)

    // Replay returns 409 already_converted with zero duplicate inquiry rows
    const conv2 = await postForm(ws.sales, {
      action: 'convert_to_inquiry',
      interactionId: targetLead.id,
      buyerEmail: 'purchasing@hansalight.de',
    })
    expect(conv2.status).toBe(409)
    const conv2Body = await conv2.json()
    expect(conv2Body.code).toBe('already_converted')
    expect(conv2Body.inquiryId).toBeTruthy()

    const inquiries = await sql<{ id: string; buyer_email: string; buyer_name: string }>(
      'SELECT id::text AS id, buyer_email, buyer_name FROM inquiry WHERE tenant_id = $1::uuid',
      [ws.tenantId],
    )
    expect(inquiries).toHaveLength(1)
    expect(inquiries[0]?.buyer_email).toBe('purchasing@hansalight.de')

    const html = await renderPage(ws.owner, { view: 'HIGH_INTENT' })
    expect(html).toContain(`href="/inquiries/${inquiries[0]?.id}"`)
  })

  it('F5-04: auto-hides built-in malicious/phishing spam, hides convert button on SPAM/HIDDEN items, and supports manual hide_spam + restore_interaction back to DRAFTED', async () => {
    const ws = await seedTenant('f5-04')

    // 1. Built-in malicious crypto giveaway / phishing spam auto-hidden
    await postForm(ws.owner, {
      action: 'create_interaction',
      platform: 'YOUTUBE',
      interactionKind: 'COMMENT',
      senderDisplayName: 'Scam Bot',
      bodyText: 'Claim FREE BITCOIN and USDT airdrop giveaway now! Verify your wallet seed phrase!',
    })

    // 2. Normal inquiry comment that merchant manually hides as spam, then restores
    await postForm(ws.owner, {
      action: 'create_interaction',
      platform: 'FACEBOOK',
      interactionKind: 'COMMENT',
      senderDisplayName: 'Real Buyer Flagged By Mistake',
      bodyText: 'Please share your catalog and MOQ for LED highbay lights.',
    })

    const active1 = await (await getInbox(ws.owner, 'view=ACTIVE')).json()
    expect(active1.items).toHaveLength(1)
    expect(active1.items[0].senderDisplayName).toBe('Real Buyer Flagged By Mistake')

    const spam1 = await (await getInbox(ws.owner, 'view=SPAM')).json()
    expect(spam1.items).toHaveLength(1)
    expect(spam1.items[0].senderDisplayName).toBe('Scam Bot')
    expect(spam1.items[0].status).toBe('HIDDEN')
    expect(spam1.items[0].intentTier).toBe('SPAM')
    expect(spam1.items[0].spamReason).toBeTruthy()

    // Cannot convert spam item to inquiry
    const blockedConvert = await postForm(ws.owner, {
      action: 'convert_to_inquiry',
      interactionId: spam1.items[0].id,
    })
    expect(blockedConvert.status).toBe(409)
    expect((await blockedConvert.json()).code).toBe('cannot_convert_spam')

    // SSR SPAM view hides convert_to_inquiry button and shows restore_interaction button
    const spamHtml = await renderPage(ws.owner, { view: 'SPAM' })
    expect(spamHtml).toContain('Scam Bot')
    expect(spamHtml).toContain('value="restore_interaction"')
    expect(spamHtml).not.toContain('value="convert_to_inquiry"')

    // Manual hide_spam on Real Buyer
    const realBuyerId = active1.items[0].id
    const hideRes = await postForm(ws.sales, {
      action: 'hide_spam',
      interactionId: realBuyerId,
      spamReason: 'Suspected duplicate promo comment',
    })
    expect(hideRes.status).toBe(303)

    expect((await (await getInbox(ws.owner, 'view=ACTIVE')).json()).items).toHaveLength(0)
    expect((await (await getInbox(ws.owner, 'view=SPAM')).json()).items).toHaveLength(2)

    // Restore Real Buyer back to DRAFTED -> reappears in ACTIVE with HIGH_INTENT and convert button
    const restoreRes = await postForm(ws.sales, {
      action: 'restore_interaction',
      interactionId: realBuyerId,
    })
    expect(restoreRes.status).toBe(303)

    const active2 = await (await getInbox(ws.owner, 'view=ACTIVE')).json()
    expect(active2.items).toHaveLength(1)
    expect(active2.items[0].id).toBe(realBuyerId)
    expect(active2.items[0].status).toBe('DRAFTED')
    expect(active2.items[0].intentTier).toBe('HIGH_INTENT')
    expect(active2.items[0].spamReason).toBeNull()

    const activeHtml = await renderPage(ws.owner, { view: 'ACTIVE' })
    expect(activeHtml).toContain('Real Buyer Flagged By Mistake')
    expect(activeHtml).toContain('value="convert_to_inquiry"')
  })

  it('F5-05: enforces FAQ-only rules, separate standing authorization grant, daily_cap, and per-platform DM automation restrictions (LINKEDIN/TIKTOK restricted vs FACEBOOK/INSTAGRAM/X 24h DM window)', async () => {
    const ws = await seedTenant('f5-05')

    // Create an AUTO_REPLY_FAQ rule for business hours / showroom location with dailyCap = 3
    const faqTemplate = 'Our export team operates Mon-Fri 09:00-18:00 (GMT+8) in Shenzhen. Feel free to book a factory tour!'
    const ruleRes = await postForm(ws.owner, {
      action: 'create_rule',
      ruleName: 'FAQ Office Hours & Factory Location',
      keywordPattern: 'business hours, office hours, factory address',
      actionKind: 'AUTO_REPLY_FAQ',
      faqCategory: 'BUSINESS_HOURS',
      replyTemplate: faqTemplate,
      dailyCap: '4',
    })
    expect(ruleRes.status).toBe(303)

    // 1. Standing authorization defaults to FALSE -> matching FAQ comment stays DRAFTED (auto_replied = false) pre-filled with replyTemplate
    await postForm(ws.owner, {
      action: 'create_interaction',
      platform: 'FACEBOOK',
      interactionKind: 'COMMENT',
      senderDisplayName: 'Before Grant Buyer',
      bodyText: 'Hi team, what are your business hours?',
    })
    const snapNoGrant = await (await getInbox(ws.owner)).json()
    expect(snapNoGrant.autoreplyGrant.standingGrantActive).toBe(false)
    const beforeGrant = snapNoGrant.items.find((i: { senderDisplayName: string }) => i.senderDisplayName === 'Before Grant Buyer')
    expect(beforeGrant.status).toBe('DRAFTED')
    expect(beforeGrant.autoReplied).toBe(false)
    expect(beforeGrant.aiReplyDraft).toBe(faqTemplate)

    // 2. SALES / VIEWER cannot toggle standing grant (RBAC autopilot.grant required)
    const salesGrant = await postForm(ws.sales, {
      action: 'update_autoreply_grant',
      standingGrantActive: 'true',
    })
    expect(salesGrant.status).toBe(403)
    expect((await salesGrant.json()).code).toBe('forbidden_autoreply_grant_role')

    // 3. OWNER enables standing authorization for FAQ auto-reply
    const ownerGrant = await postForm(ws.owner, {
      action: 'update_autoreply_grant',
      standingGrantActive: 'true',
    })
    expect(ownerGrant.status).toBe(303)

    // 4. Public COMMENT matching FAQ rule with standing grant active -> APPROVED & auto_replied = true
    await postForm(ws.owner, {
      action: 'create_interaction',
      platform: 'LINKEDIN',
      interactionKind: 'COMMENT',
      senderDisplayName: 'Public Comment FAQ Buyer',
      bodyText: 'Could you share your office hours and factory address?',
    })

    // 5. LINKEDIN & TIKTOK DIRECT_MESSAGE matching FAQ rule -> held as DRAFTED due to platform DM policy!
    for (const restrictedPlatform of ['LINKEDIN', 'TIKTOK'] as const) {
      await postForm(ws.owner, {
        action: 'create_interaction',
        platform: restrictedPlatform,
        interactionKind: 'DIRECT_MESSAGE',
        senderDisplayName: `Restricted DM ${restrictedPlatform}`,
        dmWindowHours: '1',
        bodyText: 'What are your business hours for a call?',
      })
    }

    // Wait: let's bump dailyCap or create a second FAQ rule for shipping FAQ so we test FACEBOOK/INSTAGRAM/X 24h DM window & complex RFQ cleanly without hitting cap=4 early!
    const shippingFaq = 'Standard export shipments depart from Shenzhen or Ningbo port under FOB, CIF, or DDP terms.'
    await postForm(ws.owner, {
      action: 'create_rule',
      ruleName: 'FAQ Nearest Export Port',
      keywordPattern: 'nearest port, loading port, which port',
      actionKind: 'AUTO_REPLY_FAQ',
      faqCategory: 'SHIPPING_INCOTERMS',
      replyTemplate: shippingFaq,
      dailyCap: '10',
    })

    // 6. FACEBOOK / INSTAGRAM / X DIRECT_MESSAGE within 24h window (dmWindowHours <= 24) -> APPROVED & auto_replied = true
    for (const [platform, hours] of [
      ['FACEBOOK', '2'],
      ['INSTAGRAM', '24'],
      ['X', '12'],
    ] as const) {
      await postForm(ws.owner, {
        action: 'create_interaction',
        platform,
        interactionKind: 'DIRECT_MESSAGE',
        senderDisplayName: `Allowed 24h DM ${platform}`,
        dmWindowHours: hours,
        bodyText: 'Which port is your loading port?',
      })
    }

    // 7. FACEBOOK DIRECT_MESSAGE outside 24h window (dmWindowHours = 30 > 24) -> held as DRAFTED, auto_replied = false
    await postForm(ws.owner, {
      action: 'create_interaction',
      platform: 'FACEBOOK',
      interactionKind: 'DIRECT_MESSAGE',
      senderDisplayName: 'Expired 30h DM FACEBOOK',
      dmWindowHours: '30',
      bodyText: 'Which port is your loading port?',
    })

    // 8. Complex RFQ / non-FAQ message even with standing grant active -> stays DRAFTED, auto_replied = false
    await postForm(ws.owner, {
      action: 'create_interaction',
      platform: 'FACEBOOK',
      interactionKind: 'COMMENT',
      senderDisplayName: 'Complex Custom RFQ Buyer',
      bodyText: 'Which port is your loading port? Also send formal quotation and unit price for 5,000 custom OEM luminaires.',
    })

    const snap = await (await getInbox(ws.owner, 'view=ACTIVE')).json()
    expect(snap.autoreplyGrant.standingGrantActive).toBe(true)
    expect(snap.autoreplyGrant.faqOnly).toBe(true)

    const byName = (name: string) => snap.items.find((i: { senderDisplayName: string }) => i.senderDisplayName === name)

    expect(byName('Public Comment FAQ Buyer')).toMatchObject({
      status: 'APPROVED',
      autoReplied: true,
      aiReplyDraft: faqTemplate,
    })

    for (const restrictedPlatform of ['LINKEDIN', 'TIKTOK'] as const) {
      expect(byName(`Restricted DM ${restrictedPlatform}`)).toMatchObject({
        status: 'DRAFTED',
        autoReplied: false,
        aiReplyDraft: faqTemplate,
        dmPolicyNote: 'Platform DM automation restricted — held as draft for human confirmation',
      })
    }

    for (const platform of ['FACEBOOK', 'INSTAGRAM', 'X'] as const) {
      expect(byName(`Allowed 24h DM ${platform}`)).toMatchObject({
        status: 'APPROVED',
        autoReplied: true,
        aiReplyDraft: shippingFaq,
      })
    }

    expect(byName('Expired 30h DM FACEBOOK')).toMatchObject({
      status: 'DRAFTED',
      autoReplied: false,
      aiReplyDraft: shippingFaq,
    })
    expect(byName('Expired 30h DM FACEBOOK').dmPolicyNote).toContain('24h')

    expect(byName('Complex Custom RFQ Buyer')).toMatchObject({
      status: 'DRAFTED',
      autoReplied: false,
      intentTier: 'HIGH_INTENT',
    })

    // 9. Daily cap enforcement on AUTO_REPLY_FAQ: cap=1 auto-replies first comment, holds second as DRAFTED
    await postForm(ws.owner, {
      action: 'create_rule',
      ruleName: 'FAQ Showroom Visit Cap 1',
      keywordPattern: 'showroom visit',
      actionKind: 'AUTO_REPLY_FAQ',
      faqCategory: 'BUSINESS_HOURS',
      replyTemplate: 'Showroom visits are available by appointment in Shenzhen.',
      dailyCap: '1',
    })
    await postForm(ws.owner, {
      action: 'create_interaction',
      platform: 'YOUTUBE',
      interactionKind: 'COMMENT',
      senderDisplayName: 'Showroom Cap First',
      bodyText: 'How do we arrange a showroom visit?',
    })
    await postForm(ws.owner, {
      action: 'create_interaction',
      platform: 'YOUTUBE',
      interactionKind: 'COMMENT',
      senderDisplayName: 'Showroom Cap Second',
      bodyText: 'Can we book a showroom visit next week?',
    })
    const snapCap = await (await getInbox(ws.owner, 'view=ACTIVE')).json()
    const cap1 = snapCap.items.find((i: { senderDisplayName: string }) => i.senderDisplayName === 'Showroom Cap First')
    const cap2 = snapCap.items.find((i: { senderDisplayName: string }) => i.senderDisplayName === 'Showroom Cap Second')
    expect(cap1).toMatchObject({ status: 'APPROVED', autoReplied: true })
    expect(cap2).toMatchObject({ status: 'DRAFTED', autoReplied: false })

    const htmlZh = await renderPage(ws.owner, {}, 'zh-CN')
    expect(htmlZh).toContain('常设授权')
    expect(htmlZh).toContain('value="update_autoreply_grant"')
    expect(htmlZh).not.toContain('—')
    expect(htmlZh).not.toContain('待接入')
  })
})
