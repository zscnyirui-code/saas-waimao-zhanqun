// @vitest-environment happy-dom
// OPS-APPEAL-REVIEW-WORKBENCH (UI-OP-07) 独立验收测试（J2-03 测试先行）：
// 1. 默认诚实空态与三态路由集成：渲染 [section]="appeals" 保留外层 data-ops-extended-section="appeals" 与 href="/" 返回总览链接，未接库或无案件时绝不编造假申诉，英文模式零中文残留；
// 2. 纯状态机不变量：二次申诉拦截（second_appeal_forbidden）、证据只读授权校验（APPEAL_EVIDENCE 范围/租户/员工/有效期）、原处置人自审硬拦截（original_decider_forbidden / 403）、复核说明 <10 字与 TOTP 非 6 位拦截、部分恢复失败与仅重试失败子项；
// 3. 证据正文访问门禁：未获“申诉证据”范围有效临时只读授权时严格隐藏证据正文（DOM 零泄漏）并提供前往租户详情申请授权入口，获授权后展示正文与留痕审计号；
// 4. 原处置人回避硬拦截界面告警与按钮隐藏，独立复核人原生 <dialog> 二次确认（校验失败聚焦首个错误字段）与维持原处置终态回执（记录一次申诉机会已用完）；
// 5. 撤销原处置并触发站点恢复：成功回执（站点路由恢复、SSL 状态、审计编号、UTC+8 时间）与部分失败清单及“仅重试失败子项”渐进恢复闭环；
// 6. Tokens v2 零硬编码 hex 色值、全交互控件 min-h-11（>=44px）、中英双语键集对称零混排且不泄漏内部规格代号。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type AppealCaseRecord,
  type AppealEvidenceJitGrant,
  buildTenantEvidenceJitHref,
  canReviewerDecideAppeal,
  canSubmitEnforcementAppeal,
  decideAppealCase,
  evaluateEvidenceBodyAccess,
  formatAppealUtc8DateTime,
  getFailedRestoreStepKeys,
  isValidAppealReviewNote,
  isValidAppealTotpCode,
  retryFailedRestoreSteps,
  type SiteRestoreStepKey,
  type SiteRestoreStepOutcomeInput,
} from '@/components/appeals/appeal-review-model'
import { AppealReviewWorkbench } from '@/components/appeals/appeal-review-workbench'

const { notFoundMock, localeRef, refreshMock } = vi.hoisted(() => ({
  notFoundMock: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  }),
  localeRef: { value: 'zh-CN' as 'zh-CN' | 'en' },
  refreshMock: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  notFound: notFoundMock,
  useRouter: () => ({
    refresh: refreshMock,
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
const APPEALS_DIR = join(here, '../src/components/appeals')

const STAFF_ORIGINAL_DECIDER = 'f1000000-0000-4000-8000-000000000011'
const STAFF_INDEPENDENT_REVIEWER = 'f1000000-0000-4000-8000-000000000022'
const FIXED_NOW_MS = Date.parse('2026-12-15T07:30:00.000Z') // 2026-12-15 15:30:00 UTC+8
const SENSITIVE_EVIDENCE_BODY = 'SECRET_CUSTOMS_DECLARATION_BODY_9921_DO_NOT_LEAK_WITHOUT_JIT'

function createSampleAppealCase(overrides?: Partial<AppealCaseRecord>): AppealCaseRecord {
  return {
    appealId: 'apl-20261215-001',
    tenantId: 'tnt-appeal-01',
    tenantSlug: 'penang-precision-led',
    tenantDisplayName: '槟城精密照明工业有限公司',
    siteHostname: 'penang-led.sites.example',
    status: 'PENDING_REVIEW',
    submittedAt: '2026-12-15T05:10:00.000Z',
    appealText: '我方已补交品牌商标合法授权书与出口报关单原件，申请解除站点冻结并恢复线上访问。',
    appealQuotaExhausted: false,
    originalEnforcement: {
      enforcementId: 'enf-20261214-088',
      actionType: 'SITE_FREEZE',
      policyCode: 'POL-IP-TRADEMARK-02',
      decidedByStaffId: STAFF_ORIGINAL_DECIDER,
      decidedByDisplayName: '陈风控',
      decidedAt: '2026-12-14T10:20:00.000Z',
      summary: '收到权利人商标侵权举报且 24 小时内未核验到授权链，执行站点临时冻结。',
      appealQuotaTotal: 1,
      appealCountUsed: 1,
    },
    evidenceItems: [
      {
        evidenceId: 'ev-001',
        title: '品牌方跨境独家经销授权书与海关报关回执',
        kind: 'AUTHORIZATION',
        digestRef: 'SHA256:8f4b2c19e0a7',
        submittedAt: '2026-12-15T05:08:00.000Z',
        indexSummary: 'PDF 扫描件 2 份（共 6 页），含公证编号与有效授权期摘要',
        bodyText: SENSITIVE_EVIDENCE_BODY,
      },
    ],
    decision: null,
    restoreReceipt: null,
    ...overrides,
  }
}

function createActiveEvidenceGrant(overrides?: Partial<AppealEvidenceJitGrant>): AppealEvidenceJitGrant {
  return {
    staffActionId: 'sa-jit-20261215-019',
    auditRef: 'AUD-20261215-7719',
    tenantId: 'tnt-appeal-01',
    granteeStaffId: STAFF_INDEPENDENT_REVIEWER,
    scope: 'APPEAL_EVIDENCE',
    status: 'ACTIVE',
    expiresAt: new Date(FIXED_NOW_MS + 25 * 60_000).toISOString(),
    ...overrides,
  }
}

function setControlValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function submitForm(form: HTMLFormElement): void {
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
}

describe('OPS-APPEAL-REVIEW-WORKBENCH · 默认诚实空态、三态与 [section] 锁测红线兼容', () => {
  it('渲染 /appeals 默认展示诚实空态（绝不伪造案件），严格保留 data-ops-extended-section="appeals" 与 href="/" 且英文零中文字符', async () => {
    const sectionMod = await import('@/app/[section]/page')

    localeRef.value = 'zh-CN'
    const metaZh = await sectionMod.generateMetadata({ params: Promise.resolve({ section: 'appeals' }) })
    expect(typeof metaZh.title === 'string' && metaZh.title.length > 0).toBe(true)

    const elZh = await sectionMod.default({ params: Promise.resolve({ section: 'appeals' }) })
    const htmlZh = renderToStaticMarkup(elZh)
    expect(htmlZh).toContain('data-ops-extended-section="appeals"')
    expect(htmlZh).toContain('data-ops-state="empty"')
    expect(htmlZh).toContain('href="/"')
    expect(htmlZh).not.toContain('data-appeal-select=')

    localeRef.value = 'en'
    const elEn = await sectionMod.default({ params: Promise.resolve({ section: 'appeals' }) })
    const htmlEn = renderToStaticMarkup(elEn)
    expect(htmlEn).toContain('data-ops-extended-section="appeals"')
    expect(htmlEn).toContain('data-ops-state="empty"')
    expect(htmlEn).toContain('href="/"')
    expect(htmlEn).not.toMatch(/[\u4e00-\u9fff]/)

    // 显式加载态与错误态同样保留外层红线属性与返回总览入口
    const elLoading = await sectionMod.default({
      params: Promise.resolve({ section: 'appeals' }),
      searchParams: Promise.resolve({ state: 'loading' }),
    })
    const htmlLoading = renderToStaticMarkup(elLoading)
    expect(htmlLoading).toContain('data-ops-extended-section="appeals"')
    expect(htmlLoading).toContain('data-ops-state="loading"')
    expect(htmlLoading).toContain('href="/"')

    const elError = await sectionMod.default({
      params: Promise.resolve({ section: 'appeals' }),
      searchParams: Promise.resolve({ state: 'error' }),
    })
    const htmlError = renderToStaticMarkup(elError)
    expect(htmlError).toContain('data-ops-extended-section="appeals"')
    expect(htmlError).toContain('data-ops-state="error"')
    expect(htmlError).toContain('href="/"')
  })
})

describe('OPS-APPEAL-REVIEW-WORKBENCH · 纯状态机不变量与安全门禁守卫', () => {
  it('严格拦截二次申诉、越权读取证据正文、原处置人自审（original_decider_forbidden）、短于 10 字复核说明与非 6 位 TOTP', () => {
    // 1. 同一处置仅允许一次申诉，第二次申诉被拒
    expect(canSubmitEnforcementAppeal({ appealCountUsed: 0 })).toEqual({ allowed: true })
    expect(canSubmitEnforcementAppeal({ appealCountUsed: 1 })).toEqual({
      allowed: false,
      errorCode: 'second_appeal_forbidden',
    })

    const sampleCase = createSampleAppealCase()

    // 2. 证据正文访问门禁：未授权 / 范围挪用 / 已过期 / 跨租户 / 跨员工一律拒绝
    expect(evaluateEvidenceBodyAccess({ appealCase: sampleCase, currentStaffId: STAFF_INDEPENDENT_REVIEWER, nowMs: FIXED_NOW_MS })).toEqual({
      allowed: false,
      denyCode: 'jit_authorization_required',
    })
    expect(
      evaluateEvidenceBodyAccess({
        appealCase: sampleCase,
        currentStaffId: STAFF_INDEPENDENT_REVIEWER,
        jitGrant: createActiveEvidenceGrant({ scope: 'PROFILE' }),
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({
      allowed: false,
      denyCode: 'scope_mismatch',
    })
    expect(
      evaluateEvidenceBodyAccess({
        appealCase: sampleCase,
        currentStaffId: STAFF_INDEPENDENT_REVIEWER,
        jitGrant: createActiveEvidenceGrant({ expiresAt: new Date(FIXED_NOW_MS - 1000).toISOString() }),
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({
      allowed: false,
      denyCode: 'grant_expired',
    })
    expect(
      evaluateEvidenceBodyAccess({
        appealCase: sampleCase,
        currentStaffId: STAFF_INDEPENDENT_REVIEWER,
        jitGrant: createActiveEvidenceGrant({ tenantId: 'tnt-other-99' }),
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({
      allowed: false,
      denyCode: 'tenant_mismatch',
    })
    const validAccess = evaluateEvidenceBodyAccess({
      appealCase: sampleCase,
      currentStaffId: STAFF_INDEPENDENT_REVIEWER,
      jitGrant: createActiveEvidenceGrant(),
      nowMs: FIXED_NOW_MS,
    })
    expect(validAccess).toEqual({
      allowed: true,
      auditRef: 'AUD-20261215-7719',
      staffActionId: 'sa-jit-20261215-019',
    })

    // 3. 原处置人自审硬拦截（403 + original_decider_forbidden）
    expect(canReviewerDecideAppeal(sampleCase, STAFF_ORIGINAL_DECIDER)).toEqual({
      allowed: false,
      errorCode: 'original_decider_forbidden',
      httpStatus: 403,
    })
    expect(
      decideAppealCase(sampleCase, {
        verdict: 'UPHOLD',
        reviewerStaffId: STAFF_ORIGINAL_DECIDER,
        reviewNote: '原处置人尝试自行维持自己作出的冻结决定',
        totpCode: '246810',
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({
      ok: false,
      errorCode: 'original_decider_forbidden',
      httpStatus: 403,
    })

    // 4. 复核结论说明 < 10 字拦截（review_note_too_short）
    for (const shortNote of ['', '   ', '维持原处置', '九个字不够十个字啊']) {
      expect(isValidAppealReviewNote(shortNote)).toBe(false)
      const res = decideAppealCase(sampleCase, {
        verdict: 'UPHOLD',
        reviewerStaffId: STAFF_INDEPENDENT_REVIEWER,
        reviewNote: shortNote,
        totpCode: '246810',
        nowMs: FIXED_NOW_MS,
      })
      expect(res).toEqual({ ok: false, errorCode: 'review_note_too_short', httpStatus: 400 })
    }

    // 5. TOTP 非 6 位数字或校验不匹配拦截
    for (const badTotp of ['', '12345', '1234567', '12345x', '12 345']) {
      expect(isValidAppealTotpCode(badTotp)).toBe(false)
      const res = decideAppealCase(sampleCase, {
        verdict: 'UPHOLD',
        reviewerStaffId: STAFF_INDEPENDENT_REVIEWER,
        reviewNote: '经核对授权链路缺失公证页，维持原站点冻结决定。',
        totpCode: badTotp,
        nowMs: FIXED_NOW_MS,
      })
      expect(res).toEqual({ ok: false, errorCode: 'invalid_totp_code', httpStatus: 400 })
    }

    expect(
      decideAppealCase(sampleCase, {
        verdict: 'UPHOLD',
        reviewerStaffId: STAFF_INDEPENDENT_REVIEWER,
        reviewNote: '经核对授权链路缺失公证页，维持原站点冻结决定。',
        totpCode: '000000',
        expectedTotpCode: '246810',
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ ok: false, errorCode: 'totp_verification_failed', httpStatus: 403 })

    // 6. 维持终态与防重入，以及部分恢复失败仅重试失败子项
    const upheld = decideAppealCase(sampleCase, {
      verdict: 'UPHOLD',
      reviewerStaffId: STAFF_INDEPENDENT_REVIEWER,
      reviewerDisplayName: '林复核',
      reviewNote: '经核对授权链路缺失公证页，维持原站点冻结决定。',
      totpCode: '246810',
      expectedTotpCode: '246810',
      decisionAuditRef: 'AUD-20261215-8801',
      nowMs: FIXED_NOW_MS,
    })
    expect(upheld.ok).toBe(true)
    if (!upheld.ok) throw new Error('expected upheld ok')
    expect(upheld.record.status).toBe('UPHELD_FINAL')
    expect(upheld.record.appealQuotaExhausted).toBe(true)
    expect(formatAppealUtc8DateTime(upheld.record.decision?.decidedAt ?? '')).toBe('2026-12-15 15:30:00 UTC+8')

    // 已裁决案件不可二次裁决
    expect(
      decideAppealCase(upheld.record, {
        verdict: 'OVERTURN_AND_RESTORE',
        reviewerStaffId: STAFF_INDEPENDENT_REVIEWER,
        reviewNote: '已结案件尝试再次改判撤销',
        totpCode: '246810',
        nowMs: FIXED_NOW_MS + 5000,
      }),
    ).toEqual({ ok: false, errorCode: 'appeal_already_decided', httpStatus: 409 })

    // 撤销但边缘路由与通知失败 -> 停留在 OVERTURNED_RESTORE_PARTIAL_FAILED，completedAt 为 null
    const partial = decideAppealCase(sampleCase, {
      verdict: 'OVERTURN_AND_RESTORE',
      reviewerStaffId: STAFF_INDEPENDENT_REVIEWER,
      reviewNote: '授权链路完整有效，撤销原冻结处置并立即恢复站点访问。',
      totpCode: '246810',
      initialRestoreOutcomes: [
        { key: 'release_rollback', status: 'SUCCEEDED' },
        { key: 'edge_route', status: 'FAILED', errorMessage: 'Edge KV propagation timeout' },
        { key: 'ssl_certificate', status: 'SUCCEEDED' },
        { key: 'merchant_notice', status: 'FAILED', errorMessage: 'SMTP gateway timeout' },
      ],
      nowMs: FIXED_NOW_MS,
    })
    expect(partial.ok).toBe(true)
    if (!partial.ok) throw new Error('expected partial ok')
    expect(partial.record.status).toBe('OVERTURNED_RESTORE_PARTIAL_FAILED')
    expect(partial.record.restoreReceipt?.completedAt).toBeNull()
    expect(partial.record.restoreReceipt?.routeStatus).toBe('DEGRADED')
    expect(getFailedRestoreStepKeys(partial.record)).toEqual(['edge_route', 'merchant_notice'])

    const retriedAll = retryFailedRestoreSteps(partial.record, { nowMs: FIXED_NOW_MS + 60_000 })
    expect(retriedAll.ok).toBe(true)
    if (!retriedAll.ok) throw new Error('expected retriedAll ok')
    expect(retriedAll.record.status).toBe('OVERTURNED_RESTORED')
    expect(retriedAll.record.restoreReceipt?.routeStatus).toBe('RESTORED')
    expect(retriedAll.record.restoreReceipt?.sslStatus).toBe('ACTIVE')
    expect(retriedAll.record.restoreReceipt?.completedAt).toBe(new Date(FIXED_NOW_MS + 60_000).toISOString())
    // 已成功子项 attemptCount 保持 1，仅原失败子项递增为 2
    const stepAttempts = Object.fromEntries((retriedAll.record.restoreReceipt?.steps ?? []).map((s) => [s.key, s.attemptCount]))
    expect(stepAttempts).toEqual({
      release_rollback: 1,
      edge_route: 2,
      ssl_certificate: 1,
      merchant_notice: 2,
    })
  })
})

describe('OPS-APPEAL-REVIEW-WORKBENCH · 证据门禁、原处置人回避告警、二次确认弹窗与站点恢复重试闭环', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    localeRef.value = 'zh-CN'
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

  it('未持有“申诉证据”临时只读授权时严格隐藏证据正文（DOM 零泄漏）并提供租户详情申请入口；持有有效授权后展示正文与留痕编号', async () => {
    const appealCase = createSampleAppealCase()

    // 1. 未授权（含持有其他范围 PROFILE 授权）：仅渲染索引摘要，绝不渲染证据正文
    await act(async () =>
      root.render(
        h(
          StrictMode,
          null,
          h(AppealReviewWorkbench, {
            locale: 'zh-CN',
            currentReviewerStaffId: STAFF_INDEPENDENT_REVIEWER,
            initialCases: [appealCase],
            evidenceJitGrants: [createActiveEvidenceGrant({ scope: 'PROFILE' })],
            nowProvider: () => FIXED_NOW_MS,
          }),
        ),
      ),
    )

    expect(host.innerHTML).toContain('POL-IP-TRADEMARK-02')
    expect(host.innerHTML).toContain('SHA256:8f4b2c19e0a7')
    expect(host.innerHTML).not.toContain(SENSITIVE_EVIDENCE_BODY)
    expect(host.querySelector('[data-appeal-evidence-gate="locked"]')).not.toBeNull()
    const jitLink = host.querySelector<HTMLAnchorElement>('a[data-appeal-action="request-evidence-jit"]')
    expect(jitLink?.getAttribute('href')).toBe(buildTenantEvidenceJitHref('tnt-appeal-01'))
    expect(jitLink?.getAttribute('href')).toContain('/tenants/tnt-appeal-01')

    // 2. 持有有效 APPEAL_EVIDENCE 临时只读授权：展示证据正文与本次读取留痕审计号
    await act(async () =>
      root.render(
        h(
          StrictMode,
          null,
          h(AppealReviewWorkbench, {
            locale: 'zh-CN',
            currentReviewerStaffId: STAFF_INDEPENDENT_REVIEWER,
            initialCases: [appealCase],
            evidenceJitGrants: [createActiveEvidenceGrant()],
            nowProvider: () => FIXED_NOW_MS,
          }),
        ),
      ),
    )

    expect(host.querySelector('[data-appeal-evidence-gate="authorized"]')).not.toBeNull()
    expect(host.innerHTML).toContain(SENSITIVE_EVIDENCE_BODY)
    expect(host.innerHTML).toContain('AUD-20261215-7719')
  })

  it('原处置人本人进入时展示“不能复核自己作出的处置”告警并隐藏维持/撤销按钮；独立复核人通过 <dialog> 校验（<10字/非6位TOTP聚焦错误项）提交维持后展示终态回执', async () => {
    const appealCase = createSampleAppealCase()

    // 1. 原处置人本人进入：展示回避拦截告警，隐藏维持与撤销按钮
    await act(async () =>
      root.render(
        h(
          StrictMode,
          null,
          h(AppealReviewWorkbench, {
            locale: 'zh-CN',
            currentReviewerStaffId: STAFF_ORIGINAL_DECIDER,
            currentReviewerDisplayName: '陈风控',
            initialCases: [appealCase],
            nowProvider: () => FIXED_NOW_MS,
          }),
        ),
      ),
    )

    const selfGuard = host.querySelector<HTMLElement>('[data-appeal-guard="original-decider-forbidden"]')
    expect(selfGuard).not.toBeNull()
    expect(selfGuard?.textContent ?? '').toContain('不能复核自己作出的处置')
    expect(host.querySelector('[data-appeal-action="open-uphold"]')).toBeNull()
    expect(host.querySelector('[data-appeal-action="open-overturn"]')).toBeNull()

    // 2. 独立复核人进入：可打开原生 <dialog> 二次确认并完成维持原处置闭环
    await act(async () =>
      root.render(
        h(
          StrictMode,
          null,
          h(AppealReviewWorkbench, {
            locale: 'zh-CN',
            currentReviewerStaffId: STAFF_INDEPENDENT_REVIEWER,
            currentReviewerDisplayName: '林复核',
            initialCases: [appealCase],
            expectedTotpCode: '246810',
            nowProvider: () => FIXED_NOW_MS,
          }),
        ),
      ),
    )

    const upholdTrigger = host.querySelector<HTMLButtonElement>('button[data-appeal-action="open-uphold"]')
    const overturnTrigger = host.querySelector<HTMLButtonElement>('button[data-appeal-action="open-overturn"]')
    expect(upholdTrigger).not.toBeNull()
    expect(overturnTrigger).not.toBeNull()

    await act(async () => {
      upholdTrigger?.focus()
      upholdTrigger?.click()
    })

    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-appeal-modal="decision-confirm"][open]')
    expect(dialog).not.toBeNull()
    expect(dialog?.getAttribute('role')).toBeNull()
    expect(dialog?.getAttribute('aria-modal')).toBeNull()

    const form = dialog?.querySelector<HTMLFormElement>('form') ?? null
    const noteInput = dialog?.querySelector<HTMLTextAreaElement>('textarea[name="reviewNote"]') ?? null
    const totpInput = dialog?.querySelector<HTMLInputElement>('input[name="totpCode"]') ?? null
    expect(form?.noValidate).toBe(true)

    // 复核说明 < 10 字：拦截并聚焦 textarea
    await act(async () => {
      if (noteInput) setControlValue(noteInput, '证据不足维持')
      if (totpInput) setControlValue(totpInput, '246810')
    })
    await act(async () => {
      if (form) submitForm(form)
    })
    expect(noteInput?.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(noteInput)

    // 复核说明 >= 10 字，但 TOTP 非 6 位：清除说明错误，拦截并聚焦 TOTP 输入框
    await act(async () => {
      if (noteInput) setControlValue(noteInput, '经核验品牌授权书缺少上游权利人签章，维持原冻结处置。')
      if (totpInput) setControlValue(totpInput, '12a45')
    })
    expect(noteInput?.getAttribute('aria-invalid')).toBe('false')
    await act(async () => {
      if (form) submitForm(form)
    })
    expect(totpInput?.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(totpInput)

    // 填入正确 6 位 TOTP 提交：关闭弹窗，展示维持原处置终态回执（含一次申诉已用完、审计号与 UTC+8 时间）
    await act(async () => {
      if (totpInput) setControlValue(totpInput, '246810')
    })
    await act(async () => {
      if (form) submitForm(form)
    })

    expect(dialog?.hasAttribute('open')).toBe(false)
    expect(host.querySelector('[data-appeal-status="UPHELD_FINAL"]')).not.toBeNull()
    const upheldReceipt = host.querySelector<HTMLElement>('[data-appeal-receipt="upheld"]')
    expect(upheldReceipt).not.toBeNull()
    expect(upheldReceipt?.textContent ?? '').toContain('2026-12-15 15:30:00 UTC+8')
    expect(upheldReceipt?.textContent ?? '').toContain('AUD-')
    expect(upheldReceipt?.textContent ?? '').toContain('经核验品牌授权书缺少上游权利人签章，维持原冻结处置。')
    expect(host.querySelector('[data-appeal-action="open-uphold"]')).toBeNull()
    expect(host.querySelector('[data-appeal-action="open-overturn"]')).toBeNull()
  })

  it('撤销原处置触发站点恢复：覆盖一次恢复成功回执（路由/SSL/审计号/UTC+8）以及部分失败清单与“仅重试失败子项”直至全部恢复', async () => {
    const caseDirectOk = createSampleAppealCase({
      appealId: 'apl-restore-direct-ok',
      siteHostname: 'direct-ok.sites.example',
    })
    const casePartial = createSampleAppealCase({
      appealId: 'apl-restore-partial',
      siteHostname: 'partial-retry.sites.example',
    })

    const onExecuteRestore = vi.fn(async (target: AppealCaseRecord): Promise<readonly SiteRestoreStepOutcomeInput[]> => {
      if (target.appealId === 'apl-restore-direct-ok') {
        return [
          { key: 'release_rollback', status: 'SUCCEEDED' },
          { key: 'edge_route', status: 'SUCCEEDED' },
          { key: 'ssl_certificate', status: 'SUCCEEDED' },
          { key: 'merchant_notice', status: 'SUCCEEDED' },
        ]
      }
      return [
        { key: 'release_rollback', status: 'SUCCEEDED' },
        { key: 'edge_route', status: 'FAILED', errorMessage: '边缘节点路由缓存刷新超时' },
        { key: 'ssl_certificate', status: 'SUCCEEDED' },
        { key: 'merchant_notice', status: 'FAILED', errorMessage: '商户恢复通知邮件网关超时' },
      ]
    })

    let retryCallCount = 0
    const onRetryFailedRestore = vi.fn(
      async (_target: AppealCaseRecord, failedKeys: readonly SiteRestoreStepKey[]): Promise<readonly SiteRestoreStepOutcomeInput[]> => {
        retryCallCount += 1
        if (retryCallCount === 1) {
          // 第一次仅重试失败子项：边缘路由恢复成功，通知仍失败
          return failedKeys.map((key) =>
            key === 'edge_route' ? { key, status: 'SUCCEEDED' } : { key, status: 'FAILED', errorMessage: '商户通知队列二次超时' },
          )
        }
        // 第二次仅重试剩余失败子项：全部成功
        return failedKeys.map((key) => ({ key, status: 'SUCCEEDED' }))
      },
    )

    await act(async () =>
      root.render(
        h(
          StrictMode,
          null,
          h(AppealReviewWorkbench, {
            locale: 'zh-CN',
            currentReviewerStaffId: STAFF_INDEPENDENT_REVIEWER,
            currentReviewerDisplayName: '林复核',
            initialCases: [caseDirectOk, casePartial],
            nowProvider: () => FIXED_NOW_MS,
            onExecuteRestore,
            onRetryFailedRestore,
          }),
        ),
      ),
    )

    // 1. 案件 1：撤销并一次全部恢复成功 -> 展示完整恢复回执
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-appeal-action="open-overturn"]')?.click()
    })
    let dialog = host.querySelector<HTMLDialogElement>('dialog[data-appeal-modal="decision-confirm"][open]')
    await act(async () => {
      const note = dialog?.querySelector<HTMLTextAreaElement>('textarea[name="reviewNote"]')
      const totp = dialog?.querySelector<HTMLInputElement>('input[name="totpCode"]')
      if (note) setControlValue(note, '权利人授权链与报关凭证核验属实，立即撤销冻结并恢复站点。')
      if (totp) setControlValue(totp, '654321')
    })
    await act(async () => {
      const form = dialog?.querySelector<HTMLFormElement>('form')
      if (form) submitForm(form)
    })

    expect(host.querySelector('[data-appeal-status="OVERTURNED_RESTORED"]')).not.toBeNull()
    const directReceipt = host.querySelector<HTMLElement>('[data-appeal-receipt="restored"]')
    expect(directReceipt).not.toBeNull()
    expect(directReceipt?.textContent ?? '').toContain('direct-ok.sites.example')
    expect(directReceipt?.textContent ?? '').toContain('SSL')
    expect(directReceipt?.textContent ?? '').toContain('2026-12-15 15:30:00 UTC+8')
    expect(host.querySelector('[data-appeal-action="retry-failed-steps"]')).toBeNull()

    // 2. 切换至案件 2：撤销后出现 2 个失败子项 -> 停在部分失败态，列出失败子项，绝不误标为已恢复
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-appeal-select="apl-restore-partial"]')?.click()
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-appeal-action="open-overturn"]')?.click()
    })
    dialog = host.querySelector<HTMLDialogElement>('dialog[data-appeal-modal="decision-confirm"][open]')
    await act(async () => {
      const note = dialog?.querySelector<HTMLTextAreaElement>('textarea[name="reviewNote"]')
      const totp = dialog?.querySelector<HTMLInputElement>('input[name="totpCode"]')
      if (note) setControlValue(note, '经独立复核确认误报，撤销原站点冻结并发起边缘路由恢复。')
      if (totp) setControlValue(totp, '888999')
    })
    await act(async () => {
      const form = dialog?.querySelector<HTMLFormElement>('form')
      if (form) submitForm(form)
    })

    expect(host.querySelector('[data-appeal-status="OVERTURNED_RESTORE_PARTIAL_FAILED"]')).not.toBeNull()
    expect(host.querySelector('[data-appeal-receipt="restored"]')).toBeNull()
    const partialPanel = host.querySelector<HTMLElement>('[data-appeal-receipt="restore-partial-failed"]')
    expect(partialPanel).not.toBeNull()
    const failedList = host.querySelector<HTMLElement>('[data-restore-failed-list]')
    expect(failedList?.textContent ?? '').toContain('边缘节点路由缓存刷新超时')
    expect(failedList?.textContent ?? '').toContain('商户恢复通知邮件网关超时')

    // 首次点击“仅重试失败子项”：只传入 2 个失败项，重试后剩 1 个失败项，仍停在部分失败态
    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-appeal-action="retry-failed-steps"]')
    expect(retryBtn).not.toBeNull()
    await act(async () => {
      retryBtn?.click()
    })
    expect(onRetryFailedRestore).toHaveBeenNthCalledWith(1, expect.objectContaining({ appealId: 'apl-restore-partial' }), ['edge_route', 'merchant_notice'])
    expect(host.querySelector('[data-appeal-status="OVERTURNED_RESTORE_PARTIAL_FAILED"]')).not.toBeNull()
    expect(host.querySelector('[data-restore-step="edge_route"]')?.getAttribute('data-restore-step-status')).toBe('SUCCEEDED')
    expect(host.querySelector('[data-restore-step="merchant_notice"]')?.getAttribute('data-restore-step-status')).toBe('FAILED')

    // 第二次点击“仅重试失败子项”：只传入剩余的 ['merchant_notice']，重试成功后进入完整恢复回执终态
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-appeal-action="retry-failed-steps"]')?.click()
    })
    expect(onRetryFailedRestore).toHaveBeenNthCalledWith(2, expect.objectContaining({ appealId: 'apl-restore-partial' }), ['merchant_notice'])
    expect(host.querySelector('[data-appeal-status="OVERTURNED_RESTORED"]')).not.toBeNull()
    const finalReceipt = host.querySelector<HTMLElement>('[data-appeal-receipt="restored"]')
    expect(finalReceipt).not.toBeNull()
    expect(finalReceipt?.textContent ?? '').toContain('partial-retry.sites.example')
    expect(finalReceipt?.textContent ?? '').toContain('SSL')
    expect(host.querySelector('[data-appeal-action="retry-failed-steps"]')).toBeNull()
  })
})

describe('OPS-APPEAL-REVIEW-WORKBENCH · Tokens v2、min-h-11 触控尺寸与中英双语零混排核验', () => {
  it('源码零硬编码 hex 色值、全交互控件满足 min-h-11（>=44px）、双语键集严格对称且零泄漏内部规格代号', () => {
    expect(existsSync(APPEALS_DIR)).toBe(true)
    const files = readdirSync(APPEALS_DIR)
    expect(files).toEqual(expect.arrayContaining(['appeal-review-model.ts', 'appeal-review-workbench.tsx', 'messages.zh-CN.json', 'messages.en.json']))

    // 1. 零硬编码 hex 色值
    for (const file of files) {
      const content = readFileSync(join(APPEALS_DIR, file), 'utf8')
      expect(content, `${file} 严禁硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }

    // 2. 双语文案键集对称、英文零中文、零内部代号泄漏
    const zh = JSON.parse(readFileSync(join(APPEALS_DIR, 'messages.zh-CN.json'), 'utf8')) as Record<string, unknown>
    const en = JSON.parse(readFileSync(join(APPEALS_DIR, 'messages.en.json'), 'utf8')) as Record<string, unknown>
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
      /\b(?:UI-OP-\d+[a-z]?|O31(?:\.\d+)?|O15(?:\.\d+)?|O39(?:\.[A-Z]+|\.\d+)?|I2-06|OPS-APPEAL-REVIEW-WORKBENCH)\b|模拟|联调原型|假数据|prototype|mocked/i
    for (const [k, v] of Object.entries(fz)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `中文文案禁止泄漏内部代号：${k}`).not.toMatch(internalCodeLeakPattern)
    }
    for (const [k, v] of Object.entries(fe)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `英文文案禁止含中文字符：${k}`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `英文文案禁止泄漏内部代号：${k}`).not.toMatch(internalCodeLeakPattern)
    }

    // 3. 中英双语渲染完整队列、门禁链接、原生 <dialog> 与部分失败重试控件：全部交互控件满足 min-h-11 且英文零中文残留
    const pendingCase = createSampleAppealCase()
    const partialFailedRes = decideAppealCase(
      createSampleAppealCase({
        appealId: 'apl-20261215-002',
        siteHostname: 'kl-machinery.sites.example',
      }),
      {
        verdict: 'OVERTURN_AND_RESTORE',
        reviewerStaffId: STAFF_INDEPENDENT_REVIEWER,
        reviewNote: 'Independent verification passed; restoring site routes.',
        totpCode: '246810',
        initialRestoreOutcomes: [{ key: 'edge_route', status: 'FAILED', errorMessage: 'Edge cache timeout' }],
        nowMs: FIXED_NOW_MS,
      },
    )
    if (!partialFailedRes.ok) throw new Error('expected partialFailedRes ok')

    for (const locale of ['zh-CN', 'en'] as const) {
      for (const activeId of [pendingCase.appealId, partialFailedRes.record.appealId]) {
        const container = document.createElement('div')
        container.innerHTML = renderToStaticMarkup(
          h(AppealReviewWorkbench, {
            locale,
            currentReviewerStaffId: STAFF_INDEPENDENT_REVIEWER,
            initialCases: [pendingCase, partialFailedRes.record],
            selectedAppealId: activeId,
            nowProvider: () => FIXED_NOW_MS,
          }),
        )

        expect(container.textContent ?? '').not.toMatch(internalCodeLeakPattern)
        if (locale === 'en') {
          expect(container.textContent ?? '', '英文渲染视图不得出现任何中文字符').not.toMatch(/[\u4e00-\u9fff]/)
        }

        const controls = Array.from(
          container.querySelectorAll<HTMLElement>('button, select, textarea, input:not([type="radio"]):not([type="checkbox"]), a[href]'),
        )
        expect(controls.length).toBeGreaterThanOrEqual(5)
        for (const ctrl of controls) {
          expect(ctrl.className, `${locale} (${activeId}) 控件 <${ctrl.tagName.toLowerCase()}> 必须包含 min-h-11`).toContain('min-h-11')
        }
      }
    }
  })
})
