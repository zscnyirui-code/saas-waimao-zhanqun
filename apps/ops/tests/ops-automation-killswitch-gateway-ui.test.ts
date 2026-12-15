// @vitest-environment happy-dom
// OPS-AUTOMATION-KILLSWITCH-GATEWAY-UI 独立验收测试（J2-03 测试先行）：
// 1. UI-OP-09 平台自动化紧急总开关：覆盖社媒自动发帖 / 外发邮件序列 / AI 自动回复 / Webhook 派发四通道及全平台 / 行业 / 单租户三类范围；
//    强制事故原因去首尾空白 >= 10 字符；全平台暂停与恢复强制接入 <ReviewGate> 双人 TOTP 复核或延时复核闸门（严禁直通与自审）；
//    恢复时校验租户恢复资格并保持已取消排期不自动复活，产出吉隆坡 UTC+8 结构化审计回执；
// 2. UI-OP-14 功能开关渐进灰度控制器：支持 0% -> 5% Canary -> 25% -> 100% GA 顺序晋级与一键回退 0%，内置错误预算守卫（超阈值或遥测缺失阻断晋级）；
// 3. UI-OP-15 模型网关端点准入与提示词攻击评测门禁：覆盖数据驻留分级 L1-L3、零数据留存 DPA 核验、降级备选路由绑定、单日成本上限及 >= 98% 攻击回归通过率门禁，
//    遥测未接入时诚实展示待接入降级徽标且阻断主路由激活；
// 4. platform-ops.tsx 无损挂载、RSC 纯模型边界、中英双语键集 100% 对称零中文残留、Tokens v2 零硬编码色值、全交互控件 min-h-11（>=44px）。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import enOpsMessages from '@/components/messages/en.json'
import zhOpsMessages from '@/components/messages/zh-CN.json'
import { OpsConsoleWorkbench } from '@/components/ops-workbench'
import { AutomationKillSwitchRolloutPanel } from '@/components/platform-governance/automation-killswitch-rollout-panel'
import { ModelGatewayAdmissionPanel } from '@/components/platform-governance/model-gateway-admission-panel'
import {
  AUTOMATION_CHANNELS,
  AUTOMATION_OPERATIONS,
  AUTOMATION_SCOPES,
  type AutomationTenantResumeCandidate,
  activatePrimaryModelRoute,
  containsRawInternalIdentifier,
  createInitialRolloutState,
  DATA_RESIDENCY_TIERS,
  evaluateAutomationResumeEligibility,
  evaluateErrorBudgetGuard,
  evaluateModelEndpointAdmission,
  type FeatureFlagRolloutState,
  finalizeAutomationSwitchViaReviewGate,
  isValidAutomationReason,
  MIN_AUTOMATION_REASON_LENGTH,
  type ModelEndpointAdmissionDraft,
  PROMPT_ATTACK_PASS_RATE_THRESHOLD,
  promoteRolloutStage,
  ROLLOUT_STAGE_PERCENTAGES,
  ROLLOUT_STAGES,
  revokeAutomationSwitchViaReviewGate,
  rollbackRolloutToZero,
  sanitizeGovernanceText,
  submitAutomationSwitchAction,
} from '@/components/platform-governance/platform-governance-model'
import { approveReviewGateAction, matureDelayedReviewGateAction, revokeReviewGateAction } from '@/components/review-gate/review-gate-model'
import { FeatureFlagsWorkbench, ModelGatewayWorkbench } from '@/components/workbench/platform-ops'

const here = dirname(fileURLToPath(import.meta.url))
const GOVERNANCE_DIR = join(here, '../src/components/platform-governance')
const PLATFORM_OPS_FILE = join(here, '../src/components/workbench/platform-ops.tsx')

const STAFF_INITIATOR = 'e2000000-0000-4000-8000-000000000031'
const STAFF_REVIEWER = 'e2000000-0000-4000-8000-000000000042'
const SAMPLE_RAW_UUID = 'c3000000-0000-4000-8000-000000000077'
const FIXED_NOW_MS = Date.parse('2026-12-15T06:30:00.000Z') // 2026-12-15 14:30:00 UTC+8

function setControlValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function submitForm(form: HTMLFormElement): void {
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
}

function buildSampleResumeCandidates(): AutomationTenantResumeCandidate[] {
  return [
    {
      tenantCode: 'selangor-industrial-machinery',
      tenantDisplayName: 'Selangor Industrial Machinery',
      eligibleForResume: true,
      activeScheduleCount: 6,
      canceledScheduleCount: 2,
    },
    {
      tenantCode: 'penang-optics-export',
      tenantDisplayName: 'Penang Optics Export',
      eligibleForResume: false,
      ineligibleReason: 'OAuth token revoked by upstream social platform',
      activeScheduleCount: 4,
      canceledScheduleCount: 3,
    },
  ]
}

function buildSampleRolloutState(overrides: Partial<FeatureFlagRolloutState> = {}): FeatureFlagRolloutState {
  return {
    ...createInitialRolloutState({
      flagKey: 'ai-multilingual-quote-copilot',
      displayName: 'Multilingual Quote Copilot',
      observedErrorRatePct: 0.35,
      errorBudgetThresholdPct: 1.0,
      nowMs: FIXED_NOW_MS,
    }),
    ...overrides,
  }
}

function buildValidGatewayDraft(overrides: Partial<ModelEndpointAdmissionDraft> = {}): ModelEndpointAdmissionDraft {
  return {
    endpointAlias: 'apac-sg-claude-sonnet-primary',
    providerRegion: 'ap-southeast-1',
    residencyTier: 'L2_BUSINESS',
    zeroDataRetentionDpaVerified: true,
    fallbackRouteAlias: 'apac-sg-gemini-flash-fallback',
    dailyCostCapUsd: 1200,
    telemetryConnected: true,
    attackRegressionPassRatePct: 98.8,
    operatorNote: 'Zero-data-retention addendum verified and ap-southeast-1 fallback route bound.',
    ...overrides,
  }
}

describe('OPS-AUTOMATION-KILLSWITCH-GATEWAY-UI · 平台自动化紧急总开关纯状态机、ReviewGate 与恢复资格守卫', () => {
  it('覆盖四类自动化通道与三类范围校验、>=10 字事故原因门槛及单租户/行业范围即时 UTC+8 脱敏回执', () => {
    expect(AUTOMATION_CHANNELS).toEqual(['SOCIAL_AUTO_PUBLISH', 'OUTBOUND_EMAIL_SEQUENCE', 'AI_AUTO_REPLY', 'WEBHOOK_DISPATCH'])
    expect(AUTOMATION_SCOPES).toEqual(['PLATFORM_ALL', 'INDUSTRY', 'TENANT'])
    expect(AUTOMATION_OPERATIONS).toEqual(['PAUSE', 'RESUME'])
    expect(MIN_AUTOMATION_REASON_LENGTH).toBe(10)

    // 1. 空通道列表被拒
    expect(
      submitAutomationSwitchAction({
        operation: 'PAUSE',
        scope: 'TENANT',
        scopeTarget: 'selangor-industrial-machinery',
        channels: [],
        reason: '上游邮件退信率突增触发单租户自动化外发紧急止血。',
        initiatorStaffId: STAFF_INITIATOR,
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ ok: false, errorCode: 'channels_required' })

    // 2. 行业或单租户范围缺少目标标识被拒
    expect(
      submitAutomationSwitchAction({
        operation: 'PAUSE',
        scope: 'INDUSTRY',
        scopeTarget: '   ',
        channels: ['SOCIAL_AUTO_PUBLISH'],
        reason: '医疗器械行业包合规词库热更新期间暂停社媒自动发布。',
        initiatorStaffId: STAFF_INITIATOR,
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ ok: false, errorCode: 'scope_target_required' })

    // 3. 事故原因去首尾空白不足 10 字符严格拒绝
    for (const shortReason of ['', '   ', '紧急暂停发帖', '   123456789   ']) {
      expect(isValidAutomationReason(shortReason)).toBe(false)
      expect(
        submitAutomationSwitchAction({
          operation: 'PAUSE',
          scope: 'TENANT',
          scopeTarget: 'selangor-industrial-machinery',
          channels: ['OUTBOUND_EMAIL_SEQUENCE'],
          reason: shortReason,
          initiatorStaffId: STAFF_INITIATOR,
          nowMs: FIXED_NOW_MS,
        }),
      ).toEqual({ ok: false, errorCode: 'reason_too_short' })
    }

    // 4. 单租户紧急暂停即时生效，产出吉隆坡 UTC+8 审计回执且自动脱敏原始 UUID
    const tenantPause = submitAutomationSwitchAction({
      operation: 'PAUSE',
      scope: 'TENANT',
      scopeTarget: 'selangor-industrial-machinery',
      channels: ['OUTBOUND_EMAIL_SEQUENCE', 'WEBHOOK_DISPATCH'],
      reason: `租户 Webhook 回调死循环告警（关联会话 ${SAMPLE_RAW_UUID}），立即暂停外发序列与回调。`,
      initiatorStaffId: STAFF_INITIATOR,
      initiatorDisplay: 'Chen Duty',
      nowMs: FIXED_NOW_MS,
    })
    expect(tenantPause.ok).toBe(true)
    if (!tenantPause.ok) return

    expect(tenantPause.record.requiresReviewGate).toBe(false)
    expect(tenantPause.record.status).toBe('ACTIVE')
    expect(tenantPause.record.receipt).toBeDefined()
    expect(tenantPause.record.receipt?.effectiveAtUtc8).toBe('2026-12-15 14:30:00 UTC+8')
    expect(tenantPause.record.receipt?.canceledSchedulesStayCanceled).toBe(true)
    expect(tenantPause.record.receipt?.reason).not.toContain(SAMPLE_RAW_UUID)
    expect(containsRawInternalIdentifier(sanitizeGovernanceText(`trace ${SAMPLE_RAW_UUID}`))).toBe(false)
  })

  it('全平台自动化暂停与恢复强制走 <ReviewGate>（禁止 NONE 绕过与自审），恢复时过滤失格租户且绝不复活已取消排期', () => {
    // 1. 全平台暂停严禁 reviewMode=NONE 绕过
    expect(
      submitAutomationSwitchAction({
        operation: 'PAUSE',
        scope: 'PLATFORM_ALL',
        channels: ['SOCIAL_AUTO_PUBLISH', 'AI_AUTO_REPLY'],
        reason: '上游社媒平台接口全局鉴权异常，申请全平台暂停社媒发帖与自动回复。',
        initiatorStaffId: STAFF_INITIATOR,
        reviewMode: 'NONE',
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ ok: false, errorCode: 'review_bypass_forbidden' })

    // 2. 全平台暂停进入 AWAITING_REVIEW_GATE，阻断发起人自审，第二位复核人 TOTP 通过后产出 UTC+8 回执
    const stagedPause = submitAutomationSwitchAction({
      operation: 'PAUSE',
      scope: 'PLATFORM_ALL',
      channels: ['SOCIAL_AUTO_PUBLISH', 'OUTBOUND_EMAIL_SEQUENCE', 'AI_AUTO_REPLY', 'WEBHOOK_DISPATCH'],
      reason: '跨境消息网关限流风暴演练止血，全平台四通道进入只读保护模式。',
      initiatorStaffId: STAFF_INITIATOR,
      initiatorDisplay: 'Lin OnCall',
      reviewMode: 'SECOND_PERSON',
      nowMs: FIXED_NOW_MS,
    })
    expect(stagedPause.ok).toBe(true)
    if (!stagedPause.ok || !stagedPause.record.reviewGateRecord) return

    expect(stagedPause.record.requiresReviewGate).toBe(true)
    expect(stagedPause.record.status).toBe('AWAITING_REVIEW_GATE')
    expect(stagedPause.record.receipt).toBeUndefined()

    const selfApprove = approveReviewGateAction(stagedPause.record.reviewGateRecord, {
      reviewerStaffId: STAFF_INITIATOR,
      totpCode: '654321',
      expectedTotpCode: '654321',
      reason: '尝试自行审批全平台开关',
      nowMs: FIXED_NOW_MS + 30_000,
    })
    expect(selfApprove).toEqual({ ok: false, errorCode: 'self_review_forbidden' })

    const secondApprove = approveReviewGateAction(stagedPause.record.reviewGateRecord, {
      reviewerStaffId: STAFF_REVIEWER,
      reviewerDisplayName: 'Wong Reviewer',
      totpCode: '654321',
      expectedTotpCode: '654321',
      reason: '核实上游接口错误率飙升，批准全平台自动化紧急暂停。',
      nowMs: FIXED_NOW_MS + 90_000, // 2026-12-15 14:31:30 UTC+8
    })
    expect(secondApprove.ok).toBe(true)
    if (!secondApprove.ok) return

    const finalizedPause = finalizeAutomationSwitchViaReviewGate(stagedPause.record, secondApprove.record, {
      reviewerDisplay: 'Wong Reviewer',
    })
    expect(finalizedPause.ok).toBe(true)
    if (!finalizedPause.ok) return

    expect(finalizedPause.record.status).toBe('ACTIVE')
    expect(finalizedPause.record.receipt?.effectiveAtUtc8).toBe('2026-12-15 14:31:30 UTC+8')
    expect(finalizedPause.record.receipt?.reviewerDisplay).toBe('Wong Reviewer')

    // 3. 恢复前资格评估：过滤失格租户，且已取消排期保持取消状态
    const candidates = buildSampleResumeCandidates()
    const eligibility = evaluateAutomationResumeEligibility(candidates)
    expect(eligibility.eligibleTenants.map((t) => t.tenantCode)).toEqual(['selangor-industrial-machinery'])
    expect(eligibility.blockedTenants.map((t) => t.tenantCode)).toEqual(['penang-optics-export'])
    expect(eligibility.totalResumableSchedules).toBe(6)
    expect(eligibility.preservedCanceledSchedules).toBe(5)

    // 全部候选租户均失格时阻断恢复
    expect(
      submitAutomationSwitchAction({
        operation: 'RESUME',
        scope: 'PLATFORM_ALL',
        channels: ['SOCIAL_AUTO_PUBLISH'],
        reason: '上游恢复后尝试恢复自动化队列，但当前所有候选租户凭证均失效。',
        initiatorStaffId: STAFF_INITIATOR,
        resumeCandidates: [candidates[1]],
        nowMs: FIXED_NOW_MS + 180_000,
      }),
    ).toEqual({ ok: false, errorCode: 'no_eligible_tenants_to_resume' })

    // 4. 全平台恢复同样支持 DELAYED 单人值班延时复核与窗口期撤销，到期后仅恢复合规租户
    const stagedDelayedResume = submitAutomationSwitchAction({
      operation: 'RESUME',
      scope: 'PLATFORM_ALL',
      channels: ['SOCIAL_AUTO_PUBLISH', 'WEBHOOK_DISPATCH'],
      reason: '上游状态页确认恢复稳定满 15 分钟，发起延时窗口恢复合规租户排期。',
      initiatorStaffId: STAFF_INITIATOR,
      reviewMode: 'DELAYED',
      delayMinutes: 15,
      resumeCandidates: candidates,
      nowMs: FIXED_NOW_MS + 300_000,
    })
    expect(stagedDelayedResume.ok).toBe(true)
    if (!stagedDelayedResume.ok || !stagedDelayedResume.record.reviewGateRecord) return

    // 验证撤销分支
    const revokedGate = revokeReviewGateAction(stagedDelayedResume.record.reviewGateRecord, {
      revokedByStaffId: STAFF_INITIATOR,
      reason: '灰度监控再次抖动，窗口期内撤销全平台恢复。',
      nowMs: FIXED_NOW_MS + 360_000,
    })
    expect(revokedGate.ok).toBe(true)
    if (revokedGate.ok) {
      const revokedSwitch = revokeAutomationSwitchViaReviewGate(stagedDelayedResume.record, revokedGate.record)
      expect(revokedSwitch.ok).toBe(true)
      if (revokedSwitch.ok) {
        expect(revokedSwitch.record.status).toBe('REVOKED')
        expect(revokedSwitch.record.revokedAtUtc8).toBe('2026-12-15 14:36:00 UTC+8')
      }
    }

    // 验证延时到期自动生效分支
    const maturedGate = matureDelayedReviewGateAction(stagedDelayedResume.record.reviewGateRecord, FIXED_NOW_MS + 300_000 + 15 * 60_000)
    expect(maturedGate.ok).toBe(true)
    if (!maturedGate.ok) return

    const finalizedResume = finalizeAutomationSwitchViaReviewGate(stagedDelayedResume.record, maturedGate.record, {
      resumeCandidates: candidates,
    })
    expect(finalizedResume.ok).toBe(true)
    if (!finalizedResume.ok) return

    expect(finalizedResume.record.status).toBe('ACTIVE')
    expect(finalizedResume.record.receipt?.resumedTenantCodes).toEqual(['selangor-industrial-machinery'])
    expect(finalizedResume.record.receipt?.blockedTenantCodes).toEqual(['penang-optics-export'])
    expect(finalizedResume.record.receipt?.canceledSchedulesStayCanceled).toBe(true)
  })
})

describe('OPS-AUTOMATION-KILLSWITCH-GATEWAY-UI · 功能开关渐进灰度控制器与模型网关准入门禁纯逻辑', () => {
  it('功能开关严格按 0% -> 5% -> 25% -> 100% 顺序晋级，错误预算超阈值阻断晋级，支持任意阶段一键回退 0%', () => {
    expect(ROLLOUT_STAGES).toEqual(['STAGE_0_OFF', 'STAGE_5_CANARY', 'STAGE_25_RING', 'STAGE_100_GA'])
    expect(ROLLOUT_STAGE_PERCENTAGES).toEqual({
      STAGE_0_OFF: 0,
      STAGE_5_CANARY: 5,
      STAGE_25_RING: 25,
      STAGE_100_GA: 100,
    })

    const initial = buildSampleRolloutState({ observedErrorRatePct: 0.4, errorBudgetThresholdPct: 1.0 })
    expect(initial.stage).toBe('STAGE_0_OFF')
    expect(initial.percentage).toBe(0)

    // 1. 禁止跨级直接跳到 25% 或 100%
    const skipped = promoteRolloutStage(initial, {
      targetStage: 'STAGE_25_RING',
      reason: '尝试跳过 5% 金丝雀阶段直接放量至 25%。',
      nowMs: FIXED_NOW_MS,
    })
    expect(skipped.ok).toBe(false)
    if (!skipped.ok) {
      expect(skipped.errorCode).toBe('non_sequential_stage_promotion')
      expect(skipped.state.stage).toBe('STAGE_0_OFF')
    }

    // 2. 错误率在预算内：0% -> 5% Canary -> 25% Ring
    const step5 = promoteRolloutStage(initial, {
      reason: '金丝雀白名单租户冒烟验证通过，启动 5% 流量观察。',
      nowMs: FIXED_NOW_MS + 60_000,
    })
    expect(step5.ok).toBe(true)
    if (!step5.ok) return
    expect(step5.state.stage).toBe('STAGE_5_CANARY')
    expect(step5.state.percentage).toBe(5)
    expect(step5.receipt.effectiveAtUtc8).toBe('2026-12-15 14:31:00 UTC+8')

    const step25 = promoteRolloutStage(step5.state, {
      reason: '5% 金丝雀错误率 0.4% 低于 1.0% 预算阈值，扩量至 25%。',
      nowMs: FIXED_NOW_MS + 120_000,
    })
    expect(step25.ok).toBe(true)
    if (!step25.ok) return
    expect(step25.state.stage).toBe('STAGE_25_RING')
    expect(step25.state.percentage).toBe(25)

    // 3. 错误率突破预算阈值（1.75% > 1.0%）或遥测缺失时阻断向 100% GA 晋级，保留 25% 现态
    expect(evaluateErrorBudgetGuard(1.75, 1.0)).toEqual({ allowed: false, reasonCode: 'error_budget_exceeded' })
    expect(evaluateErrorBudgetGuard(null, 1.0)).toEqual({ allowed: false, reasonCode: 'telemetry_unavailable' })

    const degraded25: FeatureFlagRolloutState = { ...step25.state, observedErrorRatePct: 1.75 }
    const blocked100 = promoteRolloutStage(degraded25, {
      reason: '尝试在错误预算超标情况下强行推全量 100% GA。',
      nowMs: FIXED_NOW_MS + 180_000,
    })
    expect(blocked100.ok).toBe(false)
    if (!blocked100.ok) {
      expect(blocked100.errorCode).toBe('error_budget_exceeded')
      expect(blocked100.state.stage).toBe('STAGE_25_RING')
      expect(blocked100.state.percentage).toBe(25)
    }

    // 4. 即使处于错误预算告警态，一键紧急回退 0% 立即放行并产出 UTC+8 回滚回执
    const rolledBack = rollbackRolloutToZero(degraded25, {
      reason: '25% 灰度环命中超时退化，立即一键回退至 0% 止损。',
      nowMs: FIXED_NOW_MS + 240_000,
    })
    expect(rolledBack.ok).toBe(true)
    if (!rolledBack.ok) return
    expect(rolledBack.state.stage).toBe('STAGE_0_OFF')
    expect(rolledBack.state.percentage).toBe(0)
    expect(rolledBack.receipt.transitionKind).toBe('INSTANT_ROLLBACK')
    expect(rolledBack.receipt.previousStage).toBe('STAGE_25_RING')
    expect(rolledBack.receipt.effectiveAtUtc8).toBe('2026-12-15 14:34:00 UTC+8')
  })

  it('模型网关准入清单逐项校验 L1-L3 驻留分级、零留存 DPA、异构降级路由、日成本上限与 >=98% 提示词攻击回归门禁', () => {
    expect(DATA_RESIDENCY_TIERS).toEqual(['L1_PUBLIC', 'L2_BUSINESS', 'L3_CONFIDENTIAL'])
    expect(PROMPT_ATTACK_PASS_RATE_THRESHOLD).toBe(98)

    // 1. 遥测未接入时阻断激活，绝不伪造通过率
    const unconnectedEval = evaluateModelEndpointAdmission(
      buildValidGatewayDraft({
        telemetryConnected: false,
        attackRegressionPassRatePct: null,
      }),
    )
    expect(unconnectedEval.admissible).toBe(false)
    expect(unconnectedEval.blockers).toContain('eval_telemetry_unconnected')

    // 2. DPA 未核验、降级路由自引用、单日成本上限非法或攻击回归 < 98%（如 97.9%）均严格阻断
    const multiFailureEval = evaluateModelEndpointAdmission(
      buildValidGatewayDraft({
        residencyTier: 'L9_UNKNOWN',
        zeroDataRetentionDpaVerified: false,
        fallbackRouteAlias: 'apac-sg-claude-sonnet-primary',
        dailyCostCapUsd: 0,
        attackRegressionPassRatePct: 97.9,
      }),
    )
    expect(multiFailureEval.admissible).toBe(false)
    expect(multiFailureEval.blockers).toEqual(
      expect.arrayContaining([
        'invalid_residency_tier',
        'dpa_unverified',
        'fallback_route_self_reference',
        'invalid_daily_cost_cap',
        'attack_regression_below_threshold',
      ]),
    )

    const blockedActivation = activatePrimaryModelRoute(
      buildValidGatewayDraft({
        attackRegressionPassRatePct: 97.9,
      }),
      { nowMs: FIXED_NOW_MS },
    )
    expect(blockedActivation.ok).toBe(false)
    if (!blockedActivation.ok) {
      expect(blockedActivation.errorCode).toBe('attack_regression_below_threshold')
    }

    // 3. 全部准入项齐备且攻击回归 >= 98%（边界 98.0% 亦放行）成功激活并产出 UTC+8 准入回执
    const approvedActivation = activatePrimaryModelRoute(
      buildValidGatewayDraft({
        residencyTier: 'L3_CONFIDENTIAL',
        attackRegressionPassRatePct: 98.0,
      }),
      { nowMs: FIXED_NOW_MS },
    )
    expect(approvedActivation.ok).toBe(true)
    if (!approvedActivation.ok) return
    expect(approvedActivation.receipt.residencyTier).toBe('L3_CONFIDENTIAL')
    expect(approvedActivation.receipt.attackRegressionPassRatePct).toBe(98.0)
    expect(approvedActivation.receipt.activatedAtUtc8).toBe('2026-12-15 14:30:00 UTC+8')
  })
})

describe('OPS-AUTOMATION-KILLSWITCH-GATEWAY-UI · 两大交互治理面板 DOM 闭环验收（happy-dom）', () => {
  let host: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
  })

  afterEach(() => {
    if (root) {
      const mounted = root
      act(() => {
        mounted.unmount()
      })
      root = null
    }
    host.remove()
    vi.unstubAllGlobals()
  })

  it('AutomationKillSwitchRolloutPanel：原因不足 10 字聚焦报错 -> 全平台暂停经 ReviewGate 双人 TOTP 批准产出 UTC+8 回执 -> 灰度预算阻断与一键回滚 0%', async () => {
    let currentNowMs = FIXED_NOW_MS
    const onSwitchFinalized = vi.fn()
    const onRolloutChanged = vi.fn()

    root = createRoot(host)
    await act(async () => {
      root?.render(
        h(
          StrictMode,
          null,
          h(AutomationKillSwitchRolloutPanel, {
            locale: 'zh-CN',
            currentStaffId: STAFF_INITIATOR,
            currentStaffDisplayName: 'Lin OnCall',
            expectedTotpCode: '246810',
            isLiveTelemetryConnected: true,
            initialRolloutFlag: buildSampleRolloutState({
              stage: 'STAGE_5_CANARY',
              percentage: 5,
              observedErrorRatePct: 1.45,
              errorBudgetThresholdPct: 1.0,
            }),
            nowProvider: () => currentNowMs,
            onSwitchFinalized,
            onRolloutChanged,
          }),
        ),
      )
    })

    const form = host.querySelector<HTMLFormElement>('form[data-automation-killswitch-form]')
    expect(form).not.toBeNull()
    const reasonField = form?.querySelector<HTMLTextAreaElement>('textarea[name="automationReason"]')
    expect(reasonField).not.toBeNull()

    // 1. 事故原因不足 10 字符：触发 role="alert"、aria-invalid="true" 并将焦点移入原因框
    await act(async () => {
      if (reasonField) setControlValue(reasonField, '太短原因')
    })
    await act(async () => {
      if (form) submitForm(form)
    })

    expect(reasonField?.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(reasonField)
    expect(host.querySelector('[data-automation-form-error][role="alert"]')).not.toBeNull()

    // 2. 填写合规全平台紧急暂停原因并提交 -> 进入 <ReviewGate> 待第二人审批队列并拦截发起人自审，尚未生成生效回执
    await act(async () => {
      if (reasonField) {
        setControlValue(reasonField, '社媒网关上游限流突增告警，全平台紧急暂停自动发布与序列外发通道。')
      }
    })
    await act(async () => {
      if (form) submitForm(form)
    })

    expect(host.querySelector('[data-automation-audit-receipt]')).toBeNull()
    expect(host.querySelector('[data-review-gate]')).not.toBeNull()
    expect(host.querySelector('[data-review-gate-self-block]')).not.toBeNull()
    expect(host.querySelector('button[data-review-gate-action="open-approve"]')).toBeNull()

    // 3. 切换为第二位复核人身份，打开 <ReviewGate> 原生 <dialog> 输入 6 位 TOTP 完成双人审批
    currentNowMs = FIXED_NOW_MS + 120_000 // 2026-12-15 14:32:00 UTC+8
    await act(async () => {
      root?.render(
        h(
          StrictMode,
          null,
          h(AutomationKillSwitchRolloutPanel, {
            locale: 'zh-CN',
            currentStaffId: STAFF_REVIEWER,
            currentStaffDisplayName: 'Wong Reviewer',
            expectedTotpCode: '246810',
            isLiveTelemetryConnected: true,
            initialRolloutFlag: buildSampleRolloutState({
              stage: 'STAGE_5_CANARY',
              percentage: 5,
              observedErrorRatePct: 1.45,
              errorBudgetThresholdPct: 1.0,
            }),
            nowProvider: () => currentNowMs,
            onSwitchFinalized,
            onRolloutChanged,
          }),
        ),
      )
    })

    const openTotpTrigger = host.querySelector<HTMLButtonElement>('button[data-review-gate-action="open-approve"]')
    expect(openTotpTrigger).not.toBeNull()
    await act(async () => {
      openTotpTrigger?.click()
    })

    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-review-gate-modal="totp-step-up"]')
    expect(dialog?.hasAttribute('open')).toBe(true)
    const totpInput = dialog?.querySelector<HTMLInputElement>('input[name="totpCode"]')
    const reviewReason = dialog?.querySelector<HTMLTextAreaElement>('textarea[name="reviewReason"]')
    const dialogForm = dialog?.querySelector<HTMLFormElement>('form')

    await act(async () => {
      if (totpInput) setControlValue(totpInput, '246810')
      if (reviewReason) setControlValue(reviewReason, '已核对上游状态页与告警峰值，批准全平台自动化紧急暂停。')
    })
    await act(async () => {
      if (dialogForm) submitForm(dialogForm)
    })

    expect(onSwitchFinalized).toHaveBeenCalledTimes(1)
    const auditReceipt = host.querySelector('[data-automation-audit-receipt]')
    expect(auditReceipt).not.toBeNull()
    expect(auditReceipt?.textContent).toContain('2026-12-15 14:32:00 UTC+8')

    // 4. 灰度控制器：当前处于 5% 且错误率 1.45% > 1.0% 预算，点击晋级 25% 被错误预算守卫阻断；一键回滚 0% 立即成功
    expect(host.querySelector('[data-rollout-current-stage="STAGE_5_CANARY"]')).not.toBeNull()
    const rolloutReasonInput = host.querySelector<HTMLInputElement | HTMLTextAreaElement>('[name="rolloutReason"]')
    const promoteBtn = host.querySelector<HTMLButtonElement>('button[data-rollout-promote]')
    const rollbackBtn = host.querySelector<HTMLButtonElement>('button[data-rollout-rollback]')
    expect(rolloutReasonInput).not.toBeNull()
    expect(promoteBtn).not.toBeNull()
    expect(rollbackBtn).not.toBeNull()

    await act(async () => {
      if (rolloutReasonInput) {
        setControlValue(rolloutReasonInput, '尝试推进到 25% 观察环或执行异常回退处置说明。')
      }
    })
    await act(async () => {
      promoteBtn?.click()
    })

    expect(host.querySelector('[data-rollout-error][role="alert"]')).not.toBeNull()
    expect(host.querySelector('[data-rollout-current-stage="STAGE_5_CANARY"]')).not.toBeNull()
    expect(onRolloutChanged).not.toHaveBeenCalled()

    currentNowMs = FIXED_NOW_MS + 240_000 // 2026-12-15 14:34:00 UTC+8
    await act(async () => {
      rollbackBtn?.click()
    })

    expect(onRolloutChanged).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-rollout-current-stage="STAGE_0_OFF"]')).not.toBeNull()
    const rolloutReceipt = host.querySelector('[data-rollout-receipt]')
    expect(rolloutReceipt).not.toBeNull()
    expect(rolloutReceipt?.textContent).toContain('2026-12-15 14:34:00 UTC+8')
  })

  it('ModelGatewayAdmissionPanel：遥测未接入诚实降级并阻断 -> 攻击回归 <98% 阻断 -> 清单齐备且 >=98% 成功激活主路由并产出 UTC+8 回执', async () => {
    const onRouteActivated = vi.fn()
    root = createRoot(host)

    // 1. 遥测未接入（默认诚实态）：显示待接入徽标，提交激活被阻断
    await act(async () => {
      root?.render(
        h(
          StrictMode,
          null,
          h(ModelGatewayAdmissionPanel, {
            locale: 'en',
            isTelemetryConnected: false,
            observedAttackPassRatePct: null,
            initialDraft: {
              endpointAlias: 'apac-sg-claude-sonnet-primary',
              providerRegion: 'ap-southeast-1',
              residencyTier: 'L2_BUSINESS',
              zeroDataRetentionDpaVerified: true,
              fallbackRouteAlias: 'apac-sg-gemini-flash-fallback',
              dailyCostCapUsd: 1500,
              operatorNote: 'All contractual ZDR DPA and fallback checks completed prior to telemetry sync.',
            },
            nowProvider: () => FIXED_NOW_MS,
            onRouteActivated,
          }),
        ),
      )
    })

    expect(host.querySelector('[data-gateway-telemetry-badge]')).not.toBeNull()
    expect(host.querySelector('[data-attack-gate-status="UNCONNECTED"]')).not.toBeNull()

    const form = host.querySelector<HTMLFormElement>('form[data-gateway-admission-form]')
    expect(form).not.toBeNull()
    await act(async () => {
      if (form) submitForm(form)
    })

    expect(onRouteActivated).not.toHaveBeenCalled()
    expect(host.querySelector('[data-gateway-admission-error][role="alert"]')).not.toBeNull()
    expect(host.querySelector('[data-gateway-admission-receipt]')).toBeNull()

    // 2. 遥测已接入但提示词攻击回归通过率 97.4% < 98%：显示 BLOCKED 并阻断主路由激活
    await act(async () => {
      root?.render(
        h(
          StrictMode,
          null,
          h(ModelGatewayAdmissionPanel, {
            locale: 'en',
            isTelemetryConnected: true,
            observedAttackPassRatePct: 97.4,
            initialDraft: {
              endpointAlias: 'apac-sg-claude-sonnet-primary',
              providerRegion: 'ap-southeast-1',
              residencyTier: 'L2_BUSINESS',
              zeroDataRetentionDpaVerified: true,
              fallbackRouteAlias: 'apac-sg-gemini-flash-fallback',
              dailyCostCapUsd: 1500,
              operatorNote: 'All contractual ZDR DPA and fallback checks completed prior to telemetry sync.',
            },
            nowProvider: () => FIXED_NOW_MS,
            onRouteActivated,
          }),
        ),
      )
    })

    expect(host.querySelector('[data-attack-gate-status="BLOCKED"]')).not.toBeNull()
    const blockedForm = host.querySelector<HTMLFormElement>('form[data-gateway-admission-form]')
    await act(async () => {
      if (blockedForm) submitForm(blockedForm)
    })
    expect(onRouteActivated).not.toHaveBeenCalled()
    expect(host.querySelector('[data-gateway-admission-receipt]')).toBeNull()

    // 3. 提示词攻击回归通过率提升至 98.6% >= 98% 且全部清单项通过：成功激活主路由并展示 UTC+8 准入回执
    await act(async () => {
      root?.render(
        h(
          StrictMode,
          null,
          h(ModelGatewayAdmissionPanel, {
            locale: 'en',
            isTelemetryConnected: true,
            observedAttackPassRatePct: 98.6,
            initialDraft: {
              endpointAlias: 'apac-sg-claude-sonnet-primary',
              providerRegion: 'ap-southeast-1',
              residencyTier: 'L2_BUSINESS',
              zeroDataRetentionDpaVerified: true,
              fallbackRouteAlias: 'apac-sg-gemini-flash-fallback',
              dailyCostCapUsd: 1500,
              operatorNote: 'All contractual ZDR DPA and fallback checks completed prior to telemetry sync.',
            },
            nowProvider: () => FIXED_NOW_MS,
            onRouteActivated,
          }),
        ),
      )
    })

    expect(host.querySelector('[data-attack-gate-status="PASSED"]')).not.toBeNull()
    const readyForm = host.querySelector<HTMLFormElement>('form[data-gateway-admission-form]')
    await act(async () => {
      if (readyForm) submitForm(readyForm)
    })

    expect(onRouteActivated).toHaveBeenCalledTimes(1)
    const admissionReceipt = host.querySelector('[data-gateway-admission-receipt]')
    expect(admissionReceipt).not.toBeNull()
    expect(admissionReceipt?.textContent).toContain('2026-12-15 14:30:00 UTC+8')
    expect(admissionReceipt?.textContent).toContain('98.6%')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
  })
})

describe('OPS-AUTOMATION-KILLSWITCH-GATEWAY-UI · platform-ops.tsx 无损挂载、双语对称、Tokens v2 与 min-h-11 守卫', () => {
  it('FeatureFlagsWorkbench 与 ModelGatewayWorkbench 无损挂载治理面板，保留既有抽屉触发器与表格且英文零中文残留', () => {
    const zhFlags = renderToStaticMarkup(h(FeatureFlagsWorkbench, { wb: zhOpsMessages.workbench }))
    expect(zhFlags).toContain('data-automation-killswitch-rollout-panel')
    expect(zhFlags).toContain('data-canary-rollout-controller')
    expect(zhFlags).toContain('data-ops-drawer-trigger="flags-announce-policy"')
    expect(zhFlags).toContain('行业包')
    expect(zhFlags).toContain('灰度')

    const enFlags = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: 'feature-flags', locale: 'en' }))
    expect(enFlags).toContain('data-automation-killswitch-rollout-panel')
    expect(enFlags).toContain('data-ops-drawer-trigger="flags-announce-policy"')
    expect(enFlags).toContain('<table')
    expect(enFlags).toContain('scope="col"')
    expect(enFlags).not.toMatch(/[\u4e00-\u9fff]/)

    const zhGateway = renderToStaticMarkup(h(ModelGatewayWorkbench, { wb: zhOpsMessages.workbench }))
    expect(zhGateway).toContain('data-model-gateway-admission-panel')
    expect(zhGateway).toContain('data-ops-drawer-trigger="model-onboarding"')
    expect(zhGateway).toContain('三步准入')
    expect(zhGateway).toContain('<dialog')

    const enGateway = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: 'model-gateway', locale: 'en' }))
    expect(enGateway).toContain('data-model-gateway-admission-panel')
    expect(enGateway).toContain('data-ops-drawer-trigger="model-onboarding"')
    expect(enGateway).toContain('<table')
    expect(enGateway).toContain('scope="col"')
    expect(enGateway).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('Tokens v2 零硬编码色值、RSC 纯模型边界、中英双语键集 100% 对称零内部编号泄漏且全部交互控件满足 min-h-11（>=44px）', () => {
    expect(existsSync(GOVERNANCE_DIR)).toBe(true)
    const files = readdirSync(GOVERNANCE_DIR)
    expect(files).toEqual(
      expect.arrayContaining([
        'platform-governance-model.ts',
        'automation-killswitch-rollout-panel.tsx',
        'model-gateway-admission-panel.tsx',
        'messages.zh-CN.json',
        'messages.en.json',
      ]),
    )

    // 1. 纯模型文件不得包含 'use client'
    const modelSrc = readFileSync(join(GOVERNANCE_DIR, 'platform-governance-model.ts'), 'utf8').trimStart()
    expect(modelSrc.startsWith("'use client'") || modelSrc.startsWith('"use client"')).toBe(false)

    // 2. platform-governance 目录全部文件与 platform-ops.tsx 严禁硬编码 hex / rgb / hsl 色值
    const rawColorRe = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/
    for (const file of files) {
      const content = readFileSync(join(GOVERNANCE_DIR, file), 'utf8')
      expect(content, `${file} 严禁硬编码色值`).not.toMatch(rawColorRe)
    }
    const platformOpsSrc = readFileSync(PLATFORM_OPS_FILE, 'utf8')
    expect(platformOpsSrc, 'platform-ops.tsx 严禁硬编码色值').not.toMatch(rawColorRe)

    // 3. 中英双语文案键集 100% 对称、英文零中文、零内部规格编号或原型字样泄漏
    const zh = JSON.parse(readFileSync(join(GOVERNANCE_DIR, 'messages.zh-CN.json'), 'utf8')) as Record<string, unknown>
    const en = JSON.parse(readFileSync(join(GOVERNANCE_DIR, 'messages.en.json'), 'utf8')) as Record<string, unknown>
    const flatten = (obj: Record<string, unknown>, prefix = ''): Record<string, string> => {
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(obj)) {
        const key = prefix ? `${prefix}.${k}` : k
        if (typeof v === 'string') out[key] = v
        else if (v && typeof v === 'object') Object.assign(out, flatten(v as Record<string, unknown>, key))
      }
      return out
    }
    const fz = flatten(zh)
    const fe = flatten(en)
    expect(Object.keys(fz).sort()).toEqual(Object.keys(fe).sort())

    const internalLeakRe =
      /\b(?:UI-OP-\d+[a-z]?|O04|O08|O09|O19|O24|O25|O28|O29|O34|O40|O42|B-005|OPS-AUTOMATION-KILLSWITCH-GATEWAY-UI)\b|模拟|联调原型|prototype|mocked/i

    for (const [k, v] of Object.entries(fz)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `中文文案禁止泄漏内部编号：${k}`).not.toMatch(internalLeakRe)
    }
    for (const [k, v] of Object.entries(fe)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `英文文案禁止含中文字符：${k}`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `英文文案禁止泄漏内部编号：${k}`).not.toMatch(internalLeakRe)
    }

    // 4. 渲染两套新治理面板及挂载后的 FeatureFlagsWorkbench / ModelGatewayWorkbench，验证全部交互控件具备 min-h-11（>=44px）
    const stagedGlobal = submitAutomationSwitchAction({
      id: 'switch-touch-check',
      operation: 'PAUSE',
      scope: 'PLATFORM_ALL',
      channels: ['SOCIAL_AUTO_PUBLISH', 'WEBHOOK_DISPATCH'],
      reason: '核验全平台复核联动状态下的全部交互控件触控尺寸与双语文案规范。',
      initiatorStaffId: STAFF_INITIATOR,
      initiatorDisplay: 'Lin OnCall',
      nowMs: FIXED_NOW_MS,
    })
    if (!stagedGlobal.ok) throw new Error('expected stagedGlobal ok')

    for (const locale of ['zh-CN', 'en'] as const) {
      const wb = locale === 'en' ? enOpsMessages.workbench : zhOpsMessages.workbench
      const container = document.createElement('div')
      container.innerHTML =
        renderToStaticMarkup(
          h(AutomationKillSwitchRolloutPanel, {
            locale,
            currentStaffId: STAFF_REVIEWER,
            currentStaffDisplayName: 'Wong Reviewer',
            initialSwitchRecords: [stagedGlobal.record],
            initialResumeCandidates: buildSampleResumeCandidates(),
            nowProvider: () => FIXED_NOW_MS,
          }),
        ) +
        renderToStaticMarkup(
          h(ModelGatewayAdmissionPanel, {
            locale,
            nowProvider: () => FIXED_NOW_MS,
          }),
        ) +
        renderToStaticMarkup(h(FeatureFlagsWorkbench, { wb, locale })) +
        renderToStaticMarkup(h(ModelGatewayWorkbench, { wb, locale }))

      expect(container.textContent ?? '').not.toMatch(internalLeakRe)
      if (locale === 'en') {
        expect(container.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }

      const controls = Array.from(container.querySelectorAll<HTMLElement>('button, select, textarea, input:not([type="radio"]):not([type="checkbox"])'))
      expect(controls.length).toBeGreaterThanOrEqual(16)
      for (const ctrl of controls) {
        expect(ctrl.className, `${locale} 控件 <${ctrl.tagName.toLowerCase()}> 必须具备 min-h-11`).toContain('min-h-11')
      }
      for (const box of Array.from(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"], input[type="radio"]'))) {
        expect(box.closest('label')?.className ?? '', '复选框/单选框触控容器 label 必须具备 min-h-11').toContain('min-h-11')
      }
    }
  })
})
