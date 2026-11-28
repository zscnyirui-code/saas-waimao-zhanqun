// PKG-33 F2 四周滚动内容日历（14 天同产品排重、<=30% 促销占比、目标时区排期、完整 UTM、缺图补拍清单、周一预览摘要）与 F3 3 次重试发布溯源。

import { randomUUID } from 'node:crypto'
import { AppError, type AuditSink, type FactRecord, SYSTEM_ACTOR } from '@platform/core'
import type { SocialGatePlatform } from '@platform/guards'
import type { FourWeekCalendarOutput, RollingCalendarSlot, RollingPillarKind, SocialPublishProvenance } from './calendar-analytics-pro.ts'

const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
const MINUTE_MS = 60 * 1000
const MIN_PRODUCT_REPEAT_GAP_MS = 14 * DAY_MS
const ESTIMATED_MICROS_PER_POST = 25_000

const PILLAR_ROTATION: readonly RollingPillarKind[] = ['PRODUCT_SHOWCASE', 'PRODUCT_SHOWCASE', 'FACTORY_CRAFT', 'APPLICATION_CASE', 'PROMO_OFFER']

const NON_PROMO_FALLBACK_PILLARS: readonly Exclude<RollingPillarKind, 'PRODUCT_SHOWCASE' | 'PROMO_OFFER'>[] = [
  'FACTORY_CRAFT',
  'APPLICATION_CASE',
  'FAQ_KNOWLEDGE',
]

function assertNonEmpty(value: string, fieldName: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    throw new AppError('invalid_input', `${fieldName} must not be empty`)
  }
  return trimmed
}

/** 计算给定基准日 UTC 小时 0..23 中最接近目标时区当地指定小时（0..23）的 UTC 小时偏移 */
function resolveUtcHourForLocalHour(referenceDayStartMs: number, timeZone: string, desiredLocalHour: number): number {
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: 'numeric',
      hourCycle: 'h23',
    })
    let bestUtcHour = 9
    let bestDiff = Number.POSITIVE_INFINITY
    for (let utcHour = 0; utcHour < 24; utcHour += 1) {
      const probeDate = new Date(referenceDayStartMs + utcHour * HOUR_MS)
      const localHour = Number.parseInt(formatter.format(probeDate), 10)
      if (Number.isNaN(localHour)) continue
      const rawDiff = Math.abs(localHour - desiredLocalHour)
      const circularDiff = Math.min(rawDiff, 24 - rawDiff)
      if (circularDiff < bestDiff) {
        bestDiff = circularDiff
        bestUtcHour = utcHour
      }
    }
    return bestUtcHour
  } catch {
    return Math.max(0, Math.min(23, desiredLocalHour))
  }
}

function buildUtmLandingUrl(input: {
  readonly storefrontBaseUrl: string
  readonly platform: SocialGatePlatform
  readonly weekIndex: 0 | 1 | 2 | 3
  readonly pillarKind: RollingPillarKind
  readonly slotId: string
  readonly productId: string | null
}): string {
  const base = new URL(input.storefrontBaseUrl)
  const targetPath = input.productId ? `/products/${encodeURIComponent(input.productId)}` : base.pathname || '/'
  const landing = new URL(targetPath, base.origin)
  landing.searchParams.set('utm_source', input.platform)
  landing.searchParams.set('utm_medium', 'social')
  landing.searchParams.set('utm_campaign', `rolling_w${input.weekIndex + 1}_${input.pillarKind.toLowerCase()}`)
  landing.searchParams.set('utm_content', input.slotId)
  return landing.toString()
}

export interface RollingCalendarState {
  generateFourWeekRollingCalendar(input: {
    readonly tenantId: string
    readonly startMondayIso: string
    readonly targetMarketTimezone: string
    readonly storefrontBaseUrl: string
    readonly platformFrequenciesPerWeek: Readonly<Partial<Record<SocialGatePlatform, number>>>
    readonly products: readonly {
      readonly productId: string
      readonly modelCode: string
      readonly hasPublishableMedia: boolean
      readonly confirmedFactId: string
    }[]
    readonly companyConfirmedFacts: readonly FactRecord[]
  }): FourWeekCalendarOutput

  publishSlotWithRetryAndProvenance(input: {
    readonly slot: RollingCalendarSlot
    readonly promptVersion: string
    readonly standingGrantId: string | null
    readonly publisherFn: (attempt: number) => Promise<{ readonly externalPostId: string }>
  }): Promise<SocialPublishProvenance>

  listPublishProvenance(tenantId: string): readonly SocialPublishProvenance[]
}

export function createRollingCalendarState(opts?: { readonly audit?: AuditSink; readonly now?: () => Date }): RollingCalendarState {
  const now = opts?.now ?? (() => new Date())
  const provenanceByTenant = new Map<string, SocialPublishProvenance[]>()

  return {
    generateFourWeekRollingCalendar(input): FourWeekCalendarOutput {
      const tenantId = assertNonEmpty(input.tenantId, 'tenantId')
      const targetTimezone = assertNonEmpty(input.targetMarketTimezone, 'targetMarketTimezone')
      const startMs = Date.parse(input.startMondayIso)
      if (Number.isNaN(startMs)) {
        throw new AppError('invalid_input', 'startMondayIso must be a valid ISO-8601 timestamp')
      }
      // 校验 storefrontBaseUrl 合法性
      const parsedStorefront = new URL(input.storefrontBaseUrl)
      if (!parsedStorefront.origin || parsedStorefront.origin === 'null') {
        throw new AppError('invalid_input', 'storefrontBaseUrl must have a valid origin')
      }

      const confirmedFacts = input.companyConfirmedFacts.filter((f) => f.status === 'CONFIRMED')
      if (confirmedFacts.length === 0) {
        throw new AppError('precondition_failed', 'at least one CONFIRMED fact is required to generate rolling calendar')
      }
      const confirmedFactIds = new Set(confirmedFacts.map((f) => f.id))

      const missingMediaShotList = input.products
        .filter((p) => !p.hasPublishableMedia)
        .map((p) =>
          Object.freeze({
            productId: p.productId,
            modelCode: p.modelCode,
            suggestionZh: `请为产品型号 ${p.modelCode}（${p.productId}）补拍高清产品主图与车间细节实拍图，完成后可自动排入产品展示帖。`,
          }),
        )

      const missingMediaProductIds = new Set(missingMediaShotList.map((m) => m.productId))
      const publishableProducts = input.products.filter((p) => p.hasPublishableMedia && confirmedFactIds.has(p.confirmedFactId))

      const nonProductFacts = confirmedFacts.filter((f) => f.subjectType !== 'PRODUCT' || (f.subjectId !== null && !missingMediaProductIds.has(f.subjectId)))
      const fallbackFacts = nonProductFacts.length > 0 ? nonProductFacts : confirmedFacts

      interface RawSlotSeed {
        readonly weekIndex: 0 | 1 | 2 | 3
        readonly platform: SocialGatePlatform
        readonly scheduledMs: number
      }

      const rawSeeds: RawSlotSeed[] = []
      const platformEntries = Object.entries(input.platformFrequenciesPerWeek).filter(
        (entry): entry is [SocialGatePlatform, number] => typeof entry[1] === 'number' && entry[1] > 0,
      )

      const weeks: readonly (0 | 1 | 2 | 3)[] = [0, 1, 2, 3]
      for (const weekIndex of weeks) {
        const weekBaseMs = startMs + weekIndex * 7 * DAY_MS
        for (let pIdx = 0; pIdx < platformEntries.length; pIdx += 1) {
          const entry = platformEntries[pIdx]
          if (!entry) continue
          const [platform, freq] = entry
          const count = Math.trunc(freq)
          const desiredLocalHour = 9 + (pIdx % 6)
          const utcHour = resolveUtcHourForLocalHour(weekBaseMs, targetTimezone, desiredLocalHour)

          for (let k = 0; k < count; k += 1) {
            const dayInWeek = Math.min(6, Math.floor((k * 7) / count))
            const minuteOffset = ((pIdx * 13 + k * 17) % 48) * MINUTE_MS
            const intraDayMs = Math.min(DAY_MS - MINUTE_MS, utcHour * HOUR_MS + minuteOffset)
            const scheduledMs = weekBaseMs + dayInWeek * DAY_MS + intraDayMs
            rawSeeds.push({ weekIndex, platform, scheduledMs })
          }
        }
      }

      rawSeeds.sort((a, b) => a.scheduledMs - b.scheduledMs || a.platform.localeCompare(b.platform))

      const lastProductShowcaseMs = new Map<string, number>()
      const maxPromoSlots = Math.floor((rawSeeds.length * 3000) / 10_000)
      let promoCount = 0
      let fallbackCursor = 0

      const pickEligibleProduct = (scheduledMs: number) => {
        // 优先挑选尚未排过期的产品，确保多产品均匀轮转
        for (const prod of publishableProducts) {
          if (!lastProductShowcaseMs.has(prod.productId)) {
            return prod
          }
        }
        // 其次挑选距上次排期 >= 14 天且最早排期的产品
        let bestProd: (typeof publishableProducts)[number] | null = null
        let earliestPrevMs = Number.POSITIVE_INFINITY
        for (const prod of publishableProducts) {
          const prevMs = lastProductShowcaseMs.get(prod.productId)
          if (prevMs !== undefined && scheduledMs - prevMs >= MIN_PRODUCT_REPEAT_GAP_MS && prevMs < earliestPrevMs) {
            earliestPrevMs = prevMs
            bestProd = prod
          }
        }
        return bestProd
      }

      const slots: RollingCalendarSlot[] = []

      for (let idx = 0; idx < rawSeeds.length; idx += 1) {
        const seed = rawSeeds[idx]
        if (!seed) continue

        let pillarKind: RollingPillarKind = PILLAR_ROTATION[idx % PILLAR_ROTATION.length] ?? 'FACTORY_CRAFT'
        if (pillarKind === 'PROMO_OFFER' && promoCount >= maxPromoSlots) {
          pillarKind = NON_PROMO_FALLBACK_PILLARS[fallbackCursor % NON_PROMO_FALLBACK_PILLARS.length] ?? 'FAQ_KNOWLEDGE'
          fallbackCursor += 1
        }

        let productId: string | null = null
        let sourceFactId: string

        if (pillarKind === 'PRODUCT_SHOWCASE') {
          const chosenProduct = pickEligibleProduct(seed.scheduledMs)
          if (chosenProduct) {
            productId = chosenProduct.productId
            sourceFactId = chosenProduct.confirmedFactId
            lastProductShowcaseMs.set(chosenProduct.productId, seed.scheduledMs)
          } else {
            pillarKind = NON_PROMO_FALLBACK_PILLARS[fallbackCursor % NON_PROMO_FALLBACK_PILLARS.length] ?? 'FACTORY_CRAFT'
            fallbackCursor += 1
            const fallbackFact = fallbackFacts[idx % fallbackFacts.length] ?? confirmedFacts[0]
            if (!fallbackFact) {
              throw new AppError('internal', 'confirmed fact missing unexpectedly')
            }
            sourceFactId = fallbackFact.id
          }
        } else {
          if (pillarKind === 'PROMO_OFFER') {
            promoCount += 1
          }
          const fallbackFact = fallbackFacts[idx % fallbackFacts.length] ?? confirmedFacts[0]
          if (!fallbackFact) {
            throw new AppError('internal', 'confirmed fact missing unexpectedly')
          }
          sourceFactId = fallbackFact.id
        }

        const slotId = randomUUID()
        const scheduledAtIso = new Date(seed.scheduledMs).toISOString()
        const utmLandingUrl = buildUtmLandingUrl({
          storefrontBaseUrl: input.storefrontBaseUrl,
          platform: seed.platform,
          weekIndex: seed.weekIndex,
          pillarKind,
          slotId,
          productId,
        })

        slots.push(
          Object.freeze({
            slotId,
            tenantId,
            platform: seed.platform,
            pillarCode: pillarKind.toLowerCase(),
            sourceFactId,
            scheduledAtIso,
            status: 'PLANNED',
            weekIndex: seed.weekIndex,
            productId,
            pillarKind,
            targetTimezone,
            utmLandingUrl,
          }),
        )
      }

      const promoRatioBps = slots.length === 0 ? 0 : Math.round((promoCount / slots.length) * 10_000)
      const weekStartIso = new Date(startMs).toISOString()
      const upcomingPostCount = slots.filter((s) => s.weekIndex === 0).length
      const estimatedWalletMicrosUsd = upcomingPostCount * ESTIMATED_MICROS_PER_POST
      const estimatedUsdText = (estimatedWalletMicrosUsd / 1_000_000).toFixed(3)

      return Object.freeze({
        slots: Object.freeze(slots),
        promoRatioBps,
        missingMediaShotList: Object.freeze(missingMediaShotList),
        mondayPreviewDigest: Object.freeze({
          weekStartIso,
          upcomingPostCount,
          estimatedWalletMicrosUsd,
          summaryZh: `本周（${weekStartIso.slice(0, 10)} 起）共排期 ${upcomingPostCount} 条社媒帖子（时区 ${targetTimezone}），预计消耗额度 $${estimatedUsdText} USD。`,
          summaryEn: `Week starting ${weekStartIso.slice(0, 10)}: ${upcomingPostCount} social posts scheduled (${targetTimezone}), estimated budget $${estimatedUsdText} USD.`,
        }),
      })
    },

    async publishSlotWithRetryAndProvenance(input): Promise<SocialPublishProvenance> {
      const promptVersion = assertNonEmpty(input.promptVersion, 'promptVersion')
      const maxAttempts = 3
      let lastError: unknown = null

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
          const result = await input.publisherFn(attempt)
          const externalPostId = assertNonEmpty(result.externalPostId, 'externalPostId')
          const provenance: SocialPublishProvenance = Object.freeze({
            slotId: input.slot.slotId,
            tenantId: input.slot.tenantId,
            platform: input.slot.platform,
            externalPostId,
            attemptsUsed: attempt,
            promptVersion,
            referencedFactIds: Object.freeze([input.slot.sourceFactId]),
            standingGrantId: input.standingGrantId,
            publishedAtIso: now().toISOString(),
          })

          const list = provenanceByTenant.get(input.slot.tenantId) ?? []
          list.push(provenance)
          provenanceByTenant.set(input.slot.tenantId, list)

          if (opts?.audit) {
            await opts.audit.record({
              tenantId: input.slot.tenantId,
              actor: SYSTEM_ACTOR,
              action: 'social.slot_published',
              targetType: 'social_slot',
              targetId: input.slot.slotId,
              metadata: {
                platform: input.slot.platform,
                externalPostId,
                attemptsUsed: attempt,
                promptVersion,
                standingGrantId: input.standingGrantId,
              },
            })
          }

          return provenance
        } catch (err) {
          lastError = err
        }
      }

      throw lastError instanceof Error ? lastError : new AppError('external_unavailable', String(lastError))
    },

    listPublishProvenance(tenantId: string): readonly SocialPublishProvenance[] {
      const list = provenanceByTenant.get(tenantId) ?? []
      return Object.freeze([...list])
    },
  }
}
