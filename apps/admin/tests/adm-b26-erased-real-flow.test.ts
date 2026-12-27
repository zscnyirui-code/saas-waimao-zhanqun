// Third walk, through the routes: an erased buyer's inquiry takes no reply, and an infected file says why.
// Real migrations; the virus scanner and the session are stubs.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ getDb: vi.fn(), session: null as null | { tenantId: string; userId: string } }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session, requireSession: async () => browser.session }))
vi.mock('@/components/app-shell', () => ({ AppShell: (props: unknown) => props }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('@platform/adapters/clamav-scan', () => ({ inspectForViruses: async () => ({ status: 'infected' }) }))

import { AppError } from '@platform/core'
import { GET as download } from '@/app/api/merchant/inquiries/[inquiryId]/attachments/[attachmentId]/route'
import { PUT as saveDraft } from '@/app/api/merchant/inquiries/[inquiryId]/reply-draft/route'
import { POST as send } from '@/app/api/merchant/inquiries/[inquiryId]/reply-send/route'
import InquiryStudioPage from '@/app/inquiries/studio/page'
import { mapRouteError } from '@/server/api-http'
import { listMerchantInboxInquiries, readMerchantInquiryDetail } from '@/server/merchant-inquiries-workbench'
import { readQuoteFromInquiryHref } from '@/server/quote-from-inquiry'

const uid = (n: number) => `b2630000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT, OWNER, ERASED_ID, MANUAL_ID, FILE_ID, WEB_ID] = [uid(1), uid(2), uid(3), uid(4), uid(5), uid(6)]
const url = (path: string) => `https://admin.test/api/merchant/inquiries/${path}`
const mutate = (path: string, method: string, body: object) =>
  new Request(url(path), { method, headers: { origin: 'https://admin.test', 'content-type': 'application/json' }, body: JSON.stringify(body) })
const at = (inquiryId: string, attachmentId = '') => ({ params: Promise.resolve({ inquiryId, attachmentId }) })

describe('erased buyers and refused files', () => {
  let tdb: TestDb
  const rows = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    browser.session = { tenantId: TENANT, userId: OWNER }
    await rows(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'erase-a', 'A', '甲', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT],
    )
    await rows(`INSERT INTO user_account (id, email, display_name, preferred_locale) VALUES ($1, 'o@erase.test', 'O', 'en')`, [OWNER])
    await rows(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [TENANT, OWNER])
    for (const [id, name, email, message] of [
      [ERASED_ID, 'Ana', 'ana@buyer.test', 'Price please'],
      [MANUAL_ID, 'Bo', null, 'Called us'],
      [WEB_ID, 'Cy', 'cy@buyer.test', '[erased]'],
    ]) {
      await rows(
        `INSERT INTO inquiry (id, tenant_id, channel, idempotency_key, buyer_name, buyer_email, buyer_phone, message)
         VALUES ($1, $2, 'MANUAL', 'b26-erased-' || $6, $3, $4, '+6012345678', $5)`,
        [id, TENANT, name, email, message, String(id).slice(-12)],
      )
    }
    // what eraseBuyer (apps/ops dsar-buyer-data.ts) leaves on an inquiry it has to keep
    await rows(
      `UPDATE inquiry SET buyer_name = NULL, buyer_email = NULL, buyer_phone = NULL, buyer_company = NULL, message = '[erased]', subject = NULL
        WHERE id = $1`,
      [ERASED_ID],
    )
    await rows(
      `INSERT INTO inquiry_attachment (id, tenant_id, inquiry_id, file_name, mime_type, size_bytes, sha256, storage_key)
       VALUES ($1, $2, $3, 'a.pdf', 'application/pdf', 3, repeat('a', 64), 'b26/a.pdf')`,
      [FILE_ID, TENANT, MANUAL_ID],
    )
    await rows(`INSERT INTO inquiry_attachment_file (tenant_id, attachment_id, content) VALUES ($1, $2, '\\x616263')`, [TENANT, FILE_ID])
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('the download route says the file failed the virus check', async () => {
    const res = await download(new Request(url(`${MANUAL_ID}/attachments/${FILE_ID}`)), at(MANUAL_ID, FILE_ID))
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ code: 'forbidden', error: 'forbidden', reason: 'infected' })
  })

  it('no other error detail reaches the client', async () => {
    for (const details of [{ reason: 'relation "secret" does not exist' }, { table: 'inquiry' }]) {
      const res = mapRouteError(new AppError('forbidden', 'internal', details))
      expect(await res.json()).toEqual({ code: 'forbidden', error: 'forbidden' })
    }
  })

  it('saving and sending refuse an erased buyer by name and store no draft', async () => {
    const saved = await saveDraft(mutate(`${ERASED_ID}/reply-draft`, 'PUT', { language: 'en', subject: 'Re', body: 'Hi', pendingFields: [] }), at(ERASED_ID))
    expect(await saved.json()).toMatchObject({ reason: 'buyer_erased' })
    expect(saved.ok).toBe(false)
    const sent = await send(mutate(`${ERASED_ID}/reply-send`, 'POST', { draftId: uid(99), idempotencyKey: 'erased-send-000000001' }), at(ERASED_ID))
    expect(await sent.json()).toMatchObject({ reason: 'buyer_erased' })
    expect(await rows('SELECT id FROM reply_draft WHERE inquiry_id = $1', [ERASED_ID])).toEqual([])
  })

  it('the studio page marks only the erased inquiry', async () => {
    const find = (node: unknown): { id: string; buyerErased?: boolean }[] | undefined => {
      if (Array.isArray(node)) return node.map(find).find(Boolean)
      const props = (node as { props?: Record<string, unknown> } | null)?.props ?? (node as Record<string, unknown> | null)
      if (!props || typeof props !== 'object') return
      const snapshot = props.initialSnapshot as { inquiries: { id: string; buyerErased?: boolean }[] } | undefined
      return snapshot?.inquiries ?? find(props.children)
    }
    const inquiries = find(await InquiryStudioPage()) ?? []
    expect(inquiries.filter((inquiry) => inquiry.buyerErased).map((inquiry) => inquiry.id)).toEqual([ERASED_ID])
  })

  it('offers no quote for an erased buyer', async () => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    expect(await readQuoteFromInquiryHref(db, browser.session as never, ERASED_ID)).toBeNull()
    expect(await readQuoteFromInquiryHref(db, browser.session as never, MANUAL_ID)).toContain('/quotes?')
  })

  it('list and detail mark only the erased inquiry', async () => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    const session = browser.session as never
    const list = await listMerchantInboxInquiries(db, session)
    expect(list.items.filter((item) => item.buyerErased).map((item) => item.id)).toEqual([ERASED_ID])
    expect((await readMerchantInquiryDetail(db, session, ERASED_ID)).inquiry.buyerErased).toBe(true)
    expect((await readMerchantInquiryDetail(db, session, MANUAL_ID)).inquiry.buyerErased).toBeUndefined()
  })
})
