// A5-10/13/22/25: exercise the public in-memory ledger and its tenant gate.
// A synthetic compensation entry funds each isolated case. No provider or real payment.
import { fromMajor } from '@platform/core'
import { expect, it } from 'vitest'
import { createBuiltinWalletLedger, type TenantBudgetConfig } from '../src/index.ts'

const capMicros = 1_000_000
const cases = [
  {
    scope: '月总预算（跨自动化）',
    budget: { monthlyTotalCapMicros: capMicros },
    task: 'social.draft',
    cancelledTask: 'weekly_report.generate',
    nextTask: 'site.generate',
  },
  {
    scope: '社媒分项月预算',
    budget: { automationMonthlyCapsMicros: { social: capMicros } },
    task: 'social.draft',
    cancelledTask: 'social.post',
    nextTask: 'social.translate',
  },
  {
    scope: '询盘日预算',
    budget: { buyerTriggeredDailyCapsMicros: { inquiry: capMicros } },
    task: 'inquiry.summary',
    cancelledTask: 'inquiry.translate',
    nextTask: 'inquiry.classify',
  },
] satisfies { scope: string; budget: TenantBudgetConfig; task: string; cancelledTask: string; nextTask: string }[]

it.each(cases)('$scope：取消释放预估额，结算只占实际用量，同键重试不重复占用', async ({ budget, task, cancelledTask, nextTask }) => {
  const ledger = createBuiltinWalletLedger({ now: () => new Date('2026-12-13T07:48:00Z') })
  const tenantId = 'fixture-budget'
  await ledger.topup({ tenantId, channel: 'PROMO_COMPENSATION', amount: fromMajor('5.00', 'USD'), idempotencyKey: 'fixture-credit' })
  ledger.setTenantBudget(tenantId, budget)
  const gate = ledger.gateForTenant(tenantId)

  async function expectBalance(total: number, held: number) {
    expect(ledger.getWalletSnapshot(tenantId)).toMatchObject({ totalBalanceMicros: total, activeHoldMicros: held, availableMicros: total - held })
    expect(await gate.available()).toEqual({ currency: 'USD', availableMicros: total - held })
    expect(ledger.listEntries(tenantId).reduce((sum, entry) => sum + entry.deltaMicros, 0)).toBe(total)
    expect(ledger.reconcileDaily()).toMatchObject({ ok: true, checkedTenants: 1, gateLedgerMismatches: [] })
  }

  const charge = (costMicrosUsd: number, idempotencyKey: string) => gate.charge({ taskKey: nextTask, costMicrosUsd, idempotencyKey })
  const estimate = { taskKey: task, estimateMicrosUsd: 600_000, idempotencyKey: 'estimate' }
  const current = await gate.hold(estimate)
  const cancelled = await gate.hold({ taskKey: cancelledTask, estimateMicrosUsd: 400_000, idempotencyKey: 'other-estimate' })
  expect(await gate.hold(estimate)).toEqual(current)

  // The budget is fully reserved, even though the wallet still has USD 4 available.
  await expect(charge(1, 'while-reserved')).rejects.toMatchObject({ code: 'budget_exceeded' })
  await expectBalance(5_000_000, capMicros)

  const release = { holdId: cancelled.holdId, idempotencyKey: 'cancel' }
  await gate.release(release)
  await gate.release(release)
  await expect(charge(400_001, 'above-released')).rejects.toMatchObject({ code: 'budget_exceeded' })
  await expectBalance(5_000_000, 600_000)
  expect(ledger.listEntries(tenantId)).toHaveLength(1)

  const settlement = { holdId: current.holdId, actualMicrosUsd: 350_000, idempotencyKey: 'settle' }
  await gate.settle(settlement)
  await gate.settle(settlement)
  await expectBalance(4_650_000, 0)

  // Only 400,000 released + 250,000 unused estimate can now be spent.
  await expect(charge(650_001, 'above-remainder')).rejects.toMatchObject({ code: 'budget_exceeded' })
  await charge(650_000, 'use-remainder')
  await charge(650_000, 'use-remainder')
  await expect(charge(1, 'after-cap')).rejects.toMatchObject({ code: 'budget_exceeded' })
  await expectBalance(4_000_000, 0)
  expect(ledger.listEntries(tenantId).map(({ kind, taskKey, deltaMicros, balanceAfterMicros }) => [kind, taskKey, deltaMicros, balanceAfterMicros])).toEqual([
    ['PROMO_CREDIT', null, 5_000_000, 5_000_000],
    ['HOLD_SETTLE', task, -350_000, 4_650_000],
    ['USAGE_CHARGE', nextTask, -650_000, 4_000_000],
  ])
})
