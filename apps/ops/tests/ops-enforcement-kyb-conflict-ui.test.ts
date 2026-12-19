// @vitest-environment happy-dom
// OPS-ENFORCEMENT-KYB-CONFLICT-UI 独立验收测试（J2-03 测试先行）：
// 1. UI-OP-06 四级渐进违规处置状态机：L1 警告提醒 / L2 功能限流与页面下线 / L3 站点暂停冻结 / L4 账号封禁与终止服务；
//    强制必选结构化 policy_code 与去首尾空白 >= 10 字符商户通知说明；L3/L4 高影响动作强制进入 <ReviewGate> 双人复核/延时闸门（禁止自审与直通）；
//    生效后产出吉隆坡 UTC+8 结构化处置审计回执（含 14 天一次性申诉截止时刻，商户可见文本零内部 UUID / 员工号 / 审计号泄漏）；
// 2. UI-OP-03 企业验证乐观锁 409 版本冲突消解器：携带 expectedVersion 提交复核决定，命中 HTTP 409 / 版本不一致时阻断盲目覆盖，
//    并排对比复核员本地旧版草稿快照与服务端最新版本（UTC+8 更新时刻、复核人/状态及变更字段明细），强制点击“按最新版本重新复核”重载重审；
// 3. moderation-audit.tsx 无损挂载、中英双语键集 100% 对称零混排、Tokens v2 零硬编码 hex 色值、全交互控件 min-h-11（>=44px）。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AbuseEnforcementPanel } from '@/components/enforcement/abuse-enforcement-panel'
import {
  computeKybVersionDiff,
  containsRawInternalIdentifier,
  createKybReviewSession,
  ENFORCEMENT_LEVELS,
  ENFORCEMENT_POLICY_CODES,
  finalizeEnforcementViaReviewGate,
  getEnforcementLevelMeta,
  isValidMerchantNotice,
  isValidPolicyCode,
  KYB_DECISIONS,
  type KybCaseVersionSnapshot,
  MIN_MERCHANT_NOTICE_LENGTH,
  reloadLatestKybVersionForReReview,
  revokeEnforcementViaReviewGate,
  sanitizeMerchantFacingCopy,
  simulateConcurrentServerKybUpdate,
  submitEnforcementDecision,
  submitKybVersionedDecision,
} from '@/components/enforcement/enforcement-kyb-model'
import { KybConflictResolverPanel } from '@/components/enforcement/kyb-conflict-resolver-panel'
import enOpsMessages from '@/components/messages/en.json'
import zhOpsMessages from '@/components/messages/zh-CN.json'
import { OpsConsoleWorkbench } from '@/components/ops-workbench'
import { approveReviewGateAction, revokeReviewGateAction } from '@/components/review-gate/review-gate-model'
import { KybWorkbench, TrustSafetyWorkbench } from '@/components/workbench/moderation-audit'

const here = dirname(fileURLToPath(import.meta.url))
const ENFORCEMENT_DIR = join(here, '../src/components/enforcement')
const MODERATION_AUDIT_FILE = join(here, '../src/components/workbench/moderation-audit.tsx')

const STAFF_INITIATOR = 'e1000000-0000-4000-8000-000000000011'
const STAFF_REVIEWER = 'e1000000-0000-4000-8000-000000000022'
const TENANT_UUID = 'a1000000-0000-4000-8000-000000000099'
const REPORT_UUID = 'b2000000-0000-4000-8000-000000000088'
const FIXED_NOW_MS = Date.parse('2026-12-15T06:00:00.000Z') // 2026-12-15 14:00:00 UTC+8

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

function buildSampleKybSnapshot(overrides: Partial<KybCaseVersionSnapshot> = {}): KybCaseVersionSnapshot {
  return {
    caseId: 'kyb-case-2026-08',
    tenantName: 'Penang Precision Industrial Sdn Bhd',
    registrationCountry: 'MY',
    registrationNo: '202401008899',
    version: 2,
    status: 'IN_REVIEW',
    riskLevel: 'MEDIUM',
    screeningSummary: 'Clear on primary entity; awaiting beneficial owner birth-year confirmation',
    uboSummary: '2 beneficial owners declared (60% / 40%)',
    updatedAtIso: '2026-12-15T05:00:00.000Z', // 2026-12-15 13:00:00 UTC+8
    lastReviewerDisplay: 'Lin Ops',
    lastDecisionReason: 'Initial exception triage queued',
    ...overrides,
  }
}

describe('OPS-ENFORCEMENT-KYB-CONFLICT-UI · 4 级违规处置纯状态机、复核闸门与 UTC+8 脱敏回执', () => {
  it('覆盖 L1-L4 渐进等级元数据、强制 policy_code 必选与 >=10 字商户说明校验', () => {
    expect(ENFORCEMENT_LEVELS).toEqual(['L1_WARNING', 'L2_THROTTLE', 'L3_SUSPEND', 'L4_BAN'])
    expect(ENFORCEMENT_POLICY_CODES).toEqual([
      'COUNTERFEIT',
      'PROHIBITED_GOODS',
      'EXPORT_CONTROLLED',
      'FRAUD',
      'COPYRIGHT',
      'TRADEMARK',
      'IMPERSONATION',
      'OTHER',
    ])
    expect(MIN_MERCHANT_NOTICE_LENGTH).toBe(10)

    expect(getEnforcementLevelMeta('L1_WARNING')).toMatchObject({
      order: 1,
      dbKind: 'WARNING',
      riskLevel: 'NORMAL',
      requiresReviewGate: false,
    })
    expect(getEnforcementLevelMeta('L2_THROTTLE')).toMatchObject({
      order: 2,
      dbKind: 'PAGE_TAKEDOWN',
      riskLevel: 'NORMAL',
      requiresReviewGate: false,
    })
    expect(getEnforcementLevelMeta('L3_SUSPEND')).toMatchObject({
      order: 3,
      dbKind: 'SITE_FREEZE',
      reviewGateActionType: 'SITE_FREEZE',
      riskLevel: 'HIGH',
      requiresReviewGate: true,
    })
    expect(getEnforcementLevelMeta('L4_BAN')).toMatchObject({
      order: 4,
      dbKind: 'SERVICE_TERMINATION',
      reviewGateActionType: 'TENANT_FREEZE',
      riskLevel: 'HIGH',
      requiresReviewGate: true,
    })

    // 1. 缺少目标租户被拒
    expect(
      submitEnforcementDecision({
        tenantTarget: '   ',
        level: 'L1_WARNING',
        policyCode: 'COPYRIGHT',
        merchantNotice: '请于 48 小时内替换未获授权的产品展示实拍图并提交整改凭证。',
        initiatorStaffId: STAFF_INITIATOR,
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ ok: false, errorCode: 'tenant_target_required' })

    // 2. 缺少或非法 policy_code 被拒
    for (const badCode of ['', '   ', 'UNKNOWN_CLAUSE']) {
      expect(isValidPolicyCode(badCode)).toBe(false)
      expect(
        submitEnforcementDecision({
          tenantTarget: TENANT_UUID,
          level: 'L1_WARNING',
          policyCode: badCode,
          merchantNotice: '请于 48 小时内替换未获授权的产品展示实拍图并提交整改凭证。',
          initiatorStaffId: STAFF_INITIATOR,
          nowMs: FIXED_NOW_MS,
        }),
      ).toEqual({ ok: false, errorCode: 'policy_code_required' })
    }

    // 3. 商户通知去首尾空白后不足 10 字符严格拒绝
    for (const shortNotice of ['', '   ', '请立即整改违规页', '   123456789   ']) {
      expect(isValidMerchantNotice(shortNotice)).toBe(false)
      expect(
        submitEnforcementDecision({
          tenantTarget: TENANT_UUID,
          level: 'L2_THROTTLE',
          policyCode: 'TRADEMARK',
          merchantNotice: shortNotice,
          initiatorStaffId: STAFF_INITIATOR,
          nowMs: FIXED_NOW_MS,
        }),
      ).toEqual({ ok: false, errorCode: 'merchant_notice_too_short' })
    }
  })

  it('L1/L2 即时生效并产出 UTC+8 回执（含 14 天申诉窗口且商户可见副本零内部 ID 泄漏）', () => {
    const rawNoticeWithAccidentalInternalIds = `商品详情页使用未授权商标素材（内部单号 ${REPORT_UUID} / 处理员工 staff-9988aabbcc / 审计 AUD-20261215-0042），现已下线该产品页并限制批量发布。`
    expect(containsRawInternalIdentifier(rawNoticeWithAccidentalInternalIds)).toBe(true)
    const cleaned = sanitizeMerchantFacingCopy(rawNoticeWithAccidentalInternalIds)
    expect(containsRawInternalIdentifier(cleaned)).toBe(false)

    const l2Res = submitEnforcementDecision({
      id: 'enf-001',
      receiptRef: 'ENF-20261215-0001',
      auditRef: 'AUD-20261215-0001',
      tenantTarget: TENANT_UUID,
      tenantDisplayName: 'Penang Precision Industrial Sdn Bhd',
      reportId: REPORT_UUID,
      pageTarget: '/products/high-bay-led-200w',
      level: 'L2_THROTTLE',
      policyCode: 'TRADEMARK',
      merchantNotice: rawNoticeWithAccidentalInternalIds,
      initiatorStaffId: STAFF_INITIATOR,
      initiatorDisplayName: '王安全',
      locale: 'zh-CN',
      nowMs: FIXED_NOW_MS,
    })

    expect(l2Res.ok).toBe(true)
    if (!l2Res.ok) throw new Error('expected L2 enforcement ok')
    expect(l2Res.record.status).toBe('EFFECTIVE')
    expect(l2Res.record.requiresReviewGate).toBe(false)
    expect(l2Res.record.receipt).not.toBeNull()

    const receipt = l2Res.record.receipt
    if (!receipt) throw new Error('expected receipt')
    expect(receipt.receiptRef).toBe('ENF-20261215-0001')
    expect(receipt.decidedAtUtc8).toBe('2026-12-15 14:00:00 UTC+8')
    expect(receipt.effectiveAtUtc8).toBe('2026-12-15 14:00:00 UTC+8')
    expect(receipt.appealEligibleOnce).toBe(true)
    expect(receipt.appealDeadlineUtc8).toBe('2026-12-29 14:00:00 UTC+8')
    expect(containsRawInternalIdentifier(receipt.merchantFacingNotice)).toBe(false)
    expect(receipt.merchantFacingNotice).not.toContain(TENANT_UUID)
    expect(receipt.merchantFacingNotice).not.toContain(REPORT_UUID)
    expect(receipt.merchantFacingNotice).not.toContain(STAFF_INITIATOR)
    expect(receipt.merchantFacingNotice).not.toContain('AUD-20261215-0001')
  })

  it('L3/L4 高影响处置强制进入 ReviewGate（拒绝 NONE 直通与发起人自审，第二人复核批准后生效，撤销则终止）', () => {
    // 1. 尝试显式绕过复核（reviewMode: NONE）必须被拒绝
    const directNoneAttempt = submitEnforcementDecision({
      tenantTarget: TENANT_UUID,
      level: 'L3_SUSPEND',
      policyCode: 'COUNTERFEIT',
      merchantNotice: '经权利人举证核实存在多款仿牌灯具商品，现申请暂停站点公开访问。',
      initiatorStaffId: STAFF_INITIATOR,
      reviewMode: 'NONE',
      nowMs: FIXED_NOW_MS,
    })
    expect(directNoneAttempt).toEqual({ ok: false, errorCode: 'review_gate_required' })

    // 2. 正常提交 L4_BAN -> 进入 AWAITING_REVIEW_GATE，未生效且无回执
    const l4Staged = submitEnforcementDecision({
      id: 'enf-l4-01',
      receiptRef: 'ENF-20261215-0008',
      auditRef: 'AUD-20261215-0008',
      tenantTarget: TENANT_UUID,
      tenantDisplayName: 'Penang Precision Industrial Sdn Bhd',
      level: 'L4_BAN',
      policyCode: 'FRAUD',
      merchantNotice: '核实存在恶意欺诈收款与伪造出口检验报告行为，终止平台账号服务。',
      initiatorStaffId: STAFF_INITIATOR,
      initiatorDisplayName: '王安全',
      nowMs: FIXED_NOW_MS,
    })
    expect(l4Staged.ok).toBe(true)
    if (!l4Staged.ok) throw new Error('expected L4 staged ok')
    expect(l4Staged.record.status).toBe('AWAITING_REVIEW_GATE')
    expect(l4Staged.record.receipt).toBeNull()
    expect(l4Staged.record.reviewGateRecord?.status).toBe('PENDING_REVIEW')
    expect(l4Staged.record.reviewGateRecord?.siteRemainsOnline).toBe(true)

    const gateRec = l4Staged.record.reviewGateRecord
    if (!gateRec) throw new Error('expected reviewGateRecord')

    // 3. 即使伪造发起人自己审批的 gate 记录，finalizeEnforcementViaReviewGate 亦严格拦截自审
    const forgedSelfGate = {
      ...gateRec,
      status: 'EFFECTIVE' as const,
      reviewerStaffId: STAFF_INITIATOR,
      effectiveAt: new Date(FIXED_NOW_MS + 60_000).toISOString(),
    }
    expect(finalizeEnforcementViaReviewGate(l4Staged.record, forgedSelfGate)).toEqual({
      ok: false,
      errorCode: 'self_review_forbidden',
    })

    // 4. 第二位员工经 ReviewGate 批准 -> L4 正式生效并产出 UTC+8 回执
    const approvedGate = approveReviewGateAction(gateRec, {
      reviewerStaffId: STAFF_REVIEWER,
      reviewerDisplayName: '陈复核',
      totpCode: '246810',
      reason: '独立核查欺诈投诉证据链完整，批准封禁生效',
      nowMs: FIXED_NOW_MS + 180_000, // 14:03:00 UTC+8
    })
    if (!approvedGate.ok) throw new Error('expected approvedGate ok')

    const finalized = finalizeEnforcementViaReviewGate(l4Staged.record, approvedGate.record, {
      locale: 'zh-CN',
      nowMs: FIXED_NOW_MS + 180_000,
    })
    expect(finalized.ok).toBe(true)
    if (!finalized.ok) throw new Error('expected finalized ok')
    expect(finalized.record.status).toBe('EFFECTIVE')
    expect(finalized.record.reviewerStaffId).toBe(STAFF_REVIEWER)
    expect(finalized.record.receipt?.effectiveAtUtc8).toBe('2026-12-15 14:03:00 UTC+8')
    expect(finalized.record.receipt?.appealDeadlineUtc8).toBe('2026-12-29 14:03:00 UTC+8')
    expect(containsRawInternalIdentifier(finalized.record.receipt?.merchantFacingNotice ?? '')).toBe(false)

    // 5. 分支验证：若在生效前经 ReviewGate 撤销 -> L3/L4 进入 REVOKED 终态且不生成生效回执
    const revokedGate = revokeReviewGateAction(gateRec, {
      revokedByStaffId: STAFF_INITIATOR,
      reason: '补充核验发现举报证据系伪造，撤销封禁申请',
      nowMs: FIXED_NOW_MS + 90_000,
    })
    if (!revokedGate.ok) throw new Error('expected revokedGate ok')
    const revokedEnf = revokeEnforcementViaReviewGate(l4Staged.record, revokedGate.record)
    expect(revokedEnf.ok).toBe(true)
    if (!revokedEnf.ok) throw new Error('expected revokedEnf ok')
    expect(revokedEnf.record.status).toBe('REVOKED')
    expect(revokedEnf.record.receipt).toBeNull()
  })
})

describe('OPS-ENFORCEMENT-KYB-CONFLICT-UI · KYB F07 乐观锁 409 版本冲突检测与重拉重审状态机', () => {
  it('拦截过短复核理由与筛查未接入时的高风险放行，并在版本不一致时触发 409 差异对比且阻断盲目覆盖', () => {
    expect(KYB_DECISIONS).toEqual(['APPROVED', 'NEEDS_INFO', 'REJECTED'])

    // 1. 筛查服务未接入时，高风险案件禁止放行（APPROVED），但允许要求补件（NEEDS_INFO）
    const highRiskCase = buildSampleKybSnapshot({ riskLevel: 'HIGH', version: 1 })
    const unconnectedSession = createKybReviewSession(highRiskCase, { screeningProviderConnected: false })
    const blockedApprove = submitKybVersionedDecision(unconnectedSession, {
      decision: 'APPROVED',
      decisionReason: '尝试在外部制裁筛查未接入时放行高风险主体',
      reviewerStaffId: STAFF_INITIATOR,
      nowMs: FIXED_NOW_MS,
    })
    expect(blockedApprove.ok).toBe(false)
    if (blockedApprove.ok) throw new Error('expected blocked')
    expect(blockedApprove.status).toBe(403)
    expect(blockedApprove.errorCode).toBe('screening_unconnected_high_risk')

    // 2. 乐观锁并发冲突：复核员加载 v2，另一位复核员已将服务端推进至 v3（状态改为 NEEDS_INFO 并更新筛查结论）
    const baseV2 = buildSampleKybSnapshot({ version: 2 })
    let session = createKybReviewSession(baseV2, {
      draftDecision: 'APPROVED',
      draftReason: '营业执照与章程核对一致，拟予放行',
    })
    session = simulateConcurrentServerKybUpdate(session, {
      version: 3,
      status: 'NEEDS_INFO',
      screeningSummary: 'Potential namesake hit on beneficial owner #2; passport page requested',
      lastReviewerDisplay: 'Chen Peer Reviewer',
      lastDecisionReason: 'Requested passport scan for beneficial owner #2',
      updatedAtIso: '2026-12-15T05:45:00.000Z', // 2026-12-15 13:45:00 UTC+8
    })

    expect(session.loadedSnapshot.version).toBe(2)
    expect(session.serverSnapshot.version).toBe(3)

    // 3. 基于旧版 v2 提交决定 -> 返回 HTTP 409 version_conflict_409，服务端 v3 快照绝不被覆盖
    const conflictRes = submitKybVersionedDecision(session, {
      decision: 'APPROVED',
      decisionReason: '营业执照与章程核对一致，拟予放行',
      reviewerStaffId: STAFF_INITIATOR,
      reviewerDisplay: 'Li Reviewer',
      nowMs: FIXED_NOW_MS,
    })
    expect(conflictRes.ok).toBe(false)
    if (conflictRes.ok) throw new Error('expected 409 conflict')
    expect(conflictRes.status).toBe(409)
    expect(conflictRes.errorCode).toBe('version_conflict_409')
    expect(conflictRes.session.serverSnapshot.version).toBe(3)
    expect(conflictRes.session.serverSnapshot.status).toBe('NEEDS_INFO')

    const diff = conflictRes.conflict
    expect(diff).toBeDefined()
    expect(diff?.httpStatus).toBe(409)
    expect(diff?.staleVersion).toBe(2)
    expect(diff?.latestVersion).toBe(3)
    expect(diff?.staleUpdatedAtUtc8).toBe('2026-12-15 13:00:00 UTC+8')
    expect(diff?.latestUpdatedAtUtc8).toBe('2026-12-15 13:45:00 UTC+8')
    const changedFieldNames = diff?.changedFields.map((item) => item.field) ?? []
    expect(changedFieldNames).toEqual(expect.arrayContaining(['status', 'updatedAtUtc8', 'lastReviewerDisplay', 'lastDecisionReason', 'screeningSummary']))

    // 独立纯函数 computeKybVersionDiff 结果一致
    const directDiff = computeKybVersionDiff(baseV2, conflictRes.session.serverSnapshot, {
      baseVersion: 2,
      decision: 'APPROVED',
      decisionReason: '营业执照与章程核对一致，拟予放行',
      reviewerStaffId: STAFF_INITIATOR,
      reviewerDisplay: 'Li Reviewer',
    })
    expect(directDiff.changedFields.length).toBe(diff?.changedFields.length)

    // 4. 未执行重载前再次尝试强行提交（即使试图伪造 expectedVersion: 3）亦必须被 conflict_reload_required 阻断
    const blindOverwriteAttempt = submitKybVersionedDecision(conflictRes.session, {
      decision: 'APPROVED',
      decisionReason: '试图不重载直接覆盖最新版',
      expectedVersion: 3,
      reviewerStaffId: STAFF_INITIATOR,
      nowMs: FIXED_NOW_MS + 10_000,
    })
    expect(blindOverwriteAttempt.ok).toBe(false)
    if (blindOverwriteAttempt.ok) throw new Error('expected blind overwrite blocked')
    expect(blindOverwriteAttempt.status).toBe(409)
    expect(blindOverwriteAttempt.errorCode).toBe('conflict_reload_required')
    expect(blindOverwriteAttempt.session.serverSnapshot.version).toBe(3)
    expect(blindOverwriteAttempt.session.serverSnapshot.status).toBe('NEEDS_INFO')

    // 5. 显式执行“按最新版本重新复核” -> 加载 v3 并解除冲突锁，重新审阅后提交升级至 v4
    const reloadedSession = reloadLatestKybVersionForReReview(conflictRes.session)
    expect(reloadedSession.conflict).toBeNull()
    expect(reloadedSession.loadedSnapshot.version).toBe(3)
    expect(reloadedSession.loadedSnapshot.status).toBe('NEEDS_INFO')
    expect(reloadedSession.draftReason).toContain('营业执照与章程核对一致')

    const reReviewedRes = submitKybVersionedDecision(reloadedSession, {
      decision: 'NEEDS_INFO',
      decisionReason: '基于 v3 同名筛查命中记录复核确认：维持补件不放行收款，要求补传第二受益人护照核验页',
      reviewerStaffId: STAFF_INITIATOR,
      reviewerDisplay: 'Li Reviewer',
      nowMs: FIXED_NOW_MS + 120_000, // 14:02:00 UTC+8
    })
    expect(reReviewedRes.ok).toBe(true)
    if (!reReviewedRes.ok) throw new Error('expected re-review commit ok')
    expect(reReviewedRes.receipt.previousVersion).toBe(3)
    expect(reReviewedRes.receipt.committedVersion).toBe(4)
    expect(reReviewedRes.receipt.decision).toBe('NEEDS_INFO')
    expect(reReviewedRes.receipt.payoutHoldActive).toBe(true)
    expect(reReviewedRes.receipt.committedAtUtc8).toBe('2026-12-15 14:02:00 UTC+8')
    expect(reReviewedRes.session.serverSnapshot.version).toBe(4)
  })
})

describe('OPS-ENFORCEMENT-KYB-CONFLICT-UI · 组件 DOM 交互闭环（<AbuseEnforcementPanel> + <ReviewGate> 与 <KybConflictResolverPanel>）', () => {
  let host: HTMLDivElement
  let root: Root
  let currentNowMs: number

  beforeEach(() => {
    currentNowMs = FIXED_NOW_MS
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  it('<AbuseEnforcementPanel>：表单校验精准聚焦首个非法字段；L1 直接生成 UTC+8 脱敏回执；L3 联动 <ReviewGate> 拦截自审并在第二人 TOTP 批准后生效', async () => {
    await act(async () =>
      root.render(
        h(
          StrictMode,
          null,
          h(AbuseEnforcementPanel, {
            locale: 'zh-CN',
            currentStaffId: STAFF_INITIATOR,
            currentStaffDisplayName: '王安全',
            linkedReportId: REPORT_UUID,
            nowProvider: () => currentNowMs,
          }),
        ),
      ),
    )

    const form = host.querySelector<HTMLFormElement>('form[data-enforcement-form]')
    const tenantInput = form?.querySelector<HTMLInputElement>('input[name="tenantTarget"]')
    const policySelect = form?.querySelector<HTMLSelectElement>('select[name="policyCode"]')
    const noticeTextarea = form?.querySelector<HTMLTextAreaElement>('textarea[name="merchantNotice"]')
    expect(form).not.toBeNull()
    expect(tenantInput).not.toBeNull()
    expect(policySelect).not.toBeNull()
    expect(noticeTextarea).not.toBeNull()

    // 1. 空白提交 -> 聚焦目标租户输入框
    await act(async () => {
      if (form) submitForm(form)
    })
    expect(tenantInput?.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(tenantInput)

    // 2. 填入目标租户但未选 policy_code -> 聚焦 policy_code 下拉框
    await act(async () => {
      if (tenantInput) setControlValue(tenantInput, 'penang-precision')
    })
    await act(async () => {
      if (form) submitForm(form)
    })
    expect(tenantInput?.getAttribute('aria-invalid')).toBe('false')
    expect(policySelect?.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(policySelect)

    // 3. 选择 policy_code 但商户通知少于 10 字 -> 聚焦 merchantNotice 文本域
    await act(async () => {
      if (policySelect) setControlValue(policySelect, 'COPYRIGHT')
      if (noticeTextarea) setControlValue(noticeTextarea, '请整改图片')
    })
    await act(async () => {
      if (form) submitForm(form)
    })
    expect(policySelect?.getAttribute('aria-invalid')).toBe('false')
    expect(noticeTextarea?.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(noticeTextarea)

    // 4. 填入 >=10 字通知（混入内部 UUID 以检验脱敏）提交 L1_WARNING -> 即刻生成 UTC+8 回执且无内部 ID 泄漏
    await act(async () => {
      if (noticeTextarea) {
        setControlValue(noticeTextarea, `商品主图涉嫌未经授权转载（关联工单 ${REPORT_UUID}），请于 48 小时内替换为自有实拍素材。`)
      }
    })
    await act(async () => {
      if (form) submitForm(form)
    })

    const l1Receipt = host.querySelector('[data-enforcement-receipt]')
    expect(l1Receipt).not.toBeNull()
    expect(l1Receipt?.querySelector('[data-enforcement-receipt-field="effectiveAtUtc8"]')?.textContent).toContain('2026-12-15 14:00:00 UTC+8')
    expect(l1Receipt?.querySelector('[data-enforcement-receipt-field="appealDeadlineUtc8"]')?.textContent).toContain('2026-12-29 14:00:00 UTC+8')
    const l1MerchantCopy = l1Receipt?.querySelector('[data-enforcement-receipt-field="merchantFacingNotice"]')?.textContent ?? ''
    expect(l1MerchantCopy).not.toContain(REPORT_UUID)
    expect(l1MerchantCopy).not.toContain(STAFF_INITIATOR)
    expect(containsRawInternalIdentifier(l1MerchantCopy)).toBe(false)

    // 5. 切换 L3_SUSPEND 高危冻结站点并提交 -> 进入待复核态（不提前出回执），挂载 <ReviewGate> 并向发起人展示自审拦截
    const l3Radio = form?.querySelector<HTMLInputElement>('input[type="radio"][name="enforcementLevel"][value="L3_SUSPEND"]')
    expect(l3Radio).not.toBeNull()
    await act(async () => {
      l3Radio?.click()
    })
    await act(async () => {
      if (policySelect) setControlValue(policySelect, 'COUNTERFEIT')
      if (noticeTextarea) setControlValue(noticeTextarea, '核实多款在售工业灯具冒用注册商标，申请暂停站点访问并保留一次申诉权利。')
    })
    await act(async () => {
      if (form) submitForm(form)
    })

    expect(host.querySelector('[data-enforcement-awaiting-gate]')).not.toBeNull()
    expect(host.querySelector('[data-review-gate]')).not.toBeNull()
    expect(host.querySelector('[data-review-gate-self-block]')).not.toBeNull()
    expect(host.querySelector('button[data-review-gate-action="open-approve"]')).toBeNull()

    // 6. 切换第二位独立复核员工（STAFF_REVIEWER）完成原生 <dialog> 6 位 TOTP 批准 -> L3 处置转为生效并渲染最终 UTC+8 回执
    currentNowMs = FIXED_NOW_MS + 120_000 // 2026-12-15 14:02:00 UTC+8
    await act(async () =>
      root.render(
        h(
          StrictMode,
          null,
          h(AbuseEnforcementPanel, {
            locale: 'zh-CN',
            currentStaffId: STAFF_REVIEWER,
            currentStaffDisplayName: '陈复核',
            linkedReportId: REPORT_UUID,
            nowProvider: () => currentNowMs,
          }),
        ),
      ),
    )

    const openApproveBtn = host.querySelector<HTMLButtonElement>('button[data-review-gate-action="open-approve"]')
    expect(openApproveBtn).not.toBeNull()
    await act(async () => {
      openApproveBtn?.click()
    })

    const stepUpDialog = host.querySelector<HTMLDialogElement>('dialog[data-review-gate-modal="totp-step-up"]')
    expect(stepUpDialog?.hasAttribute('open')).toBe(true)
    const totpInput = stepUpDialog?.querySelector<HTMLInputElement>('input[name="totpCode"]')
    const reviewReasonInput = stepUpDialog?.querySelector<HTMLTextAreaElement>('textarea[name="reviewReason"]')
    const stepUpForm = stepUpDialog?.querySelector<HTMLFormElement>('form')

    await act(async () => {
      if (totpInput) setControlValue(totpInput, '246810')
      if (reviewReasonInput) setControlValue(reviewReasonInput, '独立核对商标权利人投诉材料属实，批准暂停站点生效')
    })
    await act(async () => {
      if (stepUpForm) submitForm(stepUpForm)
    })

    expect(host.querySelector('[data-enforcement-awaiting-gate]')).toBeNull()
    const receipts = host.querySelectorAll('[data-enforcement-receipt]')
    expect(receipts.length).toBe(2)
    const l3Receipt = receipts[0]
    expect(l3Receipt?.querySelector('[data-enforcement-receipt-field="effectiveAtUtc8"]')?.textContent).toContain('2026-12-15 14:02:00 UTC+8')
    expect(l3Receipt?.querySelector('[data-enforcement-receipt-field="reviewer"]')?.textContent).toContain('陈复核')
  })

  it('<KybConflictResolverPanel>：捕获 HTTP 409 版本冲突后渲染新旧并排差异表、禁用盲目覆盖，并在点击“按最新版本重新复核”后成功提交新版本', async () => {
    const initialV2 = buildSampleKybSnapshot({ version: 2 })
    const latestV3 = buildSampleKybSnapshot({
      version: 3,
      status: 'NEEDS_INFO',
      screeningSummary: 'Secondary beneficial owner matched Politically Exposed Person watchlist; passport required',
      lastReviewerDisplay: 'Tan Compliance',
      lastDecisionReason: 'Held payout pending passport upload',
      updatedAtIso: '2026-12-15T05:50:00.000Z', // 2026-12-15 13:50:00 UTC+8
    })

    const onSubmitMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        latestSnapshot: latestV3,
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
      })

    await act(async () =>
      root.render(
        h(
          StrictMode,
          null,
          h(KybConflictResolverPanel, {
            locale: 'en',
            currentStaffId: STAFF_INITIATOR,
            currentStaffDisplayName: 'Alex Reviewer',
            initialCase: initialV2,
            nowProvider: () => currentNowMs,
            onSubmitDecision: onSubmitMock,
          }),
        ),
      ),
    )

    expect(host.querySelector('[data-kyb-loaded-version="2"]')).not.toBeNull()

    const decisionForm = host.querySelector<HTMLFormElement>('form[data-kyb-decision-form]')
    const reasonTextarea = decisionForm?.querySelector<HTMLTextAreaElement>('textarea[name="kybDecisionReason"]')
    const approveRadio = decisionForm?.querySelector<HTMLInputElement>('input[type="radio"][name="kybDecision"][value="APPROVED"]')
    const submitBtn = decisionForm?.querySelector<HTMLButtonElement>('button[data-kyb-action="submit-decision"]')
    expect(decisionForm).not.toBeNull()

    // 1. 理由过短拦截并聚焦
    await act(async () => {
      approveRadio?.click()
      if (reasonTextarea) setControlValue(reasonTextarea, 'ok')
      if (decisionForm) submitForm(decisionForm)
    })
    expect(onSubmitMock).not.toHaveBeenCalled()
    expect(reasonTextarea?.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(reasonTextarea)

    // 2. 基于 v2 提交 -> 服务端返回 409 与 v3 最新快照 -> 弹出 409 冲突面板与新旧差异表，并锁定提交按钮阻断盲目覆盖
    await act(async () => {
      if (reasonTextarea) setControlValue(reasonTextarea, 'Business registration number matches official SSM extract.')
    })
    await act(async () => {
      if (decisionForm) submitForm(decisionForm)
    })

    expect(onSubmitMock).toHaveBeenCalledTimes(1)
    expect(onSubmitMock).toHaveBeenLastCalledWith({
      caseId: 'kyb-case-2026-08',
      expectedVersion: 2,
      decision: 'APPROVED',
      decisionReason: 'Business registration number matches official SSM extract.',
    })

    const conflictAlert = host.querySelector('[data-kyb-conflict-alert]')
    expect(conflictAlert).not.toBeNull()
    expect(conflictAlert?.textContent).toContain('409')
    expect(conflictAlert?.textContent).toContain('v2')
    expect(conflictAlert?.textContent).toContain('v3')

    const diffTable = host.querySelector('table[data-kyb-diff-table]')
    expect(diffTable).not.toBeNull()
    expect(diffTable?.querySelector('caption')).not.toBeNull()
    expect(diffTable?.querySelectorAll('th[scope="col"]').length).toBe(4)
    expect(diffTable?.querySelector('[data-diff-field="status"]')?.getAttribute('data-diff-changed')).toBe('true')
    expect(diffTable?.querySelector('[data-diff-field="screeningSummary"]')?.getAttribute('data-diff-changed')).toBe('true')
    expect(diffTable?.textContent).toContain('2026-12-15 13:50:00 UTC+8')
    expect(diffTable?.textContent).toContain('Tan Compliance')

    // 冲突未解除前：提交按钮处于 aria-disabled="true"，无任何强制覆盖按钮，再次触发 submit 不会调用远端写入
    expect(submitBtn?.getAttribute('aria-disabled')).toBe('true')
    expect(host.querySelector('[data-kyb-action="force-overwrite"]')).toBeNull()
    await act(async () => {
      if (decisionForm) submitForm(decisionForm)
    })
    expect(onSubmitMock).toHaveBeenCalledTimes(1)

    // 3. 点击“Reload Latest & Re-Review”加载最新 v3 -> 解除冲突锁，调整为 NEEDS_INFO 并基于 v3 重新提交成功升级至 v4
    const reloadBtn = host.querySelector<HTMLButtonElement>('button[data-kyb-action="reload-latest"]')
    expect(reloadBtn).not.toBeNull()
    await act(async () => {
      reloadBtn?.click()
    })

    expect(host.querySelector('[data-kyb-conflict-alert]')).toBeNull()
    expect(host.querySelector('[data-kyb-loaded-version="3"]')).not.toBeNull()
    expect(submitBtn?.getAttribute('aria-disabled')).toBeNull()

    const needsInfoRadio = decisionForm?.querySelector<HTMLInputElement>('input[type="radio"][name="kybDecision"][value="NEEDS_INFO"]')
    currentNowMs = FIXED_NOW_MS + 180_000 // 2026-12-15 14:03:00 UTC+8
    await act(async () => {
      needsInfoRadio?.click()
      if (reasonTextarea) {
        setControlValue(reasonTextarea, 'Re-reviewed against v3 watchlist finding: keep payout held until passport scan is verified.')
      }
    })
    await act(async () => {
      if (decisionForm) submitForm(decisionForm)
    })

    expect(onSubmitMock).toHaveBeenCalledTimes(2)
    expect(onSubmitMock).toHaveBeenLastCalledWith({
      caseId: 'kyb-case-2026-08',
      expectedVersion: 3,
      decision: 'NEEDS_INFO',
      decisionReason: 'Re-reviewed against v3 watchlist finding: keep payout held until passport scan is verified.',
    })

    expect(host.querySelector('[data-kyb-loaded-version="4"]')).not.toBeNull()
    const kybReceipt = host.querySelector('[data-kyb-decision-receipt]')
    expect(kybReceipt).not.toBeNull()
    expect(kybReceipt?.textContent).toContain('v4')
    expect(kybReceipt?.textContent).toContain('2026-12-15 14:03:00 UTC+8')
  })
})

describe('OPS-ENFORCEMENT-KYB-CONFLICT-UI · moderation-audit.tsx 挂载、双语对称、Tokens v2 与 min-h-11 守卫', () => {
  it('moderation-audit.tsx（TrustSafetyWorkbench 与 KybWorkbench）无缝挂载新面板，兼容 OpsConsoleWorkbench 且英文零中文残留', () => {
    const zhTrust = renderToStaticMarkup(h(TrustSafetyWorkbench, { wb: zhOpsMessages.workbench, locale: 'zh-CN' }))
    expect(zhTrust).toContain('data-abuse-enforcement-panel')

    const enTrust = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: 'trust-safety', locale: 'en' }))
    expect(enTrust).toContain('data-abuse-enforcement-panel')
    expect(enTrust).not.toMatch(/[\u4e00-\u9fff]/)

    const zhKyb = renderToStaticMarkup(h(KybWorkbench, { wb: zhOpsMessages.workbench }))
    expect(zhKyb).toContain('data-kyb-conflict-panel')
    expect(zhKyb).toContain('补件不放行')

    const enKyb = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: 'kyb', locale: 'en' }))
    expect(enKyb).toContain('data-kyb-conflict-panel')
    expect(enKyb).not.toMatch(/[\u4e00-\u9fff]/)

    const enKybWithCase = renderToStaticMarkup(
      h(KybWorkbench, {
        wb: enOpsMessages.workbench,
        locale: 'en',
        initialKybCase: buildSampleKybSnapshot(),
      }),
    )
    expect(enKybWithCase).toContain('data-kyb-loaded-version="2"')
    expect(enKybWithCase).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('Tokens v2 零硬编码 hex 色值、RSC 纯模型边界、中英双语键集 100% 对称零内部编号泄漏且全部交互控件满足 min-h-11（>=44px）', () => {
    expect(existsSync(ENFORCEMENT_DIR)).toBe(true)
    const files = readdirSync(ENFORCEMENT_DIR)
    expect(files).toEqual(
      expect.arrayContaining([
        'enforcement-kyb-model.ts',
        'abuse-enforcement-panel.tsx',
        'kyb-conflict-resolver-panel.tsx',
        'messages.zh-CN.json',
        'messages.en.json',
      ]),
    )

    // 1. 纯模型文件不得包含 'use client'
    const modelSrc = readFileSync(join(ENFORCEMENT_DIR, 'enforcement-kyb-model.ts'), 'utf8').trimStart()
    expect(modelSrc.startsWith("'use client'") || modelSrc.startsWith('"use client"')).toBe(false)

    // 2. enforcement 目录全部文件与 moderation-audit.tsx 严禁硬编码 hex 色值
    for (const file of files) {
      const content = readFileSync(join(ENFORCEMENT_DIR, file), 'utf8')
      expect(content, `${file} 严禁硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }
    const moderationSrc = readFileSync(MODERATION_AUDIT_FILE, 'utf8')
    expect(moderationSrc, 'moderation-audit.tsx 严禁硬编码 hex 色值').not.toMatch(/#[0-9a-fA-F]{3,8}\b/)

    // 3. 中英双语文案键集 100% 对称、英文零中文、零内部规格编号或原型字样泄漏
    const zh = JSON.parse(readFileSync(join(ENFORCEMENT_DIR, 'messages.zh-CN.json'), 'utf8')) as Record<string, unknown>
    const en = JSON.parse(readFileSync(join(ENFORCEMENT_DIR, 'messages.en.json'), 'utf8')) as Record<string, unknown>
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
      /\b(?:UI-OP-\d+[a-z]?|O03|O06|O16(?:\.\d+)?|O20(?:\.\d+)?|O21(?:\.\d+)?|O26|O45(?:\.[A-Z]+)?|F07|B-011|R-\d{3}|OPS-ENFORCEMENT-KYB-CONFLICT-UI)\b|模拟|联调原型|prototype|mocked/i

    for (const [k, v] of Object.entries(fz)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `中文文案禁止泄漏内部编号：${k}`).not.toMatch(internalLeakRe)
    }
    for (const [k, v] of Object.entries(fe)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `英文文案禁止含中文字符：${k}`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `英文文案禁止泄漏内部编号：${k}`).not.toMatch(internalLeakRe)
    }

    // 4. 渲染两套新面板（含 L3 高危复核联动态与 KYB 活跃复核态），验证全部交互控件具备 min-h-11（>=44px）
    const stagedL3 = submitEnforcementDecision({
      id: 'enf-touch-check',
      tenantTarget: 'penang-precision',
      level: 'L3_SUSPEND',
      policyCode: 'COUNTERFEIT',
      merchantNotice: '核验全部交互控件触控高度与双语文案纯净度要求。',
      initiatorStaffId: STAFF_INITIATOR,
      nowMs: FIXED_NOW_MS,
    })
    if (!stagedL3.ok) throw new Error('expected stagedL3 ok')

    for (const locale of ['zh-CN', 'en'] as const) {
      const container = document.createElement('div')
      container.innerHTML =
        renderToStaticMarkup(
          h(AbuseEnforcementPanel, {
            locale,
            currentStaffId: STAFF_REVIEWER,
            initialRecords: [stagedL3.record],
            nowProvider: () => FIXED_NOW_MS,
          }),
        ) +
        renderToStaticMarkup(
          h(KybConflictResolverPanel, {
            locale,
            currentStaffId: STAFF_INITIATOR,
            initialCase: buildSampleKybSnapshot(),
            nowProvider: () => FIXED_NOW_MS,
          }),
        )

      expect(container.textContent ?? '').not.toMatch(internalLeakRe)
      if (locale === 'en') {
        expect(container.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }

      const controls = Array.from(container.querySelectorAll<HTMLElement>('button, select, textarea, input:not([type="radio"]):not([type="checkbox"])'))
      expect(controls.length).toBeGreaterThanOrEqual(10)
      for (const ctrl of controls) {
        expect(ctrl.className, `${locale} 控件 <${ctrl.tagName.toLowerCase()}> 必须具备 min-h-11`).toContain('min-h-11')
      }
      for (const radio of Array.from(container.querySelectorAll<HTMLInputElement>('input[type="radio"]'))) {
        expect(radio.closest('label')?.className ?? '', '单选框触控容器 label 必须具备 min-h-11').toContain('min-h-11')
      }
    }
  })
})
