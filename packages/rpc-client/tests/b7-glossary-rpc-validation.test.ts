import { createPlatformApiServer } from '@platform/api-server'
import { createVisualEditorEngine } from '@platform/editor-engine'
import { createPlatformMarketingFunnelService } from '@platform/marketing-funnel'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createPlatformScheduler } from '@platform/scheduler'
import { createWebhooksAndChannelsHub } from '@platform/webhooks-and-channels'
import { expect, it } from 'vitest'
import { createAdminRpcClient, mountExtendedDomainProcedures } from '../src/index.ts'

it('B7-01 错误译法不覆盖已保存术语，合法更新和无译文字典的禁译词仍可保存', async () => {
  const runtime = createPlatformBackendRuntime()
  const email = 'owner@glossary-validation.example'
  const ip = '203.0.113.10'
  const otp = await runtime.tenancy.requestLoginOtp({ email, ip })
  const { owner, tenant } = await runtime.tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'glossary-validation-owner',
    tenantName: 'Glossary Validation',
    tenantSlug: 'glossary-validation',
    idempotencyKey: 'glossary-registration',
    ip,
  })
  const ownerToken = 'glossary-owner-token'
  const apiServer = createPlatformApiServer({
    runtime,
    resolveAdminSession: (token) => (token === ownerToken ? { userId: owner.userId, tenantId: tenant.id } : null),
  })
  const audit = runtime.growthOps.auditLedger
  mountExtendedDomainProcedures({
    apiServer,
    runtime,
    editor: createVisualEditorEngine({ audit }),
    marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps: runtime.growthOps }),
    scheduler: createPlatformScheduler({ runtime, getKnownTenantIds: () => [tenant.id] }),
    webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: runtime.adapters.mail, audit }),
  })
  const client = createAdminRpcClient({
    baseUrl: 'https://admin.platform.local',
    getBearerToken: () => ownerToken,
    fetchImpl: (req) => apiServer.handleAdminFetch(req),
  })
  const termKey = '图样'
  const upsert = (values: Record<string, unknown>) => client.call('glossary.upsertTerm', { termKey, ...values })
  const current = () => {
    const lock = runtime.catalogFacts.applyGlossaryLocks(tenant.id, 'en', termKey)
    return lock.restore(lock.protectedText)
  }

  await upsert({ translations: { en: 'drawing' } })
  for (const invalid of [
    { translations: { en: ' ' } },
    { translations: { en: 5 } },
    { translations: { en: 'valid', xx: 'invalid' } },
    { translations: [] },
    { translations: 'drawing' },
    { translations: {} },
    {},
    { translations: { en: 'drawing' }, lockedDoNotTranslate: 'false' },
    { translations: { en: 'drawing' }, lockedDoNotTranslate: true },
  ]) {
    await expect(upsert(invalid)).rejects.toMatchObject({ name: 'RpcClientError', code: 'invalid_input', httpStatus: 400 })
    expect(current()).toBe('drawing')
  }
  await upsert({ translations: { en: 'diagram', de: 'Skizze' } })
  expect(current()).toBe('diagram')
  await upsert({ lockedDoNotTranslate: true })
  expect(current()).toBe(termKey)
})
