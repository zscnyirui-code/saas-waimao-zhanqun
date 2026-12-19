// @vitest-environment happy-dom
// OPS-LEGAL-TAKEDOWN-COMPLIANCE-MAP-UI (UI-OP-10 + UI-OP-12a · O35 / O30 / O46) 独立验收测试（严格 J2-03 先红后锁再实现）：
// 1. /compliance-map 专页路由：强制 requireOpsSession 2FA 会话守卫（未登录 fail-closed 307 跳转 /login?next=%2Fcompliance-map）、OpsShell 挂载、独立 generateMetadata 中英标题、?state=loading|empty|error 三态支持及全 DOM 零原始 36 位内部 UUID 泄漏；
// 2. 侵权通知与官方来函受限证据流（UI-OP-10）：DMCA/商标侵权与法院/执法机关来函队列、RESTRICTED 证据库徽标（默认隐藏投诉方原始 PII 与密封证据 SHA-256 哈希，仅特权角色填写 >=4 字审计理由后方可启封并生成 VLT-* UTC+8 留痕回执，支持重新封存）、法定时限（SLA）UTC+8 倒计时（NORMAL/DUE_SOON/OVERDUE）、官方来函来源核验与对商户保密（confidential）标记、反通知原单号强绑定与 14 天恢复窗口追踪、以及接入 <ReviewGate> 双人复核 + 6 位 TOTP 二次验证方可执行下架或施加强制法律保全（拦截发起人自审，产出 LGL-* UTC+8 生效回执）；
// 3. 合规数据地图与子处理方/司法辖区登记册（UI-OP-12a）：MAP（数据分类与驻留）、JUR（EU/UK/US/SG/CN 五大辖区）、SUB（子处理方 DPA 状态、到期日与 <30 天变更公告 SUBHOLD 硬拦截）、POLICY（ToS/Privacy/DPA 现行版本）、CONTACT（DPO 与法务通知通道）五标签页 WAI-ARIA tablist/tabpanel 键盘与筛选切换、逾期复审警告徽标检测、以及零原始内部 UUID 泄漏的 CSV/JSON 审计快照摘要；
// 4. Tokens v2 语义类（零硬编码 hex/rgb/hsl）、RSC 纯模型边界、全交互控件 min-h-11（>=44px）、语义地标与表格可访问性、中英双语字典 100% 键集对称（en 零中文字符）。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ComplianceDataMapRegistryPanel } from '@/components/legal-compliance/compliance-data-map-panel'
import {
  attachLegalReviewGateSubmission,
  buildComplianceAuditSnapshot,
  COMPLIANCE_REGISTRY_TABS,
  COUNTER_NOTICE_RESTORATION_DAYS,
  canRoleUnsealEvidenceVault,
  computeStatutorySlaCountdown,
  createDefaultComplianceRegistry,
  createDefaultLegalRequests,
  evaluateLegalGateEligibility,
  evaluateRegistryReviewHealth,
  evaluateSubprocessorNoticeWindow,
  filterComplianceRegistryTab,
  finalizeLegalActionFromReviewGate,
  formatLegalUtc8DateTime,
  hasRawUuidLeakage,
  type LegalRequestRecord,
  redactRestrictedEvidence,
  registerCounterNotice,
  SUBPROCESSOR_NOTICE_LEAD_DAYS,
  SUPPORTED_JURISDICTION_CODES,
  scrubRawUuids,
  unsealRestrictedEvidence,
  verifyOfficialAuthoritySource,
} from '@/components/legal-compliance/legal-compliance-model'
import { LegalComplianceWorkbench } from '@/components/legal-compliance/legal-compliance-workbench'
import { LegalTakedownEvidencePanel } from '@/components/legal-compliance/takedown-evidence-panel'
import { approveReviewGateAction, submitReviewGateAction } from '@/components/review-gate/review-gate-model'
import { OPS_SESSION_COOKIE, type OpsStaffSession, resolveOpsSessionSecret, signOpsSession } from '@/server/staff-session'

const { redirectMock, localeRef, cookieTokenRef } = vi.hoisted(() => ({
  redirectMock: vi.fn((target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`)
  }),
  localeRef: { value: 'zh-CN' as 'zh-CN' | 'en' },
  cookieTokenRef: { value: undefined as string | undefined },
}))

vi.mock('next/navigation', () => ({
  redirect: redirectMock,
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  }),
  useRouter: () => ({
    refresh: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
}))

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (name === OPS_SESSION_COOKIE && cookieTokenRef.value ? { name, value: cookieTokenRef.value } : undefined),
  }),
}))

vi.mock('next-intl/server', () => ({
  getLocale: async () => localeRef.value,
  getTranslations: async () => (key: string) => (key === 'common.skipToContent' ? (localeRef.value === 'en' ? 'Skip to content' : '跳到正文') : key),
}))

vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

const here = dirname(fileURLToPath(import.meta.url))
const LEGAL_COMPLIANCE_DIR = join(here, '../src/components/legal-compliance')
const COMPLIANCE_MAP_PAGE_FILE = join(here, '../src/app/compliance-map/page.tsx')

const STAFF_INITIATOR_UUID = 'a9000000-0000-4000-8000-000000000301'
const STAFF_REVIEWER_UUID = 'a9000000-0000-4000-8000-000000000402'
const FIXED_NOW_MS = Date.parse('2026-12-15T08:00:00.000Z') // 2026-12-15 16:00:00 UTC+8
const RAW_UUID_CHECK_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i

async function createSignedOpsToken(overrides?: Partial<OpsStaffSession>): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000)
  const session: OpsStaffSession = {
    staffId: STAFF_INITIATOR_UUID,
    email: 'legal.counsel@platform.local',
    role: 'OPS_RISK',
    mfaVerified: true,
    iat: nowSec - 60,
    exp: nowSec + 3600,
    ...overrides,
  }
  const secret = resolveOpsSessionSecret({ APP_PROFILE: 'local' })
  if (!secret) throw new Error('expected local session secret')
  return signOpsSession(session, secret)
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

function submitForm(form: HTMLFormElement): void {
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
}

describe('OPS-LEGAL-TAKEDOWN-COMPLIANCE-MAP-UI · /compliance-map 专页路由鉴权、OpsShell 挂载与三态契约', () => {
  beforeEach(() => {
    redirectMock.mockClear()
    localeRef.value = 'zh-CN'
    cookieTokenRef.value = undefined
  })

  it('未携带有效 2FA 会话时 requireOpsSession fail-closed 重定向至 /login?next=%2Fcompliance-map；登录后挂载双工作台且全 DOM 零原始 UUID 泄漏', async () => {
    const pageMod = await import('@/app/compliance-map/page')

    // 1. 未登录 -> fail-closed 跳转
    await expect(pageMod.default({})).rejects.toThrow('NEXT_REDIRECT:/login?next=%2Fcompliance-map')
    expect(redirectMock).toHaveBeenCalledWith('/login?next=%2Fcompliance-map')

    // 2. 有效 2FA 平台员工会话 -> 渲染 OpsShell + 两大合规工作台（中英双语 + 零原始 UUID 泄漏）
    cookieTokenRef.value = await createSignedOpsToken()

    localeRef.value = 'zh-CN'
    const metaZh = await pageMod.generateMetadata()
    expect(typeof metaZh.title === 'string' && metaZh.title.trim().length > 0).toBe(true)
    const htmlZh = renderToStaticMarkup(await pageMod.default({}))
    expect(htmlZh).toContain('data-legal-takedown-panel=""')
    expect(htmlZh).toContain('data-compliance-registry-panel=""')
    expect(htmlZh).toContain('data-restricted-vault-badge="RESTRICTED"')
    expect(htmlZh).toContain('legal.counsel@platform.local · OPS_RISK')
    expect(htmlZh).not.toMatch(RAW_UUID_CHECK_RE)

    localeRef.value = 'en'
    const metaEn = await pageMod.generateMetadata()
    expect(typeof metaEn.title === 'string' && metaEn.title.trim().length > 0).toBe(true)
    expect(String(metaEn.title)).not.toMatch(/[\u4e00-\u9fff]/)
    expect(metaEn.title).not.toBe(metaZh.title)

    const htmlEn = renderToStaticMarkup(await pageMod.default({}))
    expect(htmlEn).toContain('data-legal-takedown-panel=""')
    expect(htmlEn).toContain('data-compliance-registry-panel=""')
    expect(htmlEn).not.toMatch(/[\u4e00-\u9fff]/)
    expect(htmlEn).not.toMatch(RAW_UUID_CHECK_RE)

    // 3. ?state=loading|empty|error 三态支持
    for (const state of ['loading', 'empty', 'error'] as const) {
      const stateHtml = renderToStaticMarkup(
        await pageMod.default({
          searchParams: Promise.resolve({ state }),
        }),
      )
      expect(stateHtml).toContain(`data-ops-state="${state}"`)
      expect(stateHtml).toContain('href="/"')
      expect(stateHtml).not.toMatch(RAW_UUID_CHECK_RE)
    }
  })
})

describe('OPS-LEGAL-TAKEDOWN-COMPLIANCE-MAP-UI · 纯领域状态机不变量（受限证据脱敏 / 法定 SLA / 双人复核 / 反通知 / 合规登记册）', () => {
  it('受限证据库默认脱敏与角色门禁、法定响应 SLA（UTC+8）、官方来函核验、反通知原单号绑定与 <ReviewGate> 终态回执严格闭环', () => {
    expect(formatLegalUtc8DateTime('2026-12-15T08:00:00.000Z')).toBe('2026-12-15 16:00:00 UTC+8')
    expect(COUNTER_NOTICE_RESTORATION_DAYS).toBe(14)

    const defaultQueue = createDefaultLegalRequests()
    expect(defaultQueue.length).toBeGreaterThanOrEqual(3)

    const dmcaCase = defaultQueue.find((item) => item.category === 'DMCA_TAKEDOWN')
    const courtOrderCase = defaultQueue.find((item) => item.category === 'COURT_ORDER')
    expect(dmcaCase).toBeDefined()
    expect(courtOrderCase).toBeDefined()
    if (!dmcaCase || !courtOrderCase) throw new Error('expected default legal cases')

    // 1. 默认 RESTRICTED 封存态：绝不暴露原始投诉人邮箱/电话与完整 64 位 SHA-256 哈希
    const sealedView = redactRestrictedEvidence(dmcaCase, null)
    expect(sealedView.isUnsealed).toBe(false)
    expect(sealedView.badge).toBe('RESTRICTED')
    expect(sealedView.complainantContactDisplay).not.toBe(dmcaCase.rawComplainantEmail)
    expect(sealedView.complainantPhoneDisplay).not.toBe(dmcaCase.rawComplainantPhone)
    expect(sealedView.evidenceHashDisplay).not.toBe(dmcaCase.sealedEvidenceSha256)

    // 2. 角色门禁：只读或普通客服角色禁止启封受限证据库；特权风控/超管角色须填写 >=4 字审计理由
    expect(canRoleUnsealEvidenceVault('OPS_READONLY')).toBe(false)
    expect(canRoleUnsealEvidenceVault('OPS_SUPPORT')).toBe(false)
    expect(canRoleUnsealEvidenceVault('REVIEWER')).toBe(false)
    expect(canRoleUnsealEvidenceVault('OPS_RISK')).toBe(true)
    expect(canRoleUnsealEvidenceVault('OPS_SUPER_ADMIN')).toBe(true)

    const deniedRoleRes = unsealRestrictedEvidence({
      record: dmcaCase,
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_READONLY',
      reason: '合规抽检核验原件',
      nowMs: FIXED_NOW_MS,
    })
    expect(deniedRoleRes).toEqual({ ok: false, errorCode: 'vault_role_forbidden' })

    const shortReasonRes = unsealRestrictedEvidence({
      record: dmcaCase,
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_RISK',
      reason: '查',
      nowMs: FIXED_NOW_MS,
    })
    expect(shortReasonRes).toEqual({ ok: false, errorCode: 'vault_reason_too_short' })

    const unsealOkRes = unsealRestrictedEvidence({
      record: dmcaCase,
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_RISK',
      reason: '核验 DMCA 权利人授权委托书与原始哈希',
      nowMs: FIXED_NOW_MS,
    })
    expect(unsealOkRes.ok).toBe(true)
    if (!unsealOkRes.ok) throw new Error('expected unseal ok')
    expect(unsealOkRes.vaultState.vaultAccessRef).toMatch(/^VLT-20261215-\d{4}$/)
    expect(unsealOkRes.vaultState.accessedAtUtc8).toBe('2026-12-15 16:00:00 UTC+8')
    const unsealedView = redactRestrictedEvidence(dmcaCase, unsealOkRes.vaultState)
    expect(unsealedView.isUnsealed).toBe(true)
    expect(unsealedView.complainantContactDisplay).toBe(dmcaCase.rawComplainantEmail)
    expect(unsealedView.evidenceHashDisplay).toBe(dmcaCase.sealedEvidenceSha256)

    // 3. 法定响应 SLA 倒计时（UTC+8）：NORMAL (>12h) / DUE_SOON (<=12h) / OVERDUE (<=0)
    const normalSla = computeStatutorySlaCountdown({
      submittedAt: '2026-12-15T00:00:00.000Z',
      statutoryWindowHours: 48,
      nowMs: FIXED_NOW_MS,
    })
    expect(normalSla.urgency).toBe('NORMAL')
    expect(normalSla.overdue).toBe(false)
    expect(normalSla.remainingHours).toBe(40)
    expect(normalSla.deadlineUtc8).toBe('2026-12-17 08:00:00 UTC+8')

    const dueSoonSla = computeStatutorySlaCountdown({
      submittedAt: '2026-12-13T16:00:00.000Z',
      statutoryWindowHours: 48,
      nowMs: FIXED_NOW_MS,
    })
    expect(dueSoonSla.urgency).toBe('DUE_SOON')
    expect(dueSoonSla.remainingHours).toBe(8)

    const overdueSla = computeStatutorySlaCountdown({
      submittedAt: '2026-12-12T08:00:00.000Z',
      statutoryWindowHours: 48,
      nowMs: FIXED_NOW_MS,
    })
    expect(overdueSla.urgency).toBe('OVERDUE')
    expect(overdueSla.overdue).toBe(true)

    // 4. 官方法院/执法来函：未核验来源时阻断 <ReviewGate>；核验拒绝后永久阻断；核验通过后放行法律保全
    const pendingCourtOrder: LegalRequestRecord = {
      ...courtOrderCase,
      authorityVerification: 'PENDING_VERIFICATION',
      status: 'INTAKE_REVIEW',
    }
    expect(evaluateLegalGateEligibility(pendingCourtOrder)).toEqual({
      eligible: false,
      blockerCode: 'authority_verification_pending',
    })

    const rejectedCourtRes = verifyOfficialAuthoritySource(pendingCourtOrder, {
      decision: 'REJECTED_INVALID',
      verificationNote: '文书签章与管辖法院核验不符，拒绝执行',
      nowMs: FIXED_NOW_MS,
    })
    expect(rejectedCourtRes.ok).toBe(true)
    if (!rejectedCourtRes.ok) throw new Error('expected rejectedCourtRes ok')
    expect(rejectedCourtRes.record.status).toBe('AUTHORITY_REJECTED')
    expect(evaluateLegalGateEligibility(rejectedCourtRes.record)).toEqual({
      eligible: false,
      blockerCode: 'authority_verification_rejected',
    })

    const verifiedCourtRes = verifyOfficialAuthoritySource(pendingCourtOrder, {
      decision: 'VERIFIED_VALID',
      verificationNote: '已通过高等法院书记官专线核验保全令编号与管辖范围',
      nowMs: FIXED_NOW_MS,
    })
    expect(verifiedCourtRes.ok).toBe(true)
    if (!verifiedCourtRes.ok) throw new Error('expected verifiedCourtRes ok')
    expect(evaluateLegalGateEligibility(verifiedCourtRes.record).eligible).toBe(true)

    // 5. <ReviewGate> 双人复核门禁：未生效记录不得执行下架；第二独立复核人 TOTP 批准后产出 UTC+8 回执
    const gateSubmitRes = submitReviewGateAction({
      tenantId: dmcaCase.tenantSlug,
      actionType: 'SITE_TAKEDOWN',
      riskLevel: 'HIGH',
      reviewMode: 'SECOND_PERSON',
      initiatorStaffId: STAFF_INITIATOR_UUID,
      initiatorDisplayName: 'Legal Ops #0301',
      reason: '权利人权属证明齐备，申请下架侵权商品落地页',
      nowMs: FIXED_NOW_MS,
    })
    if (!gateSubmitRes.ok) throw new Error('expected gateSubmitRes ok')

    const pendingCase = attachLegalReviewGateSubmission(dmcaCase, 'EXECUTE_TAKEDOWN', gateSubmitRes.record)
    expect(pendingCase.status).toBe('PENDING_DUAL_REVIEW')
    expect(finalizeLegalActionFromReviewGate(pendingCase, gateSubmitRes.record, FIXED_NOW_MS).ok).toBe(false)

    // 发起人自审被 ReviewGate 拒绝
    const selfApprove = approveReviewGateAction(gateSubmitRes.record, {
      reviewerStaffId: STAFF_INITIATOR_UUID,
      totpCode: '246810',
      expectedTotpCode: '246810',
      reason: '尝试自审放行',
      nowMs: FIXED_NOW_MS + 60_000,
    })
    expect(selfApprove).toEqual({ ok: false, errorCode: 'self_review_forbidden' })

    // 第二位独立复核人 TOTP 批准
    const peerApprove = approveReviewGateAction(gateSubmitRes.record, {
      reviewerStaffId: STAFF_REVIEWER_UUID,
      reviewerDisplayName: 'Senior Counsel #0402',
      totpCode: '246810',
      expectedTotpCode: '246810',
      reason: '复核权属链条与侵权比对无误，批准执行下架',
      nowMs: FIXED_NOW_MS + 120_000,
    })
    if (!peerApprove.ok) throw new Error('expected peerApprove ok')

    const finalizedTakedown = finalizeLegalActionFromReviewGate(pendingCase, peerApprove.record, FIXED_NOW_MS + 120_000)
    expect(finalizedTakedown.ok).toBe(true)
    if (!finalizedTakedown.ok) throw new Error('expected finalizedTakedown ok')
    expect(finalizedTakedown.record.status).toBe('TAKEDOWN_EXECUTED')
    expect(finalizedTakedown.record.executionReceipt?.receiptRef).toMatch(/^LGL-20261215-\d{4}$/)
    expect(finalizedTakedown.record.executionReceipt?.effectiveAtUtc8).toBe('2026-12-15 16:02:00 UTC+8')
    expect(finalizedTakedown.record.executionReceipt?.auditRef).toBe(peerApprove.record.auditRef)

    // 6. 反通知追踪：必须精确匹配原通知编号，官方司法保全令禁止受理商业反通知，且禁止内嵌原始 UUID
    expect(
      registerCounterNotice(verifiedCourtRes.record, {
        parentNoticeRef: verifiedCourtRes.record.caseRef,
        respondentStatement: '申请针对法院保全令提交反通知恢复页面上线',
        jurisdictionConsent: true,
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ ok: false, errorCode: 'counter_notice_not_allowed_for_official_order' })

    expect(
      registerCounterNotice(finalizedTakedown.record, {
        parentNoticeRef: 'NTC-WRONG-9999',
        respondentStatement: '我方拥有原创摄影底片与完整授权链条，申请恢复展示',
        jurisdictionConsent: true,
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ ok: false, errorCode: 'counter_notice_parent_mismatch' })

    expect(
      registerCounterNotice(finalizedTakedown.record, {
        parentNoticeRef: finalizedTakedown.record.caseRef,
        respondentStatement: `内部引用 ${STAFF_INITIATOR_UUID} 申请恢复商品页`,
        jurisdictionConsent: true,
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ ok: false, errorCode: 'raw_uuid_forbidden' })

    const counterOk = registerCounterNotice(finalizedTakedown.record, {
      parentNoticeRef: finalizedTakedown.record.caseRef,
      respondentStatement: '我方持有工业灯具外观专利与原图底片授权，同意接受司法管辖并申请恢复',
      jurisdictionConsent: true,
      nowMs: FIXED_NOW_MS + 180_000,
    })
    expect(counterOk.ok).toBe(true)
    if (!counterOk.ok) throw new Error('expected counterOk ok')
    expect(counterOk.record.status).toBe('COUNTER_NOTICE_PENDING')
    expect(counterOk.record.counterNotice?.counterNoticeRef).toMatch(/^CNT-20261215-\d{4}$/)
    expect(counterOk.record.counterNotice?.restorationWindowEndsUtc8).toBe('2026-12-29 16:03:00 UTC+8')
  })

  it('合规数据地图与五标签登记册（MAP / JUR / SUB / POLICY / CONTACT）：逾期复审检测、子处理方 <30 天 SUBHOLD 拦截与 CSV/JSON 零 UUID 快照', () => {
    expect(COMPLIANCE_REGISTRY_TABS).toEqual(['MAP', 'JUR', 'SUB', 'POLICY', 'CONTACT'])
    expect(SUPPORTED_JURISDICTION_CODES).toEqual(['EU', 'UK', 'US', 'SG', 'CN'])
    expect(SUBPROCESSOR_NOTICE_LEAD_DAYS).toBe(30)

    const dataset = createDefaultComplianceRegistry()
    expect(dataset.JUR.map((j) => j.jurisdictionCode)).toEqual(['EU', 'UK', 'US', 'SG', 'CN'])
    expect(dataset.MAP.length).toBeGreaterThanOrEqual(3)
    expect(dataset.SUB.length).toBeGreaterThanOrEqual(3)
    expect(dataset.POLICY.length).toBeGreaterThanOrEqual(3)
    expect(dataset.CONTACT.length).toBeGreaterThanOrEqual(3)

    // 1. 逾期复审健康度计算
    expect(evaluateRegistryReviewHealth('2026-11-30T00:00:00.000Z', FIXED_NOW_MS).health).toBe('OVERDUE')
    expect(evaluateRegistryReviewHealth('2026-12-28T00:00:00.000Z', FIXED_NOW_MS).health).toBe('DUE_SOON')
    expect(evaluateRegistryReviewHealth('2027-06-01T00:00:00.000Z', FIXED_NOW_MS).health).toBe('CURRENT')

    // 2. 子处理方变更提前 30 天公告守卫（SUBHOLD）
    const under30d = evaluateSubprocessorNoticeWindow('2026-12-28T08:00:00.000Z', FIXED_NOW_MS)
    expect(under30d.canDispatchNotice).toBe(false)
    expect(under30d.holdCode).toBe('SUBHOLD_UNDER_30_DAYS')

    const over30d = evaluateSubprocessorNoticeWindow('2027-02-01T08:00:00.000Z', FIXED_NOW_MS)
    expect(over30d.canDispatchNotice).toBe(true)
    expect(over30d.holdCode).toBeNull()

    // 3. 标签筛选与仅看逾期过滤
    const mapAll = filterComplianceRegistryTab(dataset, 'MAP', { locale: 'zh-CN', nowMs: FIXED_NOW_MS })
    const mapOverdue = filterComplianceRegistryTab(dataset, 'MAP', { locale: 'zh-CN', overdueOnly: true, nowMs: FIXED_NOW_MS })
    expect(mapOverdue.items.length).toBeGreaterThanOrEqual(1)
    expect(mapOverdue.items.length).toBeLessThan(mapAll.items.length)
    for (const entry of mapOverdue.items) {
      expect(evaluateRegistryReviewHealth(entry.reviewDueAt, FIXED_NOW_MS).overdue).toBe(true)
    }

    // 4. CSV / JSON 审计快照摘要：即使混入带原始 36 位 UUID 的脏备注，导出快照也必须 100% 剥离 UUID
    const pollutedDataset = {
      ...dataset,
      MAP: dataset.MAP.map((row, idx) =>
        idx === 0
          ? {
              ...row,
              purposeEn: `${row.purposeEn} (trace ${STAFF_INITIATOR_UUID})`,
              purposeZh: `${row.purposeZh}（内部追踪 ${STAFF_REVIEWER_UUID}）`,
            }
          : row,
      ),
    }

    const jsonSnap = buildComplianceAuditSnapshot({
      dataset: pollutedDataset,
      format: 'JSON',
      locale: 'en',
      nowMs: FIXED_NOW_MS,
    })
    expect(jsonSnap.snapshotRef).toMatch(/^SNAP-20261215-\d{4}$/)
    expect(jsonSnap.generatedAtUtc8).toBe('2026-12-15 16:00:00 UTC+8')
    expect(jsonSnap.overdueCount).toBeGreaterThanOrEqual(2)
    expect(hasRawUuidLeakage(jsonSnap.payload)).toBe(false)
    expect(jsonSnap.payload).not.toContain(STAFF_INITIATOR_UUID)
    const parsedJson = JSON.parse(jsonSnap.payload) as { jurisdictions: string[]; totalEntries: number }
    expect(parsedJson.jurisdictions).toEqual(['EU', 'UK', 'US', 'SG', 'CN'])
    expect(parsedJson.totalEntries).toBe(jsonSnap.totalEntries)

    const csvSnap = buildComplianceAuditSnapshot({
      dataset: pollutedDataset,
      format: 'CSV',
      locale: 'zh-CN',
      nowMs: FIXED_NOW_MS,
    })
    expect(hasRawUuidLeakage(csvSnap.payload)).toBe(false)
    expect(csvSnap.payload).not.toContain(STAFF_REVIEWER_UUID)
    expect(csvSnap.payload).toContain('MAP')
    expect(csvSnap.payload).toContain('JUR')
    expect(csvSnap.payload).toContain('SUB')
    expect(csvSnap.payload).toContain('POLICY')
    expect(csvSnap.payload).toContain('CONTACT')
    expect(scrubRawUuids(`id=${STAFF_INITIATOR_UUID}`)).toBe('id=[REDACTED-ID]')
  })
})

describe('OPS-LEGAL-TAKEDOWN-COMPLIANCE-MAP-UI · 客户端双工作台交互（受限证据启封 / <ReviewGate> TOTP 双人审批 / 五标签登记册与快照导出）', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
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

  it('侵权与官方来函工作台：默认隐藏敏感证据且拦截低权限启封；授权角色启封留痕、经 <ReviewGate> 双人 TOTP 复核执行下架与法院保全并追踪反通知', async () => {
    const defaultCases = createDefaultLegalRequests()
    const dmcaCase = defaultCases.find((item) => item.category === 'DMCA_TAKEDOWN')
    const courtCase = defaultCases.find((item) => item.category === 'COURT_ORDER')
    if (!dmcaCase || !courtCase) throw new Error('expected default cases')

    // 1. 低权限角色（OPS_READONLY）渲染：敏感邮箱与证据哈希隐藏，点击启封触发角色拦截告警
    await act(async () => {
      root.render(
        h(
          StrictMode,
          null,
          h(LegalTakedownEvidencePanel, {
            locale: 'zh-CN',
            currentStaffId: STAFF_INITIATOR_UUID,
            currentStaffRole: 'OPS_READONLY',
            initialCases: [dmcaCase, courtCase],
            expectedTotpCode: '246810',
            nowProvider: () => FIXED_NOW_MS,
          }),
        ),
      )
    })

    expect(host.querySelector('[data-restricted-vault-badge="RESTRICTED"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toContain(dmcaCase.rawComplainantEmail)
    expect(host.textContent ?? '').not.toContain(dmcaCase.sealedEvidenceSha256)
    expect(host.innerHTML).not.toMatch(RAW_UUID_CHECK_RE)

    const unsealFormReadonly = host.querySelector<HTMLFormElement>('form[data-vault-unseal-form]')
    const unsealReasonInputReadonly = unsealFormReadonly?.querySelector<HTMLInputElement>('input[name="vaultReason"]')
    await act(async () => {
      if (unsealReasonInputReadonly) setControlValue(unsealReasonInputReadonly, '核查原始权属文件')
      if (unsealFormReadonly) submitForm(unsealFormReadonly)
    })
    expect(host.querySelector('[data-vault-error="vault_role_forbidden"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toContain(dmcaCase.rawComplainantEmail)

    // 2. 切换为授权风控角色（OPS_RISK）：空理由聚焦错误框 -> 填有效理由后启封展示并产出 VLT-* UTC+8 回执 -> 支持重新封存
    await act(async () => {
      root.render(
        h(
          StrictMode,
          null,
          h(LegalTakedownEvidencePanel, {
            locale: 'zh-CN',
            currentStaffId: STAFF_INITIATOR_UUID,
            currentStaffRole: 'OPS_RISK',
            initialCases: [dmcaCase, courtCase],
            expectedTotpCode: '246810',
            nowProvider: () => FIXED_NOW_MS,
          }),
        ),
      )
    })

    const unsealForm = host.querySelector<HTMLFormElement>('form[data-vault-unseal-form]')
    const unsealInput = unsealForm?.querySelector<HTMLInputElement>('input[name="vaultReason"]')
    await act(async () => {
      if (unsealForm) submitForm(unsealForm)
    })
    expect(host.querySelector('[data-vault-error="vault_reason_too_short"]')).not.toBeNull()
    expect(unsealInput?.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(unsealInput)

    await act(async () => {
      if (unsealInput) setControlValue(unsealInput, '核验 DMCA 宣誓书与公证页面快照哈希')
      if (unsealForm) submitForm(unsealForm)
    })
    expect(host.querySelector('[data-vault-access-receipt]')).not.toBeNull()
    expect(host.textContent ?? '').toContain(dmcaCase.rawComplainantEmail)
    expect(host.textContent ?? '').toContain(dmcaCase.sealedEvidenceSha256)

    const resealBtn = host.querySelector<HTMLButtonElement>('button[data-vault-action="reseal"]')
    await act(async () => {
      resealBtn?.click()
    })
    expect(host.textContent ?? '').not.toContain(dmcaCase.rawComplainantEmail)

    // 3. 通过 <ReviewGate> 提交下架申请 -> 发起人看到自审阻断 -> 切换第二复核人完成 TOTP 审批并产出 UTC+8 下架回执
    const gateContainer = host.querySelector<HTMLElement>(`[data-legal-review-gate="${dmcaCase.caseId}"]`)
    const gateForm = gateContainer?.querySelector<HTMLFormElement>('form')
    const gateReason = gateForm?.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')
    expect(gateForm).not.toBeNull()

    await act(async () => {
      if (gateReason) setControlValue(gateReason, '侵权证据比对成立，发起目标商品页紧急下架')
      if (gateForm) submitForm(gateForm)
    })

    expect(host.querySelector('[data-review-gate-status="PENDING_REVIEW"]')).not.toBeNull()
    expect(host.querySelector('[data-review-gate-self-block]')).not.toBeNull()
    expect(host.querySelector('[data-legal-execution-receipt]')).toBeNull()

    // 切换第二独立复核人（STAFF_REVIEWER_UUID）
    await act(async () => {
      root.render(
        h(
          StrictMode,
          null,
          h(LegalTakedownEvidencePanel, {
            locale: 'zh-CN',
            currentStaffId: STAFF_REVIEWER_UUID,
            currentStaffRole: 'OPS_SUPER_ADMIN',
            initialCases: [dmcaCase, courtCase],
            expectedTotpCode: '246810',
            nowProvider: () => FIXED_NOW_MS + 120_000,
          }),
        ),
      )
    })

    const openApproveBtn = host.querySelector<HTMLButtonElement>('button[data-review-gate-action="open-approve"]')
    expect(openApproveBtn).not.toBeNull()
    await act(async () => {
      openApproveBtn?.click()
    })

    const stepUpDialog = host.querySelector<HTMLDialogElement>('dialog[data-review-gate-modal="totp-step-up"][open]')
    expect(stepUpDialog).not.toBeNull()
    const totpInput = stepUpDialog?.querySelector<HTMLInputElement>('input[name="totpCode"]')
    const reviewReasonInput = stepUpDialog?.querySelector<HTMLTextAreaElement>('textarea[name="reviewReason"]')
    const stepUpForm = stepUpDialog?.querySelector<HTMLFormElement>('form')

    await act(async () => {
      if (totpInput) setControlValue(totpInput, '246810')
      if (reviewReasonInput) setControlValue(reviewReasonInput, '第二人复核权利人授权链无误，批准执行下架')
      if (stepUpForm) submitForm(stepUpForm)
    })

    const takedownReceipt = host.querySelector<HTMLElement>(`[data-legal-execution-receipt="${dmcaCase.caseId}"]`)
    expect(takedownReceipt).not.toBeNull()
    expect(takedownReceipt?.textContent ?? '').toContain('2026-12-15 16:02:00 UTC+8')
    expect(host.innerHTML).not.toMatch(RAW_UUID_CHECK_RE)

    // 4. 反通知登记：原通知单号不匹配时标红聚焦，匹配且勾选管辖同意后生成 14 天恢复窗口回执
    const counterForm = host.querySelector<HTMLFormElement>('form[data-counter-notice-form]')
    const parentRefInput = counterForm?.querySelector<HTMLInputElement>('input[name="parentNoticeRef"]')
    const statementInput = counterForm?.querySelector<HTMLTextAreaElement>('textarea[name="respondentStatement"]')
    const consentCheckbox = counterForm?.querySelector<HTMLInputElement>('input[name="jurisdictionConsent"]')

    await act(async () => {
      if (parentRefInput) setControlValue(parentRefInput, 'NTC-INVALID-000')
      if (counterForm) submitForm(counterForm)
    })
    expect(host.querySelector('[data-counter-notice-error="counter_notice_parent_mismatch"]')).not.toBeNull()
    expect(parentRefInput?.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(parentRefInput)

    await act(async () => {
      if (parentRefInput) setControlValue(parentRefInput, dmcaCase.caseRef)
      if (statementInput) setControlValue(statementInput, '商户已提交原始工业设计图纸与时间戳存证，依法提交反通知申请恢复')
      consentCheckbox?.click()
    })
    await act(async () => {
      if (counterForm) submitForm(counterForm)
    })
    expect(host.querySelector('[data-counter-notice-receipt]')).not.toBeNull()
    expect(host.querySelector('[data-counter-notice-receipt]')?.textContent ?? '').toContain('2026-12-29 16:02:00 UTC+8')

    // 5. 切换至法院保全令案件：先核验官方文书来源，再选 PLACE_LEGAL_HOLD 通过 <ReviewGate> 双人复核施加保密法律保全
    const selectCourtBtn = host.querySelector<HTMLButtonElement>(`button[data-select-legal-case="${courtCase.caseId}"]`)
    await act(async () => {
      selectCourtBtn?.click()
    })
    expect(host.querySelector('[data-confidential-merchant-hidden="true"]')).not.toBeNull()

    if (courtCase.authorityVerification !== 'VERIFIED_VALID') {
      expect(host.querySelector('[data-legal-gate-locked="authority_verification_pending"]')).not.toBeNull()
      const verifyForm = host.querySelector<HTMLFormElement>('form[data-authority-verify-form]')
      const verifyNoteInput = verifyForm?.querySelector<HTMLInputElement>('input[name="verificationNote"]')
      await act(async () => {
        if (verifyNoteInput) setControlValue(verifyNoteInput, '已与法院执行庭核对案号与协查范围一致')
        if (verifyForm) submitForm(verifyForm)
      })
    }

    const holdRadio = host.querySelector<HTMLInputElement>('input[name="legalDisposition"][value="PLACE_LEGAL_HOLD"]')
    await act(async () => {
      holdRadio?.click()
    })

    const courtGateForm = host.querySelector<HTMLElement>(`[data-legal-review-gate="${courtCase.caseId}"]`)?.querySelector<HTMLFormElement>('form')
    const courtGateReason = courtGateForm?.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')
    await act(async () => {
      if (courtGateReason) setControlValue(courtGateReason, '依据已核验法院保全裁定书对目标租户数据施加法律保全')
      if (courtGateForm) submitForm(courtGateForm)
    })

    // 切回 STAFF_INITIATOR_UUID 作为第二复核人批准STAFF_REVIEWER_UUID发起的法律保全
    await act(async () => {
      root.render(
        h(
          StrictMode,
          null,
          h(LegalTakedownEvidencePanel, {
            locale: 'zh-CN',
            currentStaffId: STAFF_INITIATOR_UUID,
            currentStaffRole: 'OPS_RISK',
            initialCases: [dmcaCase, courtCase],
            expectedTotpCode: '246810',
            nowProvider: () => FIXED_NOW_MS + 240_000,
          }),
        ),
      )
    })

    const courtApproveBtn = host.querySelector<HTMLButtonElement>('button[data-review-gate-action="open-approve"]')
    await act(async () => {
      courtApproveBtn?.click()
    })
    const courtDialog = host.querySelector<HTMLDialogElement>('dialog[data-review-gate-modal="totp-step-up"][open]')
    const courtTotp = courtDialog?.querySelector<HTMLInputElement>('input[name="totpCode"]')
    const courtRevReason = courtDialog?.querySelector<HTMLTextAreaElement>('textarea[name="reviewReason"]')
    const courtStepForm = courtDialog?.querySelector<HTMLFormElement>('form')
    await act(async () => {
      if (courtTotp) setControlValue(courtTotp, '246810')
      if (courtRevReason) setControlValue(courtRevReason, '复核法院裁定书案号与保全范围无误，批准施加强制保全')
      if (courtStepForm) submitForm(courtStepForm)
    })

    const holdReceipt = host.querySelector<HTMLElement>(`[data-legal-execution-receipt="${courtCase.caseId}"]`)
    expect(holdReceipt).not.toBeNull()
    expect(holdReceipt?.getAttribute('data-legal-disposition')).toBe('PLACE_LEGAL_HOLD')
    expect(host.innerHTML).not.toMatch(RAW_UUID_CHECK_RE)
  })

  it('合规数据地图与登记册工作台：五标签 WAI-ARIA 切换与键盘导航、逾期筛选、SUBHOLD 30 天公告拦截及 CSV/JSON 审计快照零 UUID 泄漏', async () => {
    await act(async () => {
      root.render(
        h(
          StrictMode,
          null,
          h(ComplianceDataMapRegistryPanel, {
            locale: 'en',
            nowProvider: () => FIXED_NOW_MS,
          }),
        ),
      )
    })

    const tablist = host.querySelector<HTMLElement>('[role="tablist"]')
    expect(tablist).not.toBeNull()
    const tabs = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    expect(tabs.map((t) => t.getAttribute('data-registry-tab'))).toEqual(['MAP', 'JUR', 'SUB', 'POLICY', 'CONTACT'])
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true')

    // 键盘 ArrowRight 切换到 JUR 标签并核验 EU / UK / US / SG / CN 五大司法辖区
    await act(async () => {
      tabs[0]?.focus()
      tabs[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('true')
    const jurPanel = host.querySelector<HTMLElement>('[data-registry-tabpanel="JUR"]')
    expect(jurPanel?.hasAttribute('hidden')).toBe(false)
    for (const code of ['EU', 'UK', 'US', 'SG', 'CN']) {
      expect(jurPanel?.querySelector(`[data-jurisdiction-code="${code}"]`)).not.toBeNull()
    }

    // 切换到 SUB 标签：核验逾期复审徽标与 <30 天变更公告 SUBHOLD 拦截告警
    await act(async () => {
      tabs[2]?.click()
    })
    expect(tabs[2]?.getAttribute('aria-selected')).toBe('true')
    const subPanel = host.querySelector<HTMLElement>('[data-registry-tabpanel="SUB"]')
    expect(subPanel?.querySelector('[data-review-health="OVERDUE"]')).not.toBeNull()
    expect(subPanel?.querySelector('[data-subhold-badge="SUBHOLD_UNDER_30_DAYS"]')).not.toBeNull()

    const blockedDispatchBtn = subPanel?.querySelector<HTMLButtonElement>('button[data-subprocessor-notice-check="blocked"]')
    expect(blockedDispatchBtn).not.toBeNull()
    await act(async () => {
      blockedDispatchBtn?.click()
    })
    expect(host.querySelector('[data-subhold-alert="SUBHOLD_UNDER_30_DAYS"]')).not.toBeNull()

    // 切换到 POLICY 与 CONTACT 标签核验内容渲染
    await act(async () => {
      tabs[3]?.click()
    })
    const policyPanel = host.querySelector<HTMLElement>('[data-registry-tabpanel="POLICY"]')
    expect(policyPanel?.hasAttribute('hidden')).toBe(false)
    expect(policyPanel?.textContent ?? '').toContain('DPA')

    await act(async () => {
      tabs[4]?.click()
    })
    const contactPanel = host.querySelector<HTMLElement>('[data-registry-tabpanel="CONTACT"]')
    expect(contactPanel?.hasAttribute('hidden')).toBe(false)
    expect(contactPanel?.textContent ?? '').toContain('DPO')

    // 切回 MAP 开启“仅显示逾期”过滤
    await act(async () => {
      tabs[0]?.click()
    })
    const overdueToggle = host.querySelector<HTMLButtonElement>('button[data-registry-overdue-toggle]')
    await act(async () => {
      overdueToggle?.click()
    })
    expect(overdueToggle?.getAttribute('aria-pressed')).toBe('true')
    const mapPanel = host.querySelector<HTMLElement>('[data-registry-tabpanel="MAP"]')
    expect(mapPanel?.querySelectorAll('[data-review-health="CURRENT"]').length).toBe(0)
    expect(mapPanel?.querySelectorAll('[data-review-health="OVERDUE"]').length).toBeGreaterThanOrEqual(1)

    // CSV / JSON 审计快照切换：零中文残留（en 模式）且零原始 36 位内部 UUID
    const snapshotBox = host.querySelector<HTMLElement>('[data-compliance-audit-snapshot]')
    expect(snapshotBox).not.toBeNull()
    expect(snapshotBox?.textContent ?? '').toContain('"jurisdictions"')

    const csvFormatBtn = host.querySelector<HTMLButtonElement>('button[data-snapshot-format="CSV"]')
    await act(async () => {
      csvFormatBtn?.click()
    })
    expect(csvFormatBtn?.getAttribute('aria-pressed')).toBe('true')
    expect(snapshotBox?.textContent ?? '').toContain('section,code,title,region_or_scope,status,review_due_utc8')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.innerHTML).not.toMatch(RAW_UUID_CHECK_RE)
  })
})

describe('OPS-LEGAL-TAKEDOWN-COMPLIANCE-MAP-UI · Tokens v2、RSC 边界、min-h-11、语义地标与中英双语 100% 对称门禁', () => {
  it('独占路径零硬编码色值、纯模型无 use client、双语字典 100% 键集对称（en 零中文）且全交互控件满足 min-h-11', () => {
    expect(existsSync(LEGAL_COMPLIANCE_DIR)).toBe(true)
    expect(existsSync(COMPLIANCE_MAP_PAGE_FILE)).toBe(true)

    const files = readdirSync(LEGAL_COMPLIANCE_DIR)
    expect(files).toEqual(
      expect.arrayContaining([
        'legal-compliance-model.ts',
        'ops-route-session.ts',
        'takedown-evidence-panel.tsx',
        'compliance-data-map-panel.tsx',
        'legal-compliance-workbench.tsx',
        'messages.zh-CN.json',
        'messages.en.json',
      ]),
    )

    // 1. RSC 纯模型与服务端会话辅助不得带 use client
    for (const serverSafeFile of ['legal-compliance-model.ts', 'ops-route-session.ts']) {
      const src = readFileSync(join(LEGAL_COMPLIANCE_DIR, serverSafeFile), 'utf8').trimStart()
      expect(src.startsWith("'use client'") || src.startsWith('"use client"')).toBe(false)
    }

    // 2. Tokens v2 门禁：零硬编码 hex / rgb() / hsl() 色值
    const allCheckedPaths = [...files.map((f) => join(LEGAL_COMPLIANCE_DIR, f)), COMPLIANCE_MAP_PAGE_FILE]
    for (const absPath of allCheckedPaths) {
      const content = readFileSync(absPath, 'utf8')
      expect(content, `${absPath} 严禁硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${absPath} 严禁硬编码 rgb()/hsl() 色值`).not.toMatch(/\b(?:rgba?|hsla?)\s*\(/i)
    }

    // 3. 中英双语字典 100% 键集对称、非空、en 零中文字符、零内部规格编号或原型字样
    const zh = JSON.parse(readFileSync(join(LEGAL_COMPLIANCE_DIR, 'messages.zh-CN.json'), 'utf8')) as Record<string, unknown>
    const en = JSON.parse(readFileSync(join(LEGAL_COMPLIANCE_DIR, 'messages.en.json'), 'utf8')) as Record<string, unknown>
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
      /\b(?:UI-OP-\d+[a-z]?|O30(?:\.\d+)?|O35(?:\.\d+)?|O46(?:\.[A-Z]+|\.\d+)?|OPS-LEGAL-TAKEDOWN-COMPLIANCE-MAP-UI)\b|模拟|联调原型|假数据|prototype|mocked/i
    for (const [k, v] of Object.entries(fz)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `中文文案禁止泄漏内部代号：${k}`).not.toMatch(forbiddenCopyPattern)
    }
    for (const [k, v] of Object.entries(fe)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `英文文案严禁残留中文字符：${k}`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `英文文案禁止泄漏内部代号：${k}`).not.toMatch(forbiddenCopyPattern)
    }

    // 4. SSR 全工作台双语渲染核验：语义地标、表格 caption + th[scope="col"]、全交互控件 min-h-11、零中文残留（en）与零 UUID
    for (const locale of ['zh-CN', 'en'] as const) {
      const html = renderToStaticMarkup(
        h(LegalComplianceWorkbench, {
          locale,
          currentStaffId: STAFF_INITIATOR_UUID,
          currentStaffRole: 'OPS_RISK',
          nowProvider: () => FIXED_NOW_MS,
        }),
      )
      const container = document.createElement('div')
      container.innerHTML = html

      expect(container.textContent ?? '').not.toMatch(forbiddenCopyPattern)
      expect(container.innerHTML).not.toMatch(RAW_UUID_CHECK_RE)
      if (locale === 'en') {
        expect(container.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }

      // 语义地标与表格头
      expect(container.querySelectorAll('section[aria-labelledby]').length).toBeGreaterThanOrEqual(2)
      expect(container.querySelectorAll('table caption').length).toBeGreaterThanOrEqual(2)
      expect(container.querySelectorAll('table th[scope="col"]').length).toBeGreaterThanOrEqual(8)
      expect(container.querySelector('[role="tablist"]')).not.toBeNull()
      expect(container.querySelectorAll('[role="tabpanel"]').length).toBe(5)

      const controls = Array.from(
        container.querySelectorAll<HTMLElement>('button, select, textarea, input:not([type="radio"]):not([type="checkbox"]), a[href]'),
      )
      expect(controls.length).toBeGreaterThanOrEqual(12)
      for (const ctrl of controls) {
        expect(ctrl.className, `${locale} 交互控件 <${ctrl.tagName.toLowerCase()}> 缺少 min-h-11`).toContain('min-h-11')
      }
    }
  })
})
