import type { AuditEntry, AuditSink, WalletGate } from '@platform/core'
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createSecurityAndBillingGuardSuite, type LegalDocKind } from '../src/index.ts'

function createTestAuditSink(): AuditSink & { readonly entries: AuditEntry[] } {
  const entries: AuditEntry[] = []
  return {
    entries,
    async record(entry: AuditEntry) {
      entries.push(entry)
    },
  }
}

function createTestSmsWallet(initialMicrosUsd: number) {
  let balanceMicros = initialMicrosUsd
  const charges: Array<{ taskKey: string; costMicrosUsd: number; idempotencyKey: string }> = []
  const chargedIds = new Set<string>()

  const walletGate: WalletGate = {
    async hold({ estimateMicrosUsd }) {
      if (balanceMicros < estimateMicrosUsd) {
        throw new AppError('insufficient_balance', 'insufficient wallet balance for hold')
      }
      balanceMicros -= estimateMicrosUsd
      return { holdId: `hold-${charges.length + 1}`, amountMicros: estimateMicrosUsd, currency: 'USD' }
    },
    async settle() {},
    async release() {},
    async charge({ taskKey, costMicrosUsd, idempotencyKey }) {
      if (chargedIds.has(idempotencyKey)) return
      if (balanceMicros < costMicrosUsd) {
        throw new AppError('insufficient_balance', 'insufficient wallet balance for sms charge')
      }
      balanceMicros -= costMicrosUsd
      chargedIds.add(idempotencyKey)
      charges.push({ taskKey, costMicrosUsd, idempotencyKey })
    },
    async available() {
      return { availableMicros: balanceMicros, currency: 'USD' }
    },
  }

  return {
    walletGate,
    charges,
    getBalanceMicros: () => balanceMicros,
  }
}

function createGuardHarness(initialIso = '2026-11-01T00:00:00.000Z') {
  let nowMs = Date.parse(initialIso)
  const audit = createTestAuditSink()
  const suite = createSecurityAndBillingGuardSuite({
    audit,
    now: () => new Date(nowMs),
  })
  return {
    suite,
    audit,
    getNowMs: () => nowMs,
    setNowMs: (ms: number) => {
      nowMs = ms
    },
    advanceMs: (deltaMs: number) => {
      nowMs += deltaMs
      return nowMs
    },
  }
}

describe('PKG-35 身份安全加强（A1-04/06/08/09/10/11/15）与计费风控税务（A5-04/07/19）', () => {
  it('A1-04 根据 Accept-Language 与东南亚时区准确初始化后台语言与推断国家', () => {
    const { suite } = createGuardHarness()

    const myPref = suite.initializePreferenceFromRegionSignal({
      acceptLanguageHeader: 'en-MY,en;q=0.9',
      browserTimeZone: 'Asia/Kuala_Lumpur',
    })
    expect(myPref).toEqual({
      preferredLocale: 'en',
      timeZone: 'Asia/Kuala_Lumpur',
      inferredCountry: 'MY',
    })

    const vnPref = suite.initializePreferenceFromRegionSignal({
      acceptLanguageHeader: 'vi-VN,vi;q=0.9,en;q=0.7',
      browserTimeZone: 'Asia/Ho_Chi_Minh',
    })
    expect(vnPref).toEqual({
      preferredLocale: 'vi',
      timeZone: 'Asia/Ho_Chi_Minh',
      inferredCountry: 'VN',
    })

    const sgPref = suite.initializePreferenceFromRegionSignal({
      acceptLanguageHeader: 'zh-SG,zh;q=0.9,en;q=0.8',
      browserTimeZone: 'Asia/Singapore',
    })
    expect(sgPref).toEqual({
      preferredLocale: 'zh-CN',
      timeZone: 'Asia/Singapore',
      inferredCountry: 'SG',
    })
  })

  it('A1-11 首次国家登录不报异地告警，切换新国家触发告警且再次同国登录恢复 false', () => {
    const { suite } = createGuardHarness()

    const firstMy = suite.recordLoginGeoAndEvaluateAlert({
      tenantId: 'ten-geo-01',
      userId: 'usr-geo-01',
      countryCode: 'MY',
      deviceLabel: 'Chrome on macOS',
    })
    expect(firstMy.isNewCountryAlert).toBe(false)
    expect(firstMy.previousCountries).toEqual([])

    const switchSg = suite.recordLoginGeoAndEvaluateAlert({
      tenantId: 'ten-geo-01',
      userId: 'usr-geo-01',
      countryCode: 'SG',
      deviceLabel: 'Safari on iOS',
    })
    expect(switchSg.isNewCountryAlert).toBe(true)
    expect(switchSg.previousCountries).toContain('MY')

    const repeatSg = suite.recordLoginGeoAndEvaluateAlert({
      tenantId: 'ten-geo-01',
      userId: 'usr-geo-01',
      countryCode: 'SG',
      deviceLabel: 'Safari on iOS',
    })
    expect(repeatSg.isNewCountryAlert).toBe(false)

    const isolatedUser = suite.recordLoginGeoAndEvaluateAlert({
      tenantId: 'ten-geo-02',
      userId: 'usr-geo-02',
      countryCode: 'VN',
      deviceLabel: 'Edge on Windows',
    })
    expect(isolatedUser.isNewCountryAlert).toBe(false)
  })

  it('A1-06 enrollTotp2fa 生成合法 Base32 密钥、otpauth URI 与 10 个不重复恢复码并凭当前动态码启用', () => {
    const { suite, getNowMs } = createGuardHarness()
    const t0 = getNowMs()

    const bundle = suite.enrollTotp2fa({
      userId: 'usr-totp-01',
      accountEmail: 'owner@demo-merchant.example',
    })

    expect(bundle.userId).toBe('usr-totp-01')
    expect(bundle.base32Key).toMatch(/^[A-Z2-7]+=*$/)
    expect(bundle.base32Key.replace(/=+$/, '').length).toBeGreaterThanOrEqual(16)
    expect(bundle.otpauthUri.startsWith('otpauth://totp/')).toBe(true)
    expect(bundle.otpauthUri).toContain(bundle.base32Key)
    expect(bundle.recoveryCodesPlainOnce).toHaveLength(10)
    expect(new Set(bundle.recoveryCodesPlainOnce).size).toBe(10)

    const currentCode = suite.generateCurrentTotpCodeForTestOrClient(bundle.base32Key, t0)
    expect(currentCode).toMatch(/^\d{6}$/)

    const enabled = suite.verifyAndEnableTotp2fa({
      userId: 'usr-totp-01',
      code: currentCode,
      timestampMs: t0,
    })
    expect(enabled).toEqual({ enabled: true })
  })

  it('A1-06 verifyTotpStep 支持 ±1 时间步容差并拒绝错误码与超窗过期码', () => {
    const { suite, getNowMs, setNowMs } = createGuardHarness()
    const t0 = getNowMs()

    const bundle = suite.enrollTotp2fa({
      userId: 'usr-totp-drift',
      accountEmail: 'drift@demo-merchant.example',
    })
    const enableCode = suite.generateCurrentTotpCodeForTestOrClient(bundle.base32Key, t0)
    suite.verifyAndEnableTotp2fa({ userId: 'usr-totp-drift', code: enableCode, timestampMs: t0 })

    // 测试 -1 时间步（前一个 30s 窗口）有效
    const tMinusCheck = t0 + 90_000
    setNowMs(tMinusCheck)
    const minusOneStepCode = suite.generateCurrentTotpCodeForTestOrClient(bundle.base32Key, tMinusCheck - 30_000)
    expect(suite.verifyTotpStep({ userId: 'usr-totp-drift', code: minusOneStepCode, timestampMs: tMinusCheck })).toEqual({ verified: true })

    // 测试 +1 时间步（后一个 30s 窗口）有效
    const tPlusCheck = t0 + 180_000
    setNowMs(tPlusCheck)
    const plusOneStepCode = suite.generateCurrentTotpCodeForTestOrClient(bundle.base32Key, tPlusCheck + 30_000)
    expect(suite.verifyTotpStep({ userId: 'usr-totp-drift', code: plusOneStepCode, timestampMs: tPlusCheck })).toEqual({ verified: true })

    // 测试错误码与远超 ±1 步的过期码被 AppError 拒绝
    const tInvalidCheck = t0 + 300_000
    setNowMs(tInvalidCheck)
    const validWindowCodes = new Set([
      suite.generateCurrentTotpCodeForTestOrClient(bundle.base32Key, tInvalidCheck - 30_000),
      suite.generateCurrentTotpCodeForTestOrClient(bundle.base32Key, tInvalidCheck),
      suite.generateCurrentTotpCodeForTestOrClient(bundle.base32Key, tInvalidCheck + 30_000),
    ])
    const guaranteedWrongCode = ['111111', '222222', '333333', '444444'].find((c) => !validWindowCodes.has(c)) ?? '999999'

    expect(() => suite.verifyTotpStep({ userId: 'usr-totp-drift', code: guaranteedWrongCode, timestampMs: tInvalidCheck })).toThrow(AppError)

    const farExpiredCode = suite.generateCurrentTotpCodeForTestOrClient(bundle.base32Key, tInvalidCheck - 150_000)
    if (!validWindowCodes.has(farExpiredCode)) {
      expect(() => suite.verifyTotpStep({ userId: 'usr-totp-drift', code: farExpiredCode, timestampMs: tInvalidCheck })).toThrow(AppError)
    }
  })

  it('A1-06 同一 6 位 TOTP 动态码在同一 30s 时间窗口内二次重放必须抛 AppError 拒绝', () => {
    const { suite, getNowMs, setNowMs } = createGuardHarness()
    const t0 = getNowMs()

    const bundle = suite.enrollTotp2fa({
      userId: 'usr-totp-replay',
      accountEmail: 'replay@demo-merchant.example',
    })
    suite.verifyAndEnableTotp2fa({
      userId: 'usr-totp-replay',
      code: suite.generateCurrentTotpCodeForTestOrClient(bundle.base32Key, t0),
      timestampMs: t0,
    })

    const tWindow = t0 + 60_000
    setNowMs(tWindow)
    const stepCode = suite.generateCurrentTotpCodeForTestOrClient(bundle.base32Key, tWindow)

    expect(suite.verifyTotpStep({ userId: 'usr-totp-replay', code: stepCode, timestampMs: tWindow })).toEqual({
      verified: true,
    })

    setNowMs(tWindow + 5_000)
    expect(() => suite.verifyTotpStep({ userId: 'usr-totp-replay', code: stepCode, timestampMs: tWindow + 5_000 })).toThrow(AppError)
  })

  it('A1-08 consumeRecoveryCodeOnce 核销后 remainingCodes 递减为 9，同一恢复码二次使用抛 AppError', () => {
    const { suite, getNowMs } = createGuardHarness()
    const t0 = getNowMs()

    const bundle = suite.enrollTotp2fa({
      userId: 'usr-recovery-01',
      accountEmail: 'recovery@demo-merchant.example',
    })
    suite.verifyAndEnableTotp2fa({
      userId: 'usr-recovery-01',
      code: suite.generateCurrentTotpCodeForTestOrClient(bundle.base32Key, t0),
      timestampMs: t0,
    })

    const firstRecovery = bundle.recoveryCodesPlainOnce[0]
    const secondRecovery = bundle.recoveryCodesPlainOnce[1]
    expect(firstRecovery).toBeDefined()
    expect(secondRecovery).toBeDefined()

    const firstResult = suite.consumeRecoveryCodeOnce({
      userId: 'usr-recovery-01',
      recoveryCode: firstRecovery as string,
    })
    expect(firstResult).toEqual({ remainingCodes: 9 })

    // 同一恢复码二次使用必须拒绝
    expect(() =>
      suite.consumeRecoveryCodeOnce({
        userId: 'usr-recovery-01',
        recoveryCode: firstRecovery as string,
      }),
    ).toThrow(AppError)

    // 伪造恢复码必须拒绝且不扣减剩余数量
    expect(() =>
      suite.consumeRecoveryCodeOnce({
        userId: 'usr-recovery-01',
        recoveryCode: 'test-fake-recovery-0000',
      }),
    ).toThrow(AppError)

    const secondResult = suite.consumeRecoveryCodeOnce({
      userId: 'usr-recovery-01',
      recoveryCode: secondRecovery as string,
    })
    expect(secondResult).toEqual({ remainingCodes: 8 })
  })

  it('A1-08 所有者丢失 2FA 申诉触发全员通知与精确 72 小时冷却期，未满期拒绝、满 72 小时可完成', () => {
    const { suite, advanceMs } = createGuardHarness('2026-11-10T08:00:00.000Z')

    const recoveryCase = suite.initiateOwner2faLossRecovery({
      tenantId: 'ten-owner-72h',
      ownerUserId: 'usr-owner-72h',
    })

    expect(recoveryCase.status).toBe('PENDING_COOLDOWN')
    expect(recoveryCase.notifiedAllMembers).toBe(true)
    expect(Date.parse(recoveryCase.maturesAtIso) - Date.parse(recoveryCase.requestedAtIso)).toBe(72 * 3_600_000)

    // 推进 71 小时（未满 72 小时），尝试完成必须抛 AppError
    advanceMs(71 * 3_600_000)
    expect(() => suite.completeOwner2faLossRecoveryAfter72h(recoveryCase.caseId)).toThrow(AppError)

    // 再推进 1 小时零 1 秒（满 72 小时），允许完成
    advanceMs(3_600_000 + 1_000)
    const completed = suite.completeOwner2faLossRecoveryAfter72h(recoveryCase.caseId)
    expect(completed.status).toBe('COMPLETED')
  })

  it('A1-08 冷却期内原所有者撤销申诉立即置 CANCELLED_BY_OWNER，后续满 72 小时亦无法完成', () => {
    const { suite, advanceMs } = createGuardHarness('2026-11-12T00:00:00.000Z')

    const recoveryCase = suite.initiateOwner2faLossRecovery({
      tenantId: 'ten-owner-cancel',
      ownerUserId: 'usr-owner-cancel',
    })

    advanceMs(12 * 3_600_000)
    const cancelled = suite.cancelOwner2faLossRecovery(recoveryCase.caseId)
    expect(cancelled.status).toBe('CANCELLED_BY_OWNER')

    advanceMs(65 * 3_600_000)
    expect(() => suite.completeOwner2faLossRecoveryAfter72h(recoveryCase.caseId)).toThrow(AppError)
  })

  it('A1-09 签齐五份必签协议后通过门禁，发布 DPA v2.0 重大更新后未重签前拦截、重签后恢复通过', () => {
    const { suite } = createGuardHarness()
    const requiredDocs: readonly LegalDocKind[] = ['TERMS', 'DPA', 'PRIVACY', 'AI_NOTICE', 'ACCEPTABLE_USE']

    for (const docKind of requiredDocs) {
      suite.publishLegalDocRequirement({ docKind, version: 'v1.0', requiresReconsent: true })
    }

    // 未签齐前拦截
    expect(() => suite.assertAllRequiredLegalDocsAccepted('ten-legal-01')).toThrow(AppError)

    for (const docKind of requiredDocs) {
      suite.acceptLegalDocumentVersion({
        tenantId: 'ten-legal-01',
        userId: 'usr-legal-owner',
        docKind,
        version: 'v1.0',
      })
    }

    const initialCheck = suite.assertAllRequiredLegalDocsAccepted('ten-legal-01')
    expect(initialCheck.compliant).toBe(true)
    expect(initialCheck.acceptedVersions).toMatchObject({
      TERMS: 'v1.0',
      DPA: 'v1.0',
      PRIVACY: 'v1.0',
      AI_NOTICE: 'v1.0',
      ACCEPTABLE_USE: 'v1.0',
    })

    // 平台发布 DPA v2.0 重大变更（requiresReconsent: true），未重签前必须拦截
    suite.publishLegalDocRequirement({ docKind: 'DPA', version: 'v2.0', requiresReconsent: true })
    expect(() => suite.assertAllRequiredLegalDocsAccepted('ten-legal-01')).toThrow(AppError)

    // 重签 DPA v2.0 后恢复合规通过
    suite.acceptLegalDocumentVersion({
      tenantId: 'ten-legal-01',
      userId: 'usr-legal-owner',
      docKind: 'DPA',
      version: 'v2.0',
    })
    const reconsentedCheck = suite.assertAllRequiredLegalDocsAccepted('ten-legal-01')
    expect(reconsentedCheck.compliant).toBe(true)
    expect(reconsentedCheck.acceptedVersions.DPA).toBe('v2.0')
  })

  it('A1-10 内测邀请码开关关闭时无码放行，开启后拦截无码、过期码与超次数邀请码并扣减剩余次数', () => {
    const { suite } = createGuardHarness('2026-11-15T12:00:00.000Z')

    suite.setBetaInviteGateEnabled(false)
    expect(suite.redeemBetaInviteIfRequired()).toEqual({ allowed: true, remainingUses: null })

    suite.setBetaInviteGateEnabled(true)
    expect(() => suite.redeemBetaInviteIfRequired()).toThrow(AppError)
    expect(() => suite.redeemBetaInviteIfRequired('BETA-UNKNOWN')).toThrow(AppError)

    suite.createBetaInviteCode({
      code: 'BETA-EXPIRED-2026',
      maxUses: 5,
      expiresAtIso: '2026-11-14T23:59:59.000Z',
    })
    expect(() => suite.redeemBetaInviteIfRequired('BETA-EXPIRED-2026')).toThrow(AppError)

    suite.createBetaInviteCode({
      code: 'BETA-VALID-DUO',
      maxUses: 2,
      expiresAtIso: '2026-12-31T23:59:59.000Z',
    })
    expect(suite.redeemBetaInviteIfRequired('BETA-VALID-DUO')).toEqual({ allowed: true, remainingUses: 1 })
    expect(suite.redeemBetaInviteIfRequired('BETA-VALID-DUO')).toEqual({ allowed: true, remainingUses: 0 })
    expect(() => suite.redeemBetaInviteIfRequired('BETA-VALID-DUO')).toThrow(AppError)
  })

  it('A1-15 手机号短信 OTP 严格校验 E.164 格式，传入 walletGate 时按次扣减微美元且验证码一次性失效', async () => {
    const { suite } = createGuardHarness()

    await expect(suite.requestPhoneSmsOtp({ phoneE164: '0123456789' })).rejects.toThrow(AppError)
    await expect(suite.requestPhoneSmsOtp({ phoneE164: '+60-12-0000101' })).rejects.toThrow(AppError)
    await expect(suite.requestPhoneSmsOtp({ phoneE164: 'invalid-phone' })).rejects.toThrow(AppError)

    const emptyWallet = createTestSmsWallet(0)
    await expect(
      suite.requestPhoneSmsOtp({
        phoneE164: '+60120000101',
        tenantIdForBilling: 'ten-sms-empty',
        walletGate: emptyWallet.walletGate,
      }),
    ).rejects.toThrow(AppError)

    const fundedWallet = createTestSmsWallet(500_000)
    const otpReq = await suite.requestPhoneSmsOtp({
      phoneE164: '+60120000101',
      tenantIdForBilling: 'ten-sms-01',
      walletGate: fundedWallet.walletGate,
    })

    expect(otpReq.chargedSmsMicrosUsd).toBeGreaterThan(0)
    expect(fundedWallet.getBalanceMicros()).toBe(500_000 - otpReq.chargedSmsMicrosUsd)
    expect(fundedWallet.charges).toHaveLength(1)
    expect(otpReq.devCode).toMatch(/^\d{6}$/)

    const wrongOtp = otpReq.devCode === '000000' ? '111111' : '000000'
    expect(() => suite.verifyPhoneSmsOtp({ challengeId: otpReq.challengeId, code: wrongOtp })).toThrow(AppError)

    const verified = suite.verifyPhoneSmsOtp({ challengeId: otpReq.challengeId, code: otpReq.devCode })
    expect(verified).toEqual({ phoneE164: '+60120000101' })

    // 同一短信验证码二次使用必须失效拒绝
    expect(() => suite.verifyPhoneSmsOtp({ challengeId: otpReq.challengeId, code: otpReq.devCode })).toThrow(AppError)
  })

  it('A5-04 公开价目表首次发布与下调价格可立即生效，上调单价提前量不足 30 天抛 AppError 硬拦截', () => {
    const { suite } = createGuardHarness('2026-11-01T00:00:00.000Z')

    const v1 = suite.publishPriceSheetVersion({
      versionId: 'ps-2026-11-v1',
      publishedAtIso: '2026-11-01T00:00:00.000Z',
      effectiveFromIso: '2026-11-01T00:00:00.000Z',
      ratesMicrosUsd: {
        'model.text_1k': 3_000,
        'sms.otp': 50_000,
      },
    })
    expect(v1.versionId).toBe('ps-2026-11-v1')
    expect(suite.getActivePriceSheet('2026-11-02T00:00:00.000Z')?.versionId).toBe('ps-2026-11-v1')

    // 降价版本无需提前 30 天即可立即生效
    const v1Drop = suite.publishPriceSheetVersion({
      versionId: 'ps-2026-11-drop',
      publishedAtIso: '2026-11-05T00:00:00.000Z',
      effectiveFromIso: '2026-11-05T00:00:00.000Z',
      ratesMicrosUsd: {
        'model.text_1k': 2_400,
        'sms.otp': 50_000,
      },
    })
    expect(v1Drop.versionId).toBe('ps-2026-11-drop')
    expect(suite.getActivePriceSheet('2026-11-05T00:00:00.000Z')?.ratesMicrosUsd['model.text_1k']).toBe(2_400)

    // 涨价但仅提前 10 天（不足 30 天）必须抛 AppError 拦截
    expect(() =>
      suite.publishPriceSheetVersion({
        versionId: 'ps-2026-11-illegal-hike',
        publishedAtIso: '2026-11-10T00:00:00.000Z',
        effectiveFromIso: '2026-11-20T00:00:00.000Z',
        ratesMicrosUsd: {
          'model.text_1k': 2_400,
          'sms.otp': 65_000,
        },
      }),
    ).toThrow(AppError)
  })

  it('A5-04 满 30 天提前量的涨价价目表允许发布，生效日前返回旧价、生效日后切换为新价', () => {
    const { suite } = createGuardHarness('2026-11-01T00:00:00.000Z')

    suite.publishPriceSheetVersion({
      versionId: 'ps-base-v1',
      publishedAtIso: '2026-11-01T00:00:00.000Z',
      effectiveFromIso: '2026-11-01T00:00:00.000Z',
      ratesMicrosUsd: {
        'model.text_1k': 2_500,
        'sms.otp': 45_000,
      },
    })

    const v2Hike = suite.publishPriceSheetVersion({
      versionId: 'ps-hike-v2',
      publishedAtIso: '2026-11-10T00:00:00.000Z',
      effectiveFromIso: '2026-12-11T00:00:00.000Z',
      ratesMicrosUsd: {
        'model.text_1k': 3_200,
        'sms.otp': 55_000,
      },
    })
    expect(v2Hike.versionId).toBe('ps-hike-v2')

    const beforeEffective = suite.getActivePriceSheet('2026-12-10T23:59:59.000Z')
    expect(beforeEffective?.versionId).toBe('ps-base-v1')
    expect(beforeEffective?.ratesMicrosUsd['sms.otp']).toBe(45_000)

    const afterEffective = suite.getActivePriceSheet('2026-12-11T00:00:00.000Z')
    expect(afterEffective?.versionId).toBe('ps-hike-v2')
    expect(afterEffective?.ratesMicrosUsd['sms.otp']).toBe(55_000)
  })

  it('A5-07 自动充值：余额高于阈值不触发，低于阈值自动扣卡递增计数，达月度上限后停止扣卡', async () => {
    const { suite } = createGuardHarness('2026-11-03T10:00:00.000Z')

    suite.configureAutoTopup({
      tenantId: 'ten-autotopup-cap',
      enabled: true,
      triggerBelowMicros: 10_000_000,
      topupAmountMinor: 5_000,
      currency: 'USD',
      maxAutoTopupsPerMonth: 2,
    })

    const chargedCalls: Array<{ amountMinor: number; currency: string }> = []
    const chargeCardFn = async (amountMinor: number, currency: string) => {
      chargedCalls.push({ amountMinor, currency })
      return { succeeded: true }
    }

    // 高于阈值不触发
    const aboveRes = await suite.evaluateAndRunAutoTopup({
      tenantId: 'ten-autotopup-cap',
      currentAvailableMicros: 12_000_000,
      chargeCardFn,
    })
    expect(aboveRes.triggered).toBe(false)
    expect(aboveRes.charged).toBe(false)
    expect(chargedCalls).toHaveLength(0)

    // 第 1 次低于阈值扣卡充值
    const firstTopup = await suite.evaluateAndRunAutoTopup({
      tenantId: 'ten-autotopup-cap',
      currentAvailableMicros: 8_000_000,
      chargeCardFn,
    })
    expect(firstTopup).toMatchObject({
      triggered: true,
      charged: true,
      autoDisabledToManual: false,
      monthlyUsedCount: 1,
    })

    // 第 2 次低于阈值扣卡充值（达月上限 2 次）
    const secondTopup = await suite.evaluateAndRunAutoTopup({
      tenantId: 'ten-autotopup-cap',
      currentAvailableMicros: 7_500_000,
      chargeCardFn,
    })
    expect(secondTopup).toMatchObject({
      triggered: true,
      charged: true,
      autoDisabledToManual: false,
      monthlyUsedCount: 2,
    })
    expect(chargedCalls).toEqual([
      { amountMinor: 5_000, currency: 'USD' },
      { amountMinor: 5_000, currency: 'USD' },
    ])

    // 第 3 次低于阈值，因已达 maxAutoTopupsPerMonth 上限，不再扣卡
    const cappedRes = await suite.evaluateAndRunAutoTopup({
      tenantId: 'ten-autotopup-cap',
      currentAvailableMicros: 6_000_000,
      chargeCardFn,
    })
    expect(cappedRes.charged).toBe(false)
    expect(cappedRes.monthlyUsedCount).toBe(2)
    expect(chargedCalls).toHaveLength(2)
  })

  it('A5-07 自动充值：扣卡连续失败时自动降级关闭（autoDisabledToManual: true），后续不再反复扣卡', async () => {
    const { suite } = createGuardHarness('2026-11-04T10:00:00.000Z')

    suite.configureAutoTopup({
      tenantId: 'ten-autotopup-fail',
      enabled: true,
      triggerBelowMicros: 10_000_000,
      topupAmountMinor: 10_000,
      currency: 'MYR',
      maxAutoTopupsPerMonth: 5,
    })

    let failedAttempts = 0
    let autoDisabled = false

    for (let i = 0; i < 3; i++) {
      const res = await suite.evaluateAndRunAutoTopup({
        tenantId: 'ten-autotopup-fail',
        currentAvailableMicros: 2_000_000,
        chargeCardFn: async () => {
          failedAttempts += 1
          return { succeeded: false }
        },
      })
      expect(res.charged).toBe(false)
      if (res.autoDisabledToManual) {
        autoDisabled = true
        break
      }
    }

    expect(autoDisabled).toBe(true)
    expect(failedAttempts).toBeGreaterThanOrEqual(2)
    expect(failedAttempts).toBeLessThanOrEqual(3)

    // 降级为手动充值后，后续即便余额低于阈值也不再发起扣卡请求
    let callsAfterDisable = 0
    const afterDisableRes = await suite.evaluateAndRunAutoTopup({
      tenantId: 'ten-autotopup-fail',
      currentAvailableMicros: 1_000_000,
      chargeCardFn: async () => {
        callsAfterDisable += 1
        return { succeeded: true }
      },
    })
    expect(afterDisableRes.charged).toBe(false)
    expect(callsAfterDisable).toBe(0)
  })

  it('A5-19 issueFormalRechargeInvoice 输出马来西亚 MY_SDN_BHD 主体、SST 税额拆分与 MyInvois 电子发票载荷', () => {
    const { suite } = createGuardHarness('2026-11-20T09:30:00.000Z')

    const myInvoice = suite.issueFormalRechargeInvoice({
      tenantId: 'ten-inv-my',
      billingEntity: 'MY_SDN_BHD',
      buyerLegalName: 'Selangor Demo Manufacturing Sdn. Bhd.',
      buyerCountry: 'MY',
      buyerTaxId: 'C-0000123456',
      currency: 'MYR',
      paidTotalMinor: 108_000,
    })

    expect(myInvoice.invoiceNumber.length).toBeGreaterThan(0)
    expect(myInvoice.billingEntity).toBe('MY_SDN_BHD')
    expect(myInvoice.legalIssuerName).toMatch(/sdn\.?\s*bhd/i)
    expect(myInvoice.issuerTaxRegNo.length).toBeGreaterThan(0)
    expect(myInvoice.currency).toBe('MYR')
    expect(Number.isSafeInteger(myInvoice.subtotalMinor)).toBe(true)
    expect(Number.isSafeInteger(myInvoice.taxMinor)).toBe(true)
    expect(Number.isSafeInteger(myInvoice.totalMinor)).toBe(true)
    expect(myInvoice.subtotalMinor).toBeGreaterThan(0)
    expect(myInvoice.taxRateBps).toBeGreaterThan(0)
    expect(myInvoice.taxMinor).toBeGreaterThan(0)
    expect(myInvoice.subtotalMinor + myInvoice.taxMinor).toBe(myInvoice.totalMinor)
    expect(myInvoice.myInvoisStructuredPayload).not.toBeNull()
    expect(Object.keys(myInvoice.myInvoisStructuredPayload ?? {}).length).toBeGreaterThan(0)
  })

  it('A5-19 issueFormalRechargeInvoice 输出美国 US_INC 主体正式收据且整数金额精确闭合', () => {
    const { suite } = createGuardHarness('2026-11-20T10:00:00.000Z')

    const myInvoice = suite.issueFormalRechargeInvoice({
      tenantId: 'ten-inv-seq-1',
      billingEntity: 'MY_SDN_BHD',
      buyerLegalName: 'Penang Precision Demo Sdn. Bhd.',
      buyerCountry: 'MY',
      currency: 'MYR',
      paidTotalMinor: 54_000,
    })

    const usInvoice = suite.issueFormalRechargeInvoice({
      tenantId: 'ten-inv-us',
      billingEntity: 'US_INC',
      buyerLegalName: 'Pacific Sample Trading LLC',
      buyerCountry: 'US',
      buyerTaxId: null,
      currency: 'USD',
      paidTotalMinor: 25_000,
    })

    expect(usInvoice.invoiceNumber.length).toBeGreaterThan(0)
    expect(usInvoice.invoiceNumber).not.toBe(myInvoice.invoiceNumber)
    expect(usInvoice.billingEntity).toBe('US_INC')
    expect(usInvoice.legalIssuerName).toMatch(/inc\.?/i)
    expect(usInvoice.issuerTaxRegNo.length).toBeGreaterThan(0)
    expect(usInvoice.currency).toBe('USD')
    expect(Number.isSafeInteger(usInvoice.subtotalMinor)).toBe(true)
    expect(Number.isSafeInteger(usInvoice.taxMinor)).toBe(true)
    expect(Number.isSafeInteger(usInvoice.totalMinor)).toBe(true)
    expect(usInvoice.subtotalMinor).toBeGreaterThan(0)
    expect(usInvoice.taxMinor).toBeGreaterThanOrEqual(0)
    expect(usInvoice.subtotalMinor + usInvoice.taxMinor).toBe(usInvoice.totalMinor)
    expect(usInvoice.myInvoisStructuredPayload).toBeNull()
  })
})
