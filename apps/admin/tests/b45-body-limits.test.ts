// A route takes what its screen or its own rules promise: just below the limit goes through, just above says it is too large.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as unknown, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { POST as fonts } from '@/app/api/company/brand/fonts/route'
import { PUT as saveReply } from '@/app/api/merchant/inquiries/[inquiryId]/reply-draft/route'
import { PATCH as patchInquiry } from '@/app/api/merchant/inquiries/[inquiryId]/route'
import { PATCH as patchQuote } from '@/app/api/merchant/quotes/[quoteId]/route'
import { POST as createQuote } from '@/app/api/merchant/quotes/route'
import { POST as createTicket } from '@/app/api/support/tickets/route'

const ORIGIN = 'https://admin.neutral-host.test'
const id = (n: number) => `b4500000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT, OWNER, ELSEWHERE] = [id(701), id(702), id(703)]
const MB5 = 5 * 1024 * 1024

let tdb: TestDb
let root = ''
const platform = (sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query(sql, params)).rows
  })
const json = (url: string, method: string, body: unknown) =>
  new Request(`${ORIGIN}${url}`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
/** three bytes a character: the usual case for Chinese text */
const zh = (chars: number) => '灯'.repeat(chars)

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'body-limits-'))
  vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
  vi.stubEnv('ADMIN_PUBLIC_ORIGIN', ORIGIN)
  tdb = await createTestDb()
  ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  ctx.session = { tenantId: TENANT, userId: OWNER }
  await platform(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, 'limits', 'limits', 'limits', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [TENANT],
  )
  await platform("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'o@limits.test', 'Owner')", [OWNER])
  await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [TENANT, OWNER])
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
  rmSync(root, { recursive: true, force: true })
})

function woff2(size: number): Buffer {
  const bytes = Buffer.alloc(size)
  bytes.write('wOF2', 0, 'latin1')
  bytes.writeUInt32BE(0x00010000, 4)
  bytes.writeUInt32BE(size, 8)
  bytes.writeUInt16BE(1, 12)
  return bytes
}
const uploadFont = (size: number) =>
  fonts(
    json('/api/company/brand/fonts', 'POST', {
      action: 'upload_woff2',
      fileName: `f${size}.woff2`,
      byteLength: size,
      format: 'woff2',
      selfHostedOnly: true,
      contentBase64: woff2(size).toString('base64'),
    }),
  )

describe('.woff2 upload, "Maximum 5 MB"', () => {
  it('takes the 28 KB font of the report', async () => {
    expect((await uploadFont(28 * 1024)).status).toBe(201)
  })

  it('takes a file of exactly the limit', async () => {
    // the workspace's storage is not what is measured here
    await platform('UPDATE tenant SET storage_limit_bytes = 1073741824 WHERE id = $1', [TENANT]).catch(() => {})
    expect((await uploadFont(MB5)).status).toBe(201)
  })

  it.each([MB5 + 1, MB5 + 3 * 1024 * 1024])('says a file of %i bytes is too large, with the limit', async (size) => {
    const res = await uploadFont(size)
    expect(res.status).toBe(413)
    expect(await res.json()).toMatchObject({ reason: 'font_too_large', maxBytes: MB5 })
  })

  it('keeps the small limit for the other actions of the route', async () => {
    expect((await fonts(json('/api/company/brand/fonts', 'POST', { bannedTerms: [zh(12_000)] }))).status).toBe(413)
  })
})

describe('text routes take the length their rules allow', () => {
  const ticket = (chars: number) =>
    createTicket(json('/api/support/tickets', 'POST', { category: 'GENERAL', subject: zh(200), body: zh(chars), idempotencyKey: `k-${chars}` }))
  const at = { params: Promise.resolve({ inquiryId: ELSEWHERE }) }
  const reply = (chars: number) =>
    saveReply(
      json(`/api/merchant/inquiries/${ELSEWHERE}/reply-draft`, 'PUT', {
        language: 'zh-CN',
        subject: zh(500),
        body: zh(chars),
        translation: zh(40_000),
        translationLocale: 'en',
        pendingFields: [],
      }),
      at,
    )
  const note = (chars: number) => patchInquiry(json(`/api/merchant/inquiries/${ELSEWHERE}`, 'PATCH', { internalNote: zh(chars) }), at)
  const lines = (chars: number) => Array.from({ length: 50 }, () => ({ description: zh(chars), quantity: '1' }))
  const quote = (chars: number) => createQuote(json('/api/merchant/quotes', 'POST', { currency: 'USD', lines: lines(chars) }))
  const quoteSave = (chars: number) =>
    patchQuote(json(`/api/merchant/quotes/${ELSEWHERE}`, 'PATCH', { lines: lines(chars) }), { params: Promise.resolve({ quoteId: ELSEWHERE }) })

  it('support ticket, 8000 characters', async () => {
    expect((await ticket(8000)).status).toBe(201)
    expect((await ticket(8001)).status).toBe(400)
  })

  // the inquiry and quote ids name nothing here: what matters is that the size is not what refuses
  it.each([
    ['reply draft, 20000 characters and its translation', reply, 20_000],
    ['internal note, 20000 characters', note, 20_000],
    ['quote, 50 lines of 2000 characters', quote, 2000],
    ['quote save, 50 lines of 2000 characters', quoteSave, 2000],
  ] as const)('%s', async (_name, send, chars) => {
    expect((await send(chars)).status).not.toBe(413)
    expect((await send(chars + 1)).status).toBe(400)
  })
})
