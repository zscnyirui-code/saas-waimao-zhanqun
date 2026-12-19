// @vitest-environment happy-dom
// ADM-FACTS-INTAKE-PARSE 独立验收测试（J2-03 TDD 先红后锁再绿）：
// 1. 路由与代码卫生：page.tsx（requireSession + AppShell + LocalDemoNotice）、loading.tsx、'use client' error.tsx、纯同构模型、Tokens v2 零硬编码色值、双语 100% 递归对称、英文零中文、零内部规格代号泄露；
// 2. 解析结果预览、PDF 智能解析能力诚实降级（未配置时标注待开通且零伪造结果）、源表格列 -> 事实标准字段映射下拉（缺任一必填字段时禁用确认按钮且 0 请求）、失败任务重试 POST /api/parse-jobs/[jobId]/retry 从 failed 流转为 queued；
// 3. 失败行行内修正后仅针对失败行单独重新提交（已通过行绝不重复入库），候选事实一键全选同来源批量确认、无驳回原因严格阻断驳回，以及 /facts/dnt 禁译词库入口；
// 4. 唯一证据事实下游引用影响核对（站点页面 + 报价单清单与诚实零引用空态），证据缺失双路径处置（补传新证据编号 / 原生 <dialog> 确认降级为未核实）；
// 5. 403 只读成员门禁、500 失败保留修正草稿可重试、防连点同步互斥锁、36 位 UUID 全量脱敏、全交互控件 min-h-11 与 1440/390 双视口防横向溢出守卫。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = resolve(HERE, '../src')
const ROUTE_DIR = resolve(ADMIN_SRC, 'app/facts/intake-parse')

const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const FORBIDDEN_INTERNAL_CODE_RE =
  /\b(?:UI-DK-\d+|UI-DX-\d+|UI-OV-\d+|D10|D35|D36|RD0[1-9]|B-005|A3-\d+|B1-\d+|B2-\d+|C9-\d+|L09|L12|R3)\b|不展示写死假数|本地预览模拟|就绪（模拟）|本地接管演练|本地草稿演练|绝不展示虚构成功率/

type Locale = 'zh-CN' | 'en'
type ParseJobBackendStatus = 'PENDING' | 'PROCESSING' | 'DONE' | 'PARTIAL' | 'FAILED'
type ParseJobDisplayStatus = 'queued' | 'processing' | 'completed' | 'failed'
type ParseFileScanStatus = 'CLEAN' | 'PENDING' | 'REJECTED'
type StandardFactFieldKey = 'unmapped' | 'attributeKey' | 'valueDisplay' | 'evidenceSource' | 'subjectType' | 'validUntil'
type RequiredMappingFieldKey = 'attributeKey' | 'valueDisplay' | 'evidenceSource'
type CandidateFactStatus = 'pending' | 'confirmed' | 'rejected' | 'unverified'
type RowValidationErrorCode = 'invalid_attribute_key' | 'empty_value' | 'missing_evidence_source' | 'invalid_valid_until'

interface IntakeParseJobRecord {
  readonly jobId: string
  readonly fileName: string
  readonly mimeType: string
  readonly status: ParseJobBackendStatus
  readonly attempt: number
  readonly scanStatus: ParseFileScanStatus
  readonly errorCode: string | null
  readonly errorDetail?: string | null
  readonly factsProposed: number
  readonly updatedAt?: string | null
}

interface SheetColumnDescriptor {
  readonly columnId: string
  readonly headerLabel: string
  readonly sampleValues: readonly string[]
}

interface SheetPreviewRow {
  readonly rowId: string
  readonly rowNumber: number
  readonly cells: Readonly<Record<string, string>>
}

interface SheetParsePreview {
  readonly jobId: string
  readonly fileName: string
  readonly columns: readonly SheetColumnDescriptor[]
  readonly rows: readonly SheetPreviewRow[]
}

type ColumnMappingState = Readonly<Record<string, StandardFactFieldKey>>

interface FailedIntakeRowDraft {
  readonly rowId: string
  readonly rowNumber: number
  readonly sourceFileName: string
  readonly subjectType: 'COMPANY' | 'PRODUCT' | 'BRAND' | 'FACTORY'
  readonly attributeKey: string
  readonly valueDisplay: string
  readonly evidenceSource: string
  readonly validUntil: string
  readonly errorCodes: readonly RowValidationErrorCode[]
}

interface IntakeCandidateFact {
  readonly id: string
  readonly subjectType: 'COMPANY' | 'PRODUCT' | 'BRAND' | 'FACTORY'
  readonly subjectId: string | null
  readonly subjectLabel: string | null
  readonly attributeKey: string
  readonly valueDisplay: string
  readonly sourceKey: string
  readonly sourceLabel: string
  readonly status: CandidateFactStatus
  readonly validUntil: string | null
  readonly evidenceCount: number
  readonly evidenceMissing: boolean
  readonly evidenceDocumentRef: string | null
  readonly rejectionReason?: string | null
  readonly updatedAtIso: string
}

interface DownstreamPageImpact {
  readonly pageRef: string
  readonly route: string
  readonly titleLabel: string
  readonly versionLabel: string
}

interface DownstreamQuoteImpact {
  readonly quoteRef: string
  readonly quoteNumber: string
  readonly buyerLabel: string
  readonly statusLabel: string
}

interface SoleEvidenceImpactReport {
  readonly factId: string
  readonly pages: readonly DownstreamPageImpact[]
  readonly quotes: readonly DownstreamQuoteImpact[]
}

interface IntakeParseModelMod {
  readonly DNT_ROUTE: '/facts/dnt'
  readonly FACTS_LEDGER_ROUTE: '/facts'
  readonly REQUIRED_MAPPING_FIELDS: readonly RequiredMappingFieldKey[]
  scrubUuidText: (input: string | null | undefined, fallback?: string) => string
  formatReferenceBadge: (prefix: 'JOB' | 'FCT' | 'EVD' | 'PAG' | 'QTE', rawId: string) => string
  resolveDocumentParserAvailability: (documentParserConfigured: boolean) => {
    readonly spreadsheetEnabled: true
    readonly pdfStatus: 'enabled' | 'pending_activation'
  }
  mapParseJobDisplayStatus: (status: ParseJobBackendStatus) => ParseJobDisplayStatus
  buildParseJobRetryEndpoint: (jobId: string) => string | null
  applyParseJobRetryResult: (
    jobs: readonly IntakeParseJobRecord[],
    failedJobId: string,
    nextJob: { readonly id: string; readonly attempt: number; readonly status: ParseJobBackendStatus },
  ) => IntakeParseJobRecord[]
  validateColumnMapping: (mapping: ColumnMappingState) => {
    readonly canProceed: boolean
    readonly missingRequiredFields: readonly RequiredMappingFieldKey[]
    readonly duplicateFields: readonly Exclude<StandardFactFieldKey, 'unmapped'>[]
  }
  validateIntakeRowDraft: (
    draft: Pick<FailedIntakeRowDraft, 'attributeKey' | 'valueDisplay' | 'evidenceSource' | 'validUntil'>,
  ) => readonly RowValidationErrorCode[]
  partitionMappedPreviewRows: (
    preview: SheetParsePreview,
    mapping: ColumnMappingState,
    alreadyImportedRowIds: ReadonlySet<string>,
  ) => { readonly readyRows: FailedIntakeRowDraft[]; readonly failedRows: FailedIntakeRowDraft[] }
  selectCandidateIdsBySource: (candidates: readonly IntakeCandidateFact[], sourceKey: string) => string[]
  validateRejectionReason: (rawReason: string) => boolean
  validateNewEvidenceCode: (rawCode: string) => boolean
  isSoleEvidenceFact: (candidate: Pick<IntakeCandidateFact, 'evidenceCount'>) => boolean
}

interface IntakeParseWorkbenchProps {
  readonly locale: Locale
  readonly documentParserConfigured?: boolean
  readonly readOnlyMember?: boolean
  readonly autoFetch?: boolean
  readonly initialColumnMapping?: ColumnMappingState
  readonly initialJobs?: readonly IntakeParseJobRecord[]
  readonly initialSheetPreview?: SheetParsePreview | null
  readonly initialCandidates?: readonly IntakeCandidateFact[]
  readonly initialImpactByFactId?: Readonly<Record<string, SoleEvidenceImpactReport>>
}

interface RouteErrorBoundaryProps {
  error: Error & { digest?: string }
  reset: () => void
}

async function loadRouteModule<T>(fileName: string): Promise<T> {
  const abs = resolve(ROUTE_DIR, fileName)
  if (!existsSync(abs)) {
    throw new Error(`Missing required module: apps/admin/src/app/facts/intake-parse/${fileName}`)
  }
  return (await import(/* @vite-ignore */ abs)) as T
}

function mustQuery<T extends Element>(container: ParentNode, selector: string): T {
  const el = container.querySelector<T>(selector)
  if (!el) {
    throw new Error(`Expected element matching selector: ${selector}`)
  }
  return el
}

function collectFiles(dir: string): string[] {
  const out: string[] = []
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectFiles(abs))
    else if (entry.isFile()) out.push(abs)
  }
  return out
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

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function setSelectValue(select: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
  setter?.call(select, value)
  select.value = value
  select.dispatchEvent(new Event('input', { bubbles: true }))
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

const SAMPLE_SHEET_PREVIEW: SheetParsePreview = {
  jobId: 'b1000004-0000-4000-8000-000000000101',
  fileName: 'factory-audit-2026Q4.xlsx',
  columns: [
    { columnId: 'col_a', headerLabel: '指标代码', sampleValues: ['factory_area_sqm', 'Invalid Key!!'] },
    { columnId: 'col_b', headerLabel: '核定参数值', sampleValues: ['18500 sqm', ''] },
    { columnId: 'col_c', headerLabel: '原始单证出处', sampleValues: ['audit-sheet-2026.xlsx#R2', 'audit-sheet-2026.xlsx#R3'] },
    { columnId: 'col_d', headerLabel: '有效期截止', sampleValues: ['2027-12-31', '2027-12-31'] },
  ],
  rows: [
    {
      rowId: 'row-valid-1',
      rowNumber: 2,
      cells: {
        col_a: 'factory_area_sqm',
        col_b: '18500 sqm',
        col_c: 'audit-sheet-2026.xlsx#R2',
        col_d: '2027-12-31',
      },
    },
    {
      rowId: 'row-invalid-2',
      rowNumber: 3,
      cells: {
        col_a: 'Invalid Key!!',
        col_b: '',
        col_c: 'audit-sheet-2026.xlsx#R3',
        col_d: '2027-12-31',
      },
    },
  ],
}

const COMPLETE_MAPPING: ColumnMappingState = {
  col_a: 'attributeKey',
  col_b: 'valueDisplay',
  col_c: 'evidenceSource',
  col_d: 'validUntil',
}

describe('ADM-FACTS-INTAKE-PARSE · 资料进件解析预览、列映射修正重提、批量候选复核与唯一证据影响专页', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchSpy = vi.fn<typeof fetch>()

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', fetchSpy.mockReset().mockRejectedValue(new Error('Unexpected network call')))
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

  it('1. 路由与模块文件齐全，遵循 Tokens v2 零硬编码色值、纯模型无客户端指令、双语 100% 递归对称与零内部编号泄露', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'intake-parse-model.ts',
      'intake-parse-dialogs.tsx',
      'intake-parse-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const rel of requiredFiles) {
      expect(existsSync(resolve(ROUTE_DIR, rel)), `缺少必需文件 ${rel}`).toBe(true)
    }

    const pageSrc = readFileSync(resolve(ROUTE_DIR, 'page.tsx'), 'utf8')
    expect(pageSrc).toContain('requireSession')
    expect(pageSrc).toContain('AppShell')
    expect(pageSrc).toContain('isUnprovisionedLocalDemoSession')
    expect(pageSrc).toContain('LocalDemoNotice')
    expect(pageSrc).toContain('force-dynamic')

    const errorSrc = readFileSync(resolve(ROUTE_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const modelSrc = readFileSync(resolve(ROUTE_DIR, 'intake-parse-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    for (const absFile of collectFiles(ROUTE_DIR)) {
      const content = readFileSync(absFile, 'utf8')
      const rel = absFile.slice(ROUTE_DIR.length + 1)
      expect(content, `${rel} 严禁硬编码十六进制色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${rel} 严禁 rgb()/hsl() 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(content, `${rel} 严禁魔法字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(content, `${rel} 严禁内部规格或画框代号泄露`).not.toMatch(FORBIDDEN_INTERNAL_CODE_RE)
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(resolve(ROUTE_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(resolve(ROUTE_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).length).toBeGreaterThan(30)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `zh-CN 空字符串: ${k}`).not.toBe('')
      expect(v, `zh-CN 内部编号泄露: ${k}`).not.toMatch(FORBIDDEN_INTERNAL_CODE_RE)
    }
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `en 空字符串: ${k}`).not.toBe('')
      expect(v, `en 残留中文: ${k}`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `en 内部编号泄露: ${k}`).not.toMatch(FORBIDDEN_INTERNAL_CODE_RE)
    }
  })

  it.each(['zh-CN', 'en'] as const)('2. %s · loading.tsx 与 error.tsx 满足无障碍骨架、role="alert" 零堆栈凭据泄露与 >=44px 重试恢复', async (locale) => {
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
    const internalErr = Object.assign(new Error('FATAL postgres://user:pass@db.internal/app SELECT * FROM fact'), {
      digest: 'DIGEST_77102',
      stack: 'Error: internal-stack-trace\n    at /srv/admin/internal.ts:19:4',
    })

    await mountWithIntl(locale, h(errorMod.default, { error: internalErr, reset }))
    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('main')).toBeNull()

    const rendered = host.textContent ?? ''
    expect(rendered).not.toContain('postgres://')
    expect(rendered).not.toContain('SELECT * FROM fact')
    expect(rendered).not.toContain('internal-stack-trace')
    if (locale === 'en') {
      expect(rendered).not.toMatch(/[\u4e00-\u9fff]/)
    }

    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(reset).toHaveBeenCalledTimes(1)

    const factsLink = mustQuery<HTMLAnchorElement>(host, 'a[href="/facts"]')
    expect(factsLink.className).toContain('min-h-11')
  })

  it('3. 纯领域模型精准处理 36 位 UUID 脱敏、PDF 能力探测、列映射必填/重复校验、行级字段分流与同来源筛选', async () => {
    const model = await loadRouteModule<IntakeParseModelMod>('intake-parse-model.ts')

    const rawText = '任务 b1000004-0000-4000-8000-000000000889 关联主体 91a00000-1111-4000-8000-000000000901'
    const scrubbed = model.scrubUuidText(rawText)
    expect(scrubbed).not.toMatch(RAW_UUID_RE)
    expect(scrubbed).toContain('REF-000889')
    expect(scrubbed).toContain('REF-000901')
    expect(model.formatReferenceBadge('JOB', 'b1000004-0000-4000-8000-000000000011')).toBe('JOB-000011')

    expect(model.resolveDocumentParserAvailability(false)).toEqual({
      spreadsheetEnabled: true,
      pdfStatus: 'pending_activation',
    })
    expect(model.resolveDocumentParserAvailability(true)).toEqual({
      spreadsheetEnabled: true,
      pdfStatus: 'enabled',
    })

    const incomplete = model.validateColumnMapping({ col_a: 'attributeKey', col_b: 'valueDisplay', col_c: 'unmapped' })
    expect(incomplete.canProceed).toBe(false)
    expect(incomplete.missingRequiredFields).toEqual(['evidenceSource'])

    const duplicated = model.validateColumnMapping({
      col_a: 'attributeKey',
      col_b: 'attributeKey',
      col_c: 'valueDisplay',
      col_d: 'evidenceSource',
    })
    expect(duplicated.canProceed).toBe(false)
    expect(duplicated.duplicateFields).toContain('attributeKey')

    const validMap = model.validateColumnMapping(COMPLETE_MAPPING)
    expect(validMap.canProceed).toBe(true)
    expect(validMap.missingRequiredFields).toEqual([])

    const partitioned = model.partitionMappedPreviewRows(SAMPLE_SHEET_PREVIEW, COMPLETE_MAPPING, new Set())
    expect(partitioned.readyRows.map((r) => r.rowId)).toEqual(['row-valid-1'])
    expect(partitioned.failedRows.map((r) => r.rowId)).toEqual(['row-invalid-2'])
    expect(partitioned.failedRows[0]?.errorCodes).toContain('invalid_attribute_key')
    expect(partitioned.failedRows[0]?.errorCodes).toContain('empty_value')

    const skippedAlreadyImported = model.partitionMappedPreviewRows(SAMPLE_SHEET_PREVIEW, COMPLETE_MAPPING, new Set(['row-valid-1']))
    expect(skippedAlreadyImported.readyRows).toHaveLength(0)
    expect(skippedAlreadyImported.failedRows.map((r) => r.rowId)).toEqual(['row-invalid-2'])

    const multiEvdCandidate: IntakeCandidateFact = {
      id: '3c000000-0000-4000-8000-000000000701',
      subjectType: 'COMPANY',
      subjectId: null,
      subjectLabel: null,
      attributeKey: 'employee_count',
      valueDisplay: '320',
      sourceKey: 'audit-a.xlsx',
      sourceLabel: 'audit-a.xlsx',
      status: 'pending',
      validUntil: null,
      evidenceCount: 2,
      evidenceMissing: false,
      evidenceDocumentRef: 'EV-2026-01',
      updatedAtIso: '2026-12-17T08:00:00.000Z',
    }
    const confirmedCandidate: IntakeCandidateFact = {
      id: '3c000000-0000-4000-8000-000000000702',
      subjectType: 'COMPANY',
      subjectId: null,
      subjectLabel: null,
      attributeKey: 'founded_year',
      valueDisplay: '2011',
      sourceKey: 'audit-a.xlsx',
      sourceLabel: 'audit-a.xlsx',
      status: 'confirmed',
      validUntil: null,
      evidenceCount: 2,
      evidenceMissing: false,
      evidenceDocumentRef: 'EV-2026-02',
      updatedAtIso: '2026-12-17T08:00:00.000Z',
    }
    const soleEvdCandidate: IntakeCandidateFact = {
      id: '3c000000-0000-4000-8000-000000000703',
      subjectType: 'COMPANY',
      subjectId: null,
      subjectLabel: null,
      attributeKey: 'factory_area_sqm',
      valueDisplay: '12000',
      sourceKey: 'customs-b.csv',
      sourceLabel: 'customs-b.csv',
      status: 'pending',
      validUntil: null,
      evidenceCount: 1,
      evidenceMissing: false,
      evidenceDocumentRef: 'EV-2026-03',
      updatedAtIso: '2026-12-17T08:00:00.000Z',
    }
    const candidates = [multiEvdCandidate, confirmedCandidate, soleEvdCandidate]
    expect(model.selectCandidateIdsBySource(candidates, 'audit-a.xlsx')).toEqual(['3c000000-0000-4000-8000-000000000701'])
    expect(model.isSoleEvidenceFact(soleEvdCandidate)).toBe(true)
    expect(model.isSoleEvidenceFact(multiEvdCandidate)).toBe(false)
  })

  it('4. 无智能解析密钥时诚实标注 PDF 文档解析“待开通”，仅开放表格列解析且绝不伪造 PDF 解析结果', async () => {
    const { IntakeParseWorkbench } = await loadRouteModule<{ IntakeParseWorkbench: ComponentType<IntakeParseWorkbenchProps> }>('intake-parse-workbench.tsx')

    const jobs: IntakeParseJobRecord[] = [
      {
        jobId: 'b1000004-0000-4000-8000-000000000101',
        fileName: 'factory-audit-2026Q4.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        status: 'DONE',
        attempt: 1,
        scanStatus: 'CLEAN',
        errorCode: null,
        factsProposed: 2,
      },
      {
        jobId: 'b1000004-0000-4000-8000-000000000102',
        fileName: 'iso9001-certificate-scan.pdf',
        mimeType: 'application/pdf',
        status: 'PENDING',
        attempt: 1,
        scanStatus: 'CLEAN',
        errorCode: null,
        factsProposed: 0,
      },
    ]

    await mountWithIntl(
      'zh-CN',
      h(IntakeParseWorkbench, {
        locale: 'zh-CN',
        documentParserConfigured: false,
        autoFetch: false,
        initialJobs: jobs,
        initialSheetPreview: SAMPLE_SHEET_PREVIEW,
        initialCandidates: [],
      }),
    )

    const pdfBadge = mustQuery<HTMLElement>(host, '[data-pdf-capability="pending_activation"]')
    expect(pdfBadge.textContent ?? '').toContain('待开通')
    expect(host.querySelector('[data-sheet-preview="active"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-candidate-row]')).toHaveLength(0)
    expect(fetchSpy).not.toHaveBeenCalled()

    await mountWithIntl(
      'en',
      h(IntakeParseWorkbench, {
        locale: 'en',
        documentParserConfigured: false,
        autoFetch: false,
        initialJobs: jobs,
        initialSheetPreview: SAMPLE_SHEET_PREVIEW,
        initialCandidates: [],
      }),
    )
    const pdfBadgeEn = mustQuery<HTMLElement>(host, '[data-pdf-capability="pending_activation"]')
    expect(pdfBadgeEn.textContent ?? '').toMatch(/Pending Activation/i)
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('5. 列映射缺少任一必填字段（事实键名/事实取值/证据来源）时“确认进入候选区”按钮禁用且后端请求 0 次', async () => {
    const { IntakeParseWorkbench } = await loadRouteModule<{ IntakeParseWorkbench: ComponentType<IntakeParseWorkbenchProps> }>('intake-parse-workbench.tsx')

    await mountWithIntl(
      'zh-CN',
      h(IntakeParseWorkbench, {
        locale: 'zh-CN',
        documentParserConfigured: true,
        autoFetch: false,
        initialSheetPreview: SAMPLE_SHEET_PREVIEW,
        initialColumnMapping: {
          col_a: 'attributeKey',
          col_b: 'valueDisplay',
          col_c: 'unmapped',
          col_d: 'validUntil',
        },
        initialCandidates: [],
      }),
    )

    expect(host.querySelector('[data-required-field="attributeKey"]')?.getAttribute('data-field-mapped')).toBe('true')
    expect(host.querySelector('[data-required-field="valueDisplay"]')?.getAttribute('data-field-mapped')).toBe('true')
    expect(host.querySelector('[data-required-field="evidenceSource"]')?.getAttribute('data-field-mapped')).toBe('false')

    const confirmBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="confirm-mapping"]')
    expect(confirmBtn.disabled).toBe(true)

    await act(async () => confirmBtn.click())
    expect(fetchSpy).not.toHaveBeenCalled()

    // 映射证据来源，但取消事实键名 -> 依然禁用且 0 请求
    const colASelect = mustQuery<HTMLSelectElement>(host, 'select[data-mapping-select="col_a"]')
    const colCSelect = mustQuery<HTMLSelectElement>(host, 'select[data-mapping-select="col_c"]')
    await act(async () => {
      setSelectValue(colCSelect, 'evidenceSource')
      setSelectValue(colASelect, 'unmapped')
    })
    expect(host.querySelector('[data-required-field="attributeKey"]')?.getAttribute('data-field-mapped')).toBe('false')
    expect(confirmBtn.disabled).toBe(true)

    await act(async () => confirmBtn.click())
    expect(fetchSpy).not.toHaveBeenCalled()

    // 补齐全部 3 个必填映射字段后按钮才解除禁用
    await act(async () => {
      setSelectValue(colASelect, 'attributeKey')
    })
    expect(confirmBtn.disabled).toBe(false)
  })

  it('6. 文件解析失败清晰展示失败原因，点击“重试解析”调用零请求体 POST /api/parse-jobs/[jobId]/retry 后状态从 failed 流转为 queued', async () => {
    const { IntakeParseWorkbench } = await loadRouteModule<{ IntakeParseWorkbench: ComponentType<IntakeParseWorkbenchProps> }>('intake-parse-workbench.tsx')

    const failedJobId = 'b1000004-0000-4000-8000-000000000011'
    const retriedJobId = 'b1000004-0000-4000-8000-000000000012'

    fetchSpy.mockImplementationOnce(async (input, init) => {
      expect(String(input)).toBe(`/api/parse-jobs/${failedJobId}/retry`)
      expect(init?.method).toBe('POST')
      expect(init?.body).toBeUndefined()
      return new Response(
        JSON.stringify({
          job: {
            id: retriedJobId,
            attempt: 2,
            status: 'PENDING',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })

    await mountWithIntl(
      'zh-CN',
      h(IntakeParseWorkbench, {
        locale: 'zh-CN',
        autoFetch: false,
        initialJobs: [
          {
            jobId: failedJobId,
            fileName: 'corrupted-supplier-sheet.csv',
            mimeType: 'text/csv',
            status: 'FAILED',
            attempt: 1,
            scanStatus: 'CLEAN',
            errorCode: 'ENCODING_CORRUPTED',
            errorDetail: '检测到非法字节序列，未生成候选条目',
            factsProposed: 0,
          },
        ],
        initialCandidates: [],
      }),
    )

    const failedCard = mustQuery<HTMLElement>(host, '[data-job-ref="JOB-000011"]')
    expect(failedCard.getAttribute('data-job-status')).toBe('failed')
    expect(failedCard.textContent ?? '').toContain('检测到非法字节序列')

    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="retry-parse-job"][data-job-ref="JOB-000011"]')
    expect(retryBtn.className).toContain('min-h-11')

    await act(async () => retryBtn.click())
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    const queuedCard = mustQuery<HTMLElement>(host, '[data-job-ref="JOB-000012"]')
    expect(queuedCard.getAttribute('data-job-status')).toBe('queued')
  })

  it('7. 行级校验失败支持行内修正后单独重新提交，已通过入库行绝不重复提交', async () => {
    const { IntakeParseWorkbench } = await loadRouteModule<{ IntakeParseWorkbench: ComponentType<IntakeParseWorkbenchProps> }>('intake-parse-workbench.tsx')

    const submittedKeys: string[] = []
    let seq = 601
    fetchSpy.mockImplementation(async (input, init) => {
      expect(String(input)).toBe('/api/merchant/facts')
      expect(init?.method).toBe('POST')
      const body = JSON.parse(String(init?.body ?? '{}')) as { attributeKey: string; value: { t: string; text: string }; validUntil: string | null }
      submittedKeys.push(body.attributeKey)
      const id = `3c000000-0000-4000-8000-000000000${seq++}`
      return new Response(
        JSON.stringify({
          fact: {
            id,
            subjectType: 'COMPANY',
            subjectId: null,
            subjectLabel: null,
            attributeKey: body.attributeKey,
            valueDisplay: body.value.text,
            riskLevel: 'LOW',
            status: 'DRAFT',
            effectiveStatus: 'pending',
            effectiveExpired: false,
            validUntil: body.validUntil,
            updatedAtIso: '2026-12-17T09:00:00.000Z',
          },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      )
    })

    await mountWithIntl(
      'zh-CN',
      h(IntakeParseWorkbench, {
        locale: 'zh-CN',
        autoFetch: false,
        initialSheetPreview: SAMPLE_SHEET_PREVIEW,
        initialColumnMapping: COMPLETE_MAPPING,
        initialCandidates: [],
      }),
    )

    const confirmBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="confirm-mapping"]')
    await act(async () => confirmBtn.click())

    // 首次提交：仅有效行 row-valid-1 入库，失败行 row-invalid-2 留在行内修正区
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(submittedKeys).toEqual(['factory_area_sqm'])

    const failedRow = mustQuery<HTMLElement>(host, '[data-failed-row="row-invalid-2"]')
    expect(failedRow).toBeTruthy()

    const keyInput = mustQuery<HTMLInputElement>(host, 'input[data-failed-input-key="row-invalid-2"]')
    const valInput = mustQuery<HTMLInputElement>(host, 'input[data-failed-input-value="row-invalid-2"]')
    expect(keyInput.getAttribute('aria-invalid')).toBe('true')
    expect(valInput.getAttribute('aria-invalid')).toBe('true')

    await act(async () => {
      setInputValue(keyInput, 'annual_output_units')
      setInputValue(valInput, '500000 pcs/year')
    })

    const resubmitBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="resubmit-failed-row"][data-row-id="row-invalid-2"]')
    await act(async () => resubmitBtn.click())

    // 仅单独提交修正后的失败行，已入库的 factory_area_sqm 绝不重复提交
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(submittedKeys).toEqual(['factory_area_sqm', 'annual_output_units'])
    expect(host.querySelector('[data-failed-row="row-invalid-2"]')).toBeNull()
    expect(host.querySelectorAll('[data-candidate-row]')).toHaveLength(2)
  })

  it('8. 候选事实区支持一键全选同一来源批量确认入账、无驳回原因严格阻断驳回，并提供 /facts/dnt 术语库导航入口', async () => {
    const { IntakeParseWorkbench } = await loadRouteModule<{ IntakeParseWorkbench: ComponentType<IntakeParseWorkbenchProps> }>('intake-parse-workbench.tsx')

    const confirmedUrls: string[] = []
    fetchSpy.mockImplementation(async (input, init) => {
      confirmedUrls.push(String(input))
      expect(init?.method).toBe('POST')
      return new Response(JSON.stringify({ fact: { status: 'CONFIRMED', effectiveStatus: 'confirmed' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    const candidates: IntakeCandidateFact[] = [
      {
        id: '3c000000-0000-4000-8000-000000000701',
        subjectType: 'COMPANY',
        subjectId: null,
        subjectLabel: null,
        attributeKey: 'employee_count',
        valueDisplay: '360 Engineers & Staff',
        sourceKey: 'factory-audit-2026.xlsx',
        sourceLabel: 'factory-audit-2026.xlsx',
        status: 'pending',
        validUntil: null,
        evidenceCount: 2,
        evidenceMissing: false,
        evidenceDocumentRef: 'EV-FA-01',
        updatedAtIso: '2026-12-17T09:10:00.000Z',
      },
      {
        id: '3c000000-0000-4000-8000-000000000702',
        subjectType: 'COMPANY',
        subjectId: null,
        subjectLabel: null,
        attributeKey: 'production_lines',
        valueDisplay: '12 Automated SMT Lines',
        sourceKey: 'factory-audit-2026.xlsx',
        sourceLabel: 'factory-audit-2026.xlsx',
        status: 'pending',
        validUntil: null,
        evidenceCount: 2,
        evidenceMissing: false,
        evidenceDocumentRef: 'EV-FA-02',
        updatedAtIso: '2026-12-17T09:11:00.000Z',
      },
      {
        id: '3c000000-0000-4000-8000-000000000703',
        subjectType: 'COMPANY',
        subjectId: null,
        subjectLabel: null,
        attributeKey: 'moq_default',
        valueDisplay: '200 Sets',
        sourceKey: 'customs-declaration-2026.csv',
        sourceLabel: 'customs-declaration-2026.csv',
        status: 'pending',
        validUntil: null,
        evidenceCount: 2,
        evidenceMissing: false,
        evidenceDocumentRef: 'EV-CD-03',
        updatedAtIso: '2026-12-17T09:12:00.000Z',
      },
    ]

    await mountWithIntl(
      'zh-CN',
      h(IntakeParseWorkbench, {
        locale: 'zh-CN',
        autoFetch: false,
        initialCandidates: candidates,
      }),
    )

    const dntLink = mustQuery<HTMLAnchorElement>(host, 'a[href="/facts/dnt"][data-nav="dnt"]')
    expect(dntLink.className).toContain('min-h-11')

    const selectSameSourceBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="select-same-source"][data-source-key="factory-audit-2026.xlsx"]')
    await act(async () => selectSameSourceBtn.click())

    expect(host.querySelector<HTMLInputElement>('input[data-candidate-checkbox="FCT-000701"]')?.checked).toBe(true)
    expect(host.querySelector<HTMLInputElement>('input[data-candidate-checkbox="FCT-000702"]')?.checked).toBe(true)
    expect(host.querySelector<HTMLInputElement>('input[data-candidate-checkbox="FCT-000703"]')?.checked).toBe(false)

    const batchConfirmBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="batch-confirm-selected"]')
    await act(async () => batchConfirmBtn.click())

    expect(confirmedUrls).toEqual([
      '/api/merchant/facts/3c000000-0000-4000-8000-000000000701/confirm',
      '/api/merchant/facts/3c000000-0000-4000-8000-000000000702/confirm',
    ])
    expect(host.querySelector('[data-candidate-row="FCT-000701"]')?.getAttribute('data-candidate-status')).toBe('confirmed')
    expect(host.querySelector('[data-candidate-row="FCT-000702"]')?.getAttribute('data-candidate-status')).toBe('confirmed')
    expect(host.querySelector('[data-candidate-row="FCT-000703"]')?.getAttribute('data-candidate-status')).toBe('pending')

    // 无驳回原因点击驳回 -> 严格拦截且 0 新请求
    const rejectBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="reject-candidate"][data-fact-ref="FCT-000703"]')
    await act(async () => rejectBtn.click())

    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(host.querySelector('[data-candidate-row="FCT-000703"]')?.getAttribute('data-candidate-status')).toBe('pending')
    const reasonInput = mustQuery<HTMLInputElement>(host, 'input[data-reject-reason-input="FCT-000703"]')
    expect(reasonInput.getAttribute('aria-invalid')).toBe('true')
    expect(host.querySelector('[data-reject-reason-error="FCT-000703"][role="alert"]')).not.toBeNull()

    // 填写有效驳回原因后成功驳回
    await act(async () => setInputValue(reasonInput, '起订量单位与报关合同原件不一致'))
    await act(async () => rejectBtn.click())

    expect(host.querySelector('[data-candidate-row="FCT-000703"]')?.getAttribute('data-candidate-status')).toBe('rejected')
    expect(host.querySelector('[data-candidate-row="FCT-000703"]')?.textContent ?? '').toContain('起订量单位与报关合同原件不一致')
  })

  it('9. 唯一证据事实加载并展示下游站点页面与报价单引用影响清单，无引用时展示诚实零引用空态', async () => {
    const { IntakeParseWorkbench } = await loadRouteModule<{ IntakeParseWorkbench: ComponentType<IntakeParseWorkbenchProps> }>('intake-parse-workbench.tsx')

    const factAId = '3c000000-0000-4000-8000-000000000801'
    const factBId = '3c000000-0000-4000-8000-000000000802'

    await mountWithIntl(
      'zh-CN',
      h(IntakeParseWorkbench, {
        locale: 'zh-CN',
        autoFetch: false,
        initialCandidates: [
          {
            id: factAId,
            subjectType: 'COMPANY',
            subjectId: null,
            subjectLabel: null,
            attributeKey: 'cert_iso9001',
            valueDisplay: 'ISO 9001:2015 Quality System',
            sourceKey: 'iso-cert-ledger.xlsx',
            sourceLabel: 'iso-cert-ledger.xlsx',
            status: 'confirmed',
            validUntil: '2027-09-30',
            evidenceCount: 1,
            evidenceMissing: false,
            evidenceDocumentRef: 'TUV-ISO-2026-1102',
            updatedAtIso: '2026-12-17T09:20:00.000Z',
          },
          {
            id: factBId,
            subjectType: 'COMPANY',
            subjectId: null,
            subjectLabel: null,
            attributeKey: 'testing_lab_area',
            valueDisplay: '650 sqm Photometric Lab',
            sourceKey: 'lab-roster.xlsx',
            sourceLabel: 'lab-roster.xlsx',
            status: 'confirmed',
            validUntil: null,
            evidenceCount: 1,
            evidenceMissing: false,
            evidenceDocumentRef: 'LAB-DOC-2026-04',
            updatedAtIso: '2026-12-17T09:21:00.000Z',
          },
        ],
        initialImpactByFactId: {
          [factAId]: {
            factId: factAId,
            pages: [
              {
                pageRef: 'a1000000-0000-4000-8000-000000000201',
                route: '/about/quality-control',
                titleLabel: '质量体系与检测实力',
                versionLabel: 'v4',
              },
              {
                pageRef: 'a1000000-0000-4000-8000-000000000202',
                route: '/products/industrial-high-bay',
                titleLabel: '工业工矿灯规格页',
                versionLabel: 'v2',
              },
            ],
            quotes: [
              {
                quoteRef: 'e1000000-0000-4000-8000-000000000301',
                quoteNumber: 'Q-2026-0188',
                buyerLabel: 'Nordic Lighting GmbH',
                statusLabel: 'ISSUED',
              },
            ],
          },
          [factBId]: {
            factId: factBId,
            pages: [],
            quotes: [],
          },
        },
      }),
    )

    const panelA = mustQuery<HTMLElement>(host, '[data-sole-evidence-panel="FCT-000801"]')
    expect(panelA.textContent ?? '').toContain('/about/quality-control')
    expect(panelA.textContent ?? '').toContain('/products/industrial-high-bay')
    expect(panelA.textContent ?? '').toContain('Q-2026-0188')
    expect(panelA.innerHTML).not.toMatch(RAW_UUID_RE)

    const panelB = mustQuery<HTMLElement>(host, '[data-sole-evidence-panel="FCT-000802"]')
    expect(panelB).toBeTruthy()
    expect(host.querySelector('[data-sole-impact-empty="FCT-000802"]')).not.toBeNull()
  })

  it('10. 证据文件缺失或失效时提供双路径处置：补传新证据编号恢复，或经原生 <dialog> 确认后降级为“未核实”状态', async () => {
    const { IntakeParseWorkbench } = await loadRouteModule<{ IntakeParseWorkbench: ComponentType<IntakeParseWorkbenchProps> }>('intake-parse-workbench.tsx')

    const factRebindId = '3c000000-0000-4000-8000-000000000901'
    const factDowngradeId = '3c000000-0000-4000-8000-000000000902'

    fetchSpy.mockImplementation(async (input, init) => {
      const url = String(input)
      expect(init?.method).toBe('POST')
      if (url.endsWith('/confirm')) {
        return new Response(JSON.stringify({ fact: { id: factRebindId, status: 'CONFIRMED', effectiveStatus: 'confirmed' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ fact: { id: factDowngradeId, status: 'DRAFT', effectiveStatus: 'pending' } }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    await mountWithIntl(
      'zh-CN',
      h(IntakeParseWorkbench, {
        locale: 'zh-CN',
        autoFetch: false,
        initialCandidates: [
          {
            id: factRebindId,
            subjectType: 'COMPANY',
            subjectId: null,
            subjectLabel: null,
            attributeKey: 'cert_ce_emc',
            valueDisplay: 'EN 55015:2025 EMC Compliance',
            sourceKey: 'emc-sheet.xlsx',
            sourceLabel: 'emc-sheet.xlsx',
            status: 'confirmed',
            validUntil: '2027-08-01',
            evidenceCount: 1,
            evidenceMissing: true,
            evidenceDocumentRef: null,
            updatedAtIso: '2026-12-17T09:30:00.000Z',
          },
          {
            id: factDowngradeId,
            subjectType: 'COMPANY',
            subjectId: null,
            subjectLabel: null,
            attributeKey: 'ul_listing_file',
            valueDisplay: 'UL E498821 Luminaire File',
            sourceKey: 'ul-sheet.xlsx',
            sourceLabel: 'ul-sheet.xlsx',
            status: 'confirmed',
            validUntil: '2027-11-15',
            evidenceCount: 1,
            evidenceMissing: true,
            evidenceDocumentRef: null,
            updatedAtIso: '2026-12-17T09:31:00.000Z',
          },
        ],
        initialImpactByFactId: {
          [factRebindId]: { factId: factRebindId, pages: [], quotes: [] },
          [factDowngradeId]: {
            factId: factDowngradeId,
            pages: [{ pageRef: 'p-1', route: '/certifications', titleLabel: '资质中心', versionLabel: 'v3' }],
            quotes: [],
          },
        },
      }),
    )

    // 路径 A：补传新证据编号（空值拦截 -> 填写有效证据编号恢复）
    const submitEvdBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="submit-new-evidence"][data-fact-ref="FCT-000901"]')
    await act(async () => submitEvdBtn.click())
    expect(fetchSpy).not.toHaveBeenCalled()
    const evdInput = mustQuery<HTMLInputElement>(host, 'input[data-rebind-evidence-input="FCT-000901"]')
    expect(evdInput.getAttribute('aria-invalid')).toBe('true')
    expect(host.querySelector('[data-rebind-evidence-error="FCT-000901"][role="alert"]')).not.toBeNull()

    await act(async () => setInputValue(evdInput, 'EV-EMC-2026-9921'))
    await act(async () => submitEvdBtn.click())
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-sole-evidence-panel="FCT-000901"]')?.textContent ?? '').toContain('EV-EMC-2026-9921')
    expect(host.querySelector('input[data-rebind-evidence-input="FCT-000901"]')).toBeNull()

    // 路径 B：经原生 <dialog> 二次确认后降级为“未核实”
    const openDowngradeBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="open-downgrade-dialog"][data-fact-ref="FCT-000902"]')
    await act(async () => openDowngradeBtn.click())

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog[data-downgrade-dialog]')
    expect(dialog.hasAttribute('open')).toBe(true)
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy()
    expect(dialog.getAttribute('role')).toBeNull()
    expect(dialog.getAttribute('aria-modal')).toBeNull()

    // 先取消：0 新增请求，状态保持不变
    const cancelBtn = mustQuery<HTMLButtonElement>(host, 'button[data-dialog-cancel="downgrade"]')
    await act(async () => cancelBtn.click())
    expect(dialog.hasAttribute('open')).toBe(false)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-candidate-row="FCT-000902"]')?.getAttribute('data-candidate-status')).toBe('confirmed')

    // 再次打开并确认降级：流转为 unverified
    await act(async () => openDowngradeBtn.click())
    expect(dialog.hasAttribute('open')).toBe(true)
    const confirmDowngradeBtn = mustQuery<HTMLButtonElement>(host, 'button[data-dialog-confirm="downgrade"]')
    await act(async () => confirmDowngradeBtn.click())

    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(dialog.hasAttribute('open')).toBe(false)
    expect(host.querySelector('[data-candidate-row="FCT-000902"]')?.getAttribute('data-candidate-status')).toBe('unverified')
  })

  it('11. 403 只读成员门禁、500 失败保留行内修正草稿可重试与防连点同步互斥锁', async () => {
    const { IntakeParseWorkbench } = await loadRouteModule<{ IntakeParseWorkbench: ComponentType<IntakeParseWorkbenchProps> }>('intake-parse-workbench.tsx')

    // (A) 403 只读成员门禁：全部写按钮禁用且 0 请求
    await mountWithIntl(
      'zh-CN',
      h(IntakeParseWorkbench, {
        locale: 'zh-CN',
        readOnlyMember: true,
        autoFetch: false,
        initialJobs: [
          {
            jobId: 'b1000004-0000-4000-8000-000000000021',
            fileName: 'readonly-failed.csv',
            mimeType: 'text/csv',
            status: 'FAILED',
            attempt: 1,
            scanStatus: 'CLEAN',
            errorCode: 'TIMEOUT',
            factsProposed: 0,
          },
        ],
        initialSheetPreview: SAMPLE_SHEET_PREVIEW,
        initialColumnMapping: COMPLETE_MAPPING,
        initialCandidates: [
          {
            id: '3c000000-0000-4000-8000-000000000951',
            subjectType: 'COMPANY',
            subjectId: null,
            subjectLabel: null,
            attributeKey: 'founded_year',
            valueDisplay: '2014',
            sourceKey: 's1.csv',
            sourceLabel: 's1.csv',
            status: 'pending',
            validUntil: null,
            evidenceCount: 2,
            evidenceMissing: false,
            evidenceDocumentRef: 'EV-01',
            updatedAtIso: '2026-12-17T09:40:00.000Z',
          },
        ],
      }),
    )

    expect(host.querySelector('[data-readonly-banner="true"]')).not.toBeNull()
    const roConfirmMapping = mustQuery<HTMLButtonElement>(host, 'button[data-action="confirm-mapping"]')
    const roRetryJob = mustQuery<HTMLButtonElement>(host, 'button[data-action="retry-parse-job"]')
    expect(roConfirmMapping.disabled).toBe(true)
    expect(roRetryJob.disabled).toBe(true)
    await act(async () => {
      roConfirmMapping.click()
      roRetryJob.click()
    })
    expect(fetchSpy).not.toHaveBeenCalled()

    // (B) 500 失败保留行内修正草稿可重试 + (C) 防连点同步互斥锁
    const previewOneInvalid: SheetParsePreview = {
      jobId: 'b1000004-0000-4000-8000-000000000155',
      fileName: 'draft-preserve.xlsx',
      columns: SAMPLE_SHEET_PREVIEW.columns,
      rows: [
        {
          rowId: 'row-500-draft',
          rowNumber: 2,
          cells: {
            col_a: 'BAD KEY',
            col_b: '',
            col_c: 'draft-preserve.xlsx#R2',
            col_d: '2027-12-31',
          },
        },
      ],
    }

    await mountWithIntl(
      'zh-CN',
      h(IntakeParseWorkbench, {
        locale: 'zh-CN',
        readOnlyMember: false,
        autoFetch: false,
        initialSheetPreview: previewOneInvalid,
        initialColumnMapping: COMPLETE_MAPPING,
        initialCandidates: [],
      }),
    )

    const secondConfirmBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="confirm-mapping"]')
    await act(async () => secondConfirmBtn.click())
    expect(fetchSpy).not.toHaveBeenCalled()

    const draftKeyInput = mustQuery<HTMLInputElement>(host, 'input[data-failed-input-key="row-500-draft"]')
    const draftValInput = mustQuery<HTMLInputElement>(host, 'input[data-failed-input-value="row-500-draft"]')
    await act(async () => {
      setInputValue(draftKeyInput, 'cleanroom_grade')
      setInputValue(draftValInput, 'ISO Class 7 Cleanroom')
    })

    // 第一次重提返回 500 -> 保留用户输入的 cleanroom_grade 与 ISO Class 7 Cleanroom
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ code: 'external_unavailable' }), { status: 500 }))
    const resubmitDraftBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="resubmit-failed-row"][data-row-id="row-500-draft"]')
    await act(async () => resubmitDraftBtn.click())

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-workbench-error="500"][role="alert"]')).not.toBeNull()
    expect(host.querySelector<HTMLInputElement>('input[data-failed-input-key="row-500-draft"]')?.value).toBe('cleanroom_grade')
    expect(host.querySelector<HTMLInputElement>('input[data-failed-input-value="row-500-draft"]')?.value).toBe('ISO Class 7 Cleanroom')

    // 第二次重提测试防连点互斥锁：同步连续点击 2 次仅发出 1 次请求，返回 201 后草稿成功入候选区
    let resolveDeferred: (res: Response) => void = () => undefined
    fetchSpy.mockImplementationOnce(
      () =>
        new Promise<Response>((res) => {
          resolveDeferred = res
        }),
    )

    await act(async () => {
      resubmitDraftBtn.click()
      resubmitDraftBtn.click()
    })
    expect(fetchSpy).toHaveBeenCalledTimes(2)

    await act(async () => {
      resolveDeferred(
        new Response(
          JSON.stringify({
            fact: {
              id: '3c000000-0000-4000-8000-000000000952',
              subjectType: 'COMPANY',
              subjectId: null,
              subjectLabel: null,
              attributeKey: 'cleanroom_grade',
              valueDisplay: 'ISO Class 7 Cleanroom',
              riskLevel: 'LOW',
              status: 'DRAFT',
              effectiveStatus: 'pending',
              effectiveExpired: false,
              validUntil: '2027-12-31',
              updatedAtIso: '2026-12-17T09:45:00.000Z',
            },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        ),
      )
    })

    expect(host.querySelector('[data-failed-row="row-500-draft"]')).toBeNull()
    expect(host.querySelector('[data-candidate-row="FCT-000952"]')).not.toBeNull()
  })

  it.each(['zh-CN', 'en'] as const)('12. %s · 全量 36 位 UUID 零泄露、全部交互控件 min-h-11（>=44px）及 1440/390 双视口防横向溢出守卫', async (locale) => {
    const { IntakeParseWorkbench } = await loadRouteModule<{ IntakeParseWorkbench: ComponentType<IntakeParseWorkbenchProps> }>('intake-parse-workbench.tsx')

    const embeddedUuidA = '11111111-2222-4333-8444-555555555666'
    const embeddedUuidB = '77777777-8888-4999-8aaa-bbbbbbbbbbbb'
    const soleFactId = '3c000000-0000-4000-8000-000000000999'

    await mountWithIntl(
      locale,
      h(IntakeParseWorkbench, {
        locale,
        documentParserConfigured: false,
        autoFetch: false,
        initialJobs: [
          {
            jobId: 'b1000004-0000-4000-8000-000000000099',
            fileName: `upload-${embeddedUuidA}.csv`,
            mimeType: 'text/csv',
            status: 'FAILED',
            attempt: 1,
            scanStatus: 'CLEAN',
            errorCode: 'PARSE_FAILED',
            errorDetail: `Row crash on ${embeddedUuidB}`,
            factsProposed: 0,
          },
        ],
        initialSheetPreview: SAMPLE_SHEET_PREVIEW,
        initialColumnMapping: COMPLETE_MAPPING,
        initialCandidates: [
          {
            id: soleFactId,
            subjectType: 'PRODUCT',
            subjectId: embeddedUuidA,
            subjectLabel: `High-Bay Luminaire ${embeddedUuidA}`,
            attributeKey: 'ip_rating',
            valueDisplay: `IP66 Waterproof (${embeddedUuidB})`,
            sourceKey: `sheet-${embeddedUuidA}.xlsx`,
            sourceLabel: `sheet-${embeddedUuidA}.xlsx`,
            status: 'pending',
            validUntil: '2027-12-31',
            evidenceCount: 1,
            evidenceMissing: true,
            evidenceDocumentRef: null,
            updatedAtIso: '2026-12-17T09:50:00.000Z',
          },
        ],
        initialImpactByFactId: {
          [soleFactId]: {
            factId: soleFactId,
            pages: [
              {
                pageRef: embeddedUuidA,
                route: `/products/item-${embeddedUuidA}`,
                titleLabel: `Product Page ${embeddedUuidB}`,
                versionLabel: 'v1',
              },
            ],
            quotes: [
              {
                quoteRef: embeddedUuidB,
                quoteNumber: `Q-2026-${embeddedUuidA}`,
                buyerLabel: `Buyer ${embeddedUuidB}`,
                statusLabel: 'ISSUED',
              },
            ],
          },
        },
      }),
    )

    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
    if (locale === 'en') {
      expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    }

    const rootEl = mustQuery<HTMLElement>(host, '[data-intake-parse-root]')
    expect(rootEl.className).toContain('w-full')
    expect(rootEl.className).toContain('min-w-0')
    expect(host.innerHTML).toContain('overflow-x-auto')

    const interactiveControls = host.querySelectorAll<HTMLElement>('button, a[href], select, input:not([type="checkbox"])')
    expect(interactiveControls.length).toBeGreaterThan(6)
    for (const el of interactiveControls) {
      expect(el.className, `控件缺少 min-h-11: ${el.tagName}`).toContain('min-h-11')
    }

    const checkboxHitAreas = host.querySelectorAll<HTMLElement>('[data-checkbox-hitarea]')
    expect(checkboxHitAreas.length).toBeGreaterThan(0)
    for (const hitArea of checkboxHitAreas) {
      expect(hitArea.className).toContain('min-h-11')
    }
  })
})
