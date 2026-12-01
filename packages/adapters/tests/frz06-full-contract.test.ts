import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import type { TenantSystemLifecycle } from '../src/index.ts'
import { assertSandboxAllowed, createAdapterSuite, OSS_COMPONENT_CATALOG } from '../src/index.ts'

const TEST_SIGNING_SECRET = 'test-secret-for-local'

type LifecycleWithReplaceGuide = TenantSystemLifecycle & {
  readonly impl: string
  readonly replaceGuide: string
}

function listAllSuiteAdapters(suite: ReturnType<typeof createAdapterSuite>): readonly LifecycleWithReplaceGuide[] {
  return [
    suite.auth,
    suite.storage,
    suite.edgeKv,
    suite.customDomain,
    suite.mail,
    suite.payment,
    suite.social,
    suite.kyb,
    suite.modelGateway,
    suite.billing,
    suite.notification,
    suite.inbox,
    suite.workflow,
    suite.analytics,
    suite.observability,
    suite.turnstile,
    suite.messaging,
    suite.videoModel,
  ]
}

async function expectAppErrorWithCode(action: () => Promise<unknown>, expectedCode: string): Promise<void> {
  try {
    await action()
    expect.fail(`expected AppError with code "${expectedCode}"`)
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe(expectedCode)
  }
}

async function seedAll18AdaptersForTenant(suite: ReturnType<typeof createAdapterSuite>, tenantId: string): Promise<void> {
  await suite.auth.createSession({
    tenantId,
    userId: `user-${tenantId}`,
    ttlSec: 3600,
  })
  await suite.storage.putObject({
    tenantId,
    path: 'seed/readme.txt',
    body: `seed-${tenantId}`,
    contentType: 'text/plain',
  })
  await suite.edgeKv.putRoute({
    hostname: `${tenantId}.trade-demo.example`,
    tenantId,
    releaseId: `rel-${tenantId}`,
    storagePrefix: `${tenantId}/rel-1`,
  })
  await suite.customDomain.requestHostnameSsl({
    tenantId,
    hostname: `www.${tenantId}.trade-demo.example`,
  })
  await suite.mail.sendMail({
    tenantId,
    to: `contact@${tenantId}.example`,
    subject: 'Seed Mail',
    bodyText: 'Hello',
    idempotencyKey: `seed-mail-${tenantId}`,
  })
  await suite.payment.createHostedCheckout({
    tenantId,
    requestId: `req-${tenantId}`,
    channel: 'HYPERSWITCH_PAYPAL',
    amountMinor: 5000,
    currency: 'USD',
    idempotencyKey: `seed-pay-${tenantId}`,
  })
  await suite.social.publishPost({
    tenantId,
    platform: 'linkedin',
    text: 'Seed product showcase',
    idempotencyKey: `seed-social-${tenantId}`,
  })
  await suite.kyb.screenEntity({
    tenantId,
    legalName: `Seed Trading ${tenantId} Ltd`,
    country: 'SG',
    beneficialOwners: [{ name: 'Demo Owner', residencyCountry: 'SG' }],
  })

  await suite.modelGateway.issueTenantVirtualKey({
    tenantId,
    monthlyBudgetMinor: 10_000,
    idempotencyKey: `seed-vkey-${tenantId}`,
  })
  await suite.modelGateway.completeChat({
    tenantId,
    taskKey: 'product_summary',
    primaryModel: 'deepseek-chat',
    fallbackModel: 'qwen-plus',
    dataLevel: 'INTERNAL',
    promptText: 'Summarize industrial pump specs',
  })

  await suite.billing.creditTenantWallet({
    tenantId,
    currency: 'USD',
    amountMicros: 25_000_000n,
    idempotencyKey: `seed-credit-${tenantId}`,
  })
  await suite.billing.recordMeteredUsage({
    tenantId,
    metricCode: 'ai_tokens',
    costMicros: 1_500_000n,
    idempotencyKey: `seed-usage-${tenantId}`,
  })

  await suite.notification.triggerWorkflow({
    tenantId,
    eventKey: 'inquiry.received',
    recipient: `ops@${tenantId}.example`,
    channel: 'IN_APP',
    idempotencyKey: `seed-notif-${tenantId}`,
  })

  const conv = await suite.inbox.openConversation({
    tenantId,
    channel: 'WEB',
    buyerHandle: `buyer-${tenantId}`,
    idempotencyKey: `seed-conv-${tenantId}`,
  })
  await suite.inbox.appendMessage({
    tenantId,
    conversationId: conv.conversationId,
    sender: 'BUYER',
    body: 'MOQ inquiry for stainless valves',
    idempotencyKey: `seed-msg-${tenantId}`,
  })

  await suite.workflow.triggerTask({
    tenantId,
    workflowKey: 'site.generate',
    payload: { locale: 'en-US' },
    idempotencyKey: `seed-wf-${tenantId}`,
  })

  await suite.analytics.recordPageView({
    tenantId,
    siteId: `site-${tenantId}`,
    pathname: '/products/valve-a1',
    visitorDailyHash: `vhash_${tenantId}_day1`,
    countryCode: 'DE',
  })

  await suite.observability.registerPromptVersion({
    tenantId,
    promptName: 'inquiry-reply',
    template: 'Reply politely to {{buyer}}',
    idempotencyKey: `seed-prompt-${tenantId}`,
  })
  const trace = await suite.observability.recordTrace({
    tenantId,
    traceName: 'inquiry-reply-run',
    model: 'deepseek-chat',
    redactedInput: '[REDACTED_EMAIL] asks MOQ',
    latencyMs: 320,
  })
  await suite.observability.recordEvalScore({
    tenantId,
    traceId: trace.traceId,
    metric: 'relevance',
    score: 0.92,
  })

  await suite.turnstile.verifyToken({
    tenantId,
    token: `test-turnstile-${tenantId}`,
    remoteAction: 'inquiry_form',
  })

  await suite.messaging.sendChannelMessage({
    tenantId,
    channel: 'TELEGRAM',
    recipientHandle: `@buyer_${tenantId}`,
    text: 'Quotation ready',
    idempotencyKey: `seed-im-${tenantId}`,
  })

  await suite.videoModel.submitVideoJob({
    tenantId,
    storyboardId: `sb-${tenantId}`,
    durationSec: 15,
    aspectRatio: '16:9',
    idempotencyKey: `seed-video-${tenantId}`,
  })
}

describe('FRZ-06 套件完整性与 J5-11 替换指引核验', () => {
  it('createAdapterSuite(local) 挂载全部 18 个适配器，systemCode 互不重复且 impl/sandbox 符合契约', () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })
    const allAdapters = listAllSuiteAdapters(suite)

    expect(allAdapters).toHaveLength(18)

    expect(suite.auth.systemCode).toBe('logto')
    expect(suite.auth.impl).toBe('builtin')
    expect(suite.storage.systemCode).toBe('cloudflare-r2')
    expect(suite.storage.impl).toBe('builtin')
    expect(suite.edgeKv.systemCode).toBe('cloudflare-kv')
    expect(suite.edgeKv.impl).toBe('builtin')
    expect(suite.customDomain.systemCode).toBe('cloudflare-domains')
    expect(suite.customDomain.impl).toBe('sandbox')
    expect(suite.customDomain.sandbox).toBe(true)
    expect(suite.mail.systemCode).toBe('ses-mail')
    expect(suite.mail.impl).toBe('sandbox')
    expect(suite.mail.sandbox).toBe(true)
    expect(suite.payment.systemCode).toBe('hyperswitch')
    expect(suite.payment.impl).toBe('sandbox')
    expect(suite.payment.sandbox).toBe(true)
    expect(suite.social.systemCode).toBe('bundle-social')
    expect(suite.social.impl).toBe('sandbox')
    expect(suite.social.sandbox).toBe(true)
    expect(suite.kyb.systemCode).toBe('kyb-screening')
    expect(suite.kyb.impl).toBe('sandbox')
    expect(suite.kyb.sandbox).toBe(true)

    expect(suite.modelGateway.systemCode).toBe('litellm')
    expect(suite.modelGateway.impl).toBe('builtin')
    expect(suite.billing.systemCode).toBe('lago')
    expect(suite.billing.impl).toBe('builtin')
    expect(suite.notification.systemCode).toBe('novu')
    expect(suite.notification.impl).toBe('builtin')
    expect(suite.inbox.systemCode).toBe('chatwoot')
    expect(suite.inbox.impl).toBe('builtin')
    expect(suite.workflow.systemCode).toBe('triggerdev')
    expect(suite.workflow.impl).toBe('builtin')
    expect(suite.analytics.systemCode).toBe('umami')
    expect(suite.analytics.impl).toBe('builtin')
    expect(suite.observability.systemCode).toBe('langfuse')
    expect(suite.observability.impl).toBe('builtin')

    expect(suite.turnstile.systemCode).toBe('turnstile')
    expect(suite.turnstile.impl).toBe('sandbox')
    expect(suite.turnstile.sandbox).toBe(true)
    expect(suite.messaging.systemCode).toBe('messaging_channels')
    expect(suite.messaging.impl).toBe('sandbox')
    expect(suite.messaging.sandbox).toBe(true)
    expect(suite.videoModel.systemCode).toBe('video_model')
    expect(suite.videoModel.impl).toBe('sandbox')
    expect(suite.videoModel.sandbox).toBe(true)

    const systemCodes = allAdapters.map((adapter) => adapter.systemCode)
    expect(new Set(systemCodes).size).toBe(18)
  })

  it('全部 18 个适配器均具备非空 replaceGuide（trim 长度 > 10）满足 J5-11 替换边界说明', () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })
    const allAdapters = listAllSuiteAdapters(suite)

    for (const adapter of allAdapters) {
      expect(typeof adapter.replaceGuide, `${adapter.systemCode} replaceGuide type`).toBe('string')
      expect(adapter.replaceGuide.trim().length, `${adapter.systemCode} replaceGuide should explain replacement scope`).toBeGreaterThan(10)
    }
  })

  it('provisionAll 覆盖全部 18 个注册系统，且 OSS_COMPONENT_CATALOG 全部 9 个 code 100% 出现在映射中', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })
    const mappings = await suite.orchestrator.provisionAll('tenant-gov-check', 'idem-gov-check-1')

    expect(mappings).toHaveLength(18)
    const provisionedCodes = new Set(mappings.map((m) => m.systemCode))
    expect(provisionedCodes.size).toBe(18)

    expect(OSS_COMPONENT_CATALOG.length).toBeGreaterThanOrEqual(9)
    for (const entry of OSS_COMPONENT_CATALOG) {
      expect(provisionedCodes.has(entry.code), `OSS_COMPONENT_CATALOG code "${entry.code}" must be provisioned by suite.orchestrator`).toBe(true)
    }

    for (const adapter of listAllSuiteAdapters(suite)) {
      expect(provisionedCodes.has(adapter.systemCode)).toBe(true)
    }
  })
})

describe('FRZ-06 新增 7 个核心开源系统 builtin 适配器契约验收', () => {
  it('1. LiteLLM (modelGateway)：租户虚拟密钥签发幂等去重且 maskedKey 脱敏不含明文全量密钥', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    const first = await suite.modelGateway.issueTenantVirtualKey({
      tenantId: 'tenant-a',
      monthlyBudgetMinor: 50_000,
      idempotencyKey: 'vkey-idem-1',
    })
    const replay = await suite.modelGateway.issueTenantVirtualKey({
      tenantId: 'tenant-a',
      monthlyBudgetMinor: 50_000,
      idempotencyKey: 'vkey-idem-1',
    })

    expect(first.keyId.length).toBeGreaterThan(0)
    expect(first.deduplicated).toBe(false)
    expect(replay.keyId).toBe(first.keyId)
    expect(replay.maskedKey).toBe(first.maskedKey)
    expect(replay.deduplicated).toBe(true)

    expect(first.maskedKey.length).toBeGreaterThan(4)
    expect(first.maskedKey).not.toContain(TEST_SIGNING_SECRET)
    expect(first.maskedKey).toMatch(/\*+|\.{2,}|•+/)
  })

  it('1. LiteLLM (modelGateway)：正常走主模型、主障自动切备、RESTRICTED 抛 forbidden 且调用记录跨租户隔离', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    const primaryRes = await suite.modelGateway.completeChat({
      tenantId: 'tenant-a',
      taskKey: 'seo_meta',
      primaryModel: 'deepseek-chat',
      fallbackModel: 'qwen-max',
      dataLevel: 'PUBLIC',
      promptText: 'Generate SEO title for CNC lathe',
    })
    expect(primaryRes.modelUsed).toBe('deepseek-chat')
    expect(primaryRes.fallbackTriggered).toBe(false)
    expect(primaryRes.promptTokens).toBeGreaterThan(0)
    expect(primaryRes.completionTokens).toBeGreaterThan(0)
    expect(primaryRes.callId.length).toBeGreaterThan(0)

    const fallbackRes = await suite.modelGateway.completeChat({
      tenantId: 'tenant-a',
      taskKey: 'inquiry_draft',
      primaryModel: 'deepseek-chat',
      fallbackModel: 'qwen-max',
      dataLevel: 'PERSONAL',
      promptText: 'Draft quote response',
      simulatePrimaryFailure: true,
    })
    expect(fallbackRes.modelUsed).toBe('qwen-max')
    expect(fallbackRes.fallbackTriggered).toBe(true)
    expect(fallbackRes.promptTokens).toBeGreaterThan(0)
    expect(fallbackRes.completionTokens).toBeGreaterThan(0)
    expect(fallbackRes.callId.length).toBeGreaterThan(0)

    await expectAppErrorWithCode(
      () =>
        suite.modelGateway.completeChat({
          tenantId: 'tenant-a',
          taskKey: 'secret_token_export',
          primaryModel: 'deepseek-chat',
          fallbackModel: 'qwen-max',
          dataLevel: 'RESTRICTED',
          promptText: 'Raw OAuth refresh token',
        }),
      'forbidden',
    )

    const callsA = suite.modelGateway.listTenantCalls('tenant-a')
    expect(callsA).toHaveLength(2)
    expect(callsA.map((c) => c.modelUsed)).toEqual(['deepseek-chat', 'qwen-max'])
    expect(callsA.map((c) => c.taskKey)).toEqual(['seo_meta', 'inquiry_draft'])
    expect(suite.modelGateway.listTenantCalls('tenant-b')).toHaveLength(0)
  })

  it('2. Lago (billing)：钱包最低额充值（$20+）幂等不重复入账，未充值租户返回 0n', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    expect(await suite.billing.getTenantBalance('tenant-a')).toBe(0n)
    expect(await suite.billing.getTenantBalance('tenant-b', 'USD')).toBe(0n)

    const firstCredit = await suite.billing.creditTenantWallet({
      tenantId: 'tenant-a',
      currency: 'USD',
      amountMicros: 20_000_000n,
      idempotencyKey: 'topup-idem-1',
    })
    const replayCredit = await suite.billing.creditTenantWallet({
      tenantId: 'tenant-a',
      currency: 'USD',
      amountMicros: 20_000_000n,
      idempotencyKey: 'topup-idem-1',
    })

    expect(firstCredit.balanceMicros).toBe(20_000_000n)
    expect(firstCredit.deduplicated).toBe(false)
    expect(replayCredit.balanceMicros).toBe(20_000_000n)
    expect(replayCredit.deduplicated).toBe(true)

    expect(await suite.billing.getTenantBalance('tenant-a', 'USD')).toBe(20_000_000n)
    expect(await suite.billing.getTenantBalance('tenant-b', 'USD')).toBe(0n)
  })

  it('2. Lago (billing)：按量计量幂等扣费、余额不足抛 AppError 且不破坏既有余额', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    await suite.billing.creditTenantWallet({
      tenantId: 'tenant-a',
      currency: 'USD',
      amountMicros: 20_000_000n,
      idempotencyKey: 'topup-a-20',
    })

    const charge1 = await suite.billing.recordMeteredUsage({
      tenantId: 'tenant-a',
      metricCode: 'llm_generation',
      costMicros: 6_500_000n,
      idempotencyKey: 'usage-idem-1',
    })
    const chargeReplay = await suite.billing.recordMeteredUsage({
      tenantId: 'tenant-a',
      metricCode: 'llm_generation',
      costMicros: 6_500_000n,
      idempotencyKey: 'usage-idem-1',
    })

    expect(charge1.chargeId.length).toBeGreaterThan(0)
    expect(charge1.remainingMicros).toBe(13_500_000n)
    expect(charge1.deduplicated).toBe(false)
    expect(chargeReplay.chargeId).toBe(charge1.chargeId)
    expect(chargeReplay.remainingMicros).toBe(13_500_000n)
    expect(chargeReplay.deduplicated).toBe(true)

    await expect(
      suite.billing.recordMeteredUsage({
        tenantId: 'tenant-a',
        metricCode: 'video_render',
        costMicros: 15_000_000n,
        idempotencyKey: 'usage-overdraft',
      }),
    ).rejects.toThrow(AppError)

    expect(await suite.billing.getTenantBalance('tenant-a')).toBe(13_500_000n)
  })

  it('3. Novu (notification)：普通通知幂等投递，开启免打扰后普通通知返回 DEFERRED_QUIET_HOURS', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    const normalSent = await suite.notification.triggerWorkflow({
      tenantId: 'tenant-a',
      eventKey: 'site.published',
      recipient: 'merchant@tenant-a.example',
      channel: 'EMAIL',
      idempotencyKey: 'notif-normal-1',
    })
    const normalReplay = await suite.notification.triggerWorkflow({
      tenantId: 'tenant-a',
      eventKey: 'site.published',
      recipient: 'merchant@tenant-a.example',
      channel: 'EMAIL',
      idempotencyKey: 'notif-normal-1',
    })
    expect(normalSent.status).toBe('SENT')
    expect(normalSent.deduplicated).toBe(false)
    expect(normalReplay.deliveryId).toBe(normalSent.deliveryId)
    expect(normalReplay.deduplicated).toBe(true)

    await suite.notification.setQuietHours('tenant-a', true)

    const deferred = await suite.notification.triggerWorkflow({
      tenantId: 'tenant-a',
      eventKey: 'weekly.digest',
      recipient: 'merchant@tenant-a.example',
      channel: 'WHATSAPP',
      idempotencyKey: 'notif-quiet-1',
    })
    expect(deferred.status).toBe('DEFERRED_QUIET_HOURS')
    expect(deferred.deduplicated).toBe(false)
  })

  it('3. Novu (notification)：免打扰期间 isSecurityCritical 强制穿透返回 SENT，且投递记录跨租户隔离', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    await suite.notification.setQuietHours('tenant-a', true)

    const deferred = await suite.notification.triggerWorkflow({
      tenantId: 'tenant-a',
      eventKey: 'marketing.tip',
      recipient: 'owner@tenant-a.example',
      channel: 'IN_APP',
      idempotencyKey: 'notif-a-deferred',
    })
    const critical = await suite.notification.triggerWorkflow({
      tenantId: 'tenant-a',
      eventKey: 'security.new_device_login',
      recipient: 'owner@tenant-a.example',
      channel: 'SMS',
      isSecurityCritical: true,
      idempotencyKey: 'notif-a-critical',
    })
    const otherTenantNormal = await suite.notification.triggerWorkflow({
      tenantId: 'tenant-b',
      eventKey: 'marketing.tip',
      recipient: 'owner@tenant-b.example',
      channel: 'IN_APP',
      idempotencyKey: 'notif-b-normal',
    })

    expect(deferred.status).toBe('DEFERRED_QUIET_HOURS')
    expect(critical.status).toBe('SENT')
    expect(otherTenantNormal.status).toBe('SENT')

    const listA = suite.notification.listDeliveries('tenant-a')
    const listB = suite.notification.listDeliveries('tenant-b')
    expect(listA).toHaveLength(2)
    expect(listA.map((d) => d.status)).toEqual(['DEFERRED_QUIET_HOURS', 'SENT'])
    expect(listB).toHaveLength(1)
    expect(listB[0]?.deliveryId).toBe(otherTenantNormal.deliveryId)
  })

  it('4. Chatwoot (inbox)：多渠道会话幂等创建、消息幂等追加与 messageCount 准确统计', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    const conv1 = await suite.inbox.openConversation({
      tenantId: 'tenant-a',
      channel: 'WHATSAPP',
      buyerHandle: '+4915123456789',
      idempotencyKey: 'conv-idem-1',
    })
    const convReplay = await suite.inbox.openConversation({
      tenantId: 'tenant-a',
      channel: 'WHATSAPP',
      buyerHandle: '+4915123456789',
      idempotencyKey: 'conv-idem-1',
    })
    expect(conv1.conversationId.length).toBeGreaterThan(0)
    expect(conv1.deduplicated).toBe(false)
    expect(convReplay.conversationId).toBe(conv1.conversationId)
    expect(convReplay.deduplicated).toBe(true)

    const msg1 = await suite.inbox.appendMessage({
      tenantId: 'tenant-a',
      conversationId: conv1.conversationId,
      sender: 'BUYER',
      body: 'Need FOB Ningbo price for 500 pcs',
      idempotencyKey: 'msg-idem-1',
    })
    const msg1Replay = await suite.inbox.appendMessage({
      tenantId: 'tenant-a',
      conversationId: conv1.conversationId,
      sender: 'BUYER',
      body: 'Need FOB Ningbo price for 500 pcs',
      idempotencyKey: 'msg-idem-1',
    })
    const msg2 = await suite.inbox.appendMessage({
      tenantId: 'tenant-a',
      conversationId: conv1.conversationId,
      sender: 'AGENT',
      body: 'Sent quotation sheet PDF',
      idempotencyKey: 'msg-idem-2',
    })

    expect(msg1.messageId.length).toBeGreaterThan(0)
    expect(msg1.deduplicated).toBe(false)
    expect(msg1Replay.messageId).toBe(msg1.messageId)
    expect(msg1Replay.deduplicated).toBe(true)
    expect(msg2.deduplicated).toBe(false)

    const conversationsA = suite.inbox.listConversations('tenant-a')
    expect(conversationsA).toHaveLength(1)
    expect(conversationsA[0]?.conversationId).toBe(conv1.conversationId)
    expect(conversationsA[0]?.buyerHandle).toBe('+4915123456789')
    expect(conversationsA[0]?.messageCount).toBe(2)
  })

  it('4. Chatwoot (inbox)：跨租户往他人会话追加消息必须抛 forbidden，且会话列表严格隔离', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    const convA = await suite.inbox.openConversation({
      tenantId: 'tenant-a',
      channel: 'EMAIL',
      buyerHandle: 'procurement@buyer.example',
      idempotencyKey: 'conv-a-only',
    })

    await expectAppErrorWithCode(
      () =>
        suite.inbox.appendMessage({
          tenantId: 'tenant-b',
          conversationId: convA.conversationId,
          sender: 'AI',
          body: 'Unauthorized cross-tenant injection',
          idempotencyKey: 'msg-cross-hijack',
        }),
      'forbidden',
    )

    expect(suite.inbox.listConversations('tenant-a')[0]?.messageCount).toBe(0)
    expect(suite.inbox.listConversations('tenant-b')).toHaveLength(0)
  })

  it('5. Trigger.dev (workflow)：免审批工作流直达 COMPLETED、需审批工作流挂起 WAITING_APPROVAL 且触发幂等', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    const autoRun = await suite.workflow.triggerTask({
      tenantId: 'tenant-a',
      workflowKey: 'sitemap.rebuild',
      payload: { siteId: 's-1' },
      idempotencyKey: 'wf-auto-1',
    })
    const autoReplay = await suite.workflow.triggerTask({
      tenantId: 'tenant-a',
      workflowKey: 'sitemap.rebuild',
      payload: { siteId: 's-1' },
      idempotencyKey: 'wf-auto-1',
    })
    expect(autoRun.status).toBe('COMPLETED')
    expect(autoRun.deduplicated).toBe(false)
    expect(autoReplay.runId).toBe(autoRun.runId)
    expect(autoReplay.deduplicated).toBe(true)

    const gatedRun = await suite.workflow.triggerTask({
      tenantId: 'tenant-a',
      workflowKey: 'campaign.bulk_send',
      payload: { recipients: 200 },
      requiresApproval: true,
      idempotencyKey: 'wf-gated-1',
    })
    expect(gatedRun.status).toBe('WAITING_APPROVAL')
    expect(gatedRun.deduplicated).toBe(false)
  })

  it('5. Trigger.dev (workflow)：审批恢复 COMPLETED，跨租户审批抛 forbidden，未知 runId 抛 not_found', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    const gatedRun = await suite.workflow.triggerTask({
      tenantId: 'tenant-a',
      workflowKey: 'domain.cutover',
      payload: { hostname: 'shop.example.com' },
      requiresApproval: true,
      idempotencyKey: 'wf-approve-test',
    })

    await expectAppErrorWithCode(
      () =>
        suite.workflow.approveRun({
          tenantId: 'tenant-b',
          runId: gatedRun.runId,
          approvedByUserId: 'attacker-user',
        }),
      'forbidden',
    )

    await expectAppErrorWithCode(
      () =>
        suite.workflow.approveRun({
          tenantId: 'tenant-a',
          runId: 'non-existent-run-id',
          approvedByUserId: 'admin-a',
        }),
      'not_found',
    )

    const approved = await suite.workflow.approveRun({
      tenantId: 'tenant-a',
      runId: gatedRun.runId,
      approvedByUserId: 'admin-a',
    })
    expect(approved).toEqual({ runId: gatedRun.runId, status: 'COMPLETED' })

    const runsA = suite.workflow.listRuns('tenant-a')
    expect(runsA).toHaveLength(1)
    expect(runsA[0]?.status).toBe('COMPLETED')
    expect(suite.workflow.listRuns('tenant-b')).toHaveLength(0)
  })

  it('6. Umami (analytics)：拒绝原始 IP/邮箱隐私字段（validation_failed），按日盐哈希去重统计 UV 并跨租户隔离', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    await expectAppErrorWithCode(
      () =>
        suite.analytics.recordPageView({
          tenantId: 'tenant-a',
          siteId: 'site-1',
          pathname: '/',
          visitorDailyHash: 'vhash_valid_01',
          rawIpOrEmailForbidden: '203.0.113.5',
        }),
      'validation_failed',
    )

    await expectAppErrorWithCode(
      () =>
        suite.analytics.recordPageView({
          tenantId: 'tenant-a',
          siteId: 'site-1',
          pathname: '/contact',
          visitorDailyHash: 'buyer@example.com',
        }),
      'validation_failed',
    )

    await expectAppErrorWithCode(
      () =>
        suite.analytics.recordPageView({
          tenantId: 'tenant-a',
          siteId: 'site-1',
          pathname: '/products',
          visitorDailyHash: '203.0.113.5',
        }),
      'validation_failed',
    )

    const ev1 = await suite.analytics.recordPageView({
      tenantId: 'tenant-a',
      siteId: 'site-1',
      pathname: '/',
      visitorDailyHash: 'daily_hash_visitor_1',
      countryCode: 'US',
    })
    await suite.analytics.recordPageView({
      tenantId: 'tenant-a',
      siteId: 'site-1',
      pathname: '/products',
      visitorDailyHash: 'daily_hash_visitor_1',
      countryCode: 'US',
    })
    await suite.analytics.recordPageView({
      tenantId: 'tenant-a',
      siteId: 'site-1',
      pathname: '/rfq',
      visitorDailyHash: 'daily_hash_visitor_2',
      countryCode: 'GB',
    })

    expect(ev1.eventId.length).toBeGreaterThan(0)
    expect(await suite.analytics.summarizeSite('tenant-a', 'site-1')).toEqual({
      pageViews: 3,
      uniqueVisitors: 2,
    })
    expect(await suite.analytics.summarizeSite('tenant-b', 'site-1')).toEqual({
      pageViews: 0,
      uniqueVisitors: 0,
    })
  })

  it('7. Langfuse (observability)：提示词版本递增注册与幂等去重', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    const v1 = await suite.observability.registerPromptVersion({
      tenantId: 'tenant-a',
      promptName: 'rfq-extractor',
      template: 'Extract SKU and quantity v1',
      idempotencyKey: 'prompt-v1-idem',
    })
    const v1Replay = await suite.observability.registerPromptVersion({
      tenantId: 'tenant-a',
      promptName: 'rfq-extractor',
      template: 'Extract SKU and quantity v1',
      idempotencyKey: 'prompt-v1-idem',
    })
    const v2 = await suite.observability.registerPromptVersion({
      tenantId: 'tenant-a',
      promptName: 'rfq-extractor',
      template: 'Extract SKU, quantity and Incoterms v2',
      idempotencyKey: 'prompt-v2-idem',
    })

    expect(v1.versionId.length).toBeGreaterThan(0)
    expect(v1.versionNumber).toBe(1)
    expect(v1.deduplicated).toBe(false)
    expect(v1Replay.versionId).toBe(v1.versionId)
    expect(v1Replay.versionNumber).toBe(1)
    expect(v1Replay.deduplicated).toBe(true)
    expect(v2.versionNumber).toBe(2)
    expect(v2.deduplicated).toBe(false)
  })

  it('7. Langfuse (observability)：追踪记录与离线评估打分聚合，跨租户打分抛 forbidden 且列表隔离', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    const trace = await suite.observability.recordTrace({
      tenantId: 'tenant-a',
      traceName: 'product-copy-gen',
      model: 'deepseek-chat',
      redactedInput: 'Generate description for hydraulic press',
      latencyMs: 410,
    })
    expect(trace.traceId.length).toBeGreaterThan(0)

    await expectAppErrorWithCode(
      () =>
        suite.observability.recordEvalScore({
          tenantId: 'tenant-b',
          traceId: trace.traceId,
          metric: 'hallucination_free',
          score: 0.1,
        }),
      'forbidden',
    )

    await suite.observability.recordEvalScore({
      tenantId: 'tenant-a',
      traceId: trace.traceId,
      metric: 'faithfulness',
      score: 0.96,
    })
    await suite.observability.recordEvalScore({
      tenantId: 'tenant-a',
      traceId: trace.traceId,
      metric: 'tone',
      score: 0.89,
    })

    const tracesA = suite.observability.listTraces('tenant-a')
    expect(tracesA).toHaveLength(1)
    expect(tracesA[0]?.traceId).toBe(trace.traceId)
    expect(tracesA[0]?.traceName).toBe('product-copy-gen')
    expect(tracesA[0]?.scores).toEqual({ faithfulness: 0.96, tone: 0.89 })
    expect(suite.observability.listTraces('tenant-b')).toHaveLength(0)
  })
})

describe('FRZ-06 新增 3 个外部付费/云服务 sandbox 适配器与生产防呆验收', () => {
  it('8. Turnstile (turnstile)：空令牌与 fail-bot-token 返回 verified: false，合法令牌返回 verified: true 且均带 sandbox: true', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    const emptyRes = await suite.turnstile.verifyToken({
      tenantId: 'tenant-a',
      token: '',
      remoteAction: 'rfq_submit',
    })
    expect(emptyRes.verified).toBe(false)
    expect(emptyRes.sandbox).toBe(true)
    expect(emptyRes.challengeId.length).toBeGreaterThan(0)

    const botRes = await suite.turnstile.verifyToken({
      tenantId: 'tenant-a',
      token: 'fail-bot-token',
      remoteAction: 'rfq_submit',
    })
    expect(botRes.verified).toBe(false)
    expect(botRes.sandbox).toBe(true)
    expect(botRes.challengeId.length).toBeGreaterThan(0)

    const okRes = await suite.turnstile.verifyToken({
      tenantId: 'tenant-a',
      token: 'test-turnstile-pass',
      remoteAction: 'rfq_submit',
    })
    expect(okRes.verified).toBe(true)
    expect(okRes.sandbox).toBe(true)
    expect(okRes.challengeId.length).toBeGreaterThan(0)
  })

  it('9. Messaging (messaging_channels)：WhatsApp 超 24h 无模板抛 precondition_failed，带模板或窗口内幂等发送且带 sandbox: true', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    await expectAppErrorWithCode(
      () =>
        suite.messaging.sendChannelMessage({
          tenantId: 'tenant-a',
          channel: 'WHATSAPP',
          recipientHandle: '+14155550101',
          text: 'Freeform message outside 24h window',
          within24hWindow: false,
          isApprovedTemplate: false,
          idempotencyKey: 'wa-blocked-1',
        }),
      'precondition_failed',
    )

    const tplFirst = await suite.messaging.sendChannelMessage({
      tenantId: 'tenant-a',
      channel: 'WHATSAPP',
      recipientHandle: '+14155550101',
      text: 'Approved quote follow-up template',
      within24hWindow: false,
      isApprovedTemplate: true,
      idempotencyKey: 'wa-tpl-idem-1',
    })
    const tplReplay = await suite.messaging.sendChannelMessage({
      tenantId: 'tenant-a',
      channel: 'WHATSAPP',
      recipientHandle: '+14155550101',
      text: 'Approved quote follow-up template',
      within24hWindow: false,
      isApprovedTemplate: true,
      idempotencyKey: 'wa-tpl-idem-1',
    })

    expect(tplFirst.deliveryId.length).toBeGreaterThan(0)
    expect(tplFirst.deduplicated).toBe(false)
    expect(tplFirst.sandbox).toBe(true)
    expect(tplReplay.deliveryId).toBe(tplFirst.deliveryId)
    expect(tplReplay.deduplicated).toBe(true)
    expect(tplReplay.sandbox).toBe(true)

    const wechatMsg = await suite.messaging.sendChannelMessage({
      tenantId: 'tenant-a',
      channel: 'WECHAT',
      recipientHandle: 'wxid_buyer_01',
      text: 'Sample shipped',
      idempotencyKey: 'wx-idem-1',
    })
    expect(wechatMsg.sandbox).toBe(true)

    const sentA = suite.messaging.listSentMessages('tenant-a')
    expect(sentA).toHaveLength(2)
    expect(sentA.every((m) => m.sandbox === true)).toBe(true)
    expect(suite.messaging.listSentMessages('tenant-b')).toHaveLength(0)
  })

  it('10. VideoModel (video_model)：时长 <5s 或 >60s 抛 validation_failed，合法分镜幂等生成且跨租户查询返回 null', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    await expectAppErrorWithCode(
      () =>
        suite.videoModel.submitVideoJob({
          tenantId: 'tenant-a',
          storyboardId: 'sb-short',
          durationSec: 4,
          aspectRatio: '9:16',
          idempotencyKey: 'vid-too-short',
        }),
      'validation_failed',
    )

    await expectAppErrorWithCode(
      () =>
        suite.videoModel.submitVideoJob({
          tenantId: 'tenant-a',
          storyboardId: 'sb-long',
          durationSec: 61,
          aspectRatio: '16:9',
          idempotencyKey: 'vid-too-long',
        }),
      'validation_failed',
    )

    const jobFirst = await suite.videoModel.submitVideoJob({
      tenantId: 'tenant-a',
      storyboardId: 'sb-factory-tour',
      durationSec: 30,
      aspectRatio: '9:16',
      idempotencyKey: 'vid-idem-1',
    })
    const jobReplay = await suite.videoModel.submitVideoJob({
      tenantId: 'tenant-a',
      storyboardId: 'sb-factory-tour',
      durationSec: 30,
      aspectRatio: '9:16',
      idempotencyKey: 'vid-idem-1',
    })

    expect(jobFirst.jobId.length).toBeGreaterThan(0)
    expect(jobFirst.status).toBe('SUCCEEDED')
    expect(jobFirst.durationSec).toBe(30)
    expect(jobFirst.previewAssetKey.length).toBeGreaterThan(0)
    expect(jobFirst.deduplicated).toBe(false)
    expect(jobFirst.sandbox).toBe(true)
    expect(jobReplay.jobId).toBe(jobFirst.jobId)
    expect(jobReplay.deduplicated).toBe(true)
    expect(jobReplay.sandbox).toBe(true)

    const foundA = suite.videoModel.getVideoJob('tenant-a', jobFirst.jobId)
    expect(foundA).not.toBeNull()
    expect(foundA?.jobId).toBe(jobFirst.jobId)
    expect(foundA?.status).toBe('SUCCEEDED')
    expect(foundA?.sandbox).toBe(true)

    expect(suite.videoModel.getVideoJob('tenant-b', jobFirst.jobId)).toBeNull()
  })

  it('新增 3 个 sandbox 适配器在 production 档位均被 assertSandboxAllowed 拒绝并抛 precondition_failed', async () => {
    for (const systemCode of ['turnstile', 'messaging_channels', 'video_model']) {
      await expectAppErrorWithCode(async () => {
        assertSandboxAllowed('production', systemCode, 'sandbox')
      }, 'precondition_failed')
    }
  })
})

describe('FRZ-06 / J5-09 18 系统全链路级联清退验收', () => {
  it('为 tenant-alpha 与 tenant-beta 开户并写满 18 个适配器后，purgeAll(tenant-alpha) 清空全部 18 系统且保留 tenant-beta', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    await suite.orchestrator.provisionAll('tenant-alpha', 'idem-prov-alpha')
    await suite.orchestrator.provisionAll('tenant-beta', 'idem-prov-beta')

    await seedAll18AdaptersForTenant(suite, 'tenant-alpha')
    await seedAll18AdaptersForTenant(suite, 'tenant-beta')

    const allAdapters = listAllSuiteAdapters(suite)
    for (const adapter of allAdapters) {
      expect(await adapter.hasAnyTenantData('tenant-alpha'), `pre-purge alpha should exist in ${adapter.systemCode}`).toBe(true)
      expect(await adapter.hasAnyTenantData('tenant-beta'), `pre-purge beta should exist in ${adapter.systemCode}`).toBe(true)
    }

    const purge = await suite.orchestrator.purgeAll('tenant-alpha')
    expect(purge.completed).toBe(true)
    expect(purge.results).toHaveLength(18)
    for (const res of purge.results) {
      expect(res.ok, `${res.systemCode} purge should succeed`).toBe(true)
      expect((res.proofId ?? '').length, `${res.systemCode} proofId required`).toBeGreaterThan(0)
    }

    for (const adapter of allAdapters) {
      expect(await adapter.hasAnyTenantData('tenant-alpha'), `post-purge alpha must be false in ${adapter.systemCode}`).toBe(false)
      expect(await adapter.hasAnyTenantData('tenant-beta'), `post-purge beta must remain true in ${adapter.systemCode}`).toBe(true)
    }
  })

  it('purgeAll 对已清退租户幂等重跑仍返回 completed: true（18 项），且新增适配器业务查询均已清零', async () => {
    const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })

    await suite.orchestrator.provisionAll('tenant-alpha', 'idem-prov-alpha-2')
    await suite.orchestrator.provisionAll('tenant-beta', 'idem-prov-beta-2')
    await seedAll18AdaptersForTenant(suite, 'tenant-alpha')
    await seedAll18AdaptersForTenant(suite, 'tenant-beta')

    const firstPurge = await suite.orchestrator.purgeAll('tenant-alpha')
    const secondPurge = await suite.orchestrator.purgeAll('tenant-alpha')

    expect(firstPurge.completed).toBe(true)
    expect(secondPurge.completed).toBe(true)
    expect(secondPurge.results).toHaveLength(18)

    expect(await suite.billing.getTenantBalance('tenant-alpha')).toBe(0n)
    expect(suite.modelGateway.listTenantCalls('tenant-alpha')).toHaveLength(0)
    expect(suite.notification.listDeliveries('tenant-alpha')).toHaveLength(0)
    expect(suite.inbox.listConversations('tenant-alpha')).toHaveLength(0)
    expect(suite.workflow.listRuns('tenant-alpha')).toHaveLength(0)
    expect(await suite.analytics.summarizeSite('tenant-alpha', 'site-tenant-alpha')).toEqual({
      pageViews: 0,
      uniqueVisitors: 0,
    })
    expect(suite.observability.listTraces('tenant-alpha')).toHaveLength(0)
    expect(suite.messaging.listSentMessages('tenant-alpha')).toHaveLength(0)

    expect(await suite.billing.getTenantBalance('tenant-beta')).toBe(23_500_000n)
    expect(suite.modelGateway.listTenantCalls('tenant-beta')).toHaveLength(1)
    expect(suite.inbox.listConversations('tenant-beta')).toHaveLength(1)
  })
})
