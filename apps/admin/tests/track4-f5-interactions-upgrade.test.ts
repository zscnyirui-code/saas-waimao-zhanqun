// Track 4 · F5 社媒互动管理（F5-01..F5-05）全闭环真实 PGlite + API Route + CRM/Inquiry + H6 Kill-Switch + SSR 验收测试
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

import { GET as getCrmContacts } from '@/app/api/crm/contacts/route'
import { GET, POST } from '@/app/api/r3/interactions/route'
import SocialInteractionsPage from '@/app/marketing/interactions/page'
import { listMerchantInboxInquiries, readMerchantInquiryDetail } from '@/server/merchant-inquiries-workbench'

const ORIGIN = 'https://admin.neutral-host.test'

interface TenantActors {
  readonly tenantId: string
  readonly owner: AdminSession
  readonly sales: AdminSession
  readonly viewer: AdminSession
}

describe('Track 4 F5 Social Engagement Management (F5-01..F5-05, real PGlite + CRM/Inquiry + H6 + SSR)', () => {
  let tdb: TestDb
  let db: Db

  async function sql<T extends Record<string, unknown> = Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> {
    return tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  }

  async function seedTenant(prefix: string, options: { readonly salesOwnOnly?: boolean } = {}): Promise<TenantActors> {
    const tenantId = randomUUID()
    const ownerId = randomUUID()
    const salesId = randomUUID()
    const viewerId = randomUUID()
    const slug = `${prefix}-${tenantId.slice(0, 8)}`

    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, sales_sees_own_inquiries_only)
         VALUES ($1::uuid, $2, 'Nordic Export Luminaire Co', '北欧出口照明有限公司', 'SG', 'lighting', '1.0', 'ACTIVE', $3)`,
        [tenantId, slug, options.salesOwnOnly === true],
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

  async function addDraftFact(
    owner: AdminSession,
    attributeKey: string,
    value: unknown,
    opts: { readonly subjectType?: 'COMPANY' | 'PRODUCT'; readonly subjectId?: string | null; readonly validUntil?: string } = {},
  ): Promise<string> {
    const repos = createPgDatabaseRepositories(db)
    const fact = await repos.createDraftFactInDb({
      tenantId: owner.tenantId,
      userId: owner.userId,
      subjectType: opts.subjectType ?? 'COMPANY',
      subjectId: opts.subjectId ?? null,
      attributeKey,
      origin: 'OWNER_INPUT',
      value,
      ...(opts.validUntil ? { validUntil: opts.validUntil } : {}),
    } as Parameters<typeof repos.createDraftFactInDb>[0])
    return fact.id
  }

  async function addConfirmedFact(
    owner: AdminSession,
    attributeKey: string,
    value: unknown,
    opts: { readonly subjectType?: 'COMPANY' | 'PRODUCT'; readonly subjectId?: string | null; readonly validUntil?: string } = {},
  ): Promise<string> {
    const id = await addDraftFact(owner, attributeKey, value, opts)
    const repos = createPgDatabaseRepositories(db)
    return (await repos.confirmFactInDb({ tenantId: owner.tenantId, actor: { type: 'USER', id: owner.userId }, factId: id })).confirmed.id
  }

  async function seedProduct(
    tenantId: string,
    p: {
      readonly sku: string
      readonly modelNo: string
      readonly nameZh: string
      readonly titleEn?: string
      readonly titleZh?: string
      readonly status: 'ACTIVE' | 'DRAFT' | 'DISCONTINUED'
    },
  ): Promise<string> {
    const productId = randomUUID()
    const slug = `${p.sku.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${productId.slice(0, 6)}`
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO product (id, tenant_id, sku, model_no, name_zh, slug, status)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7)`,
        [productId, tenantId, p.sku, p.modelNo, p.nameZh, slug, p.status],
      )
      if (p.titleEn) {
        await tx.query(
          `INSERT INTO product_copy (tenant_id, product_id, locale, title, author_type)
           VALUES ($1::uuid, $2::uuid, 'en', $3, 'SYSTEM')`,
          [tenantId, productId, p.titleEn],
        )
      }
      if (p.titleZh) {
        await tx.query(
          `INSERT INTO product_copy (tenant_id, product_id, locale, title, author_type)
           VALUES ($1::uuid, $2::uuid, 'zh-CN', $3, 'SYSTEM')`,
          [tenantId, productId, p.titleZh],
        )
      }
    })
    return productId
  }

  async function postForm(session: AdminSession, fields: Record<string, string>, extraHeaders: Record<string, string> = {}) {
    sessionRef.current = session
    const form = new FormData()
    for (const [k, v] of Object.entries(fields)) form.set(k, v)
    return POST(
      new Request(`${ORIGIN}/api/r3/interactions`, {
        method: 'POST',
        headers: { origin: ORIGIN, ...extraHeaders },
        body: form,
      }),
    )
  }

  async function postJson(session: AdminSession, payload: Record<string, unknown>) {
    sessionRef.current = session
    return POST(
      new Request(`${ORIGIN}/api/r3/interactions`, {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(payload),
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

  it('F5-01: supports all 6 aggregator platforms, rejects unsupported platforms with 400 unsupported_aggregator_platform and YouTube DMs with 400 youtube_dm_not_supported, filters by platform/kind/view, and renders zero placeholder dashes', async () => {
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

    // YouTube does not have DMs -> rejected with 400 youtube_dm_not_supported
    const ytDm = await postForm(tenantA.owner, {
      action: 'create_interaction',
      platform: 'YOUTUBE',
      interactionKind: 'DIRECT_MESSAGE',
      senderDisplayName: 'YouTube Viewer',
      bodyText: 'Can I send a private message on YouTube?',
    })
    expect(ytDm.status).toBe(400)
    expect((await ytDm.json()).code).toBe('youtube_dm_not_supported')

    const supported = ['LINKEDIN', 'FACEBOOK', 'INSTAGRAM', 'YOUTUBE', 'TIKTOK', 'X'] as const
    for (const [idx, platform] of supported.entries()) {
      const kind = platform === 'YOUTUBE' || idx % 2 === 0 ? 'COMMENT' : 'DIRECT_MESSAGE'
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

  it('F5-02: drafts product-aware bilingual (EN/ZH) AI replies citing ACTIVE products & CONFIRMED facts only (never DRAFT/DISCONTINUED products or unconfirmed facts), supports generate_draft for UNREAD rows, and handles JSON API vs HTML form ?error banner cleanly', async () => {
    const ws = await seedTenant('f5-02')

    // Company confirmed fact: warranty_months = 36 months; DRAFT company fact: ISO 9001; EXPIRED company fact: lead_time_days = 7 days
    await addConfirmedFact(ws.owner, 'warranty_months', { t: 'number', n: 36, unit: 'months' })
    await addDraftFact(ws.owner, 'iso_certification', { t: 'text', text: 'ISO 9001:2015', lang: 'en' })
    const expiredLeadId = await addConfirmedFact(ws.owner, 'lead_time_days', { t: 'number', n: 7, unit: 'days' }, { validUntil: '2099-01-01' })
    await sql(`UPDATE fact SET valid_until = (now() AT TIME ZONE 'UTC')::date - 1 WHERE id = $1::uuid`, [expiredLeadId])

    // Seed ACTIVE products DL-65 & FL-200, plus DRAFT product DR-999 and DISCONTINUED product DC-888
    const activeDl65 = await seedProduct(ws.tenantId, {
      sku: 'DL-65',
      modelNo: 'DL-65',
      nameZh: 'IP65商用筒灯',
      titleEn: 'IP65 Commercial Downlight',
      titleZh: 'IP65商用筒灯',
      status: 'ACTIVE',
    })
    const activeFl200 = await seedProduct(ws.tenantId, {
      sku: 'FL-200',
      modelNo: 'FL-200',
      nameZh: '200W户外投光灯',
      titleEn: '200W Outdoor Floodlight',
      titleZh: '200W户外投光灯',
      status: 'ACTIVE',
    })
    const draftProd = await seedProduct(ws.tenantId, {
      sku: 'DR-999',
      modelNo: 'DR-999',
      nameZh: '未上架草稿灯',
      titleEn: 'Unpublished Draft Lamp',
      status: 'DRAFT',
    })
    const discProd = await seedProduct(ws.tenantId, {
      sku: 'DC-888',
      modelNo: 'DC-888',
      nameZh: '已停产旧款灯',
      titleEn: 'Discontinued Legacy Lamp',
      status: 'DISCONTINUED',
    })

    await addConfirmedFact(ws.owner, 'moq_pcs', { t: 'number', n: 100, unit: 'pcs' }, { subjectType: 'PRODUCT', subjectId: activeDl65 })
    await addConfirmedFact(ws.owner, 'moq_pcs', { t: 'number', n: 50, unit: 'pcs' }, { subjectType: 'PRODUCT', subjectId: activeFl200 })
    await addConfirmedFact(ws.owner, 'moq_pcs', { t: 'number', n: 999, unit: 'pcs' }, { subjectType: 'PRODUCT', subjectId: draftProd })
    await addConfirmedFact(ws.owner, 'moq_pcs', { t: 'number', n: 888, unit: 'pcs' }, { subjectType: 'PRODUCT', subjectId: discProd })

    // 1. Specific SKU question in English -> cites DL-65 (100 pcs) + Company 36 months; ignores FL-200 (50 pcs), DRAFT (999), DISCONTINUED (888), DRAFT ISO, EXPIRED 7 days
    const jsonCreate = await postJson(ws.owner, {
      action: 'create_interaction',
      platform: 'LINKEDIN',
      interactionKind: 'COMMENT',
      senderDisplayName: 'Clara Procurement',
      bodyText: 'What is the MOQ, warranty, lead time, and ISO status for your DL-65 downlight?',
    })
    expect(jsonCreate.status).toBe(200)
    expect(await jsonCreate.json()).toMatchObject({ ok: true, action: 'create_interaction' })

    // 2. General Chinese MOQ question -> drafts in Chinese, attributing ACTIVE product titles (DL-65 & FL-200), ignoring DRAFT (999) & DISCONTINUED (888)
    await postForm(ws.owner, {
      action: 'create_interaction',
      platform: 'FACEBOOK',
      interactionKind: 'COMMENT',
      senderDisplayName: '陈经理',
      bodyText: '请问贵司灯具的起订量和质保期分别是多少？',
    })

    // 3. Uncovered topic in English -> neutral clarification reply with zero digits
    await postForm(ws.owner, {
      action: 'create_interaction',
      platform: 'INSTAGRAM',
      interactionKind: 'DIRECT_MESSAGE',
      senderDisplayName: 'Marco Buyer',
      bodyText: 'Do you accept L/C payment terms for distributor orders?',
    })

    // 4. External UNREAD row with ai_reply_draft = NULL -> generate_draft action generates draft and moves UNREAD -> DRAFTED
    const unreadId = randomUUID()
    await sql(
      `INSERT INTO social_interaction (id, tenant_id, platform, interaction_kind, sender_handle, sender_display_name, body_text, intent_tier, status, ai_reply_draft)
       VALUES ($1::uuid, $2::uuid, 'X', 'COMMENT', '@unread_buyer', 'Unread Buyer', '请问 FL-200 的起订量是多少？', 'GENERAL', 'UNREAD', NULL)`,
      [unreadId, ws.tenantId],
    )

    const inbox1 = await (await getInbox(ws.owner)).json()
    const claraItem = inbox1.items.find((i: { senderDisplayName: string }) => i.senderDisplayName === 'Clara Procurement')
    const chenItem = inbox1.items.find((i: { senderDisplayName: string }) => i.senderDisplayName === '陈经理')
    const marcoItem = inbox1.items.find((i: { senderDisplayName: string }) => i.senderDisplayName === 'Marco Buyer')

    expect(claraItem.status).toBe('DRAFTED')
    expect(claraItem.aiReplyDraft).toContain('DL-65')
    expect(claraItem.aiReplyDraft).toContain('100 pcs')
    expect(claraItem.aiReplyDraft).toContain('36 months')
    expect(claraItem.aiReplyDraft).not.toContain('50 pcs')
    expect(claraItem.aiReplyDraft).not.toContain('999')
    expect(claraItem.aiReplyDraft).not.toContain('888')
    expect(claraItem.aiReplyDraft).not.toContain('ISO 9001')
    expect(claraItem.aiReplyDraft).not.toContain('7 days')

    expect(chenItem.aiReplyDraft).toMatch(/[\u4e00-\u9fff]/)
    expect(chenItem.aiReplyDraft).toContain('IP65商用筒灯')
    expect(chenItem.aiReplyDraft).toContain('100 pcs')
    expect(chenItem.aiReplyDraft).toContain('200W户外投光灯')
    expect(chenItem.aiReplyDraft).toContain('50 pcs')
    expect(chenItem.aiReplyDraft).not.toContain('999')
    expect(chenItem.aiReplyDraft).not.toContain('888')

    expect(marcoItem.aiReplyDraft).not.toMatch(/\d+/)
    expect(marcoItem.aiReplyDraft).not.toMatch(/\b(ISO|CE|UL|verified|certified)\b/i)

    // SSR renders generate_draft button for UNREAD row and editable <textarea name="replyDraft">
    const htmlWithUnread = await renderPage(ws.owner)
    expect(htmlWithUnread).toContain('value="generate_draft"')
    expect(htmlWithUnread).toContain('name="replyDraft"')

    const genRes = await postForm(ws.sales, { action: 'generate_draft', interactionId: unreadId })
    expect(genRes.status).toBe(303)
    const [afterGen] = await sql<{ status: string; intent_tier: string; ai_reply_draft: string | null }>(
      'SELECT status, intent_tier, ai_reply_draft FROM social_interaction WHERE id = $1::uuid',
      [unreadId],
    )
    expect(afterGen?.status).toBe('DRAFTED')
    expect(afterGen?.intent_tier).toBe('HIGH_INTENT')
    expect(afterGen?.ai_reply_draft).toContain('50 pcs')

    // Native HTML form validation failure redirects 303 with ?error=<code> and renders bilingual error alert banner instead of raw JSON
    const htmlFormErr = await postForm(
      ws.owner,
      {
        action: 'create_interaction',
        platform: 'YOUTUBE',
        interactionKind: 'DIRECT_MESSAGE',
        senderDisplayName: 'Browser Form User',
        bodyText: 'Testing HTML form redirect on error',
        returnTo: '/marketing/interactions?platform=ALL&kind=ALL&view=ACTIVE',
      },
      { accept: 'text/html,application/xhtml+xml' },
    )
    expect(htmlFormErr.status).toBe(303)
    expect(htmlFormErr.headers.get('location')).toContain('error=youtube_dm_not_supported')

    const errBannerEn = await renderPage(ws.owner, { error: 'youtube_dm_not_supported' }, 'en')
    expect(errBannerEn).toContain('role="alert"')
    expect(errBannerEn).toContain('YouTube does not support Direct Messages')

    const errBannerZh = await renderPage(ws.owner, { error: 'youtube_dm_not_supported' }, 'zh-CN')
    expect(errBannerZh).toContain('role="alert"')
    expect(errBannerZh).toContain('YouTube 不支持私信')

    // Merchant edits AI draft and approves -> APPROVED, delivered_at = null
    const editedReply = 'Hi Clara, DL-65 MOQ is 100 pcs with 36 months warranty. Please share your target port.'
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

  it('F5-03: creates/deduplicates CRM contact + sets inquiry.contact_id and assignee_id on convert_to_inquiry so SALES with sales_sees_own_inquiries_only=true sees converted leads in /api/crm/contacts and readMerchantInquiryDetail without 404', async () => {
    const ws = await seedTenant('f5-03', { salesOwnOnly: true })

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

    const highOnly = await (await getInbox(ws.sales, 'view=HIGH_INTENT')).json()
    expect(highOnly.items).toHaveLength(2)
    const leadWithEmail = highOnly.items[0]
    const leadWithoutEmail = highOnly.items[1]

    // Invalid buyerEmail rejected
    const badEmail = await postForm(ws.sales, {
      action: 'convert_to_inquiry',
      interactionId: leadWithEmail.id,
      buyerEmail: 'not-an-email',
    })
    expect(badEmail.status).toBe(400)
    expect((await badEmail.json()).code).toBe('invalid_buyer_email')

    // 1. SALES converts lead WITH buyerEmail -> creates contact (source='MANUAL', created_by=sales.userId) + links inquiry.contact_id & assignee_id=sales.userId
    const conv1 = await postJson(ws.sales, {
      action: 'convert_to_inquiry',
      interactionId: leadWithEmail.id,
      buyerEmail: 'Purchasing@HansaLight.de',
    })
    expect(conv1.status).toBe(200)
    const conv1Json = await conv1.json()
    expect(conv1Json.ok).toBe(true)
    expect(conv1Json.inquiryId).toBeTruthy()
    expect(conv1Json.contactId).toBeTruthy()

    // Duplicate replay -> 409 already_converted
    const convDup = await postForm(ws.sales, {
      action: 'convert_to_inquiry',
      interactionId: leadWithEmail.id,
      buyerEmail: 'purchasing@hansalight.de',
    })
    expect(convDup.status).toBe(409)
    expect((await convDup.json()).code).toBe('already_converted')

    // 2. SALES converts lead WITHOUT buyerEmail -> inserts contact with name=sender_display_name + links inquiry.contact_id & assignee_id=sales.userId
    const conv2 = await postJson(ws.sales, {
      action: 'convert_to_inquiry',
      interactionId: leadWithoutEmail.id,
    })
    expect(conv2.status).toBe(200)
    const conv2Json = await conv2.json()
    expect(conv2Json.ok).toBe(true)
    expect(conv2Json.inquiryId).toBeTruthy()
    expect(conv2Json.contactId).toBeTruthy()

    // 3. Another interaction from the same buyerEmail deduplicates onto the exact same contact.id!
    await postForm(ws.owner, {
      action: 'create_interaction',
      platform: 'LINKEDIN',
      interactionKind: 'COMMENT',
      senderDisplayName: 'Hansa Followup Buyer',
      bodyText: 'Please also quote sample lead time for 50W models.',
    })
    const latestInbox = await (await getInbox(ws.sales, 'view=HIGH_INTENT')).json()
    const followupLead = latestInbox.items.find((i: { senderDisplayName: string }) => i.senderDisplayName === 'Hansa Followup Buyer')
    const conv3 = await postJson(ws.sales, {
      action: 'convert_to_inquiry',
      interactionId: followupLead.id,
      buyerEmail: 'purchasing@hansalight.de',
    })
    expect(conv3.status).toBe(200)
    expect((await conv3.json()).contactId).toBe(conv1Json.contactId)

    // Verify SALES user (with sales_sees_own_inquiries_only = true!) sees both contacts in GET /api/crm/contacts
    sessionRef.current = ws.sales
    const crmRes = await getCrmContacts(new Request(`${ORIGIN}/api/crm/contacts?page=1&pageSize=20`, { method: 'GET' }))
    expect(crmRes.status).toBe(200)
    const crmJson = await crmRes.json()
    expect(crmJson.total).toBe(2)
    const crmEmails = crmJson.items.map((c: { email: string | null }) => c.email)
    expect(crmEmails).toContain('purchasing@hansalight.de')

    // Verify SALES user can read both converted inquiries via listMerchantInboxInquiries & readMerchantInquiryDetail without 404!
    const salesInbox = await listMerchantInboxInquiries(db, ws.sales)
    const salesInquiryIds = salesInbox.items.map((i) => i.id)
    expect(salesInquiryIds).toContain(conv1Json.inquiryId)
    expect(salesInquiryIds).toContain(conv2Json.inquiryId)

    const detail1 = await readMerchantInquiryDetail(db, ws.sales, conv1Json.inquiryId)
    expect(detail1.inquiry.id).toBe(conv1Json.inquiryId)
    expect(detail1.inquiry.assigneeId).toBe(ws.sales.userId)
    expect(detail1.inquiry.buyerEmail).toBe('purchasing@hansalight.de')

    const detail2 = await readMerchantInquiryDetail(db, ws.sales, conv2Json.inquiryId)
    expect(detail2.inquiry.id).toBe(conv2Json.inquiryId)
    expect(detail2.inquiry.assigneeId).toBe(ws.sales.userId)

    const html = await renderPage(ws.sales, { view: 'HIGH_INTENT' })
    expect(html).toContain(`href="/inquiries/${conv1Json.inquiryId}"`)
  })

  it('F5-04: auto-hides built-in malicious/phishing spam, hides convert button on SPAM/HIDDEN items, and supports manual hide_spam + restore_interaction back to DRAFTED', async () => {
    const ws = await seedTenant('f5-04')

    await postForm(ws.owner, {
      action: 'create_interaction',
      platform: 'YOUTUBE',
      interactionKind: 'COMMENT',
      senderDisplayName: 'Scam Bot',
      bodyText: 'Claim FREE BITCOIN and USDT airdrop giveaway now! Verify your wallet seed phrase!',
    })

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

    const blockedConvert = await postForm(ws.owner, {
      action: 'convert_to_inquiry',
      interactionId: spam1.items[0].id,
    })
    expect(blockedConvert.status).toBe(409)
    expect((await blockedConvert.json()).code).toBe('cannot_convert_spam')

    const spamHtml = await renderPage(ws.owner, { view: 'SPAM' })
    expect(spamHtml).toContain('Scam Bot')
    expect(spamHtml).toContain('value="restore_interaction"')
    expect(spamHtml).not.toContain('value="convert_to_inquiry"')

    const realBuyerId = active1.items[0].id
    const hideRes = await postForm(ws.sales, {
      action: 'hide_spam',
      interactionId: realBuyerId,
      spamReason: 'Suspected duplicate promo comment',
    })
    expect(hideRes.status).toBe(303)

    expect((await (await getInbox(ws.owner, 'view=ACTIVE')).json()).items).toHaveLength(0)
    expect((await (await getInbox(ws.owner, 'view=SPAM')).json()).items).toHaveLength(2)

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

  it('F5-05: enforces FAQ-only rules, standing grant + audit_log, H6 tenant & platform automation kill-switches, daily_cap, per-platform DM restrictions, and RBAC read-only UI state for SALES/VIEWER', async () => {
    const ws = await seedTenant('f5-05')

    const faqTemplate = 'Our export team operates Mon-Fri 09:00-18:00 (GMT+8) in Shenzhen. Feel free to book a factory tour!'
    const ruleRes = await postForm(ws.owner, {
      action: 'create_rule',
      ruleName: 'FAQ Office Hours & Factory Location',
      keywordPattern: 'business hours, office hours, factory address',
      actionKind: 'AUTO_REPLY_FAQ',
      faqCategory: 'BUSINESS_HOURS',
      replyTemplate: faqTemplate,
      dailyCap: '10',
    })
    expect(ruleRes.status).toBe(303)

    // 1. Standing authorization defaults to FALSE -> stays DRAFTED
    await postForm(ws.owner, {
      action: 'create_interaction',
      platform: 'FACEBOOK',
      interactionKind: 'COMMENT',
      senderDisplayName: 'Before Grant Buyer',
      bodyText: 'Hi team, what are your business hours?',
    })
    const snapNoGrant = await (await getInbox(ws.owner)).json()
    expect(snapNoGrant.autoreplyGrant.standingGrantActive).toBe(false)
    expect(snapNoGrant.canOperateInbox).toBe(true)
    expect(snapNoGrant.canManageAutoreplyGrant).toBe(true)
    const beforeGrant = snapNoGrant.items.find((i: { senderDisplayName: string }) => i.senderDisplayName === 'Before Grant Buyer')
    expect(beforeGrant.status).toBe('DRAFTED')
    expect(beforeGrant.autoReplied).toBe(false)
    expect(beforeGrant.aiReplyDraft).toBe(faqTemplate)

    // 2. RBAC UI & API check: SALES has canOperateInbox=true, canManageAutoreplyGrant=false; VIEWER has both false
    const salesSnap = await (await getInbox(ws.sales)).json()
    expect(salesSnap.canOperateInbox).toBe(true)
    expect(salesSnap.canManageAutoreplyGrant).toBe(false)
    const salesHtml = await renderPage(ws.sales)
    expect(salesHtml).not.toContain('value="update_autoreply_grant"')

    const viewerSnap = await (await getInbox(ws.viewer)).json()
    expect(viewerSnap.canOperateInbox).toBe(false)
    expect(viewerSnap.canManageAutoreplyGrant).toBe(false)
    const viewerHtml = await renderPage(ws.viewer)
    expect(viewerHtml).not.toContain('value="update_autoreply_grant"')
    expect(viewerHtml).not.toContain('value="approve_reply"')

    const salesGrant = await postForm(ws.sales, {
      action: 'update_autoreply_grant',
      standingGrantActive: 'true',
    })
    expect(salesGrant.status).toBe(403)
    expect((await salesGrant.json()).code).toBe('forbidden_autoreply_grant_role')

    // 3. OWNER enables standing authorization -> writes audit_log entry!
    const ownerGrant = await postForm(ws.owner, {
      action: 'update_autoreply_grant',
      standingGrantActive: 'true',
    })
    expect(ownerGrant.status).toBe(303)

    const grantAudits = await sql<{ action: string; target_type: string; actor_id: string }>(
      `SELECT action, target_type, actor_id::text AS actor_id
         FROM audit_log
        WHERE tenant_id = $1::uuid AND target_type = 'social_autoreply_grant'`,
      [ws.tenantId],
    )
    expect(grantAudits).toHaveLength(1)
    expect(grantAudits[0]).toMatchObject({
      action: 'social.autoreply_grant.enable',
      target_type: 'social_autoreply_grant',
      actor_id: ws.owner.userId,
    })

    // 4. Public COMMENT matching FAQ rule with standing grant active -> APPROVED & auto_replied = true
    await postForm(ws.owner, {
      action: 'create_interaction',
      platform: 'LINKEDIN',
      interactionKind: 'COMMENT',
      senderDisplayName: 'Public Comment FAQ Buyer',
      bodyText: 'Could you share your office hours and factory address?',
    })

    // 5. H6 Tenant automation kill-switch (automation_switch resumed_at IS NULL) -> holds FAQ match as DRAFTED!
    const tenantSwitchId = randomUUID()
    await sql(
      `INSERT INTO automation_switch (id, tenant_id, scope, paused_by_type, paused_by, reason)
       VALUES ($1::uuid, $2::uuid, 'ALL', 'TENANT', $3::uuid, 'Holiday pause')`,
      [tenantSwitchId, ws.tenantId, ws.owner.userId],
    )
    await postForm(ws.owner, {
      action: 'create_interaction',
      platform: 'FACEBOOK',
      interactionKind: 'COMMENT',
      senderDisplayName: 'Paused By Tenant KillSwitch',
      bodyText: 'What are your office hours this week?',
    })
    await sql('UPDATE automation_switch SET resumed_at = now(), resumed_by = $2::uuid WHERE id = $1::uuid', [tenantSwitchId, ws.owner.userId])

    // 6. H6 Platform automation kill-switch (platform_automation_switch resumed_at IS NULL) -> holds FAQ match as DRAFTED!
    const platformSwitchId = randomUUID()
    await sql(
      `INSERT INTO platform_automation_switch (id, scope_type, scope_key, reason)
       VALUES ($1::uuid, 'FEATURE', 'social.reply_comment', 'Platform social maintenance')`,
      [platformSwitchId],
    )
    await postForm(ws.owner, {
      action: 'create_interaction',
      platform: 'FACEBOOK',
      interactionKind: 'COMMENT',
      senderDisplayName: 'Paused By Platform KillSwitch',
      bodyText: 'What are your business hours tomorrow?',
    })
    await sql('UPDATE platform_automation_switch SET resumed_at = now() WHERE id = $1::uuid', [platformSwitchId])

    // 7. LINKEDIN & TIKTOK DIRECT_MESSAGE matching FAQ rule -> held as DRAFTED due to platform DM policy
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

    // 8. FACEBOOK / INSTAGRAM / X DIRECT_MESSAGE within 24h window -> APPROVED & auto_replied = true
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

    // 9. FACEBOOK DIRECT_MESSAGE outside 24h window (30h > 24h) -> held as DRAFTED
    await postForm(ws.owner, {
      action: 'create_interaction',
      platform: 'FACEBOOK',
      interactionKind: 'DIRECT_MESSAGE',
      senderDisplayName: 'Expired 30h DM FACEBOOK',
      dmWindowHours: '30',
      bodyText: 'Which port is your loading port?',
    })

    // 10. Complex RFQ message -> held as DRAFTED
    await postForm(ws.owner, {
      action: 'create_interaction',
      platform: 'FACEBOOK',
      interactionKind: 'COMMENT',
      senderDisplayName: 'Complex Custom RFQ Buyer',
      bodyText: 'Which port is your loading port? Also send formal quotation and unit price for 5,000 custom OEM luminaires.',
    })

    const snap = await (await getInbox(ws.owner, 'view=ACTIVE')).json()
    const byName = (name: string) => snap.items.find((i: { senderDisplayName: string }) => i.senderDisplayName === name)

    expect(byName('Public Comment FAQ Buyer')).toMatchObject({
      status: 'APPROVED',
      autoReplied: true,
      aiReplyDraft: faqTemplate,
    })

    expect(byName('Paused By Tenant KillSwitch')).toMatchObject({
      status: 'DRAFTED',
      autoReplied: false,
      aiReplyDraft: faqTemplate,
    })
    expect(byName('Paused By Tenant KillSwitch').dmPolicyNote).toContain('Automation paused via kill-switch')

    expect(byName('Paused By Platform KillSwitch')).toMatchObject({
      status: 'DRAFTED',
      autoReplied: false,
      aiReplyDraft: faqTemplate,
    })
    expect(byName('Paused By Platform KillSwitch').dmPolicyNote).toContain('Automation paused via kill-switch')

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

    const htmlZh = await renderPage(ws.owner, {}, 'zh-CN')
    expect(htmlZh).toContain('常设授权')
    expect(htmlZh).toContain('value="update_autoreply_grant"')
    expect(htmlZh).not.toContain('—')
    expect(htmlZh).not.toContain('待接入')
  })
})
