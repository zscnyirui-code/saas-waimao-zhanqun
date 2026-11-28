// PKG-33（H2-01/02 + H6-04/05）：全部 15 条标准业务工作流（W1..W15）具体多步骤注册器 + 细粒度按功能/按行业平台暂停开关与零差错晋升 L2 自主度守卫。

import { ACTION_AUTONOMY, AppError, type AuditSink, type AutonomousAction, type AutonomyLevel, autonomyAllowed, SYSTEM_ACTOR } from '@platform/core'
import type { StepExecutionContext, WorkflowDefinition, WorkflowEngine, WorkflowKey, WorkflowPriority, WorkflowStepDef } from './types.ts'

export interface StandardWorkflowHooks {
  readonly onStepExecuted?: (ctx: StepExecutionContext) => void | Promise<void>
  readonly onStepCompensated?: (ctx: StepExecutionContext) => void | Promise<void>
}

interface StandardBlueprint {
  readonly key: WorkflowKey
  readonly priority: WorkflowPriority
  readonly steps: readonly {
    readonly key: string
    readonly approvalReason?: string
    readonly timeoutSec?: number
    readonly onTimeout?: 'REJECT' | 'AUTO_CONTINUE'
  }[]
}

const STANDARD_WORKFLOW_BLUEPRINTS: readonly StandardBlueprint[] = [
  {
    key: 'W1_INTAKE_EXTRACT',
    priority: 'INTERACTIVE',
    steps: [{ key: 'validate_intake_document' }, { key: 'extract_candidate_facts' }, { key: 'stage_fact_confirmation_queue' }],
  },
  {
    key: 'W2_SITE_GENERATE',
    priority: 'INTERACTIVE',
    steps: [{ key: 'resolve_industry_pack_and_facts' }, { key: 'generate_initial_sitespec' }, { key: 'compile_preview_bundle' }],
  },
  {
    key: 'W3_SITE_AI_EDIT',
    priority: 'INTERACTIVE',
    steps: [{ key: 'parse_merchant_edit_intent' }, { key: 'apply_sitespec_delta_patch' }, { key: 'verify_patch_guardrails' }],
  },
  {
    key: 'W4_SITE_PUBLISH',
    priority: 'INTERACTIVE',
    steps: [
      { key: 'stage_release_candidate_bundle' },
      {
        key: 'await_site_publish_approval',
        approvalReason: 'Manual review required before publishing storefront release to live edge',
        timeoutSec: 86_400,
        onTimeout: 'REJECT',
      },
      { key: 'promote_release_to_cdn_edge' },
    ],
  },
  {
    key: 'W5_INQUIRY_PROCESS',
    priority: 'INTERACTIVE',
    steps: [{ key: 'screen_spam_and_deduplicate' }, { key: 'classify_buyer_intent_and_route' }, { key: 'prepare_ai_reply_draft' }],
  },
  {
    key: 'W6_DOMAIN_BIND',
    priority: 'INTERACTIVE',
    steps: [{ key: 'verify_domain_txt_ownership' }, { key: 'issue_tls_certificate' }, { key: 'activate_custom_domain_route' }],
  },
  {
    key: 'W7_KYB_VERIFY',
    priority: 'BATCH',
    steps: [{ key: 'validate_kyb_dossier_files' }, { key: 'cross_check_registry_identifiers' }, { key: 'record_kyb_review_packet' }],
  },
  {
    key: 'W8_WALLET_BUDGET',
    priority: 'INTERACTIVE',
    steps: [{ key: 'snapshot_wallet_ledger_usage' }, { key: 'evaluate_budget_thresholds' }, { key: 'dispatch_budget_threshold_notice' }],
  },
  {
    key: 'W9_CERT_EXPIRY',
    priority: 'BATCH',
    steps: [{ key: 'scan_expiring_certificate_facts' }, { key: 'unpublish_expired_badge_usages' }, { key: 'notify_merchant_renewal_action' }],
  },
  {
    key: 'W10_DATA_EXPORT_PURGE',
    priority: 'BATCH',
    steps: [{ key: 'collect_tenant_scoped_records' }, { key: 'package_archive_manifest' }, { key: 'finalize_compliance_dsr_ledger' }],
  },
  {
    key: 'W11_SOCIAL_PLAN',
    priority: 'BATCH',
    steps: [{ key: 'load_confirmed_catalog_facts' }, { key: 'schedule_four_week_rolling_slots' }, { key: 'emit_monday_preview_digest' }],
  },
  {
    key: 'W12_SOCIAL_PUBLISH',
    priority: 'BATCH',
    steps: [{ key: 'verify_standing_grant_and_gates' }, { key: 'dispatch_social_channel_post' }, { key: 'record_publish_provenance' }],
  },
  {
    key: 'W13_QUOTE_PAYMENT',
    priority: 'INTERACTIVE',
    steps: [
      { key: 'lock_quote_pricing_and_terms' },
      {
        key: 'await_quote_send_approval',
        approvalReason: 'Human approval required before sending binding commercial quote and payment link',
        timeoutSec: 86_400,
        onTimeout: 'REJECT',
      },
      { key: 'dispatch_quote_and_payment_request' },
    ],
  },
  {
    key: 'W14_TRANSLATION_SYNC',
    priority: 'BATCH',
    steps: [{ key: 'detect_changed_source_blocks' }, { key: 'translate_locale_variants' }, { key: 'verify_terminology_and_hreflang' }],
  },
  {
    key: 'W15_WEEKLY_REPORT',
    priority: 'BATCH',
    steps: [{ key: 'aggregate_privacy_funnel_metrics' }, { key: 'synthesize_three_actionable_insights' }, { key: 'deliver_weekly_digest_notification' }],
  },
]

function buildStepDef(spec: StandardBlueprint['steps'][number], hooks?: StandardWorkflowHooks): WorkflowStepDef {
  return {
    key: spec.key,
    async execute(ctx) {
      await hooks?.onStepExecuted?.(ctx)
      if (spec.approvalReason) {
        return {
          kind: 'wait_approval',
          reason: spec.approvalReason,
          timeoutSec: spec.timeoutSec ?? 86_400,
          onTimeout: spec.onTimeout ?? 'REJECT',
        }
      }
      return {
        kind: 'completed',
        output: {
          stepKey: spec.key,
          idempotencyKey: ctx.stepIdempotencyKey,
          status: 'ok',
        },
      }
    },
    async compensate(ctx) {
      await hooks?.onStepCompensated?.(ctx)
    },
  }
}

export function registerAllStandardWorkflows(engine: WorkflowEngine, hooks?: StandardWorkflowHooks): { readonly registeredKeys: readonly WorkflowKey[] } {
  const registeredKeys: WorkflowKey[] = []

  for (const blueprint of STANDARD_WORKFLOW_BLUEPRINTS) {
    const definition: WorkflowDefinition = {
      key: blueprint.key,
      defaultPriority: blueprint.priority,
      steps: blueprint.steps.map((stepSpec) => buildStepDef(stepSpec, hooks)),
    }
    engine.register(definition)
    registeredKeys.push(blueprint.key)
  }

  return Object.freeze({
    registeredKeys: Object.freeze(registeredKeys),
  })
}

export interface AutonomyPromotionController {
  recordActionExecutionOutcome(input: { readonly tenantId: string; readonly action: AutonomousAction; readonly succeededWithoutError: boolean }): {
    readonly consecutiveCleanRuns: number
  }
  requestUpgradeToL2(input: { readonly tenantId: string; readonly action: AutonomousAction }): {
    readonly promoted: boolean
    readonly currentLevel: AutonomyLevel
    readonly requiredCleanRuns: number
    readonly observedCleanRuns: number
  }
  setPlatformFeatureOrIndustryPause(input: { readonly featureAction?: AutonomousAction; readonly industryCode?: string; readonly paused: boolean }): void
  isExecutionPausedAtPlatformGranularity(input: { readonly action: AutonomousAction; readonly industryCode?: string }): {
    readonly paused: boolean
    readonly reason?: 'paused_by_platform_feature' | 'paused_by_platform_industry'
  }
}

export function createAutonomyPromotionController(opts?: {
  readonly requiredCleanRunsForL2?: number
  readonly audit?: AuditSink
}): AutonomyPromotionController {
  const requiredCleanRuns = opts?.requiredCleanRunsForL2 ?? 10
  if (!Number.isInteger(requiredCleanRuns) || requiredCleanRuns < 1) {
    throw new AppError('invalid_input', 'requiredCleanRunsForL2 must be a positive integer')
  }

  const cleanRunsByTenantAction = new Map<string, number>()
  const promotedTenantActions = new Set<string>()
  const pausedFeatureActions = new Set<AutonomousAction>()
  const pausedIndustries = new Set<string>()

  const makeTenantActionKey = (tenantId: string, action: AutonomousAction): string => {
    const cleanTenant = tenantId.trim()
    if (cleanTenant.length === 0) {
      throw new AppError('invalid_input', 'tenantId must not be empty')
    }
    if (!Object.hasOwn(ACTION_AUTONOMY, action)) {
      throw new AppError('invalid_input', `unknown autonomous action: ${action}`)
    }
    return `${cleanTenant}::${action}`
  }

  return {
    recordActionExecutionOutcome(input) {
      const key = makeTenantActionKey(input.tenantId, input.action)
      if (!input.succeededWithoutError) {
        cleanRunsByTenantAction.set(key, 0)
        promotedTenantActions.delete(key)
        return { consecutiveCleanRuns: 0 }
      }

      const nextCount = (cleanRunsByTenantAction.get(key) ?? 0) + 1
      cleanRunsByTenantAction.set(key, nextCount)
      return { consecutiveCleanRuns: nextCount }
    },

    requestUpgradeToL2(input) {
      const key = makeTenantActionKey(input.tenantId, input.action)
      const observedCleanRuns = cleanRunsByTenantAction.get(key) ?? 0
      const meta = ACTION_AUTONOMY[input.action]

      if (!autonomyAllowed(input.action, 'L2')) {
        return {
          promoted: false,
          currentLevel: meta.default,
          requiredCleanRuns,
          observedCleanRuns,
        }
      }

      if (observedCleanRuns < requiredCleanRuns) {
        const currentLevel: AutonomyLevel = promotedTenantActions.has(key) ? 'L2' : meta.default
        return {
          promoted: false,
          currentLevel,
          requiredCleanRuns,
          observedCleanRuns,
        }
      }

      promotedTenantActions.add(key)
      if (opts?.audit) {
        void opts.audit.record({
          tenantId: input.tenantId,
          actor: SYSTEM_ACTOR,
          action: 'autonomy.promoted_to_l2',
          targetType: 'autonomous_action',
          targetId: input.action,
          metadata: {
            requiredCleanRuns,
            observedCleanRuns,
          },
        })
      }

      return {
        promoted: true,
        currentLevel: 'L2',
        requiredCleanRuns,
        observedCleanRuns,
      }
    },

    setPlatformFeatureOrIndustryPause(input) {
      if (input.featureAction !== undefined) {
        if (!Object.hasOwn(ACTION_AUTONOMY, input.featureAction)) {
          throw new AppError('invalid_input', `unknown autonomous action: ${input.featureAction}`)
        }
        if (input.paused) {
          pausedFeatureActions.add(input.featureAction)
        } else {
          pausedFeatureActions.delete(input.featureAction)
        }
      }

      if (input.industryCode !== undefined) {
        const cleanIndustry = input.industryCode.trim()
        if (cleanIndustry.length > 0) {
          if (input.paused) {
            pausedIndustries.add(cleanIndustry)
          } else {
            pausedIndustries.delete(cleanIndustry)
          }
        }
      }
    },

    isExecutionPausedAtPlatformGranularity(input) {
      if (pausedFeatureActions.has(input.action)) {
        return {
          paused: true,
          reason: 'paused_by_platform_feature',
        }
      }

      if (input.industryCode !== undefined) {
        const cleanIndustry = input.industryCode.trim()
        if (cleanIndustry.length > 0 && pausedIndustries.has(cleanIndustry)) {
          return {
            paused: true,
            reason: 'paused_by_platform_industry',
          }
        }
      }

      return { paused: false }
    },
  }
}
