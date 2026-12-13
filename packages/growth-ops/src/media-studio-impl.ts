// PKG-37 子模块：F1-04/05 社媒权限与健康检查 + F4-01..05,10 四比例图文卡片 SVG、轮播帖、15-30s 视频清单与正版音乐守卫 + G2/G3/G4 漏斗诊断、支柱回写、跨平台报告与多语定时周报。

import { type AdminLocale, AppError } from '@platform/core'
import type { SocialGatePlatform } from '@platform/guards'
import type {
  CardAspectRatio,
  MediaStudioAndOpsPanoramaSuite,
  ProgrammaticSocialCard,
  SlideshowVideoTimeline,
  SocialReportStat,
  VideoGenerationProviderAdapter,
} from './media-studio-and-ops-panorama.ts'

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000
const RATE_LIMIT_429_WARNING_THRESHOLD = 3
const HIGH_BOUNCE_THRESHOLD_BPS = 7000
const HIGH_FORM_ABANDONMENT_BPS = 6000
const TOTAL_WEIGHT_BPS = 10_000

const CARD_DIMENSIONS: Readonly<Record<CardAspectRatio, { readonly widthPx: number; readonly heightPx: number }>> = {
  '1:1': { widthPx: 1080, heightPx: 1080 },
  '4:5': { widthPx: 1080, heightPx: 1350 },
  '16:9': { widthPx: 1920, heightPx: 1080 },
  '9:16': { widthPx: 1080, heightPx: 1920 },
}

/** F4-05 平台预审正版免版税商用背景音乐白名单曲库 */
const PLATFORM_ROYALTY_FREE_MUSIC_TRACKS: ReadonlySet<string> = new Set([
  'royalty-free-b2b-ambient-01',
  'royalty-free-b2b-ambient-02',
  'royalty-free-corporate-tech-01',
  'royalty-free-industrial-craft-01',
  'royalty-free-minimal-piano-01',
  'royalty-free-upbeat-showcase-01',
])

/** G3-05 外链或归因指标受平台接口/产品形态限制时的诚实缺口说明 */
const PLATFORM_API_METRIC_GAP_NOTES: Readonly<Partial<Record<SocialGatePlatform, string>>> = {
  tiktok: 'TikTok 单帖正文不支持可点击外链（仅主页 Bio 链接可跳转），API 无法直接回传单帖外链点击，归因以带 UTM 落地页会话为准。',
  x: 'X 基础 API 层级限制细粒度外链点击与曝光拉取，站外点击统计存在接口缺口，以独立站实际 UTM 到站数据为准。',
  instagram: 'Instagram 图文帖正文不支持可点击外链（依赖主页 Bio 或快拍链接贴纸），单帖外链点击存在平台形态缺口。',
}

function escapeXml(raw: string): string {
  return raw.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

function sanitizeHexColor(hex: string): string {
  const trimmed = hex.trim()
  return /^#[0-9A-Fa-f]{3,8}$/.test(trimmed) ? trimmed : '#0F4C81'
}

export type MediaStudioAnalyticsPick = Pick<
  MediaStudioAndOpsPanoramaSuite,
  | 'evaluateSocialAccountHealth'
  | 'renderProgrammaticSocialCards'
  | 'assembleCarouselPost'
  | 'buildSlideshowVideoTimeline'
  | 'setVideoGenerationProvider'
  | 'generateShortClipViaAdapter'
  | 'diagnoseFunnelDropoff'
  | 'rebalanceNextWeekPillarsFromPerformance'
  | 'buildCrossPlatformSocialReport'
  | 'formatScheduledWeeklyDigestDelivery'
>

export function createMediaStudioAnalyticsPart(): MediaStudioAnalyticsPick {
  let videoProvider: VideoGenerationProviderAdapter | null = null

  return {
    evaluateSocialAccountHealth(input) {
      const expMs = Date.parse(input.tokenExpiresAtIso)
      const nowMs = Date.parse(input.nowIso)
      if (Number.isNaN(expMs) || Number.isNaN(nowMs)) {
        throw new AppError('invalid_input', 'tokenExpiresAtIso and nowIso must be valid ISO-8601 timestamps')
      }

      const granted = new Set(input.grantedScopes)
      const missingScopes = input.requiredScopes.filter((scope) => !granted.has(scope))
      const remMs = expMs - nowMs
      const isExpired = remMs <= 0
      const tokenExpiringSoon = remMs < SEVEN_DAYS_MS
      const rateLimitedWarning = input.recent429Count >= RATE_LIMIT_429_WARNING_THRESHOLD
      const publishReady = missingScopes.length === 0 && !isExpired

      return {
        publishReady,
        missingScopes,
        tokenExpiringSoon,
        rateLimitedWarning,
      }
    },

    renderProgrammaticSocialCards(input): readonly ProgrammaticSocialCard[] {
      const safeHeadline = escapeXml(input.headline)
      const safeSpec = escapeXml(input.specHighlight)
      const safeBrand = escapeXml(input.brandName)
      const safePrimary = sanitizeHexColor(input.primaryHex)

      return input.ratios.map((ratio) => {
        const dims = CARD_DIMENSIONS[ratio]
        if (!dims) {
          throw new AppError('invalid_input', `unsupported card aspect ratio: ${String(ratio)}`)
        }
        const { widthPx, heightPx } = dims
        const padX = Math.round(widthPx * 0.08)
        const brandY = Math.round(heightPx * 0.14)
        const headlineY = Math.round(heightPx * 0.48)
        const specY = Math.round(heightPx * 0.72)

        const svgMarkup = [
          `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}" viewBox="0 0 ${widthPx} ${heightPx}" role="img" aria-label="${safeHeadline}">`,
          `  <rect width="${widthPx}" height="${heightPx}" fill="${safePrimary}" />`,
          `  <text x="${padX}" y="${brandY}" fill="#FFFFFF" font-family="system-ui, sans-serif" font-size="36" font-weight="600">${safeBrand}</text>`,
          `  <text x="${padX}" y="${headlineY}" fill="#FFFFFF" font-family="system-ui, sans-serif" font-size="56" font-weight="700">${safeHeadline}</text>`,
          `  <text x="${padX}" y="${specY}" fill="#E2E8F0" font-family="system-ui, sans-serif" font-size="40" font-weight="500">${safeSpec}</text>`,
          '</svg>',
        ].join('\n')

        return {
          ratio,
          widthPx,
          heightPx,
          svgMarkup,
        }
      })
    },

    assembleCarouselPost(input) {
      const count = input.slideAssetIds.length
      if (count < 2 || count > 10) {
        throw new AppError('validation_failed', `carousel post requires between 2 and 10 slides, received ${count}`)
      }
      if (input.captions.length !== count) {
        throw new AppError('invalid_input', 'carousel captions length must match slideAssetIds length')
      }

      const slides = input.slideAssetIds.map((assetId, idx) => {
        const trimmedAsset = assetId.trim()
        if (!trimmedAsset) {
          throw new AppError('invalid_input', `carousel slide at index ${idx} requires a non-empty assetId`)
        }
        return {
          assetId: trimmedAsset,
          caption: input.captions[idx] ?? '',
        }
      })

      return {
        slideCount: slides.length,
        slides,
      }
    },

    buildSlideshowVideoTimeline(input): SlideshowVideoTimeline {
      if (!Number.isFinite(input.durationSec) || input.durationSec < 15 || input.durationSec > 30) {
        throw new AppError('validation_failed', `slideshow video durationSec must be within 15..30 seconds, got ${input.durationSec}`)
      }
      if (input.slideAssetIds.length === 0 || input.slideAssetIds.length !== input.captions.length) {
        throw new AppError('invalid_input', 'slideshow video requires non-empty matching slideAssetIds and captions')
      }
      if (!PLATFORM_ROYALTY_FREE_MUSIC_TRACKS.has(input.selectedMusicTrackId)) {
        throw new AppError('gate_blocked', `music track "${input.selectedMusicTrackId}" is not in the verified platform royalty-free music library`)
      }

      const sceneCount = input.slideAssetIds.length
      const scenes = input.slideAssetIds.map((assetId, index) => {
        const startSec = index === 0 ? 0 : Number(((input.durationSec * index) / sceneCount).toFixed(4))
        const endSec = index === sceneCount - 1 ? input.durationSec : Number(((input.durationSec * (index + 1)) / sceneCount).toFixed(4))
        return {
          index,
          assetId,
          startSec,
          endSec,
          caption: input.captions[index] ?? '',
        }
      })

      return {
        durationSec: input.durationSec,
        ratio: input.ratio,
        trackLicenseVerified: true,
        trackId: input.selectedMusicTrackId,
        scenes,
      }
    },

    setVideoGenerationProvider(adapter: VideoGenerationProviderAdapter): void {
      videoProvider = adapter
    },

    async generateShortClipViaAdapter(input) {
      if (!videoProvider) {
        throw new AppError('precondition_failed', 'no video generation provider adapter configured')
      }
      if (!input.prompt.trim() || !Number.isFinite(input.durationSec) || input.durationSec <= 0) {
        throw new AppError('invalid_input', 'short clip generation requires a non-empty prompt and positive durationSec')
      }

      const activeProvider = videoProvider
      const job = await activeProvider.renderVideoJob({
        prompt: input.prompt,
        durationSec: input.durationSec,
      })

      return {
        providerCode: activeProvider.providerCode,
        externalJobId: job.externalJobId,
        outputUrl: job.outputUrl,
      }
    },

    diagnoseFunnelDropoff(input) {
      const findings: {
        readonly kind: 'HIGH_BOUNCE_PAGE' | 'FORM_ABANDONMENT_SPIKE'
        readonly target: string
        readonly suggestionZh: string
      }[] = []

      for (const [pagePath, bounceBps] of Object.entries(input.pageBounceRatesBps)) {
        if (bounceBps >= HIGH_BOUNCE_THRESHOLD_BPS) {
          const pct = (bounceBps / 100).toFixed(1)
          findings.push({
            kind: 'HIGH_BOUNCE_PAGE',
            target: pagePath,
            suggestionZh: `落地页 ${pagePath} 跳出率达 ${pct}%，建议在首屏直接展示核心规格参数、MOQ 与认证徽章，并固定快速询盘入口。`,
          })
        }
      }

      if (input.formStarts > 0) {
        const clampedSubmits = Math.min(input.formStarts, Math.max(0, input.formSubmits))
        const abandonmentBps = Math.round(((input.formStarts - clampedSubmits) / input.formStarts) * TOTAL_WEIGHT_BPS)
        if (abandonmentBps >= HIGH_FORM_ABANDONMENT_BPS) {
          const pct = (abandonmentBps / 100).toFixed(1)
          findings.push({
            kind: 'FORM_ABANDONMENT_SPIKE',
            target: 'INQUIRY_FORM',
            suggestionZh: `询盘表单放弃率达 ${pct}%（开启 ${input.formStarts} 次仅提交 ${clampedSubmits} 次），建议精简非必填字段并提供一键 WhatsApp 询价分流。`,
          })
        }
      }

      return findings
    },

    rebalanceNextWeekPillarsFromPerformance(input): Readonly<Record<string, number>> {
      const pillars = Object.keys(input.baseWeightsBps)
      if (pillars.length === 0) {
        return {}
      }

      const rawBaseSum = pillars.reduce((sum, key) => sum + Math.max(1, input.baseWeightsBps[key] ?? 0), 0)
      const totalInquiries = pillars.reduce((sum, key) => sum + Math.max(0, input.inquiriesByPillar[key] ?? 0), 0)

      const exactScores = pillars.map((key) => {
        const normalizedBase = (Math.max(1, input.baseWeightsBps[key] ?? 0) / rawBaseSum) * TOTAL_WEIGHT_BPS
        if (totalInquiries === 0) {
          return { key, exact: normalizedBase }
        }
        const inquiryShare = (Math.max(0, input.inquiriesByPillar[key] ?? 0) / totalInquiries) * TOTAL_WEIGHT_BPS
        return {
          key,
          exact: normalizedBase * 0.5 + inquiryShare * 0.5,
        }
      })

      const floored = exactScores.map((item) => {
        const integerPart = Math.max(1, Math.floor(item.exact))
        return {
          key: item.key,
          weight: integerPart,
          remainder: item.exact - integerPart,
        }
      })

      let currentSum = floored.reduce((sum, item) => sum + item.weight, 0)
      const sortedByRemainder = [...floored].sort((a, b) => b.remainder - a.remainder)

      let cursor = 0
      while (currentSum < TOTAL_WEIGHT_BPS && sortedByRemainder.length > 0) {
        const target = sortedByRemainder[cursor % sortedByRemainder.length]
        if (target) {
          target.weight += 1
          currentSum += 1
        }
        cursor += 1
      }

      while (currentSum > TOTAL_WEIGHT_BPS) {
        const reducible = sortedByRemainder.find((item) => item.weight > 1)
        if (!reducible) break
        reducible.weight -= 1
        currentSum -= 1
      }

      const out: Record<string, number> = {}
      for (const item of floored) {
        out[item.key] = item.weight
      }
      return out
    },

    buildCrossPlatformSocialReport<Clicks extends number | null>(input: { readonly stats: readonly SocialReportStat<Clicks>[] }) {
      const rows = input.stats.map((row) => {
        const platformNote = PLATFORM_API_METRIC_GAP_NOTES[row.platform] ?? null
        const apiMetricGapNote = row.clicks === null ? [platformNote, '平台未提供点击数。'].filter(Boolean).join(' ') : platformNote
        return { platform: row.platform, posts: row.posts, clicks: row.clicks, inquiries: row.inquiries, apiMetricGapNote }
      })
      return { rows }
    },

    formatScheduledWeeklyDigestDelivery(input): {
      readonly to: string
      readonly locale: AdminLocale
      readonly subject: string
      readonly bodyText: string
    } {
      const to = input.memberEmail.trim()
      if (!to) {
        throw new AppError('invalid_input', 'memberEmail must be non-empty')
      }

      if (input.preferredLocale === 'zh-CN') {
        return {
          to,
          locale: 'zh-CN',
          subject: `【经营周报】本周独立站访问 ${input.visits} 次，新增询盘 ${input.inquiries} 条`,
          bodyText: `租户 ${input.tenantId} 本周经营汇总：独立站累计访问 ${input.visits} 次，收到有效买家询盘 ${input.inquiries} 条。登录商户后台可查看完整漏斗诊断与下周内容排期。`,
        }
      }

      if (input.preferredLocale === 'vi') {
        return {
          to,
          locale: 'vi',
          subject: `[Báo cáo tuần] ${input.visits} lượt truy cập & ${input.inquiries} yêu cầu báo giá mới`,
          bodyText: `Tổng kết tuần cho ${input.tenantId}: Trang web ghi nhận ${input.visits} lượt truy cập và ${input.inquiries} yêu cầu báo giá từ người mua.`,
        }
      }

      return {
        to,
        locale: 'en',
        subject: `[Weekly Business Digest] ${input.visits} Storefront Visits & ${input.inquiries} New Inquiries`,
        bodyText: `Weekly summary for ${input.tenantId}: Your storefront recorded ${input.visits} visits and ${input.inquiries} buyer inquiries over the past 7 days.`,
      }
    },
  }
}
