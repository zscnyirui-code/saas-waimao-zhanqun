// A2-01/02/03/09 + B2-03/14：会话用本地夹具，受邀者通过 tenancy 加入。
// 邀请、录入、确认、查看走商户实际 RPC；不依赖外部账户或邮件。
import { randomUUID } from 'node:crypto'
import { createPlatformApiServer, type SessionResolverResult } from '@platform/api-server'
import type { LedgerFactEntry, ProductCatalogItem } from '@platform/catalog-facts'
import type { FactRecord } from '@platform/core'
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

it('管理员代邀编辑和只读成员，商品更正由业主确认后才更新只读清单，审计区分各人', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  const outbound = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    throw new Error('Offline team fixture')
  })
  const now = () => new Date('2026-12-13T11:19:30Z')
  const runtime = createPlatformBackendRuntime({ now })
  const { tenancy, growthOps, adapters } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)
  const mail = vi.spyOn(adapters.mail, 'sendMail')
  const ip = '192.0.2.57'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@example.test', ip })
  if (!otp.codeForLocalDevOnly) throw new Error('Local owner fixture required')
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly,
    ip,
    userId: 'owner',
    tenantName: 'Example Lighting',
    tenantSlug: 'team-lighting',
    idempotencyKey: 'team-lighting-signup',
  })
  const sessions = new Map<string, SessionResolverResult>()
  const apiServer = createPlatformApiServer({ runtime, resolveAdminSession: (key) => sessions.get(key) ?? null })
  const audit = growthOps.auditLedger
  mountExtendedDomainProcedures({
    apiServer,
    runtime,
    editor: createVisualEditorEngine({ audit, now }),
    marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps, now }),
    scheduler: createPlatformScheduler({ runtime, getKnownTenantIds: () => [tenant.id], now }),
    webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: adapters.mail, audit, now }),
  })

  function open(userId: string) {
    const session = randomUUID()
    sessions.set(session, { userId, tenantId: tenant.id })
    const rpc = createAdminRpcClient({
      baseUrl: 'https://admin.example.test',
      getBearerToken: () => session,
      fetchImpl: (request) => apiServer.handleAdminFetch(request),
    })
    return { userId, rpc }
  }

  type Member = ReturnType<typeof open>
  async function join(host: Member, role: 'ADMIN' | 'EDITOR' | 'VIEWER') {
    const userId = role.toLowerCase()
    const email = userId + '@example.test'
    const invite = await host.rpc.call<Awaited<ReturnType<typeof tenancy.inviteMember>>>('members.invite', { email, role })
    expect(invite).toMatchObject({ status: 'PENDING', tenantId: tenant.id, role, email, invitedByUserId: host.userId })
    const membership = await tenancy.acceptInvite({ inviteId: invite.id, email, userId })
    expect(membership).toMatchObject({ tenantId: tenant.id, userId, role, status: 'ACTIVE', grants: [] })
    return { ...open(membership.userId), inviteId: invite.id, membershipId: membership.id }
  }

  const boss = open(owner.userId)
  const admin = await join(boss, 'ADMIN')
  const editor = await join(admin, 'EDITOR')
  const viewer = await join(admin, 'VIEWER')
  const product = await boss.rpc.call<ProductCatalogItem>('products.upsert', {
    modelCode: 'TEAM-LIGHT-01',
    categoryCode: 'commercial_lighting',
    variants: [{ sku: 'TEAM-LIGHT-01-W', attributes: { finish: { t: 'text', text: 'white' } } }],
  })
  expect(product.tenantId).toBe(tenant.id)
  const lamp = { subjectType: 'PRODUCT', subjectId: product.id, attributeKey: 'wattage' } as const
  async function propose(who: Member, watts: number) {
    const value = { t: 'number', n: watts, unit: 'W' } as const
    const entry = await who.rpc.call<LedgerFactEntry>('facts.createDraft', { ...lamp, value, sourceKind: 'MERCHANT_INPUT' })
    expect(entry).toMatchObject({ ...lamp, value, tenantId: tenant.id, status: 'DRAFT', confirmedByUserId: null })
    return entry.id
  }
  async function confirm(factId: string, supersededFactId: string | null) {
    const confirmedAtIso = now().toISOString()
    const result = await boss.rpc.call('facts.confirm', { factId, confirmedAtIso })
    expect(result).toMatchObject({ confirmed: { id: factId, confirmedByUserId: boss.userId, confirmedAtIso, status: 'CONFIRMED' }, supersededFactId })
  }
  async function checkViewer(id: string, watts: number) {
    const rows = await viewer.rpc.call<FactRecord[]>('facts.list', { subjectType: lamp.subjectType, subjectId: lamp.subjectId })
    expect(rows).toMatchObject([{ ...lamp, id, status: 'CONFIRMED', value: { t: 'number', n: watts, unit: 'W' } }])
  }
  const first = await propose(boss, 60)
  await confirm(first, null)
  await checkViewer(first, 60)
  const correction = await propose(editor, 75)
  expect(correction).not.toBe(first)
  await checkViewer(first, 60)
  await confirm(correction, first)
  await checkViewer(correction, 75)

  const records = audit.queryForTenant(tenant.id)
  const actions = records.filter((r) => ['member.invited', 'member.joined', 'fact.propose', 'fact.confirm'].includes(r.action))
  expect(actions.map((r) => [r.actorKind, r.actorId, r.action, r.targetType, r.targetId])).toEqual([
    ['USER', boss.userId, 'member.invited', 'member_invite', admin.inviteId],
    ['USER', admin.userId, 'member.joined', 'membership', admin.membershipId],
    ['USER', admin.userId, 'member.invited', 'member_invite', editor.inviteId],
    ['USER', editor.userId, 'member.joined', 'membership', editor.membershipId],
    ['USER', admin.userId, 'member.invited', 'member_invite', viewer.inviteId],
    ['USER', viewer.userId, 'member.joined', 'membership', viewer.membershipId],
    ['USER', boss.userId, 'fact.propose', 'fact', first],
    ['USER', boss.userId, 'fact.confirm', 'fact', first],
    ['USER', editor.userId, 'fact.propose', 'fact', correction],
    ['USER', boss.userId, 'fact.confirm', 'fact', correction],
  ])
  expect(actions.filter((r) => r.action === 'member.joined').map((r) => r.safeMetadata)).toMatchObject([
    { role: 'ADMIN', inviteId: admin.inviteId },
    { role: 'EDITOR', inviteId: editor.inviteId },
    { role: 'VIEWER', inviteId: viewer.inviteId },
  ])
  expect(actions.at(-1)?.safeMetadata.supersededFactId).toBe(first)
  expect(audit.verifyChainIntegrity()).toMatchObject({ intact: true, brokenAtSeq: null })
  expect(mail).not.toHaveBeenCalled()
  expect(outbound).not.toHaveBeenCalled()
})
