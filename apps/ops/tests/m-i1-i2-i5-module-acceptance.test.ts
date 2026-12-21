import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  cancelDelayedResumeSchedule,
  completeDelayedResumePostReview,
  createDefaultAutomationSnapshot,
  matureDelayedResumeById,
  validateAndExecuteAutomationPause,
  validateAndScheduleDelayedResume,
} from '../src/app/automation-control/automation-control-model'
import { diagnoseChargebackEvidenceChecklist, isCaseSubmissionLocked } from '../src/app/chargeback-cases/chargeback-case-model'
import chargebackZh from '../src/app/chargeback-cases/messages.zh-CN.json'
import {
  approveTaxConfigByFinance,
  COMPLIANCE_CONTACT_ROLES,
  computeSubprocessorNoticeLeadDays,
  createDefaultComplianceRegistrySnapshot,
  enableTaxInvoicingConfig,
  JURISDICTION_CODES,
  POLICY_DOCUMENT_TYPES,
  SUBPROCESSOR_MIN_NOTICE_DAYS,
  submitSubprocessorNoticeOrDraft,
  updateComplianceContactByRole,
  upsertDataMapActivity,
  validateComplianceContactDraft,
} from '../src/app/compliance-registry/compliance-registry-model'
import {
  computeDsarStatutoryCountdown,
  createDefaultDsarWorkflowSnapshot,
  DSAR_STATUTORY_REPLY_DAYS,
  evaluateDsarVerificationGate,
  preflightDsarWriteAction,
  updateDsarCaseVerification,
} from '../src/app/dsar-workflow/dsar-workflow-model'
import {
  createDefaultEnforcementSnapshot,
  ENFORCEMENT_ACTION_KINDS,
  ENFORCEMENT_POLICY_CODES,
  REPORT_SOURCES,
  triageReportQueueItemToTenant,
  validateAndSubmitEnforcementAction,
} from '../src/app/enforcement/enforcement-model'
import { isHighRiskApproveBlocked, KYB_REVIEW_DECISIONS } from '../src/app/kyb/kyb-review-model'
import {
  applyInfringementTakedown,
  createDefaultNoticeAuthoritySnapshot,
  executeAuthorityDisclosure,
  isShieldedFromMerchantAudit,
  projectMerchantVisibleAuditEntries,
  recordInfringementFinalDecision,
  submitCounterNotice,
  verifyAuthorityLetterSourceAndScope,
} from '../src/app/notice-authority/notice-authority-model'
import { canWriteReferralShareRate, parseShareRateForm } from '../src/app/referrals/referrals-model'
import { classifyStaffActionRiskLevel, validateStaffActionReason } from '../src/app/staff-audit/staff-audit-model'
import { filterTenantDirectoryItems, scrubSensitivePiiText, validateInspectionReason } from '../src/app/tenant-directory/tenant-directory-model'
import {
  deriveOverallOffboardStatus,
  evaluateLegalHoldGuard,
  OFFBOARD_SUBSYSTEM_KEYS,
  type TenantOffboardWorkflowItem,
  validateOffboardExecutionRequest,
} from '../src/app/tenant-offboard/tenant-offboard-model'
import { createDefaultWalletMeteringSnapshot, validateWalletAdjustmentDraft } from '../src/app/wallet-metering/wallet-metering-model'
import { type AppealCaseRecord, canReviewerDecideAppeal, decideAppealCase, evaluateEvidenceBodyAccess } from '../src/components/appeals/appeal-review-model'
import { createKybReviewSession, simulateConcurrentServerKybUpdate, submitKybVersionedDecision } from '../src/components/enforcement/enforcement-kyb-model'
import {
  approveJitAccessRequest,
  createInitialJitAccessSession,
  emergencyStopJitAccess,
  readJitTenantSummary,
  submitJitAccessRequest,
} from '../src/components/jit-access/jit-access-model'
import { OPS_EXTENDED_SECTIONS, OPS_MODULE_STATUS_MATRIX, OPS_NAV } from '../src/components/ops-nav'
import { parseExplicitOpsViewState } from '../src/components/ops-view-state'
import {
  claimOpsTicket,
  computeMalaysiaSlaStatus,
  createOpsTicketRecord,
  OPS_FIVE_QUEUE_KEYS,
  replyOpsTicket,
  resolveOpsTicket,
} from '../src/components/queues/queues-tickets-model'
import { approveReviewGateAction, matureDelayedReviewGateAction, submitReviewGateAction } from '../src/components/review-gate/review-gate-model'
import { createInMemoryStaffActionAuditAdapter, queryStaffAuditLogs, submitStaffAction } from '../src/server/staff-actions'
import { isValidTotpFormat, type OpsStaffSession, signOpsSession, verifyOpsSession } from '../src/server/staff-session'

const OPS_SRC_DIR = path.resolve(__dirname, '../src')
const STAFF_A = '11111111-1111-4111-8111-111111111111'
const STAFF_B = '22222222-2222-4222-8222-222222222222'
const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const NOW_MS = Date.parse('2026-12-21T04:00:00.000Z')
const NOW_ISO = new Date(NOW_MS).toISOString()

function collectJsonFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectJsonFiles(full))
    else if (entry.name.endsWith('.json')) out.push(full)
  }
  return out.sort()
}

function flattenJson(obj: Record<string, unknown>, prefix = ''): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      Object.assign(out, flattenJson(v as Record<string, unknown>, key))
    } else {
      out[key] = v
    }
  }
  return out
}

describe('M-I1 平台运营台验收（I1-01..I1-09）', () => {
  it('I1-01: 租户总览检索、查阅理由校验与 PII/UUID 脱敏', () => {
    const items = [
      {
        safeKey: 'tnt-a',
        shortRef: 'TNT-A001',
        lookupId: TENANT_A,
        merchantName: 'Acme Lighting',
        primaryDomain: 'acme.example.com',
        accountStatus: 'ACTIVE' as const,
        siteStatus: 'NORMAL' as const,
        trustTier: 'T1' as const,
        wallets: [{ currency: 'USD', balanceMinor: 12000n, formatted: '$120.00' }],
        riskFlags: ['NONE' as const],
        updatedAtUtc8: '2026-12-21 12:00 UTC+8',
      },
      {
        safeKey: 'tnt-b',
        shortRef: 'TNT-B002',
        lookupId: TENANT_B,
        merchantName: 'Beta Motors',
        primaryDomain: 'beta.example.com',
        accountStatus: 'FROZEN' as const,
        siteStatus: 'FROZEN' as const,
        trustTier: 'T0' as const,
        wallets: [{ currency: 'USD', balanceMinor: 0n, formatted: '$0.00' }],
        riskFlags: ['SITE_FROZEN' as const],
        updatedAtUtc8: '2026-12-21 12:00 UTC+8',
      },
    ]

    const filtered = filterTenantDirectoryItems(items, { q: 'acme', status: 'ALL', tier: 'ALL' })
    expect(filtered).toHaveLength(1)
    expect(filtered[0]?.shortRef).toBe('TNT-A001')

    expect(validateInspectionReason('短').ok).toBe(false)
    expect(validateInspectionReason(`核查租户 ${TENANT_A}`).ok).toBe(false)
    expect(validateInspectionReason('工单核查：确认异常流量来源').ok).toBe(true)
    expect(scrubSensitivePiiText('联系 buyer@example.com 核实')).not.toContain('buyer@example.com')
  })

  it('I1-02: 五个队列定义、马来西亚时区 SLA 与工单闭环流转', () => {
    expect(OPS_FIVE_QUEUE_KEYS).toEqual(['kyb_verification', 'abuse_risk', 'merchant_support', 'chargeback_dispute', 'privacy_compliance'])

    const sla = computeMalaysiaSlaStatus({
      createdAt: '2026-12-21T01:00:00.000Z',
      targetBusinessMinutes: 540,
      nowMs: Date.parse('2026-12-21T02:00:00.000Z'),
    })
    expect(sla.state).toBe('normal')
    expect(sla.dueAtKlFormatted).toContain('UTC+8')

    const created = createOpsTicketRecord({
      ticketId: 'tkt-001',
      queue: 'merchant_support',
      tenantId: TENANT_A,
      subject: '域名绑定诊断咨询',
      createdAt: NOW_ISO,
    })
    const claimed = claimOpsTicket(created, {
      staffId: STAFF_A,
      staffDisplayName: 'Ops MY',
      expectedVersion: created.version,
      nowMs: NOW_MS,
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) return

    const replied = replyOpsTicket(claimed.ticket, {
      actorStaffId: STAFF_A,
      actorDisplayName: 'Ops MY',
      replyBody: '已核查 DNS 记录，请确认 CNAME 指向。',
      emailChannelMode: 'configured_ok',
      nowMs: NOW_MS,
    })
    expect(replied.ok).toBe(true)
    if (!replied.ok) return

    const resolved = resolveOpsTicket(replied.ticket, {
      actorStaffId: STAFF_A,
      actorDisplayName: 'Ops MY',
      resolutionSummary: '商户确认域名解析已恢复正常',
      nowMs: NOW_MS,
    })
    expect(resolved.ok).toBe(true)
  })

  it('I1-03: 处置动作（三层自动化暂停/恢复、钱包人工调整）均强制校验原因', () => {
    const baseAutoSnap = createDefaultAutomationSnapshot({ currentRole: 'OPS_RISK' })
    const seededAutoSnap = {
      ...baseAutoSnap,
      tenants: [
        {
          safeKey: 'tnt-a',
          shortRef: 'TNT-A001',
          tenantName: 'Acme Lighting',
          primaryDomain: 'acme.example.com',
          industryCode: 'lighting' as const,
          automationPaused: false,
          eligibility: 'ELIGIBLE' as const,
          blockReasonCode: null,
          originalReceiptSlots: 3,
          cancelledByMerchantSlots: 0,
          historicalConsumedSlots: 1,
          remainingActiveSlots: 2,
        },
      ],
    }

    const pauseBlocked = validateAndExecuteAutomationPause({
      snapshot: seededAutoSnap,
      actorStaffId: STAFF_A,
      actorRole: 'OPS_RISK',
      scope: 'PLATFORM',
      reason: '太短',
      idempotencyKey: 'pause-bad-1',
      nowMs: NOW_MS,
    })
    expect(pauseBlocked.ok).toBe(false)

    const pauseOk = validateAndExecuteAutomationPause({
      snapshot: seededAutoSnap,
      actorStaffId: STAFF_A,
      actorRole: 'OPS_RISK',
      scope: 'INDUSTRY',
      targetKey: 'lighting',
      reason: '照明行业存在异常垃圾询盘峰值，紧急暂停自动发布',
      idempotencyKey: 'pause-ind-1',
      nowMs: NOW_MS,
    })
    expect(pauseOk.ok).toBe(true)
    if (!pauseOk.ok) return

    const sched = validateAndScheduleDelayedResume({
      snapshot: pauseOk.nextSnapshot,
      actorStaffId: STAFF_A,
      actorRole: 'OPS_RISK',
      scope: 'INDUSTRY',
      targetKey: 'lighting',
      selectedTenantSafeKeys: ['tnt-a'],
      effectiveAtInput: '2026-12-21T16:00',
      reason: '风控规则调优完成，预约延时恢复自动化任务',
      idempotencyKey: 'res-ind-1',
      nowMs: NOW_MS,
    })
    expect(sched.ok).toBe(true)
    if (sched.ok) {
      const matured = matureDelayedResumeById({
        snapshot: sched.nextSnapshot,
        actionRef: sched.record.actionRef,
        nowMs: NOW_MS + 6 * 60 * 60 * 1000,
      })
      expect(matured.ok).toBe(true)
      if (matured.ok) {
        const post = completeDelayedResumePostReview({
          snapshot: matured.nextSnapshot,
          actionRef: sched.record.actionRef,
          reviewerStaffId: STAFF_B,
          reviewerRole: 'OPS_SUPER_ADMIN',
          reviewNote: '事后复查无新增风险报警',
          nowMs: NOW_MS + 7 * 60 * 60 * 1000,
        })
        expect(post.ok).toBe(true)
      }

      const cancelled = cancelDelayedResumeSchedule({
        snapshot: sched.nextSnapshot,
        actionRef: sched.record.actionRef,
        actorStaffId: STAFF_B,
        actorRole: 'OPS_SUPER_ADMIN',
        cancelReason: '仍发现异常流量，撤回延时恢复',
        nowMs: NOW_MS + 60_000,
      })
      expect(cancelled.ok).toBe(true)
    }

    const walletSnap = createDefaultWalletMeteringSnapshot({ currentRole: 'OPS_SUPER_ADMIN' })
    const walletBad = validateWalletAdjustmentDraft(
      {
        actorRole: 'OPS_SUPER_ADMIN',
        actionType: 'MANUAL_CREDIT',
        tenantSafeKey: walletSnap.tenants[0]?.safeKey ?? 'tnt-a',
        amountMajor: '50.00',
        quotaCapInput: '',
        originalEntrySafeKey: '',
        externalReferenceId: 'BANK-REF-001',
        reason: '无',
      },
      walletSnap,
    )
    expect(walletBad.ok).toBe(false)

    expect(validateStaffActionReason('ok').ok).toBe(false)
    expect(validateStaffActionReason('人工入账核销工单 #9001').ok).toBe(true)
  })

  it('I1-04..I1-07: 运营导航、三态边界与推荐返利配置校验（I7-05）', () => {
    expect(OPS_NAV.length).toBeGreaterThanOrEqual(6)
    expect(OPS_EXTENDED_SECTIONS.length).toBeGreaterThanOrEqual(5)
    expect(OPS_MODULE_STATUS_MATRIX.length).toBeGreaterThanOrEqual(10)

    expect(parseExplicitOpsViewState('loading')).toBe('loading')
    expect(parseExplicitOpsViewState('empty')).toBe('empty')
    expect(parseExplicitOpsViewState('error')).toBe('error')

    expect(canWriteReferralShareRate('OPS_SUPER_ADMIN')).toBe(true)
    expect(canWriteReferralShareRate('OPS_READONLY')).toBe(false)
    const fd = new FormData()
    fd.set('percent', '25.00')
    fd.set('reason', '季度合作政策调整生效')
    fd.set('effectiveFrom', '2026-12-25T00:00')
    expect(parseShareRateForm(fd).ok).toBe(true)
  })

  it('I1-08: 员工鉴权签名、强制 2FA、双人复核闸门（禁止自审 + 单人延时模式）', async () => {
    const secret = 'test-ops-session-secret-key-material-32bytes'
    const session: OpsStaffSession = {
      staffId: STAFF_A,
      email: 'ops@platform.test',
      role: 'OPS_RISK',
      mfaVerified: true,
      iat: Math.floor(NOW_MS / 1000),
      exp: Math.floor(NOW_MS / 1000) + 3600,
    }
    const token = await signOpsSession(session, secret)
    const verified = await verifyOpsSession(token, secret, Math.floor(NOW_MS / 1000))
    expect(verified?.staffId).toBe(STAFF_A)
    expect(isValidTotpFormat('123456')).toBe(true)
    expect(isValidTotpFormat('12ab')).toBe(false)

    const gateSub = submitReviewGateAction({
      tenantId: TENANT_A,
      actionType: 'SITE_FREEZE',
      riskLevel: 'HIGH',
      reviewMode: 'SECOND_PERSON',
      initiatorStaffId: STAFF_A,
      reason: '收到仿牌钓鱼举报，发起站点冻结复核',
      nowMs: NOW_MS,
    })
    expect(gateSub.ok).toBe(true)
    if (!gateSub.ok) return

    const selfApprove = approveReviewGateAction(gateSub.record, {
      reviewerStaffId: STAFF_A,
      totpCode: '654321',
      expectedTotpCode: '654321',
      reason: '尝试本人复核通过',
      nowMs: NOW_MS + 1000,
    })
    expect(selfApprove.ok).toBe(false)
    if (!selfApprove.ok) expect(selfApprove.errorCode).toBe('self_review_forbidden')

    const secondApprove = approveReviewGateAction(gateSub.record, {
      reviewerStaffId: STAFF_B,
      totpCode: '654321',
      expectedTotpCode: '654321',
      reason: '第二人核实仿牌证据确凿，同意冻结',
      nowMs: NOW_MS + 2000,
    })
    expect(secondApprove.ok).toBe(true)
    if (secondApprove.ok) expect(secondApprove.record.status).toBe('EFFECTIVE')

    const delayed = submitReviewGateAction({
      tenantId: TENANT_A,
      actionType: 'EMERGENCY_OFFLINE',
      riskLevel: 'HIGH',
      reviewMode: 'DELAYED',
      initiatorStaffId: STAFF_A,
      reason: '单人值守发起延时下线并预约事后复查',
      effectiveAt: new Date(NOW_MS + 3600_000).toISOString(),
      nowMs: NOW_MS,
    })
    expect(delayed.ok).toBe(true)
    if (delayed.ok) {
      const matured = matureDelayedReviewGateAction(delayed.record, NOW_MS + 3700_000)
      expect(matured.ok).toBe(true)
      if (matured.ok) expect(matured.record.status).toBe('POST_REVIEW_REQUIRED')
    }
  })

  it('I1-08/KYB: 版本化乐观锁 409 冲突检测与复核', () => {
    const baseSnapshot = {
      caseId: 'kyb-case-1',
      tenantName: 'Acme Corp',
      registrationCountry: 'MY',
      registrationNo: 'REG-100',
      version: 1,
      status: 'IN_REVIEW' as const,
      riskLevel: 'MEDIUM' as const,
      screeningSummary: 'CLEAR',
      uboSummary: 'Alice 100%',
      updatedAtIso: NOW_ISO,
      lastReviewerDisplay: null,
      lastDecisionReason: null,
    }
    const session = createKybReviewSession(baseSnapshot)
    const conflictSession = simulateConcurrentServerKybUpdate(session, {
      uboSummary: 'Alice 60%, Bob 40%',
      riskLevel: 'HIGH',
      updatedAtIso: new Date(NOW_MS + 1000).toISOString(),
    })
    const conflictResult = submitKybVersionedDecision(conflictSession, {
      decision: 'APPROVED',
      decisionReason: '初审材料齐全拟通过',
      reviewerStaffId: STAFF_A,
      expectedVersion: baseSnapshot.version,
      latestServerSnapshot: conflictSession.serverSnapshot,
      nowMs: NOW_MS,
    })
    expect(conflictResult.ok).toBe(false)
    if (!conflictResult.ok) {
      expect(conflictResult.status).toBe(409)
      expect(conflictResult.conflict?.changedFields.length).toBeGreaterThanOrEqual(1)
    }
    expect(KYB_REVIEW_DECISIONS).toEqual(['APPROVE', 'REQUEST_MORE_INFO', 'REJECT'])
  })

  it('I1-09: 默认看不到商户数据，JIT 临时只读授权、越权拦截与紧急终止', () => {
    const initial = createInitialJitAccessSession({ tenantId: TENANT_A, ticketId: 'TKT-101' })
    const denied = readJitTenantSummary(initial, {
      requestedScope: 'inquiries',
      readerStaffId: STAFF_A,
      nowMs: NOW_MS,
    })
    expect(denied.ok).toBe(false)

    const requested = submitJitAccessRequest(initial, {
      scope: 'inquiries',
      durationMinutes: 15,
      reviewMode: 'SECOND_PERSON',
      initiatorStaffId: STAFF_A,
      reason: '核查工单关联的询盘投递状态',
      nowMs: NOW_MS,
    })
    expect(requested.ok).toBe(true)
    if (!requested.ok) return

    const approved = approveJitAccessRequest(requested.session, {
      reviewerStaffId: STAFF_B,
      totpCode: '222333',
      expectedTotpCode: '222333',
      reason: '第二人确认工单号有效，批准 15 分钟只读',
      nowMs: NOW_MS + 1000,
    })
    expect(approved.ok).toBe(true)
    if (!approved.ok) return

    const scopeBlocked = readJitTenantSummary(approved.session, {
      requestedScope: 'kyb_documents',
      readerStaffId: STAFF_A,
      nowMs: NOW_MS + 2000,
    })
    expect(scopeBlocked.ok).toBe(false)

    const okRead = readJitTenantSummary(approved.session, {
      requestedScope: 'inquiries',
      readerStaffId: STAFF_A,
      nowMs: NOW_MS + 2000,
    })
    expect(okRead.ok).toBe(true)

    const stopped = emergencyStopJitAccess(approved.session, {
      stoppedByStaffId: STAFF_B,
      reason: '核查完毕，立即收回临时只读权限',
      nowMs: NOW_MS + 3000,
    })
    expect(stopped.ok).toBe(true)
    if (stopped.ok) expect(stopped.session.state).toBe('STOP')
  })
})

describe('M-I2 信任与安全验收（I2-01..I2-08）', () => {
  it('I2-01..I2-03: 可接受使用政策、举报来源、四级处置与页脚举报分诊', () => {
    expect(ENFORCEMENT_POLICY_CODES.length).toBeGreaterThanOrEqual(5)
    expect(REPORT_SOURCES).toContain('SITE_FOOTER')
    expect(REPORT_SOURCES).toContain('PRE_PUBLISH_SCAN')
    expect(ENFORCEMENT_ACTION_KINDS).toEqual(['WARNING', 'PAGE_TAKEDOWN', 'SITE_FREEZE', 'SERVICE_TERMINATION'])

    const snap = createDefaultEnforcementSnapshot({ currentRole: 'OPS_RISK' })
    const firstReport = snap.queueItems[0]
    const firstTenant = snap.tenants[0]
    if (firstReport && firstTenant) {
      const triaged = triageReportQueueItemToTenant({
        snapshot: snap,
        actorRole: 'OPS_RISK',
        queueItemSafeKey: firstReport.safeKey,
        tenantSafeKey: firstTenant.safeKey,
        nowMs: NOW_MS,
      })
      expect(triaged.ok).toBe(true)

      const firstPolicyCode = ENFORCEMENT_POLICY_CODES[0]
      expect(firstPolicyCode).toBeDefined()
      if (!firstPolicyCode) return

      const warningRes = validateAndSubmitEnforcementAction({
        snapshot: snap,
        actorStaffId: STAFF_A,
        actorRole: 'OPS_RISK',
        tenantSafeKey: firstTenant.safeKey,
        kind: 'WARNING',
        policyCode: firstPolicyCode,
        targetPagePath: '/products/demo',
        merchantNotice: '您的页面触发了合规提示，请在 48 小时内完成自查并整改。',
        internalReason: '核实页脚举报，首次发出合规警告并留痕',
        nowMs: NOW_MS,
      })
      expect(warningRes.ok).toBe(true)
    }
  })

  it('I2-04: 侵权下架、反通知登记与最终裁决完整闭环', () => {
    const snap = createDefaultNoticeAuthoritySnapshot({ currentRole: 'OPS_RISK' })
    const pendingNotice = snap.notices.find((n) => n.stage === 'pending_evidence') ?? snap.notices[0]
    expect(pendingNotice).toBeDefined()
    if (!pendingNotice) return

    const takedown = applyInfringementTakedown(snap, {
      noticeId: pendingNotice.noticeId,
      takedownSummary: '已依法下架被投诉的商品图片及描述页面',
      reason: '权利人提交有效著作权证明材料',
      actorStaffId: STAFF_A,
      actorRole: 'OPS_RISK',
      nowMs: NOW_MS,
    })
    expect(takedown.ok).toBe(true)
    if (!takedown.ok) return

    const counter = submitCounterNotice(takedown.snapshot, {
      originalNoticeId: pendingNotice.noticeId,
      expectedTenantCode: pendingNotice.tenantCode,
      expectedCaseCode: pendingNotice.caseCode,
      respondentStatementSummary: '我方拥有原始拍摄素材与授权文件，依法提交反通知申请恢复。',
      actorStaffId: STAFF_A,
      actorRole: 'OPS_RISK',
      nowMs: NOW_MS + 3600_000,
    })
    expect(counter.ok).toBe(true)
    if (!counter.ok) return

    const decided = recordInfringementFinalDecision(counter.snapshot, {
      noticeId: pendingNotice.noticeId,
      outcome: 'restore_listing',
      decisionSummary: '经核验反通知授权链完整，予以恢复上线并归档。',
      actorStaffId: STAFF_B,
      actorRole: 'OPS_RISK',
      nowMs: NOW_MS + 7200_000,
    })
    expect(decided.ok).toBe(true)
  })

  it('I2-05: 制裁与高风险筛查阻断未核验通过', () => {
    expect(
      isHighRiskApproveBlocked(
        {
          riskLevel: 'high',
          screeningSummary: {
            screeningProviderConnected: false,
            hitSummary: 'SANCTIONS_HIT',
            lastScreenedAtUtc8: '2026-12-21 12:00 UTC+8',
          },
        },
        true,
      ),
    ).toBe(true)
    expect(
      isHighRiskApproveBlocked(
        {
          riskLevel: 'high',
          screeningSummary: {
            screeningProviderConnected: true,
            hitSummary: 'CLEAR',
            lastScreenedAtUtc8: '2026-12-21 12:00 UTC+8',
          },
        },
        false,
      ),
    ).toBe(true)
  })

  it('I2-06: 申诉复核严格执行原处置人回避与证据 JIT 门禁', () => {
    const appeal: AppealCaseRecord = {
      appealId: 'apl-001',
      tenantId: TENANT_A,
      tenantDisplayName: 'Acme Lighting',
      siteHostname: 'acme.example.com',
      status: 'PENDING_REVIEW',
      submittedAt: NOW_ISO,
      appealText: '已下架涉事图片并提交授权证明。',
      appealQuotaExhausted: false,
      originalEnforcement: {
        enforcementId: 'enf-001',
        actionType: 'SITE_FREEZE',
        policyCode: 'COUNTERFEIT',
        decidedByStaffId: STAFF_A,
        decidedByDisplayName: 'Enforcer A',
        decidedAt: NOW_ISO,
        summary: '站点涉嫌仿牌被冻结。',
      },
      evidenceItems: [
        {
          evidenceId: 'ev-1',
          title: '授权书扫描件',
          kind: 'AUTHORIZATION',
          digestRef: 'sha256-demo',
          submittedAt: NOW_ISO,
          indexSummary: '品牌方出具的授权文件',
          bodyText: '授权内容正文（受 JIT 门禁保护）',
        },
      ],
      decision: null,
      restoreReceipt: null,
    }

    expect(canReviewerDecideAppeal(appeal, STAFF_A).allowed).toBe(false)
    expect(canReviewerDecideAppeal(appeal, STAFF_B).allowed).toBe(true)

    const selfDecide = decideAppealCase(appeal, {
      reviewerStaffId: STAFF_A,
      verdict: 'UPHOLD',
      reviewNote: '尝试原处置人自己复核申诉案件',
      totpCode: '111222',
      expectedTotpCode: '111222',
      nowMs: NOW_MS,
    })
    expect(selfDecide.ok).toBe(false)

    const noJit = evaluateEvidenceBodyAccess({
      appealCase: appeal,
      currentStaffId: STAFF_B,
      jitGrant: null,
      nowMs: NOW_MS,
    })
    expect(noJit.allowed).toBe(false)

    const otherTenantJit = evaluateEvidenceBodyAccess({
      appealCase: appeal,
      currentStaffId: STAFF_B,
      jitGrant: {
        staffActionId: 'sa-1',
        auditRef: 'AUD-1',
        tenantId: TENANT_B,
        granteeStaffId: STAFF_B,
        scope: 'APPEAL_EVIDENCE',
        status: 'ACTIVE',
        expiresAt: new Date(NOW_MS + 900_000).toISOString(),
      },
      nowMs: NOW_MS,
    })
    expect(otherTenantJit.allowed).toBe(false)
    if (!otherTenantJit.allowed) expect(otherTenantJit.denyCode).toBe('tenant_mismatch')
  })

  it('I2-07: 拒付/滥用指标证据清单诊断与截止锁', () => {
    const diag = diagnoseChargebackEvidenceChecklist(
      [
        {
          evidenceType: 'proforma_invoice',
          status: 'READY',
          documentRef: 'PI-01',
          summary: '已上传形式发票',
          updatedAtUtc8: '2026-12-21 12:00 UTC+8',
        },
        {
          evidenceType: 'communication_log',
          status: 'MISSING',
          documentRef: null,
          summary: null,
          updatedAtUtc8: null,
        },
        {
          evidenceType: 'delivery_receipt',
          status: 'MISSING',
          documentRef: null,
          summary: null,
          updatedAtUtc8: null,
        },
      ],
      chargebackZh,
    )
    expect(diag.allReady).toBe(false)
    expect(diag.missingTypes).toEqual(['communication_log', 'delivery_receipt'])
    expect(isCaseSubmissionLocked({ evidenceDeadlineMs: NOW_MS - 1000, status: 'EVIDENCE_INCOMPLETE' }, NOW_MS)).toBe(true)
  })

  it('I2-08: 官方来函核验、受限披露与屏蔽商户审计导出', () => {
    const snap = createDefaultNoticeAuthoritySnapshot({ currentRole: 'OPS_RISK' })
    const letter = snap.authorityLetters.find((l) => l.status === 'pending_verification') ?? snap.authorityLetters[0]
    expect(letter).toBeDefined()
    if (!letter) return

    const verified = verifyAuthorityLetterSourceAndScope(snap, {
      letterId: letter.letterId,
      sourceAuthentic: true,
      jurisdictionValid: true,
      approvedMinimalScopes: ['ACCOUNT_BASIC', 'ORDER_METADATA'],
      verificationNote: '经法务核验文书真伪与管辖权无误，批准最小范围披露。',
      actorStaffId: STAFF_A,
      actorRole: 'OPS_RISK',
      nowMs: NOW_MS,
    })
    expect(verified.ok).toBe(true)
    if (!verified.ok) return

    const disclosed = executeAuthorityDisclosure(verified.snapshot, {
      letterId: letter.letterId,
      caseRegistrationNo: 'REG-MY-2026-009',
      disclosedScopes: ['ACCOUNT_BASIC', 'ORDER_METADATA'],
      handlingSummary: '已完成最小化受限披露并归档。',
      reason: '执行官方监管来函最小化受限披露',
      confidential: true,
      actorStaffId: STAFF_A,
      actorRole: 'OPS_SUPER_ADMIN',
      reviewerStaffId: STAFF_B,
      nowMs: NOW_MS + 1000,
    })
    expect(disclosed.ok).toBe(true)
    if (!disclosed.ok) return

    const shieldedEntries = disclosed.snapshot.auditEntries.filter((e) => isShieldedFromMerchantAudit(e))
    expect(shieldedEntries.length).toBeGreaterThan(0)
    const merchantView = projectMerchantVisibleAuditEntries(disclosed.snapshot.auditEntries, letter.tenantCode)
    expect(merchantView.every((m) => !m.actionType.includes('AUTHORITY'))).toBe(true)
  })
})

describe('M-I5 合规运营验收（I5-01..I5-10, I5-12..I5-15）', () => {
  it('I5-01..I5-02, I5-07, I5-09, I5-12: 数据地图、跨境司法辖区与条款版本登记簿', () => {
    const snap = createDefaultComplianceRegistrySnapshot({ currentRole: 'OPS_SUPER_ADMIN', nowMs: NOW_MS })
    expect(snap.dataMapActivities.length).toBeGreaterThan(0)
    expect(JURISDICTION_CODES).toEqual(['MY', 'SG', 'EU', 'US', 'GLOBAL'])
    expect(JURISDICTION_CODES).not.toContain('CN')
    expect(POLICY_DOCUMENT_TYPES).toEqual(['TERMS_OF_SERVICE', 'PRIVACY_POLICY', 'DPA_ADDENDUM', 'CONSENT_PREFERENCES'])

    const added = upsertDataMapActivity(snap, {
      activityName: '买家询盘联系邮箱处理',
      processingPurpose: '商户站内询盘投递与跟进',
      lawfulBasis: 'CONTRACT_PERFORMANCE',
      storageJurisdiction: 'SG',
      storageLocation: 'ap-southeast-1',
      recipientCategory: 'INTERNAL_CORE',
      retentionPeriod: '365 days',
      reason: '补齐数据处理活动登记簿基线项',
      operatorStaffId: STAFF_A,
      operatorRole: 'OPS_SUPER_ADMIN',
      idempotencyKey: 'map-add-001',
      nowMs: NOW_MS,
    })
    expect(added.ok).toBe(true)
    if (added.ok) {
      expect(added.snapshot.auditLog.length).toBeGreaterThan(snap.auditLog.length)
    }
  })

  it('I5-03: 子处理方变更 30 天提前公告硬门禁', () => {
    expect(SUBPROCESSOR_MIN_NOTICE_DAYS).toBe(30)
    expect(computeSubprocessorNoticeLeadDays(NOW_ISO, '2026-12-30')).toBeLessThan(30)
    expect(computeSubprocessorNoticeLeadDays(NOW_ISO, '2027-02-01')).toBeGreaterThanOrEqual(30)

    const snap = createDefaultComplianceRegistrySnapshot({ currentRole: 'OPS_SUPER_ADMIN', nowMs: NOW_MS })
    const blocked = submitSubprocessorNoticeOrDraft(snap, {
      vendorName: 'Example Cloud Mail',
      serviceScope: '事务邮件投递',
      jurisdiction: 'SG',
      plannedEffectiveDate: '2026-12-30',
      intent: 'PUBLISH_NOTICE',
      reason: '尝试不足 30 天直接公告子处理方',
      operatorStaffId: STAFF_A,
      operatorRole: 'OPS_SUPER_ADMIN',
      idempotencyKey: 'sub-bad-001',
      nowMs: NOW_MS,
    })
    expect(blocked.ok).toBe(false)
  })

  it('I5-04: DSAR 四类处置、30 天法定计时与身份核验硬门禁', () => {
    expect(DSAR_STATUTORY_REPLY_DAYS).toBe(30)
    const snap = createDefaultDsarWorkflowSnapshot({ currentRole: 'OPS_SUPER_ADMIN', nowMs: NOW_MS })
    const kinds = new Set(snap.cases.map((c) => c.requestKind))
    expect(kinds.has('access')).toBe(true)
    expect(kinds.has('portability')).toBe(true)
    expect(kinds.has('rectification')).toBe(true)
    expect(kinds.has('erasure')).toBe(true)

    const sample = snap.cases[0]
    expect(sample).toBeDefined()
    if (!sample) return
    const countdown = computeDsarStatutoryCountdown(sample, NOW_MS)
    expect(countdown.deadlineUtc8).toContain('UTC+8')

    const unverifiedCase = {
      ...sample,
      verification: {
        identityVerified: false,
        identityProofRef: null,
        tenantScopeVerified: false,
        lockedTenantRef: null,
      },
    }
    const gate = evaluateDsarVerificationGate(unverifiedCase)
    expect(gate.allowed).toBe(false)

    const preflightBlocked = preflightDsarWriteAction(
      unverifiedCase,
      'generate_bundle',
      {
        ticketRef: 'DSAR-1001',
        auditReason: '尝试未完成身份核验即导出数据包',
        totpCode: '123456',
      },
      true,
    )
    expect(preflightBlocked.ok).toBe(false)

    const verifiedCase = updateDsarCaseVerification(unverifiedCase, {
      identityVerified: true,
      identityProofRef: 'PRF-2026-01',
    })
    expect(verifiedCase.verification.identityVerified).toBe(true)
  })

  it('I5-05..I5-06, I5-10: DPO/泄露响应联系人校验与马来西亚税务配置财务审批门禁', () => {
    expect(COMPLIANCE_CONTACT_ROLES).toEqual(['DPO', 'SECURITY_RESPONSE', 'LEGAL_COMPLIANCE'])
    const snap = createDefaultComplianceRegistrySnapshot({ currentRole: 'OPS_SUPER_ADMIN', nowMs: NOW_MS })
    expect(validateComplianceContactDraft(snap.complianceContacts, 'DPO', 'not-an-email', '24 小时内响应').ok).toBe(false)

    const updated = updateComplianceContactByRole(snap, {
      role: 'DPO',
      email: 'dpo@platform.example',
      responseNote: '24 小时内响应',
      reason: '更新数据保护官对外联系邮箱',
      operatorStaffId: STAFF_A,
      operatorRole: 'OPS_SUPER_ADMIN',
      idempotencyKey: 'cnt-dpo-001',
      nowMs: NOW_MS,
    })
    expect(updated.ok).toBe(true)

    const taxDraft = snap.taxConfigs.find((t) => t.status === 'DRAFT_PENDING_FINANCE') ?? snap.taxConfigs[0]
    if (taxDraft && taxDraft.status === 'DRAFT_PENDING_FINANCE') {
      const approved = approveTaxConfigByFinance(snap, {
        targetSafeKey: taxDraft.safeKey,
        reason: '财务复核马来西亚公司开票税率无误',
        operatorStaffId: STAFF_B,
        operatorRole: 'FINANCE_OPS',
        idempotencyKey: 'tax-approve-001',
        nowMs: NOW_MS,
      })
      expect(approved.ok).toBe(true)
      if (approved.ok) {
        const enabled = enableTaxInvoicingConfig(approved.snapshot, {
          targetSafeKey: taxDraft.safeKey,
          reason: '正式启用马来西亚税率配置',
          operatorStaffId: STAFF_B,
          operatorRole: 'OPS_SUPER_ADMIN',
          idempotencyKey: 'tax-enable-001',
          nowMs: NOW_MS + 1000,
        })
        expect(enabled.ok).toBe(true)
      }
    }
  })

  it('I5-08: 停用租户五子系统清理与法律保留互斥硬拦截', () => {
    expect(OFFBOARD_SUBSYSTEM_KEYS).toEqual(['database', 'object_storage', 'cdn_cache', 'social_grants', 'mail_queue'])

    const heldWorkflow: TenantOffboardWorkflowItem = {
      safeKey: 'ofb-hold',
      workflowShortRef: 'OFB-001',
      tenantShortRef: 'TNT-A001',
      lookupId: TENANT_A,
      merchantName: 'Held Corp',
      primaryDomain: 'held.example.com',
      deactivatedAtUtc8: '2026-12-21 12:00 UTC+8',
      coolingOffCompleted: true,
      legalHoldActive: true,
      legalHoldCaseRef: 'LH-2026-01',
      legalHoldReason: '执法协查未结案',
      cdnConfigured: true,
      subsystems: OFFBOARD_SUBSYSTEM_KEYS.map((key) => ({
        key,
        status: 'pending' as const,
        updatedAtUtc8: null,
        failureDetail: null,
      })),
      overallStatus: 'legal_hold_blocked',
      completionReceipt: null,
    }
    expect(evaluateLegalHoldGuard(heldWorkflow).allowed).toBe(false)
    expect(
      deriveOverallOffboardStatus({
        legalHoldActive: true,
        cdnConfigured: true,
        subsystems: heldWorkflow.subsystems,
      }),
    ).toBe('legal_hold_blocked')

    const req = validateOffboardExecutionRequest({
      workflow: heldWorkflow,
      mode: 'INITIAL_PURGE',
      canWrite: true,
      actorRole: 'OPS_SUPER_ADMIN',
      ticketRef: 'OFB-1001',
      reason: '尝试清理处于法律保留中的租户',
      otpCode: '123456',
      idempotencyKey: 'idem-hold-1',
    })
    expect(req.ok).toBe(false)
  })
})

describe('跨租户隔离、不可篡改审计日志与双语文案完整性门禁', () => {
  it('关键写操作强制写入审计日志、幂等去重、高危提级与跨租户查询隔离', async () => {
    const adapter = createInMemoryStaffActionAuditAdapter({ now: () => NOW_MS })
    const deps = { adapter, now: () => NOW_MS }

    expect(classifyStaffActionRiskLevel('TENANT_FREEZE')).toBe('HIGH')
    expect(classifyStaffActionRiskLevel('AUTHORITY_DISCLOSURE')).toBe('HIGH')

    const first = await submitStaffAction(deps, {
      staffId: STAFF_A,
      actionType: 'TENANT_FREEZE',
      tenantId: TENANT_A,
      targetType: 'tenant',
      targetId: TENANT_A,
      reason: '仿牌钓鱼投诉核实冻结租户 A',
      idempotencyKey: 'accept-idem-001',
      riskLevel: 'NORMAL',
    })
    expect(first.staffAction.riskLevel).toBe('HIGH')
    expect(first.deduplicated).toBe(false)

    const dup = await submitStaffAction(deps, {
      staffId: STAFF_A,
      actionType: 'TENANT_FREEZE',
      tenantId: TENANT_A,
      targetType: 'tenant',
      targetId: TENANT_A,
      reason: '仿牌钓鱼投诉核实冻结租户 A',
      idempotencyKey: 'accept-idem-001',
    })
    expect(dup.deduplicated).toBe(true)

    const tenantBLogs = await queryStaffAuditLogs(deps, { staffId: STAFF_A, tenantId: TENANT_B })
    expect(tenantBLogs.items).toHaveLength(0)

    const tenantALogs = await queryStaffAuditLogs(deps, { staffId: STAFF_A, tenantId: TENANT_A })
    expect(tenantALogs.items).toHaveLength(1)
    expect(tenantALogs.items[0]?.actionType).toBe('TENANT_FREEZE')
  })

  it('apps/ops 全部中英文文案 JSON 键完全对称且无空值', () => {
    const files = collectJsonFiles(OPS_SRC_DIR)
    const pairs: Array<[string, string]> = []
    for (const f of files) {
      if (f.endsWith('messages.en.json')) pairs.push([f, f.replace('messages.en.json', 'messages.zh-CN.json')])
      else if (f.endsWith(`${path.sep}en.json`)) pairs.push([f, f.replace(`${path.sep}en.json`, `${path.sep}zh-CN.json`)])
      else if (f.endsWith('.en.json')) pairs.push([f, f.replace('.en.json', '.zh-CN.json')])
    }
    expect(pairs.length).toBeGreaterThanOrEqual(20)

    for (const [enPath, zhPath] of pairs) {
      expect(fs.existsSync(zhPath), `missing ${zhPath}`).toBe(true)
      const enFlat = flattenJson(JSON.parse(fs.readFileSync(enPath, 'utf8')) as Record<string, unknown>)
      const zhFlat = flattenJson(JSON.parse(fs.readFileSync(zhPath, 'utf8')) as Record<string, unknown>)
      const enKeys = Object.keys(enFlat).sort()
      const zhKeys = Object.keys(zhFlat).sort()
      expect(zhKeys, `key mismatch in ${enPath}`).toEqual(enKeys)
      for (const k of enKeys) {
        expect(typeof enFlat[k] === 'string' && (enFlat[k] as string).trim().length > 0, `empty en key ${k}`).toBe(true)
        expect(typeof zhFlat[k] === 'string' && (zhFlat[k] as string).trim().length > 0, `empty zh key ${k}`).toBe(true)
      }
    }
  })
})
