// A2-03/04/05: each owner reads their own workspace list through the admin RPC.
// The session resolver is local. This checks membership visibility, not session revocation.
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
  vi.unstubAllEnvs()
})

it('lists only accepted workspaces and shows the new role exactly once after removal and rejoining', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  const outbound = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    throw new Error('No external calls in the workspace fixture')
  })
  const runtime = createPlatformBackendRuntime()
  const { tenancy } = runtime
  expect(runtime.adapters.profile).toBe('local')
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const sessions = new Map<string, SessionResolverResult>()
  const apiServer = createPlatformApiServer({ runtime, resolveAdminSession: (key) => sessions.get(key) ?? null })

  async function register(slug: string) {
    const ip = '203.0.113.15'
    const email = `${slug}@example.test`
    const otp = await tenancy.requestLoginOtp({ email, ip })
    const { tenant, owner } = await tenancy.registerWithOtp({
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      userId: `owner-${slug}`,
      tenantName: `Fixture ${slug}`,
      tenantSlug: slug,
      idempotencyKey: `register-${slug}`,
      ip,
    })
    const session = randomUUID()
    sessions.set(session, { userId: owner.userId, tenantId: tenant.id })
    const client = createAdminRpcClient({
      baseUrl: 'https://admin.example.test',
      getBearerToken: () => session,
      fetchImpl: (request) => apiServer.handleAdminFetch(request),
    })
    return { tenant, owner, email, client }
  }

  const a = await register('workspace-a')
  const b = await register('workspace-b')
  const audit = runtime.growthOps.auditLedger
  mountExtendedDomainProcedures({
    apiServer,
    runtime,
    editor: createVisualEditorEngine({ audit }),
    marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps: runtime.growthOps }),
    scheduler: createPlatformScheduler({ runtime, getKnownTenantIds: () => [a.tenant.id, b.tenant.id] }),
    webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: runtime.adapters.mail, audit }),
  })

  async function roster(account: typeof a) {
    const rows = await account.client.call<ReturnType<typeof tenancy.listUserTenants>>('members.listWorkspaces')
    return rows.map(({ tenant, membership }) => {
      expect(membership).toMatchObject({ tenantId: tenant.id, userId: account.owner.userId, status: 'ACTIVE' })
      return { tenantId: tenant.id, role: membership.role }
    })
  }

  async function checkRosters(guestRole?: 'EDITOR' | 'SALES') {
    const expected = [{ tenantId: a.tenant.id, role: 'OWNER' }]
    if (guestRole) expected.push({ tenantId: b.tenant.id, role: guestRole })
    const actual = await roster(a)
    expect(actual).toHaveLength(expected.length)
    expect(actual).toEqual(expect.arrayContaining(expected))
    expect(await roster(b)).toEqual([{ tenantId: b.tenant.id, role: 'OWNER' }])
  }

  async function join(role: 'EDITOR' | 'SALES') {
    const invite = await b.client.call<Awaited<ReturnType<typeof tenancy.inviteMember>>>('members.invite', { email: a.email, role })
    expect(invite).toMatchObject({ tenantId: b.tenant.id, role, status: 'PENDING' })
    await checkRosters()
    const membership = await tenancy.acceptInvite({ inviteId: invite.id, userId: a.owner.userId, email: a.email })
    await checkRosters(role)
    return membership
  }

  await checkRosters()
  const first = await join('EDITOR')
  const host = tenancy.switchTenantContext({ userId: b.owner.userId, targetTenantId: b.tenant.id, requestId: 'remove-guest' })
  await tenancy.removeMember(host, { targetMembershipId: first.id })
  await checkRosters()
  await join('SALES')
  expect(outbound).not.toHaveBeenCalled()
})
