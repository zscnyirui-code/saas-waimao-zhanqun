// D2-03: a sender blocked from the spam dialog stays blocked in that workspace only; the buyer form insert runs as app_public.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { acceptPublicInquiryInDb } from '../../../packages/db-repositories/src/public-inquiry-intake.ts'

type Session = { tenantId: string; userId: string }

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { POST as release } from '@/app/api/merchant/inquiries/[inquiryId]/release/route'
import { POST as markSpam } from '@/app/api/merchant/inquiries/[inquiryId]/spam/route'
import { POST as undoSpam } from '@/app/api/merchant/inquiries/[inquiryId]/spam/undo/route'
import { GET as listInquiries } from '@/app/api/merchant/inquiries/route'
import { normalizeSpamCandidateInquiry, type SpamCandidateInquiryInput } from '@/app/dialogs/export-spam-product/export-spam-product-model'

const ORIGIN = 'https://admin.neutral-host.test'

describe('blocking a sender', () => {
  let tdb: TestDb
  let edge: ReturnType<typeof createEntryDb>
  let a: Session
  let b: Session

  const sql = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  async function workspace(slug: string): Promise<Session> {
    const [tenant] = await sql<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'US', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
      [slug],
    )
    const [user] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`owner@${slug}.test`])
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [tenant?.id, user?.id])
    return { tenantId: tenant?.id ?? '', userId: user?.id ?? '' }
  }

  /** What the public site form does; returns the stored row. */
  async function arrives(who: Session, email: string) {
    const message = `message ${randomUUID()}`
    await acceptPublicInquiryInDb(edge, { tenantId: who.tenantId }, { idempotencyKey: randomUUID(), buyerEmail: email, message, consent: {} })
    const [row] = await sql<{ id: string; status: string }>(`SELECT id, status FROM inquiry WHERE tenant_id = $1 AND message = $2`, [who.tenantId, message])
    return row as { id: string; status: string }
  }

  async function post(who: Session, fn: typeof markSpam, inquiryId: string, body: unknown) {
    ctx.session = who
    const request = new Request(`${ORIGIN}/api/merchant/inquiries/${inquiryId}`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return (await fn(request, { params: Promise.resolve({ inquiryId }) })).status
  }
  const block = (who: Session, id: string, mode: string) => post(who, markSpam, id, { mode, reasonCode: 'PHISHING_SCAM', blockTarget: null })

  /** The row the dialog page shows after a reload. */
  async function reloaded(who: Session, id: string) {
    ctx.session = who
    const res = await listInquiries(new Request(`${ORIGIN}/api/merchant/inquiries`))
    const { items } = (await res.json()) as { items: SpamCandidateInquiryInput[] }
    const row = items.find((i) => i.id === id)
    return row && normalizeSpamCandidateInquiry(row)
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    edge = createEntryDb(tdb.appDriver, 'edge')
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    a = await workspace('block-a')
    b = await workspace('block-b')
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('puts later inquiries from a blocked address into Spam, in this workspace only', async () => {
    const first = await arrives(a, 'Bad@one.example')
    expect(await block(a, first.id, 'BLOCK_SENDER_EMAIL')).toBe(200)
    expect((await reloaded(a, first.id))?.appliedMode).toBe('BLOCK_SENDER_EMAIL')

    const again = await arrives(a, 'bad@ONE.example')
    expect(again).toMatchObject({ status: 'SPAM' })
    expect((await arrives(a, 'good@one.example')).status).toBe('NEW')
    const other = await arrives(b, 'bad@one.example')
    expect(other.status).toBe('NEW')
    expect((await reloaded(b, other.id))?.appliedMode).toBeNull()
    // another workspace cannot lift or see the block
    expect(await post(b, release, again.id, { sourceBox: 'quarantine', targetBox: 'inbox' })).toBe(404)
    expect((await arrives(a, 'bad@one.example')).status).toBe('SPAM')
  })

  it('blocks a whole domain', async () => {
    const first = await arrives(a, 'x@two.example')
    expect(await block(a, first.id, 'BLOCK_SENDER_DOMAIN')).toBe(200)
    expect((await reloaded(a, first.id))?.appliedMode).toBe('BLOCK_SENDER_DOMAIN')
    expect((await arrives(a, 'y@two.example')).status).toBe('SPAM')
    expect((await arrives(a, 'y@nottwo.example')).status).toBe('NEW')
    expect((await arrives(b, 'y@two.example')).status).toBe('NEW')
  })

  it('unblocks on undo and on releasing an inquiry from quarantine', async () => {
    const first = await arrives(a, 'u@three.example')
    expect(await block(a, first.id, 'BLOCK_SENDER_EMAIL')).toBe(200)
    expect(await post(a, undoSpam, first.id, {})).toBe(200)
    expect((await arrives(a, 'u@three.example')).status).toBe('NEW')

    const second = await arrives(a, 'r@four.example')
    expect(await block(a, second.id, 'BLOCK_SENDER_DOMAIN')).toBe(200)
    const held = await arrives(a, 'r@four.example')
    expect(await post(a, release, held.id, { sourceBox: 'quarantine', targetBox: 'inbox' })).toBe(200)
    expect((await arrives(a, 'r@four.example')).status).toBe('NEW')
  })
})
