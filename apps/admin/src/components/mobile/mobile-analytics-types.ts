// Shared by the server loader and the client view. No imports: client components must not reach @/server.
export interface MobileAnalyticsWindow {
  readonly inquiries: number
  readonly firstReplyMinutes: number | null
  readonly quotesSent: number
  readonly quotesWon: number
  readonly pageviews: number
  /** 访客按天去重（每日换盐），多天是逐日相加 */
  readonly visitors: number
}

export type MobileAnalyticsMetrics = Readonly<Record<'day' | 'week' | 'month', MobileAnalyticsWindow>>

export interface MobileSlices {
  readonly channel: readonly { readonly key: string; readonly views: number }[]
  readonly product: readonly { readonly name: string; readonly views: number }[]
  readonly country: readonly { readonly code: string; readonly views: number }[]
}
