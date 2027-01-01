// C3 无头可视化编辑器状态与命令引擎契约（覆盖 C3-01..15 及裁定 R-111/R-112，不触碰 apps/admin 前端画布）。

import type { AuditSink, FactRecord, SiteLocale, TenantContext } from '@platform/core'
import type { SignupIndustry } from '@platform/core/industries'
import type { OutputIssue } from '@platform/guards'
import type { CompiledReleaseArtifact, RenderAssetMeta } from '@platform/renderer'
import type { ComponentData, PageData, PageType, SiteSettings, ThemeOverrides } from '@platform/sitespec'

export type EditorViewportMode = 'DESKTOP' | 'TABLET' | 'MOBILE_SIMPLIFIED'

export type EditorAssetOrigin = 'MERCHANT_UPLOAD' | 'STOCK_LICENSED' | 'AI_GENERATED'

export type EditorAssetSlotKind = 'REAL_PRODUCT_PHOTO' | 'DECORATIVE_BANNER' | 'GENERAL_MEDIA'

export interface EditorAssetDescriptor {
  readonly assetId: string
  readonly origin: EditorAssetOrigin
  readonly publicPath: string
  readonly width: number
  readonly height: number
  readonly altText: string
  readonly contentSha256: string
}

export interface EditorBlockFieldBinding {
  readonly blockId: string
  readonly propKey: string
  readonly factId: string
}

export interface EditorPageRecord {
  readonly pageId: string
  readonly tenantId: string
  readonly pageType: PageType
  readonly route: string
  readonly status: 'DRAFT' | 'PUBLISHED'
  /** R-111：R1 不提供物理删除已发布页面；仅未发布草稿允许归档移除 */
  readonly hasEverPublished: boolean
  readonly draftVersion: number
  readonly updatedAtIso: string
  readonly updatedByUserId: string
  readonly locales: Readonly<Partial<Record<SiteLocale, PageData>>>
  /** C3-15：源语言改动后，对应目标语言标记为 stale（译文过期） */
  readonly staleLocales: readonly SiteLocale[]
  /** C3-03：绑定事实账本的字段集合，接口层直接改值一律拒绝 */
  readonly factBindings: readonly EditorBlockFieldBinding[]
  /** C3-05：必需区块锁集合（禁止删除与复制） */
  readonly requiredBlockIds: readonly string[]
}

export interface PageEditLockState {
  readonly tenantId: string
  readonly pageId: string
  readonly lockedByUserId: string
  readonly lockedByDisplayName: string
  readonly acquiredAtIso: string
  readonly expiresAtIso: string
}

export type EditorCommand =
  | {
      readonly kind: 'INSERT_BLOCK'
      readonly locale: SiteLocale
      readonly index: number
      readonly block: ComponentData
      readonly required?: boolean
    }
  | {
      readonly kind: 'REORDER_BLOCK_DRAG'
      readonly locale: SiteLocale
      readonly fromIndex: number
      readonly toIndex: number
    }
  | {
      readonly kind: 'MOVE_BLOCK_STEP'
      readonly locale: SiteLocale
      readonly blockId: string
      readonly direction: 'UP' | 'DOWN'
    }
  | {
      readonly kind: 'TOGGLE_BLOCK_HIDDEN'
      readonly locale: SiteLocale
      readonly blockId: string
      readonly hidden: boolean
    }
  | {
      readonly kind: 'UPDATE_TEXT_FIELD'
      readonly locale: SiteLocale
      readonly blockId: string
      readonly propKey: string
      readonly nextValue: string
    }
  | {
      readonly kind: 'SELECT_ASSET_FOR_SLOT'
      readonly locale: SiteLocale
      readonly blockId: string
      readonly propKey: string
      readonly slotKind: EditorAssetSlotKind
      readonly asset: EditorAssetDescriptor
    }
  | {
      readonly kind: 'DELETE_BLOCK'
      readonly locale: SiteLocale
      readonly blockId: string
    }
  | {
      readonly kind: 'DUPLICATE_BLOCK'
      readonly locale: SiteLocale
      readonly blockId: string
      readonly newBlockId: string
    }

export interface PageVersionSnapshot {
  readonly version: number
  readonly savedAtIso: string
  readonly savedByUserId: string
  readonly summaryZh: string
  readonly summaryEn: string
  readonly locales: Readonly<Partial<Record<SiteLocale, PageData>>>
}

export interface VersionDiffSummary {
  readonly fromVersion: number
  readonly toVersion: number
  readonly addedBlockIds: readonly string[]
  readonly removedBlockIds: readonly string[]
  readonly modifiedBlockIds: readonly string[]
  readonly humanReadableZh: string
  readonly humanReadableEn: string
}

export interface EditorLintDiagnostic {
  readonly code: 'MISSING_ALT_TEXT' | 'HEADING_LEVEL_SKIPPED' | 'INSUFFICIENT_CONTRAST' | 'CLAIM_SCAN_HIT'
  readonly severity: 'WARNING' | 'ERROR'
  readonly blockId?: string
  readonly messageZh: string
  readonly messageEn: string
}

export interface InlineAiPreviewProposal {
  readonly proposalId: string
  readonly tenantId: string
  readonly pageId: string
  readonly locale: SiteLocale
  readonly blockId: string
  readonly propKey: string
  readonly action: 'REWRITE' | 'SHORTEN' | 'TONE_PROFESSIONAL' | 'TRANSLATE'
  readonly originalText: string
  readonly proposedText: string
  readonly meteredTokens: number
  readonly meteredCostMicros: number
  readonly applied: boolean
}

export interface RedirectRule301 {
  readonly fromRoute: string
  readonly toRoute: string
  readonly statusCode: 301
  readonly createdAtIso: string
}

export interface InquiryFormFieldConfig {
  readonly key: string
  readonly labelZh: string
  readonly labelEn: string
  readonly required: boolean
}

export interface InquiryFormSettings {
  readonly fields: readonly InquiryFormFieldConfig[]
  readonly postSubmitMessageZh: string
  readonly postSubmitMessageEn: string
}

export interface PreviewLinkGrant {
  readonly token: string
  readonly tenantId: string
  readonly previewEpoch: number
  readonly expiresAtIso: string
}

export interface EditorEngineDeps {
  readonly audit: AuditSink
  readonly now?: () => Date
  readonly lockTtlMs?: number
  readonly previewSecret?: string
  readonly onMeterAiUsage?: (input: { readonly tenantId: string; readonly userId: string; readonly tokens: number; readonly costMicros: number }) => void
}

export interface VisualEditorEngine {
  // 页面初始化与 C3-10 页面管理（含改路由自动加 301、R-111 禁删已发布页）
  seedSiteSettings(ctx: TenantContext, settings: SiteSettings): void
  getSiteSettings(ctx: TenantContext): SiteSettings
  createPage(
    ctx: TenantContext,
    input: {
      readonly pageId?: string
      readonly pageType: PageType
      readonly route: string
      readonly sourceMode: 'TEMPLATE' | 'BLANK' | 'AI_GENERATED'
      readonly initialData: PageData
      readonly locale?: SiteLocale
      readonly requiredBlockIds?: readonly string[]
      readonly factBindings?: readonly EditorBlockFieldBinding[]
    },
  ): EditorPageRecord
  duplicatePage(ctx: TenantContext, sourcePageId: string, nextRoute: string, nextPageId?: string): EditorPageRecord
  renamePageRoute(
    ctx: TenantContext,
    pageId: string,
    nextRoute: string,
  ): {
    readonly page: EditorPageRecord
    readonly redirectRule: RedirectRule301
  }
  markPagePublished(ctx: TenantContext, pageId: string): EditorPageRecord
  setPageToDraft(ctx: TenantContext, pageId: string): EditorPageRecord
  deleteDraftPage(ctx: TenantContext, pageId: string): void
  listRedirects(ctx: TenantContext): readonly RedirectRule301[]
  getPage(ctx: TenantContext, pageId: string): EditorPageRecord

  // C3-07 页面排他编辑锁（同一页面同一时间仅一人可改，其他人只读并见编辑者身份）
  acquirePageLock(
    ctx: TenantContext,
    input: { readonly pageId: string; readonly displayName: string },
  ):
    | { readonly granted: true; readonly readOnly: false; readonly lock: PageEditLockState }
    | { readonly granted: false; readonly readOnly: true; readonly activeLock: PageEditLockState }
  releasePageLock(ctx: TenantContext, pageId: string): void

  // C3-01..05 & C3-15 桌面拖拽 / 手机简易模式 / 事实绑定防直改 / AI 图禁入实拍位 / 必需区块防删复制 / 译文过期标记
  applyCommand(
    ctx: TenantContext,
    input: {
      readonly pageId: string
      readonly viewportMode: EditorViewportMode
      readonly command: EditorCommand
    },
  ): EditorPageRecord

  unbindFactField(
    ctx: TenantContext,
    input: {
      readonly pageId: string
      readonly locale: SiteLocale
      readonly blockId: string
      readonly propKey: string
      readonly confirmUnbind: boolean
      readonly fallbackPlainText: string
      readonly industry?: SignupIndustry
    },
  ): {
    readonly page: EditorPageRecord
    readonly claimViolations: readonly OutputIssue[]
  }

  // C3-06 自动保存（带乐观并发版本号，冲突提示绝不静默覆盖，断网重连保留 <=2s 增量）
  autosaveDraft(
    ctx: TenantContext,
    input: {
      readonly pageId: string
      readonly expectedVersion: number
      readonly locale: SiteLocale
      readonly pendingData: PageData
      readonly offlineElapsedMs?: number
    },
  ):
    | { readonly saved: true; readonly page: EditorPageRecord }
    | { readonly saved: false; readonly conflict: true; readonly serverVersion: number; readonly diff: VersionDiffSummary }

  // C3-08 撤销、重做、版本历史、人话差异摘要与版本恢复
  undo(ctx: TenantContext, pageId: string): EditorPageRecord
  redo(ctx: TenantContext, pageId: string): EditorPageRecord
  listVersions(ctx: TenantContext, pageId: string): readonly PageVersionSnapshot[]
  diffVersions(ctx: TenantContext, pageId: string, fromVersion: number, toVersion: number, locale?: SiteLocale): VersionDiffSummary
  restoreVersion(ctx: TenantContext, pageId: string, targetVersion: number): EditorPageRecord

  // C3-09 同源渲染器预览与 7 天预览链接 + R-112 preview_epoch 一键全部作废
  createPreviewLink(ctx: TenantContext, ttlDays?: number): PreviewLinkGrant
  revokeAllPreviewLinks(ctx: TenantContext): { readonly nextPreviewEpoch: number }
  renderPreviewByToken(input: {
    readonly token: string
    readonly industry: SignupIndustry
    readonly confirmedFacts?: ReadonlyMap<string, FactRecord>
    readonly assets?: ReadonlyMap<string, RenderAssetMeta>
  }): CompiledReleaseArtifact

  // C3-11 全局主题覆盖 & C3-12 询价表单配置 & C3-13 实时诊断提示 & C3-14 行内 AI 先预览再应用
  updateGlobalThemeOverrides(ctx: TenantContext, overrides: ThemeOverrides): SiteSettings
  configureInquiryForm(ctx: TenantContext, settings: InquiryFormSettings): InquiryFormSettings
  getInquiryFormSettings(ctx: TenantContext): InquiryFormSettings
  getConfiguredInquiryFormSettings?(ctx: TenantContext): InquiryFormSettings | null
  lintPageRealtime(
    ctx: TenantContext,
    input: {
      readonly pageId: string
      readonly locale: SiteLocale
      readonly foregroundHex?: string
      readonly backgroundHex?: string
      readonly industry?: SignupIndustry
    },
  ): readonly EditorLintDiagnostic[]
  proposeInlineAiEdit(
    ctx: TenantContext,
    input: {
      readonly pageId: string
      readonly locale: SiteLocale
      readonly blockId: string
      readonly propKey: string
      readonly action: InlineAiPreviewProposal['action']
      readonly targetLocale?: SiteLocale
    },
  ): InlineAiPreviewProposal
  applyInlineAiProposal(ctx: TenantContext, proposalId: string): EditorPageRecord
}
