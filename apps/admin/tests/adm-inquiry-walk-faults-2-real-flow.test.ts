// Second browser walk: a retry after a reload, the replied state read from stored rows, and no second delivery of a mail the
// provider may already hold. Real handlers, migrations and `admin` database entry; only the mail provider is stubbed.
import { createElement as h, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }))

import { PUT } from '@/app/api/merchant/inquiries/[inquiryId]/reply-draft/route'
import { POST as SEND } from '@/app/api/merchant/inquiries/[inquiryId]/reply-send/route'
import InquiryStudioPage from '@/app/inquiries/studio/page'

const ORIGIN = 'https://admin.neutral-host.test'
const tenant = '44000000-0000-4000-8000-000000000001'
const owner = '44000000-0000-4000-8000-000000000011'
const keys: string[] = []
let drop = false

const request = (method: string, body: unknown) =>
  new Request(`${ORIGIN}/api/x`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })

describe('inquiry walk faults, second walk', () => {
  let tdb: TestDb
  const sql = <T>(text: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text)).rows
    })
  const inquiry = async (subject: string | null = null) =>
    (
      await sql<{ id: string }>(`INSERT INTO inquiry (tenant_id, channel, buyer_email, message, subject)
        VALUES ('${tenant}', 'MANUAL', 'buyer@x.example', 'hi', ${subject ? `'${subject}'` : 'NULL'}) RETURNING id`)
    )[0]?.id as string
  const params = (inquiryId: string) => ({ params: Promise.resolve({ inquiryId }) })
  const save = async (inquiryId: string, body: string) =>
    (await (await PUT(request('PUT', { language: 'en', subject: 'Re: pumps', body, pendingFields: [] }), params(inquiryId))).json()).draft.id as string
  const send = async (inquiryId: string, draftId: string, key: string) =>
    (await SEND(request('POST', { draftId, idempotencyKey: key }), params(inquiryId))).json()
  const studio = async () => renderToStaticMarkup(h('div', null, (await InquiryStudioPage()) as ReactNode))

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    vi.stubEnv('RESEND_FROM_EMAIL', 'inquiries@mail.platform.example')
    vi.stubGlobal('fetch', async (_url: string, init: { headers: Record<string, string> }) => {
      keys.push(init.headers['Idempotency-Key'] ?? '')
      if (drop) throw new Error('socket hang up')
      return Response.json({ id: `msg_${keys.length}` })
    })
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    ctx.session = { tenantId: tenant, userId: owner }
    await tdb.execWithNotices(`BEGIN; SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, status) VALUES ('${tenant}', 'walk2', 'A', 'Acme', 'CN', 'ONBOARDING');
      INSERT INTO user_account (id, email, display_name) VALUES ('${owner}', 'o@a.example', 'O');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${tenant}', '${owner}', 'OWNER', 'ACTIVE');
      COMMIT`)
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb.close()
  })

  it('a draft left over from before an accepted reply does not put the inquiry back to "Needs Approval"', async () => {
    const id = await inquiry('LED floodlights for a warehouse')
    const sent = await save(id, 'the accepted answer')
    await send(id, sent, 'walk2-accepted-reply-01')
    await sql(`INSERT INTO reply_draft (tenant_id, inquiry_id, author_type, language, subject, body, created_by, updated_at, created_at)
      VALUES ('${tenant}', '${id}', 'USER', 'en', 'Re', 'left over', '${owner}', now() - interval '1 hour', now() - interval '1 hour')`)
    const html = await studio()
    expect(html).toContain('data-inq-state="sent_receipt"')
    expect(html).not.toContain('data-inq-state="needs_approval"')
  })

  it('the same text sent again after a lost answer keeps the provider key, so it is not delivered twice', async () => {
    const id = await inquiry()
    drop = true
    const first = await send(id, await save(id, 'same words'), 'walk2-lost-answer-0001')
    expect(first.outboundMessage.status).toBe('FAILED')
    drop = false
    const again = await send(id, await save(id, 'same words'), 'walk2-lost-answer-0002')
    expect(again.outboundMessage.status).toBe('SENT')
    expect(keys.at(-1)).toBe(keys.at(-2))
    // a later reply with the same words is a new mail
    await send(id, await save(id, 'same words'), 'walk2-lost-answer-0003')
    expect(keys.at(-1)).not.toBe(keys.at(-2))
  })
})
