// @vitest-environment happy-dom
// ADM-FACT-SOURCE-ADJUDICATE 独立验收测试（J2-03 TDD 先行 · UI-OV-09b 事实来源对照与冲突裁决）：
// 1. 路由完整度与卫生门禁：page.tsx（requireSession + AppShell）、loading.tsx（aria-busy + reduced-motion）、'use client' error.tsx（role="alert" + 零内部凭据泄露）、Tokens v2 零硬编码色值、双语 100% 键对称且英文零中文、零内部代号或模拟/演示字样；
// 2. 纯模型分组与排序：按 (subjectType, subjectId, attributeKey) 配对来源 A（新抽取候选）与来源 B（既有档案/目录基线），按风险等级优先排序，精准识别原产地/认证/合规高风险项、多值可并存项与 36 字符 UUID 脱敏；
// 3. 真实 API 接线与双列并排对照：挂载自动请求 GET /api/merchant/facts（cache: 'no-store'），左右并排展示来源 A / B，DOM textContent 与 innerHTML 零 36 字符 UUID 泄露，全部交互控件 min-h-11；
// 4. 原产地与高风险认证强制证据门禁：未填写证据文号/证书编号时点击采用来源 A 或两条都保留严格拦截（零 POST、aria-invalid="true"、role="alert"），填写合法证书编号并通过原生 <dialog> 二次确认后调用 POST /api/merchant/facts/[factId]/confirm（JSON body "{}"）并立即 GET 回读校验一致性；
// 5. 全裁决分支与错误恢复：覆盖采用来源 A、采用来源 B、两条都保留（keep-both）、拒绝抽取（必填拒绝原因备注，空白拦截）、稍后核实（defer）、回读不一致告警，以及 GET/POST 403/409/503 错误提示与重试恢复。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = resolve(HERE, '../src')
const ROUTE_DIR = resolve(ADMIN_SRC, 'app/facts/adjudicate')

const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

type Locale = 'zh-CN' | 'en'

interface AdjudicableFactRow {
  id: string
  subjectType: string
  subjectId: string | null
  subjectLabel: string | null
  attributeKey: string
  valueDisplay: string
  riskLevel: string
  status: string
  effectiveStatus: 'pending' | 'confirmed' | 'expired' | 'rejected' | 'superseded'
  effectiveExpired: boolean
  validUntil: string | null
  updatedAtIso: string
  hasVerifiedEvidence?: boolean
  evidenceCount?: number
  evidenceDocumentRef?: string | null
  sourceFileName?: string | null
  sourcePage?: number | null
  sourceExcerpt?: string | null
}

interface AdjudicableFactsSnapshot {
  utcToday: string
  counts: {
    pending: number
    confirmed: number
    expired: number
    rejected: number
  }
  items: AdjudicableFactRow[]
}

interface AdjudicationConflictGroup {
  groupKey: string
  subjectType: string
  subjectLabel: string
  attributeKey: string
  riskLevel: 'HIGH' | 'MEDIUM' | 'LOW'
  highRiskCategory: 'origin' | 'certification' | 'compliance' | 'general-high' | 'standard'
  requiresEvidence: boolean
  canKeepBoth: boolean
  hasValueConflict: boolean
  sourceA: AdjudicableFactRow | null
  sourceB: AdjudicableFactRow | null
}

interface FactAdjudicateModelMod {
  scrubUuidText: (input: string | null | undefined, fallback?: string) => string
  formatFactReferenceCode: (rawId: string) => string
  classifyHighRiskCategory: (fact: Pick<AdjudicableFactRow, 'attributeKey' | 'riskLevel'>) => AdjudicationConflictGroup['highRiskCategory']
  isHighRiskOriginOrCertFact: (fact: Pick<AdjudicableFactRow, 'attributeKey' | 'riskLevel'>) => boolean
  validateEvidenceReference: (evidenceRef: string | null | undefined) => boolean
  isConfirmationBlockedByEvidence: (fact: AdjudicableFactRow, providedEvidenceRef?: string | null) => boolean
  buildAdjudicationConflictGroups: (items: readonly AdjudicableFactRow[]) => AdjudicationConflictGroup[]
  verifyConfirmReadback: (snapshot: AdjudicableFactsSnapshot | null | undefined, confirmedFactId: string) => { consistent: boolean; statusFound: string | null }
}

interface FactAdjudicateWorkbenchProps {
  locale: string
  initialSnapshot?: AdjudicableFactsSnapshot | null
}

interface RouteErrorBoundaryProps {
  error: Error & { digest?: string }
  reset: () => void
}

async function loadRouteModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ resolve(ROUTE_DIR, fileName))) as T
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (v && typeof v === 'object') Object.assign(out, flattenStrings(v, key))
  }
  return out
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  setter?.call(textarea, value)
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
}

const SKU_SUBJECT_UUID = '91a00000-1111-4000-8000-000000000901'

const ORIGIN_CANDIDATE_A: AdjudicableFactRow = {
  id: '3c000000-0000-4000-8000-000000000301',
  subjectType: 'PRODUCT',
  subjectId: SKU_SUBJECT_UUID,
  subjectLabel: `LED High-Bay 200W (${SKU_SUBJECT_UUID})`,
  attributeKey: 'country_of_origin',
  valueDisplay: 'Vietnam (Haiphong Assembly Plant)',
  riskLevel: 'MEDIUM',
  status: 'DRAFT',
  effectiveStatus: 'pending',
  effectiveExpired: false,
  validUntil: '2027-06-30',
  updatedAtIso: '2026-12-15T06:00:00.000Z',
  sourceFileName: 'customs-packing-list-2026Q4.pdf',
  sourcePage: 2,
}

const ORIGIN_BASELINE_B: AdjudicableFactRow = {
  id: '3c000000-0000-4000-8000-000000000302',
  subjectType: 'PRODUCT',
  subjectId: SKU_SUBJECT_UUID,
  subjectLabel: 'LED High-Bay 200W',
  attributeKey: 'country_of_origin',
  valueDisplay: 'China (Shenzhen Factory)',
  riskLevel: 'HIGH',
  status: 'CONFIRMED',
  effectiveStatus: 'confirmed',
  effectiveExpired: false,
  validUntil: '2027-12-31',
  updatedAtIso: '2026-11-20T09:00:00.000Z',
}

const CERT_CANDIDATE_A: AdjudicableFactRow = {
  id: '3c000000-0000-4000-8000-000000000401',
  subjectType: 'COMPANY',
  subjectId: null,
  subjectLabel: 'CE LVD Certificate',
  attributeKey: 'cert_ce_lvd',
  valueDisplay: 'EN 60598-2-1:2025 Outdoor Luminaire Report',
  riskLevel: 'HIGH',
  status: 'DRAFT',
  effectiveStatus: 'pending',
  effectiveExpired: false,
  validUntil: '2027-10-15',
  updatedAtIso: '2026-12-15T05:00:00.000Z',
  sourceFileName: 'tuv-ce-2026.pdf',
  sourcePage: 5,
}

const CERT_BASELINE_B: AdjudicableFactRow = {
  id: '3c000000-0000-4000-8000-000000000402',
  subjectType: 'COMPANY',
  subjectId: null,
  subjectLabel: 'CE LVD Certificate',
  attributeKey: 'cert_ce_lvd',
  valueDisplay: 'EN 60598-1:2024 General Luminaire Report',
  riskLevel: 'MEDIUM',
  status: 'CONFIRMED',
  effectiveStatus: 'confirmed',
  effectiveExpired: false,
  validUntil: '2027-03-01',
  updatedAtIso: '2026-08-12T10:00:00.000Z',
}

const LOW_LINES_CANDIDATE_A: AdjudicableFactRow = {
  id: '3c000000-0000-4000-8000-000000000501',
  subjectType: 'COMPANY',
  subjectId: null,
  subjectLabel: 'SMT Assembly Lines',
  attributeKey: 'assembly_lines',
  valueDisplay: `8 High-Speed SMT Lines (Batch ${SKU_SUBJECT_UUID})`,
  riskLevel: 'LOW',
  status: 'DRAFT',
  effectiveStatus: 'pending',
  effectiveExpired: false,
  validUntil: null,
  updatedAtIso: '2026-12-15T04:00:00.000Z',
}

const LOW_LINES_BASELINE_B: AdjudicableFactRow = {
  id: '3c000000-0000-4000-8000-000000000502',
  subjectType: 'COMPANY',
  subjectId: null,
  subjectLabel: 'SMT Assembly Lines',
  attributeKey: 'assembly_lines',
  valueDisplay: '6 High-Speed SMT Lines',
  riskLevel: 'LOW',
  status: 'CONFIRMED',
  effectiveStatus: 'confirmed',
  effectiveExpired: false,
  validUntil: null,
  updatedAtIso: '2026-06-01T08:00:00.000Z',
}

const ADJUDICATE_SNAPSHOT: AdjudicableFactsSnapshot = {
  utcToday: '2026-12-15',
  counts: { pending: 3, confirmed: 3, expired: 0, rejected: 0 },
  items: [LOW_LINES_BASELINE_B, LOW_LINES_CANDIDATE_A, CERT_BASELINE_B, CERT_CANDIDATE_A, ORIGIN_BASELINE_B, ORIGIN_CANDIDATE_A],
}

describe('ADM-FACT-SOURCE-ADJUDICATE · UI-OV-09b 事实来源对照、高风险原产地证据门禁与冲突裁决回读', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchSpy = vi.fn<typeof fetch>()

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', fetchSpy.mockReset().mockRejectedValue(new Error('Unexpected network request')))
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  async function mountWithIntl(locale: Locale, node: ReactNode) {
    const providerProps = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: node }
    await act(async () => root.render(h(NextIntlClientProvider, providerProps)))
  }

  it('路由与模块结构齐全，满足 Tokens v2、RSC 纯模型隔离、双语 100% 对称与零内部代号/假数据字样', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'fact-adjudicate-model.ts',
      'fact-adjudicate-workbench.tsx',
      'source-comparison-panel.tsx',
      'adjudication-decision-dialog.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(resolve(ROUTE_DIR, file)), `缺少 app/facts/adjudicate/${file}`).toBe(true)
    }

    const pageSrc = readFileSync(resolve(ROUTE_DIR, 'page.tsx'), 'utf8')
    expect(pageSrc).not.toMatch(/^['"]use client['"]/m)
    expect(pageSrc).toContain('requireSession')
    expect(pageSrc).toContain('AppShell')

    const modelSrc = readFileSync(resolve(ROUTE_DIR, 'fact-adjudicate-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const errorSrc = readFileSync(resolve(ROUTE_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    for (const entry of readdirSync(ROUTE_DIR)) {
      if (!entry.endsWith('.ts') && !entry.endsWith('.tsx')) continue
      const src = readFileSync(resolve(ROUTE_DIR, entry), 'utf8')
      expect(src, `${entry} 不得包含硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, `${entry} 不得包含 rgb/hsl 硬编码色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(src, `${entry} 不得包含任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(resolve(ROUTE_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(resolve(ROUTE_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `英文文案不得残留中文：${k}`).not.toMatch(/[\u4e00-\u9fff]/)
    }

    for (const [k, v] of Object.entries({ ...zhFlat, ...enFlat })) {
      expect(v, `文案禁止泄露内部代号或模拟字样：${k}`).not.toMatch(
        /\b(?:UI-OV-09b|UI-OV-09|OT09|OX09|FRZ09|OTFACT|OTDENY|OXCHOSE|OXLATER|R3|L09|L12|simulated|demo)\b|模拟|演示/i,
      )
    }
  })

  it.each(['zh-CN', 'en'] as const)('%s · loading.tsx 与 error.tsx 符合无障碍边界规范且绝不泄露内部错误凭据', async (locale) => {
    const loadingMod = await loadRouteModule<{ default: ComponentType }>('loading.tsx')
    await mountWithIntl(locale, h(loadingMod.default))

    const loadingRegion = host.querySelector<HTMLElement>('[data-route-state="loading"]')
    expect(loadingRegion).not.toBeNull()
    expect(loadingRegion?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')
    if (locale === 'en') {
      expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    }

    const errorMod = await loadRouteModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')
    const reset = vi.fn()
    const leakyError = Object.assign(new Error('FATAL postgres://merchant_admin:topsecret@pg.internal/prod SELECT * FROM merchant_facts'), {
      digest: 'FACT_ADJ_5021',
      stack: 'Error: internal-secret\n    at /srv/admin/facts/secret.ts:19:3',
    })

    await mountWithIntl(locale, h(errorMod.default, { error: leakyError, reset }))
    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('main')).toBeNull()

    const renderedText = host.textContent ?? ''
    expect(renderedText).not.toContain('postgres://')
    expect(renderedText).not.toContain('topsecret')
    expect(renderedText).not.toContain('SELECT * FROM merchant_facts')
    expect(renderedText).toContain('FACT_ADJ_5021')
    if (locale === 'en') {
      expect(renderedText).not.toMatch(/[\u4e00-\u9fff]/)
    }

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(reset).toHaveBeenCalledTimes(1)

    const backLink = host.querySelector<HTMLAnchorElement>('a[data-route-action="facts-home"]')
    expect(backLink?.getAttribute('href')).toBe('/facts')
    expect(backLink?.className).toContain('min-h-11')
  })

  it('纯模型准确配对来源 A/B、识别原产地与认证高风险证据门禁、判定多值并存资格、脱敏 UUID 并校验回读一致性', async () => {
    const model = await loadRouteModule<FactAdjudicateModelMod>('fact-adjudicate-model.ts')

    // UUID 彻底脱敏
    expect(model.scrubUuidText(`Product ${SKU_SUBJECT_UUID} verified`)).not.toMatch(RAW_UUID_RE)
    expect(model.formatFactReferenceCode(ORIGIN_CANDIDATE_A.id)).not.toMatch(RAW_UUID_RE)
    expect(model.formatFactReferenceCode(ORIGIN_CANDIDATE_A.id)).toContain('000301')

    // 原产地即使数据库 riskLevel 为 MEDIUM 也必须升级纳入高风险强制证据守卫
    expect(model.classifyHighRiskCategory(ORIGIN_CANDIDATE_A)).toBe('origin')
    expect(model.isHighRiskOriginOrCertFact(ORIGIN_CANDIDATE_A)).toBe(true)
    expect(model.classifyHighRiskCategory(CERT_CANDIDATE_A)).toBe('certification')
    expect(model.isHighRiskOriginOrCertFact(LOW_LINES_CANDIDATE_A)).toBe(false)

    // 证据编号校验与阻断逻辑
    expect(model.validateEvidenceReference('')).toBe(false)
    expect(model.validateEvidenceReference('   ')).toBe(false)
    expect(model.validateEvidenceReference('CO-VN-2026-8812')).toBe(true)
    expect(model.isConfirmationBlockedByEvidence(ORIGIN_CANDIDATE_A, '')).toBe(true)
    expect(model.isConfirmationBlockedByEvidence(ORIGIN_CANDIDATE_A, 'CO-VN-2026-8812')).toBe(false)
    expect(model.isConfirmationBlockedByEvidence(LOW_LINES_CANDIDATE_A, '')).toBe(false)

    // 冲突分组、风险排序与 keep-both 资格（原产地单值不可两条并存，CE 证书多值可并存）
    const groups = model.buildAdjudicationConflictGroups(ADJUDICATE_SNAPSHOT.items)
    expect(groups).toHaveLength(3)
    expect(groups[0]?.riskLevel).toBe('HIGH')
    expect(groups[2]?.attributeKey).toBe('assembly_lines')
    for (const g of groups) {
      expect(g.groupKey).not.toMatch(RAW_UUID_RE)
      expect(g.subjectLabel).not.toMatch(RAW_UUID_RE)
    }

    const originGroup = groups.find((g) => g.attributeKey === 'country_of_origin')
    const certGroup = groups.find((g) => g.attributeKey === 'cert_ce_lvd')
    expect(originGroup?.requiresEvidence).toBe(true)
    expect(originGroup?.canKeepBoth).toBe(false)
    expect(originGroup?.sourceA?.id).toBe(ORIGIN_CANDIDATE_A.id)
    expect(originGroup?.sourceB?.id).toBe(ORIGIN_BASELINE_B.id)

    expect(certGroup?.requiresEvidence).toBe(true)
    expect(certGroup?.canKeepBoth).toBe(true)

    // 回读一致性校验
    expect(model.verifyConfirmReadback(ADJUDICATE_SNAPSHOT, ORIGIN_CANDIDATE_A.id)).toEqual({
      consistent: false,
      statusFound: 'DRAFT',
    })
    const confirmedSnapshot: AdjudicableFactsSnapshot = {
      ...ADJUDICATE_SNAPSHOT,
      items: ADJUDICATE_SNAPSHOT.items.map((item) =>
        item.id === ORIGIN_CANDIDATE_A.id ? { ...item, status: 'CONFIRMED', effectiveStatus: 'confirmed' } : item,
      ),
    }
    expect(model.verifyConfirmReadback(confirmedSnapshot, ORIGIN_CANDIDATE_A.id)).toEqual({
      consistent: true,
      statusFound: 'CONFIRMED',
    })
  })

  it.each(['zh-CN', 'en'] as const)(
    '%s · 挂载自动请求 GET /api/merchant/facts（no-store），并排展示来源 A/B，DOM 零 36 字符 UUID 泄露且全交互控件 >=44px',
    async (locale) => {
      const seenGets: Array<{ url: string; cache: RequestCache | undefined }> = []
      fetchSpy.mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : new URL(input.url).pathname
        const method = (init?.method ?? 'GET').toUpperCase()
        if (url === '/api/merchant/facts' && method === 'GET') {
          seenGets.push({ url, cache: init?.cache })
          return Response.json(ADJUDICATE_SNAPSHOT)
        }
        throw new Error(`Unexpected request: ${method} ${url}`)
      })

      const mod = await loadRouteModule<{ FactAdjudicateWorkbench: ComponentType<FactAdjudicateWorkbenchProps> }>('fact-adjudicate-workbench.tsx')
      await mountWithIntl(locale, h(mod.FactAdjudicateWorkbench, { locale }))

      expect(seenGets).toEqual([{ url: '/api/merchant/facts', cache: 'no-store' }])

      const sourceACard = host.querySelector<HTMLElement>('[data-source-card="source-a"]')
      const sourceBCard = host.querySelector<HTMLElement>('[data-source-card="source-b"]')
      expect(sourceACard).not.toBeNull()
      expect(sourceBCard).not.toBeNull()

      // 验证全部渲染出的 DOM textContent 与 innerHTML 绝无 36 字符 UUID 泄露
      expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
      expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

      if (locale === 'en') {
        expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }

      // 所有可交互控件均具备 min-h-11 (>=44px)
      const controls = Array.from(host.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea'))
      expect(controls.length).toBeGreaterThan(0)
      for (const ctrl of controls) {
        expect(ctrl.className, `控件缺少 min-h-11: ${ctrl.tagName} ${ctrl.outerHTML.slice(0, 80)}`).toContain('min-h-11')
      }
    },
  )

  it('原产地高风险项未附证据时严格阻断确认（零 POST）；补充原产地证书编号后经原生 <dialog> 确认并校验 GET 回读一致', async () => {
    let originConfirmedOnServer = false
    const calls: Array<{ method: string; url: string; body: string | undefined; contentType: string | null }> = []

    fetchSpy.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : new URL(input.url).pathname
      const method = (init?.method ?? 'GET').toUpperCase()
      const headers = new Headers(init?.headers)
      calls.push({
        method,
        url,
        body: typeof init?.body === 'string' ? init.body : undefined,
        contentType: headers.get('content-type'),
      })

      if (url === `/api/merchant/facts/${ORIGIN_CANDIDATE_A.id}/confirm` && method === 'POST') {
        originConfirmedOnServer = true
        return Response.json({
          fact: {
            ...ORIGIN_CANDIDATE_A,
            status: 'CONFIRMED',
            effectiveStatus: 'confirmed',
            updatedAtIso: '2026-12-15T07:00:00.000Z',
          },
        })
      }

      if (url === '/api/merchant/facts' && method === 'GET') {
        return Response.json({
          ...ADJUDICATE_SNAPSHOT,
          counts: originConfirmedOnServer ? { pending: 2, confirmed: 4, expired: 0, rejected: 0 } : ADJUDICATE_SNAPSHOT.counts,
          items: ADJUDICATE_SNAPSHOT.items.map((item) =>
            originConfirmedOnServer && item.id === ORIGIN_CANDIDATE_A.id
              ? { ...item, status: 'CONFIRMED', effectiveStatus: 'confirmed', updatedAtIso: '2026-12-15T07:00:00.000Z' }
              : item,
          ),
        })
      }

      throw new Error(`Unexpected request: ${method} ${url}`)
    })

    const mod = await loadRouteModule<{ FactAdjudicateWorkbench: ComponentType<FactAdjudicateWorkbenchProps> }>('fact-adjudicate-workbench.tsx')
    await mountWithIntl('zh-CN', h(mod.FactAdjudicateWorkbench, { locale: 'zh-CN', initialSnapshot: ADJUDICATE_SNAPSHOT }))

    // 定位原产地冲突组并选中
    const queueButtons = Array.from(host.querySelectorAll<HTMLButtonElement>('button[data-conflict-item]'))
    const originBtn = queueButtons.find((btn) => btn.textContent?.includes('country_of_origin'))
    expect(originBtn).toBeDefined()
    await act(async () => originBtn?.click())

    expect(host.querySelector('[data-high-risk-guard][data-high-risk-category="origin"]')).not.toBeNull()
    expect(host.querySelector<HTMLButtonElement>('button[data-adjudicate-action="keep-both"]')?.disabled).toBe(true)

    // 1. 未填证据编号时点击「采用来源 A」：必须被客户端门禁拦截，绝不打开确认弹窗、绝不发 POST
    const adoptABtn = host.querySelector<HTMLButtonElement>('button[data-adjudicate-action="adopt-a"]')
    await act(async () => adoptABtn?.click())

    expect(calls).toHaveLength(0)
    expect(host.querySelector('dialog[data-adjudicate-dialog="confirm"][open]')).toBeNull()
    const evidenceInput = host.querySelector<HTMLInputElement>('input[data-evidence-input]')
    expect(evidenceInput?.getAttribute('aria-invalid')).toBe('true')
    const evidenceAlert = host.querySelector<HTMLElement>('[data-evidence-error="true"]')
    expect(evidenceAlert?.getAttribute('role')).toBe('alert')

    // 2. 填写原产地证书编号后再次点击「采用来源 A」：打开原生 <dialog> 二次确认（先不发请求）
    await act(async () => {
      if (evidenceInput) setInputValue(evidenceInput, 'CO-VN-2026-88901')
    })
    expect(evidenceInput?.getAttribute('aria-invalid')).not.toBe('true')

    await act(async () => {
      adoptABtn?.focus()
      adoptABtn?.click()
    })
    expect(calls).toHaveLength(0)

    const confirmDialog = host.querySelector<HTMLDialogElement>('dialog[data-adjudicate-dialog="confirm"][open]')
    expect(confirmDialog).not.toBeNull()

    // Esc 取消弹窗不发请求且归还焦点
    await act(async () => {
      confirmDialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(confirmDialog?.hasAttribute('open')).toBe(false)
    expect(document.activeElement).toBe(adoptABtn)
    expect(calls).toHaveLength(0)

    // 3. 重新打开并点击确认提交：发送 POST /api/merchant/facts/<id>/confirm（精确空对象 JSON）并立即 GET 回读校验一致
    await act(async () => adoptABtn?.click())
    const submitConfirmBtn = host.querySelector<HTMLButtonElement>('button[data-dialog-submit="confirm"]')
    await act(async () => submitConfirmBtn?.click())

    expect(calls).toEqual([
      {
        method: 'POST',
        url: `/api/merchant/facts/${ORIGIN_CANDIDATE_A.id}/confirm`,
        body: '{}',
        contentType: 'application/json',
      },
      {
        method: 'GET',
        url: '/api/merchant/facts',
        body: undefined,
        contentType: null,
      },
    ])

    const receipt = host.querySelector<HTMLElement>('[data-adjudicate-receipt]')
    expect(receipt?.getAttribute('data-receipt-outcome')).toBe('adopt-a')
    expect(receipt?.getAttribute('data-readback-status')).toBe('consistent')
    expect(receipt?.textContent).toContain('CO-VN-2026-88901')
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('完整覆盖两条都保留（keep-both）、采用来源 B（adopt-b 回读一致）、拒绝抽取（必填备注校验）与稍后核实（defer）', async () => {
    let certConfirmedOnServer = false
    const calls: string[] = []

    fetchSpy.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : new URL(input.url).pathname
      const method = (init?.method ?? 'GET').toUpperCase()
      calls.push(`${method} ${url}`)

      if (url === `/api/merchant/facts/${CERT_CANDIDATE_A.id}/confirm` && method === 'POST') {
        certConfirmedOnServer = true
        return Response.json({
          fact: { ...CERT_CANDIDATE_A, status: 'CONFIRMED', effectiveStatus: 'confirmed' },
        })
      }

      if (url === '/api/merchant/facts' && method === 'GET') {
        return Response.json({
          ...ADJUDICATE_SNAPSHOT,
          items: ADJUDICATE_SNAPSHOT.items.map((item) =>
            certConfirmedOnServer && item.id === CERT_CANDIDATE_A.id ? { ...item, status: 'CONFIRMED', effectiveStatus: 'confirmed' } : item,
          ),
        })
      }

      throw new Error(`Unexpected request: ${method} ${url}`)
    })

    const mod = await loadRouteModule<{ FactAdjudicateWorkbench: ComponentType<FactAdjudicateWorkbenchProps> }>('fact-adjudicate-workbench.tsx')
    await mountWithIntl('en', h(mod.FactAdjudicateWorkbench, { locale: 'en', initialSnapshot: ADJUDICATE_SNAPSHOT }))

    // 1. 选中 CE 证书组（多值可并存 + 高风险认证需证书编号）：执行 keep-both
    const findGroupButton = (attr: string) =>
      Array.from(host.querySelectorAll<HTMLButtonElement>('button[data-conflict-item]')).find((b) => b.textContent?.includes(attr))

    await act(async () => findGroupButton('cert_ce_lvd')?.click())
    const keepBothBtn = host.querySelector<HTMLButtonElement>('button[data-adjudicate-action="keep-both"]')
    expect(keepBothBtn?.disabled).toBe(false)

    const evidenceInput = host.querySelector<HTMLInputElement>('input[data-evidence-input]')
    await act(async () => {
      if (evidenceInput) setInputValue(evidenceInput, 'TUV-CE-2026-5509')
    })
    await act(async () => keepBothBtn?.click())
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-dialog-submit="confirm"]')?.click())

    expect(calls).toEqual([`POST /api/merchant/facts/${CERT_CANDIDATE_A.id}/confirm`, 'GET /api/merchant/facts'])
    expect(host.querySelector('[data-adjudicate-receipt]')?.getAttribute('data-receipt-outcome')).toBe('keep-both')
    expect(host.querySelector('[data-adjudicate-receipt]')?.getAttribute('data-readback-status')).toBe('consistent')

    // 2. 选中产线组（低风险）：测试拒绝（OTDENY）空白备注拦截与填写后提交
    calls.length = 0
    await act(async () => findGroupButton('assembly_lines')?.click())
    const rejectBtn = host.querySelector<HTMLButtonElement>('button[data-adjudicate-action="reject"]')
    await act(async () => rejectBtn?.click())

    const rejectDialog = host.querySelector<HTMLDialogElement>('dialog[data-adjudicate-dialog="reject"][open]')
    expect(rejectDialog).not.toBeNull()

    const submitRejectBtn = rejectDialog?.querySelector<HTMLButtonElement>('button[data-dialog-submit="reject"]')
    await act(async () => submitRejectBtn?.click())
    expect(calls).toHaveLength(0)
    expect(rejectDialog?.querySelector('[data-reject-error="true"]')?.getAttribute('role')).toBe('alert')
    const rejectTextarea = rejectDialog?.querySelector<HTMLTextAreaElement>('textarea[data-reject-note]')
    expect(rejectTextarea?.getAttribute('aria-invalid')).toBe('true')

    await act(async () => {
      if (rejectTextarea) setTextareaValue(rejectTextarea, 'Brochure OCR misread workshop count from draft table.')
    })
    await act(async () => submitRejectBtn?.click())
    expect(calls).toHaveLength(0)
    expect(host.querySelector('[data-adjudicate-receipt]')?.getAttribute('data-receipt-outcome')).toBe('reject')

    // 3. 选中原产地组：测试采用来源 B（保留已确认目录基线 + GET 回读核验基线一致）
    await act(async () => findGroupButton('country_of_origin')?.click())
    const adoptBBtn = host.querySelector<HTMLButtonElement>('button[data-adjudicate-action="adopt-b"]')
    await act(async () => adoptBBtn?.click())
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-dialog-submit="confirm"]')?.click())

    expect(calls).toEqual(['GET /api/merchant/facts'])
    expect(host.querySelector('[data-adjudicate-receipt]')?.getAttribute('data-receipt-outcome')).toBe('adopt-b')
    expect(host.querySelector('[data-adjudicate-receipt]')?.getAttribute('data-readback-status')).toBe('consistent')

    // 4. 测试稍后核实（defer）：不发 POST，标记为 deferred 并可在筛选标签查看
    calls.length = 0
    await act(async () => findGroupButton('country_of_origin')?.click())
    const deferBtn = host.querySelector<HTMLButtonElement>('button[data-adjudicate-action="defer"]')
    await act(async () => deferBtn?.click())
    expect(calls).toHaveLength(0)
    expect(host.querySelector('[data-adjudicate-receipt]')?.getAttribute('data-receipt-outcome')).toBe('defer')

    const deferredFilter = host.querySelector<HTMLButtonElement>('button[data-queue-filter="deferred"]')
    await act(async () => deferredFilter?.click())
    const deferredItems = host.querySelectorAll('button[data-conflict-item][data-conflict-deferred="true"]')
    expect(deferredItems.length).toBe(1)
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('当确认后 GET 回读状态仍为 DRAFT（回读不一致）或接口返回 403/409/503 时，准确展示告警并支持一键重试恢复', async () => {
    let mode: '503-get' | '403-post' | '409-post' | 'stale-readback' | 'consistent-readback' = '503-get'

    fetchSpy.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : new URL(input.url).pathname
      const method = (init?.method ?? 'GET').toUpperCase()

      if (url === '/api/merchant/facts' && method === 'GET') {
        if (mode === '503-get') {
          return Response.json({ error: { code: 'external_unavailable', message: 'Database unavailable' } }, { status: 503 })
        }
        if (mode === 'consistent-readback') {
          return Response.json({
            ...ADJUDICATE_SNAPSHOT,
            items: ADJUDICATE_SNAPSHOT.items.map((item) =>
              item.id === LOW_LINES_CANDIDATE_A.id ? { ...item, status: 'CONFIRMED', effectiveStatus: 'confirmed' } : item,
            ),
          })
        }
        return Response.json(ADJUDICATE_SNAPSHOT)
      }

      if (url === `/api/merchant/facts/${LOW_LINES_CANDIDATE_A.id}/confirm` && method === 'POST') {
        if (mode === '403-post') {
          return Response.json({ error: { code: 'forbidden', message: 'Permission denied' } }, { status: 403 })
        }
        if (mode === '409-post') {
          return Response.json({ error: { code: 'conflict', message: 'Evidence required or fact expired' } }, { status: 409 })
        }
        return Response.json({
          fact: { ...LOW_LINES_CANDIDATE_A, status: 'CONFIRMED', effectiveStatus: 'confirmed' },
        })
      }

      throw new Error(`Unexpected request: ${method} ${url}`)
    })

    const mod = await loadRouteModule<{ FactAdjudicateWorkbench: ComponentType<FactAdjudicateWorkbenchProps> }>('fact-adjudicate-workbench.tsx')
    await mountWithIntl('zh-CN', h(mod.FactAdjudicateWorkbench, { locale: 'zh-CN' }))

    // 1. GET 503 展示错误横幅并可通过重试恢复加载
    const getErrorAlert = host.querySelector<HTMLElement>('[data-adjudicate-error][data-error-code="503"]')
    expect(getErrorAlert?.getAttribute('role')).toBe('alert')
    const retryGetBtn = host.querySelector<HTMLButtonElement>('button[data-adjudicate-retry]')
    expect(retryGetBtn?.className).toContain('min-h-11')

    mode = '403-post'
    await act(async () => retryGetBtn?.click())
    expect(host.querySelector('[data-adjudicate-error]')).toBeNull()

    // 2. 选中低风险条目提交确认：403 权限不足提示
    const selectLowGroup = () =>
      Array.from(host.querySelectorAll<HTMLButtonElement>('button[data-conflict-item]')).find((b) => b.textContent?.includes('assembly_lines'))

    await act(async () => selectLowGroup()?.click())
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-adjudicate-action="adopt-a"]')?.click())
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-dialog-submit="confirm"]')?.click())
    expect(host.querySelector('[data-adjudicate-error][data-error-code="403"]')?.getAttribute('role')).toBe('alert')

    // 3. 重试触发 409 冲突告警
    mode = '409-post'
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-adjudicate-retry]')?.click())
    expect(host.querySelector('[data-adjudicate-error][data-error-code="409"]')?.getAttribute('role')).toBe('alert')

    // 4. 重试触发 POST 200 但 GET 回读仍为 DRAFT（回读不一致告警）
    mode = 'stale-readback'
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-adjudicate-retry]')?.click())
    expect(host.querySelector('[data-adjudicate-error][data-error-code="readback-mismatch"]')?.getAttribute('role')).toBe('alert')

    // 5. 再次重试回读一致，彻底恢复成功并呈现一致回执
    mode = 'consistent-readback'
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-adjudicate-retry]')?.click())
    expect(host.querySelector('[data-adjudicate-error]')).toBeNull()
    expect(host.querySelector('[data-adjudicate-receipt]')?.getAttribute('data-readback-status')).toBe('consistent')
  })
})
