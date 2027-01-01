// 预置商户后台过程与平台运营台过程注册表（严格显式权限声明 + 零裸接口守卫 + 跨租户工单审计）。

import type { FactEvidenceBinding } from '@platform/catalog-facts'
import { AppError } from '@platform/core'
import type { OnboardingStepCode, PlatformBackendRuntime } from '@platform/orchestration'
import type { IncotermCode, LockedPayoutAccount, QuoteLineItem } from '@platform/trade-payments'
import type { AdminProcedureSpec, OpsProcedureSpec } from './types.ts'

function readOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function readRequiredString(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError('invalid_input', `${fieldName} must be a non-empty string`)
  }
  return value.trim()
}

function readOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function readOptionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function registerBuiltinProcedures(
  runtime: PlatformBackendRuntime,
  registerAdmin: <TInput extends Record<string, unknown>, TOutput>(spec: AdminProcedureSpec<TInput, TOutput>) => void,
  registerOps: <TInput extends Record<string, unknown>, TOutput>(spec: OpsProcedureSpec<TInput, TOutput>) => void,
): void {
  // 1. A3 自助开通向导
  registerAdmin({
    name: 'onboarding.startOrResume',
    permission: 'fact.manage',
    mode: 'write',
    handler: (ctx, input) => runtime.orchestration.startOrResumeOnboarding(ctx, readOptionalString(input.industryCode)),
  })

  registerAdmin({
    name: 'onboarding.advanceStep',
    permission: 'fact.manage',
    mode: 'write',
    handler: (ctx, input) =>
      runtime.orchestration.advanceOnboardingStep(
        ctx,
        readRequiredString(input.completedStep, 'completedStep') as OnboardingStepCode,
        readOptionalNumber(input.elapsedMs),
      ),
  })

  registerAdmin({
    name: 'onboarding.rollbackStep',
    permission: 'fact.manage',
    mode: 'write',
    handler: (ctx, input) => runtime.orchestration.rollbackOnboardingStep(ctx, readRequiredString(input.targetStep, 'targetStep') as OnboardingStepCode),
  })

  // 2. B2 事实确认（严格人类主体确认 + 租户上下文绑定）
  registerAdmin({
    name: 'facts.confirm',
    permission: 'fact.manage',
    mode: 'write',
    handler: (ctx, input) =>
      runtime.catalogFacts.confirmFact({
        tenantId: ctx.tenantId,
        actor: { type: 'USER', id: ctx.userId },
        factId: readRequiredString(input.factId, 'factId'),
        confirmedAtIso: Object.hasOwn(input, 'confirmedAtIso') ? readRequiredString(input.confirmedAtIso, 'confirmedAtIso') : new Date().toISOString(),
        evidence: (input.evidence as FactEvidenceBinding | null | undefined) ?? undefined,
      }),
  })

  // 3. D2 / D3 询盘查询、事实绑定草拟与步进验证 CSV 导出
  registerAdmin({
    name: 'inquiries.list',
    permission: 'inquiry.view',
    mode: 'read',
    handler: (ctx, input) =>
      runtime.crmInquiries.listMerchantInquiries(ctx, {
        includeSpam: readOptionalBoolean(input.includeSpam),
        salesOwnOnly: readOptionalBoolean(input.salesOwnOnly),
      }),
  })

  registerAdmin({
    name: 'inquiries.draftReply',
    permission: 'inquiry.reply',
    mode: 'write',
    handler: (ctx, input) =>
      runtime.crmInquiries.draftFactBoundReply(ctx, {
        inquiryId: readRequiredString(input.inquiryId, 'inquiryId'),
        referencedFactIds: Array.isArray(input.referencedFactIds) ? input.referencedFactIds.map(String) : [],
        templateBody: typeof input.templateBody === 'string' ? input.templateBody : '',
      }),
  })

  registerAdmin({
    name: 'inquiries.exportCsv',
    permission: 'inquiry.export',
    mode: 'write',
    requiresStepUp: true,
    handler: (ctx) => runtime.crmInquiries.exportInquiriesCsv(ctx, { stepUpVerified: true }),
  })

  // 4. E1 / E2 报价草稿、人工批准发送与收款账户绑定
  registerAdmin({
    name: 'quotes.createDraft',
    permission: 'quote.create',
    mode: 'write',
    idempotentWrite: true,
    handler: (ctx, input) =>
      runtime.tradePayments.createQuoteDraft(ctx, {
        inquiryId: readRequiredString(input.inquiryId, 'inquiryId'),
        currency: readOptionalString(input.currency) ?? 'USD',
        incoterm: readRequiredString(input.incoterm, 'incoterm') as IncotermCode,
        ...(input.incotermPlace !== undefined ? { incotermPlace: input.incotermPlace as string } : {}),
        lines: Array.isArray(input.lines) ? (input.lines as readonly QuoteLineItem[]) : [],
        payoutAccountId: readRequiredString(input.payoutAccountId, 'payoutAccountId'),
        validUntilIso: readRequiredString(input.validUntilIso, 'validUntilIso'),
      }),
  })

  registerAdmin({
    name: 'quotes.approveAndSend',
    permission: 'quote.send',
    mode: 'write',
    handler: (ctx, input) => runtime.tradePayments.approveAndSendQuote(ctx, readRequiredString(input.quoteId, 'quoteId')),
  })

  registerAdmin({
    name: 'payoutAccounts.propose',
    permission: 'psp.manage',
    mode: 'write',
    requiresStepUp: true,
    handler: (ctx, input) =>
      runtime.tradePayments.proposePayoutAccount(ctx, {
        channel: readRequiredString(input.channel, 'channel') as LockedPayoutAccount['channel'],
        beneficiaryName: readRequiredString(input.beneficiaryName, 'beneficiaryName'),
        maskedAccountDisplay: readRequiredString(input.maskedAccountDisplay, 'maskedAccountDisplay'),
        stepUpVerified: true,
        ownerConsented: input.ownerConsented === true,
      }),
  })

  // 5. A5 钱包快照与 G4 周报
  registerAdmin({
    name: 'wallet.getSnapshot',
    permission: 'wallet.manage',
    mode: 'read',
    handler: (ctx) => runtime.wallet.getWalletSnapshot(ctx.tenantId),
  })

  registerAdmin({
    name: 'analytics.weeklyDigest',
    permission: 'inquiry.view',
    mode: 'read',
    handler: (ctx) => runtime.growthOps.buildWeeklyDigest(ctx.tenantId),
  })

  // 6. H7 经营助手、A7 一键自助诊断与 CH-5 租户停用清除
  registerAdmin({
    name: 'assistant.chatTurn',
    permission: 'inquiry.view',
    mode: 'read',
    handler: (ctx, input) =>
      runtime.orchestration.handleMerchantAssistantTurn(ctx, {
        utterance: readRequiredString(input.utterance, 'utterance'),
        targetId: readOptionalString(input.targetId),
        interceptionReasons: Array.isArray(input.interceptionReasons) ? input.interceptionReasons.map(String) : undefined,
        patchPayload:
          input.patchPayload && typeof input.patchPayload === 'object' && !Array.isArray(input.patchPayload)
            ? (input.patchPayload as Readonly<Record<string, unknown>>)
            : undefined,
      }),
  })

  registerAdmin({
    name: 'diagnostics.run',
    permission: 'audit.view',
    mode: 'read',
    handler: (ctx, input) =>
      runtime.orchestration.runSelfServiceDiagnostics(ctx, {
        domainHostname: readOptionalString(input.domainHostname),
      }),
  })

  registerAdmin({
    name: 'tenant.deactivateAndPurge',
    permission: 'tenant.delete_export',
    mode: 'write',
    requiresStepUp: true,
    handler: (ctx) => runtime.tenancy.deactivateAndPurgeTenant(ctx),
  })

  // ---------------------------------------------------------------- 平台运营台过程 (I1/I2 + R-046)
  registerOps({
    name: 'ops.emergencyFreezeTenant',
    allowedStaffRoles: ['PLATFORM_ADMIN', 'OPERATIONS', 'REVIEWER'],
    requiresCrossTenantTicket: true,
    handler: async (staff, input) => {
      const tenantId = readRequiredString(input.tenantId, 'tenantId')
      return runtime.growthOps.emergencyFreezeTenant({
        staffId: staff.staffId,
        staffRole: staff.staffRole,
        tenantId,
        reason: staff.reason,
      })
    },
  })

  registerOps({
    name: 'ops.postDisputeAdjustment',
    allowedStaffRoles: ['PLATFORM_ADMIN', 'FINANCE_OPS'],
    requiresCrossTenantTicket: true,
    handler: async (staff, input) => {
      const tenantId = readRequiredString(input.tenantId, 'tenantId')
      const creditMicros = readOptionalNumber(input.creditMicros)
      if (creditMicros === undefined) {
        throw new AppError('invalid_input', 'creditMicros must be a valid integer')
      }
      const idempotencyKey = readRequiredString(input.idempotencyKey, 'idempotencyKey')
      return runtime.wallet.postDisputeAdjustment({
        tenantId,
        creditMicros,
        ticketId: staff.ticketId,
        reason: staff.reason,
        idempotencyKey,
      })
    },
  })
}
