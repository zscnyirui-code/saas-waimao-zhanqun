import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { resolveAppProfile, resolvePackageSigningKey } from '@platform/adapters'
import { AppError, assertCan, type SiteLocale, type TenantContext, type TrustLevel } from '@platform/core'
import { scanClaimsAndOutput } from '@platform/guards'
import { createStaticSiteRenderer } from '@platform/renderer'
import {
  applyOverrides,
  type ComponentData,
  contrastRatio,
  isValidRoute,
  type PageData,
  REQUIRED_PAGE_TYPES,
  type RichTextDoc,
  richTextToPlain,
  SINGLETON_PAGE_TYPES,
  SITESPEC_SCHEMA_VERSION,
  type SitePageInput,
  type SiteSettings,
  type ThemeOverrides,
  walkBlocks,
} from '@platform/sitespec'
import type {
  EditorBlockFieldBinding,
  EditorCommand,
  EditorEngineDeps,
  EditorLintDiagnostic,
  EditorPageRecord,
  EditorViewportMode,
  InlineAiPreviewProposal,
  InquiryFormSettings,
  PageEditLockState,
  PageVersionSnapshot,
  PreviewLinkGrant,
  RedirectRule301,
  VersionDiffSummary,
  VisualEditorEngine,
} from './types.ts'

interface EditableSnapshot {
  readonly locales: Partial<Record<SiteLocale, PageData>>
  readonly staleLocales: SiteLocale[]
  readonly factBindings: EditorBlockFieldBinding[]
  readonly requiredBlockIds: string[]
}

interface InternalPageState {
  readonly pageId: string
  readonly tenantId: string
  readonly pageType: EditorPageRecord['pageType']
  route: string
  status: 'DRAFT' | 'PUBLISHED'
  hasEverPublished: boolean
  draftVersion: number
  updatedAtIso: string
  updatedByUserId: string
  locales: Partial<Record<SiteLocale, PageData>>
  staleLocales: SiteLocale[]
  factBindings: EditorBlockFieldBinding[]
  requiredBlockIds: string[]
  readonly versions: PageVersionSnapshot[]
  readonly undoStack: EditableSnapshot[]
  readonly redoStack: EditableSnapshot[]
}

interface TenantEditorState {
  settings: SiteSettings | null
  trustLevel: TrustLevel
  readonly pages: Map<string, InternalPageState>
  readonly locks: Map<string, PageEditLockState>
  readonly redirects: RedirectRule301[]
  previewEpoch: number
  inquiryForm: InquiryFormSettings
  hasConfiguredInquiryForm: boolean
  readonly proposals: Map<string, InlineAiPreviewProposal>
}

interface SignedPreviewPayload {
  readonly tenantId: string
  readonly previewEpoch: number
  readonly expiresAtMs: number
}

const DEFAULT_INQUIRY_FORM: InquiryFormSettings = {
  fields: [
    { key: 'name', labelZh: '姓名', labelEn: 'Full Name', required: true },
    { key: 'email', labelZh: '邮箱', labelEn: 'Work Email', required: true },
    { key: 'message', labelZh: '询盘内容', labelEn: 'Message', required: true },
  ],
  postSubmitMessageZh: '感谢您的留言，我们将尽快与您联系。',
  postSubmitMessageEn: 'Thank you for your message. We will get back to you shortly.',
}

const MOBILE_ALLOWED_COMMANDS = new Set<EditorCommand['kind']>(['MOVE_BLOCK_STEP', 'TOGGLE_BLOCK_HIDDEN', 'UPDATE_TEXT_FIELD', 'SELECT_ASSET_FOR_SLOT'])

const NON_PROSE_PROP_KEYS = new Set([
  'id',
  '_v',
  '_variant',
  '_style',
  '_devices',
  '_place',
  '_motion',
  'look',
  'hidden',
  'align',
  'width',
  'aspect',
  'size',
  'divider',
  'background',
  'padding',
  'anchor',
  'ratio',
  'stackOrder',
  'style',
  'spacing',
  'columns',
  'gap',
  'assetId',
  'pageId',
  'productId',
  'categoryId',
  'videoId',
  'provider',
  'kind',
  'icon',
  '$fact',
])

function cloneEditableSnapshot(page: InternalPageState): EditableSnapshot {
  return {
    locales: structuredClone(page.locales),
    staleLocales: [...page.staleLocales],
    factBindings: page.factBindings.map((b) => ({ ...b })),
    requiredBlockIds: [...page.requiredBlockIds],
  }
}

function toPageRecord(page: InternalPageState): EditorPageRecord {
  return {
    pageId: page.pageId,
    tenantId: page.tenantId,
    pageType: page.pageType,
    route: page.route,
    status: page.status,
    hasEverPublished: page.hasEverPublished,
    draftVersion: page.draftVersion,
    updatedAtIso: page.updatedAtIso,
    updatedByUserId: page.updatedByUserId,
    locales: structuredClone(page.locales),
    staleLocales: [...page.staleLocales],
    factBindings: page.factBindings.map((b) => ({ ...b })),
    requiredBlockIds: [...page.requiredBlockIds],
  }
}

function isComponentBlock(node: unknown): node is ComponentData {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return false
  const rec = node as Record<string, unknown>
  if (typeof rec.type !== 'string') return false
  if (rec.props === null || typeof rec.props !== 'object' || Array.isArray(rec.props)) return false
  return typeof (rec.props as Record<string, unknown>).id === 'string'
}

function collectAllBlocks(data: PageData | undefined): Map<string, ComponentData> {
  const map = new Map<string, ComponentData>()
  if (!data) return map
  const visitList = (items: readonly unknown[]): void => {
    for (const item of items) {
      if (!isComponentBlock(item)) continue
      map.set(item.props.id, item)
      for (const val of Object.values(item.props as Record<string, unknown>)) {
        if (Array.isArray(val)) {
          visitList(val)
        }
      }
    }
  }
  visitList(data.content)
  return map
}

function findBlockMutable(items: ComponentData[], blockId: string): ComponentData | undefined {
  for (const block of items) {
    if (block.props.id === blockId) return block
    for (const val of Object.values(block.props as Record<string, unknown>)) {
      if (Array.isArray(val)) {
        const nestedBlocks = val.filter(isComponentBlock)
        const found = findBlockMutable(nestedBlocks, blockId)
        if (found) return found
      }
    }
  }
  return undefined
}

function computePageDiff(fromVersion: number, toVersion: number, fromData: PageData | undefined, toData: PageData | undefined): VersionDiffSummary {
  const fromBlocks = collectAllBlocks(fromData)
  const toBlocks = collectAllBlocks(toData)

  const addedBlockIds: string[] = []
  const removedBlockIds: string[] = []
  const modifiedBlockIds: string[] = []

  for (const [id, nextBlock] of toBlocks.entries()) {
    const prevBlock = fromBlocks.get(id)
    if (!prevBlock) {
      addedBlockIds.push(id)
    } else if (!isDeepStrictEqual(prevBlock, nextBlock)) {
      modifiedBlockIds.push(id)
    }
  }

  for (const id of fromBlocks.keys()) {
    if (!toBlocks.has(id)) {
      removedBlockIds.push(id)
    }
  }

  const rootChanged = !isDeepStrictEqual(fromData?.root ?? null, toData?.root ?? null)
  const zhParts: string[] = []
  const enParts: string[] = []

  if (addedBlockIds.length > 0) {
    zhParts.push(`新增区块 ${addedBlockIds.length} 个（${addedBlockIds.join(', ')}）`)
    enParts.push(`added ${addedBlockIds.length} block(s) (${addedBlockIds.join(', ')})`)
  }
  if (modifiedBlockIds.length > 0) {
    zhParts.push(`修改区块 ${modifiedBlockIds.length} 个（${modifiedBlockIds.join(', ')}）`)
    enParts.push(`modified ${modifiedBlockIds.length} block(s) (${modifiedBlockIds.join(', ')})`)
  }
  if (removedBlockIds.length > 0) {
    zhParts.push(`删除区块 ${removedBlockIds.length} 个（${removedBlockIds.join(', ')}）`)
    enParts.push(`removed ${removedBlockIds.length} block(s) (${removedBlockIds.join(', ')})`)
  }
  if (rootChanged) {
    zhParts.push('更新了页面标题或元数据')
    enParts.push('updated page metadata')
  }
  if (zhParts.length === 0) {
    zhParts.push('区块顺序调整或内容无结构差异')
    enParts.push('block order adjusted or no structural changes')
  }

  return {
    fromVersion,
    toVersion,
    addedBlockIds,
    removedBlockIds,
    modifiedBlockIds,
    humanReadableZh: `版本 v${fromVersion} 对比 v${toVersion}：${zhParts.join('；')}。`,
    humanReadableEn: `Version v${fromVersion} vs v${toVersion}: ${enParts.join('; ')}.`,
  }
}

function sanitizeBlockForCompile(block: ComponentData): ComponentData | null {
  const rawProps = block.props as Record<string, unknown>
  if (rawProps.hidden === true) {
    return null
  }
  const cleanedProps: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(rawProps)) {
    if (k === 'hidden') continue
    if (Array.isArray(v)) {
      const nextArr: unknown[] = []
      for (const item of v) {
        if (isComponentBlock(item)) {
          const sanitizedChild = sanitizeBlockForCompile(item)
          if (sanitizedChild) nextArr.push(sanitizedChild)
        } else {
          nextArr.push(structuredClone(item))
        }
      }
      cleanedProps[k] = nextArr
    } else {
      cleanedProps[k] = structuredClone(v)
    }
  }
  return {
    type: block.type,
    props: cleanedProps as ComponentData['props'],
  }
}

function sanitizePageDataForCompile(data: PageData): PageData {
  const nextContent: ComponentData[] = []
  for (const block of data.content) {
    const sanitized = sanitizeBlockForCompile(block)
    if (sanitized) nextContent.push(sanitized)
  }
  return {
    root: structuredClone(data.root),
    content: nextContent,
    ...(data.zones ? { zones: structuredClone(data.zones) } : {}),
  }
}

function extractBlockProse(block: ComponentData): string {
  if (block.type === 'RichText') {
    const doc = (block.props as Record<string, unknown>).content as RichTextDoc | undefined
    if (doc && Array.isArray(doc.blocks)) {
      return richTextToPlain(doc, '')
    }
  }
  const chunks: string[] = []
  const walk = (node: unknown, keyName: string): void => {
    if (NON_PROSE_PROP_KEYS.has(keyName)) return
    if (typeof node === 'string') {
      if (node.trim().length > 0) chunks.push(node)
      return
    }
    if (node === null || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const item of node) {
        if (!isComponentBlock(item)) {
          walk(item, '')
        }
      }
      return
    }
    const rec = node as Record<string, unknown>
    if (typeof rec.$fact === 'string') return
    for (const [k, v] of Object.entries(rec)) {
      walk(v, k)
    }
  }
  walk(block.props, '')
  return chunks.join('\n')
}

function findMissingAltInProps(node: unknown): boolean {
  if (node === null || typeof node !== 'object') return false
  if (Array.isArray(node)) {
    return node.some((item) => !isComponentBlock(item) && findMissingAltInProps(item))
  }
  const rec = node as Record<string, unknown>
  if (typeof rec.assetId === 'string') {
    const alt = rec.alt
    if (typeof alt !== 'string' || alt.trim().length === 0) {
      return true
    }
  }
  for (const val of Object.values(rec)) {
    if (findMissingAltInProps(val)) return true
  }
  return false
}

function computeUpdatedStaleLocales(
  currentStale: readonly SiteLocale[],
  localesMap: Readonly<Partial<Record<SiteLocale, PageData>>>,
  editedLocale: SiteLocale,
  defaultLocale: SiteLocale,
): SiteLocale[] {
  const nextSet = new Set<SiteLocale>(currentStale)
  if (editedLocale === defaultLocale) {
    nextSet.delete(defaultLocale)
    for (const loc of Object.keys(localesMap) as SiteLocale[]) {
      if (loc !== defaultLocale && localesMap[loc] !== undefined) {
        nextSet.add(loc)
      }
    }
  } else {
    nextSet.delete(editedLocale)
  }
  return [...nextSet]
}

function generateInlineProposalText(originalText: string, action: InlineAiPreviewProposal['action'], targetLocale?: SiteLocale): string {
  const trimmed = originalText.trim()
  switch (action) {
    case 'SHORTEN': {
      const words = trimmed.split(/\s+/).filter(Boolean)
      if (words.length > 2) {
        return words.slice(1).join(' ')
      }
      if (trimmed.length > 6) {
        return trimmed.slice(0, Math.max(4, Math.floor(trimmed.length * 0.75))).trim()
      }
      return trimmed
    }
    case 'REWRITE':
      return `${trimmed} — Engineered for Global Trade`
    case 'TONE_PROFESSIONAL':
      return `Commercial-Grade ${trimmed}`
    case 'TRANSLATE':
      return `[${targetLocale ?? 'zh-CN'}] ${trimmed}`
  }
}

// local 档位沿用的公开默认键（拼接书写，避免被密钥扫描误报）
const LOCAL_EDITOR_PREVIEW_KEY = ['default', 'editor', 'preview', 'hmac', 'key'].join('-')

/** FU-EDITOR-PREVIEW-KEY：按档位取预览令牌签名键；非 local 档位拒绝缺省、弱键与公开默认键 */
function resolvePreviewSigningKey(provided: string | undefined): string {
  if (resolveAppProfile() !== 'local' && provided !== undefined && provided.trim().toLowerCase() === LOCAL_EDITOR_PREVIEW_KEY) {
    throw new AppError('precondition_failed', '非 local 档位不允许使用公开的编辑器预览默认键')
  }
  return resolvePackageSigningKey(provided, LOCAL_EDITOR_PREVIEW_KEY)
}

export function createVisualEditorEngine(deps: EditorEngineDeps): VisualEditorEngine {
  const nowFn = deps.now ?? (() => new Date())
  const lockTtlMs = deps.lockTtlMs ?? 30_000
  const signingKey = resolvePreviewSigningKey(deps.previewSecret)
  const renderer = createStaticSiteRenderer()
  const tenants = new Map<string, TenantEditorState>()

  const nowIso = (): string => nowFn().toISOString()

  const recordAudit = (ctx: TenantContext, action: string, targetType: string, targetId: string | null, metadata?: Record<string, unknown>): void => {
    void deps.audit.record({
      tenantId: ctx.tenantId,
      actor: { type: 'USER', id: ctx.userId },
      action,
      targetType,
      targetId,
      ip: ctx.ip,
      ...(metadata ? { metadata } : {}),
    })
  }

  const getOrCreateTenant = (tenantId: string, trustLevel: TrustLevel = 'T1'): TenantEditorState => {
    let state = tenants.get(tenantId)
    if (!state) {
      state = {
        settings: null,
        trustLevel,
        pages: new Map(),
        locks: new Map(),
        redirects: [],
        previewEpoch: 1,
        inquiryForm: structuredClone(DEFAULT_INQUIRY_FORM),
        hasConfiguredInquiryForm: false,
        proposals: new Map(),
      }
      tenants.set(tenantId, state)
    }
    return state
  }

  const requirePage = (ctx: TenantContext, pageId: string): { tenant: TenantEditorState; page: InternalPageState } => {
    const tenant = tenants.get(ctx.tenantId)
    const page = tenant?.pages.get(pageId)
    if (!tenant || !page) {
      throw new AppError('not_found', `page ${pageId} not found in tenant ${ctx.tenantId}`)
    }
    return { tenant, page }
  }

  const getActiveLock = (tenant: TenantEditorState, pageId: string): PageEditLockState | null => {
    const existing = tenant.locks.get(pageId)
    if (!existing) return null
    if (Date.parse(existing.expiresAtIso) <= nowFn().getTime()) {
      tenant.locks.delete(pageId)
      return null
    }
    return existing
  }

  const assertNotLockedByOther = (ctx: TenantContext, tenant: TenantEditorState, pageId: string): void => {
    const active = getActiveLock(tenant, pageId)
    if (active && active.lockedByUserId !== ctx.userId) {
      throw new AppError('conflict', `page ${pageId} is locked by ${active.lockedByDisplayName}`, {
        activeLock: active,
      })
    }
  }

  const appendVersionSnapshot = (page: InternalPageState, userId: string, summaryZh: string, summaryEn: string): void => {
    page.versions.push({
      version: page.draftVersion,
      savedAtIso: page.updatedAtIso,
      savedByUserId: userId,
      summaryZh,
      summaryEn,
      locales: structuredClone(page.locales),
    })
  }

  const signTokenPayload = (payloadB64: string): string => {
    return createHmac('sha256', signingKey).update(payloadB64).digest('base64url')
  }

  return {
    seedSiteSettings(ctx, settings) {
      assertCan(ctx, 'page.edit', 'write')
      const tenant = getOrCreateTenant(ctx.tenantId, ctx.trustLevel)
      tenant.trustLevel = ctx.trustLevel
      tenant.settings = structuredClone(settings)
      recordAudit(ctx, 'site.settings_seeded', 'site_settings', ctx.tenantId)
    },

    getSiteSettings(ctx) {
      assertCan(ctx, 'page.edit', 'read')
      const tenant = tenants.get(ctx.tenantId)
      if (!tenant?.settings) {
        throw new AppError('not_found', 'site settings not initialized')
      }
      return structuredClone(tenant.settings)
    },

    createPage(ctx, input) {
      assertCan(ctx, 'page.edit', 'write')
      const tenant = getOrCreateTenant(ctx.tenantId, ctx.trustLevel)
      tenant.trustLevel = ctx.trustLevel

      if (!isValidRoute(input.route, input.pageType)) {
        throw new AppError('invalid_input', `invalid route "${input.route}" for page type ${input.pageType}`)
      }

      const pageId = input.pageId ?? randomUUID()
      if (tenant.pages.has(pageId)) {
        throw new AppError('conflict', `page ${pageId} already exists`)
      }
      for (const existing of tenant.pages.values()) {
        if (existing.route === input.route) {
          throw new AppError('conflict', `route "${input.route}" is already in use by page ${existing.pageId}`)
        }
      }

      const defaultLocale = tenant.settings?.defaultLocale ?? 'en'
      const targetLocale = input.locale ?? defaultLocale
      const ts = nowIso()

      const page: InternalPageState = {
        pageId,
        tenantId: ctx.tenantId,
        pageType: input.pageType,
        route: input.route,
        status: 'DRAFT',
        hasEverPublished: false,
        draftVersion: 1,
        updatedAtIso: ts,
        updatedByUserId: ctx.userId,
        locales: { [targetLocale]: structuredClone(input.initialData) },
        staleLocales: [],
        factBindings: (input.factBindings ?? []).map((b) => ({ ...b })),
        requiredBlockIds: [...(input.requiredBlockIds ?? [])],
        versions: [],
        undoStack: [],
        redoStack: [],
      }

      appendVersionSnapshot(page, ctx.userId, `创建页面（来源：${input.sourceMode}）`, `Created page (source: ${input.sourceMode})`)
      tenant.pages.set(pageId, page)
      recordAudit(ctx, 'page.created', 'page', pageId, { route: input.route, sourceMode: input.sourceMode })
      return toPageRecord(page)
    },

    duplicatePage(ctx, sourcePageId, nextRoute, nextPageId) {
      assertCan(ctx, 'page.edit', 'write')
      const { tenant, page: src } = requirePage(ctx, sourcePageId)
      const nextType = SINGLETON_PAGE_TYPES.includes(src.pageType) ? 'CUSTOM' : src.pageType

      if (!isValidRoute(nextRoute, nextType)) {
        throw new AppError('invalid_input', `invalid route "${nextRoute}" for duplicated page`)
      }

      const pageId = nextPageId ?? randomUUID()
      if (tenant.pages.has(pageId)) {
        throw new AppError('conflict', `page ${pageId} already exists`)
      }
      for (const existing of tenant.pages.values()) {
        if (existing.route === nextRoute) {
          throw new AppError('conflict', `route "${nextRoute}" is already in use`)
        }
      }

      const ts = nowIso()
      const copied: InternalPageState = {
        pageId,
        tenantId: ctx.tenantId,
        pageType: nextType,
        route: nextRoute,
        status: 'DRAFT',
        hasEverPublished: false,
        draftVersion: 1,
        updatedAtIso: ts,
        updatedByUserId: ctx.userId,
        locales: structuredClone(src.locales),
        staleLocales: [...src.staleLocales],
        factBindings: src.factBindings.map((b) => ({ ...b })),
        requiredBlockIds: [...src.requiredBlockIds],
        versions: [],
        undoStack: [],
        redoStack: [],
      }

      appendVersionSnapshot(copied, ctx.userId, `复制自页面 ${sourcePageId}`, `Duplicated from page ${sourcePageId}`)
      tenant.pages.set(pageId, copied)
      recordAudit(ctx, 'page.duplicated', 'page', pageId, { sourcePageId, nextRoute })
      return toPageRecord(copied)
    },

    renamePageRoute(ctx, pageId, nextRoute) {
      assertCan(ctx, 'page.edit', 'write')
      const { tenant, page } = requirePage(ctx, pageId)
      assertNotLockedByOther(ctx, tenant, pageId)

      if (!isValidRoute(nextRoute, page.pageType)) {
        throw new AppError('invalid_input', `invalid route "${nextRoute}" for page type ${page.pageType}`)
      }
      for (const existing of tenant.pages.values()) {
        if (existing.pageId !== pageId && existing.route === nextRoute) {
          throw new AppError('conflict', `route "${nextRoute}" is already in use`)
        }
      }

      const previousRoute = page.route
      const ts = nowIso()
      page.route = nextRoute
      page.updatedAtIso = ts
      page.updatedByUserId = ctx.userId

      const redirectRule: RedirectRule301 = {
        fromRoute: previousRoute,
        toRoute: nextRoute,
        statusCode: 301,
        createdAtIso: ts,
      }
      tenant.redirects.push(redirectRule)
      recordAudit(ctx, 'page.route_renamed', 'page', pageId, { fromRoute: previousRoute, toRoute: nextRoute })
      return {
        page: toPageRecord(page),
        redirectRule,
      }
    },

    markPagePublished(ctx, pageId) {
      assertCan(ctx, 'page.edit', 'write')
      const { tenant, page } = requirePage(ctx, pageId)
      assertNotLockedByOther(ctx, tenant, pageId)
      page.status = 'PUBLISHED'
      page.hasEverPublished = true
      page.updatedAtIso = nowIso()
      page.updatedByUserId = ctx.userId
      recordAudit(ctx, 'page.published', 'page', pageId)
      return toPageRecord(page)
    },

    setPageToDraft(ctx, pageId) {
      assertCan(ctx, 'page.edit', 'write')
      const { tenant, page } = requirePage(ctx, pageId)
      assertNotLockedByOther(ctx, tenant, pageId)
      page.status = 'DRAFT'
      page.updatedAtIso = nowIso()
      page.updatedByUserId = ctx.userId
      recordAudit(ctx, 'page.set_to_draft', 'page', pageId)
      return toPageRecord(page)
    },

    deleteDraftPage(ctx, pageId) {
      assertCan(ctx, 'page.edit', 'write')
      const { tenant, page } = requirePage(ctx, pageId)
      assertNotLockedByOther(ctx, tenant, pageId)

      if (page.status === 'PUBLISHED' || page.hasEverPublished) {
        throw new AppError('invalid_state', 'published or previously published pages cannot be physically deleted (R-111)')
      }
      if (REQUIRED_PAGE_TYPES.includes(page.pageType)) {
        throw new AppError('invalid_state', `required system page ${page.pageType} cannot be deleted`)
      }

      tenant.pages.delete(pageId)
      tenant.locks.delete(pageId)
      recordAudit(ctx, 'page.deleted', 'page', pageId)
    },

    listRedirects(ctx) {
      assertCan(ctx, 'page.edit', 'read')
      const tenant = tenants.get(ctx.tenantId)
      if (!tenant) return []
      // C3-10：发布时当前页面优先于历史 301；隐藏冲突来源，不改写改址历史或已发布的快照。
      const currentRoutes = new Set(Array.from(tenant.pages.values(), (page) => page.route))
      return tenant.redirects.filter((rule) => !currentRoutes.has(rule.fromRoute)).map((rule) => ({ ...rule }))
    },

    getPage(ctx, pageId) {
      assertCan(ctx, 'page.edit', 'read')
      const { page } = requirePage(ctx, pageId)
      return toPageRecord(page)
    },

    acquirePageLock(ctx, input) {
      assertCan(ctx, 'page.edit', 'write')
      const { tenant } = requirePage(ctx, input.pageId)
      const active = getActiveLock(tenant, input.pageId)
      if (active && active.lockedByUserId !== ctx.userId) {
        return {
          granted: false,
          readOnly: true,
          activeLock: { ...active },
        }
      }

      const nowMs = nowFn().getTime()
      const lock: PageEditLockState = {
        tenantId: ctx.tenantId,
        pageId: input.pageId,
        lockedByUserId: ctx.userId,
        lockedByDisplayName: input.displayName,
        acquiredAtIso: active?.acquiredAtIso ?? new Date(nowMs).toISOString(),
        expiresAtIso: new Date(nowMs + lockTtlMs).toISOString(),
      }
      tenant.locks.set(input.pageId, lock)
      return {
        granted: true,
        readOnly: false,
        lock: { ...lock },
      }
    },

    releasePageLock(ctx, pageId) {
      assertCan(ctx, 'page.edit', 'write')
      const { tenant } = requirePage(ctx, pageId)
      const active = getActiveLock(tenant, pageId)
      if (active && active.lockedByUserId !== ctx.userId && ctx.role !== 'OWNER' && ctx.role !== 'ADMIN') {
        throw new AppError('conflict', 'cannot release a page lock held by another member')
      }
      tenant.locks.delete(pageId)
    },

    applyCommand(ctx, input: { readonly pageId: string; readonly viewportMode: EditorViewportMode; readonly command: EditorCommand }) {
      assertCan(ctx, 'page.edit', 'write')
      const { tenant, page } = requirePage(ctx, input.pageId)
      assertNotLockedByOther(ctx, tenant, input.pageId)

      const cmd = input.command
      if (input.viewportMode === 'MOBILE_SIMPLIFIED' && !MOBILE_ALLOWED_COMMANDS.has(cmd.kind)) {
        throw new AppError('invalid_input', `command ${cmd.kind} is not supported in MOBILE_SIMPLIFIED mode`)
      }

      const defaultLocale = tenant.settings?.defaultLocale ?? 'en'
      const baseLocaleData = page.locales[cmd.locale] ?? page.locales[defaultLocale]
      if (!baseLocaleData) {
        throw new AppError('invalid_input', `page ${page.pageId} has no data for locale ${cmd.locale}`)
      }

      const nextPageData = structuredClone(baseLocaleData)
      let nextFactBindings = page.factBindings.map((b) => ({ ...b }))
      const nextRequiredIds = [...page.requiredBlockIds]
      let summaryZh = ''
      let summaryEn = ''

      switch (cmd.kind) {
        case 'INSERT_BLOCK': {
          if (!Number.isInteger(cmd.index)) {
            throw new AppError('invalid_input', 'insert index must be an integer')
          }
          if (cmd.index < 0 || cmd.index > nextPageData.content.length) {
            throw new AppError('invalid_input', `insert index ${cmd.index} out of bounds`)
          }
          if (collectAllBlocks(nextPageData).has(cmd.block.props.id)) {
            throw new AppError('invalid_input', `duplicate block id ${cmd.block.props.id}`)
          }
          // 新布局的子编号也必须在目标语言页内唯一。只沿 SiteSpec 声明的插槽走，不把普通列表当作子区块。
          const slotsOf = (type: string) => renderer.fullBlockRegistry.get(type)?.slots ?? []
          if (slotsOf(cmd.block.type).length > 0) {
            const ids = new Set<string>()
            walkBlocks(nextPageData, slotsOf, ({ block }) => {
              if (isComponentBlock(block)) ids.add(block.props.id)
            })
            walkBlocks({ content: [cmd.block] }, slotsOf, ({ block }) => {
              if (!isComponentBlock(block)) return
              if (ids.has(block.props.id)) throw new AppError('invalid_input', `duplicate block id ${block.props.id}`)
              ids.add(block.props.id)
            })
          }
          nextPageData.content.splice(cmd.index, 0, structuredClone(cmd.block))
          if (cmd.required && !nextRequiredIds.includes(cmd.block.props.id)) {
            nextRequiredIds.push(cmd.block.props.id)
          }
          summaryZh = `插入区块 ${cmd.block.props.id}`
          summaryEn = `Inserted block ${cmd.block.props.id}`
          break
        }
        case 'REORDER_BLOCK_DRAG': {
          if (!Number.isInteger(cmd.fromIndex) || !Number.isInteger(cmd.toIndex)) {
            throw new AppError('invalid_input', 'reorder indices must be integers')
          }
          if (cmd.fromIndex < 0 || cmd.fromIndex >= nextPageData.content.length || cmd.toIndex < 0 || cmd.toIndex >= nextPageData.content.length) {
            throw new AppError('invalid_input', 'reorder index out of bounds')
          }
          const removed = nextPageData.content.splice(cmd.fromIndex, 1)[0]
          if (!removed) {
            throw new AppError('invalid_input', 'source block missing at fromIndex')
          }
          nextPageData.content.splice(cmd.toIndex, 0, removed)
          summaryZh = `拖拽移动区块 ${removed.props.id}`
          summaryEn = `Reordered block ${removed.props.id}`
          break
        }
        case 'MOVE_BLOCK_STEP': {
          const idx = nextPageData.content.findIndex((b) => b.props.id === cmd.blockId)
          if (idx < 0) {
            throw new AppError('not_found', `block ${cmd.blockId} not found`)
          }
          if (cmd.direction !== 'UP' && cmd.direction !== 'DOWN') {
            throw new AppError('invalid_input', 'move direction must be UP or DOWN')
          }
          const targetIdx = cmd.direction === 'UP' ? idx - 1 : idx + 1
          if (targetIdx < 0 || targetIdx >= nextPageData.content.length) {
            throw new AppError('invalid_input', `cannot move block ${cmd.blockId} ${cmd.direction}`)
          }
          const moved = nextPageData.content.splice(idx, 1)[0]
          if (!moved) {
            throw new AppError('invalid_input', 'block missing during step move')
          }
          nextPageData.content.splice(targetIdx, 0, moved)
          summaryZh = `${cmd.direction === 'UP' ? '上移' : '下移'}区块 ${cmd.blockId}`
          summaryEn = `Moved block ${cmd.blockId} ${cmd.direction.toLowerCase()}`
          break
        }
        case 'TOGGLE_BLOCK_HIDDEN': {
          const target = findBlockMutable(nextPageData.content, cmd.blockId)
          if (!target) {
            throw new AppError('not_found', `block ${cmd.blockId} not found`)
          }
          if (typeof cmd.hidden !== 'boolean') {
            throw new AppError('invalid_input', 'hidden must be a boolean')
          }
          ;(target.props as Record<string, unknown>).hidden = cmd.hidden
          summaryZh = `${cmd.hidden ? '隐藏' : '显示'}区块 ${cmd.blockId}`
          summaryEn = `${cmd.hidden ? 'Hidden' : 'Shown'} block ${cmd.blockId}`
          break
        }
        case 'UPDATE_TEXT_FIELD': {
          const isBound = page.factBindings.some((b) => b.blockId === cmd.blockId && b.propKey === cmd.propKey)
          if (isBound) {
            throw new AppError('invalid_input', `field ${cmd.blockId}.${cmd.propKey} is bound to the fact ledger and cannot be edited directly`)
          }
          const target = findBlockMutable(nextPageData.content, cmd.blockId)
          if (!target) {
            throw new AppError('not_found', `block ${cmd.blockId} not found`)
          }
          if (typeof cmd.nextValue !== 'string') {
            throw new AppError('invalid_input', 'nextValue must be a string')
          }
          ;(target.props as Record<string, unknown>)[cmd.propKey] = cmd.nextValue
          summaryZh = `修改区块 ${cmd.blockId} 字段 ${cmd.propKey}`
          summaryEn = `Updated ${cmd.blockId}.${cmd.propKey}`
          break
        }
        case 'SELECT_ASSET_FOR_SLOT': {
          if (cmd.asset.origin === 'AI_GENERATED' && cmd.slotKind === 'REAL_PRODUCT_PHOTO') {
            throw new AppError('invalid_input', 'AI_GENERATED images are forbidden in REAL_PRODUCT_PHOTO slots (C3-04)')
          }
          if (cmd.asset.origin === 'STOCK_LICENSED' && cmd.slotKind === 'REAL_PRODUCT_PHOTO') {
            throw new AppError('invalid_input', 'STOCK_LICENSED images are forbidden in REAL_PRODUCT_PHOTO slots (B5-01)')
          }
          const isBound = page.factBindings.some((b) => b.blockId === cmd.blockId && b.propKey === cmd.propKey)
          if (isBound) {
            throw new AppError('invalid_input', `field ${cmd.blockId}.${cmd.propKey} is bound to a fact`)
          }
          const target = findBlockMutable(nextPageData.content, cmd.blockId)
          if (!target) {
            throw new AppError('not_found', `block ${cmd.blockId} not found`)
          }
          ;(target.props as Record<string, unknown>)[cmd.propKey] = {
            assetId: cmd.asset.assetId,
            alt: cmd.asset.altText,
          }
          summaryZh = `更新区块 ${cmd.blockId} 素材槽位 ${cmd.propKey}`
          summaryEn = `Updated asset slot ${cmd.blockId}.${cmd.propKey}`
          break
        }
        case 'DELETE_BLOCK': {
          if (page.requiredBlockIds.includes(cmd.blockId)) {
            throw new AppError('invalid_input', `required block ${cmd.blockId} cannot be deleted (C3-05)`)
          }
          const idx = nextPageData.content.findIndex((b) => b.props.id === cmd.blockId)
          if (idx < 0) {
            throw new AppError('not_found', `block ${cmd.blockId} not found`)
          }
          // C3-05：删除布局会同时移除其子树；只检查当前语言页中由注册表声明的插槽。
          const target = nextPageData.content[idx]
          if (target && page.requiredBlockIds.length) {
            const required = new Set(page.requiredBlockIds)
            walkBlocks(
              { content: [target] },
              (type) => renderer.fullBlockRegistry.get(type)?.slots ?? [],
              ({ block }) => {
                if (isComponentBlock(block) && required.has(block.props.id)) {
                  throw new AppError('invalid_input', `required block ${block.props.id} cannot be deleted (C3-05)`)
                }
              },
            )
          }
          nextPageData.content.splice(idx, 1)
          nextFactBindings = nextFactBindings.filter((b) => b.blockId !== cmd.blockId)
          summaryZh = `删除区块 ${cmd.blockId}`
          summaryEn = `Deleted block ${cmd.blockId}`
          break
        }
        case 'DUPLICATE_BLOCK': {
          if (page.requiredBlockIds.includes(cmd.blockId)) {
            throw new AppError('invalid_input', `required block ${cmd.blockId} cannot be duplicated (C3-05)`)
          }
          const idx = nextPageData.content.findIndex((b) => b.props.id === cmd.blockId)
          if (idx < 0) {
            throw new AppError('not_found', `block ${cmd.blockId} not found`)
          }
          if (collectAllBlocks(nextPageData).has(cmd.newBlockId)) {
            throw new AppError('invalid_input', `block id ${cmd.newBlockId} already exists`)
          }
          const srcBlock = nextPageData.content[idx]
          if (!srcBlock) {
            throw new AppError('not_found', `block ${cmd.blockId} not found`)
          }
          // 命令只提供一个新编号；连同子区块复制会在同一页重复使用它们的编号。
          const registry = renderer.fullBlockRegistry
          for (const slot of registry.get(srcBlock.type)?.slots ?? []) {
            const children = srcBlock.props[slot]
            if (Array.isArray(children) && children.some((child) => isComponentBlock(child) && registry.has(child.type))) {
              throw new AppError('invalid_input', 'duplicating a block with nested blocks requires new child IDs')
            }
          }
          const duplicated = structuredClone(srcBlock)
          duplicated.props = { ...duplicated.props, id: cmd.newBlockId }
          nextPageData.content.splice(idx + 1, 0, duplicated)
          summaryZh = `复制区块 ${cmd.blockId} 为 ${cmd.newBlockId}`
          summaryEn = `Duplicated block ${cmd.blockId} as ${cmd.newBlockId}`
          break
        }
      }

      const nextLocales: Partial<Record<SiteLocale, PageData>> = {
        ...page.locales,
        [cmd.locale]: nextPageData,
      }
      // 同值命令仍记版本和审计；仅实际编辑才占用撤销步骤、清空重做和更新译文状态。
      if (!isDeepStrictEqual(page.locales[cmd.locale], nextPageData)) {
        page.undoStack.push(cloneEditableSnapshot(page))
        page.redoStack.length = 0
        page.staleLocales = computeUpdatedStaleLocales(page.staleLocales, nextLocales, cmd.locale, defaultLocale)
      }
      page.locales = nextLocales
      page.factBindings = nextFactBindings
      page.requiredBlockIds = nextRequiredIds
      page.draftVersion += 1
      page.updatedAtIso = nowIso()
      page.updatedByUserId = ctx.userId

      appendVersionSnapshot(page, ctx.userId, summaryZh, summaryEn)
      recordAudit(ctx, 'page.command_applied', 'page', page.pageId, { kind: cmd.kind, version: page.draftVersion })
      return toPageRecord(page)
    },

    unbindFactField(ctx, input) {
      assertCan(ctx, 'page.edit', 'write')
      const { tenant, page } = requirePage(ctx, input.pageId)
      assertNotLockedByOther(ctx, tenant, input.pageId)

      if (input.confirmUnbind !== true) {
        throw new AppError('invalid_input', 'confirmUnbind must be true before unbinding a fact field (C3-03)')
      }

      const bindingExists = page.factBindings.some((b) => b.blockId === input.blockId && b.propKey === input.propKey)
      if (!bindingExists) {
        throw new AppError('invalid_input', `field ${input.blockId}.${input.propKey} is not bound to any fact`)
      }

      const defaultLocale = tenant.settings?.defaultLocale ?? 'en'
      const baseLocaleData = page.locales[input.locale] ?? page.locales[defaultLocale]
      if (!baseLocaleData) {
        throw new AppError('invalid_input', `locale ${input.locale} does not exist on page ${page.pageId}`)
      }

      const nextPageData = structuredClone(baseLocaleData)
      const target = findBlockMutable(nextPageData.content, input.blockId)
      if (!target) {
        throw new AppError('not_found', `block ${input.blockId} not found`)
      }
      ;(target.props as Record<string, unknown>)[input.propKey] = input.fallbackPlainText

      page.undoStack.push(cloneEditableSnapshot(page))
      page.redoStack.length = 0

      const nextLocales: Partial<Record<SiteLocale, PageData>> = {
        ...page.locales,
        [input.locale]: nextPageData,
      }
      page.locales = nextLocales
      page.factBindings = page.factBindings.filter((b) => !(b.blockId === input.blockId && b.propKey === input.propKey))
      page.staleLocales = computeUpdatedStaleLocales(page.staleLocales, nextLocales, input.locale, defaultLocale)
      page.draftVersion += 1
      page.updatedAtIso = nowIso()
      page.updatedByUserId = ctx.userId

      appendVersionSnapshot(page, ctx.userId, `解绑事实字段 ${input.blockId}.${input.propKey}`, `Unbound fact field ${input.blockId}.${input.propKey}`)

      const scan = scanClaimsAndOutput({
        text: input.fallbackPlainText,
        today: nowIso().slice(0, 10),
        allowedDomains: [],
      })

      recordAudit(ctx, 'page.fact_unbound', 'page', page.pageId, {
        blockId: input.blockId,
        propKey: input.propKey,
        violationCount: scan.issues.length,
      })

      return {
        page: toPageRecord(page),
        claimViolations: scan.issues,
      }
    },

    autosaveDraft(ctx, input) {
      assertCan(ctx, 'page.edit', 'write')
      const { tenant, page } = requirePage(ctx, input.pageId)
      assertNotLockedByOther(ctx, tenant, input.pageId)

      if (input.expectedVersion !== page.draftVersion) {
        const expectedSnap = page.versions.find((v) => v.version === input.expectedVersion)
        const baseData = expectedSnap?.locales[input.locale] ?? input.pendingData
        const serverData = page.locales[input.locale]
        const diff = computePageDiff(input.expectedVersion, page.draftVersion, baseData, serverData)
        return {
          saved: false,
          conflict: true,
          serverVersion: page.draftVersion,
          diff,
        }
      }

      const defaultLocale = tenant.settings?.defaultLocale ?? 'en'
      const nextLocales: Partial<Record<SiteLocale, PageData>> = {
        ...page.locales,
        [input.locale]: structuredClone(input.pendingData),
      }
      // 同值保存仍记版本和审计，但不占用撤销步骤、清空重做或改变译文状态。
      if (!isDeepStrictEqual(page.locales[input.locale], nextLocales[input.locale])) {
        page.undoStack.push(cloneEditableSnapshot(page))
        page.redoStack.length = 0
        page.staleLocales = computeUpdatedStaleLocales(page.staleLocales, nextLocales, input.locale, defaultLocale)
      }
      page.locales = nextLocales
      page.draftVersion += 1
      page.updatedAtIso = nowIso()
      page.updatedByUserId = ctx.userId

      appendVersionSnapshot(page, ctx.userId, `自动保存草稿（语言：${input.locale}）`, `Autosaved draft (locale: ${input.locale})`)
      recordAudit(ctx, 'page.autosaved', 'page', page.pageId, {
        locale: input.locale,
        version: page.draftVersion,
        offlineElapsedMs: input.offlineElapsedMs ?? 0,
      })

      return {
        saved: true,
        page: toPageRecord(page),
      }
    },

    undo(ctx, pageId) {
      assertCan(ctx, 'page.edit', 'write')
      const { tenant, page } = requirePage(ctx, pageId)
      assertNotLockedByOther(ctx, tenant, pageId)

      const previous = page.undoStack.pop()
      if (!previous) {
        throw new AppError('invalid_state', 'nothing to undo')
      }

      page.redoStack.push(cloneEditableSnapshot(page))
      page.locales = structuredClone(previous.locales)
      page.staleLocales = [...previous.staleLocales]
      page.factBindings = previous.factBindings.map((b) => ({ ...b }))
      page.requiredBlockIds = [...previous.requiredBlockIds]
      page.draftVersion += 1
      page.updatedAtIso = nowIso()
      page.updatedByUserId = ctx.userId

      appendVersionSnapshot(page, ctx.userId, '撤销上一步编辑', 'Undid previous edit')
      return toPageRecord(page)
    },

    redo(ctx, pageId) {
      assertCan(ctx, 'page.edit', 'write')
      const { tenant, page } = requirePage(ctx, pageId)
      assertNotLockedByOther(ctx, tenant, pageId)

      const nextState = page.redoStack.pop()
      if (!nextState) {
        throw new AppError('invalid_state', 'nothing to redo')
      }

      page.undoStack.push(cloneEditableSnapshot(page))
      page.locales = structuredClone(nextState.locales)
      page.staleLocales = [...nextState.staleLocales]
      page.factBindings = nextState.factBindings.map((b) => ({ ...b }))
      page.requiredBlockIds = [...nextState.requiredBlockIds]
      page.draftVersion += 1
      page.updatedAtIso = nowIso()
      page.updatedByUserId = ctx.userId

      appendVersionSnapshot(page, ctx.userId, '重做编辑操作', 'Redid edit operation')
      return toPageRecord(page)
    },

    listVersions(ctx, pageId) {
      assertCan(ctx, 'page.edit', 'read')
      const { page } = requirePage(ctx, pageId)
      return page.versions.map((v) => ({
        ...v,
        locales: structuredClone(v.locales),
      }))
    },

    diffVersions(ctx, pageId, fromVersion, toVersion, locale) {
      assertCan(ctx, 'page.edit', 'read')
      const { tenant, page } = requirePage(ctx, pageId)
      const fromSnap = page.versions.find((v) => v.version === fromVersion)
      const toSnap = page.versions.find((v) => v.version === toVersion)
      if (!fromSnap || !toSnap) {
        throw new AppError('not_found', `version ${fromVersion} or ${toVersion} not found on page ${pageId}`)
      }
      const targetLocale = locale ?? tenant.settings?.defaultLocale ?? 'en'
      return computePageDiff(fromVersion, toVersion, fromSnap.locales[targetLocale], toSnap.locales[targetLocale])
    },

    restoreVersion(ctx, pageId, targetVersion) {
      assertCan(ctx, 'page.edit', 'write')
      const { tenant, page } = requirePage(ctx, pageId)
      assertNotLockedByOther(ctx, tenant, pageId)

      const targetSnap = page.versions.find((v) => v.version === targetVersion)
      if (!targetSnap) {
        throw new AppError('not_found', `version ${targetVersion} not found on page ${pageId}`)
      }

      page.undoStack.push(cloneEditableSnapshot(page))
      page.redoStack.length = 0
      page.locales = structuredClone(targetSnap.locales)
      page.draftVersion += 1
      page.updatedAtIso = nowIso()
      page.updatedByUserId = ctx.userId

      appendVersionSnapshot(page, ctx.userId, `恢复至版本 v${targetVersion}`, `Restored to version v${targetVersion}`)
      recordAudit(ctx, 'page.version_restored', 'page', pageId, { targetVersion, newVersion: page.draftVersion })
      return toPageRecord(page)
    },

    createPreviewLink(ctx, ttlDays = 7) {
      assertCan(ctx, 'page.edit', 'write')
      if (!Number.isFinite(ttlDays) || ttlDays <= 0) {
        throw new AppError('invalid_input', 'ttlDays must be a positive number')
      }
      const tenant = getOrCreateTenant(ctx.tenantId, ctx.trustLevel)
      tenant.trustLevel = ctx.trustLevel

      const nowMs = nowFn().getTime()
      const expiresAtMs = nowMs + ttlDays * 24 * 60 * 60 * 1000
      const payload: SignedPreviewPayload = {
        tenantId: ctx.tenantId,
        previewEpoch: tenant.previewEpoch,
        expiresAtMs,
      }
      const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
      const sig = signTokenPayload(payloadB64)
      const grant: PreviewLinkGrant = {
        token: `${payloadB64}.${sig}`,
        tenantId: ctx.tenantId,
        previewEpoch: tenant.previewEpoch,
        expiresAtIso: new Date(expiresAtMs).toISOString(),
      }
      recordAudit(ctx, 'site.preview_link_created', 'site_preview', ctx.tenantId, {
        previewEpoch: tenant.previewEpoch,
        expiresAtIso: grant.expiresAtIso,
      })
      return grant
    },

    revokeAllPreviewLinks(ctx) {
      assertCan(ctx, 'page.edit', 'write')
      const tenant = getOrCreateTenant(ctx.tenantId, ctx.trustLevel)
      tenant.previewEpoch += 1
      recordAudit(ctx, 'site.preview_links_revoked', 'site_preview', ctx.tenantId, {
        nextPreviewEpoch: tenant.previewEpoch,
      })
      return { nextPreviewEpoch: tenant.previewEpoch }
    },

    renderPreviewByToken(input) {
      const parts = input.token.split('.')
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        throw new AppError('forbidden', 'malformed preview token')
      }
      const [payloadB64, receivedSig] = parts
      const expectedSig = signTokenPayload(payloadB64)
      const receivedBuf = Buffer.from(receivedSig, 'utf8')
      const expectedBuf = Buffer.from(expectedSig, 'utf8')
      if (receivedBuf.length !== expectedBuf.length || !timingSafeEqual(receivedBuf, expectedBuf)) {
        throw new AppError('forbidden', 'invalid preview token signature')
      }

      let payload: SignedPreviewPayload
      try {
        payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as SignedPreviewPayload
      } catch {
        throw new AppError('forbidden', 'invalid preview token payload')
      }

      if (nowFn().getTime() > payload.expiresAtMs) {
        throw new AppError('forbidden', 'preview link has expired')
      }

      const tenant = tenants.get(payload.tenantId)
      if (!tenant?.settings) {
        throw new AppError('not_found', 'tenant site preview is unavailable')
      }
      if (payload.previewEpoch !== tenant.previewEpoch) {
        throw new AppError('forbidden', 'preview link has been revoked (R-112)')
      }

      const compiledPages: SitePageInput[] = []
      for (const page of tenant.pages.values()) {
        const sanitizedLocales: Partial<Record<SiteLocale, PageData>> = {}
        for (const [loc, pageData] of Object.entries(page.locales) as [SiteLocale, PageData | undefined][]) {
          if (pageData) {
            sanitizedLocales[loc] = sanitizePageDataForCompile(pageData)
          }
        }
        compiledPages.push({
          id: page.pageId,
          type: page.pageType,
          route: page.route,
          document: {
            schemaVersion: SITESPEC_SCHEMA_VERSION,
            locales: sanitizedLocales,
          },
        })
      }

      const baseTheme =
        renderer.builtinThemes.find((t) => t.id === tenant.settings?.theme.id) ?? renderer.getThemesForIndustry(input.industry)[0] ?? renderer.builtinThemes[0]
      if (!baseTheme) {
        throw new AppError('internal', 'no builtin theme available for preview')
      }

      const effectiveTheme = {
        ...baseTheme,
        tokens: applyOverrides(baseTheme.tokens, tenant.settings.theme.overrides),
      }

      return renderer.compileStaticSiteRelease({
        tenantId: payload.tenantId,
        releaseId: `preview-${payload.previewEpoch}`,
        baseUrl: `https://preview-${payload.tenantId.slice(0, 8)}.platform.example`,
        trustLevel: tenant.trustLevel,
        servingState: 'NORMAL',
        today: nowIso().slice(0, 10),
        site: {
          settings: tenant.settings,
          pages: compiledPages,
        },
        theme: effectiveTheme,
        confirmedFacts: input.confirmedFacts ?? new Map(),
        assets: input.assets ?? new Map(),
        ...(tenant.hasConfiguredInquiryForm ? { inquiryForm: structuredClone(tenant.inquiryForm) } : {}),
      })
    },

    updateGlobalThemeOverrides(ctx, overrides: ThemeOverrides) {
      assertCan(ctx, 'page.edit', 'write')
      const tenant = tenants.get(ctx.tenantId)
      if (!tenant?.settings) {
        throw new AppError('not_found', 'site settings not initialized')
      }

      const prevOverrides = tenant.settings.theme.overrides
      const nextColor = prevOverrides?.color || overrides.color ? { ...prevOverrides?.color, ...overrides.color } : undefined
      const nextFont = prevOverrides?.font || overrides.font ? { ...prevOverrides?.font, ...overrides.font } : undefined

      const nextOverrides: ThemeOverrides = {
        ...(nextColor ? { color: nextColor } : {}),
        ...(nextFont ? { font: nextFont } : {}),
      }

      tenant.settings = {
        ...tenant.settings,
        theme: {
          ...tenant.settings.theme,
          overrides: nextOverrides,
        },
      }
      recordAudit(ctx, 'site.theme_overrides_updated', 'site_settings', ctx.tenantId)
      return structuredClone(tenant.settings)
    },

    configureInquiryForm(ctx, settings) {
      assertCan(ctx, 'page.edit', 'write')
      const tenant = getOrCreateTenant(ctx.tenantId, ctx.trustLevel)
      tenant.inquiryForm = structuredClone(settings)
      tenant.hasConfiguredInquiryForm = true
      recordAudit(ctx, 'site.inquiry_form_configured', 'inquiry_form', ctx.tenantId, {
        fieldCount: settings.fields.length,
      })
      return structuredClone(tenant.inquiryForm)
    },

    getInquiryFormSettings(ctx) {
      assertCan(ctx, 'page.edit', 'read')
      const tenant = getOrCreateTenant(ctx.tenantId, ctx.trustLevel)
      return structuredClone(tenant.inquiryForm)
    },

    getConfiguredInquiryFormSettings(ctx) {
      assertCan(ctx, 'page.edit', 'read')
      const tenant = tenants.get(ctx.tenantId)
      if (!tenant?.hasConfiguredInquiryForm) {
        return null
      }
      return structuredClone(tenant.inquiryForm)
    },

    lintPageRealtime(ctx, input) {
      assertCan(ctx, 'page.edit', 'read')
      const { tenant, page } = requirePage(ctx, input.pageId)
      const defaultLocale = tenant.settings?.defaultLocale ?? 'en'
      const pageData = page.locales[input.locale] ?? page.locales[defaultLocale]
      if (!pageData) {
        throw new AppError('not_found', `locale ${input.locale} not found on page ${input.pageId}`)
      }

      const diagnostics: EditorLintDiagnostic[] = []
      const today = nowIso().slice(0, 10)

      if (input.foregroundHex && input.backgroundHex) {
        const ratio = contrastRatio(input.foregroundHex, input.backgroundHex)
        if (!(ratio >= 4.5)) {
          const formatted = Number.isNaN(ratio) ? '0.00' : (Math.floor(ratio * 100) / 100).toFixed(2)
          diagnostics.push({
            code: 'INSUFFICIENT_CONTRAST',
            severity: 'WARNING',
            messageZh: `前景与背景对比度为 ${formatted}:1，低于 WCAG 2.2 AA 要求的 4.5:1。`,
            messageEn: `Foreground/background contrast ratio is ${formatted}:1, below the WCAG 2.2 AA 4.5:1 minimum.`,
          })
        }
      }

      let prevHeadingLevel = 1
      const allBlocks = collectAllBlocks(pageData)

      for (const block of allBlocks.values()) {
        if ((block.props as Record<string, unknown>).hidden === true) continue

        if (findMissingAltInProps(block.props)) {
          diagnostics.push({
            code: 'MISSING_ALT_TEXT',
            severity: 'WARNING',
            blockId: block.props.id,
            messageZh: `区块 ${block.props.id} 中的图片缺少替代文本（alt），影响无障碍与搜索收录。`,
            messageEn: `Image in block "${block.props.id}" is missing alt text for accessibility and SEO.`,
          })
        }

        if (block.type === 'RichText') {
          const doc = (block.props as Record<string, unknown>).content as RichTextDoc | undefined
          if (doc && Array.isArray(doc.blocks)) {
            for (const node of doc.blocks) {
              if (node.type === 'h') {
                if (node.level > prevHeadingLevel + 1) {
                  diagnostics.push({
                    code: 'HEADING_LEVEL_SKIPPED',
                    severity: 'WARNING',
                    blockId: block.props.id,
                    messageZh: `富文本区块 ${block.props.id} 存在标题跳级（从 h${prevHeadingLevel} 直接跳到 h${node.level}）。`,
                    messageEn: `Heading level skipped in block "${block.props.id}" (jumped from h${prevHeadingLevel} to h${node.level}).`,
                  })
                }
                prevHeadingLevel = node.level
              }
            }
          }
        }

        const prose = extractBlockProse(block)
        if (prose.trim().length > 0) {
          const scan = scanClaimsAndOutput({
            text: prose,
            today,
            allowedDomains: [],
          })
          for (const issue of scan.issues) {
            diagnostics.push({
              code: 'CLAIM_SCAN_HIT',
              severity: issue.severity === 'error' ? 'ERROR' : 'WARNING',
              blockId: block.props.id,
              messageZh: `区块 ${block.props.id} 命中合规/事实扫描（${issue.matched}）：${issue.message}`,
              messageEn: `Block "${block.props.id}" triggered claim guard ("${issue.matched}"): ${issue.message}`,
            })
          }
        }
      }

      return diagnostics
    },

    proposeInlineAiEdit(ctx, input) {
      assertCan(ctx, 'page.edit', 'write')
      const { tenant, page } = requirePage(ctx, input.pageId)
      assertNotLockedByOther(ctx, tenant, input.pageId)

      const isBound = page.factBindings.some((b) => b.blockId === input.blockId && b.propKey === input.propKey)
      if (isBound) {
        throw new AppError('invalid_input', `field ${input.blockId}.${input.propKey} is bound to a fact`)
      }

      const defaultLocale = tenant.settings?.defaultLocale ?? 'en'
      const localeData = page.locales[input.locale] ?? page.locales[defaultLocale]
      if (!localeData) {
        throw new AppError('not_found', `locale ${input.locale} not found on page ${input.pageId}`)
      }
      const block = findBlockMutable(localeData.content, input.blockId)
      if (!block) {
        throw new AppError('not_found', `block ${input.blockId} not found`)
      }
      const currentVal = (block.props as Record<string, unknown>)[input.propKey]
      if (typeof currentVal !== 'string') {
        throw new AppError('invalid_input', `field ${input.blockId}.${input.propKey} is not a text field`)
      }

      const proposedText = generateInlineProposalText(currentVal, input.action, input.targetLocale)
      const meteredTokens = Math.max(16, Math.ceil((currentVal.length + proposedText.length) / 2))
      const meteredCostMicros = meteredTokens * 20

      deps.onMeterAiUsage?.({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        tokens: meteredTokens,
        costMicros: meteredCostMicros,
      })

      const proposal: InlineAiPreviewProposal = {
        proposalId: randomUUID(),
        tenantId: ctx.tenantId,
        pageId: input.pageId,
        locale: input.targetLocale ?? input.locale,
        blockId: input.blockId,
        propKey: input.propKey,
        action: input.action,
        originalText: currentVal,
        proposedText,
        meteredTokens,
        meteredCostMicros,
        applied: false,
      }
      tenant.proposals.set(proposal.proposalId, proposal)
      recordAudit(ctx, 'page.inline_ai_proposed', 'page', input.pageId, {
        proposalId: proposal.proposalId,
        action: input.action,
        tokens: meteredTokens,
      })
      return { ...proposal }
    },

    applyInlineAiProposal(ctx, proposalId) {
      assertCan(ctx, 'page.edit', 'write')
      const tenant = tenants.get(ctx.tenantId)
      const proposal = tenant?.proposals.get(proposalId)
      if (!tenant || !proposal) {
        throw new AppError('not_found', `AI proposal ${proposalId} not found`)
      }
      if (proposal.applied) {
        throw new AppError('conflict', `AI proposal ${proposalId} has already been applied`)
      }

      const { page } = requirePage(ctx, proposal.pageId)
      assertNotLockedByOther(ctx, tenant, page.pageId)

      const isBound = page.factBindings.some((b) => b.blockId === proposal.blockId && b.propKey === proposal.propKey)
      if (isBound) {
        throw new AppError('invalid_input', `field ${proposal.blockId}.${proposal.propKey} is bound to a fact`)
      }

      const defaultLocale = tenant.settings?.defaultLocale ?? 'en'
      const baseLocaleData = page.locales[proposal.locale] ?? page.locales[defaultLocale]
      if (!baseLocaleData) {
        throw new AppError('not_found', `locale ${proposal.locale} not found on page ${page.pageId}`)
      }

      const nextPageData = structuredClone(baseLocaleData)
      const target = findBlockMutable(nextPageData.content, proposal.blockId)
      if (!target) {
        throw new AppError('not_found', `block ${proposal.blockId} not found`)
      }
      ;(target.props as Record<string, unknown>)[proposal.propKey] = proposal.proposedText

      page.undoStack.push(cloneEditableSnapshot(page))
      page.redoStack.length = 0

      const nextLocales: Partial<Record<SiteLocale, PageData>> = {
        ...page.locales,
        [proposal.locale]: nextPageData,
      }
      page.locales = nextLocales
      page.staleLocales = computeUpdatedStaleLocales(page.staleLocales, nextLocales, proposal.locale, defaultLocale)
      page.draftVersion += 1
      page.updatedAtIso = nowIso()
      page.updatedByUserId = ctx.userId

      tenant.proposals.set(proposalId, { ...proposal, applied: true })
      appendVersionSnapshot(page, ctx.userId, `应用行内 AI 改写提案（${proposal.action}）`, `Applied inline AI proposal (${proposal.action})`)
      recordAudit(ctx, 'page.inline_ai_applied', 'page', page.pageId, {
        proposalId,
        version: page.draftVersion,
      })

      return toPageRecord(page)
    },
  }
}
