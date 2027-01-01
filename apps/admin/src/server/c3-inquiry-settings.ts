// C3-INQUIRY-SETTINGS-PG：商户后台询价表单必填与英简双语文案持久化读写及同站预览 / 发布编译共享组装服务。
// 预览编译与发布编译共用同一持久化数据源与 CompileInquiryFormSettings 映射，历史已发布快照仅读取其冻结快照配置；
// 全程不切换线上版本指针、不触发边缘部署、不提交任何询盘。

import { AppError, isSiteLocale, type SiteLocale, type TrustLevel } from '@platform/core'
import { parseIndustry } from '@platform/core/industries'
import type { Db } from '@platform/db'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import {
  C3_ALL_INQUIRY_FIELD_KEYS,
  type C3InquiryFieldKey,
  type C3InquiryFormFieldConfig,
  type C3InquiryFormSettings,
  type C3SiteInquirySettingsSnapshot,
  extractPersistedInquiryFormFromSiteSettings,
  normalizeC3InquiryFormSettings,
  readSiteInquirySettingsFromDb,
  type SaveC3SiteInquirySettingsInput,
  saveSiteInquirySettingsInDb,
} from '@platform/db-repositories/c3-inquiry-settings'
import { readMemberTenantState } from '@platform/db-repositories/member-tenant-state'
import type { CompiledReleaseArtifact, CompileInquiryFormSettings, RenderAssetMeta } from '@platform/renderer'
import { ALL_BUILTIN_THEMES, getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { type CompileInput, compileSinglePageForLocale, compileStaticSiteRelease, prepareCompilePlan } from '@platform/renderer/compiler'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import {
  isValidRoute,
  PAGE_TYPES,
  type PageData,
  type PageType,
  SITESPEC_SCHEMA_VERSION,
  type SitePageInput,
  type SiteSettings,
  siteSettingsSchema,
  type ThemeOverrides,
  themeOverridesSchema,
} from '@platform/sitespec'
import { z } from 'zod'
import { inlineAssets } from '@/editor/inline-assets'
import { isValidUuid } from '@/server/api-http'
import { assembleMerchantSiteSpecFromDb, loadConfirmedFactsForSiteSpec } from '@/server/merchant-site-compile'
import type { AdminSession } from '@/server/session'

export {
  C3_ALL_INQUIRY_FIELD_KEYS,
  type C3InquiryFieldKey,
  type C3InquiryFormFieldConfig,
  type C3InquiryFormSettings,
  type C3SiteInquirySettingsSnapshot,
  normalizeC3InquiryFormSettings,
  type SaveC3SiteInquirySettingsInput,
}

const SURROGATE_RE = /[\uD800-\uDFFF]/u
// biome-ignore lint/suspicious/noControlCharactersInRegex: 拦截控制字符、HTML 尖括号与双向覆盖控制符
const UNSAFE_TEXT_RE = /[<>]|[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/u

const safePlainText = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((val) => {
      const trimmed = val.trim()
      return trimmed.length > 0 && !SURROGATE_RE.test(trimmed) && !UNSAFE_TEXT_RE.test(trimmed)
    })

export const c3InquiryFormFieldSchema = z.strictObject({
  key: z.enum(C3_ALL_INQUIRY_FIELD_KEYS),
  labelEn: safePlainText(80),
  labelZh: safePlainText(80),
  required: z.boolean(),
})

export const c3InquiryFormSettingsSchema = z
  .strictObject({
    fields: z
      .array(c3InquiryFormFieldSchema)
      .min(1)
      .max(C3_ALL_INQUIRY_FIELD_KEYS.length)
      .refine((items) => new Set(items.map((f) => f.key)).size === items.length, 'Duplicate inquiry field keys are not allowed'),
    postSubmitMessageEn: safePlainText(200),
    postSubmitMessageZh: safePlainText(200),
  })
  .transform((val) => normalizeC3InquiryFormSettings(val))

export const saveC3InquirySettingsPayloadSchema = z.strictObject({
  siteId: z.uuid().optional(),
  baseUpdatedAt: z.string().min(1).max(64).optional(),
  inquiryForm: c3InquiryFormSettingsSchema,
})

export function toCompileInquiryFormSettings(settings: C3InquiryFormSettings): CompileInquiryFormSettings {
  return {
    fields: settings.fields.map((field) => ({
      key: field.key,
      labelEn: field.labelEn,
      labelZh: field.labelZh,
      required: field.required,
    })),
    postSubmitMessageEn: settings.postSubmitMessageEn,
    postSubmitMessageZh: settings.postSubmitMessageZh,
  }
}

export async function readMerchantSiteInquirySettings(
  db: Db,
  session: AdminSession,
  options?: { readonly siteId?: string },
): Promise<C3SiteInquirySettingsSnapshot> {
  return readSiteInquirySettingsFromDb(db, session, options)
}

export async function saveMerchantSiteInquirySettings(
  db: Db,
  session: AdminSession,
  input: SaveC3SiteInquirySettingsInput,
): Promise<C3SiteInquirySettingsSnapshot> {
  return saveSiteInquirySettingsInDb(db, session, input)
}

async function buildSharedSiteCompileContext(params: {
  readonly db: Db
  readonly session: AdminSession
  readonly siteId: string
  readonly activeLocale: 'en' | 'zh-CN'
  readonly activePage?: {
    readonly pageId: string
    readonly pageType: PageType
    readonly route: string
    readonly document: PageData
  }
  readonly overrides?: ThemeOverrides
  readonly releaseId?: string
  readonly baseUrl?: string
  readonly today?: string
}): Promise<{
  readonly compileInput: CompileInput
  readonly settingsSnapshot: C3SiteInquirySettingsSnapshot
}> {
  if (!isValidUuid(params.siteId)) {
    throw new AppError('invalid_input', 'siteId must be a valid UUID')
  }

  const settingsSnapshot = await readSiteInquirySettingsFromDb(params.db, params.session, { siteId: params.siteId })
  const assembled = await assembleMerchantSiteSpecFromDb({
    db: params.db,
    session: params.session,
    siteId: params.siteId,
    activeLocale: params.activeLocale,
    ...(params.activePage ? { activePage: params.activePage } : {}),
  })

  let siteSpec = assembled.siteSpec
  if (params.overrides !== undefined) {
    const parsedOverrides = themeOverridesSchema.safeParse(params.overrides)
    if (!parsedOverrides.success) {
      throw new AppError('invalid_input', 'Invalid theme overrides')
    }
    const hasOverrides = Object.keys(parsedOverrides.data).length > 0
    siteSpec = {
      ...siteSpec,
      settings: {
        ...siteSpec.settings,
        theme: {
          id: siteSpec.settings.theme.id,
          ...(hasOverrides ? { overrides: parsedOverrides.data } : {}),
        },
      },
    }
  }

  const repos = createPgDatabaseRepositories(params.db)
  const confirmedFacts = await loadConfirmedFactsForSiteSpec({
    repos,
    session: params.session,
    siteSpec,
  })

  const today = params.today ?? new Date().toISOString().slice(0, 10)
  const baseUrl = params.baseUrl ?? `https://${assembled.tenantSlug}.sites.platform.local`
  const inquiryForm = settingsSnapshot.configured && settingsSnapshot.inquiryForm ? toCompileInquiryFormSettings(settingsSnapshot.inquiryForm) : undefined

  const compileInput: CompileInput = {
    tenantId: params.session.tenantId,
    releaseId: params.releaseId ?? `preview-${params.siteId}`,
    baseUrl,
    trustLevel: assembled.trustLevel,
    servingState: assembled.servingState,
    today,
    site: siteSpec,
    theme: assembled.theme,
    confirmedFacts,
    assets: assembled.assets,
    buyerPages: assembled.buyerPages,
    ...(inquiryForm ? { inquiryForm } : {}),
    enableStorefrontChat: assembled.enableStorefrontChat,
  }

  return { compileInput, settingsSnapshot }
}

export async function compileSitePreviewWithPersistedInquirySettings(params: {
  readonly db: Db
  readonly session: AdminSession
  readonly siteId: string
  readonly locale: SiteLocale
  readonly pageId?: string
  readonly route?: string
  readonly activePageData?: PageData
  readonly overrides?: ThemeOverrides
  readonly today?: string
}): Promise<{
  readonly html: string
  readonly filePath: string
  readonly route: string
  readonly configured: boolean
}> {
  const activeEditorLocale: 'en' | 'zh-CN' = params.locale === 'zh-CN' ? 'zh-CN' : 'en'
  const { compileInput, settingsSnapshot } = await buildSharedSiteCompileContext({
    db: params.db,
    session: params.session,
    siteId: params.siteId,
    activeLocale: activeEditorLocale,
    overrides: params.overrides,
    today: params.today,
  })

  let targetPage: SitePageInput | undefined
  if (params.pageId !== undefined) {
    if (!isValidUuid(params.pageId)) {
      throw new AppError('invalid_input', 'pageId must be a valid UUID')
    }
    targetPage = compileInput.site.pages.find((p) => p.id.toLowerCase() === params.pageId?.toLowerCase())
  } else if (params.route !== undefined) {
    targetPage = compileInput.site.pages.find((p) => p.route === params.route)
  } else {
    targetPage = compileInput.site.pages.find((p) => p.type === 'HOME')
  }

  if (!targetPage) {
    throw new AppError('not_found', '目标页面不存在')
  }

  let effectiveInput = compileInput
  let effectivePage = targetPage
  if (params.activePageData) {
    const doc = targetPage.document as { schemaVersion: number; locales: Partial<Record<SiteLocale, PageData>> }
    effectivePage = {
      ...targetPage,
      document: {
        ...doc,
        locales: {
          ...doc.locales,
          [params.locale]: params.activePageData,
        },
      },
    }
    effectiveInput = {
      ...compileInput,
      site: {
        ...compileInput.site,
        pages: compileInput.site.pages.map((p) => (p.id === effectivePage.id ? effectivePage : p)),
      },
    }
  }

  const plan = prepareCompilePlan(effectiveInput, FULL_BLOCK_REGISTRY)
  const out = compileSinglePageForLocale(effectiveInput, plan, plan.validatedSettings, params.locale, effectivePage)
  if (!out) {
    throw new AppError('validation_failed', '页面无法为指定语种编译预览')
  }

  const assetFiles: Record<string, { content: string }> = {
    [plan.hashedCssPath]: { content: plan.cssContent },
  }
  if (plan.hashedInteractiveJsPath && plan.jsContent !== null) {
    assetFiles[plan.hashedInteractiveJsPath] = { content: plan.jsContent }
  }

  return {
    html: inlineAssets(out.html, assetFiles),
    filePath: out.filePath,
    route: out.route,
    configured: settingsSnapshot.configured,
  }
}

export async function compileSiteReleaseHtmlWithPersistedInquirySettings(params: {
  readonly db: Db
  readonly session: AdminSession
  readonly siteId: string
  readonly releaseId?: string
  readonly baseUrl?: string
  readonly today?: string
  readonly activeLocale?: 'en' | 'zh-CN'
}): Promise<{
  readonly artifact: CompiledReleaseArtifact
  readonly configured: boolean
  readonly inquiryForm: C3InquiryFormSettings | null
}> {
  const { compileInput, settingsSnapshot } = await buildSharedSiteCompileContext({
    db: params.db,
    session: params.session,
    siteId: params.siteId,
    activeLocale: params.activeLocale ?? 'en',
    releaseId: params.releaseId ?? `compile-${params.siteId}`,
    baseUrl: params.baseUrl,
    today: params.today,
  })

  const artifact = compileStaticSiteRelease(compileInput, FULL_BLOCK_REGISTRY)
  return {
    artifact,
    configured: settingsSnapshot.configured,
    inquiryForm: settingsSnapshot.inquiryForm,
  }
}

function normalizeBlockForCompile(item: PageData['content'][number]): PageData['content'][number] {
  if (!item || typeof item !== 'object' || typeof item.type !== 'string') return item
  const def = FULL_BLOCK_REGISTRY.get(item.type)
  const rawProps = item.props && typeof item.props === 'object' ? (item.props as Record<string, unknown>) : {}
  const { id, _v, _variant, _style, _devices, _place, _motion, ...rest } = rawProps
  const version = typeof _v === 'number' ? _v : (def?.version ?? 1)
  const parsed = def ? def.props.safeParse(rest) : null
  const normalizedRest: Record<string, unknown> = parsed?.success ? { ...(parsed.data as Record<string, unknown>) } : { ...rest }
  for (const slot of def?.slots ?? []) {
    const children = normalizedRest[slot]
    if (Array.isArray(children)) {
      normalizedRest[slot] = children.map((child) => normalizeBlockForCompile(child as PageData['content'][number]))
    }
  }
  return {
    ...item,
    props: {
      ...normalizedRest,
      ...(id !== undefined ? { id } : {}),
      _v: version,
      ...(_variant !== undefined ? { _variant } : {}),
      ...(_style !== undefined ? { _style } : {}),
      ...(_devices !== undefined ? { _devices } : {}),
      ...(_place !== undefined ? { _place } : {}),
      ...(_motion !== undefined ? { _motion } : {}),
    } as PageData['content'][number]['props'],
  }
}

function normalizePageDocForCompile(doc: PageData): PageData {
  return {
    ...doc,
    content: Array.isArray(doc.content) ? doc.content.map(normalizeBlockForCompile) : [],
  }
}

function asTrustLevel(raw: string | null | undefined): TrustLevel {
  if (raw === 'T2' || raw === 'T1' || raw === 'T0') return raw
  return 'T0'
}

function asServingState(raw: string | null | undefined): 'NORMAL' | 'FROZEN_ABUSE' | 'OFFLINE' {
  if (raw === 'FROZEN') return 'FROZEN_ABUSE'
  if (raw === 'OFFLINE') return 'OFFLINE'
  return 'NORMAL'
}

function stripExtensionKeysFromSiteSettings(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const { inquiryForm: _ignored, ...rest } = raw as Record<string, unknown>
  return rest
}

export async function compileHistoricalReleaseSnapshotFromDb(params: {
  readonly db: Db
  readonly session: AdminSession
  readonly releaseId: string
  readonly baseUrl?: string
  readonly today?: string
}): Promise<{
  readonly artifact: CompiledReleaseArtifact
  readonly releaseId: string
  readonly siteId: string
  readonly configured: boolean
}> {
  if (!isValidUuid(params.releaseId)) {
    throw new AppError('invalid_input', 'releaseId must be a valid UUID')
  }

  const snapshot = await params.db.asTenant(
    { tenantId: params.session.tenantId, userId: params.session.userId, actor: 'MEMBER', readOnly: true },
    async (tx) => {
      await readMemberTenantState(tx)
      const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'page.edit', 'read') AS allowed`)
      if (!perm.rows[0]?.allowed) {
        throw new AppError('forbidden', '当前成员没有读取发布版本快照的权限')
      }

      const relRes = await tx.query<{
        id: string
        site_id: string
        settings_snapshot: unknown
        spec_version_id: string | null
        slug: string
        legal_name: string
        industry_pack: string | null
        trust_level: string
        site_status: string
      }>(
        `SELECT r.id, r.site_id, r.settings_snapshot, r.spec_version_id,
                t.slug, t.legal_name, t.industry_pack, t.trust_level, t.site_status
           FROM site_release r
           JOIN site s ON s.tenant_id = r.tenant_id AND s.id = r.site_id
           JOIN tenant t ON t.id = r.tenant_id
          WHERE r.tenant_id = app_tenant_id() AND r.id = $1::uuid`,
        [params.releaseId],
      )
      const rel = relRes.rows[0]
      if (!rel) {
        throw new AppError('not_found', '发布版本不存在')
      }

      const releasePagesRes = await tx.query<{
        page_id: string
        route: string
        page_type: string
        data: { schemaVersion?: number; locales?: Record<string, PageData> }
      }>(
        `SELECT rp.page_id, rp.route, rp.page_type, pv.data
           FROM release_page rp
           JOIN page_version pv ON pv.tenant_id = rp.tenant_id AND pv.page_id = rp.page_id AND pv.id = rp.page_version_id
          WHERE rp.tenant_id = app_tenant_id() AND rp.release_id = $1::uuid
          ORDER BY rp.route ASC`,
        [params.releaseId],
      )

      let legacySpec: Record<string, unknown> | null = null
      if (rel.spec_version_id) {
        const specRes = await tx.query<{ spec: Record<string, unknown> }>(
          `SELECT spec FROM site_spec_version WHERE tenant_id = app_tenant_id() AND id = $1::uuid`,
          [rel.spec_version_id],
        )
        legacySpec = specRes.rows[0]?.spec ?? null
      }

      const assetRows = (
        await tx.query<{ id: string; storage_key: string; sha256: string }>(`SELECT id, storage_key, sha256 FROM asset WHERE tenant_id = app_tenant_id()`)
      ).rows

      return { rel, releasePages: releasePagesRes.rows, legacySpec, assetRows }
    },
  )

  const { rel, releasePages, legacySpec, assetRows } = snapshot
  const frozenInquiryForm = extractPersistedInquiryFormFromSiteSettings(rel.settings_snapshot) ?? extractPersistedInquiryFormFromSiteSettings(legacySpec)

  const pages: SitePageInput[] = []
  for (const rp of releasePages) {
    if (!(PAGE_TYPES as readonly string[]).includes(rp.page_type)) continue
    const pageType = rp.page_type as PageType
    if (!isValidRoute(rp.route, pageType)) continue
    const docLocales: Partial<Record<SiteLocale, PageData>> = {}
    for (const [loc, doc] of Object.entries(rp.data?.locales ?? {})) {
      if (isSiteLocale(loc) && doc) {
        docLocales[loc] = normalizePageDocForCompile(doc)
      }
    }
    pages.push({
      id: rp.page_id,
      type: pageType,
      route: rp.route,
      document: {
        schemaVersion: SITESPEC_SCHEMA_VERSION,
        locales: docLocales,
      },
    })
  }

  const parsedFrozenSettings = siteSettingsSchema.safeParse(stripExtensionKeysFromSiteSettings(rel.settings_snapshot))
  if (!parsedFrozenSettings.success) {
    throw new AppError('validation_failed', '历史发布版本快照缺少有效的 settings_snapshot')
  }
  const settings: SiteSettings = parsedFrozenSettings.data
  const industry = parseIndustry(rel.industry_pack) ?? 'lighting'
  const selectedTheme = getBuiltinThemeById(settings.theme.id) ?? ALL_BUILTIN_THEMES.find((t) => t.industry === industry) ?? ALL_BUILTIN_THEMES[0]
  if (!selectedTheme) {
    throw new AppError('internal', '未找到可用的内置主题')
  }

  const assets = new Map<string, RenderAssetMeta>()
  for (const a of assetRows) {
    assets.set(a.id, {
      id: a.id,
      publicPath: a.storage_key.startsWith('/') ? a.storage_key : `/${a.storage_key}`,
      width: 1200,
      height: 900,
      altText: rel.legal_name,
      contentSha256: a.sha256,
    })
  }

  const siteSpec = { settings, pages }
  const repos = createPgDatabaseRepositories(params.db)
  const confirmedFacts = await loadConfirmedFactsForSiteSpec({
    repos,
    session: params.session,
    siteSpec,
  })

  const artifact = compileStaticSiteRelease(
    {
      tenantId: params.session.tenantId,
      releaseId: rel.id,
      baseUrl: params.baseUrl ?? `https://${rel.slug}.sites.platform.local`,
      trustLevel: asTrustLevel(rel.trust_level),
      servingState: asServingState(rel.site_status),
      today: params.today ?? new Date().toISOString().slice(0, 10),
      site: siteSpec,
      theme: selectedTheme,
      confirmedFacts,
      assets,
      ...(frozenInquiryForm ? { inquiryForm: toCompileInquiryFormSettings(frozenInquiryForm) } : {}),
    },
    FULL_BLOCK_REGISTRY,
  )

  return {
    artifact,
    releaseId: rel.id,
    siteId: rel.site_id,
    configured: frozenInquiryForm !== null,
  }
}
