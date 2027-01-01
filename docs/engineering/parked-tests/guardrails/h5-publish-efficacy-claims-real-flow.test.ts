// H5-04 / H5-05 / C6-02: publishing must stop a page that makes a disinfection or purification claim nobody has confirmed,
// or that runs a competitor down. Real publish route, real migrations, `admin` database entry.
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { createPgDatabaseRepositories } from '../../../packages/db-repositories/src/index.ts'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))

import { POST as publishRoute } from '@/app/api/releases/route'
import { createHomeDraft } from '@/server/pages'

const ORIGIN = 'https://admin.neutral-host.test'

type Finding = { severity: string; code: string; message: string }
type Outcome = { status: number; ok?: boolean; code?: string; releaseId?: string; findings?: Finding[]; release?: { id: string; status: string } }
type Workspace = { session: AdminSession; siteId: string }

const home = (headline: string, subheadline: string): PageData => ({
  root: { props: { title: 'Maple Appliances', description: 'Export manufacturing site.' } },
  content: [
    { type: 'Hero', props: { id: 'home-hero-1', _v: 1, headline, subheadline, media: { kind: 'none' }, align: 'start' } },
    {
      type: 'InquiryForm',
      props: {
        id: 'inq-home-1',
        _v: 1,
        title: 'Request a quotation',
        extraFields: ['company', 'country'],
        submitLabel: 'Send',
        consentText: 'We use your contact details only to reply to this inquiry.',
        successMessage: 'Thank you.',
      },
    },
  ],
})

describe('unsupported efficacy claims are stopped at publish', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let seq = 0

  const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  async function workspace(page: PageData, role = 'OWNER'): Promise<Workspace> {
    const slug = `h5-publish-${++seq}`
    const [t] = await sql<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id::text AS id`,
      [slug],
    )
    const tenantId = String(t?.id)
    const [owner] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id::text AS id', [`o@${slug}.test`])
    const ownerSession = { tenantId, userId: String(owner?.id) }
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, ownerSession.userId])
    const [site] = await sql<{ id: string }>("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en']) RETURNING id::text AS id", [
      tenantId,
    ])
    const siteId = String(site?.id)
    await createHomeDraft(db, ownerSession, siteId, 'en', page)
    if (role === 'OWNER') return { session: ownerSession, siteId }
    const [other] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id::text AS id', [`m@${slug}.test`])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, String(other?.id), role])
    return { session: { tenantId, userId: String(other?.id) }, siteId }
  }

  async function confirmedStatement(session: AdminSession, text: string, validUntil?: string): Promise<void> {
    const repos = createPgDatabaseRepositories(db)
    const draft = await repos.createDraftFactInDb({
      tenantId: session.tenantId,
      userId: session.userId,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'hygiene_test_result',
      origin: 'OWNER_INPUT',
      value: { t: 'text', text },
    } as Parameters<typeof repos.createDraftFactInDb>[0])
    const { confirmed } = await repos.confirmFactInDb({ tenantId: session.tenantId, actor: { type: 'USER', id: session.userId }, factId: draft.id })
    if (validUntil) await sql('UPDATE fact SET valid_until = $2::date WHERE id = $1::uuid', [confirmed.id, validUntil])
  }

  async function publish(session: AdminSession): Promise<Outcome> {
    mocks.session.mockResolvedValue(session)
    const res = await publishRoute(
      new Request(`${ORIGIN}/api/releases`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ locale: 'en' }),
      }),
    )
    return { status: res.status, ...((await res.json()) as object) }
  }

  const live = async (siteId: string) => {
    const [row] = await sql<{ id: string | null }>('SELECT current_release_id::text AS id FROM site WHERE id = $1::uuid', [siteId])
    return row?.id ?? null
  }

  async function expectBlocked(w: Workspace, phrase: RegExp) {
    const before = await live(w.siteId)
    const out = await publish(w.session)
    expect({ status: out.status, code: out.code }).toEqual({ status: 422, code: 'validation_failed' })
    const blockers = (out.findings ?? []).filter((f) => f.severity === 'BLOCKER')
    expect(blockers.map((f) => f.message).join('\n')).toMatch(phrase)
    expect(await live(w.siteId)).toBe(before)
    return blockers
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
  }, 180_000)
  beforeEach(() => {
    mocks.getDb.mockResolvedValue(db)
  })
  afterAll(async () => {
    await tdb?.close()
  })

  it.each([
    ['disinfection', 'Air purifiers that kill bacteria', /kill bacteria/i],
    ['sterilizing', 'Our lamp sterilizes every surface', /steriliz/i],
    ['antibacterial, in Chinese', '除菌空气净化器', /除菌/],
    ['a competitor run down', 'Better than other brands', /better than other brands/i],
  ])('stops %s with no confirmed fact behind it, on every attempt', async (_name, headline, phrase) => {
    const w = await workspace(home(headline, 'For hotels and clinics.'))
    const first = await expectBlocked(w, phrase)
    const second = await expectBlocked(w, phrase)
    expect(second.length).toBe(first.length)
    expect(await live(w.siteId)).toBeNull()
  })

  it('keeps the previous site live when a later edit adds the claim', async () => {
    const w = await workspace(home('Air purifiers for project buyers', 'For hotels and clinics.'))
    const ok = await publish(w.session)
    expect({ status: ok.status, ok: ok.ok }).toEqual({ status: 200, ok: true })
    const liveId = await live(w.siteId)
    expect(liveId).toBe(ok.release?.id)

    await sql(
      `UPDATE page SET draft_data = jsonb_set(draft_data, '{locales,en,content,0,props,subheadline}', '"Our filter eliminates viruses."'), draft_version = draft_version + 1
        WHERE site_id = $1::uuid AND page_type = 'HOME'`,
      [w.siteId],
    )
    await expectBlocked(w, /eliminates viruses/i)
    expect(await live(w.siteId)).toBe(liveId)
  })

  it('lets the claim through once this workspace has confirmed it, and not on an expired or another workspace’s fact', async () => {
    const page = home('Air purifiers that kill bacteria', 'For hotels and clinics.')
    const proof = 'Laboratory report: units kill bacteria on the filter surface'

    const backed = await workspace(page)
    await confirmedStatement(backed.session, proof)
    expect((await publish(backed.session)).status).toBe(200)

    const neighbour = await workspace(page)
    await expectBlocked(neighbour, /kill bacteria/i)

    const expired = await workspace(page)
    await confirmedStatement(expired.session, proof, '2020-01-01')
    await expectBlocked(expired, /kill bacteria/i)
  })

  it('does not stop ordinary product wording', async () => {
    const w = await workspace(home('High luminous efficacy for clean rooms', 'Easy to clean, compared with your drawings before shipping.'))
    expect((await publish(w.session)).status).toBe(200)
  })

  it('still refuses a member who may not publish', async () => {
    const w = await workspace(home('Air purifiers for project buyers', 'For hotels and clinics.'), 'SALES')
    expect((await publish(w.session)).status).toBe(403)
    expect(await live(w.siteId)).toBeNull()
  })
})
