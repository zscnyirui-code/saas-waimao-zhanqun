// @platform/orchestration：全平台 13 包统一纯后端装配运行时与 A3/A7/H7 编排服务入口。

import { createAdapterSuite, createBuiltinWalletLedger, deriveSigningKey, resolveAppProfile, resolveHmacKeyMaterial } from '@platform/adapters'
import type { ModelCallRecord } from '@platform/ai-gateway'
import {
  createKnowledgeRetrievalEngine,
  createModelGateway,
  createPromptEvalRegistry,
  type GatewayRuntimeContext,
  type LlmTransport,
  type ModelEndpointDef,
  type ModelGateway,
  type ModelRequest,
  type ModelResponse,
  type ProviderPolicyDef,
  type TaskModelChoice,
} from '@platform/ai-gateway'
import { createCatalogFactsService } from '@platform/catalog-facts'
import { AppError } from '@platform/core'
import { createCrmInquiriesService } from '@platform/crm-inquiries'
import { createGrowthOpsService } from '@platform/growth-ops'
import { createDefaultIndustryRegistry } from '@platform/industry-packs'
import { createIntakeParserEngine } from '@platform/parser'
import { createSiteEngine } from '@platform/site-engine'
import { coreRegistry } from '@platform/sitespec'
import { createTenancyService } from '@platform/tenancy'
import { createTradePaymentsService } from '@platform/trade-payments'
import { createAutopilotGuard, createWorkflowEngine, type TenantAutonomyState } from '@platform/workflows'
import { createHelpAndDiagnosticsHandlers } from './help-and-diagnostics.ts'
import { createMerchantAssistantHandlers } from './merchant-assistant.ts'
import { createOnboardingHandlers } from './onboarding.ts'
import { createRuntimeTrackers, type RuntimeTrackers } from './shared.ts'
import type { PlatformBackendRuntime, PlatformOrchestrationService } from './types.ts'

export * from './types.ts'

function createRuntimeEndpoints(): Map<string, ModelEndpointDef> {
  const list: ModelEndpointDef[] = [
    {
      key: 'qwen_intl_sg',
      provider: 'qwen_intl',
      model: 'qwen-plus-intl',
      category: 'OPEN_OFFSHORE',
      dataRegion: 'SG',
      modalities: ['TEXT', 'VISION'],
      contextWindow: 128_000,
      inputPricePerMillionMicros: 1_500_000,
      outputPricePerMillionMicros: 6_000_000,
      cachedPricePerMillionMicros: 300_000,
      supportsStructuredOutput: true,
      enabled: true,
      evalScores: {
        'site.copy': 90,
        'site.generate': 90,
        'site.patch': 90,
        'site.chat': 90,
        'inquiry.spam': 90,
        'inquiry.reply': 90,
        'inquiry.summarize': 90,
        'intake.extract': 90,
      },
      terms: {
        usedForTraining: false,
        zeroRetentionEnabled: true,
        retentionDays: 0,
      },
    },
    {
      key: 'qwen_image_sg',
      provider: 'qwen_intl',
      model: 'wanx-sg',
      category: 'OPEN_OFFSHORE',
      dataRegion: 'SG',
      modalities: ['IMAGE'],
      contextWindow: 4_096,
      inputPricePerMillionMicros: 0,
      outputPricePerMillionMicros: 0,
      cachedPricePerMillionMicros: 0,
      unitPriceMicrosUsd: 40_000,
      supportsStructuredOutput: false,
      enabled: true,
      terms: {
        usedForTraining: false,
        zeroRetentionEnabled: true,
        retentionDays: 0,
      },
    },
  ]
  return new Map(list.map((ep) => [ep.key, ep]))
}

function createRuntimeProviderPolicies(): Map<string, ProviderPolicyDef> {
  return new Map([
    [
      'qwen_intl',
      {
        provider: 'qwen_intl',
        supportedCountries: ['SG', 'MY', 'VN', 'TH', 'ID', 'US', 'GB', 'DE', 'JP', 'CN'],
        checksIncorporationCountry: false,
        checksBeneficialOwnerCountry: false,
      },
    ],
  ])
}

function buildDeterministicSchemaValue(schema: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!schema || typeof schema !== 'object') {
    return { status: 'ok' }
  }
  const props = schema.properties as Record<string, Record<string, unknown>> | undefined
  if (!props || typeof props !== 'object') {
    return { status: 'ok' }
  }
  const out: Record<string, unknown> = {}
  for (const [key, propSchema] of Object.entries(props)) {
    const enumList = propSchema?.enum
    if (Array.isArray(enumList) && enumList.length > 0) {
      out[key] = enumList[0]
      continue
    }
    const kind = propSchema?.type
    if (kind === 'number' || kind === 'integer') {
      const minVal = typeof propSchema.minimum === 'number' ? propSchema.minimum : 1
      out[key] = minVal
    } else if (kind === 'boolean') {
      out[key] = true
    } else if (kind === 'array') {
      out[key] = []
    } else if (kind === 'object') {
      out[key] = {}
    } else {
      out[key] = 'ok'
    }
  }
  return out
}

function createDeterministicLocalTransport(): LlmTransport {
  return {
    async complete(req) {
      if (req.endpoint.modalities.includes('IMAGE')) {
        return {
          rawText: 'sandbox://generated-image/placeholder.webp',
          usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0, units: 1 },
        }
      }
      if (req.outputSchema) {
        const structured = buildDeterministicSchemaValue(req.outputSchema)
        return {
          rawText: JSON.stringify(structured),
          parsedJson: structured,
          usage: { inputTokens: 800, outputTokens: 320, cachedTokens: 100 },
        }
      }
      return {
        rawText: JSON.stringify({
          taskKey: req.taskKey,
          status: 'ok',
          summary: 'Deterministic local sandbox completion',
        }),
        usage: { inputTokens: 800, outputTokens: 320, cachedTokens: 100 },
      }
    },
  }
}

function createRuntimeModelGateway(deps: {
  wallet: ReturnType<typeof createBuiltinWalletLedger>
  audit: ReturnType<typeof createGrowthOpsService>['auditLedger']
  trackers: RuntimeTrackers
  now: () => Date
}): ModelGateway {
  const endpoints = createRuntimeEndpoints()
  const providerPolicies = createRuntimeProviderPolicies()
  const transport = createDeterministicLocalTransport()
  const tenantDailySpend = new Map<string, number>()
  const platformDailySpend = new Map<string, number>()

  return {
    async invoke<T = unknown>(request: ModelRequest): Promise<ModelResponse<T>> {
      const rawVarTenantId = request.variables?.tenantId
      const tenantId =
        typeof rawVarTenantId === 'string' && rawVarTenantId.trim().length > 0
          ? rawVarTenantId.trim()
          : deps.trackers.lastActiveTenantId || 'runtime-default-tenant'

      const today = deps.now().toISOString().slice(0, 10)
      const tenantDayKey = `${tenantId}\0${today}`
      const tenantSpent = tenantDailySpend.get(tenantDayKey) ?? 0
      const platformSpent = platformDailySpend.get(today) ?? 0

      const choiceForTask = (): TaskModelChoice =>
        request.modality === 'IMAGE'
          ? { primaryEndpointKey: 'qwen_image_sg', fallbackEndpointKey: null }
          : { primaryEndpointKey: 'qwen_intl_sg', fallbackEndpointKey: null }

      const runtimeCtx: GatewayRuntimeContext = {
        tenantId,
        today,
        choiceForTask,
        endpoints,
        providerPolicies,
        eligibilities: new Map(),
        cnConsent: null,
        spendProtection: {
          tenantDailyCapMicrosUsd: 500_000_000,
          tenantSpentTodayMicrosUsd: tenantSpent,
          platformDailyCapMicrosUsd: 5_000_000_000,
          platformSpentTodayMicrosUsd: platformSpent,
        },
        walletGate: deps.wallet.gateForTenant(tenantId),
        transport,
        async onCallRecorded(record: ModelCallRecord) {
          tenantDailySpend.set(tenantDayKey, (tenantDailySpend.get(tenantDayKey) ?? 0) + record.chargedMicrosUsd)
          platformDailySpend.set(today, (platformDailySpend.get(today) ?? 0) + record.chargedMicrosUsd)
          await deps.audit.record({
            tenantId: record.tenantId,
            actor: { type: 'AI', id: record.taskKey },
            action: 'model.gateway_invoked',
            targetType: 'model_call',
            targetId: record.callId,
            metadata: {
              endpointKey: record.endpointKey,
              provider: record.provider,
              status: record.status,
              rawCostMicrosUsd: record.rawCostMicrosUsd,
              chargedMicrosUsd: record.chargedMicrosUsd,
            },
          })
        },
      }

      const gateway = createModelGateway(runtimeCtx)
      return gateway.invoke<T>(request)
    },
  }
}

/** 装配全平台 13 包统一纯后端确定性运行时（A3/A7/H7 + CH-1..CH-7 全链路集成） */
export function createPlatformBackendRuntime(opts?: { now?: () => Date }): PlatformBackendRuntime {
  const now = opts?.now ?? (() => new Date())
  const trackers = createRuntimeTrackers()

  const adaptersRaw = createAdapterSuite({ profile: resolveAppProfile(), signingSecret: process.env.PLATFORM_SIGNING_SECRET })
  const activeRoutesByTenant = new Map<string, Map<string, string>>()
  const normalizeRouteHost = (rawHost: string): string => rawHost.trim().toLowerCase().replace(/\.+$/, '')
  const syncPublishedReleaseFromRoutes = (tenantId: string): void => {
    const routes = activeRoutesByTenant.get(tenantId)
    if (routes && routes.size > 0) {
      const latest = Array.from(routes.values()).at(-1)
      if (latest) {
        trackers.publishedReleaseByTenant.set(tenantId, latest)
      }
      return
    }
    trackers.publishedReleaseByTenant.delete(tenantId)
  }
  const adapters: typeof adaptersRaw = {
    ...adaptersRaw,
    edgeKv: {
      ...adaptersRaw.edgeKv,
      async putRoute(pointer) {
        await adaptersRaw.edgeKv.putRoute(pointer)
        const normHost = normalizeRouteHost(pointer.hostname)
        let routes = activeRoutesByTenant.get(pointer.tenantId)
        if (!routes) {
          routes = new Map()
          activeRoutesByTenant.set(pointer.tenantId, routes)
        }
        routes.set(normHost, pointer.releaseId)
        trackers.publishedReleaseByTenant.set(pointer.tenantId, pointer.releaseId)
      },
      async deleteRoute(hostname, tenantId) {
        await adaptersRaw.edgeKv.deleteRoute(hostname, tenantId)
        const normHost = normalizeRouteHost(hostname)
        const routes = activeRoutesByTenant.get(tenantId)
        if (routes) {
          routes.delete(normHost)
          if (routes.size === 0) {
            activeRoutesByTenant.delete(tenantId)
          }
        }
        syncPublishedReleaseFromRoutes(tenantId)
      },
      async reconcileWithTruth(truthRoutes) {
        const res = await adaptersRaw.edgeKv.reconcileWithTruth(truthRoutes)
        activeRoutesByTenant.clear()
        trackers.publishedReleaseByTenant.clear()
        for (const item of truthRoutes) {
          const normHost = normalizeRouteHost(item.hostname)
          let routes = activeRoutesByTenant.get(item.tenantId)
          if (!routes) {
            routes = new Map()
            activeRoutesByTenant.set(item.tenantId, routes)
          }
          routes.set(normHost, item.releaseId)
          trackers.publishedReleaseByTenant.set(item.tenantId, item.releaseId)
        }
        return res
      },
    },
  }
  const growthOpsRaw = createGrowthOpsService({ now })
  const wallet = createBuiltinWalletLedger({ now })
  const parser = createIntakeParserEngine()
  const industryRegistry = createDefaultIndustryRegistry()
  const catalogFactsRaw = createCatalogFactsService({ audit: growthOpsRaw.auditLedger })

  const tenancyRaw = createTenancyService({
    auth: adapters.auth,
    kybScreening: adapters.kyb,
    orchestrator: adapters.orchestrator,
    audit: growthOpsRaw.auditLedger,
    walletForTenant: (tid) => wallet.gateForTenant(tid),
    now,
  })

  // 轻量追踪活跃租户上下文以联动工作流与常设授权默认租户视图
  const tenancy: typeof tenancyRaw = {
    ...tenancyRaw,
    async registerWithOtp(input) {
      const res = await tenancyRaw.registerWithOtp(input)
      trackers.lastActiveTenantId = res.tenant.id
      return res
    },
    switchTenantContext(input) {
      const ctx = tenancyRaw.switchTenantContext(input)
      trackers.lastActiveTenantId = ctx.tenantId
      return ctx
    },
  }

  // 镜像记录产品与素材状态，支撑 A3 最低就绪度校验并兼容指定初始 productId 的幂等 upsert（不改 @platform/catalog-facts 对外接口）
  const externalToRawProductId = new Map<string, string>()
  const catalogFacts: typeof catalogFactsRaw = {
    ...catalogFactsRaw,
    upsertProduct(input) {
      let bucket = trackers.productsByTenant.get(input.tenantId)
      if (!bucket) {
        bucket = new Map()
        trackers.productsByTenant.set(input.tenantId, bucket)
      }
      let product: ReturnType<typeof catalogFactsRaw.upsertProduct>
      if (input.productId !== undefined) {
        const key = `${input.tenantId}:${input.productId}`
        const mappedRawId = externalToRawProductId.get(key)
        if (mappedRawId) {
          const updated = catalogFactsRaw.upsertProduct({ ...input, productId: mappedRawId })
          product = { ...updated, id: input.productId }
        } else if (bucket.has(input.productId)) {
          product = catalogFactsRaw.upsertProduct(input)
        } else {
          const created = catalogFactsRaw.upsertProduct({ ...input, productId: undefined })
          externalToRawProductId.set(key, created.id)
          product = { ...created, id: input.productId }
        }
      } else {
        product = catalogFactsRaw.upsertProduct(input)
      }
      bucket.set(product.id, product)
      return product
    },
    registerAsset(input) {
      const asset = catalogFactsRaw.registerAsset(input)
      let bucket = trackers.assetsByTenant.get(asset.tenantId)
      if (!bucket) {
        bucket = new Map()
        trackers.assetsByTenant.set(asset.tenantId, bucket)
      }
      bucket.set(asset.id, asset)
      return asset
    },
  }

  const growthOps: typeof growthOpsRaw = {
    ...growthOpsRaw,
    connectSocialAccount(input) {
      const acc = growthOpsRaw.connectSocialAccount(input)
      let bucket = trackers.socialAccountsByTenant.get(acc.tenantId)
      if (!bucket) {
        bucket = new Map()
        trackers.socialAccountsByTenant.set(acc.tenantId, bucket)
      }
      bucket.set(acc.id, acc)
      return acc
    },
    disconnectSocialAccount(tenantId, accountId) {
      const res = growthOpsRaw.disconnectSocialAccount(tenantId, accountId)
      const bucket = trackers.socialAccountsByTenant.get(tenantId)
      const existing = bucket?.get(accountId)
      if (bucket && existing) {
        bucket.set(accountId, { ...existing, status: 'DISCONNECTED' })
      }
      return res
    },
  }

  const modelGateway = createRuntimeModelGateway({
    wallet,
    audit: growthOps.auditLedger,
    trackers,
    now,
  })
  const promptEval = createPromptEvalRegistry()
  const knowledgeRetrieval = createKnowledgeRetrievalEngine()

  let workflowTenantScope = ''
  const workflowsRaw = createWorkflowEngine({
    tenantProvider: () => workflowTenantScope || trackers.lastActiveTenantId,
    nowMs: () => now().getTime(),
    auditSink: growthOps.auditLedger,
  })
  const workflows: typeof workflowsRaw = {
    ...workflowsRaw,
    async start(input) {
      const payloadTenantId = input.input.tenantId
      if (typeof payloadTenantId === 'string' && payloadTenantId.trim().length > 0) {
        workflowTenantScope = payloadTenantId.trim()
      }
      return workflowsRaw.start(input)
    },
  }

  const autopilot = createAutopilotGuard(
    (): TenantAutonomyState => {
      const tid = trackers.lastActiveTenantId || 'runtime-default-tenant'
      return {
        tenantId: tid,
        pausedAll: false,
        pausedActions: new Set(),
        platformPaused: growthOps.isTenantEmergencyFrozen(tid),
        grants: [],
      }
    },
    () => now().toISOString(),
  )

  // FU-FRZ-06-SEEDS：主密钥非空白才按用途派生子密钥；为空不传，local 走种子，staging/production 失败关闭
  // 派生前先按档位校验主密钥，免得弱主密钥经派生“洗白”成合格长度的子密钥
  const signingMaster = process.env.PLATFORM_SIGNING_SECRET?.trim()
    ? resolveHmacKeyMaterial(resolveAppProfile(), process.env.PLATFORM_SIGNING_SECRET)
    : undefined
  const subKey = (purpose: string): string | undefined => (signingMaster === undefined ? undefined : deriveSigningKey(signingMaster, purpose))

  const siteEngineRaw = createSiteEngine({
    signingSecret: subKey('site'),
    edgeKv: adapters.edgeKv,
    storage: adapters.storage,
    customDomain: adapters.customDomain,
    blockRegistry: coreRegistry,
    platformSiteRootDomain: 'sites.neutral-host.test',
    adminControlPlaneDomain: 'admin.neutral-host.test',
  })
  const siteEngine: typeof siteEngineRaw = {
    ...siteEngineRaw,
    allocatePlatformSubdomain(tenantId, label) {
      const fqdn = siteEngineRaw.allocatePlatformSubdomain(tenantId, label)
      let set = trackers.subdomainsByTenant.get(tenantId)
      if (!set) {
        set = new Set()
        trackers.subdomainsByTenant.set(tenantId, set)
      }
      set.add(fqdn)
      return fqdn
    },
    async requestCustomDomain(input) {
      const record = await siteEngineRaw.requestCustomDomain(input)
      let map = trackers.customDomainsByTenant.get(record.tenantId)
      if (!map) {
        map = new Map()
        trackers.customDomainsByTenant.set(record.tenantId, map)
      }
      map.set(record.hostname, record)
      return record
    },
    async verifyDomainTxtAndActivate(input) {
      const record = await siteEngineRaw.verifyDomainTxtAndActivate(input)
      let map = trackers.customDomainsByTenant.get(record.tenantId)
      if (!map) {
        map = new Map()
        trackers.customDomainsByTenant.set(record.tenantId, map)
      }
      map.set(record.hostname, record)
      return record
    },
    async sweepDanglingDomains(activeTenantIds, externalPointedHostnames) {
      // C8-08：仅在引擎确认清退后更新诊断；不删除扫描期间重新绑定的新记录。
      const candidates = [...trackers.customDomainsByTenant]
        .filter(([tenantId]) => !activeTenantIds.has(tenantId))
        .flatMap(([, records]) => [...records.values()])
      const result = await siteEngineRaw.sweepDanglingDomains(activeTenantIds, externalPointedHostnames)
      const unbound = new Set(result.unboundHostnames)
      for (const record of candidates) {
        const records = trackers.customDomainsByTenant.get(record.tenantId)
        if (!unbound.has(record.hostname) || records?.get(record.hostname) !== record) continue
        records.delete(record.hostname)
        if (records.size === 0) trackers.customDomainsByTenant.delete(record.tenantId)
      }
      return result
    },
    async publishStaticRelease(input) {
      const res = await siteEngineRaw.publishStaticRelease(input)
      trackers.publishedReleaseByTenant.set(input.tenantId, input.releaseId)
      return res
    },
  }

  const crmInquiries = createCrmInquiriesService({
    mail: adapters.mail,
    audit: growthOps.auditLedger,
    walletForTenant: (tid) => wallet.gateForTenant(tid),
    factsForTenant: (tid) => catalogFacts.readerForTenant(tid),
    now,
  })

  const tradePaymentsRaw = createTradePaymentsService({
    signingSecret: subKey('trade'),
    paymentAdapter: adapters.payment,
    audit: growthOps.auditLedger,
    now,
  })
  const adapterSessionByPaymentReqId = new Map<string, string>()
  const tradePayments: typeof tradePaymentsRaw = {
    ...tradePaymentsRaw,
    async proposePayoutAccount(ctx, input) {
      const account = await tradePaymentsRaw.proposePayoutAccount(ctx, input)
      let map = trackers.payoutAccountsByTenant.get(account.tenantId)
      if (!map) {
        map = new Map()
        trackers.payoutAccountsByTenant.set(account.tenantId, map)
      }
      map.set(account.id, account)
      return account
    },
    activateMaturedPayoutAccounts(tenantId) {
      const activated = tradePaymentsRaw.activateMaturedPayoutAccounts(tenantId)
      if (activated.length > 0) {
        let map = trackers.payoutAccountsByTenant.get(tenantId)
        if (!map) {
          map = new Map()
          trackers.payoutAccountsByTenant.set(tenantId, map)
        }
        for (const acc of activated) {
          map.set(acc.id, acc)
        }
      }
      return activated
    },
    async createMilestonePaymentLink(ctx, input) {
      const req = await tradePaymentsRaw.createMilestonePaymentLink(ctx, input)
      const sessionId = adapters.payment.getSession(req.tenantId, req.id) ? req.id : decodeURIComponent(req.checkoutUrl.split('/').pop() ?? '')
      if (sessionId) {
        adapterSessionByPaymentReqId.set(req.id, sessionId)
      }
      return req
    },
    async ingestPaymentEvent(input) {
      const terminalReport = input.reportedStatus === 'SUCCEEDED' || input.reportedStatus === 'FAILED'
      const sessionId = adapterSessionByPaymentReqId.get(input.paymentRequestId) ?? input.paymentRequestId

      // 适配器同步会拒收金额/币种与原单不符的报文；必须在服务层写入任何状态之前同口径拒收，
      // 否则会出现“服务层已终结而会话仍 PENDING”的静默不一致。不用原单金额替回调补金额。
      if (terminalReport) {
        const session = adapters.payment.getSession(input.tenantId, sessionId)
        if (session && session.status === 'PENDING') {
          if (input.amountMinor !== undefined && input.amountMinor !== session.amountMinor) {
            throw new AppError('validation_failed', '回调金额与收款单不符')
          }
          if (input.currency !== undefined && (typeof input.currency !== 'string' || input.currency.trim().toUpperCase() !== session.currency)) {
            throw new AppError('validation_failed', '回调币种与收款单不符')
          }
        }
      }

      // 先过服务层（校验 + 入账）；仅当服务层结果状态等于上报状态且属 {SUCCEEDED, FAILED} 时才推进适配器会话
      const result = await tradePaymentsRaw.ingestPaymentEvent(input)
      if (terminalReport && result.currentStatus === input.reportedStatus) {
        const existingSession = adapters.payment.getSession(input.tenantId, sessionId)
        if (existingSession && existingSession.status === 'PENDING') {
          const rawBody = JSON.stringify({
            eventId: `sync-${input.eventId}`,
            tenantId: input.tenantId,
            requestId: sessionId,
            status: input.reportedStatus,
            ...(input.amountMinor !== undefined ? { amountMinor: input.amountMinor } : {}),
            ...(input.currency !== undefined ? { currency: input.currency } : {}),
          })
          const signature = adapters.payment.signWebhookPayload(rawBody)
          const synced = await adapters.payment.handleWebhook({ rawBody, signature })
          if (!synced.accepted && !synced.deduplicated) {
            throw new AppError('conflict', '适配器会话拒绝同步终态，保持 PENDING 待对账')
          }
        }
      }
      return result
    },
  }

  const orchestration: PlatformOrchestrationService = {
    ...createOnboardingHandlers({
      tenancy,
      parser,
      catalogFacts,
      audit: growthOps.auditLedger,
      trackers,
      now,
    }),
    ...createHelpAndDiagnosticsHandlers({
      tenancy,
      adapters,
      crmInquiries,
      tradePayments,
      audit: growthOps.auditLedger,
      trackers,
      now,
    }),
    ...createMerchantAssistantHandlers({
      tenancy,
      growthOps,
      crmInquiries,
      audit: growthOps.auditLedger,
      now,
    }),
  }

  if (!orchestration) {
    throw new AppError('internal', 'failed to initialize orchestration runtime')
  }

  return {
    adapters,
    wallet,
    growthOps,
    tenancy,
    parser,
    industryRegistry,
    catalogFacts,
    modelGateway,
    promptEval,
    knowledgeRetrieval,
    workflows,
    autopilot,
    siteEngine,
    crmInquiries,
    tradePayments,
    orchestration,
  }
}
