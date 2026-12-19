// A3 自助开通向导领域编排：11 步状态机、断点恢复、五源合规导入、最低就绪度校验、免费版面预估、示例水印守卫与防骚扰流失提醒。

import type { CatalogFactsService } from '@platform/catalog-facts'
import type { AuditSink, FactValue, TenantContext } from '@platform/core'
import { AppError, isFactUsable } from '@platform/core'
import type { ExtractedCandidateFact, IntakeParserEngine } from '@platform/parser'
import type { TenancyService } from '@platform/tenancy'
import { type RuntimeTrackers, requireNonEmptyText } from './shared.ts'
import {
  type MissingReadinessItem,
  ONBOARDING_STEP_CODES,
  type OnboardingSessionState,
  type OnboardingSourceImportInput,
  type OnboardingStepCode,
  type PlatformOrchestrationService,
  type ReadinessCheckResult,
} from './types.ts'

interface MutableOnboardingSession {
  readonly tenantId: string
  industryCode: string | null
  currentStepIndex: number
  currentStep: OnboardingStepCode
  readonly completedSteps: OnboardingStepCode[]
  containsSampleData: boolean
  watermarkRequired: boolean
  publishedReleaseId: string | null
  reminderCountSent: number
  lastReminderWindowHours: number
  optedOutReminders: boolean
  readonly startedAtIso: string
  lastActiveAtIso: string
  readonly stepDurationMsByCode: Record<string, number>
}

const DEFAULT_FREE_LAYOUT_SECTIONS = ['Hero', 'FeatureStrip', 'ProductGrid', 'FactoryStats', 'CertificateWall', 'InquiryForm'] as const

const ESTIMATED_FIRST_GEN_MIN_USD_MICROS = 150_000
const ESTIMATED_FIRST_GEN_MAX_USD_MICROS = 650_000
const CHURN_REMINDER_HOURS = [24, 72] as const

const COMPANY_NAME_KEYS = new Set(['company_name', 'legal_name', 'companyname'])
const CONTACT_ATTRIBUTE_KEYS = new Set(['contact_email', 'contact_phone', 'contact_info', 'email', 'phone', 'whatsapp'])

function cloneSession(session: MutableOnboardingSession): OnboardingSessionState {
  return {
    tenantId: session.tenantId,
    industryCode: session.industryCode,
    currentStepIndex: session.currentStepIndex,
    currentStep: session.currentStep,
    completedSteps: [...session.completedSteps],
    containsSampleData: session.containsSampleData,
    watermarkRequired: session.watermarkRequired,
    publishedReleaseId: session.publishedReleaseId,
    reminderCountSent: session.reminderCountSent,
    optedOutReminders: session.optedOutReminders,
    startedAtIso: session.startedAtIso,
    lastActiveAtIso: session.lastActiveAtIso,
    stepDurationMsByCode: { ...session.stepDurationMsByCode },
  }
}

const COMPANY_PHONE_KEYS = new Set(['contact_phone', 'phone', 'whatsapp'])

function parseRawEntryValue(entry: OnboardingSourceImportInput['rawEntries'][number]): FactValue {
  const attributeKey = entry.attributeKey.trim()
  const trimmed = entry.rawValue.trim()
  // 型号和公司联系电话是文本标识，不能按数量解析而丢失前导零。
  if (attributeKey === 'model_number' || (entry.subjectType === 'COMPANY' && COMPANY_PHONE_KEYS.has(attributeKey.toLowerCase()))) {
    return { t: 'text', text: trimmed }
  }
  const numWithUnit = /^(-?\d+(?:\.\d+)?)\s*([a-zA-Z°/%]+)?$/.exec(trimmed)
  if (numWithUnit?.[1]) {
    const parsedNum = Number.parseFloat(numWithUnit[1])
    if (Number.isFinite(parsedNum)) {
      const unit = numWithUnit[2]?.trim()
      return unit ? { t: 'number', n: parsedNum, unit } : { t: 'number', n: parsedNum }
    }
  }
  return { t: 'text', text: trimmed }
}

export interface OnboardingDeps {
  readonly tenancy: TenancyService
  readonly parser: IntakeParserEngine
  readonly catalogFacts: CatalogFactsService
  readonly audit: AuditSink
  readonly trackers: RuntimeTrackers
  readonly now: () => Date
}

export type OnboardingHandlers = Pick<
  PlatformOrchestrationService,
  | 'startOrResumeOnboarding'
  | 'advanceOnboardingStep'
  | 'rollbackOnboardingStep'
  | 'importExternalMaterialsInWizard'
  | 'checkMinimumReadiness'
  | 'previewFreeLayoutWithoutModel'
  | 'enableSampleWatermarkPreview'
  | 'clearSampleDataForRealPublish'
  | 'assertPublishAllowedFromWizard'
  | 'evaluateOnboardingChurnReminders'
  | 'optOutOnboardingReminders'
>

export function createOnboardingHandlers(deps: OnboardingDeps): OnboardingHandlers {
  const sessions = new Map<string, MutableOnboardingSession>()
  const optedOutTenants = new Set<string>()

  const getOrCreateSession = (tenantId: string, industryCode?: string): MutableOnboardingSession => {
    const tid = requireNonEmptyText(tenantId, 'tenantId')
    const nowIso = deps.now().toISOString()
    const existing = sessions.get(tid)
    if (existing) {
      if (industryCode !== undefined && industryCode.trim().length > 0) {
        existing.industryCode = industryCode.trim()
      }
      if (optedOutTenants.has(tid)) {
        existing.optedOutReminders = true
      }
      existing.publishedReleaseId = deps.trackers.publishedReleaseByTenant.get(tid) ?? null
      existing.lastActiveAtIso = nowIso
      return existing
    }

    const created: MutableOnboardingSession = {
      tenantId: tid,
      industryCode: industryCode?.trim() ? industryCode.trim() : null,
      currentStepIndex: 0,
      currentStep: ONBOARDING_STEP_CODES[0],
      completedSteps: [],
      containsSampleData: false,
      watermarkRequired: false,
      publishedReleaseId: deps.trackers.publishedReleaseByTenant.get(tid) ?? null,
      reminderCountSent: 0,
      lastReminderWindowHours: 0,
      optedOutReminders: optedOutTenants.has(tid),
      startedAtIso: nowIso,
      lastActiveAtIso: nowIso,
      stepDurationMsByCode: {},
    }
    sessions.set(tid, created)
    return created
  }

  return {
    startOrResumeOnboarding(ctx: TenantContext, industryCode?: string): OnboardingSessionState {
      const tenant = deps.tenancy.getTenant(ctx.tenantId)
      if (tenant?.status !== 'ACTIVE') {
        throw new AppError('forbidden', '租户不存在或已停用，无法启动开通向导')
      }
      const session = getOrCreateSession(ctx.tenantId, industryCode)
      return cloneSession(session)
    },

    advanceOnboardingStep(ctx: TenantContext, completedStep: OnboardingStepCode, elapsedMs = 0): OnboardingSessionState {
      deps.tenancy.assertAccess(ctx, 'page.edit', 'write')

      const stepIdx = ONBOARDING_STEP_CODES.indexOf(completedStep)
      if (stepIdx < 0) {
        throw new AppError('invalid_input', `未知的开通向导步骤: ${String(completedStep)}`)
      }
      if (!Number.isFinite(elapsedMs) || elapsedMs < 0) {
        throw new AppError('invalid_input', 'elapsedMs 必须为非负有限数字')
      }

      const session = getOrCreateSession(ctx.tenantId)
      if (!session.completedSteps.includes(completedStep)) {
        session.completedSteps.push(completedStep)
      }
      session.stepDurationMsByCode[completedStep] = (session.stepDurationMsByCode[completedStep] ?? 0) + Math.trunc(elapsedMs)

      const nextIdx = Math.min(ONBOARDING_STEP_CODES.length - 1, Math.max(session.currentStepIndex, stepIdx + 1))
      session.currentStepIndex = nextIdx
      session.currentStep = ONBOARDING_STEP_CODES[nextIdx] ?? 'PUBLISH_FIRST_SITE'
      session.lastActiveAtIso = deps.now().toISOString()

      void deps.audit.record({
        tenantId: ctx.tenantId,
        actor: { type: 'USER', id: ctx.userId },
        action: 'onboarding.step_advanced',
        targetType: 'onboarding_session',
        targetId: ctx.tenantId,
        metadata: {
          completedStep,
          currentStep: session.currentStep,
          currentStepIndex: session.currentStepIndex,
        },
      })

      return cloneSession(session)
    },

    rollbackOnboardingStep(ctx: TenantContext, targetStep: OnboardingStepCode): OnboardingSessionState {
      deps.tenancy.assertAccess(ctx, 'page.edit', 'write')

      const targetIdx = ONBOARDING_STEP_CODES.indexOf(targetStep)
      if (targetIdx < 0) {
        throw new AppError('invalid_input', `未知的回退目标步骤: ${String(targetStep)}`)
      }

      // 在更新会话活跃时间前校验；拒绝的请求不能代为开启向导或改变断点。
      const existing = sessions.get(ctx.tenantId)
      if (!existing) {
        throw new AppError('precondition_failed', '请先启动开通向导')
      }
      if (targetStep === existing.currentStep) {
        return cloneSession(existing)
      }
      if (targetIdx > existing.currentStepIndex || !existing.completedSteps.includes(targetStep)) {
        throw new AppError('precondition_failed', '只能回退到已完成的前序步骤')
      }

      const fromStep = existing.currentStep
      const session = getOrCreateSession(ctx.tenantId)
      session.currentStepIndex = targetIdx
      session.currentStep = targetStep
      // 仅回退步骤指针与之后步骤的完成状态，绝不触碰或清除 catalogFacts 中已确认的事实记录
      for (let i = session.completedSteps.length - 1; i >= 0; i -= 1) {
        const code = session.completedSteps[i]
        if (code && ONBOARDING_STEP_CODES.indexOf(code) >= targetIdx) {
          session.completedSteps.splice(i, 1)
        }
      }

      void deps.audit.record({
        tenantId: ctx.tenantId,
        actor: { type: 'USER', id: ctx.userId },
        action: 'onboarding.step_rolled_back',
        targetType: 'onboarding_session',
        targetId: ctx.tenantId,
        metadata: { fromStep, targetStep },
      })

      return cloneSession(session)
    },

    async importExternalMaterialsInWizard(ctx: TenantContext, input: OnboardingSourceImportInput): Promise<{ importedCandidateCount: number }> {
      deps.tenancy.assertAccess(ctx, 'fact.manage', 'write')
      if (input.tenantId !== ctx.tenantId) {
        throw new AppError('forbidden', '禁止跨租户导入外部资料')
      }

      if (!input.ownershipAttested) {
        throw new AppError('forbidden', '导入外部资料前必须由商户明确声明拥有合法所有权或授权')
      }
      if (input.robotsDisallowed === true) {
        throw new AppError('validation_failed', '目标来源 robots.txt 禁止抓取，已中止导入')
      }

      const sourceUrlOrRef = requireNonEmptyText(input.sourceUrlOrRef, 'sourceUrlOrRef')
      const candidatesForValidation: ExtractedCandidateFact[] = input.rawEntries.map((entry, idx) => ({
        id: `import-${ctx.tenantId}-${idx + 1}`,
        tenantId: ctx.tenantId,
        subjectType: entry.subjectType,
        subjectRef: entry.subjectId ?? sourceUrlOrRef,
        attributeKey: entry.attributeKey.trim(),
        value: parseRawEntryValue(entry),
        confidence: 0.9,
        provenance: {
          sourceKind: input.sourceKind,
          sourceUrl: sourceUrlOrRef,
          rowOrRegion: `entry:${idx + 1}`,
        },
      }))

      // B1 会丢弃不合格行。按筛选前的候选编号保留原主体，不能把仅供解析的文件名当成主体编号。
      const subjectIds = new Map(candidatesForValidation.map(({ id }, i) => [id, input.rawEntries[i]?.subjectId ?? null]))

      // 经 B1 候选事实强出处校验管线过滤，缺失出处或合法结构的值绝不入账
      const { accepted } = deps.parser.filterValidCandidateFacts(candidatesForValidation)
      if (input.sourceKind !== 'UPLOADED_FILE') {
        const synthesizedLines = input.rawEntries.map((entry) => `${entry.attributeKey}: ${entry.rawValue}`).join('\n')
        deps.parser.importExternalSource({
          tenantId: ctx.tenantId,
          sourceKind: input.sourceKind,
          sourceUrlOrName: sourceUrlOrRef,
          rawHtmlOrText: synthesizedLines,
        })
      }

      const sourceKindForLedger = input.sourceKind === 'LEGACY_WEBSITE' ? 'LEGACY_SITE_IMPORTED' : 'FILE_EXTRACTED'
      let importedCandidateCount = 0

      for (const validated of accepted) {
        const subjectId = subjectIds.get(validated.id)
        if (subjectId === undefined) throw new AppError('internal', '导入候选缺少对应的原始行')

        // 严守原则一：外部导入只创建 DRAFT 候选事实，绝不自动确认；保留过滤前原始条目位置供冲突与确认追溯
        await deps.catalogFacts.createCandidateFact({
          tenantId: ctx.tenantId,
          actor: { type: 'AI', id: 'intake.import' },
          subjectType: validated.subjectType,
          subjectId,
          attributeKey: validated.attributeKey,
          value: validated.value,
          sourceKind: sourceKindForLedger,
          sourceFileId: sourceUrlOrRef,
          sourceRowOrRegion: validated.provenance.rowOrRegion ?? null,
        })
        importedCandidateCount += 1
      }

      return { importedCandidateCount }
    },

    async checkMinimumReadiness(tenantId: string): Promise<ReadinessCheckResult> {
      const tid = requireNonEmptyText(tenantId, 'tenantId')
      const today = deps.now().toISOString().slice(0, 10)
      const confirmedCompanyFacts = await deps.catalogFacts.readerForTenant(tid).confirmedFor('COMPANY', null)

      let confirmedCompanyName: string | null = null
      let hasConfirmedContact = false

      for (const fact of confirmedCompanyFacts) {
        if (!isFactUsable({ status: fact.status, valid_until: fact.validUntil }, today)) {
          continue
        }
        const keyLower = fact.attributeKey.trim().toLowerCase()
        if (COMPANY_NAME_KEYS.has(keyLower) && fact.value.t === 'text' && fact.value.text.trim().length > 0) {
          confirmedCompanyName = fact.value.text.trim()
        }
        if (CONTACT_ATTRIBUTE_KEYS.has(keyLower) && fact.value.t === 'text' && fact.value.text.trim().length > 0) {
          hasConfirmedContact = true
        }
      }

      const products = deps.trackers.productsByTenant.get(tid)
      const assets = deps.trackers.assetsByTenant.get(tid)
      let qualifiedProductCount = 0

      if (products && assets) {
        for (const product of products.values()) {
          if (!product.primaryAssetId) continue
          const asset = assets.get(product.primaryAssetId)
          if (asset && asset.origin === 'MERCHANT' && !asset.hasThirdPartyWatermark && asset.publishable) {
            qualifiedProductCount += 1
          }
        }
      }

      const missingItems: MissingReadinessItem[] = []
      if (!confirmedCompanyName) {
        missingItems.push('COMPANY_NAME')
      }
      if (qualifiedProductCount < 3) {
        missingItems.push('AT_LEAST_3_PRODUCTS_WITH_REAL_PHOTO')
      }
      if (!hasConfirmedContact) {
        missingItems.push('CONTACT_INFO')
      }

      return {
        ready: missingItems.length === 0,
        missingItems,
        confirmedCompanyName,
        qualifiedProductCount,
        hasConfirmedContact,
      }
    },

    previewFreeLayoutWithoutModel(tenantId: string) {
      requireNonEmptyText(tenantId, 'tenantId')
      // 免费静态版面结构预览与费用预估：绝对不调用模型网关、绝对不触发钱包初始化或扣费
      return {
        invokedPaidModel: false as const,
        sections: [...DEFAULT_FREE_LAYOUT_SECTIONS],
        estimatedFirstGenRangeUsdMicros: {
          min: ESTIMATED_FIRST_GEN_MIN_USD_MICROS,
          max: ESTIMATED_FIRST_GEN_MAX_USD_MICROS,
        },
      }
    },

    enableSampleWatermarkPreview(ctx: TenantContext): OnboardingSessionState {
      deps.tenancy.assertAccess(ctx, 'page.edit', 'write')
      const session = getOrCreateSession(ctx.tenantId)
      session.containsSampleData = true
      session.watermarkRequired = true
      session.lastActiveAtIso = deps.now().toISOString()
      return cloneSession(session)
    },

    clearSampleDataForRealPublish(ctx: TenantContext): OnboardingSessionState {
      deps.tenancy.assertAccess(ctx, 'page.edit', 'write')
      const session = getOrCreateSession(ctx.tenantId)
      session.containsSampleData = false
      session.watermarkRequired = false
      session.lastActiveAtIso = deps.now().toISOString()
      return cloneSession(session)
    },

    assertPublishAllowedFromWizard(tenantId: string): void {
      const tid = requireNonEmptyText(tenantId, 'tenantId')
      const session = sessions.get(tid)
      if (session && (session.containsSampleData || session.watermarkRequired)) {
        throw new AppError('precondition_failed', '示例水印预览数据尚未清理，禁止正式发布站点')
      }
    },

    evaluateOnboardingChurnReminders(tenantId: string, hoursSinceLastActive: number) {
      const tid = requireNonEmptyText(tenantId, 'tenantId')
      if (!Number.isFinite(hoursSinceLastActive) || hoursSinceLastActive < 0) {
        throw new AppError('invalid_input', 'hoursSinceLastActive 必须为非负有限数字')
      }

      const session = sessions.get(tid)
      if (!session) {
        return { shouldSendReminder: false, totalRemindersSent: 0 }
      }

      const publishedId = deps.trackers.publishedReleaseByTenant.get(tid) ?? null
      session.publishedReleaseId = publishedId
      if (session.optedOutReminders || optedOutTenants.has(tid) || publishedId !== null || session.completedSteps.includes('PUBLISH_FIRST_SITE')) {
        return { shouldSendReminder: false, totalRemindersSent: session.reminderCountSent }
      }

      // A3-12：首次检查可能已到 72 小时。只计当前阶段一次，不能用累计次数推断阶段。
      const dueWindow = CHURN_REMINDER_HOURS.findLast((hours) => hoursSinceLastActive >= hours)
      if (dueWindow === undefined || dueWindow <= session.lastReminderWindowHours) {
        return { shouldSendReminder: false, totalRemindersSent: session.reminderCountSent }
      }

      session.lastReminderWindowHours = dueWindow
      session.reminderCountSent += 1
      return { shouldSendReminder: true, totalRemindersSent: session.reminderCountSent }
    },

    optOutOnboardingReminders(tenantId: string): void {
      const tid = requireNonEmptyText(tenantId, 'tenantId')
      optedOutTenants.add(tid)
      const session = sessions.get(tid)
      if (session) {
        session.optedOutReminders = true
      }
    },
  }
}
