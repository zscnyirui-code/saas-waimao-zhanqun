// @vitest-environment happy-dom
// OPS-KYB-REVIEW-VERSIONED 独立验收锁测（J2-03 TDD 先行并一次性锁定 · UI-OP-03 · P1）：
// 1. 独占路径边界（仅 apps/ops/src/app/kyb/**）、纯 RSC 领域模型与会话守卫零 'use client'、Tokens v2（零硬编码 hex/rgb/hsl、零原始 Tailwind 色板、零 100vw）、
//    原生 <dialog>（showModal、aria-labelledby、零冗余 role="dialog"/aria-modal、Escape 关闭与焦点回退）及 zh-CN/en 100% 递归对称与可见文案零内部编号卫生；
// 2. 36 位 UUID 全量脱敏、马来西亚时区（Asia/Kuala_Lumpur UTC+8）时间格式化、原始证件正文明文剥离与两版字段级差异计算；
// 3. /kyb/[caseId] 服务端专页 2FA 会话强制守卫（未登录 fail-closed 重定向 /login?next=...）、UUID 路由参数脱敏标题、OpsShell 挂载及 loading/error 边界；
// 4. 四态与无权/锁定守卫：loading 骨架屏、200 真实空态、500 错误按原筛选条件（queueStatus + keyword）重试态、404/501 未接入诚实态、403/423/只读岗位与案件锁定 0 写请求；
// 5. KYB 例外队列三档筛选（待处理 PENDING / 补件中 NEEDS_INFO / 已结 RESOLVED）切换与案件导航保持筛选条件不丢失、详情页仅展示摘要与临时授权门禁提示、
//    三类复核决定（APPROVE / REQUEST_MORE_INFO / REJECT）强制携带 expectedVersion 与 4–2000 字原因校验（不足严格 0 写请求）及补件决定不放行且产出商户回读补件清单回执；
// 6. 乐观并发版本 409 Conflict 保护：立即展示“这次复核没有写入 / This review was not saved”、绝不覆盖服务端最新决定、原生 <dialog> 并排高亮两版差异、
//    完整保留 localDraft（复核原因 + 补件勾选 + 商户说明）以及“按最新版本重新复核”一键重载闭环；
// 7. 制裁筛查服务商未接入（screeningProviderConnected === false）诚实显示“服务商未接入，不可放行高风险项”，高风险案件（riskLevel === 'high'）放行单选与放行提交按钮严格 disabled、说明原因且 0 写请求；
// 8. 1440 桌面与 390 移动双视口零横向溢出、全交互控件 min-h-11（>=44px）、英文界面零中文残留与全 DOM 零 36 位原始 UUID 泄漏。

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
const KYB_APP_DIR = join(HERE, '../src/app/kyb')
const KYB_CASE_ROUTE_DIR = join(KYB_APP_DIR, '[caseId]')

const STAFF_PRIMARY_UUID = 'a1100000-0000-4000-8000-000000000101'
const TENANT_ALPHA_UUID = 'b2200000-0000-4000-8000-000000000201'
const TENANT_BETA_UUID = 'b2200000-0000-4000-8000-000000000202'
const TENANT_GAMMA_UUID = 'b2200000-0000-4000-8000-000000000203'
const CASE_MEDIUM_UUID = 'c3300000-0000-4000-8000-000000000301'
const CASE_HIGH_UUID = 'c3300000-0000-4000-8000-000000000302'
const CASE_NEEDS_INFO_UUID = 'c3300000-0000-4000-8000-000000000303'
const CASE_RESOLVED_UUID = 'c3300000-0000-4000-8000-000000000304'
const FIXED_NOW_MS = Date.parse('2026-12-16T08:15:30.000Z') // 2026-12-16 16:15:30 UTC+8

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const CJK_RE = /[\u4e00-\u9fff]/
const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/
const RGB_HSL_RE = /\b(?:rgba?|hsla?)\s*\(/i
const RAW_TAILWIND_PALETTE_RE =
  /\b(?:bg|text|border|ring|from|to|via|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)\b/
const FORBIDDEN_VISIBLE_CODE_RE =
  /\b(?:UI-OP-\d+[a-z]?|O06(?:\.\d+)?|O20(?:\.\d+)?|O45(?:\.[A-Z]+|\.\d+)?|F07|B-011|A4|OPS-KYB-REVIEW-VERSIONED)\b|[（(]O\d+(?:\.\d+)?[）)]|[（(]I1[）)]|模拟|联调原型|假数据|不展示写死假数|本地预览模拟/i

async function createSignedOpsToken(overrides?: Partial<OpsStaffSession>): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000)
  const session: OpsStaffSession = {
    staffId: STAFF_PRIMARY_UUID,
    email: 'kyb.risk@platform.local',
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

function collectSourceFiles(dir: string): string[] {
  const results: string[] = []
  if (!existsSync(dir)) return results
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) results.push(...collectSourceFiles(full))
    else if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx'))) results.push(full)
  }
  return results
}

function buildSampleKybApiPayload(options?: { screeningProviderConnected?: boolean; canWrite?: boolean }) {
  const screeningProviderConnected = options?.screeningProviderConnected ?? true
  const canWrite = options?.canWrite ?? true
  return {
    canWrite,
    screeningProviderConnected,
    cases: [
      {
        caseId: CASE_MEDIUM_UUID,
        tenantId: TENANT_ALPHA_UUID,
        queueBucket: 'PENDING',
        lifecycleStatus: 'PENDING_REVIEW',
        riskLevel: 'medium',
        version: 2,
        caseLocked: false,
        rawDocumentText: 'RAW_CERTIFICATE_FULL_OCR_BODY_MUST_NEVER_BE_EXPOSED_99881122',
        passportNumber: 'TEST-FAKE-PASSPORT-774411',
        entitySummary: {
          legalEntityName: 'Penang Precision Industrial Sdn Bhd',
          registrationJurisdiction: 'MY',
          registrationNumberMasked: '202401****99',
          incorporationYear: '2024',
          industryCategory: 'Industrial Machinery',
        },
        beneficialOwnerSummary: {
          uboCount: 2,
          ownershipBreakdownSummary: '2 beneficial owners declared (60% / 40%)',
          controlStructureSummary: 'Direct equity holding verified via registry summary',
        },
        screeningSummary: {
          screeningProviderConnected,
          hitSummary: screeningProviderConnected ? 'Clear on primary entity; namesake secondary match cleared' : 'UNCONNECTED',
          lastScreenedAt: '2026-12-16T05:10:00.000Z',
        },
        requestedSupplements: [],
        lastReviewerLabel: 'Lin Ops',
        lastDecisionReason: 'Initial exception triage queued for manual verification',
        updatedAt: '2026-12-16T05:30:00.000Z',
      },
      {
        caseId: CASE_HIGH_UUID,
        tenantId: TENANT_BETA_UUID,
        queueBucket: 'PENDING',
        lifecycleStatus: 'PENDING_REVIEW',
        riskLevel: 'high',
        version: 1,
        caseLocked: false,
        rawDocumentText: 'RAW_HIGH_RISK_ID_SCAN_SECRET_882200',
        entitySummary: {
          legalEntityName: 'Johor Crossborder Logistics Hub Sdn Bhd',
          registrationJurisdiction: 'MY',
          registrationNumberMasked: '202301****45',
          incorporationYear: '2023',
          industryCategory: 'Cross-border Freight & Warehousing',
        },
        beneficialOwnerSummary: {
          uboCount: 3,
          ownershipBreakdownSummary: '3 beneficial owners declared (45% / 30% / 25%)',
          controlStructureSummary: 'Multi-layer holding company requiring cross-jurisdiction screening',
        },
        screeningSummary: {
          screeningProviderConnected,
          hitSummary: screeningProviderConnected ? '1 potential PEP fuzzy hit under manual review' : 'UNCONNECTED',
          lastScreenedAt: '2026-12-16T06:00:00.000Z',
        },
        requestedSupplements: [],
        lastReviewerLabel: 'System Triage',
        lastDecisionReason: 'Elevated cross-border payout risk tier triggered manual review',
        updatedAt: '2026-12-16T06:05:00.000Z',
      },
      {
        caseId: CASE_NEEDS_INFO_UUID,
        tenantId: TENANT_GAMMA_UUID,
        queueBucket: 'NEEDS_INFO',
        lifecycleStatus: 'MORE_INFO_REQUESTED',
        riskLevel: 'low',
        version: 3,
        caseLocked: false,
        entitySummary: {
          legalEntityName: 'Selangor Smart Lighting Mfg Sdn Bhd',
          registrationJurisdiction: 'MY',
          registrationNumberMasked: '202201****18',
          incorporationYear: '2022',
          industryCategory: 'Commercial LED Fixtures',
        },
        beneficialOwnerSummary: {
          uboCount: 1,
          ownershipBreakdownSummary: '1 sole beneficial owner declared (100%)',
          controlStructureSummary: 'Direct individual ownership',
        },
        screeningSummary: {
          screeningProviderConnected,
          hitSummary: screeningProviderConnected ? '0 sanctions or watchlist hits' : 'UNCONNECTED',
          lastScreenedAt: '2026-12-15T09:00:00.000Z',
        },
        requestedSupplements: ['ADDRESS_UTILITY_STATEMENT'],
        lastReviewerLabel: 'Tan Reviewer',
        lastDecisionReason: 'Awaiting recent factory utility statement for operating address verification',
        updatedAt: '2026-12-15T09:20:00.000Z',
      },
      {
        caseId: CASE_RESOLVED_UUID,
        tenantId: TENANT_ALPHA_UUID,
        queueBucket: 'RESOLVED',
        lifecycleStatus: 'APPROVED',
        riskLevel: 'low',
        version: 4,
        caseLocked: false,
        entitySummary: {
          legalEntityName: 'Melaka Export Packaging Co Sdn Bhd',
          registrationJurisdiction: 'MY',
          registrationNumberMasked: '202101****63',
          incorporationYear: '2021',
          industryCategory: 'Packaging Materials',
        },
        beneficialOwnerSummary: {
          uboCount: 2,
          ownershipBreakdownSummary: '2 beneficial owners declared (50% / 50%)',
          controlStructureSummary: 'Verified equal partnership',
        },
        screeningSummary: {
          screeningProviderConnected,
          hitSummary: screeningProviderConnected ? '0 sanctions hits verified' : 'UNCONNECTED',
          lastScreenedAt: '2026-12-14T03:00:00.000Z',
        },
        requestedSupplements: [],
        lastReviewerLabel: 'Wong Lead',
        lastDecisionReason: 'Registry extract and beneficial owner summaries verified clean',
        updatedAt: '2026-12-14T03:30:00.000Z',
      },
    ],
  }
}

describe('OPS-KYB-REVIEW-VERSIONED · 静态边界、Tokens v2、原生 <dialog> 与中英双语 100% 递归对称门禁', () => {
  it('① 独占目录文件完备、RSC 纯模型无 use client、零硬编码色值/100vw/冗余 dialog ARIA，且双语 JSON 100% 对称无内部编号泄漏', () => {
    expect(existsSync(KYB_APP_DIR)).toBe(true)
    expect(existsSync(KYB_CASE_ROUTE_DIR)).toBe(true)

    const expectedRootFiles = [
      'messages.zh-CN.json',
      'messages.en.json',
      'ops-route-session.ts',
      'kyb-review-model.ts',
      'kyb-version-compare-dialog.tsx',
      'kyb-review-workbench.tsx',
    ]
    for (const file of expectedRootFiles) {
      expect(existsSync(join(KYB_APP_DIR, file)), `缺少文件 apps/ops/src/app/kyb/${file}`).toBe(true)
    }

    const expectedCaseRouteFiles = ['page.tsx', 'loading.tsx', 'error.tsx']
    for (const file of expectedCaseRouteFiles) {
      expect(existsSync(join(KYB_CASE_ROUTE_DIR, file)), `缺少文件 apps/ops/src/app/kyb/[caseId]/${file}`).toBe(true)
    }

    for (const pureServerFile of ['kyb-review-model.ts', 'ops-route-session.ts']) {
      const head = readFileSync(join(KYB_APP_DIR, pureServerFile), 'utf8').trimStart()
      expect(head.startsWith("'use client'") || head.startsWith('"use client"'), `${pureServerFile} 不得声明 use client`).toBe(false)
    }

    const pageHead = readFileSync(join(KYB_CASE_ROUTE_DIR, 'page.tsx'), 'utf8').trimStart()
    expect(pageHead.startsWith("'use client'") || pageHead.startsWith('"use client"')).toBe(false)

    const allSourceFiles = collectSourceFiles(KYB_APP_DIR)
    expect(allSourceFiles.length).toBeGreaterThanOrEqual(7)

    for (const absPath of allSourceFiles) {
      const src = readFileSync(absPath, 'utf8')
      expect(src, `${absPath} 禁止硬编码 hex 色值`).not.toMatch(HEX_COLOR_RE)
      expect(src, `${absPath} 禁止硬编码 rgb/hsl 色值`).not.toMatch(RGB_HSL_RE)
      expect(src, `${absPath} 禁止原始 Tailwind 色板类`).not.toMatch(RAW_TAILWIND_PALETTE_RE)
      expect(src, `${absPath} 禁止使用 100vw 引发横向滚动条`).not.toContain('100vw')
      expect(src, `${absPath} 原生 <dialog> 禁止冗余 role="dialog"`).not.toMatch(/role\s*=\s*["']dialog["']/)
      expect(src, `${absPath} 原生 <dialog> 禁止冗余 aria-modal`).not.toMatch(/aria-modal\s*=/)
    }

    const dialogSrc = readFileSync(join(KYB_APP_DIR, 'kyb-version-compare-dialog.tsx'), 'utf8')
    expect(dialogSrc).toContain('<dialog')
    expect(dialogSrc).toContain('showModal')
    expect(dialogSrc).toContain('aria-labelledby')
    expect(dialogSrc).toContain('min-h-11')

    const zhJson = JSON.parse(readFileSync(join(KYB_APP_DIR, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enJson = JSON.parse(readFileSync(join(KYB_APP_DIR, 'messages.en.json'), 'utf8')) as unknown
    const zhFlat = flattenMessages(zhJson)
    const enFlat = flattenMessages(enJson)

    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThan(45)

    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `zh-CN 空文案: ${k}`).not.toBe('')
      expect(v, `zh-CN 内部编号或调试字样泄漏: ${k}`).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)
    }
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `en 空文案: ${k}`).not.toBe('')
      expect(v, `en 残留中文字符: ${k}`).not.toMatch(CJK_RE)
      expect(v, `en 内部编号或调试字样泄漏: ${k}`).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)
    }
  })
})

describe('OPS-KYB-REVIEW-VERSIONED · 纯领域模型：UUID 脱敏、吉隆坡时区、原始证件剥离、队列筛选与版本差异计算', () => {
  it('② 36 位 UUID 全量脱敏、UTC+8 时间格式化、原始证件正文零保留、URL 筛选保持与两版差异高亮计算准确', async () => {
    const model = await import('@/app/kyb/kyb-review-model')

    expect(model.containsRawUuid(CASE_MEDIUM_UUID)).toBe(true)
    expect(model.containsRawUuid('KYB-88A12F')).toBe(false)

    const shortCase = model.toShortKybRef(CASE_MEDIUM_UUID, 'KYB')
    expect(shortCase).toMatch(/^KYB-[A-Z0-9]{6}$/)
    expect(model.containsRawUuid(shortCase)).toBe(false)

    const scrubbed = model.scrubRawUuids(`案件 ${CASE_MEDIUM_UUID} 归属租户 ${TENANT_ALPHA_UUID}`, 'KYB')
    expect(model.containsRawUuid(scrubbed)).toBe(false)
    expect(scrubbed).not.toContain(CASE_MEDIUM_UUID)
    expect(scrubbed).not.toContain(TENANT_ALPHA_UUID)

    expect(model.formatMalaysiaDateTime('2026-12-16T08:15:30.000Z')).toBe('2026-12-16 16:15:30 UTC+8')
    expect(model.formatMalaysiaDateTime('invalid-date')).toBe('—')

    // 解析 API 快照：必须剥离 rawDocumentText / passportNumber 等原始证件明文字段并脱敏所有 UUID
    const parsed = model.parseKybSnapshotPayload(buildSampleKybApiPayload())
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) throw new Error('expected valid KYB snapshot')
    const serializedSnapshot = JSON.stringify(parsed.snapshot)
    expect(serializedSnapshot).not.toContain('RAW_CERTIFICATE_FULL_OCR_BODY_MUST_NEVER_BE_EXPOSED_99881122')
    expect(serializedSnapshot).not.toContain('TEST-FAKE-PASSPORT-774411')
    expect(serializedSnapshot).not.toContain('RAW_HIGH_RISK_ID_SCAN_SECRET_882200')

    // 队列筛选与案件详情链接保留原筛选条件
    const filters = { queueStatus: 'NEEDS_INFO' as const, keyword: 'Selangor' }
    expect(model.buildKybCasesUrlWithFilters(filters)).toBe('/api/ops/kyb/cases?queueStatus=NEEDS_INFO&keyword=Selangor')
    const caseHref = model.buildKybCaseDetailHref(parsed.snapshot.cases[2]?.caseSafeKey ?? 'kyb-1', filters)
    expect(caseHref).toContain('queueStatus=NEEDS_INFO')
    expect(caseHref).toContain('keyword=Selangor')

    const filteredNeedsInfo = model.filterKybQueueCases(parsed.snapshot.cases, filters)
    expect(filteredNeedsInfo).toHaveLength(1)
    expect(filteredNeedsInfo[0]?.entitySummary.legalEntityName).toBe('Selangor Smart Lighting Mfg Sdn Bhd')

    // 两版字段差异计算
    const baseCase = parsed.snapshot.cases[0]
    if (!baseCase) throw new Error('missing baseCase')
    const latestCase = {
      ...baseCase,
      version: 3,
      lifecycleStatus: 'MORE_INFO_REQUESTED' as const,
      beneficialOwnerSummary: {
        ...baseCase.beneficialOwnerSummary,
        ownershipBreakdownSummary: '3 beneficial owners declared (50% / 30% / 20%)',
      },
      lastReviewerLabel: 'Chen Risk',
      lastDecisionReason: 'Requested updated shareholder chart',
      updatedAtUtc8: '2026-12-16 16:10:00 UTC+8',
    }
    const diffRows = model.computeKybCaseVersionDiff(baseCase, latestCase)
    const changedKeys = diffRows.filter((r) => r.changed).map((r) => r.fieldKey)
    expect(changedKeys).toEqual(
      expect.arrayContaining(['version', 'lifecycleStatus', 'beneficialOwnerSummary', 'lastReviewerLabel', 'lastDecisionReason', 'updatedAtUtc8']),
    )
    const entityDiff = diffRows.find((r) => r.fieldKey === 'entitySummary')
    expect(entityDiff?.changed).toBe(false)
  })
})

describe('OPS-KYB-REVIEW-VERSIONED · 路由会话门禁、四态守卫、并发 409 比对、筛查未接入高风险禁用与双视口交互验收', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    redirectMock.mockClear()
    localeRef.value = 'zh-CN'
    cookieTokenRef.value = undefined
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  async function renderNode(node: ReactNode): Promise<void> {
    await act(async () => {
      root.render(h(StrictMode, null, node))
    })
    await flushUi()
  }

  it('③ /kyb/[caseId] 专页：未登录 fail-closed 跳转 /login?next=...，有效 2FA 会话正常渲染且 UUID 路由参数全量脱敏，覆盖 loading/error 边界', async () => {
    const pageMod = await import('@/app/kyb/[caseId]/page')
    const loadingMod = await import('@/app/kyb/[caseId]/loading')
    const errorMod = await import('@/app/kyb/[caseId]/error')

    await expect(
      pageMod.default({
        params: Promise.resolve({ caseId: CASE_MEDIUM_UUID }),
      }),
    ).rejects.toThrow(`NEXT_REDIRECT:/login?next=${encodeURIComponent(`/kyb/${CASE_MEDIUM_UUID}`)}`)
    expect(redirectMock).toHaveBeenCalledWith(`/login?next=${encodeURIComponent(`/kyb/${CASE_MEDIUM_UUID}`)}`)

    cookieTokenRef.value = await createSignedOpsToken()
    const metaZh = await pageMod.generateMetadata({ params: Promise.resolve({ caseId: CASE_MEDIUM_UUID }) })
    expect(String(metaZh.title)).toContain('企业验证')
    expect(String(metaZh.title)).not.toMatch(RAW_UUID_RE)

    localeRef.value = 'en'
    const metaEn = await pageMod.generateMetadata({ params: Promise.resolve({ caseId: CASE_MEDIUM_UUID }) })
    expect(String(metaEn.title)).not.toMatch(CJK_RE)
    expect(String(metaEn.title)).not.toMatch(RAW_UUID_RE)

    localeRef.value = 'zh-CN'
    const pageElement = await pageMod.default({
      params: Promise.resolve({ caseId: CASE_MEDIUM_UUID }),
      searchParams: Promise.resolve({ queueStatus: 'PENDING' }),
    })
    const pageHtml = renderToStaticMarkup(pageElement)
    expect(pageHtml).toContain('data-kyb-review-state="ready"')
    expect(pageHtml).toContain('kyb.risk@platform.local')
    expect(pageHtml).not.toMatch(RAW_UUID_RE)
    expect(pageHtml).not.toMatch(FORBIDDEN_VISIBLE_CODE_RE)

    const loadingHtml = renderToStaticMarkup(h(loadingMod.default))
    expect(loadingHtml).toContain('data-kyb-review-state="loading"')
    expect(loadingHtml).toContain('aria-busy="true"')
    expect(loadingHtml).toContain('<progress')

    const resetSpy = vi.fn()
    await renderNode(h(errorMod.default, { error: new Error('kyb_upstream_500'), reset: resetSpy }))
    expect(host.querySelector('[data-kyb-review-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button')
    await act(async () => {
      retryBtn.click()
    })
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })

  it('④ 四态与无权/锁定态守卫：loading 骨架屏、500 按原筛选重试、200 empty、404/501 未接入诚实态、403/423 与只读岗位严格 0 写请求', async () => {
    const model = await import('@/app/kyb/kyb-review-model')
    const { KybReviewWorkbench } = await import('@/app/kyb/kyb-review-workbench')

    let resolveInitialFetch!: (resp: Response) => void
    const fetchMock = vi.fn().mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveInitialFetch = resolve
        }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await renderNode(
      h(KybReviewWorkbench, {
        locale: 'zh-CN',
        activeCaseParam: 'kyb-pending-1',
        currentStaffId: STAFF_PRIMARY_UUID,
        currentStaffRole: 'OPS_RISK',
        autoFetchOnMount: true,
        initialFilters: { queueStatus: 'NEEDS_INFO', keyword: 'Selangor' },
      }),
    )
    expect(host.querySelector('[data-kyb-review-state="loading"]')).not.toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/api/ops/kyb/cases?queueStatus=NEEDS_INFO&keyword=Selangor')

    // 首次返回 500 -> 渲染 error 态，点击重试必须保留 queueStatus=NEEDS_INFO&keyword=Selangor
    await act(async () => {
      resolveInitialFetch(new Response(JSON.stringify({ code: 'INTERNAL_ERROR' }), { status: 500 }))
    })
    await flushUi()
    expect(host.querySelector('[data-kyb-review-state="error"]')).not.toBeNull()

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          canWrite: true,
          screeningProviderConnected: true,
          cases: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )

    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-kyb-action="retry"]')
    await act(async () => {
      retryBtn.click()
    })
    await flushUi()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe('/api/ops/kyb/cases?queueStatus=NEEDS_INFO&keyword=Selangor')
    expect(host.querySelector('[data-kyb-review-state="empty"]')).not.toBeNull()

    // 404 与 501 -> not_connected 诚实态
    for (const status of [404, 501]) {
      fetchMock.mockResolvedValueOnce(new Response('{}', { status }))
      await renderNode(
        h(KybReviewWorkbench, {
          key: `nc-${status}`,
          locale: 'zh-CN',
          activeCaseParam: 'kyb-1',
          currentStaffId: STAFF_PRIMARY_UUID,
          currentStaffRole: 'OPS_RISK',
          autoFetchOnMount: true,
        }),
      )
      expect(host.querySelector('[data-kyb-review-state="not_connected"]')).not.toBeNull()
    }

    // 403 -> forbidden 无权限态；423 -> locked 队列访问受限态
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 403 }))
    await renderNode(
      h(KybReviewWorkbench, {
        key: 'forbidden-403',
        locale: 'zh-CN',
        activeCaseParam: 'kyb-1',
        currentStaffId: STAFF_PRIMARY_UUID,
        currentStaffRole: 'OPS_RISK',
        autoFetchOnMount: true,
      }),
    )
    expect(host.querySelector('[data-kyb-review-state="forbidden"]')).not.toBeNull()

    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 423 }))
    await renderNode(
      h(KybReviewWorkbench, {
        key: 'locked-423',
        locale: 'zh-CN',
        activeCaseParam: 'kyb-1',
        currentStaffId: STAFF_PRIMARY_UUID,
        currentStaffRole: 'OPS_RISK',
        autoFetchOnMount: true,
      }),
    )
    expect(host.querySelector('[data-kyb-review-state="locked"]')).not.toBeNull()

    // REVIEWER 只读角色打开案件详情 -> 展示只读横幅、提交按钮禁用，强行触发表单 submit 严格 0 写请求
    fetchMock.mockClear()
    const parsedRo = model.parseKybSnapshotPayload(buildSampleKybApiPayload(), { currentRole: 'REVIEWER' })
    if (!parsedRo.ok) throw new Error('expected ok')

    await renderNode(
      h(KybReviewWorkbench, {
        key: 'readonly-reviewer',
        locale: 'zh-CN',
        activeCaseParam: CASE_MEDIUM_UUID,
        currentStaffId: STAFF_PRIMARY_UUID,
        currentStaffRole: 'REVIEWER',
        initialSnapshot: parsedRo.snapshot,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )
    expect(host.querySelector('[data-kyb-readonly-guard="true"]')).not.toBeNull()
    const roForm = host.querySelector<HTMLFormElement>('form[data-kyb-decision-form]')
    if (roForm) {
      const submitBtn = roForm.querySelector<HTMLButtonElement>('button[data-kyb-action="submit-decision"]')
      expect(submitBtn?.disabled).toBe(true)
      await act(async () => {
        submitForm(roForm)
      })
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('⑤ 三档队列筛选保持、摘要零原始证件明文+临时授权提示、三类复核决定携带 expectedVersion 与原因 >=4 字校验及补件回读回执', async () => {
    const model = await import('@/app/kyb/kyb-review-model')
    const { KybReviewWorkbench } = await import('@/app/kyb/kyb-review-workbench')
    const parsed = model.parseKybSnapshotPayload(buildSampleKybApiPayload())
    if (!parsed.ok) throw new Error('expected ok')

    const writeFetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      return new Response(JSON.stringify({ ok: true, echoed: JSON.parse(String(init?.body ?? '{}')) }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', writeFetchMock)

    await renderNode(
      h(KybReviewWorkbench, {
        locale: 'zh-CN',
        activeCaseParam: CASE_MEDIUM_UUID,
        currentStaffId: STAFF_PRIMARY_UUID,
        currentStaffRole: 'OPS_RISK',
        initialSnapshot: parsed.snapshot,
        initialFilters: { queueStatus: 'PENDING' },
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    // 1. 验证详情页仅展示三类摘要与临时授权门禁提示，绝不出现原始证件正文与 36 位 UUID
    expect(host.querySelector('[data-kyb-entity-summary]')?.textContent).toContain('Penang Precision Industrial Sdn Bhd')
    expect(host.querySelector('[data-kyb-ubo-summary]')?.textContent).toContain('60% / 40%')
    expect(host.querySelector('[data-kyb-screening-card]')?.textContent).toContain('Clear on primary entity')
    const jitGate = mustQuery<HTMLElement>(host, '[data-kyb-jit-doc-gate]')
    expect(jitGate.querySelector('a[href*="jit="]')).not.toBeNull()
    expect(host.innerHTML).not.toContain('RAW_CERTIFICATE_FULL_OCR_BODY_MUST_NEVER_BE_EXPOSED_99881122')
    expect(host.innerHTML).not.toContain('TEST-FAKE-PASSPORT-774411')
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // 2. 切换三档队列筛选（PENDING -> NEEDS_INFO -> RESOLVED -> PENDING），验证筛选状态与链接参数保持不丢失
    const needsInfoTab = mustQuery<HTMLButtonElement>(host, 'button[data-kyb-queue-filter="NEEDS_INFO"]')
    await act(async () => {
      needsInfoTab.click()
    })
    expect(needsInfoTab.getAttribute('aria-pressed')).toBe('true')
    const needsInfoCaseKey = model.toDomSafeKybKey(CASE_NEEDS_INFO_UUID, 'kyb')
    const needsInfoLink = mustQuery<HTMLAnchorElement>(host, `a[data-kyb-case-link="${needsInfoCaseKey}"]`)
    expect(needsInfoLink.getAttribute('href') ?? '').toContain('queueStatus=NEEDS_INFO')

    const resolvedTab = mustQuery<HTMLButtonElement>(host, 'button[data-kyb-queue-filter="RESOLVED"]')
    await act(async () => {
      resolvedTab.click()
    })
    expect(resolvedTab.getAttribute('aria-pressed')).toBe('true')
    const resolvedCaseKey = model.toDomSafeKybKey(CASE_RESOLVED_UUID, 'kyb')
    expect(host.querySelector(`[data-kyb-queue-item="${resolvedCaseKey}"]`)).not.toBeNull()

    // 切回 PENDING 并在关键词中检索 Penang，提交后仍保持筛选条件不重置
    const pendingTab = mustQuery<HTMLButtonElement>(host, 'button[data-kyb-queue-filter="PENDING"]')
    await act(async () => {
      pendingTab.click()
    })
    const filterForm = mustQuery<HTMLFormElement>(host, 'form[data-kyb-filter-form]')
    const keywordInput = mustQuery<HTMLInputElement>(filterForm, 'input[name="keyword"]')
    await act(async () => {
      setControlValue(keywordInput, 'Penang')
      submitForm(filterForm)
    })
    expect(host.querySelector('[data-active-queue-status="PENDING"]')).not.toBeNull()
    expect(host.querySelector('[data-active-keyword="Penang"]')).not.toBeNull()

    // 3. 原因不足 4 字（如“放行”）提交 -> 严格 0 写请求拦截并标记 aria-invalid="true"
    const decisionForm = mustQuery<HTMLFormElement>(host, 'form[data-kyb-decision-form]')
    const reasonTextarea = mustQuery<HTMLTextAreaElement>(decisionForm, 'textarea[name="reason"]')
    expect(reasonTextarea.getAttribute('aria-invalid')).toBe('false')

    await act(async () => {
      setControlValue(reasonTextarea, '放行')
      submitForm(decisionForm)
    })
    expect(host.querySelector('[data-kyb-validation-error="REASON_TOO_SHORT"]')).not.toBeNull()
    expect(reasonTextarea.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(reasonTextarea)
    expect(writeFetchMock).not.toHaveBeenCalled()

    // 4. 选择“要求补件（REQUEST_MORE_INFO）”：未勾选补件项时 0 写请求拦截；勾选补件项 + >=4 字原因后携带 expectedVersion=2 提交
    const moreInfoRadio = mustQuery<HTMLInputElement>(decisionForm, 'input[type="radio"][name="decision"][value="REQUEST_MORE_INFO"]')
    await act(async () => {
      moreInfoRadio.click()
    })
    // 若有默认勾选项则先清空验证必选拦截
    for (const box of decisionForm.querySelectorAll<HTMLInputElement>('input[type="checkbox"][name="supplementItems"]')) {
      if (box.checked) {
        await act(async () => {
          box.click()
        })
      }
    }
    await act(async () => {
      setControlValue(reasonTextarea, '受益所有人股权穿透图缺少最终自然人签章页，需补充后复核')
      submitForm(decisionForm)
    })
    expect(host.querySelector('[data-kyb-validation-error="SUPPLEMENT_ITEMS_REQUIRED"]')).not.toBeNull()
    expect(writeFetchMock).not.toHaveBeenCalled()

    const uboSupplementBox = mustQuery<HTMLInputElement>(decisionForm, 'input[type="checkbox"][name="supplementItems"][value="BENEFICIAL_OWNER_DECLARATION"]')
    const utilitySupplementBox = mustQuery<HTMLInputElement>(decisionForm, 'input[type="checkbox"][name="supplementItems"][value="ADDRESS_UTILITY_STATEMENT"]')
    const guidanceInput = mustQuery<HTMLInputElement>(decisionForm, 'input[name="merchantGuidanceNote"]')

    await act(async () => {
      uboSupplementBox.click()
      utilitySupplementBox.click()
      setControlValue(guidanceInput, '请上传近三个月经营场所水电账单及全体受益所有人签字声明扫描件')
      submitForm(decisionForm)
    })
    await flushUi()

    expect(writeFetchMock).toHaveBeenCalledTimes(1)
    const moreInfoPayload = JSON.parse(String(writeFetchMock.mock.calls[0]?.[1]?.body ?? '{}')) as Record<string, unknown>
    expect(moreInfoPayload).toMatchObject({
      actionType: 'KYB_DECISION',
      decision: 'REQUEST_MORE_INFO',
      expectedVersion: 2,
      reason: '受益所有人股权穿透图缺少最终自然人签章页，需补充后复核',
      supplementChecklist: ['BENEFICIAL_OWNER_DECLARATION', 'ADDRESS_UTILITY_STATEMENT'],
      merchantGuidanceNote: '请上传近三个月经营场所水电账单及全体受益所有人签字声明扫描件',
    })

    // 校验补件决定回执字段：版本升至 v3、不放行收款、商户端可回读 ACTION_REQUIRED_SUPPLEMENT 与补件清单，且原队列筛选条件保持不丢失
    const moreInfoReceipt = mustQuery<HTMLElement>(host, '[data-kyb-decision-receipt]')
    expect(moreInfoReceipt.getAttribute('data-receipt-decision')).toBe('REQUEST_MORE_INFO')
    expect(moreInfoReceipt.getAttribute('data-receipt-merchant-status')).toBe('ACTION_REQUIRED_SUPPLEMENT')
    expect(moreInfoReceipt.getAttribute('data-receipt-payout-released')).toBe('false')
    expect(moreInfoReceipt.textContent ?? '').toContain('v3')
    expect(moreInfoReceipt.textContent ?? '').toContain('2026-12-16 16:15:30 UTC+8')
    expect(host.querySelector('[data-active-queue-status="PENDING"]')).not.toBeNull()
    expect(host.querySelector('[data-active-keyword="Penang"]')).not.toBeNull()

    // 5. 继续在同一案件 v3 基础上测试“放行（APPROVE）”与在另一案件上测试“拒绝（REJECT）”携带 expectedVersion 提交
    const approveRadio = mustQuery<HTMLInputElement>(decisionForm, 'input[type="radio"][name="decision"][value="APPROVE"]')
    await act(async () => {
      approveRadio.click()
      setControlValue(reasonTextarea, '商户已补齐受益所有人签章声明与地址账单，交叉核验一致予以放行')
      submitForm(decisionForm)
    })
    await flushUi()

    expect(writeFetchMock).toHaveBeenCalledTimes(2)
    const approvePayload = JSON.parse(String(writeFetchMock.mock.calls[1]?.[1]?.body ?? '{}')) as Record<string, unknown>
    expect(approvePayload).toMatchObject({
      actionType: 'KYB_DECISION',
      decision: 'APPROVE',
      expectedVersion: 3,
    })
    const approveReceipt = mustQuery<HTMLElement>(host, '[data-kyb-decision-receipt]')
    expect(approveReceipt.getAttribute('data-receipt-decision')).toBe('APPROVE')
    expect(approveReceipt.getAttribute('data-receipt-merchant-status')).toBe('VERIFIED')
    expect(approveReceipt.getAttribute('data-receipt-payout-released')).toBe('true')
    expect(approveReceipt.textContent ?? '').toContain('v4')

    // 重置筛选切换到高风险案件（筛查已连接态）执行“拒绝（REJECT）”
    const resetFiltersBtn = mustQuery<HTMLButtonElement>(host, 'button[data-kyb-action="reset-filters"]')
    await act(async () => {
      resetFiltersBtn.click()
    })
    const highCaseKey = model.toDomSafeKybKey(CASE_HIGH_UUID, 'kyb')
    const highCaseLink = mustQuery<HTMLAnchorElement>(host, `a[data-kyb-case-link="${highCaseKey}"]`)
    await act(async () => {
      highCaseLink.click()
    })
    await flushUi()

    const highDecisionForm = mustQuery<HTMLFormElement>(host, 'form[data-kyb-decision-form]')
    const rejectRadio = mustQuery<HTMLInputElement>(highDecisionForm, 'input[type="radio"][name="decision"][value="REJECT"]')
    const highReasonTextarea = mustQuery<HTMLTextAreaElement>(highDecisionForm, 'textarea[name="reason"]')
    await act(async () => {
      rejectRadio.click()
      setControlValue(highReasonTextarea, '经交叉核查注册主体编号与登记机关档案不符，拒绝准入')
      submitForm(highDecisionForm)
    })
    await flushUi()

    expect(writeFetchMock).toHaveBeenCalledTimes(3)
    const rejectPayload = JSON.parse(String(writeFetchMock.mock.calls[2]?.[1]?.body ?? '{}')) as Record<string, unknown>
    expect(rejectPayload).toMatchObject({
      actionType: 'KYB_DECISION',
      decision: 'REJECT',
      expectedVersion: 1,
    })
    const rejectReceipt = mustQuery<HTMLElement>(host, '[data-kyb-decision-receipt]')
    expect(rejectReceipt.getAttribute('data-receipt-decision')).toBe('REJECT')
    expect(rejectReceipt.getAttribute('data-receipt-merchant-status')).toBe('VERIFICATION_DECLINED')
    expect(rejectReceipt.getAttribute('data-receipt-payout-released')).toBe('false')
  })

  it('⑥ 乐观并发版本 409 Conflict：展示“这次复核没有写入”、原生 <dialog> 两版差异比对与 Escape 焦点回退、localDraft 保留及“按最新版本重新复核”闭环', async () => {
    const model = await import('@/app/kyb/kyb-review-model')
    const { KybReviewWorkbench } = await import('@/app/kyb/kyb-review-workbench')
    const parsed = model.parseKybSnapshotPayload(buildSampleKybApiPayload())
    if (!parsed.ok) throw new Error('expected ok')

    const conflictFetchMock = vi
      .fn()
      .mockImplementationOnce(async () => {
        return new Response(
          JSON.stringify({
            code: 'VERSION_CONFLICT',
            expectedVersion: 2,
            latestVersion: 3,
            latestCase: {
              caseId: CASE_MEDIUM_UUID,
              tenantId: TENANT_ALPHA_UUID,
              queueBucket: 'NEEDS_INFO',
              lifecycleStatus: 'MORE_INFO_REQUESTED',
              riskLevel: 'medium',
              version: 3,
              caseLocked: false,
              entitySummary: {
                legalEntityName: 'Penang Precision Industrial Sdn Bhd',
                registrationJurisdiction: 'MY',
                registrationNumberMasked: '202401****99',
                incorporationYear: '2024',
                industryCategory: 'Industrial Machinery',
              },
              beneficialOwnerSummary: {
                uboCount: 3,
                ownershipBreakdownSummary: '3 beneficial owners declared (50% / 30% / 20%)',
                controlStructureSummary: 'Updated corporate shareholder chart uploaded by merchant',
              },
              screeningSummary: {
                screeningProviderConnected: true,
                hitSummary: 'Re-screened on updated shareholder structure: 0 sanctions hits',
                lastScreenedAt: '2026-12-16T08:05:00.000Z',
              },
              requestedSupplements: ['AUTHORIZED_SIGNATORY_LETTER'],
              lastReviewerLabel: 'Chen Risk',
              lastDecisionReason: 'Concurrent reviewer requested signatory authorization letter',
              updatedAt: '2026-12-16T08:10:00.000Z',
            },
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        )
      })
      .mockImplementationOnce(async (_url: string, init?: RequestInit) => {
        return new Response(JSON.stringify({ ok: true, echoed: JSON.parse(String(init?.body ?? '{}')) }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      })
    vi.stubGlobal('fetch', conflictFetchMock)

    await renderNode(
      h(KybReviewWorkbench, {
        locale: 'zh-CN',
        activeCaseParam: CASE_MEDIUM_UUID,
        currentStaffId: STAFF_PRIMARY_UUID,
        currentStaffRole: 'OPS_RISK',
        initialSnapshot: parsed.snapshot,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    expect(host.querySelector('[data-kyb-loaded-version="2"]')).not.toBeNull()

    const decisionForm = mustQuery<HTMLFormElement>(host, 'form[data-kyb-decision-form]')
    const moreInfoRadio = mustQuery<HTMLInputElement>(decisionForm, 'input[type="radio"][name="decision"][value="REQUEST_MORE_INFO"]')
    await act(async () => {
      moreInfoRadio.click()
    })

    const uboBox = mustQuery<HTMLInputElement>(decisionForm, 'input[type="checkbox"][name="supplementItems"][value="BENEFICIAL_OWNER_DECLARATION"]')
    if (!uboBox.checked) {
      await act(async () => {
        uboBox.click()
      })
    }
    const reasonTextarea = mustQuery<HTMLTextAreaElement>(decisionForm, 'textarea[name="reason"]')
    const guidanceInput = mustQuery<HTMLInputElement>(decisionForm, 'input[name="merchantGuidanceNote"]')
    const draftReasonText = '核查发现第二层控股股东登记年份待补充说明，请补交声明文件'
    const draftGuidanceText = '请附上加盖公章的股东穿透声明'

    await act(async () => {
      setControlValue(reasonTextarea, draftReasonText)
      setControlValue(guidanceInput, draftGuidanceText)
      submitForm(decisionForm)
    })
    await flushUi()

    // 1. 命中 409 Conflict：立即展示“这次复核没有写入”，绝不覆盖服务端最新决定，零强制覆盖按钮，且 localDraft 完整保留
    expect(conflictFetchMock).toHaveBeenCalledTimes(1)
    const firstSent = JSON.parse(String(conflictFetchMock.mock.calls[0]?.[1]?.body ?? '{}')) as Record<string, unknown>
    expect(firstSent.expectedVersion).toBe(2)

    const conflictBanner = mustQuery<HTMLElement>(host, '[data-kyb-conflict-banner]')
    expect(conflictBanner.textContent ?? '').toContain('这次复核没有写入')
    expect(conflictBanner.textContent ?? '').toContain('v2')
    expect(conflictBanner.textContent ?? '').toContain('v3')
    expect(host.querySelector('[data-kyb-local-draft-preserved="true"]')).not.toBeNull()
    expect(host.querySelector('[data-kyb-action="force-overwrite"]')).toBeNull()
    expect(host.querySelector('[data-kyb-decision-receipt]')).toBeNull()

    expect(reasonTextarea.value).toBe(draftReasonText)
    expect(guidanceInput.value).toBe(draftGuidanceText)
    expect(uboBox.checked).toBe(true)

    // 2. 点击“对比两版依据”打开原生 <dialog>：校验无冗余 ARIA、并排高亮变更字段、展示保留草稿，以及 Escape 关闭并归还焦点
    const compareTriggerBtn = mustQuery<HTMLButtonElement>(host, 'button[data-kyb-action="open-version-compare"]')
    compareTriggerBtn.focus()
    await act(async () => {
      compareTriggerBtn.click()
    })
    await flushUi()

    const compareDialog = mustQuery<HTMLDialogElement>(host, 'dialog#kyb-version-compare-dialog')
    expect(compareDialog.open).toBe(true)
    expect(compareDialog.getAttribute('role')).toBeNull()
    expect(compareDialog.getAttribute('aria-modal')).toBeNull()
    expect(compareDialog.getAttribute('aria-labelledby')).toBeTruthy()

    const changedRows = compareDialog.querySelectorAll('[data-diff-changed="true"]')
    expect(changedRows.length).toBeGreaterThanOrEqual(4)
    expect(compareDialog.textContent ?? '').toContain('50% / 30% / 20%')
    expect(compareDialog.textContent ?? '').toContain('Chen Risk')
    expect(compareDialog.querySelector('[data-kyb-dialog-local-draft]')?.textContent ?? '').toContain(draftReasonText)

    await act(async () => {
      const cancelEv = new Event('cancel', { cancelable: true })
      if (compareDialog.dispatchEvent(cancelEv) && compareDialog.open) {
        compareDialog.close()
      }
    })
    await flushUi()
    expect(compareDialog.open).toBe(false)
    expect(document.activeElement).toBe(compareTriggerBtn)

    // 3. 点击“按最新版本重新复核”：工作台基线升级为服务端最新版 v3、清除冲突横幅，且 localDraft 继续保留不丢失
    const reloadLatestBtn = mustQuery<HTMLButtonElement>(host, 'button[data-kyb-action="reload-latest-version"]')
    await act(async () => {
      reloadLatestBtn.click()
    })
    await flushUi()

    expect(host.querySelector('[data-kyb-conflict-banner]')).toBeNull()
    expect(host.querySelector('[data-kyb-loaded-version="3"]')).not.toBeNull()
    expect(host.querySelector('[data-kyb-ubo-summary]')?.textContent ?? '').toContain('50% / 30% / 20%')
    expect(reasonTextarea.value).toBe(draftReasonText)
    expect(guidanceInput.value).toBe(draftGuidanceText)
    expect(uboBox.checked).toBe(true)

    // 4. 在 v3 最新依据上再次提交 -> 携带 expectedVersion: 3 写入成功并生成 v4 回执
    await act(async () => {
      submitForm(decisionForm)
    })
    await flushUi()

    expect(conflictFetchMock).toHaveBeenCalledTimes(2)
    const secondSent = JSON.parse(String(conflictFetchMock.mock.calls[1]?.[1]?.body ?? '{}')) as Record<string, unknown>
    expect(secondSent).toMatchObject({
      actionType: 'KYB_DECISION',
      decision: 'REQUEST_MORE_INFO',
      expectedVersion: 3,
      reason: draftReasonText,
    })
    const finalReceipt = mustQuery<HTMLElement>(host, '[data-kyb-decision-receipt]')
    expect(finalReceipt.textContent ?? '').toContain('v4')
  })

  it('⑦ 制裁筛查服务商未接入（screeningProviderConnected === false）：诚实提示不可放行高风险项，高风险案件放行严格禁用、说明原因且 0 写请求', async () => {
    const model = await import('@/app/kyb/kyb-review-model')
    const { KybReviewWorkbench } = await import('@/app/kyb/kyb-review-workbench')
    const parsedDisconnected = model.parseKybSnapshotPayload(buildSampleKybApiPayload({ screeningProviderConnected: false }), {
      forceScreeningDisconnected: true,
    })
    if (!parsedDisconnected.ok) throw new Error('expected ok')

    const writeFetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    vi.stubGlobal('fetch', writeFetchMock)

    await renderNode(
      h(KybReviewWorkbench, {
        locale: 'zh-CN',
        activeCaseParam: CASE_HIGH_UUID,
        currentStaffId: STAFF_PRIMARY_UUID,
        currentStaffRole: 'OPS_SUPER_ADMIN',
        screeningProviderConnected: false,
        initialSnapshot: parsedDisconnected.snapshot,
        nowProvider: () => FIXED_NOW_MS,
      }),
    )

    // 1. 筛查卡片诚实显示“服务商未接入，不可放行高风险项”，绝不伪造 0 命中
    const screeningCard = mustQuery<HTMLElement>(host, '[data-kyb-screening-card]')
    expect(screeningCard.getAttribute('data-kyb-screening-unconnected')).toBe('true')
    expect(screeningCard.textContent ?? '').toContain('服务商未接入，不可放行高风险项')
    expect(screeningCard.textContent ?? '').not.toContain('0 sanctions')

    // 2. 高风险案件（riskLevel === 'high'）：放行单选与放行提交按钮严格 disabled，并展示明确禁用原因说明
    const decisionForm = mustQuery<HTMLFormElement>(host, 'form[data-kyb-decision-form]')
    const approveRadio = mustQuery<HTMLInputElement>(decisionForm, 'input[type="radio"][name="decision"][value="APPROVE"]')
    const submitBtn = mustQuery<HTMLButtonElement>(decisionForm, 'button[data-kyb-action="submit-decision"]')
    const blockReason = mustQuery<HTMLElement>(host, '[data-kyb-high-risk-block-reason]')

    expect(approveRadio.disabled).toBe(true)
    expect(submitBtn.disabled).toBe(true)
    expect(blockReason.textContent?.trim().length).toBeGreaterThan(8)

    // 3. 即便填写合法原因并强行派发 submit 事件，也必须被模型守卫拦截且保持严格 0 写请求
    const reasonTextarea = mustQuery<HTMLTextAreaElement>(decisionForm, 'textarea[name="reason"]')
    await act(async () => {
      setControlValue(reasonTextarea, '试图在筛查未接入时强行放行高风险跨境物流案件')
      submitForm(decisionForm)
    })
    expect(host.querySelector('[data-kyb-validation-error="HIGH_RISK_SCREENING_UNCONNECTED"]')).not.toBeNull()
    expect(writeFetchMock).not.toHaveBeenCalled()

    // 4. 切换为“拒绝（REJECT）”则允许正常提交（而放行单选依旧保持 disabled）
    const rejectRadio = mustQuery<HTMLInputElement>(decisionForm, 'input[type="radio"][name="decision"][value="REJECT"]')
    await act(async () => {
      rejectRadio.click()
    })
    expect(approveRadio.disabled).toBe(true)
    expect(submitBtn.disabled).toBe(false)

    await act(async () => {
      setControlValue(reasonTextarea, '上游制裁筛查未接入且跨境高风险主体股权存疑，依规予以拒绝')
      submitForm(decisionForm)
    })
    await flushUi()

    expect(writeFetchMock).toHaveBeenCalledTimes(1)
    const rejectSent = JSON.parse(String(writeFetchMock.mock.calls[0]?.[1]?.body ?? '{}')) as Record<string, unknown>
    expect(rejectSent.decision).toBe('REJECT')
  })

  it('⑧ 1440 桌面与 390 移动双视口零横向溢出、全交互控件 min-h-11（>=44px）、英文界面零中文残留（含 This review was not saved）与全 DOM 零 UUID 泄漏', async () => {
    const model = await import('@/app/kyb/kyb-review-model')
    const { KybReviewWorkbench } = await import('@/app/kyb/kyb-review-workbench')
    const parsed = model.parseKybSnapshotPayload(buildSampleKybApiPayload({ screeningProviderConnected: false }), {
      forceScreeningDisconnected: true,
    })
    if (!parsed.ok) throw new Error('expected ok')

    // 英文环境下验证 409 Conflict 提示 "This review was not saved"、筛查未接入诚实文案及 390 移动卡片模式
    const enConflictFetch = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: 'VERSION_CONFLICT',
          expectedVersion: 2,
          latestVersion: 3,
          latestCase: {
            ...buildSampleKybApiPayload({ screeningProviderConnected: false }).cases[0],
            version: 3,
            lastReviewerLabel: 'Alex Risk',
            lastDecisionReason: 'Updated entity registry verification note',
            updatedAt: '2026-12-16T08:12:00.000Z',
          },
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      ),
    )
    vi.stubGlobal('fetch', enConflictFetch)

    for (const mode of ['desktop', 'mobile'] as const) {
      await renderNode(
        h(KybReviewWorkbench, {
          key: `en-${mode}`,
          locale: 'en',
          activeCaseParam: CASE_MEDIUM_UUID,
          currentStaffId: STAFF_PRIMARY_UUID,
          currentStaffRole: 'OPS_RISK',
          screeningProviderConnected: false,
          initialSnapshot: parsed.snapshot,
          viewportMode: mode,
          nowProvider: () => FIXED_NOW_MS,
        }),
      )

      expect(host.textContent ?? '').not.toMatch(CJK_RE)
      expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
      expect(host.innerHTML).not.toContain('100vw')

      const controls = host.querySelectorAll('button, select, textarea, input:not([type="radio"]):not([type="checkbox"])')
      expect(controls.length).toBeGreaterThan(5)
      for (const ctrl of controls) {
        expect(ctrl.className, `控件缺少 min-h-11 (${mode}): ${ctrl.tagName}`).toContain('min-h-11')
      }

      if (mode === 'mobile') {
        const decisionForm = mustQuery<HTMLFormElement>(host, 'form[data-kyb-decision-form]')
        const rejectRadio = mustQuery<HTMLInputElement>(decisionForm, 'input[type="radio"][name="decision"][value="REJECT"]')
        const reasonTextarea = mustQuery<HTMLTextAreaElement>(decisionForm, 'textarea[name="reason"]')
        await act(async () => {
          rejectRadio.click()
          setControlValue(reasonTextarea, 'Entity registration mismatch detected during manual check')
          submitForm(decisionForm)
        })
        await flushUi()

        const conflictBanner = mustQuery<HTMLElement>(host, '[data-kyb-conflict-banner]')
        expect(conflictBanner.textContent ?? '').toContain('This review was not saved')

        const openCompareBtn = mustQuery<HTMLButtonElement>(host, 'button[data-kyb-action="open-version-compare"]')
        await act(async () => {
          openCompareBtn.click()
        })
        await flushUi()

        const compareDialog = mustQuery<HTMLDialogElement>(host, 'dialog#kyb-version-compare-dialog')
        expect(compareDialog.open).toBe(true)
        expect(compareDialog.querySelector('[data-kyb-version-diff-cards]')).not.toBeNull()
        expect(compareDialog.textContent ?? '').not.toMatch(CJK_RE)
        expect(compareDialog.innerHTML).not.toMatch(RAW_UUID_RE)
      }
    }
  })
})
