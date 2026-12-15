// @vitest-environment happy-dom
// ADM-KYB-SUBMIT-PAGE（UI-AU-11 / P1 · J2-03 测试先行与一次锁定）：
// 1. 独占路由完整性与卫生守卫：/settings/kyb 下 page.tsx、loading.tsx、error.tsx、kyb-workbench.tsx、kyb-model.ts、
//    messages.zh-CN.json、messages.en.json 齐全；Tokens v2 零硬编码 hex / 非语义色板；中英双语键严格对称且英文零中文残留、可见文案零内部代号泄漏；
// 2. 直连 GET /api/merchant/kyb/status（cache: 'no-store'）：加载骨架屏、401/403/500 诚实 role="alert" 告警与一键重试恢复；
// 3. 企业信任等级进阶（T0 未验证 -> T1 基础核验 -> T2 高级信任）与审核状态矩阵（未提交 / 审核中 / 需补件 / 已通过 / 已驳回），
//    兼容 NEEDS_INFO / NEEDS_MORE_INFO / ACTION_REQUIRED 高亮补件说明与已提交项对照，APPROVED / T1 提供前往 /site/domains 深链；
// 4. 企业材料预检与提交/补件表单：法定全称、统一社会信用代码/注册号、注册国家/地区、法定代表人/受益人声明、营业执照附件（PDF/JPG/PNG、<=10MB），
//    遵循 MWG accessible-error-announcement（初始 aria-invalid="false"，仅出错时挂载 aria-describedby 错误 ID 与 role="alert" 错误汇总）；
// 5. 外部筛查通道未接入（B-011）时诚实降级保存本地验证草稿预检，绝不伪造“已通过官方筛查”或 T1 放行；传入真实 onSubmitMaterials 时防连点提交并呈现回执；
// 6. 全交互控件 min-h-11（>=44px）、390px/1440px 防横向溢出（min-w-0 + [overflow-wrap:anywhere]）与英文态全流程零中文残留。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '@/components/app-shell'

const { requireSessionMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
}))

vi.mock('@/server/session', () => ({
  requireSession: requireSessionMock,
}))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))

let activeLocale: EnabledAdminLocale = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => activeLocale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: activeLocale, messages: MESSAGES[activeLocale], namespace }),
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const KYB_DIR = resolve(HERE, '../src/app/settings/kyb')

interface KybLicenseFileCandidate {
  readonly name: string
  readonly size: number
  readonly type: string
}

interface KybSubmissionPayload {
  readonly legalName: string
  readonly registrationNumber: string
  readonly countryRegion: string
  readonly legalRepresentative: string
  readonly uboDeclaration: true
  readonly licenseFile: KybLicenseFileCandidate
  readonly supplementRemark: string
  readonly isSupplement: boolean
}

interface KybSubmissionReceipt {
  readonly submissionId: string
  readonly submittedAt: string
  readonly nextPhase?: 'IN_REVIEW' | 'NEEDS_INFO'
}

interface KybWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly onSubmitMaterials?: (payload: KybSubmissionPayload) => Promise<KybSubmissionReceipt>
  readonly draftStorageKey?: string
}

interface KybWorkbenchModule {
  readonly KybWorkbench: ComponentType<KybWorkbenchProps>
}

interface KybPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface KybModelModule {
  readonly KYB_MAX_LICENSE_FILE_BYTES: number
  readonly normalizeKybPhase: (rawStatus: unknown) => string
  readonly parseKybStatusPayload: (payload: unknown) => { ok: true; value: { phase: string; trustTier: string } } | { ok: false }
  readonly validateLicenseFile: (file: KybLicenseFileCandidate | null) => string | null
}

async function loadKybModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(KYB_DIR, fileName))) as T
}

function mustQuery<E extends Element>(container: ParentNode, selector: string): E {
  const found = container.querySelector<E>(selector)
  if (!found) throw new Error(`Expected element matching selector: ${selector}`)
  return found
}

function withIntl(locale: EnabledAdminLocale, children: ReactNode) {
  return h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
  })
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function setSelectValue(el: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function setCheckbox(el: HTMLInputElement, checked: boolean): void {
  if (el.checked !== checked) {
    el.click()
  }
}

function selectFileOnInput(el: HTMLInputElement, file: File): void {
  Object.defineProperty(el, 'files', {
    value: [file],
    configurable: true,
  })
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (Array.isArray(v)) {
      v.forEach((item, idx) => {
        if (typeof item === 'string') out[`${key}[${idx}]`] = item
        else Object.assign(out, flattenStrings(item, `${key}[${idx}]`))
      })
    } else if (v && typeof v === 'object') {
      Object.assign(out, flattenStrings(v, key))
    }
  }
  return out
}

function pathnameOf(input: Parameters<typeof fetch>[0]): string {
  const raw = input instanceof Request ? input.url : String(input)
  return new URL(raw, 'https://admin.neutral-host.test').pathname
}

describe('ADM-KYB-SUBMIT-PAGE · 商户后台企业验证 KYB 专页、T0/T1 进度清单与材料提交补件闭环（UI-AU-11）', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    activeLocale = 'zh-CN'
    localStorage.clear()
    sessionStorage.clear()
    requireSessionMock.mockReset().mockResolvedValue({ tenantId: 'kyb-tenant-01', userId: 'kyb-owner-01' })
    fetchMock.mockReset().mockRejectedValue(new Error('Unexpected unmocked fetch request'))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ''
    localStorage.clear()
    sessionStorage.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountWorkbench(props: KybWorkbenchProps) {
    activeLocale = props.locale
    const { KybWorkbench } = await loadKybModule<KybWorkbenchModule>('kyb-workbench.tsx')
    await act(async () => {
      root.render(withIntl(props.locale, h(KybWorkbench, props)))
    })
    await flushUi()
  }

  async function mountFullPage(locale: EnabledAdminLocale): Promise<HTMLElement> {
    activeLocale = locale
    const pageMod = await loadKybModule<KybPageModule>('page.tsx')
    const pageEl = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(pageEl.type).toBe(AppShell)
    expect(pageEl.props.current).toBe('/settings/kyb')
    const shell = await AppShell(pageEl.props)
    await act(async () => {
      root.render(withIntl(locale, shell))
    })
    await flushUi()
    return mustQuery<HTMLElement>(host, 'main#main')
  }

  it('① 路由文件完整性、Tokens v2 零硬编码色值、中英双语键集对称与 loading/error 路由边界核验', async () => {
    const requiredFiles = ['page.tsx', 'loading.tsx', 'error.tsx', 'kyb-workbench.tsx', 'kyb-model.ts', 'messages.zh-CN.json', 'messages.en.json']
    for (const file of requiredFiles) {
      expect(existsSync(join(KYB_DIR, file)), `缺少 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(KYB_DIR, 'kyb-model.ts'), 'utf8')
    expect(modelSrc).not.toContain("'use client'")
    expect(modelSrc).not.toContain('"use client"')

    const entries = readdirSync(KYB_DIR).filter((name) => /\.(ts|tsx|json)$/.test(name))
    for (const fileName of entries) {
      const content = readFileSync(join(KYB_DIR, fileName), 'utf8')
      expect(content, `${fileName} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      if (fileName.endsWith('.ts') || fileName.endsWith('.tsx')) {
        expect(content, `${fileName} 禁止硬编码 rgb/hsl 或非语义色板`).not.toMatch(
          /\b(?:rgb|rgba|hsl|hsla)\s*\(|\b(?:bg-black|text-white|slate-\d+|gray-\d+|red-\d+|amber-\d+|emerald-\d+|blue-\d+|indigo-\d+)\b/,
        )
      }
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(KYB_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(KYB_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    const leakedInternalRe = /\b(?:B-011|UI-AU-11|ADM-KYB-SUBMIT-PAGE|A3-\d+|B2-\d+|C9-\d+|L09|L12|R3)\b|本地草稿演练|本地预览模拟|就绪（模拟）|不展示写死假数/
    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `messages.zh-CN.json:${k}`).not.toBe('')
      expect(v, `messages.zh-CN.json:${k} 不得泄漏内部编号`).not.toMatch(leakedInternalRe)
    }
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `messages.en.json:${k}`).not.toBe('')
      expect(v, `messages.en.json:${k} 英文不得混入中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `messages.en.json:${k} 不得泄漏内部编号`).not.toMatch(leakedInternalRe)
    }

    const modelMod = await loadKybModule<KybModelModule>('kyb-model.ts')
    expect(modelMod.KYB_MAX_LICENSE_FILE_BYTES).toBe(10 * 1024 * 1024)
    expect(modelMod.normalizeKybPhase('NEEDS_MORE_INFO')).toBe('NEEDS_INFO')
    expect(modelMod.normalizeKybPhase('ACTION_REQUIRED')).toBe('NEEDS_INFO')
    expect(modelMod.parseKybStatusPayload({ invalid: true }).ok).toBe(false)

    const loadingMod = await loadKybModule<{ default: ComponentType }>('loading.tsx')
    const errorMod = await loadKybModule<{
      default: ComponentType<{ error: Error & { digest?: string }; reset: () => void }>
    }>('error.tsx')

    await act(async () => {
      root.render(withIntl('zh-CN', h(loadingMod.default)))
    })
    expect(host.querySelector('[data-route-state="loading"]')?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()

    const resetSpy = vi.fn()
    const secretErr = Object.assign(new Error('postgres://kyb_admin:top_secret_kyb_pw@127.0.0.1:5432/prod'), {
      digest: 'KYB_ROUTE_ERR_11',
    })
    await act(async () => {
      root.render(withIntl('en', h(errorMod.default, { error: secretErr, reset: resetSpy })))
    })
    expect(host.querySelector('[data-route-state="error"] [role="alert"]')).not.toBeNull()
    expect(host.textContent).not.toContain('top_secret_kyb_pw')
    const routeRetryBtn = host.querySelector<HTMLButtonElement>('[data-route-action="retry"]')
    expect(routeRetryBtn?.className).toContain('min-h-11')
    await act(async () => routeRetryBtn?.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })

  it('② 直连 GET /api/merchant/kyb/status（no-store）：加载骨架屏、401/403/500 诚实告警与一键重试恢复', async () => {
    let resolveFirst!: (res: Response) => void
    let callIndex = 0

    fetchMock.mockImplementation((input, init) => {
      expect(pathnameOf(input)).toBe('/api/merchant/kyb/status')
      expect((init?.method ?? 'GET').toUpperCase()).toBe('GET')
      expect(init?.cache).toBe('no-store')
      callIndex += 1
      if (callIndex === 1) {
        return new Promise<Response>((resolve) => {
          resolveFirst = resolve
        })
      }
      if (callIndex === 2) return Promise.resolve(jsonResponse({ error: 'forbidden' }, 403))
      if (callIndex === 3) return Promise.resolve(jsonResponse({ error: 'external_unavailable' }, 500))
      return Promise.resolve(jsonResponse({ case: null }))
    })

    const { KybWorkbench } = await loadKybModule<KybWorkbenchModule>('kyb-workbench.tsx')
    await act(async () => {
      root.render(withIntl('zh-CN', h(KybWorkbench, { locale: 'zh-CN' })))
    })

    // 挂载初期展示加载骨架屏
    const loadingBox = host.querySelector<HTMLElement>('[data-kyb-state="loading"]')
    expect(loadingBox).not.toBeNull()
    expect(loadingBox?.getAttribute('aria-busy')).toBe('true')

    // 第 1 次返回 401 unauthenticated
    await act(async () => {
      resolveFirst(jsonResponse({ error: 'unauthenticated' }, 401))
    })
    await flushUi()

    expect(host.querySelector('[role="alert"][data-error-code="unauthenticated"]')).not.toBeNull()
    expect(host.querySelector('a[href="/login"]')).not.toBeNull()

    // 点击重试 -> 第 2 次返回 403 forbidden
    const retry1 = host.querySelector<HTMLButtonElement>('[data-action="retry-load"]')
    expect(retry1?.className).toContain('min-h-11')
    await act(async () => retry1?.click())
    await flushUi()
    expect(host.querySelector('[role="alert"][data-error-code="forbidden"]')).not.toBeNull()

    // 点击重试 -> 第 3 次返回 500 external_unavailable
    const retry2 = host.querySelector<HTMLButtonElement>('[data-action="retry-load"]')
    await act(async () => retry2?.click())
    await flushUi()
    expect(host.querySelector('[role="alert"][data-error-code="external_unavailable"]')).not.toBeNull()

    // 点击重试 -> 第 4 次返回 200 { case: null }，恢复 T0 未提交态
    const retry3 = host.querySelector<HTMLButtonElement>('[data-action="retry-load"]')
    await act(async () => retry3?.click())
    await flushUi()
    expect(host.querySelector('[role="alert"][data-error-code]')).toBeNull()
    const ready = host.querySelector<HTMLElement>('[data-kyb-state="ready"]')
    expect(ready?.dataset.trustTier).toBe('T0')
    expect(ready?.dataset.activePhase).toBe('NOT_SUBMITTED')
  })

  it('③ T0/T1/T2 进阶进度与全审核状态矩阵：覆盖未提交、审核中、需补件（含 NEEDS_MORE_INFO / ACTION_REQUIRED 对照）、已驳回与 T1 已通过引导至 /site/domains', async () => {
    let mockedPayload: unknown = {
      case: { status: 'NOT_SUBMITTED', reviewRound: 1, appealUsed: false, nextReviewAt: null },
    }
    fetchMock.mockImplementation(async () => jsonResponse(mockedPayload))

    await mountWorkbench({ locale: 'zh-CN' })

    // 3-a: T0 未提交态，三档信任阶梯与五态矩阵完整渲染
    expect(host.querySelector('[data-tier-step="T0"]')?.getAttribute('aria-current')).toBe('step')
    expect(host.querySelector('[data-tier-step="T1"]')).not.toBeNull()
    expect(host.querySelector('[data-tier-step="T2"]')).not.toBeNull()
    for (const phase of ['NOT_SUBMITTED', 'IN_REVIEW', 'NEEDS_INFO', 'APPROVED', 'REJECTED']) {
      expect(host.querySelector(`[data-phase-item="${phase}"]`)).not.toBeNull()
    }
    expect(host.querySelector('[data-phase-item="NOT_SUBMITTED"]')?.getAttribute('aria-current')).toBe('step')

    // 3-b: IN_REVIEW 审核中态（展示审核轮次与预计复核时间）
    mockedPayload = {
      case: {
        status: 'IN_REVIEW',
        reviewRound: 2,
        appealUsed: false,
        nextReviewAt: '2026-12-18T10:30:00.000Z',
      },
    }
    await act(async () => host.querySelector<HTMLButtonElement>('[data-action="refresh-status"]')?.click())
    await flushUi()
    expect(host.querySelector<HTMLElement>('[data-kyb-state="ready"]')?.dataset.activePhase).toBe('IN_REVIEW')
    expect(host.querySelector('[data-kyb-in-review-callout="true"]')?.textContent).toContain('2')
    expect(host.querySelector('[data-kyb-in-review-callout="true"]')?.textContent).toContain('2026-12-18')

    // 3-c: NEEDS_MORE_INFO / ACTION_REQUIRED 补件态高亮运营补件说明与已提交项对照（绝不凭空伪造服务端单项已通过）
    mockedPayload = {
      case: {
        status: 'NEEDS_MORE_INFO',
        reviewRound: 2,
        appealUsed: false,
        nextReviewAt: null,
        supplementNote: '请补充加盖公章的最新营业执照扫描件并核对统一社会信用代码。',
      },
    }
    await act(async () => host.querySelector<HTMLButtonElement>('[data-action="refresh-status"]')?.click())
    await flushUi()
    expect(host.querySelector<HTMLElement>('[data-kyb-state="ready"]')?.dataset.activePhase).toBe('NEEDS_INFO')
    const supplementCallout = host.querySelector<HTMLElement>('[data-kyb-supplement-callout="true"]')
    expect(supplementCallout).not.toBeNull()
    expect(supplementCallout?.textContent).toContain('请补充加盖公章的最新营业执照扫描件')
    expect(host.querySelector('[data-kyb-submitted-comparison="true"]')).not.toBeNull()

    mockedPayload = {
      case: {
        status: 'ACTION_REQUIRED',
        reviewRound: 3,
        appealUsed: false,
        nextReviewAt: null,
      },
    }
    await act(async () => host.querySelector<HTMLButtonElement>('[data-action="refresh-status"]')?.click())
    await flushUi()
    expect(host.querySelector<HTMLElement>('[data-kyb-state="ready"]')?.dataset.activePhase).toBe('NEEDS_INFO')
    expect(host.querySelector('[data-kyb-supplement-callout="true"]')).not.toBeNull()

    // 3-d: REJECTED 已驳回态
    mockedPayload = {
      case: { status: 'REJECTED', reviewRound: 3, appealUsed: false, nextReviewAt: null },
    }
    await act(async () => host.querySelector<HTMLButtonElement>('[data-action="refresh-status"]')?.click())
    await flushUi()
    expect(host.querySelector<HTMLElement>('[data-kyb-state="ready"]')?.dataset.activePhase).toBe('REJECTED')
    expect(host.querySelector('[data-kyb-rejected-callout="true"]')).not.toBeNull()

    // 3-e: APPROVED / T1 已通过态：信任等级进阶至 T1，并提供前往 /site/domains 的深链
    mockedPayload = {
      case: { status: 'APPROVED', reviewRound: 1, appealUsed: false, nextReviewAt: null },
    }
    await act(async () => host.querySelector<HTMLButtonElement>('[data-action="refresh-status"]')?.click())
    await flushUi()
    const approvedRoot = host.querySelector<HTMLElement>('[data-kyb-state="ready"]')
    expect(approvedRoot?.dataset.trustTier).toBe('T1')
    expect(approvedRoot?.dataset.activePhase).toBe('APPROVED')
    expect(host.querySelector('[data-tier-step="T1"]')?.getAttribute('aria-current')).toBe('step')
    const domainsLink = host.querySelector<HTMLAnchorElement>('a[href="/site/domains"][data-action="go-custom-domains"]')
    expect(domainsLink).not.toBeNull()
    expect(domainsLink?.className).toContain('min-h-11')
  })

  it('④ 企业材料表单字段级校验、附件格式（PDF/JPG/PNG）与大小（<=10MB）校验及可访问错误汇总 role="alert"', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ case: { status: 'NOT_SUBMITTED', reviewRound: 1, appealUsed: false, nextReviewAt: null } }))
    await mountWorkbench({ locale: 'zh-CN' })

    const legalNameInput = mustQuery<HTMLInputElement>(host, 'input[name="legalName"]')
    const countrySelect = mustQuery<HTMLSelectElement>(host, 'select[name="countryRegion"]')
    const regInput = mustQuery<HTMLInputElement>(host, 'input[name="registrationNumber"]')
    const repInput = mustQuery<HTMLInputElement>(host, 'input[name="legalRepresentative"]')
    const uboCheckbox = mustQuery<HTMLInputElement>(host, 'input[name="uboDeclaration"]')
    const fileInput = mustQuery<HTMLInputElement>(host, 'input[name="licenseFile"]')
    const submitBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="submit-kyb"]')

    // MWG accessible-error-announcement：未交互前 aria-invalid 显式为 "false"，且不挂载错误描述 ID
    for (const ctrl of [legalNameInput, countrySelect, regInput, repInput, uboCheckbox, fileInput]) {
      expect(ctrl.getAttribute('aria-invalid')).toBe('false')
    }
    expect(host.querySelector('[data-kyb-error-summary="true"]')).toBeNull()

    // 空表单点击提交（按钮未提前禁用以拦截校验）：展示 role="alert" 错误汇总并标记各字段 aria-invalid="true"
    await act(async () => submitBtn.click())
    await flushUi()

    const summary = host.querySelector<HTMLElement>('[role="alert"][data-kyb-error-summary="true"]')
    expect(summary).not.toBeNull()
    expect(summary?.querySelectorAll('a[href^="#"]').length).toBe(6)
    expect(legalNameInput.getAttribute('aria-invalid')).toBe('true')
    expect(legalNameInput.getAttribute('aria-describedby')).toContain('error')

    // 填写字段但传入错误信用代码与非法格式附件（.docx）
    await act(async () => {
      setInputValue(legalNameInput, '深圳市远航精密照明有限公司')
      setSelectValue(countrySelect, 'CN')
      setInputValue(regInput, '12345')
      setInputValue(repInput, '张远航')
      setCheckbox(uboCheckbox, true)
      selectFileOnInput(
        fileInput,
        new File(['fake-docx'], 'license.docx', {
          type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        }),
      )
    })
    await act(async () => submitBtn.click())
    await flushUi()

    expect(legalNameInput.getAttribute('aria-invalid')).toBe('false')
    expect(regInput.getAttribute('aria-invalid')).toBe('true')
    expect(fileInput.getAttribute('aria-invalid')).toBe('true')

    // 修正信用代码，但上传超过 10MB 的 PDF 附件 -> 仍被拦截
    const oversizePdf = new File([new Uint8Array(10 * 1024 * 1024 + 1024)], 'oversize-license.pdf', {
      type: 'application/pdf',
    })
    await act(async () => {
      setInputValue(regInput, '91440300MA5FX1234K')
      selectFileOnInput(fileInput, oversizePdf)
    })
    await act(async () => submitBtn.click())
    await flushUi()

    expect(regInput.getAttribute('aria-invalid')).toBe('false')
    expect(fileInput.getAttribute('aria-invalid')).toBe('true')
    expect(host.querySelector('[data-submission-mode]')).toBeNull()

    // 更换为合法 PNG 附件（<=10MB）-> 错误立即清除并可完成预检
    const validPng = new File([new Uint8Array(2048)], 'business-license.png', { type: 'image/png' })
    await act(async () => {
      selectFileOnInput(fileInput, validPng)
    })
    expect(fileInput.getAttribute('aria-invalid')).toBe('false')
    expect(host.querySelector('[data-kyb-error-summary="true"]')).toBeNull()
  })

  it('⑤ B-011 未接入时诚实保存本地预检草稿且绝不伪造官方筛查通过；传入真实提交回调时防连点并呈现回执', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ case: { status: 'NOT_SUBMITTED', reviewRound: 1, appealUsed: false, nextReviewAt: null } }))

    // 5-a: 默认 B-011 未接入降级态
    await mountWorkbench({ locale: 'zh-CN', draftStorageKey: 'test_kyb_draft_slot' })
    expect(host.querySelector('[data-b011-degraded="true"]')).not.toBeNull()

    await act(async () => {
      setInputValue(mustQuery<HTMLInputElement>(host, 'input[name="legalName"]'), '宁波海川智能装备制造有限公司')
      setSelectValue(mustQuery<HTMLSelectElement>(host, 'select[name="countryRegion"]'), 'CN')
      setInputValue(mustQuery<HTMLInputElement>(host, 'input[name="registrationNumber"]'), '91330200MA2H88991X')
      setInputValue(mustQuery<HTMLInputElement>(host, 'input[name="legalRepresentative"]'), '林海川')
      setCheckbox(mustQuery<HTMLInputElement>(host, 'input[name="uboDeclaration"]'), true)
      selectFileOnInput(
        mustQuery<HTMLInputElement>(host, 'input[name="licenseFile"]'),
        new File([new Uint8Array(4096)], 'haichuan-license.pdf', { type: 'application/pdf' }),
      )
    })

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="submit-kyb"]')?.click())
    await flushUi()

    const draftReceipt = host.querySelector<HTMLElement>('[role="status"][data-submission-mode="local-preflight-draft"]')
    expect(draftReceipt).not.toBeNull()
    // 绝不伪造 T1 或 APPROVED，也不得出现绑定域名放行横幅
    const rootAfterDraft = host.querySelector<HTMLElement>('[data-kyb-state="ready"]')
    expect(rootAfterDraft?.dataset.trustTier).toBe('T0')
    expect(rootAfterDraft?.dataset.activePhase).toBe('NOT_SUBMITTED')
    expect(host.querySelector('[data-kyb-approved-callout="true"]')).toBeNull()
    expect(localStorage.getItem('test_kyb_draft_slot')).toContain('宁波海川智能装备制造有限公司')

    // 5-b: 接入真实提交回调 onSubmitMaterials 时：恢复本地草稿，补选文件后验证防连点提交与正式回执
    let resolveSubmit!: (receipt: KybSubmissionReceipt) => void
    const submitCallback = vi.fn(
      () =>
        new Promise<KybSubmissionReceipt>((resolve) => {
          resolveSubmit = resolve
        }),
    )

    await mountWorkbench({
      locale: 'zh-CN',
      draftStorageKey: 'test_kyb_draft_slot',
      onSubmitMaterials: submitCallback,
    })
    expect(host.querySelector('[data-b011-degraded="true"]')).toBeNull()
    expect(host.querySelector<HTMLInputElement>('input[name="legalName"]')?.value).toBe('宁波海川智能装备制造有限公司')

    await act(async () => {
      selectFileOnInput(
        mustQuery<HTMLInputElement>(host, 'input[name="licenseFile"]'),
        new File([new Uint8Array(4096)], 'haichuan-license.pdf', { type: 'application/pdf' }),
      )
    })

    const realSubmitBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="submit-kyb"]')
    await act(async () => {
      realSubmitBtn.click()
      realSubmitBtn.click()
    })
    expect(submitCallback).toHaveBeenCalledTimes(1)
    expect(realSubmitBtn.disabled).toBe(true)
    expect(realSubmitBtn.getAttribute('aria-busy')).toBe('true')

    await act(async () => {
      resolveSubmit({
        submissionId: 'KYB-SUB-20261215-88',
        submittedAt: '2026-12-15T14:20:00.000Z',
        nextPhase: 'IN_REVIEW',
      })
    })
    await flushUi()

    const submittedReceipt = host.querySelector<HTMLElement>('[role="status"][data-submission-mode="submitted"]')
    expect(submittedReceipt).not.toBeNull()
    expect(submittedReceipt?.textContent).toContain('KYB-SUB-20261215-88')
    expect(host.querySelector<HTMLElement>('[data-kyb-state="ready"]')?.dataset.activePhase).toBe('IN_REVIEW')
    expect(host.querySelector<HTMLElement>('[data-kyb-state="ready"]')?.dataset.trustTier).toBe('T0')
  })

  it('⑥ 完整 /settings/kyb 页面挂载、英文零中文残留、全控件 min-h-11（>=44px）与响应式防溢出类核验', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        case: {
          status: 'NEEDS_INFO',
          reviewRound: 2,
          appealUsed: false,
          nextReviewAt: null,
        },
      }),
    )

    const main = await mountFullPage('en')
    expect(main.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(main.innerHTML).toContain('min-w-0')
    expect(main.innerHTML).toContain('[overflow-wrap:anywhere]')

    const buttons = Array.from(main.querySelectorAll<HTMLButtonElement>('button'))
    expect(buttons.length).toBeGreaterThanOrEqual(2)
    for (const btn of buttons) {
      expect(btn.className, `按钮 "${btn.textContent?.trim()}" 必须包含 min-h-11`).toContain('min-h-11')
    }

    const controls = Array.from(main.querySelectorAll<HTMLElement>('input:not([type="checkbox"]):not([type="radio"]), select, textarea'))
    expect(controls.length).toBeGreaterThanOrEqual(6)
    for (const ctrl of controls) {
      expect(ctrl.className, `表单控件 "${ctrl.getAttribute('name')}" 必须包含 min-h-11`).toContain('min-h-11')
    }

    const checkboxLabel = main.querySelector('input[name="uboDeclaration"]')?.closest('label')
    expect(checkboxLabel?.className).toContain('min-h-11')
  })
})
