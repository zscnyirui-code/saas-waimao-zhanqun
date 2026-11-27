import {
  AppError,
  convertMicros,
  currencyExponent,
  type FxRate,
  fromMajor,
  MICROS_PER_UNIT,
  money,
  WALLET_CURRENCIES,
  type WalletCurrency,
} from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createBuiltinWalletLedger, MIN_TOPUP_MICROS_USD, THIRD_PARTY_UNIT_COSTS_MICROS_USD, type ThirdPartyFeeKind } from '../src/index.ts'

async function expectAppErrorAsync(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run()
    expect.fail('expected async call to throw AppError')
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    return err as AppError
  }
}

function expectAppErrorSync(run: () => unknown): AppError {
  try {
    run()
    expect.fail('expected sync call to throw AppError')
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    return err as AppError
  }
}

const DAILY_FX_RATES: Record<Exclude<WalletCurrency, 'USD'>, FxRate> = {
  MYR: { base: 'USD', quote: 'MYR', rate: '4.45000000', version: '2026-11-27' },
  SGD: { base: 'USD', quote: 'SGD', rate: '1.34000000', version: '2026-11-27' },
  VND: { base: 'USD', quote: 'VND', rate: '25400.00000000', version: '2026-11-27' },
  CNY: { base: 'USD', quote: 'CNY', rate: '7.25000000', version: '2026-11-27' },
}

function seedDailyFxRates(ledger: ReturnType<typeof createBuiltinWalletLedger>): void {
  for (const fx of Object.values(DAILY_FX_RATES)) {
    ledger.upsertFxRate(fx)
  }
}

describe('A5-08 注册零赠送额度与余额为零零调用', () => {
  it('未充值新租户无赠送额度，available 为 null 或 0，任何冻结或扣费抛 insufficient_balance 且流水为 0', async () => {
    const ledger = createBuiltinWalletLedger()
    const tenantId = 'tenant-new-zero'
    const gate = ledger.gateForTenant(tenantId)

    const snapshot = ledger.getWalletSnapshot(tenantId)
    expect(snapshot).toEqual({
      exists: false,
      currency: null,
      totalBalanceMicros: 0,
      activeHoldMicros: 0,
      availableMicros: 0,
      nonRefundablePromoMicros: 0,
    })

    const avail = await gate.available()
    expect(avail === null || avail.availableMicros === 0).toBe(true)

    const holdErr = await expectAppErrorAsync(() =>
      gate.hold({
        taskKey: 'site.generate',
        estimateMicrosUsd: 100_000,
        idempotencyKey: 'test-idem-zero-hold',
      }),
    )
    expect(holdErr.code).toBe('insufficient_balance')

    const chargeErr = await expectAppErrorAsync(() =>
      gate.charge({
        taskKey: 'intake.extract',
        costMicrosUsd: 50_000,
        idempotencyKey: 'test-idem-zero-charge',
      }),
    )
    expect(chargeErr.code).toBe('insufficient_balance')

    const feeErr = await expectAppErrorAsync(() =>
      ledger.chargeThirdPartyFee({
        tenantId,
        feeKind: 'x_post',
        units: 1,
        idempotencyKey: 'test-idem-zero-fee',
      }),
    )
    expect(feeErr.code).toBe('insufficient_balance')

    expect(ledger.listEntries(tenantId)).toHaveLength(0)
  })

  it('余额消耗归零后不可透支，后续调用均抛 insufficient_balance', async () => {
    const ledger = createBuiltinWalletLedger()
    const tenantId = 'tenant-drained'
    await ledger.topup({
      tenantId,
      amount: fromMajor('10.00', 'USD'),
      channel: 'AIRWALLEX',
      idempotencyKey: 'test-idem-drain-topup',
    })

    const gate = ledger.gateForTenant(tenantId)
    await gate.charge({
      taskKey: 'site.generate',
      costMicrosUsd: 10_000_000,
      idempotencyKey: 'test-idem-drain-spend',
    })

    const snapshot = ledger.getWalletSnapshot(tenantId)
    expect(snapshot.exists).toBe(true)
    expect(snapshot.currency).toBe('USD')
    expect(snapshot.totalBalanceMicros).toBe(0)
    expect(snapshot.availableMicros).toBe(0)

    const avail = await gate.available()
    expect(avail).toEqual({ availableMicros: 0, currency: 'USD' })

    const nextErr = await expectAppErrorAsync(() =>
      gate.charge({
        taskKey: 'site.patch',
        costMicrosUsd: 1,
        idempotencyKey: 'test-idem-drain-overdraft',
      }),
    )
    expect(nextErr.code).toBe('insufficient_balance')
    expect(ledger.getWalletSnapshot(tenantId).totalBalanceMicros).toBe(0)
  })
})

describe('A5-05 / A5-06 五币种开放、首次币种锁定、最低 10 USD 门槛与银行流水防重', () => {
  it('支持全部五种开放币种充值与 exact 10 USD 最低门槛边界', async () => {
    const ledger = createBuiltinWalletLedger()
    seedDailyFxRates(ledger)

    const topups: Array<{ tenantId: string; amount: ReturnType<typeof fromMajor>; expectedCurrency: WalletCurrency }> = [
      { tenantId: 'tenant-cur-usd', amount: fromMajor('10.00', 'USD'), expectedCurrency: 'USD' },
      { tenantId: 'tenant-cur-myr', amount: fromMajor('45.00', 'MYR'), expectedCurrency: 'MYR' },
      { tenantId: 'tenant-cur-sgd', amount: fromMajor('14.00', 'SGD'), expectedCurrency: 'SGD' },
      { tenantId: 'tenant-cur-vnd', amount: fromMajor('260000', 'VND'), expectedCurrency: 'VND' },
      { tenantId: 'tenant-cur-cny', amount: fromMajor('75.00', 'CNY'), expectedCurrency: 'CNY' },
    ]

    expect(WALLET_CURRENCIES).toEqual(['USD', 'MYR', 'SGD', 'VND', 'CNY'])
    expect(MIN_TOPUP_MICROS_USD).toBe(10_000_000)

    for (const item of topups) {
      const res = await ledger.topup({
        tenantId: item.tenantId,
        amount: item.amount,
        channel: 'AIRWALLEX',
        idempotencyKey: `test-idem-open-${item.expectedCurrency}`,
      })
      expect(res.currency).toBe(item.expectedCurrency)
      expect(res.deduplicated).toBe(false)
      expect(res.balanceMicros).toBeGreaterThan(0)

      const snap = ledger.getWalletSnapshot(item.tenantId)
      expect(snap.exists).toBe(true)
      expect(snap.currency).toBe(item.expectedCurrency)
      expect(snap.availableMicros).toBe(res.balanceMicros)
    }
  })

  it('拒绝非法币种与非正数充值金额且不污染钱包状态', async () => {
    const ledger = createBuiltinWalletLedger()

    const badCurrencyErr = await expectAppErrorAsync(() =>
      ledger.topup({
        tenantId: 'tenant-bad-cur',
        amount: money(2000, 'EUR'),
        channel: 'STRIPE',
        idempotencyKey: 'test-idem-bad-eur',
      }),
    )
    expect(badCurrencyErr.code).toBe('invalid_input')
    expect(ledger.getWalletSnapshot('tenant-bad-cur').exists).toBe(false)

    const zeroAmountErr = await expectAppErrorAsync(() =>
      ledger.topup({
        tenantId: 'tenant-bad-zero',
        amount: money(0, 'USD'),
        channel: 'AIRWALLEX',
        idempotencyKey: 'test-idem-bad-zero',
      }),
    )
    expect(zeroAmountErr.code).toBe('invalid_input')

    const negativeAmountErr = await expectAppErrorAsync(() =>
      ledger.topup({
        tenantId: 'tenant-bad-neg',
        amount: money(-500, 'USD'),
        channel: 'AIRWALLEX',
        idempotencyKey: 'test-idem-bad-neg',
      }),
    )
    expect(negativeAmountErr.code).toBe('invalid_input')
  })

  it('低于 10 USD 等值的正常充值抛 invalid_input，PROMO_COMPENSATION 除外', async () => {
    const ledger = createBuiltinWalletLedger()
    seedDailyFxRates(ledger)

    const lowUsdErr = await expectAppErrorAsync(() =>
      ledger.topup({
        tenantId: 'tenant-low-usd',
        amount: fromMajor('9.99', 'USD'),
        channel: 'STRIPE',
        idempotencyKey: 'test-idem-low-usd',
      }),
    )
    expect(lowUsdErr.code).toBe('invalid_input')
    expect(ledger.getWalletSnapshot('tenant-low-usd').exists).toBe(false)

    const lowMyrErr = await expectAppErrorAsync(() =>
      ledger.topup({
        tenantId: 'tenant-low-myr',
        amount: fromMajor('44.00', 'MYR'),
        channel: 'AIRWALLEX',
        idempotencyKey: 'test-idem-low-myr',
      }),
    )
    expect(lowMyrErr.code).toBe('invalid_input')
    expect(ledger.getWalletSnapshot('tenant-low-myr').exists).toBe(false)

    const promoRes = await ledger.topup({
      tenantId: 'tenant-promo-small',
      amount: fromMajor('2.50', 'USD'),
      channel: 'PROMO_COMPENSATION',
      idempotencyKey: 'test-idem-promo-small',
    })
    expect(promoRes.balanceMicros).toBe(2_500_000)
    expect(promoRes.currency).toBe('USD')
    expect(promoRes.deduplicated).toBe(false)
  })

  it('首次充值选定币种后再次用不同币种充值抛 conflict', async () => {
    const ledger = createBuiltinWalletLedger()
    seedDailyFxRates(ledger)

    const tenantId = 'tenant-lock-myr'
    await ledger.topup({
      tenantId,
      amount: fromMajor('50.00', 'MYR'),
      channel: 'STRIPE',
      idempotencyKey: 'test-idem-lock-1',
    })

    const conflictErr = await expectAppErrorAsync(() =>
      ledger.topup({
        tenantId,
        amount: fromMajor('20.00', 'USD'),
        channel: 'AIRWALLEX',
        idempotencyKey: 'test-idem-lock-2',
      }),
    )
    expect(conflictErr.code).toBe('conflict')

    const snap = ledger.getWalletSnapshot(tenantId)
    expect(snap.currency).toBe('MYR')
    expect(snap.totalBalanceMicros).toBe(50_000_000)
  })

  it('BANK_TRANSFER 缺 bankReference 抛 invalid_input，同一 bankReference 全局只允许入账一次', async () => {
    const ledger = createBuiltinWalletLedger()

    const missingRefErr = await expectAppErrorAsync(() =>
      ledger.topup({
        tenantId: 'tenant-bank-1',
        amount: fromMajor('100.00', 'USD'),
        channel: 'BANK_TRANSFER',
        idempotencyKey: 'test-idem-bank-missing',
      }),
    )
    expect(missingRefErr.code).toBe('invalid_input')

    const blankRefErr = await expectAppErrorAsync(() =>
      ledger.topup({
        tenantId: 'tenant-bank-1',
        amount: fromMajor('100.00', 'USD'),
        channel: 'BANK_TRANSFER',
        bankReference: '   ',
        idempotencyKey: 'test-idem-bank-blank',
      }),
    )
    expect(blankRefErr.code).toBe('invalid_input')

    const firstCredit = await ledger.topup({
      tenantId: 'tenant-bank-1',
      amount: fromMajor('100.00', 'USD'),
      channel: 'BANK_TRANSFER',
      bankReference: 'test-bank-ref-global-001',
      idempotencyKey: 'test-idem-bank-credit-1',
    })
    expect(firstCredit.balanceMicros).toBe(100_000_000)
    expect(firstCredit.deduplicated).toBe(false)

    const sameTenantReplayNewIdem = await expectAppErrorAsync(() =>
      ledger.topup({
        tenantId: 'tenant-bank-1',
        amount: fromMajor('100.00', 'USD'),
        channel: 'BANK_TRANSFER',
        bankReference: 'test-bank-ref-global-001',
        idempotencyKey: 'test-idem-bank-credit-2',
      }),
    )
    expect(sameTenantReplayNewIdem.code).toBe('conflict')

    const otherTenantReplayNewIdem = await expectAppErrorAsync(() =>
      ledger.topup({
        tenantId: 'tenant-bank-2',
        amount: fromMajor('100.00', 'USD'),
        channel: 'BANK_TRANSFER',
        bankReference: 'test-bank-ref-global-001',
        idempotencyKey: 'test-idem-bank-credit-other',
      }),
    )
    expect(otherTenantReplayNewIdem.code).toBe('conflict')

    expect(ledger.getWalletSnapshot('tenant-bank-1').totalBalanceMicros).toBe(100_000_000)
    expect(ledger.getWalletSnapshot('tenant-bank-2').exists).toBe(false)
  })

  it('相同 idempotencyKey 重放充值返回 deduplicated: true 且不重复加钱', async () => {
    const ledger = createBuiltinWalletLedger()
    const tenantId = 'tenant-topup-idem'

    const first = await ledger.topup({
      tenantId,
      amount: fromMajor('25.00', 'USD'),
      channel: 'BANK_TRANSFER',
      bankReference: 'test-bank-ref-idem-001',
      idempotencyKey: 'test-idem-topup-replay',
    })
    const second = await ledger.topup({
      tenantId,
      amount: fromMajor('25.00', 'USD'),
      channel: 'BANK_TRANSFER',
      bankReference: 'test-bank-ref-idem-001',
      idempotencyKey: 'test-idem-topup-replay',
    })

    expect(first.deduplicated).toBe(false)
    expect(second.deduplicated).toBe(true)
    expect(second.balanceMicros).toBe(25_000_000)
    expect(second.currency).toBe('USD')
    expect(ledger.getWalletSnapshot(tenantId).totalBalanceMicros).toBe(25_000_000)
    expect(ledger.listEntries(tenantId)).toHaveLength(1)
  })
})

describe('A5 验收硬指标 1：同一次扣费重放 10 次只扣 1 次', () => {
  it('相同 idempotencyKey 重放 gate.charge 10 次与 chargeThirdPartyFee 10 次均精确只扣 1 次', async () => {
    const ledger = createBuiltinWalletLedger()
    const tenantId = 'tenant-replay-10'
    await ledger.topup({
      tenantId,
      amount: fromMajor('50.00', 'USD'),
      channel: 'AIRWALLEX',
      idempotencyKey: 'test-idem-replay10-topup',
    })

    const gate = ledger.gateForTenant(tenantId)
    for (let i = 0; i < 10; i += 1) {
      await gate.charge({
        taskKey: 'site.generate',
        costMicrosUsd: 750_000,
        idempotencyKey: 'test-idem-model-charge-10x',
        meta: { attempt: i + 1 },
      })
    }

    for (let i = 0; i < 10; i += 1) {
      const feeRes = await ledger.chargeThirdPartyFee({
        tenantId,
        feeKind: 'social_aggregator_post',
        units: 2,
        idempotencyKey: 'test-idem-3p-fee-10x',
      })
      expect(feeRes.chargedUsdMicros).toBe(10_400)
      expect(feeRes.chargedWalletMicros).toBe(10_400)
    }

    const snap = ledger.getWalletSnapshot(tenantId)
    expect(snap.totalBalanceMicros).toBe(50_000_000 - 750_000 - 10_400)
    expect(snap.availableMicros).toBe(snap.totalBalanceMicros)

    const entries = ledger.listEntries(tenantId)
    const usageEntries = entries.filter((e) => e.kind === 'USAGE_CHARGE')
    const feeEntries = entries.filter((e) => e.kind === 'THIRD_PARTY_FEE')
    expect(usageEntries).toHaveLength(1)
    expect(feeEntries).toHaveLength(1)
  })
})

describe('A5 验收硬指标 2：50 个并发任务竞争同一钱包绝不出现负数', () => {
  it('50 个并发 gate.hold 竞争仅够 17 个任务的余额，精确 17 成功 33 拒绝且余额非负', async () => {
    const ledger = createBuiltinWalletLedger()
    const tenantId = 'tenant-race-hold-50'
    await ledger.topup({
      tenantId,
      amount: fromMajor('17.00', 'USD'),
      channel: 'STRIPE',
      idempotencyKey: 'test-idem-race-hold-topup',
    })

    const gate = ledger.gateForTenant(tenantId)
    const observedNegativeDuringRace: number[] = []

    const outcomes = await Promise.allSettled(
      Array.from({ length: 50 }, async (_, idx) => {
        const ticket = await gate.hold({
          taskKey: 'site.generate',
          estimateMicrosUsd: 1_000_000,
          idempotencyKey: `test-idem-race-hold-${idx}`,
        })
        const midSnap = ledger.getWalletSnapshot(tenantId)
        if (midSnap.totalBalanceMicros < 0 || midSnap.availableMicros < 0) {
          observedNegativeDuringRace.push(midSnap.availableMicros)
        }
        return ticket
      }),
    )

    const succeeded = outcomes.filter((o) => o.status === 'fulfilled')
    const rejected = outcomes.filter((o): o is PromiseRejectedResult => o.status === 'rejected')

    expect(observedNegativeDuringRace).toEqual([])
    expect(succeeded).toHaveLength(17)
    expect(rejected).toHaveLength(33)
    for (const r of rejected) {
      expect(r.reason).toBeInstanceOf(AppError)
      expect((r.reason as AppError).code).toBe('insufficient_balance')
    }

    const finalSnap = ledger.getWalletSnapshot(tenantId)
    expect(finalSnap.totalBalanceMicros).toBe(17_000_000)
    expect(finalSnap.activeHoldMicros).toBe(17_000_000)
    expect(finalSnap.availableMicros).toBe(0)
  })

  it('50 个并发 gate.charge 竞争仅够 17 个任务的余额，精确 17 成功 33 拒绝且余额精确归零', async () => {
    const ledger = createBuiltinWalletLedger()
    const tenantId = 'tenant-race-charge-50'
    await ledger.topup({
      tenantId,
      amount: fromMajor('17.00', 'USD'),
      channel: 'AIRWALLEX',
      idempotencyKey: 'test-idem-race-charge-topup',
    })

    const gate = ledger.gateForTenant(tenantId)
    const observedNegativeDuringRace: number[] = []

    const outcomes = await Promise.allSettled(
      Array.from({ length: 50 }, async (_, idx) => {
        await gate.charge({
          taskKey: 'site.patch',
          costMicrosUsd: 1_000_000,
          idempotencyKey: `test-idem-race-charge-${idx}`,
        })
        const midSnap = ledger.getWalletSnapshot(tenantId)
        if (midSnap.totalBalanceMicros < 0 || midSnap.availableMicros < 0) {
          observedNegativeDuringRace.push(midSnap.availableMicros)
        }
      }),
    )

    const succeeded = outcomes.filter((o) => o.status === 'fulfilled')
    const rejected = outcomes.filter((o): o is PromiseRejectedResult => o.status === 'rejected')

    expect(observedNegativeDuringRace).toEqual([])
    expect(succeeded).toHaveLength(17)
    expect(rejected).toHaveLength(33)
    for (const r of rejected) {
      expect(r.reason).toBeInstanceOf(AppError)
      expect((r.reason as AppError).code).toBe('insufficient_balance')
    }

    const finalSnap = ledger.getWalletSnapshot(tenantId)
    expect(finalSnap.totalBalanceMicros).toBe(0)
    expect(finalSnap.activeHoldMicros).toBe(0)
    expect(finalSnap.availableMicros).toBe(0)
  })
})

describe('A5-10 冻结、多退少补结算、释放与 1.5 倍熔断确认', () => {
  it('hold 扣减可用余额但不落账，settle 按实际多退少补并支持幂等重放', async () => {
    const ledger = createBuiltinWalletLedger()
    const tenantId = 'tenant-hold-settle'
    await ledger.topup({
      tenantId,
      amount: fromMajor('20.00', 'USD'),
      channel: 'AIRWALLEX',
      idempotencyKey: 'test-idem-hs-topup',
    })

    const gate = ledger.gateForTenant(tenantId)
    const ticket1 = await gate.hold({
      taskKey: 'site.generate',
      estimateMicrosUsd: 5_000_000,
      idempotencyKey: 'test-idem-hs-hold-1',
    })
    const replayTicket1 = await gate.hold({
      taskKey: 'site.generate',
      estimateMicrosUsd: 5_000_000,
      idempotencyKey: 'test-idem-hs-hold-1',
    })
    expect(replayTicket1).toEqual(ticket1)

    const afterHold = ledger.getWalletSnapshot(tenantId)
    expect(afterHold.totalBalanceMicros).toBe(20_000_000)
    expect(afterHold.activeHoldMicros).toBe(5_000_000)
    expect(afterHold.availableMicros).toBe(15_000_000)

    await gate.settle({
      holdId: ticket1.holdId,
      actualMicrosUsd: 3_200_000,
      idempotencyKey: 'test-idem-hs-settle-1',
    })
    await gate.settle({
      holdId: ticket1.holdId,
      actualMicrosUsd: 3_200_000,
      idempotencyKey: 'test-idem-hs-settle-1',
    })

    const afterSettle1 = ledger.getWalletSnapshot(tenantId)
    expect(afterSettle1.totalBalanceMicros).toBe(16_800_000)
    expect(afterSettle1.activeHoldMicros).toBe(0)
    expect(afterSettle1.availableMicros).toBe(16_800_000)

    const ticket2 = await gate.hold({
      taskKey: 'media.render',
      estimateMicrosUsd: 2_000_000,
      idempotencyKey: 'test-idem-hs-hold-2',
    })
    await gate.settle({
      holdId: ticket2.holdId,
      actualMicrosUsd: 3_000_000,
      idempotencyKey: 'test-idem-hs-settle-2',
    })

    const afterSettle2 = ledger.getWalletSnapshot(tenantId)
    expect(afterSettle2.totalBalanceMicros).toBe(13_800_000)
    expect(afterSettle2.activeHoldMicros).toBe(0)
    expect(afterSettle2.availableMicros).toBe(13_800_000)

    const settleEntries = ledger.listEntries(tenantId).filter((e) => e.kind === 'HOLD_SETTLE')
    expect(settleEntries).toHaveLength(2)
  })

  it('实际消耗超过预估 1.5 倍时 settle 抛 precondition_failed 并保留在途冻结', async () => {
    const ledger = createBuiltinWalletLedger()
    const tenantId = 'tenant-hold-breaker'
    await ledger.topup({
      tenantId,
      amount: fromMajor('20.00', 'USD'),
      channel: 'STRIPE',
      idempotencyKey: 'test-idem-hb-topup',
    })

    const gate = ledger.gateForTenant(tenantId)
    const ticket = await gate.hold({
      taskKey: 'video.generate',
      estimateMicrosUsd: 2_000_000,
      idempotencyKey: 'test-idem-hb-hold',
    })

    const err = await expectAppErrorAsync(() =>
      gate.settle({
        holdId: ticket.holdId,
        actualMicrosUsd: 3_000_001,
        idempotencyKey: 'test-idem-hb-settle-over',
      }),
    )
    expect(err.code).toBe('precondition_failed')

    const snap = ledger.getWalletSnapshot(tenantId)
    expect(snap.totalBalanceMicros).toBe(20_000_000)
    expect(snap.activeHoldMicros).toBe(2_000_000)
    expect(snap.availableMicros).toBe(18_000_000)
  })

  it('release 幂等释放全部冻结且禁止跨租户操作他人 holdId', async () => {
    const ledger = createBuiltinWalletLedger()
    const tenantA = 'tenant-hold-owner'
    const tenantB = 'tenant-hold-intruder'

    await ledger.topup({
      tenantId: tenantA,
      amount: fromMajor('20.00', 'USD'),
      channel: 'AIRWALLEX',
      idempotencyKey: 'test-idem-rel-topup-a',
    })
    await ledger.topup({
      tenantId: tenantB,
      amount: fromMajor('20.00', 'USD'),
      channel: 'AIRWALLEX',
      idempotencyKey: 'test-idem-rel-topup-b',
    })

    const gateA = ledger.gateForTenant(tenantA)
    const gateB = ledger.gateForTenant(tenantB)

    const ticketA = await gateA.hold({
      taskKey: 'site.generate',
      estimateMicrosUsd: 4_000_000,
      idempotencyKey: 'test-idem-rel-hold-a',
    })

    const crossReleaseErr = await expectAppErrorAsync(() =>
      gateB.release({
        holdId: ticketA.holdId,
        idempotencyKey: 'test-idem-rel-cross',
      }),
    )
    expect(['forbidden', 'not_found', 'conflict']).toContain(crossReleaseErr.code)
    expect(ledger.getWalletSnapshot(tenantA).activeHoldMicros).toBe(4_000_000)

    await gateA.release({
      holdId: ticketA.holdId,
      idempotencyKey: 'test-idem-rel-a-1',
    })
    await gateA.release({
      holdId: ticketA.holdId,
      idempotencyKey: 'test-idem-rel-a-1',
    })

    const snapA = ledger.getWalletSnapshot(tenantA)
    expect(snapA.totalBalanceMicros).toBe(20_000_000)
    expect(snapA.activeHoldMicros).toBe(0)
    expect(snapA.availableMicros).toBe(20_000_000)
  })
})

describe('A5 验收硬指标 3：五种币种汇率折算精度（误差 <= 1 个最小货币单位）', () => {
  it('同一笔美元消耗在五种币种钱包扣费后按当日汇率折回美元，偏差均不超过 1 个最小货币单位', async () => {
    const ledger = createBuiltinWalletLedger()
    seedDailyFxRates(ledger)

    const initialTopups: Record<WalletCurrency, ReturnType<typeof fromMajor>> = {
      USD: fromMajor('50.00', 'USD'),
      MYR: fromMajor('200.00', 'MYR'),
      SGD: fromMajor('80.00', 'SGD'),
      VND: fromMajor('1000000', 'VND'),
      CNY: fromMajor('300.00', 'CNY'),
    }

    const costMicrosUsd = 1_234_567

    for (const currency of WALLET_CURRENCIES) {
      const tenantId = `tenant-fx-${currency}`
      await ledger.topup({
        tenantId,
        amount: initialTopups[currency],
        channel: 'AIRWALLEX',
        idempotencyKey: `test-idem-fx-topup-${currency}`,
      })

      const gate = ledger.gateForTenant(tenantId)
      await gate.charge({
        taskKey: 'site.generate',
        costMicrosUsd,
        idempotencyKey: `test-idem-fx-charge-${currency}`,
      })

      const usageEntry = ledger.listEntries(tenantId).find((e) => e.kind === 'USAGE_CHARGE')
      expect(usageEntry).toBeDefined()
      if (!usageEntry) continue

      expect(usageEntry.currency).toBe(currency)
      expect(usageEntry.amountUsdMicros).toBe(costMicrosUsd)

      const debitedWalletMicros = Math.abs(usageEntry.deltaMicros)
      const fx = currency === 'USD' ? null : DAILY_FX_RATES[currency]

      if (fx !== null) {
        expect(usageEntry.fxVersion).toBe(fx.version)
        expect(usageEntry.fxRate).toBe(fx.rate)
      }

      const roundTripUsdMicros = convertMicros(debitedWalletMicros, currency, 'USD', fx, 'half_up')
      expect(Math.abs(roundTripUsdMicros - costMicrosUsd)).toBeLessThanOrEqual(10_000)

      const oneMinorInWalletMicros = MICROS_PER_UNIT / 10 ** currencyExponent(currency)
      const expectedWalletMicros = convertMicros(costMicrosUsd, 'USD', currency, fx, 'half_up')
      expect(Math.abs(debitedWalletMicros - expectedWalletMicros)).toBeLessThanOrEqual(oneMinorInWalletMicros)
    }
  })
})

describe('A5-13 / A5-22 月度总预算、分项自动化预算与买家触发日上限', () => {
  it('触发 monthlyTotalCapMicros 后拒绝继续冻结与扣费，次月重置配额', async () => {
    let clockNow = new Date('2026-11-27T10:00:00.000Z')
    const ledger = createBuiltinWalletLedger({ now: () => clockNow })
    const tenantId = 'tenant-budget-monthly'

    await ledger.topup({
      tenantId,
      amount: fromMajor('50.00', 'USD'),
      channel: 'AIRWALLEX',
      idempotencyKey: 'test-idem-bm-topup',
    })
    ledger.setTenantBudget(tenantId, {
      monthlyTotalCapMicros: 3_000_000,
    })

    const gate = ledger.gateForTenant(tenantId)
    await gate.charge({
      taskKey: 'site.generate',
      costMicrosUsd: 2_000_000,
      idempotencyKey: 'test-idem-bm-c1',
    })

    const chargeOverErr = await expectAppErrorAsync(() =>
      gate.charge({
        taskKey: 'site.patch',
        costMicrosUsd: 1_500_000,
        idempotencyKey: 'test-idem-bm-c2',
      }),
    )
    expect(chargeOverErr.code).toBe('budget_exceeded')

    const holdOverErr = await expectAppErrorAsync(() =>
      gate.hold({
        taskKey: 'site.generate',
        estimateMicrosUsd: 1_500_000,
        idempotencyKey: 'test-idem-bm-h1',
      }),
    )
    expect(holdOverErr.code).toBe('budget_exceeded')
    expect(ledger.getWalletSnapshot(tenantId).availableMicros).toBe(48_000_000)

    clockNow = new Date('2026-12-01T01:00:00.000Z')
    await gate.charge({
      taskKey: 'site.patch',
      costMicrosUsd: 1_500_000,
      idempotencyKey: 'test-idem-bm-dec',
    })
    expect(ledger.getWalletSnapshot(tenantId).availableMicros).toBe(46_500_000)
  })

  it('automationMonthlyCapsMicros 按分项控制预算，单项超限不影响其他任务', async () => {
    const ledger = createBuiltinWalletLedger()
    const tenantId = 'tenant-budget-auto'

    await ledger.topup({
      tenantId,
      amount: fromMajor('50.00', 'USD'),
      channel: 'STRIPE',
      idempotencyKey: 'test-idem-ba-topup',
    })
    ledger.setTenantBudget(tenantId, {
      monthlyTotalCapMicros: 20_000_000,
      automationMonthlyCapsMicros: {
        social: 2_000_000,
        weekly_report: 1_500_000,
      },
    })

    const gate = ledger.gateForTenant(tenantId)
    await gate.charge({
      taskKey: 'social.draft',
      costMicrosUsd: 1_500_000,
      idempotencyKey: 'test-idem-ba-soc-1',
    })

    const socialOverErr = await expectAppErrorAsync(() =>
      gate.charge({
        taskKey: 'social.post',
        costMicrosUsd: 600_000,
        idempotencyKey: 'test-idem-ba-soc-2',
      }),
    )
    expect(socialOverErr.code).toBe('budget_exceeded')

    await gate.charge({
      taskKey: 'weekly_report.generate',
      costMicrosUsd: 1_000_000,
      idempotencyKey: 'test-idem-ba-rep-1',
    })
    await gate.charge({
      taskKey: 'site.generate',
      costMicrosUsd: 3_000_000,
      idempotencyKey: 'test-idem-ba-site-1',
    })

    expect(ledger.getWalletSnapshot(tenantId).availableMicros).toBe(50_000_000 - 1_500_000 - 1_000_000 - 3_000_000)
  })

  it('buyerTriggeredDailyCapsMicros 对 inquiry.* 与 chat.* 独立限制每日费用并在次日重置', async () => {
    let clockNow = new Date('2026-11-27T08:00:00.000Z')
    const ledger = createBuiltinWalletLedger({ now: () => clockNow })
    const tenantId = 'tenant-budget-buyer'

    await ledger.topup({
      tenantId,
      amount: fromMajor('50.00', 'USD'),
      channel: 'AIRWALLEX',
      idempotencyKey: 'test-idem-bb-topup',
    })
    ledger.setTenantBudget(tenantId, {
      buyerTriggeredDailyCapsMicros: {
        inquiry: 1_000_000,
        chat: 800_000,
      },
    })

    const gate = ledger.gateForTenant(tenantId)
    await gate.charge({
      taskKey: 'inquiry.summarize',
      costMicrosUsd: 800_000,
      idempotencyKey: 'test-idem-bb-inq-1',
    })

    const inqOverErr = await expectAppErrorAsync(() =>
      gate.charge({
        taskKey: 'inquiry.translate',
        costMicrosUsd: 300_000,
        idempotencyKey: 'test-idem-bb-inq-2',
      }),
    )
    expect(inqOverErr.code).toBe('budget_exceeded')

    await gate.charge({
      taskKey: 'chat.reply',
      costMicrosUsd: 600_000,
      idempotencyKey: 'test-idem-bb-chat-1',
    })

    const chatOverErr = await expectAppErrorAsync(() =>
      gate.charge({
        taskKey: 'chat.reply',
        costMicrosUsd: 300_000,
        idempotencyKey: 'test-idem-bb-chat-2',
      }),
    )
    expect(chatOverErr.code).toBe('budget_exceeded')

    clockNow = new Date('2026-11-28T00:05:00.000Z')
    await gate.charge({
      taskKey: 'inquiry.summarize',
      costMicrosUsd: 800_000,
      idempotencyKey: 'test-idem-bb-inq-day2',
    })
    await gate.charge({
      taskKey: 'chat.reply',
      costMicrosUsd: 600_000,
      idempotencyKey: 'test-idem-bb-chat-day2',
    })

    expect(ledger.getWalletSnapshot(tenantId).availableMicros).toBe(50_000_000 - 1_400_000 - 1_400_000)
  })
})

describe('A5-24 第三方按次费用 +30% 加价', () => {
  it('默认 30% 加价下精确计费（含 social_aggregator_post 4000 -> 5200）并支持加价率区间校验', async () => {
    const ledger = createBuiltinWalletLedger()
    const tenantId = 'tenant-3p-fees'

    await ledger.topup({
      tenantId,
      amount: fromMajor('50.00', 'USD'),
      channel: 'AIRWALLEX',
      idempotencyKey: 'test-idem-3p-topup',
    })

    expect(THIRD_PARTY_UNIT_COSTS_MICROS_USD.social_aggregator_post).toBe(4_000)

    const expectedWith30Pct: Record<ThirdPartyFeeKind, { units: number; expectedUsdMicros: number }> = {
      social_aggregator_post: { units: 1, expectedUsdMicros: 5_200 },
      x_post: { units: 1, expectedUsdMicros: 13_000 },
      kyb_verification: { units: 1, expectedUsdMicros: 2_600_000 },
      login_sms: { units: 2, expectedUsdMicros: 130_000 },
      whatsapp_notification: { units: 3, expectedUsdMicros: 156_000 },
    }

    let totalDeducted = 0
    for (const [feeKind, spec] of Object.entries(expectedWith30Pct) as Array<[ThirdPartyFeeKind, { units: number; expectedUsdMicros: number }]>) {
      const res = await ledger.chargeThirdPartyFee({
        tenantId,
        feeKind,
        units: spec.units,
        idempotencyKey: `test-idem-3p-${feeKind}`,
      })
      expect(res.chargedUsdMicros).toBe(spec.expectedUsdMicros)
      expect(res.chargedWalletMicros).toBe(spec.expectedUsdMicros)
      totalDeducted += spec.expectedUsdMicros
    }

    expect(ledger.getWalletSnapshot(tenantId).totalBalanceMicros).toBe(50_000_000 - totalDeducted)

    ledger.setMarkupBps(2500)
    const afterAdjust = await ledger.chargeThirdPartyFee({
      tenantId,
      feeKind: 'social_aggregator_post',
      units: 1,
      idempotencyKey: 'test-idem-3p-adj-25',
    })
    expect(afterAdjust.chargedUsdMicros).toBe(5_000)

    const badLowMarkup = expectAppErrorSync(() => ledger.setMarkupBps(1500))
    expect(badLowMarkup.code).toBe('invalid_input')
    const badHighMarkup = expectAppErrorSync(() => ledger.setMarkupBps(5500))
    expect(badHighMarkup.code).toBe('invalid_input')

    const badUnitsErr = await expectAppErrorAsync(() =>
      ledger.chargeThirdPartyFee({
        tenantId,
        feeKind: 'x_post',
        units: 0,
        idempotencyKey: 'test-idem-3p-bad-units',
      }),
    )
    expect(badUnitsErr.code).toBe('invalid_input')
  })
})

describe('A5-17 / A5-18 原路退款、运营补偿不可退、高频充退风控与争议冲正', () => {
  it('PROMO_COMPENSATION 计入 nonRefundablePromoMicros，可用于消费但不可退款', async () => {
    const ledger = createBuiltinWalletLedger()
    const promoOnlyTenant = 'tenant-promo-only'

    await ledger.topup({
      tenantId: promoOnlyTenant,
      amount: fromMajor('5.00', 'USD'),
      channel: 'PROMO_COMPENSATION',
      idempotencyKey: 'test-idem-promo-only-topup',
    })

    const snap = ledger.getWalletSnapshot(promoOnlyTenant)
    expect(snap.nonRefundablePromoMicros).toBe(5_000_000)
    expect(snap.availableMicros).toBe(5_000_000)

    const promoRefundErr = await expectAppErrorAsync(() =>
      ledger.requestRefund({
        tenantId: promoOnlyTenant,
        amountMinor: 100,
        idempotencyKey: 'test-idem-promo-only-ref',
      }),
    )
    expect(promoRefundErr.code).toBe('precondition_failed')

    await ledger.gateForTenant(promoOnlyTenant).charge({
      taskKey: 'site.patch',
      costMicrosUsd: 1_000_000,
      idempotencyKey: 'test-idem-promo-spend',
    })
    expect(ledger.getWalletSnapshot(promoOnlyTenant).availableMicros).toBe(4_000_000)

    const mixedTenant = 'tenant-promo-mixed'
    await ledger.topup({
      tenantId: mixedTenant,
      amount: fromMajor('20.00', 'USD'),
      channel: 'STRIPE',
      idempotencyKey: 'test-idem-mixed-paid',
    })
    await ledger.topup({
      tenantId: mixedTenant,
      amount: fromMajor('5.00', 'USD'),
      channel: 'PROMO_COMPENSATION',
      idempotencyKey: 'test-idem-mixed-promo',
    })

    const exceedPaidErr = await expectAppErrorAsync(() =>
      ledger.requestRefund({
        tenantId: mixedTenant,
        amountMinor: 2100,
        idempotencyKey: 'test-idem-mixed-ref-over',
      }),
    )
    expect(exceedPaidErr.code).toBe('precondition_failed')
  })

  it('正常充值含 channelFeeMinor 时退款扣除手续费并支持幂等重放，短期频繁充退触发风控标记', async () => {
    let clockNow = new Date('2026-11-27T01:00:00.000Z')
    const ledger = createBuiltinWalletLedger({ now: () => clockNow })

    const normalTenant = 'tenant-refund-fee'
    await ledger.topup({
      tenantId: normalTenant,
      amount: fromMajor('100.00', 'USD'),
      channel: 'STRIPE',
      channelFeeMinor: 320,
      idempotencyKey: 'test-idem-rf-topup',
    })

    const refund1 = await ledger.requestRefund({
      tenantId: normalTenant,
      idempotencyKey: 'test-idem-rf-req-1',
    })
    expect(refund1.tenantId).toBe(normalTenant)
    expect(refund1.currency).toBe('USD')
    expect(refund1.debitedWalletMicros).toBe(100_000_000)
    expect(refund1.feeDeductedMinor).toBe(320)
    expect(refund1.netPayoutMinor).toBe(9680)
    expect(refund1.flaggedForRiskQueue).toBe(false)

    const replayRefund1 = await ledger.requestRefund({
      tenantId: normalTenant,
      idempotencyKey: 'test-idem-rf-req-1',
    })
    expect(replayRefund1).toEqual(refund1)
    expect(ledger.getWalletSnapshot(normalTenant).availableMicros).toBe(0)

    const riskTenant = 'tenant-refund-risk'
    const refundFlags: boolean[] = []
    for (let cycle = 1; cycle <= 4; cycle += 1) {
      clockNow = new Date(clockNow.getTime() + 10 * 60 * 1000)
      await ledger.topup({
        tenantId: riskTenant,
        amount: fromMajor('20.00', 'USD'),
        channel: 'AIRWALLEX',
        channelFeeMinor: 50,
        idempotencyKey: `test-idem-risk-topup-${cycle}`,
      })
      const r = await ledger.requestRefund({
        tenantId: riskTenant,
        idempotencyKey: `test-idem-risk-refund-${cycle}`,
      })
      refundFlags.push(r.flaggedForRiskQueue)
    }

    expect(refundFlags[0]).toBe(false)
    expect(refundFlags[3]).toBe(true)
  })

  it('postDisputeAdjustment 生成冲正分录并恢复余额且幂等重放不二次入账', async () => {
    const ledger = createBuiltinWalletLedger()
    const tenantId = 'tenant-dispute'

    await ledger.topup({
      tenantId,
      amount: fromMajor('20.00', 'USD'),
      channel: 'AIRWALLEX',
      idempotencyKey: 'test-idem-disp-topup',
    })
    await ledger.gateForTenant(tenantId).charge({
      taskKey: 'site.generate',
      costMicrosUsd: 5_000_000,
      idempotencyKey: 'test-idem-disp-charge',
    })

    const adj1 = await ledger.postDisputeAdjustment({
      tenantId,
      creditMicros: 2_000_000,
      ticketId: 'test-ticket-disp-001',
      reason: 'verified duplicate downstream retry',
      idempotencyKey: 'test-idem-disp-adj-1',
    })
    const adjReplay = await ledger.postDisputeAdjustment({
      tenantId,
      creditMicros: 2_000_000,
      ticketId: 'test-ticket-disp-001',
      reason: 'verified duplicate downstream retry',
      idempotencyKey: 'test-idem-disp-adj-1',
    })

    expect(adj1.kind).toBe('DISPUTE_ADJUSTMENT')
    expect(adj1.tenantId).toBe(tenantId)
    expect(adj1.deltaMicros).toBe(2_000_000)
    expect(adj1.balanceAfterMicros).toBe(17_000_000)
    expect(adjReplay).toEqual(adj1)

    const snap = ledger.getWalletSnapshot(tenantId)
    expect(snap.totalBalanceMicros).toBe(17_000_000)
    expect(snap.availableMicros).toBe(17_000_000)

    const badCreditErr = await expectAppErrorAsync(() =>
      ledger.postDisputeAdjustment({
        tenantId,
        creditMicros: 0,
        ticketId: 'test-ticket-disp-002',
        reason: 'invalid zero credit',
        idempotencyKey: 'test-idem-disp-zero',
      }),
    )
    expect(badCreditErr.code).toBe('invalid_input')
  })
})

describe('A5 验收硬指标 4 + I4：余额闸与账本每日对账、供应商 1% 偏差告警与跨租户隔离', () => {
  it('多租户复杂操作后流水与余额闸零误差对平，且跨租户流水完全隔离', async () => {
    const ledger = createBuiltinWalletLedger()
    seedDailyFxRates(ledger)

    const t1 = 'tenant-recon-usd'
    const t2 = 'tenant-recon-myr'

    await ledger.topup({
      tenantId: t1,
      amount: fromMajor('30.00', 'USD'),
      channel: 'AIRWALLEX',
      idempotencyKey: 'test-idem-rc-t1-topup',
    })
    await ledger.topup({
      tenantId: t2,
      amount: fromMajor('100.00', 'MYR'),
      channel: 'BANK_TRANSFER',
      bankReference: 'test-bank-ref-rc-002',
      idempotencyKey: 'test-idem-rc-t2-topup',
    })

    const g1 = ledger.gateForTenant(t1)
    const g2 = ledger.gateForTenant(t2)

    const h1 = await g1.hold({
      taskKey: 'site.generate',
      estimateMicrosUsd: 4_000_000,
      idempotencyKey: 'test-idem-rc-t1-hold-active',
    })
    const h2 = await g1.hold({
      taskKey: 'site.patch',
      estimateMicrosUsd: 2_000_000,
      idempotencyKey: 'test-idem-rc-t1-hold-settled',
    })
    await g1.settle({
      holdId: h2.holdId,
      actualMicrosUsd: 1_500_000,
      idempotencyKey: 'test-idem-rc-t1-settle',
    })
    await g2.charge({
      taskKey: 'inquiry.summarize',
      costMicrosUsd: 1_000_000,
      idempotencyKey: 'test-idem-rc-t2-charge',
    })
    await ledger.chargeThirdPartyFee({
      tenantId: t1,
      feeKind: 'social_aggregator_post',
      units: 5,
      idempotencyKey: 'test-idem-rc-t1-fee',
    })
    await ledger.postDisputeAdjustment({
      tenantId: t1,
      creditMicros: 500_000,
      ticketId: 'test-ticket-rc-1',
      reason: 'test adjustment',
      idempotencyKey: 'test-idem-rc-t1-adj',
    })

    expect(h1.holdId.length).toBeGreaterThan(0)

    for (const tid of [t1, t2]) {
      const snap = ledger.getWalletSnapshot(tid)
      const entries = ledger.listEntries(tid)
      expect(entries.every((e) => e.tenantId === tid)).toBe(true)
      const ledgerSum = entries.reduce((acc, e) => acc + e.deltaMicros, 0)
      expect(snap.totalBalanceMicros).toBe(ledgerSum)
      expect(snap.availableMicros).toBe(snap.totalBalanceMicros - snap.activeHoldMicros)
      const avail = await ledger.gateForTenant(tid).available()
      expect(avail?.availableMicros).toBe(snap.availableMicros)
    }

    const report = ledger.reconcileDaily()
    expect(report.ok).toBe(true)
    expect(report.checkedTenants).toBe(2)
    expect(report.gateLedgerMismatches).toEqual([])
    expect(report.vendorDriftExceeded).toBe(false)
    expect(report.vendorDriftBps).toBe(0)
  })

  it('reconcileDaily 校验供应商账单偏差：<= 100 bps (1%) 正常通过，> 1% 触发告警', async () => {
    const ledger = createBuiltinWalletLedger()
    await ledger.topup({
      tenantId: 'tenant-vendor-drift',
      amount: fromMajor('20.00', 'USD'),
      channel: 'STRIPE',
      idempotencyKey: 'test-idem-vd-topup',
    })

    const withinBoundary = ledger.reconcileDaily({
      platformRecordedRawUsdMicros: 10_000_000,
      vendorBilledUsdMicros: 10_100_000,
    })
    expect(withinBoundary.ok).toBe(true)
    expect(withinBoundary.vendorDriftExceeded).toBe(false)
    expect(withinBoundary.vendorDriftBps).toBeLessThanOrEqual(100)
    expect(withinBoundary.gateLedgerMismatches).toEqual([])

    const exactZero = ledger.reconcileDaily({
      platformRecordedRawUsdMicros: 10_000_000,
      vendorBilledUsdMicros: 10_000_000,
    })
    expect(exactZero.ok).toBe(true)
    expect(exactZero.vendorDriftExceeded).toBe(false)
    expect(exactZero.vendorDriftBps).toBe(0)

    const vendorHigherOver1Pct = ledger.reconcileDaily({
      platformRecordedRawUsdMicros: 10_000_000,
      vendorBilledUsdMicros: 10_200_000,
    })
    expect(vendorHigherOver1Pct.vendorDriftExceeded).toBe(true)
    expect(vendorHigherOver1Pct.vendorDriftBps).toBeGreaterThan(100)
    expect(vendorHigherOver1Pct.ok).toBe(false)

    const platformHigherOver1Pct = ledger.reconcileDaily({
      platformRecordedRawUsdMicros: 10_200_000,
      vendorBilledUsdMicros: 10_000_000,
    })
    expect(platformHigherOver1Pct.vendorDriftExceeded).toBe(true)
    expect(platformHigherOver1Pct.vendorDriftBps).toBeGreaterThan(100)
    expect(platformHigherOver1Pct.ok).toBe(false)
  })
})
