// @platform/adapters（FRZ-06 / J5）：外部系统适配器契约、组件治理清单、跨系统租户编排与套件工厂。

import { createBuiltinAuthAdapter, createBuiltinEdgeKvAdapter, createBuiltinStorageAdapter, createSandboxCustomDomainAdapter } from './auth-storage-edge.ts'
import { OSS_COMPONENT_CATALOG } from './catalog.ts'
import { createSandboxMessagingAdapter, createSandboxTurnstileAdapter, createSandboxVideoModelAdapter } from './external-sandbox-adapters.ts'
import { type AdapterClock, assertSandboxAllowed, resolveAppProfile, resolveHmacKeyMaterial } from './guards.ts'
import { createSandboxKybAdapter, createSandboxMailAdapter, createSandboxPaymentAdapter, createSandboxSocialAdapter } from './mail-payment-social-kyb.ts'
import { createProvisionOrchestrator } from './orchestrator.ts'
import {
  createBuiltinBillingMeterAdapter,
  createBuiltinInboxSyncAdapter,
  createBuiltinLlmObservabilityAdapter,
  createBuiltinModelGatewayAdapter,
  createBuiltinNotificationHubAdapter,
  createBuiltinSiteAnalyticsAdapter,
  createBuiltinWorkflowRuntimeAdapter,
} from './oss-builtin-adapters.ts'
import type { AppProfile, PlatformAdapterSuite } from './types.ts'

export {
  type AdaptersBootEnvironmentSpec,
  assertAdaptersBootEnvironment,
  BOOT_ENVIRONMENT_PROFILES,
  type BootEnvironmentProfile,
  b017ProductionProfileProblem,
  runAdaptersBootGuard,
} from './boot-guard.ts'
export { OSS_COMPONENT_CATALOG } from './catalog.ts'
export { inspectForViruses, scanForViruses, type VirusScanResult, virusScannerConfigured } from './clamav-scan.ts'
export {
  createSandboxMessagingAdapter,
  createSandboxTurnstileAdapter,
  createSandboxVideoModelAdapter,
} from './external-sandbox-adapters.ts'
export {
  assertNoCardholderData,
  assertSandboxAllowed,
  deriveSigningKey,
  resolveAppProfile,
  resolveHmacKeyMaterial,
  resolvePackageSigningKey,
} from './guards.ts'
export { fetchReceivedAttachments, fetchReceivedMail, type ReceivedAttachment, type ReceivedMail, verifyResendWebhook } from './mail-resend-inbound.ts'
export { type ResendMessage, sendResendMail } from './mail-resend-live.ts'
export { createProvisionOrchestrator } from './orchestrator.ts'
export {
  createBuiltinBillingMeterAdapter,
  createBuiltinInboxSyncAdapter,
  createBuiltinLlmObservabilityAdapter,
  createBuiltinModelGatewayAdapter,
  createBuiltinNotificationHubAdapter,
  createBuiltinSiteAnalyticsAdapter,
  createBuiltinWorkflowRuntimeAdapter,
} from './oss-builtin-adapters.ts'
export { createCloudLiveTurnstileAdapter } from './turnstile-live.ts'
export * from './types.ts'
export * from './wallet-ledger.ts'

/** FRZ-06 / ADR-0003 / B-017：按运行档位构建全部 18 个外部系统适配器套件并注册跨系统租户生命周期编排 */
export function createAdapterSuite(opts?: {
  profile?: AppProfile
  signingSecret?: string
  now?: AdapterClock
  env?: Readonly<Record<string, string | undefined>>
  nodeEnv?: string
}): PlatformAdapterSuite {
  const targetEnv = opts?.env ?? process.env
  const effectiveEnv = opts?.nodeEnv !== undefined ? { ...targetEnv, NODE_ENV: opts.nodeEnv } : targetEnv
  const profile = opts?.profile ?? resolveAppProfile(effectiveEnv)

  // ADR-0003：当前套件中外部付费系统使用 sandbox 实现，production 档位立即拦截
  const customDomain = createSandboxCustomDomainAdapter()
  const mail = createSandboxMailAdapter()
  const hmacKeyMaterial = resolveHmacKeyMaterial(profile, opts?.signingSecret)
  const payment = createSandboxPaymentAdapter(hmacKeyMaterial, { now: opts?.now })
  const social = createSandboxSocialAdapter()
  const kyb = createSandboxKybAdapter()
  const turnstile = createSandboxTurnstileAdapter()
  const messaging = createSandboxMessagingAdapter()
  const videoModel = createSandboxVideoModelAdapter()

  assertSandboxAllowed(profile, 'customDomain', customDomain.impl)
  assertSandboxAllowed(profile, 'mail', mail.impl)
  assertSandboxAllowed(profile, 'payment', payment.impl)
  assertSandboxAllowed(profile, 'social', social.impl)
  assertSandboxAllowed(profile, 'kyb', kyb.impl)
  assertSandboxAllowed(profile, 'turnstile', turnstile.impl)
  assertSandboxAllowed(profile, 'messaging', messaging.impl)
  assertSandboxAllowed(profile, 'videoModel', videoModel.impl)

  const auth = createBuiltinAuthAdapter(profile, { now: opts?.now })
  const storage = createBuiltinStorageAdapter(hmacKeyMaterial)
  const edgeKv = createBuiltinEdgeKvAdapter()
  const modelGateway = createBuiltinModelGatewayAdapter({ now: opts?.now })
  const billing = createBuiltinBillingMeterAdapter({ now: opts?.now })
  const notification = createBuiltinNotificationHubAdapter({ now: opts?.now })
  const inbox = createBuiltinInboxSyncAdapter({ now: opts?.now })
  const workflow = createBuiltinWorkflowRuntimeAdapter({ now: opts?.now })
  const analytics = createBuiltinSiteAnalyticsAdapter({ now: opts?.now })
  const observability = createBuiltinLlmObservabilityAdapter({ now: opts?.now })

  const orchestrator = createProvisionOrchestrator()
  for (const sys of [
    auth,
    storage,
    edgeKv,
    customDomain,
    mail,
    payment,
    social,
    kyb,
    modelGateway,
    billing,
    notification,
    inbox,
    workflow,
    analytics,
    observability,
    turnstile,
    messaging,
    videoModel,
  ]) {
    orchestrator.registerSystem(sys)
  }

  return {
    profile,
    components: OSS_COMPONENT_CATALOG,
    orchestrator,
    auth,
    storage,
    edgeKv,
    customDomain,
    mail,
    payment,
    social,
    kyb,
    modelGateway,
    billing,
    notification,
    inbox,
    workflow,
    analytics,
    observability,
    turnstile,
    messaging,
    videoModel,
  }
}
