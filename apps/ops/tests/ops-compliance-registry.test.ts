// @vitest-environment happy-dom
// OPS-COMPLIANCE-REGISTRY 独立验收锁测（J2-03 TDD 先行并一次性锁定 · P1）：
// 1. 独占路径边界、纯领域模型与会话守卫零 'use client'、Tokens v2（零硬编码 hex/rgb/hsl、零原始 Tailwind 色板、零 100vw/100vh）、
//    zh-CN/en 100% 递归键对称、英文零中文残留与全链路零内部规格/阻塞编号泄漏；
// 2. /compliance-registry 服务端 2FA 会话强制守卫（未登录 fail-closed 跳转 /login?next=%2Fcompliance-registry）、OpsShell 挂载与 loading/error 边界；
// 3. 五维合规数据地图语义化表格（<caption> + <th scope="col">）逐类核对处理用途、合法性依据、数据存放辖区/位置、接收方类别、法定保留期，支持按辖区筛选与新增/修订；
// 4. 子处理方变更提前 30 天公告硬门禁：距离拟生效日期不足 30 个日历日时发送公告被拒返回 subprocessor_notice_window_short，
//    界面显式展示「公告尚不能发送：子处理方变更须至少提前 30 天公告」，禁用直接启用并保留草稿；满 30 天后放行并生成同步公开状态页清单回执；
// 5. 税务开票配置财务核定硬门禁：未经 FINANCE_OPS 核定前严禁启用（尝试启用报 finance_approval_required，界面处于待财务核定保持态并禁用启用开关），
//    仅经 FINANCE_OPS 核定签批后方可切换为启用生效；
// 6. 条款与同意版本对照表（未定稿法务文本诚实标注「草案待审定」，不伪造已生效正文或生效时间）与三类公开合规联系方式（DPO / 安全响应 / 法务合规）强制区分及独立校验；
// 7. 统一审计留痕（必填变更原因 >=4 字、原生 <dialog> showModal + aria-labelledby 零冗余 role="dialog"/aria-modal、actionType: 'COMPLIANCE_CONFIG_CHANGE'、
//    幂等防重防连点、马来西亚时区 Asia/Kuala_Lumpur UTC+8 时间展示、36 位 UUID 全量脱敏）与四态闭环（加载、空态、保留筛选/草稿重试出错态、REVIEWER/403 只读门禁）。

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
const COMPLIANCE_REGISTRY_DIR = join(HERE, '../src/app/compliance-registry')

const STAFF_ADMIN_UUID = 'a1100000-0000-4000-8000-000000000301'
const STAFF_FINANCE_UUID = 'a2200000-0000-4000-8000-000000000302'
const STAFF_REVIEWER_UUID = 'a3300000-0000-4000-8000-000000000303'
const RAW_ACTIVITY_UUID = 'b4400000-0000-4000-8000-000000000401'
const RAW_SUBPROCESSOR_UUID = 'c5500000-0000-4000-8000-000000000501'
const RAW_TAX_UUID = 'd6600000-0000-4000-8000-000000000601'
const RAW_POLICY_UUID = 'e7700000-0000-4000-8000-000000000701'
const RAW_AUDIT_UUID = 'f8800000-0000-4000-8000-000000000801'

// 固定当前锚点：2026-12-17 14:30:00 Asia/Kuala_Lumpur (UTC+8) = 2026-12-17T06:30:00.000Z
const FIXED_NOW_MS = Date.parse('2026-12-17T06:30:00.000Z')

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const CJK_RE = /[\u4e00-\u9fff]/
const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/
const RGB_HSL_RE = /\b(?:rgba?|hsla?)\s*\(/i
const VIEWPORT_VW_VH_RE = /\b100v[wh]\b/
const RAW_TAILWIND_PALETTE_RE =
  /\b(?:bg|text|border|ring|from|to|via|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)\b/
const FORBIDDEN_VISIBLE_CODE_RE =
  /\b(?:UI-OP-\d+[a-z]?|O30|O41|O46|SUBHOLD|TAXHOLD|I5-02|I5-09|I5-15|B-010|OPS-COMPLIANCE-REGISTRY)\b|[（(]O\d+(?:\.\d+)?[）)]|[（(]I\d+(?:-\d+)?[）)]|模拟|联调原型|假数据|本地预览模拟|本地草稿演练/i

async function createSignedOpsToken(overrides?: Partial<OpsStaffSession>): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000)
  const session: OpsStaffSession = {
    staffId: STAFF_ADMIN_UUID,
    email: 'compliance.lead@platform.local',
    role: 'PLATFORM_ADMIN',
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
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set
  setter?.call(el, checked)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function submitForm(form: HTMLFormElement): void {
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
}

function mustQuery<T extends Element>(container: ParentNode, selector: string): T {
  const el = container.querySelector<T>(selector)
  if (!el) throw new Error(`Expected selector to match element: ${selector}`)
  return el
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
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

describe('OPS-COMPLIANCE-REGISTRY · 五维合规数据地图、子处理方 30 天公告门禁、财务税务核定与条款同意登记册工作台', () => {
  let host: HTMLDivElement
  let root: Root | null = null

  async function renderNode(node: ReactNode): Promise<void> {
    await act(async () => {
      root = createRoot(host)
      root.render(h(StrictMode, null, node))
    })
    await flushUi()
  }

  beforeEach(() => {
    process.env.APP_PROFILE = 'local'
    localeRef.value = 'zh-CN'
    cookieTokenRef.value = undefined
    redirectMock.mockClear()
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
    vi.unstubAllGlobals()
  })

  it('① 独占目录结构、纯领域模型/会话守卫零 use client、Tokens v2 零硬编码色值及 zh-CN/en 100% 递归对称零内部编号泄漏', () => {
    expect(existsSync(COMPLIANCE_REGISTRY_DIR)).toBe(true)
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'ops-route-session.ts',
      'compliance-registry-model.ts',
      'compliance-registry-dialog.tsx',
      'compliance-registry-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(COMPLIANCE_REGISTRY_DIR, file))).toBe(true)
    }

    for (const rscOnlyFile of ['page.tsx', 'loading.tsx', 'ops-route-session.ts', 'compliance-registry-model.ts']) {
      const content = readFileSync(join(COMPLIANCE_REGISTRY_DIR, rscOnlyFile), 'utf8')
      expect(content).not.toMatch(/['"]use client['"]/)
    }

    const allFiles = readdirSync(COMPLIANCE_REGISTRY_DIR)
    for (const file of allFiles) {
      if (!/\.(ts|tsx|json)$/.test(file)) continue
      const content = readFileSync(join(COMPLIANCE_REGISTRY_DIR, file), 'utf8')
      expect(content).not.toMatch(HEX_COLOR_RE)
      expect(content).not.toMatch(RGB_HSL_RE)
      expect(content).not.toMatch(VIEWPORT_VW_VH_RE)
      expect(content).not.toMatch(RAW_TAILWIND_PALETTE_RE)
      if (file.endsWith('.json')) {
        expect(content).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)
      }
    }

    const zhRaw = JSON.parse(readFileSync(join(COMPLIANCE_REGISTRY_DIR, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enRaw = JSON.parse(readFileSync(join(COMPLIANCE_REGISTRY_DIR, 'messages.en.json'), 'utf8')) as unknown
    const zhFlat = flattenMessages(zhRaw)
    const enFlat = flattenMessages(enRaw)

    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThanOrEqual(40)

    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim().length, `zh-CN key ${key} must not be empty`).toBeGreaterThan(0)
      expect(val).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)
    }
    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim().length, `en key ${key} must not be empty`).toBeGreaterThan(0)
      expect(val).not.toMatch(CJK_RE)
      expect(val).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)
    }
  })

  it('② /compliance-registry 专页 2FA 会话强制守卫（未登录重定向）、登录态 OpsShell 脱敏挂载及 loading/error 边界完备', async () => {
    const { default: OpsComplianceRegistryPage } = await import('@/app/compliance-registry/page')
    const { default: ComplianceRegistryLoading } = await import('@/app/compliance-registry/loading')
    const { default: ComplianceRegistryErrorBoundary } = await import('@/app/compliance-registry/error')

    cookieTokenRef.value = undefined
    await expect(OpsComplianceRegistryPage({})).rejects.toThrow('NEXT_REDIRECT:/login?next=%2Fcompliance-registry')
    expect(redirectMock).toHaveBeenCalledWith('/login?next=%2Fcompliance-registry')

    cookieTokenRef.value = await createSignedOpsToken({ staffId: STAFF_ADMIN_UUID, role: 'PLATFORM_ADMIN' })
    const pageElement = await OpsComplianceRegistryPage({
      searchParams: Promise.resolve({ state: 'loading' }),
    })
    const html = renderToStaticMarkup(pageElement)
    expect(html).not.toMatch(RAW_UUID_RE)
    expect(html).not.toContain('compliance.lead@platform.local')
    expect(html).toContain('STF-')
    expect(html).toContain('data-compliance-registry-state="loading"')

    const loadingHtml = renderToStaticMarkup(h(ComplianceRegistryLoading))
    expect(loadingHtml).toContain('data-compliance-registry-state="loading"')
    expect(loadingHtml).toContain('<progress')

    const resetSpy = vi.fn()
    await renderNode(h(ComplianceRegistryErrorBoundary, { error: new Error('network boom'), reset: resetSpy }))
    const retryBtn = mustQuery<HTMLButtonElement>(host, 'section[data-compliance-registry-state="error"] button')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => {
      retryBtn.click()
    })
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })

  it('③ 五维合规数据地图语义表格（含 caption 与 th[scope="col"]）覆盖五要素，支持按辖区筛选与新增/修订处理活动登记', async () => {
    const model = await import('@/app/compliance-registry/compliance-registry-model')
    const { ComplianceRegistryWorkbench } = await import('@/app/compliance-registry/compliance-registry-workbench')

    const initialSnapshot = model.createDefaultComplianceRegistrySnapshot({
      currentRole: 'PLATFORM_ADMIN',
      nowMs: FIXED_NOW_MS,
    })

    await renderNode(
      h(ComplianceRegistryWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_ADMIN_UUID,
        currentStaffRole: 'PLATFORM_ADMIN',
        initialSnapshot,
        viewportMode: 'desktop',
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    const mapTable = mustQuery<HTMLTableElement>(host, 'table[data-table="data-map"]')
    const caption = mustQuery<HTMLTableCaptionElement>(mapTable, 'caption')
    expect(caption.textContent?.trim().length).toBeGreaterThan(4)

    const colHeaders = Array.from(mapTable.querySelectorAll('thead th[scope="col"]')).map((th) => th.textContent?.trim() ?? '')
    expect(colHeaders.length).toBeGreaterThanOrEqual(6)
    expect(colHeaders.join(' | ')).toContain('处理用途')
    expect(colHeaders.join(' | ')).toContain('合法性依据')
    expect(colHeaders.join(' | ')).toContain('存放辖区')
    expect(colHeaders.join(' | ')).toContain('接收方类别')
    expect(colHeaders.join(' | ')).toContain('法定保留期')

    const initialRowCount = mapTable.querySelectorAll('tbody tr[data-datamap-row]').length
    expect(initialRowCount).toBeGreaterThanOrEqual(3)

    // 按辖区 MY 筛选
    const filterForm = mustQuery<HTMLFormElement>(host, 'form[data-filter-form="compliance-registry"]')
    const jurisdictionSelect = mustQuery<HTMLSelectElement>(filterForm, 'select[name="jurisdiction"]')
    await act(async () => {
      setControlValue(jurisdictionSelect, 'MY')
      submitForm(filterForm)
    })
    await flushUi()

    const myRows = mapTable.querySelectorAll('tbody tr[data-datamap-row]')
    expect(myRows.length).toBeGreaterThanOrEqual(1)
    expect(myRows.length).toBeLessThan(initialRowCount)

    // 重置筛选后新增一条处理活动登记
    const resetBtn = mustQuery<HTMLButtonElement>(filterForm, 'button[data-filter-reset]')
    await act(async () => {
      resetBtn.click()
    })
    await flushUi()

    const openCreateBtn = mustQuery<HTMLButtonElement>(host, 'button[data-datamap-action="open-create"]')
    await act(async () => {
      openCreateBtn.click()
    })
    await flushUi()

    const dataMapForm = mustQuery<HTMLFormElement>(host, 'form[data-datamap-form]')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(dataMapForm, 'input[name="activityName"]'), '跨境结算反洗钱核验台账')
      setControlValue(mustQuery<HTMLInputElement>(dataMapForm, 'input[name="processingPurpose"]'), '履行跨境收单反洗钱与制裁名单筛查义务')
      setControlValue(mustQuery<HTMLSelectElement>(dataMapForm, 'select[name="lawfulBasis"]'), 'LEGAL_OBLIGATION')
      setControlValue(mustQuery<HTMLSelectElement>(dataMapForm, 'select[name="storageJurisdiction"]'), 'SG')
      setControlValue(mustQuery<HTMLInputElement>(dataMapForm, 'input[name="storageLocation"]'), '新加坡主可用区加密专库')
      setControlValue(mustQuery<HTMLSelectElement>(dataMapForm, 'select[name="recipientCategory"]'), 'REGULATORY_BODY')
      setControlValue(mustQuery<HTMLInputElement>(dataMapForm, 'input[name="retentionPeriod"]'), '业务关系终止后 7 年法定留存')
      submitForm(dataMapForm)
    })
    await flushUi()

    const confirmDialog = mustQuery<HTMLDialogElement>(host, 'dialog#compliance-confirm-dialog')
    expect(confirmDialog.open).toBe(true)

    const confirmForm = mustQuery<HTMLFormElement>(confirmDialog, 'form[data-confirm-audit-form]')
    await act(async () => {
      setControlValue(mustQuery<HTMLTextAreaElement>(confirmForm, 'textarea[name="changeReason"]'), '新增新加坡结算反洗钱法定保留期登记')
      submitForm(confirmForm)
    })
    await flushUi()

    expect(confirmDialog.open).toBe(false)
    expect(mapTable.querySelectorAll('tbody tr[data-datamap-row]').length).toBe(initialRowCount + 1)
    expect(mapTable.textContent ?? '').toContain('跨境结算反洗钱核验台账')
    expect(host.querySelectorAll('[data-audit-action-type="COMPLIANCE_CONFIG_CHANGE"]').length).toBeGreaterThanOrEqual(2)
  })

  it('④ 子处理方变更提前 30 天公告硬门禁：不足 30 个日历日发送公告被拒报 subprocessor_notice_window_short，显式展示阻断文案、禁用启用并保留草稿', async () => {
    const model = await import('@/app/compliance-registry/compliance-registry-model')
    const { ComplianceRegistryWorkbench } = await import('@/app/compliance-registry/compliance-registry-workbench')

    const initialSnapshot = model.createDefaultComplianceRegistrySnapshot({
      currentRole: 'PLATFORM_ADMIN',
      nowMs: FIXED_NOW_MS,
    })

    // 领域模型级精确校验：2026-12-17 -> 2027-01-15 为 29 个日历日（< 30 天），必须被拒绝并返回 subprocessor_notice_window_short + 保留草稿
    const shortWindowResult = model.submitSubprocessorNoticeOrDraft(initialSnapshot, {
      vendorName: ' EdgeMail Relay Sdn Bhd ',
      serviceScope: '交易回执邮件投递',
      jurisdiction: 'MY',
      plannedEffectiveDate: '2027-01-15',
      intent: 'PUBLISH_NOTICE',
      reason: '切换东南亚交易邮件网关节点',
      operatorStaffId: STAFF_ADMIN_UUID,
      operatorRole: 'PLATFORM_ADMIN',
      idempotencyKey: 'idem-sub-short-29d',
      nowMs: FIXED_NOW_MS,
    })
    expect(shortWindowResult.ok).toBe(false)
    if (shortWindowResult.ok) throw new Error('expected short notice window rejection')
    expect(shortWindowResult.errorCode).toBe('subprocessor_notice_window_short')
    expect(shortWindowResult.leadCalendarDays).toBe(29)
    expect(shortWindowResult.preservedDraftSnapshot.subprocessors.some((s) => s.vendorName === 'EdgeMail Relay Sdn Bhd' && s.status === 'NOTICE_HOLD')).toBe(
      true,
    )

    // UI 工作台级交互校验：填写仅提前 20 天（2027-01-06）的子处理方并点击「发送变更公告」
    await renderNode(
      h(ComplianceRegistryWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_ADMIN_UUID,
        currentStaffRole: 'PLATFORM_ADMIN',
        initialSnapshot,
        viewportMode: 'desktop',
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    const subForm = mustQuery<HTMLFormElement>(host, 'form[data-subprocessor-form]')
    const vendorInput = mustQuery<HTMLInputElement>(subForm, 'input[name="vendorName"]')
    const scopeInput = mustQuery<HTMLInputElement>(subForm, 'input[name="serviceScope"]')
    const jurSelect = mustQuery<HTMLSelectElement>(subForm, 'select[name="subJurisdiction"]')
    const dateInput = mustQuery<HTMLInputElement>(subForm, 'input[name="plannedEffectiveDate"]')
    const publishBtn = mustQuery<HTMLButtonElement>(subForm, 'button[data-subprocessor-action="request-publish-notice"]')

    await act(async () => {
      setControlValue(vendorInput, 'Kuala Lumpur Object Backup Vault')
      setControlValue(scopeInput, '异地加密对象冷备存储')
      setControlValue(jurSelect, 'MY')
      setControlValue(dateInput, '2027-01-06')
      publishBtn.click()
    })
    await flushUi()

    // 确认弹窗不得放行打开，界面切换至受阻提示态
    const confirmDialog = mustQuery<HTMLDialogElement>(host, 'dialog#compliance-confirm-dialog')
    expect(confirmDialog.open).toBe(false)

    const blockedAlert = mustQuery<HTMLElement>(host, '[data-subprocessor-gate="blocked"][role="alert"]')
    expect(blockedAlert.getAttribute('data-error-code')).toBe('subprocessor_notice_window_short')
    expect(blockedAlert.textContent ?? '').toContain('公告尚不能发送：子处理方变更须至少提前 30 天公告')

    // 草稿完整保留，且直接启用开关处于禁用状态
    expect(vendorInput.value).toBe('Kuala Lumpur Object Backup Vault')
    expect(scopeInput.value).toBe('异地加密对象冷备存储')
    const subTable = mustQuery<HTMLTableElement>(host, 'table[data-table="subprocessors"]')
    expect(subTable.textContent ?? '').toContain('Kuala Lumpur Object Backup Vault')
    const holdActivateBtns = Array.from(host.querySelectorAll<HTMLButtonElement>('button[data-subprocessor-activate]'))
    expect(holdActivateBtns.length).toBeGreaterThanOrEqual(1)
    for (const btn of holdActivateBtns) {
      if (btn.getAttribute('data-subprocessor-status') === 'NOTICE_HOLD') {
        expect(btn.disabled).toBe(true)
      }
    }
  })

  it('⑤ 子处理方变更满 30 个日历日（>= 30 天）放行：经原生 <dialog> 确认原因后发布公告、记录同步公开状态页清单回执并落审计记录', async () => {
    const model = await import('@/app/compliance-registry/compliance-registry-model')
    const { ComplianceRegistryWorkbench } = await import('@/app/compliance-registry/compliance-registry-workbench')

    const initialSnapshot = model.createDefaultComplianceRegistrySnapshot({
      currentRole: 'PLATFORM_ADMIN',
      nowMs: FIXED_NOW_MS,
    })

    await renderNode(
      h(ComplianceRegistryWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_ADMIN_UUID,
        currentStaffRole: 'PLATFORM_ADMIN',
        initialSnapshot,
        viewportMode: 'desktop',
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    const subForm = mustQuery<HTMLFormElement>(host, 'form[data-subprocessor-form]')
    // 2026-12-17 -> 2027-01-16 恰好满 30 个日历日
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(subForm, 'input[name="vendorName"]'), 'Singapore Sovereign Cloud DNS Pte Ltd')
      setControlValue(mustQuery<HTMLInputElement>(subForm, 'input[name="serviceScope"]'), '权威域名解析与抗流量清洗')
      setControlValue(mustQuery<HTMLSelectElement>(subForm, 'select[name="subJurisdiction"]'), 'SG')
      setControlValue(mustQuery<HTMLInputElement>(subForm, 'input[name="plannedEffectiveDate"]'), '2027-01-16')
      mustQuery<HTMLButtonElement>(subForm, 'button[data-subprocessor-action="request-publish-notice"]').click()
    })
    await flushUi()

    expect(host.querySelector('[data-subprocessor-gate="blocked"]')).toBeNull()
    const confirmDialog = mustQuery<HTMLDialogElement>(host, 'dialog#compliance-confirm-dialog')
    expect(confirmDialog.open).toBe(true)

    const confirmForm = mustQuery<HTMLFormElement>(confirmDialog, 'form[data-confirm-audit-form]')
    await act(async () => {
      setControlValue(mustQuery<HTMLTextAreaElement>(confirmForm, 'textarea[name="changeReason"]'), '满30天窗口期发布子处理方新增公告并同步状态页')
      submitForm(confirmForm)
    })
    await flushUi()

    expect(confirmDialog.open).toBe(false)
    const receiptBadge = mustQuery<HTMLElement>(host, '[data-public-status-receipt]')
    expect(receiptBadge.getAttribute('data-public-status-receipt')).toMatch(/^PUB-[A-Z0-9]{4,8}$/)
    expect(host.textContent ?? '').toContain('Singapore Sovereign Cloud DNS Pte Ltd')
    expect(host.textContent ?? '').toContain('2026-12-17 14:30 UTC+8')
  })

  it('⑥ 税务开票配置财务核定硬门禁（未核定拦截）：未经 FINANCE_OPS 核定前严禁启用报 finance_approval_required，保持态禁用启用开关且非财务角色禁签批', async () => {
    const model = await import('@/app/compliance-registry/compliance-registry-model')
    const { ComplianceRegistryWorkbench } = await import('@/app/compliance-registry/compliance-registry-workbench')

    const initialSnapshot = model.createDefaultComplianceRegistrySnapshot({
      currentRole: 'PLATFORM_ADMIN',
      nowMs: FIXED_NOW_MS,
    })
    const pendingTax = initialSnapshot.taxConfigs.find((t) => !t.financeApproved)
    if (!pendingTax) throw new Error('expected pending tax config in default snapshot')

    // 领域模型级硬门禁：未核定前尝试启用必须立即拒绝并返回 finance_approval_required
    const prematureEnable = model.enableTaxInvoicingConfig(initialSnapshot, {
      targetSafeKey: pendingTax.safeKey,
      reason: '尝试跳过财务核定直接开启税率',
      operatorStaffId: STAFF_ADMIN_UUID,
      operatorRole: 'PLATFORM_ADMIN',
      idempotencyKey: 'idem-tax-premature',
      nowMs: FIXED_NOW_MS,
    })
    expect(prematureEnable.ok).toBe(false)
    if (prematureEnable.ok) throw new Error('expected finance_approval_required rejection')
    expect(prematureEnable.errorCode).toBe('finance_approval_required')

    // 非 FINANCE_OPS 角色尝试冒充财务核定签批必须拒绝报 finance_role_required
    const unauthorizedApprove = model.approveTaxConfigByFinance(initialSnapshot, {
      targetSafeKey: pendingTax.safeKey,
      reason: '非财务角色尝试签批',
      operatorStaffId: STAFF_ADMIN_UUID,
      operatorRole: 'PLATFORM_ADMIN',
      idempotencyKey: 'idem-tax-unauth-role',
      nowMs: FIXED_NOW_MS,
    })
    expect(unauthorizedApprove.ok).toBe(false)
    if (unauthorizedApprove.ok) throw new Error('expected finance_role_required rejection')
    expect(unauthorizedApprove.errorCode).toBe('finance_role_required')

    // UI 级验证：PLATFORM_ADMIN 视角下待核定行的启用开关 disabled，财务签批按钮亦 disabled，且表单勾选「保存后立即启用」提交立即报 finance_approval_required
    await renderNode(
      h(ComplianceRegistryWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_ADMIN_UUID,
        currentStaffRole: 'PLATFORM_ADMIN',
        initialSnapshot,
        viewportMode: 'desktop',
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    const holdBadge = mustQuery<HTMLElement>(host, `[data-tax-row="${pendingTax.safeKey}"] [data-tax-hold-state="pending_finance"]`)
    expect(holdBadge.textContent?.trim().length).toBeGreaterThan(0)

    const rowEnableSwitch = mustQuery<HTMLButtonElement>(host, `button[data-tax-enable-switch="${pendingTax.safeKey}"]`)
    expect(rowEnableSwitch.disabled).toBe(true)
    expect(rowEnableSwitch.getAttribute('aria-checked')).toBe('false')

    const rowFinanceApproveBtn = mustQuery<HTMLButtonElement>(host, `button[data-tax-finance-approve="${pendingTax.safeKey}"]`)
    expect(rowFinanceApproveBtn.disabled).toBe(true)

    const taxForm = mustQuery<HTMLFormElement>(host, 'form[data-tax-form]')
    await act(async () => {
      setControlValue(mustQuery<HTMLSelectElement>(taxForm, 'select[name="taxJurisdiction"]'), 'EU')
      setControlValue(mustQuery<HTMLInputElement>(taxForm, 'input[name="legalEntityName"]'), 'Waimao Cloud Europe B.V.')
      setControlValue(mustQuery<HTMLInputElement>(taxForm, 'input[name="taxSchemeLabel"]'), 'EU OSS VAT 21%')
      setControlValue(mustQuery<HTMLInputElement>(taxForm, 'input[name="registrationNumber"]'), 'NL864219001B01')
      setControlValue(mustQuery<HTMLInputElement>(taxForm, 'input[name="invoicePrefix"]'), 'INV-EU-')
      setCheckboxChecked(mustQuery<HTMLInputElement>(taxForm, 'input[name="enableImmediately"]'), true)
      submitForm(taxForm)
    })
    await flushUi()

    const taxGateAlert = mustQuery<HTMLElement>(host, '[data-tax-gate="blocked"][role="alert"]')
    expect(taxGateAlert.getAttribute('data-error-code')).toBe('finance_approval_required')
    expect(mustQuery<HTMLDialogElement>(host, 'dialog#compliance-confirm-dialog').open).toBe(false)
  })

  it('⑦ 税务开票配置经 FINANCE_OPS 核定签批后解除保持态并成功切换为启用生效，全程留存 COMPLIANCE_CONFIG_CHANGE 审计记录', async () => {
    const model = await import('@/app/compliance-registry/compliance-registry-model')
    const { ComplianceRegistryWorkbench } = await import('@/app/compliance-registry/compliance-registry-workbench')

    const initialSnapshot = model.createDefaultComplianceRegistrySnapshot({
      currentRole: 'FINANCE_OPS',
      nowMs: FIXED_NOW_MS,
    })
    const pendingTax = initialSnapshot.taxConfigs.find((t) => !t.financeApproved)
    if (!pendingTax) throw new Error('expected pending tax config')
    const initialAuditCount = initialSnapshot.auditLog.length

    await renderNode(
      h(ComplianceRegistryWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_FINANCE_UUID,
        currentStaffRole: 'FINANCE_OPS',
        initialSnapshot,
        viewportMode: 'desktop',
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    // 第一步：启用开关初始仍为 disabled，FINANCE_OPS 点击「财务核定签批」
    const enableSwitchBefore = mustQuery<HTMLButtonElement>(host, `button[data-tax-enable-switch="${pendingTax.safeKey}"]`)
    expect(enableSwitchBefore.disabled).toBe(true)

    const approveBtn = mustQuery<HTMLButtonElement>(host, `button[data-tax-finance-approve="${pendingTax.safeKey}"]`)
    expect(approveBtn.disabled).toBe(false)
    await act(async () => {
      approveBtn.click()
    })
    await flushUi()

    const confirmDialog = mustQuery<HTMLDialogElement>(host, 'dialog#compliance-confirm-dialog')
    expect(confirmDialog.open).toBe(true)

    await act(async () => {
      const form = mustQuery<HTMLFormElement>(confirmDialog, 'form[data-confirm-audit-form]')
      setControlValue(mustQuery<HTMLTextAreaElement>(form, 'textarea[name="changeReason"]'), '财务运营已复核马来西亚SST登记号与发票字轨无误')
      submitForm(form)
    })
    await flushUi()

    expect(confirmDialog.open).toBe(false)

    // 第二步：核定签批完成后，启用开关解除禁用，点击启用并确认原因后正式生效
    const enableSwitchAfterApprove = mustQuery<HTMLButtonElement>(host, `button[data-tax-enable-switch="${pendingTax.safeKey}"]`)
    expect(enableSwitchAfterApprove.disabled).toBe(false)
    expect(enableSwitchAfterApprove.getAttribute('aria-checked')).toBe('false')

    await act(async () => {
      enableSwitchAfterApprove.click()
    })
    await flushUi()
    expect(confirmDialog.open).toBe(true)

    await act(async () => {
      const form = mustQuery<HTMLFormElement>(confirmDialog, 'form[data-confirm-audit-form]')
      setControlValue(mustQuery<HTMLTextAreaElement>(form, 'textarea[name="changeReason"]'), '经财务核定通过，正式启用马来西亚税务开票主体配置')
      submitForm(form)
    })
    await flushUi()

    const enableSwitchActive = mustQuery<HTMLButtonElement>(host, `button[data-tax-enable-switch="${pendingTax.safeKey}"]`)
    expect(enableSwitchActive.getAttribute('aria-checked')).toBe('true')
    expect(host.querySelectorAll('[data-audit-action-type="COMPLIANCE_CONFIG_CHANGE"]').length).toBe(initialAuditCount + 2)
  })

  it('⑧ 条款与同意版本对照表诚实降级（未定稿标注「草案待审定」零伪造生效时间）及新草案版本登记', async () => {
    const model = await import('@/app/compliance-registry/compliance-registry-model')
    const { ComplianceRegistryWorkbench } = await import('@/app/compliance-registry/compliance-registry-workbench')

    const initialSnapshot = model.createDefaultComplianceRegistrySnapshot({
      currentRole: 'PLATFORM_ADMIN',
      nowMs: FIXED_NOW_MS,
    })

    // 领域模型级防伪造守卫：若未提供定稿法务摘要标识却声称 legalFinalized: true，必须拒绝报 policy_draft_not_finalized
    const fakeFinalized = model.upsertPolicyConsentVersion(initialSnapshot, {
      documentType: 'PRIVACY_POLICY',
      documentTitle: '跨境隐私声明更新稿',
      versionTag: 'v3.0',
      consentScopeSummary: '新增东南亚跨境传输同意说明',
      legalFinalized: true,
      legalDigestRef: '   ',
      reason: '尝试无定稿摘要直接标为生效',
      operatorStaffId: STAFF_ADMIN_UUID,
      operatorRole: 'PLATFORM_ADMIN',
      idempotencyKey: 'idem-policy-fake',
      nowMs: FIXED_NOW_MS,
    })
    expect(fakeFinalized.ok).toBe(false)
    if (fakeFinalized.ok) throw new Error('expected policy_draft_not_finalized')
    expect(fakeFinalized.errorCode).toBe('policy_draft_not_finalized')

    await renderNode(
      h(ComplianceRegistryWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_ADMIN_UUID,
        currentStaffRole: 'PLATFORM_ADMIN',
        initialSnapshot,
        viewportMode: 'desktop',
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    const policyTable = mustQuery<HTMLTableElement>(host, 'table[data-table="policy-versions"]')
    expect(mustQuery<HTMLTableCaptionElement>(policyTable, 'caption').textContent?.trim().length).toBeGreaterThan(4)
    const degradedBadges = Array.from(policyTable.querySelectorAll<HTMLElement>('[data-policy-degraded="draft"]'))
    expect(degradedBadges.length).toBeGreaterThanOrEqual(2)
    expect(degradedBadges[0]?.textContent ?? '').toContain('草案待审定')

    // 新增一条未定稿草案版本，确认后诚实落为「草案待审定」且生效时间为 —
    const policyForm = mustQuery<HTMLFormElement>(host, 'form[data-policy-form]')
    await act(async () => {
      setControlValue(mustQuery<HTMLSelectElement>(policyForm, 'select[name="documentType"]'), 'CONSENT_PREFERENCES')
      setControlValue(mustQuery<HTMLInputElement>(policyForm, 'input[name="documentTitle"]'), '买家询盘追踪与分析同意清单')
      setControlValue(mustQuery<HTMLInputElement>(policyForm, 'input[name="versionTag"]'), 'v1.4-draft')
      setControlValue(mustQuery<HTMLInputElement>(policyForm, 'input[name="consentScopeSummary"]'), '拆分必要会话Cookie与可选归因同意开关')
      submitForm(policyForm)
    })
    await flushUi()

    const confirmDialog = mustQuery<HTMLDialogElement>(host, 'dialog#compliance-confirm-dialog')
    expect(confirmDialog.open).toBe(true)
    await act(async () => {
      const form = mustQuery<HTMLFormElement>(confirmDialog, 'form[data-confirm-audit-form]')
      setControlValue(mustQuery<HTMLTextAreaElement>(form, 'textarea[name="changeReason"]'), '登记买家询盘追踪同意清单草案待法务审定')
      submitForm(form)
    })
    await flushUi()

    expect(policyTable.textContent ?? '').toContain('买家询盘追踪与分析同意清单')
    expect(policyTable.querySelectorAll('[data-policy-degraded="draft"]').length).toBe(degradedBadges.length + 1)
  })

  it('⑨ 公开合规联系方式强制区分并独立校验三类接收角色（数据保护官 / 安全响应 / 法务合规）', async () => {
    const model = await import('@/app/compliance-registry/compliance-registry-model')
    const { ComplianceRegistryWorkbench } = await import('@/app/compliance-registry/compliance-registry-workbench')

    const initialSnapshot = model.createDefaultComplianceRegistrySnapshot({
      currentRole: 'PLATFORM_ADMIN',
      nowMs: FIXED_NOW_MS,
    })

    await renderNode(
      h(ComplianceRegistryWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_ADMIN_UUID,
        currentStaffRole: 'PLATFORM_ADMIN',
        initialSnapshot,
        viewportMode: 'desktop',
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    const dpoCard = mustQuery<HTMLElement>(host, '[data-contact-role="DPO"]')
    const secCard = mustQuery<HTMLElement>(host, '[data-contact-role="SECURITY_RESPONSE"]')
    const legalCard = mustQuery<HTMLElement>(host, '[data-contact-role="LEGAL_COMPLIANCE"]')
    expect(dpoCard.textContent ?? '').toContain('数据保护官')
    expect(secCard.textContent ?? '').toContain('安全响应')
    expect(legalCard.textContent ?? '').toContain('法务合规')

    // 1) 安全响应角色输入非法邮箱 -> 仅安全响应框标 aria-invalid="true"，DPO 与法务合规保持不受影响
    const secEmailInput = mustQuery<HTMLInputElement>(secCard, 'input[data-contact-email="SECURITY_RESPONSE"]')
    const dpoEmailInput = mustQuery<HTMLInputElement>(dpoCard, 'input[data-contact-email="DPO"]')
    const secForm = mustQuery<HTMLFormElement>(secCard, 'form')

    await act(async () => {
      setControlValue(secEmailInput, 'not-an-email')
      submitForm(secForm)
    })
    await flushUi()

    expect(secEmailInput.getAttribute('aria-invalid')).toBe('true')
    expect(dpoEmailInput.getAttribute('aria-invalid')).not.toBe('true')
    expect(mustQuery<HTMLDialogElement>(host, 'dialog#compliance-confirm-dialog').open).toBe(false)

    // 2) 尝试将安全响应邮箱改为与 DPO 完全相同的邮箱 -> 强制角色区分校验拒绝报 contact_role_email_not_distinct
    await act(async () => {
      setControlValue(secEmailInput, dpoEmailInput.value)
      submitForm(secForm)
    })
    await flushUi()

    const roleDistinctAlert = mustQuery<HTMLElement>(secCard, '[role="alert"]')
    expect(roleDistinctAlert.getAttribute('data-error-code')).toBe('contact_role_email_not_distinct')
    expect(mustQuery<HTMLDialogElement>(host, 'dialog#compliance-confirm-dialog').open).toBe(false)

    // 3) 填写合法独立的安全响应邮箱与响应说明 -> 经原生 <dialog> 确认成功更新并记录审计
    await act(async () => {
      setControlValue(secEmailInput, 'cert-24x7@compliance-ops.example.com')
      setControlValue(
        mustQuery<HTMLTextAreaElement>(secCard, 'textarea[data-contact-note="SECURITY_RESPONSE"]'),
        '7x24 小时安全应急值守，高危漏洞报告 2 小时内人工签收回执',
      )
      submitForm(secForm)
    })
    await flushUi()

    const confirmDialog = mustQuery<HTMLDialogElement>(host, 'dialog#compliance-confirm-dialog')
    expect(confirmDialog.open).toBe(true)
    await act(async () => {
      const form = mustQuery<HTMLFormElement>(confirmDialog, 'form[data-confirm-audit-form]')
      setControlValue(mustQuery<HTMLTextAreaElement>(form, 'textarea[name="changeReason"]'), '升级安全响应专线邮箱与两小时应急回执承诺')
      submitForm(form)
    })
    await flushUi()

    expect(confirmDialog.open).toBe(false)
    expect(mustQuery<HTMLInputElement>(host, 'input[data-contact-email="SECURITY_RESPONSE"]').value).toBe('cert-24x7@compliance-ops.example.com')
  })

  it('⑩ 统一审计必填原因（<4 字拦截）、原生 <dialog> 零冗余属性、Escape 焦点回退、幂等防重与 36 位 UUID 全量脱敏', async () => {
    const model = await import('@/app/compliance-registry/compliance-registry-model')
    const { ComplianceRegistryWorkbench } = await import('@/app/compliance-registry/compliance-registry-workbench')

    // 构造混入多处 36 位原始 UUID 的后端负载，验证解析后全量脱敏且时区统一为 Asia/Kuala_Lumpur UTC+8
    const parsed = model.parseComplianceRegistrySnapshotPayload(
      {
        canWrite: true,
        dataMapActivities: [
          {
            id: RAW_ACTIVITY_UUID,
            activityName: `商户账单归档 ${RAW_ACTIVITY_UUID}`,
            processingPurpose: '履行法定税务账簿备查义务',
            lawfulBasis: 'LEGAL_OBLIGATION',
            storageJurisdiction: 'MY',
            storageLocation: '吉隆坡主可用区',
            recipientCategory: 'INTERNAL_CORE',
            retentionPeriod: '7 年',
            updatedAt: '2026-12-17T06:30:00.000Z',
          },
        ],
        subprocessors: [
          {
            id: RAW_SUBPROCESSOR_UUID,
            vendorName: 'Asia Edge CDN Sdn Bhd',
            serviceScope: '静态站点边缘加速',
            jurisdiction: 'MY',
            plannedEffectiveDate: '2026-10-01',
            status: 'ACTIVE',
            updatedAt: '2026-12-17T06:30:00.000Z',
          },
        ],
        taxConfigs: [
          {
            id: RAW_TAX_UUID,
            jurisdiction: 'MY',
            legalEntityName: 'Waimao Cloud MY Sdn Bhd',
            taxSchemeLabel: 'SST 8%',
            registrationNumber: 'SST-00192',
            invoicePrefix: 'INV-MY-',
            financeApproved: true,
            financeApprovedBy: STAFF_FINANCE_UUID,
            financeApprovedAt: '2026-12-17T05:00:00.000Z',
            enabled: false,
            updatedAt: '2026-12-17T06:30:00.000Z',
          },
        ],
        policyVersions: [
          {
            id: RAW_POLICY_UUID,
            documentType: 'PRIVACY_POLICY',
            documentTitle: '平台隐私政策草案',
            versionTag: 'v2.6-draft',
            consentScopeSummary: '跨境数据保护条款修订',
            legalFinalized: false,
            updatedAt: '2026-12-17T06:30:00.000Z',
          },
        ],
        complianceContacts: [
          { role: 'DPO', email: 'dpo@compliance.example.com', responseNote: '工作日 24 小时内响应数据主体咨询', updatedAt: '2026-12-17T06:30:00.000Z' },
          {
            role: 'SECURITY_RESPONSE',
            email: 'sec@compliance.example.com',
            responseNote: '全天候响应安全漏洞与应急通报',
            updatedAt: '2026-12-17T06:30:00.000Z',
          },
          {
            role: 'LEGAL_COMPLIANCE',
            email: 'legal@compliance.example.com',
            responseNote: '受理监管司法协查与条款合规问询',
            updatedAt: '2026-12-17T06:30:00.000Z',
          },
        ],
        auditLog: [
          {
            id: RAW_AUDIT_UUID,
            actionType: 'COMPLIANCE_CONFIG_CHANGE',
            targetDomain: 'DATA_MAP',
            targetId: RAW_ACTIVITY_UUID,
            operatorId: STAFF_ADMIN_UUID,
            operatorRole: 'PLATFORM_ADMIN',
            reason: `初始化导入 ${RAW_ACTIVITY_UUID}`,
            summary: `导入处理活动 ${RAW_ACTIVITY_UUID}`,
            createdAt: '2026-12-17T06:30:00.000Z',
          },
        ],
      },
      { currentRole: 'PLATFORM_ADMIN', nowMs: FIXED_NOW_MS },
    )
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) throw new Error('expected valid parsed payload')

    // 幂等防重校验：同一 idempotencyKey 重复调用模型写操作必须拒绝重复落账
    const targetTax = parsed.snapshot.taxConfigs[0]
    if (!targetTax) throw new Error('expected targetTax')
    const firstEnable = model.enableTaxInvoicingConfig(parsed.snapshot, {
      targetSafeKey: targetTax.safeKey,
      reason: '首次幂等启用马来西亚税务主体',
      operatorStaffId: STAFF_ADMIN_UUID,
      operatorRole: 'PLATFORM_ADMIN',
      idempotencyKey: 'idem-enable-once-001',
      nowMs: FIXED_NOW_MS,
    })
    expect(firstEnable.ok).toBe(true)
    if (!firstEnable.ok) throw new Error('expected first enable ok')

    const duplicateEnable = model.enableTaxInvoicingConfig(firstEnable.snapshot, {
      targetSafeKey: targetTax.safeKey,
      reason: '首次幂等启用马来西亚税务主体',
      operatorStaffId: STAFF_ADMIN_UUID,
      operatorRole: 'PLATFORM_ADMIN',
      idempotencyKey: 'idem-enable-once-001',
      nowMs: FIXED_NOW_MS,
    })
    expect(duplicateEnable.ok).toBe(false)
    if (duplicateEnable.ok) throw new Error('expected duplicate idempotency rejection')
    expect(duplicateEnable.errorCode).toBe('duplicate_idempotency_submission')

    await renderNode(
      h(ComplianceRegistryWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_ADMIN_UUID,
        currentStaffRole: 'PLATFORM_ADMIN',
        initialSnapshot: parsed.snapshot,
        viewportMode: 'desktop',
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    // 全 DOM 零 36 位原始 UUID 泄漏，且精确展示马来西亚时区 2026-12-17 14:30 UTC+8
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
    expect(host.textContent ?? '').toContain('2026-12-17 14:30 UTC+8')

    // 触发启用开关打开原生 <dialog>：校验零冗余 role="dialog"/aria-modal、<4 字原因拦截、Escape 关闭归还焦点
    const enableBtn = mustQuery<HTMLButtonElement>(host, `button[data-tax-enable-switch="${targetTax.safeKey}"]`)
    enableBtn.focus()
    await act(async () => {
      enableBtn.click()
    })
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog#compliance-confirm-dialog')
    expect(dialog.open).toBe(true)
    expect(dialog.getAttribute('role')).toBeNull()
    expect(dialog.getAttribute('aria-modal')).toBeNull()
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy()

    const confirmForm = mustQuery<HTMLFormElement>(dialog, 'form[data-confirm-audit-form]')
    const reasonInput = mustQuery<HTMLTextAreaElement>(confirmForm, 'textarea[name="changeReason"]')

    // 输入不足 4 字（"好"）-> 拦截并标 aria-invalid="true"，不新增审计记录
    await act(async () => {
      setControlValue(reasonInput, '  好  ')
      submitForm(confirmForm)
    })
    await flushUi()

    expect(dialog.open).toBe(true)
    expect(reasonInput.getAttribute('aria-invalid')).toBe('true')
    expect(host.querySelectorAll('[data-audit-action-type="COMPLIANCE_CONFIG_CHANGE"]').length).toBe(1)

    // Escape 关闭后焦点归还原触发按钮
    await act(async () => {
      const cancelEv = new Event('cancel', { cancelable: true })
      if (dialog.dispatchEvent(cancelEv) && dialog.open) {
        dialog.close()
      }
    })
    await flushUi()
    expect(dialog.open).toBe(false)
    expect(document.activeElement).toBe(enableBtn)

    // 重新打开并在同一事件帧连续双击提交 -> 幂等防连点仅生成 1 条新审计记录
    await act(async () => {
      enableBtn.click()
    })
    await flushUi()
    await act(async () => {
      setControlValue(mustQuery<HTMLTextAreaElement>(dialog, 'textarea[name="changeReason"]'), `确认启用税务主体并脱敏单号 ${RAW_TAX_UUID}`)
      submitForm(confirmForm)
      submitForm(confirmForm)
    })
    await flushUi()

    expect(host.querySelectorAll('[data-audit-action-type="COMPLIANCE_CONFIG_CHANGE"]').length).toBe(2)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('⑪ 四态闭环（加载、空态、500 保留筛选原路重试出错态、403/REVIEWER 只读门禁）、双视口 min-h-11 控件与 en 英文全界面零中文残留', async () => {
    const model = await import('@/app/compliance-registry/compliance-registry-model')
    const { ComplianceRegistryWorkbench } = await import('@/app/compliance-registry/compliance-registry-workbench')

    // 1) 500 失败 -> 保留初始辖区与关键词筛选条件 -> 点击重试原路请求恢复至 ready
    let attempt = 0
    const fetchMock = vi.fn(async () => {
      attempt += 1
      if (attempt === 1) {
        return new Response(JSON.stringify({ error: 'upstream_timeout' }), { status: 500 })
      }
      const snap = model.createDefaultComplianceRegistrySnapshot({ currentRole: 'PLATFORM_ADMIN', nowMs: FIXED_NOW_MS })
      return new Response(
        JSON.stringify({
          canWrite: true,
          dataMapActivities: snap.dataMapActivities,
          subprocessors: snap.subprocessors,
          taxConfigs: snap.taxConfigs,
          policyVersions: snap.policyVersions,
          complianceContacts: snap.complianceContacts,
          auditLog: snap.auditLog,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    await renderNode(
      h(ComplianceRegistryWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_ADMIN_UUID,
        currentStaffRole: 'PLATFORM_ADMIN',
        initialFilters: { jurisdiction: 'SG', keyword: 'DNS' },
        autoFetchOnMount: true,
        viewportMode: 'desktop',
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    expect(host.querySelector('[data-compliance-registry-state="error"]')).not.toBeNull()
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/ops/compliance-registry?jurisdiction=SG&q=DNS', expect.any(Object))

    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-compliance-action="retry"]')
    await act(async () => {
      retryBtn.click()
    })
    await flushUi()

    expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/ops/compliance-registry?jurisdiction=SG&q=DNS', expect.any(Object))
    expect(host.querySelector('[data-compliance-registry-state="ready"]')).not.toBeNull()

    // 2) 空态与 403 禁止态
    await act(async () => {
      root?.unmount()
      root = null
    })
    await renderNode(
      h(ComplianceRegistryWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_ADMIN_UUID,
        currentStaffRole: 'PLATFORM_ADMIN',
        viewState: 'empty',
      }),
    )
    expect(host.querySelector('[data-compliance-registry-state="empty"]')).not.toBeNull()

    await act(async () => {
      root?.unmount()
      root = null
    })
    await renderNode(
      h(ComplianceRegistryWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_REVIEWER_UUID,
        currentStaffRole: 'REVIEWER',
        viewState: 'forbidden',
      }),
    )
    expect(host.querySelector('[data-compliance-registry-state="forbidden"]')).not.toBeNull()

    // 3) REVIEWER 只读角色门禁 + 390 移动视口 + en 英文零中文残留 + 全交互控件 min-h-11
    await act(async () => {
      root?.unmount()
      root = null
    })
    const readonlySnap = model.createDefaultComplianceRegistrySnapshot({ currentRole: 'REVIEWER', nowMs: FIXED_NOW_MS })
    await renderNode(
      h(ComplianceRegistryWorkbench, {
        locale: 'en',
        currentStaffId: STAFF_REVIEWER_UUID,
        currentStaffRole: 'REVIEWER',
        initialSnapshot: readonlySnap,
        viewportMode: 'mobile',
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    expect(host.querySelector('[data-readonly-guard="true"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-mobile-card]').length).toBeGreaterThanOrEqual(4)
    expect(host.textContent ?? '').not.toMatch(CJK_RE)
    expect(host.textContent ?? '').not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // 只读角色下所有写操作按钮一律处于 disabled
    const mutationButtons = Array.from(
      host.querySelectorAll<HTMLButtonElement>(
        'button[data-datamap-action="open-create"], button[data-subprocessor-action="request-publish-notice"], button[data-contact-save]',
      ),
    )
    expect(mutationButtons.length).toBeGreaterThanOrEqual(4)
    for (const btn of mutationButtons) {
      expect(btn.disabled).toBe(true)
    }

    // 所有交互控件均满足 min-h-11 (>=44px)
    const controls = Array.from(host.querySelectorAll<HTMLElement>('button, input:not([type="checkbox"]), select, textarea, a'))
    expect(controls.length).toBeGreaterThanOrEqual(10)
    for (const ctrl of controls) {
      expect(ctrl.className, `control <${ctrl.tagName.toLowerCase()}> must include min-h-11`).toContain('min-h-11')
    }
  })
})
