// PKG-30 B5 媒体处理与线上引用保护实现（B5-02..05, 08..09）：
// 响应式 6 档（400/800/1600 × webp/avif）焦点裁剪派生、多语 Alt 草稿生成与人工确认、
// 白底抠图规格与禁 AI 源图门禁、AI 场景合成前景主体像素掩码哈希强校验与 C2PA/EU AI Act 标记、
// 视频 HLS/MP4/Poster 与 WEBVTT 多语字幕生成、PUBLISHED 页面素材引用删除拦截。

import { AppError, formatFactValue, isFactUsable, isSiteLocale, type SiteLocale } from '@platform/core'
import type { BrandAndCatalogStudio, ResponsiveImageDerivative, SceneCompositeAssetResult, VideoTranscodeManifest } from './brand-catalog-studio.ts'
import { getOrCreateTenantBucket, requireNonEmptyString } from './store.ts'
import { getOrCreateAssetExtra, getOrCreateStudioTenant, requireNonBuyerActor, requireTenantAsset, type StudioContext, sha256Hex } from './studio-state.ts'

const TARGET_WIDTHS = [400, 800, 1600] as const
const IMAGE_FORMATS = ['webp', 'avif'] as const
const PAGE_STATUSES = ['DRAFT', 'PUBLISHED'] as const

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)))
}

function defaultAltText(locale: SiteLocale, merchantUpload: boolean): string {
  if (locale === 'zh-CN' || locale === 'zh-TW') {
    if (merchantUpload) return '工业产品实拍图'
    return locale === 'zh-TW' ? '產品圖像' : '产品图片'
  }
  return locale === 'de' ? 'Industrielle Produktansicht' : 'Industrial product image'
}

function formatVttTimestamp(seconds: number): string {
  const totalMs = Math.max(0, Math.round(seconds * 1000))
  const hours = Math.floor(totalMs / 3_600_000)
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000)
  const secs = Math.floor((totalMs % 60_000) / 1000)
  const ms = totalMs % 1000
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(ms).padStart(3, '0')}`
}

export function createMediaStudioHandlers(
  ctx: StudioContext,
): Pick<
  BrandAndCatalogStudio,
  | 'buildResponsiveImageDerivatives'
  | 'generateMultilingualAltDrafts'
  | 'confirmAssetAltText'
  | 'createWhiteBgCutoutSpec'
  | 'composeAiProductScene'
  | 'buildVideoTranscodeAndSubtitles'
  | 'bindAssetToPage'
  | 'unbindAssetFromPage'
  | 'deleteAssetSafely'
> {
  const buildResponsiveImageDerivatives: BrandAndCatalogStudio['buildResponsiveImageDerivatives'] = (input) => {
    const asset = requireTenantAsset(ctx, input.tenantId, input.assetId)
    const fx = input.focalPoint?.fx ?? 0.5
    const fy = input.focalPoint?.fy ?? 0.5
    if (!Number.isFinite(fx) || fx < 0 || fx > 1 || !Number.isFinite(fy) || fy < 0 || fy > 1) {
      throw new AppError('invalid_input', 'focalPoint fx and fy must be within [0, 1]')
    }

    const srcW = asset.width
    const srcH = asset.height
    const focusX = fx * srcW
    const focusY = fy * srcH

    const computeFocalCrop = (
      targetW: 400 | 800 | 1600,
    ): {
      readonly cropBox: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
      readonly targetHeight: number
    } => {
      if (targetW === 400) {
        const side = Math.max(1, Math.min(srcW, srcH))
        const x = clampInt(focusX - side / 2, 0, srcW - side)
        const y = clampInt(focusY - side / 2, 0, srcH - side)
        return { cropBox: { x, y, width: side, height: side }, targetHeight: 400 }
      }
      if (targetW === 800) {
        const desiredAspect = srcW >= srcH ? 4 / 3 : 3 / 4
        let cropW = srcW
        let cropH = Math.round(srcW / desiredAspect)
        if (cropH > srcH) {
          cropH = srcH
          cropW = Math.round(srcH * desiredAspect)
        }
        cropW = Math.max(1, Math.min(srcW, cropW))
        cropH = Math.max(1, Math.min(srcH, cropH))
        const x = clampInt(focusX - cropW / 2, 0, srcW - cropW)
        const y = clampInt(focusY - cropH / 2, 0, srcH - cropH)
        const targetHeight = Math.max(1, Math.round((800 * cropH) / cropW))
        return { cropBox: { x, y, width: cropW, height: cropH }, targetHeight }
      }
      const targetHeight = Math.max(1, Math.round((1600 * srcH) / srcW))
      return { cropBox: { x: 0, y: 0, width: srcW, height: srcH }, targetHeight }
    }

    const derivatives: ResponsiveImageDerivative[] = []
    const encodedTenant = encodeURIComponent(asset.tenantId)
    const encodedAsset = encodeURIComponent(asset.id)

    for (const targetWidth of TARGET_WIDTHS) {
      const { cropBox, targetHeight } = computeFocalCrop(targetWidth)
      for (const format of IMAGE_FORMATS) {
        derivatives.push({
          format,
          targetWidth,
          targetHeight,
          cropBox,
          publicPath: `/media/${encodedTenant}/${encodedAsset}/w${targetWidth}.${format}`,
        })
      }
    }

    return derivatives
  }

  const generateMultilingualAltDrafts: BrandAndCatalogStudio['generateMultilingualAltDrafts'] = (input) => {
    const asset = requireTenantAsset(ctx, input.tenantId, input.assetId)
    const todayIso = ctx.now().toISOString().slice(0, 10)
    const usableFacts = input.confirmedFacts.filter((fact) => isFactUsable({ status: fact.status, valid_until: fact.validUntil }, todayIso))

    const studioBucket = getOrCreateStudioTenant(ctx, asset.tenantId)
    const assetExtra = getOrCreateAssetExtra(studioBucket, asset.id)
    const result: Partial<Record<SiteLocale, { readonly altText: string; readonly confirmed: boolean }>> = {}

    for (const locale of input.locales) {
      if (!isSiteLocale(locale)) {
        throw new AppError('invalid_input', `Unsupported locale for alt draft: ${String(locale)}`)
      }
      // Regeneration refreshes drafts only. The merchant owns a confirmed locale's wording.
      const existing = assetExtra.altTexts[locale]
      if (existing?.confirmed) {
        result[locale] = { ...existing }
        continue
      }
      const parts = usableFacts.map((f) => formatFactValue(f.value, locale))
      const altText = parts.length > 0 ? parts.join(' — ') : defaultAltText(locale, asset.origin === 'MERCHANT')
      const draft = { altText, confirmed: false }
      assetExtra.altTexts[locale] = draft
      result[locale] = { ...draft }
    }

    return result
  }

  const confirmAssetAltText: BrandAndCatalogStudio['confirmAssetAltText'] = (tenantId, assetId, locale, finalAltText) => {
    const asset = requireTenantAsset(ctx, tenantId, assetId)
    if (!isSiteLocale(locale)) {
      throw new AppError('invalid_input', `Invalid locale: ${String(locale)}`)
    }
    const text = requireNonEmptyString(finalAltText, 'finalAltText')
    const studioBucket = getOrCreateStudioTenant(ctx, asset.tenantId)
    const assetExtra = getOrCreateAssetExtra(studioBucket, asset.id)
    assetExtra.altTexts[locale] = { altText: text, confirmed: true }
  }

  const createWhiteBgCutoutSpec: BrandAndCatalogStudio['createWhiteBgCutoutSpec'] = (input) => {
    const sourceAsset = requireTenantAsset(ctx, input.tenantId, input.sourceAssetId)
    if (sourceAsset.origin === 'AI') {
      throw new AppError('gate_blocked', 'AI-generated image cannot be used as source for authentic white-background product cutout')
    }
    const brightnessDeltaPct = input.brightnessDeltaPct ?? 0
    if (!Number.isFinite(brightnessDeltaPct) || Math.abs(brightnessDeltaPct) > 25) {
      throw new AppError('validation_failed', 'brightnessDeltaPct must be within [-25, 25] to avoid distorting product appearance')
    }

    const cutoutSha = sha256Hex(`white-bg-cutout:${sourceAsset.sha256}:${brightnessDeltaPct}`)
    const cutoutAsset = ctx.deps.catalogFacts.registerAsset({
      tenantId: sourceAsset.tenantId,
      sha256: cutoutSha,
      width: sourceAsset.width,
      height: sourceAsset.height,
      origin: sourceAsset.origin,
      hasThirdPartyWatermark: sourceAsset.hasThirdPartyWatermark,
      dataLevel: sourceAsset.dataLevel,
    })

    return {
      cutoutAsset,
      backgroundHex: '#ffffff',
      brightnessDeltaPct,
    }
  }

  const composeAiProductScene: BrandAndCatalogStudio['composeAiProductScene'] = (input) => {
    const cutoutAsset = requireTenantAsset(ctx, input.tenantId, input.sourceCutoutAssetId)
    if (cutoutAsset.origin !== 'MERCHANT') {
      throw new AppError('gate_blocked', 'Scene composition requires a merchant-uploaded product photo')
    }
    const fgMask = requireNonEmptyString(input.foregroundCutoutMaskSha256, 'foregroundCutoutMaskSha256')
    const compMask = requireNonEmptyString(input.compositedForegroundMaskSha256, 'compositedForegroundMaskSha256')
    const prompt = requireNonEmptyString(input.backgroundPrompt, 'backgroundPrompt')

    if (fgMask !== compMask) {
      throw new AppError('gate_blocked', 'AI scene composition rejected: foreground subject mask SHA-256 was altered')
    }

    const compositeSha = sha256Hex(`ai-scene-composite:${cutoutAsset.sha256}:${fgMask}:${prompt}`)
    const compositeAsset = ctx.deps.catalogFacts.registerAsset({
      tenantId: cutoutAsset.tenantId,
      sha256: compositeSha,
      width: cutoutAsset.width,
      height: cutoutAsset.height,
      origin: 'AI',
      hasThirdPartyWatermark: false,
      dataLevel: cutoutAsset.dataLevel,
    })

    const result: SceneCompositeAssetResult = {
      compositeAsset,
      c2paSyntheticTag: true,
      euAiActDisclosureRequired: true,
      subjectPixelsUnchanged: true,
    }
    return result
  }

  const buildVideoTranscodeAndSubtitles: BrandAndCatalogStudio['buildVideoTranscodeAndSubtitles'] = (input) => {
    const asset = requireTenantAsset(ctx, input.tenantId, input.assetId)
    if (!Number.isFinite(input.durationSec) || input.durationSec <= 0) {
      throw new AppError('invalid_input', 'durationSec must be a positive number')
    }

    const localeSet = new Set<string>()
    for (const seg of input.transcriptSegments) {
      if (!Number.isFinite(seg.startSec) || !Number.isFinite(seg.endSec) || seg.startSec < 0 || seg.endSec <= seg.startSec) {
        throw new AppError('invalid_input', 'Invalid transcript segment timestamps')
      }
      for (const locale of Object.keys(seg.texts)) {
        localeSet.add(locale)
      }
    }

    // WebVTT 要求字幕按开始时间排列；稳定排序保留同时开始的字幕顺序，不改动原始转录。
    const orderedSegments = input.transcriptSegments.toSorted((a, b) => a.startSec - b.startSec)
    const subtitleTracksVtt: Record<string, string> = {}
    for (const locale of localeSet) {
      const cues: string[] = ['WEBVTT', '']
      let cueIndex = 1
      for (const seg of orderedSegments) {
        const text = seg.texts[locale]
        if (text === undefined || text.trim().length === 0) continue
        cues.push(String(cueIndex))
        cues.push(`${formatVttTimestamp(seg.startSec)} --> ${formatVttTimestamp(seg.endSec)}`)
        cues.push(text.trim())
        cues.push('')
        cueIndex += 1
      }
      subtitleTracksVtt[locale] = cues.join('\n')
    }

    const encodedTenant = encodeURIComponent(asset.tenantId)
    const encodedAsset = encodeURIComponent(asset.id)
    const manifest: VideoTranscodeManifest = {
      assetId: asset.id,
      hlsPlaylistPath: `/media/${encodedTenant}/${encodedAsset}/master.m3u8`,
      mp4Fallback720pPath: `/media/${encodedTenant}/${encodedAsset}/fallback-720p.mp4`,
      posterWebpPath: `/media/${encodedTenant}/${encodedAsset}/poster.webp`,
      subtitleTracksVtt,
    }
    return manifest
  }

  const bindAssetToPage: BrandAndCatalogStudio['bindAssetToPage'] = (input) => {
    const asset = requireTenantAsset(ctx, input.tenantId, input.assetId)
    const pageId = requireNonEmptyString(input.pageId, 'pageId')
    if (!PAGE_STATUSES.includes(input.pageStatus)) {
      throw new AppError('invalid_input', `Invalid pageStatus: ${String(input.pageStatus)}`)
    }
    const studioBucket = getOrCreateStudioTenant(ctx, asset.tenantId)
    const assetExtra = getOrCreateAssetExtra(studioBucket, asset.id)
    assetExtra.pageBindings.set(pageId, input.pageStatus)
  }

  const unbindAssetFromPage: BrandAndCatalogStudio['unbindAssetFromPage'] = (input) => {
    const asset = requireTenantAsset(ctx, input.tenantId, input.assetId)
    const pageId = requireNonEmptyString(input.pageId, 'pageId')
    const studioBucket = getOrCreateStudioTenant(ctx, asset.tenantId)
    const assetExtra = getOrCreateAssetExtra(studioBucket, asset.id)
    assetExtra.pageBindings.delete(pageId)
  }

  const deleteAssetSafely: BrandAndCatalogStudio['deleteAssetSafely'] = async (tenantId, actor, assetId) => {
    const validActor = requireNonBuyerActor(actor, 'deleteAssetSafely')
    const asset = requireTenantAsset(ctx, tenantId, assetId)
    const studioBucket = getOrCreateStudioTenant(ctx, asset.tenantId)
    const coreBucket = getOrCreateTenantBucket(ctx.store, asset.tenantId)
    const assetExtra = getOrCreateAssetExtra(studioBucket, asset.id)

    const publishedPages: string[] = []
    for (const [pageId, status] of assetExtra.pageBindings.entries()) {
      if (status === 'PUBLISHED') {
        publishedPages.push(pageId)
      }
    }
    if (publishedPages.length > 0) {
      throw new AppError('conflict', `Cannot delete asset ${asset.id} referenced by PUBLISHED pages: ${publishedPages.join(', ')}`, {
        publishedPages,
      })
    }

    for (const prod of coreBucket.productsById.values()) {
      if (prod.status === 'ACTIVE' && prod.primaryAssetId === asset.id) {
        throw new AppError('conflict', `Cannot delete asset ${asset.id} used as primary image of ACTIVE product ${prod.id}`)
      }
    }

    coreBucket.assetsById.delete(asset.id)
    coreBucket.assetIdBySha256.delete(asset.sha256)
    studioBucket.assetExtrasById.delete(asset.id)
    for (const photos of Object.values(studioBucket.factoryGallery)) {
      const index = photos.indexOf(asset.id)
      if (index !== -1) photos.splice(index, 1)
    }

    await ctx.deps.audit.record({
      tenantId: asset.tenantId,
      actor: validActor,
      action: 'media.asset.delete',
      targetType: 'media_asset',
      targetId: asset.id,
    })

    return { deleted: true }
  }

  return {
    buildResponsiveImageDerivatives,
    generateMultilingualAltDrafts,
    confirmAssetAltText,
    createWhiteBgCutoutSpec,
    composeAiProductScene,
    buildVideoTranscodeAndSubtitles,
    bindAssetToPage,
    unbindAssetFromPage,
    deleteAssetSafely,
  }
}
