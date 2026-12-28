// @vitest-environment happy-dom
// Retest D-44 regression & end-to-end verification (real PGlite + real route handlers + DOM rendering in en & zh-CN):
// - Canonical role codes ('owner', 'admin', 'sales', 'editor', 'finance', 'viewer') and display labels
//   ('Owner', 'Admin', 'Sales Specialist', 'Content Editor', 'Finance Specialist', 'Read-only Viewer' /
//    '所有者', '管理员', '外贸业务', '内容编辑', '财务专员', '只读成员') match 1:1 across
//   /settings/members, /settings/security, /team/member-offboard, /settings/members-audit, and /team/roles-invite.
// - GET /api/settings/members-audit and GET /api/team/roles-invite preserve SALES, EDITOR, FINANCE without collapsing to 'member'.
// - Inviting and updating member roles to 'sales', 'editor', 'finance' works end-to-end on both pages against PostgreSQL.

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({
  session: null as { tenantId: string; userId: string } | null,
  getDb: vi.fn(),
}))

vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => ctx.session,
  requireSession: async () => {
    if (!ctx.session) throw new Error('NEXT_REDIRECT:/login')
    return ctx.session
  },
}))

import { PATCH as patchMembersAuditRole } from '@/app/api/settings/members-audit/members/[memberId]/route'
import { POST as postMembersAuditInvite } from '@/app/api/settings/members-audit/members/route'
import { GET as getMembersAudit } from '@/app/api/settings/members-audit/route'
import { POST as postTeamInvitation } from '@/app/api/team/invitations/route'
import { PATCH as patchTeamMemberRole } from '@/app/api/team/members/[memberId]/role/route'
import { GET as getTeamRolesInvite } from '@/app/api/team/roles-invite/route'
import { redactUuidRef } from '@/app/settings/members-audit/members-audit-model'
import { MembersAuditWorkbench } from '@/app/settings/members-audit/members-audit-workbench'
import { toShortTeamRef } from '@/app/team/roles-invite/team-roles-invite-model'
import { TeamRolesInviteWorkbench } from '@/app/team/roles-invite/team-roles-invite-workbench'

const HERE = dirname(fileURLToPath(import.meta.url))
const ADMIN_APP_DIR = resolve(HERE, '..')
const ORIGIN = 'https://admin.neutral-host.test'

const CANONICAL_EN: Readonly<Record<string, string>> = {
  owner: 'Owner',
  admin: 'Admin',
  sales: 'Sales Specialist',
  editor: 'Content Editor',
  finance: 'Finance Specialist',
  viewer: 'Read-only Viewer',
}

const CANONICAL_ZH: Readonly<Record<string, string>> = {
  owner: '所有者',
  admin: '管理员',
  sales: '外贸业务',
  editor: '内容编辑',
  finance: '财务专员',
  viewer: '只读成员',
}

function readRolesMap(relFromAdminDir: string): Record<string, string> {
  const raw = JSON.parse(readFileSync(resolve(ADMIN_APP_DIR, relFromAdminDir), 'utf8')) as {
    roles: Record<string, string>
  }
  return raw.roles
}

function serverRequest(url: URL, method: string, body?: string): Request {
  const headers = new Headers(body === undefined ? { accept: 'application/json' } : { 'content-type': 'application/json', accept: 'application/json' })
  const request = new Request(url.href, { method, headers, ...(body === undefined ? {} : { body }) })
  const readHeader = request.headers.get.bind(request.headers)
  Object.defineProperty(request.headers, 'get', {
    value: (name: string) => (name.toLowerCase() === 'origin' ? ORIGIN : readHeader(name)),
  })
  return request
}

function setControlValue(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('Retest D-44 · Canonical role codes & display names across /settings/members-audit and /team/roles-invite', () => {
  let tdb: TestDb
  let host: HTMLDivElement
  let root: Root
  let inflight = 0

  const TENANT_ID = 'd4400000-0000-4000-8000-000000000001'
  const USER_IDS = {
    OWNER: 'd4400000-0000-4000-8000-000000000011',
    ADMIN: 'd4400000-0000-4000-8000-000000000012',
    SALES: 'd4400000-0000-4000-8000-000000000013',
    EDITOR: 'd4400000-0000-4000-8000-000000000014',
    FINANCE: 'd4400000-0000-4000-8000-000000000015',
    VIEWER: 'd4400000-0000-4000-8000-000000000016',
  } as const
  const MEMBER_IDS = {
    OWNER: 'd4400000-0000-4000-8000-000000000111',
    ADMIN: 'd4400000-0000-4000-8000-000000000112',
    SALES: 'd4400000-0000-4000-8000-000000000113',
    EDITOR: 'd4400000-0000-4000-8000-000000000114',
    FINANCE: 'd4400000-0000-4000-8000-000000000115',
    VIEWER: 'd4400000-0000-4000-8000-000000000116',
  } as const

  const asPlatform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })

  async function routeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    inflight += 1
    try {
      const url = new URL(input instanceof Request ? input.url : String(input), ORIGIN)
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
      const bodyStr = init?.body !== undefined ? String(init.body) : undefined
      const req = serverRequest(url, method, bodyStr)

      if (url.pathname === '/api/settings/members-audit' && method === 'GET') {
        return await getMembersAudit(req)
      }
      if (url.pathname === '/api/settings/members-audit/members' && method === 'POST') {
        return await postMembersAuditInvite(req)
      }
      const auditMemberMatch = /^\/api\/settings\/members-audit\/members\/([^/]+)$/.exec(url.pathname)
      if (auditMemberMatch && method === 'PATCH') {
        return await patchMembersAuditRole(req, { params: Promise.resolve({ memberId: decodeURIComponent(auditMemberMatch[1] ?? '') }) })
      }
      if (url.pathname === '/api/team/roles-invite' && method === 'GET') {
        return await getTeamRolesInvite()
      }
      if (url.pathname === '/api/team/invitations' && method === 'POST') {
        return await postTeamInvitation(req)
      }
      const teamRoleMatch = /^\/api\/team\/members\/([^/]+)\/role$/.exec(url.pathname)
      if (teamRoleMatch && method === 'PATCH') {
        return await patchTeamMemberRole(req, { params: Promise.resolve({ memberId: decodeURIComponent(teamRoleMatch[1] ?? '') }) })
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } })
    } finally {
      inflight -= 1
    }
  }

  async function settle() {
    await act(async () => new Promise((r) => setTimeout(r, 25)))
    await act(async () => vi.waitFor(() => expect(inflight).toBe(0), { timeout: 5000, interval: 20 }))
    await act(async () => new Promise((r) => setTimeout(r, 25)))
  }

  async function mountWithIntl(locale: EnabledAdminLocale, node: ReactNode) {
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' }, node))
    })
    await settle()
  }

  async function resetSeedData() {
    await asPlatform('DELETE FROM member_invite WHERE tenant_id = $1::uuid', [TENANT_ID])
    await asPlatform('DELETE FROM membership WHERE tenant_id = $1::uuid', [TENANT_ID])

    const roster = [
      ['OWNER', USER_IDS.OWNER, MEMBER_IDS.OWNER],
      ['ADMIN', USER_IDS.ADMIN, MEMBER_IDS.ADMIN],
      ['SALES', USER_IDS.SALES, MEMBER_IDS.SALES],
      ['EDITOR', USER_IDS.EDITOR, MEMBER_IDS.EDITOR],
      ['FINANCE', USER_IDS.FINANCE, MEMBER_IDS.FINANCE],
      ['VIEWER', USER_IDS.VIEWER, MEMBER_IDS.VIEWER],
    ] as const

    for (const [role, userId, memberId] of roster) {
      await asPlatform(
        `INSERT INTO membership (id, tenant_id, user_id, role, status, version)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'ACTIVE', 1)`,
        [memberId, TENANT_ID, userId, role],
      )
    }

    for (const [idx, role] of (['SALES', 'EDITOR', 'FINANCE'] as const).entries()) {
      await asPlatform(
        `INSERT INTO member_invite (tenant_id, email, role, token_hash, invited_by, status, expires_at)
         VALUES ($1::uuid, $2, $3, sha256(convert_to($4, 'UTF8')), $5::uuid, 'PENDING', now() + interval '5 days')`,
        [TENANT_ID, `pending-${role.toLowerCase()}@d44-acme.test`, role, `seed-tok-${idx}-${role}`, USER_IDS.OWNER],
      )
    }
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('SESSION_SECRET', 'd44-canonical-roles-test-secret-0123456789')
    for (const key of ['RESEND_API_KEY', 'SMTP_HOST', 'POSTMARK_SERVER_TOKEN']) {
      vi.stubEnv(key, '')
    }
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))

    await asPlatform(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, free_limit_members)
       VALUES ($1::uuid, 'd44-acme', 'D44 Canonical Trade Co.', '规范角色贸易', 'MY', 'lighting', '1.0', 'ACTIVE', 25)`,
      [TENANT_ID],
    )

    const users = [
      [USER_IDS.OWNER, 'owner@d44-acme.test', 'Olivia Owner'],
      [USER_IDS.ADMIN, 'admin@d44-acme.test', 'Arthur Admin'],
      [USER_IDS.SALES, 'sales@d44-acme.test', 'Sophia Sales'],
      [USER_IDS.EDITOR, 'editor@d44-acme.test', 'Ethan Editor'],
      [USER_IDS.FINANCE, 'finance@d44-acme.test', ' Fiona Finance'],
      [USER_IDS.VIEWER, 'viewer@d44-acme.test', 'Victor Viewer'],
    ] as const
    for (const [id, email, name] of users) {
      await asPlatform('INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, $2, $3)', [id, email, name.trim()])
    }
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  beforeEach(async () => {
    await resetSeedData()
    ctx.session = { tenantId: TENANT_ID, userId: USER_IDS.OWNER }
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', routeFetch)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  it('1. defines all 6 canonical roles with identical en & zh-CN labels across /settings/members, /settings/security, /team/member-offboard, /settings/members-audit, and /team/roles-invite', () => {
    const membersEn = readRolesMap('src/app/settings/members/messages.en.json')
    const membersZh = readRolesMap('src/app/settings/members/messages.zh-CN.json')
    const securityEn = readRolesMap('src/app/settings/security/messages.en.json')
    const securityZh = readRolesMap('src/app/settings/security/messages.zh-CN.json')
    const offboardEn = readRolesMap('src/app/team/member-offboard/messages.en.json')
    const offboardZh = readRolesMap('src/app/team/member-offboard/messages.zh-CN.json')
    const auditEn = readRolesMap('src/app/settings/members-audit/messages.en.json')
    const auditZh = readRolesMap('src/app/settings/members-audit/messages.zh-CN.json')
    const rolesInviteEn = readRolesMap('src/app/team/roles-invite/messages.en.json')
    const rolesInviteZh = readRolesMap('src/app/team/roles-invite/messages.zh-CN.json')

    for (const [lower, expectedEn] of Object.entries(CANONICAL_EN)) {
      const upper = lower.toUpperCase()
      expect(membersEn[upper], `settings/members en.${upper}`).toBe(expectedEn)
      expect(securityEn[upper], `settings/security en.${upper}`).toBe(expectedEn)
      expect(offboardEn[lower], `team/member-offboard en.${lower}`).toBe(expectedEn)
      expect(auditEn[lower], `settings/members-audit en.${lower}`).toBe(expectedEn)
      expect(rolesInviteEn[lower], `team/roles-invite en.${lower}`).toBe(expectedEn)
    }

    for (const [lower, expectedZh] of Object.entries(CANONICAL_ZH)) {
      const upper = lower.toUpperCase()
      expect(membersZh[upper], `settings/members zh-CN.${upper}`).toBe(expectedZh)
      expect(securityZh[upper], `settings/security zh-CN.${upper}`).toBe(expectedZh)
      expect(offboardZh[lower], `team/member-offboard zh-CN.${lower}`).toBe(expectedZh)
      expect(auditZh[lower], `settings/members-audit zh-CN.${lower}`).toBe(expectedZh)
      expect(rolesInviteZh[lower], `team/roles-invite zh-CN.${lower}`).toBe(expectedZh)
    }
  })

  it('2. GET /api/settings/members-audit and GET /api/team/roles-invite return canonical owner, admin, sales, editor, finance, viewer without collapsing SALES/EDITOR/FINANCE to member', async () => {
    const auditRes = await getMembersAudit(new Request(`${ORIGIN}/api/settings/members-audit`))
    expect(auditRes.status).toBe(200)
    const auditJson = (await auditRes.json()) as {
      actorRole: string
      members: { id: string; email: string; role: string; status: string }[]
    }
    expect(auditJson.actorRole).toBe('owner')

    const activeAuditRolesByEmail = Object.fromEntries(auditJson.members.filter((m) => m.status === 'active').map((m) => [m.email, m.role]))
    expect(activeAuditRolesByEmail).toEqual({
      'owner@d44-acme.test': 'owner',
      'admin@d44-acme.test': 'admin',
      'sales@d44-acme.test': 'sales',
      'editor@d44-acme.test': 'editor',
      'finance@d44-acme.test': 'finance',
      'viewer@d44-acme.test': 'viewer',
    })

    const invitedAuditRolesByEmail = Object.fromEntries(auditJson.members.filter((m) => m.status === 'invited').map((m) => [m.email, m.role]))
    expect(invitedAuditRolesByEmail).toEqual({
      'pending-sales@d44-acme.test': 'sales',
      'pending-editor@d44-acme.test': 'editor',
      'pending-finance@d44-acme.test': 'finance',
    })

    const teamRes = await getTeamRolesInvite()
    expect(teamRes.status).toBe(200)
    const teamJson = (await teamRes.json()) as {
      actorRole: string
      members: { email: string; role: string }[]
      invitations: { email: string; role: string }[]
    }
    expect(teamJson.actorRole).toBe('owner')

    const teamRolesByEmail = Object.fromEntries(teamJson.members.map((m) => [m.email, m.role]))
    expect(teamRolesByEmail).toEqual({
      'owner@d44-acme.test': 'owner',
      'admin@d44-acme.test': 'admin',
      'sales@d44-acme.test': 'sales',
      'editor@d44-acme.test': 'editor',
      'finance@d44-acme.test': 'finance',
      'viewer@d44-acme.test': 'viewer',
    })

    const teamInvitesByEmail = Object.fromEntries(teamJson.invitations.map((inv) => [inv.email, inv.role]))
    expect(teamInvitesByEmail).toEqual({
      'pending-sales@d44-acme.test': 'sales',
      'pending-editor@d44-acme.test': 'editor',
      'pending-finance@d44-acme.test': 'finance',
    })
  })

  it.each([
    ['en', CANONICAL_EN],
    ['zh-CN', CANONICAL_ZH],
  ] as const)(
    '3. %s · /settings/members-audit renders canonical role names for active/invited members and supports inviting & changing roles across sales, editor, finance',
    async (locale, expectedLabels) => {
      await mountWithIntl(locale, h(MembersAuditWorkbench, { locale, autoFetch: true, fetchImpl: routeFetch }))

      expect(host.querySelector('[data-workbench="members-audit"]')?.getAttribute('data-service-state')).toBe('ready')

      const salesRef = redactUuidRef(MEMBER_IDS.SALES, 'MBR')
      const editorRef = redactUuidRef(MEMBER_IDS.EDITOR, 'MBR')
      const financeRef = redactUuidRef(MEMBER_IDS.FINANCE, 'MBR')

      const salesSelect = host.querySelector<HTMLSelectElement>(`select[data-member-role-select="${salesRef}"]`)
      const editorSelect = host.querySelector<HTMLSelectElement>(`select[data-member-role-select="${editorRef}"]`)
      const financeSelect = host.querySelector<HTMLSelectElement>(`select[data-member-role-select="${financeRef}"]`)

      expect(salesSelect?.value).toBe('sales')
      expect(editorSelect?.value).toBe('editor')
      expect(financeSelect?.value).toBe('finance')

      const optionMap = Object.fromEntries([...(salesSelect?.options ?? [])].map((o) => [o.value, o.textContent ?? '']))
      expect(optionMap).toEqual(expectedLabels)

      const inviteRoleSelect = host.querySelector<HTMLSelectElement>('select[name="inviteRole"]')
      expect(inviteRoleSelect).not.toBeNull()
      const inviteOptionMap = Object.fromEntries([...(inviteRoleSelect?.options ?? [])].map((o) => [o.value, o.textContent ?? '']))
      expect(inviteOptionMap).toEqual(expectedLabels)

      // Change Sophia Sales -> finance -> editor -> sales against real PostgreSQL
      for (const targetRole of ['finance', 'editor', 'sales'] as const) {
        await act(async () => {
          if (salesSelect) setControlValue(salesSelect, targetRole)
        })
        await settle()
        expect(salesSelect?.value).toBe(targetRole)
        const [dbRow] = await asPlatform<{ role: string }>('SELECT role FROM membership WHERE id = $1::uuid', [MEMBER_IDS.SALES])
        expect(dbRow?.role).toBe(targetRole.toUpperCase())
      }

      // Invite new members as sales, editor, and finance end-to-end
      const emailInput = host.querySelector<HTMLInputElement>('input[name="inviteEmail"]')
      const submitBtn = host.querySelector<HTMLButtonElement>('button[data-action="submit-invite"]')
      for (const targetRole of ['sales', 'editor', 'finance'] as const) {
        const inviteEmail = `new-${targetRole}-${locale.toLowerCase()}@d44-acme.test`
        await act(async () => {
          if (emailInput) setControlValue(emailInput, inviteEmail)
          if (inviteRoleSelect) setControlValue(inviteRoleSelect, targetRole)
        })
        await act(async () => submitBtn?.click())
        await settle()

        const [invRow] = await asPlatform<{ role: string }>("SELECT role FROM member_invite WHERE tenant_id = $1::uuid AND email = $2 AND status = 'PENDING'", [
          TENANT_ID,
          inviteEmail,
        ])
        expect(invRow?.role).toBe(targetRole.toUpperCase())
      }

      // Also verify read-only view (SALES actor) displays canonical role badges without collapsing to Member/普通成员
      ctx.session = { tenantId: TENANT_ID, userId: USER_IDS.SALES }
      await mountWithIntl(locale, h(MembersAuditWorkbench, { key: `ro-${locale}`, locale, autoFetch: true, fetchImpl: routeFetch }))
      const fullReadOnlyText = host.textContent ?? ''
      for (const expectedText of Object.values(expectedLabels)) {
        expect(fullReadOnlyText).toContain(expectedText)
      }
    },
  )

  it.each([
    ['en', CANONICAL_EN],
    ['zh-CN', CANONICAL_ZH],
  ] as const)(
    '4. %s · /team/roles-invite renders all 6 canonical roles in matrix, filters, directory, invite select, and pending queue, and persists sales/editor/finance mutations',
    async (locale, expectedLabels) => {
      await mountWithIntl(locale, h(TeamRolesInviteWorkbench, { locale, autoFetch: true }))

      expect(host.querySelector('[data-team-workbench]')?.getAttribute('data-workbench-state')).toBe('ready')

      // Capability matrix renders all 6 canonical roles and zero legacy 'member' columns for real DB workspace
      for (const role of ['owner', 'admin', 'sales', 'editor', 'finance', 'viewer'] as const) {
        const card = host.querySelector(`[data-matrix-role="${role}"]`)
        expect(card, `missing matrix role card ${role}`).not.toBeNull()
        expect(card?.textContent ?? '').toContain(expectedLabels[role])
        for (const domain of ['site_publish', 'inquiry_quote', 'wallet_invoice', 'team_management'] as const) {
          expect(host.querySelector(`[data-matrix-cell="${role}:${domain}"]`)).not.toBeNull()
        }
      }
      expect(host.querySelector('[data-matrix-role="member"]')).toBeNull()

      // Role filter buttons offer all 6 canonical roles and filter accurately
      for (const role of ['owner', 'admin', 'sales', 'editor', 'finance', 'viewer'] as const) {
        const filterBtn = host.querySelector<HTMLButtonElement>(`button[data-role-filter="${role}"]`)
        expect(filterBtn, `missing role filter ${role}`).not.toBeNull()
        expect(filterBtn?.textContent?.trim()).toBe(expectedLabels[role])
      }
      await act(async () => host.querySelector<HTMLButtonElement>('button[data-role-filter="editor"]')?.click())
      expect(host.querySelectorAll('[data-member-row]')).toHaveLength(1)
      expect(host.textContent ?? '').toContain('Ethan Editor')
      await act(async () => host.querySelector<HTMLButtonElement>('button[data-role-filter="all"]')?.click())
      expect(host.querySelectorAll('[data-member-row]')).toHaveLength(6)

      // Pending invitations queue displays canonical preset role labels
      const queueText = host.querySelector('[data-invitations-queue="true"]')?.textContent ?? ''
      expect(queueText).toContain(expectedLabels.sales)
      expect(queueText).toContain(expectedLabels.editor)
      expect(queueText).toContain(expectedLabels.finance)

      // Changing member role between sales, editor, finance updates PostgreSQL
      const salesShortRef = toShortTeamRef(MEMBER_IDS.SALES, 'MBR')
      const salesSelect = () => host.querySelector<HTMLSelectElement>(`select[data-member-role-select="${salesShortRef}"]`)
      expect(salesSelect()?.value).toBe('sales')

      for (const nextRole of ['editor', 'finance', 'sales'] as const) {
        await act(async () => {
          const sel = salesSelect()
          if (sel) setControlValue(sel, nextRole)
        })
        await settle()
        expect(salesSelect()?.value).toBe(nextRole)
        const [dbRow] = await asPlatform<{ role: string }>('SELECT role FROM membership WHERE id = $1::uuid', [MEMBER_IDS.SALES])
        expect(dbRow?.role).toBe(nextRole.toUpperCase())
      }

      // Inviting with sales, editor, finance persists canonical DB roles
      const emailInput = host.querySelector<HTMLInputElement>('input[data-invite-email="true"]')
      const inviteRoleSelect = host.querySelector<HTMLSelectElement>('select[data-invite-role="true"]')
      const inviteSubmit = host.querySelector<HTMLButtonElement>('button[data-invite-submit="true"]')

      for (const nextRole of ['sales', 'editor', 'finance'] as const) {
        const inviteEmail = `team-${nextRole}-${locale.toLowerCase()}@d44-acme.test`
        await act(async () => {
          if (emailInput) setControlValue(emailInput, inviteEmail)
          if (inviteRoleSelect) setControlValue(inviteRoleSelect, nextRole)
        })
        await act(async () => inviteSubmit?.click())
        await settle()

        const [invRow] = await asPlatform<{ role: string }>("SELECT role FROM member_invite WHERE tenant_id = $1::uuid AND email = $2 AND status = 'PENDING'", [
          TENANT_ID,
          inviteEmail,
        ])
        expect(invRow?.role).toBe(nextRole.toUpperCase())
      }
    },
  )
})
