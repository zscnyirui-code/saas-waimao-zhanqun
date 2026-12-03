import { AppError, isDataLevel } from '@platform/core'
import { describe, expect, it } from 'vitest'
import type { EdgeRoutePointer, TenantSystemLifecycle } from '../src/index.ts'
import {
  assertNoCardholderData,
  assertSandboxAllowed,
  createAdapterSuite,
  createProvisionOrchestrator,
  OSS_COMPONENT_CATALOG,
  resolveAppProfile,
} from '../src/index.ts'

const TEST_SIGNING_SECRET = 'test-secret-for-local'

const normalizeComponentKey = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '')

function createMockSystem(
  systemCode: string,
  options?: { failFirstPurge?: boolean },
): TenantSystemLifecycle & {
  readonly seededData: Map<string, string[]>
} {
  const seededData = new Map<string, string[]>()
  let shouldFailPurge = options?.failFirstPurge ?? false

  return {
    systemCode,
    seededData,
    async provisionTenant(tenantId: string, _idempotencyKey: string) {
      if (!seededData.has(tenantId)) {
        seededData.set(tenantId, [`init:${tenantId}`])
      }
      return { externalOrgId: `${systemCode}-org-${tenantId}` }
    },
    async suspendTenant(_tenantId: string) {
      return
    },
    async purgeTenantData(tenantId: string) {
      if (shouldFailPurge) {
        shouldFailPurge = false
        throw new AppError('external_unavailable', `${systemCode} temporary purge error`)
      }
      const existing = seededData.get(tenantId) ?? []
      seededData.delete(tenantId)
      return {
        deletedCount: existing.length,
        proofId: `proof-${systemCode}-${tenantId}`,
      }
    },
    async hasAnyTenantData(tenantId: string) {
      return (seededData.get(tenantId)?.length ?? 0) > 0
    },
    async exportTenantData(tenantId: string) {
      const records = [...(seededData.get(tenantId) ?? [])]
      return { exportedCount: records.length, exportId: `exp-${systemCode}-${tenantId}`, sha256: '0'.repeat(64), records }
    },
  }
}

describe('FRZ-06 / ADR-0003 档位守卫与生产防呆', () => {
  it('resolveAppProfile 默认返回 local，支持合法档位并拒绝非法值', () => {
    expect(resolveAppProfile()).toBe('local')
    expect(resolveAppProfile({})).toBe('local')
    expect(resolveAppProfile({ APP_PROFILE: 'local' })).toBe('local')
    expect(resolveAppProfile({ APP_PROFILE: 'staging' })).toBe('staging')
    expect(resolveAppProfile({ APP_PROFILE: 'production' })).toBe('production')

    try {
      resolveAppProfile({ APP_PROFILE: 'prod' })
      expect.fail('expected invalid APP_PROFILE to throw')
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      expect((err as AppError).code).toBe('invalid_input')
    }
  })

  it('production 档位下 assertSandboxAllowed 与 createAdapterSuite 拒绝任何沙盒适配器并抛 precondition_failed', () => {
    expect(() => assertSandboxAllowed('local', 'payment', 'sandbox')).not.toThrow()
    expect(() => assertSandboxAllowed('production', 'payment', 'cloud_live')).not.toThrow()

    try {
      assertSandboxAllowed('production', 'payment', 'sandbox')
      expect.fail('expected production sandbox to throw')
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      expect((err as AppError).code).toBe('precondition_failed')
    }

    try {
      createAdapterSuite({ profile: 'production', signingSecret: TEST_SIGNING_SECRET })
      expect.fail('expected createAdapterSuite(production) to throw')
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      expect((err as AppError).code).toBe('precondition_failed')
    }
  })

  it('local 档位下创建的沙盒适配器及其返回结果全部带 sandbox: true', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    expect(suite.profile).toBe('local')
    expect(suite.auth.impl).toBe('builtin')
    expect(suite.storage.impl).toBe('builtin')
    expect(suite.edgeKv.impl).toBe('builtin')

    expect(suite.payment.impl).toBe('sandbox')
    expect(suite.payment.sandbox).toBe(true)
    expect(suite.mail.impl).toBe('sandbox')
    expect(suite.mail.sandbox).toBe(true)
    expect(suite.social.impl).toBe('sandbox')
    expect(suite.social.sandbox).toBe(true)
    expect(suite.customDomain.impl).toBe('sandbox')
    expect(suite.customDomain.sandbox).toBe(true)
    expect(suite.kyb.impl).toBe('sandbox')
    expect(suite.kyb.sandbox).toBe(true)

    const sslRes = await suite.customDomain.requestHostnameSsl({
      tenantId: 'tenant-local',
      hostname: 'local-shop.example.com',
    })
    expect(sslRes.sandbox).toBe(true)
    expect(sslRes.txtRecordName.length).toBeGreaterThan(0)
    expect(sslRes.txtRecordValue.length).toBeGreaterThan(0)

    const kybRes = await suite.kyb.screenEntity({
      tenantId: 'tenant-local',
      legalName: 'Local Export LLC',
      country: 'US',
      beneficialOwners: [{ name: 'Alice', residencyCountry: 'US' }],
    })
    expect(kybRes.sandbox).toBe(true)
  })
})

describe('J5-01 开源组件清单（OSS_COMPONENT_CATALOG）', () => {
  it('至少登记全部 9 个核心开源系统且每项具备完整治理字段', () => {
    const requiredNine = ['logto', 'litellm', 'lago', 'novu', 'chatwoot', 'triggerdev', 'umami', 'langfuse', 'hyperswitch']

    expect(OSS_COMPONENT_CATALOG.length).toBeGreaterThanOrEqual(9)

    for (const target of requiredNine) {
      const found = OSS_COMPONENT_CATALOG.find(
        (entry) => normalizeComponentKey(entry.code).includes(target) || normalizeComponentKey(entry.name).includes(target),
      )
      expect(found, `missing required component ${target}`).toBeDefined()
    }

    for (const entry of OSS_COMPONENT_CATALOG) {
      expect(entry.code.trim().length).toBeGreaterThan(0)
      expect(entry.name.trim().length).toBeGreaterThan(0)
      expect(entry.roleInPlatform.trim().length).toBeGreaterThan(0)
      expect(entry.license.trim().length).toBeGreaterThan(0)
      expect(typeof entry.stateful).toBe('boolean')
      expect(isDataLevel(entry.maxDataLevel)).toBe(true)
      expect(['builtin', 'sandbox']).toContain(entry.localFallback)
      expect(entry.exitStrategy.trim().length).toBeGreaterThan(0)
      expect(Array.isArray(entry.allowedEgressDomains)).toBe(true)
      for (const domain of entry.allowedEgressDomains) {
        expect(typeof domain).toBe('string')
        expect(domain.trim().length).toBeGreaterThan(0)
      }
    }
  })
})

describe('J5-08 / J5-09 / CH-5 租户开户、失败补偿与跨系统级联删除编排', () => {
  it('幂等建户、单系统删除失败时返回 completed: false，修复重跑后 completed: true 且跨租户隔离', async () => {
    const orchestrator = createProvisionOrchestrator()
    const sysLogto = createMockSystem('logto')
    const sysLago = createMockSystem('lago', { failFirstPurge: true })
    const sysUmami = createMockSystem('umami')

    orchestrator.registerSystem(sysLogto)
    orchestrator.registerSystem(sysLago)
    orchestrator.registerSystem(sysUmami)

    const firstProvision = await orchestrator.provisionAll('tenant-a', 'idem-prov-a-1')
    const replayProvision = await orchestrator.provisionAll('tenant-a', 'idem-prov-a-1')

    expect(firstProvision).toHaveLength(3)
    expect(replayProvision).toEqual(firstProvision)
    expect(orchestrator.getMappings('tenant-a')).toHaveLength(3)
    for (const mapping of firstProvision) {
      expect(mapping.tenantId).toBe('tenant-a')
      expect(mapping.status).toBe('ACTIVE')
      expect(mapping.externalOrgId.length).toBeGreaterThan(0)
    }

    await orchestrator.provisionAll('tenant-b', 'idem-prov-b-1')

    await orchestrator.suspendAll('tenant-a')
    for (const mapping of orchestrator.getMappings('tenant-a')) {
      expect(mapping.status).toBe('SUSPENDED')
    }
    for (const mapping of orchestrator.getMappings('tenant-b')) {
      expect(mapping.status).toBe('ACTIVE')
    }

    const firstPurge = await orchestrator.purgeAll('tenant-a')
    expect(firstPurge.completed).toBe(false)

    const lagoFailed = firstPurge.results.find((r) => r.systemCode === 'lago')
    const logtoOk = firstPurge.results.find((r) => r.systemCode === 'logto')
    const umamiOk = firstPurge.results.find((r) => r.systemCode === 'umami')

    expect(lagoFailed?.ok).toBe(false)
    expect(lagoFailed?.error).toBeDefined()
    expect(logtoOk?.ok).toBe(true)
    expect(logtoOk?.proofId).toBeDefined()
    expect(umamiOk?.ok).toBe(true)
    expect(umamiOk?.proofId).toBeDefined()

    const retryPurge = await orchestrator.purgeAll('tenant-a')
    expect(retryPurge.completed).toBe(true)
    expect(retryPurge.results).toHaveLength(3)
    for (const res of retryPurge.results) {
      expect(res.ok).toBe(true)
      expect(res.proofId).toBeDefined()
      expect((res.proofId ?? '').length).toBeGreaterThan(0)
    }

    expect(await sysLogto.hasAnyTenantData('tenant-a')).toBe(false)
    expect(await sysLago.hasAnyTenantData('tenant-a')).toBe(false)
    expect(await sysUmami.hasAnyTenantData('tenant-a')).toBe(false)

    for (const mapping of orchestrator.getMappings('tenant-a')) {
      expect(mapping.status).toBe('DELETED')
    }

    expect(await sysLogto.hasAnyTenantData('tenant-b')).toBe(true)
    expect(await sysLago.hasAnyTenantData('tenant-b')).toBe(true)
    expect(await sysUmami.hasAnyTenantData('tenant-b')).toBe(true)
    for (const mapping of orchestrator.getMappings('tenant-b')) {
      expect(mapping.status).toBe('ACTIVE')
    }
  })

  it('套件自带 orchestrator 能联动清理所有已注册适配器中的租户数据且保留其他租户', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    await suite.orchestrator.provisionAll('tenant-alpha', 'idem-alpha')
    await suite.orchestrator.provisionAll('tenant-beta', 'idem-beta')

    await suite.storage.putObject({
      tenantId: 'tenant-alpha',
      path: 'docs/spec.txt',
      body: 'alpha',
      contentType: 'text/plain',
    })
    await suite.storage.putObject({
      tenantId: 'tenant-beta',
      path: 'docs/spec.txt',
      body: 'beta',
      contentType: 'text/plain',
    })
    await suite.edgeKv.putRoute({
      hostname: 'alpha.example.com',
      tenantId: 'tenant-alpha',
      releaseId: 'rel-a',
      storagePrefix: 'alpha/rel-a',
    })
    await suite.edgeKv.putRoute({
      hostname: 'beta.example.com',
      tenantId: 'tenant-beta',
      releaseId: 'rel-b',
      storagePrefix: 'beta/rel-b',
    })
    await suite.mail.sendMail({
      tenantId: 'tenant-alpha',
      to: 'buyer@example.com',
      subject: 'Hello',
      bodyText: 'World',
      idempotencyKey: 'mail-alpha-1',
    })
    await suite.mail.sendMail({
      tenantId: 'tenant-beta',
      to: 'buyer@example.com',
      subject: 'Hello Beta',
      bodyText: 'World Beta',
      idempotencyKey: 'mail-beta-1',
    })

    const purge = await suite.orchestrator.purgeAll('tenant-alpha')
    expect(purge.completed).toBe(true)
    expect(purge.results.length).toBeGreaterThan(0)
    for (const item of purge.results) {
      expect(item.ok).toBe(true)
      expect(item.proofId).toBeDefined()
    }

    expect(await suite.storage.hasAnyTenantData('tenant-alpha')).toBe(false)
    expect(await suite.edgeKv.hasAnyTenantData('tenant-alpha')).toBe(false)
    expect(await suite.mail.hasAnyTenantData('tenant-alpha')).toBe(false)

    expect(await suite.storage.hasAnyTenantData('tenant-beta')).toBe(true)
    expect(await suite.edgeKv.hasAnyTenantData('tenant-beta')).toBe(true)
    expect(await suite.mail.hasAnyTenantData('tenant-beta')).toBe(true)
  })
})

describe('原则四与收款验收（PaymentAdapter）', () => {
  it('assertNoCardholderData 与 createHostedCheckout 严禁任何卡号/CVV/16位卡号并抛 validation_failed', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    expect(() => assertNoCardholderData({ orderId: 'ord-1', country: 'US' })).not.toThrow()

    const forbiddenPayloads: Record<string, unknown>[] = [
      { cardNumber: '4111111111111111' },
      { pan: '4111111111111111' },
      { cvv: '123' },
      { cvc: '456' },
      { metadata: { raw: '5500000000000004' } },
    ]

    for (const badPayload of forbiddenPayloads) {
      try {
        assertNoCardholderData(badPayload)
        expect.fail('expected assertNoCardholderData to reject cardholder data')
      } catch (err) {
        expect(err).toBeInstanceOf(AppError)
        expect((err as AppError).code).toBe('validation_failed')
      }

      try {
        await suite.payment.createHostedCheckout({
          tenantId: 'tenant-a',
          requestId: 'req-bad-card',
          channel: 'HYPERSWITCH_PAYPAL',
          amountMinor: 1000,
          currency: 'USD',
          idempotencyKey: `bad-${JSON.stringify(badPayload)}`,
          extraPayload: badPayload,
        })
        expect.fail('expected createHostedCheckout to reject cardholder data')
      } catch (err) {
        expect(err).toBeInstanceOf(AppError)
        expect((err as AppError).code).toBe('validation_failed')
      }
    }
  })

  it('Webhook 验签、连续重放 10 次幂等去重、跨租户隔离与幂等退款', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    const session = await suite.payment.createHostedCheckout({
      tenantId: 'tenant-a',
      requestId: 'req-pay-001',
      channel: 'HYPERSWITCH_PAYPAL',
      amountMinor: 2999,
      currency: 'USD',
      idempotencyKey: 'checkout-idem-1',
    })
    expect(session.status).toBe('PENDING')
    expect(session.sandbox).toBe(true)

    const rawBody = JSON.stringify({
      eventId: 'evt-pay-001',
      tenantId: 'tenant-a',
      requestId: 'req-pay-001',
      status: 'SUCCEEDED',
    })

    try {
      await suite.payment.handleWebhook({
        rawBody,
        signature: 'invalid-signature',
      })
      expect.fail('expected invalid webhook signature to be rejected')
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      expect(['forbidden', 'invalid_input']).toContain((err as AppError).code)
    }

    const validSig = suite.payment.signWebhookPayload(rawBody)

    const firstWebhook = await suite.payment.handleWebhook({
      rawBody,
      signature: validSig,
    })
    expect(firstWebhook.accepted).toBe(true)
    expect(firstWebhook.deduplicated).toBe(false)
    expect(firstWebhook.tenantId).toBe('tenant-a')
    expect(firstWebhook.requestId).toBe('req-pay-001')
    expect(firstWebhook.nextStatus).toBe('SUCCEEDED')
    expect(firstWebhook.sandbox).toBe(true)

    for (let i = 2; i <= 10; i += 1) {
      const replay = await suite.payment.handleWebhook({
        rawBody,
        signature: validSig,
      })
      expect(replay.accepted).toBe(true)
      expect(replay.deduplicated).toBe(true)
      expect(replay.nextStatus).toBe('SUCCEEDED')
      expect(replay.sandbox).toBe(true)
    }

    expect(suite.payment.getSession('tenant-a', 'req-pay-001')?.status).toBe('SUCCEEDED')
    expect(suite.payment.getSession('tenant-b', 'req-pay-001')).toBeNull()

    const refund1 = await suite.payment.refundPayment({
      tenantId: 'tenant-a',
      requestId: 'req-pay-001',
      amountMinor: 2999,
      idempotencyKey: 'refund-idem-1',
    })
    const refund2 = await suite.payment.refundPayment({
      tenantId: 'tenant-a',
      requestId: 'req-pay-001',
      amountMinor: 2999,
      idempotencyKey: 'refund-idem-1',
    })

    expect(refund1.status).toBe('REFUNDED')
    expect(refund1.sandbox).toBe(true)
    expect(refund2.refundId).toBe(refund1.refundId)
    expect(suite.payment.getSession('tenant-a', 'req-pay-001')?.status).toBe('REFUNDED')
  })
})

describe('对象存储与边缘 KV（ObjectStorageAdapter & EdgeKvAdapter）', () => {
  it('ObjectStorageAdapter 跨租户隔离、防路径穿越与短期签名链接校验', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    const meta = await suite.storage.putObject({
      tenantId: 'tenant-a',
      path: 'assets/logo.txt',
      body: 'hello-tenant-a',
      contentType: 'text/plain',
    })
    expect(meta.tenantId).toBe('tenant-a')
    expect(meta.sizeBytes).toBe(14)
    expect(meta.sha256).toMatch(/^[a-f0-9]{64}$/)

    const readA = await suite.storage.getObject({ tenantId: 'tenant-a', path: 'assets/logo.txt' })
    expect(readA).not.toBeNull()
    expect(new TextDecoder().decode(readA!.body)).toBe('hello-tenant-a')

    const readB = await suite.storage.getObject({ tenantId: 'tenant-b', path: 'assets/logo.txt' })
    expect(readB).toBeNull()

    for (const unsafePath of ['../secret.txt', 'assets/../../etc/passwd']) {
      try {
        await suite.storage.putObject({
          tenantId: 'tenant-a',
          path: unsafePath,
          body: 'x',
          contentType: 'text/plain',
        })
        expect.fail('expected path traversal in putObject to throw')
      } catch (err) {
        expect(err).toBeInstanceOf(AppError)
        expect((err as AppError).code).toBe('invalid_input')
      }

      try {
        await suite.storage.getObject({ tenantId: 'tenant-a', path: unsafePath })
        expect.fail('expected path traversal in getObject to throw')
      } catch (err) {
        expect(err).toBeInstanceOf(AppError)
        expect((err as AppError).code).toBe('invalid_input')
      }
    }

    const baseMs = 1_700_000_000_000
    const signedUrl = suite.storage.createSignedReadUrl({
      tenantId: 'tenant-a',
      path: 'assets/logo.txt',
      expiresInSec: 60,
      nowMs: baseMs,
    })

    const validCheck = suite.storage.verifySignedReadUrl(signedUrl, baseMs + 30_000)
    expect(validCheck).toEqual({
      valid: true,
      tenantId: 'tenant-a',
      path: 'assets/logo.txt',
    })

    const expiredCheck = suite.storage.verifySignedReadUrl(signedUrl, baseMs + 61_000)
    expect(expiredCheck.valid).toBe(false)

    const tamperedPathUrl = signedUrl.replace('assets%2Flogo.txt', 'assets%2Fother.txt').replace('assets/logo.txt', 'assets/other.txt')
    expect(suite.storage.verifySignedReadUrl(tamperedPathUrl, baseMs + 10_000).valid).toBe(false)
    expect(suite.storage.verifySignedReadUrl(`${signedUrl}tamper`, baseMs + 10_000).valid).toBe(false)
  })

  it('EdgeKvAdapter 路由绑定、禁止跨租户删除与 reconcileWithTruth 对账恢复', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    await suite.edgeKv.putRoute({
      hostname: 'same.example.com',
      tenantId: 'tenant-a',
      releaseId: 'rel-1',
      storagePrefix: 't-a/rel-1',
    })
    await suite.edgeKv.putRoute({
      hostname: 'update.example.com',
      tenantId: 'tenant-a',
      releaseId: 'rel-old',
      storagePrefix: 't-a/rel-old',
    })
    await suite.edgeKv.putRoute({
      hostname: 'stale.example.com',
      tenantId: 'tenant-a',
      releaseId: 'rel-stale',
      storagePrefix: 't-a/rel-stale',
    })

    expect((await suite.edgeKv.resolveHost('same.example.com'))?.tenantId).toBe('tenant-a')

    try {
      await suite.edgeKv.deleteRoute('same.example.com', 'tenant-b')
      expect.fail('expected cross-tenant deleteRoute to throw')
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      expect((err as AppError).code).toBe('forbidden')
    }
    expect((await suite.edgeKv.resolveHost('same.example.com'))?.releaseId).toBe('rel-1')

    const truthRoutes: EdgeRoutePointer[] = [
      {
        hostname: 'same.example.com',
        tenantId: 'tenant-a',
        releaseId: 'rel-1',
        storagePrefix: 't-a/rel-1',
      },
      {
        hostname: 'update.example.com',
        tenantId: 'tenant-a',
        releaseId: 'rel-new',
        storagePrefix: 't-a/rel-new',
      },
      {
        hostname: 'added.example.com',
        tenantId: 'tenant-b',
        releaseId: 'rel-b-1',
        storagePrefix: 't-b/rel-b-1',
      },
    ]

    const reconcile = await suite.edgeKv.reconcileWithTruth(truthRoutes)
    expect(reconcile).toEqual({ added: 1, updated: 1, removed: 1 })

    expect(await suite.edgeKv.resolveHost('stale.example.com')).toBeNull()
    expect((await suite.edgeKv.resolveHost('update.example.com'))?.releaseId).toBe('rel-new')
    expect((await suite.edgeKv.resolveHost('added.example.com'))?.tenantId).toBe('tenant-b')
    expect((await suite.edgeKv.resolveHost('same.example.com'))?.releaseId).toBe('rel-1')

    await suite.edgeKv.deleteRoute('same.example.com', 'tenant-a')
    expect(await suite.edgeKv.resolveHost('same.example.com')).toBeNull()
  })
})

describe('认证、邮件沙盒、社媒与企业验证沙盒', () => {
  it('AuthAdapter 邮箱验证码签发核验、会话创建及按租户批量吊销', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    const otp = await suite.auth.issueEmailOtp('alice@example.com')
    expect(otp.challengeId.length).toBeGreaterThan(0)
    expect(otp.codeForLocalDevOnly).toBeDefined()

    const wrong = await suite.auth.verifyEmailOtp(otp.challengeId, '000000')
    expect(wrong.verified).toBe(false)

    const right = await suite.auth.verifyEmailOtp(otp.challengeId, otp.codeForLocalDevOnly!)
    expect(right).toEqual({ verified: true, email: 'alice@example.com' })

    const sessA = await suite.auth.createSession({ tenantId: 'tenant-a', userId: 'u-1', ttlSec: 3600 })
    const sessB = await suite.auth.createSession({ tenantId: 'tenant-b', userId: 'u-2', ttlSec: 3600 })

    expect(await suite.auth.verifySession(sessA.tokenHash)).toEqual({
      tenantId: 'tenant-a',
      userId: 'u-1',
    })
    expect(await suite.auth.verifySession(sessB.tokenHash)).toEqual({
      tenantId: 'tenant-b',
      userId: 'u-2',
    })

    const revokedCount = await suite.auth.revokeTenantSessions('tenant-a')
    expect(revokedCount).toBeGreaterThanOrEqual(1)
    expect(await suite.auth.verifySession(sessA.tokenHash)).toBeNull()
    expect(await suite.auth.verifySession(sessB.tokenHash)).toEqual({
      tenantId: 'tenant-b',
      userId: 'u-2',
    })
  })

  it('MailSmsAdapter 幂等发信、租户收件箱隔离与退订黑名单拦截', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    const first = await suite.mail.sendMail({
      tenantId: 'tenant-a',
      to: 'lead@example.com',
      subject: 'Welcome',
      bodyText: 'Hello A',
      idempotencyKey: 'mail-idem-1',
    })
    const replay = await suite.mail.sendMail({
      tenantId: 'tenant-a',
      to: 'lead@example.com',
      subject: 'Welcome',
      bodyText: 'Hello A',
      idempotencyKey: 'mail-idem-1',
    })

    expect(first.deduplicated).toBe(false)
    expect(first.sandbox).toBe(true)
    expect(replay.deduplicated).toBe(true)
    expect(replay.messageId).toBe(first.messageId)
    expect(replay.sandbox).toBe(true)

    const inboxA = suite.mail.listInboxForTenant('tenant-a')
    expect(inboxA).toHaveLength(1)
    expect(inboxA[0]?.sandbox).toBe(true)
    expect(suite.mail.listInboxForTenant('tenant-b')).toHaveLength(0)

    await suite.mail.addSuppression('tenant-a', 'optedout@example.com')

    await expect(
      suite.mail.sendMail({
        tenantId: 'tenant-a',
        to: 'optedout@example.com',
        subject: 'Blocked',
        bodyText: 'Should fail',
        idempotencyKey: 'mail-suppressed-1',
      }),
    ).rejects.toThrow(AppError)

    const crossTenantMail = await suite.mail.sendMail({
      tenantId: 'tenant-b',
      to: 'optedout@example.com',
      subject: 'Allowed for B',
      bodyText: 'Hello B',
      idempotencyKey: 'mail-b-1',
    })
    expect(crossTenantMail.sandbox).toBe(true)
  })

  it('SocialAggregatorAdapter 幂等发帖、TIKTOK_DRAFT_BOX 模式、删帖与租户隔离', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    const first = await suite.social.publishPost({
      tenantId: 'tenant-a',
      platform: 'linkedin',
      text: 'New industrial valve series',
      idempotencyKey: 'social-idem-1',
    })
    const replay = await suite.social.publishPost({
      tenantId: 'tenant-a',
      platform: 'linkedin',
      text: 'New industrial valve series',
      idempotencyKey: 'social-idem-1',
    })

    expect(first.deduplicated).toBe(false)
    expect(first.post.delivery).toBe('PUBLISHED')
    expect(first.post.sandbox).toBe(true)
    expect(replay.deduplicated).toBe(true)
    expect(replay.post.externalPostId).toBe(first.post.externalPostId)

    const tiktokDraft = await suite.social.publishPost({
      tenantId: 'tenant-a',
      platform: 'tiktok',
      text: 'Factory tour draft',
      delivery: 'TIKTOK_DRAFT_BOX',
      idempotencyKey: 'social-tiktok-1',
    })
    expect(tiktokDraft.post.delivery).toBe('TIKTOK_DRAFT_BOX')
    expect(tiktokDraft.post.sandbox).toBe(true)

    expect(suite.social.listTenantPosts('tenant-a')).toHaveLength(2)
    expect(suite.social.listTenantPosts('tenant-b')).toHaveLength(0)

    expect(await suite.social.deletePost('tenant-b', first.post.externalPostId)).toBe(false)
    expect(suite.social.listTenantPosts('tenant-a')).toHaveLength(2)

    expect(await suite.social.deletePost('tenant-a', first.post.externalPostId)).toBe(true)
    expect(suite.social.listTenantPosts('tenant-a')).toHaveLength(1)
  })

  it('KybScreeningAdapter 对受限/命中制裁特征返回 sanctionHit 与 requiresManualReview: true', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    const clean = await suite.kyb.screenEntity({
      tenantId: 'tenant-a',
      legalName: 'Nordic Precision Components AB',
      country: 'SE',
      beneficialOwners: [{ name: 'Erik Lindqvist', residencyCountry: 'SE' }],
    })
    expect(clean.sandbox).toBe(true)
    expect(clean.sanctionHit).toBe(false)
    expect(clean.requiresManualReview).toBe(false)
    expect(clean.screeningRef.length).toBeGreaterThan(0)

    const sanctioned = await suite.kyb.screenEntity({
      tenantId: 'tenant-a',
      legalName: 'SANCTIONED Global Trading Corp',
      country: 'KP',
      beneficialOwners: [{ name: 'Restricted Owner', residencyCountry: 'KP' }],
    })
    expect(sanctioned.sandbox).toBe(true)
    expect(sanctioned.sanctionHit).toBe(true)
    expect(sanctioned.requiresManualReview).toBe(true)
    expect(sanctioned.screeningRef.length).toBeGreaterThan(0)
  })
})
