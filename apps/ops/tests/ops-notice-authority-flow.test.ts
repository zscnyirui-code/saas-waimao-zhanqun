// @vitest-environment happy-dom
// 平台运营台侵权通知与官方来函受限证据流工作台独立验收锁测（TDD 先红后锁再绿）：
// 覆盖：
// 1. /notice-authority 专页 2FA 会话守卫、OpsShell 挂载、中英独立 generateMetadata 与 loading/error 边界；
// 2. 侵权通知四阶段正向闭环（pending_evidence -> takedown_applied -> counter_notice_received -> decision_recorded 维持下线/恢复上架）；
// 3. 反通知强制关联已存在且同租户/同案件原通知编号（缺失/空白立即拒绝报 original_notice_required，不存在或跨租户/跨案件报 original_notice_not_found，0 游离反通知）；
// 4. 官方/监管来函先核验来源真实性与法定管辖范围：核验未通过切入 rejected_verification 驳回展示原因并硬拦截数据披露，核验通过仅按最小许可范围受限登记；
// 5. AUTHORITY_DISCLOSURE 强制标记 riskLevel: 'HIGH'、双人复核（防发起人自审）与高危原因 >=4 字门禁；
// 6. 保密受限披露（confidential: true）在平台受权运营合规视图可查，在商户审计视图与商户审计 CSV 导出中 100% 过滤剔除（0 泄露）；
// 7. 未配正式法务模板（legalTemplatesConfigured: false）时“发送对外回复”按钮严格 disabled 并附带诚实离线法务通道说明；
// 8. 原生 <dialog>（showModal + aria-labelledby，零冗余 role="dialog"/aria-modal）二次确认、Escape 关闭回焦与提交中防重锁；
// 9. 五态视图、保留筛选原路重试、REVIEWER/OPS_READONLY 只读门禁、马来西亚时区（Asia/Kuala_Lumpur）、36 位 UUID 全量脱敏、Tokens v2 与 zh-CN/en 100% 递归对称零内部编号泄露。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, type ReactNode, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

const HERE = dirname(fileURLToPath(import.meta.url))
const NOTICE_AUTHORITY_DIR = join(HERE, '../src/app/notice-authority')

const STAFF_INITIATOR_UUID = 'a1000000-0000-4000-8000-000000000901'
const STAFF_REVIEWER_UUID = 'a1000000-0000-4000-8000-000000000902'
const SAMPLE_TENANT_UUID = 'b2000000-0000-4000-8000-000000000701'
const FIXED_NOW_MS = Date.parse('2026-12-17T08:00:00.000Z') // 2026-12-17 16:00:00 UTC+8

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const CJK_RE = /[\u4e00-\u9fff]/
const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/
const RGB_HSL_RE = /\b(?:rgba?|hsla?)\s*\(/i
const RAW_TAILWIND_PALETTE_RE =
  /\b(?:bg|text|border|ring|from|to|via|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)\b/
const FORBIDDEN_INTERNAL_CODE_RE =
  /\b(?:UI-OP-\d+[a-z]?|O35(?:\.\d+)?|I2-\d+|B-\d{3}|OPS-NOTICE-AUTHORITY-FLOW)\b|[（(]O\d+(?:\.\d+)?[）)]|模拟|联调原型|假数据|prototype only|mocked/i

async function createSignedOpsToken(overrides?: Partial<OpsStaffSession>): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000)
  const session: OpsStaffSession = {
    staffId: STAFF_INITIATOR_UUID,
    email: 'ops.compliance@platform.local',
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

function setCheckboxChecked(el: HTMLInputElement, checked: boolean): void {
  if (el.checked !== checked) {
    el.click()
  }
}

function submitForm(form: HTMLFormElement): void {
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
}

function mustQuery<T extends Element>(container: ParentNode, selector: string): T {
  const el = container.querySelector<T>(selector)
  if (!el) throw new Error(`Expected selector to match element: ${selector}`)
  return el
}

function mustDefined<T>(value: T | undefined | null, label: string): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected defined value for ${label}`)
  }
  return value
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function flattenMessages(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (Array.isArray(v)) {
      v.forEach((item, idx) => {
        if (typeof item === 'string') out[`${key}[${idx}]`] = item
        else Object.assign(out, flattenMessages(item, `${key}[${idx}]`))
      })
    } else if (v && typeof v === 'object') {
      Object.assign(out, flattenMessages(v, key))
    }
  }
  return out
}

describe('notice-authority · 路由鉴权、四步侵权闭环、监管来函范围核验与受限披露审计屏蔽', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    redirectMock.mockClear()
    localeRef.value = 'zh-CN'
    cookieTokenRef.value = undefined
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    vi.unstubAllGlobals()
  })

  async function renderNode(node: ReactNode): Promise<void> {
    await act(async () => {
      root.render(h(StrictMode, null, node))
    })
    await flushUi()
  }

  it('1. /notice-authority 专页强制 2FA 会话守卫（未登录重定向 /login?next=%2Fnotice-authority），登录后挂载 OpsShell、双语标题与 loading/error 边界', async () => {
    const pageMod = await import('@/app/notice-authority/page')
    const loadingMod = await import('@/app/notice-authority/loading')
    const errorMod = await import('@/app/notice-authority/error')

    await expect(pageMod.default({})).rejects.toThrow('NEXT_REDIRECT:/login?next=%2Fnotice-authority')
    expect(redirectMock).toHaveBeenCalledWith('/login?next=%2Fnotice-authority')

    cookieTokenRef.value = await createSignedOpsToken()

    localeRef.value = 'zh-CN'
    const metaZh = await pageMod.generateMetadata()
    expect(typeof metaZh.title === 'string' && metaZh.title.trim().length > 0).toBe(true)
    const htmlZh = renderToStaticMarkup(await pageMod.default({}))
    expect(htmlZh).toContain('data-notice-panel="infringement"')
    expect(htmlZh).toContain('data-notice-panel="authority"')
    expect(htmlZh).toContain('data-notice-panel="audit-shielding"')
    expect(htmlZh).toContain('ops.compliance@platform.local · OPS_RISK')
    expect(htmlZh).not.toMatch(RAW_UUID_RE)
    expect(htmlZh).not.toMatch(FORBIDDEN_INTERNAL_CODE_RE)

    localeRef.value = 'en'
    const metaEn = await pageMod.generateMetadata()
    expect(typeof metaEn.title === 'string' && metaEn.title.trim().length > 0).toBe(true)
    expect(String(metaEn.title)).not.toMatch(CJK_RE)
    expect(metaEn.title).not.toBe(metaZh.title)

    const htmlEn = renderToStaticMarkup(await pageMod.default({}))
    expect(htmlEn).toContain('data-notice-panel="infringement"')
    expect(htmlEn).not.toMatch(CJK_RE)
    expect(htmlEn).not.toMatch(RAW_UUID_RE)

    const loadingHtml = renderToStaticMarkup(h(loadingMod.default))
    expect(loadingHtml).toContain('data-notice-authority-state="loading"')
    expect(loadingHtml).toContain('aria-busy="true"')
    expect(loadingHtml).toContain('<progress')

    const resetSpy = vi.fn()
    const errorHtml = renderToStaticMarkup(h(errorMod.default, { error: new Error('upstream failed'), reset: resetSpy }))
    expect(errorHtml).toContain('data-notice-authority-state="error"')
    expect(errorHtml).toContain('role="alert"')
  })

  it('2. 侵权通知四步闭环正向流转：pending_evidence -> takedown_applied -> counter_notice_received -> decision_recorded（维持下线与恢复上架）', async () => {
    const model = await import('@/app/notice-authority/notice-authority-model')
    const base = model.createDefaultNoticeAuthoritySnapshot({ currentRole: 'OPS_RISK', nowMs: FIXED_NOW_MS })
    const pendingNotice = mustDefined(
      base.notices.find((n) => n.stage === 'pending_evidence'),
      'pendingNotice',
    )

    // 第 1 -> 2 步：核验取证后执行页面/商品下线处置
    const step2 = model.applyInfringementTakedown(base, {
      noticeId: pendingNotice.noticeId,
      takedownSummary: '已核对权利人权属证明与侵权商品链接快照，执行商品页临时下线',
      reason: '权利人举证完整，执行页面下线处置',
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_RISK',
      nowMs: FIXED_NOW_MS + 60_000,
    })
    expect(step2.ok).toBe(true)
    if (!step2.ok) throw new Error('expected takedown ok')
    const afterTakedown = mustDefined(
      step2.snapshot.notices.find((n) => n.noticeId === pendingNotice.noticeId),
      'afterTakedown',
    )
    expect(afterTakedown.stage).toBe('takedown_applied')

    // 第 2 -> 3 步：受理关联同一原通知编号、同租户/同案件的反通知
    const step3 = model.submitCounterNotice(step2.snapshot, {
      originalNoticeId: pendingNotice.noticeId,
      expectedTenantCode: pendingNotice.tenantCode,
      expectedCaseCode: pendingNotice.caseCode,
      respondentStatementSummary: '商户提交品牌授权经销协议扫描件及进货发票编号摘要，申请恢复上架',
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_RISK',
      nowMs: FIXED_NOW_MS + 120_000,
    })
    expect(step3.ok).toBe(true)
    if (!step3.ok) throw new Error('expected counter-notice ok')
    const afterCounter = mustDefined(
      step3.snapshot.notices.find((n) => n.noticeId === pendingNotice.noticeId),
      'afterCounter',
    )
    expect(afterCounter.stage).toBe('counter_notice_received')
    expect(afterCounter.counterNotice?.originalNoticeId).toBe(pendingNotice.noticeId)
    expect(afterCounter.counterNotice?.tenantCode).toBe(pendingNotice.tenantCode)
    expect(afterCounter.counterNotice?.caseCode).toBe(pendingNotice.caseCode)

    // 第 3 -> 4 步（分支 A：恢复上架 restore_listing）
    const step4Restore = model.recordInfringementFinalDecision(step3.snapshot, {
      noticeId: pendingNotice.noticeId,
      outcome: 'restore_listing',
      decisionSummary: '法务通道核实授权链有效且权利人未在法定期限内提起诉讼，决定恢复上架',
      actorStaffId: STAFF_REVIEWER_UUID,
      actorRole: 'OPS_LEGAL',
      nowMs: FIXED_NOW_MS + 180_000,
    })
    expect(step4Restore.ok).toBe(true)
    if (!step4Restore.ok) throw new Error('expected restore decision ok')
    const decidedRestore = mustDefined(
      step4Restore.snapshot.notices.find((n) => n.noticeId === pendingNotice.noticeId),
      'decidedRestore',
    )
    expect(decidedRestore.stage).toBe('decision_recorded')
    expect(decidedRestore.finalDecision?.outcome).toBe('restore_listing')

    // 第 3 -> 4 步（分支 B：维持下线 uphold_takedown）
    const step4Uphold = model.recordInfringementFinalDecision(step3.snapshot, {
      noticeId: pendingNotice.noticeId,
      outcome: 'uphold_takedown',
      decisionSummary: '反通知授权文件已过期且权利人提交法院禁令编号，决定维持下线',
      actorStaffId: STAFF_REVIEWER_UUID,
      actorRole: 'OPS_LEGAL',
      nowMs: FIXED_NOW_MS + 240_000,
    })
    expect(step4Uphold.ok).toBe(true)
    if (!step4Uphold.ok) throw new Error('expected uphold decision ok')
    const decidedUphold = mustDefined(
      step4Uphold.snapshot.notices.find((n) => n.noticeId === pendingNotice.noticeId),
      'decidedUphold',
    )
    expect(decidedUphold.stage).toBe('decision_recorded')
    expect(decidedUphold.finalDecision?.outcome).toBe('uphold_takedown')
  })

  it('3. 反通知强制关联原单硬守卫：缺失/空白 originalNoticeId 返回 original_notice_required，不存在或跨租户/跨案件返回 original_notice_not_found，前端拦截并聚焦输入框且 0 游离反通知', async () => {
    const model = await import('@/app/notice-authority/notice-authority-model')
    const { NoticeAuthorityWorkbench } = await import('@/app/notice-authority/notice-authority-workbench')
    const base = model.createDefaultNoticeAuthoritySnapshot({ currentRole: 'OPS_RISK', nowMs: FIXED_NOW_MS })
    const takedownNotice = mustDefined(
      base.notices.find((n) => n.stage === 'takedown_applied'),
      'takedownNotice',
    )

    // 模型层断言：缺失或空白原单号 -> original_notice_required
    expect(
      model.submitCounterNotice(base, {
        originalNoticeId: '',
        respondentStatementSummary: '尝试不填原通知编号创建游离反通知',
        actorStaffId: STAFF_INITIATOR_UUID,
        actorRole: 'OPS_RISK',
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ ok: false, errorCode: 'original_notice_required' })

    expect(
      model.submitCounterNotice(base, {
        originalNoticeId: '   ',
        respondentStatementSummary: '尝试空白原通知编号创建游离反通知',
        actorStaffId: STAFF_INITIATOR_UUID,
        actorRole: 'OPS_RISK',
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ ok: false, errorCode: 'original_notice_required' })

    // 模型层断言：不存在的原单号 -> original_notice_not_found
    expect(
      model.submitCounterNotice(base, {
        originalNoticeId: 'NTC-999999-NOT-EXIST',
        respondentStatementSummary: '尝试指向不存在的原通知编号',
        actorStaffId: STAFF_INITIATOR_UUID,
        actorRole: 'OPS_RISK',
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ ok: false, errorCode: 'original_notice_not_found' })

    // 模型层断言：原单存在但租户或案件不匹配 -> original_notice_not_found
    expect(
      model.submitCounterNotice(base, {
        originalNoticeId: takedownNotice.noticeId,
        expectedTenantCode: 'TNT-OTHER-9999',
        respondentStatementSummary: '尝试跨租户挂靠他人的原侵权通知编号',
        actorStaffId: STAFF_INITIATOR_UUID,
        actorRole: 'OPS_RISK',
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ ok: false, errorCode: 'original_notice_not_found' })

    expect(
      model.submitCounterNotice(base, {
        originalNoticeId: takedownNotice.noticeId,
        expectedCaseCode: 'CASE-IP-OTHER-999',
        respondentStatementSummary: '尝试跨案件挂靠不同案件的原侵权通知编号',
        actorStaffId: STAFF_INITIATOR_UUID,
        actorRole: 'OPS_RISK',
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ ok: false, errorCode: 'original_notice_not_found' })

    // UI 工作台断言：空原单号提交显示 original_notice_required 错误警告并将焦点移至 originalNoticeId 输入框
    let latestSnapshot = base
    await renderNode(
      h(NoticeAuthorityWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialSnapshot: base,
        nowProvider: () => FIXED_NOW_MS,
        onSnapshotUpdate: (next) => {
          latestSnapshot = next
        },
      }),
    )

    const counterForm = mustQuery<HTMLFormElement>(host, 'form[data-notice-form="counter-notice"]')
    const originalIdInput = mustQuery<HTMLInputElement>(counterForm, 'input[name="originalNoticeId"]')
    const statementInput = mustQuery<HTMLTextAreaElement>(counterForm, 'textarea[name="respondentStatementSummary"]')

    await act(async () => {
      setControlValue(originalIdInput, '')
      setControlValue(statementInput, '商户声明商品为自主原创设计并附底稿登记号')
      submitForm(counterForm)
    })
    await flushUi()

    expect(host.querySelector('[data-counter-notice-error="original_notice_required"]')).not.toBeNull()
    expect(originalIdInput.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(originalIdInput)
    expect(latestSnapshot.notices.filter((n) => n.counterNotice !== null).length).toBe(base.notices.filter((n) => n.counterNotice !== null).length)

    // UI 工作台断言：输入不存在原单号 -> original_notice_not_found
    await act(async () => {
      setControlValue(originalIdInput, 'NTC-NON-EXISTENT-000')
      submitForm(counterForm)
    })
    await flushUi()
    expect(host.querySelector('[data-counter-notice-error="original_notice_not_found"]')).not.toBeNull()

    // UI 工作台断言：输入合法已下线原单号 -> 成功流转至 counter_notice_received
    await act(async () => {
      setControlValue(originalIdInput, takedownNotice.noticeId)
      submitForm(counterForm)
    })
    await flushUi()
    expect(host.querySelector('[data-counter-notice-error]')).toBeNull()
    const updatedNotice = mustDefined(
      latestSnapshot.notices.find((n) => n.noticeId === takedownNotice.noticeId),
      'updatedNotice',
    )
    expect(updatedNotice.stage).toBe('counter_notice_received')
    expect(updatedNotice.counterNotice?.originalNoticeId).toBe(takedownNotice.noticeId)
  })

  it('4. 官方/监管来函核验未通过时切入驳回/不予披露状态（展示具体核验失败原因），严禁进入数据披露步骤', async () => {
    const model = await import('@/app/notice-authority/notice-authority-model')
    const { NoticeAuthorityWorkbench } = await import('@/app/notice-authority/notice-authority-workbench')
    const base = model.createDefaultNoticeAuthoritySnapshot({ currentRole: 'OPS_RISK', nowMs: FIXED_NOW_MS })
    const unverifiedLetter = mustDefined(
      base.authorityLetters.find((l) => l.status === 'pending_verification'),
      'unverifiedLetter',
    )

    // 未完成核验前尝试直接执行数据披露 -> 强制拦截 verification_not_approved
    expect(
      model.executeAuthorityDisclosure(base, {
        letterId: unverifiedLetter.letterId,
        caseRegistrationNo: 'REG-MY-2026-991',
        disclosedScopes: ['ACCOUNT_BASIC'],
        handlingSummary: '尝试跳过核验直接登记数据披露',
        reason: '违规跳过核验测试',
        confidential: true,
        actorStaffId: STAFF_INITIATOR_UUID,
        actorRole: 'OPS_RISK',
        reviewerStaffId: STAFF_REVIEWER_UUID,
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ ok: false, errorCode: 'verification_not_approved' })

    // 1) 来源真实性核验失败 -> rejected_verification (UNVERIFIED_SOURCE)
    const rejectedSource = model.verifyAuthorityLetterSourceAndScope(base, {
      letterId: unverifiedLetter.letterId,
      sourceAuthentic: false,
      jurisdictionValid: true,
      approvedMinimalScopes: ['ACCOUNT_BASIC'],
      verificationNote: '发件邮箱域名非官方司法机关域名且无可核验公函签章，依法驳回不予披露',
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_RISK',
      nowMs: FIXED_NOW_MS + 30_000,
    })
    expect(rejectedSource.ok).toBe(true)
    if (!rejectedSource.ok) throw new Error('expected verify rejection recorded')
    const rejectedLetter = mustDefined(
      rejectedSource.snapshot.authorityLetters.find((l) => l.letterId === unverifiedLetter.letterId),
      'rejectedLetter',
    )
    expect(rejectedLetter.status).toBe('rejected_verification')
    expect(rejectedLetter.approvedDataScopes).toEqual([])
    expect(rejectedLetter.verificationOutcome?.rejectionReasonCode).toBe('UNVERIFIED_SOURCE')

    // 2) 法定管辖范围核验失败 -> rejected_verification (OUT_OF_JURISDICTION)
    const rejectedJurisdiction = model.verifyAuthorityLetterSourceAndScope(base, {
      letterId: unverifiedLetter.letterId,
      sourceAuthentic: true,
      jurisdictionValid: false,
      approvedMinimalScopes: ['ACCOUNT_BASIC'],
      verificationNote: '来函机关对目标跨境站点所在辖区不具备法定管辖权且未附司法协助裁定',
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_RISK',
      nowMs: FIXED_NOW_MS + 30_000,
    })
    expect(rejectedJurisdiction.ok).toBe(true)
    if (!rejectedJurisdiction.ok) throw new Error('expected jurisdiction rejection recorded')
    expect(rejectedJurisdiction.snapshot.authorityLetters.find((l) => l.letterId === unverifiedLetter.letterId)?.verificationOutcome?.rejectionReasonCode).toBe(
      'OUT_OF_JURISDICTION',
    )

    // 3) 驳回后再次尝试披露 -> 严格拦截 verification_not_approved
    expect(
      model.executeAuthorityDisclosure(rejectedSource.snapshot, {
        letterId: unverifiedLetter.letterId,
        caseRegistrationNo: 'REG-MY-2026-992',
        disclosedScopes: ['ACCOUNT_BASIC'],
        handlingSummary: '尝试对已驳回来函执行披露',
        reason: '测试驳回后拦截',
        confidential: true,
        actorStaffId: STAFF_INITIATOR_UUID,
        actorRole: 'OPS_RISK',
        reviewerStaffId: STAFF_REVIEWER_UUID,
        nowMs: FIXED_NOW_MS + 60_000,
      }),
    ).toEqual({ ok: false, errorCode: 'verification_not_approved' })

    // 4) UI 渲染断言：驳回来函明确展示未通过原因且绝不渲染披露触发按钮
    await renderNode(
      h(NoticeAuthorityWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialSnapshot: rejectedSource.snapshot,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    const rejectionBox = mustQuery<HTMLElement>(host, `[data-authority-rejection="${unverifiedLetter.letterId}"]`)
    expect(rejectionBox.textContent ?? '').toContain('发件邮箱域名非官方司法机关域名')
    expect(host.querySelector(`button[data-notice-action="open-disclosure-dialog"][data-letter-id="${unverifiedLetter.letterId}"]`)).toBeNull()
  })

  it('5. 官方/监管来函核验通过后仅按已核准最小许可范围受限登记，超出核准范围立即报 scope_exceeds_approved_limit', async () => {
    const model = await import('@/app/notice-authority/notice-authority-model')
    const { NoticeAuthorityWorkbench } = await import('@/app/notice-authority/notice-authority-workbench')
    const base = model.createDefaultNoticeAuthoritySnapshot({ currentRole: 'OPS_RISK', nowMs: FIXED_NOW_MS })
    const pendingLetter = mustDefined(
      base.authorityLetters.find((l) => l.status === 'pending_verification' && l.requestedDataScopes.includes('ACCOUNT_BASIC')),
      'pendingLetter',
    )

    // 通过工作台核验表单交互核准最小范围 ['ACCOUNT_BASIC']
    let latestSnapshot = base
    await renderNode(
      h(NoticeAuthorityWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_LEGAL',
        initialSnapshot: base,
        nowProvider: () => FIXED_NOW_MS,
        onSnapshotUpdate: (next) => {
          latestSnapshot = next
        },
      }),
    )

    const verifyForm = mustQuery<HTMLFormElement>(host, 'form[data-notice-form="authority-verify"]')
    const letterSelect = mustQuery<HTMLSelectElement>(verifyForm, 'select[name="verifyLetterId"]')
    const sourceCheckbox = mustQuery<HTMLInputElement>(verifyForm, 'input[name="sourceAuthentic"]')
    const jurisdictionCheckbox = mustQuery<HTMLInputElement>(verifyForm, 'input[name="jurisdictionValid"]')
    const basicScopeCheckbox = mustQuery<HTMLInputElement>(verifyForm, 'input[data-approve-scope="ACCOUNT_BASIC"]')
    const orderScopeCheckbox = mustQuery<HTMLInputElement>(verifyForm, 'input[data-approve-scope="ORDER_METADATA"]')
    const noteTextarea = mustQuery<HTMLTextAreaElement>(verifyForm, 'textarea[name="verificationNote"]')

    await act(async () => {
      setControlValue(letterSelect, pendingLetter.letterId)
      setCheckboxChecked(sourceCheckbox, true)
      setCheckboxChecked(jurisdictionCheckbox, true)
      setCheckboxChecked(basicScopeCheckbox, true)
      setCheckboxChecked(orderScopeCheckbox, false)
      setControlValue(noteTextarea, '公函签章与司法专线核验通过，仅核准主体基础注册信息最小范围')
      submitForm(verifyForm)
    })
    await flushUi()

    const verifiedLetter = mustDefined(
      latestSnapshot.authorityLetters.find((l) => l.letterId === pendingLetter.letterId),
      'verifiedLetter',
    )
    expect(verifiedLetter.status).toBe('verified_scope_approved')
    expect(verifiedLetter.approvedDataScopes).toEqual(['ACCOUNT_BASIC'])

    // 尝试披露超出已核准最小范围的数据（夹带 ORDER_METADATA）-> scope_exceeds_approved_limit
    expect(
      model.executeAuthorityDisclosure(latestSnapshot, {
        letterId: pendingLetter.letterId,
        caseRegistrationNo: 'REG-SG-2026-308',
        disclosedScopes: ['ACCOUNT_BASIC', 'ORDER_METADATA'],
        handlingSummary: '尝试越权登记未核准的订单元数据',
        reason: '测试越权范围拦截',
        confidential: true,
        actorStaffId: STAFF_INITIATOR_UUID,
        actorRole: 'OPS_LEGAL',
        reviewerStaffId: STAFF_REVIEWER_UUID,
        nowMs: FIXED_NOW_MS + 60_000,
      }),
    ).toEqual({ ok: false, errorCode: 'scope_exceeds_approved_limit' })

    // 严格按已核准最小范围 ['ACCOUNT_BASIC'] 登记编号与处置摘要 -> 成功切入 disclosed_recorded
    const disclosed = model.executeAuthorityDisclosure(latestSnapshot, {
      letterId: pendingLetter.letterId,
      caseRegistrationNo: 'REG-SG-2026-308',
      disclosedScopes: ['ACCOUNT_BASIC'],
      handlingSummary: '已由线下法务专员按最小核准范围向来函机关移交主体注册摘要',
      reason: '法定有效协助调查令核准披露',
      confidential: true,
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_LEGAL',
      reviewerStaffId: STAFF_REVIEWER_UUID,
      nowMs: FIXED_NOW_MS + 90_000,
    })
    expect(disclosed.ok).toBe(true)
    if (!disclosed.ok) throw new Error('expected disclosure ok')

    const finalLetter = mustDefined(
      disclosed.snapshot.authorityLetters.find((l) => l.letterId === pendingLetter.letterId),
      'finalLetter',
    )
    expect(finalLetter.status).toBe('disclosed_recorded')
    expect(finalLetter.registrationSummary?.caseRegistrationNo).toBe('REG-SG-2026-308')
    expect(finalLetter.registrationSummary?.permittedScopes).toEqual(['ACCOUNT_BASIC'])
  })

  it('6. AUTHORITY_DISCLOSURE 强制标记为 HIGH 高危风险，且严格校验双人复核（拦截缺失复核人/发起人自审）与高危原因 >=4 字', async () => {
    const model = await import('@/app/notice-authority/notice-authority-model')
    expect(model.normalizeOpsAuditRiskLevel('AUTHORITY_DISCLOSURE')).toBe('HIGH')
    expect(model.normalizeOpsAuditRiskLevel('AUTHORITY_DISCLOSURE', 'NORMAL')).toBe('HIGH')
    expect(model.normalizeOpsAuditRiskLevel('INFRINGEMENT_TAKEDOWN')).toBe('NORMAL')

    const base = model.createDefaultNoticeAuthoritySnapshot({ currentRole: 'OPS_RISK', nowMs: FIXED_NOW_MS })
    const approvedLetter = mustDefined(
      base.authorityLetters.find((l) => l.status === 'verified_scope_approved'),
      'approvedLetter',
    )

    // 原因不足 4 字 -> reason_too_short
    expect(
      model.executeAuthorityDisclosure(base, {
        letterId: approvedLetter.letterId,
        caseRegistrationNo: 'REG-HIGH-001',
        disclosedScopes: ['ACCOUNT_BASIC'],
        handlingSummary: '按核准范围登记案件摘要',
        reason: '太短',
        confidential: true,
        actorStaffId: STAFF_INITIATOR_UUID,
        actorRole: 'OPS_RISK',
        reviewerStaffId: STAFF_REVIEWER_UUID,
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ ok: false, errorCode: 'reason_too_short' })

    // 缺失第二复核人 -> dual_review_required
    expect(
      model.executeAuthorityDisclosure(base, {
        letterId: approvedLetter.letterId,
        caseRegistrationNo: 'REG-HIGH-001',
        disclosedScopes: ['ACCOUNT_BASIC'],
        handlingSummary: '按核准范围登记案件摘要',
        reason: '满足四字以上高危审计理由',
        confidential: true,
        actorStaffId: STAFF_INITIATOR_UUID,
        actorRole: 'OPS_RISK',
        reviewerStaffId: '   ',
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ ok: false, errorCode: 'dual_review_required' })

    // 发起人自审 -> dual_review_self_forbidden
    expect(
      model.executeAuthorityDisclosure(base, {
        letterId: approvedLetter.letterId,
        caseRegistrationNo: 'REG-HIGH-001',
        disclosedScopes: ['ACCOUNT_BASIC'],
        handlingSummary: '按核准范围登记案件摘要',
        reason: '满足四字以上高危审计理由',
        confidential: true,
        actorStaffId: STAFF_INITIATOR_UUID,
        actorRole: 'OPS_RISK',
        reviewerStaffId: STAFF_INITIATOR_UUID,
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ ok: false, errorCode: 'dual_review_self_forbidden' })

    // 即使调用方传入 requestedRiskLevel: 'NORMAL'，产出审计记录仍强制为 riskLevel: 'HIGH'
    const okRes = model.executeAuthorityDisclosure(base, {
      letterId: approvedLetter.letterId,
      caseRegistrationNo: 'REG-HIGH-001',
      disclosedScopes: ['ACCOUNT_BASIC'],
      handlingSummary: '按核准范围完成受限披露编号与摘要登记',
      reason: '经法务主管与合规值班双人核准披露',
      confidential: true,
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_RISK',
      reviewerStaffId: STAFF_REVIEWER_UUID,
      requestedRiskLevel: 'NORMAL',
      nowMs: FIXED_NOW_MS,
    })
    expect(okRes.ok).toBe(true)
    if (!okRes.ok) throw new Error('expected disclosure ok')
    expect(okRes.auditEntry.actionType).toBe('AUTHORITY_DISCLOSURE')
    expect(okRes.auditEntry.riskLevel).toBe('HIGH')
    expect(okRes.auditEntry.confidential).toBe(true)
  })

  it('7. 保密受限披露（confidential: true）在商户审计查询视图与商户审计 CSV 导出中 100% 过滤剔除（0 条泄露），平台受权合规视图完整留痕', async () => {
    const model = await import('@/app/notice-authority/notice-authority-model')
    const { NoticeAuthorityWorkbench } = await import('@/app/notice-authority/notice-authority-workbench')
    const base = model.createDefaultNoticeAuthoritySnapshot({ currentRole: 'OPS_RISK', nowMs: FIXED_NOW_MS })
    const approvedLetter = mustDefined(
      base.authorityLetters.find((l) => l.status === 'verified_scope_approved'),
      'approvedLetter',
    )

    const secretMarkerCaseNo = 'REG-GAG-ORDER-SECRET-7788'
    const secretMarkerSummary = '受司法保密令约束的受限协查披露摘要绝不可向商户侧展示'

    const disclosed = model.executeAuthorityDisclosure(base, {
      letterId: approvedLetter.letterId,
      caseRegistrationNo: secretMarkerCaseNo,
      disclosedScopes: ['ACCOUNT_BASIC'],
      handlingSummary: secretMarkerSummary,
      reason: '持有有效司法保密令执行受限保密登记',
      confidential: true,
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_RISK',
      reviewerStaffId: STAFF_REVIEWER_UUID,
      nowMs: FIXED_NOW_MS + 120_000,
    })
    expect(disclosed.ok).toBe(true)
    if (!disclosed.ok) throw new Error('expected confidential disclosure ok')

    // 1) 平台受权运营合规审计视图：完整包含该条 HIGH + confidential: true 记录
    const platformView = model.queryPlatformComplianceAuditView(disclosed.snapshot.auditEntries)
    const foundInPlatform = platformView.find((e) => e.caseRef === secretMarkerCaseNo)
    expect(foundInPlatform).toBeDefined()
    expect(foundInPlatform?.actionType).toBe('AUTHORITY_DISCLOSURE')
    expect(foundInPlatform?.riskLevel).toBe('HIGH')
    expect(foundInPlatform?.confidential).toBe(true)

    // 2) 商户可见审计投影：100% 不含任何 confidential: true 记录（0 条泄露），同时保留普通侵权处置记录
    const merchantView = model.projectMerchantVisibleAuditEntries(disclosed.snapshot.auditEntries)
    expect(merchantView.length).toBeGreaterThan(0)
    expect(merchantView.some((e) => e.caseRef === secretMarkerCaseNo)).toBe(false)
    expect(merchantView.some((e) => e.summary.includes('保密令'))).toBe(false)
    expect(merchantView.some((e) => e.actionType === 'AUTHORITY_DISCLOSURE')).toBe(false)
    for (const entry of disclosed.snapshot.auditEntries) {
      if (entry.confidential) {
        expect(merchantView.find((m) => m.auditId === entry.auditId)).toBeUndefined()
      }
    }

    // 3) 商户审计 CSV 导出：100% 剔除保密披露记录、零原始 36 位 UUID 泄漏且包含吉隆坡时区普通记录
    const merchantCsv = model.exportMerchantAuditCsv(disclosed.snapshot.auditEntries)
    expect(merchantCsv).toContain('audit_id,tenant_code,case_ref,action_type,summary,occurred_at_kuala_lumpur')
    expect(merchantCsv).not.toContain(secretMarkerCaseNo)
    expect(merchantCsv).not.toContain(secretMarkerSummary)
    expect(merchantCsv).not.toContain('AUTHORITY_DISCLOSURE')
    expect(merchantCsv).not.toMatch(RAW_UUID_RE)
    expect(merchantCsv).toContain('UTC+8')

    // 4) UI 双视图核对：平台审计表可见该保密记录，商户审计预览表与 CSV 导出预览 0 泄露
    await renderNode(
      h(NoticeAuthorityWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialSnapshot: disclosed.snapshot,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    const platformTable = mustQuery<HTMLTableElement>(host, 'table[data-audit-table="platform"]')
    const merchantTable = mustQuery<HTMLTableElement>(host, 'table[data-audit-table="merchant"]')
    const csvPreview = mustQuery<HTMLElement>(host, '[data-merchant-audit-csv="true"]')

    expect(platformTable.textContent ?? '').toContain(secretMarkerCaseNo)
    expect(merchantTable.textContent ?? '').not.toContain(secretMarkerCaseNo)
    expect(merchantTable.textContent ?? '').not.toContain(secretMarkerSummary)
    expect(csvPreview.textContent ?? '').not.toContain(secretMarkerCaseNo)
    expect(csvPreview.textContent ?? '').not.toContain(secretMarkerSummary)
  })

  it('8. 未配置正式对外法务模板（legalTemplatesConfigured: false 默认态）时，“发送对外回复”按钮严格 disabled 并展示离线法务通道诚实说明', async () => {
    const model = await import('@/app/notice-authority/notice-authority-model')
    const { NoticeAuthorityWorkbench } = await import('@/app/notice-authority/notice-authority-workbench')
    const defaultSnap = model.createDefaultNoticeAuthoritySnapshot({ currentRole: 'OPS_RISK', nowMs: FIXED_NOW_MS })
    expect(defaultSnap.legalTemplatesConfigured).toBe(false)

    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)

    await renderNode(
      h(NoticeAuthorityWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialSnapshot: defaultSnap,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    const offlineGate = mustQuery<HTMLElement>(host, '[data-legal-template-gate="offline-degraded"]')
    expect((offlineGate.textContent ?? '').trim().length).toBeGreaterThan(10)

    const replyButtons = Array.from(host.querySelectorAll<HTMLButtonElement>('button[data-notice-action="send-external-reply"]'))
    expect(replyButtons.length).toBeGreaterThanOrEqual(1)
    for (const btn of replyButtons) {
      expect(btn.disabled).toBe(true)
      const descId = btn.getAttribute('aria-describedby')
      expect(Boolean(descId && host.querySelector(`#${descId}`))).toBe(true)
      await act(async () => {
        btn.click()
      })
    }
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('9. 原生 <dialog> 二次确认门禁：调用 showModal()、具备 aria-labelledby、零冗余 role/aria-modal、Escape 关闭归还焦点与提交中防重锁', async () => {
    const model = await import('@/app/notice-authority/notice-authority-model')
    const { NoticeAuthorityWorkbench } = await import('@/app/notice-authority/notice-authority-workbench')
    const base = model.createDefaultNoticeAuthoritySnapshot({ currentRole: 'OPS_RISK', nowMs: FIXED_NOW_MS })
    const approvedLetter = mustDefined(
      base.authorityLetters.find((l) => l.status === 'verified_scope_approved'),
      'approvedLetter',
    )

    let resolvePendingPost: (() => void) | null = null
    const fetchMock = vi.fn().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolvePendingPost = () =>
            resolve(
              new Response(JSON.stringify({ ok: true }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }),
            )
        }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await renderNode(
      h(NoticeAuthorityWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialSnapshot: base,
        syncMutationsToApi: true,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    const triggerBtn = mustQuery<HTMLButtonElement>(host, `button[data-notice-action="open-disclosure-dialog"][data-letter-id="${approvedLetter.letterId}"]`)
    triggerBtn.focus()

    await act(async () => {
      triggerBtn.click()
    })
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog#authority-disclosure-dialog')
    expect(dialog.open).toBe(true)
    expect(dialog.getAttribute('role')).toBeNull()
    expect(dialog.getAttribute('aria-modal')).toBeNull()
    const labelledBy = dialog.getAttribute('aria-labelledby')
    expect(Boolean(labelledBy && dialog.querySelector(`#${labelledBy}`))).toBe(true)
    expect(dialog.querySelector('[data-risk-level="HIGH"]')).not.toBeNull()

    // Escape 取消关闭并将焦点归还触发按钮
    await act(async () => {
      const cancelEv = new Event('cancel', { cancelable: true })
      if (dialog.dispatchEvent(cancelEv) && dialog.open) {
        dialog.close()
      }
    })
    await flushUi()
    expect(dialog.open).toBe(false)
    expect(document.activeElement).toBe(triggerBtn)

    // 重新打开弹窗并提交：请求挂起期间确认按钮与关闭按钮进入防重禁用锁，重复点击不会发出第 2 次请求
    await act(async () => {
      triggerBtn.click()
    })
    await flushUi()
    expect(dialog.open).toBe(true)

    const disclosureForm = mustQuery<HTMLFormElement>(dialog, 'form[data-notice-form="authority-disclosure"]')
    const regNoInput = mustQuery<HTMLInputElement>(disclosureForm, 'input[name="caseRegistrationNo"]')
    const reviewerInput = mustQuery<HTMLInputElement>(disclosureForm, 'input[name="reviewerStaffId"]')
    const summaryInput = mustQuery<HTMLTextAreaElement>(disclosureForm, 'textarea[name="handlingSummary"]')
    const reasonInput = mustQuery<HTMLTextAreaElement>(disclosureForm, 'textarea[name="disclosureReason"]')
    const confirmBtn = mustQuery<HTMLButtonElement>(disclosureForm, 'button[data-notice-action="confirm-authority-disclosure"]')

    await act(async () => {
      setControlValue(regNoInput, 'REG-MODAL-2026-501')
      setControlValue(reviewerInput, STAFF_REVIEWER_UUID)
      setControlValue(summaryInput, '已核验许可范围并完成线下法务移交摘要登记')
      setControlValue(reasonInput, '双人复核通过的高危披露确认')
      submitForm(disclosureForm)
    })
    await flushUi()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(confirmBtn.disabled).toBe(true)
    expect(dialog.getAttribute('closedby')).toBe('none')

    // 尝试在挂起期间二次点击确认或按 Escape -> 均被拦截，请求次数仍为 1
    await act(async () => {
      confirmBtn.click()
      const cancelWhileBusy = new Event('cancel', { cancelable: true })
      dialog.dispatchEvent(cancelWhileBusy)
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolvePendingPost?.()
    })
    await flushUi()
    expect(dialog.open).toBe(false)
  })

  it('10. 五态视图（loading/empty/error/not_connected/forbidden）、保留筛选参数原路重试与 REVIEWER 只读权限门禁', async () => {
    const model = await import('@/app/notice-authority/notice-authority-model')
    const { NoticeAuthorityWorkbench } = await import('@/app/notice-authority/notice-authority-workbench')

    expect(model.parseExplicitNoticeViewState('loading')).toBe('loading')
    expect(model.parseExplicitNoticeViewState(['error', 'empty'])).toBe('error')
    expect(model.parseExplicitNoticeViewState('not_connected')).toBe('not_connected')
    expect(model.parseExplicitNoticeViewState('forbidden')).toBe('forbidden')
    expect(model.parseExplicitNoticeViewState('unknown')).toBeNull()
    expect(model.classifyHttpFailureStatus(403)).toBe('forbidden')
    expect(model.classifyHttpFailureStatus(501)).toBe('not_connected')
    expect(model.classifyHttpFailureStatus(500)).toBe('error')

    // 1) empty 与 forbidden 显式态渲染
    for (const st of ['loading', 'empty', 'forbidden'] as const) {
      await renderNode(
        h(NoticeAuthorityWorkbench, {
          key: st,
          locale: 'zh-CN',
          currentStaffId: STAFF_INITIATOR_UUID,
          currentStaffRole: 'OPS_RISK',
          viewState: st,
        }),
      )
      expect(host.querySelector(`[data-notice-authority-state="${st}"]`)).not.toBeNull()
    }

    // 2) 500 失败后保留筛选参数（category=AUTHORITY, keyword=AUTH-202612）原路重试恢复 ready
    const defaultSnap = model.createDefaultNoticeAuthoritySnapshot({ currentRole: 'OPS_RISK', nowMs: FIXED_NOW_MS })
    const retryFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('upstream error', { status: 500 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify(defaultSnap), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
    vi.stubGlobal('fetch', retryFetch)

    await renderNode(
      h(NoticeAuthorityWorkbench, {
        key: 'retry-flow',
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialFilters: { category: 'AUTHORITY', keyword: 'AUTH-202612' },
        autoFetchOnMount: true,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    expect(retryFetch).toHaveBeenCalledTimes(1)
    expect(String(retryFetch.mock.calls[0]?.[0])).toContain('category=AUTHORITY')
    expect(String(retryFetch.mock.calls[0]?.[0])).toContain('keyword=AUTH-202612')
    expect(host.querySelector('[data-notice-authority-state="error"]')).not.toBeNull()

    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-notice-action="retry"]')
    await act(async () => {
      retryBtn.click()
    })
    await flushUi()

    expect(retryFetch).toHaveBeenCalledTimes(2)
    expect(String(retryFetch.mock.calls[1]?.[0])).toBe(String(retryFetch.mock.calls[0]?.[0]))
    expect(host.querySelector('[data-notice-authority-state="ready"]')).not.toBeNull()

    // 3) REVIEWER / OPS_READONLY 只读角色门禁：展示只读横幅并隐藏全部写操作入口，模型层拒绝写操作
    expect(model.canRoleMutateNoticeAuthority('REVIEWER')).toBe(false)
    expect(model.canRoleMutateNoticeAuthority('OPS_READONLY')).toBe(false)
    expect(model.canRoleMutateNoticeAuthority('OPS_RISK')).toBe(true)

    const pendingNotice = mustDefined(defaultSnap.notices[0], 'pendingNotice')
    expect(
      model.applyInfringementTakedown(defaultSnap, {
        noticeId: pendingNotice.noticeId,
        takedownSummary: '只读角色尝试写操作',
        reason: '只读角色测试',
        actorStaffId: STAFF_INITIATOR_UUID,
        actorRole: 'REVIEWER',
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ ok: false, errorCode: 'forbidden_role' })

    await renderNode(
      h(NoticeAuthorityWorkbench, {
        key: 'reviewer-readonly',
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'REVIEWER',
        initialSnapshot: defaultSnap,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    expect(host.querySelector('[data-notice-readonly-banner="true"]')).not.toBeNull()
    expect(host.querySelector('form[data-notice-form="takedown"]')).toBeNull()
    expect(host.querySelector('form[data-notice-form="counter-notice"]')).toBeNull()
    expect(host.querySelector('form[data-notice-form="final-decision"]')).toBeNull()
    expect(host.querySelector('form[data-notice-form="authority-verify"]')).toBeNull()
    expect(host.querySelector('button[data-notice-action="open-disclosure-dialog"]')).toBeNull()
  })

  it('11. 马来西亚时区（Asia/Kuala_Lumpur）、36 位 UUID 全量脱敏、语义表格键盘滚动与交互控件 min-h-11（>=44px）', async () => {
    const model = await import('@/app/notice-authority/notice-authority-model')
    const { NoticeAuthorityWorkbench } = await import('@/app/notice-authority/notice-authority-workbench')

    expect(model.NOTICE_AUTHORITY_TIMEZONE).toBe('Asia/Kuala_Lumpur')
    expect(model.formatKualaLumpurDateTime('2026-12-17T08:00:00.000Z')).toBe('2026-12-17 16:00:00 UTC+8')
    expect(model.hasRawUuidLeakage(`tenant=${SAMPLE_TENANT_UUID}`)).toBe(true)
    const scrubbed = model.scrubRawUuids(`租户 ${SAMPLE_TENANT_UUID} 由员工 ${STAFF_INITIATOR_UUID} 核验`)
    expect(model.hasRawUuidLeakage(scrubbed)).toBe(false)
    expect(scrubbed).not.toMatch(RAW_UUID_RE)

    // 注入包含原始 UUID 的载荷，验证解析与中英文渲染全 DOM 0 原始 UUID 泄露
    const base = model.createDefaultNoticeAuthoritySnapshot({ currentRole: 'OPS_RISK', nowMs: FIXED_NOW_MS })
    const dirtyPayload = {
      ...base,
      notices: base.notices.map((n, idx) =>
        idx === 0
          ? {
              ...n,
              tenantId: SAMPLE_TENANT_UUID,
              evidenceSummary: `证据关联内部实体 ${SAMPLE_TENANT_UUID} 已归档`,
            }
          : n,
      ),
    }
    const parsed = model.parseNoticeAuthoritySnapshotPayload(dirtyPayload, { currentRole: 'OPS_RISK' })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) throw new Error('expected parse ok')

    for (const lang of ['zh-CN', 'en'] as const) {
      await renderNode(
        h(NoticeAuthorityWorkbench, {
          key: `hygiene-${lang}`,
          locale: lang,
          currentStaffId: STAFF_INITIATOR_UUID,
          currentStaffRole: 'OPS_RISK',
          initialSnapshot: parsed.snapshot,
          nowProvider: () => FIXED_NOW_MS,
        }),
      )

      expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
      expect(host.textContent ?? '').toContain('UTC+8')
      if (lang === 'en') {
        expect(host.textContent ?? '').not.toMatch(CJK_RE)
      }

      // 桌面语义表格具备 caption、th[scope="col"] 与 tabIndex=0 滚动容器
      const tables = Array.from(host.querySelectorAll('table'))
      expect(tables.length).toBeGreaterThanOrEqual(3)
      for (const tbl of tables) {
        expect(tbl.querySelector('caption')).not.toBeNull()
        expect(tbl.querySelectorAll('th[scope="col"]').length).toBeGreaterThan(0)
        expect(tbl.closest('[tabindex="0"]')).not.toBeNull()
      }

      // 390 移动卡片同步存在且无横向溢出隐患类
      expect(host.querySelector('[data-notice-mobile-list="infringement"]')).not.toBeNull()
      expect(host.querySelector('[data-notice-mobile-list="authority"]')).not.toBeNull()

      // 所有交互控件（button / select / textarea / 非复选框文本 input）统一具备 min-h-11
      const controls = Array.from(host.querySelectorAll<HTMLElement>('button, select, textarea, input:not([type="checkbox"]):not([type="radio"])'))
      expect(controls.length).toBeGreaterThan(8)
      for (const ctrl of controls) {
        expect(ctrl.className, `控件缺少 min-h-11: ${ctrl.tagName}`).toContain('min-h-11')
      }
    }
  })

  it('12. 独占路径静态门禁：纯同构 RSC 边界、Tokens v2 零硬编码色值、zh-CN/en 100% 递归对称与零内部规格/阻塞编号泄露', () => {
    expect(existsSync(NOTICE_AUTHORITY_DIR)).toBe(true)
    const files = readdirSync(NOTICE_AUTHORITY_DIR)
    for (const required of [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'ops-route-session.ts',
      'notice-authority-model.ts',
      'notice-authority-dialog.tsx',
      'notice-authority-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]) {
      expect(files, `缺少必要文件 ${required}`).toContain(required)
    }

    // RSC 纯边界：ops-route-session.ts 与 notice-authority-model.ts 严禁声明 use client
    for (const serverOrPureFile of ['ops-route-session.ts', 'notice-authority-model.ts', 'page.tsx', 'loading.tsx']) {
      const content = readFileSync(join(NOTICE_AUTHORITY_DIR, serverOrPureFile), 'utf8').trimStart()
      expect(content.startsWith("'use client'") || content.startsWith('"use client"'), `${serverOrPureFile} 不得声明 use client`).toBe(false)
    }

    // 扫描全部源码与 JSON：零硬编码 hex / rgb / hsl、零原始 Tailwind 调色板、零 100vw / w-screen、零内部编号泄露
    for (const file of files) {
      const src = readFileSync(join(NOTICE_AUTHORITY_DIR, file), 'utf8')
      expect(src, `${file} 含硬编码十六进制色值`).not.toMatch(HEX_COLOR_RE)
      expect(src, `${file} 含硬编码 rgb/hsl 色值`).not.toMatch(RGB_HSL_RE)
      expect(src, `${file} 含原始 Tailwind 调色板类`).not.toMatch(RAW_TAILWIND_PALETTE_RE)
      expect(src, `${file} 含 100vw 或 w-screen`).not.toMatch(/\b(?:100vw|w-screen)\b/)
      expect(src, `${file} 含内部规格或阻塞编号泄露`).not.toMatch(FORBIDDEN_INTERNAL_CODE_RE)
      if (file.endsWith('.tsx')) {
        expect(src, `${file} 不得声明冗余 role="dialog"`).not.toContain('role="dialog"')
        expect(src, `${file} 不得声明冗余 aria-modal`).not.toContain('aria-modal')
      }
    }

    // 中英文消息字典 100% 递归对称，且 en 零中文字符
    const zhJson = JSON.parse(readFileSync(join(NOTICE_AUTHORITY_DIR, 'messages.zh-CN.json'), 'utf8')) as Record<string, unknown>
    const enJson = JSON.parse(readFileSync(join(NOTICE_AUTHORITY_DIR, 'messages.en.json'), 'utf8')) as Record<string, unknown>
    const flatZh = flattenMessages(zhJson)
    const flatEn = flattenMessages(enJson)

    expect(Object.keys(flatZh).sort()).toEqual(Object.keys(flatEn).sort())
    expect(Object.keys(flatZh).length).toBeGreaterThan(40)

    for (const [key, val] of Object.entries(flatZh)) {
      expect(val.trim(), `zh-CN 空文案: ${key}`).not.toBe('')
      expect(val, `zh-CN 内部编号泄露: ${key}`).not.toMatch(FORBIDDEN_INTERNAL_CODE_RE)
    }
    for (const [key, val] of Object.entries(flatEn)) {
      expect(val.trim(), `en 空文案: ${key}`).not.toBe('')
      expect(val, `en 残留中文字符: ${key}`).not.toMatch(CJK_RE)
      expect(val, `en 内部编号泄露: ${key}`).not.toMatch(FORBIDDEN_INTERNAL_CODE_RE)
    }
  })
})
