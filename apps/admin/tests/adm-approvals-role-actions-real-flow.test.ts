// @vitest-environment happy-dom
// /automation/approvals: approve and reject are offered only to a member whose decision the server accepts.
// The rendered page talks to the real route handlers on migrated tables through the `admin` database entry.
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Person = { tenantId: string; userId: string }
const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
// The shell is an async server component; the DOM renderer cannot draw it and it is not the subject here.
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => 'en',
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) => createTranslator({ locale: 'en', messages: MESSAGES.en, namespace }),
}))

import * as grantsRoute from '@/app/api/merchant/automation/grants/route'
import { POST as decide } from '@/app/api/merchant/workflows/approvals/[approvalId]/route'
import * as runsRoute from '@/app/api/merchant/workflows/runs/route'
import ApprovalsPage from '@/app/automation/approvals/page'

const ORIGIN = 'https://admin.neutral-host.test'
const REPLY = 'LINKEDIN reply to Sam Buyer'
const OWNER_REQUEST = 'Publish the home page change'
const SALES_REQUEST = 'Send the quote reminder'

describe('approval queue actions follow the member', () => {
  let tdb: TestDb
  let host: HTMLDivElement
  let root: Root | null = null
  const people: Record<string, Person> = {}
  const ids: Record<string, string> = {}

  const as = (role: string) => {
    const found = people[role]
    if (!found) throw new Error(role)
    ctx.session = found
  }
  const send = async (path: string): Promise<Response> => {
    if (path === '/api/merchant/workflows/runs') return runsRoute.GET()
    if (path === '/api/merchant/automation/grants') return grantsRoute.GET()
    return new Response(null, { status: 404 })
  }
  const close = async () => {
    const current = root
    root = null
    if (current) await act(async () => current.unmount())
    host?.remove()
  }
  /** Opens the page and lists, per queued item, the decisions it offers. */
  const offered = async (role: string): Promise<Record<string, string[]>> => {
    await close()
    as(role)
    const tree = await ApprovalsPage()
    host = document.createElement('div')
    document.body.append(host)
    const next = createRoot(host)
    root = next
    await act(async () => next.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' }, tree)))
    for (let i = 0; i < 300 && host.querySelector('[data-queue-state="ready"]') === null; i += 1) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 10))
      })
    }
    const cards = [...host.querySelectorAll('[data-approval-card]')]
    return Object.fromEntries(
      cards.map((card) => [
        card.querySelector('h3')?.textContent ?? '',
        [...card.querySelectorAll('button')].map((b) => b.getAttribute('data-approval-action') ?? '').sort(),
      ]),
    )
  }
  const decideAs = async (role: string, id: string) => {
    as(role)
    const request = new Request(`${ORIGIN}/api/merchant/workflows/approvals/${id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'REJECT', reason: 'Not this week' }),
    })
    // The DOM Request constructor drops Origin when a script passes it.
    request.headers.set('origin', ORIGIN)
    return (await decide(request, { params: Promise.resolve({ approvalId: id }) })).status
  }

  beforeAll(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', (input: string) => send(input))
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const one = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(`${sql} RETURNING id::text AS id`, params)).rows[0]?.id ?? ''
      const workspace = (slug: string) =>
        one(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [slug],
        )
      const join = async (key: string, workspaceId: string, role: string) => {
        const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${key.toLowerCase()}@x.test`])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [workspaceId, userId, role])
        people[key] = { tenantId: workspaceId, userId }
      }
      const tenantId = await workspace('acme')
      for (const role of ['OWNER', 'ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER']) await join(role, tenantId, role)
      await join('OUTSIDER', await workspace('other'), 'OWNER')
      ids.reply = await one(
        `INSERT INTO social_interaction (tenant_id, platform, interaction_kind, sender_handle, sender_display_name, body_text, intent_tier, status, ai_reply_draft)
         VALUES ($1, 'LINKEDIN', 'COMMENT', '@sam', 'Sam Buyer', 'Do you visit the fair?', 'QUESTION', 'DRAFTED', 'Yes, see you there.')`,
        [tenantId],
      )
      for (const [key, role, summary] of [
        ['ownerRequest', 'OWNER', OWNER_REQUEST],
        ['salesRequest', 'SALES', SALES_REQUEST],
      ] as const) {
        ids[key] = await one(
          `INSERT INTO approval_request (tenant_id, subject_type, subject_id, requested_from, channel, summary_zh, expires_at)
           VALUES ($1, 'REPLY_DRAFT', gen_random_uuid(), $2, 'IN_APP', $3, now() + interval '1 day')`,
          [tenantId, people[role]?.userId, summary],
        )
      }
    })
  }, 120_000)
  afterEach(close)
  afterAll(async () => {
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  const BOTH = ['open-approve', 'open-reject']

  it.each(['VIEWER', 'FINANCE'])('%s reads the queue without decisions that are always refused', async (role) => {
    for (const id of Object.values(ids)) expect(await decideAs(role, id)).toBe(403)
    expect(await offered(role)).toEqual({ [REPLY]: [], [OWNER_REQUEST]: [], [SALES_REQUEST]: [] })
  })

  it('SALES decides replies and the requests addressed to them, not the owner’s', async () => {
    expect(await decideAs('SALES', ids.ownerRequest ?? '')).toBe(403)
    expect(await offered('SALES')).toEqual({ [REPLY]: BOTH, [OWNER_REQUEST]: [], [SALES_REQUEST]: BOTH })
  })

  it('EDITOR decides replies only', async () => {
    expect(await decideAs('EDITOR', ids.salesRequest ?? '')).toBe(403)
    expect(await offered('EDITOR')).toEqual({ [REPLY]: BOTH, [OWNER_REQUEST]: [], [SALES_REQUEST]: [] })
  })

  it.each(['OWNER', 'ADMIN'])('%s decides everything', async (role) => {
    expect(await offered(role)).toEqual({ [REPLY]: BOTH, [OWNER_REQUEST]: BOTH, [SALES_REQUEST]: BOTH })
  })

  it('the owner of another workspace neither sees nor decides these items', async () => {
    as('OUTSIDER')
    expect((await (await runsRoute.GET()).json()).approvals).toEqual([])
    for (const id of Object.values(ids)) expect(await decideAs('OUTSIDER', id)).toBe(404)
  })

  it('a decision offered to SALES is accepted once', async () => {
    expect(await decideAs('SALES', ids.salesRequest ?? '')).toBe(200)
    expect(await decideAs('SALES', ids.salesRequest ?? '')).toBe(409)
  })
})
