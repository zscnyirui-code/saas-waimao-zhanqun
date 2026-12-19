// @vitest-environment happy-dom
// OPS-CHARGEBACK-CASE 独立验收锁测（J2-03 TDD 先行并一次性锁定 · P1）：
// 1. 独占路径边界、纯 RSC 领域模型/沙箱证据/会话守卫零 'use client'、Tokens v2（零硬编码 hex/rgb/hsl、零原始 Tailwind 色板、零 100vw）、
//    原生 <dialog>（showModal、aria-labelledby、零冗余 role="dialog"/aria-modal、Escape 关闭与焦点归还）及 zh-CN/en 100% 递归对称与零内部编号泄露；
// 2. 无损 BigInt 最小货币单位格式化与解析（超大数零浮点误差）、36 位内部 UUID 全量脱敏、马来西亚时区（Asia/Kuala_Lumpur UTC+8）展示；
// 3. /chargeback-cases 专页 2FA 会话强制守卫（未登录 fail-closed 重定向 /login?next=%2Fchargeback-cases）、OpsShell 挂载、generateMetadata 与 loading/error 边界；
// 4. 三项法定举证清单（proforma_invoice / communication_log / delivery_receipt）逐项齐缺诊断与动态缺项提示（“还差物流签收凭证” / "Missing delivery receipt"）；
// 5. 补齐缺项推进至证据已齐待提交 -> 提交机构进入支付机构已接收审理中 -> 机构最终裁定“支持商户胜诉”与“裁定不利于商户”双分支；
// 6. 硬性验收规则 1（逾期提交拦截）：nowMs > evidenceDeadlineMs 返回稳定错误码 deadline_passed，界面切入已过截止期只读封存态并禁用提交按钮；
// 7. 硬性验收规则 2（重复回调幂等归并）：同一外部 disputeId 重复到达绝不新建第二个拒付专案，幂等归入原专案并累加 deduplicatedCallbackCount；
// 8. 收款限制处置（维持收款限制 vs 限定额度/条件恢复收款）双人复核门禁：原因 >=4 字校验、同一员工自审拒绝报 self_review_forbidden、第二人经原生 <dialog> 复核生效；
// 9. 硬性验收规则 3（REVIEWER 无权处理视图）：REVIEWER / OPS_READONLY / 403 渲染专用只读说明横幅，且隐藏/移除全部可写提交控件（0 可写提交控件）；
// 10. 支付沙箱证据回放诚实标记：sandboxMode=true 下所有举证与收款限制回执显式标注“沙箱” / "Sandbox" 徽标，语义化表格带 <caption> 与 <th scope="col">。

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
const CHARGEBACK_DIR = join(HERE, '../src/app/chargeback-cases')

const STAFF_INITIATOR_UUID = 'c1000000-0000-4000-8000-000000000101'
const STAFF_REVIEWER_UUID = 'c1000000-0000-4000-8000-000000000202'
const STAFF_AUDIT_UUID = 'c1000000-0000-4000-8000-000000000303'
const TENANT_NEW_UUID = 'd2000000-0000-4000-8000-000000000808'
const FIXED_NOW_MS = Date.parse('2026-12-17T04:30:00.000Z') // 2026-12-17 12:30:00 UTC+8

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const CJK_RE = /[\u4e00-\u9fff]/
const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/
const RGB_HSL_RE = /\b(?:rgba?|hsla?)\s*\(/i
const RAW_TAILWIND_PALETTE_RE =
  /\b(?:bg|text|border|ring|from|to|via|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)\b/
const FORBIDDEN_VISIBLE_CODE_RE =
  /\b(?:UI-OP-\d+[a-z]?|O32(?:\.\d+)?|E4-\d+|I1-\d+|B-\d{3}|OPS-CHARGEBACK-CASE)\b|[（(]O\d+(?:\.\d+)?[）)]|联调原型|假数据|不展示写死假数|本地预览模拟/i

async function createSignedOpsToken(overrides?: Omit<Partial<OpsStaffSession>, 'mfaVerified'> & { readonly mfaVerified?: boolean }): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000)
  const session = {
    staffId: STAFF_INITIATOR_UUID,
    email: 'risk.ops@platform.local',
    role: 'OPS_RISK',
    mfaVerified: true,
    iat: nowSec - 60,
    exp: nowSec + 3600,
    ...overrides,
  } as unknown as OpsStaffSession
  const signingKey = resolveOpsSessionSecret({ APP_PROFILE: 'local' })
  if (!signingKey) throw new Error('expected local session signing key')
  return signOpsSession(session, signingKey)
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

function mustQuery<T extends Element>(container: ParentNode, selector: string): T {
  const el = container.querySelector<T>(selector)
  if (!el) throw new Error(`Expected selector to match element: ${selector}`)
  return el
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

describe('OPS-CHARGEBACK-CASE · 静态边界、Tokens v2、原生 <dialog> 与双语 100% 递归对称门禁', () => {
  it('① 独占目录文件完备、RSC 纯模块无 use client、零硬编码色值/100vw/冗余 dialog ARIA，且双语 JSON 100% 递归对称零内部编号泄露', () => {
    expect(existsSync(CHARGEBACK_DIR)).toBe(true)

    const expectedFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'ops-route-session.ts',
      'chargeback-case-model.ts',
      'payment-sandbox-evidence.ts',
      'chargeback-review-dialog.tsx',
      'chargeback-case-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const fileName of expectedFiles) {
      expect(existsSync(join(CHARGEBACK_DIR, fileName)), `missing ${fileName}`).toBe(true)
    }

    const rscPureFiles = ['page.tsx', 'loading.tsx', 'ops-route-session.ts', 'chargeback-case-model.ts', 'payment-sandbox-evidence.ts']
    for (const fileName of rscPureFiles) {
      const content = readFileSync(join(CHARGEBACK_DIR, fileName), 'utf8').trimStart()
      expect(content.startsWith("'use client'") || content.startsWith('"use client"'), `${fileName} must remain server/shared safe`).toBe(false)
    }

    const allFiles = readdirSync(CHARGEBACK_DIR).filter((name) => /\.(?:ts|tsx|json)$/.test(name))
    for (const fileName of allFiles) {
      const raw = readFileSync(join(CHARGEBACK_DIR, fileName), 'utf8')
      expect(raw, `${fileName} contains hardcoded hex color`).not.toMatch(HEX_COLOR_RE)
      expect(raw, `${fileName} contains hardcoded rgb/hsl`).not.toMatch(RGB_HSL_RE)
      expect(raw, `${fileName} contains raw Tailwind palette`).not.toMatch(RAW_TAILWIND_PALETTE_RE)
      expect(raw, `${fileName} contains 100vw horizontal overflow hazard`).not.toContain('100vw')
    }

    const dialogSrc = readFileSync(join(CHARGEBACK_DIR, 'chargeback-review-dialog.tsx'), 'utf8')
    expect(dialogSrc).toContain('<dialog')
    expect(dialogSrc).toContain('showModal')
    expect(dialogSrc).toContain('aria-labelledby')
    expect(dialogSrc).not.toMatch(/\brole\s*=\s*['"]dialog['"]/)
    expect(dialogSrc).not.toMatch(/\baria-modal\s*=/)

    const zhJson = JSON.parse(readFileSync(join(CHARGEBACK_DIR, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enJson = JSON.parse(readFileSync(join(CHARGEBACK_DIR, 'messages.en.json'), 'utf8')) as unknown
    const zhFlat = flattenMessages(zhJson)
    const enFlat = flattenMessages(enJson)

    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThanOrEqual(45)

    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim().length, `zh-CN empty value at ${k}`).toBeGreaterThan(0)
      expect(v, `zh-CN forbidden internal code at ${k}`).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)
    }
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim().length, `en empty value at ${k}`).toBeGreaterThan(0)
      expect(v, `en contains CJK characters at ${k}`).not.toMatch(CJK_RE)
      expect(v, `en forbidden internal code at ${k}`).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)
    }
  })

  it('② 无损 BigInt 最小货币单位格式化与解析、马来西亚时区（Asia/Kuala_Lumpur UTC+8）与 36 位 UUID 确定性脱敏', async () => {
    const model = await import('@/app/chargeback-cases/chargeback-case-model')

    expect(model.REQUIRED_CHARGEBACK_EVIDENCE_TYPES).toEqual(['proforma_invoice', 'communication_log', 'delivery_receipt'])

    // 超出 Number.MAX_SAFE_INTEGER 的大额无损 BigInt 格式化与解析（零浮点误差）
    const hugeMinor = 900_719_925_474_099_315n
    expect(model.formatMinorCurrencyAmount(hugeMinor, 'USD')).toBe('USD 9,007,199,254,740,993.15')
    expect(model.formatMinorCurrencyAmount(462080n, 'MYR')).toBe('MYR 4,620.80')
    expect(model.formatMinorCurrencyAmount(5n, 'USD')).toBe('USD 0.05')

    expect(model.parseMinorBigInt('900719925474099315')).toBe(hugeMinor)
    expect(model.parseMinorBigInt(128500)).toBe(128500n)
    expect(model.parseMinorBigInt(12.34)).toBeNull()
    expect(model.parseMinorBigInt('1e5')).toBeNull()

    expect(model.parseMajorToMinorBigInt('2500.50')).toBe(250050n)
    expect(model.parseMajorToMinorBigInt('9007199254740993.15')).toBe(hugeMinor)
    expect(model.parseMajorToMinorBigInt('-10')).toBeNull()
    expect(model.parseMajorToMinorBigInt('12.345')).toBeNull()

    // 马来西亚时区 UTC+8 精确转换
    expect(model.formatMalaysiaDateTime('2026-12-17T04:30:00.000Z')).toBe('2026-12-17 12:30:00 UTC+8')
    expect(model.formatMalaysiaDateTime('2026-12-17T18:05:09.000Z')).toBe('2026-12-18 02:05:09 UTC+8')

    // 36 位内部 UUID 检测与全量脱敏
    expect(model.containsRawUuid(`案件关联租户 ${TENANT_NEW_UUID} 待核查`)).toBe(true)
    const scrubbed = model.scrubRawUuids(`租户 ${TENANT_NEW_UUID} 由员工 ${STAFF_INITIATOR_UUID} 经办`, 'TNT')
    expect(scrubbed).not.toMatch(RAW_UUID_RE)
    expect(model.toShortEntityRef(TENANT_NEW_UUID, 'TNT')).toMatch(/^TNT-[0-9A-Z]{6}$/)
  })
})

describe('OPS-CHARGEBACK-CASE · 路由会话守卫、三项举证诊断、生命周期流转、逾期阻断、回调幂等、双人复核与沙箱回执', () => {
  let host: HTMLDivElement
  let root: Root | null = null

  async function renderNode(node: ReactNode): Promise<void> {
    if (!root) {
      root = createRoot(host)
    }
    await act(async () => {
      root?.render(h(StrictMode, null, node))
    })
    await flushUi()
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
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

  it('③ /chargeback-cases 路由 2FA 会话强制守卫（未登录或未过 MFA 重定向 /login）、OpsShell 挂载与 loading/error 边界', async () => {
    const pageMod = await import('@/app/chargeback-cases/page')
    const loadingMod = await import('@/app/chargeback-cases/loading')
    const errorMod = await import('@/app/chargeback-cases/error')

    // 未登录 -> fail-closed 重定向至 /login?next=%2Fchargeback-cases
    cookieTokenRef.value = undefined
    await expect(pageMod.default({})).rejects.toThrow('NEXT_REDIRECT:/login?next=%2Fchargeback-cases')

    // 已登录但 mfaVerified=false -> 同样重定向
    cookieTokenRef.value = await createSignedOpsToken({ mfaVerified: false })
    await expect(pageMod.default({})).rejects.toThrow('NEXT_REDIRECT:/login?next=%2Fchargeback-cases')

    // 有效 2FA 会话 -> 渲染 OpsShell 外壳与拒付专案工作台
    cookieTokenRef.value = await createSignedOpsToken({ email: 'chargeback.lead@platform.local', role: 'OPS_RISK' })
    const metaZh = await pageMod.generateMetadata()
    expect(String(metaZh.title ?? '')).toContain('拒付专案')

    const pageEl = await pageMod.default({ searchParams: Promise.resolve({}) })
    const html = renderToStaticMarkup(pageEl)
    expect(html).toContain('chargeback.lead@platform.local · OPS_RISK')
    expect(html).not.toMatch(RAW_UUID_RE)

    const loadingHtml = renderToStaticMarkup(h(loadingMod.default))
    expect(loadingHtml).toContain('data-chargeback-state="loading"')

    const resetSpy = vi.fn()
    await renderNode(h(errorMod.default, { error: new Error('network timeout'), reset: resetSpy }))
    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button')
    await act(async () => {
      retryBtn.click()
    })
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })

  it('④ 三项法定举证清单逐项齐缺诊断与动态缺项提示（中英文精准呈现“还差物流签收凭证” / "Missing delivery receipt"）', async () => {
    const model = await import('@/app/chargeback-cases/chargeback-case-model')
    const sandbox = await import('@/app/chargeback-cases/payment-sandbox-evidence')
    const zhCopy = (await import('@/app/chargeback-cases/messages.zh-CN.json')).default
    const enCopy = (await import('@/app/chargeback-cases/messages.en.json')).default

    const snapshot = sandbox.createSandboxChargebackSnapshot({ currentRole: 'OPS_RISK', nowMs: FIXED_NOW_MS })
    const firstCase = snapshot.cases[0]
    if (!firstCase) throw new Error('expected first seed case')

    // 核验首笔专案缺 delivery_receipt 时的中英文动态缺项提示
    const diagZh = model.diagnoseChargebackEvidenceChecklist(firstCase.evidenceChecklist, zhCopy)
    expect(diagZh.allReady).toBe(false)
    expect(diagZh.readyCount).toBe(2)
    expect(diagZh.missingTypes).toEqual(['delivery_receipt'])
    expect(diagZh.diagnosisText).toBe('还差物流签收凭证')

    const diagEn = model.diagnoseChargebackEvidenceChecklist(firstCase.evidenceChecklist, enCopy)
    expect(diagEn.allReady).toBe(false)
    expect(diagEn.missingTypes).toEqual(['delivery_receipt'])
    expect(diagEn.diagnosisText).toBe('Missing delivery receipt')

    // 证据未齐备时尝试直接提交机构 -> 必须拒绝并返回 evidence_incomplete 与缺失项清单
    const prematureSubmit = model.submitChargebackEvidencePackage(snapshot, {
      caseSafeKey: firstCase.safeKey,
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_RISK',
      nowMs: FIXED_NOW_MS,
    })
    expect(prematureSubmit.ok).toBe(false)
    if (!prematureSubmit.ok) {
      expect(prematureSubmit.errorCode).toBe('evidence_incomplete')
      expect(prematureSubmit.missingTypes).toEqual(['delivery_receipt'])
    }
  })

  it('⑤ 举证完整生命周期闭环（待补齐证据 -> 补齐物流签收推进至证据已齐待提交 -> 提交机构审理中 -> 机构最终裁定支持商户胜诉）', async () => {
    const sandbox = await import('@/app/chargeback-cases/payment-sandbox-evidence')
    const { ChargebackCaseWorkbench } = await import('@/app/chargeback-cases/chargeback-case-workbench')

    const initialSnapshot = sandbox.createSandboxChargebackSnapshot({
      currentRole: 'OPS_RISK',
      sandboxMode: true,
      nowMs: FIXED_NOW_MS,
    })

    await renderNode(
      h(ChargebackCaseWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        sandboxMode: true,
        initialSnapshot,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    // 初始选中第一笔专案：状态为 EVIDENCE_INCOMPLETE，展示“还差物流签收凭证”，前两项 READY、第三项 MISSING
    expect(mustQuery<HTMLElement>(host, '[data-chargeback-case-status]').getAttribute('data-chargeback-case-status')).toBe('EVIDENCE_INCOMPLETE')
    expect(mustQuery<HTMLElement>(host, '[data-evidence-diagnosis="true"]').textContent ?? '').toContain('还差物流签收凭证')
    expect(mustQuery<HTMLElement>(host, '[data-evidence-item="proforma_invoice"] [data-evidence-status]').getAttribute('data-evidence-status')).toBe('READY')
    expect(mustQuery<HTMLElement>(host, '[data-evidence-item="communication_log"] [data-evidence-status]').getAttribute('data-evidence-status')).toBe('READY')
    expect(mustQuery<HTMLElement>(host, '[data-evidence-item="delivery_receipt"] [data-evidence-status]').getAttribute('data-evidence-status')).toBe('MISSING')

    // 1. 补交缺失的物流妥投签收凭证（delivery_receipt） -> 自动推进至 EVIDENCE_READY（证据已齐待提交）
    const attachForm = mustQuery<HTMLFormElement>(host, 'form[data-chargeback-write-form="attach-evidence"]')
    await act(async () => {
      setControlValue(mustQuery<HTMLSelectElement>(attachForm, 'select[name="evidenceType"]'), 'delivery_receipt')
      setControlValue(mustQuery<HTMLInputElement>(attachForm, 'input[name="documentRef"]'), 'DHL-POD-20261217-9921')
      setControlValue(mustQuery<HTMLTextAreaElement>(attachForm, 'textarea[name="evidenceSummary"]'), '买方仓库签收盖章妥投回单与清关放行记录')
      submitForm(attachForm)
    })
    await flushUi()

    expect(mustQuery<HTMLElement>(host, '[data-evidence-item="delivery_receipt"] [data-evidence-status]').getAttribute('data-evidence-status')).toBe('READY')
    expect(mustQuery<HTMLElement>(host, '[data-chargeback-case-status]').getAttribute('data-chargeback-case-status')).toBe('EVIDENCE_READY')
    expect(mustQuery<HTMLElement>(host, '[data-evidence-diagnosis="true"]').textContent ?? '').not.toContain('还差物流签收凭证')

    // 2. 点击提交完整举证包至支付机构 -> 状态流转至 UNDER_INSTITUTION_REVIEW（支付机构已接收审理中）
    const submitBtn = mustQuery<HTMLButtonElement>(host, 'button[data-chargeback-write-action="submit-evidence"]')
    expect(submitBtn.disabled).toBe(false)
    await act(async () => {
      submitBtn.click()
    })
    await flushUi()

    expect(mustQuery<HTMLElement>(host, '[data-chargeback-case-status]').getAttribute('data-chargeback-case-status')).toBe('UNDER_INSTITUTION_REVIEW')

    // 3. 接收机构最终裁定回执（支持商户胜诉分支） -> 状态流转至 ADJUDICATED_MERCHANT_WON
    const wonBtn = mustQuery<HTMLButtonElement>(host, 'button[data-chargeback-write-action="adjudicate-won"]')
    await act(async () => {
      wonBtn.click()
    })
    await flushUi()

    expect(mustQuery<HTMLElement>(host, '[data-chargeback-case-status]').getAttribute('data-chargeback-case-status')).toBe('ADJUDICATED_MERCHANT_WON')
    expect(host.textContent ?? '').toContain('支持商户胜诉')
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('⑥ 机构最终裁定不利分支：支付机构已接收审理中 -> 裁定不利于商户（ADJUDICATED_MERCHANT_LOST）与沙箱回执留痕', async () => {
    const sandbox = await import('@/app/chargeback-cases/payment-sandbox-evidence')
    const { ChargebackCaseWorkbench } = await import('@/app/chargeback-cases/chargeback-case-workbench')

    const initialSnapshot = sandbox.createSandboxChargebackSnapshot({
      currentRole: 'OPS_RISK',
      sandboxMode: true,
      nowMs: FIXED_NOW_MS,
    })
    const secondCase = initialSnapshot.cases[1]
    if (!secondCase) throw new Error('expected second seed case')

    await renderNode(
      h(ChargebackCaseWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        sandboxMode: true,
        initialSnapshot,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    // 切换到第二笔三项证据已齐备的专案（MYR 4,620.80）
    const selectSecondBtn = mustQuery<HTMLButtonElement>(host, `button[data-select-case="${secondCase.safeKey}"]`)
    await act(async () => {
      selectSecondBtn.click()
    })
    await flushUi()

    expect(mustQuery<HTMLElement>(host, '[data-chargeback-case-status]').getAttribute('data-chargeback-case-status')).toBe('EVIDENCE_READY')

    // 提交机构 -> 审理中 -> 点击“裁定不利于商户”
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-chargeback-write-action="submit-evidence"]').click()
    })
    await flushUi()
    expect(mustQuery<HTMLElement>(host, '[data-chargeback-case-status]').getAttribute('data-chargeback-case-status')).toBe('UNDER_INSTITUTION_REVIEW')

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-chargeback-write-action="adjudicate-lost"]').click()
    })
    await flushUi()

    expect(mustQuery<HTMLElement>(host, '[data-chargeback-case-status]').getAttribute('data-chargeback-case-status')).toBe('ADJUDICATED_MERCHANT_LOST')
    expect(host.textContent ?? '').toContain('裁定不利于商户')
  })

  it('⑦ 硬性验收规则 1（超过截止时间硬拦截）：nowMs > evidenceDeadlineMs 返回 deadline_passed，界面切入只读封存态并禁用提交按钮', async () => {
    const model = await import('@/app/chargeback-cases/chargeback-case-model')
    const sandbox = await import('@/app/chargeback-cases/payment-sandbox-evidence')
    const { ChargebackCaseWorkbench } = await import('@/app/chargeback-cases/chargeback-case-workbench')

    const initialSnapshot = sandbox.createSandboxChargebackSnapshot({
      currentRole: 'OPS_RISK',
      sandboxMode: true,
      nowMs: FIXED_NOW_MS,
    })
    const readyCase = initialSnapshot.cases[1]
    const preExpiredCase = initialSnapshot.cases[2]
    if (!readyCase || !preExpiredCase) throw new Error('expected seed cases')

    // 1. 模型层直接核验：超过 evidenceDeadlineMs 1 毫秒立即拒绝并返回稳定错误码 deadline_passed
    const lateSubmitResult = model.submitChargebackEvidencePackage(initialSnapshot, {
      caseSafeKey: readyCase.safeKey,
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_RISK',
      nowMs: readyCase.evidenceDeadlineMs + 1,
    })
    expect(lateSubmitResult).toEqual({ ok: false, errorCode: 'deadline_passed' })

    const lateAttachResult = model.attachChargebackEvidenceItem(initialSnapshot, {
      caseSafeKey: preExpiredCase.safeKey,
      evidenceType: 'delivery_receipt',
      documentRef: 'FEDEX-8810',
      summary: '逾期后尝试补传签收单',
      actorStaffId: STAFF_INITIATOR_UUID,
      actorRole: 'OPS_RISK',
      nowMs: FIXED_NOW_MS,
    })
    expect(lateAttachResult).toEqual({ ok: false, errorCode: 'deadline_passed' })

    // 2. UI 层核验：初始渲染在截止期内，随后时钟推进超过截止时间后点击提交 -> 立即返回 deadline_passed，界面封存且按钮禁用
    let currentClockMs = FIXED_NOW_MS
    await renderNode(
      h(ChargebackCaseWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        sandboxMode: true,
        initialSnapshot,
        nowProvider: () => currentClockMs,
      }),
    )

    // 先切换到预先已过截止期的第三笔专案 -> 直接处于只读封存态且提交按钮禁用
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, `button[data-select-case="${preExpiredCase.safeKey}"]`).click()
    })
    await flushUi()
    expect(host.querySelector('[data-deadline-sealed-banner="true"]')).not.toBeNull()
    expect(mustQuery<HTMLButtonElement>(host, 'button[data-chargeback-write-action="submit-evidence"]').disabled).toBe(true)

    // 再切换到尚在期内的第二笔证据已齐专案 -> 初始按钮可用，随后将时钟推进至超过截止时间并点击提交
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, `button[data-select-case="${readyCase.safeKey}"]`).click()
    })
    await flushUi()

    const submitReadyBtn = mustQuery<HTMLButtonElement>(host, 'button[data-chargeback-write-action="submit-evidence"]')
    expect(submitReadyBtn.disabled).toBe(false)

    currentClockMs = readyCase.evidenceDeadlineMs + 5_000
    await act(async () => {
      submitReadyBtn.click()
    })
    await flushUi()

    expect(host.querySelector('[data-chargeback-error-code="deadline_passed"]')).not.toBeNull()
    expect(host.querySelector('[data-deadline-sealed-banner="true"]')).not.toBeNull()
    expect(mustQuery<HTMLButtonElement>(host, 'button[data-chargeback-write-action="submit-evidence"]').disabled).toBe(true)
    expect(mustQuery<HTMLElement>(host, '[data-chargeback-case-status]').getAttribute('data-chargeback-case-status')).toBe('EVIDENCE_READY')
  })

  it('⑧ 硬性验收规则 2（重复回调幂等归并）：同一外部 disputeId 重复到达绝不新建第二个专案，幂等归入原专案并累加重复回调计数', async () => {
    const model = await import('@/app/chargeback-cases/chargeback-case-model')
    const sandbox = await import('@/app/chargeback-cases/payment-sandbox-evidence')
    const { ChargebackCaseWorkbench } = await import('@/app/chargeback-cases/chargeback-case-workbench')

    const baseSnapshot = sandbox.createSandboxChargebackSnapshot({
      currentRole: 'OPS_RISK',
      sandboxMode: true,
      nowMs: FIXED_NOW_MS,
    })
    const initialCount = baseSnapshot.cases.length
    const targetCase = baseSnapshot.cases[0]
    if (!targetCase) throw new Error('expected target case')

    // 1. 模型层：同一 disputeId 连续两次重复回调（不同 externalEventId） -> 专案总数严格保持 initialCount，deduplicatedCallbackCount 升至 2
    const dup1 = model.ingestDisputeWebhookCallback(baseSnapshot, {
      ...sandbox.buildSandboxDuplicateWebhookEvent(targetCase, 1, FIXED_NOW_MS + 10_000),
      actorRole: 'OPS_RISK',
    })
    expect(dup1.ok).toBe(true)
    if (!dup1.ok) throw new Error('expected dup1 ok')
    expect(dup1.deduplicated).toBe(true)
    expect(dup1.totalCases).toBe(initialCount)
    expect(dup1.deduplicatedCallbackCount).toBe(1)

    const dup2 = model.ingestDisputeWebhookCallback(dup1.snapshot, {
      ...sandbox.buildSandboxDuplicateWebhookEvent(targetCase, 2, FIXED_NOW_MS + 20_000),
      actorRole: 'OPS_RISK',
    })
    expect(dup2.ok).toBe(true)
    if (!dup2.ok) throw new Error('expected dup2 ok')
    expect(dup2.deduplicated).toBe(true)
    expect(dup2.totalCases).toBe(initialCount)
    expect(dup2.deduplicatedCallbackCount).toBe(2)

    // 全新 disputeId 到达 -> 正常新建专案（总数 +1）
    const fresh = model.ingestDisputeWebhookCallback(dup2.snapshot, {
      disputeId: 'dp_cbk_20261217_fresh_99',
      externalEventId: 'evt_fresh_99',
      rawTenantId: TENANT_NEW_UUID,
      tenantName: 'Melaka Solar Components Sdn Bhd',
      currency: 'USD',
      amountMinor: 315000n,
      evidenceDeadlineMs: FIXED_NOW_MS + 96 * 3_600_000,
      actorRole: 'OPS_RISK',
      nowMs: FIXED_NOW_MS + 30_000,
    })
    expect(fresh.ok).toBe(true)
    if (!fresh.ok) throw new Error('expected fresh ok')
    expect(fresh.deduplicated).toBe(false)
    expect(fresh.totalCases).toBe(initialCount + 1)

    // 2. UI 层：点击重复回调幂等回放按钮两次，表格专案总数不变，幂等归并计数递增至 2 且时间线留痕
    await renderNode(
      h(ChargebackCaseWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        sandboxMode: true,
        initialSnapshot: baseSnapshot,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    expect(mustQuery<HTMLElement>(host, '[data-chargeback-total-cases]').getAttribute('data-count')).toBe(String(initialCount))
    expect(mustQuery<HTMLElement>(host, '[data-chargeback-dedup-count]').getAttribute('data-chargeback-dedup-count')).toBe('0')

    const replayBtn = mustQuery<HTMLButtonElement>(host, 'button[data-chargeback-write-action="replay-duplicate-callback"]')
    await act(async () => {
      replayBtn.click()
    })
    await flushUi()
    await act(async () => {
      replayBtn.click()
    })
    await flushUi()

    expect(mustQuery<HTMLElement>(host, '[data-chargeback-total-cases]').getAttribute('data-count')).toBe(String(initialCount))
    expect(mustQuery<HTMLElement>(host, '[data-chargeback-dedup-count]').getAttribute('data-chargeback-dedup-count')).toBe('2')
    expect(mustQuery<HTMLElement>(host, '[data-chargeback-callback-timeline="true"]').querySelectorAll('li').length).toBeGreaterThanOrEqual(3)
  })

  it('⑨ 收款限制处置发起原因校验（>=4 字）与同一员工自审拦截（self_review_forbidden）', async () => {
    const sandbox = await import('@/app/chargeback-cases/payment-sandbox-evidence')
    const { ChargebackCaseWorkbench } = await import('@/app/chargeback-cases/chargeback-case-workbench')

    const initialSnapshot = sandbox.createSandboxChargebackSnapshot({
      currentRole: 'OPS_RISK',
      sandboxMode: true,
      nowMs: FIXED_NOW_MS,
    })

    await renderNode(
      h(ChargebackCaseWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        sandboxMode: true,
        initialSnapshot,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    const payoutForm = mustQuery<HTMLFormElement>(host, 'form[data-chargeback-write-form="propose-payout-restriction"]')
    const decisionSelect = mustQuery<HTMLSelectElement>(payoutForm, 'select[name="payoutDecision"]')
    const capInput = mustQuery<HTMLInputElement>(payoutForm, 'input[name="capAmountMajor"]')
    const reasonInput = mustQuery<HTMLTextAreaElement>(payoutForm, 'textarea[name="payoutReason"]')

    // 1. 原因不足 4 字 -> reason_too_short 拦截
    await act(async () => {
      setControlValue(decisionSelect, 'CONDITIONAL_RESTORE_CAP')
      setControlValue(capInput, '1500.00')
      setControlValue(reasonInput, '恢复')
      submitForm(payoutForm)
    })
    await flushUi()
    expect(host.querySelector('[data-chargeback-error-code="reason_too_short"]')).not.toBeNull()
    expect(host.querySelector('[data-pending-payout-review="true"]')).toBeNull()

    // 2. 填写有效原因与限定恢复额度（USD 1,500.00）发起申请 -> 进入待第二人复核态，尚未生效
    await act(async () => {
      setControlValue(decisionSelect, 'CONDITIONAL_RESTORE_CAP')
      setControlValue(capInput, '1500.00')
      setControlValue(reasonInput, '历史履约率良好且已冻结争议等额保证金，建议限定每日额度有条件恢复收款')
      submitForm(payoutForm)
    })
    await flushUi()

    expect(host.querySelector('[data-pending-payout-review="true"]')).not.toBeNull()
    expect(mustQuery<HTMLElement>(host, '[data-payout-restriction-status]').getAttribute('data-payout-restriction-status')).toBe('RESTRICTED')

    // 3. 同一员工（STAFF_INITIATOR_UUID）打开原生 <dialog> 尝试自审确认 -> 立即拒绝并报 self_review_forbidden
    const openDialogBtn = mustQuery<HTMLButtonElement>(host, 'button[data-chargeback-write-action="open-payout-review-dialog"]')
    await act(async () => {
      openDialogBtn.click()
    })
    await flushUi()

    const reviewDialog = mustQuery<HTMLDialogElement>(host, 'dialog#chargeback-payout-review-dialog')
    expect(reviewDialog.open).toBe(true)
    expect(reviewDialog.getAttribute('role')).toBeNull()
    expect(reviewDialog.getAttribute('aria-modal')).toBeNull()
    expect(reviewDialog.getAttribute('aria-labelledby')).toBeTruthy()

    const dialogForm = mustQuery<HTMLFormElement>(reviewDialog, 'form[data-chargeback-write-form="confirm-payout-review"]')
    await act(async () => {
      setControlValue(mustQuery<HTMLTextAreaElement>(dialogForm, 'textarea[name="reviewComment"]'), '发起人尝试自行确认复核通过')
      submitForm(dialogForm)
    })
    await flushUi()

    expect(reviewDialog.querySelector('[data-chargeback-error-code="self_review_forbidden"]')).not.toBeNull()
    expect(reviewDialog.open).toBe(true)
    expect(mustQuery<HTMLElement>(host, '[data-payout-restriction-status]').getAttribute('data-payout-restriction-status')).toBe('RESTRICTED')
  })

  it('⑩ 收款限制双人异体复核通过原生 <dialog> 确认生效（覆盖限定额度恢复收款与维持收款限制双分支及 Escape 焦点归还）', async () => {
    const sandbox = await import('@/app/chargeback-cases/payment-sandbox-evidence')
    const { ChargebackCaseWorkbench } = await import('@/app/chargeback-cases/chargeback-case-workbench')

    const initialSnapshot = sandbox.createSandboxChargebackSnapshot({
      currentRole: 'OPS_RISK',
      sandboxMode: true,
      nowMs: FIXED_NOW_MS,
    })

    // 发起人 STAFF_INITIATOR_UUID 先在第一笔专案发起“限定额度/条件恢复收款”（USD 1,500.00）
    await renderNode(
      h(ChargebackCaseWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        sandboxMode: true,
        initialSnapshot,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    const payoutForm = mustQuery<HTMLFormElement>(host, 'form[data-chargeback-write-form="propose-payout-restriction"]')
    await act(async () => {
      setControlValue(mustQuery<HTMLSelectElement>(payoutForm, 'select[name="payoutDecision"]'), 'CONDITIONAL_RESTORE_CAP')
      setControlValue(mustQuery<HTMLInputElement>(payoutForm, 'input[name="capAmountMajor"]'), '1500.00')
      setControlValue(mustQuery<HTMLTextAreaElement>(payoutForm, 'textarea[name="payoutReason"]'), '已补足争议担保金，申请限定日收款额度恢复')
      submitForm(payoutForm)
    })
    await flushUi()

    // 切换为第二位运营人员 STAFF_REVIEWER_UUID 打开原生 <dialog>
    await renderNode(
      h(ChargebackCaseWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_REVIEWER_UUID,
        currentStaffRole: 'OPS_ADMIN',
        sandboxMode: true,
        initialSnapshot,
        nowProvider: () => FIXED_NOW_MS + 60_000,
      }),
    )

    const openBtn = mustQuery<HTMLButtonElement>(host, 'button[data-chargeback-write-action="open-payout-review-dialog"]')
    await act(async () => {
      openBtn.click()
    })
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog#chargeback-payout-review-dialog')
    expect(dialog.open).toBe(true)

    // 先验证 Escape (cancel) 关闭并精准归还焦点至触发按钮
    await act(async () => {
      const cancelEv = new Event('cancel', { cancelable: true })
      if (dialog.dispatchEvent(cancelEv) && dialog.open) {
        dialog.close()
      }
    })
    await flushUi()
    expect(dialog.open).toBe(false)
    expect(document.activeElement).toBe(openBtn)

    // 再次打开并由第二位人员填写复核意见确认生效
    await act(async () => {
      openBtn.click()
    })
    await flushUi()
    const confirmForm = mustQuery<HTMLFormElement>(dialog, 'form[data-chargeback-write-form="confirm-payout-review"]')
    await act(async () => {
      setControlValue(mustQuery<HTMLTextAreaElement>(confirmForm, 'textarea[name="reviewComment"]'), '第二人核对担保金冻结流水无误，同意按限定日额度恢复收款')
      submitForm(confirmForm)
    })
    await flushUi()

    expect(dialog.open).toBe(false)
    expect(mustQuery<HTMLElement>(host, '[data-payout-restriction-status]').getAttribute('data-payout-restriction-status')).toBe('CONDITIONALLY_RESTORED')
    expect(host.textContent ?? '').toContain('USD 1,500.00')

    // 再由第二人发起“维持收款限制”，切回第一位人员异体复核 -> 状态切回 RESTRICTED
    const maintainForm = mustQuery<HTMLFormElement>(host, 'form[data-chargeback-write-form="propose-payout-restriction"]')
    await act(async () => {
      setControlValue(mustQuery<HTMLSelectElement>(maintainForm, 'select[name="payoutDecision"]'), 'MAINTAIN_RESTRICTION')
      setControlValue(mustQuery<HTMLTextAreaElement>(maintainForm, 'textarea[name="payoutReason"]'), '上游发卡行反馈新增关联风险预警，需重新维持收款限制')
      submitForm(maintainForm)
    })
    await flushUi()

    await renderNode(
      h(ChargebackCaseWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_INITIATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        sandboxMode: true,
        initialSnapshot,
        nowProvider: () => FIXED_NOW_MS + 120_000,
      }),
    )

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-chargeback-write-action="open-payout-review-dialog"]').click()
    })
    await flushUi()
    const dialog2 = mustQuery<HTMLDialogElement>(host, 'dialog#chargeback-payout-review-dialog')
    const confirmForm2 = mustQuery<HTMLFormElement>(dialog2, 'form[data-chargeback-write-form="confirm-payout-review"]')
    await act(async () => {
      setControlValue(mustQuery<HTMLTextAreaElement>(confirmForm2, 'textarea[name="reviewComment"]'), '复核发卡行风险通报属实，确认维持收款限制')
      submitForm(confirmForm2)
    })
    await flushUi()

    expect(mustQuery<HTMLElement>(host, '[data-payout-restriction-status]').getAttribute('data-payout-restriction-status')).toBe('RESTRICTED')
  })

  it('⑪ 硬性验收规则 3（REVIEWER / OPS_READONLY 无权处理只读视图）：渲染专用只读说明横幅且全界面严格 0 可写提交控件', async () => {
    const model = await import('@/app/chargeback-cases/chargeback-case-model')
    const sandbox = await import('@/app/chargeback-cases/payment-sandbox-evidence')
    const { ChargebackCaseWorkbench } = await import('@/app/chargeback-cases/chargeback-case-workbench')

    expect(model.canRoleMutateChargebackCases('REVIEWER')).toBe(false)
    expect(model.canRoleMutateChargebackCases('OPS_READONLY')).toBe(false)
    expect(model.canRoleMutateChargebackCases('OPS_RISK')).toBe(true)

    const initialSnapshot = sandbox.createSandboxChargebackSnapshot({
      currentRole: 'REVIEWER',
      sandboxMode: true,
      nowMs: FIXED_NOW_MS,
    })
    const firstCase = initialSnapshot.cases[0]
    if (!firstCase) throw new Error('expected first case')

    // 模型层所有写操作对 REVIEWER 均返回 forbidden_readonly_role
    expect(
      model.submitChargebackEvidencePackage(initialSnapshot, {
        caseSafeKey: firstCase.safeKey,
        actorStaffId: STAFF_AUDIT_UUID,
        actorRole: 'REVIEWER',
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ ok: false, errorCode: 'forbidden_readonly_role' })

    expect(
      model.proposePayoutRestrictionReview(initialSnapshot, {
        caseSafeKey: firstCase.safeKey,
        decision: 'MAINTAIN_RESTRICTION',
        reason: '审计角色尝试发起收款限制变更',
        initiatorStaffId: STAFF_AUDIT_UUID,
        actorRole: 'REVIEWER',
        nowMs: FIXED_NOW_MS,
      }),
    ).toEqual({ ok: false, errorCode: 'forbidden_readonly_role' })

    // UI 层核验 REVIEWER 角色（中文）
    await renderNode(
      h(ChargebackCaseWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_AUDIT_UUID,
        currentStaffRole: 'REVIEWER',
        sandboxMode: true,
        initialSnapshot,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    const bannerZh = mustQuery<HTMLElement>(host, '[data-chargeback-readonly-banner="true"]')
    expect(bannerZh.textContent ?? '').toContain('当前审计角色仅具只读查阅权限，无权提交举证或变更收款限制')
    expect(host.querySelectorAll('[data-chargeback-write-action]').length).toBe(0)
    expect(host.querySelectorAll('[data-chargeback-write-form]').length).toBe(0)
    expect(host.querySelectorAll('button[type="submit"]').length).toBe(0)

    // UI 层核验 REVIEWER 角色（英文）零中文残留且同样 0 可写提交控件
    await renderNode(
      h(ChargebackCaseWorkbench, {
        locale: 'en',
        currentStaffId: STAFF_AUDIT_UUID,
        currentStaffRole: 'REVIEWER',
        sandboxMode: true,
        initialSnapshot,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    const bannerEn = mustQuery<HTMLElement>(host, '[data-chargeback-readonly-banner="true"]')
    expect((bannerEn.textContent ?? '').toLowerCase()).toContain('read-only')
    expect(host.querySelectorAll('[data-chargeback-write-action]').length).toBe(0)
    expect(host.querySelectorAll('button[type="submit"]').length).toBe(0)
    expect(host.textContent ?? '').not.toMatch(CJK_RE)
  })

  it('⑫ 支付沙箱证据回放诚实标记（“沙箱” / "Sandbox" 徽标）、桌面语义表格 + 移动卡片响应式与 min-h-11 触控目标', async () => {
    const sandbox = await import('@/app/chargeback-cases/payment-sandbox-evidence')
    const { ChargebackCaseWorkbench } = await import('@/app/chargeback-cases/chargeback-case-workbench')

    expect(sandbox.isPaymentGatewayLiveConfigured({})).toBe(false)
    expect(sandbox.isPaymentGatewayLiveConfigured({ PAYMENT_GATEWAY_LIVE_ENABLED: 'true', PAYMENT_GATEWAY_MERCHANT_ID: 'acct_live_01' })).toBe(true)

    const initialSnapshot = sandbox.createSandboxChargebackSnapshot({
      currentRole: 'OPS_RISK',
      sandboxMode: true,
      nowMs: FIXED_NOW_MS,
    })
    const secondCase = initialSnapshot.cases[1]
    if (!secondCase) throw new Error('expected second case')

    // 1. 桌面模式（1440）：提交举证 + 双人复核生效 -> 生成举证回执与收款限制回执，每张回执卡片均必须显式标注“沙箱”徽标
    await renderNode(
      h(ChargebackCaseWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_REVIEWER_UUID,
        currentStaffRole: 'OPS_RISK',
        sandboxMode: true,
        viewportMode: 'desktop',
        initialSnapshot,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    // 语义化表格包含 <caption> 与 <th scope="col">
    const table = mustQuery<HTMLTableElement>(host, 'table[data-chargeback-cases-table="true"]')
    expect(table.querySelector('caption')?.textContent?.trim().length ?? 0).toBeGreaterThan(0)
    expect(table.querySelectorAll('th[scope="col"]').length).toBeGreaterThanOrEqual(5)

    // 切换到第二笔专案：提交举证 + 复核该笔专案上预置的收款限制申请
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, `button[data-select-case="${secondCase.safeKey}"]`).click()
    })
    await flushUi()

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-chargeback-write-action="submit-evidence"]').click()
    })
    await flushUi()

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-chargeback-write-action="open-payout-review-dialog"]').click()
    })
    await flushUi()
    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog#chargeback-payout-review-dialog')
    const confirmForm = mustQuery<HTMLFormElement>(dialog, 'form[data-chargeback-write-form="confirm-payout-review"]')
    await act(async () => {
      setControlValue(mustQuery<HTMLTextAreaElement>(confirmForm, 'textarea[name="reviewComment"]'), '核对物流签收与履约记录无误，准予按限定额度恢复收款')
      submitForm(confirmForm)
    })
    await flushUi()

    expect(host.querySelector('[data-chargeback-sandbox-banner="true"]')).not.toBeNull()
    const receiptCardsZh = Array.from(host.querySelectorAll<HTMLElement>('[data-chargeback-receipt-card]'))
    expect(receiptCardsZh.length).toBeGreaterThanOrEqual(2)
    for (const card of receiptCardsZh) {
      const badge = mustQuery<HTMLElement>(card, '[data-sandbox-badge="true"]')
      expect(badge.textContent?.trim()).toBe('沙箱')
    }

    // 全部交互按钮满足 min-h-11（>=44px 触控尺寸）
    const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>('button'))
    expect(buttons.length).toBeGreaterThan(0)
    for (const btn of buttons) {
      expect(btn.className, `button "${btn.textContent?.trim()}" missing min-h-11`).toContain('min-h-11')
    }

    // 2. 切换英文 + 移动卡片模式（390）：每张沙箱回执显式标注 "Sandbox"，零中文字符、零原始 UUID、零内部编号
    await renderNode(
      h(ChargebackCaseWorkbench, {
        locale: 'en',
        currentStaffId: STAFF_REVIEWER_UUID,
        currentStaffRole: 'OPS_RISK',
        sandboxMode: true,
        viewportMode: 'mobile',
        initialSnapshot,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    expect(host.querySelector('[data-chargeback-cases-mobile="true"]')).not.toBeNull()
    const receiptCardsEn = Array.from(host.querySelectorAll<HTMLElement>('[data-chargeback-receipt-card]'))
    expect(receiptCardsEn.length).toBeGreaterThanOrEqual(2)
    for (const card of receiptCardsEn) {
      const badge = mustQuery<HTMLElement>(card, '[data-sandbox-badge="true"]')
      expect(badge.textContent?.trim()).toBe('Sandbox')
    }
    expect(host.textContent ?? '').not.toMatch(CJK_RE)
    expect(host.textContent ?? '').not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })
})
