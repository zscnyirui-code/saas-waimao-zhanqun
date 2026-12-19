// @vitest-environment happy-dom
// ADM-ASSET-UPLOAD-LIVE 独立验收锁测（J2-03 TDD 先红后锁再绿 · UI-DK-13a / P1）：
// 1. 独占路径边界：仅新增 apps/admin/src/app/assets/direct-upload/**，零改动既有 apps/admin/src/app/assets/page.tsx、
//    apps/admin/src/app/assets/upload/**、catalog-assets.tsx 与全局 messages/*.json；
//    纯同构模型零 'use client'，Tokens v2 零硬编码十六进制色值/零 rgb()/零 100vw，原生 <dialog> + showModal() + aria-labelledby
//    零冗余 role="dialog"/aria-modal，上传进度采用原生 <progress>；
// 2. 双语对称与文案卫生：messages.zh-CN.json 与 messages.en.json 100% 递归键集对称、英文零中文残留、全量零内部规格/画框编号
//    （UI-DK-13 / D11 / D44 / B5-01 / B-005 / B-006 / B-007 / R3 等）；
// 3. 客户端白名单与体积预检：仅放行 JPEG/PNG/WebP/SVG/PDF 且不超过单文件体积上限，非法类型、空文件或超限文件前端直接拦截报错且 0 请求发出；
// 4. 签名直传 → 进度追踪 → 入库登记 → 缩略图持久化闭环：POST /api/merchant/assets/uploads 获取签名直传信息并追踪
//    queued → uploading（原生 <progress>）→ ingested 缩略图与元数据；failed 失败态保留队列项并仅对失败单条重试（绝不重复上传已入库项）；
//    入库后重拉 GET /api/merchant/assets 真实目录网格，刷新后持久在列；目录未接通（501/404）诚实展示「素材目录服务尚未接入」，绝不误报空库或 0 项/0 引用；
// 5. 多语种替代文本读写：点击已入库素材打开原生 <dialog>，按开放语种（en / zh-CN / zh-TW）调用 GET/PUT /api/merchant/assets/:id/alt/:locale，
//    覆盖空值拦截（0 写入请求）、null 不拿文件名伪造、409 版本冲突提示刷新与 500 保留输入草稿重试；
// 6. AI 合成图硬边界与权限/响应式红线：originKind === 'ai_generated' 显著标注「生成示意图」徽标，尝试绑定至工厂/产品实拍位时模型与界面双重硬拦截；
//    403 只读成员 0 写入口；全控件 min-h-11（>=44px）；36 位 UUID 全量脱敏；1440 桌面网格 + 390 移动单列卡片零横向溢出。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppShell } from '@/components/app-shell'

const { requireSessionMock, isUnprovisionedLocalDemoSessionMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  isUnprovisionedLocalDemoSessionMock: vi.fn(),
}))

vi.mock('@/server/session', () => ({
  requireSession: requireSessionMock,
}))
vi.mock('@/server/demo-workspace-guard', () => ({
  isUnprovisionedLocalDemoSession: isUnprovisionedLocalDemoSessionMock,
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
const ADMIN_SRC = resolve(HERE, '../src')
const ROUTE_DIR = resolve(ADMIN_SRC, 'app/assets/direct-upload')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const TENANT_UUID = '11111111-2222-4333-8444-555555555501'
const USER_UUID = '22222222-3333-4444-8555-666666666602'
const ASSET_VALVE_UUID = 'aaaaaaaa-1111-4222-8333-444444444401'
const ASSET_CERT_UUID = 'bbbbbbbb-2222-4333-8444-555555555502'
const ASSET_AI_UUID = 'cccccccc-3333-4444-8555-666666666603'
const ASSET_FACTORY_UUID = 'dddddddd-4444-4555-8666-777777777704'

type OpenAltLocale = 'en' | 'zh-CN' | 'zh-TW'
type DirectAssetOriginKind = 'uploaded' | 'ai_generated' | 'licensed_stock'
type DirectAssetGroup = 'product' | 'factory' | 'certificate' | 'general'
type DirectUploadQueueState = 'queued' | 'uploading' | 'ingested' | 'failed' | 'rejected'
type TargetBindingSlot = 'product_main_photo' | 'factory_workshop_photo' | 'ambient_banner_scene'
type AssetShortRefPrefix = 'AST' | 'UPL' | 'TEN' | 'USR' | 'REF'
type DirectFilePreflightErrorCode = 'EMPTY_FILE' | 'DISALLOWED_FILE_TYPE' | 'MIME_EXTENSION_MISMATCH' | 'FILE_TOO_LARGE'
type AltTextValidationErrorCode = 'ALT_REQUIRED' | 'ALT_TOO_LONG'

interface ActorAssetUploadAccess {
  readonly actorRole: 'owner' | 'admin' | 'member' | 'viewer'
  readonly isReadOnly: boolean
  readonly canUploadAssets: boolean
  readonly canEditAlt: boolean
  readonly canBindSlots: boolean
}

interface NormalizedDirectCatalogAsset {
  readonly id: string
  readonly shortRef: string
  readonly fileName: string
  readonly mimeType: string
  readonly isImage: boolean
  readonly sizeBytes: number
  readonly group: DirectAssetGroup
  readonly originKind: DirectAssetOriginKind
  readonly isAiGenerated: boolean
  readonly thumbnailUrl: string | null
  readonly widthPx: number | null
  readonly heightPx: number | null
  readonly usedCount: number | null
  readonly updatedAtUtc: string | null
  readonly altLocalesFilled: readonly OpenAltLocale[]
}

type DirectFilePreflightResult =
  | {
      readonly ok: true
      readonly normalizedMime: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/svg+xml' | 'application/pdf'
      readonly isImage: boolean
    }
  | {
      readonly ok: false
      readonly errorCode: DirectFilePreflightErrorCode
      readonly maxBytes: number
    }

type NormalizedAssetsCatalogOutcome =
  | { readonly kind: 'unconnected' }
  | {
      readonly kind: 'ready'
      readonly access: ActorAssetUploadAccess
      readonly assets: readonly NormalizedDirectCatalogAsset[]
    }

type SlotBindingDecision =
  | {
      readonly allowed: true
      readonly targetSlot: TargetBindingSlot
      readonly factualPhotoSlot: boolean
      readonly assetShortRef: string
    }
  | {
      readonly allowed: false
      readonly targetSlot: TargetBindingSlot
      readonly factualPhotoSlot: true
      readonly assetShortRef: string
      readonly blockReason: 'ai_generated_forbidden' | 'non_factual_forbidden'
    }

interface AssetDirectUploadModelModule {
  readonly DEFAULT_DIRECT_UPLOAD_MAX_BYTES: number
  readonly ALT_TEXT_MAX_LENGTH: number
  readonly OPEN_ALT_LOCALES: readonly OpenAltLocale[]
  readonly DIRECT_UPLOAD_ALLOWED_MIME_TYPES: readonly string[]
  readonly TARGET_BINDING_SLOTS: readonly TargetBindingSlot[]
  readonly DIRECT_ASSET_UPLOAD_ENDPOINTS: {
    readonly assetsList: string
    readonly createUpload: string
    readonly assetAltByLocale: (assetId: string, locale: OpenAltLocale) => string
    readonly storageUsageHref: string
    readonly assetsHomeHref: string
  }
  readonly containsRawUuid: (value: string) => boolean
  readonly toShortAssetRef: (rawId: string, prefix?: AssetShortRefPrefix) => string
  readonly redactRawUuids: (value: string, prefix?: AssetShortRefPrefix) => string
  readonly buildDirectUploadScopeKey: (tenantId: string, userId: string, locale: string) => string
  readonly formatAssetBytes: (bytes: number) => string
  readonly formatUtcTimestamp: (iso: string | null | undefined) => string | null
  readonly evaluateAssetActorAccess: (params: {
    readonly actorRole?: string | null
    readonly canWriteAssets?: boolean | null
    readonly forbidden403?: boolean
  }) => ActorAssetUploadAccess
  readonly validateDirectUploadFile: (
    file: { readonly name: string; readonly size: number; readonly type?: string },
    maxBytes?: number,
  ) => DirectFilePreflightResult
  readonly selectRetryableQueueIds: (
    queue: readonly { readonly queueId: string; readonly status: DirectUploadQueueState }[],
    targetQueueId?: string,
  ) => readonly string[]
  readonly normalizePresignedUploadResponse: (
    payload: unknown,
    fallbackFile: {
      readonly fileName: string
      readonly mimeType: string
      readonly sizeBytes: number
      readonly group: DirectAssetGroup
      readonly originKind: DirectAssetOriginKind
    },
  ) => {
    readonly uploadUrl: string | null
    readonly uploadMethod: 'PUT' | 'POST'
    readonly uploadHeaders: Readonly<Record<string, string>>
    readonly completeUrl: string | null
    readonly asset: NormalizedDirectCatalogAsset
  }
  readonly normalizeAssetsCatalogPayload: (payload: unknown, httpStatus?: number) => NormalizedAssetsCatalogOutcome
  readonly normalizeAssetAltPayload: (
    payload: unknown,
    locale: OpenAltLocale,
  ) => {
    readonly locale: OpenAltLocale
    readonly alt: string | null
    readonly hasSavedAlt: boolean
    readonly version: number | null
    readonly updatedAtUtc: string | null
  }
  readonly validateAssetAltDraft: (
    rawAlt: string,
  ) => { readonly ok: true; readonly cleanedAlt: string } | { readonly ok: false; readonly errorCode: AltTextValidationErrorCode }
  readonly evaluateDirectAssetSlotBinding: (params: {
    readonly asset: Pick<NormalizedDirectCatalogAsset, 'id' | 'shortRef' | 'originKind'>
    readonly targetSlot: TargetBindingSlot
    readonly locale?: EnabledAdminLocale
  }) => SlotBindingDecision
}

interface AssetDirectUploadWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialCatalogPayload?: unknown
  readonly autoFetch?: boolean
  readonly maxFileSizeBytes?: number
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
}

interface AssetDirectUploadWorkbenchModule {
  readonly AssetDirectUploadWorkbench: ComponentType<AssetDirectUploadWorkbenchProps>
}

interface AssetDirectUploadPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function importRouteModule<T>(relPath: string): Promise<T> {
  const abs = resolve(ROUTE_DIR, relPath)
  return (await import(/* @vite-ignore */ abs)) as T
}

function collectFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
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

function jsonResponse(status: number, body: unknown, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'private, no-store',
      ...extraHeaders,
    },
  })
}

function urlOf(input: Parameters<typeof fetch>[0]): URL {
  const raw = input instanceof Request ? input.url : String(input)
  return new URL(raw, 'https://admin.merchant.test')
}

function methodOf(input: Parameters<typeof fetch>[0], init?: RequestInit): string {
  if (init?.method) return init.method.toUpperCase()
  if (input instanceof Request) return input.method.toUpperCase()
  return 'GET'
}

function changeTextField(el: HTMLInputElement | HTMLTextAreaElement, nextValue: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, nextValue)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function changeSelectField(el: HTMLSelectElement, nextValue: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
  setter?.call(el, nextValue)
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function selectFilesOnInput(el: HTMLInputElement, files: readonly File[]): void {
  Object.defineProperty(el, 'files', {
    configurable: true,
    value: files,
  })
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function makeTestFile(name: string, mimeType: string, sizeBytes: number): File {
  const sampleSize = Math.min(Math.max(sizeBytes, 0), 64)
  const file = new File([new Uint8Array(sampleSize)], name, { type: mimeType })
  if (file.size !== sizeBytes) {
    Object.defineProperty(file, 'size', {
      configurable: true,
      value: sizeBytes,
    })
  }
  return file
}

async function flushUi(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

describe('ADM-ASSET-UPLOAD-LIVE · 素材签名直传进度入库、失败重试、多语种 Alt 弹窗与实拍位硬拦截专页', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset()
    isUnprovisionedLocalDemoSessionMock.mockReset()
    fetchMock.mockReset()

    requireSessionMock.mockResolvedValue({
      tenantId: TENANT_UUID,
      userId: USER_UUID,
    })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValue(false)

    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', fetchMock)

    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  async function mountWithIntl(locale: EnabledAdminLocale, node: ReactNode): Promise<void> {
    const providerProps = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: node }
    await act(async () => {
      root.render(h(NextIntlClientProvider, providerProps))
    })
  }

  it('1. 独占路径边界、Tokens v2 零硬编码色值、纯同构模型零 use client、原生 <dialog> 与原生 <progress> 静态门禁', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'asset-direct-upload-model.ts',
      'asset-alt-edit-dialog.tsx',
      'asset-direct-upload-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(resolve(ROUTE_DIR, file)), `缺少专页文件 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(resolve(ROUTE_DIR, 'asset-direct-upload-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const errorSrc = readFileSync(resolve(ROUTE_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const dialogSrc = readFileSync(resolve(ROUTE_DIR, 'asset-alt-edit-dialog.tsx'), 'utf8')
    expect(dialogSrc).toContain('<dialog')
    expect(dialogSrc).toContain('showModal')
    expect(dialogSrc).toContain('aria-labelledby')
    expect(dialogSrc).not.toMatch(/role\s*=\s*['"]dialog['"]/)
    expect(dialogSrc).not.toMatch(/aria-modal\s*=/)

    const workbenchSrc = readFileSync(resolve(ROUTE_DIR, 'asset-direct-upload-workbench.tsx'), 'utf8')
    expect(workbenchSrc).toContain('<progress')
    expect(workbenchSrc).not.toMatch(/role\s*=\s*['"]progressbar['"]/)

    const allFiles = collectFiles(ROUTE_DIR)
    expect(allFiles.length).toBeGreaterThanOrEqual(8)
    for (const abs of allFiles) {
      const rel = abs.slice(ADMIN_SRC.length + 1)
      const src = readFileSync(abs, 'utf8')
      expect(src, `${rel} 禁止硬编码十六进制色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, `${rel} 禁止硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(src, `${rel} 禁止任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(src, `${rel} 禁止使用 100vw`).not.toMatch(/\b100vw\b/)
    }
  })

  it('2. messages.{zh-CN,en}.json 100% 递归键集对称、英文零中文残留、全量零内部规格或画框编号泄露', () => {
    const zhRaw = JSON.parse(readFileSync(resolve(ROUTE_DIR, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enRaw = JSON.parse(readFileSync(resolve(ROUTE_DIR, 'messages.en.json'), 'utf8')) as unknown
    const zhFlat = flattenStrings(zhRaw)
    const enFlat = flattenStrings(enRaw)

    expect(Object.keys(zhFlat).length).toBeGreaterThan(40)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    const forbiddenLeakRe =
      /\b(?:UI-DK-13|UI-DK-13a|UI-CT-05a|D11|D44|B5-01|B5-03|B5-05|B-005|B-006|B-007|OX01|R1|R2|R3|ADM-ASSET-UPLOAD-LIVE)\b|本地预览模拟|就绪（模拟）|不展示写死假数/i

    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN 空值: ${key}`).not.toBe('')
      expect(val, `zh-CN 泄露内部代号: ${key}`).not.toMatch(forbiddenLeakRe)
    }
    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en 空值: ${key}`).not.toBe('')
      expect(val, `en 残留中文字符: ${key}`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(val, `en 泄露内部代号: ${key}`).not.toMatch(forbiddenLeakRe)
    }
  })

  it('3. 纯同构模型校验：JPEG/PNG/WebP/SVG/PDF 白名单与体积预检、仅失败项重试筛选、36 位 UUID 脱敏与实拍位硬拦截', async () => {
    const model = await importRouteModule<AssetDirectUploadModelModule>('asset-direct-upload-model.ts')

    expect(model.OPEN_ALT_LOCALES).toEqual(['en', 'zh-CN', 'zh-TW'])
    expect(model.DIRECT_ASSET_UPLOAD_ENDPOINTS.assetsList).toBe('/api/merchant/assets')
    expect(model.DIRECT_ASSET_UPLOAD_ENDPOINTS.createUpload).toBe('/api/merchant/assets/uploads')
    expect(model.DIRECT_ASSET_UPLOAD_ENDPOINTS.assetAltByLocale(ASSET_VALVE_UUID, 'zh-TW')).toBe(
      `/api/merchant/assets/${encodeURIComponent(ASSET_VALVE_UUID)}/alt/zh-TW`,
    )

    // 白名单全部允许（JPEG/PNG/WebP/SVG/PDF）
    for (const [name, mime] of [
      ['pump-main.jpg', 'image/jpeg'],
      ['pump-side.jpeg', 'image/jpeg'],
      ['diagram.png', 'image/png'],
      ['hero.webp', 'image/webp'],
      ['brand-mark.svg', 'image/svg+xml'],
      ['ce-certificate.pdf', 'application/pdf'],
    ] as const) {
      const check = model.validateDirectUploadFile({ name, type: mime, size: 4096 }, 10 * 1024 * 1024)
      expect(check.ok, `${name} (${mime}) 应通过预检`).toBe(true)
    }

    // 非法类型、MIME 伪装、空文件、超限文件全部拦截
    const badExe = model.validateDirectUploadFile({ name: 'payload.exe', type: 'application/x-msdownload', size: 2048 }, 5 * 1024 * 1024)
    expect(badExe).toEqual({ ok: false, errorCode: 'DISALLOWED_FILE_TYPE', maxBytes: 5 * 1024 * 1024 })

    const mismatch = model.validateDirectUploadFile({ name: 'photo.jpg', type: 'application/pdf', size: 2048 }, 5 * 1024 * 1024)
    expect(mismatch.ok).toBe(false)

    const emptyCheck = model.validateDirectUploadFile({ name: 'empty.png', type: 'image/png', size: 0 }, 5 * 1024 * 1024)
    expect(emptyCheck).toEqual({ ok: false, errorCode: 'EMPTY_FILE', maxBytes: 5 * 1024 * 1024 })

    const oversizeCheck = model.validateDirectUploadFile({ name: 'huge.pdf', type: 'application/pdf', size: 6 * 1024 * 1024 }, 5 * 1024 * 1024)
    expect(oversizeCheck).toEqual({ ok: false, errorCode: 'FILE_TOO_LARGE', maxBytes: 5 * 1024 * 1024 })

    // 仅选择 failed 条目重试，绝不包含 ingested / uploading / rejected
    const retryIds = model.selectRetryableQueueIds([
      { queueId: 'q-1', status: 'ingested' },
      { queueId: 'q-2', status: 'failed' },
      { queueId: 'q-3', status: 'rejected' },
      { queueId: 'q-4', status: 'failed' },
    ])
    expect(retryIds).toEqual(['q-2', 'q-4'])
    expect(
      model.selectRetryableQueueIds(
        [
          { queueId: 'q-1', status: 'ingested' },
          { queueId: 'q-2', status: 'failed' },
        ],
        'q-1',
      ),
    ).toEqual([])

    // 36 位 UUID 全量脱敏
    const shortAst = model.toShortAssetRef(ASSET_VALVE_UUID, 'AST')
    expect(shortAst).toMatch(/^AST-[0-9A-F]{8}$/)
    expect(model.containsRawUuid(shortAst)).toBe(false)
    expect(model.containsRawUuid(model.redactRawUuids(`错误 asset=${ASSET_VALVE_UUID} tenant=${TENANT_UUID}`, 'AST'))).toBe(false)

    // AI 合成图绑定工厂/产品实拍位硬拦截，实拍原图放行，氛围装饰位放行
    const aiRef = model.toShortAssetRef(ASSET_AI_UUID, 'AST')
    const blockedProduct = model.evaluateDirectAssetSlotBinding({
      asset: { id: ASSET_AI_UUID, shortRef: aiRef, originKind: 'ai_generated' },
      targetSlot: 'product_main_photo',
    })
    expect(blockedProduct).toEqual({
      allowed: false,
      targetSlot: 'product_main_photo',
      factualPhotoSlot: true,
      assetShortRef: aiRef,
      blockReason: 'ai_generated_forbidden',
    })

    const blockedFactory = model.evaluateDirectAssetSlotBinding({
      asset: { id: ASSET_AI_UUID, shortRef: aiRef, originKind: 'ai_generated' },
      targetSlot: 'factory_workshop_photo',
    })
    expect(blockedFactory.allowed).toBe(false)

    const allowedAmbient = model.evaluateDirectAssetSlotBinding({
      asset: { id: ASSET_AI_UUID, shortRef: aiRef, originKind: 'ai_generated' },
      targetSlot: 'ambient_banner_scene',
    })
    expect(allowedAmbient.allowed).toBe(true)

    const realRef = model.toShortAssetRef(ASSET_FACTORY_UUID, 'AST')
    const allowedRealFactory = model.evaluateDirectAssetSlotBinding({
      asset: { id: ASSET_FACTORY_UUID, shortRef: realRef, originKind: 'uploaded' },
      targetSlot: 'factory_workshop_photo',
    })
    expect(allowedRealFactory).toEqual({
      allowed: true,
      targetSlot: 'factory_workshop_photo',
      factualPhotoSlot: true,
      assetShortRef: realRef,
    })
  })

  it('4. 客户端非法文件拦截：超限文件与非法扩展名直接前端报错且 0 上传请求发出', async () => {
    const { AssetDirectUploadWorkbench } = await importRouteModule<AssetDirectUploadWorkbenchModule>('asset-direct-upload-workbench.tsx')

    await mountWithIntl(
      'zh-CN',
      h(AssetDirectUploadWorkbench, {
        locale: 'zh-CN',
        initialCatalogPayload: { assets: [] },
        autoFetch: false,
        maxFileSizeBytes: 2 * 1024 * 1024,
      }),
    )
    await flushUi()

    const fileInput = host.querySelector<HTMLInputElement>('input[type="file"][data-direct-upload-input="true"]')
    expect(fileInput).not.toBeNull()

    const badScript = makeTestFile('malware.exe', 'application/x-msdownload', 1024)
    const oversizePdf = makeTestFile('oversize-brochure.pdf', 'application/pdf', 5 * 1024 * 1024)

    await act(async () => {
      if (fileInput) selectFilesOnInput(fileInput, [badScript, oversizePdf])
    })
    await flushUi()

    // 0 次网络请求发出！
    expect(fetchMock).not.toHaveBeenCalled()

    const rejectedRows = host.querySelectorAll('[data-queue-status="rejected"]')
    expect(rejectedRows.length).toBe(2)
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent ?? '').toContain('malware.exe')
    expect(host.textContent ?? '').toContain('oversize-brochure.pdf')
  })

  it.each(['zh-CN', 'en'] as const)(
    '5. %s · 签名直传 → <progress> 进度追踪 → 入库缩略图与元数据 → 重拉 GET /api/merchant/assets 持久化闭环（全量脱敏 36 位 UUID）',
    async (locale) => {
      const { AssetDirectUploadWorkbench } = await importRouteModule<AssetDirectUploadWorkbenchModule>('asset-direct-upload-workbench.tsx')

      let catalogPersisted: unknown[] = []
      let resolvePutUpload: ((res: Response) => void) | null = null

      fetchMock.mockImplementation(async (input, init) => {
        const u = urlOf(input)
        const method = methodOf(input, init)

        if (method === 'GET' && u.pathname === '/api/merchant/assets') {
          return jsonResponse(200, {
            actorRole: 'owner',
            assets: catalogPersisted,
          })
        }

        if (method === 'POST' && u.pathname === '/api/merchant/assets/uploads') {
          const body = JSON.parse(String(init?.body ?? '{}')) as {
            fileName: string
            mimeType: string
            sizeBytes: number
            group: string
            originKind: string
          }
          const newAsset = {
            id: ASSET_VALVE_UUID,
            fileName: body.fileName,
            mimeType: body.mimeType,
            sizeBytes: body.sizeBytes,
            group: body.group,
            originKind: body.originKind,
            thumbnailUrl: 'https://cdn.merchant.test/thumbs/stainless-valve.webp',
            widthPx: 1600,
            heightPx: 1200,
            usedCount: 2,
            updatedAt: '2026-12-17T09:30:00Z',
            altLocalesFilled: ['en'],
          }
          catalogPersisted = [newAsset]
          return jsonResponse(201, {
            uploadUrl: 'https://upload.merchant.test/presigned/put-valve',
            uploadMethod: 'PUT',
            uploadHeaders: { 'x-amz-meta-origin': 'uploaded' },
            asset: newAsset,
          })
        }

        if (method === 'PUT' && u.hostname === 'upload.merchant.test') {
          return await new Promise<Response>((resolvePromise) => {
            resolvePutUpload = resolvePromise
          })
        }

        return jsonResponse(404, { error: 'not_found' })
      })

      await mountWithIntl(locale, h(AssetDirectUploadWorkbench, { locale, autoFetch: true }))
      await flushUi()

      const fileInput = host.querySelector<HTMLInputElement>('input[type="file"][data-direct-upload-input="true"]')
      expect(fileInput).not.toBeNull()

      const valveFile = makeTestFile('stainless-valve.webp', 'image/webp', 184_320)
      await act(async () => {
        if (fileInput) selectFilesOnInput(fileInput, [valveFile])
      })
      await flushUi(4)

      // 正在直传阶段：队列状态为 uploading 且渲染原生 <progress>
      const uploadingRow = host.querySelector('[data-queue-status="uploading"]')
      expect(uploadingRow).not.toBeNull()
      const progressBar = uploadingRow?.querySelector('progress')
      expect(progressBar).not.toBeNull()

      // 完成签名 PUT 直传
      expect(resolvePutUpload).not.toBeNull()
      await act(async () => {
        resolvePutUpload?.(new Response(null, { status: 200 }))
      })
      await flushUi(10)

      // 队列切换至 ingested 并展示缩略图，同时自动重拉 GET /api/merchant/assets 渲染真实目录网格
      const ingestedRow = host.querySelector('[data-queue-status="ingested"]')
      expect(ingestedRow).not.toBeNull()

      const catalogCards = host.querySelectorAll('[data-catalog-asset-card="true"]')
      expect(catalogCards.length).toBe(1)
      const thumbImg = catalogCards[0]?.querySelector<HTMLImageElement>('img')
      expect(thumbImg?.getAttribute('src')).toBe('https://cdn.merchant.test/thumbs/stainless-valve.webp')
      expect(host.textContent ?? '').toContain('stainless-valve.webp')

      // 模拟刷新目录：再次拉取 GET /api/merchant/assets 后素材持久在列
      const refreshBtn = host.querySelector<HTMLButtonElement>('button[data-catalog-action="refresh"]')
      expect(refreshBtn).not.toBeNull()
      await act(async () => {
        refreshBtn?.click()
      })
      await flushUi()
      expect(host.querySelectorAll('[data-catalog-asset-card="true"]').length).toBe(1)

      // 全 DOM 零 36 位 UUID 泄露，英文态零中文字符
      expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
      if (locale === 'en') {
        expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }
    },
  )

  it('6. 失败态保留文件项且仅对失败单条点击重试，绝不重复上传已入库项', async () => {
    const { AssetDirectUploadWorkbench } = await importRouteModule<AssetDirectUploadWorkbenchModule>('asset-direct-upload-workbench.tsx')

    const uploadCallsByFile: string[] = []
    const persistedAssets: unknown[] = []
    let flakyShouldFail = true

    fetchMock.mockImplementation(async (input, init) => {
      const u = urlOf(input)
      const method = methodOf(input, init)

      if (method === 'GET' && u.pathname === '/api/merchant/assets') {
        return jsonResponse(200, { actorRole: 'owner', assets: persistedAssets })
      }

      if (method === 'POST' && u.pathname === '/api/merchant/assets/uploads') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { fileName: string; mimeType: string; sizeBytes: number }
        uploadCallsByFile.push(body.fileName)

        if (body.fileName === 'flaky-workshop.png' && flakyShouldFail) {
          return jsonResponse(502, { error: 'storage_gateway_timeout' })
        }

        const created = {
          id: body.fileName === 'ok-product.jpg' ? ASSET_VALVE_UUID : ASSET_FACTORY_UUID,
          fileName: body.fileName,
          mimeType: body.mimeType,
          sizeBytes: body.sizeBytes,
          group: 'product',
          originKind: 'uploaded',
          thumbnailUrl: `https://cdn.merchant.test/thumbs/${body.fileName}`,
          updatedAt: '2026-12-17T10:00:00Z',
        }
        persistedAssets.push(created)
        return jsonResponse(201, { asset: created })
      }

      return jsonResponse(404, { error: 'not_found' })
    })

    await mountWithIntl('zh-CN', h(AssetDirectUploadWorkbench, { locale: 'zh-CN', autoFetch: true }))
    await flushUi()

    const fileInput = host.querySelector<HTMLInputElement>('input[type="file"][data-direct-upload-input="true"]')
    const okFile = makeTestFile('ok-product.jpg', 'image/jpeg', 65_536)
    const flakyFile = makeTestFile('flaky-workshop.png', 'image/png', 98_304)

    await act(async () => {
      if (fileInput) selectFilesOnInput(fileInput, [okFile, flakyFile])
    })
    await flushUi(10)

    expect(uploadCallsByFile).toEqual(['ok-product.jpg', 'flaky-workshop.png'])
    expect(host.querySelectorAll('[data-queue-status="ingested"]').length).toBe(1)
    const failedRows = host.querySelectorAll('[data-queue-status="failed"]')
    expect(failedRows.length).toBe(1)
    expect(failedRows[0]?.textContent ?? '').toContain('flaky-workshop.png')

    // 恢复网关，点击失败单条上的重试按钮：仅重传 flaky-workshop.png，绝不重传已入库的 ok-product.jpg
    flakyShouldFail = false
    const singleRetryBtn = failedRows[0]?.querySelector<HTMLButtonElement>('button[data-queue-action="retry-item"]')
    expect(singleRetryBtn).not.toBeNull()

    await act(async () => {
      singleRetryBtn?.click()
    })
    await flushUi(10)

    expect(uploadCallsByFile).toEqual(['ok-product.jpg', 'flaky-workshop.png', 'flaky-workshop.png'])
    expect(host.querySelectorAll('[data-queue-status="ingested"]').length).toBe(2)
    expect(host.querySelectorAll('[data-queue-status="failed"]').length).toBe(0)
    expect(host.querySelectorAll('[data-catalog-asset-card="true"]').length).toBe(2)
  })

  it('7. 目录接口未接通（501/404）诚实展示「素材目录服务尚未接入」，绝不误报空库或 0 项/0 引用；200 空数组展示真实空态', async () => {
    const { AssetDirectUploadWorkbench } = await importRouteModule<AssetDirectUploadWorkbenchModule>('asset-direct-upload-workbench.tsx')

    let catalogStatus = 501
    fetchMock.mockImplementation(async (input, init) => {
      const u = urlOf(input)
      const method = methodOf(input, init)
      if (method === 'GET' && u.pathname === '/api/merchant/assets') {
        if (catalogStatus === 501) {
          return jsonResponse(501, { error: 'not_implemented' })
        }
        return jsonResponse(200, { actorRole: 'owner', assets: [] })
      }
      return jsonResponse(404, { error: 'not_found' })
    })

    await mountWithIntl('zh-CN', h(AssetDirectUploadWorkbench, { locale: 'zh-CN', autoFetch: true }))
    await flushUi()

    const unconnectedCard = host.querySelector('[data-catalog-state="unconnected"]')
    expect(unconnectedCard).not.toBeNull()
    const text501 = host.textContent ?? ''
    expect(text501).toContain('素材目录服务尚未接入')
    expect(host.querySelector('[data-catalog-state="empty"]')).toBeNull()
    expect(text501).not.toMatch(/0\s*项/)
    expect(text501).not.toMatch(/0\s*引用/)

    // 切换至已接通但真实为空数组 200 [] -> 展示真实空库引导
    catalogStatus = 200
    const retryCatalogBtn = unconnectedCard?.querySelector<HTMLButtonElement>('button[data-catalog-action="retry"]')
    expect(retryCatalogBtn).not.toBeNull()
    await act(async () => {
      retryCatalogBtn?.click()
    })
    await flushUi()

    expect(host.querySelector('[data-catalog-state="empty"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-catalog-asset-card="true"]').length).toBe(0)
  })

  it('8. 原生 <dialog> 按开放语种（en / zh-CN / zh-TW）读取与保存 Alt Text（覆盖 null 不伪造、空值拦截、500 保草稿重试与 409 版本冲突）', async () => {
    const { AssetDirectUploadWorkbench } = await importRouteModule<AssetDirectUploadWorkbenchModule>('asset-direct-upload-workbench.tsx')

    const altStore: Record<OpenAltLocale, { alt: string | null; version: number }> = {
      en: { alt: 'Precision brass ball valve front view', version: 2 },
      'zh-CN': { alt: null, version: 1 },
      'zh-TW': { alt: '精密黃銅球閥正面實拍', version: 3 },
    }
    const putCalls: Array<{ locale: string; body: unknown }> = []
    let nextPutMode: '500' | '409' | '200' = '500'

    fetchMock.mockImplementation(async (input, init) => {
      const u = urlOf(input)
      const method = methodOf(input, init)

      if (method === 'GET' && u.pathname === '/api/merchant/assets') {
        return jsonResponse(200, {
          actorRole: 'owner',
          assets: [
            {
              id: ASSET_VALVE_UUID,
              fileName: 'brass-ball-valve.jpg',
              mimeType: 'image/jpeg',
              sizeBytes: 142_000,
              group: 'product',
              originKind: 'uploaded',
              thumbnailUrl: 'https://cdn.merchant.test/thumbs/brass-ball-valve.jpg',
              updatedAt: '2026-12-17T08:00:00Z',
            },
          ],
        })
      }

      const altMatch = u.pathname.match(/^\/api\/merchant\/assets\/([^/]+)\/alt\/([^/]+)$/)
      if (altMatch) {
        const targetId = decodeURIComponent(altMatch[1] ?? '')
        const loc = decodeURIComponent(altMatch[2] ?? '') as OpenAltLocale
        expect(targetId).toBe(ASSET_VALVE_UUID)

        if (method === 'GET') {
          return jsonResponse(200, altStore[loc])
        }
        if (method === 'PUT') {
          const parsedBody = JSON.parse(String(init?.body ?? '{}')) as { alt: string; expectedVersion?: number }
          putCalls.push({ locale: loc, body: parsedBody })

          if (nextPutMode === '500') {
            return jsonResponse(500, { error: 'external_unavailable' })
          }
          if (nextPutMode === '409') {
            altStore[loc] = { alt: '服务端他人刚更新的繁中描述', version: 4 }
            return jsonResponse(409, { error: 'version_conflict' })
          }
          altStore[loc] = { alt: parsedBody.alt, version: (altStore[loc]?.version ?? 1) + 1 }
          return jsonResponse(200, altStore[loc])
        }
      }

      return jsonResponse(404, { error: 'not_found' })
    })

    const showModalSpy = vi.spyOn(HTMLDialogElement.prototype, 'showModal')

    await mountWithIntl('zh-CN', h(AssetDirectUploadWorkbench, { locale: 'zh-CN', autoFetch: true }))
    await flushUi()

    const editAltBtn = host.querySelector<HTMLButtonElement>('button[data-asset-action="edit-alt"]')
    expect(editAltBtn).not.toBeNull()
    await act(async () => {
      editAltBtn?.click()
    })
    await flushUi()

    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="asset-alt-edit"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.open).toBe(true)
    expect(showModalSpy).toHaveBeenCalled()

    // 默认读取 en 或当前开放语种；切换至 zh-CN 时服务端返回 { alt: null }，输入框必须为空串且绝不拿文件名伪造
    const zhCnTab = dialog?.querySelector<HTMLButtonElement>('button[data-alt-locale="zh-CN"]')
    expect(zhCnTab).not.toBeNull()
    await act(async () => {
      zhCnTab?.click()
    })
    await flushUi()

    const textarea = dialog?.querySelector<HTMLTextAreaElement>('textarea[name="altText"]')
    expect(textarea).not.toBeNull()
    expect(textarea?.value).toBe('')

    // 空替代文本直接提交：客户端拦截，0 次 PUT 请求发出，aria-invalid="true"
    const saveBtn = dialog?.querySelector<HTMLButtonElement>('button[data-alt-action="save"]')
    expect(saveBtn).not.toBeNull()
    await act(async () => {
      saveBtn?.click()
    })
    await flushUi()
    expect(putCalls.length).toBe(0)
    expect(textarea?.getAttribute('aria-invalid')).toBe('true')

    // 切换至 zh-TW 读取既有文案并修改保存：先遇 500 保留草稿，再遇 409 版本冲突保留草稿并刷新最新，最后 200 保存成功
    const zhTwTab = dialog?.querySelector<HTMLButtonElement>('button[data-alt-locale="zh-TW"]')
    await act(async () => {
      zhTwTab?.click()
    })
    await flushUi()
    expect(textarea?.value).toBe('精密黃銅球閥正面實拍')

    const updatedDraft = '鍛造黃銅法蘭球閥 DN50 閥體細節實拍'
    await act(async () => {
      if (textarea) changeTextField(textarea, updatedDraft)
    })

    // 第一次保存 -> 500 失败保留草稿
    nextPutMode = '500'
    await act(async () => {
      saveBtn?.click()
    })
    await flushUi()
    expect(putCalls.length).toBe(1)
    expect(dialog?.querySelector('[data-alt-feedback="error-retryable"]')).not.toBeNull()
    expect(textarea?.value).toBe(updatedDraft)

    // 第二次点击重试 -> 409 版本冲突保留草稿，支持点击 reload-latest 重新同步基准版本
    nextPutMode = '409'
    const retrySaveBtn = dialog?.querySelector<HTMLButtonElement>('button[data-alt-action="retry-save"]')
    await act(async () => {
      retrySaveBtn?.click()
    })
    await flushUi()
    expect(putCalls.length).toBe(2)
    expect(dialog?.querySelector('[data-alt-feedback="conflict-409"]')).not.toBeNull()
    expect(textarea?.value).toBe(updatedDraft)

    const reloadLatestBtn = dialog?.querySelector<HTMLButtonElement>('button[data-alt-action="reload-latest"]')
    expect(reloadLatestBtn).not.toBeNull()
    await act(async () => {
      reloadLatestBtn?.click()
    })
    await flushUi()
    // 刷新最新基准后依然保留用户已敲入的草稿不丢失
    expect(textarea?.value).toBe(updatedDraft)

    // 第三次保存 -> 200 成功
    nextPutMode = '200'
    await act(async () => {
      saveBtn?.click()
    })
    await flushUi()
    expect(putCalls.length).toBe(3)
    expect(putCalls[2]).toEqual({
      locale: 'zh-TW',
      body: { alt: updatedDraft, expectedVersion: 4 },
    })

    showModalSpy.mockRestore()
  })

  it('9. AI 合成图显著标注「生成示意图」徽标，尝试绑定工厂或产品实拍位时前端硬拦截阻断，实拍原图正常绑定', async () => {
    const { AssetDirectUploadWorkbench } = await importRouteModule<AssetDirectUploadWorkbenchModule>('asset-direct-upload-workbench.tsx')

    await mountWithIntl(
      'zh-CN',
      h(AssetDirectUploadWorkbench, {
        locale: 'zh-CN',
        autoFetch: false,
        initialCatalogPayload: {
          actorRole: 'owner',
          assets: [
            {
              id: ASSET_AI_UUID,
              fileName: 'ai-concept-lighting.webp',
              mimeType: 'image/webp',
              sizeBytes: 210_000,
              group: 'product',
              originKind: 'ai_generated',
              thumbnailUrl: 'https://cdn.merchant.test/thumbs/ai-concept.webp',
              updatedAt: '2026-12-17T08:20:00Z',
            },
            {
              id: ASSET_FACTORY_UUID,
              fileName: 'cnc-line-real-shoot.jpg',
              mimeType: 'image/jpeg',
              sizeBytes: 320_000,
              group: 'factory',
              originKind: 'uploaded',
              thumbnailUrl: 'https://cdn.merchant.test/thumbs/cnc-real.jpg',
              updatedAt: '2026-12-17T08:25:00Z',
            },
          ],
        },
      }),
    )
    await flushUi()

    // 显著标注「生成示意图」徽标
    const aiBadge = host.querySelector('[data-origin-badge="ai_generated"]')
    expect(aiBadge).not.toBeNull()
    expect(aiBadge?.textContent ?? '').toContain('生成示意图')

    // 选择目标槽位：工厂车间实拍位
    const slotSelect = host.querySelector<HTMLSelectElement>('select[data-slot-target-select="true"]')
    expect(slotSelect).not.toBeNull()
    await act(async () => {
      if (slotSelect) changeSelectField(slotSelect, 'factory_workshop_photo')
    })

    // 尝试将第一张 AI 生成图绑定至工厂实拍位 -> 立即阻断并弹出 role="alert"
    const cards = host.querySelectorAll('[data-catalog-asset-card="true"]')
    expect(cards.length).toBe(2)
    const bindAiBtn = cards[0]?.querySelector<HTMLButtonElement>('button[data-asset-action="bind-slot"]')
    expect(bindAiBtn).not.toBeNull()

    await act(async () => {
      bindAiBtn?.click()
    })
    await flushUi()

    expect(fetchMock).not.toHaveBeenCalled()
    const guardAlert = host.querySelector('[data-slot-guard="blocked-factual-slot"]')
    expect(guardAlert).not.toBeNull()
    expect(guardAlert?.getAttribute('role')).toBe('alert')
    expect(guardAlert?.textContent ?? '').toContain('实拍')

    // 将第二张真实拍摄照片绑定至工厂实拍位 -> 允许通过
    const bindRealBtn = cards[1]?.querySelector<HTMLButtonElement>('button[data-asset-action="bind-slot"]')
    await act(async () => {
      bindRealBtn?.click()
    })
    await flushUi()

    const okNotice = host.querySelector('[data-slot-guard="bound-ok"]')
    expect(okNotice).not.toBeNull()
    expect(okNotice?.textContent ?? '').toContain('cnc-line-real-shoot.jpg')
  })

  it('10. 403 只读成员权限零写入口：隐藏上传文件选择器、Alt 编辑按钮与槽位绑定写操作', async () => {
    const { AssetDirectUploadWorkbench } = await importRouteModule<AssetDirectUploadWorkbenchModule>('asset-direct-upload-workbench.tsx')

    fetchMock.mockImplementation(async () =>
      jsonResponse(403, {
        actorRole: 'viewer',
        canWriteAssets: false,
        assets: [
          {
            id: ASSET_VALVE_UUID,
            fileName: 'readonly-valve.jpg',
            mimeType: 'image/jpeg',
            sizeBytes: 120_000,
            group: 'product',
            originKind: 'uploaded',
            thumbnailUrl: 'https://cdn.merchant.test/thumbs/readonly-valve.jpg',
            updatedAt: '2026-12-17T07:00:00Z',
          },
        ],
      }),
    )

    await mountWithIntl('zh-CN', h(AssetDirectUploadWorkbench, { locale: 'zh-CN', autoFetch: true }))
    await flushUi()

    expect(host.querySelector('[data-readonly-banner="true"]')).not.toBeNull()
    expect(host.querySelector('input[type="file"]')).toBeNull()
    expect(host.querySelector('button[data-asset-action="edit-alt"]')).toBeNull()
    expect(host.querySelector('button[data-asset-action="bind-slot"]')).toBeNull()
  })

  it.each(['zh-CN', 'en'] as const)(
    '11. %s · page.tsx（requireSession + AppShell + LocalDemoNotice 守卫 + UUID 脱敏）及 loading.tsx / error.tsx 路由边界契约',
    async (locale) => {
      activeLocale = locale

      // 1) page.tsx 正常激活租户渲染
      const pageMod = await importRouteModule<AssetDirectUploadPageModule>('page.tsx')
      fetchMock.mockImplementation(async () => jsonResponse(200, { actorRole: 'owner', assets: [] }))

      const tree = await pageMod.default()
      expect(requireSessionMock).toHaveBeenCalled()
      expect(tree.props.current).toBe('/assets/direct-upload')

      await mountWithIntl(locale, tree.props.children)
      await flushUi()
      expect(host.innerHTML).not.toContain(TENANT_UUID)
      expect(host.innerHTML).not.toContain(USER_UUID)

      // 2) 未开通本地演示会话渲染温和 LocalDemoNotice
      isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
      const demoTree = await pageMod.default()
      await mountWithIntl(locale, demoTree.props.children)
      await flushUi()
      expect(host.querySelector('[role="alert"]')).toBeNull()

      // 3) loading.tsx 渲染无障碍骨架屏
      const loadingMod = await importRouteModule<{ default: () => Promise<ReactNode> }>('loading.tsx')
      const loadingNode = await loadingMod.default()
      await mountWithIntl(locale, loadingNode)
      const loadingSection = host.querySelector('[data-route-state="loading"]')
      expect(loadingSection).not.toBeNull()
      expect(loadingSection?.getAttribute('aria-busy')).toBe('true')
      expect(host.querySelector('main')).toBeNull()
      expect(host.innerHTML).toContain('motion-reduce:animate-none')

      // 4) error.tsx 渲染 role="alert"、>=44px 重试按钮且不泄露敏感错误栈
      const errorMod = await importRouteModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')
      const resetFn = vi.fn()
      const leakyErr = Object.assign(new Error('FATAL postgres://dbuser:secret@internal/prod SELECT * FROM asset'), {
        digest: 'ERR_ASSET_9102',
        stack: 'Error: leaked-stack\n  at /srv/internal/upload.ts:19:3',
      })
      await mountWithIntl(locale, h(errorMod.default, { error: leakyErr, reset: resetFn }))

      const errorSection = host.querySelector('[data-route-state="error"]')
      expect(errorSection).not.toBeNull()
      expect(host.querySelector('[role="alert"]')).not.toBeNull()
      expect(host.textContent ?? '').not.toContain('postgres://')
      expect(host.textContent ?? '').not.toContain('leaked-stack')

      const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
      expect(retryBtn).not.toBeNull()
      expect(retryBtn?.className).toContain('min-h-11')
      await act(async () => {
        retryBtn?.click()
      })
      expect(resetFn).toHaveBeenCalledTimes(1)
    },
  )

  it('12. 触控目标全量 >= 44px（min-h-11）且 1440 桌面多列网格 + 390 移动单列卡片零横向溢出', async () => {
    const { AssetDirectUploadWorkbench } = await importRouteModule<AssetDirectUploadWorkbenchModule>('asset-direct-upload-workbench.tsx')

    const samplePayload = {
      actorRole: 'owner',
      assets: [
        {
          id: ASSET_VALVE_UUID,
          fileName: 'super-long-industrial-stainless-steel-high-pressure-flange-ball-valve-2026-edition.webp',
          mimeType: 'image/webp',
          sizeBytes: 512_000,
          group: 'product',
          originKind: 'uploaded',
          thumbnailUrl: 'https://cdn.merchant.test/thumbs/long-valve.webp',
          updatedAt: '2026-12-17T09:10:00Z',
        },
        {
          id: ASSET_CERT_UUID,
          fileName: 'iso-9001-certificate-scan.pdf',
          mimeType: 'application/pdf',
          sizeBytes: 840_000,
          group: 'certificate',
          originKind: 'uploaded',
          updatedAt: '2026-12-17T09:12:00Z',
        },
      ],
    }

    // 1440 桌面视口
    await mountWithIntl(
      'zh-CN',
      h(AssetDirectUploadWorkbench, {
        locale: 'zh-CN',
        autoFetch: false,
        viewportMode: 'desktop',
        initialCatalogPayload: samplePayload,
      }),
    )
    await flushUi()

    const desktopGrid = host.querySelector<HTMLElement>('[data-catalog-grid="true"]')
    expect(desktopGrid).not.toBeNull()
    expect(desktopGrid?.className).toContain('lg:grid-cols-3')

    const interactiveEls = Array.from(host.querySelectorAll<HTMLElement>('button, a, select, textarea, input:not([type="file"]):not([type="hidden"])'))
    expect(interactiveEls.length).toBeGreaterThan(6)
    for (const el of interactiveEls) {
      const cls = el.className
      expect(cls.includes('min-h-11') || cls.includes('size-11'), `交互元素缺少 min-h-11: <${el.tagName}> ${cls}`).toBe(true)
    }

    // 390 移动视口单列卡片零横向溢出
    await mountWithIntl(
      'zh-CN',
      h(AssetDirectUploadWorkbench, {
        locale: 'zh-CN',
        autoFetch: false,
        viewportMode: 'mobile',
        initialCatalogPayload: samplePayload,
      }),
    )
    await flushUi()

    const mobileGrid = host.querySelector<HTMLElement>('[data-catalog-grid="true"]')
    expect(mobileGrid).not.toBeNull()
    expect(mobileGrid?.className).toContain('grid-cols-1')
    expect(mobileGrid?.className).not.toContain('lg:grid-cols-3')
    expect(host.innerHTML).toContain('[overflow-wrap:anywhere]')
    expect(host.innerHTML).not.toMatch(/\bw-\[[4-9]\d{2,}px\]/)
  })
})
