// A2-03/05/06/09, D2-04. Fresh invitations via RPC; acceptance and assignment
// via local services. Only the new invitation is used. No email links or real accounts.
import { randomUUID } from 'node:crypto'
import { createPlatformApiServer, type SessionResolverResult } from '@platform/api-server'
import { createVisualEditorEngine } from '@platform/editor-engine'
import { createPlatformMarketingFunnelService } from '@platform/marketing-funnel'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createPlatformScheduler } from '@platform/scheduler'
import { createWebhooksAndChannelsHub } from '@platform/webhooks-and-channels'
import { afterEach, expect, it, vi } from 'vitest'
import { createAdminRpcClient, mountExtendedDomainProcedures } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('reinvites a shop owner after seven days and restores the right inbox on a return from their sales workspace', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Only in-process requests are allowed')
  })
  vi.stubGlobal('fetch', network)
  const week = 7 * 86_400_000
  let time = Date.parse('2026-12-01T09:00:00Z')
  const now = () => new Date(time)
  const runtime = createPlatformBackendRuntime({ now })
  const { adapters, tenancy, crmInquiries, growthOps } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)
  const audit = growthOps.auditLedger
  const sessions = new Map<string, SessionResolverResult>()
  const apiServer = createPlatformApiServer({ runtime, resolveAdminSession: (key) => sessions.get(key) ?? null })

  // The fixture selects a session only after the user has joined that workspace.
  // The real server resolves membership afresh for every request.
  function account(userId: string, home: string) {
    let key = randomUUID()
    function switchTo(targetTenantId: string) {
      const ctx = tenancy.switchTenantContext({ userId, targetTenantId, requestId: randomUUID() })
      sessions.delete(key)
      key = randomUUID()
      sessions.set(key, { userId: ctx.userId, tenantId: ctx.tenantId })
      return ctx
    }
    const initial = switchTo(home)
    const rpc = createAdminRpcClient({
      baseUrl: 'https://admin.example.test',
      getBearerToken: () => key,
      fetchImpl: (request) => apiServer.handleAdminFetch(request),
    })
    // members.listWorkspaces is called from the user's owner workspace only.
    const roster = () => rpc.call<ReturnType<typeof tenancy.listUserTenants>>('members.listWorkspaces')
    // Pass the desired view explicitly: this does not test automatic policy propagation.
    const inbox = (salesOwnOnly: boolean) => rpc.call<ReturnType<typeof crmInquiries.listMerchantInquiries>>('inquiries.list', { salesOwnOnly })
    return { initial, switchTo, rpc, roster, inbox }
  }

  async function shop(slug: string) {
    const ip = '192.0.2.8'
    const email = slug + '@example.test'
    const otp = await tenancy.requestLoginOtp({ ip, email })
    const { tenant, owner } = await tenancy.registerWithOtp({
      ip,
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      userId: 'owner-' + slug,
      tenantSlug: slug,
      tenantName: 'Fixture ' + slug,
      idempotencyKey: 'register-' + slug,
    })
    return { id: tenant.id, userId: owner.userId, email, ...account(owner.userId, tenant.id) }
  }
  const a = await shop('cedar-export')
  const b = await shop('lilac-export')
  expect(a.id).not.toBe(b.id)
  mountExtendedDomainProcedures({
    apiServer,
    runtime,
    editor: createVisualEditorEngine({ audit, now }),
    marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps, now }),
    scheduler: createPlatformScheduler({ runtime, getKnownTenantIds: () => [a.id, b.id], now }),
    webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: adapters.mail, audit, now }),
  })

  async function lead(tenantId: string, country: string, assignee: string | null) {
    const buyerEmail = country.toLowerCase() + '@buyer.example'
    await adapters.mail.addSuppression(tenantId, buyerEmail)
    const { inquiry } = await crmInquiries.submitInquiry({
      tenantId,
      idempotencyKey: 'catalogue-' + country,
      entryKind: 'CONTACT_FORM',
      buyerName: 'Example buyer',
      buyerEmail,
      message: 'Please send the lamp catalogue for ' + country,
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: '198.51.100.53',
      resolvedCountryCode: country,
    })
    expect(inquiry).toMatchObject({
      tenantId,
      buyerCountry: country,
      assignedToUserId: assignee,
      status: 'NEW',
      syntheticProbe: false,
      mergedSubmissionCount: 1,
    })
    return inquiry
  }

  async function invite(email: string) {
    const row = await a.rpc.call<Awaited<ReturnType<typeof tenancy.inviteMember>>>('members.invite', { email, role: 'SALES' })
    expect(row).toMatchObject({
      tenantId: a.id,
      invitedByUserId: a.userId,
      email,
      role: 'SALES',
      status: 'PENDING',
      createdAtIso: now().toISOString(),
      expiresAtIso: new Date(time + week).toISOString(),
    })
    return row
  }

  const original = await lead(b.id, 'DE', null)
  expect(await b.inbox(false)).toEqual([original])
  const homeOnly = await b.roster()
  expect(homeOnly).toMatchObject([{ tenant: { id: b.id }, membership: { userId: b.userId, role: 'OWNER', status: 'ACTIVE' } }])
  const invitationMail = vi.spyOn(adapters.mail, 'sendMail')
  const first = await invite(b.email)
  time += week + 1000
  expect(time).toBeGreaterThan(Date.parse(first.expiresAtIso))
  expect(await b.roster()).toEqual(homeOnly)
  const fresh = await invite(b.email)
  expect(fresh.id).not.toBe(first.id)
  expect(await b.roster()).toEqual(homeOnly)
  time += 60_000
  const joined = await tenancy.acceptInvite({ inviteId: fresh.id, email: b.email, userId: b.userId })
  expect(joined).toMatchObject({ tenantId: a.id, userId: b.userId, role: 'SALES', status: 'ACTIVE' })
  const events = audit.queryForTenant(a.id)
  expect(events.filter((e) => e.action === 'member.invited').map((e) => e.targetId)).toEqual([first.id, fresh.id])
  expect(events.filter((e) => e.action === 'member.joined')).toMatchObject([
    {
      actorId: b.userId,
      targetId: joined.id,
      createdAtIso: now().toISOString(),
      safeMetadata: { inviteId: fresh.id, role: 'SALES' },
    },
  ])

  const peerInvite = await invite('regional@example.test')
  const peer = await tenancy.acceptInvite({ inviteId: peerInvite.id, email: peerInvite.email, userId: 'regional' })
  expect(invitationMail).not.toHaveBeenCalled()
  await tenancy.setInquiryVisibility(a.initial, 'ASSIGNED_ONLY')
  const workspaces = await b.roster()
  expect(workspaces).toHaveLength(2)
  expect(workspaces).toContainEqual(homeOnly[0])
  const team = workspaces.find((w) => w.tenant.id === a.id)
  if (!team) throw new Error('Expected the accepted sales workspace')
  expect(team.membership).toEqual(joined)
  expect(team.tenant.inquiryVisibility).toBe('ASSIGNED_ONLY')
  const ownOnly = team.tenant.inquiryVisibility === 'ASSIGNED_ONLY'
  crmInquiries.setAssignmentPolicy(a.id, {
    mode: 'BY_COUNTRY_OR_PRODUCT',
    salesMemberIds: [peer.userId, b.userId],
    countryMap: { DE: b.userId, SG: peer.userId },
  })
  const german = await lead(a.id, 'DE', b.userId)
  const singapore = await lead(a.id, 'SG', peer.userId)
  expect(german.id).not.toBe(original.id)
  const all = await a.inbox(ownOnly)
  expect(all).toHaveLength(2)
  expect(all).toEqual(expect.arrayContaining([german, singapore]))
  expect(await b.inbox(false)).toEqual([original])
  expect(b.switchTo(team.tenant.id)).toMatchObject({ membershipId: joined.id, role: 'SALES', userId: b.userId })
  const mine = await b.inbox(ownOnly)
  expect(mine).toEqual([german])
  const regional = await account(peer.userId, a.id).inbox(ownOnly)
  expect(regional).toEqual([singapore])
  expect([...mine, ...regional]).toEqual(expect.arrayContaining([...all]))
  expect(b.switchTo(b.id)).toMatchObject({ membershipId: b.initial.membershipId, role: 'OWNER', userId: b.userId })
  expect(await b.roster()).toEqual(workspaces)
  expect(await b.inbox(false)).toEqual([original])
  expect(audit.queryForTenant(a.id).filter((e) => e.action === 'member.joined' && e.actorId === b.userId)).toHaveLength(1)
  expect(audit.verifyChainIntegrity()).toMatchObject({ intact: true, brokenAtSeq: null })
  for (const id of [a.id, b.id]) expect(adapters.mail.listInboxForTenant(id)).toEqual([])
  expect(network).not.toHaveBeenCalled()
})
