// @vitest-environment happy-dom
// OPS-DSAR-CASE-WORKFLOW 独立验收锁测（J2-03 TDD 先红后锁再绿 · P1）：
// 1. 独占物理路径边界（apps/ops/src/app/dsar-workflow/**）、纯同构 RSC 模型与会话守卫零 'use client'、
//    Tokens v2（零硬编码 hex/rgb/hsl、零原始 Tailwind 色板、零 100vw/w-screen）、原生 <dialog>（showModal、aria-labelledby、
//    零冗余 role="dialog"/aria-modal、焦点归还）及 zh-CN/en 100% 递归对称与零内部规格/画框代号泄漏；
// 2. /dsar-workflow 专页 2FA 会话守卫（未登录 fail-closed 重定向 /login?next=%2Fdsar-workflow）、OpsShell 挂载、generateMetadata 与 loading/error 边界；
// 3. 五态降级与只读角色门禁：loading / empty / 403 forbidden / 404·501·503 not_connected 诚实降级与按筛选参数原路重试 / 500 error 重试 / REVIEWER·OPS_READONLY 只读阻断；
// 4. 数据控制者（CONTROLLER：商户账号自身数据，平台直接处置）vs 数据处理者（PROCESSOR：买家询盘/订单数据，平台锁定目标租户范围协助办理）双角色显式辨析与筛选；
// 5. 硬性验收规则 1（未核验身份或未核定目标租户范围严禁推进）：导出/更正/删除提交一律硬拦截并返回 identity_unverified 错误码（0 写请求），界面禁用执行按钮并提示先完成核验；
// 6. 30 天法定期限倒计时、临期预警（<= 5 天 due_soon）与已超期（overdue）计算与高亮；
// 7. 四类处置 ① 查阅 / 可携带导出：触发副本生成 -> 副本生成失败重试（bundle_failed）-> 副本就绪（bundle_ready）-> 原生 <dialog> 审计确认发放限时签名下载链接与完成回执；
// 8. 四类处置 ② 单一字段更正：字段名、原值摘要、更正值与核验凭据校验 -> 完成更正回执；
// 9. 四类处置 ③ 删除请求之法律保全硬阻断（legalHoldActive: true）与税务账单等法定保留例外（exempted）范围核对门禁；
// 10. 硬性验收规则 2（跨子系统删除或导出部分失败严禁标为 completed）：任一子系统失败时整体状态必须保持 partial_failure、列出失败子系统与原因、0 完成回执，并支持仅对失败子系统单独重试，全部成功后才生成最终完成回执；
// 11. 原生 <dialog> 运营审计原因 + 工单编号 + 6 位动态验证码门禁、无障碍错误聚焦与取消焦点归还；
// 12. 36 位原始 UUID 全量脱敏、1440/390 双视口零横向溢出、全交互控件 min-h-11（>=44px）与英文 en 全链路零中文残留。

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
const DSAR_WORKFLOW_DIR = join(HERE, '../src/app/dsar-workflow')

const STAFF_OPERATOR_UUID = 'a1000000-0000-4000-8000-000000000501'
const CASE_PORTABILITY_UUID = 'd1000000-0000-4000-8000-000000000101'
const CASE_ACCESS_UUID = 'd2000000-0000-4000-8000-000000000102'
const CASE_RECTIFY_UUID = 'd3000000-0000-4000-8000-000000000103'
const CASE_ERASURE_UUID = 'd4000000-0000-4000-8000-000000000104'
const CASE_HOLD_UUID = 'd5000000-0000-4000-8000-000000000105'
const TENANT_CONTROLLER_UUID = 'b1000000-0000-4000-8000-000000000201'
const TENANT_PROCESSOR_A_UUID = 'b2000000-0000-4000-8000-000000000202'
const TENANT_PROCESSOR_B_UUID = 'b3000000-0000-4000-8000-000000000203'

const FIXED_NOW_MS = Date.parse('2026-12-17T08:00:00.000Z') // 2026-12-17 16:00:00 UTC+8

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const CJK_RE = /[\u4e00-\u9fff]/
const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/
const RGB_HSL_RE = /\b(?:rgba?|hsla?)\s*\(/i
const RAW_TAILWIND_PALETTE_RE =
  /\b(?:bg|text|border|ring|from|to|via|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)\b/
const FORBIDDEN_VISIBLE_CODE_RE =
  /\b(?:UI-OP-\d+[a-z]?|O36(?:\.\d+)?|O41(?:\.\d+)?|I5(?:-\d+)?|DOT5|OPS-DSAR-CASE-WORKFLOW)\b|[（(]O\d+(?:\.\d+)?[）)]|[（(]I\d+[）)]/i

async function createSignedOpsToken(overrides?: Partial<OpsStaffSession>): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000)
  const session: OpsStaffSession = {
    staffId: STAFF_OPERATOR_UUID,
    email: 'ops.privacy@platform.local',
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

function buildSampleRawApiPayload() {
  return {
    canWrite: true,
    cases: [
      {
        caseId: CASE_PORTABILITY_UUID,
        responsibilityRole: 'CONTROLLER',
        requestKind: 'portability',
        regulation: 'GDPR',
        subjectMaskedIdentifier: 'f***@penang-luminaire.example.com',
        tenantId: TENANT_CONTROLLER_UUID,
        tenantName: 'Penang Architectural Luminaire Sdn Bhd',
        primaryDomain: 'penang-luminaire.example.com',
        submittedAt: '2026-12-05T08:00:00.000Z', // 距 12-17 已过 12 天，剩余 18 天（normal）
        verification: {
          identityVerified: false,
          identityProofRef: null,
          tenantScopeVerified: false,
          lockedTenantId: null,
        },
        legalHoldActive: false,
        statutoryExemptions: [],
        erasureScopeConfirmed: false,
        subsystems: [
          { subsystem: 'database', status: 'pending', failureReason: null, updatedAt: null },
          { subsystem: 'object_storage', status: 'pending', failureReason: null, updatedAt: null },
          { subsystem: 'log_archive', status: 'pending', failureReason: null, updatedAt: null },
          { subsystem: 'mail_queue', status: 'pending', failureReason: null, updatedAt: null },
        ],
        status: 'pending_verification',
      },
      {
        caseId: CASE_ACCESS_UUID,
        responsibilityRole: 'PROCESSOR',
        requestKind: 'access',
        regulation: 'GDPR',
        subjectMaskedIdentifier: 'buyer.m***@bavaria-import.example.de',
        tenantId: TENANT_PROCESSOR_A_UUID,
        tenantName: 'Selangor Precision CNC Machinery Export',
        primaryDomain: 'selangor-cnc.example.com',
        submittedAt: '2026-11-20T08:00:00.000Z', // 距 12-17 已过 27 天，剩余 3 天（due_soon）
        verification: {
          identityVerified: true,
          identityProofRef: `PROOF-${CASE_ACCESS_UUID}`,
          tenantScopeVerified: true,
          lockedTenantId: TENANT_PROCESSOR_A_UUID,
        },
        legalHoldActive: false,
        statutoryExemptions: [],
        erasureScopeConfirmed: false,
        subsystems: [
          { subsystem: 'database', status: 'pending', failureReason: null, updatedAt: null },
          { subsystem: 'object_storage', status: 'pending', failureReason: null, updatedAt: null },
          { subsystem: 'log_archive', status: 'pending', failureReason: null, updatedAt: null },
          { subsystem: 'mail_queue', status: 'pending', failureReason: null, updatedAt: null },
        ],
        status: 'verified_ready',
      },
      {
        caseId: CASE_RECTIFY_UUID,
        responsibilityRole: 'CONTROLLER',
        requestKind: 'rectification',
        regulation: 'PDPA',
        subjectMaskedIdentifier: 'finance***@melaka-hardware.example.my',
        tenantId: TENANT_CONTROLLER_UUID,
        tenantName: 'Melaka Marine Hardware Co',
        primaryDomain: 'melaka-hardware.example.my',
        submittedAt: '2026-12-10T08:00:00.000Z',
        verification: {
          identityVerified: true,
          identityProofRef: 'SSM-CERT-2026-8812',
          tenantScopeVerified: true,
          lockedTenantId: TENANT_CONTROLLER_UUID,
        },
        legalHoldActive: false,
        statutoryExemptions: [],
        erasureScopeConfirmed: false,
        subsystems: [],
        status: 'verified_ready',
      },
      {
        caseId: CASE_ERASURE_UUID,
        responsibilityRole: 'PROCESSOR',
        requestKind: 'erasure',
        regulation: 'GDPR',
        subjectMaskedIdentifier: 'procurement***@nordic-tools.example.se',
        tenantId: TENANT_PROCESSOR_B_UUID,
        tenantName: 'Johor Heavy Valves & Fittings Sdn Bhd',
        primaryDomain: 'johor-valves.example.com',
        submittedAt: '2026-11-13T08:00:00.000Z', // 距 12-17 已过 34 天，超期 4 天（overdue）
        verification: {
          identityVerified: true,
          identityProofRef: 'BUYER-SIGNED-REQ-7741',
          tenantScopeVerified: true,
          lockedTenantId: TENANT_PROCESSOR_B_UUID,
        },
        legalHoldActive: false,
        statutoryExemptions: [
          {
            category: 'tax_billing',
            retainedScope: '跨境商业发票与法定税务台账（保留 7 年）',
            legalBasis: 'GDPR Art. 17(3)(b) / 马来西亚税务法定保存义务',
          },
        ],
        erasureScopeConfirmed: false,
        subsystems: [
          { subsystem: 'database', status: 'pending', failureReason: null, updatedAt: null },
          { subsystem: 'object_storage', status: 'pending', failureReason: null, updatedAt: null },
          { subsystem: 'log_archive', status: 'pending', failureReason: null, updatedAt: null },
          { subsystem: 'mail_queue', status: 'pending', failureReason: null, updatedAt: null },
        ],
        status: 'verified_ready',
      },
      {
        caseId: CASE_HOLD_UUID,
        responsibilityRole: 'PROCESSOR',
        requestKind: 'erasure',
        regulation: 'CCPA',
        subjectMaskedIdentifier: 'claims***@pacific-retail.example.us',
        tenantId: TENANT_PROCESSOR_B_UUID,
        tenantName: 'Johor Heavy Valves & Fittings Sdn Bhd',
        primaryDomain: 'johor-valves.example.com',
        submittedAt: '2026-12-01T08:00:00.000Z',
        verification: {
          identityVerified: true,
          identityProofRef: 'CCPA-AUTH-9910',
          tenantScopeVerified: true,
          lockedTenantId: TENANT_PROCESSOR_B_UUID,
        },
        legalHoldActive: true,
        legalHoldRef: 'LH-2026-0912',
        legalHoldReason: `涉诉海运货损争议保全令生效中（关联内部单号 ${CASE_HOLD_UUID}）`,
        statutoryExemptions: [
          {
            category: 'dispute_evidence',
            retainedScope: '争议订单沟通往来与报价附件全量冻结',
            legalBasis: '司法证据保全义务优先于删除请求',
          },
        ],
        erasureScopeConfirmed: false,
        subsystems: [
          { subsystem: 'database', status: 'exempted', failureReason: null, updatedAt: null },
          { subsystem: 'object_storage', status: 'exempted', failureReason: null, updatedAt: null },
          { subsystem: 'log_archive', status: 'exempted', failureReason: null, updatedAt: null },
          { subsystem: 'mail_queue', status: 'exempted', failureReason: null, updatedAt: null },
        ],
        status: 'blocked_legal_hold',
      },
    ],
  }
}

describe('OPS-DSAR-CASE-WORKFLOW · 路径边界、Tokens v2、双语卫生与 2FA 路由守卫', () => {
  it('① 独占路径文件完备、服务端模块零 use client、零硬编码色值、原生 <dialog> 规范且 zh-CN/en 100% 递归对称零内部代号泄漏', () => {
    expect(existsSync(DSAR_WORKFLOW_DIR)).toBe(true)

    const expectedFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'ops-route-session.ts',
      'dsar-workflow-model.ts',
      'dsar-workflow-workbench.tsx',
      'dsar-action-dialog.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    const actualFiles = readdirSync(DSAR_WORKFLOW_DIR)
    for (const fileName of expectedFiles) {
      expect(actualFiles, `缺少文件 ${fileName}`).toContain(fileName)
    }

    for (const serverFile of ['ops-route-session.ts', 'dsar-workflow-model.ts', 'page.tsx', 'loading.tsx']) {
      const src = readFileSync(join(DSAR_WORKFLOW_DIR, serverFile), 'utf8').trimStart()
      expect(src.startsWith("'use client'") || src.startsWith('"use client"'), `${serverFile} 禁止声明 use client`).toBe(false)
    }

    const dialogSrc = readFileSync(join(DSAR_WORKFLOW_DIR, 'dsar-action-dialog.tsx'), 'utf8')
    expect(dialogSrc).toContain('<dialog')
    expect(dialogSrc).toContain('showModal')
    expect(dialogSrc).toContain('aria-labelledby')
    expect(dialogSrc).not.toContain('role="dialog"')
    expect(dialogSrc).not.toContain('aria-modal')

    for (const fileName of actualFiles) {
      const content = readFileSync(join(DSAR_WORKFLOW_DIR, fileName), 'utf8')
      expect(content, `${fileName} 禁止硬编码 hex 色值`).not.toMatch(HEX_COLOR_RE)
      expect(content, `${fileName} 禁止硬编码 rgb()/hsl() 色值`).not.toMatch(RGB_HSL_RE)
      expect(content, `${fileName} 禁止原始 Tailwind 色板类`).not.toMatch(RAW_TAILWIND_PALETTE_RE)
      expect(content, `${fileName} 禁止使用易致横向溢出的 100vw 或 w-screen`).not.toMatch(/\b(?:100vw|w-screen)\b/)
    }

    const zhRaw = JSON.parse(readFileSync(join(DSAR_WORKFLOW_DIR, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enRaw = JSON.parse(readFileSync(join(DSAR_WORKFLOW_DIR, 'messages.en.json'), 'utf8')) as unknown
    const zhFlat = flattenMessages(zhRaw)
    const enFlat = flattenMessages(enRaw)

    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThanOrEqual(45)

    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim().length, `zh-CN 键 ${key} 不能为空`).toBeGreaterThan(0)
      expect(val, `zh-CN 键 ${key} 禁止泄露内部规格或画框代号`).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)
    }
    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim().length, `en 键 ${key} 不能为空`).toBeGreaterThan(0)
      expect(val, `en 键 ${key} 禁止残留中文字符`).not.toMatch(CJK_RE)
      expect(val, `en 键 ${key} 禁止泄露内部规格或画框代号`).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)
    }
  })

  it('② /dsar-workflow 服务端专页强制校验 2FA ops_session Cookie，挂载 OpsShell、generateMetadata 及 loading/error 边界', async () => {
    cookieTokenRef.value = undefined
    redirectMock.mockClear()
    const pageMod = await import('@/app/dsar-workflow/page')
    const loadingMod = await import('@/app/dsar-workflow/loading')
    const errorMod = await import('@/app/dsar-workflow/error')

    await expect(pageMod.default({})).rejects.toThrow('NEXT_REDIRECT:/login?next=%2Fdsar-workflow')

    localeRef.value = 'zh-CN'
    const zhMeta = await pageMod.generateMetadata()
    expect(typeof zhMeta.title === 'string' && zhMeta.title.trim().length > 0).toBe(true)

    localeRef.value = 'en'
    const enMeta = await pageMod.generateMetadata()
    expect(typeof enMeta.title === 'string' && enMeta.title.trim().length > 0).toBe(true)
    expect(String(enMeta.title)).not.toMatch(CJK_RE)
    expect(String(enMeta.title)).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)

    cookieTokenRef.value = await createSignedOpsToken()
    localeRef.value = 'zh-CN'
    const pageElement = await pageMod.default({})
    const ssrHtml = renderToStaticMarkup(pageElement)
    expect(ssrHtml).toContain('id="main"')
    expect(ssrHtml).not.toMatch(RAW_UUID_RE)
    expect(ssrHtml).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)

    const loadingHtml = renderToStaticMarkup(h(loadingMod.default))
    expect(loadingHtml).toContain('data-dsar-state="loading"')
    expect(loadingHtml).toContain('aria-busy="true"')

    const resetSpy = vi.fn()
    const host = document.createElement('div')
    document.body.append(host)
    const errRoot = createRoot(host)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    try {
      await act(async () => {
        errRoot.render(h(errorMod.default, { error: new Error('dsar boundary failure'), reset: resetSpy }))
      })
      expect(host.querySelector('[role="alert"]')).not.toBeNull()
      const retryBtn = mustQuery<HTMLButtonElement>(host, 'button')
      expect(retryBtn.className).toContain('min-h-11')
      await act(async () => {
        retryBtn.click()
      })
      expect(resetSpy).toHaveBeenCalledTimes(1)
    } finally {
      await act(async () => errRoot.unmount())
      host.remove()
      vi.unstubAllGlobals()
    }
  })
})

describe('OPS-DSAR-CASE-WORKFLOW · 双角色辨析、身份核验硬门禁、四类处置与部分失败容错', () => {
  let host: HTMLDivElement
  let root: Root

  async function renderNode(node: ReactNode): Promise<void> {
    await act(async () => {
      root.render(h(StrictMode, null, node))
    })
    await flushUi()
  }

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
    vi.restoreAllMocks()
  })

  it('③ 完整覆盖五态（empty / 403 forbidden / 404·501·503 not_connected / 500 error 按原筛选参数重试）与 REVIEWER 只读权限阻断', async () => {
    const model = await import('@/app/dsar-workflow/dsar-workflow-model')
    const { DsarWorkflowWorkbench } = await import('@/app/dsar-workflow/dsar-workflow-workbench')

    expect(model.classifyDsarHttpFailure(401)).toBe('forbidden')
    expect(model.classifyDsarHttpFailure(403)).toBe('forbidden')
    expect(model.classifyDsarHttpFailure(404)).toBe('not_connected')
    expect(model.classifyDsarHttpFailure(501)).toBe('not_connected')
    expect(model.classifyDsarHttpFailure(503)).toBe('not_connected')
    expect(model.classifyDsarHttpFailure(500)).toBe('error')

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'Not Implemented' }), { status: 501 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'Internal Error' }), { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ canWrite: true, cases: [] }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await renderNode(
      h(DsarWorkflowWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_OPERATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        autoFetchOnMount: true,
        initialFilters: { role: 'PROCESSOR', kind: 'erasure', keyword: 'johor' },
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    expect(host.querySelector('[data-dsar-state="not_connected"]')).not.toBeNull()
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('role=PROCESSOR')
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('kind=erasure')
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('q=johor')

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-dsar-action="retry"]').click()
    })
    await flushUi()
    expect(host.querySelector('[data-dsar-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(String(fetchMock.mock.calls[0]?.[0]))

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-dsar-action="retry"]').click()
    })
    await flushUi()
    expect(host.querySelector('[data-dsar-state="empty"]')).not.toBeNull()

    await renderNode(
      h(DsarWorkflowWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_OPERATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        viewState: 'forbidden',
        nowProvider: () => FIXED_NOW_MS,
      }),
    )
    expect(host.querySelector('[data-dsar-state="forbidden"]')).not.toBeNull()

    // REVIEWER / OPS_READONLY 只读阻断：展示只读提示且不暴露任何高危写入口
    const parsed = model.parseDsarWorkflowSnapshotPayload(buildSampleRawApiPayload(), { currentRole: 'REVIEWER' })
    if (!parsed.ok) throw new Error('expected valid payload')
    await renderNode(
      h(DsarWorkflowWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_OPERATOR_UUID,
        currentStaffRole: 'REVIEWER',
        initialSnapshot: parsed.snapshot,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )
    expect(host.querySelector('[data-dsar-readonly-banner="true"]')).not.toBeNull()
    expect(host.querySelectorAll('button[data-dsar-primary-execute="true"]').length).toBe(0)
  })

  it('④ 显式区分平台作为控制者（CONTROLLER）与平台作为处理者（PROCESSOR）双责任角色并支持按角色/请求类型筛选', async () => {
    const model = await import('@/app/dsar-workflow/dsar-workflow-model')
    const { DsarWorkflowWorkbench } = await import('@/app/dsar-workflow/dsar-workflow-workbench')
    const parsed = model.parseDsarWorkflowSnapshotPayload(buildSampleRawApiPayload())
    if (!parsed.ok) throw new Error('expected valid payload')

    await renderNode(
      h(DsarWorkflowWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_OPERATOR_UUID,
        currentStaffRole: 'OPS_SUPER_ADMIN',
        initialSnapshot: parsed.snapshot,
        viewportMode: 'desktop',
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    // 首条默认选中 CONTROLLER 专案
    expect(host.querySelector('[data-dsar-role-badge="CONTROLLER"]')).not.toBeNull()
    expect(host.querySelector('[data-dsar-role-explainer="CONTROLLER"]')).not.toBeNull()

    // 切换到 PROCESSOR 专案（买家询盘/订单数据，锁定目标商户租户范围协助办理）
    const processorCase = parsed.snapshot.cases.find((c) => c.responsibilityRole === 'PROCESSOR')
    if (!processorCase) throw new Error('expected processor case')
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, `button[data-dsar-select-case="${processorCase.caseRef}"]`).click()
    })
    await flushUi()

    const activeSection = mustQuery<HTMLElement>(host, `section[data-dsar-active-case="${processorCase.caseRef}"]`)
    expect(activeSection.querySelector('[data-dsar-role-badge="PROCESSOR"]')).not.toBeNull()
    expect(activeSection.querySelector('[data-dsar-role-explainer="PROCESSOR"]')).not.toBeNull()
    expect(activeSection.textContent).toContain(processorCase.tenantName)

    // 角色筛选仅保留 PROCESSOR
    await act(async () => {
      setControlValue(mustQuery<HTMLSelectElement>(host, 'select[name="roleFilter"]'), 'PROCESSOR')
      submitForm(mustQuery<HTMLFormElement>(host, 'form[data-dsar-filter-form="true"]'))
    })
    await flushUi()
    const visibleRows = host.querySelectorAll('tr[data-dsar-case-row]')
    expect(visibleRows.length).toBe(3)
  })

  it('⑤ 硬性验收规则 1：身份或目标租户范围未核验时所有导出/更正/删除提交硬拦截并返回 identity_unverified（0 写请求），核验通过后才解锁', async () => {
    const model = await import('@/app/dsar-workflow/dsar-workflow-model')
    const { DsarWorkflowWorkbench } = await import('@/app/dsar-workflow/dsar-workflow-workbench')
    const parsed = model.parseDsarWorkflowSnapshotPayload(buildSampleRawApiPayload())
    if (!parsed.ok) throw new Error('expected valid payload')

    const unverifiedCase = parsed.snapshot.cases[0]
    if (!unverifiedCase) throw new Error('expected first case')

    // 模型层硬门禁校验：导出 / 签名链接 / 更正 / 删除全部返回 identity_unverified
    const validAudit = {
      ticketRef: 'DSAR-2026-1001',
      auditReason: '已完成商户主体授权函人工复核并归档',
      totpCode: '246810',
      fieldName: 'contact_email',
      previousValueSummary: 'old@example.com',
      correctedValue: 'new@example.com',
      verificationEvidence: 'EV-001',
    }
    expect(model.evaluateDsarVerificationGate(unverifiedCase)).toMatchObject({
      allowed: false,
      errorCode: 'identity_unverified',
    })
    for (const action of ['generate_bundle', 'deliver_signed_link', 'rectify_field', 'execute_erasure'] as const) {
      const check = model.preflightDsarWriteAction(unverifiedCase, action, validAudit, true)
      expect(check).toEqual({ ok: false, errorCode: 'identity_unverified' })
    }

    // 处理者（PROCESSOR）专案若租户范围未核定（tenantScopeVerified=false），即使身份已核实同样返回 identity_unverified
    const processorUnscoped = {
      ...unverifiedCase,
      responsibilityRole: 'PROCESSOR' as const,
      verification: {
        identityVerified: true,
        identityProofRef: 'ID-PROOF-88',
        tenantScopeVerified: false,
        lockedTenantRef: null,
      },
    }
    expect(model.evaluateDsarVerificationGate(processorUnscoped)).toMatchObject({
      allowed: false,
      errorCode: 'identity_unverified',
      missingTenantScope: true,
    })

    // UI 层：未核验时展示 identity_unverified 横幅、执行按钮处于 disabled，且 0 写请求发出
    const writeFetchSpy = vi.fn()
    const gateErrorSpy = vi.fn()
    vi.stubGlobal('fetch', writeFetchSpy)

    await renderNode(
      h(DsarWorkflowWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_OPERATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialSnapshot: parsed.snapshot,
        onGateError: gateErrorSpy,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    expect(host.querySelector('[data-dsar-gate-banner="identity_unverified"]')).not.toBeNull()
    const primaryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-dsar-primary-execute="true"]')
    expect(primaryBtn.disabled).toBe(true)
    expect(writeFetchSpy).not.toHaveBeenCalled()

    // 仅勾选身份但未勾选租户范围就保存核验 -> 仍保持 identity_unverified 且提示错误，0 写请求
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(host, 'input[name="identityProofRef"]'), 'AUTH-DOC-20261217')
      mustQuery<HTMLInputElement>(host, 'input[name="identityVerified"]').click()
      mustQuery<HTMLButtonElement>(host, 'button[data-dsar-action="save-verification"]').click()
    })
    await flushUi()
    expect(gateErrorSpy).toHaveBeenCalledWith('identity_unverified')
    expect(host.querySelector('[data-dsar-error-code="identity_unverified"]')).not.toBeNull()
    expect(mustQuery<HTMLButtonElement>(host, 'button[data-dsar-primary-execute="true"]').disabled).toBe(true)
    expect(writeFetchSpy).not.toHaveBeenCalled()

    // 完成身份 + 租户范围双重核验后保存 -> 解锁执行按钮
    await act(async () => {
      mustQuery<HTMLInputElement>(host, 'input[name="tenantScopeVerified"]').click()
      mustQuery<HTMLButtonElement>(host, 'button[data-dsar-action="save-verification"]').click()
    })
    await flushUi()
    expect(host.querySelector('[data-dsar-gate-banner="verified"]')).not.toBeNull()
    expect(mustQuery<HTMLButtonElement>(host, 'button[data-dsar-primary-execute="true"]').disabled).toBe(false)
    expect(writeFetchSpy).not.toHaveBeenCalled()
  })

  it('⑥ 精确计算 30 天法定答复期限倒计时、临期预警（<= 5 天 due_soon）与已超期（overdue）高亮', async () => {
    const model = await import('@/app/dsar-workflow/dsar-workflow-model')
    const { DsarWorkflowWorkbench } = await import('@/app/dsar-workflow/dsar-workflow-workbench')
    const parsed = model.parseDsarWorkflowSnapshotPayload(buildSampleRawApiPayload())
    if (!parsed.ok) throw new Error('expected valid payload')

    const [normalCase, dueSoonCase, , overdueCase] = parsed.snapshot.cases
    if (!normalCase || !dueSoonCase || !overdueCase) throw new Error('expected sample cases')

    const normalSla = model.computeDsarStatutoryCountdown(normalCase, FIXED_NOW_MS)
    expect(normalSla.urgency).toBe('normal')
    expect(normalSla.remainingDays).toBe(18)
    expect(normalSla.overdueDays).toBe(0)
    expect(normalSla.deadlineUtc8).toContain('UTC+8')

    const dueSoonSla = model.computeDsarStatutoryCountdown(dueSoonCase, FIXED_NOW_MS)
    expect(dueSoonSla.urgency).toBe('due_soon')
    expect(dueSoonSla.remainingDays).toBe(3)
    expect(dueSoonSla.overdueDays).toBe(0)

    const overdueSla = model.computeDsarStatutoryCountdown(overdueCase, FIXED_NOW_MS)
    expect(overdueSla.urgency).toBe('overdue')
    expect(overdueSla.remainingDays).toBe(0)
    expect(overdueSla.overdueDays).toBe(4)

    await renderNode(
      h(DsarWorkflowWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_OPERATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialSnapshot: parsed.snapshot,
        viewportMode: 'desktop',
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    expect(host.querySelector(`[data-dsar-sla-case="${normalCase.caseRef}"][data-dsar-sla-urgency="normal"]`)).not.toBeNull()
    expect(host.querySelector(`[data-dsar-sla-case="${dueSoonCase.caseRef}"][data-dsar-sla-urgency="due_soon"]`)).not.toBeNull()
    expect(host.querySelector(`[data-dsar-sla-case="${overdueCase.caseRef}"][data-dsar-sla-urgency="overdue"]`)).not.toBeNull()
  })

  it('⑦ 四类处置 ① 查阅 / 可携带导出：副本生成失败可重试 -> 副本就绪 -> 原生 <dialog> 审计确认后发放受限限时签名链接', async () => {
    const model = await import('@/app/dsar-workflow/dsar-workflow-model')
    const { DsarWorkflowWorkbench } = await import('@/app/dsar-workflow/dsar-workflow-workbench')
    const parsed = model.parseDsarWorkflowSnapshotPayload(buildSampleRawApiPayload())
    if (!parsed.ok) throw new Error('expected valid payload')

    const accessCase = parsed.snapshot.cases[1]
    if (!accessCase) throw new Error('expected verified access case')

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            bundleSucceeded: false,
            bundleFailureReason: '对象存储快照归档读取超时，请重试',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            bundleSucceeded: true,
            bundleRef: 'BDL-20261217-8821',
            format: 'JSON_ZIP',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            signedDownloadUrl: 'https://downloads.platform.example/dsar-signed/BDL-20261217-8821?sig=limited24h',
            expiresInHours: 24,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
    vi.stubGlobal('fetch', fetchMock)

    await renderNode(
      h(DsarWorkflowWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_OPERATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialSnapshot: parsed.snapshot,
        viewportMode: 'desktop',
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, `button[data-dsar-select-case="${accessCase.caseRef}"]`).click()
    })
    await flushUi()

    // 1. 首次触发副本生成 -> 后端返回失败 -> 进入 bundle_failed 且绝不标为 completed
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-dsar-action="open-generate-bundle"]').click()
    })
    await flushUi()

    const genDialog = mustQuery<HTMLDialogElement>(host, 'dialog[data-dsar-dialog="generate_bundle"][open]')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(genDialog, 'input[name="ticketRef"]'), 'DSAR-TKT-2001')
      setControlValue(mustQuery<HTMLTextAreaElement>(genDialog, 'textarea[name="auditReason"]'), '买家身份与租户询盘范围已核对，发起数据查阅副本打包')
      setControlValue(mustQuery<HTMLInputElement>(genDialog, 'input[name="totpCode"]'), '246810')
      submitForm(mustQuery<HTMLFormElement>(genDialog, 'form[data-dsar-dialog-form="true"]'))
    })
    await flushUi()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`/api/ops/dsar/cases/${accessCase.caseRef}/export-bundle`)
    expect(host.querySelector('[data-dsar-case-status="bundle_failed"]')).not.toBeNull()
    expect(host.querySelector('[data-dsar-bundle-failed="true"]')).not.toBeNull()
    expect(host.querySelector('[data-dsar-completion-receipt]')).toBeNull()

    // 2. 重试副本生成 -> 成功后进入 bundle_ready（等待签名链接交付，仍未 completed）
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-dsar-action="open-generate-bundle"]').click()
    })
    await flushUi()

    const retryDialog = mustQuery<HTMLDialogElement>(host, 'dialog[data-dsar-dialog="generate_bundle"][open]')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(retryDialog, 'input[name="ticketRef"]'), 'DSAR-TKT-2001')
      setControlValue(mustQuery<HTMLTextAreaElement>(retryDialog, 'textarea[name="auditReason"]'), '对象存储恢复正常，重新触发买家查阅数据副本生成')
      setControlValue(mustQuery<HTMLInputElement>(retryDialog, 'input[name="totpCode"]'), '135790')
      submitForm(mustQuery<HTMLFormElement>(retryDialog, 'form[data-dsar-dialog-form="true"]'))
    })
    await flushUi()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(host.querySelector('[data-dsar-case-status="bundle_ready"]')).not.toBeNull()
    expect(host.querySelector('[data-dsar-bundle-ready="true"]')).not.toBeNull()
    expect(host.querySelector('[data-dsar-completion-receipt]')).toBeNull()

    // 3. 原生 <dialog> 二次确认 + 必填工单原因发放受限限时签名链接 -> 进入 completed 并展示过期时间与回执
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-dsar-action="open-signed-link"]').click()
    })
    await flushUi()

    const linkDialog = mustQuery<HTMLDialogElement>(host, 'dialog[data-dsar-dialog="deliver_signed_link"][open]')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(linkDialog, 'input[name="ticketRef"]'), 'DSAR-TKT-2001')
      setControlValue(mustQuery<HTMLTextAreaElement>(linkDialog, 'textarea[name="auditReason"]'), '经二次核验向请求人受限邮箱发放 24 小时限时签名下载链接')
      setControlValue(mustQuery<HTMLInputElement>(linkDialog, 'input[name="totpCode"]'), '864209')
      submitForm(mustQuery<HTMLFormElement>(linkDialog, 'form[data-dsar-dialog-form="true"]'))
    })
    await flushUi()

    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(String(fetchMock.mock.calls[2]?.[0])).toBe(`/api/ops/dsar/cases/${accessCase.caseRef}/signed-link`)
    expect(host.querySelector('[data-dsar-case-status="completed"]')).not.toBeNull()
    const signedLinkPanel = mustQuery<HTMLElement>(host, '[data-dsar-signed-link-ready="true"]')
    expect(signedLinkPanel.textContent).toContain('UTC+8')
    expect(host.querySelector('[data-dsar-completion-receipt]')).not.toBeNull()
  })

  it('⑧ 四类处置 ② 单一字段更正：校验字段名、原值摘要、更正值与核验凭据并生成正式更正回执', async () => {
    const model = await import('@/app/dsar-workflow/dsar-workflow-model')
    const { DsarWorkflowWorkbench } = await import('@/app/dsar-workflow/dsar-workflow-workbench')
    const parsed = model.parseDsarWorkflowSnapshotPayload(buildSampleRawApiPayload())
    if (!parsed.ok) throw new Error('expected valid payload')

    const rectifyCase = parsed.snapshot.cases[2]
    if (!rectifyCase) throw new Error('expected rectification case')

    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    await renderNode(
      h(DsarWorkflowWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_OPERATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialSnapshot: parsed.snapshot,
        viewportMode: 'desktop',
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, `button[data-dsar-select-case="${rectifyCase.caseRef}"]`).click()
    })
    await flushUi()

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-dsar-action="open-rectify"]').click()
    })
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog[data-dsar-dialog="rectify_field"][open]')
    const fieldNameInput = mustQuery<HTMLInputElement>(dialog, 'input[name="fieldName"]')

    // 空白提交 -> 拦截并聚焦首个缺失字段 fieldName，0 写请求
    await act(async () => {
      submitForm(mustQuery<HTMLFormElement>(dialog, 'form[data-dsar-dialog-form="true"]'))
    })
    await flushUi()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(fieldNameInput.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(fieldNameInput)

    // 填写完整更正四要素与审计三要素 -> 提交成功并展示更正回执
    await act(async () => {
      setControlValue(fieldNameInput, 'company_tax_registration_no')
      setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="previousValueSummary"]'), 'MY-OLD-0091')
      setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="correctedValue"]'), 'MY-NEW-8821')
      setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="verificationEvidence"]'), 'SSM 注册变更证明书 #2026-8821')
      setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="ticketRef"]'), 'DSAR-TKT-3005')
      setControlValue(mustQuery<HTMLTextAreaElement>(dialog, 'textarea[name="auditReason"]'), '核对马来西亚公司委员会变更登记件无误，准予更正单一税号字段')
      setControlValue(mustQuery<HTMLInputElement>(dialog, 'input[name="totpCode"]'), '654321')
      submitForm(mustQuery<HTMLFormElement>(dialog, 'form[data-dsar-dialog-form="true"]'))
    })
    await flushUi()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`/api/ops/dsar/cases/${rectifyCase.caseRef}/rectify`)
    expect(host.querySelector('[data-dsar-case-status="completed"]')).not.toBeNull()
    const receiptEl = mustQuery<HTMLElement>(host, '[data-dsar-rectification-receipt]')
    expect(receiptEl.textContent).toContain('company_tax_registration_no')
    expect(receiptEl.textContent).toContain('MY-OLD-0091')
    expect(receiptEl.textContent).toContain('MY-NEW-8821')
    expect(receiptEl.textContent).toContain('SSM 注册变更证明书 #2026-8821')
  })

  it('⑨ 四类处置 ③ 删除请求：法律保全（legalHoldActive: true）硬阻断删除并说明原因，常规删除强制核对税务账单等法定保留例外', async () => {
    const model = await import('@/app/dsar-workflow/dsar-workflow-model')
    const { DsarWorkflowWorkbench } = await import('@/app/dsar-workflow/dsar-workflow-workbench')
    const parsed = model.parseDsarWorkflowSnapshotPayload(buildSampleRawApiPayload())
    if (!parsed.ok) throw new Error('expected valid payload')

    const normalErasureCase = parsed.snapshot.cases[3]
    const legalHoldCase = parsed.snapshot.cases[4]
    if (!normalErasureCase || !legalHoldCase) throw new Error('expected erasure cases')

    // 模型层：处于法律保全的记录任何删除请求必须硬阻断返回 legal_hold_blocked
    const holdCheck = model.preflightDsarWriteAction(
      legalHoldCase,
      'execute_erasure',
      { ticketRef: 'DSAR-TKT-901', auditReason: '尝试执行删除但存在保全令', totpCode: '246810' },
      true,
    )
    expect(holdCheck).toEqual({ ok: false, errorCode: 'legal_hold_blocked' })

    const writeFetchSpy = vi.fn()
    vi.stubGlobal('fetch', writeFetchSpy)

    await renderNode(
      h(DsarWorkflowWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_OPERATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialSnapshot: parsed.snapshot,
        viewportMode: 'desktop',
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    // 1. 切换至法律保全专案 -> 展示法律保全阻断横幅与原因（且其中原始 UUID 已脱敏），删除按钮硬禁用
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, `button[data-dsar-select-case="${legalHoldCase.caseRef}"]`).click()
    })
    await flushUi()

    const holdBanner = mustQuery<HTMLElement>(host, '[data-dsar-legal-hold-banner="true"]')
    expect(holdBanner.textContent).toContain('LH-2026-0912')
    expect(holdBanner.textContent).not.toMatch(RAW_UUID_RE)
    expect(mustQuery<HTMLButtonElement>(host, 'button[data-dsar-action="open-erasure"]').disabled).toBe(true)
    expect(writeFetchSpy).not.toHaveBeenCalled()

    // 2. 切换至含税务账单法定保留例外的删除专案 -> 显式列出 tax_billing 豁免原因，未勾选范围确认前禁用执行按钮
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, `button[data-dsar-select-case="${normalErasureCase.caseRef}"]`).click()
    })
    await flushUi()

    expect(host.querySelector('[data-dsar-exemption-item="tax_billing"]')).not.toBeNull()
    const erasureBtn = mustQuery<HTMLButtonElement>(host, 'button[data-dsar-action="open-erasure"]')
    expect(erasureBtn.disabled).toBe(true)

    await act(async () => {
      mustQuery<HTMLInputElement>(host, 'input[name="erasureScopeConfirmed"]').click()
    })
    await flushUi()
    expect(mustQuery<HTMLButtonElement>(host, 'button[data-dsar-action="open-erasure"]').disabled).toBe(false)
  })

  it('⑩ 硬性验收规则 2：跨子系统删除或导出部分失败时严禁标为 completed，必须保持 partial_failure、列出失败子系统并支持仅对失败子系统单独重试', async () => {
    const model = await import('@/app/dsar-workflow/dsar-workflow-model')
    const { DsarWorkflowWorkbench } = await import('@/app/dsar-workflow/dsar-workflow-workbench')
    const parsed = model.parseDsarWorkflowSnapshotPayload(buildSampleRawApiPayload())
    if (!parsed.ok) throw new Error('expected valid payload')

    // 模型层导出跨子系统部分失败断言：任一子系统失败时严禁标为 completed 或 bundle_ready
    const accessCase = parsed.snapshot.cases[1]
    if (!accessCase) throw new Error('expected access case')
    const partialExport = model.reconcileDsarExportOutcome(accessCase, {
      bundleSucceeded: true,
      bundleRef: 'BDL-PARTIAL-01',
      subsystems: [
        { subsystem: 'database', status: 'succeeded', failureReason: null },
        { subsystem: 'object_storage', status: 'failed', failureReason: '对象分片校验不一致' },
        { subsystem: 'log_archive', status: 'succeeded', failureReason: null },
        { subsystem: 'mail_queue', status: 'succeeded', failureReason: null },
      ],
      nowMs: FIXED_NOW_MS,
    })
    expect(partialExport.status).toBe('partial_failure')
    expect(partialExport.status).not.toBe('completed')
    expect(partialExport.completionReceiptRef).toBeNull()
    expect(model.getFailedSubsystemCodes(partialExport)).toEqual(['object_storage'])

    // UI 全链路测试跨子系统删除：首次 2 成功 + 2 失败 -> 第一次仅重试 2 个失败子系统（1 成功 + 1 仍失败）-> 第二次仅重试剩余 1 个失败子系统 -> 全部成功后 completed
    const erasureCase = parsed.snapshot.cases[3]
    if (!erasureCase) throw new Error('expected erasure case')

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            subsystems: [
              { subsystem: 'database', status: 'succeeded', failureReason: null },
              { subsystem: 'object_storage', status: 'succeeded', failureReason: null },
              { subsystem: 'log_archive', status: 'failed', failureReason: '归档冷存储索引锁超时' },
              { subsystem: 'mail_queue', status: 'failed', failureReason: '邮件投递历史队列节点瞬断' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            subsystems: [
              { subsystem: 'log_archive', status: 'succeeded', failureReason: null },
              { subsystem: 'mail_queue', status: 'failed', failureReason: '邮件队列节点仍在选主恢复中' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            subsystems: [{ subsystem: 'mail_queue', status: 'succeeded', failureReason: null }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
    vi.stubGlobal('fetch', fetchMock)

    await renderNode(
      h(DsarWorkflowWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_OPERATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialSnapshot: parsed.snapshot,
        viewportMode: 'desktop',
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, `button[data-dsar-select-case="${erasureCase.caseRef}"]`).click()
    })
    await flushUi()

    await act(async () => {
      mustQuery<HTMLInputElement>(host, 'input[name="erasureScopeConfirmed"]').click()
    })
    await flushUi()

    // 1. 首次发起跨子系统删除
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-dsar-action="open-erasure"]').click()
    })
    await flushUi()

    const firstDialog = mustQuery<HTMLDialogElement>(host, 'dialog[data-dsar-dialog="execute_erasure"][open]')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(firstDialog, 'input[name="ticketRef"]'), 'DSAR-ERA-4001')
      setControlValue(
        mustQuery<HTMLTextAreaElement>(firstDialog, 'textarea[name="auditReason"]'),
        '已核对税务发票法定保留豁免范围，执行买家关联数据跨子系统擦除',
      )
      setControlValue(mustQuery<HTMLInputElement>(firstDialog, 'input[name="totpCode"]'), '112233')
      submitForm(mustQuery<HTMLFormElement>(firstDialog, 'form[data-dsar-dialog-form="true"]'))
    })
    await flushUi()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const firstBody = JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit)?.body ?? '{}')) as { targetSubsystems?: string[] }
    expect(firstBody.targetSubsystems).toEqual(['database', 'object_storage', 'log_archive', 'mail_queue'])

    // 断言状态严禁为 completed，必须为 partial_failure，且显式列出两个失败子系统及原因
    expect(host.querySelector('[data-dsar-case-status="completed"]')).toBeNull()
    expect(host.querySelector('[data-dsar-case-status="partial_failure"]')).not.toBeNull()
    expect(host.querySelector('[data-dsar-completion-receipt]')).toBeNull()
    const partialPanel = mustQuery<HTMLElement>(host, '[data-dsar-partial-failure-panel="true"]')
    expect(partialPanel.textContent).toContain('归档冷存储索引锁超时')
    expect(partialPanel.textContent).toContain('邮件投递历史队列节点瞬断')
    expect(host.querySelector('[data-dsar-subsystem-item="database"][data-dsar-subsystem-status="succeeded"]')).not.toBeNull()
    expect(host.querySelector('[data-dsar-subsystem-item="log_archive"][data-dsar-subsystem-status="failed"]')).not.toBeNull()
    expect(host.querySelector('[data-dsar-subsystem-item="mail_queue"][data-dsar-subsystem-status="failed"]')).not.toBeNull()

    // 2. 第一次单独重试失败子系统 -> 请求载荷仅包含 ['log_archive', 'mail_queue']，mail_queue 仍失败故继续保持 partial_failure
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-dsar-action="open-retry-subsystems"]').click()
    })
    await flushUi()

    const retryDialog1 = mustQuery<HTMLDialogElement>(host, 'dialog[data-dsar-dialog="retry_failed_subsystems"][open]')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(retryDialog1, 'input[name="ticketRef"]'), 'DSAR-ERA-4001')
      setControlValue(mustQuery<HTMLTextAreaElement>(retryDialog1, 'textarea[name="auditReason"]'), '针对日志归档与邮件队列两个失败子系统发起定向补偿重试')
      setControlValue(mustQuery<HTMLInputElement>(retryDialog1, 'input[name="totpCode"]'), '445566')
      submitForm(mustQuery<HTMLFormElement>(retryDialog1, 'form[data-dsar-dialog-form="true"]'))
    })
    await flushUi()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const retryBody1 = JSON.parse(String((fetchMock.mock.calls[1]?.[1] as RequestInit)?.body ?? '{}')) as { targetSubsystems?: string[] }
    expect(retryBody1.targetSubsystems).toEqual(['log_archive', 'mail_queue'])
    expect(host.querySelector('[data-dsar-case-status="partial_failure"]')).not.toBeNull()
    expect(host.querySelector('[data-dsar-case-status="completed"]')).toBeNull()
    expect(host.querySelector('[data-dsar-completion-receipt]')).toBeNull()

    // 3. 第二次单独重试剩余唯一的失败子系统 ['mail_queue'] -> 全部子系统成功 -> 终态变为 completed 并生成最终完成回执
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-dsar-action="open-retry-subsystems"]').click()
    })
    await flushUi()

    const retryDialog2 = mustQuery<HTMLDialogElement>(host, 'dialog[data-dsar-dialog="retry_failed_subsystems"][open]')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(retryDialog2, 'input[name="ticketRef"]'), 'DSAR-ERA-4001')
      setControlValue(
        mustQuery<HTMLTextAreaElement>(retryDialog2, 'textarea[name="auditReason"]'),
        '邮件队列选主恢复完成，单独重试最后一个失败子系统以闭环擦除',
      )
      setControlValue(mustQuery<HTMLInputElement>(retryDialog2, 'input[name="totpCode"]'), '778899')
      submitForm(mustQuery<HTMLFormElement>(retryDialog2, 'form[data-dsar-dialog-form="true"]'))
    })
    await flushUi()

    expect(fetchMock).toHaveBeenCalledTimes(3)
    const retryBody2 = JSON.parse(String((fetchMock.mock.calls[2]?.[1] as RequestInit)?.body ?? '{}')) as { targetSubsystems?: string[] }
    expect(retryBody2.targetSubsystems).toEqual(['mail_queue'])
    expect(host.querySelector('[data-dsar-case-status="completed"]')).not.toBeNull()
    expect(host.querySelector('[data-dsar-partial-failure-panel="true"]')).toBeNull()
    expect(host.querySelector('[data-dsar-completion-receipt]')).not.toBeNull()
  })

  it('⑪ 原生 <dialog> 审计原因 + 工单编号 + 6 位动态验证码门禁：逐项无障碍错误聚焦、aria-describedby 关联且取消后焦点精准归还', async () => {
    const model = await import('@/app/dsar-workflow/dsar-workflow-model')
    const { DsarWorkflowWorkbench } = await import('@/app/dsar-workflow/dsar-workflow-workbench')
    const parsed = model.parseDsarWorkflowSnapshotPayload(buildSampleRawApiPayload())
    if (!parsed.ok) throw new Error('expected valid payload')

    const accessCase = parsed.snapshot.cases[1]
    if (!accessCase) throw new Error('expected verified access case')

    const writeFetchSpy = vi.fn()
    vi.stubGlobal('fetch', writeFetchSpy)

    await renderNode(
      h(DsarWorkflowWorkbench, {
        locale: 'zh-CN',
        currentStaffId: STAFF_OPERATOR_UUID,
        currentStaffRole: 'OPS_RISK',
        initialSnapshot: parsed.snapshot,
        viewportMode: 'desktop',
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, `button[data-dsar-select-case="${accessCase.caseRef}"]`).click()
    })
    await flushUi()

    const triggerBtn = mustQuery<HTMLButtonElement>(host, 'button[data-dsar-action="open-generate-bundle"]')
    await act(async () => {
      triggerBtn.focus()
      triggerBtn.click()
    })
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog[data-dsar-dialog="generate_bundle"][open]')
    const form = mustQuery<HTMLFormElement>(dialog, 'form[data-dsar-dialog-form="true"]')
    const ticketInput = mustQuery<HTMLInputElement>(dialog, 'input[name="ticketRef"]')
    const reasonTextarea = mustQuery<HTMLTextAreaElement>(dialog, 'textarea[name="auditReason"]')
    const totpInput = mustQuery<HTMLInputElement>(dialog, 'input[name="totpCode"]')
    expect(form.noValidate).toBe(true)

    // 1. 缺工单号 -> 聚焦 ticketRef
    await act(async () => {
      submitForm(form)
    })
    await flushUi()
    expect(writeFetchSpy).not.toHaveBeenCalled()
    expect(ticketInput.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(ticketInput)
    const alert1 = mustQuery<HTMLElement>(dialog, '[role="alert"]')
    expect(ticketInput.getAttribute('aria-describedby') ?? '').toContain(alert1.id)

    // 2. 工单号有效但审计原因过短 -> 聚焦 auditReason
    await act(async () => {
      setControlValue(ticketInput, 'DSAR-TKT-5501')
      setControlValue(reasonTextarea, '太短')
      submitForm(form)
    })
    await flushUi()
    expect(writeFetchSpy).not.toHaveBeenCalled()
    expect(ticketInput.getAttribute('aria-invalid')).toBe('false')
    expect(reasonTextarea.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(reasonTextarea)

    // 3. 原因有效但 6 位动态码非法 -> 聚焦 totpCode
    await act(async () => {
      setControlValue(reasonTextarea, '已核验请求人邮箱签名凭证并记录审计工单')
      setControlValue(totpInput, '12ab')
      submitForm(form)
    })
    await flushUi()
    expect(writeFetchSpy).not.toHaveBeenCalled()
    expect(reasonTextarea.getAttribute('aria-invalid')).toBe('false')
    expect(totpInput.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(totpInput)

    // 4. 点击取消关闭 <dialog> -> 0 请求发出且焦点归还给原触发按钮
    await act(async () => {
      mustQuery<HTMLButtonElement>(dialog, 'button[data-dsar-dialog-cancel="true"]').click()
    })
    await flushUi()
    expect(dialog.open).toBe(false)
    expect(writeFetchSpy).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(triggerBtn)
  })

  it('⑫ 36 位原始 UUID 全量脱敏、1440 桌面语义表格 + 390 移动卡片零横向溢出、全交互控件 min-h-11 且 en 零中文残留', async () => {
    const model = await import('@/app/dsar-workflow/dsar-workflow-model')
    const { DsarWorkflowWorkbench } = await import('@/app/dsar-workflow/dsar-workflow-workbench')
    const parsed = model.parseDsarWorkflowSnapshotPayload(buildSampleRawApiPayload())
    if (!parsed.ok) throw new Error('expected valid payload')

    expect(JSON.stringify(parsed.snapshot)).not.toMatch(RAW_UUID_RE)

    for (const viewportMode of ['desktop', 'mobile'] as const) {
      await renderNode(
        h(DsarWorkflowWorkbench, {
          locale: 'en',
          currentStaffId: STAFF_OPERATOR_UUID,
          currentStaffRole: 'OPS_SUPER_ADMIN',
          initialSnapshot: model.createDefaultDsarWorkflowSnapshot({ currentRole: 'OPS_SUPER_ADMIN', nowMs: FIXED_NOW_MS }),
          viewportMode,
          nowProvider: () => FIXED_NOW_MS,
        }),
      )

      expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
      expect(host.textContent ?? '').not.toMatch(CJK_RE)
      expect(host.textContent ?? '').not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)

      if (viewportMode === 'desktop') {
        expect(host.querySelectorAll('table caption').length).toBeGreaterThanOrEqual(1)
        expect(host.querySelectorAll('table th[scope="col"]').length).toBeGreaterThanOrEqual(6)
        const scrollWrap = host.querySelector('table')?.closest('[tabindex="0"]')
        expect(scrollWrap).not.toBeNull()
      } else {
        expect(host.querySelectorAll('[data-mobile-card]').length).toBeGreaterThanOrEqual(4)
      }

      const controls = Array.from(host.querySelectorAll<HTMLElement>('button, select, textarea, input:not([type="radio"]):not([type="checkbox"]), a[href]'))
      expect(controls.length).toBeGreaterThanOrEqual(8)
      for (const ctrl of controls) {
        expect(ctrl.className, `${viewportMode} 交互控件 <${ctrl.tagName.toLowerCase()}> 缺少 min-h-11`).toContain('min-h-11')
      }

      const checkboxLabels = Array.from(host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')).map((cb) => cb.closest('label'))
      for (const lbl of checkboxLabels) {
        expect(lbl?.className ?? '', `${viewportMode} 复选框触控容器 <label> 缺少 min-h-11`).toContain('min-h-11')
      }
    }
  })
})
