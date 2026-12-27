// @vitest-environment happy-dom
// Batch 29 walk: someone who signed in from an invitation is told they joined, not that they were a member already.
import { createHash } from 'node:crypto'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ getDb: vi.fn(), session: null as null | { tenantId: string; userId: string } }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }) }))

import { GET as inspect } from '@/app/api/invites/[token]/route'
import { InviteAcceptWorkbench } from '@/app/invite/[token]/invite-accept-workbench'
import { joinInvitedWorkspace } from '@/server/invite-join'

const uid = (n: number) => `29900000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT, OWNER] = [uid(1), uid(2)]
// A made-up link code for the seeded invitation
const LINK_CODE = 'b29joined'.repeat(4)

describe('invitation page after signing in from it', () => {
  let tdb: TestDb

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'owner@x.test', 'o')`, [OWNER])
      await tx.query(`INSERT INTO tenant (id, slug, legal_name, display_name_zh, country) VALUES ($1, 'b29-join', 'Dawn Lighting Ltd', '晨光照明', 'CN')`, [
        TENANT,
      ])
      await tx.query(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [TENANT, OWNER])
      await tx.query(
        `INSERT INTO member_invite (tenant_id, email, role, token_hash, invited_by, expires_at)
         VALUES ($1, 'seller@x.test', 'SALES', $2, $3, now() + interval '7 days')`,
        [TENANT, createHash('sha256').update(LINK_CODE).digest(), OWNER],
      )
    })
    expect(await joinInvitedWorkspace(createEntryDb(tdb.appDriver, 'admin'), 'seller@x.test', LINK_CODE)).toBe(true)
    const user = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query<{ id: string }>(`SELECT id FROM user_account WHERE email = 'seller@x.test'`)
    })
    ctx.session = { tenantId: TENANT, userId: user.rows[0]?.id ?? '' }
    expect(ctx.session.userId).not.toBe('')
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('says they joined the company with their role and offers the workspace', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (url: string) => inspect(new Request(`http://admin.test${url}`), { params: Promise.resolve({ token: LINK_CODE }) }))
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => root.render(createElement(InviteAcceptWorkbench, { locale: 'en', token: LINK_CODE, hasSession: true, autoFetch: true })))
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(host.querySelector('[data-invite-state="memberok"]')).not.toBeNull()
    }, 10_000)
    expect(host.textContent).toContain('You have joined Dawn Lighting Ltd as Sales Representative.')
    expect(host.textContent).not.toContain('No duplicate acceptance')
    expect(host.querySelector('[data-action="enter-workspace"]')?.getAttribute('href')).toBe('/')
    await act(async () => root.unmount())
    host.remove()
  })
})
