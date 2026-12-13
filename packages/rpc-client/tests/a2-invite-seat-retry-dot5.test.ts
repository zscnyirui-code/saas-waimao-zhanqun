// A2-03/09 + A5-15. Invitations go through the local admin RPC; acceptance and
// removal use the tenancy service. No mail delivery, UI or session-expiry assertions.
import { randomUUID } from 'node:crypto'
import { createPlatformApiServer } from '@platform/api-server'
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

it('retains the original invitation when the last seat fills and records one join after a seat opens', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  const outbound = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    throw new Error('External requests are not part of this fixture')
  })
  const day = 86_400_000
  const start = Date.parse('2026-12-01T12:00:00Z')
  let now = start
  const runtime = createPlatformBackendRuntime({ now: () => new Date(now) })
  const { tenancy, adapters, growthOps } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)
  const audit = growthOps.auditLedger
  const ip = '203.0.113.40'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@example.test', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    ip,
    userId: 'owner',
    tenantSlug: 'seat-fixture',
    tenantName: 'Seat Fixture',
    idempotencyKey: 'register-seat-fixture',
  })
  expect(tenant.freeMemberLimit).toBe(5)
  const session = randomUUID()
  const apiServer = createPlatformApiServer({
    runtime,
    resolveAdminSession: (key) => (key === session ? { userId: owner.userId, tenantId: tenant.id } : null),
  })
  mountExtendedDomainProcedures({
    apiServer,
    runtime,
    editor: createVisualEditorEngine({ audit }),
    marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps }),
    scheduler: createPlatformScheduler({ runtime, getKnownTenantIds: () => [tenant.id] }),
    webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: adapters.mail, audit }),
  })
  const rpc = createAdminRpcClient({
    baseUrl: 'https://admin.example.test',
    getBearerToken: () => session,
    fetchImpl: (request) => apiServer.handleAdminFetch(request),
  })

  async function invite(userId: string, role: 'VIEWER' | 'EDITOR' | 'SALES') {
    const email = userId + '@example.test'
    const entry = await rpc.call<Awaited<ReturnType<typeof tenancy.inviteMember>>>('members.invite', { email, role })
    expect(entry).toMatchObject({ tenantId: tenant.id, status: 'PENDING', role, email })
    return { inviteId: entry.id, email, userId }
  }
  const users = [owner.userId, 'leaving', 'second', 'third', 'editor', 'sales']
  function active() {
    return users.flatMap((id) =>
      tenancy
        .listUserTenants(id)
        .filter((row) => row.tenant.id === tenant.id)
        .map(({ membership }) => [membership.userId, membership.role]),
    )
  }
  const joins = () => audit.queryForTenant(tenant.id).filter((e) => e.action === 'member.joined')
  const leaving = await tenancy.acceptInvite(await invite('leaving', 'VIEWER'))
  await tenancy.acceptInvite(await invite('second', 'VIEWER'))
  await tenancy.acceptInvite(await invite('third', 'VIEWER'))
  const editor = await invite('editor', 'EDITOR')
  const sales = await invite('sales', 'SALES')
  expect(editor.inviteId).not.toBe(sales.inviteId)
  const retained = [
    [owner.userId, 'OWNER'],
    ['second', 'VIEWER'],
    ['third', 'VIEWER'],
    ['editor', 'EDITOR'],
  ]
  expect(active()).toHaveLength(4)
  await tenancy.acceptInvite(editor)
  expect(active()).toHaveLength(5)
  const before = joins()
  expect(before).toHaveLength(4)
  await expect(tenancy.acceptInvite(sales)).rejects.toMatchObject({ code: 'precondition_failed' })
  expect(joins()).toEqual(before)
  expect(active()).toEqual([[owner.userId, 'OWNER'], ['leaving', 'VIEWER'], ...retained.slice(1)])

  now = start + 6 * day
  const ctx = tenancy.switchTenantContext({ userId: owner.userId, targetTenantId: tenant.id, requestId: randomUUID() })
  await tenancy.removeMember(ctx, { targetMembershipId: leaving.id })
  expect(active()).toEqual(retained)
  const joined = await tenancy.acceptInvite(sales)
  expect(joined).toMatchObject({ tenantId: tenant.id, userId: sales.userId, role: 'SALES', status: 'ACTIVE' })
  expect(active()).toEqual([...retained, [sales.userId, 'SALES']])
  expect(joins()).toHaveLength(5)
  expect(joins().filter((e) => e.safeMetadata.inviteId === sales.inviteId)).toMatchObject([
    { actorId: sales.userId, targetId: joined.id, targetType: 'membership', safeMetadata: { role: 'SALES' }, createdAtIso: new Date(now).toISOString() },
  ])
  expect(audit.verifyChainIntegrity()).toMatchObject({ intact: true, brokenAtSeq: null })
  expect(outbound).not.toHaveBeenCalled()
})
