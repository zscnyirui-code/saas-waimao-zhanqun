// Faults found in a browser walk: who may read the reply studio, when a reply counts as sent, the daily limit's own words,
// and what the studio says after a reload. Real handlers, migrations and `admin` database entry; only the mail provider is stubbed.
import { createElement as h, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn(), locale: 'en' }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('next-intl/server', () => ({ getLocale: async () => ctx.locale }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }))

import { POST as RESEND } from '@/app/api/merchant/inquiries/[inquiryId]/deliveries/[deliveryId]/resend/route'
import { PUT } from '@/app/api/merchant/inquiries/[inquiryId]/reply-draft/route'
import { POST as SEND } from '@/app/api/merchant/inquiries/[inquiryId]/reply-send/route'
import InquiryStudioPage from '@/app/inquiries/studio/page'
import { refusedSendText } from '@/lib/refused-send-text'
import { memberMay } from '@/server/member-may'
import { listMerchantInboxInquiries } from '@/server/merchant-inquiries-workbench'

const ORIGIN = 'https://admin.neutral-host.test'
const id = (n: number) => `43000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenant: id(1), owner: id(11), editor: id(12), sales: id(13), viewer: id(14), finance: id(15) }
const B = { tenant: id(2), owner: id(21) }
let providerStatus = 200
let messages = 0

const request = (method: string, body: unknown) =>
  new Request(`${ORIGIN}/api/x`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })

describe('inquiry walk faults', () => {
  let tdb: TestDb
  const sql = <T>(text: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text)).rows
    })
  const as = (userId: string, tenantId = A.tenant) => {
    ctx.session = { tenantId, userId }
  }
  const inquiry = async (tenant: string, email: string, message: string, assignee: string | null = null) =>
    (
      await sql<{ id: string }>(`INSERT INTO inquiry (tenant_id, channel, buyer_email, message, assignee_id)
        VALUES ('${tenant}', 'MANUAL', '${email}', '${message}', ${assignee ? `'${assignee}'` : 'NULL'}) RETURNING id`)
    )[0]?.id as string
  const state = async (inquiryId: string) =>
    (await sql<{ status: string; replied: boolean }>(`SELECT status, first_replied_at IS NOT NULL AS replied FROM inquiry WHERE id = '${inquiryId}'`))[0]
  const send = async (inquiryId: string, key: string) => {
    const params = { params: Promise.resolve({ inquiryId }) }
    const saved = await (await PUT(request('PUT', { language: 'en', subject: 'Re: pumps', body: `reply ${key}`, pendingFields: [] }), params)).json()
    const res = await SEND(request('POST', { draftId: saved.draft.id, idempotencyKey: key }), params)
    return { status: res.status, body: await res.json() }
  }
  const studio = async () => renderToStaticMarkup(h('div', null, (await InquiryStudioPage()) as ReactNode))

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('RESEND_API_KEY', '')
    vi.stubEnv('RESEND_FROM_EMAIL', 'inquiries@mail.platform.example')
    vi.stubGlobal('fetch', async () => {
      messages += 1
      return providerStatus === 200 ? Response.json({ id: `msg_${messages}` }) : Response.json({ message: 'bad domain' }, { status: providerStatus })
    })
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    const members = Object.entries(A).filter(([role]) => role !== 'tenant')
    await tdb.execWithNotices(`BEGIN; SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, status, sales_sees_own_inquiries_only) VALUES
        ('${A.tenant}', 'walk-a', 'A', 'Acme', 'CN', 'ONBOARDING', true), ('${B.tenant}', 'walk-b', 'B', 'Bee', 'CN', 'ONBOARDING', false);
      INSERT INTO user_account (id, email, display_name) VALUES ${[...members.map(([, u]) => u), B.owner].map((u) => `('${u}', 'u${u.slice(-2)}@a.example', 'U')`).join(',')};
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ${members.map(([role, u]) => `('${A.tenant}', '${u}', '${role.toUpperCase()}', 'ACTIVE')`).join(',')}, ('${B.tenant}', '${B.owner}', 'OWNER', 'ACTIVE');
      COMMIT`)
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb.close()
  })

  it('the reply studio shows nothing to a role without inquiry.view, and a limited sales member only their own', async () => {
    await inquiry(A.tenant, 'secret-buyer@x.example', 'secret message alpha')
    await inquiry(A.tenant, 'own-buyer@x.example', 'own message beta', A.sales)
    await inquiry(B.tenant, 'other-buyer@y.example', 'other tenant gamma')

    // every role the API refuses gets the no-permission state and no inquiry data
    for (const user of [A.editor, A.finance, A.viewer]) {
      as(user)
      const allowed = await memberMay(ctx.session as never, 'inquiry.view', 'read')
      if (user === A.editor) expect(allowed).toBe(false)
      const html = await studio()
      expect(html.includes('data-role-gate="inquiries"')).toBe(!allowed)
      if (!allowed) expect(html).not.toMatch(/secret|own message|buyer@/)
    }
    as(A.sales)
    const mine = await studio()
    expect(mine).toContain('own message beta')
    expect(mine).not.toContain('secret')
    as(A.owner)
    const all = await studio()
    expect(all).toContain('secret message alpha')
    expect(all).not.toContain('other tenant gamma')
  })

  it('shows the reference the buyer was given in the studio and finds it in the inbox, for its own seller only', async () => {
    await tdb.execWithNotices(`BEGIN; SET LOCAL ROLE app_platform;
      INSERT INTO inquiry (tenant_id, channel, buyer_name, buyer_email, message, idempotency_key)
      VALUES ('${A.tenant}', 'WEB_FORM', 'Ref Buyer', 'ref-buyer@x.example', 'which number is mine', 'walk-reference-0001'); COMMIT`)
    as(A.owner)
    const db = (await ctx.getDb()) as Parameters<typeof listMerchantInboxInquiries>[0]
    const item = (await listMerchantInboxInquiries(db, ctx.session as never)).items.find((i) => i.buyerName === 'Ref Buyer')
    const reference = item?.reference ?? ''
    expect(reference).toMatch(/^INQ-[0-9A-F]{16}$/)
    expect((await listMerchantInboxInquiries(db, ctx.session as never, reference)).items.map((i) => i.id)).toEqual([item?.id])
    expect(await studio()).toContain(reference)
    as(B.owner, B.tenant)
    expect((await listMerchantInboxInquiries(db, ctx.session as never, reference)).items).toEqual([])
    expect(await studio()).not.toContain(reference)
  })

  it('only a mail the provider accepted counts as answered, and a later retry then counts', async () => {
    as(A.owner)
    const noKey = await inquiry(A.tenant, 'nokey@x.example', 'hi')
    expect((await send(noKey, 'walk-reply-no-key-01')).body.outboundMessage.status).toBe('QUEUED')
    expect(await state(noKey)).toEqual({ status: 'NEW', replied: false })

    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    providerStatus = 422
    const refused = await inquiry(A.tenant, 'refused@x.example', 'hi')
    const failed = (await send(refused, 'walk-reply-refused-01')).body.outboundMessage
    expect(failed.status).toBe('FAILED')
    expect(await state(refused)).toEqual({ status: 'NEW', replied: false })

    providerStatus = 200
    const params = { params: Promise.resolve({ inquiryId: refused, deliveryId: failed.id as string }) }
    as(B.owner, B.tenant)
    expect((await RESEND(request('POST', { mode: 'original' }), params)).status).toBe(404)
    expect(await state(refused)).toEqual({ status: 'NEW', replied: false })
    as(A.owner)
    expect((await RESEND(request('POST', { mode: 'original' }), params)).status).toBe(200)
    expect(await state(refused)).toEqual({ status: 'IN_PROGRESS', replied: true })

    const sent = await inquiry(A.tenant, 'sent@x.example', 'hi')
    await send(sent, 'walk-reply-accepted-01')
    expect(await state(sent)).toEqual({ status: 'IN_PROGRESS', replied: true })

    // after a reload the studio says it went out, not that it waits for a mail channel
    expect(await studio()).toContain('data-receipt-transport="live_sent"')
  })

  it('the daily limit has its own reason, not the one of a bounce or spam pause', async () => {
    as(A.owner)
    await sql(`INSERT INTO inquiry_setting (tenant_id, daily_send_limit) VALUES ('${A.tenant}', 1)`)
    const over = await inquiry(A.tenant, 'over@x.example', 'hi')
    const refused = await send(over, 'walk-reply-over-limit-1')
    expect(refused).toMatchObject({ status: 409, body: { reason: 'daily_limit' } })
    for (const [locale, words] of [
      ['en', 'daily limit'],
      ['zh-CN', '上限'],
    ] as const) {
      const text = await refusedSendText(Response.json(refused.body), locale)
      expect(text).toContain(words)
      expect(text).not.toMatch(/bounce|spam|退信|投诉/)
    }
    expect(await state(over)).toEqual({ status: 'NEW', replied: false })
    // the other workspace keeps sending
    as(B.owner, B.tenant)
    const other = await inquiry(B.tenant, 'b@y.example', 'hi')
    expect((await send(other, 'walk-reply-other-tenant')).status).toBe(200)
  })
})
