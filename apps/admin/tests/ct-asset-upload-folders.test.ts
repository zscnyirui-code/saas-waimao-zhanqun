// @vitest-environment happy-dom
// CT-ASSET-UPLOAD-FOLDERS 独立验收锁测（J2-03 TDD 先行 · UI-CT-05a / P1）：
// 1. 独占路径与架构边界：apps/admin/src/app/assets/upload/** 齐全（page.tsx、loading.tsx、'use client' error.tsx、无 'use client' 纯 RSC 模型 asset-upload-model.ts、asset-upload-workbench.tsx、asset-detail-drawer.tsx、messages.zh-CN.json、messages.en.json）；
// 2. Tokens v2、MWG 无障碍结构与双语卫生：零硬编码 hex/rgb/hsl 色值、零原始 Tailwind 色板类、零 100vw、零 <ul>/<li> 包裹 checkbox/radio、zh-CN/en 键集 100% 递归对称、英文零中文残留、零内部代号（B-006 / B5-01 / UI-CT-05a / uploaddup / uploaderr 等）泄漏；
// 3. 路由加载与错误边界：loading.tsx 渲染 aria-busy 骨架屏与 motion-reduce，error.tsx 渲染 role="alert" + min-h-11 重试按钮且零敏感堆栈/UUID 泄漏；
// 4. 纯领域模型：36 位 UUID 全量脱敏、文件格式/大小预检、SHA-256 与文件名+字节大小摘要去重匹配、分组名称校验与筛选、B5-01 五类来源标记归一化（FACTORY_SHOOT / CERT_SCAN / RENDER_3D / AI_COMPOSITE / UNVERIFIED）及 B-006 存储未连接判定；
// 5. B-006 对象存储未连接铁律：404 / 501 / 503 或 storageConnected: false 时诚实显示“存储未连接”，完整保留待传队列，严禁在 DOM 任何位置出现“已上传” / "Uploaded" 伪造文案；
// 6. 预签名直传与进度展示：POST /api/merchant/assets + uploadUrl PUT 直传阶段实时进度，成功后流转 uploaded 并入库；
// 7. 重复文件去重（uploaddup）铁律：内容指纹或同名同字节命中已存在素材时拦截二次上传请求（绝不发起第二次 POST / PUT 上传请求！），展示已有素材摘要并提供一键「复用原素材」；
// 8. 上传失败（uploaderr）保留队列条目并支持单条精准重试（绝不重复重传已成功条目）；
// 9. 素材文件夹/分组新建、校验、保存回执（folder / folderok）与归类筛选；
// 10. 素材详情无障碍抽屉展示 B5-01 五类来源标记、尺寸/类型与关联分组，390px 移动视口零横向溢出、全量交互控件 min-h-11、英文态零中文残留。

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
const UPLOAD_DIR = resolve(HERE, '../src/app/assets/upload')

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const CJK_RE = /[\u4e00-\u9fff]/

const FIXED_NOW_ISO = '2026-12-16T12:00:00.000Z'
const RAW_TENANT_UUID = '11111111-2222-4333-8444-555555555555'
const RAW_USER_UUID = '22222222-3333-4444-8555-666666666666'
const RAW_ASSET_UUID_1 = '33333333-4444-4555-8666-777777777777'
const RAW_ASSET_UUID_2 = '44444444-5555-4666-8777-888888888888'
const RAW_FOLDER_UUID = '55555555-6666-4777-8888-999999999999'

type AssetProvenanceTag = 'FACTORY_SHOOT' | 'CERT_SCAN' | 'RENDER_3D' | 'AI_COMPOSITE' | 'UNVERIFIED'
type AssetMediaKind = 'IMAGE' | 'DOCUMENT' | 'VIDEO'
type UploadQueueStatus = 'queued' | 'uploading' | 'uploaded' | 'pending_storage' | 'duplicate' | 'reused' | 'failed' | 'rejected'

interface AssetUploadWorkspaceContext {
  readonly workspaceRef: string
  readonly actorRef: string
}

interface AssetFolderRecord {
  readonly folderRef: string
  readonly name: string
  readonly createdAt: string
}

interface CatalogAssetRecord {
  readonly assetRef: string
  readonly fileName: string
  readonly mimeType: string
  readonly mediaKind: AssetMediaKind
  readonly sizeBytes: number
  readonly fingerprint: string
  readonly folderName: string | null
  readonly provenanceTag: AssetProvenanceTag
  readonly widthPx: number | null
  readonly heightPx: number | null
  readonly updatedAt: string
  readonly persistedToCloud: boolean
}

type ParsedCatalogListOutcome =
  | { readonly kind: 'connected'; readonly assets: readonly CatalogAssetRecord[]; readonly folders: readonly AssetFolderRecord[] }
  | { readonly kind: 'storage_unconnected'; readonly assets: readonly CatalogAssetRecord[]; readonly folders: readonly AssetFolderRecord[] }
  | { readonly kind: 'unauthorized' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'error' }

type PresignUploadClassification =
  | {
      readonly kind: 'ready'
      readonly uploadUrl: string | null
      readonly uploadMethod: string
      readonly uploadHeaders: Readonly<Record<string, string>>
      readonly asset: CatalogAssetRecord
    }
  | { readonly kind: 'storage_unconnected' }
  | { readonly kind: 'duplicate'; readonly matchedAsset: CatalogAssetRecord | null }
  | { readonly kind: 'unauthorized' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'failed'; readonly errorDetail: string | null }

interface AssetUploadModelModule {
  readonly MERCHANT_ASSETS_ENDPOINT: '/api/merchant/assets'
  readonly ASSET_UPLOAD_MAX_FILE_BYTES: number
  readonly ASSET_FOLDER_NAME_MAX_LENGTH: number
  readonly ASSET_PROVENANCE_TAGS: readonly AssetProvenanceTag[]
  readonly UPLOAD_QUEUE_STATUSES: readonly UploadQueueStatus[]
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuid: (value: string, prefix?: string) => string
  readonly toSafeEntityRef: (raw: unknown, prefix?: string) => string
  readonly buildAssetUploadWorkspaceContext: (input?: { rawTenantId?: string; rawUserId?: string }) => AssetUploadWorkspaceContext
  readonly normalizeProvenanceTag: (raw: unknown) => AssetProvenanceTag
  readonly isRealProductEligibleProvenance: (tag: AssetProvenanceTag) => boolean
  readonly formatAssetByteSize: (bytes: number) => string
  readonly formatAssetDimensions: (widthPx: number | null | undefined, heightPx: number | null | undefined) => string | null
  readonly validateUploadCandidateFile: (
    file: Pick<File, 'name' | 'size' | 'type'>,
    maxBytes?: number,
  ) => { ok: true; normalizedMime: string; mediaKind: AssetMediaKind } | { ok: false; errorCode: 'INVALID_FORMAT' | 'EMPTY_FILE' | 'OVERSIZE' }
  readonly buildNameSizeSummaryDigest: (fileName: string, sizeBytes: number) => string
  readonly computeContentFingerprint: (file: File) => Promise<string>
  readonly findDuplicateCatalogAsset: (
    candidate: { fileName: string; sizeBytes: number; fingerprint: string },
    existingAssets: readonly CatalogAssetRecord[],
  ) => CatalogAssetRecord | null
  readonly validateFolderName: (
    rawName: string,
    existingFolders: readonly string[],
  ) => { ok: true; normalizedName: string } | { ok: false; errorCode: 'EMPTY' | 'TOO_LONG' | 'INVALID_CHARS' | 'DUPLICATE' }
  readonly filterAssetsByFolder: (assets: readonly CatalogAssetRecord[], folderFilter: string) => CatalogAssetRecord[]
  readonly parseCatalogAssetsResponse: (status: number, payload: unknown) => ParsedCatalogListOutcome
  readonly classifyPresignUploadResponse: (
    status: number,
    payload: unknown,
    fallbackMeta: {
      fileName: string
      mimeType: string
      mediaKind: AssetMediaKind
      sizeBytes: number
      fingerprint: string
      folderName: string | null
      provenanceTag: AssetProvenanceTag
      nowIso: string
    },
  ) => PresignUploadClassification
}

interface AssetUploadWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialContext?: AssetUploadWorkspaceContext
  readonly maxFileSizeBytes?: number
  readonly nowIso?: string
}

interface AssetUploadWorkbenchModule {
  readonly AssetUploadWorkbench: ComponentType<AssetUploadWorkbenchProps>
}

interface AssetUploadPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function loadUploadModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(UPLOAD_DIR, fileName))) as T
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

async function flushUi(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

function urlOf(input: Parameters<typeof fetch>[0]): URL {
  const raw = input instanceof Request ? input.url : String(input)
  return new URL(raw, 'https://admin.neutral-host.test')
}

function methodOf(input: Parameters<typeof fetch>[0], init?: RequestInit): string {
  if (init?.method) return init.method.toUpperCase()
  if (input instanceof Request) return input.method.toUpperCase()
  return 'GET'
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

function selectFilesOnInput(el: HTMLInputElement, files: readonly File[]): void {
  Object.defineProperty(el, 'files', {
    value: files,
    configurable: true,
  })
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function setViewportSize(width: number, height: number): void {
  const vp = window as unknown as { happyDOM?: { setViewport?: (size: { width: number; height: number }) => void } }
  vp.happyDOM?.setViewport?.({ width, height })
}

describe('CT-ASSET-UPLOAD-FOLDERS · 素材上传、去重、失败重试、分组与 B5-01 来源标记工作台（UI-CT-05a）', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    activeLocale = 'zh-CN'
    setViewportSize(1440, 900)
    localStorage.clear()
    sessionStorage.clear()
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: RAW_TENANT_UUID,
      userId: RAW_USER_UUID,
    })
    demoGuardMock.mockReset().mockResolvedValue(false)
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

  function countUploadRequests(): number {
    return fetchMock.mock.calls.filter(([input, init]) => {
      const m = methodOf(input, init)
      const u = urlOf(input)
      return (m === 'POST' && u.pathname === '/api/merchant/assets') || m === 'PUT'
    }).length
  }

  function countPresignPostCalls(): number {
    return fetchMock.mock.calls.filter(([input, init]) => methodOf(input, init) === 'POST' && urlOf(input).pathname === '/api/merchant/assets').length
  }

  async function mountWorkbench(props: AssetUploadWorkbenchProps): Promise<void> {
    activeLocale = props.locale
    const { AssetUploadWorkbench } = await loadUploadModule<AssetUploadWorkbenchModule>('asset-upload-workbench.tsx')
    await act(async () => {
      root.render(withIntl(props.locale, h(AssetUploadWorkbench, { nowIso: FIXED_NOW_ISO, ...props })))
    })
    await flushUi()
  }

  async function mountFullPage(locale: EnabledAdminLocale): Promise<HTMLElement> {
    activeLocale = locale
    const pageMod = await loadUploadModule<AssetUploadPageModule>('page.tsx')
    const pageEl = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(pageEl.type).toBe(AppShell)
    expect(pageEl.props.current).toBe('/assets/upload')
    const shell = await AppShell(pageEl.props)
    await act(async () => {
      root.render(withIntl(locale, shell))
    })
    await flushUi()
    return mustQuery<HTMLElement>(host, 'main#main')
  }

  it('① 独占路径文件完整性、纯 RSC 模型边界、Tokens v2 零硬编码色值、零 100vw 与双语字典 100% 递归对称', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'asset-upload-model.ts',
      'asset-upload-workbench.tsx',
      'asset-detail-drawer.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(UPLOAD_DIR, file)), `缺少 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(UPLOAD_DIR, 'asset-upload-model.ts'), 'utf8')
    expect(modelSrc).not.toContain("'use client'")
    expect(modelSrc).not.toContain('"use client"')

    const errorSrc = readFileSync(join(UPLOAD_DIR, 'error.tsx'), 'utf8')
    expect(errorSrc.trimStart().startsWith("'use client'") || errorSrc.trimStart().startsWith('"use client"')).toBe(true)

    const entries = readdirSync(UPLOAD_DIR).filter((name) => /\.(ts|tsx|json)$/.test(name))
    for (const fileName of entries) {
      const raw = readFileSync(join(UPLOAD_DIR, fileName), 'utf8')
      const code = fileName.endsWith('.json') ? raw : stripComments(raw)
      expect(code, `${fileName} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      if (fileName.endsWith('.ts') || fileName.endsWith('.tsx')) {
        expect(code, `${fileName} 禁止硬编码 rgb/hsl 或非语义 Tailwind 色板`).not.toMatch(
          /\b(?:rgb|rgba|hsl|hsla)\s*\(|\b(?:bg-black|text-white|slate-\d+|gray-\d+|zinc-\d+|red-\d+|amber-\d+|yellow-\d+|green-\d+|emerald-\d+|blue-\d+|indigo-\d+)\b/,
        )
        expect(code, `${fileName} 禁止使用 100vw`).not.toMatch(/\b100vw\b/)
        expect(code, `${fileName} 禁止用 <ul>/<li> 包裹 checkbox 或 radio`).not.toMatch(/<li[^>]*>[\s\S]{0,180}type=["'](?:checkbox|radio)["']/)
      }
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(UPLOAD_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(UPLOAD_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    const leakedInternalRe =
      /\b(?:B-006|B-005|B-007|B5-01|B5-07|B5-09|UI-CT-05a|CT-ASSET-UPLOAD-FOLDERS|uploaddup|uploaderr|uploadok|folderok)\b|本地草稿演练|本地模拟/
    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `messages.zh-CN.json:${k}`).not.toBe('')
      expect(v, `messages.zh-CN.json:${k} 不得泄漏内部编号`).not.toMatch(leakedInternalRe)
    }
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `messages.en.json:${k}`).not.toBe('')
      expect(v, `messages.en.json:${k} 不得残留中文`).not.toMatch(CJK_RE)
      expect(v, `messages.en.json:${k} 不得泄漏内部编号`).not.toMatch(leakedInternalRe)
    }
  })

  it('② loading.tsx 与 error.tsx 满足无障碍骨架屏、motion-reduce、min-h-11 重试与零敏感堆栈/UUID 泄漏', async () => {
    const loadingMod = await loadUploadModule<{ default: ComponentType }>('loading.tsx')
    for (const loc of ['zh-CN', 'en'] as const) {
      activeLocale = loc
      await act(async () => {
        root.render(withIntl(loc, h(loadingMod.default)))
      })
      await flushUi()
      const loadingSection = mustQuery<HTMLElement>(host, '[data-route-state="loading"]')
      expect(loadingSection.getAttribute('aria-busy')).toBe('true')
      expect(host.innerHTML).toContain('motion-reduce:animate-none')
      if (loc === 'en') {
        expect(host.textContent).not.toMatch(CJK_RE)
      }
    }

    const resetSpy = vi.fn()
    const errorMod = await loadUploadModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')
    const boom = Object.assign(new Error(`R2_SECRET_KEY s3://bucket-cred ${RAW_TENANT_UUID}`), { digest: 'ASSET_UPL_ERR_09' })
    await act(async () => {
      root.render(withIntl('zh-CN', h(errorMod.default, { error: boom, reset: resetSpy })))
    })
    await flushUi()

    const alertBox = mustQuery<HTMLElement>(host, '[role="alert"]')
    expect(alertBox.textContent).not.toContain('R2_SECRET_KEY')
    expect(alertBox.textContent).not.toContain('s3://bucket-cred')
    expect(alertBox.textContent).not.toMatch(UUID_RE)
    const retryBtn = mustQuery<HTMLButtonElement>(alertBox, 'button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })

  it('③ 纯领域模型：UUID 全量脱敏、文件预检、SHA-256/文件名+字节摘要去重、分组校验与 B5-01 来源标记归一化', async () => {
    const model = await loadUploadModule<AssetUploadModelModule>('asset-upload-model.ts')
    expect(model.MERCHANT_ASSETS_ENDPOINT).toBe('/api/merchant/assets')
    expect(model.ASSET_UPLOAD_MAX_FILE_BYTES).toBe(50 * 1024 * 1024)
    expect(model.ASSET_PROVENANCE_TAGS).toEqual(['FACTORY_SHOOT', 'CERT_SCAN', 'RENDER_3D', 'AI_COMPOSITE', 'UNVERIFIED'])

    // 1. UUID 脱敏
    expect(model.containsRawUuid(RAW_ASSET_UUID_1)).toBe(true)
    const redactedText = model.redactRawUuid(`素材 ${RAW_ASSET_UUID_1} 归属租户 ${RAW_TENANT_UUID}`, 'AST')
    expect(redactedText).not.toMatch(UUID_RE)
    expect(redactedText).toMatch(/AST-[A-Z0-9]{6}/)
    const ctx = model.buildAssetUploadWorkspaceContext({ rawTenantId: RAW_TENANT_UUID, rawUserId: RAW_USER_UUID })
    expect(ctx.workspaceRef).not.toMatch(UUID_RE)
    expect(ctx.actorRef).not.toMatch(UUID_RE)

    // 2. B5-01 来源标记归一化与真实产品位资格判定
    expect(model.normalizeProvenanceTag('FACTORY_SHOOT')).toBe('FACTORY_SHOOT')
    expect(model.normalizeProvenanceTag('UPLOADED')).toBe('FACTORY_SHOOT')
    expect(model.normalizeProvenanceTag('CERT_SCAN')).toBe('CERT_SCAN')
    expect(model.normalizeProvenanceTag('RENDER_3D')).toBe('RENDER_3D')
    expect(model.normalizeProvenanceTag('RENDERED')).toBe('RENDER_3D')
    expect(model.normalizeProvenanceTag('AI_COMPOSITE')).toBe('AI_COMPOSITE')
    expect(model.normalizeProvenanceTag('AI_GENERATED')).toBe('AI_COMPOSITE')
    expect(model.normalizeProvenanceTag('UNKNOWN_CUSTOM')).toBe('UNVERIFIED')
    expect(model.normalizeProvenanceTag(null)).toBe('UNVERIFIED')
    expect(model.isRealProductEligibleProvenance('FACTORY_SHOOT')).toBe(true)
    expect(model.isRealProductEligibleProvenance('CERT_SCAN')).toBe(true)
    expect(model.isRealProductEligibleProvenance('RENDER_3D')).toBe(false)
    expect(model.isRealProductEligibleProvenance('AI_COMPOSITE')).toBe(false)
    expect(model.isRealProductEligibleProvenance('UNVERIFIED')).toBe(false)

    // 3. 文件预检与尺寸格式化
    expect(model.validateUploadCandidateFile({ name: 'pump.jpg', size: 2048, type: 'image/jpeg' })).toEqual({
      ok: true,
      normalizedMime: 'image/jpeg',
      mediaKind: 'IMAGE',
    })
    expect(model.validateUploadCandidateFile({ name: 'iso9001.pdf', size: 8192, type: 'application/pdf' })).toEqual({
      ok: true,
      normalizedMime: 'application/pdf',
      mediaKind: 'DOCUMENT',
    })
    expect(model.validateUploadCandidateFile({ name: 'line-tour.mp4', size: 40_960, type: 'video/mp4' })).toEqual({
      ok: true,
      normalizedMime: 'video/mp4',
      mediaKind: 'VIDEO',
    })
    expect(model.validateUploadCandidateFile({ name: 'malware.exe', size: 128, type: 'application/x-msdownload' })).toEqual({
      ok: false,
      errorCode: 'INVALID_FORMAT',
    })
    expect(model.validateUploadCandidateFile({ name: 'empty.png', size: 0, type: 'image/png' })).toEqual({
      ok: false,
      errorCode: 'EMPTY_FILE',
    })
    expect(model.validateUploadCandidateFile({ name: 'huge.mp4', size: 51 * 1024 * 1024, type: 'video/mp4' })).toEqual({
      ok: false,
      errorCode: 'OVERSIZE',
    })
    expect(model.formatAssetDimensions(1920, 1080)).toBe('1920 × 1080 px')
    expect(model.formatAssetDimensions(null, null)).toBeNull()

    // 4. 内容指纹与去重匹配
    const fileA = new File([new Uint8Array([10, 20, 30, 40, 50])], 'cnc-lathe.jpg', { type: 'image/jpeg' })
    const fileARenamed = new File([new Uint8Array([10, 20, 30, 40, 50])], 'cnc-lathe-renamed.jpg', { type: 'image/jpeg' })
    const fpA = await model.computeContentFingerprint(fileA)
    const fpARenamed = await model.computeContentFingerprint(fileARenamed)
    expect(fpA.length).toBeGreaterThan(8)
    expect(fpA).toBe(fpARenamed)

    const existingRecord: CatalogAssetRecord = {
      assetRef: 'AST-100001',
      fileName: 'cnc-lathe.jpg',
      mimeType: 'image/jpeg',
      mediaKind: 'IMAGE',
      sizeBytes: fileA.size,
      fingerprint: fpA,
      folderName: '车间设备',
      provenanceTag: 'FACTORY_SHOOT',
      widthPx: 2400,
      heightPx: 1600,
      updatedAt: FIXED_NOW_ISO,
      persistedToCloud: true,
    }
    // 异名同内容指纹命中
    expect(
      model.findDuplicateCatalogAsset({ fileName: 'cnc-lathe-renamed.jpg', sizeBytes: fileARenamed.size, fingerprint: fpARenamed }, [existingRecord]),
    ).toEqual(existingRecord)
    // 同名同字节大小摘要命中（即使旧记录无 SHA-256 指纹）
    const legacyRecord: CatalogAssetRecord = { ...existingRecord, assetRef: 'AST-100002', fingerprint: '' }
    expect(model.findDuplicateCatalogAsset({ fileName: 'CNC-LATHE.JPG', sizeBytes: fileA.size, fingerprint: 'sha256-other' }, [legacyRecord])).toEqual(
      legacyRecord,
    )

    // 5. 分组名称校验与 B-006 未连接响应归类
    expect(model.validateFolderName('  2027 春季展会  ', ['证书原件'])).toEqual({ ok: true, normalizedName: '2027 春季展会' })
    expect(model.validateFolderName('   ', [])).toEqual({ ok: false, errorCode: 'EMPTY' })
    expect(model.validateFolderName('../secret', [])).toEqual({ ok: false, errorCode: 'INVALID_CHARS' })
    expect(model.validateFolderName('证书原件', ['证书原件'])).toEqual({ ok: false, errorCode: 'DUPLICATE' })

    expect(model.parseCatalogAssetsResponse(503, { error: 'R2 not configured' }).kind).toBe('storage_unconnected')
    expect(model.parseCatalogAssetsResponse(200, { storageConnected: false, assets: [] }).kind).toBe('storage_unconnected')
  })

  it('④ page.tsx 会话守卫、未开通本地演示降级与正式态 AppShell 挂载，全 DOM 零 36 位 UUID 泄漏', async () => {
    demoGuardMock.mockResolvedValueOnce(true)
    await mountFullPage('zh-CN')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(host.innerHTML).not.toMatch(UUID_RE)

    demoGuardMock.mockResolvedValueOnce(false)
    fetchMock.mockImplementation(async (input, init) => {
      const u = urlOf(input)
      if (methodOf(input, init) === 'GET' && u.pathname === '/api/merchant/assets') {
        expect(init?.cache).toBe('no-store')
        return jsonResponse({
          storageConnected: true,
          folders: [{ id: RAW_FOLDER_UUID, name: '工厂车间', createdAt: FIXED_NOW_ISO }],
          assets: [
            {
              id: RAW_ASSET_UUID_1,
              fileName: 'workshop-bay-01.jpg',
              mimeType: 'image/jpeg',
              sizeBytes: 245_760,
              fingerprint: 'sha256-workshop01',
              folderName: '工厂车间',
              provenanceTag: 'FACTORY_SHOOT',
              widthPx: 1920,
              heightPx: 1280,
              updatedAt: FIXED_NOW_ISO,
            },
          ],
        })
      }
      throw new Error(`Unexpected request ${methodOf(input, init)} ${u.pathname}`)
    })

    const mainEl = await mountFullPage('zh-CN')
    expect(mainEl.textContent).toContain('workshop-bay-01.jpg')
    expect(host.innerHTML).not.toMatch(UUID_RE)
    expect(document.body.innerHTML).not.toMatch(UUID_RE)
  })

  it('⑤ [核心铁律 B-006] 对象存储未连接（404 / 501 / 503 / storageConnected:false）时诚实显示“存储未连接”，完整保留待传队列，严禁出现“已上传”伪造文案', async () => {
    const unconnectedScenarios: readonly { label: string; status: number; body: unknown }[] = [
      { label: '404', status: 404, body: { error: 'Not Found' } },
      { label: '501', status: 501, body: { error: 'Not Implemented' } },
      { label: '503', status: 503, body: { error: 'Object storage unavailable' } },
      { label: 'storageConnected:false', status: 200, body: { storageConnected: false, assets: [] } },
    ]

    for (const scenario of unconnectedScenarios) {
      fetchMock.mockReset().mockImplementation(async (input, init) => {
        const u = urlOf(input)
        const m = methodOf(input, init)
        if (u.pathname === '/api/merchant/assets' && (m === 'GET' || m === 'POST')) {
          return jsonResponse(scenario.body, scenario.status)
        }
        throw new Error(`Unexpected request in ${scenario.label}: ${m} ${u.pathname}`)
      })

      // 中文态核验
      await mountWorkbench({ locale: 'zh-CN', initialContext: { workspaceRef: 'WSP-A1B2C3', actorRef: 'ACT-D4E5F6' } })

      const fileInput = mustQuery<HTMLInputElement>(host, '[data-slot="upload-dropzone"] input[type="file"]')
      const pendingFile1 = new File([new Uint8Array([1, 2, 3, 4, 5, 6])], 'ce-certificate-2026.pdf', { type: 'application/pdf' })
      const pendingFile2 = new File([new Uint8Array([7, 8, 9, 10, 11])], 'stamping-press.jpg', { type: 'image/jpeg' })
      await act(async () => {
        selectFilesOnInput(fileInput, [pendingFile1, pendingFile2])
      })
      await flushUi()

      const unconnectedBanner = mustQuery<HTMLElement>(host, '[data-storage-connection="unconnected"]')
      expect(unconnectedBanner.getAttribute('role')).toBe('alert')
      expect(unconnectedBanner.textContent).toContain('存储未连接')

      // 待传队列必须完整保留两项，且进度处于诚实 unavailable 态
      const queueItems = Array.from(host.querySelectorAll<HTMLElement>('[data-queue-item]'))
      expect(queueItems, `场景 ${scenario.label} 待传队列必须保留全部已选文件`).toHaveLength(2)
      for (const item of queueItems) {
        expect(item.dataset.queueStatus).toBe('pending_storage')
        expect(item.querySelector('[data-progress-state="unavailable"]')).not.toBeNull()
      }
      expect(host.textContent).toContain('ce-certificate-2026.pdf')
      expect(host.textContent).toContain('stamping-press.jpg')

      // 显式核心负向断言：整个页面与队列绝不出现“已上传”伪造文案！
      expect(document.body.textContent, `场景 ${scenario.label} (zh-CN) 严禁出现“已上传”文案`).not.toContain('已上传')

      // 英文态对称核验
      await mountWorkbench({ locale: 'en', initialContext: { workspaceRef: 'WSP-A1B2C3', actorRef: 'ACT-D4E5F6' } })
      const enFileInput = mustQuery<HTMLInputElement>(host, '[data-slot="upload-dropzone"] input[type="file"]')
      await act(async () => {
        selectFilesOnInput(enFileInput, [pendingFile1])
      })
      await flushUi()

      const enBanner = mustQuery<HTMLElement>(host, '[data-storage-connection="unconnected"]')
      expect(enBanner.textContent?.toLowerCase()).toContain('storage not connected')
      expect(host.querySelectorAll('[data-queue-status="pending_storage"]')).toHaveLength(1)
      expect(document.body.textContent, `场景 ${scenario.label} (en) 严禁出现 Uploaded 伪造文案`).not.toMatch(/\buploaded\b/i)
      expect(document.body.textContent).not.toMatch(CJK_RE)
    }
  })

  it('⑥ 预签名直传进度与成功入库（uploadok）：实时展示传输进度，PUT 完成后入库并脱敏 UUID', async () => {
    let resolvePut!: (res: Response) => void
    const putGate = new Promise<Response>((resolve) => {
      resolvePut = resolve
    })
    const capturedPostBodies: Record<string, unknown>[] = []

    fetchMock.mockImplementation(async (input, init) => {
      const u = urlOf(input)
      const m = methodOf(input, init)
      if (m === 'GET' && u.pathname === '/api/merchant/assets') {
        return jsonResponse({ storageConnected: true, folders: [{ name: '核心产品图' }], assets: [] })
      }
      if (m === 'POST' && u.pathname === '/api/merchant/assets') {
        const parsedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        capturedPostBodies.push(parsedBody)
        return jsonResponse(
          {
            storageConnected: true,
            uploadUrl: 'https://upload.r2-presigned.neutral.test/object-put-01',
            uploadMethod: 'PUT',
            asset: {
              id: RAW_ASSET_UUID_1,
              fileName: parsedBody.fileName,
              mimeType: parsedBody.mimeType,
              sizeBytes: parsedBody.sizeBytes,
              fingerprint: parsedBody.fingerprint,
              folderName: parsedBody.folderName,
              provenanceTag: parsedBody.provenanceTag,
              widthPx: 2560,
              heightPx: 1440,
              updatedAt: FIXED_NOW_ISO,
            },
          },
          201,
        )
      }
      if (m === 'PUT' && u.origin === 'https://upload.r2-presigned.neutral.test') {
        return putGate
      }
      throw new Error(`Unexpected request: ${m} ${u.href}`)
    })

    await mountWorkbench({ locale: 'zh-CN', initialContext: { workspaceRef: 'WSP-A1B2C3', actorRef: 'ACT-D4E5F6' } })

    const folderSelect = mustQuery<HTMLSelectElement>(host, 'select[data-upload-target-folder]')
    const provenanceSelect = mustQuery<HTMLSelectElement>(host, 'select[data-upload-provenance-select]')
    await act(async () => {
      setSelectValue(folderSelect, '核心产品图')
      setSelectValue(provenanceSelect, 'FACTORY_SHOOT')
    })

    const fileInput = mustQuery<HTMLInputElement>(host, '[data-slot="upload-dropzone"] input[type="file"]')
    const freshFile = new File([new Uint8Array([21, 22, 23, 24, 25, 26, 27, 28])], 'hydraulic-valve-v3.png', { type: 'image/png' })
    await act(async () => {
      selectFilesOnInput(fileInput, [freshFile])
    })
    await flushUi()

    // PUT 直传尚未完成时必须展示进行中进度条，而非提前宣称已上传
    const inFlightItem = mustQuery<HTMLElement>(host, '[data-queue-item]')
    expect(inFlightItem.dataset.queueStatus).toBe('uploading')
    expect(inFlightItem.querySelector('[data-progress-state="active"]')).not.toBeNull()
    expect(capturedPostBodies).toHaveLength(1)
    expect(capturedPostBodies[0]?.folderName).toBe('核心产品图')
    expect(capturedPostBodies[0]?.provenanceTag).toBe('FACTORY_SHOOT')

    // 放行直传 PUT 完成
    await act(async () => {
      resolvePut(new Response(null, { status: 200 }))
    })
    await flushUi()

    const doneItem = mustQuery<HTMLElement>(host, '[data-queue-item]')
    expect(doneItem.dataset.queueStatus).toBe('uploaded')
    expect(doneItem.querySelector('[data-progress-state="complete"]')).not.toBeNull()
    expect(doneItem.textContent).toContain('已上传')

    const catalogSection = mustQuery<HTMLElement>(host, '[data-catalog-section]')
    expect(catalogSection.textContent).toContain('hydraulic-valve-v3.png')
    expect(document.body.innerHTML).not.toMatch(UUID_RE)
  })

  it('⑦ [核心铁律 uploaddup] 重复文件命中内容指纹或同名同大小摘要时拦截二次上传请求（绝不发起第二次上传！），展示原素材摘要并支持一键「复用原素材」', async () => {
    const sharedBytes = new Uint8Array([91, 92, 93, 94, 95, 96, 97, 98, 99, 100])
    const originalFile = new File([sharedBytes], 'servo-motor-front.jpg', { type: 'image/jpeg' })
    const renamedDuplicateFile = new File([sharedBytes], 'servo-motor-copy-renamed.jpg', { type: 'image/jpeg' })
    const sameNameSizeDuplicate = new File([new Uint8Array(10).fill(5)], 'SERVO-MOTOR-FRONT.JPG', { type: 'image/jpeg' })

    fetchMock.mockImplementation(async (input, init) => {
      const u = urlOf(input)
      const m = methodOf(input, init)
      if (m === 'GET' && u.pathname === '/api/merchant/assets') {
        return jsonResponse({ storageConnected: true, folders: [{ name: '伺服电机系列' }], assets: [] })
      }
      if (m === 'POST' && u.pathname === '/api/merchant/assets') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        return jsonResponse(
          {
            storageConnected: true,
            asset: {
              id: RAW_ASSET_UUID_1,
              fileName: body.fileName,
              mimeType: body.mimeType,
              sizeBytes: body.sizeBytes,
              fingerprint: body.fingerprint,
              folderName: '伺服电机系列',
              provenanceTag: 'FACTORY_SHOOT',
              widthPx: 1600,
              heightPx: 1200,
              updatedAt: FIXED_NOW_ISO,
            },
          },
          201,
        )
      }
      throw new Error(`Unexpected request: ${m} ${u.href}`)
    })

    await mountWorkbench({ locale: 'zh-CN', initialContext: { workspaceRef: 'WSP-A1B2C3', actorRef: 'ACT-D4E5F6' } })
    const fileInput = mustQuery<HTMLInputElement>(host, '[data-slot="upload-dropzone"] input[type="file"]')

    // 第一次上传原始文件 -> 发起且仅发起 1 次 POST 上传请求
    await act(async () => {
      selectFilesOnInput(fileInput, [originalFile])
    })
    await flushUi()
    expect(countPresignPostCalls()).toBe(1)
    expect(countUploadRequests()).toBe(1)

    // 第二次选入内容完全相同但改了文件名的重复文件 -> SHA-256 指纹命中拦截，绝不发起第 2 次上传请求！
    await act(async () => {
      selectFilesOnInput(fileInput, [renamedDuplicateFile])
    })
    await flushUi()
    expect(countPresignPostCalls(), 'SHA-256 内容指纹命中的重复文件严禁发起第二次 POST 上传请求').toBe(1)
    expect(countUploadRequests(), '重复文件严禁发起任何二次上传网络请求').toBe(1)

    const dupEntry = mustQuery<HTMLElement>(host, '[data-queue-status="duplicate"]')
    const matchBox = mustQuery<HTMLElement>(dupEntry, '[data-duplicate-match]')
    expect(matchBox.textContent).toContain('servo-motor-front.jpg')

    // 点击一键「复用原素材」 -> 流转 reused、高亮定位原素材，且仍然绝不发起第 2 次上传请求！
    const reuseBtn = mustQuery<HTMLButtonElement>(dupEntry, 'button[data-action="reuse-original"]')
    expect(reuseBtn.textContent).toContain('复用原素材')
    expect(reuseBtn.className).toContain('min-h-11')
    await act(async () => {
      reuseBtn.click()
    })
    await flushUi()

    expect(countPresignPostCalls(), '点击「复用原素材」后严禁发起第二次上传请求').toBe(1)
    expect(countUploadRequests()).toBe(1)
    expect(host.querySelector('[data-queue-status="reused"]')).not.toBeNull()
    const highlightedCard = mustQuery<HTMLElement>(host, '[data-catalog-asset][data-highlighted="true"]')
    expect(highlightedCard.textContent).toContain('servo-motor-front.jpg')

    // 第三次选入同名同字节大小的文件 -> 同样被摘要去重拦截，上传请求总数保持为 1！
    await act(async () => {
      selectFilesOnInput(fileInput, [sameNameSizeDuplicate])
    })
    await flushUi()
    expect(countPresignPostCalls(), '同名同字节大小重复文件严禁发起第二次上传请求').toBe(1)
    expect(countUploadRequests()).toBe(1)
  })

  it('⑧ 上传失败（uploaderr）保留队列条目并支持单条精准重试（不重传已成功条目）', async () => {
    let unstableAttempts = 0

    fetchMock.mockImplementation(async (input, init) => {
      const u = urlOf(input)
      const m = methodOf(input, init)
      if (m === 'GET' && u.pathname === '/api/merchant/assets') {
        return jsonResponse({ storageConnected: true, folders: [], assets: [] })
      }
      if (m === 'POST' && u.pathname === '/api/merchant/assets') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        if (body.fileName === 'unstable-scan.pdf') {
          unstableAttempts += 1
          if (unstableAttempts === 1) {
            return jsonResponse({ storageConnected: true, error: `Gateway write timeout ${RAW_ASSET_UUID_2}` }, 500)
          }
        }
        return jsonResponse(
          {
            storageConnected: true,
            asset: {
              id: body.fileName === 'unstable-scan.pdf' ? RAW_ASSET_UUID_2 : RAW_ASSET_UUID_1,
              fileName: body.fileName,
              mimeType: body.mimeType,
              sizeBytes: body.sizeBytes,
              fingerprint: body.fingerprint,
              folderName: null,
              provenanceTag: 'CERT_SCAN',
              updatedAt: FIXED_NOW_ISO,
            },
          },
          201,
        )
      }
      throw new Error(`Unexpected request: ${m} ${u.href}`)
    })

    await mountWorkbench({ locale: 'zh-CN', initialContext: { workspaceRef: 'WSP-A1B2C3', actorRef: 'ACT-D4E5F6' } })
    const fileInput = mustQuery<HTMLInputElement>(host, '[data-slot="upload-dropzone"] input[type="file"]')

    const okFile = new File([new Uint8Array([31, 32, 33, 34])], 'rohs-report-ok.pdf', { type: 'application/pdf' })
    const errFile = new File([new Uint8Array([41, 42, 43, 44, 45])], 'unstable-scan.pdf', { type: 'application/pdf' })

    await act(async () => {
      selectFilesOnInput(fileInput, [okFile, errFile])
    })
    await flushUi()

    expect(countPresignPostCalls()).toBe(2)
    expect(host.querySelectorAll('[data-queue-status="uploaded"]')).toHaveLength(1)
    const failedEntry = mustQuery<HTMLElement>(host, '[data-queue-status="failed"]')
    expect(failedEntry.textContent).toContain('unstable-scan.pdf')
    expect(failedEntry.querySelector('[role="alert"]')).not.toBeNull()
    // 服务端错误中包含的 36 位 UUID 同样必须被脱敏
    expect(document.body.innerHTML).not.toMatch(UUID_RE)

    // 点击失败条目的单条重试按钮 -> 仅对 unstable-scan.pdf 发起 1 次新 POST，不重传 rohs-report-ok.pdf
    const retryItemBtn = mustQuery<HTMLButtonElement>(failedEntry, 'button[data-action="retry-item"]')
    expect(retryItemBtn.className).toContain('min-h-11')
    await act(async () => {
      retryItemBtn.click()
    })
    await flushUi()

    expect(countPresignPostCalls()).toBe(3)
    expect(unstableAttempts).toBe(2)
    expect(host.querySelector('[data-queue-status="failed"]')).toBeNull()
    expect(host.querySelectorAll('[data-queue-status="uploaded"]')).toHaveLength(2)
  })

  it('⑨ 素材分组/文件夹新建、交互后校验、保存回执（folder / folderok）与目录筛选归类', async () => {
    fetchMock.mockImplementation(async (input, init) => {
      const u = urlOf(input)
      const m = methodOf(input, init)
      if (m === 'GET' && u.pathname === '/api/merchant/assets') {
        return jsonResponse({
          storageConnected: true,
          folders: [{ name: '检测证书' }],
          assets: [
            {
              id: RAW_ASSET_UUID_1,
              fileName: 'tuv-cert-2026.pdf',
              mimeType: 'application/pdf',
              sizeBytes: 128_000,
              fingerprint: 'sha256-tuv2026',
              folderName: '检测证书',
              provenanceTag: 'CERT_SCAN',
              updatedAt: FIXED_NOW_ISO,
            },
            {
              id: RAW_ASSET_UUID_2,
              fileName: 'unfiled-bracket.jpg',
              mimeType: 'image/jpeg',
              sizeBytes: 96_000,
              fingerprint: 'sha256-bracket',
              folderName: null,
              provenanceTag: 'UNVERIFIED',
              widthPx: 1200,
              heightPx: 900,
              updatedAt: FIXED_NOW_ISO,
            },
          ],
        })
      }
      throw new Error(`Unexpected request: ${m} ${u.href}`)
    })

    await mountWorkbench({ locale: 'zh-CN', initialContext: { workspaceRef: 'WSP-A1B2C3', actorRef: 'ACT-D4E5F6' } })

    const folderForm = mustQuery<HTMLFormElement>(host, 'form[data-folder-create-form]')
    const folderInput = mustQuery<HTMLInputElement>(folderForm, 'input[data-folder-name-input]')
    expect(folderInput.getAttribute('aria-invalid')).toBe('false')

    // 提交非法分组名（含路径穿越符） -> aria-invalid="true" + role="alert"
    await act(async () => {
      setInputValue(folderInput, '../非法目录')
      folderForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(folderInput.getAttribute('aria-invalid')).toBe('true')
    expect(mustQuery<HTMLElement>(folderForm, '[data-folder-error]').getAttribute('role')).toBe('alert')

    // 输入合法新分组名并保存 -> 错误清除，输出 folderok 保存回执，且不触发虚假上传请求
    await act(async () => {
      setInputValue(folderInput, '2027 广交会展品')
    })
    expect(folderInput.getAttribute('aria-invalid')).toBe('false')

    await act(async () => {
      folderForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(countUploadRequests()).toBe(0)

    const savedReceipt = mustQuery<HTMLElement>(host, '[data-folder-saved-receipt]')
    expect(savedReceipt.getAttribute('role')).toBe('status')
    expect(savedReceipt.textContent).toContain('2027 广交会展品')

    // 将未归类素材 unfiled-bracket.jpg 归入新建的「2027 广交会展品」分组
    const catalogCards = Array.from(host.querySelectorAll<HTMLElement>('[data-catalog-asset]'))
    expect(catalogCards).toHaveLength(2)
    const unfiledCard = catalogCards.find((card) => card.textContent?.includes('unfiled-bracket.jpg'))
    if (!unfiledCard) throw new Error('Expected unfiled-bracket.jpg card')
    const assignSelect = mustQuery<HTMLSelectElement>(unfiledCard, 'select[data-assign-folder-select]')
    await act(async () => {
      setSelectValue(assignSelect, '2027 广交会展品')
    })
    await flushUi()

    // 点击「2027 广交会展品」筛选器 -> 仅显示归入该分组的素材
    const newFolderFilterBtn = mustQuery<HTMLButtonElement>(host, 'button[data-folder-filter="2027 广交会展品"]')
    await act(async () => {
      newFolderFilterBtn.click()
    })
    await flushUi()
    expect(newFolderFilterBtn.getAttribute('aria-pressed')).toBe('true')
    const filteredCards = Array.from(host.querySelectorAll<HTMLElement>('[data-catalog-asset]'))
    expect(filteredCards).toHaveLength(1)
    expect(filteredCards[0]?.textContent).toContain('unfiled-bracket.jpg')

    // 切换「检测证书」筛选器 -> 仅显示 tuv-cert-2026.pdf
    const certFilterBtn = mustQuery<HTMLButtonElement>(host, 'button[data-folder-filter="检测证书"]')
    await act(async () => {
      certFilterBtn.click()
    })
    await flushUi()
    const certCards = Array.from(host.querySelectorAll<HTMLElement>('[data-catalog-asset]'))
    expect(certCards).toHaveLength(1)
    expect(certCards[0]?.textContent).toContain('tuv-cert-2026.pdf')
  })

  it('⑩ 素材详情无障碍抽屉展示 B5-01 五类来源标记、尺寸/类型与关联分组，390px 移动视口、min-h-11 触控与英文态零中文残留', async () => {
    const fiveProvenanceAssets = [
      {
        id: 'aaaaaaaa-1111-4111-8111-111111111111',
        fileName: 'lathe-real-shoot.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 312_000,
        fingerprint: 'sha256-p1',
        folderName: '实拍产线',
        provenanceTag: 'FACTORY_SHOOT',
        widthPx: 3200,
        heightPx: 2400,
        updatedAt: FIXED_NOW_ISO,
      },
      {
        id: 'bbbbbbbb-2222-4222-8222-222222222222',
        fileName: 'ul-cert-scan.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 184_320,
        fingerprint: 'sha256-p2',
        folderName: '资质扫描',
        provenanceTag: 'CERT_SCAN',
        widthPx: null,
        heightPx: null,
        updatedAt: FIXED_NOW_ISO,
      },
      {
        id: 'cccccccc-3333-4333-8333-333333333333',
        fileName: 'gearbox-cad-render.webp',
        mimeType: 'image/webp',
        sizeBytes: 220_160,
        fingerprint: 'sha256-p3',
        folderName: '渲染图册',
        provenanceTag: 'RENDER_3D',
        widthPx: 2048,
        heightPx: 2048,
        updatedAt: FIXED_NOW_ISO,
      },
      {
        id: 'dddddddd-4444-4444-8444-444444444444',
        fileName: 'showroom-ai-scene.png',
        mimeType: 'image/png',
        sizeBytes: 410_000,
        fingerprint: 'sha256-p4',
        folderName: '合成场景',
        provenanceTag: 'AI_COMPOSITE',
        widthPx: 1920,
        heightPx: 1080,
        updatedAt: FIXED_NOW_ISO,
      },
      {
        id: 'eeeeeeee-5555-4555-8555-555555555555',
        fileName: 'legacy-import-clip.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 2_097_152,
        fingerprint: 'sha256-p5',
        folderName: null,
        provenanceTag: 'UNVERIFIED',
        widthPx: 1280,
        heightPx: 720,
        updatedAt: FIXED_NOW_ISO,
      },
    ]

    const expectedZhLabels: Record<AssetProvenanceTag, string> = {
      FACTORY_SHOOT: '工厂实拍',
      CERT_SCAN: '检测证书扫描',
      RENDER_3D: '渲染图',
      AI_COMPOSITE: 'AI 合成',
      UNVERIFIED: '待核实',
    }

    fetchMock.mockImplementation(async (input, init) => {
      const u = urlOf(input)
      if (methodOf(input, init) === 'GET' && u.pathname === '/api/merchant/assets') {
        return jsonResponse({
          storageConnected: true,
          folders: [{ name: '实拍产线' }, { name: '资质扫描' }, { name: '渲染图册' }, { name: '合成场景' }],
          assets: fiveProvenanceAssets,
        })
      }
      throw new Error(`Unexpected request: ${u.href}`)
    })

    await mountWorkbench({ locale: 'zh-CN', initialContext: { workspaceRef: 'WSP-A1B2C3', actorRef: 'ACT-D4E5F6' } })

    const detailButtons = Array.from(host.querySelectorAll<HTMLButtonElement>('button[data-action="open-asset-detail"]'))
    expect(detailButtons).toHaveLength(5)

    const expectedTags: readonly AssetProvenanceTag[] = ['FACTORY_SHOOT', 'CERT_SCAN', 'RENDER_3D', 'AI_COMPOSITE', 'UNVERIFIED']
    for (let idx = 0; idx < expectedTags.length; idx += 1) {
      const tag = expectedTags[idx]
      const btn = detailButtons[idx]
      if (!tag || !btn) throw new Error(`Missing button or tag at ${idx}`)

      await act(async () => {
        btn.click()
      })
      await flushUi()

      const drawer = mustQuery<HTMLElement>(document.body, '[data-asset-detail-drawer]')
      expect(drawer.getAttribute('role')).toBe('dialog')
      const provBox = mustQuery<HTMLElement>(drawer, `[data-detail-provenance="${tag}"]`)
      expect(provBox.textContent).toContain(expectedZhLabels[tag])
      expect(drawer.textContent).toContain(fiveProvenanceAssets[idx]?.mimeType ?? '')
      if (tag === 'FACTORY_SHOOT') {
        expect(drawer.textContent).toContain('3200 × 2400 px')
        expect(drawer.textContent).toContain('实拍产线')
      }
      expect(document.body.innerHTML).not.toMatch(UUID_RE)

      const closeBtn = mustQuery<HTMLButtonElement>(drawer, 'button[data-action="close-asset-detail"]')
      expect(closeBtn.className).toContain('min-h-11')
      await act(async () => {
        closeBtn.click()
      })
      await flushUi()
      expect(document.body.querySelector('[data-asset-detail-drawer]')).toBeNull()
    }

    // 切换 390px 移动视口 + 英文态全流程零中文残留与全交互控件 min-h-11 核验
    setViewportSize(390, 844)
    fetchMock.mockImplementation(async (input, init) => {
      const u = urlOf(input)
      if (methodOf(input, init) === 'GET' && u.pathname === '/api/merchant/assets') {
        return jsonResponse({
          storageConnected: true,
          folders: [{ name: 'Factory Line' }, { name: 'Lab Reports' }],
          assets: [
            {
              ...fiveProvenanceAssets[0],
              folderName: 'Factory Line',
            },
            {
              ...fiveProvenanceAssets[3],
              folderName: 'Lab Reports',
            },
          ],
        })
      }
      throw new Error(`Unexpected request: ${u.href}`)
    })

    await mountWorkbench({ locale: 'en', initialContext: { workspaceRef: 'WSP-A1B2C3', actorRef: 'ACT-D4E5F6' } })
    const enOpenBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="open-asset-detail"]')
    await act(async () => {
      enOpenBtn.click()
    })
    await flushUi()

    const enDrawer = mustQuery<HTMLElement>(document.body, '[data-asset-detail-drawer]')
    expect(document.body.textContent).not.toMatch(CJK_RE)
    expect(document.body.innerHTML).not.toMatch(UUID_RE)
    expect(document.body.innerHTML).not.toMatch(/\b100vw\b/)

    const interactiveControls = [
      ...Array.from(host.querySelectorAll<HTMLElement>('button, select, input:not([type="file"]), a[href]')),
      ...Array.from(enDrawer.querySelectorAll<HTMLElement>('button, select, input:not([type="file"]), a[href]')),
    ]
    expect(interactiveControls.length).toBeGreaterThan(6)
    for (const ctrl of interactiveControls) {
      expect(ctrl.className, `交互控件 <${ctrl.tagName.toLowerCase()}> 缺少 min-h-11: ${ctrl.outerHTML}`).toContain('min-h-11')
    }
  })
})
