// @vitest-environment happy-dom
// ADM-CRM-IMPORT-PREVIEW 独立验收锁测（J2-03 TDD 先行 · UI-MB-11a / P1）：
// 1. 独占路径与架构边界：apps/admin/src/app/customers/import/preview/** 齐全（page.tsx、loading.tsx、'use client' error.tsx、无 'use client' 纯 RSC 模型 import-preview-model.ts、import-preview-workbench.tsx、import-preview-table.tsx、messages.zh-CN.json、messages.en.json）；
// 2. Tokens v2、MWG 现代无障碍与双语递归对称卫生：零硬编码 hex/rgb/hsl/oklch 色值、零原始 Tailwind 调色板类、零 100vw、zh-CN/en 键集 100% 递归对称、英文零中文字符残留、零内部任务/Figma/阻塞代号泄漏；
// 3. 路由加载骨架与错误边界：loading.tsx 渲染 aria-busy 骨架屏与 motion-reduce，error.tsx 渲染 role="alert" + min-h-11 重试按钮且零敏感错误消息或 UUID 泄漏；
// 4. 纯 RSC 领域模型：36 位 UUID 全量脱敏、RFC-4180 + UTF-8 BOM CSV 解析、列映射自动推断与必填/冲突校验、超过 20 行时严格截断前 20 行结构化预览、失败行单独重试请求体构建（严禁混入已成功/已跳过行）；
// 5. 页面会话与本地未开通演示守卫：page.tsx 调用 requireSession() + isUnprovisionedLocalDemoSession() -> LocalDemoNotice，正式态接入 AppShell current="/customers/import/preview"，DOM 零 36 位 UUID 泄漏；
// 6. CSV 载入、列映射必填（email）与重复目标列冲突阻断、25 行 CSV 前 20 行结构化预览（桌面语义化 <table> + 390px 移动卡片）及 POST /api/crm/contacts/import?dryRun=1 服务端预检；
// 7. 提交导入、逐行导入结果清单（imported / skipped_duplicate / validation_failed + 行号与具体原因）、行内修正错误字段后仅单独重试失败行（断言重试请求体严禁包含已成功行与已跳过重复行）及重试成功回执；
// 8. 403 无权导入只读阻断态：触发后呈现 forbidden 只读告警横幅并锁定全部列映射、输入与导入/重试动作，严禁继续发出写请求；
// 9. 404 / 501 / 503 诚实降级保留修正草稿态：预检与失败行重试遇到 404/501/503 时诚实提示接口未就绪或暂不可用，绝不伪造成功回执，完整保留用户行内修正草稿并在恢复后可继续重试；
// 10. 英文界面（en）390px 视口全链路零中文残留、双形态无障碍表格/卡片对称与全交互控件 min-h-11（>=44px）触控目标核验。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '@/components/app-shell'

const { requireSessionMock, demoGuardMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  demoGuardMock: vi.fn(),
}))

vi.mock('@/server/session', () => ({
  requireSession: requireSessionMock,
}))
vi.mock('@/server/demo-workspace-guard', () => ({
  isUnprovisionedLocalDemoSession: demoGuardMock,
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
const PREVIEW_DIR = resolve(HERE, '../src/app/customers/import/preview')

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const CJK_RE = /[\u4e00-\u9fff]/
const HARDCODED_COLOR_RE = /#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|oklch)\s*\(/
const RAW_TAILWIND_PALETTE_RE =
  /\b(?:bg|text|border|ring|outline|from|to|via)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:\d{2,3}|950)\b/
const INTERNAL_CODE_RE = /\b(?:ADM-CRM-IMPORT-PREVIEW|UI-MB-11a?|XM\/C\d+|RM0[2-4]|B-008|D4-06|agy1|agy2)\b/i

const RAW_TENANT_UUID = '11111111-2222-4333-8444-555555555555'
const RAW_USER_UUID = '22222222-3333-4444-8555-666666666666'
const RAW_IMPORT_UUID = '33333333-4444-4555-8666-777777777777'
const RAW_RETRY_UUID = '44444444-5555-4666-8777-888888888888'
const RAW_CONTACT_UUID = '55555555-6666-4777-8888-999999999999'

type ImportTargetField = 'ignore' | 'email' | 'name' | 'company' | 'country' | 'phone' | 'sourceNote'

interface MappedContactFields {
  readonly email: string
  readonly name: string
  readonly company: string
  readonly country: string
  readonly phone: string
  readonly sourceNote: string
}

type RowFieldErrorCode =
  | 'REQUIRED_EMAIL'
  | 'INVALID_EMAIL'
  | 'NAME_TOO_LONG'
  | 'COMPANY_TOO_LONG'
  | 'COUNTRY_TOO_LONG'
  | 'INVALID_PHONE'
  | 'SOURCE_NOTE_TOO_LONG'
  | 'UNSAFE_CONTROL_CHARS'
  | 'DUPLICATE_EMAIL_IN_BATCH'

interface EvaluatedImportRow {
  readonly rowNumber: number
  readonly csvLineNumber: number
  readonly fields: MappedContactFields
  readonly status: 'valid' | 'skipped_duplicate' | 'validation_failed'
  readonly duplicateOfRowNumber: number | null
  readonly fieldErrors: Readonly<Partial<Record<Exclude<ImportTargetField, 'ignore'>, RowFieldErrorCode>>>
  readonly serverReason: string | null
}

interface ImportResultRow {
  readonly rowNumber: number
  readonly csvLineNumber: number
  readonly fields: MappedContactFields
  readonly status: 'imported' | 'skipped_duplicate' | 'validation_failed'
  readonly duplicateOfRowNumber: number | null
  readonly fieldErrors: Readonly<Partial<Record<Exclude<ImportTargetField, 'ignore'>, RowFieldErrorCode>>>
  readonly reasonCode: string | null
  readonly serverReason: string | null
}

interface ImportPreviewModelModule {
  readonly MAX_CSV_BYTES: number
  readonly MAX_IMPORT_ROWS: number
  readonly PREVIEW_ROW_LIMIT: number
  readonly IMPORT_TARGET_FIELDS: readonly ImportTargetField[]
  readonly REQUIRED_TARGET_FIELDS: readonly Exclude<ImportTargetField, 'ignore'>[]
  readonly containsRawUuid: (value: string) => boolean
  readonly scrubUuidText: (value: string, prefix?: string) => string
  readonly formatWorkspaceRef: (rawTenantId: string | null | undefined) => string
  readonly formatImportBatchRef: (rawImportId: string | null | undefined) => string | null
  readonly validateDataSource: (raw: string) => { ok: true; value: string } | { ok: false; errorCode: 'EMPTY' | 'UNSAFE_CHARS' | 'TOO_LONG' }
  readonly parseCsvText: (rawCsv: string) =>
    | { ok: true; headers: readonly string[]; rows: readonly (readonly string[])[]; byteLength: number }
    | {
        ok: false
        errorCode: 'EMPTY_CSV' | 'BYTE_LIMIT_EXCEEDED' | 'MALFORMED_CSV' | 'NO_DATA_ROWS' | 'TOO_MANY_ROWS' | 'COLUMN_COUNT_MISMATCH' | 'UNSAFE_CONTROL_CHARS'
      }
  readonly inferInitialColumnMapping: (headers: readonly string[]) => ImportTargetField[]
  readonly validateColumnMapping: (
    mapping: readonly ImportTargetField[],
    headerCount: number,
  ) => {
    readonly ok: boolean
    readonly missingRequired: readonly Exclude<ImportTargetField, 'ignore'>[]
    readonly duplicateTargets: readonly Exclude<ImportTargetField, 'ignore'>[]
    readonly conflictingColumnIndices: readonly number[]
  }
  readonly evaluateMappedCsvRows: (
    rows: readonly (readonly string[])[],
    mapping: readonly ImportTargetField[],
  ) => {
    readonly allRows: readonly EvaluatedImportRow[]
    readonly previewRows: readonly EvaluatedImportRow[]
    readonly totalRowCount: number
    readonly previewRowCount: number
    readonly previewTruncated: boolean
    readonly validRowCount: number
    readonly duplicateRowCount: number
    readonly invalidRowCount: number
  }
  readonly buildCanonicalImportCsv: (rows: readonly { readonly fields: Pick<MappedContactFields, 'email' | 'name'> }[]) => string
  readonly buildFailedRowsRetryPayload: (params: {
    readonly resultRows: readonly ImportResultRow[]
    readonly draftEdits: Readonly<Record<number, Partial<MappedContactFields>>>
    readonly dataSourceRaw: string
    readonly targetRowNumber?: number
  }) =>
    | {
        readonly ok: true
        readonly url: '/api/crm/contacts/import'
        readonly body: string
        readonly byteLength: number
        readonly retryRows: readonly ImportResultRow[]
        readonly updatedRows: readonly ImportResultRow[]
      }
    | {
        readonly ok: false
        readonly errorCode: 'INVALID_SOURCE' | 'NO_FAILED_ROWS' | 'STILL_INVALID_ROWS' | 'BYTE_LIMIT_EXCEEDED'
        readonly updatedRows: readonly ImportResultRow[]
        readonly firstInvalidRowNumber: number | null
      }
}

interface ImportPreviewPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function loadPreviewModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(PREVIEW_DIR, fileName))) as T
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') {
      out[key] = v
    } else if (Array.isArray(v)) {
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

async function flushAsync(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await new Promise((r) => setTimeout(r, 0))
  })
}

function setControlValue(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string): void {
  const proto =
    el instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (!setter) throw new Error('Missing native value setter')
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

async function selectCsvFile(container: ParentNode, csvContent: string, fileName = 'contacts-batch.csv'): Promise<void> {
  const picker = mustQuery<HTMLInputElement>(container, '[data-slot="upload-dropzone"] input[type="file"]')
  const csvFile = new File([csvContent], fileName, { type: 'text/csv' })
  await act(async () => {
    Object.defineProperty(picker, 'files', {
      configurable: true,
      value: Object.assign(Object.create(FileList.prototype), {
        0: csvFile,
        length: 1,
        item: (idx: number) => (idx === 0 ? csvFile : null),
        [Symbol.iterator]: function* () {
          yield csvFile
        },
      }),
    })
    picker.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await flushAsync()
}

describe('ADM-CRM-IMPORT-PREVIEW（UI-MB-11a）客户 CSV 导入前 20 行预览、列映射、逐行结果与失败行单独重试工作台', () => {
  const fetchMock = vi.fn<typeof fetch>()
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    const viewport = window as unknown as { happyDOM?: { setViewport(size: { width: number; height: number }): void } }
    viewport.happyDOM?.setViewport({ width: 1440, height: 900 })
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: RAW_TENANT_UUID,
      userId: RAW_USER_UUID,
    })
    demoGuardMock.mockReset().mockResolvedValue(false)
    fetchMock.mockReset().mockRejectedValue(new Error('Unexpected unmocked fetch call'))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  async function renderPreviewPage(locale: EnabledAdminLocale = 'zh-CN'): Promise<HTMLElement> {
    activeLocale = locale
    const mod = await loadPreviewModule<ImportPreviewPageModule>('page.tsx')
    const element = await mod.default()
    expect(element.type).toBe(AppShell)
    expect(element.props.current).toBe('/customers/import/preview')
    const shellTree = await AppShell(element.props)
    await act(async () => {
      root.render(withIntl(locale, shellTree))
    })
    await flushAsync()
    return mustQuery<HTMLElement>(host, 'main#main')
  }

  it('1. 独占路径与架构边界：preview 路由文件齐全，import-preview-model.ts 为纯 RSC 模块且 error.tsx 为客户端组件', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'import-preview-model.ts',
      'import-preview-workbench.tsx',
      'import-preview-table.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(PREVIEW_DIR, file)), `缺少必需文件: ${file}`).toBe(true)
    }

    const modelSrc = stripComments(readFileSync(join(PREVIEW_DIR, 'import-preview-model.ts'), 'utf8'))
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const errorSrc = readFileSync(join(PREVIEW_DIR, 'error.tsx'), 'utf8')
    expect(errorSrc.trimStart().startsWith("'use client'") || errorSrc.trimStart().startsWith('"use client"')).toBe(true)
  })

  it('2. Tokens v2、MWG 无障碍结构与双语递归对称卫生：零硬编码色值、零原始色板类、零 100vw、zh-CN/en 键集 100% 对齐且英文零中文残留', () => {
    const entries = readdirSync(PREVIEW_DIR)
    for (const entry of entries) {
      const fullPath = join(PREVIEW_DIR, entry)
      const raw = readFileSync(fullPath, 'utf8')
      if (entry.endsWith('.ts') || entry.endsWith('.tsx')) {
        const clean = stripComments(raw)
        expect(clean, `${entry} 不得包含硬编码色值`).not.toMatch(HARDCODED_COLOR_RE)
        expect(clean, `${entry} 不得使用原始 Tailwind 色板类`).not.toMatch(RAW_TAILWIND_PALETTE_RE)
        expect(clean, `${entry} 不得使用 100vw 引发横向滚动条溢出`).not.toMatch(/\b100vw\b/)
        expect(clean, `${entry} 不得使用 dangerouslySetInnerHTML`).not.toMatch(/dangerouslySetInnerHTML/)
      }
    }

    const zhJson = JSON.parse(readFileSync(join(PREVIEW_DIR, 'messages.zh-CN.json'), 'utf8')) as Record<string, unknown>
    const enJson = JSON.parse(readFileSync(join(PREVIEW_DIR, 'messages.en.json'), 'utf8')) as Record<string, unknown>
    const zhFlat = flattenStrings(zhJson)
    const enFlat = flattenStrings(enJson)

    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThan(30)

    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim().length, `zh-CN 键 ${key} 不能为空`).toBeGreaterThan(0)
      expect(val, `zh-CN 键 ${key} 不得泄漏内部任务或阻塞编号`).not.toMatch(INTERNAL_CODE_RE)
    }
    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim().length, `en 键 ${key} 不能为空`).toBeGreaterThan(0)
      expect(val, `en 键 ${key} 不得残留中文字符`).not.toMatch(CJK_RE)
      expect(val, `en 键 ${key} 不得泄漏内部任务或阻塞编号`).not.toMatch(INTERNAL_CODE_RE)
    }
  })

  it('3. 路由加载骨架与错误恢复边界：loading.tsx 具备 aria-busy 与 motion-reduce，error.tsx 安全脱敏并支持一键重试', async () => {
    const loadingMod = await loadPreviewModule<{ default: ComponentType }>('loading.tsx')
    const errorMod = await loadPreviewModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')

    await act(async () => {
      root.render(withIntl('zh-CN', h(loadingMod.default)))
    })
    const loadingSection = mustQuery<HTMLElement>(host, '[data-route-state="loading"]')
    expect(loadingSection.getAttribute('aria-busy')).toBe('true')
    expect(loadingSection.innerHTML).toContain('motion-reduce:animate-none')

    const resetSpy = vi.fn()
    const sensitiveError = Object.assign(new Error(`DB failure for tenant ${RAW_TENANT_UUID} secret_token_xyz`), {
      digest: 'ERR_PREVIEW_500',
    })
    await act(async () => {
      root.render(withIntl('zh-CN', h(errorMod.default, { error: sensitiveError, reset: resetSpy })))
    })
    const errorAlert = mustQuery<HTMLElement>(host, '[data-route-state="error"] [role="alert"]')
    expect(errorAlert.textContent).toContain('ERR_PREVIEW_500')
    expect(host.innerHTML).not.toMatch(UUID_RE)
    expect(host.textContent).not.toContain('secret_token_xyz')

    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => {
      retryBtn.click()
    })
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })

  it('4. 纯 RSC 领域模型：UUID 脱敏、CSV 解析、列映射必填/冲突检测、前 20 行截断与失败行单独重试负载构建', async () => {
    const model = await loadPreviewModule<ImportPreviewModelModule>('import-preview-model.ts')
    expect(model.PREVIEW_ROW_LIMIT).toBe(20)
    expect(model.MAX_IMPORT_ROWS).toBe(100)
    expect(model.MAX_CSV_BYTES).toBe(65_536)

    expect(model.containsRawUuid(`batch ${RAW_IMPORT_UUID}`)).toBe(true)
    const scrubbed = model.scrubUuidText(`Import ${RAW_IMPORT_UUID} owned by ${RAW_TENANT_UUID}`, 'IMP')
    expect(scrubbed).not.toMatch(UUID_RE)
    expect(model.formatWorkspaceRef(RAW_TENANT_UUID)).not.toMatch(UUID_RE)
    expect(model.formatImportBatchRef(RAW_IMPORT_UUID)).toBe('IMP-33333333')

    expect(model.validateDataSource('   ').ok).toBe(false)
    expect(model.validateDataSource('bad\u0007source').ok).toBe(false)
    expect(model.validateDataSource('2026 Autumn Canton Fair Booth B12')).toEqual({
      ok: true,
      value: '2026 Autumn Canton Fair Booth B12',
    })

    const csvRows = Array.from(
      { length: 25 },
      (_, idx) => `"Buyer, ""#${idx + 1}""",buyer${idx + 1}@example.test,Company ${idx + 1},DE,+49 30 1000${String(idx + 1).padStart(2, '0')},Note ${idx + 1}`,
    )
    const rawCsv = `\uFEFFFull Name,Work Email,Company,Country,Phone,Source Note\r\n${csvRows.join('\r\n')}\r\n`
    const parsed = model.parseCsvText(rawCsv)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    expect(parsed.headers).toEqual(['Full Name', 'Work Email', 'Company', 'Country', 'Phone', 'Source Note'])
    expect(parsed.rows).toHaveLength(25)

    const inferred = model.inferInitialColumnMapping(parsed.headers)
    expect(inferred).toEqual(['name', 'email', 'company', 'country', 'phone', 'sourceNote'])
    expect(model.validateColumnMapping(inferred, parsed.headers.length)).toEqual({
      ok: true,
      missingRequired: [],
      duplicateTargets: [],
      conflictingColumnIndices: [],
    })

    const missingEmailCheck = model.validateColumnMapping(['name', 'ignore', 'company', 'country', 'phone', 'ignore'], 6)
    expect(missingEmailCheck.ok).toBe(false)
    expect(missingEmailCheck.missingRequired).toEqual(['email'])

    const conflictCheck = model.validateColumnMapping(['company', 'email', 'company', 'ignore', 'phone', 'ignore'], 6)
    expect(conflictCheck.ok).toBe(false)
    expect(conflictCheck.duplicateTargets).toEqual(['company'])
    expect(conflictCheck.conflictingColumnIndices).toEqual([0, 2])

    const evaluated = model.evaluateMappedCsvRows(parsed.rows, inferred)
    expect(evaluated.totalRowCount).toBe(25)
    expect(evaluated.previewRowCount).toBe(20)
    expect(evaluated.previewRows).toHaveLength(20)
    expect(evaluated.previewTruncated).toBe(true)
    expect(evaluated.previewRows[0]?.rowNumber).toBe(1)
    expect(evaluated.previewRows[19]?.rowNumber).toBe(20)

    const mixedResults: ImportResultRow[] = [
      {
        rowNumber: 1,
        csvLineNumber: 2,
        fields: { email: 'imported.ok@example.test', name: 'Imported Buyer', company: 'Alpha', country: 'US', phone: '+1 555 0101', sourceNote: '' },
        status: 'imported',
        duplicateOfRowNumber: null,
        fieldErrors: {},
        reasonCode: null,
        serverReason: null,
      },
      {
        rowNumber: 2,
        csvLineNumber: 3,
        fields: { email: 'dup.existing@example.test', name: 'Skipped Dup', company: 'Beta', country: 'GB', phone: '+44 20 7946 0102', sourceNote: '' },
        status: 'skipped_duplicate',
        duplicateOfRowNumber: null,
        fieldErrors: {},
        reasonCode: 'existing_contact',
        serverReason: 'Already exists',
      },
      {
        rowNumber: 3,
        csvLineNumber: 4,
        fields: { email: 'not-an-email', name: 'Failed Buyer', company: 'Gamma', country: 'DE', phone: '+49 30 901820', sourceNote: 'Fix me' },
        status: 'validation_failed',
        duplicateOfRowNumber: null,
        fieldErrors: { email: 'INVALID_EMAIL' },
        reasonCode: 'invalid_email',
        serverReason: null,
      },
    ]

    const unfixedRetry = model.buildFailedRowsRetryPayload({
      resultRows: mixedResults,
      draftEdits: {},
      dataSourceRaw: 'Expo lead list',
    })
    expect(unfixedRetry.ok).toBe(false)

    const collidingRetry = model.buildFailedRowsRetryPayload({
      resultRows: mixedResults,
      draftEdits: { 3: { email: 'IMPORTED.OK@example.test' } },
      dataSourceRaw: 'Expo lead list',
    })
    expect(collidingRetry.ok).toBe(false)

    const validRetry = model.buildFailedRowsRetryPayload({
      resultRows: mixedResults,
      draftEdits: { 3: { email: 'fixed.gamma@example.test', name: 'Fixed Buyer' } },
      dataSourceRaw: 'Expo lead list',
    })
    expect(validRetry.ok).toBe(true)
    if (!validRetry.ok) return
    expect(validRetry.retryRows).toHaveLength(1)
    expect(validRetry.retryRows[0]?.rowNumber).toBe(3)
    const parsedRetryBody = JSON.parse(validRetry.body) as { csv: string; dataSource: string }
    expect(parsedRetryBody.dataSource).toBe('Expo lead list')
    expect(parsedRetryBody.csv).toContain('fixed.gamma@example.test,Fixed Buyer')
    expect(parsedRetryBody.csv).not.toContain('imported.ok@example.test')
    expect(parsedRetryBody.csv).not.toContain('dup.existing@example.test')
  })

  it('5. 页面会话守卫与本地演示守卫：未开通演示态渲染 LocalDemoNotice 零请求，正式态挂载 AppShell 且零 36 位 UUID 泄漏', async () => {
    demoGuardMock.mockResolvedValueOnce(true)
    const demoMain = await renderPreviewPage('zh-CN')
    expect(demoMain.querySelector('[data-slot="upload-dropzone"]')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(host.innerHTML).not.toMatch(UUID_RE)

    demoGuardMock.mockResolvedValueOnce(false)
    const liveMain = await renderPreviewPage('zh-CN')
    expect(requireSessionMock).toHaveBeenCalled()
    expect(liveMain.querySelector('[data-slot="upload-dropzone"]')).not.toBeNull()
    expect(liveMain.querySelector('a[href="/customers/import"]')).not.toBeNull()
    expect(liveMain.querySelector('a[href="/customers"]')).not.toBeNull()
    expect(host.innerHTML).not.toMatch(UUID_RE)
    expect(host.textContent).not.toMatch(UUID_RE)
  })

  it('6. CSV 载入、列映射必填/冲突阻断、25 行 CSV 前 20 行结构化双形态预览与 ?dryRun=1 预检闭环', async () => {
    const main = await renderPreviewPage('zh-CN')

    const rows25 = Array.from({ length: 25 }, (_, idx) =>
      `Buyer ${idx + 1},buyer${idx + 1}@ lighting-importer.test,EuroLight ${idx + 1},DE,+49 30 5550${String(idx + 1).padStart(2, '0')},Booth A${idx + 1}`.replace(
        '@ lighting-importer.test',
        '@lighting-importer.test',
      ),
    )
    const csv25 = `Full Name,Email,Company,Country,Phone,Notes\n${rows25.join('\n')}`

    await selectCsvFile(main, csv25, 'frankfurt-fair-25.csv')

    const desktopPreviewRows = main.querySelectorAll('table[data-slot="preview-desktop-table"] tbody tr[data-preview-row]')
    const mobilePreviewCards = main.querySelectorAll('[data-slot="preview-mobile-cards"] [data-slot="preview-mobile-card"]')
    expect(desktopPreviewRows).toHaveLength(20)
    expect(mobilePreviewCards).toHaveLength(20)

    const countSummary = mustQuery<HTMLElement>(main, '[data-slot="preview-count-summary"]')
    expect(countSummary.textContent).toContain('20')
    expect(countSummary.textContent).toContain('25')

    const dataSourceInput = mustQuery<HTMLInputElement>(main, 'input[data-field="data-source"]')
    await act(async () => {
      setControlValue(dataSourceInput, '2026 法兰克福照明展名片登记')
    })

    // 将第 1 列（Email，索引 1）改为 ignore -> 触发缺少必填列 email 校验阻断
    const col1Select = mustQuery<HTMLSelectElement>(main, 'select[data-mapping-col="1"]')
    await act(async () => {
      setControlValue(col1Select, 'ignore')
    })
    const missingAlert = mustQuery<HTMLElement>(main, '[data-slot="mapping-error-alert"][role="alert"]')
    expect(missingAlert.textContent?.length).toBeGreaterThan(0)

    const dryRunBtn = mustQuery<HTMLButtonElement>(main, 'button[data-action="dry-run-preflight"]')
    await act(async () => {
      dryRunBtn.click()
    })
    expect(fetchMock).not.toHaveBeenCalled()

    // 将索引 1 恢复为 email，但将索引 0 与索引 2 同时设为 company -> 触发重复映射列冲突阻断
    const col0Select = mustQuery<HTMLSelectElement>(main, 'select[data-mapping-col="0"]')
    await act(async () => {
      setControlValue(col1Select, 'email')
      setControlValue(col0Select, 'company')
    })
    const conflictAlert = mustQuery<HTMLElement>(main, '[data-slot="mapping-error-alert"][role="alert"]')
    expect(conflictAlert.textContent?.length).toBeGreaterThan(0)
    expect(col0Select.getAttribute('aria-invalid')).toBe('true')

    await act(async () => {
      dryRunBtn.click()
    })
    expect(fetchMock).not.toHaveBeenCalled()

    // 恢复索引 0 为 name，发起 ?dryRun=1 服务端预检
    await act(async () => {
      setControlValue(col0Select, 'name')
    })
    expect(main.querySelector('[data-slot="mapping-error-alert"]')).toBeNull()

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        dryRun: true,
        importId: RAW_IMPORT_UUID,
        imported: 24,
        skipped: 1,
        rows: [{ rowNumber: 2, email: 'buyer2@lighting-importer.test', status: 'skipped_duplicate', reason: `Existing buyer ${RAW_CONTACT_UUID}` }],
      }),
    )

    await act(async () => {
      dryRunBtn.click()
    })
    await flushAsync()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [dryRunUrl, dryRunInit] = fetchMock.mock.calls[0] ?? []
    expect(String(dryRunUrl)).toBe('/api/crm/contacts/import?dryRun=1')
    expect(dryRunInit?.method).toBe('POST')
    expect(dryRunInit?.cache).toBe('no-store')

    const dryRunBanner = mustQuery<HTMLElement>(main, '[data-slot="dry-run-banner"]')
    expect(dryRunBanner.textContent?.length).toBeGreaterThan(0)
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('7. 逐行导入结果清单、行内修正与“仅单独重试失败行”（断言重试请求体绝不重复提交已成功行与跳过行）及成功回执', async () => {
    const main = await renderPreviewPage('zh-CN')

    const mixedCsv = [
      'Name,Email,Company,Country,Phone,Source Note',
      'Alice Chen,alice@buyer.example,Apex Lighting,DE,+49 30 901820,Booth C1',
      'Existing Buyer,existing@buyer.example,Old Partner,NL,+31 20 7940100,Historical',
      'Bob Fischer,invalid-email-format,Nordic Trade,SE,+46 8 501234,Needs email fix',
      'Carol Diaz,carol@buyer.example,SolTech Iberia,ES,bad#phone!99,Needs phone fix',
    ].join('\n')

    await selectCsvFile(main, mixedCsv, 'mixed-contacts.csv')

    const dataSourceInput = mustQuery<HTMLInputElement>(main, 'input[data-field="data-source"]')
    await act(async () => {
      setControlValue(dataSourceInput, '2026 欧洲巡展潜在客户批次')
    })

    // 首次提交：仅发送本地校验通过的候选行（Row 1 与 Row 2），服务端返回 Row 1 imported、Row 2 skipped_duplicate
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        importId: RAW_IMPORT_UUID,
        imported: 1,
        skipped: 1,
        rows: [
          { rowNumber: 1, email: 'alice@buyer.example', status: 'imported' },
          { rowNumber: 2, email: 'existing@buyer.example', status: 'skipped_duplicate', reason: `Duplicate record ${RAW_CONTACT_UUID}` },
        ],
      }),
    )

    const submitBtn = mustQuery<HTMLButtonElement>(main, 'button[data-action="submit-import"]')
    await act(async () => {
      submitBtn.click()
    })
    await flushAsync()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [, firstInit] = fetchMock.mock.calls[0] ?? []
    const firstPayload = JSON.parse(String(firstInit?.body)) as { csv: string; dataSource: string }
    expect(firstPayload.dataSource).toBe('2026 欧洲巡展潜在客户批次')
    expect(firstPayload.csv).toContain('alice@buyer.example,Alice Chen')
    expect(firstPayload.csv).toContain('existing@buyer.example,Existing Buyer')
    expect(firstPayload.csv).not.toContain('invalid-email-format')

    // 校验逐行结果清单（桌面表格 + 移动卡片双形态齐全）
    const row1Tr = mustQuery<HTMLElement>(main, 'table[data-slot="results-desktop-table"] tr[data-result-row][data-row-number="1"]')
    const row2Tr = mustQuery<HTMLElement>(main, 'table[data-slot="results-desktop-table"] tr[data-result-row][data-row-number="2"]')
    const row3Tr = mustQuery<HTMLElement>(main, 'table[data-slot="results-desktop-table"] tr[data-result-row][data-row-number="3"]')
    const row4Tr = mustQuery<HTMLElement>(main, 'table[data-slot="results-desktop-table"] tr[data-result-row][data-row-number="4"]')

    expect(row1Tr.getAttribute('data-row-status')).toBe('imported')
    expect(row2Tr.getAttribute('data-row-status')).toBe('skipped_duplicate')
    expect(row3Tr.getAttribute('data-row-status')).toBe('validation_failed')
    expect(row4Tr.getAttribute('data-row-status')).toBe('validation_failed')

    expect(main.querySelectorAll('[data-slot="results-mobile-cards"] [data-slot="result-mobile-card"]')).toHaveLength(4)
    // 已成功行与已跳过行严禁出现行内编辑框
    expect(row1Tr.querySelector('input')).toBeNull()
    expect(row2Tr.querySelector('input')).toBeNull()
    expect(host.innerHTML).not.toMatch(UUID_RE)

    // 未修正前直接点击“仅重试失败行”：必须本地拦截且零网络请求
    const retryFailedBtn = mustQuery<HTMLButtonElement>(main, 'button[data-action="retry-failed-rows"]')
    expect(retryFailedBtn.disabled).toBe(false)
    await act(async () => {
      retryFailedBtn.click()
    })
    await flushAsync()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const row3EmailInput = mustQuery<HTMLInputElement>(main, 'input[data-inline-view="desktop"][data-row-number="3"][data-inline-field="email"]')
    expect(row3EmailInput.getAttribute('aria-invalid')).toBe('true')

    // 行内修正第 3 行邮箱与第 4 行电话后点击“仅重试失败行”
    const row4PhoneInput = mustQuery<HTMLInputElement>(main, 'input[data-inline-view="desktop"][data-row-number="4"][data-inline-field="phone"]')
    await act(async () => {
      setControlValue(row3EmailInput, 'bob.fischer@buyer.example')
      setControlValue(row4PhoneInput, '+34 91 123 4567')
    })

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        importId: RAW_RETRY_UUID,
        imported: 2,
        skipped: 0,
      }),
    )

    await act(async () => {
      retryFailedBtn.click()
    })
    await flushAsync()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const [retryUrl, retryInit] = fetchMock.mock.calls[1] ?? []
    expect(String(retryUrl)).toBe('/api/crm/contacts/import')
    const retryPayload = JSON.parse(String(retryInit?.body)) as { csv: string; dataSource: string }

    // 关键铁律断言：重试请求体仅包含修正后的失败行（Row 3 与 Row 4），严禁重复提交已成功行（Row 1）与跳过重复行（Row 2）！
    expect(retryPayload.csv).toContain('bob.fischer@buyer.example,Bob Fischer')
    expect(retryPayload.csv).toContain('carol@buyer.example,Carol Diaz')
    expect(retryPayload.csv).not.toContain('alice@buyer.example')
    expect(retryPayload.csv).not.toContain('existing@buyer.example')

    // 修正重试成功后：全部失败行转为 imported，展示脱敏回执且重试按钮禁用
    expect(mustQuery(main, 'tr[data-result-row][data-row-number="3"]').getAttribute('data-row-status')).toBe('imported')
    expect(mustQuery(main, 'tr[data-result-row][data-row-number="4"]').getAttribute('data-row-status')).toBe('imported')

    const receipt = mustQuery<HTMLElement>(main, '[data-slot="import-receipt"][role="status"]')
    expect(receipt.textContent).toContain('IMP-44444444')
    expect(host.innerHTML).not.toMatch(UUID_RE)
    expect(retryFailedBtn.disabled).toBe(true)
  })

  it('8. 403 无权导入只读阻断态：收到 403 后立即渲染只读阻断横幅并禁用全部列映射与导入/重试写操作', async () => {
    const main = await renderPreviewPage('zh-CN')

    await selectCsvFile(main, 'Name,Email\nAlice,alice@buyer.example\n', 'readonly-check.csv')
    const dataSourceInput = mustQuery<HTMLInputElement>(main, 'input[data-field="data-source"]')
    await act(async () => {
      setControlValue(dataSourceInput, '展会线索')
    })

    fetchMock.mockResolvedValueOnce(jsonResponse({ code: 'forbidden' }, 403))

    const submitBtn = mustQuery<HTMLButtonElement>(main, 'button[data-action="submit-import"]')
    await act(async () => {
      submitBtn.click()
    })
    await flushAsync()

    const forbiddenBanner = mustQuery<HTMLElement>(main, '[data-slot="forbidden-readonly-banner"][role="alert"]')
    expect(forbiddenBanner.textContent?.length).toBeGreaterThan(0)

    expect(submitBtn.disabled).toBe(true)
    expect(mustQuery<HTMLButtonElement>(main, 'button[data-action="dry-run-preflight"]').disabled).toBe(true)
    expect(dataSourceInput.disabled).toBe(true)
    for (const select of main.querySelectorAll<HTMLSelectElement>('select[data-mapping-col]')) {
      expect(select.disabled).toBe(true)
    }

    await act(async () => {
      submitBtn.click()
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('9. 404 / 501 / 503 诚实降级保留修正草稿态：绝不伪造成功回执，完整保留用户行内修正内容并在服务恢复后成功重试', async () => {
    const main = await renderPreviewPage('zh-CN')

    const csv = ['Name,Email,Company', 'Valid One,valid.one@buyer.example,Alpha Co', 'Broken Two,not-valid-email,Beta Co'].join('\n')
    await selectCsvFile(main, csv, 'degraded-draft.csv')

    const dataSourceInput = mustQuery<HTMLInputElement>(main, 'input[data-field="data-source"]')
    await act(async () => {
      setControlValue(dataSourceInput, '海关名录授权导入')
    })

    // 预检返回 501 未接入：诚实提示降级且保留列映射与预览数据
    fetchMock.mockResolvedValueOnce(jsonResponse({ code: 'not_implemented' }, 501))
    const dryRunBtn = mustQuery<HTMLButtonElement>(main, 'button[data-action="dry-run-preflight"]')
    await act(async () => {
      dryRunBtn.click()
    })
    await flushAsync()

    const degraded501 = mustQuery<HTMLElement>(main, '[data-slot="degraded-draft-banner"][role="alert"]')
    expect(degraded501.getAttribute('data-http-status')).toBe('501')
    expect(main.querySelectorAll('table[data-slot="preview-desktop-table"] tbody tr[data-preview-row]')).toHaveLength(2)
    expect(dataSourceInput.value).toBe('海关名录授权导入')

    // 首次正式导入：Row 1 成功，Row 2 本地校验失败留在逐行结果待修正
    fetchMock.mockResolvedValueOnce(jsonResponse({ imported: 1, skipped: 0 }, 200))
    await act(async () => {
      mustQuery<HTMLButtonElement>(main, 'button[data-action="submit-import"]').click()
    })
    await flushAsync()

    // 用户在行内把第 2 行邮箱修正为 draft.saved@buyer.example，随后重试遭遇 503 与 404
    const row2MobileEmail = mustQuery<HTMLInputElement>(main, 'input[data-inline-view="mobile"][data-row-number="2"][data-inline-field="email"]')
    await act(async () => {
      setControlValue(row2MobileEmail, 'draft.saved@buyer.example')
    })

    for (const status of [503, 404] as const) {
      fetchMock.mockResolvedValueOnce(jsonResponse({ code: 'external_unavailable' }, status))
      await act(async () => {
        mustQuery<HTMLButtonElement>(main, 'button[data-action="retry-failed-rows"]').click()
      })
      await flushAsync()

      const banner = mustQuery<HTMLElement>(main, '[data-slot="degraded-draft-banner"][role="alert"]')
      expect(banner.getAttribute('data-http-status')).toBe(String(status))
      // 严禁伪造成功状态：第 2 行仍为 validation_failed，且用户输入的草稿值完好无损
      expect(mustQuery(main, 'tr[data-result-row][data-row-number="2"]').getAttribute('data-row-status')).toBe('validation_failed')
      expect(mustQuery<HTMLInputElement>(main, 'input[data-inline-view="mobile"][data-row-number="2"][data-inline-field="email"]').value).toBe(
        'draft.saved@buyer.example',
      )
      expect(mustQuery<HTMLInputElement>(main, 'input[data-inline-view="desktop"][data-row-number="2"][data-inline-field="email"]').value).toBe(
        'draft.saved@buyer.example',
      )
    }

    // 服务恢复 200 后再次点击重试：仅提交第 2 行草稿并成功生成回执
    fetchMock.mockResolvedValueOnce(jsonResponse({ imported: 1, skipped: 0 }, 200))
    await act(async () => {
      mustQuery<HTMLButtonElement>(main, 'button[data-action="retry-failed-rows"]').click()
    })
    await flushAsync()

    const lastCall = fetchMock.mock.calls.at(-1)
    const lastBody = JSON.parse(String(lastCall?.[1]?.body)) as { csv: string; dataSource: string }
    expect(lastBody.csv).toContain('draft.saved@buyer.example,Broken Two')
    expect(lastBody.csv).not.toContain('valid.one@buyer.example')
    expect(mustQuery(main, 'tr[data-result-row][data-row-number="2"]').getAttribute('data-row-status')).toBe('imported')
    expect(main.querySelector('[data-slot="import-receipt"]')).not.toBeNull()
  })

  it('10. 英文界面（en）390px 移动视口全链路零中文残留、零 UUID 泄漏且全交互控件满足 min-h-11（>=44px）触控目标', async () => {
    const viewport = window as unknown as { happyDOM?: { setViewport(size: { width: number; height: number }): void } }
    viewport.happyDOM?.setViewport({ width: 390, height: 844 })

    const main = await renderPreviewPage('en')
    expect(main.textContent).not.toMatch(CJK_RE)

    await selectCsvFile(
      main,
      'Full Name,Email,Company,Phone\nLiam Smith,liam@ukbuyer.example,BritTools,invalid_phone!!\nNoah Jones,noah@ukbuyer.example,Albion Supply,+44 20 7946 0999\n',
      'uk-leads.csv',
    )
    expect(main.textContent).not.toMatch(CJK_RE)

    const dataSourceInput = mustQuery<HTMLInputElement>(main, 'input[data-field="data-source"]')
    await act(async () => {
      setControlValue(dataSourceInput, 'Birmingham Hardware Trade Show 2026')
    })

    fetchMock.mockResolvedValueOnce(jsonResponse({ importId: RAW_IMPORT_UUID, imported: 1, skipped: 0 }, 200))
    await act(async () => {
      mustQuery<HTMLButtonElement>(main, 'button[data-action="submit-import"]').click()
    })
    await flushAsync()

    expect(main.textContent).not.toMatch(CJK_RE)
    expect(main.innerHTML).not.toMatch(UUID_RE)

    // 核验 main 内所有可见交互控件（button、非 file 的 input、select、带按钮态的链接）均具备 min-h-11（textarea 具备 min-h-11 或 min-h-24）
    const interactiveControls = main.querySelectorAll<HTMLElement>('button, select, input:not([type="file"])')
    expect(interactiveControls.length).toBeGreaterThan(5)
    for (const ctrl of interactiveControls) {
      expect(ctrl.className, `控件缺少 min-h-11: ${ctrl.outerHTML}`).toContain('min-h-11')
    }
    for (const ta of main.querySelectorAll<HTMLTextAreaElement>('textarea')) {
      expect(ta.className.includes('min-h-11') || ta.className.includes('min-h-24')).toBe(true)
    }
  })
})
