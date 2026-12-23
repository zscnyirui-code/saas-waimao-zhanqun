import { createHash } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mockGetDb = vi.fn()
const mockCurrentSession = vi.fn()

vi.mock('@/server/db', () => ({
  getDb: () => mockGetDb(),
}))

vi.mock('@/server/session', () => ({
  currentSession: () => mockCurrentSession(),
  requireSession: () => mockCurrentSession(),
}))

import { POST as postOffboard } from '@/app/api/members/[memberId]/offboard/route'
import { GET as getOpenWork } from '@/app/api/members/[memberId]/open-work/route'
import { GET as getMemberInvites } from '@/app/api/members/invites/route'
import { GET as getMembers } from '@/app/api/members/route'
import { POST as postResendInvitation } from '@/app/api/team/invitations/[invitationId]/resend/route'
import { DELETE as deleteInvitation } from '@/app/api/team/invitations/[invitationId]/route'
import { POST as postCreateInvitation } from '@/app/api/team/invitations/route'
import { PATCH as patchMemberRole } from '@/app/api/team/members/[memberId]/role/route'
import { DELETE as deleteTeamMember } from '@/app/api/team/members/[memberId]/route'
import { GET as getTeamRolesInvite } from '@/app/api/team/roles-invite/route'
import { loadMemberOffboardSnapshotFromDb, loadTeamRolesInviteSnapshotFromDb } from '@/server/team-members-pg'

const SYSTEM_STAFF = '00000000-0000-4000-8000-000000000000'
const ORIGIN = 'https://admin.zhanqun.test'

describe('Track 2 #127 member-offboard & #128 roles-invite end-to-end HTTP + SSR + RLS (real PGlite)', () => {
  let tdb: TestDb
  let tenantAId = ''
  let tenantBId = ''
  let ownerUserId = ''
  let ownerMemberId = ''
  let salesUserId = ''
  let salesMemberId = ''
  let adminUserId = ''
  let adminMemberId = ''
  let viewerUserId = ''
  let viewerMemberId = ''
  let removableUserId = ''
  let removableMemberId = ''
  let otherTenantMemberId = ''
  let openInquiryId = ''
  let openTaskId = ''
  let originalInquiryReceivedAtIso = ''

  beforeAll(async () => {
    tdb = await createTestDb()
    process.env.DATABASE_URL = 'postgresql://local-pglite/test'

    const seeded = await tdb.db.asPlatform({ staffId: SYSTEM_STAFF, reason: 'seed track 2 team offboard and invitations test' }, async (tx) => {
      const pv = (await tx.query<{ pack_code: string; version: string }>('SELECT pack_code, version FROM pack_version LIMIT 1')).rows[0]
      const pack = pv?.pack_code ?? 'lighting'
      const ver = pv?.version ?? '1.0.0'
      if (!pv) {
        await tx.query("INSERT INTO industry_pack (code, name_zh, name_en) VALUES ('lighting', '照明', 'Lighting') ON CONFLICT DO NOTHING")
        await tx.query("INSERT INTO pack_version (pack_code, version, spec) VALUES ('lighting', '1.0.0', '{}'::jsonb) ON CONFLICT DO NOTHING")
      }

      const tA =
        (
          await tx.query<{ id: string }>(
            "INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, free_limit_members) VALUES ('team-a', 'Team Alpha Co', '甲公司', 'MY', $1, $2, 'ACTIVE', 8) RETURNING id::text AS id",
            [pack, ver],
          )
        ).rows[0]?.id ?? ''

      const tB =
        (
          await tx.query<{ id: string }>(
            "INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ('team-b', 'Team Beta Co', '乙公司', 'MY', $1, $2, 'ACTIVE') RETURNING id::text AS id",
            [pack, ver],
          )
        ).rows[0]?.id ?? ''

      const mkUser = async (email: string, name: string) =>
        (await tx.query<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $2) RETURNING id::text AS id', [email, name])).rows[0]
          ?.id ?? ''

      const mkMember = async (tid: string, uid: string, role: string) =>
        (
          await tx.query<{ id: string }>(
            "INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, $3, 'ACTIVE') RETURNING id::text AS id",
            [tid, uid, role],
          )
        ).rows[0]?.id ?? ''

      const uOwner = await mkUser('owner@team-a.test', 'Alice Owner')
      const uAdmin = await mkUser('admin@team-a.test', 'Bob Admin')
      const uSales = await mkUser('sales@team-a.test', 'Carol Sales')
      const uViewer = await mkUser('viewer@team-a.test', 'Dave Viewer')
      const uRemovable = await mkUser('temp@team-a.test', 'Eve Temp')
      const uOther = await mkUser('owner@team-b.test', 'Other Owner')

      const mOwner = await mkMember(tA, uOwner, 'OWNER')
      const mAdmin = await mkMember(tA, uAdmin, 'ADMIN')
      const mSales = await mkMember(tA, uSales, 'SALES')
      const mViewer = await mkMember(tA, uViewer, 'VIEWER')
      const mRemovable = await mkMember(tA, uRemovable, 'VIEWER')
      const mOther = await mkMember(tB, uOther, 'OWNER')

      // Active ADMIN session for Carol Sales (who has no other tenant memberships -> must be revoked on offboard)
      const tokHash = createHash('sha256').update('sales-session-token-001').digest()
      await tx.query(
        `INSERT INTO session (user_id, app, token_hash, login_method, idle_expires_at, expires_at)
         VALUES ($1::uuid, 'ADMIN', $2, 'EMAIL_CODE', now() + interval '7 days', now() + interval '30 days')`,
        [uSales, tokHash],
      )

      // Inquiry setting (90 min first response target) + open inquiry + open follow-up task assigned to Carol Sales
      await tx.query('INSERT INTO inquiry_setting (tenant_id, first_response_target_minutes) VALUES ($1::uuid, 90)', [tA])

      const inqRow = (
        await tx.query<{ id: string; received_at: Date }>(
          `INSERT INTO inquiry (
             tenant_id, channel, buyer_name, buyer_company, buyer_email, buyer_country, language,
             subject, message, status, assignee_id, received_at, idempotency_key
           )
           VALUES (
             $1::uuid, 'WEB_FORM', 'Hans Weber', 'Weber Licht GmbH', 'hans@weber.de', 'DE', 'de',
             '500 pcs IP65 LED High Bay Quote', 'Need FOB Penang quotation for 500 units.', 'IN_PROGRESS',
             $2::uuid, '2026-12-23T08:00:00.000Z'::timestamptz, 'inq-offboard-test-0001'
           )
           RETURNING id::text AS id, received_at`,
          [tA, uSales],
        )
      ).rows[0]

      const taskRow = (
        await tx.query<{ id: string }>(
          `INSERT INTO task (tenant_id, kind, title, status, due_at, assignee_membership_id, inquiry_id)
           VALUES ($1::uuid, 'FOLLOW_UP', 'Send IES photometric spec sheet', 'OPEN', '2026-12-24T10:00:00.000Z'::timestamptz, $2::uuid, $3::uuid)
           RETURNING id::text AS id`,
          [tA, mSales, inqRow?.id],
        )
      ).rows[0]

      return {
        tA,
        tB,
        uOwner,
        mOwner,
        uSales,
        mSales,
        uAdmin,
        mAdmin,
        uViewer,
        mViewer,
        uRemovable,
        mRemovable,
        mOther,
        inqId: inqRow?.id ?? '',
        inqReceivedIso: inqRow?.received_at.toISOString() ?? '',
        taskId: taskRow?.id ?? '',
      }
    })

    tenantAId = seeded.tA
    tenantBId = seeded.tB
    ownerUserId = seeded.uOwner
    ownerMemberId = seeded.mOwner
    salesUserId = seeded.uSales
    salesMemberId = seeded.mSales
    adminUserId = seeded.uAdmin
    adminMemberId = seeded.mAdmin
    viewerUserId = seeded.uViewer
    viewerMemberId = seeded.mViewer
    removableUserId = seeded.uRemovable
    removableMemberId = seeded.mRemovable
    otherTenantMemberId = seeded.mOther
    openInquiryId = seeded.inqId
    originalInquiryReceivedAtIso = seeded.inqReceivedIso
    openTaskId = seeded.taskId
  }, 60_000)

  afterAll(async () => {
    await tdb?.close()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetDb.mockResolvedValue(tdb.db)
    mockCurrentSession.mockResolvedValue({
      tenantId: tenantAId,
      userId: ownerUserId,
      email: 'owner@team-a.test',
    })
  })

  it('#128 POST /api/team/invitations creates real pending member_invite, loads in SSR + GET /api/team/roles-invite + GET /api/members/invites, supports resend & revoke, and enforces duplicate/viewer/cross-tenant guards', async () => {
    // 1. Viewer cannot create invitations (403)
    mockCurrentSession.mockResolvedValueOnce({ tenantId: tenantAId, userId: viewerUserId, email: 'viewer@team-a.test' })
    const viewerRes = await postCreateInvitation(
      new Request(`${ORIGIN}/api/team/invitations`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'newrep@team-a.test', role: 'member' }),
      }),
    )
    expect(viewerRes.status).toBe(403)

    // 2. Owner creates invitation -> 201 + manualInviteUrl when SMTP unconfigured
    const createRes = await postCreateInvitation(
      new Request(`${ORIGIN}/api/team/invitations`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'NewRep@team-a.test', role: 'member' }),
      }),
    )
    expect(createRes.status).toBe(201)
    const createdJson = (await createRes.json()) as {
      emailConfigured: boolean
      invitation: { id: string; email: string; role: string; status: string; manualInviteUrl: string | null }
    }
    expect(createdJson.invitation.email).toBe('newrep@team-a.test')
    expect(createdJson.invitation.role).toBe('member')
    expect(createdJson.invitation.status).toBe('pending')
    expect(createdJson.invitation.manualInviteUrl).toMatch(/^\/invite\/[A-Za-z0-9_-]{32,}$/)
    const firstInviteId = createdJson.invitation.id

    // 3. Duplicate pending invite -> 409 DUPLICATE_PENDING_INVITE
    const dupRes = await postCreateInvitation(
      new Request(`${ORIGIN}/api/team/invitations`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'newrep@team-a.test', role: 'member' }),
      }),
    )
    expect(dupRes.status).toBe(409)
    const dupJson = (await dupRes.json()) as { code: string }
    expect(dupJson.code).toBe('DUPLICATE_PENDING_INVITE')

    // 4. SSR loader + GET /api/team/roles-invite + GET /api/members + GET /api/members/invites all return the real pending invitation!
    const ssrTeam = await loadTeamRolesInviteSnapshotFromDb(tdb.db, { tenantId: tenantAId, userId: ownerUserId })
    expect(ssrTeam?.invitations?.map((i) => i.id)).toContain(firstInviteId)

    const getTeamRes = await getTeamRolesInvite()
    expect(getTeamRes.status).toBe(200)
    const getTeamJson = (await getTeamRes.json()) as { invitations: { id: string; email: string }[]; seatLimit: number }
    expect(getTeamJson.seatLimit).toBe(8)
    expect(getTeamJson.invitations.map((i) => i.id)).toContain(firstInviteId)

    const getInvitesRes = await getMemberInvites()
    const getInvitesJson = (await getInvitesRes.json()) as { invites: { id: string; email: string }[] }
    expect(getInvitesJson.invites.map((i) => i.id)).toContain(firstInviteId)

    const getMembersRes = await getMembers()
    const getMembersJson = (await getMembersRes.json()) as { invites: { id: string }[]; members: { id: string }[] }
    expect(getMembersJson.invites.map((i) => i.id)).toContain(firstInviteId)
    expect(getMembersJson.members.map((m) => m.id)).toContain(salesMemberId)

    // 5. Tenant B isolation: Tenant A user gets 403 on Tenant B, and Tenant B's own owner sees 0 of Tenant A's invitations
    mockCurrentSession.mockResolvedValueOnce({ tenantId: tenantBId, userId: ownerUserId, email: 'owner@team-a.test' })
    const crossTenantSessionRes = await getTeamRolesInvite()
    expect(crossTenantSessionRes.status).toBe(403)

    const otherOwnerId =
      (
        await tdb.db.asPlatform({ staffId: SYSTEM_STAFF, reason: 'read tenant B owner user_id' }, async (tx) =>
          tx.query<{ user_id: string }>('SELECT user_id::text AS user_id FROM membership WHERE id = $1::uuid', [otherTenantMemberId]),
        )
      ).rows[0]?.user_id ?? ''
    const tenantBOwnSnapshot = await loadTeamRolesInviteSnapshotFromDb(tdb.db, { tenantId: tenantBId, userId: otherOwnerId })
    expect(tenantBOwnSnapshot?.invitations).toEqual([])

    // 6. Resend rotates invitation atomically (old REVOKED, new PENDING id + fresh one-time token)
    const resendRes = await postResendInvitation(
      new Request(`${ORIGIN}/api/team/invitations/${firstInviteId}/resend`, {
        method: 'POST',
        headers: { origin: ORIGIN, accept: 'application/json' },
      }),
      { params: Promise.resolve({ invitationId: firstInviteId }) },
    )
    expect(resendRes.status).toBe(200)
    const resentJson = (await resendRes.json()) as { invitation: { id: string; sentCount: number; manualInviteUrl: string | null } }
    expect(resentJson.invitation.id).not.toBe(firstInviteId)
    expect(resentJson.invitation.sentCount).toBe(2)

    // 7. Revoke closes the pending invitation
    const revokeRes = await deleteInvitation(
      new Request(`${ORIGIN}/api/team/invitations/${resentJson.invitation.id}`, {
        method: 'DELETE',
        headers: { origin: ORIGIN, accept: 'application/json' },
      }),
      { params: Promise.resolve({ invitationId: resentJson.invitation.id }) },
    )
    expect(revokeRes.status).toBe(200)

    const afterRevoke = await loadTeamRolesInviteSnapshotFromDb(tdb.db, { tenantId: tenantAId, userId: ownerUserId })
    expect(afterRevoke?.invitations).toHaveLength(0)
  })

  it('#128 PATCH /api/team/members/[memberId]/role & DELETE /api/team/members/[memberId] enforce expectedVersion 409, last-owner lockout, and member removal', async () => {
    // Role update with expectedVersion=1 -> version becomes 2
    const patchRes = await patchMemberRole(
      new Request(`${ORIGIN}/api/team/members/${viewerMemberId}/role`, {
        method: 'PATCH',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ role: 'admin', expectedVersion: 1 }),
      }),
      { params: Promise.resolve({ memberId: viewerMemberId }) },
    )
    expect(patchRes.status).toBe(200)
    const patchJson = (await patchRes.json()) as { member: { id: string; role: string; version: number } }
    expect(patchJson.member).toEqual({ id: viewerMemberId, role: 'admin', version: 2 })

    // Stale version=1 -> 409 with currentVersion=2
    const staleRes = await patchMemberRole(
      new Request(`${ORIGIN}/api/team/members/${viewerMemberId}/role`, {
        method: 'PATCH',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ role: 'viewer', expectedVersion: 1 }),
      }),
      { params: Promise.resolve({ memberId: viewerMemberId }) },
    )
    expect(staleRes.status).toBe(409)
    const staleJson = (await staleRes.json()) as { code: string; currentVersion: number }
    expect(staleJson.currentVersion).toBe(2)

    // Restore viewerMemberId back to viewer (with expectedVersion=2 -> version=3) so offboard assignee test sees viewer as viewer
    const restoreViewer = await patchMemberRole(
      new Request(`${ORIGIN}/api/team/members/${viewerMemberId}/role`, {
        method: 'PATCH',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ role: 'viewer', expectedVersion: 2 }),
      }),
      { params: Promise.resolve({ memberId: viewerMemberId }) },
    )
    expect(restoreViewer.status).toBe(200)

    // Last-owner lockout guard -> 409 LAST_OWNER_LOCKOUT
    const demoteOwnerRes = await patchMemberRole(
      new Request(`${ORIGIN}/api/team/members/${ownerMemberId}/role`, {
        method: 'PATCH',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ role: 'admin', expectedVersion: 1 }),
      }),
      { params: Promise.resolve({ memberId: ownerMemberId }) },
    )
    expect(demoteOwnerRes.status).toBe(409)

    // Remove removableMemberId -> 200 and disappears from active roles-invite snapshot
    const delRes = await deleteTeamMember(
      new Request(`${ORIGIN}/api/team/members/${removableMemberId}`, {
        method: 'DELETE',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ expectedVersion: 1 }),
      }),
      { params: Promise.resolve({ memberId: removableMemberId }) },
    )
    expect(delRes.status).toBe(200)
    const teamAfterDel = await loadTeamRolesInviteSnapshotFromDb(tdb.db, { tenantId: tenantAId, userId: ownerUserId })
    expect(teamAfterDel?.members?.some((m) => m.id === removableMemberId || m.id === removableUserId)).toBe(false)
  })

  it('#127 GET /api/members/[memberId]/open-work & POST /api/members/[memberId]/offboard align SSR IDs, preserve exact firstResponseDeadlineIso, enforce 409 stale lock + cross-tenant 404, and revoke active sessions', async () => {
    // 1. SSR member-offboard snapshot uses membership.id matching GET /api/members
    const ssrOffboard = await loadMemberOffboardSnapshotFromDb(tdb.db, { tenantId: tenantAId, userId: ownerUserId })
    const ssrSales = ssrOffboard?.members?.find((m) => m.email === 'sales@team-a.test')
    expect(ssrSales?.id).toBe(salesMemberId)
    expect(ssrSales?.openInquiryCount).toBe(1)

    // 2. Non-owner (admin) cannot access open-work or offboard (403)
    mockCurrentSession.mockResolvedValueOnce({ tenantId: tenantAId, userId: adminUserId, email: 'admin@team-a.test' })
    const nonOwnerOpenWork = await getOpenWork(new Request(`${ORIGIN}/api/members/${salesMemberId}/open-work`), {
      params: Promise.resolve({ memberId: salesMemberId }),
    })
    expect(nonOwnerOpenWork.status).toBe(403)

    // 3. Cross-tenant memberId returns 404
    const crossTenantRes = await getOpenWork(new Request(`${ORIGIN}/api/members/${otherTenantMemberId}/open-work`), {
      params: Promise.resolve({ memberId: otherTenantMemberId }),
    })
    expect(crossTenantRes.status).toBe(404)

    // 4. Owner fetches open-work -> returns open inquiry (received_at + 90m = 09:30:00.000Z) and open follow-up task (due_at = 2026-12-24T10:00:00.000Z)
    const openWorkRes = await getOpenWork(new Request(`${ORIGIN}/api/members/${salesMemberId}/open-work`), {
      params: Promise.resolve({ memberId: salesMemberId }),
    })
    expect(openWorkRes.status).toBe(200)
    const openWorkJson = (await openWorkRes.json()) as {
      memberId: string
      expectedVersion: number
      items: { id: string; kind: string; firstResponseDeadlineIso: string }[]
    }
    expect(openWorkJson.memberId).toBe(salesMemberId)
    expect(openWorkJson.expectedVersion).toBe(1)
    expect(openWorkJson.items).toEqual([
      {
        id: openInquiryId,
        kind: 'inquiry',
        buyerName: 'Hans Weber',
        buyerCompany: 'Weber Licht GmbH',
        subject: '500 pcs IP65 LED High Bay Quote',
        firstResponseDeadlineIso: '2026-12-23T09:30:00.000Z',
      },
      {
        id: openTaskId,
        kind: 'followup',
        buyerName: 'Hans Weber',
        buyerCompany: 'Weber Licht GmbH',
        subject: 'Send IES photometric spec sheet',
        firstResponseDeadlineIso: '2026-12-24T10:00:00.000Z',
      },
    ])

    // 5. Reject viewer as assignee (400 assignee_lacks_inquiry_permission)
    const viewerAssigneeRes = await postOffboard(
      new Request(`${ORIGIN}/api/members/${salesMemberId}/offboard`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          assigneeMemberId: viewerMemberId,
          expectedVersion: 1,
          verificationCode: '123456',
          preserveFirstResponseDeadline: true,
        }),
      }),
      { params: Promise.resolve({ memberId: salesMemberId }) },
    )
    expect(viewerAssigneeRes.status).toBe(400)

    // 6. Reject stale expectedVersion=99 (409 STALE_VERSION with currentVersion=1)
    const staleOffboardRes = await postOffboard(
      new Request(`${ORIGIN}/api/members/${salesMemberId}/offboard`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          assigneeMemberId: adminMemberId,
          expectedVersion: 99,
          verificationCode: '123456',
          preserveFirstResponseDeadline: true,
        }),
      }),
      { params: Promise.resolve({ memberId: salesMemberId }) },
    )
    expect(staleOffboardRes.status).toBe(409)

    // 7. Execute offboard handoff to Bob Admin -> transfers inquiry & task without resetting deadlines, suspends Carol Sales, and revokes Carol's active session!
    const offboardRes = await postOffboard(
      new Request(`${ORIGIN}/api/members/${salesMemberId}/offboard`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          assigneeMemberId: adminMemberId,
          expectedVersion: 1,
          verificationCode: '654321',
          preserveFirstResponseDeadline: true,
        }),
      }),
      { params: Promise.resolve({ memberId: salesMemberId }) },
    )
    expect(offboardRes.status).toBe(200)
    const receipt = (await offboardRes.json()) as {
      newVersion: number
      sessionsRevoked: boolean
      revokedSessionCount: number
      transferredItems: { id: string; firstResponseDeadlineIso: string }[]
    }
    expect(receipt.newVersion).toBe(2)
    expect(receipt.sessionsRevoked).toBe(true)
    expect(receipt.revokedSessionCount).toBe(1)
    expect(receipt.transferredItems).toEqual([
      { id: openInquiryId, kind: 'inquiry', firstResponseDeadlineIso: '2026-12-23T09:30:00.000Z' },
      { id: openTaskId, kind: 'followup', firstResponseDeadlineIso: '2026-12-24T10:00:00.000Z' },
    ])

    // Verify DB state directly: inquiry.assignee_id = adminUserId with exact original received_at; task.assignee_membership_id = adminMemberId; session revoked!
    await tdb.db.asPlatform({ staffId: SYSTEM_STAFF, reason: 'verify offboard db state' }, async (tx) => {
      const inqAfter = (
        await tx.query<{ assignee_id: string; received_at: Date }>('SELECT assignee_id::text AS assignee_id, received_at FROM inquiry WHERE id = $1::uuid', [
          openInquiryId,
        ])
      ).rows[0]
      expect(inqAfter?.assignee_id).toBe(adminUserId)
      expect(inqAfter?.received_at.toISOString()).toBe(originalInquiryReceivedAtIso)

      const taskAfter = (
        await tx.query<{ assignee_membership_id: string; due_at: Date }>(
          'SELECT assignee_membership_id::text AS assignee_membership_id, due_at FROM task WHERE id = $1::uuid',
          [openTaskId],
        )
      ).rows[0]
      expect(taskAfter?.assignee_membership_id).toBe(adminMemberId)
      expect(taskAfter?.due_at.toISOString()).toBe('2026-12-24T10:00:00.000Z')

      const sessAfter = (
        await tx.query<{ revoked_reason: string | null; revoked_at: Date | null }>('SELECT revoked_reason, revoked_at FROM session WHERE user_id = $1::uuid', [
          salesUserId,
        ])
      ).rows[0]
      expect(sessAfter?.revoked_reason).toBe('MEMBER_SUSPENDED')
      expect(sessAfter?.revoked_at).not.toBeNull()
    })
  })
})
