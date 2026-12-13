// A5-10/18, I1-03. Only the in-memory ledger and the built-in local Ops/Admin cluster.
// A synthetic compensation entry seeds the wallet. There is no payment, checkout or email.
import { randomUUID } from 'node:crypto'
import { fromMajor } from '@platform/core'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('returns the original adjustment on a retry after settlement without rolling back the merchant balance', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Expected in-process calls only')
  })
  vi.stubGlobal('fetch', network)
  let clock = Date.parse('2026-12-13T07:30:00Z')
  const cluster = createLocalPlatformCluster({ now: () => new Date(clock) })
  const { adapters, wallet, growthOps, tenancy } = cluster.runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.payment.sandbox && adapters.mail.sandbox).toBe(true)
  const checkout = vi.spyOn(adapters.payment, 'createHostedCheckout')
  const mail = vi.spyOn(adapters.mail, 'sendMail')

  const ip = '192.0.2.45'
  const challenge = await tenancy.requestLoginOtp({ email: 'owner@adjustment.example', ip })
  if (!challenge.codeForLocalDevOnly) throw new Error('Expected synthetic registration')
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: challenge.challengeId,
    code: challenge.codeForLocalDevOnly,
    ip,
    userId: randomUUID(),
    tenantName: 'Fixture Lighting',
    tenantSlug: 'adjustment-lighting',
    idempotencyKey: randomUUID(),
  })
  const tenantId = tenant.id
  const adminSession = randomUUID()
  const opsSession = randomUUID()
  const staffId = randomUUID()
  cluster.registerAdminBearerToken(adminSession, { tenantId, userId: owner.userId, locale: 'en' })
  cluster.registerOpsBearerToken(opsSession, { staffId, staffRole: 'FINANCE_OPS' })
  const gate = wallet.gateForTenant(tenantId)
  const entries = () => wallet.listEntries(tenantId)
  const audit = growthOps.auditLedger
  const opsAction = 'ops.postDisputeAdjustment'
  const ticketId = 'FIXTURE-BILLING-45'
  const reason = 'Synthetic ticket: correct a usage entry'
  const adjustment = { tenantId, ticketId, reason, creditMicros: 250_000, idempotencyKey: randomUUID() }
  const history = () => audit.queryForTenant(tenantId).filter((row) => row.action === 'staff.cross_tenant.' + opsAction)

  async function correct(discardReceipt: boolean) {
    const response = await cluster.fetch(
      new Request('https://ops.platform.local/api/rpc/' + opsAction, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + opsSession, 'content-type': 'application/json' },
        body: JSON.stringify(adjustment),
      }),
    )
    expect(response.status).toBe(200)
    // The service finished. Only the transport to the local caller loses the first response.
    if (discardReceipt) {
      await response.body?.cancel()
      throw new Error('Fixture lost the adjustment receipt')
    }
    return response.json()
  }

  async function readBalance(totalBalanceMicros: number, activeHoldMicros: number) {
    const ledgerBefore = structuredClone(entries())
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/wallet.getSnapshot', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + adminSession, 'content-type': 'application/json' },
        body: '{}',
      }),
    )
    const availableMicros = totalBalanceMicros - activeHoldMicros
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true, data: { exists: true, currency: 'USD', totalBalanceMicros, activeHoldMicros, availableMicros } })
    expect(await gate.available()).toStrictEqual({ availableMicros, currency: 'USD' })
    expect(entries()).toStrictEqual(ledgerBefore)
    expect(entries().reduce((sum, row) => sum + row.deltaMicros, 0)).toBe(totalBalanceMicros)
    expect(wallet.reconcileDaily()).toMatchObject({ ok: true, checkedTenants: 1, gateLedgerMismatches: [] })
  }

  await wallet.topup({ tenantId, channel: 'PROMO_COMPENSATION', amount: fromMajor('10.00', 'USD'), idempotencyKey: randomUUID() })
  await gate.charge({ taskKey: 'site.copy', costMicrosUsd: 1_000_000, idempotencyKey: randomUUID() })
  const hold = await gate.hold({ taskKey: 'site.generate', estimateMicrosUsd: 4_000_000, idempotencyKey: randomUUID() })
  await readBalance(9_000_000, 4_000_000)
  expect(history()).toHaveLength(0)

  clock += 60_000
  await expect(correct(true)).rejects.toThrow('Fixture lost the adjustment receipt')
  await readBalance(9_250_000, 4_000_000)
  const original = structuredClone(entries().at(-1))
  expect(original).toMatchObject({
    id: expect.any(String),
    tenantId,
    kind: 'DISPUTE_ADJUSTMENT',
    currency: 'USD',
    deltaMicros: 250_000,
    balanceAfterMicros: 9_250_000,
    idempotencyKey: adjustment.idempotencyKey,
    createdAtIso: new Date(clock).toISOString(),
    meta: { ticketId, reason },
  })
  const actor = {
    tenantId,
    actorKind: 'STAFF',
    actorId: staffId,
    targetType: 'TENANT',
    targetId: tenantId,
    safeMetadata: { ticketId, reason, staffRole: 'FINANCE_OPS', action: opsAction },
  }
  expect(history()).toMatchObject([actor])
  const firstAudit = structuredClone(history()[0])

  clock += 60_000
  await gate.settle({ holdId: hold.holdId, actualMicrosUsd: 1_500_000, idempotencyKey: randomUUID() })
  await readBalance(7_750_000, 0)
  const settled = structuredClone(entries())
  expect(settled.map(({ kind, deltaMicros, balanceAfterMicros }) => [kind, deltaMicros, balanceAfterMicros])).toStrictEqual([
    ['PROMO_CREDIT', 10_000_000, 10_000_000],
    ['USAGE_CHARGE', -1_000_000, 9_000_000],
    ['DISPUTE_ADJUSTMENT', 250_000, 9_250_000],
    ['HOLD_SETTLE', -1_500_000, 7_750_000],
  ])
  expect(settled.at(-1)?.meta?.holdId).toBe(hold.holdId)

  clock += 60_000
  expect(await correct(false)).toStrictEqual({ ok: true, data: original })
  await readBalance(7_750_000, 0)
  expect(entries()).toStrictEqual(settled)
  // Two authorized Ops calls leave two audit receipts but only one financial entry.
  const traces = history()
  expect(traces).toMatchObject([actor, actor])
  expect(traces[0]).toStrictEqual(firstAudit)
  expect(new Set(traces.map((row) => row.id)).size).toBe(2)
  expect(audit.verifyChainIntegrity().intact).toBe(true)
  for (const spy of [network, checkout, mail]) expect(spy).not.toHaveBeenCalled()
})
