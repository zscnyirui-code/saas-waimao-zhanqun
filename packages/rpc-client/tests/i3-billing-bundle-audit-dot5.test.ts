// I3-01/02/06. The caller explicitly supplies synthetic ledger rows to the generic portable-bundle RPC.
// This is not an automatic ledger collector, a wallet UI export, a provider call or an actual transfer.
import { createHash, randomUUID } from 'node:crypto'
import { createPlatformApiServer, type SessionResolverResult } from '@platform/api-server'
import { fromMajor } from '@platform/core'
import { createVisualEditorEngine } from '@platform/editor-engine'
import { createPlatformMarketingFunnelService, type PortableTenantExportBundle } from '@platform/marketing-funnel'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createPlatformScheduler } from '@platform/scheduler'
import { createWebhooksAndChannelsHub } from '@platform/webhooks-and-channels'
import { afterEach, expect, it, vi } from 'vitest'
import { createAdminRpcClient, createOpsRpcClient, mountExtendedDomainProcedures } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('两店同一时刻导出显式提供的合成账单：更正只改变本店包，四次导出各有一条最小摘要', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Only local RPC requests expected')
  })
  vi.stubGlobal('fetch', network)
  const exportedAtIso = '2026-12-13T09:30:00.000Z'
  const now = () => new Date(exportedAtIso)
  const runtime = createPlatformBackendRuntime({ now })
  const { adapters, tenancy, growthOps, wallet } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)
  const mail = vi.spyOn(adapters.mail, 'sendMail')
  const audit = growthOps.auditLedger
  const owners = new Map<string, SessionResolverResult>()
  const staffKey = randomUUID()
  const staffId = randomUUID()
  const apiServer = createPlatformApiServer({
    runtime,
    resolveAdminSession: (key) => owners.get(key) ?? null,
    resolveOpsStaffSession: (key) => (key === staffKey ? { staffId, staffRole: 'OPERATIONS' } : null),
  })
  mountExtendedDomainProcedures({
    runtime,
    apiServer,
    editor: createVisualEditorEngine({ audit, now }),
    marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps, now }),
    scheduler: createPlatformScheduler({ runtime, now, getKnownTenantIds: () => [...owners.values()].map((x) => x.tenantId) }),
    webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: adapters.mail, audit, now }),
  })
  const ops = createOpsRpcClient({ baseUrl: 'https://ops.example.test', getBearerToken: () => staffKey, fetchImpl: (req) => apiServer.handleOpsFetch(req) })

  async function merchant(label: string) {
    const ip = '192.0.2.41'
    const otp = await tenancy.requestLoginOtp({ email: label + '@example.test', ip })
    if (!otp.codeForLocalDevOnly) throw new Error('Local registration expected')
    const { tenant, owner } = await tenancy.registerWithOtp({
      ip,
      userId: randomUUID(),
      tenantName: 'Studio ' + label,
      tenantSlug: 'billing-' + label,
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly,
      idempotencyKey: 'register-' + label,
    })
    const tenantId = tenant.id
    // Existing in-memory fixture ledger only. No billing workflow or payment provider.
    await wallet.topup({ tenantId, amount: fromMajor('20.00', 'USD'), channel: 'AIRWALLEX', idempotencyKey: 'balance-' + label })
    tenancy.markFirstTopupCompleted(tenantId)
    const key = randomUUID()
    owners.set(key, { tenantId, userId: owner.userId, timeZone: 'Asia/Kuala_Lumpur' })
    const admin = createAdminRpcClient({
      baseUrl: 'https://admin.example.test',
      getBearerToken: () => key,
      fetchImpl: (req) => apiServer.handleAdminFetch(req),
    })
    const ctx = tenancy.switchTenantContext({ userId: owner.userId, targetTenantId: tenantId, locale: 'zh-CN', requestId: randomUUID() })
    // Seed the built-in step-up record for the local OWNER; no external sign-in or verification.
    await tenancy.recordStepUpAuth(ctx)
    await wallet.gateForTenant(tenantId).charge({ taskKey: 'site.generate', costMicrosUsd: 750_000, idempotencyKey: 'usage-' + label })
    await wallet.chargeThirdPartyFee({ tenantId, feeKind: 'social_aggregator_post', units: 2, idempotencyKey: 'fees-' + label })
    return { tenantId, admin, userId: owner.userId }
  }
  const a = await merchant('amber')
  const b = await merchant('blue')
  expect(a.tenantId).not.toBe(b.tenantId)
  expect(a.userId).not.toBe(b.userId)
  const initial = structuredClone(audit.allRecordsReadonly())
  const reason = '合成工单：核减一笔用量'
  const ticketId = 'fixture-adjustment-amber'
  const action = 'tenant.export_portable_bundle'

  async function receipt(shop: typeof a, corrected: boolean) {
    const { tenantId, userId, admin } = shop
    const rows = wallet.listEntries(tenantId)
    const snapshot = await admin.call<ReturnType<typeof wallet.getWalletSnapshot>>('wallet.getSnapshot')
    const expectedBalance = 20_000_000 - 750_000 - 10_400 + (corrected ? 250_000 : 0)
    expect(snapshot).toMatchObject({ exists: true, currency: 'USD', totalBalanceMicros: expectedBalance, availableMicros: expectedBalance })
    expect(rows.map((r) => [r.kind, r.deltaMicros])).toEqual([
      ['TOPUP_GATEWAY', 20_000_000],
      ['USAGE_CHARGE', -750_000],
      ['THIRD_PARTY_FEE', -10_400],
      ...(corrected ? [['DISPUTE_ADJUSTMENT', 250_000]] : []),
    ])
    expect(rows.every((r) => r.tenantId === tenantId && r.currency === 'USD')).toBe(true)
    expect(rows.at(-1)?.balanceAfterMicros).toBe(expectedBalance)
    // Deliberately do not pass provider or replay identifiers to this general-purpose RPC.
    const records = {
      wallet: snapshot,
      entries: rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        deltaMicros: r.deltaMicros,
        balanceAfterMicros: r.balanceAfterMicros,
        ...(r.kind === 'DISPUTE_ADJUSTMENT' ? { reason: r.meta?.reason, ticketId: r.meta?.ticketId } : {}),
      })),
    }
    const before = structuredClone(audit.allRecordsReadonly())
    const bundle = await admin.call<PortableTenantExportBundle>('compliance.exportBundle', { records })
    const digest = createHash('sha256').update(Buffer.from(bundle.payloadJson, 'utf8')).digest('hex')
    expect(bundle).toMatchObject({ tenantId, exportedByUserId: userId, exportedAtIso, redactedForViewer: false, sha256Checksum: digest })
    expect(JSON.parse(bundle.payloadJson)).toStrictEqual({ schemaVersion: 1, tenantId, exportedByUserId: userId, exportedAtIso, records })
    expect(bundle.payloadJson.includes(reason)).toBe(corrected)
    expect(bundle.payloadJson.includes(ticketId)).toBe(corrected)

    const recordsAfter = audit.allRecordsReadonly()
    expect(recordsAfter.slice(0, before.length)).toEqual(before)
    expect(recordsAfter).toHaveLength(before.length + 1)
    const note = recordsAfter.at(-1)
    expect(note).toMatchObject({
      tenantId,
      actorKind: 'USER',
      actorId: userId,
      action,
      targetType: 'TENANT',
      targetId: tenantId,
      seq: before.length + 1,
      createdAtIso: exportedAtIso,
      prevHash: before.at(-1)?.entryHash,
    })
    expect(note?.safeMetadata).toStrictEqual({ exportedAtIso, sha256Checksum: digest, recordKeys: ['wallet', 'entries'] })
    return bundle
  }

  const aBefore = await receipt(a, false)
  const bBefore = await receipt(b, false)
  const oldA = structuredClone(wallet.listEntries(a.tenantId))
  const oldB = structuredClone(wallet.listEntries(b.tenantId))
  const adjustment = { tenantId: a.tenantId, creditMicros: 250_000, ticketId, reason, idempotencyKey: 'correction-amber' }
  const credit = await wallet.postDisputeAdjustment(adjustment)
  expect(await wallet.postDisputeAdjustment(adjustment)).toEqual(credit)
  expect(wallet.listEntries(a.tenantId)).toEqual([...oldA, credit])
  const aAfter = await receipt(a, true)
  const bAfter = await receipt(b, false)
  expect(aAfter.sha256Checksum).not.toBe(aBefore.sha256Checksum)
  expect(aBefore.payloadJson).not.toContain(reason)
  expect(bAfter).toStrictEqual(bBefore)
  expect(wallet.listEntries(b.tenantId)).toEqual(oldB)
  expect(wallet.listEntries(a.tenantId)).toEqual([...oldA, credit])

  const all = structuredClone(audit.allRecordsReadonly())
  const notes = all.slice(initial.length)
  expect(notes).toHaveLength(4)
  expect(new Set(notes.map((n) => n.id)).size).toBe(4)
  expect(JSON.stringify(notes)).not.toContain(reason)
  expect(JSON.stringify(notes)).not.toContain(ticketId)
  for (const [shop, first, second] of [
    [a, aBefore, aAfter],
    [b, bBefore, bAfter],
  ] as const) {
    const summaries = audit.queryForTenant(shop.tenantId).filter((r) => r.action === action)
    expect(summaries.map((n) => n.safeMetadata.sha256Checksum)).toEqual([first.sha256Checksum, second.sha256Checksum])
  }
  const status = await ops.call('ops.verifyAuditChain', {}, { ticketId: 'BUNDLE-REVIEW', reason: 'Verify local export receipts' })
  expect(status).toEqual({ valid: true, intact: true, totalRecords: all.length, brokenAtSeq: null })
  expect(audit.allRecordsReadonly()).toEqual(all)
  expect(mail).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})
