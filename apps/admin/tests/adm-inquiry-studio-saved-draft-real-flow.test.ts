// D2 / D3: a saved reply comes back when the studio is reloaded, and a team-blocked sender is not shown as a complaint.
import { isValidElement, type ReactNode } from 'react'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('@/components/app-shell', () => ({ AppShell: (props: { children: ReactNode }) => props.children }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { GET as readDetail } from '@/app/api/merchant/inquiries/[inquiryId]/route'
import { GET as listSuppressions } from '@/app/api/merchant/suppressions/route'
import InquiryStudioPage from '@/app/inquiries/studio/page'

type Item = { id: string; draft: { id: string; status: string; subject: string; body: string } | null }

/** The snapshot the server hands the studio on a page load. */
function snapshotItems(node: unknown): Item[] | undefined {
  if (Array.isArray(node)) return node.map(snapshotItems).find(Boolean)
  if (!isValidElement(node)) return undefined
  const props = node.props as { initialSnapshot?: { inquiries: Item[] }; children?: unknown }
  return props.initialSnapshot?.inquiries ?? snapshotItems(props.children)
}

describe('inquiry studio reload', () => {
  let tdb: TestDb
  let a = { tenantId: '', userId: '' }
  let b = { tenantId: '', userId: '' }
  let saved = ''
  let failed = ''

  const sql = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  async function workspace(slug: string) {
    const [tenant] = await sql<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'US', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
      [slug],
    )
    const [user] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`owner@${slug}.test`])
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [tenant?.id, user?.id])
    return { tenantId: tenant?.id ?? '', userId: user?.id ?? '' }
  }

  /** An inquiry with a reply draft, written by the member as the reply-draft route does. */
  async function inquiryWithDraft(subject: string) {
    const [inq] = await sql<{ id: string }>(
      `INSERT INTO inquiry (tenant_id, channel, buyer_email, message) VALUES ($1, 'WEB_FORM', 'bo@buyer.test', $2) RETURNING id`,
      [a.tenantId, `question about ${subject}`],
    )
    const id = inq?.id ?? ''
    await createEntryDb(tdb.appDriver, 'admin').asTenant({ ...a, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `INSERT INTO reply_draft (tenant_id, inquiry_id, author_type, created_by, tone, language, subject, body)
         VALUES (app_tenant_id(), $1, 'USER', app_user_id(), 'DETAILED', 'en', $2, 'Our answer')`,
        [id, subject],
      ),
    )
    return id
  }

  async function load(who: typeof a) {
    ctx.session = who
    return snapshotItems(await InquiryStudioPage()) ?? []
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    a = await workspace('studio-a')
    b = await workspace('studio-b')
    saved = await inquiryWithDraft('Re: lamps')
    failed = await inquiryWithDraft('Re: pumps')
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('loads the saved reply draft, in this workspace only', async () => {
    const row = (await load(a)).find((item) => item.id === saved)
    expect(row?.draft).toMatchObject({ status: 'DRAFT', subject: 'Re: lamps', body: 'Our answer' })
    expect(await load(b)).toEqual([])
  })

  it('gives a read-only member no reply text', async () => {
    const [user] = await sql<{ id: string }>(`INSERT INTO user_account (email, display_name) VALUES ('viewer@studio-a.test', 'Viewer') RETURNING id`)
    const viewer = { tenantId: a.tenantId, userId: user?.id ?? '' }
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'VIEWER', 'ACTIVE')`, [viewer.tenantId, viewer.userId])
    const items = await load(viewer)
    expect(items.map((item) => item.id)).toContain(saved)
    expect(items.map((item) => item.draft)).toEqual(items.map(() => null))
  })

  it('gives no reply text to a read-only member in the detail API, and all of it to the sales member who owns the inquiry', async () => {
    const member = async (role: string) => {
      const [user] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`${role}@detail.test`])
      await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [a.tenantId, user?.id, role])
      return { tenantId: a.tenantId, userId: user?.id ?? '' }
    }
    const sales = await member('SALES')
    await sql('UPDATE inquiry SET assignee_id = $2 WHERE id = $1', [saved, sales.userId])
    const detail = async (who: typeof a) => {
      ctx.session = who
      const res = await readDetail(new Request(`https://admin.neutral-host.test/api/merchant/inquiries/${saved}`), {
        params: Promise.resolve({ inquiryId: saved }),
      })
      expect(res.status).toBe(200)
      return ((await res.json()) as { draft: Item['draft'] }).draft
    }
    expect(await detail(await member('VIEWER'))).toBeNull()
    expect(await detail(sales)).toMatchObject({ subject: 'Re: lamps', body: 'Our answer' })
  })

  it('keeps the text of a failed send but not its used-up draft id', async () => {
    await createEntryDb(tdb.appDriver, 'admin').asTenant({ ...a, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `INSERT INTO outbound_message (tenant_id, inquiry_id, reply_draft_id, kind, from_email, from_name, to_email, subject, body_text,
                                       idempotency_key, approved_by, approved_at)
         SELECT app_tenant_id(), inquiry_id, id, 'REPLY', 'shop@studio-a.test', 'Studio A', 'bo@buyer.test', subject, body,
                'studio-failed-send-0001', app_user_id(), now() FROM reply_draft WHERE inquiry_id = $1`,
        [failed],
      ),
    )
    await sql(`UPDATE outbound_message SET status = 'FAILED', failure_reason = 'provider_rejected' WHERE inquiry_id = $1`, [failed])
    const row = (await load(a)).find((item) => item.id === failed)
    expect(row?.draft).toMatchObject({ id: '', status: 'FAILED', subject: 'Re: pumps', body: 'Our answer' })
  })

  it('labels a hand-blocked sender as such and offers removal for that entry only', async () => {
    await sql(`INSERT INTO suppression_list (tenant_id, email, reason, created_by) VALUES ($1, 'manual@x.test', 'MANUAL', $2)`, [a.tenantId, a.userId])
    await sql(`INSERT INTO suppression_list (tenant_id, email, reason) VALUES ($1, 'bounced@x.test', 'HARD_BOUNCE')`, [a.tenantId])
    ctx.session = a
    const res = await listSuppressions(new Request('https://admin.neutral-host.test/api/merchant/suppressions'))
    const { items } = (await res.json()) as { items: { maskedHint: string; reason: string; removable: boolean }[] }
    expect(items.map((i) => [i.maskedHint, i.reason, i.removable]).sort()).toEqual([
      ['bo***@x.test', 'HARD_BOUNCE', false],
      ['ma***@x.test', 'MANUAL', true],
    ])
  })
})
