// A2-04/09 and I3-01/02. A local handoff with the real tenancy and audit services.
// The recipient also owns a separate workspace throughout the transition.
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformBackendRuntime } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('records both parties and transfers only the agreed workspace exactly 24 hours after acceptance', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  const outbound = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    throw new Error('The handoff fixture must remain local')
  })
  const initiatedAt = '2026-12-12T19:30:00.000Z'
  const acceptedAt = '2026-12-12T22:30:00.000Z'
  const deadline = '2026-12-13T22:30:00.000Z'
  let now = Date.parse(initiatedAt)
  const { tenancy, growthOps, adapters } = createPlatformBackendRuntime({ now: () => new Date(now) })
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)
  const audit = growthOps.auditLedger

  async function register(slug: string) {
    const userId = `owner-${slug}`
    const email = `${slug}@example.test`
    const ip = '203.0.113.23'
    const otp = await tenancy.requestLoginOtp({ email, ip })
    const { tenant } = await tenancy.registerWithOtp({
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      userId,
      ip,
      tenantName: `Fixture ${slug}`,
      tenantSlug: slug,
      idempotencyKey: `register-${slug}`,
    })
    const context = (targetTenantId = tenant.id) => tenancy.switchTenantContext({ userId, targetTenantId, requestId: randomUUID() })
    return { tenantId: tenant.id, userId, email, context }
  }

  const sender = await register('handoff-alpha')
  const receiver = await register('handoff-beta')
  const invite = await tenancy.inviteMember(sender.context(), { email: receiver.email, role: 'ADMIN' })
  await tenancy.acceptInvite({ inviteId: invite.id, userId: receiver.userId, email: receiver.email })
  const receivingContext = () => receiver.context(sender.tenantId)
  const roles = () => [sender.context().role, receivingContext().role, receiver.context().role]
  const initialRoles = ['OWNER', 'ADMIN', 'OWNER']
  expect(roles()).toEqual(initialRoles)
  const otherHistory = audit.queryForTenant(receiver.tenantId)
  const transfer = await tenancy.initiateOwnershipTransfer(sender.context(), { toMemberUserId: receiver.userId })
  expect(transfer.status).toBe('AWAITING_ACCEPTANCE')
  const request = { transferId: transfer.id }

  now = Date.parse(acceptedAt)
  const accepted = await tenancy.acceptOwnershipTransfer(receivingContext(), request)
  expect(accepted).toMatchObject({ status: 'IN_COOLDOWN', recipientAcceptedAtIso: acceptedAt, cooldownEndsAtIso: deadline })

  const history = () => audit.queryForTenant(sender.tenantId).filter((entry) => entry.targetType === 'ownership_transfer')
  const common = { tenantId: sender.tenantId, actorKind: 'USER', targetId: transfer.id }
  const confirmations = [
    { ...common, action: 'ownership_transfer.initiated', actorId: sender.userId, createdAtIso: initiatedAt },
    { ...common, action: 'ownership_transfer.accepted', actorId: receiver.userId, createdAtIso: acceptedAt },
  ]
  // The 24-hour window starts at acceptance, not when the sender opened the transfer.
  now = Date.parse(deadline) - 1
  expect(roles()).toEqual(initialRoles)
  expect(history()).toMatchObject(confirmations)

  now = Date.parse(deadline)
  const finished = await tenancy.finalizeOwnershipTransfer(receivingContext(), request)
  expect(finished).toMatchObject({ id: transfer.id, tenantId: sender.tenantId, status: 'COMPLETED' })
  expect(roles()).toEqual(['ADMIN', 'OWNER', 'OWNER'])
  expect(history()).toMatchObject([
    ...confirmations,
    {
      ...common,
      action: 'ownership_transfer.completed',
      actorId: receiver.userId,
      createdAtIso: deadline,
      safeMetadata: { fromOwnerUserId: sender.userId, toMemberUserId: receiver.userId },
    },
  ])
  expect(audit.queryForTenant(receiver.tenantId)).toEqual(otherHistory)
  expect(audit.verifyChainIntegrity()).toMatchObject({ intact: true, brokenAtSeq: null })
  expect(outbound).not.toHaveBeenCalled()
})
