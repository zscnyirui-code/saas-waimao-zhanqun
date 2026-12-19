// @vitest-environment happy-dom
// OPS-DUAL-REVIEW-GATE 独立验收测试（J2-03 测试先行）：
// 1. 纯状态机不变量：HIGH+NONE 拒绝（high_risk_review_required）、DELAYED+effectiveAt<=now 拒绝（effective_at_must_be_future）、
//    发起人自审拦截（self_review_forbidden）、TOTP 非 6 位数字拒绝（invalid_totp_code）、理由少于 4 字拒绝（reason_too_short）、
//    延时到点转入待事后复查（POST_REVIEW_REQUIRED）、撤销后进入 REVOKED 终态且不可再批准或生效；
// 2. <ReviewGate> 交互闭环：提交高危动作进入待复核/延时态并展示“站点目前仍在线，复核生效后才变更状态”提示；
//    发起人视角隐藏批准按钮并展示自审拦截提示；第二位员工打开原生 <dialog> TOTP 二次验证弹层填写 6 位验证码与理由批准后展示回执
//    （动作类型、马来西亚时区 UTC+8 生效时间、复核人、审计编号），支持延时倒计时生效与排程撤销；
// 3. TenantDetailWorkbench 集成验证：租户详情页无缝挂载 <ReviewGate>，兼容真库 pendingActions 与既有冻结弹窗；
// 4. Tokens v2 零硬编码 hex 色值、全交互控件 min-h-11（>=44px）、中英双语键集对称零混排且不含内部编号泄漏。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReviewGate } from '@/components/review-gate/review-gate'
import {
  approveReviewGateAction,
  canStaffApproveReview,
  formatKualaLumpurDateTime,
  fromOpsStaffActionRecord,
  isValidReviewReason,
  isValidTotpCode,
  matureDelayedReviewGateAction,
  revokeReviewGateAction,
  submitReviewGateAction,
} from '@/components/review-gate/review-gate-model'
import { TenantDetailWorkbench } from '@/components/workbench/tenant-detail'

const here = dirname(fileURLToPath(import.meta.url))
const REVIEW_GATE_DIR = join(here, '../src/components/review-gate')

const STAFF_INITIATOR = 'e1000000-0000-4000-8000-000000000001'
const STAFF_REVIEWER = 'e1000000-0000-4000-8000-000000000002'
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

describe('OPS-DUAL-REVIEW-GATE · 纯状态机与硬性不变量守卫', () => {
  it('拦截高危无复核（high_risk_review_required）、延时非未来时刻（effective_at_must_be_future）与短于 4 字理由（reason_too_short）', () => {
    // 1. riskLevel === 'HIGH' 时严格拒绝 reviewMode === 'NONE'
    const highNone = submitReviewGateAction({
      tenantId: 'tnt-01',
      actionType: 'TENANT_FREEZE',
      riskLevel: 'HIGH',
      reviewMode: 'NONE',
      initiatorStaffId: STAFF_INITIATOR,
      reason: '连续异常退款争议触发高危冻结',
      nowMs: FIXED_NOW_MS,
    })
    expect(highNone).toEqual({ ok: false, errorCode: 'high_risk_review_required' })

    // 2. DELAYED 模式下 effectiveAt <= now 严格拒绝
    const delayedPast = submitReviewGateAction({
      tenantId: 'tnt-01',
      actionType: 'SITE_FREEZE',
      riskLevel: 'HIGH',
      reviewMode: 'DELAYED',
      initiatorStaffId: STAFF_INITIATOR,
      reason: '夜间单人值守排程延时冻结站点',
      effectiveAt: new Date(FIXED_NOW_MS).toISOString(),
      nowMs: FIXED_NOW_MS,
    })
    expect(delayedPast).toEqual({ ok: false, errorCode: 'effective_at_must_be_future' })

    const delayedEarlier = submitReviewGateAction({
      tenantId: 'tnt-01',
      actionType: 'SITE_FREEZE',
      riskLevel: 'HIGH',
      reviewMode: 'DELAYED',
      initiatorStaffId: STAFF_INITIATOR,
      reason: '夜间单人值守排程延时冻结站点',
      effectiveAt: new Date(FIXED_NOW_MS - 60_000).toISOString(),
      nowMs: FIXED_NOW_MS,
    })
    expect(delayedEarlier).toEqual({ ok: false, errorCode: 'effective_at_must_be_future' })

    // 3. 提交原因少于 4 字严格拒绝
    for (const shortReason of ['', '   ', '风控', 'abc']) {
      expect(isValidReviewReason(shortReason)).toBe(false)
      const res = submitReviewGateAction({
        tenantId: 'tnt-01',
        actionType: 'TENANT_FREEZE',
        riskLevel: 'HIGH',
        reviewMode: 'SECOND_PERSON',
        initiatorStaffId: STAFF_INITIATOR,
        reason: shortReason,
        nowMs: FIXED_NOW_MS,
      })
      expect(res).toEqual({ ok: false, errorCode: 'reason_too_short' })
    }
  })

  it('严格拦截发起人自审（self_review_forbidden）、非法 6 位 TOTP（invalid_totp_code）与短复核理由，独立第二人通过后生成 UTC+8 回执', () => {
    const submitted = submitReviewGateAction({
      id: 'rg-act-001',
      auditRef: 'AUD-20261215-0001',
      tenantId: 'tnt-alpha',
      actionType: 'TENANT_FREEZE',
      riskLevel: 'HIGH',
      reviewMode: 'SECOND_PERSON',
      initiatorStaffId: STAFF_INITIATOR,
      initiatorDisplayName: '李运营',
      reason: '核实三笔跨境争议投诉，发起租户冻结复核',
      nowMs: FIXED_NOW_MS,
    })
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) throw new Error('expected ok')
    expect(submitted.record.status).toBe('PENDING_REVIEW')
    expect(submitted.record.siteRemainsOnline).toBe(true)

    // 1. 发起人自审检查与调用均返回 self_review_forbidden
    expect(canStaffApproveReview(submitted.record, STAFF_INITIATOR)).toEqual({
      allowed: false,
      errorCode: 'self_review_forbidden',
    })
    const selfAttempt = approveReviewGateAction(submitted.record, {
      reviewerStaffId: STAFF_INITIATOR,
      totpCode: '246810',
      reason: '发起人尝试自己批准自己的申请',
      nowMs: FIXED_NOW_MS + 30_000,
    })
    expect(selfAttempt).toEqual({ ok: false, errorCode: 'self_review_forbidden' })

    // 2. TOTP 非 6 位纯数字一律拒绝
    for (const badTotp of ['', '12345', '1234567', '12345a', '12 345', 'abcdef']) {
      expect(isValidTotpCode(badTotp)).toBe(false)
      const badRes = approveReviewGateAction(submitted.record, {
        reviewerStaffId: STAFF_REVIEWER,
        totpCode: badTotp,
        reason: '独立复核凭证无误准予冻结',
        nowMs: FIXED_NOW_MS + 30_000,
      })
      expect(badRes).toEqual({ ok: false, errorCode: 'invalid_totp_code' })
    }

    // 3. 复核理由少于 4 字被拒
    const shortReviewReason = approveReviewGateAction(submitted.record, {
      reviewerStaffId: STAFF_REVIEWER,
      totpCode: '246810',
      reason: '同意',
      nowMs: FIXED_NOW_MS + 30_000,
    })
    expect(shortReviewReason).toEqual({ ok: false, errorCode: 'reason_too_short' })

    // 4. 第二位员工携带 6 位 TOTP 与 ≥4 字复核理由通过复核
    expect(canStaffApproveReview(submitted.record, STAFF_REVIEWER)).toEqual({ allowed: true })
    const approved = approveReviewGateAction(submitted.record, {
      reviewerStaffId: STAFF_REVIEWER,
      reviewerDisplayName: '陈复核',
      totpCode: '246810',
      reason: '独立核对争议订单与通知记录无误，批准生效',
      nowMs: FIXED_NOW_MS + 60_000,
    })
    expect(approved.ok).toBe(true)
    if (!approved.ok) throw new Error('expected approved')
    expect(approved.record.status).toBe('EFFECTIVE')
    expect(approved.record.siteRemainsOnline).toBe(false)
    expect(approved.record.reviewerStaffId).toBe(STAFF_REVIEWER)
    expect(approved.record.reviewerDisplayName).toBe('陈复核')
    expect(approved.record.auditRef).toBe('AUD-20261215-0001')
    expect(formatKualaLumpurDateTime(approved.record.effectiveAt ?? '')).toBe('2026-12-15 14:01:00 UTC+8')
  })

  it('DELAYED 延时模式到点转入 POST_REVIEW_REQUIRED（仍禁止发起人自审），撤销排程（REVOKED）要求 ≥4 字原因且终态不可再批准或生效', () => {
    const targetMs = FIXED_NOW_MS + 15 * 60_000
    const delayed = submitReviewGateAction({
      id: 'rg-delayed-01',
      auditRef: 'AUD-20261215-0002',
      tenantId: 'tnt-beta',
      actionType: 'SITE_FREEZE',
      riskLevel: 'HIGH',
      reviewMode: 'DELAYED',
      initiatorStaffId: STAFF_INITIATOR,
      reason: '凌晨单人值守发现仿牌侵权页面，设定 15 分钟延时冻结',
      effectiveAt: new Date(targetMs).toISOString(),
      nowMs: FIXED_NOW_MS,
    })
    expect(delayed.ok).toBe(true)
    if (!delayed.ok) throw new Error('expected delayed ok')
    expect(delayed.record.status).toBe('SCHEDULED_DELAYED')
    expect(delayed.record.siteRemainsOnline).toBe(true)

    // 未到生效时刻不可提前成熟
    expect(matureDelayedReviewGateAction(delayed.record, targetMs - 1000)).toEqual({
      ok: false,
      errorCode: 'effective_time_not_reached',
    })

    // 1. 分支 A：在生效前撤销排程（原因少于 4 字被拒，合法撤销进入 REVOKED 终态）
    expect(
      revokeReviewGateAction(delayed.record, {
        revokedByStaffId: STAFF_INITIATOR,
        reason: '误触',
        nowMs: FIXED_NOW_MS + 10_000,
      }),
    ).toEqual({ ok: false, errorCode: 'reason_too_short' })

    const revoked = revokeReviewGateAction(delayed.record, {
      revokedByStaffId: STAFF_INITIATOR,
      reason: '商户已提供品牌授权书原件，撤销延时冻结排程',
      nowMs: FIXED_NOW_MS + 20_000,
    })
    expect(revoked.ok).toBe(true)
    if (!revoked.ok) throw new Error('expected revoked')
    expect(revoked.record.status).toBe('REVOKED')
    expect(revoked.record.effectiveAt).toBeNull()

    // REVOKED 终态不可再生效、不可再批准、不可重复撤销
    expect(matureDelayedReviewGateAction(revoked.record, targetMs + 60_000)).toEqual({
      ok: false,
      errorCode: 'invalid_state_transition',
    })
    expect(
      approveReviewGateAction(revoked.record, {
        reviewerStaffId: STAFF_REVIEWER,
        totpCode: '246810',
        reason: '尝试批准已撤销的排程单',
        nowMs: targetMs + 60_000,
      }),
    ).toEqual({ ok: false, errorCode: 'invalid_state_transition' })

    // 2. 分支 B：未撤销且到点生效 -> 进入 POST_REVIEW_REQUIRED，发起人仍不可自审，第二人可完成事后复查
    const matured = matureDelayedReviewGateAction(delayed.record, targetMs)
    expect(matured.ok).toBe(true)
    if (!matured.ok) throw new Error('expected matured')
    expect(matured.record.status).toBe('POST_REVIEW_REQUIRED')
    expect(matured.record.siteRemainsOnline).toBe(false)
    expect(matured.record.effectiveAt).toBe(new Date(targetMs).toISOString())

    expect(
      approveReviewGateAction(matured.record, {
        reviewerStaffId: STAFF_INITIATOR,
        totpCode: '246810',
        reason: '发起人尝试事后自查自己的延时动作',
        nowMs: targetMs + 60_000,
      }),
    ).toEqual({ ok: false, errorCode: 'self_review_forbidden' })

    const postReviewed = approveReviewGateAction(matured.record, {
      reviewerStaffId: STAFF_REVIEWER,
      reviewerDisplayName: '陈复核',
      totpCode: '654321',
      reason: '早班接班核实凌晨单人延时处置依据充分，完成事后复查',
      nowMs: targetMs + 120_000,
    })
    expect(postReviewed.ok).toBe(true)
    if (!postReviewed.ok) throw new Error('expected postReviewed')
    expect(postReviewed.record.status).toBe('EFFECTIVE')
    expect(postReviewed.record.effectiveAt).toBe(new Date(targetMs).toISOString())
  })
})

describe('OPS-DUAL-REVIEW-GATE · <ReviewGate> 组件交互闭环与原生 <dialog> TOTP 二次验证', () => {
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
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('提交高危动作展示“站点目前仍在线”提示；发起人视角无批准按钮并展示自审拦截；切换第二位员工经原生 <dialog> TOTP 验证批准后展示 UTC+8 回执', async () => {
    await act(async () =>
      root.render(
        h(
          StrictMode,
          null,
          h(ReviewGate, {
            locale: 'zh-CN',
            tenantId: 'tnt-gate-01',
            currentStaffId: STAFF_INITIATOR,
            currentStaffDisplayName: '李运营',
            nowProvider: () => currentNowMs,
          }),
        ),
      ),
    )

    const submitFormEl = host.querySelector<HTMLFormElement>('form[data-review-gate-submit-form]')
    expect(submitFormEl).not.toBeNull()
    const reasonInput = submitFormEl?.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')
    expect(reasonInput).not.toBeNull()

    // 1. 理由不足 4 字时拦截并聚焦错误字段
    await act(async () => {
      if (reasonInput) setControlValue(reasonInput, '太短')
      if (submitFormEl) submitForm(submitFormEl)
    })
    expect(reasonInput?.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(reasonInput)

    // 2. 填写 ≥4 字有效理由提交（默认 SECOND_PERSON 双人复核）
    await act(async () => {
      if (reasonInput) setControlValue(reasonInput, '核实商户仿牌投诉属实，申请冻结租户发布与结算权限')
    })
    await act(async () => {
      if (submitFormEl) submitForm(submitFormEl)
    })

    // 出现待复核卡片、展示“站点目前仍在线，复核生效后才变更状态”提示
    const onlineBanner = host.querySelector('[data-review-gate-online-banner]')
    expect(onlineBanner).not.toBeNull()
    expect(onlineBanner?.textContent).toContain('站点目前仍在线，复核生效后才变更状态')

    // 发起人视角严禁渲染“批准复核”按钮，且明确提示“不能复核自己发起的处置”
    expect(host.querySelector('button[data-review-gate-action="open-approve"]')).toBeNull()
    const selfBlock = host.querySelector('[data-review-gate-self-block]')
    expect(selfBlock).not.toBeNull()
    expect(selfBlock?.textContent).toContain('不能复核自己发起的处置')

    // 3. 切换为第二位独立复核员工视角（currentStaffId = STAFF_REVIEWER）
    currentNowMs = FIXED_NOW_MS + 120_000 // 2026-12-15 14:02:00 UTC+8
    await act(async () =>
      root.render(
        h(
          StrictMode,
          null,
          h(ReviewGate, {
            locale: 'zh-CN',
            tenantId: 'tnt-gate-01',
            currentStaffId: STAFF_REVIEWER,
            currentStaffDisplayName: '陈复核',
            nowProvider: () => currentNowMs,
          }),
        ),
      ),
    )

    expect(host.querySelector('[data-review-gate-self-block]')).toBeNull()
    const openApproveBtn = host.querySelector<HTMLButtonElement>('button[data-review-gate-action="open-approve"]')
    expect(openApproveBtn).not.toBeNull()

    // 打开原生 <dialog> TOTP step-up 弹层，验证无冗余 role/aria-modal 与 Esc 回焦
    await act(async () => {
      openApproveBtn?.focus()
      openApproveBtn?.click()
    })
    const stepUpDialog = host.querySelector<HTMLDialogElement>('dialog[data-review-gate-modal="totp-step-up"]')
    expect(stepUpDialog?.hasAttribute('open')).toBe(true)
    expect(stepUpDialog?.getAttribute('role')).toBeNull()
    expect(stepUpDialog?.getAttribute('aria-modal')).toBeNull()
    expect(stepUpDialog?.getAttribute('aria-labelledby')).toBeTruthy()

    await act(async () => {
      stepUpDialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(stepUpDialog?.hasAttribute('open')).toBe(false)
    expect(document.activeElement).toBe(openApproveBtn)

    // 重新打开并校验非法 TOTP 与短复核理由拦截
    await act(async () => {
      openApproveBtn?.click()
    })
    const stepUpForm = stepUpDialog?.querySelector<HTMLFormElement>('form')
    const totpInput = stepUpDialog?.querySelector<HTMLInputElement>('input[name="totpCode"]')
    const reviewReasonInput = stepUpDialog?.querySelector<HTMLTextAreaElement>('textarea[name="reviewReason"]')
    expect(totpInput?.getAttribute('inputmode')).toBe('numeric')
    expect(totpInput?.getAttribute('autocomplete')).toBe('one-time-code')

    await act(async () => {
      if (totpInput) setControlValue(totpInput, '12a')
      if (reviewReasonInput) setControlValue(reviewReasonInput, '好')
      if (stepUpForm) submitForm(stepUpForm)
    })
    expect(totpInput?.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(totpInput)

    // 填入合法 6 位 TOTP 与 ≥4 字复核理由完成批准
    await act(async () => {
      if (totpInput) setControlValue(totpInput, '246810')
      if (reviewReasonInput) setControlValue(reviewReasonInput, '已独立核实举报证据链与商户通知记录，批准立即执行冻结')
    })
    await act(async () => {
      if (stepUpForm) submitForm(stepUpForm)
    })

    expect(stepUpDialog?.hasAttribute('open')).toBe(false)
    // 生效后不再展示“站点目前仍在线”提示，并渲染完整回执卡片（动作、UTC+8 生效时间、复核人、审计编号）
    expect(host.querySelector('[data-review-gate-online-banner]')).toBeNull()
    const receipt = host.querySelector('[data-review-gate-receipt]')
    expect(receipt).not.toBeNull()
    expect(receipt?.querySelector('[data-receipt-field="action"]')?.textContent).toBeTruthy()
    expect(receipt?.querySelector('[data-receipt-field="effectiveAt"]')?.textContent).toContain('2026-12-15 14:02:00 UTC+8')
    expect(receipt?.querySelector('[data-receipt-field="reviewer"]')?.textContent).toContain('陈复核')
    expect(receipt?.querySelector('[data-receipt-field="auditRef"]')?.textContent).toMatch(/^AUD-/)
  })

  it('支持 DELAYED 单人值守延时模式（拒绝过去时刻、展示倒计时与到点转入待事后复查）及撤销排程（REVOKED 终态）', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW_MS)

    await act(async () =>
      root.render(
        h(
          StrictMode,
          null,
          h(ReviewGate, {
            locale: 'zh-CN',
            tenantId: 'tnt-delayed-02',
            currentStaffId: STAFF_INITIATOR,
            currentStaffDisplayName: '李运营',
            nowProvider: () => currentNowMs,
          }),
        ),
      ),
    )

    const submitFormEl = host.querySelector<HTMLFormElement>('form[data-review-gate-submit-form]')
    const delayedRadio = submitFormEl?.querySelector<HTMLInputElement>('input[type="radio"][name="reviewMode"][value="DELAYED"]')
    expect(delayedRadio).not.toBeNull()
    await act(async () => {
      delayedRadio?.click()
    })

    const effectiveInput = submitFormEl?.querySelector<HTMLInputElement>('input[name="effectiveAt"]')
    const reasonInput = submitFormEl?.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')
    expect(effectiveInput).not.toBeNull()

    // 1. 选择过去/当前时刻（14:00 UTC+8）必须被拒绝
    await act(async () => {
      if (effectiveInput) setControlValue(effectiveInput, '2026-12-15T14:00')
      if (reasonInput) setControlValue(reasonInput, '单人值班延时冻结涉事违规站点')
      if (submitFormEl) submitForm(submitFormEl)
    })
    expect(effectiveInput?.getAttribute('aria-invalid')).toBe('true')

    // 2. 选择严格晚于当前的未来时刻（14:05 UTC+8）提交成功，展示倒计时与“站点目前仍在线”
    await act(async () => {
      if (effectiveInput) setControlValue(effectiveInput, '2026-12-15T14:05')
    })
    await act(async () => {
      if (submitFormEl) submitForm(submitFormEl)
    })

    expect(host.querySelector('[data-review-gate-status="SCHEDULED_DELAYED"]')).not.toBeNull()
    expect(host.querySelector('[data-review-gate-online-banner]')?.textContent).toContain('站点目前仍在线，复核生效后才变更状态')
    expect(host.querySelector('[data-review-gate-countdown]')?.textContent).toContain('05:00')

    // 3. 测试撤销排程弹窗：少于 4 字拒绝，填写 ≥4 字撤销后进入 REVOKED 终态
    const openRevokeBtn = host.querySelector<HTMLButtonElement>('button[data-review-gate-action="open-revoke"]')
    expect(openRevokeBtn).not.toBeNull()
    await act(async () => {
      openRevokeBtn?.click()
    })
    const revokeDialog = host.querySelector<HTMLDialogElement>('dialog[data-review-gate-modal="revoke-confirm"]')
    expect(revokeDialog?.hasAttribute('open')).toBe(true)
    const revokeForm = revokeDialog?.querySelector<HTMLFormElement>('form')
    const revokeReason = revokeDialog?.querySelector<HTMLTextAreaElement>('textarea[name="revokeReason"]')

    await act(async () => {
      if (revokeReason) setControlValue(revokeReason, '取消')
      if (revokeForm) submitForm(revokeForm)
    })
    expect(revokeReason?.getAttribute('aria-invalid')).toBe('true')

    await act(async () => {
      if (revokeReason) setControlValue(revokeReason, '商户紧急撤下争议商品页面，终止本次延时冻结')
    })
    await act(async () => {
      if (revokeForm) submitForm(revokeForm)
    })

    expect(revokeDialog?.hasAttribute('open')).toBe(false)
    expect(host.querySelector('[data-review-gate-status="REVOKED"]')).not.toBeNull()
    expect(host.querySelector('button[data-review-gate-action="open-revoke"]')).toBeNull()
    expect(host.querySelector('button[data-review-gate-action="open-approve"]')).toBeNull()

    // 4. 再提交一条延时单并推进时钟越过生效时刻 -> 自动进入 POST_REVIEW_REQUIRED 待事后复查态
    await act(async () => {
      if (effectiveInput) setControlValue(effectiveInput, '2026-12-15T14:10')
      if (reasonInput) setControlValue(reasonInput, '第二次单人值守排程延时冻结高危站点')
    })
    await act(async () => {
      if (submitFormEl) submitForm(submitFormEl)
    })
    expect(host.querySelector('[data-review-gate-status="SCHEDULED_DELAYED"]')).not.toBeNull()

    currentNowMs = FIXED_NOW_MS + 10 * 60_000 + 1000
    await act(async () => {
      vi.advanceTimersByTime(2000)
    })
    expect(host.querySelector('[data-review-gate-status="POST_REVIEW_REQUIRED"]')).not.toBeNull()
  })
})

describe('OPS-DUAL-REVIEW-GATE · TenantDetailWorkbench 集成、Tokens v2、min-h-11 与双语纯净度核验', () => {
  it('TenantDetailWorkbench 无缝挂载 <ReviewGate> 并兼容真库 pendingActions（自审拦截与第二人视图）', () => {
    // 1. 默认未接库态正常渲染 <ReviewGate> 且英文模式零中文残留
    const enDefaultHtml = renderToStaticMarkup(
      h(TenantDetailWorkbench, {
        tenantId: 'tnt-en-99',
        locale: 'en',
        initialJitState: 'unrequested',
      }),
    )
    expect(enDefaultHtml).toContain('data-review-gate="tnt-en-99"')
    expect(enDefaultHtml).not.toMatch(/[\u4e00-\u9fff]/)

    // 2. 真库已连接态：存在待复核 TENANT_FREEZE 时，发起人本身看到自审拦截与“站点目前仍在线”，看不到批准按钮
    const pendingDbRecord = {
      id: '99000000-0000-4000-8000-000000000099',
      staffId: STAFF_INITIATOR,
      tenantId: 'a1000000-0000-4000-8000-000000000001',
      actionType: 'TENANT_FREEZE',
      status: 'PENDING_REVIEW' as const,
      riskLevel: 'HIGH' as const,
      reviewMode: 'SECOND_PERSON' as const,
      reason: '真库待复核租户冻结单',
      requestedAt: '2026-12-15T06:00:00.000Z',
      effectiveAt: null,
      reviewedBy: null,
      reviewedAt: null,
      reviewNote: null,
    }
    const mapped = fromOpsStaffActionRecord(pendingDbRecord, pendingDbRecord.tenantId)
    expect(mapped.status).toBe('PENDING_REVIEW')
    expect(mapped.siteRemainsOnline).toBe(true)

    const liveSelfHtml = renderToStaticMarkup(
      h(TenantDetailWorkbench, {
        tenantId: pendingDbRecord.tenantId,
        locale: 'zh-CN',
        liveDetail: {
          connected: true,
          staff: {
            staffId: STAFF_INITIATOR,
            email: 'ops.admin@platform.example',
            displayName: '李运营',
            staffRole: 'PLATFORM_ADMIN',
            opsRole: 'OPS_SUPER_ADMIN',
            preferredLocale: 'zh-CN',
          },
          detail: {
            tenant: {
              tenantId: pendingDbRecord.tenantId,
              slug: 'alpha-lamp',
              legalName: 'Alpha Lamp Manufacturing Sdn Bhd',
              displayNameZh: '阿尔法灯饰',
              country: 'MY',
              trustLevel: 'T1',
              status: 'ACTIVE',
              siteStatus: 'NORMAL',
              industryPack: 'lighting',
              industryPackVersion: '1.0',
              primaryDomain: 'alpha-lamp.sites.example',
              inquiries30dCount: 0,
              openAbuseReportCount: 1,
              createdAt: '2026-12-01T00:00:00.000Z',
              updatedAt: '2026-12-15T06:00:00.000Z',
            },
            edgeRoutes: [{ hostname: 'alpha-lamp.sites.example', siteStatus: 'NORMAL' }],
            pendingActions: [pendingDbRecord],
            recentAuditLogs: [],
          },
        },
      }),
    )
    expect(liveSelfHtml).toContain('站点目前仍在线，复核生效后才变更状态')
    expect(liveSelfHtml).toContain('不能复核自己发起的处置')
    expect(liveSelfHtml).not.toContain('data-review-gate-action="open-approve"')
  })

  it('Tokens v2 零硬编码 hex 色值、全部交互控件具备 min-h-11（>=44px）、中英双语键集对称且无内部规格编号泄漏', () => {
    expect(existsSync(REVIEW_GATE_DIR)).toBe(true)
    const files = readdirSync(REVIEW_GATE_DIR)
    expect(files).toEqual(expect.arrayContaining(['review-gate-model.ts', 'review-gate.tsx', 'messages.zh-CN.json', 'messages.en.json']))

    // 1. 源码零硬编码 hex 色值（#rgb / #rrggbb / #rrggbbaa）
    for (const file of files) {
      const content = readFileSync(join(REVIEW_GATE_DIR, file), 'utf8')
      expect(content, `${file} 严禁硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }

    // 2. 双语文案键集对称、英文零中文、且中英文可见文案均不泄漏 UI-OP-02a / O16 / O31.1 / O34 / R-044 等内部编号
    const zh = JSON.parse(readFileSync(join(REVIEW_GATE_DIR, 'messages.zh-CN.json'), 'utf8')) as Record<string, unknown>
    const en = JSON.parse(readFileSync(join(REVIEW_GATE_DIR, 'messages.en.json'), 'utf8')) as Record<string, unknown>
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

    const internalCodeLeakPattern =
      /\b(?:UI-OP-\d+[a-z]?|O16(?:\.\d+)?|O31(?:\.\d+)?|O34(?:\.\d+)?|R-\d{3}|OPS-DUAL-REVIEW-GATE)\b|模拟|联调原型|prototype|mocked/i
    for (const [k, v] of Object.entries(fz)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `中文文案禁止泄漏内部编号：${k}`).not.toMatch(internalCodeLeakPattern)
    }
    for (const [k, v] of Object.entries(fe)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `英文文案禁止含中文字符：${k}`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `英文文案禁止泄漏内部编号：${k}`).not.toMatch(internalCodeLeakPattern)
    }

    // 3. 渲染 <ReviewGate>（含待复核项与原生 <dialog> 控件）验证全部按钮、输入框、下拉框、文本域均具备 min-h-11（>=44px）
    const samplePending = submitReviewGateAction({
      id: 'rg-check-controls',
      auditRef: 'AUD-20261215-0099',
      tenantId: 'tnt-controls',
      actionType: 'TENANT_FREEZE',
      riskLevel: 'HIGH',
      reviewMode: 'SECOND_PERSON',
      initiatorStaffId: STAFF_INITIATOR,
      reason: '检查全部交互控件尺寸与双语纯净度',
      nowMs: FIXED_NOW_MS,
    })
    if (!samplePending.ok) throw new Error('expected samplePending ok')

    for (const locale of ['zh-CN', 'en'] as const) {
      const container = document.createElement('div')
      container.innerHTML = renderToStaticMarkup(
        h(ReviewGate, {
          locale,
          tenantId: 'tnt-controls',
          currentStaffId: STAFF_REVIEWER,
          initialRecords: [samplePending.record],
          nowProvider: () => FIXED_NOW_MS,
        }),
      )
      expect(container.textContent ?? '').not.toMatch(internalCodeLeakPattern)
      if (locale === 'en') {
        expect(container.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }

      const controls = Array.from(container.querySelectorAll<HTMLElement>('button, select, textarea, input:not([type="radio"]):not([type="checkbox"])'))
      expect(controls.length).toBeGreaterThanOrEqual(6)
      for (const ctrl of controls) {
        expect(ctrl.className, `${locale} 控件 <${ctrl.tagName.toLowerCase()}> 必须具备 min-h-11`).toContain('min-h-11')
      }
      for (const radio of Array.from(container.querySelectorAll<HTMLInputElement>('input[type="radio"]'))) {
        expect(radio.closest('label')?.className ?? '', '单选框触控容器 label 必须具备 min-h-11').toContain('min-h-11')
      }
    }
  })
})
