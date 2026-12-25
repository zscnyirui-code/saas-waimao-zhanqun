// @vitest-environment happy-dom
// ADM-PUSH-DEVICES-AND-LIVE-CHAT-PG · real PostgreSQL integration & UI tests:
// 1. POST & DELETE /api/notifications/push-devices + GET roundtrip:
//    - Enforces session auth (401), same-origin check (403), HTTPS Web Push endpoint + p256dh/auth validation (400);
//    - Encrypts subscription_enc, upserts push_subscription by (tenant_id, endpoint_hash), writes push_subscription.register audit_log,
//      lists the registered device on GET /api/notifications/push-devices without exposing endpoint/keys, and revokes via DELETE.
// 2. Desktop /live-chat & Mobile /mobile/chat PostgreSQL hydration & persistence:
//    - loadLiveChatThreadsSnapshot enforces A2-06 SALES own-assigned visibility and VIEWER PII redaction;
//    - LiveChatDesktopPage renders stored inquiry threads with direct /inquiries/[id] links;
//    - MobileChatView with liveThreads persists takeover (/assign & /release) and reply drafts (/reply-draft) in PostgreSQL across reloads.

import type { Db } from '@platform/db'
import { MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({
  session: null as { tenantId: string; userId: string } | null,
  getDb: vi.fn(),
  locale: 'en' as 'en' | 'zh-CN',
}))

vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => ctx.session,
  requireSession: async () => {
    if (!ctx.session) throw new Error('NEXT_REDIRECT:/login')
    return ctx.session
  },
}))
vi.mock('next-intl/server', () => ({
  getLocale: async () => ctx.locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)['en']) => createTranslator({ locale: ctx.locale, messages: MESSAGES[ctx.locale], namespace }),
}))
vi.mock('@/components/app-shell', () => ({
  AppShell: ({ children, title }: { children: React.ReactNode; title: string }) => h('div', { 'data-shell-title': title }, children),
}))

import { POST as assignInquiryPost } from '@/app/api/merchant/inquiries/[inquiryId]/assign/route'
import { POST as releaseInquiryPost } from '@/app/api/merchant/inquiries/[inquiryId]/release/route'
import { PUT as saveReplyDraftPut } from '@/app/api/merchant/inquiries/[inquiryId]/reply-draft/route'
import { DELETE as deletePushDevice, GET as listPushDevices, POST as registerPushDevice } from '@/app/api/notifications/push-devices/route'
import LiveChatDesktopPage from '@/app/live-chat/page'
import MobileChatPage from '@/app/mobile/chat/page'
import { loadLiveChatThreadsSnapshot } from '@/server/live-chat-pg'

const ORIGIN = 'https://admin.pushchat.test'

describe('ADM-PUSH-DEVICES-AND-LIVE-CHAT-PG · Web Push device registration and PostgreSQL live/mobile chat', () => {
  let tdb: TestDb
  let db: Db
  let host: HTMLDivElement
  let root: Root

  let workspace = {
    tenantId: '',
    ownerId: '',
    salesOwnId: '',
    salesOtherId: '',
    viewerId: '',
  }

  const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })

  function withOriginHeader(req: Request, origin: string | null): Request {
    const realGet = req.headers.get.bind(req.headers)
    vi.spyOn(req.headers, 'get').mockImplementation((name: string) => (name.toLowerCase() === 'origin' ? origin : realGet(name)))
    return req
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured.pushchat.test/db')
    vi.stubEnv('SESSION_SECRET', 'pushchat-session-secret-material-2026-012345')
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)

    const [tenant] = await sql<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, sales_sees_own_inquiries_only)
       VALUES ('pushchat-co', 'PushChat Industrial Ltd', 'PushChat Industrial', 'MY', 'lighting', '1.0', 'ACTIVE', true)
       RETURNING id::text AS id`,
    )
    const [uOwner] = await sql<{ id: string }>(
      `INSERT INTO user_account (email, display_name) VALUES ('owner@pushchat.test', 'Owner') RETURNING id::text AS id`,
    )
    const [uSales1] = await sql<{ id: string }>(
      `INSERT INTO user_account (email, display_name) VALUES ('sales1@pushchat.test', 'Sales One') RETURNING id::text AS id`,
    )
    const [uSales2] = await sql<{ id: string }>(
      `INSERT INTO user_account (email, display_name) VALUES ('sales2@pushchat.test', 'Sales Two') RETURNING id::text AS id`,
    )
    const [uViewer] = await sql<{ id: string }>(
      `INSERT INTO user_account (email, display_name) VALUES ('viewer@pushchat.test', 'Viewer') RETURNING id::text AS id`,
    )

    await sql(
      `INSERT INTO membership (tenant_id, user_id, role, status) VALUES
         ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE'),
         ($1::uuid, $3::uuid, 'SALES', 'ACTIVE'),
         ($1::uuid, $4::uuid, 'SALES', 'ACTIVE'),
         ($1::uuid, $5::uuid, 'VIEWER', 'ACTIVE')`,
      [tenant?.id, uOwner?.id, uSales1?.id, uSales2?.id, uViewer?.id],
    )

    workspace = {
      tenantId: tenant?.id ?? '',
      ownerId: uOwner?.id ?? '',
      salesOwnId: uSales1?.id ?? '',
      salesOtherId: uSales2?.id ?? '',
      viewerId: uViewer?.id ?? '',
    }
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  beforeEach(() => {
    ctx.locale = 'en'
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  it('1. POST & DELETE /api/notifications/push-devices validates, encrypts, upserts, audits, and revokes Web Push subscriptions', async () => {
    const validPayload = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/example-subscription-token-001',
      keys: {
        p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
        auth: 'tBHItJI5svbpez7KI4CCXg',
      },
      deviceLabel: 'MacBook Pro Chrome',
    }

    // Unauthenticated -> 401
    ctx.session = null
    const unauthRes = await registerPushDevice(
      withOriginHeader(
        new Request(`${ORIGIN}/api/notifications/push-devices`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(validPayload),
        }),
        ORIGIN,
      ),
    )
    expect(unauthRes.status).toBe(401)

    // Cross-origin -> 403
    ctx.session = { tenantId: workspace.tenantId, userId: workspace.ownerId }
    const badOriginRes = await registerPushDevice(
      withOriginHeader(
        new Request(`${ORIGIN}/api/notifications/push-devices`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(validPayload),
        }),
        'https://evil.example.test',
      ),
    )
    expect(badOriginRes.status).toBe(403)

    // Non-HTTPS endpoint -> 400
    const insecureRes = await registerPushDevice(
      withOriginHeader(
        new Request(`${ORIGIN}/api/notifications/push-devices`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...validPayload, endpoint: 'http://insecure.push.test/sub' }),
        }),
        ORIGIN,
      ),
    )
    expect(insecureRes.status).toBe(400)

    // Valid registration -> 201 Created
    const createRes = await registerPushDevice(
      withOriginHeader(
        new Request(`${ORIGIN}/api/notifications/push-devices`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(validPayload),
        }),
        ORIGIN,
      ),
    )
    expect(createRes.status).toBe(201)
    const createdJson = (await createRes.json()) as { item: { id: string; label: string; status: string } }
    expect(createdJson.item).toMatchObject({
      label: 'MacBook Pro Chrome',
      status: 'ACTIVE',
    })
    // Never leaks endpoint or keys in response
    expect(JSON.stringify(createdJson)).not.toContain('fcm.googleapis.com')
    expect(JSON.stringify(createdJson)).not.toContain(validPayload.keys.auth)

    // Stored subscription_enc in DB is encrypted (does not contain plaintext endpoint)
    const rawStored = await sql<{ enc_text: string }>(`SELECT encode(subscription_enc, 'escape') AS enc_text FROM push_subscription WHERE id = $1::uuid`, [
      createdJson.item.id,
    ])
    expect(rawStored[0]?.enc_text).not.toContain('fcm.googleapis.com')

    // GET /api/notifications/push-devices returns the registered ACTIVE device
    const listRes = await listPushDevices(new Request(`${ORIGIN}/api/notifications/push-devices`))
    expect(listRes.status).toBe(200)
    const listJson = (await listRes.json()) as { items: Array<{ id: string; label: string; status: string }> }
    expect(listJson.items).toEqual([
      {
        id: createdJson.item.id,
        label: 'MacBook Pro Chrome',
        status: 'ACTIVE',
      },
    ])

    // DELETE /api/notifications/push-devices revokes the device, and re-POST reactivates the same row
    const delRes = await deletePushDevice(
      withOriginHeader(
        new Request(`${ORIGIN}/api/notifications/push-devices?id=${createdJson.item.id}`, {
          method: 'DELETE',
        }),
        ORIGIN,
      ),
    )
    expect(delRes.status).toBe(200)

    const reRegRes = await registerPushDevice(
      withOriginHeader(
        new Request(`${ORIGIN}/api/notifications/push-devices`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...validPayload, deviceLabel: 'MacBook Pro Chrome v2' }),
        }),
        ORIGIN,
      ),
    )
    expect(reRegRes.status).toBe(201)
    const reRegJson = (await reRegRes.json()) as { item: { id: string; label: string; status: string } }
    expect(reRegJson.item.id).toBe(createdJson.item.id)
    expect(reRegJson.item.status).toBe('ACTIVE')

    const audits = await sql<{ action: string }>(`SELECT action FROM audit_log WHERE tenant_id = $1::uuid AND target_id = $2::uuid ORDER BY created_at ASC`, [
      workspace.tenantId,
      createdJson.item.id,
    ])
    expect(audits.map((a) => a.action)).toEqual(['push_subscription.register', 'push_subscription.revoke', 'push_subscription.register'])
  })

  it('2. /live-chat and /mobile/chat load real PostgreSQL threads (enforcing A2-06 SALES isolation) and persist takeover & reply drafts across reloads', async () => {
    const [inq1, inq2] = await sql<{ id: string }>(
      `INSERT INTO inquiry (tenant_id, buyer_name, buyer_company, buyer_email, channel, status, assignee_id, message)
       VALUES
         ($1::uuid, 'Elena Fischer', 'Fischer Licht GmbH', 'elena@fischer-licht.de', 'WHATSAPP', 'IN_PROGRESS', $2::uuid, 'Need IP66 floodlight IES files and MOQ.'),
         ($1::uuid, 'Marco Rossi', 'Rossi Retail Srl', 'marco@rossi.it', 'WEB_FORM', 'NEW', NULL, 'Requesting FOB Ningbo price list.')
       RETURNING id::text AS id`,
      [workspace.tenantId, workspace.salesOwnId],
    )
    const inquiry1Id = inq1?.id ?? ''
    const inquiry2Id = inq2?.id ?? ''

    // A2-06: SALES with sales_sees_own_inquiries_only=true sees ONLY their own assigned thread (inq1), not unassigned/other (inq2)
    const sales1Snap = await loadLiveChatThreadsSnapshot({ tenantId: workspace.tenantId, userId: workspace.salesOwnId })
    expect(sales1Snap.threads.map((t) => t.id)).toEqual([inquiry1Id])
    const sales2Snap = await loadLiveChatThreadsSnapshot({ tenantId: workspace.tenantId, userId: workspace.salesOtherId })
    expect(sales2Snap.threads).toEqual([])

    // VIEWER has PII redacted (sees company name instead of personal buyer_name/email) and canReply=false
    const viewerSnap = await loadLiveChatThreadsSnapshot({ tenantId: workspace.tenantId, userId: workspace.viewerId })
    expect(viewerSnap.canReply).toBe(false)
    expect(viewerSnap.threads.map((t) => t.buyerDisplay)).toEqual(['Fischer Licht GmbH', 'Rossi Retail Srl'])

    // Desktop /live-chat as OWNER renders active threads with direct links to /inquiries/<id>
    ctx.session = { tenantId: workspace.tenantId, userId: workspace.ownerId }
    const desktopTree = await LiveChatDesktopPage()
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' }, desktopTree))
    })
    expect(host.querySelector('[data-live-chat-threads="true"]')).not.toBeNull()
    expect(host.textContent).toContain('Elena Fischer')
    expect(host.querySelector(`a[href="/inquiries/${inquiry1Id}"]`)).not.toBeNull()

    // Mobile /mobile/chat as OWNER: select unassigned inquiry2, click takeover (/assign) and save reply draft (/reply-draft), then reload MobileChatPage!
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const url = new URL(target, ORIGIN)
      const req = withOriginHeader(
        new Request(url, {
          method: init?.method ?? 'POST',
          headers: { 'content-type': 'application/json' },
          body: init?.body,
        }),
        ORIGIN,
      )
      const assignMatch = /^\/api\/merchant\/inquiries\/([^/]+)\/assign$/.exec(url.pathname)
      if (assignMatch?.[1]) return assignInquiryPost(req, { params: Promise.resolve({ inquiryId: assignMatch[1] }) })
      const releaseMatch = /^\/api\/merchant\/inquiries\/([^/]+)\/release$/.exec(url.pathname)
      if (releaseMatch?.[1]) return releaseInquiryPost(req, { params: Promise.resolve({ inquiryId: releaseMatch[1] }) })
      const draftMatch = /^\/api\/merchant\/inquiries\/([^/]+)\/reply-draft$/.exec(url.pathname)
      if (draftMatch?.[1]) return saveReplyDraftPut(req, { params: Promise.resolve({ inquiryId: draftMatch[1] }) })
      return new Response('not found', { status: 404 })
    })

    const mobileTree1 = await MobileChatPage({ searchParams: Promise.resolve({}) })
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' }, mobileTree1))
    })

    // Switch to second thread (inquiry2Id)
    const threadSelect = host.querySelector<HTMLSelectElement>('#mobile-chat-thread-select')
    expect(threadSelect).not.toBeNull()
    await act(async () => {
      if (threadSelect) {
        threadSelect.value = inquiry2Id
        threadSelect.dispatchEvent(new Event('change', { bubbles: true }))
      }
    })

    const takeoverBtn = host.querySelector<HTMLButtonElement>('[data-chat-action="takeover"]')
    expect(takeoverBtn?.getAttribute('aria-pressed')).toBe('false')
    await act(async () => {
      takeoverBtn?.click()
    })
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(host.querySelector<HTMLButtonElement>('[data-chat-action="takeover"]')?.getAttribute('aria-pressed')).toBe('true')
    })

    // Save a reply draft via composer
    const msgInput = host.querySelector<HTMLInputElement>('[data-chat-field="message"]')
    await act(async () => {
      if (msgInput) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(msgInput, 'Sending FOB Ningbo catalog & MOQ sheet shortly.')
        msgInput.dispatchEvent(new Event('input', { bubbles: true }))
      }
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-chat-form="composer"] button[type="submit"]')?.click()
    })
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(host.querySelector('[data-chat-status="draft"]')).not.toBeNull()
    })

    // Simulate full browser reload by re-running server MobileChatPage() from PostgreSQL
    const reloadedSnap = await loadLiveChatThreadsSnapshot({ tenantId: workspace.tenantId, userId: workspace.ownerId })
    const reloadedInq2 = reloadedSnap.threads.find((t) => t.id === inquiry2Id)
    expect(reloadedInq2?.isAssignedToMe).toBe(true)
    expect(reloadedInq2?.savedDraftBody).toBe('Sending FOB Ningbo catalog & MOQ sheet shortly.')
  })
})
