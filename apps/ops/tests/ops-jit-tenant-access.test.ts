// @vitest-environment happy-dom
// OPS-JIT-TENANT-ACCESS 独立验收测试（J2-03 测试先行）：
// 1. 申请表单与参数守卫：强制单一授权范围（inquiries / profile / kyb_documents / appeal_evidence / risk_records）、
//    ≥4 字业务理由、有效时长（15 / 30 / 60 分钟）及单人延时未来时刻校验，映射 TENANT_DATA_ACCESS / KYB_DOCUMENT_VIEW；
// 2. 完整 9 态状态机闭环：SELF（self_review_forbidden）、MFA_FAILED（6 位 TOTP 校验失败）、WAIT（延时生效期内不可读）、
//    ACT（限时只读倒计时）、REV（单人延时生效后进入事后复查态）、CANCEL（主动撤销）、SCOPE（跨范围读取 403 scope_mismatch）、
//    STALE（关联工单关闭或倒计时归零自动收回访问权）、STOP（紧急中止访问）；
// 3. 无授权读取硬拦截（403 jit_access_required）与有效读取可见水印（“本次读取已留痕 · 审计号 #...” + 员工 + 范围 + UTC+8 时间）及追加 auditLog；
// 4. TenantDetailWorkbench 零破坏集成、Tokens v2 零硬编码 hex、全交互控件 min-h-11（>=44px）、中英双语键集对称零混排且无内部编号泄漏。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  approveJitAccessRequest,
  cancelJitAccessRequest,
  canStaffApproveJitAccess,
  closeLinkedTicketJitAccess,
  createInitialJitAccessSession,
  emergencyStopJitAccess,
  formatJitKualaLumpurDateTime,
  JIT_ACCESS_SCOPES,
  JIT_DURATION_MINUTES,
  JIT_NINE_STATES,
  type JitAccessScope,
  type JitCoreNineState,
  matureDelayedJitAccess,
  readJitTenantSummary,
  resolveJitStaffActionMeta,
  submitJitAccessRequest,
  syncJitAccessLifecycle,
} from '@/components/jit-access/jit-access-model'
import { JitAccessPanel } from '@/components/jit-access/jit-access-panel'
import { TenantDetailWorkbench } from '@/components/workbench/tenant-detail'

const here = dirname(fileURLToPath(import.meta.url))
const JIT_ACCESS_DIR = join(here, '../src/components/jit-access')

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

describe('OPS-JIT-TENANT-ACCESS · 纯状态机不变量、9 态全覆盖、无授权 403 与范围隔离守卫', () => {
  it('严格校验单一授权范围、15/30/60 分钟时长、≥4 字理由及单人延时未来时刻，且无生效授权读取一律返回 403 jit_access_required', () => {
    expect(JIT_ACCESS_SCOPES).toEqual(['inquiries', 'profile', 'kyb_documents', 'appeal_evidence', 'risk_records'])
    expect(JIT_DURATION_MINUTES).toEqual([15, 30, 60])
    expect(resolveJitStaffActionMeta('kyb_documents')).toEqual({
      actionType: 'KYB_DOCUMENT_VIEW',
      confidential: false,
    })
    for (const scope of ['inquiries', 'profile', 'appeal_evidence', 'risk_records'] as const) {
      expect(resolveJitStaffActionMeta(scope)).toEqual({
        actionType: 'TENANT_DATA_ACCESS',
        confidential: true,
      })
    }

    const base = createInitialJitAccessSession({ tenantId: 'tnt-alpha-01', ticketId: 'TKT-1001' })
    expect(base.state).toBe('UNREQUESTED')

    // 1. 未申请态（UNREQUESTED）读取返回 403 jit_access_required
    const unrequestedRead = readJitTenantSummary(base, {
      requestedScope: 'inquiries',
      readerStaffId: STAFF_INITIATOR,
      nowMs: FIXED_NOW_MS,
    })
    expect(unrequestedRead.ok).toBe(false)
    if (unrequestedRead.ok) throw new Error('expected 403')
    expect(unrequestedRead.status).toBe(403)
    expect(unrequestedRead.errorCode).toBe('jit_access_required')
    expect(unrequestedRead.session.auditLog).toHaveLength(0)

    // 2. 非法范围、非法时长、短于 4 字理由与过去延时时刻一律拦截
    expect(
      submitJitAccessRequest(base, {
        scope: 'all_data' as unknown as JitAccessScope,
        durationMinutes: 30,
        reviewMode: 'SECOND_PERSON',
        initiatorStaffId: STAFF_INITIATOR,
        reason: '核查工单关联询盘投递失败原因',
        nowMs: FIXED_NOW_MS,
      }),
    ).toMatchObject({ ok: false, errorCode: 'invalid_scope' })

    expect(
      submitJitAccessRequest(base, {
        scope: 'inquiries',
        durationMinutes: 45 as unknown as 30,
        reviewMode: 'SECOND_PERSON',
        initiatorStaffId: STAFF_INITIATOR,
        reason: '核查工单关联询盘投递失败原因',
        nowMs: FIXED_NOW_MS,
      }),
    ).toMatchObject({ ok: false, errorCode: 'invalid_duration' })

    for (const shortReason of ['', '   ', '排障', 'abc']) {
      expect(
        submitJitAccessRequest(base, {
          scope: 'profile',
          durationMinutes: 15,
          reviewMode: 'SECOND_PERSON',
          initiatorStaffId: STAFF_INITIATOR,
          reason: shortReason,
          nowMs: FIXED_NOW_MS,
        }),
      ).toMatchObject({ ok: false, errorCode: 'reason_too_short' })
    }

    expect(
      submitJitAccessRequest(base, {
        scope: 'risk_records',
        durationMinutes: 30,
        reviewMode: 'DELAYED',
        scheduledEffectiveAt: new Date(FIXED_NOW_MS).toISOString(),
        initiatorStaffId: STAFF_INITIATOR,
        reason: '夜间单人值守核查争议账单风控摘要',
        nowMs: FIXED_NOW_MS,
      }),
    ).toMatchObject({ ok: false, errorCode: 'effective_at_must_be_future' })
  })

  it('完整走通 9 态状态机（SELF / MFA_FAILED / WAIT / ACT / REV / CANCEL / SCOPE / STALE / STOP）与水印审计追加', () => {
    const visitedNineStates = new Set<JitCoreNineState>()
    const initial = createInitialJitAccessSession({ tenantId: 'tnt-nine-01', ticketId: 'TKT-9001' })

    // 分支一：主动撤销（CANCEL）与延时等待（WAIT -> REV）
    const delayedStartMs = FIXED_NOW_MS + 5 * 60_000
    const waitRes = submitJitAccessRequest(initial, {
      scope: 'appeal_evidence',
      durationMinutes: 15,
      reviewMode: 'DELAYED',
      scheduledEffectiveAt: new Date(delayedStartMs).toISOString(),
      initiatorStaffId: STAFF_INITIATOR,
      initiatorDisplayName: '李运营',
      reason: '夜间单人值守核对商户一次申诉提交的证据索引',
      nowMs: FIXED_NOW_MS,
    })
    expect(waitRes.ok).toBe(true)
    if (!waitRes.ok) throw new Error('expected WAIT ok')
    expect(waitRes.session.state).toBe('WAIT')
    visitedNineStates.add('WAIT')

    // WAIT 期间严禁读取（返回 403 jit_access_required）
    const waitRead = readJitTenantSummary(waitRes.session, {
      requestedScope: 'appeal_evidence',
      readerStaffId: STAFF_INITIATOR,
      nowMs: FIXED_NOW_MS + 60_000,
    })
    expect(waitRead).toMatchObject({ ok: false, status: 403, errorCode: 'jit_access_required' })

    // 从 WAIT 主动撤销 -> CANCEL，撤销后读取返回 403 jit_access_required
    const cancelled = cancelJitAccessRequest(waitRes.session, {
      cancelledByStaffId: STAFF_INITIATOR,
      reason: '商户已撤回重复申诉单，主动取消本次只读申请',
      nowMs: FIXED_NOW_MS + 90_000,
    })
    expect(cancelled.ok).toBe(true)
    if (!cancelled.ok) throw new Error('expected CANCEL ok')
    expect(cancelled.session.state).toBe('CANCEL')
    visitedNineStates.add('CANCEL')
    expect(
      readJitTenantSummary(cancelled.session, {
        requestedScope: 'appeal_evidence',
        readerStaffId: STAFF_INITIATOR,
        nowMs: FIXED_NOW_MS + 100_000,
      }),
    ).toMatchObject({ ok: false, status: 403, errorCode: 'jit_access_required' })

    // WAIT 到点成熟 -> REV（单人延时生效后进入事后复查态）
    const maturedRev = matureDelayedJitAccess(waitRes.session, delayedStartMs)
    expect(maturedRev.ok).toBe(true)
    if (!maturedRev.ok) throw new Error('expected REV ok')
    expect(maturedRev.session.state).toBe('REV')
    expect(maturedRev.session.postReviewRequired).toBe(true)
    visitedNineStates.add('REV')

    // REV 有效窗口内允许读取本范围摘要并追加水印审计，但发起人不能对自己执行事后复查
    const revRead = readJitTenantSummary(maturedRev.session, {
      requestedScope: 'appeal_evidence',
      readerStaffId: STAFF_INITIATOR,
      readerDisplayName: '李运营',
      nowMs: delayedStartMs + 30_000,
    })
    expect(revRead.ok).toBe(true)
    if (!revRead.ok) throw new Error('expected REV read ok')
    expect(revRead.session.auditLog).toHaveLength(1)

    const revSelfAttempt = approveJitAccessRequest(revRead.session, {
      reviewerStaffId: STAFF_INITIATOR,
      totpCode: '246810',
      reason: '发起人尝试自己事后复查自己的延时读取',
      nowMs: delayedStartMs + 45_000,
    })
    expect(revSelfAttempt).toMatchObject({ ok: false, status: 403, errorCode: 'self_review_forbidden' })
    expect(revSelfAttempt.session.state).toBe('SELF')

    // 分支二：双人复核申请 -> SELF -> MFA_FAILED -> ACT -> 水印读取 -> SCOPE -> STALE（工单关闭 & 倒计时归零） -> STOP
    const pendingRes = submitJitAccessRequest(initial, {
      scope: 'inquiries',
      durationMinutes: 30,
      reviewMode: 'SECOND_PERSON',
      initiatorStaffId: STAFF_INITIATOR,
      initiatorDisplayName: '李运营',
      ticketId: 'TKT-9002',
      reason: '排查商户反馈的买家询盘通知退信问题',
      nowMs: FIXED_NOW_MS,
    })
    expect(pendingRes.ok).toBe(true)
    if (!pendingRes.ok) throw new Error('expected PENDING_REVIEW ok')
    expect(pendingRes.session.state).toBe('PENDING_REVIEW')

    // 1) SELF：发起人尝试自审被 403 self_review_forbidden 拦截且不可读
    expect(canStaffApproveJitAccess(pendingRes.session, STAFF_INITIATOR)).toEqual({
      allowed: false,
      errorCode: 'self_review_forbidden',
    })
    const selfRes = approveJitAccessRequest(pendingRes.session, {
      reviewerStaffId: STAFF_INITIATOR,
      totpCode: '246810',
      reason: '发起人尝试批准自己的只读申请',
      nowMs: FIXED_NOW_MS + 10_000,
    })
    expect(selfRes).toMatchObject({ ok: false, status: 403, errorCode: 'self_review_forbidden' })
    expect(selfRes.session.state).toBe('SELF')
    visitedNineStates.add('SELF')
    expect(
      readJitTenantSummary(selfRes.session, {
        requestedScope: 'inquiries',
        readerStaffId: STAFF_INITIATOR,
        nowMs: FIXED_NOW_MS + 15_000,
      }),
    ).toMatchObject({ ok: false, status: 403, errorCode: 'jit_access_required' })

    // 2) MFA_FAILED：第二位复核员工输入非法或错误 6 位 TOTP 进入 MFA_FAILED 且不可读
    const mfaBadFormat = approveJitAccessRequest(selfRes.session, {
      reviewerStaffId: STAFF_REVIEWER,
      totpCode: '12a45',
      expectedTotpCode: '246810',
      reason: '独立核实工单存在退信异常准予只读排查',
      nowMs: FIXED_NOW_MS + 20_000,
    })
    expect(mfaBadFormat).toMatchObject({ ok: false, status: 401, errorCode: 'mfa_totp_failed' })
    expect(mfaBadFormat.session.state).toBe('MFA_FAILED')

    const mfaMismatch = approveJitAccessRequest(mfaBadFormat.session, {
      reviewerStaffId: STAFF_REVIEWER,
      totpCode: '000000',
      expectedTotpCode: '246810',
      reason: '独立核实工单存在退信异常准予只读排查',
      nowMs: FIXED_NOW_MS + 25_000,
    })
    expect(mfaMismatch).toMatchObject({ ok: false, status: 401, errorCode: 'mfa_totp_failed' })
    expect(mfaMismatch.session.state).toBe('MFA_FAILED')
    expect(mfaMismatch.session.mfaFailureCount).toBe(2)
    visitedNineStates.add('MFA_FAILED')
    expect(
      readJitTenantSummary(mfaMismatch.session, {
        requestedScope: 'inquiries',
        readerStaffId: STAFF_INITIATOR,
        nowMs: FIXED_NOW_MS + 26_000,
      }),
    ).toMatchObject({ ok: false, status: 403, errorCode: 'jit_access_required' })

    // 3) ACT：第二位独立复核人通过 6 位 TOTP 与 ≥4 字理由批准生效
    const approveAtMs = FIXED_NOW_MS + 60_000 // 14:01:00 UTC+8
    const actRes = approveJitAccessRequest(mfaMismatch.session, {
      reviewerStaffId: STAFF_REVIEWER,
      reviewerDisplayName: '陈复核',
      totpCode: '246810',
      expectedTotpCode: '246810',
      reason: '已核对工单编号与退信日志，批准 30 分钟询盘摘要只读',
      nowMs: approveAtMs,
    })
    expect(actRes.ok).toBe(true)
    if (!actRes.ok) throw new Error('expected ACT ok')
    expect(actRes.session.state).toBe('ACT')
    visitedNineStates.add('ACT')

    // 有效读取：生成水印标识并每次读取均追加一条只读审计记录
    const firstReadMs = approveAtMs + 30_000 // 14:01:30 UTC+8
    const read1 = readJitTenantSummary(actRes.session, {
      requestedScope: 'inquiries',
      readerStaffId: STAFF_INITIATOR,
      readerDisplayName: '李运营',
      nowMs: firstReadMs,
    })
    expect(read1.ok).toBe(true)
    if (!read1.ok) throw new Error('expected read1 ok')
    expect(read1.status).toBe(200)
    expect(read1.summary.watermarkBadge).toMatch(/^#JIT-AUD-20261215-/)
    expect(read1.summary.readAtKl).toBe(formatJitKualaLumpurDateTime(firstReadMs))
    expect(read1.session.auditLog).toHaveLength(1)

    const read2 = readJitTenantSummary(read1.session, {
      requestedScope: 'inquiries',
      readerStaffId: STAFF_INITIATOR,
      readerDisplayName: '李运营',
      nowMs: firstReadMs + 15_000,
    })
    expect(read2.ok).toBe(true)
    if (!read2.ok) throw new Error('expected read2 ok')
    expect(read2.session.auditLog).toHaveLength(2)
    expect(read2.session.auditLog[0]?.auditId).not.toBe(read2.session.auditLog[1]?.auditId)

    // 4) SCOPE：尝试跨范围读取非授权范围（kyb_documents / risk_records）严格返回 403 scope_mismatch 且不追加有效读取审计
    for (const otherScope of ['kyb_documents', 'profile', 'appeal_evidence', 'risk_records'] as const) {
      const scopeBlocked = readJitTenantSummary(read2.session, {
        requestedScope: otherScope,
        readerStaffId: STAFF_INITIATOR,
        nowMs: firstReadMs + 20_000,
      })
      expect(scopeBlocked).toMatchObject({ ok: false, status: 403, errorCode: 'scope_mismatch' })
      expect(scopeBlocked.session.state).toBe('SCOPE')
      expect(scopeBlocked.session.lastDeniedScope).toBe(otherScope)
      expect(scopeBlocked.session.auditLog).toHaveLength(2)
      visitedNineStates.add('SCOPE')
    }

    // 5) STALE（工单关闭自动收回 + 倒计时归零自动收回）：一旦失效读取返回 403 jit_access_required
    const ticketClosedStale = closeLinkedTicketJitAccess(read2.session, { nowMs: firstReadMs + 40_000 })
    expect(ticketClosedStale.ok).toBe(true)
    if (!ticketClosedStale.ok) throw new Error('expected ticket closed STALE')
    expect(ticketClosedStale.session.state).toBe('STALE')
    expect(ticketClosedStale.session.staleReason).toBe('ticket_closed')
    visitedNineStates.add('STALE')
    expect(
      readJitTenantSummary(ticketClosedStale.session, {
        requestedScope: 'inquiries',
        readerStaffId: STAFF_INITIATOR,
        nowMs: firstReadMs + 45_000,
      }),
    ).toMatchObject({ ok: false, status: 403, errorCode: 'jit_access_required' })

    const expiredAtMs = approveAtMs + 30 * 60_000
    const countdownStale = syncJitAccessLifecycle(read2.session, { nowMs: expiredAtMs })
    expect(countdownStale.state).toBe('STALE')
    expect(countdownStale.staleReason).toBe('countdown_expired')
    expect(
      readJitTenantSummary(countdownStale, {
        requestedScope: 'inquiries',
        readerStaffId: STAFF_INITIATOR,
        nowMs: expiredAtMs + 1000,
      }),
    ).toMatchObject({ ok: false, status: 403, errorCode: 'jit_access_required' })

    // 6) STOP：紧急中止访问立即收回权限，后续读取严格返回 403 jit_access_required
    const stopped = emergencyStopJitAccess(read2.session, {
      stoppedByStaffId: STAFF_REVIEWER,
      reason: '安全巡检发现工单关联租户变更，紧急中止当前临时只读会话',
      nowMs: firstReadMs + 50_000,
    })
    expect(stopped.ok).toBe(true)
    if (!stopped.ok) throw new Error('expected STOP ok')
    expect(stopped.session.state).toBe('STOP')
    visitedNineStates.add('STOP')
    expect(
      readJitTenantSummary(stopped.session, {
        requestedScope: 'inquiries',
        readerStaffId: STAFF_INITIATOR,
        nowMs: firstReadMs + 55_000,
      }),
    ).toMatchObject({ ok: false, status: 403, errorCode: 'jit_access_required' })

    expect(Array.from(visitedNineStates).sort()).toEqual([...JIT_NINE_STATES].sort())
  })
})

describe('OPS-JIT-TENANT-ACCESS · <JitAccessPanel> 交互闭环、水印留痕、跨范围拦截与自动失效', () => {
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

  it('走通无授权 403 拦截 -> 申请 -> 自审拦截 -> TOTP 失败 MFA_FAILED -> 第二人批准 ACT -> 水印读取追加审计 -> 跨范围 403 SCOPE -> 到期自动刷新 STALE', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW_MS)

    await act(async () =>
      root.render(
        h(
          StrictMode,
          null,
          h(JitAccessPanel, {
            locale: 'zh-CN',
            tenantId: 'tnt-ui-01',
            currentStaffId: STAFF_INITIATOR,
            currentStaffDisplayName: '李运营',
            expectedTotpCode: '246810',
            nowProvider: () => currentNowMs,
          }),
        ),
      ),
    )

    // 1. 未申请态直接点击读取 -> 展示 403 jit_access_required 硬拦截告警且不渲染只读摘要
    const readBtn = host.querySelector<HTMLButtonElement>('button[data-jit-action="read-summary"]')
    expect(readBtn).not.toBeNull()
    await act(async () => {
      readBtn?.click()
    })
    const guardAlert = host.querySelector('[data-jit-guard-alert]')
    expect(guardAlert?.getAttribute('data-jit-http-status')).toBe('403')
    expect(guardAlert?.getAttribute('data-jit-error-code')).toBe('jit_access_required')
    expect(host.querySelector('[data-jit-readonly-summary]')).toBeNull()

    // 2. 申请表单校验：理由不足 4 字拦截并移焦至理由框
    const requestForm = host.querySelector<HTMLFormElement>('form[data-jit-request-form]')
    const kybScopeRadio = requestForm?.querySelector<HTMLInputElement>('input[type="radio"][name="jitScope"][value="kyb_documents"]')
    const duration15Radio = requestForm?.querySelector<HTMLInputElement>('input[type="radio"][name="jitDuration"][value="15"]')
    const reasonInput = requestForm?.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')
    expect(kybScopeRadio).not.toBeNull()
    expect(duration15Radio).not.toBeNull()
    expect(reasonInput).not.toBeNull()

    await act(async () => {
      kybScopeRadio?.click()
      duration15Radio?.click()
      if (reasonInput) setControlValue(reasonInput, '核查')
      if (requestForm) submitForm(requestForm)
    })
    expect(reasonInput?.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(reasonInput)

    // 3. 填写 ≥4 字有效业务理由提交申请 -> 发起人视角隐藏批准按钮并展示自审拦截提示
    await act(async () => {
      if (reasonInput) setControlValue(reasonInput, '核查企业验证补件登记文件摘要与签发日期')
    })
    await act(async () => {
      if (requestForm) submitForm(requestForm)
    })
    expect(host.querySelector('[data-jit-access-state="PENDING_REVIEW"]')).not.toBeNull()
    expect(host.querySelector('button[data-jit-action="open-approve"]')).toBeNull()
    expect(host.querySelector('[data-jit-self-block]')?.textContent).toBeTruthy()

    // 4. 切换为第二位独立复核员工视角，打开原生 <dialog> TOTP 验证弹层
    currentNowMs = FIXED_NOW_MS + 60_000 // 2026-12-15 14:01:00 UTC+8
    await act(async () =>
      root.render(
        h(
          StrictMode,
          null,
          h(JitAccessPanel, {
            locale: 'zh-CN',
            tenantId: 'tnt-ui-01',
            currentStaffId: STAFF_REVIEWER,
            currentStaffDisplayName: '陈复核',
            expectedTotpCode: '246810',
            nowProvider: () => currentNowMs,
          }),
        ),
      ),
    )

    const openApproveBtn = host.querySelector<HTMLButtonElement>('button[data-jit-action="open-approve"]')
    expect(openApproveBtn).not.toBeNull()
    await act(async () => {
      openApproveBtn?.focus()
      openApproveBtn?.click()
    })

    const approveDialog = host.querySelector<HTMLDialogElement>('dialog[data-jit-modal="totp-approve"]')
    expect(approveDialog?.hasAttribute('open')).toBe(true)
    expect(approveDialog?.getAttribute('role')).toBeNull()
    expect(approveDialog?.getAttribute('aria-modal')).toBeNull()

    // Esc 关闭弹层并回焦触发按钮
    await act(async () => {
      approveDialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(approveDialog?.hasAttribute('open')).toBe(false)
    expect(document.activeElement).toBe(openApproveBtn)

    // 重新打开并输入错误 6 位 TOTP -> 状态进入 MFA_FAILED 并聚焦 TOTP 输入框
    await act(async () => {
      openApproveBtn?.click()
    })
    const approveForm = approveDialog?.querySelector<HTMLFormElement>('form')
    const totpInput = approveDialog?.querySelector<HTMLInputElement>('input[name="totpCode"]')
    const reviewReasonInput = approveDialog?.querySelector<HTMLTextAreaElement>('textarea[name="reviewReason"]')
    expect(totpInput?.getAttribute('inputmode')).toBe('numeric')
    expect(totpInput?.getAttribute('autocomplete')).toBe('one-time-code')

    await act(async () => {
      if (totpInput) setControlValue(totpInput, '999999')
      if (reviewReasonInput) setControlValue(reviewReasonInput, '独立核对补件工单编号无误准予只读查看')
      if (approveForm) submitForm(approveForm)
    })
    expect(host.querySelector('[data-jit-access-state="MFA_FAILED"]')).not.toBeNull()
    expect(totpInput?.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(totpInput)

    // 输入正确 6 位 TOTP 批准 -> 状态进入 ACT 并启动 15:00 倒计时
    await act(async () => {
      if (totpInput) setControlValue(totpInput, '246810')
    })
    await act(async () => {
      if (approveForm) submitForm(approveForm)
    })
    expect(approveDialog?.hasAttribute('open')).toBe(false)
    expect(host.querySelector('[data-jit-access-state="ACT"]')).not.toBeNull()
    expect(host.querySelector('[data-jit-access-countdown]')?.textContent).toContain('15:00')

    // 5. 读取已授权范围（kyb_documents） -> 渲染可见水印与只读摘要区，并追加审计记录行
    const readScopeSelect = host.querySelector<HTMLSelectElement>('select[data-jit-read-scope-select]')
    expect(readScopeSelect?.value).toBe('kyb_documents')
    currentNowMs = FIXED_NOW_MS + 90_000 // 2026-12-15 14:01:30 UTC+8
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-jit-action="read-summary"]')?.click()
    })

    const summaryCard = host.querySelector('[data-jit-readonly-summary="kyb_documents"]')
    const watermark = host.querySelector('[data-jit-watermark]')
    expect(summaryCard).not.toBeNull()
    expect(watermark?.textContent).toContain('本次读取已留痕 · 审计号 #JIT-AUD-')
    expect(watermark?.textContent).toContain('陈复核')
    expect(watermark?.textContent).toContain('2026-12-15 14:01:30 UTC+8')
    expect(host.querySelectorAll('[data-jit-audit-row]').length).toBe(1)

    // 再次有效读取 -> 追加第 2 条审计记录
    currentNowMs = FIXED_NOW_MS + 105_000
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-jit-action="read-summary"]')?.click()
    })
    expect(host.querySelectorAll('[data-jit-audit-row]').length).toBe(2)

    // 6. 切换至未授权范围（risk_records）尝试读取 -> 进入 SCOPE 态、展示 403 scope_mismatch 告警并隐藏只读摘要
    await act(async () => {
      if (readScopeSelect) setControlValue(readScopeSelect, 'risk_records')
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-jit-action="read-summary"]')?.click()
    })
    expect(host.querySelector('[data-jit-access-state="SCOPE"]')).not.toBeNull()
    const scopeAlert = host.querySelector('[data-jit-guard-alert]')
    expect(scopeAlert?.getAttribute('data-jit-http-status')).toBe('403')
    expect(scopeAlert?.getAttribute('data-jit-error-code')).toBe('scope_mismatch')
    expect(host.querySelector('[data-jit-readonly-summary]')).toBeNull()
    expect(host.querySelectorAll('[data-jit-audit-row]').length).toBe(2)

    // 7. 倒计时结束 -> 自动收回访问权并刷新到 STALE 失效态
    currentNowMs = FIXED_NOW_MS + 60_000 + 15 * 60_000 + 1000
    await act(async () => {
      vi.advanceTimersByTime(2000)
    })
    expect(host.querySelector('[data-jit-access-state="STALE"]')).not.toBeNull()
    expect(host.querySelector('[data-jit-readonly-summary]')).toBeNull()
  })

  it('支持单人值守延时 WAIT -> REV 事后复查、主动撤销 CANCEL、关联工单关闭自动失效 STALE 与紧急中止 STOP', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW_MS)

    await act(async () =>
      root.render(
        h(
          StrictMode,
          null,
          h(JitAccessPanel, {
            locale: 'zh-CN',
            tenantId: 'tnt-ui-02',
            currentStaffId: STAFF_INITIATOR,
            currentStaffDisplayName: '李运营',
            defaultTicketId: 'TKT-8801',
            nowProvider: () => currentNowMs,
          }),
        ),
      ),
    )

    const requestForm = host.querySelector<HTMLFormElement>('form[data-jit-request-form]')
    const delayedModeRadio = requestForm?.querySelector<HTMLInputElement>('input[type="radio"][name="jitReviewMode"][value="DELAYED"]')
    await act(async () => {
      delayedModeRadio?.click()
    })

    const scheduledInput = requestForm?.querySelector<HTMLInputElement>('input[name="scheduledEffectiveAt"]')
    const reasonInput = requestForm?.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')

    // 1. 提交单人延时申请进入 WAIT，延时期间尝试读取严格拦截 403，随后主动撤销进入 CANCEL
    await act(async () => {
      if (scheduledInput) setControlValue(scheduledInput, '2026-12-15T14:05')
      if (reasonInput) setControlValue(reasonInput, '夜间单人值守核查工单关联企业资料摘要')
      if (requestForm) submitForm(requestForm)
    })
    expect(host.querySelector('[data-jit-access-state="WAIT"]')).not.toBeNull()

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-jit-action="read-summary"]')?.click()
    })
    expect(host.querySelector('[data-jit-guard-alert]')?.getAttribute('data-jit-error-code')).toBe('jit_access_required')

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-jit-action="open-cancel"]')?.click()
    })
    const cancelDialog = host.querySelector<HTMLDialogElement>('dialog[data-jit-modal="cancel-confirm"]')
    expect(cancelDialog?.hasAttribute('open')).toBe(true)
    const cancelReason = cancelDialog?.querySelector<HTMLTextAreaElement>('textarea[name="cancelReason"]')
    const cancelForm = cancelDialog?.querySelector<HTMLFormElement>('form')
    await act(async () => {
      if (cancelReason) setControlValue(cancelReason, '工单误关联租户，主动撤销本次延时申请')
      if (cancelForm) submitForm(cancelForm)
    })
    expect(host.querySelector('[data-jit-access-state="CANCEL"]')).not.toBeNull()

    // 2. 再次提交延时申请，推进时钟越过生效时刻进入 REV（待事后复查态），有效读取后触发关联工单关闭 -> 自动进入 STALE
    await act(async () => {
      if (scheduledInput) setControlValue(scheduledInput, '2026-12-15T14:10')
      if (reasonInput) setControlValue(reasonInput, '重新核对正确工单后发起单人延时只读申请')
      if (requestForm) submitForm(requestForm)
    })
    expect(host.querySelector('[data-jit-access-state="WAIT"]')).not.toBeNull()

    currentNowMs = FIXED_NOW_MS + 10 * 60_000 + 1000
    await act(async () => {
      vi.advanceTimersByTime(2000)
    })
    expect(host.querySelector('[data-jit-access-state="REV"]')).not.toBeNull()

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-jit-action="read-summary"]')?.click()
    })
    expect(host.querySelector('[data-jit-readonly-summary]')).not.toBeNull()

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-jit-action="close-ticket"]')?.click()
    })
    expect(host.querySelector('[data-jit-access-state="STALE"]')).not.toBeNull()
    expect(host.querySelector('[data-jit-readonly-summary]')).toBeNull()

    // 3. 提交第 3 次延时申请生效后触发紧急中止 -> 进入 STOP 并立即收回摘要视图
    await act(async () => {
      if (scheduledInput) setControlValue(scheduledInput, '2026-12-15T14:20')
      if (reasonInput) setControlValue(reasonInput, '核查紧急风控告警关联的交易限制摘要')
      if (requestForm) submitForm(requestForm)
    })
    currentNowMs = FIXED_NOW_MS + 20 * 60_000 + 1000
    await act(async () => {
      vi.advanceTimersByTime(2000)
    })
    expect(host.querySelector('[data-jit-access-state="REV"]')).not.toBeNull()

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-jit-action="read-summary"]')?.click()
    })
    expect(host.querySelector('[data-jit-readonly-summary]')).not.toBeNull()

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-jit-action="open-stop"]')?.click()
    })
    const stopDialog = host.querySelector<HTMLDialogElement>('dialog[data-jit-modal="emergency-stop"]')
    expect(stopDialog?.hasAttribute('open')).toBe(true)
    const stopReason = stopDialog?.querySelector<HTMLTextAreaElement>('textarea[name="stopReason"]')
    const stopForm = stopDialog?.querySelector<HTMLFormElement>('form')
    await act(async () => {
      if (stopReason) setControlValue(stopReason, '安全值班长要求立即中止当前租户只读会话')
      if (stopForm) submitForm(stopForm)
    })
    expect(host.querySelector('[data-jit-access-state="STOP"]')).not.toBeNull()
    expect(host.querySelector('[data-jit-readonly-summary]')).toBeNull()
  })
})

describe('OPS-JIT-TENANT-ACCESS · TenantDetailWorkbench 集成、Tokens v2、min-h-11 与中英双语纯净度', () => {
  it('TenantDetailWorkbench 无缝挂载 <JitAccessPanel> 且与既有 initialJitState 及 <ReviewGate> 100% 兼容', () => {
    const zhHtml = renderToStaticMarkup(
      h(TenantDetailWorkbench, {
        tenantId: 'tnt-int-zh',
        locale: 'zh-CN',
        initialJitState: 'unrequested',
      }),
    )
    expect(zhHtml).toContain('data-jit-access-panel="tnt-int-zh"')
    expect(zhHtml).toContain('data-review-gate="tnt-int-zh"')
    expect(zhHtml).toContain('data-jit-state="unrequested"')

    const enHtml = renderToStaticMarkup(
      h(TenantDetailWorkbench, {
        tenantId: 'tnt-int-en',
        locale: 'en',
        initialJitState: 'authorized',
      }),
    )
    expect(enHtml).toContain('data-jit-access-panel="tnt-int-en"')
    expect(enHtml).toContain('data-review-gate="tnt-int-en"')
    expect(enHtml).toContain('data-jit-state="authorized"')
    expect(enHtml).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('Tokens v2 零硬编码 hex 色值、RSC 纯模型边界、全交互控件 min-h-11（>=44px）、双语键集对称且零内部编号泄漏', () => {
    expect(existsSync(JIT_ACCESS_DIR)).toBe(true)
    const files = readdirSync(JIT_ACCESS_DIR)
    expect(files).toEqual(expect.arrayContaining(['jit-access-model.ts', 'jit-access-panel.tsx', 'messages.zh-CN.json', 'messages.en.json']))

    // 1. jit-access-model.ts 保持纯模型，不声明 use client
    const modelSrc = readFileSync(join(JIT_ACCESS_DIR, 'jit-access-model.ts'), 'utf8').trimStart()
    expect(modelSrc.startsWith("'use client'") || modelSrc.startsWith('"use client"')).toBe(false)

    // 2. 零硬编码 hex 色值
    for (const file of files) {
      const content = readFileSync(join(JIT_ACCESS_DIR, file), 'utf8')
      expect(content, `${file} 严禁硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }

    // 3. 中英双语键集 100% 对称、英文零中文、零内部规格编号泄漏
    const zh = JSON.parse(readFileSync(join(JIT_ACCESS_DIR, 'messages.zh-CN.json'), 'utf8')) as Record<string, unknown>
    const en = JSON.parse(readFileSync(join(JIT_ACCESS_DIR, 'messages.en.json'), 'utf8')) as Record<string, unknown>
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

    const internalCodeLeakPattern = /\b(?:UI-OP-\d+[a-z]?|O15(?:\.\d+)?|O39(?:\.\d+)?|I1-09|R-\d{3}|OPS-JIT-TENANT-ACCESS)\b|模拟|联调原型|prototype|mocked/i
    for (const [k, v] of Object.entries(fz)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `中文文案禁止泄漏内部编号：${k}`).not.toMatch(internalCodeLeakPattern)
    }
    for (const [k, v] of Object.entries(fe)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `英文文案禁止包含中文字符：${k}`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `英文文案禁止泄漏内部编号：${k}`).not.toMatch(internalCodeLeakPattern)
    }

    // 4. 渲染待审批与生效态控件，核验全部 button/select/textarea/input 及单选框容器 label 均具备 min-h-11（>=44px）
    const baseSession = createInitialJitAccessSession({ tenantId: 'tnt-controls', ticketId: 'TKT-44' })
    const pendingRes = submitJitAccessRequest(baseSession, {
      scope: 'inquiries',
      durationMinutes: 30,
      reviewMode: 'SECOND_PERSON',
      initiatorStaffId: STAFF_INITIATOR,
      reason: '核验全部交互控件触控高度与双语渲染纯净度',
      nowMs: FIXED_NOW_MS,
    })
    if (!pendingRes.ok) throw new Error('expected pendingRes ok')

    for (const locale of ['zh-CN', 'en'] as const) {
      const container = document.createElement('div')
      container.innerHTML = renderToStaticMarkup(
        h(JitAccessPanel, {
          locale,
          tenantId: 'tnt-controls',
          currentStaffId: STAFF_REVIEWER,
          initialSession: pendingRes.session,
          nowProvider: () => FIXED_NOW_MS,
        }),
      )
      expect(container.textContent ?? '').not.toMatch(internalCodeLeakPattern)
      if (locale === 'en') {
        expect(container.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }

      const controls = Array.from(container.querySelectorAll<HTMLElement>('button, select, textarea, input:not([type="radio"]):not([type="checkbox"])'))
      expect(controls.length).toBeGreaterThanOrEqual(8)
      for (const ctrl of controls) {
        expect(ctrl.className, `${locale} 控件 <${ctrl.tagName.toLowerCase()}> 必须具备 min-h-11`).toContain('min-h-11')
      }
      for (const radio of Array.from(container.querySelectorAll<HTMLInputElement>('input[type="radio"]'))) {
        expect(radio.closest('label')?.className ?? '', '单选框触控容器 label 必须具备 min-h-11').toContain('min-h-11')
      }
    }
  })
})
