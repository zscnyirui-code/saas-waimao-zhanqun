// @vitest-environment happy-dom
// OPS-DSAR-OFFBOARDING-NOTICES-UI (UI-OP-07 / UI-OP-08) 独立验收测试（严格 J2-03 先红后锁再实现）：
// 1. [section]/page.tsx 挂载 dsar / offboarding / notices 三大合规工作台，完整保留 appeals 与 chargebacks，并在空态/加载态/错误态/数据态全程保留 data-ops-extended-section="<slug>" 与 href="/"；
// 2. DSAR 数据主体请求工作台（dsar）：GDPR/CCPA 导出与删除队列、30 天法定时限（SLA）倒计时与 UTC+8 截止时刻、身份/范围/法定豁免核验清单门禁、永久删除接入 <ReviewGate> 双人复核（拦截发起人自审，第二独立复核人 6 位 TOTP 批准后达成 ERASED_FINAL）；
// 3. 租户停用与跨系统清理工作台（offboarding）：30 天保留与冷静期倒计时、数据导出确认、域名/DNS/SSL 释放核对清单、法律保全（Legal Hold）高优阻断守卫及 <ReviewGate> 终局双人确认；
// 4. 平台公告与通知工作台（notices）：计划维护/政策更新/安全通告编排器、受众范围（全体租户/套餐层级/区域）、中英双语实时预览切换、发布/定时排程状态、UTC+8 生效窗口格式化及商户可见文案零原始内部 ID 泄漏守卫；
// 5. Tokens v2 零硬编码 hex 色值、RSC 纯模型边界、全交互控件 min-h-11（>=44px）与中英双语字典 100% 键对称（en 零中文字符）。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  attachDsarErasureReviewSubmission,
  attachOffboardingReviewSubmission,
  completeDsarExport,
  computeDsarSlaCountdown,
  computeOffboardingCountdown,
  createPlatformNotice,
  DSAR_STATUTORY_WINDOW_DAYS,
  type DsarRequestRecord,
  evaluateDsarChecklist,
  evaluateOffboardingReadiness,
  finalizeDsarErasureFromReview,
  finalizeTenantOffboardingFromReview,
  formatComplianceUtc8DateTime,
  formatComplianceUtc8Window,
  hasInternalIdLeakage,
  OFFBOARDING_RETENTION_DAYS,
  sanitizeMerchantNoticePreviewText,
  type TenantOffboardingJob,
  toggleDsarChecklistItem,
  updateOffboardingChecks,
} from '@/components/compliance/compliance-model'
import { DsarRequestWorkbench } from '@/components/compliance/dsar-workbench'
import { PlatformNoticesWorkbench } from '@/components/compliance/notices-workbench'
import { TenantOffboardingWorkbench } from '@/components/compliance/offboarding-workbench'
import { approveReviewGateAction, submitReviewGateAction } from '@/components/review-gate/review-gate-model'

const { notFoundMock, localeRef } = vi.hoisted(() => ({
  notFoundMock: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  }),
  localeRef: { value: 'zh-CN' as 'zh-CN' | 'en' },
}))

vi.mock('next/navigation', () => ({
  notFound: notFoundMock,
  useRouter: () => ({
    refresh: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
}))

vi.mock('next-intl/server', () => ({
  getLocale: async () => localeRef.value,
  getTranslations: async () => (key: string) => (key === 'common.skipToContent' ? (localeRef.value === 'en' ? 'Skip to content' : '跳到正文') : key),
}))

vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

const here = dirname(fileURLToPath(import.meta.url))
const COMPLIANCE_DIR = join(here, '../src/components/compliance')

const STAFF_INITIATOR = 'f1000000-0000-4000-8000-000000000101'
const STAFF_PEER_REVIEWER = 'f1000000-0000-4000-8000-000000000202'
const FIXED_NOW_MS = Date.parse('2026-12-15T08:00:00.000Z') // 2026-12-15 16:00:00 UTC+8

function createSampleDsarRequest(overrides?: Partial<DsarRequestRecord>): DsarRequestRecord {
  return {
    requestId: 'dsar-20261215-001',
    tenantId: 'tnt-eu-machinery-01',
    tenantSlug: 'bavaria-cnc-export',
    tenantDisplayName: '巴伐利亚数控精密出口有限公司',
    regulation: 'GDPR',
    controllerRole: 'CONTROLLER',
    requestType: 'ERASURE',
    subjectMaskedEmail: 'm***@bavaria-cnc.example',
    submittedAt: '2026-11-20T08:00:00.000Z', // 距 2026-12-15 已过 25 天，剩余 5 天（DUE_SOON）
    slaDeadlineAt: null,
    checklist: {
      identityVerified: false,
      tenantScopeVerified: false,
      legalExemptionCleared: false,
    },
    status: 'PENDING_VERIFICATION',
    exportBundleRef: null,
    erasureReviewRecords: [],
    completedAuditRef: null,
    completedAt: null,
    ...overrides,
  }
}

function createSampleOffboardingJob(overrides?: Partial<TenantOffboardingJob>): TenantOffboardingJob {
  return {
    jobId: 'offb-20261215-001',
    tenantId: 'tnt-selangor-tools-02',
    tenantSlug: 'selangor-industrial-tools',
    tenantDisplayName: '雪兰莪工业五金制造有限公司',
    primaryDomain: 'selangor-tools.sites.example',
    deactivatedAt: '2026-11-10T04:00:00.000Z', // 已满 30 天冷静期
    retentionEndsAt: null,
    dataExportConfirmed: false,
    exportArchiveRef: 'EXP-20261210-8831',
    dnsChecklist: {
      customDomainsUnbound: false,
      dnsCnameReleased: false,
      sslCertificatesRevoked: false,
    },
    legalHold: {
      active: false,
      holdRef: null,
      reason: null,
      placedAt: null,
    },
    status: 'COOLING_OFF',
    reviewRecords: [],
    finalAuditRef: null,
    purgedAt: null,
    ...overrides,
  }
}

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

function clickCheckbox(el: HTMLInputElement): void {
  el.click()
}

function submitForm(form: HTMLFormElement): void {
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
}

describe('OPS-DSAR-OFFBOARDING-NOTICES-UI · [section]/page.tsx 挂载与既有扩展路由 100% 兼容', () => {
  it('挂载 dsar / offboarding / notices 三大工作台并完整保留 appeals 与 chargebacks、data-ops-extended-section 及 href="/"', async () => {
    const sectionMod = await import('@/app/[section]/page')

    for (const slug of ['appeals', 'chargebacks', 'dsar', 'offboarding', 'notices'] as const) {
      localeRef.value = 'zh-CN'
      const metaZh = await sectionMod.generateMetadata({ params: Promise.resolve({ section: slug }) })
      expect(typeof metaZh.title === 'string' && metaZh.title.length > 0).toBe(true)

      const elZh = await sectionMod.default({ params: Promise.resolve({ section: slug }) })
      const htmlZh = renderToStaticMarkup(elZh)
      expect(htmlZh).toContain(`data-ops-extended-section="${slug}"`)
      expect(htmlZh).toContain('href="/"')

      localeRef.value = 'en'
      const elEn = await sectionMod.default({ params: Promise.resolve({ section: slug }) })
      const htmlEn = renderToStaticMarkup(elEn)
      expect(htmlEn).toContain(`data-ops-extended-section="${slug}"`)
      expect(htmlEn).toContain('href="/"')
      expect(htmlEn).not.toMatch(/[\u4e00-\u9fff]/)
    }

    for (const slug of ['dsar', 'offboarding', 'notices'] as const) {
      localeRef.value = 'zh-CN'
      for (const state of ['loading', 'error', 'empty'] as const) {
        const elState = await sectionMod.default({
          params: Promise.resolve({ section: slug }),
          searchParams: Promise.resolve({ state }),
        })
        const htmlState = renderToStaticMarkup(elState)
        expect(htmlState).toContain(`data-ops-extended-section="${slug}"`)
        expect(htmlState).toContain(`data-ops-state="${state}"`)
        expect(htmlState).toContain('href="/"')
      }
    }
  })
})

describe('OPS-DSAR-OFFBOARDING-NOTICES-UI · 纯状态机不变量（DSAR SLA / 退租保全守卫 / 公告 UTC+8 与防泄漏）', () => {
  it('DSAR 30 天法定时限计算、核验清单门禁与 <ReviewGate> 双人复核永久删除守卫严格闭环', () => {
    expect(DSAR_STATUTORY_WINDOW_DAYS).toBe(30)
    expect(formatComplianceUtc8DateTime('2026-12-15T08:00:00.000Z')).toBe('2026-12-15 16:00:00 UTC+8')

    // 1. 30 天法定时限：正常 / 临期（<=5 天） / 超期
    const normalSla = computeDsarSlaCountdown({
      submittedAt: '2026-12-05T08:00:00.000Z',
      nowMs: FIXED_NOW_MS,
    })
    expect(normalSla.remainingDays).toBe(20)
    expect(normalSla.overdue).toBe(false)
    expect(normalSla.urgency).toBe('NORMAL')
    expect(normalSla.deadlineUtc8).toBe('2027-01-04 16:00:00 UTC+8')

    const dueSoonSla = computeDsarSlaCountdown({
      submittedAt: '2026-11-20T08:00:00.000Z',
      nowMs: FIXED_NOW_MS,
    })
    expect(dueSoonSla.remainingDays).toBe(5)
    expect(dueSoonSla.urgency).toBe('DUE_SOON')

    const overdueSla = computeDsarSlaCountdown({
      submittedAt: '2026-11-10T08:00:00.000Z',
      nowMs: FIXED_NOW_MS,
    })
    expect(overdueSla.overdue).toBe(true)
    expect(overdueSla.remainingDays).toBe(0)
    expect(overdueSla.urgency).toBe('OVERDUE')

    // 2. 核验清单未完成时拒绝导出或绑定删除复核单
    const unverifiedExport = createSampleDsarRequest({ requestType: 'EXPORT', regulation: 'CCPA' })
    expect(evaluateDsarChecklist(unverifiedExport.checklist)).toEqual({
      allVerified: false,
      missingKeys: ['identityVerified', 'tenantScopeVerified', 'legalExemptionCleared'],
    })
    expect(completeDsarExport(unverifiedExport, { nowMs: FIXED_NOW_MS })).toEqual({
      ok: false,
      errorCode: 'verification_incomplete',
    })

    // 勾选全部三项后允许完成导出
    let verifiedExport = toggleDsarChecklistItem(unverifiedExport, 'identityVerified', true)
    verifiedExport = toggleDsarChecklistItem(verifiedExport, 'tenantScopeVerified', true)
    verifiedExport = toggleDsarChecklistItem(verifiedExport, 'legalExemptionCleared', true)
    expect(verifiedExport.status).toBe('READY_FOR_ACTION')
    const exportDone = completeDsarExport(verifiedExport, { nowMs: FIXED_NOW_MS })
    expect(exportDone.ok).toBe(true)
    if (exportDone.ok) {
      expect(exportDone.record.status).toBe('EXPORT_READY')
      expect(exportDone.record.exportBundleRef).toMatch(/^DSAR-EXP-/)
    }

    // 3. 永久删除（ERASURE）必须核验清单全绿 + ReviewGate 独立第二人 EFFECTIVE 批准
    let erasureReq = createSampleDsarRequest({ requestType: 'ERASURE' })
    const submittedGate = submitReviewGateAction({
      tenantId: erasureReq.tenantId,
      actionType: 'TENANT_FREEZE',
      riskLevel: 'HIGH',
      reviewMode: 'SECOND_PERSON',
      initiatorStaffId: STAFF_INITIATOR,
      reason: 'GDPR Art.17 数据主体永久删除核验通过，提交双人复核',
      nowMs: FIXED_NOW_MS,
    })
    if (!submittedGate.ok) throw new Error('expected submittedGate ok')

    expect(attachDsarErasureReviewSubmission(erasureReq, submittedGate.record)).toEqual({
      ok: false,
      errorCode: 'verification_incomplete',
    })

    erasureReq = toggleDsarChecklistItem(erasureReq, 'identityVerified', true)
    erasureReq = toggleDsarChecklistItem(erasureReq, 'tenantScopeVerified', true)
    erasureReq = toggleDsarChecklistItem(erasureReq, 'legalExemptionCleared', true)

    const attached = attachDsarErasureReviewSubmission(erasureReq, submittedGate.record)
    expect(attached.ok).toBe(true)
    if (!attached.ok) throw new Error('expected attached ok')
    expect(attached.record.status).toBe('PENDING_ERASURE_REVIEW')

    // 未经第二人批准（仍为 PENDING_REVIEW）严禁完结永久删除
    expect(finalizeDsarErasureFromReview(attached.record, submittedGate.record, FIXED_NOW_MS)).toEqual({
      ok: false,
      errorCode: 'dual_review_required',
    })

    // 伪造发起人自审记录亦被拦截
    expect(
      finalizeDsarErasureFromReview(
        attached.record,
        {
          ...submittedGate.record,
          status: 'EFFECTIVE',
          reviewerStaffId: STAFF_INITIATOR,
          effectiveAt: new Date(FIXED_NOW_MS).toISOString(),
        },
        FIXED_NOW_MS,
      ),
    ).toEqual({
      ok: false,
      errorCode: 'self_review_forbidden',
    })

    // 独立第二人通过 TOTP 复核批准后进入 ERASED_FINAL
    const approvedGate = approveReviewGateAction(submittedGate.record, {
      reviewerStaffId: STAFF_PEER_REVIEWER,
      totpCode: '654321',
      reason: '独立核对身份凭证与无诉讼保留例外，准予永久擦除',
      nowMs: FIXED_NOW_MS + 60_000,
    })
    if (!approvedGate.ok) throw new Error('expected approvedGate ok')

    const finalized = finalizeDsarErasureFromReview(attached.record, approvedGate.record, FIXED_NOW_MS + 60_000)
    expect(finalized.ok).toBe(true)
    if (finalized.ok) {
      expect(finalized.record.status).toBe('ERASED_FINAL')
      expect(finalized.record.completedAuditRef).toBe(approvedGate.record.auditRef)
    }
  })

  it('租户退租 30 天保留冷静期倒计时、法律保全（Legal Hold）最高优先级阻断与 <ReviewGate> 终局确认严格闭环', () => {
    expect(OFFBOARDING_RETENTION_DAYS).toBe(30)

    // 1. 冷静期内倒计时（已停用 12 天，剩余 18 天）
    const coolingJob = createSampleOffboardingJob({
      deactivatedAt: '2026-12-03T08:00:00.000Z',
      dataExportConfirmed: true,
      dnsChecklist: { customDomainsUnbound: true, dnsCnameReleased: true, sslCertificatesRevoked: true },
    })
    const countdown = computeOffboardingCountdown({ deactivatedAt: coolingJob.deactivatedAt, nowMs: FIXED_NOW_MS })
    expect(countdown.coolingOffElapsed).toBe(false)
    expect(countdown.remainingDays).toBe(18)
    expect(countdown.retentionEndUtc8).toBe('2027-01-02 16:00:00 UTC+8')
    expect(evaluateOffboardingReadiness(coolingJob, FIXED_NOW_MS)).toEqual({
      readyForFinalGate: false,
      blockers: ['cooling_off_active'],
      primaryBlocker: 'cooling_off_active',
    })

    // 2. 法律保全（Legal Hold）激活时，即便已满 30 天且导出与 DNS 全部就绪，也必须以 legal_hold_active 阻断
    const legalHoldJob = createSampleOffboardingJob({
      deactivatedAt: '2026-11-01T08:00:00.000Z',
      dataExportConfirmed: true,
      dnsChecklist: { customDomainsUnbound: true, dnsCnameReleased: true, sslCertificatesRevoked: true },
      legalHold: {
        active: true,
        holdRef: 'LH-2026-091',
        reason: '跨境收单争议保全指令生效中，禁止清理租户数据',
        placedAt: '2026-11-18T03:00:00.000Z',
      },
      status: 'LEGAL_HOLD_BLOCKED',
    })
    const holdReadiness = evaluateOffboardingReadiness(legalHoldJob, FIXED_NOW_MS)
    expect(holdReadiness.readyForFinalGate).toBe(false)
    expect(holdReadiness.primaryBlocker).toBe('legal_hold_active')

    const gateSubmission = submitReviewGateAction({
      tenantId: legalHoldJob.tenantId,
      actionType: 'SITE_TAKEDOWN',
      riskLevel: 'HIGH',
      reviewMode: 'SECOND_PERSON',
      initiatorStaffId: STAFF_INITIATOR,
      reason: '申请执行跨系统退租清理',
      nowMs: FIXED_NOW_MS,
    })
    if (!gateSubmission.ok) throw new Error('expected gateSubmission ok')

    expect(attachOffboardingReviewSubmission(legalHoldJob, gateSubmission.record, FIXED_NOW_MS)).toEqual({
      ok: false,
      errorCode: 'legal_hold_active',
    })

    // 3. 无法律保全且冷静期满，逐项完成数据导出确认与 DNS 清单后解锁 ReviewGate 并由第二人确认完成退租
    let readyJob = createSampleOffboardingJob()
    expect(evaluateOffboardingReadiness(readyJob, FIXED_NOW_MS).primaryBlocker).toBe('export_not_confirmed')
    readyJob = updateOffboardingChecks(readyJob, { dataExportConfirmed: true }, FIXED_NOW_MS)
    expect(evaluateOffboardingReadiness(readyJob, FIXED_NOW_MS).primaryBlocker).toBe('dns_release_incomplete')
    readyJob = updateOffboardingChecks(readyJob, { dnsKey: 'customDomainsUnbound', dnsChecked: true }, FIXED_NOW_MS)
    readyJob = updateOffboardingChecks(readyJob, { dnsKey: 'dnsCnameReleased', dnsChecked: true }, FIXED_NOW_MS)
    readyJob = updateOffboardingChecks(readyJob, { dnsKey: 'sslCertificatesRevoked', dnsChecked: true }, FIXED_NOW_MS)
    expect(readyJob.status).toBe('READY_FOR_FINAL_GATE')

    const attachedOffb = attachOffboardingReviewSubmission(readyJob, gateSubmission.record, FIXED_NOW_MS)
    expect(attachedOffb.ok).toBe(true)
    if (!attachedOffb.ok) throw new Error('expected attachedOffb ok')
    expect(attachedOffb.job.status).toBe('PENDING_FINAL_REVIEW')

    const approvedOffbGate = approveReviewGateAction(gateSubmission.record, {
      reviewerStaffId: STAFF_PEER_REVIEWER,
      totpCode: '112233',
      reason: '核实无激活法律保全且冷静期已满、DNS 已释放，准予终局退租清理',
      nowMs: FIXED_NOW_MS + 120_000,
    })
    if (!approvedOffbGate.ok) throw new Error('expected approvedOffbGate ok')

    const purged = finalizeTenantOffboardingFromReview(attachedOffb.job, approvedOffbGate.record, FIXED_NOW_MS + 120_000)
    expect(purged.ok).toBe(true)
    if (purged.ok) {
      expect(purged.job.status).toBe('OFFBOARDED_PURGED')
      expect(purged.job.finalAuditRef).toBe(approvedOffbGate.record.auditRef)
    }
  })

  it('平台公告编排校验受众范围、UTC+8 生效时间窗、英文零中文残留与商户文案零原始内部 ID 泄漏', () => {
    expect(formatComplianceUtc8Window('2026-12-20T18:00:00.000Z', '2026-12-20T20:00:00.000Z')).toBe('2026-12-21 02:00:00 UTC+8 — 2026-12-21 04:00:00 UTC+8')
    expect(hasInternalIdLeakage('受影响内部节点 f1000000-0000-4000-8000-000000000101')).toBe(true)
    expect(hasInternalIdLeakage('关联内部需求 UI-OP-08 与 tenant_id=abc')).toBe(true)
    expect(hasInternalIdLeakage('吉隆坡边缘网关将于凌晨进行例行安全证书轮换。')).toBe(false)
    expect(sanitizeMerchantNoticePreviewText('Ref f1000000-0000-4000-8000-000000000101 ready')).not.toContain('f1000000-0000-4000-8000-000000000101')

    // 拦截原始内部 UUID 泄漏
    const leaked = createPlatformNotice({
      category: 'SECURITY_ADVISORY',
      audienceScope: 'ALL_TENANTS',
      deliveryMode: 'PUBLISH_NOW',
      effectiveStartInput: '2026-12-15T16:00',
      effectiveEndInput: '2026-12-16T16:00',
      titleZh: '安全证书升级通知',
      bodyZh: '请商户管理员核对内部员工 f1000000-0000-4000-8000-000000000101 发起的变更。',
      titleEn: 'Security Certificate Upgrade Advisory',
      bodyEn: 'All storefront TLS certificates will rotate seamlessly with zero downtime.',
      nowMs: FIXED_NOW_MS,
    })
    expect(leaked).toEqual({
      ok: false,
      errorCode: 'internal_id_leak_detected',
      field: 'bodyZh',
    })

    // 拦截英文公告混入中文字符
    const cjkInEn = createPlatformNotice({
      category: 'POLICY_UPDATE',
      audienceScope: 'REGION',
      regionCode: 'EU_EEA',
      deliveryMode: 'SCHEDULE_WINDOW',
      effectiveStartInput: '2026-12-18T10:00',
      effectiveEndInput: '2026-12-25T10:00',
      titleZh: '欧盟跨境隐私条款年度更新',
      bodyZh: '针对欧洲经济区买家的隐私披露模板将于生效窗口自动更新。',
      titleEn: 'EU Privacy Policy Update 隐私更新',
      bodyEn: 'Updated privacy disclosure templates will take effect for EEA storefronts.',
      nowMs: FIXED_NOW_MS,
    })
    expect(cjkInEn).toEqual({
      ok: false,
      errorCode: 'english_contains_cjk',
      field: 'titleEn',
    })

    // 合法定时排程公告生成 UTC+8 窗口与公开 NTC 编号
    const scheduled = createPlatformNotice({
      category: 'SCHEDULED_MAINTENANCE',
      audienceScope: 'PLAN_TIER',
      planTier: 'ENTERPRISE',
      deliveryMode: 'SCHEDULE_WINDOW',
      effectiveStartInput: '2026-12-20T02:00',
      effectiveEndInput: '2026-12-20T04:30',
      titleZh: '企业版独立站边缘网关例行维护公告',
      bodyZh: '维护窗口期间独立站买家浏览与询盘提交保持正常，后台发布队列可能短暂延迟约 2 分钟。',
      titleEn: 'Scheduled Edge Gateway Maintenance for Enterprise Storefronts',
      bodyEn: 'Buyer traffic and inquiry intake remain online during the window; publishing jobs may queue for up to 2 minutes.',
      nowMs: FIXED_NOW_MS,
    })
    expect(scheduled.ok).toBe(true)
    if (scheduled.ok) {
      expect(scheduled.record.status).toBe('SCHEDULED')
      expect(scheduled.record.noticeCode).toMatch(/^NTC-\d{8}-\d{4}$/)
      expect(scheduled.record.effectiveWindowUtc8).toBe('2026-12-20 02:00:00 UTC+8 — 2026-12-20 04:30:00 UTC+8')
    }
  })
})

describe('OPS-DSAR-OFFBOARDING-NOTICES-UI · 三大工作台客户端交互与 <ReviewGate> 双人复核闭环', () => {
  let host: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
  })

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount()
      })
      root = null
    }
    host.remove()
  })

  it('DSAR 工作台：核验清单未勾选时锁定永久删除闸门；全部核验后通过 <ReviewGate> 双人复核（拦截自审）完成永久擦除回执', async () => {
    const erasureCase = createSampleDsarRequest()
    const exportCase = createSampleDsarRequest({
      requestId: 'dsar-20261215-002',
      regulation: 'CCPA',
      controllerRole: 'PROCESSOR',
      requestType: 'EXPORT',
      subjectMaskedEmail: 'c***@pacific-buyer.example',
      submittedAt: '2026-12-01T08:00:00.000Z',
    })

    root = createRoot(host)
    await act(async () => {
      root?.render(
        h(
          StrictMode,
          null,
          h(DsarRequestWorkbench, {
            locale: 'zh-CN',
            currentStaffId: STAFF_INITIATOR,
            currentStaffDisplayName: '林合规',
            initialRequests: [erasureCase, exportCase],
            expectedTotpCode: '246810',
            nowProvider: () => FIXED_NOW_MS,
          }),
        ),
      )
    })

    // 校验 30 天法定时限展示（剩余 5 天 + UTC+8 截止时间）
    const slaPanel = host.querySelector<HTMLElement>('[data-dsar-sla-panel]')
    expect(slaPanel).not.toBeNull()
    expect(slaPanel?.getAttribute('data-dsar-sla-days')).toBe('5')
    expect(slaPanel?.textContent ?? '').toContain('2026-12-20 16:00:00 UTC+8')

    // 核验清单未完成前不挂载 ReviewGate 提交表单，展示核验门禁提示
    expect(host.querySelector('[data-dsar-erasure-locked="verification_incomplete"]')).not.toBeNull()
    expect(host.querySelector('[data-review-gate-submit-form]')).toBeNull()

    // 勾选全部 3 项核验清单后解锁 <ReviewGate>
    for (const key of ['identityVerified', 'tenantScopeVerified', 'legalExemptionCleared'] as const) {
      const box = host.querySelector<HTMLInputElement>(`input[data-dsar-check="${key}"]`)
      expect(box).not.toBeNull()
      await act(async () => {
        if (box) clickCheckbox(box)
      })
    }
    expect(host.querySelector('[data-dsar-erasure-locked]')).toBeNull()
    const gateForm = host.querySelector<HTMLFormElement>('form[data-review-gate-submit-form]')
    expect(gateForm).not.toBeNull()

    // 发起人提交双人复核申请：状态进入 PENDING_ERASURE_REVIEW，发起人本人自审被 <ReviewGate> 拦截
    await act(async () => {
      const reasonBox = gateForm?.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')
      if (reasonBox) setControlValue(reasonBox, 'GDPR 删除请求已完成主体身份、租户范围与豁免核验，提交双人复核')
    })
    await act(async () => {
      if (gateForm) submitForm(gateForm)
    })

    expect(host.querySelector('[data-dsar-status="PENDING_ERASURE_REVIEW"]')).not.toBeNull()
    expect(host.querySelector('[data-review-gate-self-block]')).not.toBeNull()
    expect(host.querySelector('button[data-review-gate-action="open-approve"]')).toBeNull()
    expect(host.querySelector('[data-dsar-erasure-receipt]')).toBeNull()

    // 切换为第二位独立复核员工，打开 TOTP 二次确认并完成永久删除批准
    await act(async () => {
      root?.render(
        h(
          StrictMode,
          null,
          h(DsarRequestWorkbench, {
            locale: 'zh-CN',
            currentStaffId: STAFF_PEER_REVIEWER,
            currentStaffDisplayName: '周复核',
            initialRequests: [erasureCase, exportCase],
            expectedTotpCode: '246810',
            nowProvider: () => FIXED_NOW_MS + 60_000,
          }),
        ),
      )
    })

    const openApproveBtn = host.querySelector<HTMLButtonElement>('button[data-review-gate-action="open-approve"]')
    expect(openApproveBtn).not.toBeNull()
    await act(async () => {
      openApproveBtn?.click()
    })

    const stepUpDialog = host.querySelector<HTMLDialogElement>('dialog[data-review-gate-modal="totp-step-up"]')
    expect(stepUpDialog?.hasAttribute('open')).toBe(true)

    await act(async () => {
      const totpInput = stepUpDialog?.querySelector<HTMLInputElement>('input[name="totpCode"]')
      const reasonInput = stepUpDialog?.querySelector<HTMLTextAreaElement>('textarea[name="reviewReason"]')
      if (totpInput) setControlValue(totpInput, '246810')
      if (reasonInput) setControlValue(reasonInput, '独立复核核实身份与法务豁免无误，批准执行不可逆擦除')
    })
    await act(async () => {
      const approveForm = stepUpDialog?.querySelector<HTMLFormElement>('form')
      if (approveForm) submitForm(approveForm)
    })

    expect(host.querySelector('[data-dsar-status="ERASED_FINAL"]')).not.toBeNull()
    const erasureReceipt = host.querySelector<HTMLElement>('[data-dsar-erasure-receipt="dsar-20261215-001"]')
    expect(erasureReceipt).not.toBeNull()
    expect(erasureReceipt?.textContent ?? '').toContain('AUD-')
    expect(erasureReceipt?.textContent ?? '').toContain('UTC+8')
  })

  it('租户退租工作台：激活法律保全时硬阻断退租与 <ReviewGate>；无保全且 30 天期满并完成导出与 DNS 清单后经双人复核完结退租', async () => {
    const legalHoldJob = createSampleOffboardingJob({
      jobId: 'offb-hold-001',
      tenantSlug: 'johor-autoparts-hold',
      primaryDomain: 'johor-autoparts.sites.example',
      dataExportConfirmed: true,
      dnsChecklist: { customDomainsUnbound: true, dnsCnameReleased: true, sslCertificatesRevoked: true },
      legalHold: {
        active: true,
        holdRef: 'LH-2026-882',
        reason: '涉诉证据保全冻结中，严禁执行退租删除',
        placedAt: '2026-12-01T02:00:00.000Z',
      },
      status: 'LEGAL_HOLD_BLOCKED',
    })
    const coolingActiveJob = createSampleOffboardingJob({
      jobId: 'offb-cooling-002',
      tenantSlug: 'melaka-ceramics-cooling',
      primaryDomain: 'melaka-ceramics.sites.example',
      deactivatedAt: '2026-12-05T08:00:00.000Z', // 剩余 20 天冷静期
    })
    const eligibleJob = createSampleOffboardingJob({
      jobId: 'offb-ready-003',
    })

    root = createRoot(host)
    await act(async () => {
      root?.render(
        h(
          StrictMode,
          null,
          h(TenantOffboardingWorkbench, {
            locale: 'zh-CN',
            currentStaffId: STAFF_INITIATOR,
            currentStaffDisplayName: '林合规',
            initialJobs: [legalHoldJob, coolingActiveJob, eligibleJob],
            expectedTotpCode: '135790',
            nowProvider: () => FIXED_NOW_MS,
          }),
        ),
      )
    })

    // 1. 法律保全激活：显示阻断告警，不渲染 <ReviewGate> 提交表单，核对框禁用
    const holdAlert = host.querySelector<HTMLElement>('[data-offboarding-legal-hold="blocked"]')
    expect(holdAlert).not.toBeNull()
    expect(holdAlert?.textContent ?? '').toContain('LH-2026-882')
    expect(host.querySelector('[data-review-gate-submit-form]')).toBeNull()
    expect(host.querySelector<HTMLInputElement>('input[data-offboarding-check="dataExportConfirmed"]')?.disabled).toBe(true)

    // 2. 切换至冷静期内任务：展示 20 天剩余倒计时并锁定终局闸门
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-offboarding-select="offb-cooling-002"]')?.click()
    })
    expect(host.querySelector('[data-offboarding-countdown-panel]')?.getAttribute('data-offboarding-remaining-days')).toBe('20')
    expect(host.querySelector('[data-offboarding-gate-locked="cooling_off_active"]')).not.toBeNull()
    expect(host.querySelector('[data-review-gate-submit-form]')).toBeNull()

    // 3. 切换至冷静期已满且无保全任务：完成数据导出确认 + 3 项域名/DNS 释放清单后解锁 <ReviewGate>
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-offboarding-select="offb-ready-003"]')?.click()
    })
    expect(host.querySelector('[data-offboarding-countdown-panel]')?.getAttribute('data-offboarding-cooling-elapsed')).toBe('true')
    expect(host.querySelector('[data-offboarding-gate-locked="export_not_confirmed"]')).not.toBeNull()

    for (const checkKey of ['dataExportConfirmed', 'customDomainsUnbound', 'dnsCnameReleased', 'sslCertificatesRevoked'] as const) {
      const checkbox = host.querySelector<HTMLInputElement>(`input[data-offboarding-check="${checkKey}"]`)
      expect(checkbox).not.toBeNull()
      await act(async () => {
        if (checkbox) clickCheckbox(checkbox)
      })
    }

    const gateForm = host.querySelector<HTMLFormElement>('form[data-review-gate-submit-form]')
    expect(gateForm).not.toBeNull()

    await act(async () => {
      const reasonInput = gateForm?.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')
      if (reasonInput) setControlValue(reasonInput, '30 天保留冷静期已满、数据包已导出且域名 DNS/SSL 全部释放，申请终局清理')
    })
    await act(async () => {
      if (gateForm) submitForm(gateForm)
    })
    expect(host.querySelector('[data-offboarding-status="PENDING_FINAL_REVIEW"]')).not.toBeNull()

    // 第二位独立复核人批准终局退租
    await act(async () => {
      root?.render(
        h(
          StrictMode,
          null,
          h(TenantOffboardingWorkbench, {
            locale: 'zh-CN',
            currentStaffId: STAFF_PEER_REVIEWER,
            currentStaffDisplayName: '周复核',
            initialJobs: [legalHoldJob, coolingActiveJob, eligibleJob],
            selectedJobId: 'offb-ready-003',
            expectedTotpCode: '135790',
            nowProvider: () => FIXED_NOW_MS + 90_000,
          }),
        ),
      )
    })

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-review-gate-action="open-approve"]')?.click()
    })
    const stepUpDialog = host.querySelector<HTMLDialogElement>('dialog[data-review-gate-modal="totp-step-up"]')
    await act(async () => {
      const totp = stepUpDialog?.querySelector<HTMLInputElement>('input[name="totpCode"]')
      const note = stepUpDialog?.querySelector<HTMLTextAreaElement>('textarea[name="reviewReason"]')
      if (totp) setControlValue(totp, '135790')
      if (note) setControlValue(note, '独立复核确认无任何法律保全与未结导出，批准跨系统退租清理')
    })
    await act(async () => {
      const form = stepUpDialog?.querySelector<HTMLFormElement>('form')
      if (form) submitForm(form)
    })

    expect(host.querySelector('[data-offboarding-status="OFFBOARDED_PURGED"]')).not.toBeNull()
    const receipt = host.querySelector<HTMLElement>('[data-offboarding-final-receipt="offb-ready-003"]')
    expect(receipt).not.toBeNull()
    expect(receipt?.textContent ?? '').toContain('AUD-')
    expect(receipt?.textContent ?? '').toContain('UTC+8')
  })

  it('平台公告工作台：拦截内部原始 UUID 泄漏并聚焦错误字段，支持中英双语预览切换、受众范围选择与 UTC+8 排程发布', async () => {
    root = createRoot(host)
    await act(async () => {
      root?.render(
        h(
          StrictMode,
          null,
          h(PlatformNoticesWorkbench, {
            locale: 'zh-CN',
            nowProvider: () => FIXED_NOW_MS,
          }),
        ),
      )
    })

    const form = host.querySelector<HTMLFormElement>('form[data-notices-composer-form]')
    expect(form).not.toBeNull()

    const categorySelect = form?.querySelector<HTMLSelectElement>('select[name="category"]')
    const scopeSelect = form?.querySelector<HTMLSelectElement>('select[name="audienceScope"]')
    const startInput = form?.querySelector<HTMLInputElement>('input[name="effectiveStart"]')
    const endInput = form?.querySelector<HTMLInputElement>('input[name="effectiveEnd"]')
    const titleZhInput = form?.querySelector<HTMLInputElement>('input[name="titleZh"]')
    const bodyZhInput = form?.querySelector<HTMLTextAreaElement>('textarea[name="bodyZh"]')
    const titleEnInput = form?.querySelector<HTMLInputElement>('input[name="titleEn"]')
    const bodyEnInput = form?.querySelector<HTMLTextAreaElement>('textarea[name="bodyEn"]')

    await act(async () => {
      if (categorySelect) setControlValue(categorySelect, 'SCHEDULED_MAINTENANCE')
      if (scopeSelect) setControlValue(scopeSelect, 'REGION')
    })

    const regionSelect = form?.querySelector<HTMLSelectElement>('select[name="regionCode"]')
    expect(regionSelect).not.toBeNull()

    // 先填入含内部 UUID 的正文，验证实时预览自动脱敏且提交被硬拦截并聚焦到错误输入框
    await act(async () => {
      if (regionSelect) setControlValue(regionSelect, 'SEA_MY_SG')
      if (startInput) setControlValue(startInput, '2026-12-22T01:00')
      if (endInput) setControlValue(endInput, '2026-12-22T03:30')
      if (titleZhInput) setControlValue(titleZhInput, '东南亚边缘节点凌晨计划维护通知')
      if (bodyZhInput) setControlValue(bodyZhInput, '节点内部排障单 f1000000-0000-4000-8000-000000000101 将执行滚动升级。')
      if (titleEnInput) setControlValue(titleEnInput, 'Scheduled Maintenance for Southeast Asia Edge Nodes')
      if (bodyEnInput) setControlValue(bodyEnInput, 'Rolling upgrades will run across Kuala Lumpur and Singapore edge gateways with zero storefront downtime.')
    })

    const previewCard = host.querySelector<HTMLElement>('[data-notices-preview-card]')
    expect(previewCard?.textContent ?? '').not.toContain('f1000000-0000-4000-8000-000000000101')
    expect(host.querySelector('[data-notice-preview-window]')?.textContent).toBe('2026-12-22 01:00:00 UTC+8 — 2026-12-22 03:30:00 UTC+8')

    await act(async () => {
      if (form) submitForm(form)
    })

    expect(host.querySelector('[data-notices-error="internal_id_leak_detected"]')).not.toBeNull()
    expect(bodyZhInput?.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(bodyZhInput)

    // 修正为无内部 ID 的合规文案，测试预览切换至英文（en）后再提交定时排程
    await act(async () => {
      if (bodyZhInput) setControlValue(bodyZhInput, '吉隆坡与新加坡边缘网关将执行零停机滚动升级，独立站买家访问与询盘提交不受影响。')
    })

    const previewEnBtn = host.querySelector<HTMLButtonElement>('button[data-notice-preview-lang="en"]')
    await act(async () => {
      previewEnBtn?.click()
    })
    expect(host.querySelector('[data-notice-preview-active-lang="en"]')?.textContent ?? '').toContain('Scheduled Maintenance for Southeast Asia Edge Nodes')

    await act(async () => {
      if (form) submitForm(form)
    })

    expect(host.querySelector('[data-notices-error]')).toBeNull()
    expect(host.querySelector('[data-notice-status="SCHEDULED"]')).not.toBeNull()
    const queueText = host.textContent ?? ''
    expect(queueText).toMatch(/NTC-\d{8}-\d{4}/)
    expect(queueText).toContain('2026-12-22 01:00:00 UTC+8 — 2026-12-22 03:30:00 UTC+8')
  })
})

describe('OPS-DSAR-OFFBOARDING-NOTICES-UI · Tokens v2、RSC 边界、min-h-11 与双语 100% 对称门禁', () => {
  it('compliance 目录零硬编码 hex 色值、模型无 use client、双语键集 100% 对称（en 零中文）且全交互控件满足 min-h-11', () => {
    expect(existsSync(COMPLIANCE_DIR)).toBe(true)
    const files = readdirSync(COMPLIANCE_DIR)
    expect(files).toEqual(
      expect.arrayContaining([
        'compliance-model.ts',
        'dsar-workbench.tsx',
        'offboarding-workbench.tsx',
        'notices-workbench.tsx',
        'messages.zh-CN.json',
        'messages.en.json',
      ]),
    )

    // 1. compliance-model.ts 必须保持纯净 RSC 边界（不带 use client）
    const modelSrc = readFileSync(join(COMPLIANCE_DIR, 'compliance-model.ts'), 'utf8').trimStart()
    expect(modelSrc.startsWith("'use client'") || modelSrc.startsWith('"use client"')).toBe(false)

    // 2. 零硬编码 hex 色值
    for (const file of files) {
      const content = readFileSync(join(COMPLIANCE_DIR, file), 'utf8')
      expect(content, `${file} 严禁出现硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }

    // 3. 中英双语文案 100% 键对称、en 零中文字符、零内部规格代号或原型字样
    const zh = JSON.parse(readFileSync(join(COMPLIANCE_DIR, 'messages.zh-CN.json'), 'utf8')) as Record<string, unknown>
    const en = JSON.parse(readFileSync(join(COMPLIANCE_DIR, 'messages.en.json'), 'utf8')) as Record<string, unknown>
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

    const forbiddenCopyPattern =
      /\b(?:UI-OP-\d+[a-z]?|O17(?:\.\d+)?|O35(?:\.\d+)?|O36(?:\.\d+)?|O41(?:\.\d+)?|OPS-DSAR-OFFBOARDING-NOTICES-UI)\b|模拟|联调原型|假数据|prototype|mocked/i
    for (const [k, v] of Object.entries(fz)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `中文文案禁止泄漏内部代号：${k}`).not.toMatch(forbiddenCopyPattern)
    }
    for (const [k, v] of Object.entries(fe)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `英文文案严禁残留中文字符：${k}`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `英文文案禁止泄漏内部代号：${k}`).not.toMatch(forbiddenCopyPattern)
    }

    // 4. 三大工作台中英双语完整数据态 SSR 核验：全交互控件包含 min-h-11 且英文视图零中文残留
    const verifiedErasure = createSampleDsarRequest({
      checklist: { identityVerified: true, tenantScopeVerified: true, legalExemptionCleared: true },
      status: 'READY_FOR_ACTION',
    })
    const readyOffboarding = createSampleOffboardingJob({
      dataExportConfirmed: true,
      dnsChecklist: { customDomainsUnbound: true, dnsCnameReleased: true, sslCertificatesRevoked: true },
      status: 'READY_FOR_FINAL_GATE',
    })
    const sampleNoticeRes = createPlatformNotice({
      category: 'POLICY_UPDATE',
      audienceScope: 'ALL_TENANTS',
      deliveryMode: 'PUBLISH_NOW',
      effectiveStartInput: '2026-12-15T16:00',
      effectiveEndInput: '2026-12-30T16:00',
      titleZh: '平台跨境数据合规处理协议更新通知',
      bodyZh: '新版标准数据处理附录已同步至商户合规中心，现有独立站服务不受影响。',
      titleEn: 'Updated Cross-Border Data Processing Addendum Available',
      bodyEn: 'The updated Data Processing Addendum is available in the Merchant Compliance Center with no interruption to storefront traffic.',
      nowMs: FIXED_NOW_MS,
    })
    if (!sampleNoticeRes.ok) throw new Error('expected sampleNoticeRes ok')

    for (const locale of ['zh-CN', 'en'] as const) {
      const views = [
        renderToStaticMarkup(
          h(DsarRequestWorkbench, {
            locale,
            currentStaffId: STAFF_INITIATOR,
            initialRequests: [verifiedErasure],
            nowProvider: () => FIXED_NOW_MS,
          }),
        ),
        renderToStaticMarkup(
          h(TenantOffboardingWorkbench, {
            locale,
            currentStaffId: STAFF_INITIATOR,
            initialJobs: [readyOffboarding],
            nowProvider: () => FIXED_NOW_MS,
          }),
        ),
        renderToStaticMarkup(
          h(PlatformNoticesWorkbench, {
            locale,
            initialNotices: [sampleNoticeRes.record],
            nowProvider: () => FIXED_NOW_MS,
          }),
        ),
      ]

      for (const html of views) {
        const container = document.createElement('div')
        container.innerHTML = html
        expect(container.textContent ?? '').not.toMatch(forbiddenCopyPattern)
        if (locale === 'en') {
          expect(container.textContent ?? '', '英文模式渲染视图不得出现任何中文字符').not.toMatch(/[\u4e00-\u9fff]/)
        }
        const controls = Array.from(
          container.querySelectorAll<HTMLElement>('button, select, textarea, input:not([type="radio"]):not([type="checkbox"]), a[href]'),
        )
        expect(controls.length).toBeGreaterThanOrEqual(5)
        for (const ctrl of controls) {
          expect(ctrl.className, `${locale} 交互控件 <${ctrl.tagName.toLowerCase()}> 必须具备 min-h-11`).toContain('min-h-11')
        }
      }
    }
  })
})
